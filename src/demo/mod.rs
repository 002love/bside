//! `bside demo`: the real dashboard and API over a generated archive.
//!
//! * [`dataset`] — real artists, albums and tracks (`catalog.json`), invented people and
//!   playlists (seeded).
//! * [`seed`] — writes ~90 days of history, profiles, changelog and social graph through the
//!   regular `Database` APIs.
//! * [`art`] — real covers and artist photos (downloaded and cached), embedded profile
//!   pictures, served same-origin under `/demo-art/`.
//! * [`live`] — simulated On Air feed driving `LiveHub`, `ListenAlongManager` and `PlayTracker`.
//! * [`library`] — invented playlists and folders, and search over the catalog.
//! * [`lists`] — own playlists and Liked Songs, which can be changed.
//! * [`player`] — simulated Spotify Connect player plus a demo-only middleware answering the
//!   endpoints that would otherwise call Spotify.
//!
//! Demo mode never opens a Spotify session and never touches the real data directory or
//! credentials cache.

pub mod art;
mod blend;
pub mod dataset;
mod dj;
mod friends;
mod library;
mod lists;
pub mod live;
pub mod player;
pub mod rng;
pub mod seed;

#[cfg(test)]
mod tests;

use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result, bail};
use axum::Router;
use axum::response::Redirect;
use axum::routing::get;
use chrono::Utc;
use tokio::sync::{Notify, watch};

use crate::db::Database;
use crate::jam::JamManager;
use crate::listen_along::ListenAlongManager;
use crate::party::{PartyManager, PartyNetworkInfo};
use crate::pictures::PictureStore;
use crate::sleep_timer::SleepTimerManager;
use crate::soloist::SoloistManager;
use crate::update::Distribution;
use crate::web::relay::party::run_own_relay;
use crate::web::{
    AllowedHosts, ApiToken, EmbedHub, LiveHub, JamCommands, PlayerHub, RouterOptions,
    build_router_with_options, player_commands_for_the_room, print_allowed_hosts,
    print_api_token_status, shutdown_signal,
};

use art::{ArtRegistry, ArtState, RemoteImages, art_handler};
use dataset::Catalog;
use dj::DemoDj;
use library::DemoLibrary;
use lists::OwnLists;
use live::LiveSim;
use player::{
    DemoListenAlongAdapter, DemoPartyAdapter, DemoPlayer, DemoSleepTimerAdapter, InterceptState,
    intercept_spotify_calls,
};
use seed::{DEMO_MARKER_KEY, SeedReport, local_date, write_dataset};

/// Seed used when `--seed` is not given (tuned for good-looking README screenshots).
pub const DEFAULT_SEED: u64 = 1;

pub struct DemoConfig {
    pub host: String,
    pub port: u16,
    pub open_browser: bool,
    pub seed: u64,
    pub data_dir: Option<PathBuf>,
    pub live_pace: f64,
    /// Host names accepted in `Host`/`Origin` besides localhost and IP literals (`--allow-host`).
    pub allowed_hosts: AllowedHosts,
    /// Optional Bearer API token (`--api-token` / `BSIDE_API_TOKEN`) for remote native clients.
    pub api_token: Option<String>,
}

/// A generated archive plus everything needed to serve it.
pub struct DemoDataset {
    pub catalog: Arc<Catalog>,
    pub report: SeedReport,
    pub art: Arc<ArtRegistry>,
    /// Where remote artwork comes from; offline (generated fallbacks only) by default.
    pub images: Arc<RemoteImages>,
}

/// Generates the demo archive into `db_path` (which must not exist yet).
pub fn generate_dataset(db_path: &Path, seed: u64, anchor_ms: i64) -> Result<DemoDataset> {
    let catalog = Arc::new(Catalog::generate(seed, local_date(anchor_ms)));
    let db = Database::open(db_path)?;
    let report = write_dataset(&db, &catalog, anchor_ms)?;
    let art = Arc::new(ArtRegistry::build(&catalog));
    Ok(DemoDataset {
        catalog,
        report,
        art,
        images: Arc::new(RemoteImages::offline()),
    })
}

pub struct DemoRuntime {
    pub catalog: Arc<Catalog>,
    lists: Arc<OwnLists>,
    pub db_path: PathBuf,
    pub cache_dir: PathBuf,
    pub live: Arc<LiveHub>,
    pub player_hub: Arc<PlayerHub>,
    pub player: Arc<DemoPlayer>,
    pub listen_along: Arc<ListenAlongManager>,
    pub party: Arc<PartyManager>,
    pub jam: Arc<JamManager>,
    pub sleep_timer: Arc<SleepTimerManager>,
    pub soloist: Arc<SoloistManager>,
    pub sim: Arc<LiveSim>,
    art: Arc<ArtState>,
    wake: Arc<Notify>,
    /// Where Jams go, unless the settings name a relay.
    jam_relay: Option<String>,
}

impl DemoRuntime {
    /// Wires the simulated live layer and publishes the initial On Air / player state.
    pub async fn start(
        dataset: DemoDataset,
        db_path: PathBuf,
        cache_dir: PathBuf,
        live_pace: f64,
    ) -> Self {
        Self::start_with_network(
            dataset,
            db_path,
            cache_dir,
            live_pace,
            PartyNetworkInfo::default(),
        )
        .await
    }

    pub async fn start_with_network(
        dataset: DemoDataset,
        db_path: PathBuf,
        cache_dir: PathBuf,
        live_pace: f64,
        party_network: PartyNetworkInfo,
    ) -> Self {
        let now_ms = Utc::now().timestamp_millis();
        let catalog = dataset.catalog;
        let live = Arc::new(LiveHub::new(15, false));
        let player_hub = Arc::new(PlayerHub::new(false));
        let lists = OwnLists::new(Arc::clone(&catalog));
        let player = DemoPlayer::new(
            Arc::clone(&catalog),
            Arc::clone(&lists),
            Arc::clone(&player_hub),
            now_ms,
        );
        let listen_along = Arc::new(ListenAlongManager::new(Arc::new(
            DemoListenAlongAdapter::new(Arc::clone(&player)),
        )));
        let wake = Arc::new(Notify::new());
        let party = Arc::new(PartyManager::new(
            Arc::new(DemoPartyAdapter::new(Arc::clone(&player), Arc::clone(&wake))),
            party_network,
        ));
        let sleep_timer = Arc::new(SleepTimerManager::new(Arc::new(
            DemoSleepTimerAdapter::new(Arc::clone(&player), Arc::clone(&wake)),
        )));
        let (covers, faces) = (Arc::clone(&catalog), Arc::clone(&catalog));
        let jam = JamManager::new(
            Arc::clone(&party),
            Arc::new(DemoListenAlongAdapter::new(Arc::clone(&player))),
        )
        .with_pictures(
            Arc::new(move |uri| Some(covers.track_cover_url(covers.track_by_uri(uri)?))),
            Arc::new(move |name| {
                let mut people = faces.people.iter();
                Some(faces.avatar_url(people.position(|person| person.name == name)?))
            }),
        );
        let sim = LiveSim::new(
            Arc::clone(&catalog),
            Arc::clone(&live),
            Arc::clone(&player),
            Arc::clone(&listen_along),
            db_path.clone(),
            &dataset.report.last_plays,
            live_pace,
            Arc::clone(&wake),
            now_ms,
        );

        let soloist = SoloistManager::demo(db_path.clone());

        live.set_account_profile(Some(sim.account().clone())).await;
        player.publish().await;
        sim.step(now_ms).await;

        Self {
            catalog,
            lists,
            db_path,
            cache_dir,
            live,
            player_hub,
            player,
            listen_along,
            party,
            jam: Arc::new(jam),
            sleep_timer,
            soloist,
            sim,
            art: Arc::new(ArtState {
                registry: dataset.art,
                images: dataset.images,
            }),
            wake,
            jam_relay: None,
        }
    }

    /// Starts a relay for Jams in this process, and friends who come to them.
    pub async fn open_jam_relay(&mut self, shutdown: watch::Receiver<bool>) -> Result<()> {
        let relay_url = run_own_relay(shutdown.clone()).await?;
        tokio::spawn(friends::come_along(
            Arc::clone(&self.jam),
            Arc::clone(&self.catalog),
            relay_url.clone(),
            shutdown,
        ));
        self.jam_relay = Some(relay_url);
        Ok(())
    }

    /// Downloads every cover and artist photo in the background.
    pub fn prefetch_art(&self) -> tokio::task::JoinHandle<()> {
        let urls = self.art.registry.remote_urls();
        tokio::spawn(Arc::clone(&self.art.images).prefetch(urls))
    }

    /// The real dashboard router plus `/demo-art/*`, the short installer addresses and the
    /// demo-only Spotify stand-ins.
    pub fn router(&self, allowed_hosts: AllowedHosts) -> Router {
        self.router_with_token(allowed_hosts, None, None)
    }

    pub fn router_with_token(
        &self,
        allowed_hosts: AllowedHosts,
        api_token: Option<String>,
        relay_until: Option<watch::Receiver<bool>>,
    ) -> Router {
        let embeds = Arc::new(
            EmbedHub::load_from_db(&self.db_path)
                .with_demo_mode(true)
                .with_demo_relay(self.jam_relay.clone())
                .with_local_art(Arc::clone(&self.art) as Arc<dyn crate::web::LocalArtResolver>),
        );
        let token = ApiToken::load_with_db(api_token, &self.db_path);
        let api = build_router_with_options(
            self.db_path.clone(),
            self.cache_dir.clone(),
            Arc::clone(&self.live),
            Arc::clone(&self.player_hub),
            Arc::clone(&self.listen_along),
            RouterOptions {
                allowed_hosts,
                party: Some(Arc::clone(&self.party)),
                jam: Some(Arc::clone(&self.jam)),
                sleep_timer: Some(Arc::clone(&self.sleep_timer)),
                api_token: Some(token),
                embeds: Some(embeds),
                updates: None,
                server_choice: None,
                autostart: None,
                hotkeys: None,
                soloist: Some(Arc::clone(&self.soloist)),
                pictures: Some(PictureStore::demo(&self.db_path)),
                password: None,
                library: Some(Arc::new(DemoLibrary::new(
                    Arc::clone(&self.catalog),
                    Arc::clone(&self.lists),
                    self.db_path.clone(),
                ))),
                dj: Some(Arc::new(DemoDj::new(
                    Arc::clone(&self.catalog),
                    Arc::clone(&self.lists),
                    Arc::clone(&self.player),
                ))),
                relay_until,
            },
        );
        let art_routes = Router::new()
            .route("/demo-art/{kind}/{file}", get(art_handler))
            .with_state(Arc::clone(&self.art));
        let intercept = InterceptState {
            live: Arc::clone(&self.live),
            player: Arc::clone(&self.player),
            listen_along: Arc::clone(&self.listen_along),
            wake: Arc::clone(&self.wake),
        };
        let jam_commands = JamCommands {
            jam: Arc::clone(&self.jam),
            player: Arc::clone(&self.player_hub),
        };
        art_routes
            .merge(install_routes())
            .merge(api)
            .layer(axum::middleware::from_fn_with_state(
                intercept,
                intercept_spotify_calls,
            ))
            .layer(axum::middleware::from_fn_with_state(
                jam_commands,
                player_commands_for_the_room,
            ))
    }
}

/// Short addresses of the one-line installers on the public demo, and the script in
/// `scripts/` each one stands for. The scripts stay on GitHub, where anyone can read them.
const INSTALL_SCRIPTS: [(&str, &str); 4] = [
    ("/install.sh", "install-app.sh"),
    ("/install.ps1", "install-app.ps1"),
    ("/cli.sh", "install.sh"),
    ("/cli.ps1", "install.ps1"),
];

fn install_routes() -> Router {
    INSTALL_SCRIPTS
        .iter()
        .fold(Router::new(), |router, (path, script)| {
            let target =
                format!("https://raw.githubusercontent.com/002love/bside/main/scripts/{script}");
            router.route(path, get(async move || Redirect::temporary(&target)))
        })
}

/// Removes the temporary demo directory when dropped.
struct TempDirGuard(Option<PathBuf>);

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        if let Some(dir) = self.0.take() {
            let _ = std::fs::remove_dir_all(&dir);
        }
    }
}

fn unique_temp_dir() -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or_default();
    std::env::temp_dir().join(format!("bside-demo-{}-{nanos}", std::process::id()))
}

/// Makes sure `db_path` can be (re)generated: missing, or an earlier demo archive.
/// Anything else is refused so a real archive is never overwritten.
pub fn prepare_db_path(db_path: &Path) -> Result<()> {
    if !db_path.exists() {
        return Ok(());
    }
    let is_demo = rusqlite::Connection::open_with_flags(
        db_path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .and_then(|conn| {
        conn.query_row(
            "SELECT 1 FROM schema_meta WHERE key = ?1",
            [DEMO_MARKER_KEY],
            |_| Ok(()),
        )
    })
    .is_ok();
    if !is_demo {
        bail!(
            "{} exists and is not a bside demo archive; refusing to overwrite it. \
             Point --data-dir at an empty directory.",
            db_path.display()
        );
    }
    for suffix in ["", "-wal", "-shm"] {
        let mut p = db_path.as_os_str().to_owned();
        p.push(suffix);
        let p = PathBuf::from(p);
        if p.exists() {
            std::fs::remove_file(&p)
                .with_context(|| format!("Failed to remove previous demo file {}", p.display()))?;
        }
    }
    Ok(())
}

pub async fn run_demo(config: DemoConfig) -> Result<()> {
    let ip: IpAddr = config
        .host
        .parse()
        .with_context(|| format!("Invalid bind host IP address: '{}'", config.host))?;

    let (dir, temp_guard) = match &config.data_dir {
        Some(dir) => (dir.clone(), TempDirGuard(None)),
        None => {
            let dir = unique_temp_dir();
            (dir.clone(), TempDirGuard(Some(dir)))
        }
    };
    std::fs::create_dir_all(&dir)
        .with_context(|| format!("Failed to create demo directory {}", dir.display()))?;
    let db_path = dir.join("history.db");
    // A dedicated folder name the real app never uses, so no real credentials are ever read.
    let cache_dir = dir.join("demo-cache");
    prepare_db_path(&db_path)?;

    let listener = tokio::net::TcpListener::bind(SocketAddr::new(ip, config.port))
        .await
        .with_context(|| {
            format!(
                "Failed to bind demo server on {}:{}",
                config.host, config.port
            )
        })?;
    let addr = listener.local_addr()?;

    println!(
        "Generating demo listening archive (seed {})...",
        config.seed
    );
    let started = std::time::Instant::now();
    let anchor_ms = Utc::now().timestamp_millis();
    let seed = config.seed;
    let gen_path = db_path.clone();
    let mut dataset =
        tokio::task::spawn_blocking(move || generate_dataset(&gen_path, seed, anchor_ms))
            .await
            .context("Demo dataset generation panicked")??;
    // Covers and artist photos outlive the (usually temporary) archive.
    let image_dir = match &config.data_dir {
        Some(dir) => dir.join("demo-images"),
        None => dirs::cache_dir()
            .unwrap_or_else(std::env::temp_dir)
            .join("bside")
            .join("demo-images"),
    };
    dataset.images = Arc::new(RemoteImages::new(Some(image_dir)));
    let summary = format!(
        "{} listeners · {} tracks · {} plays over {} days · {} profile changes",
        dataset.catalog.people.len(),
        dataset.catalog.tracks.len(),
        dataset.report.listens,
        dataset::HISTORY_DAYS,
        dataset.report.profile_events,
    );

    let allowed_host_names: Vec<String> = config
        .allowed_hosts
        .iter()
        .map(str::to_string)
        .collect();
    let party_network = PartyNetworkInfo::from_bind(
        Distribution::detect().into(),
        addr.ip(),
        addr.port(),
        allowed_host_names,
    );
    let mut runtime = DemoRuntime::start_with_network(
        dataset,
        db_path.clone(),
        cache_dir,
        config.live_pace,
        party_network,
    )
    .await;
    let (shutdown_tx, shutdown_rx) = watch::channel(false);
    runtime.open_jam_relay(shutdown_rx.clone()).await?;
    let sim_handle = runtime.sim.spawn(shutdown_rx.clone());
    let prefetch = runtime.prefetch_art();
    let api_token_banner = ApiToken::load_with_db(config.api_token.clone(), &db_path);
    let app = runtime.router_with_token(
        config.allowed_hosts.clone(),
        config.api_token.clone(),
        Some(shutdown_rx.clone()),
    );
    let mut server_shutdown = shutdown_rx;
    let server = tokio::spawn(async move {
        let shutdown = async move {
            if !*server_shutdown.borrow() {
                let _ = server_shutdown.changed().await;
            }
        };
        if let Err(err) = axum::serve(
            listener,
            app.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .with_graceful_shutdown(shutdown)
        .await
        {
            eprintln!("[error] demo server exited with error: {err:#}");
        }
    });

    let display_host = match addr.ip() {
        IpAddr::V4(v4) if v4.is_unspecified() => "127.0.0.1".to_string(),
        IpAddr::V6(v6) if v6.is_unspecified() => "[::1]".to_string(),
        IpAddr::V6(v6) => format!("[{v6}]"),
        IpAddr::V4(v4) => v4.to_string(),
    };
    let url = format!("http://{display_host}:{}", addr.port());
    println!();
    println!("bside demo running at {url}");
    print_allowed_hosts(&config.allowed_hosts);
    print_api_token_status(&api_token_banner);
    println!(
        "Demo mode: no Spotify account. The music is real; every listener and their plays are made up."
    );
    println!(
        "Dataset: {summary} (generated in {:.1}s)",
        started.elapsed().as_secs_f64()
    );
    match &config.data_dir {
        Some(_) => println!("Archive: {} (kept after exit)", db_path.display()),
        None => println!("Archive: temporary, removed on exit"),
    }
    println!("Press Ctrl+C to stop.");

    if config.open_browser
        && let Err(err) = open::that(&url)
    {
        eprintln!("Could not open browser automatically: {err}");
    }

    shutdown_signal().await;
    let _ = shutdown_tx.send(true);
    // Open SSE streams never finish on their own, so don't wait on them forever.
    let _ = tokio::time::timeout(Duration::from_secs(3), server).await;
    let _ = tokio::time::timeout(Duration::from_secs(3), sim_handle).await;
    let _ = tokio::time::timeout(Duration::from_secs(3), shutdown_tx.closed()).await;
    prefetch.abort();
    drop(runtime);
    drop(temp_guard);
    println!("\nbside demo stopped.");
    Ok(())
}
