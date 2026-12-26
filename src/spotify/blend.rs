//! Blends: playlists Spotify makes out of what a few people listen to.
//!
//! A blend is a playlist like any other, but its songs say whose they are, the playlist says who is
//! in it, and the phone app has stories about it with how much alike the people listen.

use librespot_core::session::Session;
use serde_json::{Value, json};

use super::models::playlist_id_from_uri;
use super::playlists::get_json;
use super::service::ServiceError;
use crate::library::model::{Blend, BlendPerson, BlendReason, BlendStory, BlendedFor};

const MAX_STORIES: usize = 12;

/// `blend`, and `celebrity-blend` for those with somebody famous.
pub(super) fn is_blend(format: Option<&str>) -> bool {
    format.is_some_and(|format| format.contains("blend"))
}

/// The people are needed, the stories are only nice to have.
pub async fn blend(session: &Session, uri: &str) -> Result<Blend, ServiceError> {
    let id = playlist_id_from_uri(uri)
        .filter(|id| id.bytes().all(|byte| byte.is_ascii_alphanumeric()))
        .ok_or(ServiceError::NotFound)?;
    let playlist =
        format!("/playlist/v2/playlist/{id}?decorate=revision,attributes,length&from=0&length=1");
    let stories = format!("/blend-invitation/v3/data-stories/{id}");
    let (playlist, stories) =
        tokio::join!(get_json(session, &playlist), get_json(session, &stories));
    let people = parse_people(&playlist?, &session.username());
    if people.is_empty() {
        return Err(ServiceError::NotFound);
    }
    let stories = stories.unwrap_or_else(|err| {
        log::info!("Spotify has no stories about this blend: {err}");
        Value::Null
    });
    Ok(parse_stories(&stories, people))
}

fn parse_people(playlist: &Value, username: &str) -> Vec<BlendPerson> {
    let attributes = &playlist["attributes"];
    if !is_blend(attributes["format"].as_str()) {
        return Vec::new();
    }
    let details = attributes["formatAttributes"].as_array();
    let mut people: Vec<(String, BlendPerson)> = Vec::new();
    for detail in details.into_iter().flatten() {
        let Some((id, what)) = detail["key"]
            .as_str()
            .and_then(|key| key.strip_prefix("blend.userinfo-"))
            .and_then(|key| key.rsplit_once('.'))
        else {
            continue;
        };
        let place = people.iter().position(|(known, _)| known == id);
        let place = place.unwrap_or_else(|| {
            people.push((id.to_string(), person(id, None, None)));
            people.len() - 1
        });
        let known = &mut people[place].1;
        let value = detail["value"].as_str().filter(|value| !value.is_empty());
        match (what, value) {
            ("username", Some(name)) => known.uri = format!("spotify:user:{name}"),
            ("name", Some(name)) => known.name = name.to_string(),
            ("profileimage", picture) => known.image_url = picture.and_then(picture_url),
            _ => {}
        }
    }
    let own = format!("spotify:user:{username}");
    let mut people: Vec<BlendPerson> = people.into_iter().map(|(_, person)| person).collect();
    people.sort_by_key(|person| person.uri != own);
    people
}

/// Whose song it is. `attributes` are those of one line of the playlist.
pub(super) fn blended_for(attributes: &Value) -> Vec<BlendedFor> {
    let details = attributes["formatAttributes"].as_array();
    let detail = |name: &str| {
        details
            .into_iter()
            .flatten()
            .find(|detail| detail["key"] == name)
            .and_then(|detail| detail["value"].as_str())
    };
    let Some(people) = detail("multiUserAttributionMetadata")
        .and_then(|people| serde_json::from_str::<Value>(people).ok())
    else {
        return Vec::new();
    };
    // The words next to each person are in the language of the account, these are not.
    let reasons: Vec<&str> = detail("multiUserAttributionType")
        .unwrap_or_default()
        .split(',')
        .collect();
    people["attributed_users"]
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
        .filter_map(|(place, user)| {
            let id = user["username"].as_str().filter(|id| !id.is_empty())?;
            Some(BlendedFor {
                person: person(id, user["display_name"].as_str(), user["image_url"].as_str()),
                because: match reasons.get(place).copied().unwrap_or_default() {
                    reason if reason.starts_with("ARTIST") => BlendReason::PlaysArtist,
                    reason if reason.contains("ADDED") => BlendReason::Added,
                    _ => BlendReason::PlaysSong,
                },
            })
        })
        .collect()
}

fn person(id: &str, name: Option<&str>, picture: Option<&str>) -> BlendPerson {
    BlendPerson {
        uri: format!("spotify:user:{id}"),
        name: name.filter(|name| !name.is_empty()).unwrap_or(id).to_string(),
        image_url: picture.and_then(picture_url),
    }
}

fn picture_url(url: &str) -> Option<String> {
    url.starts_with("https://").then(|| url.to_string())
}

fn parse_stories(answer: &Value, people: Vec<BlendPerson>) -> Blend {
    let first = &answer["intro_story"];
    let opening = json!({
        "title": first["title1"],
        "subtitle": first["subtitle1"],
        "body": first["title2"],
        "background_color": first["background_color"],
    });
    let stories = std::iter::once(&opening)
        .chain(answer["stories"].as_array().into_iter().flatten())
        .filter_map(parse_story)
        .take(MAX_STORIES)
        .collect();
    // For two people the first screen says it, or the last one if Spotify ever moves it.
    let taste_match = (people.len() == 2)
        .then(|| {
            let last = answer["stories"].as_array().and_then(|all| all.last());
            [&first["title1"], last.map_or(&Value::Null, |story| &story["subtitle"])]
                .into_iter()
                .find_map(|text| percent(text["text"].as_str()?))
        })
        .flatten();
    Blend {
        people,
        taste_match,
        stories,
    }
}

fn parse_story(story: &Value) -> Option<BlendStory> {
    let words = |part: &str| {
        let text = story[part]["text"].as_str()?.trim();
        (!text.is_empty()).then(|| text.to_string())
    };
    let colored = |part: &str| color(&story[part]["text_color"]);
    let title_color = colored("title").unwrap_or_else(|| "#ffffff".to_string());
    Some(BlendStory {
        title: words("title")?,
        subtitle: words("subtitle"),
        body: words("body"),
        image_url: story["image"]
            .as_str()
            .or_else(|| story["image"]["url"].as_str())
            .and_then(picture_url),
        background: color(&story["background_color"]).unwrap_or_else(|| "#000000".to_string()),
        text_color: colored("subtitle")
            .or_else(|| colored("body"))
            .unwrap_or_else(|| title_color.clone()),
        title_color,
    })
}

/// It ends up in a style, so nothing but a plain color passes.
fn color(value: &Value) -> Option<String> {
    let color = value.as_str()?;
    let digits = color.strip_prefix('#')?;
    (digits.len() == 6 && digits.bytes().all(|digit| digit.is_ascii_hexdigit()))
        .then(|| color.to_ascii_lowercase())
}

/// The number next to the percent sign, on the side where a language puts it.
fn percent(text: &str) -> Option<u8> {
    let sign = text.find('%')?;
    let is_part = |letter: char| letter.is_ascii_digit() || matches!(letter, '.' | ',');
    let before = text[..sign].trim_end();
    let before = &before[before.trim_end_matches(is_part).len()..];
    let after = text[sign + 1..].trim_start();
    let after = &after[..after.len() - after.trim_start_matches(is_part).len()];
    let read = |number: &str| {
        let number = number.trim_matches(|letter: char| !letter.is_ascii_digit());
        number.replace(',', ".").parse::<f64>().ok()
    };
    let percent = read(before).or_else(|| read(after))?.round();
    (0.0..=100.0).contains(&percent).then_some(percent as u8)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_blend_knows_its_people_and_the_account_comes_first() {
        let playlist = json!({ "attributes": { "format": "blend", "formatAttributes": [
            { "key": "madeFor.username", "value": "sam" },
            { "key": "blend.userinfo-ines.7.username", "value": "ines.7" },
            { "key": "blend.userinfo-ines.7.name", "value": "Ines" },
            { "key": "blend.userinfo-ines.7.profileimage", "value": "https://i.scdn.co/image/ines" },
            { "key": "blend.userinfo-sam.username", "value": "sam" },
            { "key": "blend.userinfo-sam.name", "value": "Sam" },
            { "key": "blend.userinfo-sam.profileimage", "value": "" },
        ] } });
        let people = parse_people(&playlist, "sam");
        assert_eq!(
            people,
            [
                person("sam", Some("Sam"), None),
                person("ines.7", Some("Ines"), Some("https://i.scdn.co/image/ines")),
            ]
        );
        assert!(parse_people(&json!({ "attributes": { "format": "" } }), "sam").is_empty());
    }

    #[test]
    fn a_song_of_a_blend_says_who_plays_it_and_who_only_plays_the_artist() {
        let users = json!({ "attributed_users": [
            { "username": "sam", "display_name": "Sam", "image_url": "",
              "description": "Słucha tego artysty" },
            { "username": "ines", "display_name": "", "image_url": "https://i.scdn.co/image/ines" },
            { "username": "" },
        ] });
        let line = json!({ "formatAttributes": [
            { "key": "multiUserAttributionType", "value": "ARTIST_ATTRIBUTION,TRACK_ATTRIBUTION" },
            { "key": "multiUserAttributionMetadata", "value": users.to_string() },
        ] });
        assert_eq!(
            blended_for(&line),
            [
                BlendedFor {
                    person: person("sam", Some("Sam"), None),
                    because: BlendReason::PlaysArtist,
                },
                BlendedFor {
                    person: person("ines", None, Some("https://i.scdn.co/image/ines")),
                    because: BlendReason::PlaysSong,
                },
            ]
        );
        assert!(blended_for(&json!({ "addedBy": "sam" })).is_empty());
    }

    #[test]
    fn the_stories_of_two_people_tell_how_much_alike_they_listen() {
        let words = |text: &str| json!({ "text": text, "text_color": "#F1D1D3" });
        let answer = json!({
            "intro_story": {
                "title1": words("Your taste match is 93%"),
                "subtitle1": words("This is something to brag about."),
                "title2": null,
                "background_color": "#4C3857",
            },
            "stories": [
                { "title": null, "background_color": "#4C3857" },
                { "title": words("Sam + Ines"), "subtitle": words("93% taste match"),
                  "body": words("One song"), "image": "https://i.scdn.co/image/song",
                  "background_color": "red;}" },
            ],
        });
        let two = || vec![person("sam", None, None), person("ines", None, None)];
        let blend = parse_stories(&answer, two());
        assert_eq!(blend.taste_match, Some(93));
        assert_eq!(blend.stories.len(), 2);
        assert_eq!(blend.stories[0].background, "#4c3857");
        assert_eq!(blend.stories[0].body, None);
        assert_eq!(blend.stories[1].background, "#000000");
        assert_eq!(
            blend.stories[1].image_url.as_deref(),
            Some("https://i.scdn.co/image/song")
        );

        // In a group every percentage is about somebody else.
        let mut group = two();
        group.push(person("leo", None, None));
        assert_eq!(parse_stories(&answer, group).taste_match, None);
        // Without stories the blend still has its people.
        let quiet = parse_stories(&Value::Null, two());
        assert_eq!((quiet.people.len(), quiet.stories.len()), (2, 0));
    }

    #[test]
    fn a_percentage_is_found_in_every_language() {
        assert_eq!(percent("Zgodność gustów: 93 %"), Some(93));
        assert_eq!(percent("Müzik zevki uyumunuz %87"), Some(87));
        assert_eq!(percent("100% match"), Some(100));
        assert_eq!(percent("Fini. 93,5 % pareil"), Some(94));
        assert_eq!(percent("Match: %87. Great!"), Some(87));
        assert_eq!(percent("200%"), None);
        assert_eq!(percent("no number"), None);
    }
}
