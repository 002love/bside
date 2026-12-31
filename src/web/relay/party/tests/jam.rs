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
use crate::spotify::{PlayerContext, PlayerDevice, RepeatMode, ShuffleMode, TrackSource};
use crate::web::live::AccountProfile;
use crate::web::player_hub::player_error_to_listen_along_error;

/// Farther apart than this, two people in one room would hear an echo.
const TOGETHER_MS: i64 = 350;
const SONG_MS: i64 = 200_000;

fn uri(n: usize) -> String {
    format!("spotify:track:{n:022}")
}

fn number(uri: &str) -> usize {
    let n = uri.trim_start_matches("spotify:track:").parse();
    n.unwrap_or(0)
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
                let told: Vec<_> = {
                    let mut sim = spotify.sim.lock().unwrap();
                    let told = sim.step(now_ms());
                    told.into_iter().map(|own| snapshot(own, &sim)).collect()
                };
                for snapshot in told {
                    spotify.hub.publish(snapshot).await;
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

    fn queue_by_hand(&self, n: usize) {
        self.sim.lock().unwrap().add_to_queue(uri(n), now_ms());
    }

    fn take_from_queue_by_hand(&self, n: usize) {
        self.sim.lock().unwrap().take_from_queue(&uri(n), now_ms());
    }

    fn skip_by_hand(&self) {
        self.sim.lock().unwrap().skip(now_ms());
    }

    /// What the playlist goes on with.
    fn plans(&self, songs: &[usize]) {
        let mut sim = self.sim.lock().unwrap();
        sim.upcoming = songs.iter().map(|n| uri(*n)).collect();
        sim.queue_ids = songs.iter().map(|_| None).collect();
        sim.queued = 0;
        sim.context = Some(PlayerContext {
            uri: "spotify:playlist:hostplan".to_string(),
            name: Some("Host Playlist".to_string()),
            context_type: "playlist".to_string(),
            image_url: None,
        });
        sim.tell(now_ms());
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

fn snapshot(own: Own, sim: &SimSpotify) -> PlayerSnapshot {
    let device = PlayerDevice {
        id: "laptop".to_string(),
        name: "Laptop".to_string(),
        device_type: "computer".to_string(),
        is_active: true,
        is_private_session: false,
        is_social_connect: false,
        is_restricted: false,
        is_offline: false,
        volume_percent: 50,
        volume_raw: 32_768,
        supports_volume: true,
        volume_steps: 64,
        is_soloist: false,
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
        source: match own.came_by_itself {
            true => TrackSource::Autoplay,
            false => TrackSource::Context,
        },
        shuffle: sim.shuffle.is_on(),
        smart_shuffle: sim.shuffle == ShuffleMode::Smart,
        repeat_mode: sim.repeat_mode,
        context: sim.context.clone(),
        queued: sim.queued,
        queue_next: sim
            .upcoming
            .iter()
            .enumerate()
            .map(|(index, uri)| {
                let qid = sim.queue_ids.get(index).cloned().flatten();
                let is_queued = if sim.queue_ids.len() == sim.upcoming.len() {
                    qid.is_some()
                } else {
                    index < sim.queued
                };
                PlayerQueueItem {
                    is_queued,
                    queue_id: qid,
                    context_uid: (!is_queued).then(|| format!("ctx_{index}")),
                    uri: uri.clone(),
                    name: format!("Song {}", number(uri)),
                    artist_name: "Someone".to_string(),
                    album_name: Some("Test Album".to_string()),
                    album_uri: Some("spotify:album:testalbum".to_string()),
                    cover_url: Some(COVER.to_string()),
                    duration_ms: Some(SONG_MS),
                    item_type: "track".to_string(),
                    ..Default::default()
                }
            })
            .collect(),
        ..Default::default()
    }
}

struct Remote(Arc<Spotify>);

fn context_tracks_for(uri_str: &str) -> Vec<String> {
    match uri_str {
        "spotify:album:4aawyAB9vmqN3uQ7FjRGTy" => vec![uri(12), uri(13), uri(14)],
        "spotify:playlist:guestmix" => vec![uri(16), uri(17), uri(18)],
        _ => vec![uri(11), uri(12)],
    }
}

impl PartyPlayerAdapter for Remote {
    fn add_to_queue(
        &self,
        track_uri: String,
        _device_id: Option<String>,
    ) -> BoxFuture<'_, Result<(String, PlayerSnapshot), PlayerError>> {
        Box::pin(async move {
            tokio::time::sleep(Duration::from_millis(50)).await;
            let mut sim = self.0.sim.lock().unwrap();
            sim.add_to_queue(track_uri.clone(), now_ms());
            Ok((track_uri, PlayerSnapshot::default()))
        })
    }

    fn queue_all(&self, ctx_uri: String) -> BoxFuture<'_, Result<(Vec<String>, usize), PlayerError>> {
        Box::pin(async move {
            let tracks = context_tracks_for(&ctx_uri);
            let total = tracks.len();
            let mut sim = self.0.sim.lock().unwrap();
            for track in &tracks {
                sim.add_to_queue(track.clone(), now_ms());
            }
            Ok((tracks, total))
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
        let name = format!("Song {}", number(&track_uri));
        Box::pin(async move { Ok(Some(song(&track_uri, &name))) })
    }

    fn player_snapshot(&self) -> BoxFuture<'_, PlayerSnapshot> {
        Box::pin(async move { self.0.hub.snapshot().await })
    }

    fn command(&self, command: PlayerCommand) -> BoxFuture<'_, Result<(), PlayerError>> {
        match command {
            PlayerCommand::Play(uri) => Box::pin(async move {
                self.0.send(Command::Play {
                    uri,
                    position_ms: 0,
                })
            }),
            PlayerCommand::PlayNow(uri) => {
                self.0.sim.lock().unwrap().play_now(uri, now_ms());
                Box::pin(async { Ok(()) })
            }
            PlayerCommand::PlayContext {
                context_uri,
                skip_to_uri,
                skip_to_index,
                position_ms,
            } => {
                let tracks = context_tracks_for(&context_uri);
                let ctx = PlayerContext {
                    uri: context_uri.clone(),
                    name: Some("Guest Mix".to_string()),
                    context_type: if context_uri.starts_with("spotify:album:") {
                        "album".to_string()
                    } else {
                        "playlist".to_string()
                    },
                    image_url: None,
                };
                self.0.sim.lock().unwrap().play_context(
                    ctx,
                    tracks,
                    skip_to_uri.as_deref(),
                    skip_to_index,
                    position_ms,
                    now_ms(),
                );
                Box::pin(async { Ok(()) })
            }
            PlayerCommand::PlayQueueItem(target) => {
                let ok = self.0.sim.lock().unwrap().play_queue_item(&target, now_ms());
                Box::pin(async move {
                    match ok {
                        true => Ok(()),
                        false => Err(PlayerError::command_failed("Queue item not found")),
                    }
                })
            }
            PlayerCommand::Pause => Box::pin(async move { self.0.send(Command::Pause) }),
            PlayerCommand::Resume => Box::pin(async move { self.0.send(Command::Resume) }),
            PlayerCommand::Seek(position_ms) => {
                Box::pin(async move { self.0.send(Command::Seek { position_ms }) })
            }
            PlayerCommand::Next => {
                self.0.sim.lock().unwrap().skip(now_ms());
                Box::pin(async { Ok(()) })
            }
            PlayerCommand::Previous => {
                Box::pin(async move { self.0.send(Command::Seek { position_ms: 0 }) })
            }
            PlayerCommand::StopRepeatingTrack => {
                self.0.sim.lock().unwrap().set_repeat(RepeatMode::Off, now_ms());
                Box::pin(async { Ok(()) })
            }
            PlayerCommand::Shuffle { enabled, smart } => {
                self.0
                    .sim
                    .lock()
                    .unwrap()
                    .set_shuffle(ShuffleMode::new(enabled, smart), now_ms());
                Box::pin(async { Ok(()) })
            }
            PlayerCommand::Repeat(mode) => {
                self.0.sim.lock().unwrap().set_repeat(mode, now_ms());
                Box::pin(async { Ok(()) })
            }
            PlayerCommand::RemoveFromQueue {
                queue_id,
                track_uri,
            } => {
                self.0
                    .sim
                    .lock()
                    .unwrap()
                    .remove_from_queue(&queue_id, &track_uri, now_ms());
                Box::pin(async { Ok(()) })
            }
            PlayerCommand::MoveQueueItem(mv) => {
                self.0.sim.lock().unwrap().move_queue_item(&mv, now_ms());
                Box::pin(async { Ok(()) })
            }
            PlayerCommand::MoveInQueue {
                queue_id,
                track_uri,
                before,
            } => {
                let mut sim = self.0.sim.lock().unwrap();
                let from = sim
                    .queue_ids
                    .iter()
                    .position(|q| q.as_deref() == Some(queue_id.as_str()))
                    .unwrap_or(0);
                let to = match &before {
                    Some((bid, _)) => sim
                        .queue_ids
                        .iter()
                        .position(|q| q.as_deref() == Some(bid.as_str()))
                        .unwrap_or(sim.queued),
                    None => sim.queued,
                };
                let mv = crate::spotify::QueueMove {
                    queue_id: Some(queue_id),
                    track_uri,
                    from_index: from,
                    before_queue_id: before.as_ref().map(|(id, _)| id.clone()),
                    before_track_uri: before.map(|(_, u)| u),
                    to_index: to,
                };
                sim.move_queue_item(&mv, now_ms());
                Box::pin(async { Ok(()) })
            }
            PlayerCommand::ClearQueue => {
                self.0.sim.lock().unwrap().clear_queue(now_ms());
                Box::pin(async { Ok(()) })
            }
        }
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
    live: Arc<LiveHub>,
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
        let live = Arc::new(LiveHub::new(15, true));
        let router = build_router_with_options(
            db_path.clone(),
            db_path.with_extension("cache"),
            Arc::clone(&live),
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
            live,
            router,
            party,
            _shutdown: shutdown,
            _db: TempFile(db_path),
        }
    }

    async fn has_picture(&self, url: &str) {
        let profile = AccountProfile {
            user_uri: "spotify:user:me".to_string(),
            username: "me".to_string(),
            display_name: "Me".to_string(),
            image_url: Some(url.to_string()),
        };
        self.live.set_account_profile(Some(profile)).await;
    }

    async fn look(&self, link: &str) -> Value {
        self.post("/api/jam/look", json!({ "link": link })).await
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

/// A host and one friend who hear the same song.
async fn two_people(seed: u64) -> (TestRelay, [Bside; 2]) {
    let relay = TestRelay::start(10).await;
    let people = [0, 1].map(|n| Bside::start(&relay.url, seed + n));
    let [host, friend] = &people;
    host.spotify.play(1);
    let link = host.start_jam().await;
    friend.join(&link, "Sam").await;
    friend.is_in_sync().await;
    together(host, friend).await;
    (relay, people)
}

/// The Spotify of a test only listens to a Jam. For everything else there is none.
const OWN_SPOTIFY: StatusCode = StatusCode::SERVICE_UNAVAILABLE;

#[tokio::test]
async fn the_spotify_app_of_a_friend_moves_everyone() {
    let (_relay, [host, friend]) = two_people(81).await;
    host.spotify.plans(&[2, 3]);
    let position_ms = 120_000;
    friend.spotify.by_hand(Command::Seek { position_ms });
    let is_there = async || host.spotify.hears().filter(|(_, at)| *at >= 120_000);
    eventually("the host is where the friend wanted", is_there).await;
    together(&host, &friend).await;

    friend.spotify.skip_by_hand();
    let next = |jam: &Value| jam["track"]["uri"] == uri(2);
    host.sees("the next song", next).await;
    together(&host, &friend).await;

    host.spotify.by_hand(Command::Pause);
    let is_silent = async || friend.spotify.hears().is_none().then_some(());
    eventually("silence", is_silent).await;
    // Until their bside knows.
    tokio::time::sleep(Duration::from_millis(600)).await;
    friend.spotify.by_hand(Command::Resume);
    let goes_on = |jam: &Value| jam["is_playing"] == true;
    host.sees("music again", goes_on).await;
    together(&host, &friend).await;
}

#[tokio::test]
async fn a_song_queued_in_any_spotify_app_is_in_everyones_queue() {
    let (_relay, [host, friend]) = two_people(91).await;
    host.spotify.plans(&[15]);
    friend.spotify.queue_by_hand(6);
    let jam = host.sees("the song of the friend and context", |jam| {
        names(jam, "queue") == ["Song 6", "Song 15"]
    });
    let jam = jam.await;
    assert_eq!(jam["queue"][0]["added_by"], "Sam");
    assert_eq!(jam["queue"][0]["is_queued"], true);
    assert_eq!(jam["queue"][1]["is_queued"], false);
    assert_eq!(jam["queue"][1]["added_by"], Value::Null);
    host.spotify.queue_by_hand(7);
    host.spotify.queue_by_hand(8);
    let all = ["Song 6", "Song 7", "Song 8", "Song 15"];
    let jam = friend.sees("the songs of the host", |jam| names(jam, "queue") == all);
    let jam = jam.await;
    assert_eq!(jam["queue"][1]["added_by"], "Host");
    let id = |n: usize| jam["queue"][n]["id"].clone();
    let to_the_front = json!({ "id": id(2), "before": id(0) });
    friend.post("/api/jam/queue/move", to_the_front).await;
    let gone = json!({ "id": id(1) });
    friend.post("/api/jam/queue/remove", gone).await;

    // The playlist of the host goes on after them, and nobody hears what was removed.
    let mut heard = Vec::new();
    for n in [8, 6, 15] {
        let near_the_end = json!({ "position_ms": SONG_MS - 4_000 });
        friend.post("/api/player/seek", near_the_end).await;
        let jam = friend
            .sees("another song", |jam| {
                let is_new = !heard.contains(&jam["track"]["uri"]);
                is_new && jam["track"]["uri"] != uri(1) && jam["is_playing"] == true
            })
            .await;
        assert_eq!(jam["track"]["uri"], uri(n), "after {heard:?}");
        heard.push(jam["track"]["uri"].clone());
        together(&host, &friend).await;
    }
}

#[tokio::test]
async fn what_the_host_takes_out_of_the_spotify_app_is_gone_for_everyone() {
    let (_relay, [host, friend]) = two_people(131).await;
    host.spotify.queue_by_hand(7);
    host.spotify.queue_by_hand(8);
    let both = |jam: &Value| names(jam, "queue") == ["Song 7", "Song 8"];
    friend.sees("the songs of the host", both).await;
    host.spotify.take_from_queue_by_hand(7);
    let one = |jam: &Value| names(jam, "queue") == ["Song 8"];
    friend.sees("one song less", one).await;
}

#[tokio::test]
async fn a_song_queued_while_the_host_is_away_arrives_later() {
    let (relay, [host, friend]) = two_people(141).await;
    relay.parties.cut_all_hosts();
    let is_away = |jam: &Value| jam["connection"] == "host_away";
    friend.sees("nobody", is_away).await;
    friend.spotify.queue_by_hand(6);
    let song = |jam: &Value| names(jam, "queue") == ["Song 6"];
    host.sees("the song", song).await;
}

#[tokio::test]
async fn whoever_left_has_buttons_of_their_own() {
    let (_relay, [host, friend]) = two_people(101).await;
    host.post("/api/jam/settings", json!({ "everyone_controls": false }))
        .await;
    friend
        .sees("no controls", |jam| jam["can_control"] == false)
        .await;
    friend.spotify.play(8);
    let left = |jam: &Value| jam["sync"] == "stepped_out";
    friend.sees("having left", left).await;
    for (command, body) in [
        ("toggle", json!({})),
        ("pause", json!({})),
        ("next", json!({})),
        ("seek", json!({ "position_ms": 5_000 })),
        ("play", json!({ "track_uri": uri(9) })),
        ("queue", json!({ "track_uri": uri(9) })),
        ("shuffle", json!({ "enabled": true })),
    ] {
        let path = format!("/api/player/{command}");
        let (status, answer) = friend.call(Method::POST, &path, body).await;
        assert_eq!(status, OWN_SPOTIFY, "{command}: {answer}");
    }
    friend.spotify.queue_by_hand(10);
    tokio::time::sleep(Duration::from_millis(1_500)).await;
    let jam = friend.jam().await;
    assert!(left(&jam), "{jam}");
    assert_eq!(names(&jam, "queue"), [""; 0]);
    assert_eq!(host.spotify.hears().unwrap().0, uri(1));
    assert_eq!(jam["on_a_break"], false);
    friend.post("/api/jam/rejoin", json!({})).await;
    together(&host, &friend).await;
}

#[tokio::test]
async fn a_break_is_not_the_end_of_the_jam() {
    let (_relay, [host, friend]) = two_people(151).await;
    host.spotify.plans(&[2, 3, 4]);
    let on_a_break = |jam: &Value| jam["on_a_break"] == true;
    // Whatever somebody does after a break, they hear it with the others.
    for (command, body, expected) in [
        ("toggle", json!({}), 1),
        ("next", json!({}), 2),
        ("play", json!({ "track_uri": uri(9) }), 9),
    ] {
        friend.spotify.by_hand(Command::Pause);
        friend.sees("a break", on_a_break).await;
        assert!(host.spotify.hears().is_some(), "{command}");
        friend.post(&format!("/api/player/{command}"), body).await;
        let song = |jam: &Value| jam["track"]["uri"] == uri(expected);
        friend.sees("the song", song).await;
        together(&host, &friend).await;
    }
    // The queue is everyone's, with or without a break.
    friend.spotify.by_hand(Command::Pause);
    friend.sees("a break", on_a_break).await;
    let song = json!({ "track_uri": uri(10) });
    friend.post("/api/player/queue", song).await;
    friend.spotify.queue_by_hand(11);
    let both = |jam: &Value| {
        let queued: Vec<_> = jam["queue"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|item| item["is_queued"] == true)
            .map(|item| item["name"].as_str().unwrap())
            .collect();
        queued == ["Song 10", "Song 11"]
    };
    host.sees("both songs", both).await;
    assert!(on_a_break(&friend.jam().await));
    // Whole albums can be queued by anyone with controls, even while on a break.
    let album = json!({ "uri": "spotify:album:4aawyAB9vmqN3uQ7FjRGTy" });
    let queued = friend.post("/api/player/queue/all", album).await;
    assert_eq!(queued["added"], 3);
    assert_eq!(queued["total"], 3);
    host.sees("album queued", |jam| {
        names(jam, "queue").contains(&"Song 12".to_string())
            && names(jam, "queue").contains(&"Song 14".to_string())
    })
    .await;
}

#[tokio::test]
async fn guests_with_control_can_play_contexts_toggle_modes_and_manage_full_queue() {
    let (_relay, [host, friend]) = two_people(171).await;
    // Play a playlist context starting at Song 17.
    friend
        .post(
            "/api/player/play",
            json!({
                "context_uri": "spotify:playlist:guestmix",
                "skip_to_uri": uri(17)
            }),
        )
        .await;
    let jam = friend
        .sees("context playing", |jam| {
            jam["track"]["uri"] == uri(17)
                && jam["context"]["uri"] == "spotify:playlist:guestmix"
                && names(jam, "queue") == ["Song 18"]
        })
        .await;
    assert_eq!(jam["queue"][0]["is_queued"], false);
    assert_eq!(jam["queue"][0]["added_by"], Value::Null);
    together(&host, &friend).await;

    // Toggle shuffle and repeat.
    friend
        .post("/api/player/shuffle", json!({ "enabled": true }))
        .await;
    friend
        .post("/api/player/repeat", json!({ "mode": "context" }))
        .await;
    friend
        .sees("modes synced", |jam| {
            jam["shuffle"] == true && jam["repeat_mode"] == "context"
        })
        .await;

    // Queue an album, then jump to a specific queue item, reorder, and clear.
    let res = friend
        .post(
            "/api/player/queue/all",
            json!({ "uri": "spotify:album:4aawyAB9vmqN3uQ7FjRGTy" }),
        )
        .await;
    assert_eq!(res["added"], 3);
    assert_eq!(res["total"], 3);
    let jam = friend
        .sees("full queue", |jam| {
            names(jam, "queue") == ["Song 12", "Song 13", "Song 14", "Song 18"]
        })
        .await;
    assert_eq!(jam["queue"][0]["added_by"], "Sam");
    assert_eq!(jam["queue"][0]["is_mine"], true);
    assert_eq!(jam["queue"][3]["is_queued"], false);

    // Move Song 14 before Song 12 using full-queue move payload.
    friend
        .post(
            "/api/jam/queue/move",
            json!({
                "track_uri": uri(14),
                "queue_id": jam["queue"][2]["queue_id"],
                "from_index": 2,
                "before_track_uri": uri(12),
                "before_queue_id": jam["queue"][0]["queue_id"],
                "to_index": 0
            }),
        )
        .await;
    let jam = friend
        .sees("reordered", |jam| {
            names(jam, "queue") == ["Song 14", "Song 12", "Song 13", "Song 18"]
        })
        .await;

    // Jump directly to Song 12 (index 1) via /api/jam/queue/play.
    friend
        .post(
            "/api/jam/queue/play",
            json!({
                "index": 1,
                "uri": uri(12),
                "uid": jam["queue"][1]["queue_id"]
            }),
        )
        .await;
    friend
        .sees("jumped to Song 12", |jam| {
            jam["track"]["uri"] == uri(12)
                && jam["added_by"] == "Sam"
                && names(jam, "queue") == ["Song 13", "Song 18"]
        })
        .await;
    together(&host, &friend).await;

    // Clear manually queued items; context track Song 18 remains.
    friend.post("/api/jam/queue/clear", json!({})).await;
    friend
        .sees("only context remains", |jam| {
            names(jam, "queue") == ["Song 18"] && jam["queue"][0]["is_queued"] == false
        })
        .await;

    // Guests cannot play or queue the host's private Liked Songs.
    assert_eq!(
        friend
            .refuses(
                "/api/player/play",
                json!({ "context_uri": "spotify:collection:tracks" })
            )
            .await,
        "invalid_input"
    );
    assert_eq!(
        friend
            .refuses(
                "/api/player/queue/all",
                json!({ "uri": "spotify:collection:tracks" })
            )
            .await,
        "invalid_input"
    );

    // Turning off everyone_controls restricts all control actions cleanly.
    host.post("/api/jam/settings", json!({ "everyone_controls": false }))
        .await;
    friend
        .sees("controls off", |jam| jam["can_control"] == false)
        .await;
    for (path, body) in [
        ("/api/player/play", json!({ "context_uri": "spotify:playlist:guestmix" })),
        ("/api/player/queue/all", json!({ "uri": "spotify:album:4aawyAB9vmqN3uQ7FjRGTy" })),
        ("/api/player/shuffle", json!({ "enabled": false })),
        ("/api/player/repeat", json!({ "mode": "off" })),
        ("/api/jam/queue/play", json!({ "index": 0, "uri": uri(18) })),
        ("/api/jam/queue/clear", json!({})),
    ] {
        assert_eq!(friend.refuses(path, body).await, "not_allowed", "{path}");
    }

    // Even with duplicate URIs in Spotify's queue, a guest without controls cannot remove the
    // host's copy by queue_id, while they can still remove their own copy by queue_id.
    friend
        .post("/api/jam/queue", json!({ "track_uri": uri(4) }))
        .await;
    host.spotify.queue_by_hand(4);
    let jam = friend
        .sees("two copies of Song 4", |jam| {
            let copies: Vec<_> = jam["queue"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|item| item["uri"] == uri(4))
                .collect();
            copies.len() == 2 && copies.iter().all(|c| c["queue_id"].is_string())
        })
        .await;
    let mine = jam["queue"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["uri"] == uri(4) && item["is_mine"] == true)
        .unwrap();
    let hosts = jam["queue"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["uri"] == uri(4) && item["is_mine"] == false)
        .unwrap();
    assert_eq!(
        friend
            .refuses(
                "/api/jam/queue/remove",
                json!({ "queue_id": hosts["queue_id"], "track_uri": uri(4) })
            )
            .await,
        "not_allowed"
    );
    friend
        .post(
            "/api/jam/queue/remove",
            json!({ "queue_id": mine["queue_id"], "track_uri": uri(4) }),
        )
        .await;
    friend
        .sees("only host copy remains", |jam| {
            let copies: Vec<_> = jam["queue"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|item| item["uri"] == uri(4))
                .collect();
            copies.len() == 1 && copies[0]["added_by"] == "Host"
        })
        .await;
}

#[tokio::test]
async fn on_a_break_routes_modes_and_queue_play_to_jam_and_rejoins() {
    let (_relay, [host, friend]) = two_people(181).await;
    host.spotify.plans(&[15, 16]);
    friend
        .sees("context visible", |jam| names(jam, "queue") == ["Song 15", "Song 16"])
        .await;

    friend.spotify.by_hand(Command::Pause);
    friend
        .sees("on a break", |jam| jam["on_a_break"] == true)
        .await;

    // Shuffle and repeat while on a break still target the Jam (not local player).
    friend
        .post("/api/player/shuffle", json!({ "enabled": true }))
        .await;
    friend
        .post("/api/player/repeat", json!({ "mode": "track" }))
        .await;
    friend
        .sees("jam modes updated", |jam| {
            jam["shuffle"] == true && jam["repeat_mode"] == "track"
        })
        .await;

    // Clicking a queue item via /api/player/play while on a break jumps the Jam and rejoins.
    friend
        .post(
            "/api/player/play",
            json!({ "queue_item": { "index": 1, "uri": uri(16), "uid": "ctx_1" } }),
        )
        .await;
    friend
        .sees("jumped and rejoined", |jam| {
            jam["track"]["uri"] == uri(16) && jam["on_a_break"] == false
        })
        .await;
    together(&host, &friend).await;
}

#[test]
fn relay_wire_stays_backwards_compatible_with_older_hosts_and_actions() {
    use crate::jam::RoomNow;
    use crate::web::relay::party::wire::{GuestAction, Room};

    // Legacy remove payload with only `id` round-trips identically.
    let legacy_remove = r#"{"do":"remove","id":5}"#;
    let parsed: GuestAction = serde_json::from_str(legacy_remove).unwrap();
    assert_eq!(serde_json::to_string(&parsed).unwrap(), legacy_remove);

    // Older host Room JSON without `has_full_queue`, `context`, `shuffle`, `repeat_mode`.
    let old_room_json = json!({
        "status": "open",
        "room_name": "Old Jam",
        "max_tracks_per_guest": 30,
        "require_name": false,
        "guest_count": 1,
        "player": {
            "is_playing": true,
            "is_paused": false,
            "is_buffering": false,
            "playback_speed": 1.0,
            "position_ms": 5000,
            "position_timestamp_ms": 10000,
            "duration_ms": 200000,
            "track": {
                "uri": uri(1),
                "name": "Song 1",
                "all_artists": "Artist",
                "cover_url": null,
                "duration_ms": 200000
            },
            "queue_next": []
        },
        "requests": [
            {
                "id": 1,
                "track_uri": uri(1),
                "track_name": "Song 1",
                "artist_name": "Artist",
                "cover_url": null,
                "guest_name": "Sam",
                "queued_at_ms": 1000,
                "status": "playing"
            },
            {
                "id": 2,
                "track_uri": uri(2),
                "track_name": "Song 2",
                "artist_name": "Artist",
                "cover_url": null,
                "guest_name": "Kim",
                "queued_at_ms": 2000,
                "status": "pending"
            }
        ],
        "jam": {
            "everyone_controls": true,
            "people": [{ "id": 0, "name": "Host", "sync": "in_sync" }]
        }
    });
    let room: Room = serde_json::from_value(old_room_json).unwrap();
    let now = RoomNow::from(room);
    assert_eq!(now.playing_added_by.as_deref(), Some("Sam"));
    assert_eq!(now.queue.len(), 1);
    assert_eq!(now.queue[0].id, Some(2));
    assert!(now.queue[0].is_queued);
    assert_eq!(now.queue[0].added_by.as_deref(), Some("Kim"));
    assert!(!now.shuffle);
    assert_eq!(now.repeat_mode, RepeatMode::Off);
    assert!(now.context.is_none());
}

#[tokio::test]
async fn a_song_played_in_any_spotify_app_is_for_everyone() {
    let (_relay, [host, friend]) = two_people(161).await;
    host.spotify.plans(&[15, 16]);
    friend.spotify.play(8);
    let song = |n: usize| move |jam: &Value| jam["track"]["uri"] == uri(n);
    let jam = host.sees("the song of the friend", song(8)).await;
    assert_eq!(jam["added_by"], "Sam");
    together(&host, &friend).await;
    host.spotify.play(9);
    friend.sees("the song of the host", song(9)).await;
    together(&host, &friend).await;

    // The playlist of the host still goes on after a song that somebody picked.
    host.spotify.plans(&[15, 16]);
    friend.spotify.play(10);
    host.sees("another one", song(10)).await;
    together(&host, &friend).await;
    let near_the_end = json!({ "position_ms": SONG_MS - 4_000 });
    friend.post("/api/player/seek", near_the_end).await;
    friend.sees("the playlist", song(15)).await;
    together(&host, &friend).await;
}

#[tokio::test]
async fn the_play_button_waits_for_the_music() {
    let (_relay, [host, friend]) = two_people(111).await;
    for is_paused in [true, false, true] {
        let answer = friend.post("/api/player/toggle", json!({})).await;
        assert_eq!(answer["player"]["is_paused"], is_paused);
    }
    eventually("silence", async || {
        host.spotify.hears().is_none().then_some(())
    })
    .await;
}

#[tokio::test]
async fn pause_works_while_the_room_cannot_be_reached() {
    let (relay, [host, friend]) = two_people(121).await;
    relay.parties.cut_all_hosts();
    for command in ["pause", "toggle"] {
        let path = format!("/api/player/{command}");
        let (status, answer) = friend.call(Method::POST, &path, json!({})).await;
        assert_eq!(status, OWN_SPOTIFY, "{command}: {answer}");
    }
    relay.stop().await;
    friend
        .sees("no relay", |jam| jam["connection"] == "reconnecting")
        .await;
    let (status, answer) = friend
        .call(Method::POST, "/api/player/pause", json!({}))
        .await;
    assert_eq!(status, OWN_SPOTIFY, "{answer}");
    assert!(host.spotify.hears().is_some());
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
        .sees("three songs", |jam| {
            let q = jam["queue"].as_array().unwrap();
            q.len() == 3 && q.iter().all(|song| song["queue_id"].is_string())
        })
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
        .sees("two songs", |jam| {
            let q = jam["queue"].as_array().unwrap();
            q.len() == 2 && q.iter().all(|song| song["queue_id"].is_string())
        })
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

    // Somebody takes a break.
    friend.spotify.by_hand(Command::Pause);
    friend
        .sees("a break", |jam| jam["sync"] == "stepped_out")
        .await;
    host.sees("that they are away", |jam| {
        jam["people"][1]["sync"] == "stepped_out"
    })
    .await;
    assert!(friend.spotify.hears().is_none());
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
    // Until bside knows that something plays, the first song that is added starts right away.
    host.sees("that a song plays", |jam| {
        jam["track"]["uri"] == uri(1) && jam["is_playing"] == true
    })
    .await;
    let guest = TestGuest::join(&link, "203.0.113.9", "Phone").await;
    let mut events = guest.watch().await;
    let room = events.next("party_room", |_| true).await;
    assert_eq!(room["jam"]["people"][0]["name"], "Host");
    let (status, body) = guest.post("queue", json!({ "track_uri": uri(5) })).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let jam = host
        .sees("the song", |jam| {
            names(jam, "queue") == ["Song 5"] && jam["queue"][0]["queue_id"].is_string()
        })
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
    for path in ["/api/jam/join", "/api/jam/look"] {
        let body = json!({ "link": link }).to_string();
        let request = Request::post(path)
            .header(header::HOST, "127.0.0.1:18990")
            .header(header::ORIGIN, "https://evil.example")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body))
            .unwrap();
        let response = friend.router.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN, "{path}");
    }
    assert_eq!(friend.jam().await["role"], "none");
}

fn faces(jam: &Value) -> Vec<Option<&str>> {
    let people = jam["people"].as_array().unwrap().iter();
    people.map(|person| person["image_url"].as_str()).collect()
}

const MAYA: &str = "https://i.scdn.co/image/ab6775700000ee85aaaaaaaaaaaaaaaaaaaaaaaa";
const SAM: &str = "https://i.scdn.co/image/ab6775700000ee85bbbbbbbbbbbbbbbbbbbbbbbb";
/// Whoever owns this would learn who looks at the Jam.
const FOREIGN: &str = "https://evil.example/pixel.png";

#[tokio::test]
async fn people_have_their_pictures_from_spotify() {
    let relay = TestRelay::start(10).await;
    let [host, friend, other] = [0, 1, 2].map(|n| Bside::start(&relay.url, 71 + n));
    host.has_picture(MAYA).await;
    friend.has_picture(SAM).await;
    other.has_picture(FOREIGN).await;
    host.spotify.play(1);
    let link = host.start_jam().await;
    assert_eq!(faces(&host.jam().await), [Some(MAYA)]);
    friend.join(&link, "Sam").await;
    host.sees("Sam", |jam| faces(jam) == [Some(MAYA), Some(SAM)])
        .await;
    other.join(&link, "Kim").await;
    let everyone = [Some(MAYA), Some(SAM), None];
    host.sees("everyone", |jam| faces(jam) == everyone).await;
    friend.sees("everyone", |jam| faces(jam) == everyone).await;

    // The relay restarts and knows nobody anymore.
    relay.stop().await;
    friend
        .sees("no relay", |jam| jam["connection"] == "reconnecting")
        .await;
    let _relay = relay.restart().await;
    friend
        .sees("everyone again", |jam| {
            jam["connection"] == "online" && faces(jam)[..2] == everyone[..2]
        })
        .await;
}

#[tokio::test]
async fn a_picture_can_change_and_never_comes_from_elsewhere() {
    let relay = TestRelay::start(10).await;
    let host = Bside::start(&relay.url, 75);
    let link = host.start_jam().await;
    let guest = TestGuest::new(&link, "203.0.113.9");
    let join = async |body: Value| {
        let (status, answer) = guest.post("join", body).await;
        assert_eq!(status, StatusCode::OK, "{answer}");
    };
    let shows = async |what: &str, wanted: Option<&str>| {
        host.sees(what, |jam| faces(jam) == [None, wanted]).await;
    };
    // As a bside from before there were pictures joins.
    join(json!({ "name": "Sam", "listens": true })).await;
    shows("no picture", None).await;
    join(json!({ "name": "Sam", "listens": true, "image_url": SAM })).await;
    shows("a picture", Some(SAM)).await;
    join(json!({ "name": "Sam", "listens": true, "image_url": MAYA })).await;
    shows("another picture", Some(MAYA)).await;
    join(json!({ "name": "Sam", "listens": true, "image_url": FOREIGN })).await;
    shows("no foreign picture", None).await;

    // Somebody in a browser hears nothing and is not among the faces.
    let phone = TestGuest::new(&link, "203.0.113.10");
    let (status, _) = phone
        .post("join", json!({ "name": "Phone", "image_url": SAM }))
        .await;
    assert_eq!(status, StatusCode::OK);
    let jam = host
        .sees("the phone", |jam| {
            names(jam, "people") == ["Host", "Sam", "Phone"]
        })
        .await;
    assert_eq!(faces(&jam), [None, None, None]);
}

#[tokio::test]
async fn a_look_shows_the_jam_and_joins_nobody() {
    let relay = TestRelay::start_with_clock(10, 437_000).await;
    let [host, friend, stranger] = [0, 1, 2].map(|n| Bside::start(&relay.url, 81 + n));
    host.has_picture(MAYA).await;
    host.spotify.play(1);
    let link = host.start_jam().await;
    friend.join(&link, "Sam").await;
    let look = eventually("both of them", async || {
        let look = stranger.look(&link).await;
        (look["people"].as_array().unwrap().len() == 2 && look["is_playing"] == true)
            .then_some(look)
    })
    .await;
    assert_eq!(look["status"], "open");
    assert_eq!(look["name"], host.jam().await["name"]);
    let people = json!([
        { "name": "Me", "image_url": MAYA, "is_host": true },
        { "name": "Sam", "image_url": null, "is_host": false },
    ]);
    assert_eq!(look["people"], people);
    assert_eq!(look["track"]["uri"], uri(1));
    assert_eq!(look["track"]["artist_name"], "Someone");
    assert_eq!(look["track"]["cover_url"], COVER);
    // By our own clock, although the relay's is wrong by minutes.
    let number = |field: &str| look[field].as_i64().unwrap();
    let (_, hears_ms) = host.spotify.hears().unwrap();
    let shown_ms = number("position_ms") + now_ms() - number("position_timestamp_ms");
    assert!((shown_ms - hears_ms).abs() < 1_500, "{shown_ms} {hears_ms}");

    assert_eq!(stranger.jam().await["role"], "none");
    assert_eq!(names(&host.jam().await, "people"), ["Me", "Sam"]);
    host.post("/api/jam/leave", json!({})).await;
    let over = eventually("the end", async || {
        Some(stranger.look(&link).await).filter(|look| look["status"] == "over")
    });
    assert_eq!(over.await, nothing("over"));
}

/// What a look answers that shows nothing.
fn nothing(status: &str) -> Value {
    json!({
        "status": status, "protocol": "bside", "name": "", "people": [], "track": null,
        "is_playing": false, "position_ms": 0, "position_timestamp_ms": 0,
    })
}

#[tokio::test]
async fn a_look_tells_a_party_from_a_jam() {
    let relay = TestRelay::start(10).await;
    let host = TestHost::new(&relay.url);
    let friend = Bside::start(&relay.url, 85);
    let link = host.start_online().await;
    let look = eventually("the party", async || {
        Some(friend.look(&link).await).filter(|look| look["status"] == "party")
    })
    .await;
    let name = "Host's Party Queue";
    let mut wanted = nothing("party");
    wanted["name"] = name.into();
    assert_eq!(look, wanted);
}

#[tokio::test]
async fn a_look_calls_no_server_but_the_own_relay() {
    let relay = TestRelay::start(10).await;
    let friend = Bside::start(&relay.url, 91);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let elsewhere = format!("http://{}/p/ABCD2345", listener.local_addr().unwrap());
    assert_eq!(friend.look(&elsewhere).await, nothing("unknown"));
    let called = tokio::time::timeout(Duration::from_millis(200), listener.accept()).await;
    assert!(called.is_err(), "somebody called");

    let refused = friend.refuses("/api/jam/look", json!({ "link": "https://example.com/" }));
    assert_eq!(refused.await, "invalid_input");
    let wrong = format!("{}/p/WRNGCDE2", relay.url);
    assert_eq!(friend.look(&wrong).await, nothing("over"));
}

#[tokio::test]
async fn a_look_at_an_older_or_missing_relay_knows_nothing() {
    // It knows all the other addresses, and says to this one what it says to any wrong one.
    let app = axum::Router::new()
        .route("/p/{code}/join", axum::routing::post(async || "{}"))
        .fallback(crate::web::error::api_not_found);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let friend = Bside::start(&url, 95);
    let link = format!("{url}/p/ABCD2345");
    assert_eq!(friend.look(&link).await, nothing("unknown"));
    server.abort();
    let _ = server.await;
    assert_eq!(friend.look(&link).await, nothing("unknown"));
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
