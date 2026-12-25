use super::*;

fn hub(distribution: Distribution, latest: Option<&str>) -> UpdateHub {
    UpdateHub::new(
        None,
        distribution,
        false,
        Stored {
            latest: latest.map(str::to_string),
            ..Stored::default()
        },
    )
}

const HOUR_MS: i64 = 60 * 60 * 1000;

const FOR_EVERYONE: &str = r#"{"version":"999.1.0","platforms":{
    "darwin-aarch64-app":{"url":"a","signature":"b"},
    "darwin-x86_64-app":{"url":"a","signature":"b"},
    "windows-x86_64-nsis":{"url":"a","signature":"b"}}}"#;
const WITHOUT_MACOS: &str =
    r#"{"version":"999.1.0","platforms":{"windows-x86_64-nsis":{"url":"a","signature":"b"}}}"#;

/// Answers every request on a local port with `status` and `body`.
async fn serve(status: u16, body: &'static str) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/latest.json", listener.local_addr().unwrap());
    let status = axum::http::StatusCode::from_u16(status).unwrap();
    let app = axum::Router::new().fallback(move || async move { (status, body) });
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    url
}

#[test]
fn versions_compare_by_number_not_by_letter() {
    let v = |raw| Version::parse(raw).unwrap();
    assert!(v("0.10.0") > v("0.9.9"));
    assert!(v("1.0.0") > v("0.99.99"));
    assert_eq!(v("v0.18.0"), v(" 0.18.0\n"));
    for bad in ["", "v", "1", "1.2", "1.2.3.4", "1.2.3-rc1", "1.2.x", "1..3", "+1.2.3"] {
        assert_eq!(Version::parse(bad), None, "{bad:?}");
    }
}

#[test]
fn only_a_newer_version_is_an_update() {
    let current = Version::current().to_string();
    assert!(!hub(Distribution::Cli, None).status().available);
    assert!(!hub(Distribution::Cli, Some(&current)).status().available);
    assert!(!hub(Distribution::Cli, Some("0.0.1")).status().available);

    let status = hub(Distribution::Cli, Some("999.0.0")).status();
    assert!(status.available && !status.dismissed);
    assert_eq!(status.command, Some("bside update"));
    assert_eq!(
        status.notes_url.as_deref(),
        Some("https://github.com/002love/bside/releases/tag/v999.0.0")
    );
}

#[tokio::test]
async fn a_dismissed_notice_comes_back_with_the_next_version() {
    let hub = hub(Distribution::Cli, Some("999.0.0"));
    hub.apply(UpdateSettingsPatch {
        dismissed_version: Some("999.0.0".into()),
        ..Default::default()
    })
    .await
    .unwrap();
    assert!(hub.status().dismissed);

    hub.inner().stored.latest = Some("999.0.1".into());
    assert!(!hub.status().dismissed);
}

#[tokio::test]
async fn settings_and_the_last_result_survive_a_restart() {
    let dir = std::env::temp_dir().join(format!("bside-update-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let db_path = dir.join("history.db");
    let mut first = UpdateHub::load(db_path.clone(), Distribution::Cli, false);
    first.manifest_url = serve(200, FOR_EVERYONE).await;
    first.check_now().await.unwrap();
    first
        .apply(UpdateSettingsPatch {
            check_enabled: Some(false),
            ..Default::default()
        })
        .await
        .unwrap();

    let second = UpdateHub::load(db_path, Distribution::Cli, false).status();
    std::fs::remove_dir_all(&dir).unwrap();
    assert_eq!(second.latest.as_deref(), Some("999.1.0"));
    assert!(second.available && !second.check_enabled);
    assert!(second.checked_at_ms.is_some());
}

#[test]
fn only_a_mac_waits_for_its_files() {
    let everyone: Manifest = serde_json::from_str(FOR_EVERYONE).unwrap();
    let without_macos: Manifest = serde_json::from_str(WITHOUT_MACOS).unwrap();
    for arch in ["aarch64", "x86_64"] {
        assert!(everyone.is_for("macos", arch));
        assert!(!without_macos.is_for("macos", arch));
        assert!(without_macos.is_for("linux", arch));
        assert!(without_macos.is_for("windows", arch));
    }

    let one_mac = r#"{"version":"999.1.0","platforms":{"darwin-aarch64-app":{}}}"#;
    let one_mac: Manifest = serde_json::from_str(one_mac).unwrap();
    assert!(one_mac.is_for("macos", "aarch64"));
    assert!(!one_mac.is_for("macos", "x86_64"));
}

#[tokio::test]
async fn a_version_without_files_for_this_computer_is_not_offered() {
    let mut hub = hub(Distribution::Cli, None);
    hub.manifest_url = serve(200, WITHOUT_MACOS).await;
    hub.check_now().await.unwrap();
    assert_eq!(hub.status().available, !cfg!(target_os = "macos"));

    hub.manifest_url = serve(200, FOR_EVERYONE).await;
    hub.check_now().await.unwrap();
    assert!(hub.status().available);
}

#[tokio::test]
async fn a_failed_check_keeps_the_last_result_and_waits() {
    let mut hub = hub(Distribution::Cli, Some("999.0.0"));
    let now = Utc::now().timestamp_millis();
    assert!(hub.check_is_due(now, CHECK_EVERY_MS));
    for (status, body) in [(404, "Not Found"), (200, "<html>"), (200, r#"{"version":"soon"}"#)] {
        hub.manifest_url = serve(status, body).await;
        assert!(hub.check_now().await.is_err());
    }
    assert_eq!(hub.status().latest.as_deref(), Some("999.0.0"));
    assert!(!hub.check_is_due(now, CHECK_EVERY_MS));
    assert!(hub.check_is_due(now + 2 * HOUR_MS, CHECK_EVERY_MS));
}

#[tokio::test]
async fn checks_are_due_every_six_hours_and_only_when_wanted() {
    let mut hub = hub(Distribution::Cli, None);
    hub.manifest_url = serve(200, FOR_EVERYONE).await;
    hub.check_now().await.unwrap();
    let checked_at = hub.status().checked_at_ms.unwrap();
    assert!(!hub.check_is_due(checked_at + 6 * HOUR_MS - 1, CHECK_EVERY_MS));
    assert!(hub.check_is_due(checked_at + 6 * HOUR_MS, CHECK_EVERY_MS));
    assert!(hub.check_is_due(0, CHECK_EVERY_MS), "the clock was set back");
    hub.inner().stored.check_enabled = false;
    assert!(!hub.check_is_due(checked_at + 6 * HOUR_MS, CHECK_EVERY_MS));
}

#[tokio::test]
async fn every_start_checks_once_however_fresh_the_last_result_is() {
    let mut hub = hub(Distribution::Cli, None);
    hub.manifest_url = serve(200, FOR_EVERYONE).await;
    let now = Utc::now().timestamp_millis();
    hub.inner().stored = Stored {
        check_enabled: false,
        checked_at_ms: Some(now - 1),
        ..Stored::default()
    };
    assert!(!hub.check_is_due(now, CHECK_EVERY_MS), "not wanted");
    hub.inner().stored.check_enabled = true;
    assert!(hub.check_is_due(now, CHECK_EVERY_MS));

    hub.check_now().await.unwrap();
    assert!(!hub.check_is_due(Utc::now().timestamp_millis(), CHECK_EVERY_MS));
}

#[tokio::test]
async fn a_page_names_the_newest_version_not_the_one_from_hours_ago() {
    let mut hub = hub(Distribution::DesktopBundle, Some("999.0.0"));
    hub.manifest_url = serve(200, FOR_EVERYONE).await;
    let now = Utc::now().timestamp_millis();
    hub.inner().checked_since_start = true;

    hub.inner().stored.checked_at_ms = Some(now - HOUR_MS / 6);
    assert_eq!(hub.fresh_status().await.latest.as_deref(), Some("999.0.0"));

    hub.inner().stored.checked_at_ms = Some(now - HOUR_MS);
    assert_eq!(hub.fresh_status().await.latest.as_deref(), Some("999.1.0"));
}

#[tokio::test]
async fn a_page_does_not_ask_when_it_may_not_or_cannot() {
    let mut hub = hub(Distribution::DesktopBundle, Some("999.0.0"));
    hub.manifest_url = serve(200, FOR_EVERYONE).await;
    hub.inner().stored.check_enabled = false;
    assert_eq!(hub.fresh_status().await.latest.as_deref(), Some("999.0.0"));

    hub.inner().stored.check_enabled = true;
    hub.set_install_state(InstallState::Installing);
    assert_eq!(hub.fresh_status().await.latest.as_deref(), Some("999.0.0"));

    // Offline: the first page waits for the answer, the ones after it do not.
    hub.set_install_state(InstallState::Idle);
    let works = std::mem::replace(&mut hub.manifest_url, serve(503, "").await);
    assert_eq!(hub.fresh_status().await.latest.as_deref(), Some("999.0.0"));
    hub.manifest_url = works;
    assert_eq!(hub.fresh_status().await.latest.as_deref(), Some("999.0.0"));
}

#[test]
fn an_install_says_which_version_it_brings() {
    let app = hub(Distribution::DesktopBundle, Some("999.0.0"));
    app.request_install().unwrap();
    app.set_latest("999.5.0");
    assert_eq!(app.status().latest.as_deref(), Some("999.5.0"));
    app.set_latest("nonsense");
    assert_eq!(app.status().latest.as_deref(), Some("999.5.0"));
}

#[tokio::test]
async fn a_locked_hub_never_asks() {
    let hub = UpdateHub::disabled();
    assert_eq!(hub.fresh_status().await.checked_at_ms, None);
    assert!(hub.check_now().await.is_err());
    assert!(hub.status().check_locked && !hub.status().available);
}

#[test]
fn only_an_installed_desktop_app_replaces_itself() {
    let cli = hub(Distribution::Cli, Some("999.0.0"));
    assert_eq!(cli.request_install(), Err(InstallRefused::NotSupported));
    let archive = hub(Distribution::DesktopArchive, Some("999.0.0"));
    assert_eq!(archive.request_install(), Err(InstallRefused::NotSupported));
    let current = hub(Distribution::DesktopBundle, None);
    assert_eq!(current.request_install(), Err(InstallRefused::NothingNew));

    let app = hub(Distribution::DesktopBundle, Some("999.0.0"));
    assert_eq!(app.request_install(), Ok(()));
    assert_eq!(app.request_install(), Err(InstallRefused::AlreadyRunning));
    app.set_install_state(InstallState::Failed {
        error: "no space left".into(),
    });
    assert_eq!(app.request_install(), Ok(()), "can be tried again");
}
