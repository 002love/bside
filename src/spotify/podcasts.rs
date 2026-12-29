//! Spotify's Web API includes account-specific resume points alongside episode metadata.
use http::Method;
use librespot_core::session::Session;
use serde_json::Value;

use super::service::{Payload, ServiceError, send};
use crate::library::model::{Episode, NamedUri, PodcastList, Podcasts, Show};

const API: &str = "https://api.spotify.com/v1";

async fn get(session: &Session, path: &str) -> Result<Value, ServiceError> {
    let bytes = send(
        session,
        Method::GET,
        &format!("{API}/{path}"),
        Payload::None,
    )
    .await?;
    serde_json::from_slice(&bytes).map_err(|e| ServiceError::Unreadable(e.to_string()))
}

pub(super) async fn keep(session: &Session, uri: &str, kept: bool) -> Result<(), ServiceError> {
    let method = if kept { Method::PUT } else { Method::DELETE };
    let url = format!("{API}/me/library?uris={uri}");
    send(session, method, &url, Payload::None).await.map(drop)
}

fn text(item: &Value, field: &str) -> String {
    item[field].as_str().unwrap_or_default().trim().to_string()
}

fn image(item: &Value) -> Option<String> {
    item["images"][0]["url"].as_str().map(str::to_owned)
}

fn named(item: &Value, kind: &str) -> Option<NamedUri> {
    let uri = text(item, "uri");
    let id = uri.strip_prefix(kind)?;
    if id.is_empty() || !id.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return None;
    }
    Some(NamedUri {
        uri,
        name: text(item, "name"),
    })
}

fn show(item: &Value, is_saved: bool) -> Option<Show> {
    let NamedUri { uri, name } = named(item, "spotify:show:")?;
    Some(Show {
        uri,
        name,
        publisher: text(item, "publisher"),
        description: text(item, "description"),
        image_url: image(item),
        is_saved,
    })
}

fn episode(item: &Value, is_saved: bool) -> Option<Episode> {
    let NamedUri { uri, name } = named(item, "spotify:episode:")?;
    let duration_ms = item["duration_ms"].as_i64().unwrap_or_default().max(0);
    let point = &item["resume_point"];
    let played = point["fully_played"].as_bool().unwrap_or(false);
    let position = point["resume_position_ms"].as_i64().unwrap_or_default();
    Some(Episode {
        uri,
        name,
        show: named(&item["show"], "spotify:show:"),
        description: text(item, "description"),
        image_url: image(item).or_else(|| image(&item["show"])),
        release_date: text(item, "release_date"),
        duration_ms,
        resume_ms: if !played && (0..duration_ms).contains(&position) {
            position
        } else {
            0
        },
        played,
        playable: item["is_playable"].as_bool().unwrap_or(true),
        is_saved,
    })
}

// Advance by the requested page size, including unavailable or removed items.
fn items<'a>(
    page: &'a Value,
    result: &mut Podcasts,
    next: usize,
) -> Result<&'a [Value], ServiceError> {
    let entries = page["items"]
        .as_array()
        .ok_or_else(|| ServiceError::Unreadable("Missing items".into()))?;
    if page["next"].is_string() {
        result.next_offset = Some(next);
    }
    Ok(entries)
}

pub(crate) async fn fetch(
    session: &Session,
    list: PodcastList,
    offset: usize,
) -> Result<Podcasts, ServiceError> {
    let mut result = Podcasts::default();
    let page = format!("offset={offset}&limit=30");
    match list {
        PodcastList::Shows => {
            let data = get(session, &format!("me/shows?{page}")).await?;
            let rows = items(&data, &mut result, offset.saturating_add(30))?;
            result
                .shows
                .extend(rows.iter().filter_map(|row| show(&row["show"], true)));
            return Ok(result);
        }
        PodcastList::Episodes => {
            let data = get(session, &format!("me/episodes?{page}")).await?;
            let rows = items(&data, &mut result, offset.saturating_add(30))?;
            result
                .episodes
                .extend(rows.iter().filter_map(|row| episode(&row["episode"], true)));
            return Ok(result);
        }
        PodcastList::Show(uri) => {
            let id = uri
                .strip_prefix("spotify:show:")
                .ok_or(ServiceError::NotFound)?;
            let path = format!("shows/{id}");
            if offset == 0 {
                let data = get(session, &path).await?;
                result
                    .shows
                    .push(show(&data, false).ok_or(ServiceError::NotFound)?);
            }
            let data = get(session, &format!("{path}/episodes?{page}")).await?;
            let rows = items(&data, &mut result, offset.saturating_add(30))?;
            result
                .episodes
                .extend(rows.iter().filter_map(|row| episode(row, false)));
        }
        PodcastList::Search(q) => {
            return super::catalog::search_podcasts(session, &q, offset, 10).await;
        }
    }

    // Best-effort membership check for the show page (in chunks of at most 40 URIs).
    // Never fail the whole page if Spotify's Web API rate-limits or withholds library state.
    let uris: Vec<String> = result
        .shows
        .iter()
        .map(|s| s.uri.clone())
        .chain(result.episodes.iter().map(|e| e.uri.clone()))
        .collect();
    if !uris.is_empty() {
        let mut flags = Vec::with_capacity(uris.len());
        let mut ok = true;
        for chunk in uris.chunks(40) {
            match get(
                session,
                &format!("me/library/contains?uris={}", chunk.join(",")),
            )
            .await
            {
                Ok(Value::Array(items)) if items.len() == chunk.len() => {
                    flags.extend(items.into_iter().map(|v| v.as_bool().unwrap_or(false)));
                }
                Ok(_) => {
                    log::warn!("Spotify returned unexpected podcast membership shape");
                    ok = false;
                    break;
                }
                Err(err) => {
                    log::warn!("Could not check saved podcast state: {err}");
                    ok = false;
                    break;
                }
            }
        }
        if ok {
            let saved = result
                .shows
                .iter_mut()
                .map(|s| &mut s.is_saved)
                .chain(result.episodes.iter_mut().map(|e| &mut e.is_saved));
            for (flag, is_saved) in saved.zip(flags) {
                *flag = is_saved;
            }
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_unfinished_episodes_resume() {
        let mut item = json!({"uri":"spotify:episode:ABC", "name":"Today", "duration_ms":90000,
          "show":{"uri":"spotify:show:abc","images":[{"url":"cover"}]},
          "resume_point":{"fully_played":false,"resume_position_ms":45000}});
        let ep = episode(&item, true).unwrap();
        assert_eq!(ep.show.unwrap().uri, "spotify:show:abc");
        assert_eq!(ep.image_url.as_deref(), Some("cover"));
        assert_eq!(ep.resume_ms, 45000);
        item["resume_point"]["fully_played"] = json!(true);
        let replay = episode(&item, false).unwrap();
        assert!(replay.played);
        assert_eq!(replay.resume_ms, 0);
        item["resume_point"] = json!({"resume_position_ms":90001});
        assert_eq!(episode(&item, false).unwrap().resume_ms, 0);
        assert!(episode(&Value::Null, true).is_none());
    }
}
