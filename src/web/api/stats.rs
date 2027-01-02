use std::collections::{HashMap, HashSet};

use anyhow::Result;
use axum::Json;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode, Uri};
use axum::response::IntoResponse;
use chrono::Utc;
use serde::{Deserialize, Serialize};

use super::query::{
    JsonResponse, cached_json, cached_json_with_presence, clean_opt_str, parse_bool,
    parse_offset_usize, parse_opt_i64, parse_opt_usize, parse_users_filter, run_db_read,
};
use crate::db::{
    Database, FriendSummary, ListenKind, ListenRecord, OverlapOptions,
    PreviousPeriodSummary, ProfileEvent, RebuiltTrack, StatsSummary, StoredProfile, spotify_uri_to_url,
};
use crate::web::error::ApiError;
use crate::web::live::AccountProfile;
use crate::web::router::AppState;

#[derive(Debug, Serialize)]
struct ApiListenRecord {
    #[serde(flatten)]
    record: ListenRecord,
    spotify_url: String,
    user_image_url: Option<String>,
}

#[derive(Debug, Serialize)]
pub(in crate::web) struct ApiHistoryResponse {
    items: Vec<ApiListenRecord>,
    total: i64,
    limit: usize,
    offset: usize,
    has_more: bool,
}

#[derive(Debug, Serialize)]
pub(in crate::web) struct ApiFriendSummary {
    #[serde(flatten)]
    friend: FriendSummary,
    is_self: bool,
}

#[derive(Debug, Serialize)]
pub(in crate::web) struct ApiStoredProfile {
    #[serde(flatten)]
    profile: StoredProfile,
    is_self: bool,
}

#[derive(Debug, Serialize)]
pub(in crate::web) struct OverviewResponse {
    stats: StatsSummary,
    previous_period: Option<PreviousPeriodSummary>,
    friends_summary: Vec<ApiFriendSummary>,
    recent_listens: Vec<ApiListenRecord>,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct OverviewQuery {
    #[serde(default, deserialize_with = "optional_bool")]
    include_friends: Option<bool>,
    users: Option<String>,
    friend: Option<String>,
    days: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct FeedQuery {
    limit: Option<String>,
}

/// The page asks for 50 at a time, an export for as many as this.
const MAX_HISTORY_PAGE: usize = 1_000;

#[derive(Debug, Deserialize)]
pub(in crate::web) struct HistoryQuery {
    users: Option<String>,
    friend: Option<String>,
    days: Option<String>,
    limit: Option<String>,
    offset: Option<String>,
    q: Option<String>,
    kind: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct ContextsQuery {
    users: Option<String>,
    friend: Option<String>,
    days: Option<String>,
    private_only: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct RebuildQuery {
    users: Option<String>,
    friend: Option<String>,
    days: Option<String>,
    context: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct OverlapQuery {
    #[serde(default, deserialize_with = "optional_bool")]
    compact: Option<bool>,
    shared_limit: Option<String>,
    days: Option<String>,
    users: Option<String>,
    friends: Option<String>,
    friend: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct BridgeQuery {
    a: String,
    b: String,
    days: Option<String>,
    users: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct ProfilesQuery {
    users: Option<String>,
    friend: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct ChangesQuery {
    users: Option<String>,
    friend: Option<String>,
    days: Option<String>,
    limit: Option<String>,
}

fn optional_bool<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<bool>, D::Error> {
    let value = String::deserialize(deserializer)?;
    Ok(match value.trim().to_ascii_lowercase().as_str() {
        "0" | "false" | "no" | "off" => Some(false),
        "1" | "true" | "yes" | "on" => Some(true),
        _ => None,
    })
}

fn enrich_listen_records(
    db: &Database,
    records: Vec<ListenRecord>,
) -> Result<Vec<ApiListenRecord>> {
    if records.is_empty() {
        return Ok(Vec::new());
    }

    let users: HashSet<_> = records.iter().map(|r| r.user_uri.as_str()).collect();
    let contexts: HashSet<_> = records
        .iter()
        .filter(|r| r.context_image_url.as_deref().is_none_or(str::is_empty))
        .filter_map(|r| r.context_uri.as_deref())
        .collect();
    let mut user_images = HashMap::new();
    let mut playlist_images = HashMap::new();
    let placeholders = |n| vec!["?"; n].join(",");
    let mut stmt = db.conn.prepare(&format!(
        "SELECT user_uri, image_url FROM friend_profiles
         WHERE user_uri COLLATE NOCASE IN ({}) AND image_url != ''
         ORDER BY user_name COLLATE NOCASE",
        placeholders(users.len())
    ))?;
    let mut rows = stmt.query(rusqlite::params_from_iter(users))?;
    while let Some(row) = rows.next()? {
        user_images.insert(
            row.get::<_, String>(0)?.to_lowercase(),
            row.get::<_, String>(1)?,
        );
    }
    if !contexts.is_empty() {
        let mut stmt = db.conn.prepare(&format!(
            "SELECT pl.playlist_uri, pl.image_url FROM friend_public_playlists pl
             JOIN friend_profiles p ON p.user_uri = pl.user_uri
             WHERE pl.playlist_uri COLLATE NOCASE IN ({}) AND pl.image_url != ''
             ORDER BY p.user_name COLLATE NOCASE, pl.last_seen_ms DESC, pl.name COLLATE NOCASE",
            placeholders(contexts.len())
        ))?;
        let mut rows = stmt.query(rusqlite::params_from_iter(contexts))?;
        while let Some(row) = rows.next()? {
            playlist_images
                .entry(row.get::<_, String>(0)?.to_lowercase())
                .or_insert(row.get::<_, String>(1)?);
        }
    }

    let enriched = records
        .into_iter()
        .map(|mut record| {
            let has_ctx_img = record
                .context_image_url
                .as_deref()
                .is_some_and(|s| !s.is_empty());
            if !has_ctx_img
                && let Some(ctx_uri) = record.context_uri.as_deref()
                && let Some(img) = playlist_images.get(&ctx_uri.to_lowercase())
            {
                record.context_image_url = Some(img.clone());
            }
            let user_image_url = user_images.get(&record.user_uri.to_lowercase()).cloned();
            let spotify_url = spotify_uri_to_url(&record.track_uri);
            ApiListenRecord {
                record,
                spotify_url,
                user_image_url,
            }
        })
        .collect();

    Ok(enriched)
}

fn build_friends_summary(
    db: &Database,
    account_profile: Option<&AccountProfile>,
) -> Result<Vec<ApiFriendSummary>> {
    let account_uri = account_profile.map(|p| p.user_uri.as_str());
    let mut items: Vec<ApiFriendSummary> = db
        .query_friends_summary()?
        .into_iter()
        .map(|friend| {
            let is_self = account_uri
                .is_some_and(|uri| friend.user_uri.eq_ignore_ascii_case(uri));
            ApiFriendSummary { friend, is_self }
        })
        .collect();

    if let Some(acct) = account_profile
        && !items.iter().any(|item| item.is_self)
        && let Some(stored) = db.get_profile_by_uri(&acct.user_uri)?
    {
        items.push(ApiFriendSummary {
            friend: FriendSummary {
                user_uri: stored.user_uri,
                user_name: if stored.user_name.is_empty() {
                    acct.display_name.clone()
                } else {
                    stored.user_name
                },
                image_url: stored.image_url.or_else(|| acct.image_url.clone()),
                total_plays: 0,
                last_active_ms: 0,
                last_active_local: String::new(),
                latest_track_uri: String::new(),
                latest_track_name: String::new(),
                latest_artist_name: String::new(),
                latest_cover_url: None,
                latest_spotify_url: String::new(),
                is_live: false,
            },
            is_self: true,
        });
    }

    Ok(items)
}

pub(in crate::web) async fn api_overview(
    State(state): State<AppState>,
    uri: Uri,
    headers: HeaderMap,
    Query(query): Query<OverviewQuery>,
) -> JsonResponse {
    let users = parse_users_filter(query.friend, query.users);
    let days = parse_opt_i64(query.days);
    let include_friends = query.include_friends.unwrap_or(true);
    let account_profile = if include_friends {
        state.account_profile.read().await.clone()
    } else {
        None
    };

    cached_json_with_presence(
        state.readers,
        uri,
        &headers,
        account_profile.clone().as_ref(),
        move |db| {
            let stats = db.query_stats_for_users(&users, days)?;
            let previous_period = days
                .map(|d| db.previous_period_summary(&users, d))
                .transpose()?;
            let friends_summary = if include_friends {
                build_friends_summary(db, account_profile.as_ref())?
            } else {
                Vec::new()
            };
            let recent_listens = enrich_listen_records(db, db.query_recent_listens(&users, days)?)?;
            Ok(OverviewResponse {
                stats,
                previous_period,
                friends_summary,
                recent_listens,
            })
        },
    )
    .await
}

pub(in crate::web) async fn api_friends(
    State(state): State<AppState>,
    uri: Uri,
    headers: HeaderMap,
) -> JsonResponse {
    let account_profile = state.account_profile.read().await.clone();
    cached_json(
        state.readers,
        uri,
        &headers,
        account_profile.clone().as_ref(),
        move |db| build_friends_summary(db, account_profile.as_ref()),
    )
    .await
}

pub(in crate::web) async fn api_feed(
    State(state): State<AppState>,
    uri: Uri,
    headers: HeaderMap,
    Query(query): Query<FeedQuery>,
) -> JsonResponse {
    let limit = parse_opt_usize(query.limit).unwrap_or(12).min(50);
    let account_profile = state.account_profile.read().await.clone();
    let self_uri = account_profile.as_ref().map(|p| p.user_uri.clone());

    cached_json(
        state.readers,
        uri,
        &headers,
        account_profile.as_ref(),
        move |db| db.query_feed(Utc::now().timestamp_millis(), self_uri.as_deref(), limit),
    )
    .await
}

pub(in crate::web) async fn api_history(
    State(state): State<AppState>,
    uri: Uri,
    headers: HeaderMap,
    Query(query): Query<HistoryQuery>,
) -> JsonResponse {
    let users = parse_users_filter(query.friend, query.users);
    let days = parse_opt_i64(query.days);
    let limit = parse_opt_usize(query.limit).unwrap_or(50).min(MAX_HISTORY_PAGE);
    let offset = parse_offset_usize(query.offset);
    let q = clean_opt_str(query.q);
    let (kind, kind_key) = match query.kind.as_deref() {
        Some("completed") => (ListenKind::Completed, "completed"),
        Some("skipped") => (ListenKind::Skipped, "skipped"),
        Some("repeats") => (ListenKind::Repeats, "repeats"),
        _ => (ListenKind::All, "all"),
    };
    let readers = state.readers.clone();
    let filter_key = (users.clone(), days, q.clone(), kind_key);

    cached_json(state.readers, uri, &headers, None, move |db| {
        let (known_total, snapshot_gen) = readers.lookup_history_total(&filter_key, offset > 0);
        let page = db.query_history_paginated_with_known_total(
            &users,
            days,
            q.as_deref(),
            kind,
            limit,
            offset,
            known_total,
        )?;
        if let Some(expected_gen) = snapshot_gen
            && (known_total.is_none() || known_total != Some(page.total))
        {
            readers.record_history_total(filter_key, page.total, expected_gen);
        }
        let items = enrich_listen_records(db, page.items)?;
        Ok(ApiHistoryResponse {
            items,
            total: page.total,
            limit: page.limit,
            offset: page.offset,
            has_more: page.has_more,
        })
    })
    .await
}

pub(in crate::web) async fn api_contexts(
    State(state): State<AppState>,
    uri: Uri,
    headers: HeaderMap,
    Query(query): Query<ContextsQuery>,
) -> JsonResponse {
    let users = parse_users_filter(query.friend, query.users);
    let days = parse_opt_i64(query.days);
    let private_only = parse_bool(query.private_only);

    cached_json(state.readers, uri, &headers, None, move |db| {
        db.query_contexts_for_users(&users, days, private_only)
    })
    .await
}

pub(in crate::web) async fn api_rebuild(
    State(state): State<AppState>,
    uri: Uri,
    headers: HeaderMap,
    Query(query): Query<RebuildQuery>,
) -> JsonResponse {
    let users = parse_users_filter(query.friend, query.users);
    let days = parse_opt_i64(query.days);
    let Some(context) = clean_opt_str(query.context) else {
        return Ok(Json(Vec::<RebuiltTrack>::new()).into_response());
    };

    cached_json(state.readers, uri, &headers, None, move |db| {
        db.rebuild_playlist_for_users(&users, days, &context)
    })
    .await
}

pub(in crate::web) async fn api_overlap(
    State(state): State<AppState>,
    uri: Uri,
    headers: HeaderMap,
    Query(query): Query<OverlapQuery>,
) -> JsonResponse {
    let days = parse_opt_i64(query.days);
    let mut friends = parse_users_filter(query.friend, query.users);
    for extra in parse_users_filter(query.friends, None) {
        if !friends.iter().any(|x| x.eq_ignore_ascii_case(&extra)) {
            friends.push(extra);
        }
    }

    let compact = query.compact.unwrap_or(false);
    // An explicit zero requests the complete lists, even in compact mode.
    let shared_limit = query
        .shared_limit
        .and_then(|s| s.parse().ok())
        .or(compact.then_some(400))
        .filter(|&limit| limit > 0);
    cached_json(state.readers, uri, &headers, None, move |db| {
        db.query_overlap_with_options(
            days,
            &friends,
            OverlapOptions {
                include_bridges: !compact,
                shared_limit,
            },
        )
    })
    .await
}

pub(in crate::web) async fn api_overlap_bridge(
    State(state): State<AppState>,
    uri: Uri,
    headers: HeaderMap,
    Query(query): Query<BridgeQuery>,
) -> JsonResponse {
    let users = parse_users_filter(None, query.users);
    let days = parse_opt_i64(query.days);
    cached_json(state.readers, uri, &headers, None, move |db| {
        db.query_pair_bridge(&query.a, &query.b, days, &users)
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum PublicList {
    Followers,
    Following,
}

#[derive(Deserialize)]
pub(in crate::web) struct PublicProfileQuery {
    uri: String,
    list: Option<PublicList>,
}

/// A visit outside the synced circle must not start tracking someone or record changes.
pub(in crate::web) async fn api_public_profile(
    State(state): State<AppState>,
    Query(query): Query<PublicProfileQuery>,
) -> JsonResponse {
    use crate::spotify::{fetch_user_followers, fetch_user_following, fetch_user_profile};

    let failure = |status, message: &str| {
        (
            status,
            Json(ApiError {
                error: message.into(),
                code: None,
                retry_after_secs: None,
            }),
        )
    };
    let uri = query.uri;
    if !uri.strip_prefix("spotify:user:").is_some_and(|id| {
        !id.is_empty()
            && id.len() <= 256
            && id != "."
            && id != ".."
            && id
                .chars()
                .all(|c| c.is_alphanumeric() || "-._@+".contains(c))
    }) {
        return Err(failure(StatusCode::BAD_REQUEST, "Invalid Spotify user URI"));
    }
    let session = state
        .player
        .active_session()
        .await
        .ok_or_else(|| failure(StatusCode::SERVICE_UNAVAILABLE, "Spotify is not connected"))?;
    let request = async {
        match query.list {
            None => fetch_user_profile(&session, &uri)
                .await
                .map(|p| Json(p).into_response()),
            Some(list) => {
                let snapshot = match list {
                    PublicList::Followers => fetch_user_followers(&session, &uri).await?,
                    PublicList::Following => fetch_user_following(&session, &uri).await?,
                };
                Ok(Json(snapshot.items).into_response())
            }
        }
    };
    tokio::time::timeout(std::time::Duration::from_secs(10), request)
        .await
        .map_err(|_| failure(StatusCode::GATEWAY_TIMEOUT, "Spotify took too long"))?
        .map_err(|_| {
            failure(
                StatusCode::BAD_GATEWAY,
                "Spotify could not load this profile",
            )
        })
}

pub(in crate::web) async fn api_profiles(
    State(state): State<AppState>,
    uri: Uri,
    headers: HeaderMap,
    Query(query): Query<ProfilesQuery>,
) -> JsonResponse {
    let users = parse_users_filter(query.friend, query.users);
    let account_profile = state.account_profile.read().await.clone();
    let account_uri = account_profile.as_ref().map(|p| p.user_uri.clone());

    cached_json(
        state.readers,
        uri,
        &headers,
        account_profile.as_ref(),
        move |db| {
            let rows = db.query_profiles_for_users(&users)?;
            Ok(rows
                .into_iter()
                .map(|profile| {
                    let is_self = account_uri
                        .as_deref()
                        .is_some_and(|uri| profile.user_uri.eq_ignore_ascii_case(uri));
                    ApiStoredProfile { profile, is_self }
                })
                .collect::<Vec<_>>())
        },
    )
    .await
}

pub(in crate::web) async fn api_changes(
    State(state): State<AppState>,
    Query(query): Query<ChangesQuery>,
) -> Result<Json<Vec<ProfileEvent>>, (StatusCode, Json<ApiError>)> {
    let users = parse_users_filter(query.friend, query.users);
    let days = parse_opt_i64(query.days);
    let limit = parse_opt_usize(query.limit).unwrap_or(100).min(1000);

    let events = run_db_read(state.readers, move |db| {
        db.query_profile_events_for_users(&users, days, limit)
    })
    .await?;

    Ok(Json(events))
}
