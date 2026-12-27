//! Small facts that Spotify keeps next to a song or a playlist: how fast a song is and in which
//! key, whether there is a Smart Shuffle for a playlist, and whether its songs are mixed.
//!
//! One request asks about many things at once.

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use anyhow::{Result, anyhow};
use librespot_core::session::Session;
use librespot_protocol::extended_metadata::{
    BatchedEntityRequest, BatchedExtensionResponse, EntityRequest, ExtensionQuery,
};
use protobuf::EnumOrUnknown;

use super::play_history::{Value, read_fields};
use crate::library::model::SongKey;

/// `ExtensionKind.SMART_SHUFFLE`.
const SMART_SHUFFLE: i32 = 86;
/// `ExtensionKind.AUTO_LENS`, which lists lenses like `"mix"` applied automatically.
const AUTO_LENS: i32 = 170;
/// `ExtensionKind.AUDIO_ATTRIBUTES_V2`, newer than the list that librespot has.
const AUDIO_ATTRIBUTES: i32 = 222;
/// `ExtensionKind` of `MixState`, which is newer as well.
const MIX_STATE: i32 = 225;
/// `ExtensionKind.MIXABILITY_TRAIT`: whether Spotify allows mixing this playlist at all.
const MIXABILITY_TRAIT: i32 = 235;
/// None of them is worth waiting for longer.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(6);

/// Whether Spotify can mix songs of its own into a playlist.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SmartShuffle {
    pub is_offered: bool,
    /// The playlist that is played instead. Liked Songs have one, because they are none.
    pub plays_as: Option<String>,
}

/// How a song sounds next to others.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Tuning {
    pub bpm: Option<u16>,
    pub key: Option<SongKey>,
}

pub async fn fetch_smart_shuffle(session: &Session, context_uri: &str) -> Result<SmartShuffle> {
    let asked = [context_uri.to_string()];
    let answers = fetch(session, SMART_SHUFFLE, &asked).await?;
    answers
        .get(context_uri)
        .map_or_else(|| Ok(SmartShuffle::default()), |answer| parse_smart_shuffle(answer))
}

/// Without the songs for which something went wrong at Spotify. Those it does not know have an empty
/// tuning.
pub(super) async fn fetch_tunings(
    session: &Session,
    song_uris: &[String],
) -> Result<HashMap<String, Tuning>> {
    let answers = fetch(session, AUDIO_ATTRIBUTES, song_uris).await?;
    Ok(answers
        .into_iter()
        .filter_map(|(uri, answer)| Some((uri, parse_tuning(&answer).ok()?)))
        .collect())
}

/// What Spotify's extended metadata says about Mix on a playlist.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) struct PlaylistMix {
    /// Whether the songs currently flow into each other (`MixState` 225 or `"mix"` in `AutoLens` 170).
    pub is_mixed: bool,
    /// Whether Spotify allows mixing this playlist (`MixabilityTrait` 235).
    pub is_mixable: bool,
}

/// Whether the songs of a playlist flow into each other and whether Spotify allows mixing it.
pub(super) async fn fetch_playlist_mix(
    session: &Session,
    playlist_uri: &str,
) -> Result<PlaylistMix> {
    let asked = [playlist_uri.to_string()];
    let answer = fetch_batch(session, &[MIX_STATE, AUTO_LENS, MIXABILITY_TRAIT], &asked).await?;
    playlist_mix_in(&answer, playlist_uri)
}

/// Whether the songs of a playlist flow into each other. Own playlists keep that in `MixState`
/// (225), while auto-mixed playlists apply the `"mix"` lens via `AutoLens` (170).
pub(super) async fn fetch_is_mixed(session: &Session, playlist_uri: &str) -> Result<bool> {
    let asked = [playlist_uri.to_string()];
    let answer = fetch_batch(session, &[MIX_STATE, AUTO_LENS], &asked).await?;
    is_mixed_in(&answer, playlist_uri)
}

fn playlist_mix_in(answer: &BatchedExtensionResponse, playlist_uri: &str) -> Result<PlaylistMix> {
    let is_mixed = is_mixed_in(answer, playlist_uri)?;
    let asked = [playlist_uri.to_string()];
    let is_mixable = is_mixed
        || read_answers(answer, MIXABILITY_TRAIT, &asked)
            .and_then(|found| {
                found
                    .get(playlist_uri)
                    .map_or(Ok(false), |body| parse_bool_field(body))
            })
            .unwrap_or(false);
    Ok(PlaylistMix {
        is_mixed,
        is_mixable,
    })
}

fn is_mixed_in(answer: &BatchedExtensionResponse, playlist_uri: &str) -> Result<bool> {
    let asked = [playlist_uri.to_string()];
    let mix_state = read_answers(answer, MIX_STATE, &asked).and_then(|found| {
        found
            .get(playlist_uri)
            .map_or(Ok(false), |body| parse_bool_field(body))
    });
    let auto_lens = read_answers(answer, AUTO_LENS, &asked).and_then(|found| {
        found
            .get(playlist_uri)
            .map_or(Ok(false), |body| parse_auto_lens_has_mix(body))
    });
    match (mix_state, auto_lens) {
        (Ok(true), _) | (_, Ok(true)) => Ok(true),
        (Ok(false), Ok(false)) => Ok(false),
        (Err(err), _) | (_, Err(err)) => Err(err),
    }
}

/// What Spotify says about each of them. See `read_answers`.
async fn fetch(session: &Session, kind: i32, uris: &[String]) -> Result<HashMap<String, Vec<u8>>> {
    let answer = fetch_batch(session, &[kind], uris).await?;
    read_answers(&answer, kind, uris)
}

async fn fetch_batch(
    session: &Session,
    kinds: &[i32],
    uris: &[String],
) -> Result<BatchedExtensionResponse> {
    let entity_request = uris
        .iter()
        .map(|uri| EntityRequest {
            entity_uri: uri.clone(),
            query: kinds
                .iter()
                .map(|&kind| ExtensionQuery {
                    extension_kind: EnumOrUnknown::from_i32(kind),
                    ..Default::default()
                })
                .collect(),
            ..Default::default()
        })
        .collect();
    let request = BatchedEntityRequest {
        entity_request,
        ..Default::default()
    };
    let answer = session.spclient().get_extended_metadata(request);
    tokio::time::timeout(REQUEST_TIMEOUT, answer)
        .await
        .map_err(|_| anyhow!("Spotify did not answer in time"))?
        .map_err(Into::into)
}

/// The answers about `uris`. Empty where Spotify knows nothing, and left out where something went
/// wrong there, so that nobody takes that for an answer. It fails if that is so for all of them.
fn read_answers(
    answer: &BatchedExtensionResponse,
    kind: i32,
    uris: &[String],
) -> Result<HashMap<String, Vec<u8>>> {
    let is_failure = |status: i32| status == 429 || status >= 500;
    let mut found = HashMap::new();
    let mut failed = HashSet::new();
    let lists = answer.extended_metadata.iter();
    for list in lists.filter(|list| list.extension_kind.value() == kind) {
        if is_failure(list.header.provider_error_status) {
            failed.extend(uris.iter().cloned());
        }
        for one in &list.extension_data {
            let status = one.header.status_code;
            if is_failure(status) {
                failed.insert(one.entity_uri.clone());
            } else if let (0 | 200, Some(answer)) = (status, one.extension_data.as_ref()) {
                found.insert(one.entity_uri.clone(), answer.value.clone());
            }
        }
    }
    for uri in uris.iter().filter(|uri| !failed.contains(*uri)) {
        found.entry(uri.clone()).or_default();
    }
    if found.is_empty() && !failed.is_empty() {
        return Err(anyhow!("Something went wrong at Spotify"));
    }
    Ok(found)
}

/// `SmartShuffle { enabled = 1, uri = 2 }`.
fn parse_smart_shuffle(body: &[u8]) -> Result<SmartShuffle> {
    let mut found = SmartShuffle::default();
    read_fields(body, |field, value| {
        match (field, value) {
            (1, Value::Varint(value)) => found.is_offered = value != 0,
            (2, Value::Bytes(uri)) if !uri.is_empty() => {
                found.plays_as = Some(String::from_utf8(uri)?);
            }
            _ => {}
        }
        Ok(())
    })?;
    Ok(found)
}

/// `MixState { is_mixed = 1 }` and `MixabilityTrait { allow_mixing = 1 }`.
fn parse_bool_field(body: &[u8]) -> Result<bool> {
    let mut flag = false;
    read_fields(body, |field, value| {
        if let (1, Value::Varint(value)) = (field, value) {
            flag = value != 0;
        }
        Ok(())
    })?;
    Ok(flag)
}

/// `AutoLens { repeated string lenses_to_apply = 1 }`.
fn parse_auto_lens_has_mix(body: &[u8]) -> Result<bool> {
    let mut has_mix = false;
    read_fields(body, |field, value| {
        if let (1, Value::Bytes(lens)) = (field, value)
            && lens == b"mix"
        {
            has_mix = true;
        }
        Ok(())
    })?;
    Ok(has_mix)
}

/// `AudioAttributes { double bpm = 1, Key key = 2 { key = 1, mode = 2, CamelotKey = 3 } }`.
fn parse_tuning(body: &[u8]) -> Result<Tuning> {
    let mut found = Tuning::default();
    read_fields(body, |field, value| {
        match (field, value) {
            (1, Value::Double(bpm)) => {
                found.bpm = Some(bpm.round() as u16).filter(|bpm| *bpm > 0);
            }
            (2, Value::Bytes(key)) => found.key = parse_key(&key)?,
            _ => {}
        }
        Ok(())
    })?;
    Ok(found)
}

fn parse_key(body: &[u8]) -> Result<Option<SongKey>> {
    const MINOR: u64 = 1;
    let (mut note, mut is_minor) = (String::new(), false);
    let (mut camelot, mut color) = (String::new(), String::new());
    read_fields(body, |field, value| {
        match (field, value) {
            (1, Value::Bytes(text)) => note = String::from_utf8(text)?,
            (2, Value::Varint(mode)) => is_minor = mode == MINOR,
            // `CamelotKey { value = 1, color = 2 }`.
            (3, Value::Bytes(place)) => read_fields(&place, |field, value| {
                match (field, value) {
                    (1, Value::Bytes(text)) => camelot = String::from_utf8(text)?,
                    (2, Value::Bytes(text)) => color = String::from_utf8(text)?,
                    _ => {}
                }
                Ok(())
            })?,
            _ => {}
        }
        Ok(())
    })?;
    let is_color = color.len() == 7
        && color.starts_with('#')
        && color[1..].chars().all(|letter| letter.is_ascii_hexdigit());
    // The page puts the color into a style.
    if note.is_empty() || camelot.is_empty() || !is_color {
        return Ok(None);
    }
    let note = note.replace('#', "♯").replace('b', "♭");
    Ok(Some(SongKey {
        name: if is_minor { format!("{note}m") } else { note },
        camelot,
        color,
    }))
}

#[cfg(test)]
mod tests {
    use librespot_protocol::entity_extension_data::EntityExtensionData;
    use librespot_protocol::extended_metadata::EntityExtensionDataArray;

    use super::*;

    fn bytes(hex: &str) -> Vec<u8> {
        let digits = hex.as_bytes().chunks(2);
        digits
            .map(|pair| {
                let pair = std::str::from_utf8(pair).expect("text");
                u8::from_str_radix(pair, 16).expect("hex")
            })
            .collect()
    }

    #[test]
    fn a_song_has_a_tempo_and_a_key() {
        // As Spotify answered it.
        let song = parse_tuning(&bytes(
            "0900000040a340524012150a02432310021a0d0a023342120723383666323465",
        ))
        .expect("readable");
        assert_eq!(song.bpm, Some(73));
        assert_eq!(
            song.key,
            Some(SongKey {
                name: "C♯".to_string(),
                camelot: "3B".to_string(),
                color: "#86f24e".to_string(),
            })
        );
        assert_eq!(parse_tuning(&[]).expect("readable"), Tuning::default());
    }

    #[test]
    fn a_key_can_be_minor_or_flat() {
        let key = |note: &str, mode: u8, color: &str| {
            let mut place = vec![0x0a, 2, b'1', b'A', 0x12, color.len() as u8];
            place.extend(color.as_bytes());
            let mut body = vec![0x0a, note.len() as u8];
            body.extend(note.as_bytes());
            body.extend([0x10, mode, 0x1a, place.len() as u8]);
            body.extend(place);
            parse_key(&body).expect("readable").map(|key| key.name)
        };
        assert_eq!(key("Ab", 1, "#56f1da").as_deref(), Some("A♭m"));
        assert_eq!(key("F", 2, "#56f1da").as_deref(), Some("F"));
        assert_eq!(key("F", 2, "red;x:y"), None);
    }

    #[test]
    fn a_failure_is_not_an_answer() {
        let answer = |provider: i32, songs: &[(&str, i32)]| {
            let mut list = EntityExtensionDataArray {
                extension_kind: EnumOrUnknown::from_i32(AUDIO_ATTRIBUTES),
                ..Default::default()
            };
            list.header.mut_or_insert_default().provider_error_status = provider;
            for (uri, status) in songs {
                let mut song = EntityExtensionData {
                    entity_uri: uri.to_string(),
                    ..Default::default()
                };
                song.header.mut_or_insert_default().status_code = *status;
                if *status == 200 {
                    song.extension_data.mut_or_insert_default().value = vec![1];
                }
                list.extension_data.push(song);
            }
            let answer = BatchedExtensionResponse {
                extended_metadata: vec![list],
                ..Default::default()
            };
            let asked = ["a", "b"].map(str::to_string);
            let found = read_answers(&answer, AUDIO_ATTRIBUTES, &asked).ok()?;
            Some(asked.map(|uri| found.get(&uri).map(Vec::len)))
        };
        assert_eq!(answer(0, &[("a", 200), ("b", 404)]), Some([Some(1), Some(0)]));
        assert_eq!(answer(0, &[]), Some([Some(0), Some(0)]));
        // What came is good, whatever happened to the rest.
        assert_eq!(answer(0, &[("a", 200), ("b", 503)]), Some([Some(1), None]));
        assert_eq!(answer(500, &[("a", 200)]), Some([Some(1), None]));
        assert_eq!(answer(0, &[("a", 429), ("b", 404)]), Some([None, Some(0)]));
        assert_eq!(answer(0, &[("a", 503), ("b", 503)]), None);
        assert_eq!(answer(500, &[]), None);
    }

    #[test]
    fn a_playlist_is_only_mixed_if_spotify_says_so() {
        assert!(parse_bool_field(&[0x08, 1]).expect("readable"));
        assert!(!parse_bool_field(&[0x08, 0]).expect("readable"));
        assert!(!parse_bool_field(&[]).expect("readable"));

        assert!(parse_auto_lens_has_mix(b"\x0a\x03mix").expect("readable"));
        assert!(parse_auto_lens_has_mix(b"\x0a\x04auto\x0a\x03mix").expect("readable"));
        assert!(!parse_auto_lens_has_mix(b"\x0a\x04auto").expect("readable"));
        assert!(!parse_auto_lens_has_mix(&[]).expect("readable"));

        let list = |kind: i32, status: i32, value: &[u8]| {
            let mut item = EntityExtensionData {
                entity_uri: "spotify:playlist:b".to_string(),
                ..Default::default()
            };
            item.header.mut_or_insert_default().status_code = status;
            if status == 200 {
                item.extension_data.mut_or_insert_default().value = value.to_vec();
            }
            EntityExtensionDataArray {
                extension_kind: EnumOrUnknown::from_i32(kind),
                extension_data: vec![item],
                ..Default::default()
            }
        };
        let check = |mix_state: (i32, &[u8]), auto_lens: (i32, &[u8]), mixable: (i32, &[u8])| {
            let answer = BatchedExtensionResponse {
                extended_metadata: vec![
                    list(MIX_STATE, mix_state.0, mix_state.1),
                    list(AUTO_LENS, auto_lens.0, auto_lens.1),
                    list(MIXABILITY_TRAIT, mixable.0, mixable.1),
                ],
                ..Default::default()
            };
            playlist_mix_in(&answer, "spotify:playlist:b").ok()
        };
        assert_eq!(
            check((200, &[]), (200, b"\x0a\x03mix"), (200, &[0x08, 1])),
            Some(PlaylistMix { is_mixed: true, is_mixable: true })
        );
        assert_eq!(
            check((200, &[]), (200, &[]), (200, &[0x08, 1])),
            Some(PlaylistMix { is_mixed: false, is_mixable: true })
        );
        assert_eq!(
            check((200, &[0x08, 1]), (503, &[]), (503, &[])),
            Some(PlaylistMix { is_mixed: true, is_mixable: true })
        );
        assert_eq!(
            check((200, &[]), (200, &[]), (200, &[])),
            Some(PlaylistMix { is_mixed: false, is_mixable: false })
        );
        assert_eq!(check((200, &[]), (503, &[]), (200, &[0x08, 1])), None);
    }

    #[test]
    fn liked_songs_are_played_as_a_playlist() {
        let mut body = vec![0x08, 1, 0x12, 17];
        body.extend(b"spotify:playlist:");
        let liked = parse_smart_shuffle(&body).expect("readable");
        assert!(liked.is_offered);
        assert_eq!(liked.plays_as.as_deref(), Some("spotify:playlist:"));
        assert_eq!(parse_smart_shuffle(&[]).expect("readable"), SmartShuffle::default());
    }
}
