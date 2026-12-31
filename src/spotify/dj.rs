//! Spotify's DJ. It has the address of a playlist, but no songs in it: they come from a session that
//! Spotify makes up for the account. A plain start needs the session URL. A start with a
//! prompt lets the list player resolve the playlist for that specific request instead.
//!
//! The built-in player can start the playlist with a prompt attached. Once on, the DJ takes a signal,
//! and the player gets a new session with the answer in it: first the DJ says what it understood,
//! then a clip that announces the first song, then the songs, and a clip at the end.
//!
//! The player only tells the words of the first clip. Those of the others stand in the session, with
//! the songs they belong to: see [`DjBlock`].

use std::hash::{BuildHasher, BuildHasherDefault, DefaultHasher};
use std::time::Duration;

use anyhow::{Result, anyhow};
use base64::Engine;
use base64::alphabet::STANDARD;
use base64::engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig};
use librespot_core::session::Session;
use librespot_protocol::player::PlayerState;
use protobuf::CodedOutputStream;
use serde_json::{Value, json};

use super::dj_settings::voice_name;
use super::models::{SPOTIFY_DJ_PLAYLIST_ID, SPOTIFY_VOICE_CLIP_PREFIX};
use super::play_history::{Value as Field, post_protobuf, read_fields};
use super::playlists::get_json;
use super::service::ServiceError;

const IDEAS_ENDPOINT: &str = "/dj-interaction-manager/spotify.dj.interactionmanager.v0.DJInteractionManagerService/GetSuggestedPrompts";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
/// `InputType.TEXT`: typed, not spoken.
const TYPED: i32 = 2;
const REQUEST_SIGNAL: &str = "prompt";
const JUMP_SIGNAL: &str = "jump";
/// Where the player gets what the DJ plays. Nothing else is asked for on its word.
const SESSION_ADDRESS: &str = "hm://lexicon-session-provider/";
/// In the clip for somebody who wanted another vibe.
const JUMP_CLIP: &[u8] = b"narration/jump";

/// Shown when Spotify does not offer its DJ to the account (typically unsupported countries).
pub const DJ_UNAVAILABLE_MESSAGE: &str = "Spotify DJ isn't available in your country yet.";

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
    /// The clip it said that in. The player keeps it, also when the DJ has long gone on.
    pub clip: Option<u64>,
    /// It said that because somebody wanted another vibe.
    pub has_jumped: bool,
    /// Instance id of the current track, if the player gives one.
    pub track_uid: Option<String>,
    /// Where the words for all of its songs stand.
    pub session_url: Option<String>,
    /// Whose voice it is, e.g. `Casey`. Only known while it speaks.
    pub voice: Option<String>,
}

/// A few songs that belong together, and what the DJ says around them.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DjBlock {
    /// Their addresses, in order.
    pub songs: Vec<String>,
    /// Before the first one.
    pub intro: Option<String>,
    /// The same if somebody wanted another vibe.
    pub jump: Option<String>,
    /// After the last one.
    pub outro: Option<String>,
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

/// Everything the DJ has played today and is about to play. It is the same list the player gets.
pub async fn fetch_dj_blocks(session: &Session, url: &str) -> Result<Vec<DjBlock>, ServiceError> {
    let path = url.strip_prefix("hm:/").filter(|_| url.starts_with(SESSION_ADDRESS));
    let path = path.ok_or(ServiceError::NotFound)?;
    Ok(blocks_of(&get_json(session, path).await?))
}

fn blocks_of(session: &Value) -> Vec<DjBlock> {
    let mut blocks: Vec<DjBlock> = Vec::new();
    let mut last_segment = None;
    let pages = session["pages"].as_array().into_iter().flatten();
    for song in pages.flat_map(|page| page["tracks"].as_array().into_iter().flatten()) {
        let Some(uri) = song["uri"].as_str() else {
            continue;
        };
        let about = &song["metadata"];
        let words = |clip: &str| about[format!("narration.{clip}.ssml")].as_str().and_then(words_of);
        let (intro, jump) = (words("intro"), words("jump"));
        // Every answer to a request has the same segment, so two of them can stand in a row.
        let segment = about["segment"].as_str();
        if blocks.is_empty() || segment != last_segment || intro.is_some() || jump.is_some() {
            blocks.push(DjBlock { intro, jump, ..Default::default() });
            last_segment = segment;
        }
        if let Some(block) = blocks.last_mut() {
            block.songs.push(uri.to_string());
            block.outro = words("outro").or(block.outro.take());
        }
    }
    blocks
}

fn message(write: impl FnOnce(&mut CodedOutputStream) -> protobuf::Result<()>) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    {
        let mut out = CodedOutputStream::vec(&mut bytes);
        write(&mut out)?;
        out.flush()?;
    }
    Ok(bytes)
}

fn prompt(words: &str) -> Result<String> {
    let payload = message(|out| {
        // PromptSignalPayload { user_prompt = 1, input_type = 2 }
        out.write_string(1, words)?;
        out.write_enum(2, TYPED)
    })?;
    Ok(forgiving_base64().encode(payload))
}

/// The list player consumes the prompt as part of Play, before it chooses a welcome.
/// Connect carries spotify.playlist.proto.PlaylistPlayRequest in the context metadata.
/// The older Esperanto PlaylistPlayRequest in librespot has a different wire layout.
pub(super) fn start_request_json(words: &str, now_ms: i64) -> Result<Value> {
    let uri = dj_uri();
    let payload = prompt(words)?;
    let signal = message(|out| {
        out.write_string(1, REQUEST_SIGNAL)?;
        out.write_string(3, &payload) // client_payload contains the base64 text
    })?;
    let options = message(|out| {
        out.write_bool(3, true)?; // should_start
        out.write_bool(5, false) // shuffle_list
    })?;
    let time = message(|out| out.write_int64(1, now_ms))?;
    let logging = message(|out| out.write_bytes(1, &time))?;
    let origin = message(|out| out.write_string(1, "endless"))?;
    let request = message(|out| {
        out.write_string(1, &uri)?;
        out.write_bytes(2, &[])?; // playlist_query
        out.write_bytes(4, &options)?;
        out.write_bytes(5, &logging)?;
        out.write_bytes(6, &origin)?;
        out.write_enum(7, 1)?; // PLAYLIST_ESPERANTO
        out.write_enum(9, 5)?; // LOCAL_PLAY
        out.write_bytes(12, &signal) // raw_signal
    })?;
    Ok(json!({
        "command": {
            "endpoint": "play",
            "context": {
                "uri": uri,
                "url": format!("context://{uri}"),
                "is_loading": true,
                "metadata": {
                    "playlist_play_request": forgiving_base64().encode(request),
                    "playlist_query": "",
                    "initiated_from_list_play_esperanto": "true"
                }
            },
            "play_origin": { "feature_identifier": "endless" },
            "play_options": { "operation": "replace", "trigger": "immediately", "reason": "interactive" },
            "options": {},
            "logging_params": { "command_initiated_time": now_ms }
        }
    }))
}

/// The command that tells an already playing DJ what to play.
pub(super) fn request_json(words: &str, now_ms: i64) -> Result<Value> {
    Ok(json!({
        "command": {
            "endpoint": "signal",
            "signal_id": REQUEST_SIGNAL,
            "parameters": prompt(words)?,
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
    let voice = state
        .track
        .as_ref()
        .filter(|track| track.uri.starts_with(SPOTIFY_VOICE_CLIP_PREFIX))
        .and_then(|track| voice_name(track.metadata.get("artist_name")?));
    let clip = about("auxiliary_media").and_then(|clip| forgiving_base64().decode(clip.trim()).ok());
    DjNow {
        listens: is_heard && state.signals.iter().any(|signal| signal == REQUEST_SIGNAL),
        can_jump: is_heard && state.signals.iter().any(|signal| signal == JUMP_SIGNAL),
        is_answer: about("agentic_product_type") == Some("idj"),
        is_acknowledging,
        mix,
        says: clip.as_deref().and_then(|clip| words_of(&String::from_utf8_lossy(clip))),
        clip: clip.as_ref().map(|clip| BuildHasherDefault::<DefaultHasher>::default().hash_one(clip)),
        has_jumped: clip.is_some_and(|clip| clip.windows(JUMP_CLIP.len()).any(|part| part == JUMP_CLIP)),
        track_uid,
        session_url: whole_session(&state.context_url),
        voice,
    }
}

/// After a request, the address goes on with the answer to it. Without that, the session has them all.
fn whole_session(url: &str) -> Option<String> {
    let url = url.split('&').next()?;
    url.starts_with(SESSION_ADDRESS).then(|| url.to_string())
}

/// The first thing the DJ says in there, without the marks for the voice.
fn words_of(clip: &str) -> Option<String> {
    let (_, speech) = clip.split_once("<speak")?;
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
    // Dots on their own are pauses.
    let words = words.split_whitespace().filter(|word| *word != ".").collect::<Vec<_>>().join(" ");
    Some(words).filter(|words| !words.is_empty())
}

/// Spotify sometimes leaves out the padding.
fn forgiving_base64() -> GeneralPurpose {
    let config = GeneralPurposeConfig::new().with_decode_padding_mode(DecodePaddingMode::Indifferent);
    GeneralPurpose::new(&STANDARD, config)
}

#[cfg(test)]
mod tests {
    use librespot_protocol::player::ProvidedTrack;
    use protobuf::MessageField;
    use serde_json::json;

    use super::*;

    fn clips(speech: &str) -> String {
        let mut bytes = vec![0x0a, 0xd6, 0x04, 0x12, 0x6e];
        bytes.extend_from_slice(speech.as_bytes());
        bytes.extend_from_slice(b"\x1a\x07VOICE33\xc4\xd8<speak>Later.</speak>");
        forgiving_base64().encode(bytes).trim_end_matches('=').to_string()
    }

    fn now(clips: &str) -> DjNow {
        let mut state = PlayerState::default();
        state.context_metadata.insert("auxiliary_media".to_string(), clips.to_string());
        dj_now(&state)
    }

    #[test]
    fn hears_what_the_dj_says() {
        let speech = r#"<speak xml:lang="en-US">Rock &amp; roll.  <entity type="artist" uri="6Ym">WesGhost</entity> is up first.</speak>"#;
        assert_eq!(
            now(&clips(speech)).says.as_deref(),
            Some("Rock & roll. WesGhost is up first.")
        );
        assert_eq!(now(&clips("<speak></speak>")).says, None);
        assert_eq!(now("not base64!").says, None);
        assert_eq!(now("").says, None);
        assert_eq!(now(&clips(speech)).clip, now(&clips(speech)).clip);
        assert_ne!(now(&clips(speech)).clip, now(&clips("<speak>Later.</speak>")).clip);
        assert!(!now(&clips(speech)).has_jumped);
        assert!(now(&clips("<speak>Moving on.</speak>\x04DJ X*\x0enarration/jump2")).has_jumped);
    }

    #[test]
    fn hears_whose_voice_it_is() {
        let voice = |uri: &str, artist: &str| {
            let mut track = ProvidedTrack { uri: uri.to_string(), ..Default::default() };
            track.metadata.insert("artist_name".to_string(), artist.to_string());
            let track = MessageField::some(track);
            dj_now(&PlayerState { track, ..Default::default() }).voice
        };
        assert_eq!(voice("spotify:media:0000", "DJ Casey").as_deref(), Some("Casey"));
        assert_eq!(voice("spotify:track:a", "DJ Casey"), None);
        assert_eq!(dj_now(&PlayerState::default()).voice, None);
    }

    #[test]
    fn reads_what_is_said_around_the_songs() {
        let song = |name: &str, segment: &str, words: &[(&str, &str)]| {
            let mut about = json!({ "segment": segment });
            for (clip, words) in words {
                about[format!("narration.{clip}.ssml")] =
                    json!(format!(r#"<speak xml:lang="en-US">{words}</speak>"#));
            }
            json!({ "uri": format!("spotify:track:{name}"), "metadata": about })
        };
        let request = "DI-Segment-1";
        let session = json!({ "pages": [
            { "tracks": [
                song("a", "XX-1", &[("intro", "Some \"rock\". . Up first."), ("jump", "Changing it.")]),
                song("b", "XX-1", &[]),
                song("c", "XX-1", &[("outro", "That was C.")]),
                song("d", request, &[("intro", "What you wanted.")]),
            ] },
            { "tracks": [
                song("e", request, &[("outro", "Good request.")]),
                song("f", request, &[("intro", "And another one."), ("outro", "That was it.")]),
                song("g", "XX-2", &[]),
            ] },
        ] });
        let block = |songs: &[&str], words: [Option<&str>; 3]| {
            let [intro, jump, outro] = words.map(|words| words.map(str::to_string));
            let songs = songs.iter().map(|name| format!("spotify:track:{name}")).collect();
            DjBlock { songs, intro, jump, outro }
        };
        assert_eq!(
            blocks_of(&session),
            [
                block(&["a", "b", "c"], [Some("Some \"rock\". Up first."), Some("Changing it."), Some("That was C.")]),
                block(&["d", "e"], [Some("What you wanted."), None, Some("Good request.")]),
                block(&["f"], [Some("And another one."), None, Some("That was it.")]),
                block(&["g"], [None, None, None]),
            ]
        );
        assert_eq!(blocks_of(&json!({})), []);
    }

    #[test]
    fn the_first_play_carries_the_prompt_in_the_list_request() {
        let request = start_request_json("Ночной джаз", 1_790_000_000_000).unwrap();
        let command = &request["command"];
        assert_eq!(command["endpoint"], "play");
        let context = &command["context"];
        assert_eq!(context["url"], format!("context://{}", dj_uri()));
        assert_eq!(context["is_loading"], true);
        // Same layout as the working Connect command, with a fixed clock and UTF-8 prompt.
        assert_eq!(
            context["metadata"]["playlist_play_request"],
            concat!(
                "CidzcG90aWZ5OnBsYXlsaXN0OjM3aTlkUVpGMUVZa3Fkemo0OGR5WXESACIEGAEoACoJ",
                "CgcIgNjBoow0MgkKB2VuZGxlc3M4AUgFYi4KBnByb21wdBokQ2hYUW5kQyswWWZRdmRD",
                "KzBMa2cwTFRRdHRDdzBMY1FBZz09"
            )
        );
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
    fn the_words_come_from_the_whole_session() {
        let url = "hm://lexicon-session-provider/context-resolve/v2/session?contextUri=x";
        assert_eq!(whole_session(url).as_deref(), Some(url));
        assert_eq!(whole_session(&format!("{url}&iDJSegmentId=DI-Segment-1")).as_deref(), Some(url));
        assert_eq!(whole_session("hm://something-else/session?contextUri=x"), None);
        assert_eq!(whole_session(""), None);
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
