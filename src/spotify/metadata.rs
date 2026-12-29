use std::collections::{BTreeSet, HashMap};
use std::fmt::Write as _;

use anyhow::{Result, anyhow};
use librespot_core::{SpotifyId, SpotifyUri, session::Session};
use librespot_protocol::{
    extended_metadata::{BatchedEntityRequest, EntityRequest, ExtensionQuery},
    extension_kind::ExtensionKind,
    metadata::{
        Album as ProtoAlbum, Artist as ProtoArtist, Date as ProtoDate, Episode as ProtoEpisode,
        Image as ProtoImage, Track as ProtoTrack, album::Type as ProtoAlbumType,
        image::Size as ProtoImageSize,
    },
    playlist4_external::{ListAttributes, SelectedListContent},
};
use protobuf::{EnumOrUnknown, Message};

use super::models::{
    FriendTrack, LiveEntry, NameCache, NamedUri, PlaylistInfo, is_spotify_dj_context,
    playlist_id_from_uri, user_id_from_uri,
};
use super::profile::json_str;

pub(super) enum ItemMetadata {
    Track(ProtoTrack),
    Episode(ProtoEpisode),
}

pub fn format_proto_date(date: &ProtoDate) -> Option<String> {
    let year = date.year.filter(|&y| y > 0)?;
    match date.month.filter(|m| (1..=12).contains(m)) {
        Some(month) => match date.day.filter(|d| (1..=31).contains(d)) {
            Some(day) => Some(format!("{year:04}-{month:02}-{day:02}")),
            None => Some(format!("{year:04}-{month:02}")),
        },
        None => Some(format!("{year:04}")),
    }
}

fn bytes_to_hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

pub(super) fn extract_playlist_image_url(attrs: &ListAttributes) -> Option<String> {
    let preferred_targets = ["default", "large", "small"];
    for target in preferred_targets {
        if let Some(url) = attrs
            .picture_size
            .iter()
            .find(|ps| ps.target_name().eq_ignore_ascii_case(target) && !ps.url().is_empty())
            .map(|ps| ps.url().to_string())
        {
            return Some(url);
        }
    }
    if let Some(url) = attrs
        .picture_size
        .iter()
        .find(|ps| !ps.url().is_empty())
        .map(|ps| ps.url().to_string())
    {
        return Some(url);
    }
    if !attrs.picture().is_empty() {
        return Some(format!(
            "https://i.scdn.co/image/{}",
            bytes_to_hex(attrs.picture())
        ));
    }
    None
}

pub(super) fn extract_cover_url(images: &[ProtoImage]) -> Option<String> {
    let pick = images
        .iter()
        .find(|img| {
            img.size.and_then(|s| s.enum_value().ok()) == Some(ProtoImageSize::LARGE)
                && !img.file_id().is_empty()
        })
        .or_else(|| {
            images.iter().find(|img| {
                img.size.and_then(|s| s.enum_value().ok()) == Some(ProtoImageSize::DEFAULT)
                    && !img.file_id().is_empty()
            })
        })
        .or_else(|| images.iter().find(|img| !img.file_id().is_empty()))?;

    Some(format!(
        "https://i.scdn.co/image/{}",
        bytes_to_hex(pick.file_id())
    ))
}

fn format_album_type(album_type: Option<EnumOrUnknown<ProtoAlbumType>>) -> Option<String> {
    match album_type?.enum_value().ok()? {
        ProtoAlbumType::ALBUM => Some("ALBUM".to_string()),
        ProtoAlbumType::SINGLE => Some("SINGLE".to_string()),
        ProtoAlbumType::EP => Some("EP".to_string()),
        ProtoAlbumType::COMPILATION => Some("COMPILATION".to_string()),
        ProtoAlbumType::AUDIOBOOK => Some("AUDIOBOOK".to_string()),
        ProtoAlbumType::PODCAST => Some("PODCAST".to_string()),
    }
}

/// Result of a batched `TRACK_V4` / `EPISODE_V4` metadata lookup.
#[derive(Default)]
pub(super) struct ItemsMetadataOutcome {
    pub(super) items: HashMap<String, ItemMetadata>,
    /// True if any provider error, transient item error (429/401/403/5xx), missing extension
    /// array, or malformed protobuf occurred. Definitive missing items (`204`/`404`/`410` or
    /// omitted from a healthy extension array) do NOT mark the batch incomplete.
    pub(super) incomplete: bool,
    /// True when Spotify explicitly returned `429 Too Many Requests`.
    pub(super) rate_limited: bool,
}

pub(super) async fn fetch_items_metadata(
    session: &Session,
    entity_uris: &[String],
) -> Result<HashMap<String, ItemMetadata>> {
    Ok(fetch_items_metadata_checked(session, entity_uris)
        .await?
        .items)
}

/// Fetches batched `TRACK_V4` / `EPISODE_V4` metadata and distinguishes definitive omissions
/// (`204`/`404`/`410` or omitted in a healthy response) from transient failures (`429`/`5xx`/
/// `401`/`403`/missing extension array/corrupt protobuf).
pub(super) async fn fetch_items_metadata_checked(
    session: &Session,
    entity_uris: &[String],
) -> Result<ItemsMetadataOutcome> {
    if entity_uris.is_empty() {
        return Ok(ItemsMetadataOutcome::default());
    }

    let unique: BTreeSet<&String> = entity_uris.iter().collect();
    let mut requested_track = false;
    let mut requested_episode = false;
    let entity_request: Vec<EntityRequest> = unique
        .iter()
        .map(|uri| {
            let kind = if uri.starts_with("spotify:episode:") {
                requested_episode = true;
                ExtensionKind::EPISODE_V4
            } else {
                requested_track = true;
                ExtensionKind::TRACK_V4
            };
            EntityRequest {
                entity_uri: (*uri).clone(),
                query: vec![ExtensionQuery {
                    extension_kind: EnumOrUnknown::new(kind),
                    ..Default::default()
                }],
                ..Default::default()
            }
        })
        .collect();

    let req = BatchedEntityRequest {
        entity_request,
        ..Default::default()
    };

    let resp = match session.spclient().get_extended_metadata(req).await {
        Ok(resp) => resp,
        Err(e) if e.kind == librespot_core::error::ErrorKind::ResourceExhausted => {
            return Ok(ItemsMetadataOutcome {
                items: HashMap::new(),
                incomplete: true,
                rate_limited: true,
            });
        }
        Err(e) => return Err(anyhow!("Failed to fetch batched item metadata: {e}")),
    };

    Ok(parse_items_metadata_response(
        &resp,
        requested_track,
        requested_episode,
    ))
}

fn parse_items_metadata_response(
    resp: &librespot_protocol::extended_metadata::BatchedExtensionResponse,
    requested_track: bool,
    requested_episode: bool,
) -> ItemsMetadataOutcome {
    let mut out = ItemsMetadataOutcome::default();
    let mut saw_track_array = false;
    let mut saw_episode_array = false;

    for array in &resp.extended_metadata {
        let kind = array.extension_kind.enum_value();
        match kind {
            Ok(ExtensionKind::TRACK_V4) => saw_track_array = true,
            Ok(ExtensionKind::EPISODE_V4) => saw_episode_array = true,
            _ => continue,
        }

        let provider_status = array.header.provider_error_status;
        if provider_status == 429 {
            out.incomplete = true;
            out.rate_limited = true;
        } else if provider_status != 0 && !matches!(provider_status, 200 | 204 | 404 | 410) {
            out.incomplete = true;
        }

        for data in &array.extension_data {
            let status = data.header.status_code;
            match status {
                0 | 200 => {
                    let parsed = match kind {
                        Ok(ExtensionKind::TRACK_V4) => data
                            .extension_data
                            .as_ref()
                            .and_then(|any| ProtoTrack::parse_from_bytes(&any.value).ok())
                            .map(ItemMetadata::Track),
                        Ok(ExtensionKind::EPISODE_V4) => data
                            .extension_data
                            .as_ref()
                            .and_then(|any| ProtoEpisode::parse_from_bytes(&any.value).ok())
                            .map(ItemMetadata::Episode),
                        _ => None,
                    };
                    if let Some(item) = parsed {
                        out.items.insert(data.entity_uri.clone(), item);
                    } else {
                        out.incomplete = true;
                    }
                }
                // Definitive unavailable/delisted item — omit cleanly without wedging cursors.
                204 | 404 | 410 => {}
                429 => {
                    out.incomplete = true;
                    out.rate_limited = true;
                }
                _ => {
                    out.incomplete = true;
                }
            }
        }
    }

    if (requested_track && !saw_track_array) || (requested_episode && !saw_episode_array) {
        out.incomplete = true;
    }

    out
}

pub(super) async fn resolve_missing_names(
    session: &Session,
    entries: &[LiveEntry],
    cache: &mut NameCache,
) {
    let missing_users: BTreeSet<String> = entries
        .iter()
        .map(|e| user_id_from_uri(&e.user_uri))
        .filter(|id| !id.is_empty() && !cache.profiles.contains_key(id))
        .collect();

    for uid in missing_users {
        if let Ok(bytes) = session
            .spclient()
            .get_user_profile(&uid, Some(0), Some(0))
            .await
            && let Ok(json) = serde_json::from_slice::<serde_json::Value>(&bytes)
        {
            let name = json_str(&json, &["name", "display_name", "displayName"]);
            let image_url = json_str(&json, &["image_url", "imageUrl"]);
            cache.profiles.insert(uid, (name, image_url));
        }
    }

    let missing_playlists: BTreeSet<String> = entries
        .iter()
        .filter(|e| !is_spotify_dj_context(e.context_uri.as_deref(), None))
        .filter_map(|e| e.context_uri.as_deref().and_then(playlist_id_from_uri))
        .filter(|id| !cache.playlists.contains_key(id))
        .collect();

    for pid in missing_playlists {
        let info = match SpotifyId::from_base62(&pid) {
            Ok(spotify_id) => match session.spclient().get_playlist(&spotify_id).await {
                Ok(bytes) => match SelectedListContent::parse_from_bytes(&bytes) {
                    Ok(list) => PlaylistInfo {
                        name: list.attributes.name().to_string(),
                        owner: list
                            .owner_username
                            .as_deref()
                            .filter(|s| !s.is_empty())
                            .map(str::to_string),
                        is_private: false,
                        total_tracks: list.length,
                        image_url: extract_playlist_image_url(&list.attributes),
                    },
                    Err(_) => PlaylistInfo {
                        name: String::new(),
                        owner: None,
                        is_private: true,
                        total_tracks: None,
                        image_url: None,
                    },
                },
                Err(_) => PlaylistInfo {
                    name: String::new(),
                    owner: None,
                    is_private: true,
                    total_tracks: None,
                    image_url: None,
                },
            },
            Err(_) => PlaylistInfo {
                name: String::new(),
                owner: None,
                is_private: true,
                total_tracks: None,
                image_url: None,
            },
        };
        cache.playlists.insert(pid, info);
    }

    let mut missing_albums: BTreeSet<String> = BTreeSet::new();
    let mut missing_artists: BTreeSet<String> = BTreeSet::new();
    for entry in entries {
        let Some(ctx_uri) = entry.context_uri.as_deref() else {
            continue;
        };
        if ctx_uri.starts_with("spotify:album:") && !cache.albums.contains_key(ctx_uri) {
            let satisfied_by_track = cache.tracks.get(&entry.track_uri).is_some_and(|t| {
                t.album
                    .as_ref()
                    .is_some_and(|a| a.uri == ctx_uri && !a.name.is_empty())
            });
            if !satisfied_by_track {
                missing_albums.insert(ctx_uri.to_string());
            }
        } else if ctx_uri.starts_with("spotify:artist:") && !cache.artists.contains_key(ctx_uri) {
            let satisfied_by_track = cache.tracks.get(&entry.track_uri).is_some_and(|t| {
                t.artists
                    .iter()
                    .any(|a| a.uri == ctx_uri && !a.name.is_empty())
                    || t.artist
                        .as_ref()
                        .is_some_and(|a| a.uri == ctx_uri && !a.name.is_empty())
            });
            if !satisfied_by_track {
                missing_artists.insert(ctx_uri.to_string());
            }
        }
    }

    if !missing_albums.is_empty() || !missing_artists.is_empty() {
        let mut entity_request: Vec<EntityRequest> =
            Vec::with_capacity(missing_albums.len() + missing_artists.len());
        for uri in &missing_albums {
            entity_request.push(EntityRequest {
                entity_uri: uri.clone(),
                query: vec![ExtensionQuery {
                    extension_kind: EnumOrUnknown::new(ExtensionKind::ALBUM_V4),
                    ..Default::default()
                }],
                ..Default::default()
            });
        }
        for uri in &missing_artists {
            entity_request.push(EntityRequest {
                entity_uri: uri.clone(),
                query: vec![ExtensionQuery {
                    extension_kind: EnumOrUnknown::new(ExtensionKind::ARTIST_V4),
                    ..Default::default()
                }],
                ..Default::default()
            });
        }

        let req = BatchedEntityRequest {
            entity_request,
            ..Default::default()
        };

        if let Ok(resp) = session.spclient().get_extended_metadata(req).await {
            for array in resp.extended_metadata {
                match array.extension_kind.enum_value() {
                    Ok(ExtensionKind::ALBUM_V4) => {
                        for data in array.extension_data {
                            if !matches!(data.header.status_code, 0 | 200) {
                                continue;
                            }
                            if let Some(any) = data.extension_data.as_ref()
                                && let Ok(album) = ProtoAlbum::parse_from_bytes(&any.value)
                            {
                                let name = album.name().to_string();
                                let cover_url = album
                                    .cover_group
                                    .as_ref()
                                    .and_then(|g| extract_cover_url(&g.image))
                                    .or_else(|| extract_cover_url(&album.cover));
                                if !name.is_empty() {
                                    cache
                                        .albums
                                        .insert(data.entity_uri.clone(), (name, cover_url));
                                }
                            }
                        }
                    }
                    Ok(ExtensionKind::ARTIST_V4) => {
                        for data in array.extension_data {
                            if !matches!(data.header.status_code, 0 | 200) {
                                continue;
                            }
                            if let Some(any) = data.extension_data.as_ref()
                                && let Ok(artist) = ProtoArtist::parse_from_bytes(&any.value)
                            {
                                let name = artist.name().to_string();
                                if !name.is_empty() {
                                    cache.artists.insert(data.entity_uri.clone(), name);
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }

            // Avoid repeatedly refetching context URIs that returned no metadata.
            for uri in missing_albums {
                cache.albums.entry(uri).or_insert_with(|| (String::new(), None));
            }
            for uri in missing_artists {
                cache.artists.entry(uri).or_default();
            }
        }
    }
}

pub(super) fn build_track_from_proto(uri: &str, t: &ProtoTrack) -> FriendTrack {
    let name = if !t.name().is_empty() {
        t.name().to_string()
    } else {
        uri.to_string()
    };

    let artists: Vec<NamedUri> = t
        .artist
        .iter()
        .map(|a| {
            let artist_uri = SpotifyId::from_raw(a.gid())
                .ok()
                .and_then(|id| SpotifyUri::Artist { id }.to_uri().ok())
                .unwrap_or_default();
            NamedUri {
                uri: artist_uri,
                name: a.name().to_string(),
            }
        })
        .collect();
    let artist = artists.first().cloned();

    let album_proto = t.album.as_ref();
    let album = album_proto.map(|al| {
        let album_uri = SpotifyId::from_raw(al.gid())
            .ok()
            .and_then(|id| SpotifyUri::Album { id }.to_uri().ok())
            .unwrap_or_default();
        NamedUri {
            uri: album_uri,
            name: al.name().to_string(),
        }
    });

    let isrc = t
        .external_id
        .iter()
        .find(|ext| ext.type_().eq_ignore_ascii_case("isrc"))
        .map(|ext| ext.id().to_string())
        .filter(|s| !s.is_empty());

    let album_type = album_proto.and_then(|al| {
        format_album_type(al.type_).or_else(|| {
            al.type_str
                .as_deref()
                .filter(|s| !s.is_empty())
                .map(|s| s.to_uppercase())
        })
    });

    let release_date = album_proto
        .and_then(|al| al.date.as_ref())
        .and_then(format_proto_date);

    let album_label = album_proto
        .and_then(|al| al.label.as_deref())
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let cover_url = album_proto.and_then(|al| {
        al.cover_group
            .as_ref()
            .and_then(|g| extract_cover_url(&g.image))
            .or_else(|| extract_cover_url(&al.cover))
    });

    FriendTrack {
        uri: uri.to_string(),
        name,
        image_url: cover_url.clone(),
        album,
        artist,
        context: None,
        item_type: "track".to_string(),
        artists,
        duration_ms: t.duration.map(i64::from),
        popularity: t.popularity,
        explicit: t.explicit,
        track_number: t.number,
        disc_number: t.disc_number,
        isrc,
        album_type,
        release_date,
        album_label,
        cover_url,
        skipped_intro_ms: 0,
    }
}

pub(super) fn build_episode_from_proto(uri: &str, ep: &ProtoEpisode) -> FriendTrack {
    let name = if !ep.name().is_empty() {
        ep.name().to_string()
    } else {
        uri.to_string()
    };

    let show_proto = ep.show.as_ref();
    let show_named = show_proto.map(|show| {
        let show_uri = SpotifyId::from_raw(show.gid())
            .ok()
            .and_then(|id| SpotifyUri::Show { id }.to_uri().ok())
            .unwrap_or_default();
        NamedUri {
            uri: show_uri,
            name: show.name().to_string(),
        }
    });

    let artists = show_named.clone().into_iter().collect();
    let release_date = ep.publish_time.as_ref().and_then(format_proto_date);
    let cover_url = ep
        .cover_image
        .as_ref()
        .and_then(|g| extract_cover_url(&g.image))
        .or_else(|| {
            show_proto
                .and_then(|s| s.cover_image.as_ref())
                .and_then(|g| extract_cover_url(&g.image))
        });
    let album_type = Some(
        if show_proto.is_some_and(|s| s.is_audiobook()) || ep.is_audiobook_chapter() {
            "AUDIOBOOK".to_string()
        } else {
            "PODCAST".to_string()
        },
    );
    let album_label = show_proto
        .and_then(|s| s.publisher.as_deref())
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    FriendTrack {
        uri: uri.to_string(),
        name,
        image_url: cover_url.clone(),
        album: show_named.clone(),
        artist: show_named,
        context: None,
        item_type: "episode".to_string(),
        artists,
        duration_ms: ep.duration.map(i64::from),
        popularity: None,
        explicit: ep.explicit,
        track_number: ep.number,
        disc_number: None,
        isrc: None,
        album_type,
        release_date,
        album_label,
        cover_url,
        skipped_intro_ms: 0,
    }
}

#[cfg(test)]
mod tests {
    use librespot_protocol::entity_extension_data::EntityExtensionData;
    use librespot_protocol::extended_metadata::{
        BatchedExtensionResponse, EntityExtensionDataArray,
    };
    use protobuf::Message;

    use super::*;

    fn track_entry(uri: &str, status: i32, payload: Option<Vec<u8>>) -> EntityExtensionData {
        let mut entry = EntityExtensionData::new();
        entry.entity_uri = uri.to_string();
        entry.header.mut_or_insert_default().status_code = status;
        if let Some(value) = payload {
            entry.extension_data.mut_or_insert_default().value = value;
        }
        entry
    }

    fn track_array(provider_status: i32, entries: Vec<EntityExtensionData>) -> EntityExtensionDataArray {
        let mut arr = EntityExtensionDataArray::new();
        arr.extension_kind = EnumOrUnknown::new(ExtensionKind::TRACK_V4);
        arr.header.mut_or_insert_default().provider_error_status = provider_status;
        arr.extension_data = entries;
        arr
    }

    #[test]
    fn definitive_204_404_410_and_omitted_uris_do_not_mark_batch_incomplete() {
        let mut proto = ProtoTrack::new();
        proto.name = Some("One More Time".to_string());
        let bytes = proto.write_to_bytes().unwrap();

        let mut resp = BatchedExtensionResponse::new();
        resp.extended_metadata.push(track_array(
            0,
            vec![
                track_entry("spotify:track:ok", 200, Some(bytes)),
                track_entry("spotify:track:nocontent", 204, None),
                track_entry("spotify:track:notfound", 404, None),
                track_entry("spotify:track:gone", 410, None),
                // spotify:track:omitted is intentionally absent from a healthy array
            ],
        ));

        let out = parse_items_metadata_response(&resp, true, false);
        assert!(!out.incomplete);
        assert!(!out.rate_limited);
        assert_eq!(out.items.len(), 1);
        assert!(out.items.contains_key("spotify:track:ok"));
    }

    #[test]
    fn transient_429_500_and_missing_array_mark_batch_incomplete() {
        // 429 item status sets both incomplete and rate_limited.
        let mut resp_429 = BatchedExtensionResponse::new();
        resp_429.extended_metadata.push(track_array(
            0,
            vec![track_entry("spotify:track:a", 429, None)],
        ));
        let out_429 = parse_items_metadata_response(&resp_429, true, false);
        assert!(out_429.incomplete);
        assert!(out_429.rate_limited);

        // 500 provider error sets incomplete without rate_limited.
        let mut resp_500 = BatchedExtensionResponse::new();
        resp_500.extended_metadata.push(track_array(500, vec![]));
        let out_500 = parse_items_metadata_response(&resp_500, true, false);
        assert!(out_500.incomplete);
        assert!(!out_500.rate_limited);

        // Missing TRACK_V4 extension array altogether sets incomplete.
        let resp_empty = BatchedExtensionResponse::new();
        let out_empty = parse_items_metadata_response(&resp_empty, true, false);
        assert!(out_empty.incomplete);
        assert!(!out_empty.rate_limited);
    }
}
