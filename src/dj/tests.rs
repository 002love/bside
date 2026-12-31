use std::collections::VecDeque;
use std::sync::Mutex as StdMutex;
use std::sync::atomic::{AtomicUsize, Ordering};

use super::answer::tests::{dj, playing};
use super::*;
use crate::spotify::{DjVoice, PlayerErrorCode};

/// Plays a prepared answer, one snapshot after the other.
struct Stage {
    now: StdMutex<PlayerSnapshot>,
    changes: broadcast::Sender<PlayerSnapshot>,
    account: StdMutex<Option<String>>,
    /// What the player shows once the DJ is started.
    greeting: Vec<PlayerSnapshot>,
    answers: StdMutex<VecDeque<Vec<PlayerSnapshot>>>,
    started: AtomicUsize,
    jumped: AtomicUsize,
    heard: StdMutex<Vec<String>>,
    blocks: StdMutex<Vec<DjBlock>>,
    saved: StdMutex<Vec<String>>,
    talks: StdMutex<Option<DjTalks>>,
    refuses_settings: bool,
    accepts_prompt_on_start: bool,
    is_silent: bool,
}

impl Stage {
    fn new(now: PlayerSnapshot, greeting: Vec<PlayerSnapshot>, answers: Vec<Vec<PlayerSnapshot>>) -> Self {
        Self {
            now: StdMutex::new(now),
            changes: broadcast::channel(32).0,
            account: StdMutex::new(Some("robin".to_string())),
            greeting,
            answers: StdMutex::new(answers.into()),
            started: AtomicUsize::new(0),
            jumped: AtomicUsize::new(0),
            heard: StdMutex::default(),
            blocks: StdMutex::default(),
            saved: StdMutex::default(),
            talks: StdMutex::default(),
            refuses_settings: false,
            accepts_prompt_on_start: false,
            is_silent: false,
        }
    }

    fn show(&self, players: Vec<PlayerSnapshot>) {
        for player in players {
            *self.now.lock().unwrap() = player.clone();
            let _ = self.changes.send(player);
        }
    }

    fn save(&self, setting: String) -> Result<(), LibraryError> {
        if self.refuses_settings {
            return Err(ServiceError::NotAllowed.into());
        }
        self.saved.lock().unwrap().push(setting);
        Ok(())
    }

    fn heard(&self) -> Vec<String> {
        self.heard.lock().unwrap().clone()
    }
}

impl DjSource for Stage {
    fn account(&self) -> BoxFuture<'_, Option<String>> {
        Box::pin(std::future::ready(self.account.lock().unwrap().clone()))
    }

    fn player(&self) -> BoxFuture<'_, PlayerSnapshot> {
        Box::pin(std::future::ready(self.now.lock().unwrap().clone()))
    }

    fn changes(&self) -> broadcast::Receiver<PlayerSnapshot> {
        self.changes.subscribe()
    }

    fn start(&self) -> BoxFuture<'_, Result<(), PlayerError>> {
        self.started.fetch_add(1, Ordering::SeqCst);
        if self.is_silent {
            let error = PlayerError::new(PlayerErrorCode::NoActiveDevice, "Spotify is not open");
            return Box::pin(std::future::ready(Err(error)));
        }
        self.show(self.greeting.clone());
        Box::pin(std::future::ready(Ok(())))
    }

    fn start_with_request<'a>(
        &'a self,
        words: &'a str,
    ) -> BoxFuture<'a, Result<Option<DjNow>, PlayerError>> {
        Box::pin(async move {
            if !self.accepts_prompt_on_start {
                return Ok(None);
            }
            self.show(self.greeting.clone());
            let before = self.now.lock().unwrap().dj.clone().unwrap_or_default();
            self.heard.lock().unwrap().push(words.to_string());
            self.show(self.answers.lock().unwrap().pop_front().unwrap_or_default());
            Ok(Some(before))
        })
    }

    fn tell(&self, words: String) -> BoxFuture<'_, Result<(), PlayerError>> {
        self.heard.lock().unwrap().push(words);
        let answer = self.answers.lock().unwrap().pop_front();
        self.show(answer.unwrap_or_default());
        Box::pin(std::future::ready(Ok(())))
    }

    fn jump(&self) -> BoxFuture<'_, Result<(), PlayerError>> {
        self.jumped.fetch_add(1, Ordering::SeqCst);
        Box::pin(std::future::ready(Ok(())))
    }

    fn blocks(&self) -> BoxFuture<'_, Vec<DjBlock>> {
        Box::pin(std::future::ready(self.blocks.lock().unwrap().clone()))
    }

    fn ideas(&self) -> BoxFuture<'_, Vec<String>> {
        Box::pin(std::future::ready(Vec::new()))
    }

    fn voices(&self) -> BoxFuture<'_, Result<Vec<DjVoices>, LibraryError>> {
        let voices = ["Casey", "Nell"].map(|name| DjVoice {
            id: format!("id-{name}"),
            name: name.to_string(),
            accent: None,
            about: None,
            sample: None,
        });
        let english = DjVoices { language: "English".to_string(), voices: voices.to_vec() };
        Box::pin(std::future::ready(Ok(vec![english])))
    }

    fn save_voice<'a>(&'a self, id: &'a str) -> BoxFuture<'a, Result<(), LibraryError>> {
        Box::pin(std::future::ready(self.save(id.to_string())))
    }

    fn talks(&self) -> BoxFuture<'_, Option<DjTalks>> {
        Box::pin(std::future::ready(*self.talks.lock().unwrap()))
    }

    fn save_talks(&self, talks: DjTalks) -> BoxFuture<'_, Result<(), LibraryError>> {
        Box::pin(std::future::ready(self.save(format!("{talks:?}"))))
    }
}

struct TempDb(PathBuf);

impl TempDb {
    fn new(label: &str) -> Self {
        let name = format!("bside-dj-test-{label}-{}.db", std::process::id());
        let path = std::env::temp_dir().join(name);
        let _ = std::fs::remove_file(&path);
        Database::open(&path).expect("open db");
        Self(path)
    }
}

impl Drop for TempDb {
    fn drop(&mut self) {
        for end in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{end}", self.0.display()));
        }
    }
}

fn hub(stage: Stage, db: &TempDb) -> (Arc<DjHub>, Arc<Stage>) {
    let stage = Arc::new(stage);
    let source: Arc<dyn DjSource> = stage.clone();
    (Arc::new(DjHub::new(source, db.0.clone())), stage)
}

/// Not the DJ.
fn an_album() -> PlayerSnapshot {
    let mut player = playing(DjNow::default(), &["album"]);
    player.dj = None;
    player
}

fn answer(mix: &str, says: &str, songs: &[&str]) -> Vec<PlayerSnapshot> {
    let now = dj(mix, Some(says), true);
    vec![
        playing(now.clone(), &["clip:0000000000000000000000"]),
        playing(now, songs),
    ]
}

/// The talk as soon as the DJ has answered.
async fn answered(hub: &DjHub, changes: &mut broadcast::Receiver<DjView>) -> DjView {
    loop {
        let view = hub.view().await.expect("view");
        if view.turns.last().is_some_and(|turn| !turn.is_waiting) {
            return view;
        }
        let _ = changes.recv().await;
    }
}

fn form(name: &str) -> MoodForm {
    MoodForm {
        id: None,
        name: name.to_string(),
        words: "Slow jazz".to_string(),
        color: "#112233".to_string(),
        label: "#445566".to_string(),
        picture: None,
    }
}

/// The DJ as the player loads it without a sound, with the last songs it had.
fn loaded(mix: &str) -> PlayerSnapshot {
    let mut now = dj(mix, Some("The last answer."), true);
    now.listens = false;
    let player = playing(now, &["clip:old", "old", "older"]);
    PlayerSnapshot { is_playing: false, is_paused: true, ..player }
}

#[tokio::test(start_paused = true)]
async fn a_mood_can_start_with_its_answer_without_a_welcome_or_second_request() {
    let db = TempDb::new("prompt-on-start");
    let mut thinking = dj("new", None, false);
    thinking.listens = false;
    let mut start = vec![playing(thinking, &["clip:0000000000000000000000"])];
    start.extend(answer("new", "Synths it is.", &["a", "b", "clip:b"]));
    for now in [an_album(), loaded("paused")] {
        let stage = Stage {
            accepts_prompt_on_start: true,
            ..Stage::new(now.clone(), vec![now, loaded("loaded")], vec![start.clone()])
        };
        let (hub, stage) = hub(stage, &db);
        let mut changes = hub.subscribe();
        hub.clear().await.unwrap();
        hub.ask(None, Some("night-drive".to_string())).await.unwrap();
        let view = answered(&hub, &mut changes).await;
        assert_eq!(stage.started.load(Ordering::SeqCst), 0);
        assert_eq!(stage.heard(), [view.moods[0].words.clone()]);
        assert_eq!(view.turns.len(), 1);
        assert_eq!(view.turns[0].says.as_deref(), Some("Synths it is."));
        assert_eq!(view.turns[0].songs.len(), 2);
    }
}

#[tokio::test(start_paused = true)]
async fn a_request_that_the_start_drops_is_told_again() {
    let db = TempDb::new("prompt-dropped");
    // The DJ goes on with its last songs, and says nothing about the request.
    let dropped = vec![playing(dj("new", None, false), &["clip:old", "old", "older"])];
    let answers = vec![dropped, answer("newer", "Synths it is.", &["a", "b", "clip:b"])];
    let stage = Stage {
        accepts_prompt_on_start: true,
        ..Stage::new(an_album(), vec![loaded("loaded")], answers)
    };
    let (hub, stage) = hub(stage, &db);
    let mut changes = hub.subscribe();
    hub.ask(None, Some("night-drive".to_string())).await.unwrap();
    let view = answered(&hub, &mut changes).await;
    let words = view.moods[0].words.clone();
    assert_eq!(stage.heard(), [words.clone(), words]);
    assert_eq!(view.turns[0].says.as_deref(), Some("Synths it is."));
    assert_eq!(view.turns[0].songs.len(), 2);
}

#[tokio::test(start_paused = true)]
async fn a_mood_starts_the_dj_and_tells_it_what_to_play() {
    let db = TempDb::new("start");
    let mut greeting = dj("one", None, false);
    greeting.listens = false;
    let greeting = vec![
        playing(greeting, &["clip:0000000000000000000000"]),
        playing(dj("one", None, false), &["clip:x", "x", "clip:x"]),
    ];
    let answers = vec![answer("two", "Synths it is.", &["a", "b", "clip:b"])];
    let (hub, stage) = hub(Stage::new(an_album(), greeting, answers), &db);
    let mut changes = hub.subscribe();

    let view = hub.ask(None, Some("night-drive".to_string())).await.expect("ask");
    let turn = &view.turns[0];
    assert!(turn.is_waiting);
    assert_eq!(turn.asked.as_deref(), Some(view.moods[0].words.as_str()));
    assert_eq!(turn.mood_id.as_deref(), Some("night-drive"));

    let view = answered(&hub, &mut changes).await;
    assert_eq!(view.turns[0].says.as_deref(), Some("Synths it is."));
    assert_eq!(view.turns[0].songs.len(), 2);
    assert_eq!(view.turns[0].problem, None);
    assert_eq!(stage.started.load(Ordering::SeqCst), 1);
    assert_eq!(stage.heard(), [view.moods[0].words.clone()]);

    // It is all there after a restart, but not for somebody else.
    let again = Stage::new(an_album(), Vec::new(), Vec::new());
    let (hub, stage) = super::tests::hub(again, &db);
    assert_eq!(hub.view().await.expect("view"), view);
    *stage.account.lock().unwrap() = Some("alex".to_string());
    assert!(hub.view().await.expect("view").turns.is_empty());
    *stage.account.lock().unwrap() = None;
    assert_eq!(hub.view().await, Err(LibraryError::NotConnected));
}

#[tokio::test(start_paused = true)]
async fn the_dj_is_not_started_again_while_it_listens() {
    let db = TempDb::new("listens");
    let on = playing(dj("one", None, false), &["x", "clip:x"]);
    let answers = vec![
        answer("two", "Rap then.", &["a", "clip:a"]),
        answer("three", "Slower.", &["b", "clip:b"]),
    ];
    let (hub, stage) = hub(Stage::new(on, Vec::new(), answers), &db);
    let mut changes = hub.subscribe();
    hub.ask(Some(" Hard rap "), None).await.expect("ask");
    answered(&hub, &mut changes).await;
    hub.ask(Some("Slower"), None).await.expect("ask");
    let view = answered(&hub, &mut changes).await;
    let said: Vec<_> = view.turns.iter().filter_map(|turn| turn.says.as_deref()).collect();
    assert_eq!(said, ["Rap then.", "Slower."]);
    assert_eq!(stage.heard(), ["Hard rap", "Slower"]);
    assert_eq!(stage.started.load(Ordering::SeqCst), 0);
}

#[tokio::test(start_paused = true)]
async fn says_why_there_is_no_answer() {
    let db = TempDb::new("problems");
    let silent = Stage {
        is_silent: true,
        ..Stage::new(an_album(), Vec::new(), Vec::new())
    };
    let (silent_hub, _) = hub(silent, &db);
    let mut changes = silent_hub.subscribe();
    silent_hub.ask(Some("Jazz"), None).await.expect("ask");
    let view = answered(&silent_hub, &mut changes).await;
    assert_eq!(view.turns[0].problem.as_deref(), Some("Spotify is not open"));

    // A player that does not pass requests on.
    let mut deaf = dj("one", None, false);
    deaf.listens = false;
    let deaf = vec![playing(deaf, &["x"])];
    let (deaf_hub, stage) = hub(Stage::new(an_album(), deaf, Vec::new()), &db);
    let mut changes = deaf_hub.subscribe();
    deaf_hub.ask(Some("Jazz"), None).await.expect("ask");
    let view = answered(&deaf_hub, &mut changes).await;
    // The try that failed is not part of the talk any more.
    assert_eq!(view.turns.len(), 1);
    assert_eq!(view.turns[0].problem.as_deref(), Some(DOES_NOT_LISTEN));
    assert!(stage.heard().is_empty());

    let on = playing(dj("one", None, false), &["x"]);
    let (quiet_hub, stage) = hub(Stage::new(on, Vec::new(), Vec::new()), &db);
    let mut changes = quiet_hub.subscribe();
    quiet_hub.ask(Some("Jazz"), None).await.expect("ask");
    let view = answered(&quiet_hub, &mut changes).await;
    assert_eq!(view.turns[0].problem.as_deref(), Some(NO_ANSWER));
    assert_eq!(stage.heard().len(), 1);
}

#[tokio::test(start_paused = true)]
async fn the_last_request_counts() {
    let db = TempDb::new("last");
    let on = playing(dj("one", None, false), &["x"]);
    let answers = vec![Vec::new(), answer("two", "Jazz it is.", &["a"])];
    let (hub, stage) = hub(Stage::new(on, Vec::new(), answers), &db);
    let mut changes = hub.subscribe();
    hub.ask(Some("Rock"), None).await.expect("ask");
    while stage.heard().is_empty() {
        tokio::task::yield_now().await;
    }
    hub.ask(Some("Jazz"), None).await.expect("ask");
    let view = answered(&hub, &mut changes).await;
    assert_eq!(view.turns.len(), 1);
    assert_eq!(view.turns[0].asked.as_deref(), Some("Jazz"));
    assert_eq!(view.turns[0].says.as_deref(), Some("Jazz it is."));
}

#[tokio::test(start_paused = true)]
async fn a_talk_is_over_after_a_night() {
    let db = TempDb::new("over");
    let answers = vec![answer("two", "Good night.", &["a"]), answer("three", "Morning.", &["b"])];
    let on = playing(dj("one", None, false), &["x"]);
    let (hub, _) = hub(Stage::new(on, Vec::new(), answers), &db);
    let mut changes = hub.subscribe();
    hub.ask(Some("Lullabies"), None).await.expect("ask");
    answered(&hub, &mut changes).await;
    hub.change(|kept| {
        kept.turns[0].asked_at_ms -= TALK_LASTS_MS;
        Ok(())
    })
    .await
    .expect("change");
    tokio::time::resume();
    tokio::time::sleep(Duration::from_millis(5)).await;
    assert!(hub.view().await.expect("view").turns.is_empty());
    hub.ask(Some("Coffee"), None).await.expect("ask");
    let view = answered(&hub, &mut changes).await;
    assert_eq!(view.turns.len(), 1);
    assert_eq!(view.turns[0].says.as_deref(), Some("Morning."));
}

#[tokio::test]
async fn a_mood_survives_reopening_a_database_from_before_dj() {
    let db = TempDb::new("before-dj");
    // Older databases have all the migration flags, but neither of these tables.
    Database::open(&db.0)
        .unwrap()
        .conn
        .execute_batch("DROP TABLE mood_pictures; DROP TABLE library_pages;")
        .unwrap();

    let (first, _) = hub(Stage::new(an_album(), Vec::new(), Vec::new()), &db);
    let (saved, _) = first.save_mood(form("Rain")).await.expect("save without a picture");
    let (reopened, _) = hub(Stage::new(an_album(), Vec::new(), Vec::new()), &db);
    assert_eq!(reopened.view().await.unwrap().moods[0], saved);
    reopened.delete_mood(&saved.id).await.unwrap();
    Database::open(&db.0).unwrap().forget_library_pages().unwrap();
}

#[tokio::test]
async fn moods_can_be_made_changed_and_deleted() {
    let db = TempDb::new("moods");
    let (hub, _) = hub(Stage::new(an_album(), Vec::new(), Vec::new()), &db);
    let picture = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    let with_picture = MoodForm {
        picture: Some(picture.to_string()),
        ..form("Rain")
    };
    let (rain, view) = hub.save_mood(with_picture).await.expect("save");
    assert_eq!(view.moods[0], rain);
    assert_eq!(view.moods.len(), 8);
    let id = rain.picture.clone().expect("picture");
    assert!(hub.picture(&id).await.is_some_and(|jpeg| jpeg.starts_with(&[0xff, 0xd8])));

    // The picture stays while other things change.
    let renamed = MoodForm {
        id: Some(rain.id.clone()),
        picture: Some(id.clone()),
        ..form("Storm")
    };
    let (storm, _) = hub.save_mood(renamed.clone()).await.expect("rename");
    assert_eq!((storm.name.as_str(), &storm.picture), ("Storm", &Some(id.clone())));
    assert!(hub.picture(&id).await.is_some());
    let borrowed = MoodForm { picture: Some(id.clone()), ..form("Other") };
    assert!(hub.save_mood(borrowed).await.is_err());

    let plain = MoodForm { picture: None, ..renamed };
    hub.save_mood(plain).await.expect("without a picture");
    assert!(hub.picture(&id).await.is_none());

    let view = hub.delete_mood(&rain.id).await.expect("delete");
    assert_eq!(view.moods, ready_made());
    assert_eq!(hub.delete_mood(&rain.id).await, Err(GONE));
    for mood in ready_made() {
        hub.delete_mood(&mood.id).await.expect("delete");
    }
    assert!(hub.view().await.expect("view").moods.is_empty());
}

#[tokio::test(start_paused = true)]
async fn unprompted_dj_monologues_are_recorded_and_cleared() {
    let db = TempDb::new("monologues");
    let (hub, stage) = hub(Stage::new(an_album(), Vec::new(), Vec::new()), &db);
    let (stop_tx, stop_rx) = watch::channel(false);
    let listener = tokio::spawn(Arc::clone(&hub).listen(stop_rx));
    tokio::task::yield_now().await;

    // Default DJ starts playing a set with a monologue and two songs, then reveals a third.
    stage.show(vec![playing(
        dj("s1", Some("Some favorites to start."), false),
        &["clip:1", "a", "b"],
    )]);
    tokio::task::yield_now().await;
    let view = hub.view().await.expect("view");
    assert_eq!(view.turns.len(), 1);
    assert_eq!(view.turns[0].asked, None);
    assert_eq!(view.turns[0].says.as_deref(), Some("Some favorites to start."));
    assert_eq!(view.turns[0].songs.len(), 2);

    stage.show(vec![playing(
        dj("s1", Some("Some favorites to start."), false),
        &["a", "b", "c", "clip:2"],
    )]);
    tokio::task::yield_now().await;
    let view = hub.view().await.expect("view");
    assert_eq!(view.turns.len(), 1);
    assert_eq!(view.turns[0].songs.len(), 3);

    // Moving to the next song in the same set does not create another turn.
    stage.show(vec![playing(
        dj("s1", Some("Some favorites to start."), false),
        &["b", "c", "clip:2"],
    )]);
    tokio::task::yield_now().await;
    assert_eq!(hub.view().await.expect("view").turns.len(), 1);

    // Moving to a second set without speech records a second monologue turn cleanly.
    stage.show(vec![playing(dj("s2", None, false), &["clip:2", "d", "e"])]);
    tokio::task::yield_now().await;
    let view = hub.view().await.expect("view");
    assert_eq!(view.turns.len(), 2);
    assert_eq!(view.turns[1].asked, None);
    assert_eq!(view.turns[1].says, None);
    assert_eq!(view.turns[1].songs.len(), 2);

    // Clearing removes all turns and does not re-record the currently playing set.
    let cleared = hub.clear().await.expect("clear");
    assert!(cleared.turns.is_empty());
    stage.show(vec![playing(dj("s2", None, false), &["e", "clip:3"])]);
    tokio::task::yield_now().await;
    assert!(hub.view().await.expect("view").turns.is_empty());

    // A brand new set after clearing IS recorded.
    stage.show(vec![playing(
        dj("s3", Some("Back with something louder."), false),
        &["f", "g"],
    )]);
    tokio::task::yield_now().await;
    let view = hub.view().await.expect("view");
    assert_eq!(view.turns.len(), 1);
    assert_eq!(view.turns[0].says.as_deref(), Some("Back with something louder."));

    let _ = stop_tx.send(true);
    let _ = listener.await;
}

#[tokio::test(start_paused = true)]
async fn listener_does_not_duplicate_ask_turns_or_startup_greeting() {
    let db = TempDb::new("no-dup-ask");
    let greeting = vec![playing(dj("greet", Some("Welcome back."), false), &["clip:g", "g"])];
    let answers = vec![answer("ans1", "Jazz it is.", &["a", "b", "clip:next"])];
    let (hub, stage) = hub(Stage::new(an_album(), greeting, answers), &db);
    let (stop_tx, stop_rx) = watch::channel(false);
    let listener = tokio::spawn(Arc::clone(&hub).listen(stop_rx));
    let mut changes = hub.subscribe();
    tokio::task::yield_now().await;

    hub.ask(Some("Jazz"), None).await.expect("ask");
    let view = answered(&hub, &mut changes).await;
    assert_eq!(view.turns.len(), 1);
    assert_eq!(view.turns[0].asked.as_deref(), Some("Jazz"));
    assert_eq!(view.turns[0].says.as_deref(), Some("Jazz it is."));

    // Advancing to the second song of the answered set does not create a monologue turn.
    stage.show(vec![playing(
        dj("ans1", Some("Jazz it is."), true),
        &["b", "clip:next"],
    )]);
    tokio::task::yield_now().await;
    assert_eq!(hub.view().await.expect("view").turns.len(), 1);

    // Once the DJ moves on to a new unprompted set afterwards, that set IS recorded.
    stage.show(vec![playing(
        dj("next1", Some("Now for some soul."), false),
        &["c", "d"],
    )]);
    tokio::task::yield_now().await;
    let view = hub.view().await.expect("view");
    assert_eq!(view.turns.len(), 2);
    assert_eq!(view.turns[1].asked, None);
    assert_eq!(view.turns[1].says.as_deref(), Some("Now for some soul."));

    let _ = stop_tx.send(true);
    let _ = listener.await;
}

#[tokio::test(start_paused = true)]
async fn acknowledge_frame_with_stale_queue_waits_for_real_songs() {
    let db = TempDb::new("ack-stale");
    let before = DjNow {
        track_uid: Some("uid-old".to_string()),
        ..dj("s1 url t0", Some("Calm synths."), true)
    };
    let on = playing(before, &["winter-haze", "transmission"]);
    let ack_stale = playing(
        DjNow {
            listens: false,
            is_acknowledging: true,
            track_uid: Some("uid-old".to_string()),
            ..dj("s1 url t1", Some("Russian rap, let me find some good stuff."), true)
        },
        &["winter-haze", "transmission"],
    );
    let intro = playing(
        DjNow {
            listens: false,
            is_acknowledging: true,
            track_uid: Some("list_intro_item".to_string()),
            ..dj("s1 url t1", Some("Russian rap, let me find some good stuff."), true)
        },
        &["clip:0000000000000000000000"],
    );
    let real_play = playing(
        DjNow {
            listens: true,
            is_acknowledging: false,
            track_uid: Some("uid-new".to_string()),
            ..dj("s1 url t2", Some("Russian rap, let me find some good stuff."), true)
        },
        &["oxxxymiron", "kasta", "clip:end"],
    );

    let (hub, _) = hub(Stage::new(on, Vec::new(), vec![vec![ack_stale, intro, real_play]]), &db);
    let mut changes = hub.subscribe();
    hub.ask(Some("русский реп"), None).await.expect("ask");
    let view = answered(&hub, &mut changes).await;
    assert_eq!(view.turns.len(), 1);
    assert_eq!(
        view.turns[0].says.as_deref(),
        Some("Russian rap, let me find some good stuff.")
    );
    let uris: Vec<&str> = view.turns[0].songs.iter().map(|s| s.uri.as_str()).collect();
    assert_eq!(uris, ["spotify:track:oxxxymiron", "spotify:track:kasta"]);
    assert_eq!(view.turns[0].problem, None);
}

#[tokio::test(start_paused = true)]
async fn waits_through_longer_acknowledge_without_restarting_dj() {
    let db = TempDb::new("wait-ack");
    let mut busy = dj("s1 url t1", Some("Thinking."), true);
    busy.listens = false;
    busy.is_acknowledging = true;
    let on = playing(busy, &["clip:0000000000000000000000"]);
    let answers = vec![answer("s1 url t3", "Jazz it is.", &["jazz-a", "jazz-b"])];
    let (hub, stage) = hub(Stage::new(on, Vec::new(), answers), &db);
    let mut changes = hub.subscribe();

    hub.ask(Some("Jazz"), None).await.expect("ask");
    // DJ stays busy for 7s (longer than the old 5s timeout) before listening again.
    tokio::time::sleep(Duration::from_secs(7)).await;
    stage.show(vec![playing(dj("s1 url t2", Some("Thinking."), true), &["prev-song"])]);

    let view = answered(&hub, &mut changes).await;
    assert_eq!(stage.started.load(Ordering::SeqCst), 0);
    assert_eq!(view.turns[0].says.as_deref(), Some("Jazz it is."));
    assert_eq!(view.turns[0].songs.len(), 2);
}

#[tokio::test(start_paused = true)]
async fn reports_when_dj_moves_on_after_acknowledging() {
    let db = TempDb::new("moved-on");
    let before = DjNow {
        track_uid: Some("uid-old".to_string()),
        ..dj("s1 url t0", Some("Old."), true)
    };
    let on = playing(before, &["old-song"]);
    let ack = playing(
        DjNow {
            listens: false,
            is_acknowledging: true,
            track_uid: Some("uid-old".to_string()),
            ..dj("s1 url t1", Some("Russian rap, let me find some good stuff."), true)
        },
        &["old-song"],
    );
    let moved_on = playing(
        DjNow {
            listens: true,
            is_acknowledging: false,
            track_uid: Some("uid-other".to_string()),
            ..dj("s1 url t2", Some("Something else."), false)
        },
        &["polish-a", "polish-b"],
    );
    let answers = vec![
        vec![ack, moved_on],
        answer("s1 url t3", "Russian rap, let me find some good stuff.", &["rap-a"]),
    ];
    let (hub, _) = hub(Stage::new(on, Vec::new(), answers), &db);
    let mut changes = hub.subscribe();

    hub.ask(Some("русский реп"), None).await.expect("ask");
    let view = answered(&hub, &mut changes).await;
    assert_eq!(view.turns.len(), 1);
    assert_eq!(
        view.turns[0].says.as_deref(),
        Some("Russian rap, let me find some good stuff.")
    );
    assert!(view.turns[0].songs.is_empty());
    assert_eq!(view.turns[0].problem.as_deref(), Some(MOVED_ON));

    // Trying again replaces the failed turn cleanly.
    hub.ask(Some("русский реп"), None).await.expect("retry");
    let view = answered(&hub, &mut changes).await;
    assert_eq!(view.turns.len(), 1);
    assert_eq!(view.turns[0].songs.len(), 1);
    assert_eq!(view.turns[0].problem, None);
}

#[tokio::test(start_paused = true)]
async fn says_no_songs_when_timeout_happens_after_dj_spoke() {
    let db = TempDb::new("no-songs");
    let on = playing(
        DjNow {
            track_uid: Some("uid-old".to_string()),
            ..dj("s1 url t0", Some("Old."), true)
        },
        &["old-song"],
    );
    let ack = playing(
        DjNow {
            listens: false,
            is_acknowledging: true,
            track_uid: Some("uid-old".to_string()),
            ..dj("s1 url t1", Some("Russian rap, let me find some good stuff."), true)
        },
        &["old-song"],
    );
    let (hub, _) = hub(Stage::new(on, Vec::new(), vec![vec![ack]]), &db);
    let mut changes = hub.subscribe();
    hub.ask(Some("русский реп"), None).await.expect("ask");
    let view = answered(&hub, &mut changes).await;
    assert_eq!(
        view.turns[0].says.as_deref(),
        Some("Russian rap, let me find some good stuff.")
    );
    assert!(view.turns[0].songs.is_empty());
    assert_eq!(view.turns[0].problem.as_deref(), Some(NO_SONGS));
}

#[tokio::test(start_paused = true)]
async fn ignores_transient_non_playing_frame_while_acknowledging() {
    let db = TempDb::new("transient-ack");
    let mut busy = dj("s1 url t1", Some("Thinking."), true);
    busy.listens = false;
    busy.is_acknowledging = true;
    let on = playing(busy.clone(), &["clip:0000000000000000000000"]);
    let answers = vec![answer("s1 url t3", "Jazz it is.", &["jazz-a"])];
    let (hub, stage) = hub(Stage::new(on, Vec::new(), answers), &db);
    let mut changes = hub.subscribe();

    hub.ask(Some("Jazz"), None).await.expect("ask");
    tokio::task::yield_now().await;
    // Brief buffering/transition frame where `is_playing` dips false while acknowledging.
    let mut dip = playing(busy, &["clip:0000000000000000000000"]);
    dip.is_playing = false;
    stage.show(vec![dip]);
    tokio::time::sleep(Duration::from_secs(2)).await;
    stage.show(vec![playing(dj("s1 url t2", Some("Thinking."), true), &["prev-song"])]);

    let view = answered(&hub, &mut changes).await;
    assert_eq!(stage.started.load(Ordering::SeqCst), 0);
    assert_eq!(view.turns[0].songs.len(), 1);
}

#[tokio::test(start_paused = true)]
async fn jump_switches_vibe_when_dj_is_playing_or_starts_it_when_off() {
    let db = TempDb::new("jump");
    let on = playing(dj("s1", None, false), &["a"]);
    let (on_hub, stage) = hub(Stage::new(on, Vec::new(), Vec::new()), &db);
    on_hub.jump().await.expect("jump");
    assert_eq!(stage.jumped.load(Ordering::SeqCst), 1);
    assert_eq!(stage.started.load(Ordering::SeqCst), 0);

    let (off_hub, off_stage) = hub(Stage::new(an_album(), Vec::new(), Vec::new()), &db);
    off_hub.jump().await.expect("start via jump");
    assert_eq!(off_stage.jumped.load(Ordering::SeqCst), 0);
    assert_eq!(off_stage.started.load(Ordering::SeqCst), 1);
}

#[tokio::test(start_paused = true)]
async fn initial_buffering_acknowledge_waits_without_restarting_dj() {
    let db = TempDb::new("init-buf-ack");
    let mut busy = dj("s1 url t1", Some("Thinking."), true);
    busy.listens = false;
    busy.is_acknowledging = true;
    let mut on = playing(busy, &["clip:0000000000000000000000"]);
    on.is_playing = false;
    on.is_buffering = true;
    let answers = vec![answer("s1 url t3", "Jazz it is.", &["jazz-a"])];
    let (on_hub, stage) = hub(Stage::new(on, Vec::new(), answers), &db);
    let mut changes = on_hub.subscribe();

    on_hub.ask(Some("Jazz"), None).await.expect("ask");
    tokio::time::sleep(Duration::from_secs(2)).await;
    stage.show(vec![playing(dj("s1 url t2", Some("Thinking."), true), &["prev-song"])]);

    let view = answered(&on_hub, &mut changes).await;
    assert_eq!(stage.started.load(Ordering::SeqCst), 0);
    assert_eq!(view.turns[0].songs.len(), 1);
}

fn block(songs: &[&str], words: [Option<&str>; 3]) -> DjBlock {
    let [intro, jump, outro] = words.map(|words| words.map(str::to_string));
    let songs = songs.iter().map(|name| format!("spotify:track:{name}")).collect();
    DjBlock { songs, intro, jump, outro }
}

/// The latest turn once `is_there` holds for it.
async fn last_turn(hub: &DjHub, is_there: impl Fn(&Turn) -> bool) -> Turn {
    let turn = async {
        loop {
            let view = hub.view().await.expect("view");
            if let Some(turn) = view.turns.last().filter(|turn| is_there(turn)) {
                return turn.clone();
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(60), turn).await.expect("the turn")
}

#[tokio::test(start_paused = true)]
async fn everything_the_dj_says_is_in_the_talk() {
    let db = TempDb::new("words");
    let (hub, stage) = hub(Stage::new(an_album(), Vec::new(), Vec::new()), &db);
    // An older set with one of the songs, and the one that plays.
    let blocks = vec![
        block(&["b", "z"], [Some("Yesterday's."), None, Some("That was Z.")]),
        block(&["a", "b"], [Some("Next up, A."), Some("OK, changing it. A first."), Some("That was B.")]),
    ];
    let (stop_tx, stop_rx) = watch::channel(false);
    let listener = tokio::spawn(Arc::clone(&hub).listen(stop_rx));
    tokio::task::yield_now().await;

    let mut jumped = dj("s1", Some("Alright, let's move on."), false);
    jumped.has_jumped = true;
    stage.show(vec![playing(jumped.clone(), &["clip:a", "a", "b", "clip:b"])]);
    tokio::time::sleep(Duration::from_secs(1)).await;
    // Spotify did not have the words yet.
    assert_eq!(hub.view().await.expect("view").turns[0].announces, None);
    *stage.blocks.lock().unwrap() = blocks;
    let turn = last_turn(&hub, |turn| turn.announces.is_some()).await;
    assert_eq!(turn.says.as_deref(), Some("Alright, let's move on."));
    assert_eq!(turn.announces.as_deref(), Some("OK, changing it. A first."));

    // The last words are not shown before they are said.
    stage.show(vec![
        playing(jumped.clone(), &["a", "b", "clip:b"]),
        playing(jumped.clone(), &["b", "clip:b"]),
    ]);
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(hub.view().await.expect("view").turns[0].closes, None);
    stage.show(vec![playing(jumped.clone(), &["clip:b"])]);
    let turn = last_turn(&hub, |turn| turn.closes.is_some()).await;
    assert_eq!(turn.closes.as_deref(), Some("That was B."));

    // The next set comes by itself, and the player still has the clip from before.
    stage.blocks.lock().unwrap().push(block(
        &["c", "d"],
        [Some("Now some C."), Some("OK, switching. C."), Some("That was D.")],
    ));
    stage.show(vec![playing(jumped, &["clip:c", "c", "d", "clip:d"])]);
    let turn = last_turn(&hub, |turn| turn.id > 1 && turn.announces.is_some()).await;
    assert_eq!((turn.says, turn.announces.as_deref()), (None, Some("Now some C.")));

    // This player does not show the last clip of a set.
    let on = dj("s1", Some("Alright, let's move on."), false);
    stage.show(vec![playing(on.clone(), &["d"]), playing(on, &["e", "f"])]);
    tokio::time::sleep(Duration::from_secs(1)).await;
    let turns = hub.view().await.expect("view").turns;
    assert_eq!(turns.len(), 3);
    assert_eq!(turns[1].closes.as_deref(), Some("That was D."));

    let _ = stop_tx.send(true);
    let _ = listener.await;
}

#[tokio::test(start_paused = true)]
async fn the_words_are_there_as_soon_as_the_songs_are() {
    let db = TempDb::new("at-once");
    let (hub, stage) = hub(Stage::new(an_album(), Vec::new(), Vec::new()), &db);
    *stage.blocks.lock().unwrap() = vec![block(&["a", "b"], [None, Some("OK. A first."), None])];
    let (stop_tx, stop_rx) = watch::channel(false);
    let listener = tokio::spawn(Arc::clone(&hub).listen(stop_rx));
    tokio::task::yield_now().await;

    let mut jumped = dj("s1", Some("Alright, let's move on."), false);
    jumped.has_jumped = true;
    stage.show(vec![playing(jumped.clone(), &["clip:0000000000000000000000"])]);
    tokio::time::sleep(Duration::from_millis(2_500)).await;
    let turn = hub.view().await.expect("view").turns[0].clone();
    assert_eq!((turn.says.as_deref(), turn.songs.len()), (Some("Alright, let's move on."), 0));

    // The DJ is already saying them.
    stage.show(vec![playing(jumped, &["clip:a", "a", "b", "clip:b"])]);
    tokio::time::sleep(Duration::from_millis(400)).await;
    let turn = hub.view().await.expect("view").turns[0].clone();
    assert_eq!((turn.announces.as_deref(), turn.songs.len()), (Some("OK. A first."), 2));

    let _ = stop_tx.send(true);
    let _ = listener.await;
}

#[tokio::test(start_paused = true)]
async fn an_answer_is_announced_too() {
    let db = TempDb::new("announced");
    let on = playing(dj("one", None, false), &["x", "clip:x"]);
    let answers = vec![answer("two", "Rap, let me look.", &["a", "b", "clip:b"])];
    let (hub, stage) = hub(Stage::new(on, Vec::new(), answers), &db);
    *stage.blocks.lock().unwrap() = vec![block(&["a", "b"], [Some("Here's some rap."), None, None])];
    hub.ask(Some("Rap"), None).await.expect("ask");
    let turn = last_turn(&hub, |turn| turn.announces.is_some()).await;
    assert_eq!(turn.asked.as_deref(), Some("Rap"));
    assert_eq!(turn.says.as_deref(), Some("Rap, let me look."));
    assert_eq!(turn.announces.as_deref(), Some("Here's some rap."));
}

#[tokio::test(start_paused = true)]
async fn a_quiet_dj_is_not_quoted_with_words_it_keeps_to_itself() {
    let db = TempDb::new("quiet");
    let (hub, stage) = hub(Stage::new(an_album(), Vec::new(), Vec::new()), &db);
    let quiet = [None, Some("OK let's move on."), None];
    *stage.blocks.lock().unwrap() = vec![block(&["a", "b"], quiet), block(&["c", "d"], quiet)];
    hub.observe(&playing(dj("s1", None, false), &["a", "b"])).await;
    tokio::time::sleep(Duration::from_secs(30)).await;
    let turn = hub.view().await.expect("view").turns[0].clone();
    assert_eq!((turn.songs.len(), turn.announces), (2, None));
}

#[tokio::test(start_paused = true)]
async fn a_picked_voice_stays_until_the_dj_speaks_as_somebody_else() {
    let db = TempDb::new("voice");
    let speaks = |mix: &str, voice: &str| {
        let voice = Some(voice.to_string());
        playing(DjNow { voice, ..dj(mix, None, false) }, &["clip:a", "a"])
    };
    let now = speaks("one", "Casey");
    let (hub, stage) = hub(Stage::new(now.clone(), Vec::new(), Vec::new()), &db);
    assert_eq!(hub.view().await.expect("view").voice, None);
    hub.observe(&now).await;
    assert_eq!(hub.view().await.expect("view").voice.as_deref(), Some("Casey"));

    assert_eq!(hub.pick_voice("id-Nobody").await, Err(LibraryError::InvalidInput("This voice is no longer there")));
    let view = hub.pick_voice("id-Nell").await.expect("pick");
    assert_eq!(view.voice.as_deref(), Some("Nell"));
    assert_eq!(*stage.saved.lock().unwrap(), ["id-Nell"]);
    // It finishes what it was saying, also while it is asked for something.
    hub.heard.lock().await.in_flight = Some(1);
    hub.observe(&now).await;
    assert_eq!(hub.view().await.expect("view").voice.as_deref(), Some("Nell"));

    // It is all there after a restart, but not for somebody else.
    let (hub, stage) = super::tests::hub(Stage::new(now, Vec::new(), Vec::new()), &db);
    assert_eq!(hub.view().await.expect("view").voice.as_deref(), Some("Nell"));
    *stage.account.lock().unwrap() = Some("alex".to_string());
    assert_eq!(hub.view().await.expect("view").voice, None);
}

#[tokio::test(start_paused = true)]
async fn spotify_is_asked_how_much_the_dj_talks() {
    let db = TempDb::new("talks");
    let (hub, stage) = hub(Stage::new(an_album(), Vec::new(), Vec::new()), &db);
    let mut changes = hub.subscribe();
    *stage.talks.lock().unwrap() = Some(DjTalks::EverySet);
    assert_eq!(hub.voices().await.expect("voices")[0].voices.len(), 2);
    assert_eq!(changes.recv().await.expect("a change").talks, Some(DjTalks::EverySet));

    let view = hub.pick_talks(DjTalks::WhenAsked).await.expect("pick");
    assert_eq!(view.talks, Some(DjTalks::WhenAsked));
    assert_eq!(*stage.saved.lock().unwrap(), ["WhenAsked"]);
    // Spotify still says what it said before.
    hub.voices().await.expect("voices");
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(hub.view().await.expect("view").talks, Some(DjTalks::WhenAsked));
}

#[tokio::test(start_paused = true)]
async fn nothing_is_picked_if_spotify_refuses() {
    let db = TempDb::new("refused");
    let stage = Stage { refuses_settings: true, ..Stage::new(an_album(), Vec::new(), Vec::new()) };
    let (hub, _) = hub(stage, &db);
    let refused = Err(LibraryError::Spotify(ServiceError::NotAllowed));
    assert_eq!(hub.pick_voice("id-Nell").await, refused);
    assert_eq!(hub.pick_talks(DjTalks::WhenAsked).await, refused);
    let view = hub.view().await.expect("view");
    assert_eq!((view.voice, view.talks), (None, None));
}
