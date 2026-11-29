use anyhow::{Context, Result, anyhow};
use librespot_core::session::Session;

use super::models::{
    NamedUri, PublicPlaylist, SocialProfileItem, SocialRelationSnapshot, UserProfileSnapshot,
    user_id_from_uri,
};

pub(super) fn json_str(val: &serde_json::Value, keys: &[&str]) -> Option<String> {
    for key in keys {
        if let Some(s) = val.get(*key).and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
            return Some(s.to_string());
        }
    }
    None
}

fn json_i64(val: &serde_json::Value, keys: &[&str]) -> Option<i64> {
    for key in keys {
        if let Some(n) = val.get(*key).and_then(|v| v.as_i64()) {
            return Some(n);
        }
    }
    None
}

fn json_array<'a>(val: &'a serde_json::Value, keys: &[&str]) -> Option<&'a [serde_json::Value]> {
    for key in keys {
        if let Some(arr) = val.get(*key).and_then(|v| v.as_array()) {
            return Some(arr.as_slice());
        }
    }
    None
}

pub(super) fn parse_user_profile(user_uri: &str, json: &serde_json::Value) -> UserProfileSnapshot {
    let uid = user_id_from_uri(user_uri);
    let canonical_uri = json_str(json, &["uri"]).unwrap_or_else(|| {
        if user_uri.starts_with("spotify:user:") {
            user_uri.to_string()
        } else {
            format!("spotify:user:{uid}")
        }
    });
    let user_name = json_str(json, &["name", "display_name", "displayName"])
        .unwrap_or_else(|| uid.clone());
    let image_url = json_str(json, &["image_url", "imageUrl"]);
    let color = json_i64(json, &["color"]);
    let followers_count = json_i64(json, &["followers_count", "followersCount"]);
    let following_count = json_i64(json, &["following_count", "followingCount"]);

    let public_playlists_raw = json_array(json, &["public_playlists", "publicPlaylists"]);
    let public_playlists_present = public_playlists_raw.is_some();
    let total_public_playlists_count = json_i64(
        json,
        &["total_public_playlists_count", "totalPublicPlaylistsCount"],
    );
    let public_playlists = public_playlists_raw
        .unwrap_or(&[])
        .iter()
        .filter_map(|item| {
            let uri = json_str(item, &["uri"]).unwrap_or_default();
            let name = json_str(item, &["name"]).unwrap_or_default();
            if uri.is_empty() && name.is_empty() {
                return None;
            }
            Some(PublicPlaylist {
                uri,
                name,
                owner_name: json_str(item, &["owner_name", "ownerName"]),
                owner_uri: json_str(item, &["owner_uri", "ownerUri"]),
                followers_count: json_i64(item, &["followers_count", "followersCount"]),
                image_url: json_str(item, &["image_url", "imageUrl"]),
            })
        })
        .collect();

    let recently_played_artists_raw =
        json_array(json, &["recently_played_artists", "recentlyPlayedArtists"]);
    let recently_played_artists_present = recently_played_artists_raw.is_some();
    let recently_played_artists = recently_played_artists_raw
        .unwrap_or(&[])
        .iter()
        .filter_map(|item| {
            let uri = json_str(item, &["uri"]).unwrap_or_default();
            let name = json_str(item, &["name"]).unwrap_or_default();
            if uri.is_empty() && name.is_empty() {
                return None;
            }
            Some(NamedUri { uri, name })
        })
        .collect();

    UserProfileSnapshot {
        user_uri: canonical_uri,
        user_name,
        image_url,
        color,
        followers_count,
        following_count,
        public_playlists,
        public_playlists_present,
        total_public_playlists_count,
        recently_played_artists,
        recently_played_artists_present,
    }
}

#[allow(dead_code)]
pub async fn fetch_user_profile(session: &Session, user_uri: &str) -> Result<UserProfileSnapshot> {
    let uid = user_id_from_uri(user_uri);
    if uid.is_empty() {
        return Err(anyhow!("Invalid user URI: {user_uri}"));
    }

    let bytes = session
        .spclient()
        .get_user_profile(&uid, Some(50), Some(20))
        .await
        .map_err(|e| anyhow!("Failed to fetch user profile for {user_uri}: {e}"))?;

    let json: serde_json::Value = serde_json::from_slice(&bytes).with_context(|| {
        let preview = String::from_utf8_lossy(&bytes);
        let snippet: String = preview.chars().take(300).collect();
        format!("Failed to parse user profile JSON for {user_uri} (preview: {snippet})")
    })?;

    Ok(parse_user_profile(user_uri, &json))
}

fn classify_social_target_type(uri: &str) -> &'static str {
    if uri.starts_with("spotify:artist:") {
        "artist"
    } else if uri.starts_with("spotify:user:") {
        "user"
    } else {
        "other"
    }
}

pub(super) fn parse_social_relations(
    user_uri: &str,
    relation_type: &str,
    json: &serde_json::Value,
) -> SocialRelationSnapshot {
    let uid = user_id_from_uri(user_uri);
    let canonical_uri = if user_uri.starts_with("spotify:user:") {
        user_uri.to_string()
    } else {
        format!("spotify:user:{uid}")
    };

    let raw_items = json_array(
        json,
        &["profiles", "users", "items", "followers", "following"],
    );
    let list_present = raw_items.is_some();

    let items = raw_items
        .unwrap_or(&[])
        .iter()
        .filter_map(|item| {
            let uri = json_str(item, &["uri"]).unwrap_or_default();
            if uri.is_empty() {
                return None;
            }
            let name = json_str(item, &["name", "display_name", "displayName"])
                .unwrap_or_else(|| user_id_from_uri(&uri));
            let target_type = classify_social_target_type(&uri).to_string();
            Some(SocialProfileItem {
                uri,
                name,
                image_url: json_str(item, &["image_url", "imageUrl"]),
                color: json_i64(item, &["color"]),
                followers_count: json_i64(item, &["followers_count", "followersCount"]),
                following_count: json_i64(item, &["following_count", "followingCount"]),
                target_type,
            })
        })
        .collect();

    SocialRelationSnapshot {
        user_uri: canonical_uri,
        relation_type: relation_type.to_string(),
        items,
        list_present,
    }
}

pub async fn fetch_user_followers(
    session: &Session,
    user_uri: &str,
) -> Result<SocialRelationSnapshot> {
    let uid = user_id_from_uri(user_uri);
    if uid.is_empty() {
        return Err(anyhow!("Invalid user URI: {user_uri}"));
    }

    let bytes = session
        .spclient()
        .get_user_followers(&uid)
        .await
        .map_err(|e| anyhow!("Failed to fetch user followers for {user_uri}: {e}"))?;

    let json: serde_json::Value = serde_json::from_slice(&bytes).with_context(|| {
        let preview = String::from_utf8_lossy(&bytes);
        let snippet: String = preview.chars().take(300).collect();
        format!("Failed to parse user followers JSON for {user_uri} (preview: {snippet})")
    })?;

    Ok(parse_social_relations(user_uri, "follower", &json))
}

pub async fn fetch_user_following(
    session: &Session,
    user_uri: &str,
) -> Result<SocialRelationSnapshot> {
    let uid = user_id_from_uri(user_uri);
    if uid.is_empty() {
        return Err(anyhow!("Invalid user URI: {user_uri}"));
    }

    let bytes = session
        .spclient()
        .get_user_following(&uid)
        .await
        .map_err(|e| anyhow!("Failed to fetch user following for {user_uri}: {e}"))?;

    let json: serde_json::Value = serde_json::from_slice(&bytes).with_context(|| {
        let preview = String::from_utf8_lossy(&bytes);
        let snippet: String = preview.chars().take(300).collect();
        format!("Failed to parse user following JSON for {user_uri} (preview: {snippet})")
    })?;

    Ok(parse_social_relations(user_uri, "following", &json))
}
