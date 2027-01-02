use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result};
use axum::Router;
use tokio::net::TcpListener;
use tokio::sync::watch;
use tokio::task::JoinHandle;
use url::Url;

use super::MIN_POLL_INTERVAL_SECS;
use super::api::auth::has_cached_credentials;
use super::api::party::load_guests_via_from_db;
use super::autostart::{Autostart, turn_on_when_connected};
use super::embed::EmbedHub;
use super::guard::{AllowedHosts, ApiToken, ApiTokenSource};
use super::hotkeys::Hotkeys;
use super::live::{LiveHub, spawn_live_stream};
use super::password::DashboardPassword;
use super::player_hub::{HubPartyAdapter, HubPlayerAdapter, PlayerHub};
use super::remote::{Proxy, ServerChoice, build_proxy_router, pass_on_notices};
use super::router::{RouterOptions, build_router_with_options_and_db};
use crate::db::Database;
use crate::listen_along::ListenAlongManager;
use crate::notify::{LIKED_SYNCED_AT_KEY, NotificationHub, NotificationSettings, SETTINGS_KEY};
use crate::party::{PartyManager, PartyNetworkInfo};
use crate::pictures::PictureStore;
use crate::soloist::SoloistManager;
use crate::spotify::TransportPreference;
use crate::update::{Distribution, UpdateHub};

/// How long requests may still take once the server is told to stop.
const OPEN_REQUESTS_GRACE: Duration = Duration::from_secs(1);

pub struct UiConfig {
    pub cache_dir: PathBuf,
    pub db_path: PathBuf,
    pub host: String,
    pub port: u16,
    pub open_browser: bool,
    pub poll_interval_secs: u64,
    pub offline: bool,
    pub log_to_db: bool,
    pub transport: TransportPreference,
    pub debug_push: bool,
    /// Host names accepted in `Host`/`Origin` besides localhost and IP literals (`--allow-host`).
    pub allowed_hosts: AllowedHosts,
    /// Optional Bearer API token (`--api-token` / `BSIDE_API_TOKEN`) for remote native clients.
    pub api_token: Option<String>,
    /// Which copy of bside this is, for updates.
    pub distribution: Distribution,
    /// Never ask GitHub for a newer version (`--no-update-check`).
    pub no_update_check: bool,
    /// Lets the desktop app start with the computer. `None` for every other bside.
    pub autostart: Option<Arc<Autostart>>,
    /// System-wide keyboard shortcuts for the desktop app. `None` for every other bside.
    pub hotkeys: Option<Arc<Hotkeys>>,
    /// Whether a password can protect the dashboard. Off in the desktop app, whose window is the
    /// only way in, although it shares its database with `bside ui`.
    pub password: bool,
    /// With `port` 0: takes the same free port as last time if it can, so that addresses people
    /// copied, like the one for OBS, still work after a restart.
    pub keep_port: bool,
}

/// `app_settings` key of the port for [`UiConfig::keep_port`].
const KEPT_PORT_KEY: &str = "kept_port";

impl UiConfig {
    pub fn desktop_default() -> Self {
        let data_dir = dirs::data_local_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("bside");
        Self {
            cache_dir: data_dir.join("cache"),
            db_path: data_dir.join("history.db"),
            host: "127.0.0.1".to_string(),
            port: 0,
            open_browser: false,
            poll_interval_secs: 15,
            offline: false,
            log_to_db: true,
            transport: TransportPreference::Auto,
            debug_push: false,
            allowed_hosts: AllowedHosts::default(),
            api_token: None,
            distribution: Distribution::DesktopArchive,
            no_update_check: false,
            autostart: None,
            hotkeys: None,
            password: false,
            keep_port: true,
        }
    }
}

pub struct EmbeddedServerHandle {
    pub addr: std::net::SocketAddr,
    pub notifications: Arc<NotificationHub>,
    pub updates: Arc<UpdateHub>,
    /// Which bside the desktop app shows. `None` if this is not the desktop app.
    pub server_choice: Option<Arc<ServerChoice>>,
    pub soloist: Option<Arc<SoloistManager>>,
    pub pictures: Arc<PictureStore>,
    shutdown_tx: watch::Sender<bool>,
    task: JoinHandle<()>,
}

impl EmbeddedServerHandle {
    pub async fn shutdown(self) {
        if let Some(soloist) = &self.soloist {
            soloist.shutdown().await;
        }
        let _ = self.shutdown_tx.send(true);
        let _ = self.task.await;
        // The tasks drop their receivers when they are done. One of them still has to tell the
        // relay that the party is over.
        let _ = tokio::time::timeout(Duration::from_secs(3), self.shutdown_tx.closed()).await;
    }
}

/// Builds the notification hub from persisted settings and the stored Liked Songs set,
/// falling back to defaults when the database cannot be read.
#[cfg_attr(not(test), allow(dead_code))]
pub(super) fn load_notification_hub(db_path: &Path) -> NotificationHub {
    let Ok(db) = Database::open(db_path) else {
        return NotificationHub::default();
    };
    load_notification_hub_from_db(&db)
}

fn load_notification_hub_from_db(db: &Database) -> NotificationHub {
    let settings: NotificationSettings = db
        .get_setting_json(SETTINGS_KEY)
        .ok()
        .flatten()
        .unwrap_or_default();
    let liked = db.liked_track_uris().unwrap_or_default();
    let synced_at_ms: Option<i64> = db.get_setting_json(LIKED_SYNCED_AT_KEY).ok().flatten();
    NotificationHub::new(settings, liked, synced_at_ms)
}

pub async fn start_embedded_server(config: UiConfig) -> Result<EmbeddedServerHandle> {
    let db = Database::open(&config.db_path)?;
    start_embedded_server_with_db(config, &db).await
}

async fn start_embedded_server_with_db(
    config: UiConfig,
    db: &Database,
) -> Result<EmbeddedServerHandle> {
    let listener = open_port(&config, db).await?;
    start_own_bside(config, listener, None, None, db).await
}

/// Starts what the desktop app shows: the bside of the server the person connected it to, or one
/// of its own.
pub async fn start_desktop_server(config: UiConfig) -> Result<EmbeddedServerHandle> {
    let db = Database::open(&config.db_path)?;
    start_desktop_server_with_db(config, db).await
}

/// Like [`start_desktop_server`], reusing an already-opened startup [`Database`] handle.
pub async fn start_desktop_server_with_db(
    config: UiConfig,
    db: Database,
) -> Result<EmbeddedServerHandle> {
    let listener = open_port(&config, &db).await?;
    if let Some(autostart) = config.autostart.clone()
        && let Err(err) = tokio::task::spawn_blocking(move || autostart.refresh()).await?
    {
        eprintln!("[warn] What starts bside with the computer may be out of date: {err:#}");
    }
    let data_dir = config
        .db_path
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."));
    let own_port = listener.local_addr()?.port();
    let choice = Arc::new(ServerChoice::load_from_db(
        &db,
        config.db_path.clone(),
        own_port,
    )?);
    let server = choice.server();
    let soloist = SoloistManager::for_desktop(data_dir, config.db_path.clone(), server.is_some());
    match server {
        Some(server) => show_bside_of(server, &config, listener, choice, soloist, &db).await,
        None => start_own_bside(config, listener, Some(choice), Some(soloist), &db).await,
    }
}

/// Opens the port the dashboard answers on, after making sure that there is a database.
async fn open_port(config: &UiConfig, db: &Database) -> Result<TcpListener> {
    let ip: IpAddr = config
        .host
        .parse()
        .with_context(|| format!("Invalid bind host IP address: '{}'", config.host))?;
    let bind_addr = SocketAddr::new(ip, config.port);

    let kept_port = (config.keep_port && config.port == 0)
        .then(|| db.get_setting_json::<u16>(KEPT_PORT_KEY).ok().flatten())
        .flatten();
    let kept_listener = match kept_port {
        Some(port) => TcpListener::bind((ip, port)).await.ok(),
        None => None,
    };
    let listener = match kept_listener {
        Some(listener) => listener,
        None => TcpListener::bind(bind_addr)
            .await
            .with_context(|| format!("Failed to bind web server on {bind_addr}"))?,
    };
    let port = listener
        .local_addr()
        .context("Failed to read local address for embedded web server")?
        .port();
    if config.keep_port && kept_port != Some(port) {
        db.set_setting_json(KEPT_PORT_KEY, &port)?;
    }
    Ok(listener)
}

fn look_for_updates(
    config: &UiConfig,
    db: &Database,
    shutdown: &watch::Receiver<bool>,
) -> Arc<UpdateHub> {
    let updates = Arc::new(UpdateHub::load_from_db(
        db,
        config.db_path.clone(),
        config.distribution,
        config.offline || config.no_update_check,
    ));
    tokio::spawn(Arc::clone(&updates).check_regularly(shutdown.clone()));
    updates
}

/// Answers on `listener` until `shutdown` turns `true`, then gives `background` time to finish.
fn serve(
    listener: TcpListener,
    app: Router,
    mut shutdown: watch::Receiver<bool>,
    background: Option<JoinHandle<()>>,
) -> JoinHandle<()> {
    let mut grace_shutdown = shutdown.clone();
    tokio::spawn(async move {
        let shutdown_grace = async move {
            let _ = grace_shutdown.wait_for(|stopping| *stopping).await;
            tokio::time::sleep(OPEN_REQUESTS_GRACE).await;
        };
        let shutdown_fut = async move {
            if *shutdown.borrow() {
                return;
            }
            let _ = shutdown.changed().await;
        };

        let serve = axum::serve(
            listener,
            app.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .with_graceful_shutdown(shutdown_fut);
        tokio::select! {
            result = serve => {
                if let Err(err) = result {
                    eprintln!("[error] Embedded web server exited with error: {err:#}");
                }
            }
            // An open page keeps its event streams open for as long as it is there.
            _ = shutdown_grace => {}
        }

        if let Some(handle) = background {
            let _ = tokio::time::timeout(Duration::from_secs(3), handle).await;
        }
    })
}

/// Shows the bside of another computer. Nothing is recorded here meanwhile.
async fn show_bside_of(
    server: Url,
    config: &UiConfig,
    listener: TcpListener,
    choice: Arc<ServerChoice>,
    soloist: Arc<SoloistManager>,
    db: &Database,
) -> Result<EmbeddedServerHandle> {
    let addr = listener.local_addr()?;
    let (shutdown_tx, shutdown_rx) = watch::channel(false);
    let notifications = Arc::new(NotificationHub::default());
    let updates = look_for_updates(config, db, &shutdown_rx);
    let proxy = Proxy::new(server, Arc::clone(&choice))?;
    soloist.attach_remote_pairer(Arc::new(proxy.clone())).await;
    soloist.start_if_enabled().await;
    let notices = tokio::spawn(pass_on_notices(
        proxy.clone(),
        Arc::clone(&notifications),
        shutdown_rx.clone(),
    ));
    let pictures = PictureStore::beside_with_db(db, &config.db_path);
    let app = build_proxy_router(
        proxy,
        Arc::clone(&updates),
        config.autostart.clone(),
        config.hotkeys.clone(),
        Some(Arc::clone(&soloist)),
        Arc::clone(&pictures),
        config.db_path.clone(),
        Some(db),
        shutdown_rx.clone(),
    );
    let task = serve(listener, app, shutdown_rx, Some(notices));
    Ok(EmbeddedServerHandle {
        addr,
        notifications,
        updates,
        server_choice: Some(choice),
        soloist: Some(soloist),
        pictures,
        shutdown_tx,
        task,
    })
}

async fn start_own_bside(
    config: UiConfig,
    listener: TcpListener,
    server_choice: Option<Arc<ServerChoice>>,
    soloist: Option<Arc<SoloistManager>>,
    db: &Database,
) -> Result<EmbeddedServerHandle> {
    let addr = listener.local_addr()?;
    let poll_interval_secs = config.poll_interval_secs.max(MIN_POLL_INTERVAL_SECS);
    let notifications = Arc::new(load_notification_hub_from_db(db));
    let live = Arc::new(
        LiveHub::new(poll_interval_secs, config.offline)
            .with_notifications(Arc::clone(&notifications)),
    );
    let player = Arc::new(PlayerHub::new(config.offline));
    if let Some(soloist) = &soloist {
        soloist.attach_player_hub(Arc::clone(&player)).await;
        player.attach_soloist(Arc::clone(soloist)).await;
        soloist.start_if_enabled().await;
    }
    let listen_along = Arc::new(ListenAlongManager::new(Arc::new(HubPlayerAdapter::new(
        Arc::clone(&player),
    ))));
    let allowed_host_names: Vec<String> = config
        .allowed_hosts
        .iter()
        .map(str::to_string)
        .collect();
    let party_network = PartyNetworkInfo::from_bind(
        config.distribution.into(),
        addr.ip(),
        addr.port(),
        allowed_host_names,
    );
    let party_adapter = Arc::new(HubPartyAdapter::new(Arc::clone(&player)));
    let party = Arc::new(
        PartyManager::new(party_adapter, party_network)
            .with_guests_via(load_guests_via_from_db(db)),
    );
    let (shutdown_tx, shutdown_rx) = watch::channel(false);

    // Genres are only worth fetching for a process that writes listens; with `--no-log`
    // the background `bside service` keeps the cache filled instead.
    if !config.offline && config.log_to_db {
        drop(crate::genre_sync::spawn_genre_sync_with_wakeup(
            config.cache_dir.clone(),
            config.db_path.clone(),
            live.genre_wakeup_handle(),
            shutdown_rx.clone(),
        ));
    }

    if let Some(autostart) = &config.autostart {
        let turning_on = turn_on_when_connected(
            Arc::clone(autostart),
            Arc::clone(&live),
            has_cached_credentials(&config.cache_dir),
            crate::service::is_installed,
        );
        let mut stopping = shutdown_rx.clone();
        tokio::spawn(async move {
            tokio::select! {
                () = turning_on => {}
                _ = stopping.wait_for(|stopping| *stopping) => {}
            }
        });
    }

    let stream_handle = if !config.offline {
        Some(spawn_live_stream(
            Arc::clone(&live),
            Arc::clone(&player),
            Arc::clone(&listen_along),
            config.cache_dir.clone(),
            config.db_path.clone(),
            poll_interval_secs,
            config.transport,
            config.debug_push,
            config.log_to_db,
            shutdown_rx.clone(),
        ))
    } else {
        None
    };

    let embeds = Arc::new(EmbedHub::load_from_database(db));
    let api_token = ApiToken::load_from_database(config.api_token.clone(), db);
    let updates = look_for_updates(&config, db, &shutdown_rx);
    let pictures = PictureStore::beside_with_db(db, &config.db_path);
    let password = config
        .password
        .then(|| DashboardPassword::load_from_db(db, &config.db_path).map(Arc::new))
        .transpose()?;
    let app = build_router_with_options_and_db(
        config.db_path,
        config.cache_dir,
        live,
        player,
        listen_along,
        RouterOptions {
            allowed_hosts: config
                .allowed_hosts
                .with_own_name(&gethostname::gethostname().to_string_lossy()),
            party: Some(party),
            jam: None,
            sleep_timer: None,
            password,
            api_token: Some(api_token),
            embeds: Some(embeds),
            updates: Some(Arc::clone(&updates)),
            server_choice: server_choice.clone(),
            autostart: config.autostart,
            hotkeys: config.hotkeys,
            soloist: soloist.clone(),
            pictures: Some(Arc::clone(&pictures)),
            library: None,
            dj: None,
            relay_until: Some(shutdown_rx.clone()),
        },
        Some(db),
    );
    let task = serve(listener, app, shutdown_rx, stream_handle);

    Ok(EmbeddedServerHandle {
        addr,
        notifications,
        updates,
        server_choice,
        soloist,
        pictures,
        shutdown_tx,
        task,
    })
}

pub async fn run_server(config: UiConfig) -> Result<()> {
    let open_browser = config.open_browser;
    let offline = config.offline;
    let log_to_db = config.log_to_db;
    let transport = config.transport;
    let poll_interval_secs = config.poll_interval_secs.max(MIN_POLL_INTERVAL_SECS);
    let allowed_hosts = config.allowed_hosts.clone();
    let db = Database::open(&config.db_path)?;
    let api_token_preview = ApiToken::load_from_database(config.api_token.clone(), &db);

    let handle = start_embedded_server_with_db(config, &db).await?;
    drop(db);
    let ip = handle.addr.ip();
    let port = handle.addr.port();

    let display_host = match ip {
        IpAddr::V4(v4) if v4.is_unspecified() => "127.0.0.1".to_string(),
        IpAddr::V6(v6) if v6.is_unspecified() => "[::1]".to_string(),
        IpAddr::V6(v6) => format!("[{v6}]"),
        IpAddr::V4(v4) => v4.to_string(),
    };
    let url = format!("http://{display_host}:{port}");
    println!("bside UI running at {url}");
    print_allowed_hosts(&allowed_hosts);
    print_api_token_status(&api_token_preview);
    if offline {
        println!("Mode: offline archive only");
    } else {
        println!(
            "Mode: {} (SQLite logging: {})",
            format_transport_banner(transport, poll_interval_secs),
            if log_to_db { "on" } else { "off" }
        );
    }
    println!("Press Ctrl+C to stop.");

    if open_browser && let Err(err) = open::that(&url) {
        eprintln!("Could not open browser automatically: {err}");
    }

    shutdown_signal().await;
    handle.shutdown().await;

    println!("\nbside UI stopped.");
    Ok(())
}

/// Startup banner line listing the `--allow-host` names, if any.
pub(crate) fn print_allowed_hosts(allowed_hosts: &AllowedHosts) {
    if !allowed_hosts.is_empty() {
        let names: Vec<&str> = allowed_hosts.iter().collect();
        println!("Also accepting host names: {}", names.join(", "));
    }
}

/// Startup banner line noting whether Bearer API token authentication is active.
pub(crate) fn print_api_token_status(api_token: &ApiToken) {
    match api_token.source() {
        ApiTokenSource::EnvOrCli => {
            println!("Bearer API token auth: enabled (via --api-token / BSIDE_API_TOKEN)");
        }
        ApiTokenSource::Settings => {
            println!("Bearer API token auth: enabled (configured in Settings)");
        }
        ApiTokenSource::None => {}
    }
}

pub(crate) async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sig.recv().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}

fn format_transport_banner(transport: TransportPreference, poll_interval_secs: u64) -> String {
    match transport {
        TransportPreference::Auto => {
            format!("auto (realtime push -> {poll_interval_secs}s poll fallback)")
        }
        TransportPreference::Dealer => {
            format!("dealer (Dealer WS push -> {poll_interval_secs}s poll fallback)")
        }
        TransportPreference::Mercury => {
            format!("mercury (Mercury push -> {poll_interval_secs}s poll fallback)")
        }
        TransportPreference::Poll => format!("poll ({poll_interval_secs}s HTTP polling)"),
    }
}
