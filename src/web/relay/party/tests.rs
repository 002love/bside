//! Parties with a real relay, a real bside and guests who only ever talk to the relay.

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::http::{HeaderName, Method, StatusCode, header};
use serde_json::{Value, json};
use tokio::net::TcpListener;
use tokio::sync::watch;
use tokio::task::JoinHandle;

use super::rooms::{Parties, Refused};
use super::wire::{
    Answer, Ask, Guest, GuestAction, MAX_HOST_MESSAGE_BYTES, State, ToHost, ToRelay, guest_tag,
};
use super::{host, wire};
use crate::jam::JamManager;
use crate::listen_along::{BoxFuture, ListenAlongManager};
use crate::party::{
    PartyManager, PartyNetworkInfo, PartyPlayerAdapter, PartyRelayState, PartyRelayStatus,
    PartyRequestStatus, PartyStatus, PlayerCommand, StartPartyRequest, UpdatePartySettingsRequest,
};
use crate::spotify::{PlayerError, PlayerQueueItem, PlayerSnapshot, PlayerTrack, SearchTrackItem};
use crate::web::embed::{EmbedHub, EmbedSettings};
use crate::web::live::LiveHub;
use crate::web::player_hub::{HubPlayerAdapter, PlayerHub};
use crate::web::relay::limits::ClientIp;
use crate::web::relay::server::relay_router;
use crate::web::relay::store::Store;
use crate::web::router::{RouterOptions, build_router_with_options};
use crate::web::tests::make_temp_db_path;

mod jam;

const SONG: &str = "spotify:track:1111111111111111111111";
const OTHER_SONG: &str = "spotify:track:2222222222222222222222";
const COVER: &str = "https://i.scdn.co/image/ab67616d0000b273aaaaaaaaaaaaaaaaaaaaaaaa";

// --- The relay -----------------------------------------------------------------------------------

struct TestRelay {
    url: String,
    address: SocketAddr,
    db_path: PathBuf,
    max_rooms: usize,
    parties: Arc<Parties>,
    server: JoinHandle<()>,
}

impl TestRelay {
    async fn start(max_rooms: usize) -> Self {
        let db_path = make_temp_db_path("party-relay");
        Self::run("127.0.0.1:0".parse().unwrap(), db_path, max_rooms, true, 0).await
    }

    async fn start_with_clock(max_rooms: usize, error_ms: i64) -> Self {
        let db_path = make_temp_db_path("party-relay");
        let address = "127.0.0.1:0".parse().unwrap();
        Self::run(address, db_path, max_rooms, true, error_ms).await
    }

    async fn run(
        address: SocketAddr,
        db_path: PathBuf,
        max_rooms: usize,
        is_settled: bool,
        clock_error_ms: i64,
    ) -> Self {
        let store = Arc::new(Store::open(&db_path, 10).unwrap());
        let mut parties = Parties::new(store.party_key().unwrap(), max_rooms);
        parties.clock_error_ms = clock_error_ms;
        if is_settled {
            parties.skip_startup();
        }
        let parties = Arc::new(parties);
        let client_ip = ClientIp {
            trusted_header: Some(HeaderName::from_static("cf-connecting-ip")),
        };
        let app = relay_router(store, Arc::clone(&parties), client_ip).unwrap();
        let listener = TcpListener::bind(address).await.unwrap();
        let address = listener.local_addr().unwrap();
        let service = app.into_make_service_with_connect_info::<SocketAddr>();
        Self {
            url: format!("http://{address}"),
            address,
            db_path,
            max_rooms,
            parties,
            server: tokio::spawn(async move { axum::serve(listener, service).await.unwrap() }),
        }
    }

    async fn stop(&self) {
        self.server.abort();
        self.parties.stop();
        tokio::time::sleep(Duration::from_millis(100)).await;
    }

    /// Comes back at the same address with the same database, as after an update.
    async fn restart(self) -> Self {
        Self::run(self.address, self.db_path, self.max_rooms, false, 0).await
    }
}

struct TempFile(PathBuf);

impl Drop for TempFile {
    fn drop(&mut self) {
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{suffix}", self.0.display()));
        }
    }
}

// --- The host ------------------------------------------------------------------------------------

#[derive(Default)]
struct TestPlayer {
    snapshot: Mutex<PlayerSnapshot>,
    queued: Mutex<Vec<String>>,
    /// How often somebody had the words of a song looked up.
    looked_up: std::sync::atomic::AtomicUsize,
    /// What it was told to do. It does none of it.
    commands: Mutex<Vec<PlayerCommand>>,
}

fn song(uri: &str, name: &str) -> SearchTrackItem {
    SearchTrackItem {
        name: name.to_string(),
        all_artists: "Someone".to_string(),
        cover_url: Some(COVER.to_string()),
        duration_ms: Some(200_000),
        ..SearchTrackItem::minimal_from_uri(uri)
    }
}

fn playing(name: &str) -> PlayerSnapshot {
    PlayerSnapshot {
        connected: true,
        is_playing: true,
        playback_speed: 1.0,
        position_ms: 30_000,
        position_timestamp_ms: chrono::Utc::now().timestamp_millis(),
        duration_ms: 180_000,
        track: Some(PlayerTrack {
            uri: format!("spotify:track:{name}"),
            name: name.to_string(),
            artists: Vec::new(),
            all_artists: "Someone".to_string(),
            album: None,
            cover_url: Some(COVER.to_string()),
            duration_ms: 180_000,
            item_type: "track".to_string(),
            spotify_url: String::new(),
        }),
        ..Default::default()
    }
}

impl PartyPlayerAdapter for TestPlayer {
    fn lyrics(
        &self,
        track: PlayerTrack,
    ) -> BoxFuture<'_, Result<crate::spotify::TrackLyrics, PlayerError>> {
        use crate::spotify::{LyricLine, LyricsSyncType, TrackLyrics};
        self.looked_up
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        Box::pin(async move {
            Ok(TrackLyrics {
                sync_type: LyricsSyncType::Synced,
                lines: vec![LyricLine::new(Some(0), track.name)],
                ..TrackLyrics::empty(track.uri)
            })
        })
    }

    fn add_to_queue(
        &self,
        track_uri: String,
        _device_id: Option<String>,
    ) -> BoxFuture<'_, Result<(String, PlayerSnapshot), PlayerError>> {
        Box::pin(async move {
            self.queued.lock().unwrap().push(track_uri.clone());
            Ok((track_uri, self.snapshot.lock().unwrap().clone()))
        })
    }

    fn search_tracks(
        &self,
        query: String,
        _limit: usize,
    ) -> BoxFuture<'_, Result<Vec<SearchTrackItem>, PlayerError>> {
        Box::pin(async move {
            let songs = [song(SONG, "Midnight"), song(OTHER_SONG, "Morning")];
            let found = songs.into_iter().filter(|s| s.name.contains(&query));
            Ok(found.collect())
        })
    }

    fn lookup_track(
        &self,
        track_uri: String,
    ) -> BoxFuture<'_, Result<Option<SearchTrackItem>, PlayerError>> {
        Box::pin(async move { Ok(Some(song(&track_uri, "Looked up"))) })
    }

    fn player_snapshot(&self) -> BoxFuture<'_, PlayerSnapshot> {
        Box::pin(async move { self.snapshot.lock().unwrap().clone() })
    }

    fn command(&self, command: PlayerCommand) -> BoxFuture<'_, Result<(), PlayerError>> {
        self.commands.lock().unwrap().push(command);
        Box::pin(async { Ok(()) })
    }
}

/// A bside whose dashboard nobody but its owner can reach.
struct TestHost {
    player: Arc<TestPlayer>,
    hub: Arc<PlayerHub>,
    party: Arc<PartyManager>,
    shutdown: watch::Sender<bool>,
    _db: TempFile,
}

impl TestHost {
    fn new(relay_url: &str) -> Self {
        let db_path = make_temp_db_path("party-host");
        let hub = Arc::new(PlayerHub::new(true));
        let player = Arc::new(TestPlayer {
            snapshot: Mutex::new(playing("First")),
            ..Default::default()
        });
        let party = Arc::new(PartyManager::new(
            Arc::clone(&player) as Arc<dyn PartyPlayerAdapter>,
            PartyNetworkInfo::default(),
        ));
        let embeds = Arc::new(EmbedHub::new(EmbedSettings {
            relay_url: Some(relay_url.to_string()),
            ..Default::default()
        }));
        let (shutdown, until) = watch::channel(false);
        let _router = build_router_with_options(
            db_path.clone(),
            db_path.with_extension("cache"),
            Arc::new(LiveHub::new(15, true)),
            Arc::clone(&hub),
            Arc::new(ListenAlongManager::new(Arc::new(HubPlayerAdapter::new(
                Arc::clone(&hub),
            )))),
            RouterOptions {
                party: Some(Arc::clone(&party)),
                embeds: Some(embeds),
                relay_until: Some(until),
                ..Default::default()
            },
        );
        Self {
            player,
            hub,
            party,
            shutdown,
            _db: TempFile(db_path),
        }
    }

    async fn start(&self) {
        let request = StartPartyRequest {
            cooldown_secs: Some(0),
            ..Default::default()
        };
        let state = self.party.start(request, Some("Host".to_string()));
        assert!(state.await.unwrap().active);
    }

    async fn relay_status(&self, state: PartyRelayState) -> PartyRelayStatus {
        eventually(&format!("the relay is {state:?}"), async || {
            let relay = self.party.host_state().await.relay;
            (relay.state == state).then_some(relay)
        })
        .await
    }

    /// Starts a party and returns its link for guests.
    async fn start_online(&self) -> String {
        self.start().await;
        self.relay_status(PartyRelayState::Online)
            .await
            .url
            .unwrap()
    }

    async fn play(&self, name: &str) {
        let snapshot = playing(name);
        *self.player.snapshot.lock().unwrap() = snapshot.clone();
        self.hub.publish(snapshot).await;
    }
}

async fn eventually<T>(what: &str, look: impl AsyncFn() -> Option<T>) -> T {
    for _ in 0..200 {
        if let Some(found) = look().await {
            return found;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("waited too long: {what}");
}

// --- Guests --------------------------------------------------------------------------------------

struct TestGuest {
    http: reqwest::Client,
    link: String,
    address: &'static str,
    cookie: Mutex<Option<String>>,
}

impl TestGuest {
    fn new(link: &str, address: &'static str) -> Self {
        Self {
            http: reqwest::Client::new(),
            link: link.to_string(),
            address,
            cookie: Mutex::default(),
        }
    }

    fn request(&self, method: Method, path: &str) -> reqwest::RequestBuilder {
        let mut request = self
            .http
            .request(method, format!("{}{path}", self.link))
            .header("cf-connecting-ip", self.address)
            // A guest can write whatever they like in here.
            .header("x-forwarded-for", "192.0.2.1");
        if let Some(cookie) = self.cookie.lock().unwrap().as_ref() {
            request = request.header(header::COOKIE, cookie);
        }
        request
    }

    async fn post(&self, action: &str, body: Value) -> (StatusCode, Value) {
        let request = self
            .request(Method::POST, &format!("/{action}"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(body.to_string());
        let response = request.send().await.unwrap();
        if let Some(cookie) = response.headers().get(header::SET_COOKIE) {
            let cookie = cookie.to_str().unwrap();
            assert!(cookie.contains("Path=/p/;"), "{cookie}");
            let pair = cookie.split(';').next().unwrap();
            *self.cookie.lock().unwrap() = Some(pair.to_string());
        }
        let status = response.status();
        let body = response.text().await.unwrap();
        (status, serde_json::from_str(&body).expect(&body))
    }

    async fn join(link: &str, address: &'static str, name: &str) -> Self {
        let guest = Self::new(link, address);
        let (status, body) = guest.post("join", json!({ "name": name })).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(body["you"]["name"], name);
        guest
    }

    async fn watch(&self) -> Events {
        let response = self.request(Method::GET, "/stream").send().await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.headers()[header::CONTENT_TYPE],
            "text/event-stream"
        );
        Events {
            response,
            text: String::new(),
        }
    }
}

struct Events {
    response: reqwest::Response,
    text: String,
}

impl Events {
    /// The next event with this name that `wanted` is true for.
    async fn next(&mut self, name: &str, wanted: impl Fn(&Value) -> bool) -> Value {
        let search = async {
            loop {
                while let Some((event, rest)) = self.text.split_once("\n\n") {
                    let found = event
                        .strip_prefix(&format!("event: {name}\ndata: "))
                        .map(|data| serde_json::from_str::<Value>(data).unwrap())
                        .filter(|data| wanted(data));
                    self.text = rest.to_string();
                    if let Some(data) = found {
                        return data;
                    }
                }
                let chunk = self
                    .response
                    .chunk()
                    .await
                    .unwrap()
                    .expect("the stream ended");
                self.text.push_str(std::str::from_utf8(&chunk).unwrap());
            }
        };
        tokio::time::timeout(Duration::from_secs(10), search)
            .await
            .unwrap_or_else(|_| panic!("no {name} event came"))
    }

    async fn ends(mut self) -> bool {
        let rest = async { while let Ok(Some(_)) = self.response.chunk().await {} };
        tokio::time::timeout(Duration::from_secs(5), rest)
            .await
            .is_ok()
    }
}

// --- Tests ---------------------------------------------------------------------------------------

#[tokio::test]
async fn only_joined_guests_can_read_the_current_songs_words() {
    let relay = TestRelay::start(10).await;
    let host = TestHost::new(&relay.url);
    let link = host.start_online().await;
    let guest = TestGuest::new(&link, "203.0.113.9");
    assert_eq!(
        guest.post("lyrics", json!({})).await.0,
        StatusCode::UNAUTHORIZED
    );

    let guest = TestGuest::join(&link, "203.0.113.9", "Sam").await;
    let (status, words) = guest.post("lyrics", json!({"track_uri": OTHER_SONG})).await;
    assert_eq!(status, StatusCode::OK, "{words}");
    assert!(words["now_ms"].is_i64());
    assert_eq!(words["lyrics"]["track_uri"], "spotify:track:First");
    assert_eq!(words["lyrics"]["lines"][0]["text"], "First");
    let mut events = guest.watch().await;
    host.play("Second").await;
    events
        .next("party_room", |room| {
            room["player"]["track"]["name"] == "Second"
        })
        .await;
    let (_, next) = guest.post("lyrics", json!({})).await;
    assert_eq!(next["lyrics"]["track_uri"], "spotify:track:Second");

    let id = host.party.host_state().await.guests[0].id.clone();
    host.party.block_guest(&id).await.unwrap();
    events.next("party_you", |you| you["blocked"] == true).await;
    assert_eq!(
        guest.post("lyrics", json!({})).await.0,
        StatusCode::FORBIDDEN
    );
}

#[tokio::test]
async fn guests_control_the_music_only_if_the_host_lets_them() {
    let relay = TestRelay::start(10).await;
    let host = TestHost::new(&relay.url);
    let link = host.start_online().await;
    let sam = TestGuest::join(&link, "203.0.113.9", "Sam").await;
    let ann = TestGuest::join(&link, "203.0.113.10", "Ann").await;
    let mut events = sam.watch().await;
    let told = || std::mem::take(&mut *host.player.commands.lock().unwrap());
    let allow = async |guests_control| {
        let request = UpdatePartySettingsRequest {
            guests_control: Some(guests_control),
            ..Default::default()
        };
        host.party.update_settings(request).await.unwrap();
    };
    let next = json!({ "do": "control", "what": "next", "track_uri": "spotify:track:First" });
    let pause = json!({ "do": "control", "what": "pause" });

    let (status, refused) = sam.post("act", pause.clone()).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{refused}");
    assert_eq!(refused["code"], "not_allowed");

    allow(true).await;
    events
        .next("party_room", |room| room["guests_control"] == true)
        .await;
    let seek = json!({
        "do": "control", "what": "seek", "position_ms": 5_000, "track_uri": "spotify:track:First",
    });
    for action in [&pause, &seek] {
        assert_eq!(sam.post("act", action.clone()).await.0, StatusCode::OK);
    }
    assert_eq!(told(), [PlayerCommand::Pause, PlayerCommand::Seek(5_000)]);

    // Both had the same song on screen, so it is one skip, also before Spotify tells the next one.
    let (one, two) = tokio::join!(sam.post("act", next.clone()), ann.post("act", next.clone()));
    assert_eq!((one.0, two.0), (StatusCode::OK, StatusCode::OK));
    assert_eq!(told(), [PlayerCommand::Next]);
    host.play("Second").await;
    assert_eq!(ann.post("act", next).await.0, StatusCode::OK);
    assert_eq!(told(), []);
    let next = json!({ "do": "control", "what": "next", "track_uri": "spotify:track:Second" });
    assert_eq!(ann.post("act", next.clone()).await.0, StatusCode::OK);
    assert_eq!(told(), [PlayerCommand::Next]);

    // Whoever went back may skip the same song again at once.
    let previous = json!({
        "do": "control", "what": "previous", "track_uri": "spotify:track:Second",
    });
    assert_eq!(sam.post("act", previous).await.0, StatusCode::OK);
    assert_eq!(sam.post("act", next).await.0, StatusCode::OK);
    assert_eq!(told(), [PlayerCommand::Previous, PlayerCommand::Next]);

    // The relay cuts long addresses, which only local files have.
    let title = "%D0%9F".repeat(60);
    host.play(&title).await;
    let next = json!({
        "do": "control", "what": "next", "track_uri": format!("spotify:track:{title}"),
    });
    assert_eq!(sam.post("act", next).await.0, StatusCode::OK);
    assert_eq!(told(), [PlayerCommand::Next]);

    // The queue of a party is not a Jam's.
    let remove = json!({ "do": "remove", "id": 1 });
    assert_ne!(sam.post("act", remove).await.0, StatusCode::OK);

    host.party.pause().await.unwrap();
    assert_ne!(sam.post("act", pause.clone()).await.0, StatusCode::OK);
    host.party.resume().await.unwrap();
    allow(false).await;
    events
        .next("party_room", |room| room.get("guests_control").is_none())
        .await;
    assert_eq!(
        sam.post("act", pause.clone()).await.0,
        StatusCode::FORBIDDEN
    );
    allow(true).await;
    let guests = host.party.host_state().await.guests;
    let id = &guests.iter().find(|guest| guest.name == "Ann").unwrap().id;
    host.party.block_guest(id).await.unwrap();
    assert_eq!(ann.post("act", pause).await.0, StatusCode::FORBIDDEN);
    assert_eq!(told(), []);
}

#[tokio::test]
async fn the_relay_asks_the_host_for_the_words_once_a_song() {
    let relay = TestRelay::start(10).await;
    let host = TestHost::new(&relay.url);
    let link = host.start_online().await;
    // More phones than the relay passes on at once.
    let mut guests = Vec::new();
    for n in 0..20 {
        guests.push(TestGuest::join(&link, "203.0.113.9", &format!("Guest{n}")).await);
    }

    let asked = guests.iter().map(|guest| guest.post("lyrics", json!({})));
    for (status, words) in futures_util::future::join_all(asked).await {
        assert_eq!(status, StatusCode::OK, "{words}");
        assert_eq!(words["lyrics"]["lines"][0]["text"], "First");
    }
    let looked_up = || {
        host.player
            .looked_up
            .load(std::sync::atomic::Ordering::SeqCst)
    };
    assert_eq!(looked_up(), 1);

    let mut events = guests[0].watch().await;
    host.play("Second").await;
    events
        .next("party_room", |room| {
            room["player"]["track"]["name"] == "Second"
        })
        .await;
    for guest in &guests[..3] {
        let (_, words) = guest.post("lyrics", json!({})).await;
        assert_eq!(words["lyrics"]["lines"][0]["text"], "Second");
    }
    assert_eq!(looked_up(), 2);
}

#[tokio::test]
async fn guests_join_search_and_queue_through_the_relay() {
    let relay = TestRelay::start(10).await;
    let host = TestHost::new(&relay.url);
    // Knowing a relay is not enough to talk to it.
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(relay.parties.count(), 0);
    assert_eq!(
        host.party.host_state().await.relay.state,
        PartyRelayState::Off
    );

    let link = host.start_online().await;
    let code = link.strip_prefix(&format!("{}/p/", relay.url)).unwrap();
    assert!(crate::party::is_room_code(code), "{link}");
    let local_code = host.party.host_state().await.code.unwrap();
    assert_ne!(code, local_code, "the relay chooses its own codes");

    let guest = TestGuest::join(&link, "203.0.113.9", "Sam").await;
    let mut events = guest.watch().await;
    let room = events.next("party_room", |_| true).await;
    assert_eq!(room["room_name"], "Host's Party Queue");
    assert_eq!(room["player"]["track"]["name"], "First");
    assert_eq!(room["supports_lyrics"], true);
    assert_eq!(room["player"]["track"]["cover_url"], COVER);
    assert!(!room.to_string().contains(&local_code));
    let you = events.next("party_you", |_| true).await;
    assert_eq!(you["name"], "Sam");

    let (status, found) = guest.post("search", json!({ "query": "Mid" })).await;
    assert_eq!(status, StatusCode::OK, "{found}");
    assert_eq!(found["items"][0]["uri"], SONG);
    assert_eq!(found["items"].as_array().unwrap().len(), 1);

    let (status, queued) = guest.post("queue", json!({ "track_uri": SONG })).await;
    assert_eq!(status, StatusCode::OK, "{queued}");
    assert_eq!(queued["entry"]["guest_name"], "Sam");
    assert_eq!(queued["you"]["request_ids"], json!([queued["entry"]["id"]]));
    assert_eq!(*host.player.queued.lock().unwrap(), [SONG]);
    let shown = events
        .next("party_room", |room| {
            room["requests"][0]["track_uri"] == SONG
        })
        .await;
    // Who somebody is stays between them, the relay and the host.
    let guests = host.party.host_state().await.guests;
    assert!(guests[0].id.starts_with("r_"), "{}", guests[0].id);
    assert!(!shown.to_string().contains(&guests[0].id), "{shown}");

    // The host's own rules apply here too.
    let (status, twice) = guest.post("queue", json!({ "track_uri": SONG })).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(twice["code"], "duplicate_track");

    host.play("Second").await;
    events
        .next("party_room", |room| {
            room["player"]["track"]["name"] == "Second"
        })
        .await;

    host.party.stop().await;
    events.next("party_closed", |_| true).await;
    assert!(events.ends().await);
    let (status, gone) = guest.post("join", json!({})).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(gone["code"], "room_not_found");
    assert_eq!(relay.parties.count(), 0);
}

/// A guest's request and the news for the guests may both have to wait for the party. Neither may
/// keep the other from getting on.
#[tokio::test]
async fn a_busy_party_does_not_get_stuck() {
    let relay = TestRelay::start(10).await;
    let host = TestHost::new(&relay.url);
    let link = host.start_online().await;
    let guest = TestGuest::join(&link, "203.0.113.1", "Sam").await;
    let mut events = guest.watch().await;
    // Long enough for the next news to go out at once.
    let pause = async |ms| tokio::time::sleep(Duration::from_millis(ms)).await;
    pause(700).await;

    let party = Arc::clone(&host.party);
    let busy = tokio::spawn(async move { party.occupy(Duration::from_millis(600)).await });
    pause(50).await;
    let request = guest.post("search", json!({ "query": "Mid" }));
    let news = async {
        pause(200).await;
        host.play("Second").await;
        events
            .next("party_room", |room| {
                room["player"]["track"]["name"] == "Second"
            })
            .await
    };
    let both = async { tokio::join!(request, news) };
    let ((status, _), _) = tokio::time::timeout(Duration::from_secs(5), both)
        .await
        .expect("the party is stuck");
    assert_eq!(status, StatusCode::OK);
    busy.await.unwrap();
}

#[tokio::test]
async fn blocking_goes_by_the_address_the_relay_saw() {
    let relay = TestRelay::start(10).await;
    let host = TestHost::new(&relay.url);
    let link = host.start_online().await;
    let rude = TestGuest::join(&link, "203.0.113.9", "Rude").await;
    let mut events = rude.watch().await;
    let block = async |name: &str| {
        let guests = host.party.host_state().await.guests;
        let guest = guests.iter().find(|guest| guest.name == name).unwrap();
        host.party.block_guest(&guest.id).await.unwrap();
    };

    block("Rude").await;
    events.next("party_you", |you| you["blocked"] == true).await;
    let (status, refused) = rude.post("search", json!({ "query": "Mid" })).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(refused["code"], "guest_blocked");
    // Without the cookie, but still at the same address, whatever X-Forwarded-For says.
    let back = TestGuest::join(&link, "203.0.113.9", "Me again").await;
    let (status, _) = back.post("queue", json!({ "track_uri": SONG })).await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // Friends on one Wi-Fi share an address, so only the one who was blocked has to go.
    let friend = TestGuest::join(&link, "198.51.100.7", "Friend").await;
    let pest = TestGuest::join(&link, "198.51.100.7", "Pest").await;
    block("Pest").await;
    let (status, _) = pest.post("queue", json!({ "track_uri": SONG })).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, queued) = friend.post("queue", json!({ "track_uri": SONG })).await;
    assert_eq!(status, StatusCode::OK, "{queued}");

    // A new link does not let anyone back in.
    let old_events = friend.watch().await;
    host.party.regenerate_code().await.unwrap();
    assert!(old_events.ends().await);
    let new_link = eventually("a new link", async || {
        let relay = host.party.host_state().await.relay;
        relay.url.filter(|url| *url != link)
    })
    .await;
    let (status, _) = friend.post("join", json!({})).await;
    assert_eq!(status, StatusCode::NOT_FOUND, "the old link is dead");
    let pest = TestGuest {
        link: new_link,
        ..pest
    };
    let (_, joined) = pest.post("join", json!({})).await;
    assert_eq!(joined["you"]["blocked"], true);
}

#[tokio::test]
async fn a_restart_of_the_relay_keeps_link_and_guests() {
    let relay = TestRelay::start(10).await;
    let host = TestHost::new(&relay.url);
    let link = host.start_online().await;
    let guest = TestGuest::join(&link, "203.0.113.9", "Sam").await;
    guest.post("queue", json!({ "track_uri": SONG })).await;
    let events = guest.watch().await;

    relay.stop().await;
    assert!(events.ends().await);
    let status = host.relay_status(PartyRelayState::Reconnecting).await;
    assert_eq!(status.url.as_deref(), Some(link.as_str()));

    let relay = relay.restart().await;
    // Nobody is told that a party is over before its host had a chance to come back.
    let stranger = TestGuest::new(&format!("{}/p/ABCDEFGH", relay.url), "198.51.100.7");
    let (status, away) = stranger.post("join", json!({})).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(away["code"], "host_away");

    let status = host.relay_status(PartyRelayState::Online).await;
    assert_eq!(status.url.as_deref(), Some(link.as_str()));
    // The page only has to open its stream again.
    eventually("the guest is known again", async || {
        let answer = guest.request(Method::GET, "/stream").send().await.unwrap();
        (answer.status() == StatusCode::OK).then_some(())
    })
    .await;
    let mut events = guest.watch().await;
    let you = events.next("party_you", |_| true).await;
    assert_eq!(you["request_ids"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn guests_wait_while_the_host_is_away_and_hear_when_bside_exits() {
    let relay = TestRelay::start(10).await;
    let host = TestHost::new(&relay.url);
    let link = host.start_online().await;
    let guest = TestGuest::join(&link, "203.0.113.9", "Sam").await;
    let mut events = guest.watch().await;
    events.next("party_room", |_| true).await;

    // Cuts the host off, which then comes back by itself.
    relay.parties.cut_all_hosts();
    events.next("party_away", |_| true).await;
    events.next("party_room", |_| true).await;
    let status = host.relay_status(PartyRelayState::Online).await;
    assert_eq!(status.url.as_deref(), Some(link.as_str()));

    host.shutdown.send_replace(true);
    events.next("party_closed", |_| true).await;
}

#[tokio::test]
async fn a_party_starts_without_the_relay() {
    // A relay from before there were parties, and none at all.
    let old = TestRelay::start(0).await;
    for (url, reason) in [
        (old.url.as_str(), "does not host parties yet"),
        ("http://127.0.0.1:9", "cannot be reached"),
    ] {
        let host = TestHost::new(url);
        host.start().await;
        let relay = host.relay_status(PartyRelayState::Unavailable).await;
        assert_eq!(relay.url, None);
        assert!(relay.message.unwrap().contains(reason), "{reason}");
        let state = host.party.host_state().await;
        let code = state.code.unwrap();
        let joined = host.party.guest_room_snapshot(&code, "g_local", None, None);
        assert!(joined.await.is_ok(), "the local link works");
    }
}

#[tokio::test]
async fn the_owner_can_do_without_the_relay() {
    let relay = TestRelay::start(10).await;
    let host = TestHost::new(&relay.url);
    host.start_online().await;
    let settings = async |settings: Value| {
        let request: UpdatePartySettingsRequest = serde_json::from_value(settings).unwrap();
        host.party.update_settings(request).await.unwrap()
    };
    let rooms = async |count: usize| {
        eventually(&format!("{count} rooms"), async || {
            (relay.parties.count() == count).then_some(())
        })
        .await;
    };

    let state = settings(json!({ "guests_via": "own_address" })).await;
    assert_eq!(
        (state.relay.state, state.relay.url),
        (PartyRelayState::Off, None)
    );
    rooms(0).await;
    settings(json!({ "guests_via": "relay" })).await;
    host.relay_status(PartyRelayState::Online).await;
    rooms(1).await;
    settings(json!({ "guests_via": "local" })).await;
    rooms(0).await;
    assert_eq!(
        host.party.host_state().await.relay.state,
        PartyRelayState::Off
    );
}

#[tokio::test]
async fn the_relay_serves_nothing_of_the_host_but_the_party() {
    let relay = TestRelay::start(10).await;
    let host = TestHost::new(&relay.url);
    let link = host.start_online().await;
    let guest = TestGuest::join(&link, "203.0.113.9", "Sam").await;
    for (method, path) in [
        (Method::GET, "/"),
        (Method::GET, "/party"),
        (Method::GET, "/live"),
        (Method::GET, "/api/party"),
        (Method::POST, "/api/party/stop"),
        (Method::POST, "/api/player/pause"),
        (Method::GET, "/api/history"),
        (Method::GET, "/api/v1/party"),
        (Method::GET, "/p"),
        (Method::GET, "/p/assets/../../api/party"),
        (Method::GET, "/p/assets/..%2f..%2findex.html"),
    ] {
        let url = format!("{}{path}", relay.url);
        let request = guest.http.request(method.clone(), &url).body("{}");
        let status = request.send().await.unwrap().status();
        assert_eq!(status, StatusCode::NOT_FOUND, "{method} {path}");
    }
    for action in [
        "pause",
        "block",
        "stop",
        "settings",
        "room/../../api/player",
    ] {
        let request = guest
            .request(Method::POST, &format!("/{action}"))
            .body("{}");
        let status = request.send().await.unwrap().status();
        assert_eq!(status, StatusCode::NOT_FOUND, "{action}");
    }

    // Not from another website, and not without joining.
    let foreign = guest
        .request(Method::POST, "/queue")
        .header("sec-fetch-site", "cross-site")
        .header(header::CONTENT_TYPE, "application/json")
        .body(json!({ "track_uri": SONG }).to_string());
    assert_eq!(
        foreign.send().await.unwrap().status(),
        StatusCode::FORBIDDEN
    );
    let stranger = TestGuest::new(&link, "198.51.100.7");
    let (status, _) = stranger.post("queue", json!({ "track_uri": SONG })).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let stream = stranger.request(Method::GET, "/stream").send().await;
    assert_eq!(stream.unwrap().status(), StatusCode::UNAUTHORIZED);
    assert!(host.player.queued.lock().unwrap().is_empty());
}

#[tokio::test]
async fn a_malicious_relay_gets_no_further_than_a_guest() {
    let host = TestHost::new("http://127.0.0.1:9");
    host.start().await;
    let code = host.party.host_state().await.code.unwrap();
    let tag = guest_tag(&[7; 32]);
    let ask = async |guest: &str, action: Value| {
        let text = json!({
            "type": "ask", "id": 1, "guest": guest, "address": "203.0.113.9", "action": action,
        });
        let ToHost::Ask(ask) = serde_json::from_value(text).unwrap() else {
            panic!("not a question");
        };
        host::act(&host.party, &code, &ask).await
    };

    assert!(ask(&tag, json!({ "do": "join" })).await.is_ok());
    for action in [
        json!({ "do": "stop" }),
        json!({ "do": "player", "path": "/api/player/pause" }),
        json!({ "do": "queue", "track_uri": "https://example.com/" }),
        json!({ "do": "search", "query": "x".repeat(500) }),
    ] {
        assert!(ask(&tag, action.clone()).await.is_err(), "{action}");
    }
    // Nor can it act as a guest who is here without it.
    assert!(ask("g_local", json!({ "do": "join" })).await.is_err());
    assert!(host.player.queued.lock().unwrap().is_empty());
}

#[tokio::test]
async fn a_room_opens_again_only_with_its_key() {
    let now = Instant::now();
    let host = "203.0.113.9".parse().unwrap();
    let parties = Parties::new([1; 32], 2);
    let room = parties.open(None, host, now).unwrap();
    let key = parties.key_of(&room);
    let again = parties.open(Some(&key), host, now).unwrap();
    assert_eq!(room.code(), again.code());
    assert_eq!(parties.count(), 1);

    // After a restart, from another network.
    let restarted = Parties::new([1; 32], 2);
    let elsewhere = "198.51.100.7".parse().unwrap();
    let back = restarted.open(Some(&key), elsewhere, now).unwrap();
    assert_eq!(room.code(), back.code());

    let other = parties.open(None, host, now).unwrap();
    assert_ne!(room.code(), other.code());
    let stolen = key.replace(room.code(), other.code());
    let foreign = Parties::new([2; 32], 2).key_of(&room);
    for wrong in [stolen.as_str(), foreign.as_str(), room.code(), "bsp_", ""] {
        let refused = parties.open(Some(wrong), host, now).err();
        assert_eq!(refused, Some(Refused::Unknown), "{wrong}");
    }
    assert_eq!(
        parties.open(None, host, now).err(),
        Some(Refused::RelayFull)
    );

    // Nobody ever came to these, so they make room again.
    let later = now + Duration::from_secs(61);
    assert!(parties.open(None, host, later).is_ok());
    assert_eq!(parties.count(), 1);
}

#[tokio::test]
async fn guessing_codes_is_limited_but_guests_stay_in() {
    let mut parties = Parties::new([1; 32], 10);
    parties.skip_startup();
    let now = Instant::now();
    let house = "203.0.113.9".parse().unwrap();
    let room = parties.open(None, house, now).unwrap();
    let guest = parties.tag_of("someone");
    let you = json!({
        "name": "Sam", "active_queued": 0, "cooldown_remaining_secs": 0, "blocked": false,
        "request_ids": [],
    });
    room.remember(&guest, serde_json::from_value(you).unwrap(), now);

    let find = |code: &str, guest: Option<&str>, now| parties.find(code, guest, house, now).err();
    assert_eq!(find(&room.code().to_lowercase(), None, now), None);
    for _ in 0..30 {
        assert_eq!(find("WRNGCDE2", None, now), Some(Refused::Unknown));
    }
    assert!(matches!(
        find(room.code(), None, now),
        Some(Refused::TooMany(_))
    ));
    // Nothing came from the host yet, and looks have a limit of their own.
    let looks = (0..121).map(|_| parties.look(&room, house, now).err().unwrap());
    let looks: Vec<_> = looks.collect();
    assert!(
        looks[..120]
            .iter()
            .all(|refused| *refused == Refused::HostAway)
    );
    assert!(matches!(looks[120], Refused::TooMany(_)));
    assert_eq!(find(room.code(), Some(&guest), now), None);
    assert_eq!(find(room.code(), None, now + Duration::from_secs(61)), None);

    // Right after a start codes may be right although nobody knows them yet, within limits.
    let started = Parties::new([1; 32], 10);
    let now = Instant::now();
    let tries = (0..301).map(|_| started.find("WRNGCDE2", None, house, now).err().unwrap());
    let tries: Vec<_> = tries.collect();
    assert!(
        tries[..300]
            .iter()
            .all(|refused| *refused == Refused::HostAway)
    );
    assert!(matches!(tries[300], Refused::TooMany(_)));

    // A page that is open in too many tabs, or a script.
    let tabs: Vec<_> = (0..4).map(|_| parties.watch(&room, &guest)).collect();
    assert!(tabs.iter().all(Result::is_ok));
    assert!(matches!(
        parties.watch(&room, &guest),
        Err(Refused::TooMany(_))
    ));
    drop(tabs);
    assert!(parties.watch(&room, &guest).is_ok());
}

/// Nobody can join while the host's bside is offline, so there is nothing to look at either.
#[tokio::test]
async fn a_look_needs_the_host() {
    let parties = Parties::new([1; 32], 10);
    let now = Instant::now();
    let house = "203.0.113.9".parse().unwrap();
    let room = parties.open(None, house, now).unwrap();
    let line = room.connect(tokio::sync::mpsc::channel(1).0);
    assert_eq!(parties.look(&room, house, now), Err(Refused::HostAway));
    let state = json!({
        "sent_at_ms": 1,
        "room": {
            "status": "open", "room_name": "Jam", "max_tracks_per_guest": 3,
            "require_name": false, "guest_count": 1, "requests": [],
            "jam": { "everyone_controls": true, "people": [{ "id": 0, "name": "Maya" }] },
            "player": {
                "is_playing": true, "is_paused": true, "is_buffering": false,
                "playback_speed": 1.0, "position_ms": 1, "position_timestamp_ms": 2,
                "duration_ms": 3, "track": null, "queue_next": [],
            },
        },
    });
    room.update(line, serde_json::from_value(state).unwrap(), now, 1);
    let look = parties.look(&room, house, now).unwrap();
    assert_eq!(
        (look.people[0].name.as_str(), look.is_playing),
        ("Maya", false)
    );
    room.disconnect(line, now);
    assert_eq!(parties.look(&room, house, now), Err(Refused::HostAway));
}

#[test]
fn what_guests_see_is_cut_to_size() {
    let long = "東".repeat(500);
    let queued = PlayerQueueItem {
        uri: SONG.to_string(),
        name: long.clone(),
        artist_name: long.clone(),
        album_name: Some(long.clone()),
        cover_url: Some("https://evil.example/pixel.png".to_string()),
        item_type: "track".to_string(),
        ..Default::default()
    };
    let request = json!({
        "id": 1, "track_uri": SONG, "track_name": long, "artist_name": long, "cover_url": COVER,
        "guest_name": long, "queued_at_ms": 1, "status": PartyRequestStatus::Pending,
    });
    let room = json!({
        "status": PartyStatus::Open, "room_name": long, "max_tracks_per_guest": 3,
        "require_name": false, "guest_count": 1,
        "player": {
            "is_playing": true, "is_paused": false, "is_buffering": false, "playback_speed": 1.0,
            "position_ms": -5, "position_timestamp_ms": 1, "duration_ms": 1,
            "track": null, "queue_next": vec![queued; 80],
        },
        "requests": vec![request; 80],
        "something_new": true,
    });
    let room = serde_json::from_value::<wire::Room>(room)
        .unwrap()
        .checked();
    assert_eq!(room.requests.len(), 30);
    assert_eq!(room.player.queue_next.len(), 50);
    assert_eq!(room.player.queue_next[0].cover_url, None);
    assert_eq!(room.requests[0].cover_url.as_deref(), Some(COVER));
    let state = |room, guests| {
        let state = State {
            sent_at_ms: 1,
            clock_offset_ms: None,
            room,
            guests,
        };
        serde_json::to_string(&ToRelay::State(Box::new(state)))
            .unwrap()
            .len()
    };
    let size = state(Some(room), Vec::new());
    assert!(size < MAX_HOST_MESSAGE_BYTES, "{size}");

    let guests = (0..wire::MAX_GUESTS_PER_STATE).map(|_| Guest {
        guest: guest_tag(&[7; 32]),
        you: wire::You {
            name: long.clone(),
            active_queued: 20,
            cooldown_remaining_secs: 300,
            blocked: false,
            request_ids: vec![u64::MAX; 80],
            person: Some(1),
        }
        .checked(),
    });
    let size = state(None, guests.collect());
    assert!(size < MAX_HOST_MESSAGE_BYTES, "{size}");
}

#[test]
fn only_changes_are_news() {
    let room = |position_ms: i64, at_ms: i64| {
        let room = json!({
            "status": PartyStatus::Open, "room_name": "Party", "max_tracks_per_guest": 3,
            "require_name": false, "guest_count": 1, "requests": [],
            "player": {
                "is_playing": true, "is_paused": false, "is_buffering": false,
                "playback_speed": 1.0, "position_ms": position_ms,
                "position_timestamp_ms": at_ms, "duration_ms": 200_000, "track": null,
                "queue_next": [],
            },
        });
        serde_json::from_value::<wire::Room>(room).unwrap()
    };
    let was = room(10_000, 1_000_000);
    assert!(was.still_shows(&room(70_500, 1_060_000)));
    assert!(!was.still_shows(&room(20_000, 1_060_000)), "a seek");
    assert!(!was.still_shows(&room(70_700, 1_060_000)), "a small one");
    let mut paused = room(10_100, 1_060_000);
    paused.player.is_paused = true;
    assert!(!was.still_shows(&paused));
    let renamed = wire::Room {
        room_name: "Other".to_string(),
        ..room(10_000, 1_000_000)
    };
    assert!(!was.still_shows(&renamed));
}

/// Relays and bsides are not updated together, so parties go on speaking as they did before Jams.
#[test]
fn a_party_sends_nothing_that_came_with_jams() {
    let party = json!({
        "status": "open", "room_name": "Party", "max_tracks_per_guest": 3, "require_name": false,
        "guest_count": 1, "requests": [],
        "player": {
            "is_playing": true, "is_paused": false, "is_buffering": false, "playback_speed": 1.0,
            "position_ms": 1, "position_timestamp_ms": 2, "duration_ms": 3, "track": null,
            "queue_next": [],
        },
    });
    let you = json!({
        "name": "Sam", "active_queued": 0, "cooldown_remaining_secs": 0, "blocked": false,
        "request_ids": [],
    });
    let messages = [
        json!({ "type": "state", "sent_at_ms": 1, "room": party }),
        json!({ "type": "state", "sent_at_ms": 1, "guests": [{ "guest": "r_1", "you": you }] }),
        json!({ "type": "answer", "id": 1, "answer": { "kind": "joined", "you": you } }),
    ];
    for message in messages {
        let read: ToRelay = serde_json::from_value(message.clone()).unwrap();
        assert_eq!(serde_json::to_value(&read).unwrap(), message);
    }
    let action = json!({ "do": "join", "name": "Sam" });
    let read: GuestAction = serde_json::from_value(action.clone()).unwrap();
    assert_eq!(serde_json::to_value(&read).unwrap(), action);
    // Whoever has no picture on Spotify is told of as before there were any.
    let person = json!({ "id": 1, "name": "Sam", "sync": "in_sync" });
    let read: wire::Person = serde_json::from_value(person.clone()).unwrap();
    assert_eq!(serde_json::to_value(&read).unwrap(), person);
    let action = json!({ "do": "queue", "track_uri": SONG });
    let read: GuestAction = serde_json::from_value(action).unwrap();
    let sent = serde_json::to_value(&read).unwrap();
    assert!(sent.get("play_now").is_none(), "{sent}");
}

#[test]
fn pictures_only_come_from_spotify() {
    let long = format!("https://i.scdn.co/image/{}", "a".repeat(300));
    let addresses = [
        COVER,
        "https://evil.example/pixel.png",
        "http://i.scdn.co/image/a",
        "/demo-art/avatar/1",
        long.as_str(),
    ];
    let people = addresses.map(|url| json!({ "id": 1, "name": "Sam", "image_url": url }));
    let jam = json!({ "everyone_controls": true, "people": people });
    let room = json!({
        "status": "open", "room_name": "Jam", "max_tracks_per_guest": 3, "require_name": false,
        "guest_count": 1, "requests": [], "jam": jam,
        "player": {
            "is_playing": true, "is_paused": false, "is_buffering": false, "playback_speed": 1.0,
            "position_ms": 1, "position_timestamp_ms": 2, "duration_ms": 3, "track": null,
            "queue_next": [],
        },
    });
    let room: wire::Room = serde_json::from_value(room).unwrap();
    let look = wire::Look::of(&room, 5).checked();
    let wanted = [Some(COVER), None, None, None, None];
    let shown = |people: &[wire::Person]| {
        let urls = people.iter().map(|person| person.image_url.clone());
        urls.collect::<Vec<_>>()
    };
    assert_eq!(
        shown(&room.checked().jam.unwrap().people),
        wanted.map(|url| url.map(String::from))
    );
    assert_eq!(shown(&look.people), wanted.map(|url| url.map(String::from)));

    for (url, wanted) in addresses.into_iter().zip(wanted) {
        let action = json!({ "do": "join", "listens": true, "image_url": url });
        let action: GuestAction = serde_json::from_value(action).unwrap();
        let GuestAction::Join { image_url, .. } = action.checked().unwrap() else {
            panic!("not a join");
        };
        assert_eq!(image_url.as_deref(), wanted);
    }
}

#[test]
fn both_ends_skip_messages_they_do_not_know() {
    let to_host = r#"{"type":"sync","at":[1,2]}"#;
    assert!(matches!(serde_json::from_str(to_host), Ok(ToHost::Unknown)));
    let to_relay = r#"{"type":"clock","ms":5}"#;
    assert!(matches!(
        serde_json::from_str(to_relay),
        Ok(ToRelay::Unknown)
    ));
    let ask = r#"{"type":"ask","id":1,"guest":"r_","address":"::1","action":{"do":"dance"}}"#;
    let Ok(ToHost::Ask(Ask { action, .. })) = serde_json::from_str(ask) else {
        panic!("not a question");
    };
    assert_eq!(action, GuestAction::Unknown);
    let refused =
        r#"{"type":"answer","id":1,"answer":{"kind":"refused","code":"x","message":"y"}}"#;
    let answer = serde_json::from_str(refused);
    assert!(matches!(
        answer,
        Ok(ToRelay::Answer { answer, .. }) if matches!(*answer, Answer::Refused(_))
    ));
}
