//! Spotify's DJ. It has the address of a playlist, but no songs in it: they come from a session that
//! Spotify makes up for the account. The player needs the address of that session. With the
//! playlist alone it only stops what is playing.
//!
//! While it plays, one can tell the DJ what to play. The request goes to the player as a signal,
//! and the player gets a new session with the answer in it: first the DJ says what it understood,
//! then a clip that announces the first song, then the songs, and a clip at the end.

use std::time::Duration;

use anyhow::{Result, anyhow};
use base64::Engine;
use base64::alphabet::STANDARD;
use base64::engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig};
use librespot_core::session::Session;
use librespot_protocol::player::PlayerState;
use protobuf::CodedOutputStream;
use serde_json::{Value, json};

use super::models::SPOTIFY_DJ_PLAYLIST_ID;
use super::play_history::{Value as Field, post_protobuf, read_fields};
use super::playlists::get_json;
use super::service::ServiceError;

const IDEAS_ENDPOINT: &str = "/dj-interaction-manager/spotify.dj.interactionmanager.v0.DJInteractionManagerService/GetSuggestedPrompts";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
/// `InputType.TEXT`: typed, not spoken.
const TYPED: i32 = 2;
const REQUEST_SIGNAL: &str = "prompt";
const JUMP_SIGNAL: &str = "jump";

/// What the DJ does right now, as far as the player says.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DjNow {
    /// It takes requests at this moment: not while it is paused, and not on every player.
    pub listens: bool,
    /// It can switch to a different vibe right now.
    pub can_jump: bool,
    /// Somebody asked for what is playing.
    pub is_answer: bool,
    /// The DJ understood the request, but has not put the new songs on yet: the player still shows
    /// the previous track and queue, or only the intro clip.
    pub is_acknowledging: bool,
    /// Another one for every answer.
    pub mix: String,
    /// What it said to the last request.
    pub says: Option<String>,
    /// Instance id of the current track, if the player gives one.
    pub track_uid: Option<String>,
}

pub fn dj_uri() -> String {
    format!("spotify:playlist:{SPOTIFY_DJ_PLAYLIST_ID}")
}

/// Where the player gets what the DJ plays.
pub async fn fetch_session_url(session: &Session) -> Result<String, ServiceError> {
    let path = format!("/playlist/v2/playlist/{SPOTIFY_DJ_PLAYLIST_ID}?decorate=attributes&length=0");
    session_url(&get_json(session, &path).await?).ok_or(ServiceError::NotFound)
}

fn session_url(playlist: &Value) -> Option<String> {
    playlist["attributes"]["formatAttributes"]
        .as_array()?
        .iter()
        .find(|attribute| attribute["key"] == "lexicon_context_url")?["value"]
        .as_str()
        .filter(|url| !url.is_empty())
        .map(str::to_string)
}

/// The command that tells the DJ what to play.
pub(super) fn request_json(words: &str, now_ms: i64) -> Result<Value> {
    let mut payload = Vec::new();
    {
        // `PromptSignalPayload { user_prompt = 1, input_type = 2 }`.
        let mut out = CodedOutputStream::vec(&mut payload);
        out.write_string(1, words)?;
        out.write_enum(2, TYPED)?;
        out.flush()?;
    }
    Ok(json!({
        "command": {
            "endpoint": "signal",
            "signal_id": REQUEST_SIGNAL,
            "parameters": forgiving_base64().encode(payload),
            "logging_params": { "command_initiated_time": now_ms }
        }
    }))
}

/// The command that tells the DJ to switch to a different vibe.
pub(super) fn jump_json(now_ms: i64) -> Value {
    json!({
        "command": {
            "endpoint": "signal",
            "signal_id": JUMP_SIGNAL,
            "logging_params": { "command_initiated_time": now_ms }
        }
    })
}

/// A few things Spotify thinks the account might ask for.
pub async fn fetch_dj_ideas(session: &Session) -> Result<Vec<String>> {
    let mut body = Vec::new();
    {
        let mut out = CodedOutputStream::vec(&mut body);
        out.write_uint64(1, 1)?;
        out.flush()?;
    }
    let request = post_protobuf(session, IDEAS_ENDPOINT, body);
    let answer = tokio::time::timeout(REQUEST_TIMEOUT, request)
        .await
        .map_err(|_| anyhow!("Spotify did not answer in time"))??;
    parse_ideas(&answer)
}

/// `GetSuggestedPromptsResponse { repeated string prompts = 1 }`.
fn parse_ideas(body: &[u8]) -> Result<Vec<String>> {
    let mut ideas = Vec::new();
    read_fields(body, |field, value| {
        if let (1, Field::Bytes(text)) = (field, value) {
            ideas.push(String::from_utf8(text)?.trim().to_string());
        }
        Ok(())
    })?;
    ideas.retain(|idea| !idea.is_empty());
    Ok(ideas)
}

pub(super) fn dj_now(state: &PlayerState) -> DjNow {
    let about = |key: &str| state.context_metadata.get(key).map(String::as_str);
    let is_heard = state.is_playing && !state.is_paused;
    let is_acknowledging = about("interactivity_response") == Some("acknowledge")
        || (about("queue.clear") == Some("true")
            && about("playlist_number_of_tracks") == Some("0"));
    let mix = [
        state.session_id.as_str(),
        state.context_url.as_str(),
        about("lexicon_current_time").unwrap_or_default(),
    ]
    .into_iter()
    .filter(|part| !part.is_empty())
    .collect::<Vec<_>>()
    .join(" ");
    let track_uid = state
        .track
        .as_ref()
        .map(|track| track.uid.trim())
        .filter(|uid| !uid.is_empty())
        .map(str::to_string);
    DjNow {
        listens: is_heard && state.signals.iter().any(|signal| signal == REQUEST_SIGNAL),
        can_jump: is_heard && state.signals.iter().any(|signal| signal == JUMP_SIGNAL),
        is_answer: about("agentic_product_type") == Some("idj"),
        is_acknowledging,
        mix,
        says: about("auxiliary_media").and_then(spoken_words),
        track_uid,
    }
}

/// The first thing the DJ says in its clips, without the marks for the voice.
fn spoken_words(clips: &str) -> Option<String> {
    let clips = forgiving_base64().decode(clips.trim()).ok()?;
    let clips = String::from_utf8_lossy(&clips);
    let (_, speech) = clips.split_once("<speak")?;
    let (_, speech) = speech.split_once('>')?;
    let (speech, _) = speech.split_once("</speak>")?;
    let mut words = String::new();
    let mut is_mark = false;
    for letter in speech.chars() {
        match letter {
            '<' => is_mark = true,
            '>' if is_mark => is_mark = false,
            letter if !is_mark => words.push(letter),
            _ => {}
        }
    }
    let words = [("&lt;", "<"), ("&gt;", ">"), ("&quot;", "\""), ("&apos;", "'"), ("&#39;", "'"), ("&amp;", "&")]
        .iter()
        .fold(words, |words, (mark, letter)| words.replace(mark, letter));
    let words = words.split_whitespace().collect::<Vec<_>>().join(" ");
    Some(words).filter(|words| !words.is_empty())
}

/// Spotify sometimes leaves out the padding.
fn forgiving_base64() -> GeneralPurpose {
    let config = GeneralPurposeConfig::new().with_decode_padding_mode(DecodePaddingMode::Indifferent);
    GeneralPurpose::new(&STANDARD, config)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn clips(speech: &str) -> String {
        let mut bytes = vec![0x0a, 0xd6, 0x04, 0x12, 0x6e];
        bytes.extend_from_slice(speech.as_bytes());
        bytes.extend_from_slice(b"\x1a\x07VOICE33\xc4\xd8<speak>Later.</speak>");
        forgiving_base64().encode(bytes).trim_end_matches('=').to_string()
    }

    #[test]
    fn hears_what_the_dj_says() {
        let speech = r#"<speak xml:lang="en-US">Rock &amp; roll.  <entity type="artist" uri="6Ym">WesGhost</entity> is up first.</speak>"#;
        assert_eq!(
            spoken_words(&clips(speech)).as_deref(),
            Some("Rock & roll. WesGhost is up first.")
        );
        assert_eq!(spoken_words(&clips("<speak></speak>")), None);
        assert_eq!(spoken_words("not base64!"), None);
        assert_eq!(spoken_words(""), None);
    }

    #[test]
    fn a_request_is_a_signal_to_the_player() {
        let request = request_json("Спокойный джаз", 1_790_000_000_000).expect("request");
        let command = &request["command"];
        assert_eq!(command["endpoint"], "signal");
        assert_eq!(command["signal_id"], "prompt");
        let payload = command["parameters"].as_str().expect("parameters");
        let payload = forgiving_base64().decode(payload).expect("base64");
        let (mut words, mut input) = (None, None);
        read_fields(&payload, |field, value| {
            match (field, value) {
                (1, Field::Bytes(text)) => words = String::from_utf8(text).ok(),
                (2, Field::Varint(kind)) => input = Some(kind),
                _ => panic!("nothing else is in there"),
            }
            Ok(())
        })
        .expect("read");
        assert_eq!(words.as_deref(), Some("Спокойный джаз"));
        assert_eq!(input, Some(2));

        let jump = jump_json(1_790_000_000_000);
        assert_eq!(jump["command"]["endpoint"], "signal");
        assert_eq!(jump["command"]["signal_id"], "jump");
    }

    #[test]
    fn reads_the_ideas() {
        let mut body = Vec::new();
        {
            let mut out = CodedOutputStream::vec(&mut body);
            for idea in ["Late-night lo-fi beats", " ", "Dreamy jazz"] {
                out.write_string(1, idea).expect("write");
            }
            out.flush().expect("flush");
        }
        assert_eq!(parse_ideas(&body).expect("parse"), ["Late-night lo-fi beats", "Dreamy jazz"]);
    }

    #[test]
    fn the_dj_only_listens_while_it_plays() {
        let mut state = PlayerState {
            is_playing: true,
            session_id: "s1".to_string(),
            context_url: "hm://session".to_string(),
            signals: vec!["jump".to_string(), "prompt".to_string()],
            ..Default::default()
        };
        assert!(dj_now(&state).listens && dj_now(&state).can_jump && !dj_now(&state).is_answer);
        let metadata = &mut state.context_metadata;
        metadata.insert("agentic_product_type".to_string(), "idj".to_string());
        metadata.insert("auxiliary_media".to_string(), clips("<speak>Got it.</speak>"));
        let now = dj_now(&state);
        assert!(now.is_answer);
        assert!(now.can_jump);
        assert_eq!(now.says.as_deref(), Some("Got it."));
        assert_eq!(now.mix, "s1 hm://session");
        state.is_paused = true;
        assert!(!dj_now(&state).listens);
        assert!(!dj_now(&state).can_jump);
        state.is_paused = false;
        state.signals.pop();
        assert!(!dj_now(&state).listens);
        assert!(dj_now(&state).can_jump);
    }

    #[test]
    fn finds_the_session_among_the_attributes() {
        let url = "hm://lexicon-session-provider/context-resolve/v2/session?contextUri=x";
        let playlist = json!({ "attributes": { "name": "DJ", "formatAttributes": [
            { "key": "lexicon_set_type", "value": "your_dj" },
            { "key": "lexicon_context_url", "value": url },
        ] } });
        assert_eq!(session_url(&playlist).as_deref(), Some(url));
        assert_eq!(session_url(&json!({ "attributes": { "name": "DJ" } })), None);
    }

    #[test]
    fn distinguishes_acknowledge_from_play_and_tracks_lexicon_time() {
        use librespot_protocol::player::ProvidedTrack;
        use protobuf::MessageField;

        let mut state = PlayerState {
            is_playing: true,
            session_id: "s1".to_string(),
            context_url: "hm://session&iDJSegmentId=DI-Segment-1".to_string(),
            track: MessageField::some(ProvidedTrack {
                uri: "spotify:track:old".to_string(),
                uid: "uid-old".to_string(),
                ..Default::default()
            }),
            ..Default::default()
        };
        state.context_metadata.insert("agentic_product_type".into(), "idj".into());
        state.context_metadata.insert("interactivity_response".into(), "acknowledge".into());
        state.context_metadata.insert("lexicon_current_time".into(), "2026-12-26T03:43:05Z".into());
        state.context_metadata.insert("playlist_number_of_tracks".into(), "0".into());
        state.context_metadata.insert("queue.clear".into(), "true".into());

        let ack = dj_now(&state);
        assert!(ack.is_answer);
        assert!(ack.is_acknowledging);
        assert_eq!(ack.track_uid.as_deref(), Some("uid-old"));
        assert!(ack.mix.ends_with("2026-12-26T03:43:05Z"));

        state.context_metadata.insert("interactivity_response".into(), "play".into());
        state.context_metadata.insert("lexicon_current_time".into(), "2026-12-26T03:43:10Z".into());
        state.context_metadata.insert("playlist_number_of_tracks".into(), "20".into());
        state.context_metadata.remove("queue.clear");
        state.track.as_mut().unwrap().uid = "uid-new".to_string();

        let play = dj_now(&state);
        assert!(play.is_answer);
        assert!(!play.is_acknowledging);
        assert_eq!(play.track_uid.as_deref(), Some("uid-new"));
        assert_ne!(play.mix, ack.mix);
    }
}
