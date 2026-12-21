use std::collections::HashMap;

use anyhow::Result;
use axum::Json;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use chrono::Utc;
use serde::{Deserialize, Serialize};

use super::query::{
    clean_opt_str, parse_bool, parse_offset_usize, parse_opt_i64, parse_opt_usize,
    parse_users_filter, run_db,
};
use crate::db::{
    ContextSummary, Database, FeedItem, FriendSummary, ListenRecord, OverlapReport, ProfileEvent,
    RebuiltTrack, StatsSummary, StoredProfile, spotify_uri_to_url,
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
    friends_summary: Vec<ApiFriendSummary>,
    recent_listens: Vec<ApiListenRecord>,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct OverviewQuery {
    users: Option<String>,
    friend: Option<String>,
    days: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct FeedQuery {
    limit: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct HistoryQuery {
    users: Option<String>,
    friend: Option<String>,
    days: Option<String>,
    limit: Option<String>,
    offset: Option<String>,
    q: Option<String>,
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
    days: Option<String>,
    users: Option<String>,
    friends: Option<String>,
    friend: Option<String>,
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

fn enrich_listen_records(
    db: &Database,
    records: Vec<ListenRecord>,
) -> Result<Vec<ApiListenRecord>> {
    if records.is_empty() {
        return Ok(Vec::new());
    }

    let profiles = db.query_profiles(None)?;
    let mut user_images: HashMap<String, String> = HashMap::new();
    let mut playlist_images: HashMap<String, String> = HashMap::new();

    for p in profiles {
        if let Some(img) = p.image_url.filter(|s| !s.is_empty()) {
            user_images.insert(p.user_uri.to_lowercase(), img);
        }
        for pl in p.public_playlists {
            if let Some(img) = pl.image_url.filter(|s| !s.is_empty()) {
                playlist_images.entry(pl.uri.to_lowercase()).or_insert(img);
            }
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
    Query(query): Query<OverviewQuery>,
) -> Result<Json<OverviewResponse>, (StatusCode, Json<ApiError>)> {
    let users = parse_users_filter(query.friend, query.users);
    let days = parse_opt_i64(query.days);
    let account_profile = state.account_profile.read().await.clone();

    let data = run_db(state.db_path, move |db| {
        let stats = db.query_stats_for_users(&users, days)?;
        let friends_summary = build_friends_summary(db, account_profile.as_ref())?;
        let page = db.query_history_paginated(&users, days, None, 10, 0)?;
        let recent_listens = enrich_listen_records(db, page.items)?;
        Ok(OverviewResponse {
            stats,
            friends_summary,
            recent_listens,
        })
    })
    .await?;

    Ok(Json(data))
}

pub(in crate::web) async fn api_friends(
    State(state): State<AppState>,
) -> Result<Json<Vec<ApiFriendSummary>>, (StatusCode, Json<ApiError>)> {
    let account_profile = state.account_profile.read().await.clone();
    let friends = run_db(state.db_path, move |db| {
        build_friends_summary(db, account_profile.as_ref())
    })
    .await?;
    Ok(Json(friends))
}

pub(in crate::web) async fn api_feed(
    State(state): State<AppState>,
    Query(query): Query<FeedQuery>,
) -> Result<Json<Vec<FeedItem>>, (StatusCode, Json<ApiError>)> {
    let limit = parse_opt_usize(query.limit).unwrap_or(12).min(50);
    let self_uri = state
        .account_profile
        .read()
        .await
        .as_ref()
        .map(|p| p.user_uri.clone());

    let items = run_db(state.db_path, move |db| {
        db.query_feed(Utc::now().timestamp_millis(), self_uri.as_deref(), limit)
    })
    .await?;

    Ok(Json(items))
}

pub(in crate::web) async fn api_history(
    State(state): State<AppState>,
    Query(query): Query<HistoryQuery>,
) -> Result<Json<ApiHistoryResponse>, (StatusCode, Json<ApiError>)> {
    let users = parse_users_filter(query.friend, query.users);
    let days = parse_opt_i64(query.days);
    let limit = parse_opt_usize(query.limit).unwrap_or(50).min(200);
    let offset = parse_offset_usize(query.offset);
    let q = clean_opt_str(query.q);

    let response = run_db(state.db_path, move |db| {
        let page = db.query_history_paginated(&users, days, q.as_deref(), limit, offset)?;
        let items = enrich_listen_records(db, page.items)?;
        Ok(ApiHistoryResponse {
            items,
            total: page.total,
            limit: page.limit,
            offset: page.offset,
            has_more: page.has_more,
        })
    })
    .await?;

    Ok(Json(response))
}

pub(in crate::web) async fn api_contexts(
    State(state): State<AppState>,
    Query(query): Query<ContextsQuery>,
) -> Result<Json<Vec<ContextSummary>>, (StatusCode, Json<ApiError>)> {
    let users = parse_users_filter(query.friend, query.users);
    let days = parse_opt_i64(query.days);
    let private_only = parse_bool(query.private_only);

    let rows = run_db(state.db_path, move |db| {
        db.query_contexts_for_users(&users, days, private_only)
    })
    .await?;

    Ok(Json(rows))
}

pub(in crate::web) async fn api_rebuild(
    State(state): State<AppState>,
    Query(query): Query<RebuildQuery>,
) -> Result<Json<Vec<RebuiltTrack>>, (StatusCode, Json<ApiError>)> {
    let users = parse_users_filter(query.friend, query.users);
    let days = parse_opt_i64(query.days);
    let Some(context) = clean_opt_str(query.context) else {
        return Ok(Json(Vec::new()));
    };

    let rows = run_db(state.db_path, move |db| {
        db.rebuild_playlist_for_users(&users, days, &context)
    })
    .await?;

    Ok(Json(rows))
}

pub(in crate::web) async fn api_overlap(
    State(state): State<AppState>,
    Query(query): Query<OverlapQuery>,
) -> Result<Json<OverlapReport>, (StatusCode, Json<ApiError>)> {
    let days = parse_opt_i64(query.days);
    let mut friends = parse_users_filter(query.friend, query.users);
    for extra in parse_users_filter(query.friends, None) {
        if !friends.iter().any(|x| x.eq_ignore_ascii_case(&extra)) {
            friends.push(extra);
        }
    }

    let report = run_db(state.db_path, move |db| db.query_overlap(days, &friends)).await?;
    Ok(Json(report))
}

pub(in crate::web) async fn api_profiles(
    State(state): State<AppState>,
    Query(query): Query<ProfilesQuery>,
) -> Result<Json<Vec<ApiStoredProfile>>, (StatusCode, Json<ApiError>)> {
    let users = parse_users_filter(query.friend, query.users);
    let account_uri = state
        .account_profile
        .read()
        .await
        .as_ref()
        .map(|p| p.user_uri.clone());

    let profiles = run_db(state.db_path, move |db| {
        let rows = db.query_profiles_for_users(&users)?;
        Ok(rows
            .into_iter()
            .map(|profile| {
                let is_self = account_uri
                    .as_deref()
                    .is_some_and(|uri| profile.user_uri.eq_ignore_ascii_case(uri));
                ApiStoredProfile { profile, is_self }
            })
            .collect())
    })
    .await?;
    Ok(Json(profiles))
}

pub(in crate::web) async fn api_changes(
    State(state): State<AppState>,
    Query(query): Query<ChangesQuery>,
) -> Result<Json<Vec<ProfileEvent>>, (StatusCode, Json<ApiError>)> {
    let users = parse_users_filter(query.friend, query.users);
    let days = parse_opt_i64(query.days);
    let limit = parse_opt_usize(query.limit).unwrap_or(100).min(1000);

    let events = run_db(state.db_path, move |db| {
        db.query_profile_events_for_users(&users, days, limit)
    })
    .await?;

    Ok(Json(events))
}
