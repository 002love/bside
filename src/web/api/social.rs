use axum::Json;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use serde::Deserialize;

use super::query::{clean_opt_str, parse_bool, parse_opt_i64, parse_users_filter, run_db_read};
use crate::db::{SocialNetworkSummary, UserSocialReport};
use crate::web::error::ApiError;
use crate::web::router::AppState;

#[derive(Debug, Deserialize)]
pub(in crate::web) struct SocialQuery {
    user: Option<String>,
    days: Option<String>,
    include_artists: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(in crate::web) struct SocialNetworkQuery {
    users: Option<String>,
    friend: Option<String>,
    days: Option<String>,
}

pub(in crate::web) async fn api_social(
    State(state): State<AppState>,
    Query(query): Query<SocialQuery>,
) -> Result<Json<UserSocialReport>, (StatusCode, Json<ApiError>)> {
    let days = parse_opt_i64(query.days);
    let include_artists = parse_bool(query.include_artists);
    let target_user = match clean_opt_str(query.user) {
        Some(u) => u,
        None => {
            let acct_uri = state
                .account_profile
                .read()
                .await
                .as_ref()
                .map(|p| p.user_uri.clone());
            match acct_uri {
                Some(u) => u,
                None => {
                    return Err((
                        StatusCode::BAD_REQUEST,
                        Json(ApiError {
                            error: "Missing required 'user' query parameter".to_string(),
                            code: Some("invalid_input".to_string()),
                            retry_after_secs: None,
                        }),
                    ));
                }
            }
        }
    };

    let report = run_db_read(state.readers, move |db| {
        db.query_user_social(&target_user, days, include_artists)
    })
    .await?;

    Ok(Json(report))
}

pub(in crate::web) async fn api_social_network(
    State(state): State<AppState>,
    Query(query): Query<SocialNetworkQuery>,
) -> Result<Json<SocialNetworkSummary>, (StatusCode, Json<ApiError>)> {
    let users = parse_users_filter(query.friend, query.users);
    let days = parse_opt_i64(query.days);

    let summary = run_db_read(state.readers, move |db| {
        db.query_social_network(&users, days)
    })
    .await?;

    Ok(Json(summary))
}
