//! Who Spotify's DJ is and how much it talks. Both belong to the account, so what is picked here
//! also holds on the phone.
//!
//! The phone app writes them like its other settings of the account. It is told what they are when
//! it signs in, but bside is not: Spotify leaves them out. The voice stands in the clips of the DJ
//! ([`DjNow::voice`](super::DjNow)), and the other one shows in what the DJ is about to say.

use http::Method;
use librespot_core::session::Session;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::dj::dj_uri;
use super::playlists::get_json;
use super::service::{Payload, ServiceError, refused_change, send_to_path};

const VOICES: &str = "/lexicon-formatlist-provider/v2/dj/available-personas";
const SETTINGS: &str = "/clientsettings/api/v1/";
const VOICE: &str = "dj-language";
const TALKS: &str = "dj-voice-commentary";
/// Samples come from nowhere else.
const SAMPLES: &str = "https://lexicon-assets.spotifycdn.com/";

/// Somebody the DJ can be.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DjVoice {
    pub id: String,
    /// As the DJ is called while it speaks, e.g. `Casey`.
    pub name: String,
    /// Where the voice is from, e.g. `US`.
    pub accent: Option<String>,
    pub about: Option<String>,
    /// The address of a few words in that voice.
    pub sample: Option<String>,
}

/// All voices of one language.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DjVoices {
    pub language: String,
    pub voices: Vec<DjVoice>,
}

/// When the DJ talks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DjTalks {
    /// Before and after every set.
    EverySet,
    /// Only when somebody wants something else.
    WhenAsked,
}

/// The name in a clip or in the list of voices, without the title. `DJ X` keeps it.
pub(super) fn voice_name(name: &str) -> Option<String> {
    let name = name.trim();
    let name = name.strip_prefix("DJ ").unwrap_or(name).trim();
    match name.len() {
        0 => None,
        1 => Some(format!("DJ {name}")),
        _ => Some(name.to_string()),
    }
}

pub async fn fetch_dj_voices(session: &Session) -> Result<Vec<DjVoices>, ServiceError> {
    Ok(parse_voices(&get_json(session, VOICES).await?))
}

fn parse_voices(answer: &Value) -> Vec<DjVoices> {
    let text = |value: &Value| {
        let text = value.as_str().map(str::trim).filter(|text| !text.is_empty());
        text.map(str::to_string)
    };
    let voice = |persona: &Value| {
        let title = text(&persona["personaName"])?;
        // `Casey (US)`
        let (name, accent) = match title.strip_suffix(')').and_then(|title| title.rsplit_once('(')) {
            Some((name, accent)) => (name, Some(accent.trim().to_string())),
            None => (title.as_str(), None),
        };
        Some(DjVoice {
            id: text(&persona["personaId"])?,
            name: voice_name(name)?,
            accent: accent.filter(|accent| !accent.is_empty()),
            about: text(&persona["descriptors"][0]),
            sample: text(&persona["previewUrl"]).filter(|url| url.starts_with(SAMPLES)),
        })
    };
    let languages = answer["languages"].as_array().into_iter().flatten();
    languages
        .filter_map(|language| {
            let personas = language["personas"].as_array()?;
            let voices: Vec<DjVoice> = personas.iter().filter_map(voice).collect();
            let language = text(&language["displayName"])?;
            (!voices.is_empty()).then_some(DjVoices { language, voices })
        })
        .collect()
}

/// `None` if there is nothing to tell it by.
pub async fn fetch_dj_talks(session: &Session) -> Result<Option<DjTalks>, ServiceError> {
    let path = format!("/lexicon-session-provider/context-resolve/v2/session?contextUri={}", dj_uri());
    Ok(talks_of(&get_json(session, &path).await?))
}

/// A DJ that only talks when it is asked to has no words for the start of a set, just some for
/// whoever wants another one.
fn talks_of(session: &Value) -> Option<DjTalks> {
    let pages = session["pages"].as_array().into_iter().flatten();
    let songs = pages.flat_map(|page| page["tracks"].as_array().into_iter().flatten());
    let mut talks = None;
    for song in songs {
        let says = |clip: &str| song["metadata"][format!("narration.{clip}.ssml")].is_string();
        if says("intro") {
            return Some(DjTalks::EverySet);
        }
        if says("jump") {
            talks = Some(DjTalks::WhenAsked);
        }
    }
    talks
}

pub async fn save_dj_voice(session: &Session, id: &str) -> Result<(), ServiceError> {
    save(session, setting(VOICE, id)).await
}

pub async fn save_dj_talks(session: &Session, talks: DjTalks) -> Result<(), ServiceError> {
    let value = match talks {
        DjTalks::EverySet => "default",
        DjTalks::WhenAsked => "sometimes",
    };
    save(session, setting(TALKS, value)).await
}

fn setting(name: &str, value: &str) -> Value {
    json!({ "setting_identifier": name, "new_value": { "string_value": value } })
}

async fn save(session: &Session, setting: Value) -> Result<(), ServiceError> {
    let body = Payload::Json(setting.to_string().into_bytes());
    send_to_path(session, Method::PUT, SETTINGS, body).await.map_err(refused_change)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_voices() {
        let persona = |id: &str, name: &str, sample: &str| {
            json!({
                "personaId": id, "personaName": name, "previewUrl": sample,
                "descriptors": ["Warm and earnest."], "localeTag": "en-US"
            })
        };
        let sample = format!("{SAMPLES}dj-persona-previews/en-US-5/a.mp3");
        let answer = json!({ "ttlSeconds": 3600, "languages": [
            { "languageTag": "en", "displayName": "English", "personas": [
                persona("en-US-x", "DJ X (US)", "https://example.com/a.mp3"),
                persona("en-US-5", "Casey (US)", &sample),
                persona("", "Nobody", &sample),
            ] },
            { "languageTag": "de", "displayName": "German", "personas": [
                { "personaId": "de-DE-z", "personaName": "Ben" },
            ] },
            { "languageTag": "xx", "displayName": "Empty", "personas": [] },
        ] });
        let voices = parse_voices(&answer);
        let names: Vec<_> = voices
            .iter()
            .flat_map(|group| group.voices.iter().map(|it| (group.language.as_str(), it.name.as_str())))
            .collect();
        assert_eq!(names, [("English", "DJ X"), ("English", "Casey"), ("German", "Ben")]);
        assert_eq!(voices[0].voices[0].sample, None);
        assert_eq!(
            voices[0].voices[1],
            DjVoice {
                id: "en-US-5".to_string(),
                name: "Casey".to_string(),
                accent: Some("US".to_string()),
                about: Some("Warm and earnest.".to_string()),
                sample: Some(sample),
            }
        );
        assert_eq!(voices[1].voices[0].accent, None);
        assert_eq!(parse_voices(&json!({})), []);
    }

    #[test]
    fn a_quiet_dj_has_no_words_for_the_start_of_a_set() {
        let session = |clips: &[&str]| {
            let songs: Vec<Value> = clips
                .iter()
                .map(|clip| json!({ "metadata": { format!("narration.{clip}.ssml"): "<speak>Hey.</speak>" } }))
                .collect();
            json!({ "pages": [{ "tracks": [{ "metadata": {} }] }, { "tracks": songs }] })
        };
        assert_eq!(talks_of(&session(&["jump", "intro", "outro"])), Some(DjTalks::EverySet));
        assert_eq!(talks_of(&session(&["jump", "jump"])), Some(DjTalks::WhenAsked));
        assert_eq!(talks_of(&session(&[])), None);
        assert_eq!(talks_of(&json!({})), None);
    }

    #[test]
    fn a_setting_is_written_like_the_phone_does() {
        assert_eq!(
            setting(VOICE, "en-GB-2"),
            json!({ "setting_identifier": "dj-language", "new_value": { "string_value": "en-GB-2" } })
        );
    }

    #[test]
    fn a_voice_is_called_the_same_everywhere() {
        assert_eq!(voice_name("DJ Casey").as_deref(), Some("Casey"));
        assert_eq!(voice_name(" Casey ").as_deref(), Some("Casey"));
        assert_eq!(voice_name("DJ X").as_deref(), Some("DJ X"));
        assert_eq!(voice_name("X").as_deref(), Some("DJ X"));
        assert_eq!(voice_name(" "), None);
    }
}
