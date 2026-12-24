//! The account's Crossfade setting.
//!
//! Spotify's apps used to keep it on the device. Now it belongs to the account, and they read it
//! from the internal service asked here. The public Web API has nothing like it, and the player
//! state does not mention it.

use std::time::Duration;

use anyhow::{Context, Result, anyhow};
use librespot_core::session::Session;
use protobuf::CodedOutputStream;

use super::play_history::{Value, post_protobuf, read_fields};

const SETTINGS_ENDPOINT: &str =
    "/playback-settings/spotify.playbacksettings.PlaybackSettingsService/GetSettings";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);

/// `FieldId.CROSSFADE`, whether it is on.
const CROSSFADE: u64 = 10;
/// `FieldId.CROSSFADE_DURATION_MS`.
const CROSSFADE_DURATION_MS: u64 = 11;
/// Where Spotify's slider ends.
const LONGEST_MS: i64 = 12_000;

/// How early songs go over into the next one by the account's setting, 0 if that is off. `None`
/// if Spotify does not say.
pub async fn fetch_crossfade_ms(session: &Session) -> Result<Option<i64>> {
    let request = post_protobuf(session, SETTINGS_ENDPOINT, encode_request()?);
    let answer = tokio::time::timeout(REQUEST_TIMEOUT, request)
        .await
        .map_err(|_| anyhow!("Spotify did not answer the crossfade request in time"))??;
    parse_crossfade_ms(&answer).context("Could not read Spotify's crossfade setting")
}

/// `GetSettingsRequest { requested_setting_fields = 4 }`.
fn encode_request() -> Result<Vec<u8>> {
    let mut body = Vec::new();
    {
        let mut out = CodedOutputStream::vec(&mut body);
        out.write_bytes(4, &[CROSSFADE as u8, CROSSFADE_DURATION_MS as u8])?;
        out.flush()?;
    }
    Ok(body)
}

/// `GetSettingsResponse { user_settings = 3 { id = 1, value = 2 { bool = 2, int = 3 } } }`.
fn parse_crossfade_ms(body: &[u8]) -> Result<Option<i64>> {
    let (mut is_on, mut length_ms) = (None, None);
    read_fields(body, |field, value| {
        let (3, Value::Bytes(setting)) = (field, value) else {
            return Ok(());
        };
        let (mut id, mut switch, mut number) = (0, None, None);
        read_fields(&setting, |field, value| {
            match (field, value) {
                (1, Value::Varint(value)) => id = value,
                (2, Value::Bytes(value)) => read_fields(&value, |field, value| {
                    match (field, value) {
                        (2, Value::Varint(value)) => switch = Some(value != 0),
                        (3, Value::Varint(value)) => number = Some(value as i64),
                        _ => {}
                    }
                    Ok(())
                })?,
                _ => {}
            }
            Ok(())
        })?;
        match id {
            CROSSFADE => is_on = switch,
            CROSSFADE_DURATION_MS => length_ms = number,
            _ => {}
        }
        Ok(())
    })?;
    Ok(match is_on {
        Some(true) => length_ms.map(|ms: i64| ms.clamp(0, LONGEST_MS)),
        Some(false) => Some(0),
        None => None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn message(write: impl FnOnce(&mut CodedOutputStream) -> protobuf::Result<()>) -> Vec<u8> {
        let mut bytes = Vec::new();
        {
            let mut out = CodedOutputStream::vec(&mut bytes);
            write(&mut out).expect("write field");
            out.flush().expect("flush message");
        }
        bytes
    }

    fn setting(id: u64, value: &[u8]) -> Vec<u8> {
        let field = message(|out| {
            out.write_uint64(1, id)?;
            out.write_bytes(2, value)?;
            out.write_int64(3, 1_790_000_000_000)
        });
        message(|out| out.write_bytes(3, &field))
    }

    fn switch(is_on: bool) -> Vec<u8> {
        setting(CROSSFADE, &message(|out| out.write_bool(2, is_on)))
    }

    fn length(ms: i32) -> Vec<u8> {
        setting(CROSSFADE_DURATION_MS, &message(|out| out.write_int32(3, ms)))
    }

    #[test]
    fn the_setting_is_a_switch_and_a_length() {
        let read = |parts: &[Vec<u8>]| parse_crossfade_ms(&parts.concat()).expect("parse");
        assert_eq!(read(&[switch(true), length(5_000)]), Some(5_000));
        assert_eq!(read(&[length(12_000), switch(true)]), Some(12_000));
        assert_eq!(read(&[switch(false), length(5_000)]), Some(0));
        assert_eq!(read(&[switch(false)]), Some(0));
        assert_eq!(read(&[switch(true), length(90_000)]), Some(12_000));

        // Not set, or only half of it.
        assert_eq!(read(&[]), None);
        assert_eq!(read(&[length(5_000)]), None);
        assert_eq!(read(&[switch(true)]), None);
        let gapless = setting(9, &message(|out| out.write_bool(2, true)));
        assert_eq!(read(&[gapless]), None);
    }

    #[test]
    fn a_broken_answer_is_an_error() {
        assert!(parse_crossfade_ms(b"<html>Not found</html>").is_err());
    }

    #[test]
    fn the_request_names_only_the_crossfade() {
        assert_eq!(encode_request().expect("encode"), [0x22, 2, 10, 11]);
    }
}
