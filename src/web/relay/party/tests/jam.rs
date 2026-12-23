//! Jams with a real relay and several bsides, each with a Spotify of its own that takes its time.

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::{Request, header};
use tower::ServiceExt;

use super::*;
use crate::jam::follow::{Command, Own, Song};
use crate::jam::sim::{Delays, SimSpotify};
use crate::listen_along::{ListenAlongError, ListenAlongPlayCommand, ListenAlongPlayerAdapter};
use crate::party::{PartyPlayerAdapter, PlayerCommand};
use crate::spotify::PlayerDevice;
use crate::web::player_hub::player_error_to_listen_along_error;

/// Farther apart than this, two people in one room would hear an echo.
const TOGETHER_MS: i64 = 350;
const SONG_MS: i64 = 200_000;

fn uri(n: usize) -> String {
    format!("spotify:track:{n:022}")
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

// --- A Spotify -----------------------------------------------------------------------------------

struct Spotify {
    sim: Mutex<SimSpotify>,
    hub: Arc<PlayerHub>,
}

impl Spotify {
    fn start(seed: u64) -> Arc<Self> {
        let songs: Vec<Song> = (1..=20)
            .map(|n| Song {
                uri: uri(n),
                name: format!("Song {n}"),
                duration_ms: SONG_MS,
            })
            .collect();
        let spotify = Arc::new(Self {
            sim: Mutex::new(SimSpotify::new(&songs, Delays::USUAL, seed)),
            hub: Arc::new(PlayerHub::new(true)),
        });
        // The app is open, but nothing plays.
        spotify.by_hand(Command::Pause);
        let weak = Arc::downgrade(&spotify);
        tokio::spawn(async move {
            while let Some(spotify) = weak.upgrade() {
                let (told, upcoming) = {
                    let mut sim = spotify.sim.lock().unwrap();
                    (sim.step(now_ms()), sim.upcoming.clone())
                };
                for own in told {
                    spotify.hub.publish(snapshot(own, &upcoming)).await;
                }
                drop(spotify);
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        });
        spotify
    }

    fn by_hand(&self, command: Command) {
        self.sim.lock().unwrap().by_hand(command, now_ms());
    }

    fn play(&self, n: usize) {
        self.by_hand(Command::Play {
            uri: uri(n),
            position_ms: 20_000,
        });
    }

    fn send(&self, command: Command) -> Result<(), PlayerError> {
        let mut sim = self.sim.lock().unwrap();
        if !sim.is_open {
            return Err(PlayerError::no_active_device("Spotify is closed"));
        }
        if let Command::Play { uri, .. } = &command
            && sim.releases.get(uri) == Some(&None)
        {
            return Err(PlayerError::invalid_input("There is no such song here"));
        }
        sim.send(command, now_ms());
        Ok(())
    }

    /// The song, how far it is and whether it plays.
    fn hears(&self) -> Option<(String, i64)> {
        let sim = self.sim.lock().unwrap();
        sim.hears(now_ms()).map(|(uri, at)| (uri.to_string(), at))
    }
}

fn snapshot(own: Own, upcoming: &std::collections::VecDeque<String>) -> PlayerSnapshot {
    let device = PlayerDevice {
        id: "laptop".to_string(),
        name: "Laptop".to_string(),
        device_type: "computer".to_string(),
        is_active: true,
        is_private_session: false,
        is_restricted: false,
        is_offline: false,
        volume_percent: 50,
        volume_raw: 32_768,
        supports_volume: true,
        volume_steps: 64,
    };
    PlayerSnapshot {
        connected: true,
        updated_at_ms: now_ms(),
        active_device_id: own.has_device.then(|| device.id.clone()),
        devices: Vec::from_iter(own.has_device.then_some(device)),
        is_playing: own.is_playing,
        is_paused: !own.is_playing && own.song.is_some(),
        playback_speed: 1.0,
        position_ms: own.position_ms,
        position_timestamp_ms: own.at_ms,
        duration_ms: SONG_MS,
        track: own.song.map(|song| PlayerTrack {
            uri: song.uri,
            name: song.name,
            artists: Vec::new(),
            all_artists: "Someone".to_string(),
            album: None,
            cover_url: Some(COVER.to_string()),
            duration_ms: song.duration_ms,
            item_type: "track".to_string(),
            spotify_url: String::new(),
        }),
        queue_next: upcoming
            .iter()
            .map(|uri| PlayerQueueItem {
                uri: uri.clone(),
                name: "Song".to_string(),
                artist_name: "Someone".to_string(),
                album_name: None,
                cover_url: Some(COVER.to_string()),
                duration_ms: Some(SONG_MS),
                item_type: "track".to_string(),
            })
            .collect(),
        ..Default::default()
    }
}

struct Remote(Arc<Spotify>);

impl PartyPlayerAdapter for Remote {
    fn add_to_queue(
        &self,
        track_uri: String,
        _device_id: Option<String>,
    ) -> BoxFuture<'_, Result<(String, PlayerSnapshot), PlayerError>> {
        Box::pin(async move {
            tokio::time::sleep(Duration::from_millis(100)).await;
            let mut sim = self.0.sim.lock().unwrap();
            sim.add_to_queue(track_uri.clone(), now_ms());
            Ok((track_uri, PlayerSnapshot::default()))
        })
    }

    fn search_tracks(
        &self,
        query: String,
        _limit: usize,
    ) -> BoxFuture<'_, Result<Vec<SearchTrackItem>, PlayerError>> {
        Box::pin(async move { Ok(vec![song(&uri(7), &query)]) })
    }

    fn lookup_track(
        &self,
        track_uri: String,
    ) -> BoxFuture<'_, Result<Option<SearchTrackItem>, PlayerError>> {
        let n = track_uri
            .trim_start_matches("spotify:track:")
            .parse::<usize>();
        let name = format!("Song {}", n.unwrap_or(0));
        Box::pin(async move { Ok(Some(song(&track_uri, &name))) })
    }

    fn player_snapshot(&self) -> BoxFuture<'_, PlayerSnapshot> {
        Box::pin(async move { self.0.hub.snapshot().await })
    }

    fn command(&self, command: PlayerCommand) -> BoxFuture<'_, Result<(), PlayerError>> {
        let command = match command {
            PlayerCommand::Play(uri) => Command::Play {
                uri,
                position_ms: 0,
            },
            PlayerCommand::Pause => Command::Pause,
            PlayerCommand::Resume => Command::Resume,
            PlayerCommand::Seek(position_ms) => Command::Seek { position_ms },
            PlayerCommand::Next => {
                self.0.sim.lock().unwrap().skip(now_ms());
                return Box::pin(async { Ok(()) });
            }
            PlayerCommand::Previous => Command::Seek { position_ms: 0 },
            PlayerCommand::StopRepeatingTrack => return Box::pin(async { Ok(()) }),
        };
        Box::pin(async move { self.0.send(command) })
    }
}

type Done<'a> = BoxFuture<'a, Result<String, ListenAlongError>>;

impl Remote {
    fn ask(&self, command: Command) -> Done<'_> {
        let sent = self.0.send(command).map(|()| "laptop".to_string());
        Box::pin(async move { sent.map_err(player_error_to_listen_along_error) })
    }
}

impl ListenAlongPlayerAdapter for Remote {
    fn play(&self, command: ListenAlongPlayCommand) -> Done<'_> {
        self.ask(Command::Play {
            uri: command.track_uri,
            position_ms: command.position_ms,
        })
    }

    fn pause(&self, _device_id: Option<&str>) -> Done<'_> {
        self.ask(Command::Pause)
    }

    fn resume(&self, _device_id: Option<&str>) -> Done<'_> {
        self.ask(Command::Resume)
    }

    fn seek(&self, position_ms: i64, _device_id: Option<&str>) -> Done<'_> {
        self.ask(Command::Seek { position_ms })
    }

    fn current_observation(
        &self,
        _now_ms: i64,
    ) -> BoxFuture<'_, crate::listen_along::OwnPlayerObservation> {
        unimplemented!("only Listen along asks for this")
    }
}

// --- A bside -------------------------------------------------------------------------------------

struct Bside {
    spotify: Arc<Spotify>,
    router: Router,
    party: Arc<PartyManager>,
    _shutdown: watch::Sender<bool>,
    _db: TempFile,
}

impl Bside {
    fn start(relay_url: &str, seed: u64) -> Self {
        let db_path = make_temp_db_path("jam");
        let spotify = Spotify::start(seed);
        let hub = Arc::clone(&spotify.hub);
        let remote = Arc::new(Remote(Arc::clone(&spotify)));
        let party = Arc::new(PartyManager::new(
            Arc::clone(&remote) as Arc<dyn PartyPlayerAdapter>,
            PartyNetworkInfo::default(),
        ));
        let jam = JamManager::new(Arc::clone(&party), remote);
        let (shutdown, until) = watch::channel(false);
        let router = build_router_with_options(
            db_path.clone(),
            db_path.with_extension("cache"),
            Arc::new(LiveHub::new(15, true)),
            Arc::clone(&hub),
            Arc::new(ListenAlongManager::new(Arc::new(HubPlayerAdapter::new(
                hub,
            )))),
            RouterOptions {
                party: Some(Arc::clone(&party)),
                jam: Some(Arc::new(jam)),
                embeds: Some(Arc::new(EmbedHub::new(EmbedSettings {
                    relay_url: Some(relay_url.to_string()),
                    ..Default::default()
                }))),
                relay_until: Some(until),
                ..Default::default()
            },
        );
        Self {
            spotify,
            router,
            party,
            _shutdown: shutdown,
            _db: TempFile(db_path),
        }
    }

    async fn call(&self, method: Method, path: &str, body: Value) -> (StatusCode, Value) {
        let request = Request::builder()
            .method(method)
            .uri(path)
            .header(header::HOST, "127.0.0.1:18990")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string()))
            .unwrap();
        let response = self.router.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let body = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
        (status, serde_json::from_slice(&body).unwrap())
    }

    async fn post(&self, path: &str, body: Value) -> Value {
        let (status, answer) = self.call(Method::POST, path, body).await;
        assert_eq!(status, StatusCode::OK, "{path}: {answer}");
        answer
    }

    async fn refuses(&self, path: &str, body: Value) -> String {
        let (status, answer) = self.call(Method::POST, path, body).await;
        assert!(!status.is_success(), "{path}: {answer}");
        answer["code"].as_str().unwrap().to_string()
    }

    async fn jam(&self) -> Value {
        self.call(Method::GET, "/api/jam", Value::Null).await.1
    }

    async fn sees(&self, what: &str, wanted: impl Fn(&Value) -> bool) -> Value {
        eventually(what, async || {
            Some(self.jam().await).filter(|jam| wanted(jam))
        })
        .await
    }

    async fn start_jam(&self) -> String {
        self.post("/api/jam/start", json!({})).await;
        let jam = self.sees("the Jam is online", |jam| jam["connection"] == "online");
        jam.await["link"].as_str().unwrap().to_string()
    }

    async fn join(&self, link: &str, name: &str) {
        let body = json!({ "link": link, "name": name });
        let jam = self.post("/api/jam/join", body).await;
        assert_eq!(jam["role"], "member");
    }

    async fn is_in_sync(&self) {
        self.sees("in sync", |jam| jam["sync"] == "in_sync").await;
    }
}

/// Waits until two people hear the same place of the same song, and go on doing so.
#[track_caller]
fn together<'a>(a: &'a Bside, b: &'a Bside) -> impl Future<Output = ()> + 'a {
    let line = std::panic::Location::caller().line();
    async move {
        const LONG_ENOUGH: usize = 25;
        let mut apart = Vec::new();
        for _ in 0..500 {
            tokio::time::sleep(Duration::from_millis(40)).await;
            let distance = match (a.spotify.hears(), b.spotify.hears()) {
                (Some((song_a, at_a)), Some((song_b, at_b))) if song_a == song_b => at_a - at_b,
                _ => i64::MAX,
            };
            apart.push(distance);
            let last = apart.iter().rev().take(LONG_ENOUGH);
            if last.filter(|ms| ms.abs() <= TOGETHER_MS).count() == LONG_ENOUGH {
                return;
            }
        }
        let end = &apart[apart.len() - LONG_ENOUGH..];
        panic!("line {line}: they never hear the same for a second: {end:?}");
    }
}

fn names(jam: &Value, list: &str) -> Vec<String> {
    let names = jam[list].as_array().unwrap().iter();
    names
        .map(|item| item["name"].as_str().unwrap().to_string())
        .collect()
}

// --- Tests ---------------------------------------------------------------------------------------

/// A host and two friends who hear the same song.
async fn three_people(seed: u64) -> (TestRelay, [Bside; 3]) {
    // Nobody's clock is right, and the relay's least of all.
    let relay = TestRelay::start_with_clock(10, 437_000).await;
    let people = [0, 1, 2].map(|n| Bside::start(&relay.url, seed + n));
    let [host, friend, other] = &people;
    host.spotify.play(1);
    let link = host.start_jam().await;
    friend.join(&link, "Sam").await;
    other.join(&link, "Kim").await;
    friend.is_in_sync().await;
    other.is_in_sync().await;
    (relay, people)
}

#[tokio::test]
async fn friends_hear_the_same_and_share_the_controls() {
    let (_relay, [host, friend, other]) = three_people(1).await;
    together(&host, &friend).await;
    together(&host, &other).await;
    let jam = host.sees("everyone in sync", |jam| {
        let people = jam["people"].as_array().unwrap();
        people.len() == 3 && people.iter().all(|person| person["sync"] == "in_sync")
    });
    assert_eq!(names(&jam.await, "people"), ["Host", "Sam", "Kim"]);

    // Everyone's ordinary buttons mean the room.
    let answer = friend.post("/api/player/pause", json!({})).await;
    assert_eq!(answer["player"]["is_paused"], true, "the button jumps back");
    for bside in [&host, &friend, &other] {
        eventually("silence", async || {
            bside.spotify.hears().is_none().then_some(())
        })
        .await;
    }
    other.post("/api/player/toggle", json!({})).await;
    together(&host, &friend).await;
    friend
        .post("/api/player/seek", json!({ "position_ms": 90_000 }))
        .await;
    let is_there = async || host.spotify.hears().filter(|(_, at)| *at >= 90_000);
    eventually("the host is where the friend wanted", is_there).await;
    together(&host, &other).await;
}

#[tokio::test]
async fn friends_share_one_queue() {
    let (_relay, [host, friend, other]) = three_people(5).await;
    for (bside, n) in [(&friend, 5), (&other, 6), (&host, 7)] {
        bside
            .post("/api/jam/queue", json!({ "track_uri": uri(n) }))
            .await;
    }
    let code = friend
        .refuses("/api/jam/queue", json!({ "track_uri": uri(6) }))
        .await;
    assert_eq!(code, "duplicate_track");
    let jam = other
        .sees("three songs", |jam| names(jam, "queue").len() == 3)
        .await;
    assert_eq!(names(&jam, "queue"), ["Song 5", "Song 6", "Song 7"]);
    assert_eq!(jam["queue"][0]["added_by"], "Sam");
    assert_eq!(jam["queue"][1]["is_mine"], true);
    let id = |n: usize| jam["queue"][n]["id"].clone();
    friend
        .post(
            "/api/jam/queue/move",
            json!({ "id": id(2), "before": id(0) }),
        )
        .await;
    friend
        .post("/api/jam/queue/remove", json!({ "id": id(1) }))
        .await;
    let jam = host.sees("the new order", |jam| {
        names(jam, "queue") == ["Song 7", "Song 5"]
    });
    jam.await;

    // Nobody has to do anything when a song ends.
    let near_the_end = json!({ "position_ms": SONG_MS - 5_000 });
    host.post("/api/player/seek", near_the_end).await;
    let next = |n| move |jam: &Value| jam["track"]["uri"] == uri(n) && jam["is_playing"] == true;
    let jam = other.sees("the first song of the queue", next(7)).await;
    assert_eq!(jam["added_by"], "Host");
    together(&host, &friend).await;
    together(&host, &other).await;
    friend.post("/api/player/next", json!({})).await;
    let jam = other.sees("the second song of the queue", next(5)).await;
    assert_eq!(jam["added_by"], "Sam");
    assert!(names(&jam, "queue").is_empty());
    together(&host, &other).await;
    // From the search of the dashboard, too.
    friend
        .post("/api/player/play", json!({ "track_uri": uri(9) }))
        .await;
    other
        .sees("the song somebody wanted at once", next(9))
        .await;
    together(&friend, &other).await;
}

#[tokio::test]
async fn the_host_decides_who_stays_and_who_controls() {
    let relay = TestRelay::start(10).await;
    let host = Bside::start(&relay.url, 11);
    let friend = Bside::start(&relay.url, 12);
    host.spotify.play(1);
    let link = host.start_jam().await;
    friend.join(&link, "Sam").await;
    friend.is_in_sync().await;

    host.post("/api/jam/settings", json!({ "everyone_controls": false }))
        .await;
    friend
        .sees("no controls", |jam| jam["can_control"] == false)
        .await;
    for command in ["next", "previous", "seek"] {
        let code = friend
            .refuses(&format!("/api/player/{command}"), json!({}))
            .await;
        assert_eq!(code, "not_allowed", "{command}");
    }
    // Whoever has to take a call can still do so, without the others hearing less.
    friend.spotify.by_hand(Command::Pause);
    friend
        .sees("a break", |jam| jam["sync"] == "stepped_out")
        .await;
    assert!(host.spotify.hears().is_some());
    friend.post("/api/player/resume", json!({})).await;
    friend.is_in_sync().await;
    together(&host, &friend).await;
    let play_now = json!({ "track_uri": uri(4), "play_now": true });
    assert_eq!(
        friend.refuses("/api/jam/queue", play_now).await,
        "not_allowed"
    );
    // Everyone can still add songs, and take back their own.
    friend
        .post("/api/jam/queue", json!({ "track_uri": uri(4) }))
        .await;
    host.post("/api/jam/queue", json!({ "track_uri": uri(5) }))
        .await;
    let jam = friend
        .sees("two songs", |jam| names(jam, "queue").len() == 2)
        .await;
    let id = |n: usize| json!({ "id": jam["queue"][n]["id"] });
    assert_eq!(
        friend.refuses("/api/jam/queue/remove", id(1)).await,
        "not_allowed"
    );
    friend.post("/api/jam/queue/remove", id(0)).await;
    // Settings are the host's, whatever a member's bside asks for.
    let settings = json!({ "everyone_controls": true });
    friend.refuses("/api/jam/settings", settings).await;

    let jam = host.sees("the friend", |jam| names(jam, "people") == ["Host", "Sam"]);
    let person = json!({ "guest_id": jam.await["people"][1]["guest_id"] });
    friend
        .refuses("/api/jam/people/remove", person.clone())
        .await;
    host.post("/api/jam/people/remove", person).await;
    let jam = friend.sees("being out", |jam| jam["role"] == "none").await;
    assert_eq!(jam["ended"], "removed");
    host.sees("nobody else", |jam| names(jam, "people") == ["Host"])
        .await;
    host.post("/api/jam/leave", json!({})).await;
    let again = json!({ "link": link, "name": "Sam" });
    eventually("the link is worth nothing", async || {
        let (_, answer) = friend
            .call(Method::POST, "/api/jam/join", again.clone())
            .await;
        (answer["code"] == "room_not_found").then_some(())
    })
    .await;
    // The own buttons are the own ones again.
    let (status, _) = friend
        .call(Method::POST, "/api/player/pause", json!({}))
        .await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
}

#[tokio::test]
async fn a_jam_ends_for_everyone_and_survives_everything_else() {
    let relay = TestRelay::start(10).await;
    let host = Bside::start(&relay.url, 21);
    let friend = Bside::start(&relay.url, 22);
    host.spotify.play(1);
    let link = host.start_jam().await;
    friend.join(&link, "Sam").await;
    friend.is_in_sync().await;

    // The connection of the host is cut, and they skip meanwhile.
    relay.parties.cut_all_hosts();
    host.spotify.play(2);
    friend
        .sees("the host back", |jam| jam["track"]["uri"] == uri(2))
        .await;
    together(&host, &friend).await;

    // The relay restarts and has forgotten everything.
    relay.stop().await;
    friend
        .sees("no relay", |jam| jam["connection"] == "reconnecting")
        .await;
    together(&host, &friend).await;
    host.spotify.play(3);
    let _relay = relay.restart().await;
    friend
        .sees("the same room", |jam| jam["track"]["uri"] == uri(3))
        .await;
    together(&host, &friend).await;
    host.sees("the friend", |jam| names(jam, "people") == ["Host", "Sam"])
        .await;

    // Somebody listens to something else for a while.
    friend.spotify.play(8);
    friend
        .sees("having left", |jam| jam["sync"] == "stepped_out")
        .await;
    host.sees("that they left", |jam| {
        jam["people"][1]["sync"] == "stepped_out"
    })
    .await;
    assert_eq!(friend.spotify.hears().unwrap().0, uri(8));
    friend.post("/api/jam/rejoin", json!({})).await;
    together(&host, &friend).await;

    host.post("/api/jam/leave", json!({})).await;
    let jam = friend.sees("the end", |jam| jam["role"] == "none").await;
    assert_eq!(jam["ended"], "over");
    assert_eq!(jam["link"], Value::Null);
}

#[tokio::test]
async fn songs_that_are_missing_somewhere_do_not_stop_the_room() {
    let relay = TestRelay::start(10).await;
    let host = Bside::start(&relay.url, 31);
    let friend = Bside::start(&relay.url, 32);
    let missing = |n| {
        friend
            .spotify
            .sim
            .lock()
            .unwrap()
            .releases
            .insert(uri(n), None)
    };
    missing(1);
    host.spotify.play(1);
    let link = host.start_jam().await;
    friend.join(&link, "Sam").await;
    friend
        .sees("that the song is missing", |jam| {
            jam["sync"] == "unavailable"
        })
        .await;
    host.sees("why it is quiet there", |jam| {
        jam["people"][1]["sync"] == "unavailable"
    })
    .await;
    host.spotify.play(2);
    friend.is_in_sync().await;
    together(&host, &friend).await;

    // Spotify is closed and opened again.
    friend.spotify.sim.lock().unwrap().is_open = false;
    friend.spotify.hub.publish(PlayerSnapshot::default()).await;
    friend
        .sees("no Spotify", |jam| jam["sync"] == "no_device")
        .await;
    friend.spotify.sim.lock().unwrap().is_open = true;
    friend.spotify.by_hand(Command::Pause);
    friend.is_in_sync().await;
    together(&host, &friend).await;
}

#[tokio::test]
async fn browsers_can_add_songs_to_a_jam_and_nothing_else() {
    let relay = TestRelay::start(10).await;
    let host = Bside::start(&relay.url, 41);
    host.spotify.play(1);
    let link = host.start_jam().await;
    let guest = TestGuest::join(&link, "203.0.113.9", "Phone").await;
    let mut events = guest.watch().await;
    let room = events.next("party_room", |_| true).await;
    assert_eq!(room["jam"]["people"][0]["name"], "Host");
    let (status, body) = guest.post("queue", json!({ "track_uri": uri(5) })).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let jam = host
        .sees("the song", |jam| names(jam, "queue") == ["Song 5"])
        .await;
    assert_eq!(jam["queue"][0]["added_by"], "Phone");
    assert_eq!(jam["people"][1]["sync"], Value::Null, "they do not hear it");

    let song = jam["queue"][0]["id"].clone();
    for act in [
        json!({ "do": "control", "what": "pause" }),
        json!({ "do": "control", "what": "next" }),
        json!({ "do": "move", "id": song }),
    ] {
        let (status, body) = guest.post("act", act.clone()).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{act}: {body}");
    }
    let play_now = json!({ "track_uri": uri(6), "play_now": true });
    let (status, _) = guest.post("queue", play_now).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    // Their own song they can take back.
    let (status, body) = guest
        .post("act", json!({ "do": "remove", "id": song }))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    host.sees("no songs", |jam| names(jam, "queue").is_empty())
        .await;

    // Somebody who never joined can do nothing at all.
    let stranger = TestGuest::new(&link, "203.0.113.10");
    let act = json!({ "do": "control", "what": "pause" });
    let (status, _) = stranger.post("act", act).await;
    assert!(status.is_client_error(), "{status}");
    assert!(host.spotify.hears().is_some());
}

#[tokio::test]
async fn parties_and_jams_do_not_mix() {
    let relay = TestRelay::start(10).await;
    let host = TestHost::new(&relay.url);
    let friend = Bside::start(&relay.url, 52);
    let link = host.start_online().await;
    // Nothing in our Spotify changes because of a link to a party.
    let body = json!({ "link": link, "name": "Sam" });
    assert_eq!(friend.refuses("/api/jam/join", body).await, "invalid_input");
    assert_eq!(friend.jam().await["role"], "none");

    friend.start_jam().await;
    let code = friend.refuses("/api/party/start", json!({})).await;
    assert_eq!(code, "busy");
    let own = json!({ "link": link });
    assert_eq!(friend.refuses("/api/jam/join", own).await, "busy");
    friend.post("/api/jam/leave", json!({})).await;
    friend.post("/api/party/start", json!({})).await;
    assert_eq!(friend.refuses("/api/jam/start", json!({})).await, "busy");
    // Leaving a Jam that is not there does not end the party.
    friend.post("/api/jam/leave", json!({})).await;
    assert!(friend.party.host_state().await.active);
}

#[tokio::test]
async fn other_websites_cannot_make_bside_join() {
    let relay = TestRelay::start(10).await;
    let host = Bside::start(&relay.url, 61);
    let friend = Bside::start(&relay.url, 62);
    let link = host.start_jam().await;
    let body = json!({ "link": link }).to_string();
    let request = Request::post("/api/jam/join")
        .header(header::HOST, "127.0.0.1:18990")
        .header(header::ORIGIN, "https://evil.example")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body))
        .unwrap();
    let response = friend.router.clone().oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
    assert_eq!(friend.jam().await["role"], "none");
}

#[tokio::test]
async fn a_relay_from_before_jams_is_no_use() {
    // It opens a room for whoever asks, and says nothing about Jams.
    let open = async |upgrade: axum::extract::ws::WebSocketUpgrade| {
        upgrade.on_upgrade(async |mut socket| {
            let welcome = r#"{"type":"welcome","code":"ABCD2345","key":"secret"}"#;
            let _ = socket.send(axum::extract::ws::Message::text(welcome)).await;
            while let Some(Ok(_)) = socket.recv().await {}
        })
    };
    let app = axum::Router::new().route("/api/v1/party/host", axum::routing::get(open));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let relay = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let host = Bside::start(&url, 71);
    host.post("/api/jam/start", json!({})).await;
    let jam = host
        .sees("what is wrong", |jam| jam["connection"] == "unavailable")
        .await;
    let message = jam["message"].as_str().unwrap();
    assert!(message.contains("newer bside"), "{message}");
    assert_eq!(jam["link"], Value::Null, "nobody could join there");
    host.post("/api/jam/leave", json!({})).await;

    // Parties work there as before.
    host.post("/api/party/start", json!({})).await;
    eventually("the party is on", async || {
        let relay = host.party.host_state().await.relay;
        (relay.state == PartyRelayState::Online).then_some(())
    })
    .await;
    relay.abort();
}
