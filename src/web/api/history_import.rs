//! Local Spotify Extended Streaming History upload endpoint (`POST /api/history/import`).
//!
//! Accepts one or more `.json` files or `.zip` archives via `multipart/form-data`, serializes
//! concurrent imports to bound memory, streams and validates files locally (no external APIs),
//! imports deduplicated plays into SQLite in chunked transactions inside a server-owned task,
//! and wakes background metadata & genre sync when new plays are committed.

use std::sync::Arc;

use axum::Json;
use axum::extract::{Multipart, State};
use axum::http::StatusCode;

use crate::db::Database;
use crate::extended_history::{
    ExtendedImportReport, MAX_FILES_PER_REQUEST, MAX_UPLOAD_BYTES, ParseError, UploadedHistoryFile,
    parse_uploaded_files,
};
use crate::spotify::{FriendUser, cached_username};
use crate::web::error::{ApiError, internal_error};
use crate::web::router::AppState;

type ApiResult<T> = Result<Json<T>, (StatusCode, Json<ApiError>)>;

fn bad_request(code: &str, message: impl Into<String>) -> (StatusCode, Json<ApiError>) {
    (
        StatusCode::BAD_REQUEST,
        Json(ApiError {
            error: message.into(),
            code: Some(code.to_string()),
            retry_after_secs: None,
        }),
    )
}

fn conflict(code: &str, message: impl Into<String>) -> (StatusCode, Json<ApiError>) {
    (
        StatusCode::CONFLICT,
        Json(ApiError {
            error: message.into(),
            code: Some(code.to_string()),
            retry_after_secs: None,
        }),
    )
}

fn is_length_limit_error(err: &impl std::fmt::Display) -> bool {
    err.to_string().to_ascii_lowercase().contains("length limit")
}

fn payload_too_large(message: impl Into<String>) -> (StatusCode, Json<ApiError>) {
    (
        StatusCode::PAYLOAD_TOO_LARGE,
        Json(ApiError {
            error: message.into(),
            code: Some("payload_too_large".to_string()),
            retry_after_secs: None,
        }),
    )
}

async fn resolve_import_user(state: &AppState) -> Option<FriendUser> {
    if let Some(profile) = state.account_profile.read().await.clone() {
        let name = if profile.display_name.trim().is_empty() {
            profile.username
        } else {
            profile.display_name
        };
        return Some(FriendUser {
            uri: profile.user_uri,
            name,
            image_url: profile.image_url,
        });
    }

    let cache_dir = Arc::clone(&state.cache_dir);
    let db_path = Arc::clone(&state.db_path);
    tokio::task::spawn_blocking(move || {
        let username = cached_username(&cache_dir)?;
        let user_uri = format!("spotify:user:{username}");
        let stored_name = Database::open(&db_path)
            .ok()
            .and_then(|db| db.get_profile_by_uri(&user_uri).ok().flatten())
            .map(|p| p.user_name)
            .filter(|n| !n.trim().is_empty());
        Some(FriendUser {
            uri: user_uri,
            name: stored_name.unwrap_or(username),
            image_url: None,
        })
    })
    .await
    .ok()
    .flatten()
}

pub(in crate::web) async fn api_history_import(
    State(state): State<AppState>,
    mut multipart: Multipart,
) -> ApiResult<ExtendedImportReport> {
    // Acquire exclusive import permit BEFORE buffering any request bytes so concurrent uploads
    // cannot multiply memory usage or race against each other.
    let Ok(permit) = Arc::clone(&state.history_import_lock).try_acquire_owned() else {
        return Err(conflict(
            "import_in_progress",
            "Another history import is already running. Wait for it to finish and try again.",
        ));
    };

    let Some(user) = resolve_import_user(&state).await else {
        return Err(bad_request(
            "not_signed_in",
            "Connect your Spotify account first so bside knows which account this history belongs to.",
        ));
    };

    let mut files: Vec<UploadedHistoryFile> = Vec::new();
    let mut total_bytes: usize = 0;

    while let Some(field) = multipart.next_field().await.map_err(|e| {
        if e.status() == StatusCode::PAYLOAD_TOO_LARGE || is_length_limit_error(&e) {
            payload_too_large(format!(
                "Upload exceeds the {} MB size limit.",
                MAX_UPLOAD_BYTES / (1024 * 1024)
            ))
        } else {
            bad_request("invalid_multipart", "Could not read the uploaded files.")
        }
    })? {
        if files.len() >= MAX_FILES_PER_REQUEST {
            return Err(bad_request(
                "too_many_files",
                format!("Upload at most {MAX_FILES_PER_REQUEST} files at once."),
            ));
        }

        let name = field
            .file_name()
            .or_else(|| field.name())
            .unwrap_or("upload")
            .to_string();
        let data = field.bytes().await.map_err(|e| {
            if e.status() == StatusCode::PAYLOAD_TOO_LARGE || is_length_limit_error(&e) {
                payload_too_large(format!(
                    "Upload exceeds the {} MB size limit.",
                    MAX_UPLOAD_BYTES / (1024 * 1024)
                ))
            } else {
                bad_request("invalid_upload", format!("Could not read \"{name}\"."))
            }
        })?;

        total_bytes = total_bytes.saturating_add(data.len());
        if total_bytes > MAX_UPLOAD_BYTES {
            return Err(payload_too_large(format!(
                "Upload exceeds the {} MB size limit.",
                MAX_UPLOAD_BYTES / (1024 * 1024)
            )));
        }

        files.push(UploadedHistoryFile {
            name,
            bytes: data.to_vec(),
        });
    }

    if files.is_empty() {
        return Err(bad_request(
            "no_files",
            "Choose at least one Spotify Extended Streaming History .json or .zip file.",
        ));
    }

    // Run parsing, chunked SQLite import, and post-import notification in a server-owned task
    // so disconnecting the browser mid-import still finishes cleanly and wakes dashboards & sync.
    let db_path = Arc::clone(&state.db_path);
    let live = Arc::clone(&state.live);
    let job = tokio::spawn(async move {
        let _permit = permit;
        let result = tokio::task::spawn_blocking(
            move || -> Result<ExtendedImportReport, (StatusCode, Json<ApiError>)> {
                let parsed = parse_uploaded_files(&files).map_err(|err| match err {
                    ParseError::SafetyLimit(msg) => bad_request("unsafe_archive", msg),
                    ParseError::InvalidFile(msg) => bad_request("invalid_history_file", msg),
                })?;
                // Release raw upload bytes (up to 100 MB) before SQLite merge allocations.
                drop(files);

                let db = Database::open(&db_path).map_err(internal_error)?;
                db.import_extended_history_plays(&user, parsed.plays, parsed.report)
                    .map_err(internal_error)
            },
        )
        .await
        .map_err(|e| internal_error(anyhow::anyhow!("History import task panicked: {e}")))?;

        match &result {
            Ok(report) if report.imported > 0 => live.notify_history_added(),
            Err(_) => {
                // If an earlier chunk committed before an error, dashboards still refresh.
                live.notify_history_added();
            }
            _ => {}
        }
        result
    });

    let report = job
        .await
        .map_err(|e| internal_error(anyhow::anyhow!("History import task panicked: {e}")))??;

    Ok(Json(report))
}

#[cfg(test)]
mod tests {
    use std::io::{Cursor, Write};
    use std::sync::Arc;

    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use http_body_util::BodyExt;
    use serde_json::Value;
    use tower::ServiceExt;
    use zip::write::SimpleFileOptions;
    use zip::{CompressionMethod, ZipWriter};

    use crate::db::Database;
    use crate::web::live::AccountProfile;
    use crate::web::{LiveHub, build_router};

    fn temp_db(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("bside-ext-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("history.db");
        Database::open(&path).unwrap();
        path
    }

    fn build_multipart(boundary: &str, parts: &[(&str, &str, &[u8])]) -> Vec<u8> {
        let mut body = Vec::new();
        for (field, filename, data) in parts {
            write!(
                &mut body,
                "--{boundary}\r\nContent-Disposition: form-data; name=\"{field}\"; filename=\"{filename}\"\r\nContent-Type: application/octet-stream\r\n\r\n"
            )
            .unwrap();
            body.extend_from_slice(data);
            body.extend_from_slice(b"\r\n");
        }
        write!(&mut body, "--{boundary}--\r\n").unwrap();
        body
    }

    async fn upload(app: &axum::Router, parts: &[(&str, &str, &[u8])]) -> (StatusCode, Value) {
        let boundary = "bside-test-boundary-12345";
        let body = build_multipart(boundary, parts);
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/history/import")
                    .header("host", "127.0.0.1:8787")
                    .header("origin", "http://127.0.0.1:8787")
                    .header(
                        "content-type",
                        format!("multipart/form-data; boundary={boundary}"),
                    )
                    .body(Body::from(body))
                    .unwrap(),
            )
            .await
            .unwrap();
        let status = resp.status();
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        (status, json)
    }

    #[tokio::test]
    async fn imports_json_and_zip_and_is_idempotent() {
        let db_path = temp_db("import-endpoint");
        let live = Arc::new(LiveHub::new(15, true));
        live.set_account_profile(Some(AccountProfile {
            user_uri: "spotify:user:mira".to_string(),
            username: "mira".to_string(),
            display_name: "Mira".to_string(),
            image_url: None,
        }))
        .await;
        let app = build_router(db_path.clone(), live);

        let json_payload = br#"[
            {
                "ts": "2024-03-15T18:42:10Z",
                "ms_played": 214320,
                "master_metadata_track_name": "One More Time",
                "master_metadata_album_artist_name": "Daft Punk",
                "master_metadata_album_album_name": "Discovery",
                "spotify_track_uri": "spotify:track:0DiWol3AO6WpXZgp0goxAV",
                "skipped": false
            },
            {
                "ts": "2024-03-15T18:43:00Z",
                "ms_played": 5000,
                "master_metadata_track_name": "Too Short",
                "master_metadata_album_artist_name": "Daft Punk",
                "spotify_track_uri": "spotify:track:5o126gjHW5VqsPQb7Rf2IM"
            }
        ]"#;

        let (status, first) = upload(
            &app,
            &[("files", "Streaming_History_Audio_2024_0.json", json_payload)],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(first["files_processed"], 1);
        assert_eq!(first["imported"], 1);
        assert_eq!(first["skipped_short"], 1);
        assert_eq!(first["skipped_duplicates"], 0);

        // Re-upload the same JSON wrapped inside a ZIP -> 0 imported, 1 duplicate.
        let mut zip_bytes = Vec::new();
        {
            let mut zip = ZipWriter::new(Cursor::new(&mut zip_bytes));
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            zip.start_file(
                "Spotify Extended Streaming History/Streaming_History_Audio_2024_0.json",
                opts,
            )
            .unwrap();
            zip.write_all(json_payload).unwrap();
            zip.finish().unwrap();
        }
        let (status, second) = upload(&app, &[("files", "export.zip", &zip_bytes)]).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(second["imported"], 0);
        assert_eq!(second["skipped_duplicates"], 1);
        assert_eq!(second["skipped_short"], 1);

        let _ = std::fs::remove_dir_all(db_path.parent().unwrap());
    }

    #[tokio::test]
    async fn rejects_unauthenticated_and_malformed_uploads() {
        let db_path = temp_db("import-errors");
        let live = Arc::new(LiveHub::new(15, true));
        let app = build_router(db_path.clone(), Arc::clone(&live));

        let (status, body) = upload(&app, &[("files", "bad.json", b"[]")]).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body["code"], "not_signed_in");

        live.set_account_profile(Some(AccountProfile {
            user_uri: "spotify:user:mira".to_string(),
            username: "mira".to_string(),
            display_name: "Mira".to_string(),
            image_url: None,
        }))
        .await;

        let (status, body) = upload(&app, &[("files", "broken.json", b"not json")]).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body["code"], "invalid_history_file");

        // Unrecognized JSON array (not Spotify Extended Streaming History) returns 400.
        let (status, body) = upload(&app, &[("files", "other.json", br#"[{"foo": 1}]"#)]).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body["code"], "invalid_history_file");

        // ZIP with too many entries hits safety limit and returns 400 unsafe_archive.
        let mut many_entries_zip = Vec::new();
        {
            let mut zip = ZipWriter::new(Cursor::new(&mut many_entries_zip));
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
            for i in 0..=crate::extended_history::MAX_ZIP_ENTRIES {
                zip.start_file(format!("f{i}.txt"), opts).unwrap();
            }
            zip.finish().unwrap();
        }
        let (status, body) = upload(&app, &[("files", "bomb.zip", &many_entries_zip)]).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body["code"], "unsafe_archive");

        let _ = std::fs::remove_dir_all(db_path.parent().unwrap());
    }

    #[tokio::test]
    async fn rejects_concurrent_import_with_conflict_and_oversized_with_413() {
        use bytes::Bytes;
        use tokio::sync::mpsc;
        use tokio_stream::wrappers::ReceiverStream;

        let db_path = temp_db("import-lock-and-413");
        let live = Arc::new(LiveHub::new(15, true));
        live.set_account_profile(Some(AccountProfile {
            user_uri: "spotify:user:mira".to_string(),
            username: "mira".to_string(),
            display_name: "Mira".to_string(),
            image_url: None,
        }))
        .await;
        let app = build_router(db_path.clone(), Arc::clone(&live));

        // 1. Stream a slow first upload so it holds `history_import_lock` deterministically.
        let boundary = "bside-lock-boundary";
        let full_body = build_multipart(
            boundary,
            &[(
                "files",
                "Streaming_History_Audio_2024_0.json",
                br#"[{"ts":"2024-03-15T18:42:10Z","ms_played":180000,"master_metadata_track_name":"Track","master_metadata_album_artist_name":"Artist","spotify_track_uri":"spotify:track:0DiWol3AO6WpXZgp0goxAV"}]"#,
            )],
        );
        let split = full_body.len() / 2;
        let (tx, rx) = mpsc::channel::<Result<Bytes, std::io::Error>>(1);
        let stream_body = Body::from_stream(ReceiverStream::new(rx));

        let app_first = app.clone();
        let first_task = tokio::spawn(async move {
            app_first
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/history/import")
                        .header("host", "127.0.0.1:8787")
                        .header("origin", "http://127.0.0.1:8787")
                        .header(
                            "content-type",
                            format!("multipart/form-data; boundary={boundary}"),
                        )
                        .body(stream_body)
                        .unwrap(),
                )
                .await
                .unwrap()
        });

        // With channel capacity 1, the second send can only complete once the handler has
        // acquired `history_import_lock` and started pulling chunks inside `multipart.next_field()`.
        tx.send(Ok(Bytes::copy_from_slice(&full_body[..16])))
            .await
            .unwrap();
        tx.send(Ok(Bytes::copy_from_slice(&full_body[16..split])))
            .await
            .unwrap();

        let (status, conflict_body) = upload(&app, &[("files", "second.json", b"[]")]).await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(conflict_body["code"], "import_in_progress");

        // Finish the first upload and verify it completes cleanly.
        tx.send(Ok(Bytes::copy_from_slice(&full_body[split..])))
            .await
            .unwrap();
        drop(tx);
        let first_resp = first_task.await.unwrap();
        assert_eq!(first_resp.status(), StatusCode::OK);

        // 2. Oversized streaming upload (> MAX_UPLOAD_BYTES) returns 413 payload_too_large.
        let (tx_big, rx_big) = mpsc::channel::<Result<Bytes, std::io::Error>>(4);
        let big_boundary = "bside-413-boundary";
        let sender = tokio::spawn(async move {
            let header = format!(
                "--{big_boundary}\r\nContent-Disposition: form-data; name=\"files\"; filename=\"huge.json\"\r\nContent-Type: application/octet-stream\r\n\r\n"
            );
            if tx_big.send(Ok(Bytes::from(header))).await.is_err() {
                return;
            }
            let chunk = Bytes::from(vec![b' '; 1024 * 1024]);
            for _ in 0..=101 {
                if tx_big.send(Ok(chunk.clone())).await.is_err() {
                    return;
                }
            }
            let _ = tx_big
                .send(Ok(Bytes::from(format!("\r\n--{big_boundary}--\r\n"))))
                .await;
        });

        let resp_413 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/history/import")
                    .header("host", "127.0.0.1:8787")
                    .header("origin", "http://127.0.0.1:8787")
                    .header(
                        "content-type",
                        format!("multipart/form-data; boundary={big_boundary}"),
                    )
                    .body(Body::from_stream(ReceiverStream::new(rx_big)))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_413.status(), StatusCode::PAYLOAD_TOO_LARGE);
        let bytes_413 = resp_413.into_body().collect().await.unwrap().to_bytes();
        let json_413: Value = serde_json::from_slice(&bytes_413).unwrap();
        assert_eq!(json_413["code"], "payload_too_large");
        sender.abort();

        let _ = std::fs::remove_dir_all(db_path.parent().unwrap());
    }
}
