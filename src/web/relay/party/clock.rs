//! How far the relay's clock is from ours. Everyone in a Jam knows that of their own, so a time
//! from the host means the same for all of them.

use std::time::{Duration, Instant};

use chrono::Utc;
use serde::{Deserialize, Serialize};
use tokio::sync::watch;
use tokio::task::JoinHandle;

use super::PARTY_API_PATH;
use crate::jam::clock::{JumpDetector, Sample, offset_ms};
use crate::web::relay::read_capped;

/// Questions per measurement. The fastest answer counts, and the first one may have to open a
/// connection.
const QUESTIONS: usize = 6;
const QUESTION_GAP: Duration = Duration::from_millis(80);
const ANSWER_TIMEOUT: Duration = Duration::from_secs(4);
const MEASURE_AGAIN_AFTER: Duration = Duration::from_secs(60);
const RETRY_AFTER: Duration = Duration::from_secs(5);
/// How often we look whether the computer slept.
const LOOK_EVERY: Duration = Duration::from_secs(2);
const MAX_ANSWER_BYTES: usize = 200;

/// What the relay answers.
#[derive(Serialize, Deserialize)]
pub struct Now {
    pub now_ms: i64,
}

/// Measures again and again for as long as it exists.
pub struct RelayClock {
    offset_ms: watch::Receiver<Option<i64>>,
    jumps: watch::Receiver<u32>,
    task: JoinHandle<()>,
}

impl Drop for RelayClock {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl RelayClock {
    pub fn keep(http: reqwest::Client, relay_url: &str) -> Self {
        let url = format!("{relay_url}{PARTY_API_PATH}/clock");
        let (offset_sender, offset_ms) = watch::channel(None);
        let (jump_sender, jumps) = watch::channel(0);
        let task = tokio::spawn(async move {
            let mut jumps = JumpDetector::new(Instant::now(), Utc::now().timestamp_millis());
            loop {
                let measured = measure(&http, &url).await;
                if measured.is_some() {
                    offset_sender.send_replace(measured);
                }
                let wait = match measured {
                    Some(_) => MEASURE_AGAIN_AFTER,
                    None => RETRY_AFTER,
                };
                let until = Instant::now() + wait;
                while Instant::now() < until {
                    tokio::time::sleep(LOOK_EVERY).await;
                    if jumps.has_jumped(Instant::now(), Utc::now().timestamp_millis()) {
                        jump_sender.send_modify(|count| *count += 1);
                        break;
                    }
                }
            }
        });
        Self {
            offset_ms,
            jumps,
            task,
        }
    }

    /// What to add to our time to get the relay's.
    pub fn offset_ms(&self) -> Option<i64> {
        *self.offset_ms.borrow()
    }

    pub fn offsets(&self) -> watch::Receiver<Option<i64>> {
        self.offset_ms.clone()
    }

    /// Changes when the computer has slept or its clock was set.
    pub fn jumps(&self) -> watch::Receiver<u32> {
        self.jumps.clone()
    }
}

async fn measure(http: &reqwest::Client, url: &str) -> Option<i64> {
    let mut samples = Vec::new();
    for _ in 0..QUESTIONS {
        samples.extend(ask(http, url).await);
        if samples.is_empty() {
            return None;
        }
        tokio::time::sleep(QUESTION_GAP).await;
    }
    offset_ms(&samples)
}

async fn ask(http: &reqwest::Client, url: &str) -> Option<Sample> {
    let asked_ms = Utc::now().timestamp_millis();
    let answer = async {
        let response = http.get(url).send().await.ok()?;
        let response = response.error_for_status().ok()?;
        let answered_ms = Utc::now().timestamp_millis();
        let body = read_capped(response, MAX_ANSWER_BYTES).await?;
        let Now { now_ms } = serde_json::from_slice(&body).ok()?;
        Some(Sample {
            asked_ms,
            theirs_ms: now_ms,
            answered_ms,
        })
    };
    tokio::time::timeout(ANSWER_TIMEOUT, answer).await.ok()?
}
