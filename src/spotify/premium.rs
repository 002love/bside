//! Accounts without Spotify Premium.
//!
//! librespot does not work with them: as soon as Spotify says what plan the account is on, it logs
//! one error and ends the whole process with `exit(1)`. The dashboard and the desktop app were gone
//! without a word. That error is the only place to step in, so a logger waits for it and unwinds
//! librespot's connection task instead. Tokio keeps the unwinding inside that task.

use std::sync::Once;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use anyhow::{Result, anyhow};
use librespot_core::session::Session;
use tokio::time::Instant;

pub const NEEDS_PREMIUM: &str = "bside needs Spotify Premium, and this account doesn\u{2019}t have it. Sign in with a Premium account.";

/// Spotify sends the plan right after the connection is up. Without an answer, carry on.
const PLAN_WAIT: Duration = Duration::from_secs(5);
const PLAN_CHECK_INTERVAL: Duration = Duration::from_millis(20);

static REFUSALS: AtomicUsize = AtomicUsize::new(0);

struct RefusalListener;

impl log::Log for RefusalListener {
    fn enabled(&self, metadata: &log::Metadata) -> bool {
        metadata.level() == log::Level::Error && metadata.target() == "librespot_core::session"
    }

    fn log(&self, record: &log::Record) {
        if self.enabled(record.metadata()) && is_refusal(&record.args().to_string()) {
            REFUSALS.fetch_add(1, Ordering::SeqCst);
            // Not `panic!`: this is expected and has nothing to print.
            std::panic::resume_unwind(Box::new(NEEDS_PREMIUM));
        }
    }

    fn flush(&self) {}
}

fn is_refusal(message: &str) -> bool {
    message.starts_with("librespot does not support") && message.contains("accounts")
}

/// Started before a session connects, so that the answer cannot be missed.
pub struct PremiumCheck {
    refusals_before: usize,
}

impl PremiumCheck {
    pub fn start() -> Self {
        static INSTALL: Once = Once::new();
        INSTALL.call_once(|| {
            if log::set_logger(&RefusalListener).is_ok() {
                log::set_max_level(log::LevelFilter::Error);
            }
        });
        Self {
            refusals_before: REFUSALS.load(Ordering::SeqCst),
        }
    }

    /// Waits until Spotify has said what plan the account is on. Closes the session if it is not
    /// Premium.
    pub async fn finish(self, session: &Session) -> Result<()> {
        let deadline = Instant::now() + PLAN_WAIT;
        loop {
            if REFUSALS.load(Ordering::SeqCst) > self.refusals_before {
                session.shutdown();
                return Err(anyhow!(NEEDS_PREMIUM));
            }
            if session.get_user_attribute("type").is_some() || Instant::now() >= deadline {
                return Ok(());
            }
            tokio::time::sleep(PLAN_CHECK_INTERVAL).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use librespot_core::config::SessionConfig;

    /// Goes through librespot's own check. If a new version words its error differently, this ends
    /// the test run with exit code 1, the same way it would end bside.
    #[tokio::test]
    async fn an_account_without_premium_is_an_error_and_not_the_end_of_the_process() {
        let check = PremiumCheck::start();
        let session = Session::new(SessionConfig::default(), None);
        let connection = session.clone();
        let task = tokio::spawn(async move {
            connection.set_user_attribute("type", "free");
        });
        assert!(task.await.is_err_and(|err| err.is_panic()));

        let err = check.finish(&session).await.unwrap_err();
        assert_eq!(err.to_string(), NEEDS_PREMIUM);
        assert!(session.is_invalid());

        // The next sign-in, with Premium, is not held back by the one before.
        let check = PremiumCheck::start();
        let session = Session::new(SessionConfig::default(), None);
        session.set_user_attribute("type", "premium");
        check.finish(&session).await.expect("premium account");
        assert!(!session.is_invalid());
    }

    #[tokio::test(start_paused = true)]
    async fn a_plan_that_never_arrives_does_not_block_the_sign_in() {
        let session = Session::new(SessionConfig::default(), None);
        assert!(!is_refusal("Connection to server closed."));
        let started = Instant::now();
        let check = PremiumCheck {
            refusals_before: usize::MAX,
        };
        check.finish(&session).await.expect("carries on");
        assert!(started.elapsed() >= PLAN_WAIT);
    }
}
