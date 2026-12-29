mod commands;
mod watch;

use std::path::PathBuf;

use anyhow::{Context, Result, bail};
use clap::{Parser, Subcommand, ValueEnum};

use crate::service::{self, ServiceConfig};
use crate::spotify::{FriendActivity, TransportPreference};
use crate::web::relay;

#[derive(Parser)]
#[command(
    name = "bside",
    version,
    about = "The flip side of Spotify — self-hosted listening analytics, skip/repeat tracking, and playlist reconstruction via librespot"
)]
struct Cli {
    /// Directory for cached Spotify session credentials
    #[arg(long, global = true)]
    cache_dir: Option<PathBuf>,

    /// Path to SQLite database file
    #[arg(long, global = true)]
    db: Option<PathBuf>,

    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// Authorize with Spotify via browser OAuth (saved locally for future runs)
    Login {
        /// Do not auto-open browser; only print the OAuth URL
        #[arg(long)]
        no_browser: bool,

        /// Custom OAuth redirect URI (default: http://127.0.0.1:8898/login)
        #[arg(long)]
        redirect_uri: Option<String>,
    },

    /// List all friends currently visible in your Spotify Friend Activity
    Friends {
        /// Optional filter by friend name or URI substring
        #[arg(short, long)]
        friend: Vec<String>,

        /// Print raw JSON response from Spotify spclient (for debugging)
        #[arg(long)]
        raw: bool,
    },

    /// Continuously watch Friend Activity (realtime push + polling fallback) and log listens, skips, repeats, sessions, and profile changes
    Watch {
        /// Filter to specific friend(s) by name or Spotify URI (repeatable; omit to log all)
        #[arg(short, long)]
        friend: Vec<String>,

        /// Polling interval in seconds (default 15, minimum 10)
        #[arg(short, long, default_value_t = 15)]
        interval: u64,

        /// Profile sync interval in seconds (default 1800, 0 to disable)
        #[arg(long, default_value_t = 1800)]
        profile_interval: u64,

        /// Maximum consecutive timer-inferred repeat cycles per continuous track play (0 = disabled, recommended)
        #[arg(long, default_value_t = 0)]
        max_inferred_repeats: u32,

        /// Transport mode: auto (Dealer WS -> Mercury -> HTTP poll), dealer, mercury, or poll
        #[arg(long, value_enum, default_value_t = TransportArg::Auto)]
        transport: TransportArg,

        /// Log raw Dealer/Mercury push messages to stderr for protocol debugging
        #[arg(long)]
        debug_push: bool,
    },

    /// Show stored friend profiles, public playlists, and recently played artists
    Profiles {
        /// Filter by friend name or URI substring
        #[arg(short, long)]
        friend: Option<String>,

        /// Fetch fresh profile snapshots from Spotify before displaying
        #[arg(long)]
        refresh: bool,
    },

    /// Show chronological changelog of friend profile and playlist changes
    Changes {
        /// Filter by friend name or URI substring
        #[arg(short, long)]
        friend: Option<String>,

        /// Only show changes from the last N days
        #[arg(short, long)]
        days: Option<i64>,

        /// Maximum number of events to show
        #[arg(short, long, default_value_t = 30)]
        limit: usize,
    },

    /// List all discovered listening contexts (Liked Songs, private/public playlists, albums, artists)
    Contexts {
        /// Filter by friend name or URI substring
        #[arg(short, long)]
        friend: Option<String>,

        /// Only show private contexts (Liked Songs and inaccessible private playlists)
        #[arg(long)]
        private_only: bool,
    },

    /// Rebuild a hidden/private playlist or Liked Songs collection from logged listens
    Rebuild {
        /// Filter by friend name or URI substring
        #[arg(short, long)]
        friend: Option<String>,

        /// Context name, URI, or type substring (e.g. "liked_songs", playlist URI, or playlist name)
        #[arg(short, long)]
        context: String,

        /// Output format
        #[arg(long, value_enum, default_value_t = RebuildFormat::Table)]
        format: RebuildFormat,

        /// Output file path (prints to stdout if omitted)
        #[arg(short, long)]
        out: Option<PathBuf>,
    },

    /// Show rich listening statistics, streaks, charts, and 7x24 activity heatmap
    Stats {
        /// Filter by friend name or URI substring
        #[arg(short, long)]
        friend: Option<String>,

        /// Only include listens from the last N days
        #[arg(short, long)]
        days: Option<i64>,
    },

    /// Analyze friend taste overlap, compatibility scores, and trendsetters
    Overlap {
        /// Only include listens from the last N days
        #[arg(short, long)]
        days: Option<i64>,

        /// Filter to specific friend(s) by name or Spotify URI (repeatable)
        #[arg(short, long)]
        friend: Vec<String>,
    },

    /// Show each friend's genre taste map built from cached Spotify artist genres
    Genres {
        /// Only include listens from the last N days
        #[arg(short, long)]
        days: Option<i64>,

        /// Filter to specific friend(s) by name or Spotify URI (repeatable)
        #[arg(short, long)]
        friend: Vec<String>,

        /// Fetch genres for artists that are missing or stale before displaying
        #[arg(long)]
        refresh: bool,
    },

    /// Show logged listening history from SQLite
    History {
        /// Filter by friend name or URI substring
        #[arg(short, long)]
        friend: Option<String>,

        /// Only show listens from the last N days
        #[arg(short, long)]
        days: Option<i64>,

        /// Maximum number of rows to show
        #[arg(short, long, default_value_t = 30)]
        limit: usize,
    },

    /// Export listening history to CSV or JSON
    Export {
        /// Output format
        #[arg(short, long, value_enum, default_value_t = ExportFormat::Csv)]
        format: ExportFormat,

        /// Output file path (prints to stdout if omitted)
        #[arg(short, long)]
        out: Option<PathBuf>,

        /// Filter by friend name or URI substring
        #[arg(short = 'F', long)]
        friend: Option<String>,

        /// Only include listens from the last N days
        #[arg(short, long)]
        days: Option<i64>,
    },

    /// Repair duplicate listens and false-positive skip flags in the SQLite database
    Repair,

    /// Manage the background watch daemon (macOS launchd, Linux systemd, Windows Task Scheduler)
    Service {
        #[command(subcommand)]
        action: ServiceAction,
    },

    /// Replace this program with the newest release
    Update {
        /// Only say whether there is a newer version
        #[arg(long)]
        check: bool,
    },

    /// Launch the embedded local web dashboard
    Ui {
        /// Bind host address (default: 127.0.0.1)
        #[arg(long, default_value = "127.0.0.1")]
        host: String,

        /// Port to listen on (default: 8787)
        #[arg(long, default_value_t = 8787)]
        port: u16,

        /// Do not auto-open the dashboard in your default browser
        #[arg(long)]
        no_open: bool,

        /// Live feed polling interval in seconds (default 15, minimum 10)
        #[arg(long, default_value_t = 15)]
        poll_interval: u64,

        /// Disable live Spotify connection; read SQLite archive only
        #[arg(long)]
        offline: bool,

        /// Do not write live feed listens into SQLite from the UI process
        #[arg(long)]
        no_log: bool,

        /// Transport mode: auto (Dealer WS -> Mercury -> HTTP poll), dealer, mercury, or poll
        #[arg(long, value_enum, default_value_t = TransportArg::Auto)]
        transport: TransportArg,

        /// Log raw Dealer/Mercury push messages to stderr for protocol debugging
        #[arg(long)]
        debug_push: bool,

        /// Also accept this host name, e.g. of a reverse proxy (repeatable or comma-separated). localhost, IP addresses, Tailscale names and this computer's own name always work.
        #[arg(
            long = "allow-host",
            value_name = "HOST",
            env = "BSIDE_ALLOWED_HOSTS",
            value_delimiter = ',',
            value_parser = crate::web::normalize_allowed_host
        )]
        allow_host: Vec<String>,

        /// Optional Bearer API token for remote native clients (also configurable via BSIDE_API_TOKEN)
        #[arg(long = "api-token", value_name = "TOKEN", env = "BSIDE_API_TOKEN")]
        api_token: Option<String>,

        /// Never ask GitHub whether a newer bside is out
        #[arg(
            long,
            env = "BSIDE_NO_UPDATE_CHECK",
            value_parser = clap::builder::FalseyValueParser::new()
        )]
        no_update_check: bool,
    },

    /// Manage the password of the dashboard
    Password {
        #[command(subcommand)]
        action: PasswordAction,
    },

    /// Try the dashboard without a Spotify account: real UI and API over a made-up friend circle listening to real albums, with a simulated live feed
    Demo {
        /// Bind host address (default: 127.0.0.1; use 0.0.0.0 inside containers)
        #[arg(long, default_value = "127.0.0.1")]
        host: String,

        /// Port to listen on (default: 8787)
        #[arg(long, default_value_t = 8787)]
        port: u16,

        /// Do not auto-open the dashboard in your default browser
        #[arg(long)]
        no_open: bool,

        /// Seed for the generated history (same seed, same listening history)
        #[arg(long, default_value_t = crate::demo::DEFAULT_SEED)]
        seed: u64,

        /// Keep the generated archive in this directory instead of a temporary one (only ever overwrites an earlier demo archive)
        #[arg(long)]
        data_dir: Option<PathBuf>,

        /// Live activity pace multiplier: higher means more skips, pauses and friends tuning in
        #[arg(long, default_value_t = 1.0)]
        live_pace: f64,

        /// Also accept this host name, e.g. of a reverse proxy (repeatable or comma-separated). localhost, IP addresses, Tailscale names and this computer's own name always work.
        #[arg(
            long = "allow-host",
            value_name = "HOST",
            env = "BSIDE_ALLOWED_HOSTS",
            value_delimiter = ',',
            value_parser = crate::web::normalize_allowed_host
        )]
        allow_host: Vec<String>,

        /// Optional Bearer API token for remote native clients (also configurable via BSIDE_API_TOKEN)
        #[arg(long = "api-token", value_name = "TOKEN", env = "BSIDE_API_TOKEN")]
        api_token: Option<String>,
    },

    /// Run a public server that draws README cards for people whose bside GitHub cannot reach, and lets guests into their parties (keeps only the latest state of the cards, in its own database; see --db)
    #[command(args_conflicts_with_subcommands = true)]
    Relay {
        /// Bind host address (default: 127.0.0.1; put a TLS-terminating proxy in front)
        #[arg(long, default_value = "127.0.0.1")]
        host: std::net::IpAddr,

        /// Port to listen on (default: 8790)
        #[arg(long, default_value_t = 8790)]
        port: u16,

        /// Trust this header for visitor addresses, e.g. CF-Connecting-IP behind Cloudflare. Only set it when every request comes through that proxy: anyone who reaches the relay directly could forge it and skip the limits.
        #[arg(
            long,
            value_name = "HEADER",
            env = "BSIDE_RELAY_CLIENT_IP_HEADER",
            value_parser = parse_header_name
        )]
        client_ip_header: Option<axum::http::HeaderName>,

        /// Slots the relay has room for (one per registered bside)
        #[arg(long, default_value_t = 10_000)]
        max_slots: usize,

        /// Parties the relay hosts at the same time (0 turns them off)
        #[arg(long, default_value_t = relay::DEFAULT_MAX_ROOMS)]
        max_rooms: usize,

        #[command(subcommand)]
        action: Option<RelayAction>,
    },
}

#[derive(Subcommand)]
enum PasswordAction {
    /// Remove a forgotten password (works while the dashboard runs)
    Reset,
}

#[derive(Subcommand)]
enum RelayAction {
    /// Take someone's cards down and refuse their updates (works while the relay runs)
    Block {
        /// The part after /cards/ in the card address
        badge_id: String,
    },

    /// Accept updates from a blocked slot again
    Unblock {
        /// The part after /cards/ in the card address
        badge_id: String,
    },
}

fn parse_header_name(raw: &str) -> Result<axum::http::HeaderName, String> {
    raw.trim()
        .parse()
        .map_err(|_| format!("'{raw}' is not a header name"))
}

#[derive(Subcommand)]
enum ServiceAction {
    /// Install, enable, and start the background watch service
    Install {
        /// Filter to specific friend(s) by name or Spotify URI (repeatable; omit to log all)
        #[arg(short, long)]
        friend: Vec<String>,

        /// Polling interval in seconds (default 15, minimum 10)
        #[arg(short, long, default_value_t = 15)]
        interval: u64,

        /// Profile sync interval in seconds (default 1800, 0 to disable)
        #[arg(long, default_value_t = 1800)]
        profile_interval: u64,

        /// Maximum consecutive timer-inferred repeat cycles per continuous track play (0 = disabled, recommended)
        #[arg(long, default_value_t = 0)]
        max_inferred_repeats: u32,
    },

    /// Stop and remove the background watch service
    Uninstall,

    /// Start the installed background watch service
    Start,

    /// Stop the running background watch service
    Stop,

    /// Restart the background watch service if it is running
    Restart,

    /// Show the current status of the background watch service
    Status,

    /// Show recent log output from the background watch service
    Logs {
        /// Number of trailing log lines to display
        #[arg(short = 'n', long, default_value_t = 50)]
        lines: usize,
    },
}

#[derive(Clone, Copy, ValueEnum)]
pub(super) enum TransportArg {
    Auto,
    Dealer,
    Mercury,
    Poll,
}

impl From<TransportArg> for TransportPreference {
    fn from(arg: TransportArg) -> Self {
        match arg {
            TransportArg::Auto => TransportPreference::Auto,
            TransportArg::Dealer => TransportPreference::Dealer,
            TransportArg::Mercury => TransportPreference::Mercury,
            TransportArg::Poll => TransportPreference::Poll,
        }
    }
}

#[derive(Clone, Copy, ValueEnum)]
pub(super) enum ExportFormat {
    Csv,
    Json,
}

#[derive(Clone, Copy, ValueEnum)]
pub(super) enum RebuildFormat {
    Table,
    Urls,
    M3u8,
    Csv,
    Json,
}

fn default_data_dir() -> PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("bside")
}

fn resolve_cache_dir(arg: Option<PathBuf>) -> PathBuf {
    arg.unwrap_or_else(|| default_data_dir().join("cache"))
}

fn resolve_db_path(arg: Option<PathBuf>) -> PathBuf {
    arg.unwrap_or_else(|| default_data_dir().join("history.db"))
}

pub(super) fn format_context_badge(item: &FriendActivity) -> String {
    let ctx_name = item.context_name();
    let ctx_uri = item.context_uri();
    let is_private = item.is_private_context();
    let owner = item.context_owner();

    let label = match (ctx_name, ctx_uri) {
        (Some(name), _) => name.to_string(),
        (None, Some(uri)) if is_private => format!("Private Playlist ({uri})"),
        (None, Some(uri)) => uri.to_string(),
        (None, None) => return String::new(),
    };

    let mut details = Vec::new();
    if is_private {
        details.push("PRIVATE".to_string());
    }
    if let Some(o) = owner {
        details.push(format!("by {o}"));
    }

    if details.is_empty() {
        format!(" [{label}]")
    } else {
        format!(" [{label} ({})]", details.join(", "))
    }
}

pub async fn run() -> Result<()> {
    let cli = Cli::parse();
    let cache_dir = resolve_cache_dir(cli.cache_dir.clone());
    let db_path = resolve_db_path(cli.db.clone());

    match cli.command {
        Commands::Login {
            no_browser,
            redirect_uri,
        } => commands::run_login(&cache_dir, no_browser, redirect_uri).await?,

        Commands::Friends { friend, raw } => commands::run_friends(&cache_dir, friend, raw).await?,

        Commands::Watch {
            friend,
            interval,
            profile_interval,
            max_inferred_repeats,
            transport,
            debug_push,
        } => {
            watch::run_watch(
                &cache_dir,
                &db_path,
                friend,
                interval,
                profile_interval,
                max_inferred_repeats,
                transport.into(),
                debug_push,
            )
            .await?
        }

        Commands::Profiles { friend, refresh } => {
            commands::run_profiles(&cache_dir, &db_path, friend, refresh).await?
        }

        Commands::Changes {
            friend,
            days,
            limit,
        } => commands::run_changes(&db_path, friend, days, limit)?,

        Commands::Contexts {
            friend,
            private_only,
        } => commands::run_contexts(&db_path, friend, private_only)?,

        Commands::Rebuild {
            friend,
            context,
            format,
            out,
        } => commands::run_rebuild(&db_path, friend, context, format, out)?,

        Commands::Stats { friend, days } => commands::run_stats(&db_path, friend, days)?,

        Commands::Overlap { days, friend } => commands::run_overlap(&db_path, days, friend)?,

        Commands::Genres {
            days,
            friend,
            refresh,
        } => commands::run_genres(&cache_dir, &db_path, days, friend, refresh).await?,

        Commands::History {
            friend,
            days,
            limit,
        } => commands::run_history(&db_path, friend, days, limit)?,

        Commands::Export {
            format,
            out,
            friend,
            days,
        } => commands::run_export(&db_path, format, out, friend, days)?,

        Commands::Repair => commands::run_repair(&db_path)?,

        Commands::Service { action } => match action {
            ServiceAction::Install {
                friend,
                interval,
                profile_interval,
                max_inferred_repeats,
            } => {
                let binary_path = std::env::current_exe()
                    .context("Failed to determine path to current bside executable")?;
                let config = ServiceConfig {
                    binary_path,
                    cache_dir: cli.cache_dir,
                    db_path: cli.db,
                    log_path: service::default_log_path(),
                    friends: friend,
                    interval,
                    profile_interval,
                    max_inferred_repeats,
                };
                service::install(&config, &cache_dir)?;
            }
            ServiceAction::Uninstall => service::uninstall()?,
            ServiceAction::Start => service::start()?,
            ServiceAction::Stop => service::stop()?,
            ServiceAction::Restart => service::restart()?,
            ServiceAction::Status => service::status()?,
            ServiceAction::Logs { lines } => service::logs(&service::default_log_path(), lines)?,
        },

        Commands::Update { check } => crate::update::cli::run(check).await?,

        Commands::Ui {
            host,
            port,
            no_open,
            poll_interval,
            offline,
            no_log,
            transport,
            debug_push,
            allow_host,
            api_token,
            no_update_check,
        } => {
            let config = crate::web::UiConfig {
                cache_dir,
                db_path,
                host,
                port,
                open_browser: !no_open,
                poll_interval_secs: poll_interval,
                offline,
                log_to_db: !no_log,
                transport: transport.into(),
                debug_push,
                allowed_hosts: crate::web::AllowedHosts::new(allow_host)
                    .map_err(anyhow::Error::msg)?,
                api_token,
                distribution: crate::update::Distribution::detect(),
                no_update_check,
                autostart: None,
                hotkeys: None,
                password: true,
                keep_port: false,
            };
            crate::web::run_server(config).await?
        }

        Commands::Password {
            action: PasswordAction::Reset,
        } => {
            if crate::web::reset_password(&db_path)? {
                println!("Password removed. Open the dashboard and set a new one in Settings.");
            } else {
                println!("There is no password in {}.", db_path.display());
            }
        }

        Commands::Demo {
            host,
            port,
            no_open,
            seed,
            data_dir,
            live_pace,
            allow_host,
            api_token,
        } => {
            if cli.db.is_some() || cli.cache_dir.is_some() {
                eprintln!("note: --db and --cache-dir are ignored in demo mode (see --data-dir)");
            }
            crate::demo::run_demo(crate::demo::DemoConfig {
                host,
                port,
                open_browser: !no_open,
                seed,
                data_dir,
                live_pace,
                allowed_hosts: crate::web::AllowedHosts::new(allow_host)
                    .map_err(anyhow::Error::msg)?,
                api_token,
            })
            .await?
        }

        Commands::Relay {
            host,
            port,
            client_ip_header,
            max_slots,
            max_rooms,
            action,
        } => {
            // Never the default archive: a relay has nothing to do with the operator's own plays.
            let db_path = cli.db.unwrap_or_else(relay::default_db_path);
            let block = |badge_id: &str, blocked| -> Result<()> {
                if !relay::Store::open(&db_path, max_slots)?.set_blocked(badge_id, blocked)? {
                    bail!("There is no slot {badge_id} in {}", db_path.display());
                }
                Ok(())
            };
            match action {
                Some(RelayAction::Block { badge_id }) => {
                    block(&badge_id, true)?;
                    println!("Blocked {badge_id}.");
                }
                Some(RelayAction::Unblock { badge_id }) => {
                    block(&badge_id, false)?;
                    println!("Unblocked {badge_id}. Its cards return with the next update.");
                }
                None => {
                    relay::run_relay(relay::RelayConfig {
                        host,
                        port,
                        db_path,
                        max_slots,
                        max_rooms,
                        client_ip_header,
                    })
                    .await?
                }
            }
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ui_allow_hosts(args: &[&str]) -> Result<Vec<String>, clap::Error> {
        let cli = Cli::try_parse_from([&["bside", "ui"], args].concat())?;
        match cli.command {
            Commands::Ui { allow_host, .. } => Ok(allow_host),
            _ => unreachable!("parsed the ui subcommand"),
        }
    }

    #[test]
    fn test_allow_host_flag_is_repeatable_comma_separated_and_normalized() {
        let hosts = ui_allow_hosts(&[
            "--allow-host",
            "Bside.Tail1234.ts.net.,my-pc",
            "--allow-host",
            "nas.lan",
        ])
        .expect("valid --allow-host values");
        assert_eq!(hosts, ["bside.tail1234.ts.net", "my-pc", "nas.lan"]);
    }

    #[test]
    fn test_update_and_service_restart_parse() {
        let parse = |args: &[&str]| Cli::try_parse_from(args).map(|cli| cli.command);
        assert!(matches!(
            parse(&["bside", "update"]),
            Ok(Commands::Update { check: false })
        ));
        assert!(matches!(
            parse(&["bside", "update", "--check"]),
            Ok(Commands::Update { check: true })
        ));
        assert!(matches!(
            parse(&["bside", "service", "restart"]),
            Ok(Commands::Service {
                action: ServiceAction::Restart
            })
        ));
    }
}
