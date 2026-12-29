//! Changes in the account's library: Liked Songs, and playlists of its own.
//!
//! Nothing here is ever sent twice. A change that got lost and one whose answer got lost look the
//! same from here, so whoever asked has to look at what Spotify has afterwards.

use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;
use librespot_core::session::Session;
use librespot_protocol::playlist4_external::{
    Add, ChangeInfo, Delta, Item, ItemAttributes, ListAttributes, ListAttributesPartialState,
    ListChanges, ListSignals, Mov, Op, Rem, SourceInfo, UpdateListAttributes, op, source_info,
};
use librespot_protocol::signal_model::Signal;
use protobuf::{Message, MessageField};
use serde_json::{Value, json};

use super::extensions::fetch_is_mixed;
use super::models::{NamedUri, playlist_id_from_uri};
use super::playlists::Row;
use super::realtime::percent_encode_path_segment;
use super::service::{Payload, ServiceError, send_change};
use crate::library::model::{MixMode, PlaylistCard};

pub async fn save_songs(
    session: &Session,
    uris: &[String],
    saved: bool,
) -> Result<(), ServiceError> {
    write_collection(session, "collection", uris, saved).await
}

/// Puts an album, an artist or somebody's playlist into the library, or takes it out.
pub async fn keep(session: &Session, uri: &str, kept: bool) -> Result<(), ServiceError> {
    if uri.starts_with("spotify:show:") || uri.starts_with("spotify:episode:") {
        return super::podcasts::keep(session, uri, kept).await;
    }
    if uri.starts_with("spotify:playlist:") {
        let op = match kept {
            true => added_to_library(uri),
            false => removed(vec![item(uri)]),
        };
        return change_library(session, op).await;
    }
    write_collection(session, set_of(uri), &[uri.to_string()], kept).await
}

/// Spotify has artists in a list of their own. Albums are where the songs are.
fn set_of(uri: &str) -> &'static str {
    match uri.starts_with("spotify:artist:") {
        true => "artist",
        false => "collection",
    }
}

async fn write_collection(
    session: &Session,
    set: &str,
    uris: &[String],
    saved: bool,
) -> Result<(), ServiceError> {
    let body = saving(&session.username(), set, uris, saved).to_string();
    send_change(
        session,
        "/collection/v2/write",
        Payload::Json(body.into_bytes()),
    )
    .await?;
    Ok(())
}

/// Spotify makes a playlist without a name and leaves it out of the library, so that takes three
/// steps. One that was left halfway is in nobody's library.
pub async fn create_playlist(session: &Session, name: &str) -> Result<PlaylistCard, ServiceError> {
    let new = Delta {
        info: from_web_player(),
        ..Default::default()
    };
    let answer = send_change(
        session,
        "/playlist/v2/playlist?base-permission=BLOCKED",
        protobuf(&new)?,
    )
    .await?;
    let answer: Value =
        serde_json::from_slice(&answer).map_err(|err| ServiceError::Unreadable(err.to_string()))?;
    let uri = answer["uri"]
        .as_str()
        .filter(|uri| playlist_id_from_uri(uri).is_some())
        .ok_or_else(|| ServiceError::Unreadable("the playlist has no address".to_string()))?;
    rename_playlist(session, uri, name).await?;
    change_library(session, added_to_library(uri)).await?;
    let username = session.username();
    Ok(PlaylistCard {
        uri: uri.to_string(),
        name: name.to_string(),
        image_url: None,
        owner: Some(NamedUri {
            uri: format!("spotify:user:{username}"),
            name: username,
        }),
        total_songs: Some(0),
        is_own: true,
        can_edit: true,
        added_at_ms: Some(now_ms()),
        is_blend: false,
    })
}

pub async fn rename_playlist(session: &Session, uri: &str, name: &str) -> Result<(), ServiceError> {
    change_playlist(session, uri, vec![renamed(name)]).await
}

/// What Spotify's own apps do to delete one. It can be brought back on spotify.com for 90 days.
pub async fn delete_playlist(session: &Session, uri: &str) -> Result<(), ServiceError> {
    change_library(session, removed(vec![item(uri)])).await
}

pub async fn add_songs(session: &Session, uri: &str, songs: &[String]) -> Result<(), ServiceError> {
    change_playlist(session, uri, vec![added_last(songs)]).await
}

/// Every row needs its `row_id`.
pub async fn remove_rows(session: &Session, uri: &str, rows: &[Row]) -> Result<(), ServiceError> {
    let rows = rows.iter().map(row_key).collect::<Result<_, _>>()?;
    change_playlist(session, uri, vec![removed(rows)]).await
}

/// To the end if there is no row to go before. Both rows need their `row_id`.
pub async fn move_row(
    session: &Session,
    uri: &str,
    row: &Row,
    before: Option<&Row>,
) -> Result<(), ServiceError> {
    change_playlist(session, uri, vec![moved(row, before)?]).await
}

/// Puts all rows into the order they have here. Every row needs its `row_id`.
pub async fn arrange_rows(session: &Session, uri: &str, rows: &[Row]) -> Result<(), ServiceError> {
    change_playlist(session, uri, arranged(rows)?).await
}

/// Lets the songs of a playlist flow into each other, or no longer.
pub async fn mix_playlist(
    session: &Session,
    uri: &str,
    is_mixed: bool,
    mode: MixMode,
) -> Result<(), ServiceError> {
    // Without the lens Spotify answers that there is nothing to change.
    let path = format!("{}/signals?spotify-apply-lenses=mix", playlist_path(uri)?);
    let signal = match mode {
        MixMode::Playlist => mixing(is_mixed),
        MixMode::Auto => auto_mixing(is_mixed),
    };
    send_change(session, &path, protobuf(&signal)?).await?;
    if mode == MixMode::Auto {
        // Spotify can acknowledge a signal without applying it. Allow a short delay
        // for the new state to reach the metadata service. Never repeat the write.
        let read = async || {
            fetch_is_mixed(session, uri)
                .await
                .map_err(|err| ServiceError::NoAnswer(err.to_string()))
        };
        if read().await? != is_mixed {
            for delay_ms in [500, 1_000] {
                tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
                if read().await? == is_mixed {
                    return Ok(());
                }
            }
            log::warn!(
                "Spotify accepted auto-mix signal for {uri}, but mix state stayed {}",
                !is_mixed
            );
            return Err(ServiceError::NotAllowed);
        }
    }
    Ok(())
}

async fn change_playlist(session: &Session, uri: &str, ops: Vec<Op>) -> Result<(), ServiceError> {
    let path = format!("{}/changes", playlist_path(uri)?);
    send_change(session, &path, protobuf(&changes(ops))?).await?;
    Ok(())
}

fn playlist_path(uri: &str) -> Result<String, ServiceError> {
    let id = playlist_id_from_uri(uri)
        .filter(|id| id.bytes().all(|byte| byte.is_ascii_alphanumeric()))
        .ok_or(ServiceError::NotFound)?;
    Ok(format!("/playlist/v2/playlist/{id}"))
}

async fn change_library(session: &Session, op: Op) -> Result<(), ServiceError> {
    let user = percent_encode_path_segment(&session.username());
    let path = format!("/playlist/v2/user/{user}/rootlist/changes");
    send_change(session, &path, protobuf(&changes(vec![op]))?).await?;
    Ok(())
}

fn saving(username: &str, set: &str, uris: &[String], saved: bool) -> Value {
    let items: Vec<Value> = uris
        .iter()
        .map(|uri| match saved {
            true => json!({ "uri": uri }),
            false => json!({ "uri": uri, "is_removed": true }),
        })
        .collect();
    json!({ "username": username, "set": set, "items": items })
}

fn protobuf(message: &impl Message) -> Result<Payload, ServiceError> {
    message
        .write_to_bytes()
        .map(Payload::Protobuf)
        .map_err(|err| ServiceError::Unreadable(err.to_string()))
}

/// Spotify makes all of them or none.
fn changes(ops: Vec<Op>) -> ListChanges {
    ListChanges {
        deltas: vec![Delta {
            ops,
            info: from_web_player(),
            ..Default::default()
        }],
        ..Default::default()
    }
}

/// `data` is `{ lens = 1 }` and `client_payload` is `{ is_mixed = 1 }`. librespot knows neither.
fn mixing(is_mixed: bool) -> ListSignals {
    const LENS: &[u8] = b"\x0a\x03mix";
    ListSignals {
        emitted_signals: vec![Signal {
            identifier: "mix-state".to_string(),
            data: LENS.to_vec(),
            client_payload: vec![0x08, u8::from(is_mixed)],
            ..Default::default()
        }],
        ..Default::default()
    }
}

/// Per-user auto-mix toggle for playlists without custom transitions (Blends, Made For You,
/// editorial playlists, and playlists of others).
fn auto_mixing(is_mixed: bool) -> ListSignals {
    const LENS: &[u8] = b"\x0a\x03mix";
    ListSignals {
        emitted_signals: vec![Signal {
            identifier: if is_mixed {
                "mix-auto-toggle-on"
            } else {
                "mix-auto-toggle-off"
            }
            .to_string(),
            data: LENS.to_vec(),
            ..Default::default()
        }],
        ..Default::default()
    }
}

fn from_web_player() -> MessageField<ChangeInfo> {
    let mut source = SourceInfo::new();
    source.set_client(source_info::Client::WEBPLAYER);
    MessageField::some(ChangeInfo {
        source: MessageField::some(source),
        ..Default::default()
    })
}

fn renamed(name: &str) -> Op {
    let mut op = op_of(op::Kind::UPDATE_LIST_ATTRIBUTES);
    op.update_list_attributes = MessageField::some(UpdateListAttributes {
        new_attributes: MessageField::some(ListAttributesPartialState {
            values: MessageField::some(ListAttributes {
                name: Some(name.to_string()),
                ..Default::default()
            }),
            ..Default::default()
        }),
        ..Default::default()
    });
    op
}

/// Not shown on the profile, as one that Spotify's apps make for a private account.
fn added_to_library(uri: &str) -> Op {
    let mut playlist = new_item(uri);
    playlist
        .attributes
        .mut_or_insert_default()
        .set_public(false);
    let mut op = op_of(op::Kind::ADD);
    op.add = MessageField::some(Add {
        items: vec![playlist],
        add_first: Some(true),
        ..Default::default()
    });
    op
}

fn added_last(songs: &[String]) -> Op {
    let mut op = op_of(op::Kind::ADD);
    op.add = MessageField::some(Add {
        items: songs.iter().map(|uri| new_item(uri)).collect(),
        add_last: Some(true),
        ..Default::default()
    });
    op
}

/// By what the items are, not by where they stand: the list may have changed since it was read.
fn removed(items: Vec<Item>) -> Op {
    let mut op = op_of(op::Kind::REM);
    op.rem = MessageField::some(Rem {
        items,
        items_as_key: Some(true),
        ..Default::default()
    });
    op
}

fn moved(row: &Row, before: Option<&Row>) -> Result<Op, ServiceError> {
    let mut op = op_of(op::Kind::MOV);
    op.mov = MessageField::some(Mov {
        items: vec![row_key(row)?],
        add_before_item: before.map(row_key).transpose()?.into(),
        add_last: before.is_none().then_some(true),
        ..Default::default()
    });
    Ok(op)
}

/// All of them go to the end, one after the other. In a single move they would keep the order they
/// have among themselves, whatever the order they are named in.
fn arranged(rows: &[Row]) -> Result<Vec<Op>, ServiceError> {
    rows.iter().map(|row| moved(row, None)).collect()
}

fn op_of(kind: op::Kind) -> Op {
    let mut op = Op::new();
    op.set_kind(kind);
    op
}

fn item(uri: &str) -> Item {
    let mut item = Item::new();
    item.set_uri(uri.to_string());
    item
}

fn new_item(uri: &str) -> Item {
    let mut item = item(uri);
    item.attributes = MessageField::some(ItemAttributes {
        timestamp: Some(now_ms()),
        ..Default::default()
    });
    item
}

/// This very row. The address alone would mean every copy of the song.
fn row_key(row: &Row) -> Result<Item, ServiceError> {
    let id = row.row_id.as_deref().and_then(|id| BASE64.decode(id).ok());
    let id = id
        .filter(|id| !id.is_empty())
        .ok_or_else(|| ServiceError::Unreadable("the song has no place of its own".to_string()))?;
    let mut item = item(&row.uri);
    item.attributes = MessageField::some(ItemAttributes {
        item_id: Some(id),
        ..Default::default()
    });
    Ok(item)
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(uri: &str, row_id: Option<&str>) -> Row {
        Row {
            uri: uri.to_string(),
            added_at_ms: None,
            added_by: None,
            row_id: row_id.map(str::to_string),
            blended_for: Vec::new(),
        }
    }

    /// Spotify only sees the bytes, so what they say is what counts.
    fn sent_all(ops: Vec<Op>) -> Vec<Op> {
        let bytes = changes(ops).write_to_bytes().expect("bytes");
        let sent = ListChanges::parse_from_bytes(&bytes).expect("changes");
        assert_eq!(sent.deltas.len(), 1);
        let delta = &sent.deltas[0];
        assert_eq!(delta.info.source.client(), source_info::Client::WEBPLAYER);
        delta.ops.clone()
    }

    fn sent(op: Op) -> Op {
        let ops = sent_all(vec![op]);
        assert_eq!(ops.len(), 1);
        ops[0].clone()
    }

    #[test]
    fn a_name_is_all_that_changes_when_renaming() {
        let op = sent(renamed("Late night"));
        assert_eq!(op.kind(), op::Kind::UPDATE_LIST_ATTRIBUTES);
        let new = &op.update_list_attributes.new_attributes;
        assert_eq!(new.values.name(), "Late night");
        assert!(!new.values.has_description() && new.no_value.is_empty());
    }

    #[test]
    fn mix_is_switched_with_the_bytes_that_spotify_took() {
        let hex = |is_mixed: bool| -> String {
            let bytes = mixing(is_mixed).write_to_bytes().expect("bytes");
            bytes.iter().map(|byte| format!("{byte:02x}")).collect()
        };
        let sent = |last: &str| format!("12160a096d69782d737461746512050a036d69781a02{last}");
        assert_eq!(hex(true), sent("0801"));
        assert_eq!(hex(false), sent("0800"));

        let auto_on = auto_mixing(true).write_to_bytes().expect("bytes");
        let parsed = ListSignals::parse_from_bytes(&auto_on).expect("signals");
        assert_eq!(parsed.emitted_signals[0].identifier, "mix-auto-toggle-on");
        assert_eq!(parsed.emitted_signals[0].data, b"\x0a\x03mix");
        assert!(parsed.emitted_signals[0].client_payload.is_empty());

        let auto_off = auto_mixing(false).write_to_bytes().expect("bytes");
        let parsed = ListSignals::parse_from_bytes(&auto_off).expect("signals");
        assert_eq!(parsed.emitted_signals[0].identifier, "mix-auto-toggle-off");
        assert_eq!(parsed.emitted_signals[0].data, b"\x0a\x03mix");
        assert!(parsed.emitted_signals[0].client_payload.is_empty());

        assert_eq!(
            playlist_path("spotify:playlist:7Kh6").as_deref(),
            Ok("/playlist/v2/playlist/7Kh6")
        );
        assert!(playlist_path("spotify:playlist:a/b?c").is_err());
    }

    #[test]
    fn a_new_playlist_goes_first_and_stays_off_the_profile() {
        let op = sent(added_to_library("spotify:playlist:one"));
        assert_eq!(op.kind(), op::Kind::ADD);
        assert!(op.add.add_first() && !op.add.has_from_index());
        assert_eq!(op.add.items[0].uri(), "spotify:playlist:one");
        assert!(op.add.items[0].attributes.has_public() && !op.add.items[0].attributes.public());
    }

    #[test]
    fn songs_go_to_the_end_in_their_order() {
        let songs = ["spotify:track:a", "spotify:track:b"].map(str::to_string);
        let op = sent(added_last(&songs));
        assert!(op.add.add_last());
        let uris: Vec<&str> = op.add.items.iter().map(Item::uri).collect();
        assert_eq!(uris, ["spotify:track:a", "spotify:track:b"]);
    }

    #[test]
    fn artists_are_kept_in_a_list_of_their_own() {
        let album = "spotify:album:a".to_string();
        assert_eq!(set_of(&album), "collection");
        assert_eq!(set_of("spotify:artist:a"), "artist");
        assert_eq!(
            saving("sam", "artist", &[album], false),
            json!({
                "username": "sam",
                "set": "artist",
                "items": [{ "uri": "spotify:album:a", "is_removed": true }],
            })
        );
    }

    #[test]
    fn a_row_is_named_by_its_own_id() {
        let first = row("spotify:track:a", Some("zlMzIDnsjWc="));
        let second = row("spotify:track:b", Some("yNufH3ot+lk="));
        let op = sent(removed(vec![row_key(&first).expect("key")]));
        assert_eq!(op.kind(), op::Kind::REM);
        assert!(op.rem.items_as_key() && !op.rem.has_from_index());
        let id = op.rem.items[0].attributes.item_id();
        assert_eq!(BASE64.encode(id), "zlMzIDnsjWc=");

        let op = sent(moved(&first, Some(&second)).expect("move"));
        assert_eq!(op.kind(), op::Kind::MOV);
        assert_eq!(op.mov.items[0].uri(), "spotify:track:a");
        assert_eq!(op.mov.add_before_item.uri(), "spotify:track:b");
        assert!(!op.mov.has_add_last());
        let op = sent(moved(&first, None).expect("move"));
        assert!(op.mov.add_last() && op.mov.add_before_item.is_none());

        let ops = sent_all(arranged(&[second.clone(), first.clone()]).expect("order"));
        assert!(ops.iter().all(|op| op.kind() == op::Kind::MOV && op.mov.add_last()));
        let moved: Vec<Vec<&str>> =
            ops.iter().map(|op| op.mov.items.iter().map(Item::uri).collect()).collect();
        assert_eq!(moved, [["spotify:track:b"], ["spotify:track:a"]]);
        assert!(arranged(&[first.clone(), row("spotify:track:a", None)]).is_err());

        // Without an id it would be every copy of the song.
        assert!(row_key(&row("spotify:track:a", None)).is_err());
        assert!(row_key(&row("spotify:track:a", Some("?"))).is_err());
    }

    #[test]
    fn songs_are_saved_and_taken_out_again() {
        let songs = ["spotify:track:a".to_string()];
        assert_eq!(
            saving("sam", "collection", &songs, true),
            json!({
                "username": "sam",
                "set": "collection",
                "items": [{ "uri": "spotify:track:a" }],
            })
        );
        let gone = saving("sam", "collection", &songs, false);
        assert_eq!(gone["items"][0]["is_removed"], true);
    }
}
