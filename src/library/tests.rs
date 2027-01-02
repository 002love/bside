use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use super::model::{AlbumKind, ArtistCard};
use super::*;

/// Answers with little lists, counts the questions and fails when told to.
#[derive(Default)]
struct FakeSource {
    account: Mutex<Option<String>>,
    failure: Mutex<Option<ServiceError>>,
    podcast_failure: Mutex<Option<ServiceError>>,
    discovery_failure: Mutex<Option<ServiceError>>,
    search_podcasts: Mutex<super::model::Podcasts>,
    asked: AtomicUsize,
    podcasts_asked: AtomicUsize,
    slow: AtomicBool,
    /// Spotify wants a pause when it is asked for the covers of the playlists.
    plain: AtomicBool,
    nameless: AtomicBool,
    /// Spotify does not say in time whether a playlist is mixed.
    mixless: AtomicBool,
    /// What Spotify has. Without lists of its own it is the little one of the other tests.
    lists: Mutex<Vec<(PlaylistCard, Vec<Row>)>>,
    /// Every change that was sent, in words.
    sent: Mutex<Vec<String>>,
    refusal: Mutex<Option<ServiceError>>,
    /// The songs whose tempo was asked for.
    tuned: Mutex<Vec<String>>,
    /// The tempo of every song, if Spotify says it at all.
    tempo: Mutex<Option<u16>>,
}

impl FakeSource {
    fn answer<T: Send + 'static>(&self, value: T) -> Answer<'_, T> {
        Box::pin(async move {
            self.asked.fetch_add(1, Ordering::SeqCst);
            if self.slow.load(Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            match self.failure.lock().expect("failure").clone() {
                Some(err) => Err(err.into()),
                None => Ok(value),
            }
        })
    }

    fn fail(&self, err: impl Into<Option<ServiceError>>) {
        *self.failure.lock().expect("failure") = err.into();
    }

    fn sign_in(&self, account: &str) {
        *self.account.lock().expect("account") = Some(account.to_string());
    }

    /// Takes a change, unless it is to be refused.
    fn take(
        &self,
        what: String,
        change: impl FnOnce(&mut Vec<(PlaylistCard, Vec<Row>)>),
    ) -> Answer<'_, ()> {
        self.sent.lock().expect("sent").push(what);
        let refusal = self.refusal.lock().expect("refusal").clone();
        if refusal.is_none() {
            change(&mut self.lists.lock().expect("lists"));
        }
        Box::pin(std::future::ready(match refusal {
            Some(err) => Err(err.into()),
            None => Ok(()),
        }))
    }

    fn sent(&self) -> Vec<String> {
        std::mem::take(&mut *self.sent.lock().expect("sent"))
    }

    fn refuse(&self, err: impl Into<Option<ServiceError>>) {
        *self.refusal.lock().expect("refusal") = err.into();
    }

    /// Puts playlists with these songs into the library: `[("one", "a b c")]`.
    fn fill(&self, lists: &[(&str, &str)]) {
        *self.lists.lock().expect("lists") = lists
            .iter()
            .map(|(name, songs)| {
                let rows = songs.split_whitespace().enumerate();
                let rows: Vec<Row> = rows
                    .map(|(place, song)| Row {
                        uri: format!("spotify:track:{song}"),
                        added_at_ms: Some(1),
                        added_by: Some("sam".to_string()),
                        row_id: Some(format!("{name}{place}")),
                        blended_for: Vec::new(),
                    })
                    .collect();
                (playlist(name), rows)
            })
            .collect();
    }

    fn asked(&self) -> usize {
        self.asked.load(Ordering::SeqCst)
    }
}

fn song(uri: &str) -> Song {
    let row = Row {
        uri: uri.to_string(),
        added_at_ms: None,
        added_by: None,
        row_id: None,
        blended_for: Vec::new(),
    };
    Song {
        name: format!("Song {uri}"),
        playable: true,
        ..song_of_row(&row, None)
    }
}

fn playlist(name: &str) -> PlaylistCard {
    PlaylistCard {
        uri: format!("spotify:playlist:{name}"),
        name: name.to_string(),
        image_url: None,
        owner: None,
        total_songs: Some(3),
        is_own: true,
        can_edit: true,
        added_at_ms: None,
        is_blend: false,
    }
}

impl LibrarySource for FakeSource {
    fn account(&self) -> BoxFuture<'_, Option<String>> {
        Box::pin(std::future::ready(
            self.account.lock().expect("account").clone(),
        ))
    }

    fn entries(&self) -> Answer<'_, Vec<LibraryEntry>> {
        let lists = self.lists.lock().expect("lists");
        if lists.is_empty() {
            drop(lists);
            return self.answer(vec![LibraryEntry::Playlist(playlist("one"))]);
        }
        let entries = lists.iter().map(|(card, rows)| {
            LibraryEntry::Playlist(PlaylistCard {
                total_songs: i64::try_from(rows.len()).ok(),
                ..card.clone()
            })
        });
        let entries = entries.collect();
        drop(lists);
        self.answer(entries)
    }

    fn looks(&self) -> Answer<'_, PlaylistLooks> {
        if self.plain.load(Ordering::SeqCst) {
            let pause = ServiceError::Busy(Duration::from_secs(30));
            return Box::pin(std::future::ready(Err(pause.into())));
        }
        self.answer(PlaylistLooks {
            playlists: vec![PlaylistCard {
                image_url: Some("cover".to_string()),
                ..playlist("one")
            }],
            liked_total: Some(2),
            pinned_uris: Vec::new(),
        })
    }

    fn saved(&self) -> Answer<'_, Saved> {
        self.answer(Saved::default())
    }

    fn made_for_you(&self) -> Answer<'_, Vec<PlaylistCard>> {
        if let Some(err) = self.discovery_failure.lock().expect("discovery").clone() {
            return Box::pin(std::future::ready(Err(err.into())));
        }
        self.answer(vec![playlist("weekly")])
    }

    fn new_releases(&self) -> Answer<'_, Vec<AlbumCard>> {
        if let Some(err) = self.discovery_failure.lock().expect("discovery").clone() {
            return Box::pin(std::future::ready(Err(err.into())));
        }
        self.answer(vec![])
    }

    fn radio_tracks(&self, _: String) -> Answer<'_, Vec<String>> {
        self.answer(vec!["spotify:track:b".into(), "spotify:track:a".into()])
    }

    fn playlist(&self, uri: String) -> Answer<'_, PlaylistDetails> {
        let is_own = !uri.ends_with(":theirs") && !uri.ends_with(":auto");
        let is_auto = uri.ends_with(":auto");
        self.answer(PlaylistDetails {
            card: PlaylistCard {
                is_own,
                can_edit: is_own,
                ..playlist(if is_own {
                    "one"
                } else if is_auto {
                    "auto"
                } else {
                    "theirs"
                })
            },
            is_saved: is_own,
            is_mixed: ((is_own || is_auto) && !self.mixless.load(Ordering::SeqCst))
                .then_some(false),
            mix_mode: if is_own {
                Some(MixMode::Playlist)
            } else if is_auto {
                Some(MixMode::Auto)
            } else {
                None
            },
            ..liked_songs(3)
        })
    }

    fn rows(&self, uri: String) -> Answer<'_, Vec<Row>> {
        let filled = {
            let lists = self.lists.lock().expect("lists");
            let list = lists.iter().find(|(card, _)| card.uri == uri);
            list.map(|(_, rows)| rows.clone())
        };
        if let Some(rows) = filled {
            return self.answer(rows);
        }
        let row = |uri: &str, person: &str| Row {
            uri: uri.to_string(),
            added_at_ms: Some(1),
            added_by: Some(person.to_string()),
            row_id: Some(uri.to_string()),
            blended_for: Vec::new(),
        };
        self.answer(if uri.ends_with(":shared") {
            vec![
                row("spotify:track:a", "sam"),
                row("spotify:track:gone", "ines"),
            ]
        } else {
            vec![
                row("spotify:track:a", "sam"),
                row("spotify:track:b", "sam"),
                row("spotify:track:a", "sam"),
            ]
        })
    }

    fn songs(&self, uris: Vec<String>) -> Answer<'_, HashMap<String, Song>> {
        self.answer(
            uris.into_iter()
                .filter(|uri| !uri.ends_with(":gone"))
                .map(|uri| (uri.clone(), song(&uri)))
                .collect(),
        )
    }

    fn tunings(&self, uris: Vec<String>) -> Answer<'_, HashMap<String, Tuning>> {
        self.tuned.lock().expect("tuned").extend(uris.iter().cloned());
        let Some(bpm) = *self.tempo.lock().expect("tempo") else {
            return Box::pin(std::future::pending());
        };
        // It does not know the second song, and fails at a third one.
        let answered = uris.into_iter().filter(|uri| !uri.ends_with(":gone"));
        let tuning = |uri: &str| Tuning {
            bpm: (!uri.ends_with(":b")).then_some(bpm),
            key: None,
        };
        let tunings = answered.map(|uri| (uri.clone(), tuning(&uri))).collect();
        Box::pin(std::future::ready(Ok(tunings)))
    }

    fn blend(&self, uri: String) -> Answer<'_, Blend> {
        self.sent.lock().expect("sent").push(format!("blend {uri}"));
        self.answer(Blend::default())
    }

    fn curated(&self, uris: Vec<String>) -> Answer<'_, Vec<String>> {
        let words = format!("curated {}", uris.join(" ").replace("spotify:track:", ""));
        self.sent.lock().expect("sent").push(words);
        // As slow to notice as Spotify.
        self.answer(uris.into_iter().filter(|uri| uri.ends_with(":a")).collect())
    }

    fn artist(&self, uri: String) -> Answer<'_, ArtistDetails> {
        self.answer(ArtistDetails {
            card: ArtistCard {
                uri,
                name: "Someone".to_string(),
                image_url: None,
            },
            monthly_listeners: None,
            is_saved: false,
            popular: Vec::new(),
            albums: Page::default(),
            singles: Page::default(),
            compilations: Page::default(),
            related: Vec::new(),
        })
    }

    fn releases(
        &self,
        _artist_uri: String,
        _group: ReleaseGroup,
        _offset: usize,
        _limit: usize,
    ) -> Answer<'_, Page<AlbumCard>> {
        self.answer(Page::default())
    }

    fn podcasts(&self, list: super::model::PodcastList, _offset: usize) -> Answer<'_, super::model::Podcasts> {
        self.podcasts_asked.fetch_add(1, Ordering::SeqCst);
        if !matches!(list, super::model::PodcastList::Search(_))
            && let Some(err) = self.podcast_failure.lock().expect("podcast").clone()
        {
            return Box::pin(std::future::ready(Err(err.into())));
        }
        let found = self.search_podcasts.lock().expect("search_podcasts").clone();
        self.answer(found)
    }

    fn album(&self, uri: String) -> Answer<'_, AlbumDetails> {
        self.answer(AlbumDetails {
            card: AlbumCard {
                uri,
                name: "Something".to_string(),
                kind: AlbumKind::Album,
                artists: Vec::new(),
                cover_url: None,
                year: None,
            },
            release_date: None,
            label: None,
            copyright: None,
            artist_image_url: None,
            songs: vec![
                song("spotify:track:a"),
                Song {
                    playable: false,
                    ..song("spotify:track:gone")
                },
                song("spotify:track:b"),
            ],
            total_songs: 3,
            is_saved: false,
            more_by_artist: Vec::new(),
        })
    }

    fn search(
        &self,
        _text: String,
        kind: SearchKind,
        _offset: usize,
        _limit: usize,
    ) -> Answer<'_, SearchResults> {
        let podcasts = if kind == SearchKind::All {
            self.search_podcasts.lock().expect("search_podcasts").clone()
        } else {
            super::model::Podcasts::default()
        };
        self.answer(SearchResults {
            podcasts,
            ..SearchResults::default()
        })
    }

    fn person_name(&self, user_uri: String) -> BoxFuture<'_, Option<String>> {
        let name = user_uri.rsplit(':').next().map(str::to_uppercase);
        let name = name.filter(|_| !self.nameless.load(Ordering::SeqCst));
        Box::pin(std::future::ready(name))
    }

    fn save_songs(&self, uris: Vec<String>, saved: bool) -> Answer<'_, ()> {
        self.take(format!("save {} {saved}", uris.join(" ")), |_| {})
    }

    fn keep(&self, uri: String, kept: bool) -> Answer<'_, ()> {
        self.take(format!("keep {uri} {kept}"), |_| {})
    }

    fn holding(&self, song_uri: String) -> Answer<'_, Vec<String>> {
        // As slow to notice as Spotify: it only knows the first playlist.
        let held = format!("spotify:playlist:{}", "one");
        self.answer(if song_uri.ends_with(":a") {
            vec![held]
        } else {
            Vec::new()
        })
    }

    fn create_playlist(&self, name: String) -> Answer<'_, PlaylistCard> {
        let card = playlist(&name.replace(' ', ""));
        let new = PlaylistCard {
            name: name.clone(),
            total_songs: Some(0),
            ..card
        };
        let made = new.clone();
        let taken = self.take(format!("create {name}"), |lists| {
            lists.insert(0, (made, Vec::new()));
        });
        Box::pin(async move { taken.await.map(|()| new) })
    }

    fn rename_playlist(&self, uri: String, name: String) -> Answer<'_, ()> {
        self.take(format!("rename {uri} {name}"), |lists| {
            if let Some((card, _)) = lists.iter_mut().find(|(card, _)| card.uri == uri) {
                card.name = name;
            }
        })
    }

    fn mix_playlist(&self, uri: String, is_mixed: bool, mode: MixMode) -> Answer<'_, ()> {
        let kind = match mode {
            MixMode::Playlist => "playlist",
            MixMode::Auto => "auto",
        };
        self.take(format!("mix {uri} {is_mixed} {kind}"), |_| {})
    }

    fn delete_playlist(&self, uri: String) -> Answer<'_, ()> {
        self.take(format!("delete {uri}"), |lists| {
            lists.retain(|(card, _)| card.uri != uri);
        })
    }

    fn add_songs(&self, uri: String, songs: Vec<String>) -> Answer<'_, ()> {
        self.take(format!("add {uri} {}", songs.join(" ")), |lists| {
            let (_, rows) = lists
                .iter_mut()
                .find(|(card, _)| card.uri == uri)
                .expect("the playlist");
            for song in songs {
                let place = rows.len();
                rows.push(Row {
                    uri: song,
                    added_at_ms: Some(2),
                    added_by: Some("sam".to_string()),
                    row_id: Some(format!("new{place}")),
                    blended_for: Vec::new(),
                });
            }
        })
    }

    fn remove_rows(&self, uri: String, rows: Vec<Row>) -> Answer<'_, ()> {
        let ids: Vec<String> = rows
            .into_iter()
            .map(|row| row.row_id.expect("an id"))
            .collect();
        self.take(format!("remove {uri} {}", ids.join(" ")), |lists| {
            for (_, rows) in lists.iter_mut().filter(|(card, _)| card.uri == uri) {
                rows.retain(|row| !row.row_id.as_ref().is_some_and(|id| ids.contains(id)));
            }
        })
    }

    fn move_row(&self, uri: String, row: Row, before: Option<Row>) -> Answer<'_, ()> {
        let id = row.row_id.expect("an id");
        let before = before.map_or("the end".to_string(), |row| row.row_id.expect("an id"));
        self.take(format!("move {uri} {id} before {before}"), |_| {})
    }

    fn arrange_rows(&self, uri: String, rows: Vec<Row>) -> Answer<'_, ()> {
        let ids: Vec<String> = rows.iter().map(|row| row.row_id.clone().expect("an id")).collect();
        self.take(format!("arrange {uri} {}", ids.join(" ")), |lists| {
            let list = lists.iter_mut().find(|(card, _)| card.uri == uri);
            list.expect("the playlist").1 = rows;
        })
    }
}

struct Setup {
    source: Arc<FakeSource>,
    dir: PathBuf,
}

impl Setup {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("bside_library_{name}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let source = Arc::new(FakeSource::default());
        source.sign_in("sam");
        Self { source, dir }
    }

    /// A new one each time, like after a restart.
    fn hub(&self) -> Arc<LibraryHub> {
        let source = Arc::clone(&self.source) as Arc<dyn LibrarySource>;
        Arc::new(LibraryHub::new(source, self.dir.join("test.db")))
    }
}

impl Drop for Setup {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

#[tokio::test]
async fn discovery_shares_requests_caches_misses_and_forgets_the_previous_account() {
    let setup = Setup::new("discovery");
    let hub = setup.hub();
    setup.source.slow.store(true, Ordering::SeqCst);
    let (a, b) = tokio::join!(hub.discovery(), hub.discovery());
    assert_eq!(a.unwrap().made_for_you, [playlist("weekly")]);
    assert!(b.unwrap().new_releases.is_empty());
    assert_eq!(setup.source.asked(), 2);

    hub.new_releases.clear();
    setup.source.fail(ServiceError::Outdated);
    let partial = hub.discovery().await.unwrap();
    assert_eq!(partial.made_for_you, [playlist("weekly")]);
    assert!(partial.new_releases.is_empty());
    setup.source.sign_in("someone-else");
    assert!(hub.discovery().await.unwrap().made_for_you.is_empty());
    assert!(hub.discovery().await.unwrap().made_for_you.is_empty());
    assert_eq!(setup.source.asked(), 5);
}

#[tokio::test]
async fn radio_keeps_the_station_order_and_only_accepts_song_or_playlist_seeds() {
    let setup = Setup::new("radio");
    let hub = setup.hub();
    for invalid in ["spotify:track:one", "spotify:station:artist:a", "spotify:station:playlist:a/b"] {
        assert!(matches!(hub.radio(invalid).await, Err(LibraryError::InvalidInput(_))));
    }
    let radio = hub.radio("spotify:station:track:c").await.unwrap();
    assert_eq!(radio.name, "Song spotify:track:c Radio");
    assert_eq!(radio.songs, [song("spotify:track:b"), song("spotify:track:a")]);
    let radio = hub.radio("spotify:station:playlist:one").await.unwrap();
    assert_eq!(radio.name, "one Radio");
}

#[tokio::test]
async fn the_library_outlives_a_silent_spotify_and_a_restart() {
    let setup = Setup::new("silent");
    let seen = setup.hub().library().await.expect("library");
    assert!(seen.is_current);

    setup
        .source
        .fail(ServiceError::NoAnswer("offline".to_string()));
    let hub = setup.hub();
    let known = hub.library().await.expect("last known library");
    assert!(!known.is_current);
    assert_eq!(known.library, seen.library);

    // The same while bside is still connecting.
    *setup.source.account.lock().expect("account") = None;
    assert_eq!(
        setup.hub().library().await.expect("library").library,
        seen.library
    );

    // Another account does not get to see it, and nobody does after signing out.
    setup.source.sign_in("ines");
    assert!(hub.library().await.is_err());
    setup.source.sign_in("sam");
    hub.forget_account().await;
    assert!(setup.hub().library().await.is_err());
}

#[tokio::test]
async fn covers_that_do_not_come_are_the_last_known_ones() {
    let setup = Setup::new("plain");
    setup.source.plain.store(true, Ordering::SeqCst);
    let hub = setup.hub();
    let bare = hub.library().await.expect("library");
    assert_eq!((bare.is_current, bare.library.liked_total), (true, None));
    assert_eq!(bare.library.entries.len(), 1);
    // Spotify asked for a pause, and gets it.
    assert!(hub.artist("spotify:artist:one").await.is_err());

    setup.source.plain.store(false, Ordering::SeqCst);
    let seen = setup.hub().library().await.expect("library");
    assert_eq!(seen.library.liked_total, Some(2));
    setup.source.plain.store(true, Ordering::SeqCst);
    let now = setup.hub().library().await.expect("library");
    assert!(now.is_current);
    assert_eq!(now.library, seen.library);
}

#[tokio::test]
async fn nothing_is_kept_after_signing_out() {
    let setup = Setup::new("late");
    let hub = setup.hub();
    let library = hub.library().await.expect("library").library;
    hub.forget_account().await;
    // An answer that was still on its way.
    hub.keep_library("sam", &library, &[]).await;
    assert!(hub.last_library(None).await.is_none());
}

#[tokio::test]
async fn a_list_is_read_again_when_it_has_another_number_of_songs() {
    let setup = Setup::new("sizes");
    let hub = setup.hub();
    let uri = "spotify:playlist:one";
    let library = hub.library().await.expect("library").library;
    hub.playlist_songs(uri, 0, 1).await.expect("songs");
    let asked = setup.source.asked();
    hub.notice_changes(&library);
    hub.playlist_songs(uri, 0, 1).await.expect("songs");
    assert_eq!(setup.source.asked(), asked);

    let grown = Library {
        entries: vec![LibraryEntry::Playlist(PlaylistCard {
            total_songs: Some(4),
            ..playlist("one")
        })],
        liked_total: Some(2),
    };
    hub.notice_changes(&grown);
    hub.playlist_songs(uri, 0, 1).await.expect("songs");
    assert_eq!(setup.source.asked(), asked + 1);

    // Long lists cost many questions.
    assert_eq!(rows_are_good_for(0), MINUTE);
    assert_eq!(rows_are_good_for(1_000), 4 * MINUTE);
    assert_eq!(rows_are_good_for(10_000), 15 * MINUTE);
}

#[tokio::test]
async fn a_song_without_the_name_of_who_added_it_is_still_shown() {
    let setup = Setup::new("nameless");
    setup.source.nameless.store(true, Ordering::SeqCst);
    let page = setup
        .hub()
        .playlist_songs("spotify:playlist:shared", 0, 10)
        .await
        .expect("songs");
    let person = page.items[0].added_by.as_ref().expect("a person");
    assert_eq!(
        (person.uri.as_str(), person.name.as_str()),
        ("spotify:user:sam", "")
    );
}

#[tokio::test]
async fn songs_that_are_in_some_playlist_are_known_without_asking_twice() {
    let setup = Setup::new("held");
    let hub = setup.hub();
    let asked = |ids: &str| {
        let mut uris = songs(ids);
        uris.push("spotify:local:some:file::1".to_string());
        hub.held_songs(uris)
    };
    assert_eq!(asked("a b a").await, Ok(songs("a")));
    assert_eq!(setup.source.sent(), ["curated a b"]);
    assert_eq!(asked("b c a").await, Ok(songs("a")));
    assert_eq!(setup.source.sent(), ["curated c"]);

    // The number of songs of a playlist changed on another device.
    hub.library().await.expect("library");
    setup.source.fill(&[("one", "a b c d")]);
    hub.library.forget(&());
    hub.library().await.expect("library");
    assert_eq!(asked("b").await, Ok(Vec::new()));
    assert_eq!(setup.source.sent(), ["curated b"]);

    // Nothing of it is for the next account.
    setup.source.sign_in("ines");
    assert_eq!(asked("a").await, Ok(songs("a")));
    assert_eq!(setup.source.sent(), ["curated a"]);
}

#[tokio::test]
async fn songs_that_were_just_moved_are_not_left_to_the_slow_answer_of_spotify() {
    let setup = Setup::new("held_moved");
    setup.source.fill(&[("one", "a"), ("two", "")]);
    let hub = setup.hub();
    hub.library().await.expect("library");

    // Spotify does not know yet that "b" is in a playlist now.
    hub.add_songs("spotify:playlist:two", songs("b")).await.expect("added");
    setup.source.sent();
    assert_eq!(hub.held_songs(songs("b")).await, Ok(songs("b")));
    assert!(setup.source.sent().is_empty());

    // It would still say yes to "a", which is in no playlist any more.
    hub.remove_song("spotify:playlist:one", "spotify:track:a", None).await.expect("removed");
    setup.source.sent();
    assert_eq!(hub.held_songs(songs("a b")).await, Ok(songs("b")));

    // One that is still in another playlist stays.
    hub.add_songs("spotify:playlist:one", songs("c")).await.expect("added");
    hub.add_songs("spotify:playlist:two", songs("c")).await.expect("added");
    hub.remove_song("spotify:playlist:one", "spotify:track:c", None).await.expect("removed");
    assert_eq!(hub.held_songs(songs("c")).await, Ok(songs("c")));

    hub.save_songs(songs("d"), true).await.expect("saved");
    assert_eq!(hub.held_songs(songs("d")).await, Ok(songs("d")));
    hub.save_songs(songs("d"), false).await.expect("taken out");
    assert_eq!(hub.held_songs(songs("d")).await, Ok(Vec::new()));

    // What was in a deleted playlist is in none, and the others keep what they got.
    hub.add_songs("spotify:playlist:one", songs("e")).await.expect("added");
    hub.delete_playlist("spotify:playlist:two").await.expect("deleted");
    assert_eq!(hub.held_songs(songs("b c e")).await, Ok(songs("e")));
}

#[tokio::test]
async fn the_songs_of_a_blend_say_whose_they_are_and_not_who_added_them() {
    use super::model::{BlendPerson, BlendReason, BlendedFor};
    let blended_for = vec![BlendedFor {
        person: BlendPerson {
            uri: "spotify:user:ines".to_string(),
            name: "Ines".to_string(),
            image_url: None,
        },
        because: BlendReason::PlaysArtist,
    }];
    let row = Row {
        uri: "spotify:track:a".to_string(),
        added_at_ms: Some(1),
        added_by: Some("ines".to_string()),
        row_id: None,
        blended_for: blended_for.clone(),
    };
    let shown = song_of_row(&row, None);
    assert_eq!((shown.added_by, shown.blended_for), (None, blended_for));
}

#[tokio::test]
async fn an_answer_is_asked_for_once() {
    let setup = Setup::new("once");
    setup.source.slow.store(true, Ordering::SeqCst);
    let hub = setup.hub();
    let artist = "spotify:artist:one";
    let (first, second) = tokio::join!(hub.artist(artist), hub.artist(artist));
    assert_eq!(first.expect("artist"), second.expect("artist"));
    hub.artist(artist).await.expect("artist");
    assert_eq!(setup.source.asked(), 1);

    setup.source.sign_in("ines");
    hub.artist(artist).await.expect("artist");
    assert_eq!(setup.source.asked(), 2);
}

#[tokio::test]
async fn an_artist_is_there_at_once_after_a_restart() {
    let setup = Setup::new("kept");
    let artist = "spotify:artist:one";
    let seen = setup.hub().artist(artist).await.expect("artist");
    assert_eq!(setup.source.asked(), 1);

    // While bside is still connecting, and while Spotify does not answer.
    *setup.source.account.lock().expect("account") = None;
    assert_eq!(setup.hub().artist(artist).await.expect("artist"), seen);
    setup.source.sign_in("sam");
    setup.source.fail(ServiceError::NoAnswer("offline".to_string()));
    assert_eq!(setup.hub().artist(artist).await.expect("artist"), seen);
    tokio::time::sleep(Duration::from_millis(50)).await;
    setup.source.fail(None);

    // The news are asked for meanwhile, and only once.
    let hub = setup.hub();
    let before = setup.source.asked();
    assert_eq!(hub.artist(artist).await.expect("artist"), seen);
    hub.artist(artist).await.expect("artist");
    tokio::time::sleep(Duration::from_millis(50)).await;
    hub.artist(artist).await.expect("artist");
    assert_eq!(setup.source.asked(), before + 1);

    // Nobody else gets to see it, and nobody does after signing out.
    setup.source.fail(ServiceError::NoAnswer("offline".to_string()));
    setup.source.sign_in("ines");
    assert!(setup.hub().artist(artist).await.is_err());
    setup.source.sign_in("sam");
    hub.forget_account().await;
    assert!(setup.hub().artist(artist).await.is_err());
}

#[tokio::test]
async fn an_artist_that_is_gone_is_not_kept() {
    let setup = Setup::new("gone");
    let artist = "spotify:artist:one";
    setup.hub().artist(artist).await.expect("artist");
    setup.source.fail(ServiceError::NotFound);
    let hub = setup.hub();
    hub.artist(artist).await.expect("the last known one");
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(hub.artist(artist).await.is_err());
    assert!(setup.hub().artist(artist).await.is_err());
}

#[tokio::test]
async fn bside_leaves_spotify_alone_when_asked_to() {
    let setup = Setup::new("busy");
    let hub = setup.hub();
    setup
        .source
        .fail(ServiceError::Busy(Duration::from_secs(30)));
    assert!(hub.artist("spotify:artist:one").await.is_err());
    setup.source.fail(None);

    let refused = hub.album("spotify:album:one").await.expect_err("a pause");
    assert!(
        matches!(refused, LibraryError::Spotify(ServiceError::Busy(left)) if left.as_secs() > 25)
    );
    assert_eq!(setup.source.asked(), 1);
}

#[tokio::test]
async fn songs_come_in_parts_with_every_row_in_its_place() {
    let setup = Setup::new("songs");
    let hub = setup.hub();
    let page = hub
        .playlist_songs("spotify:playlist:one", 1, 2)
        .await
        .expect("songs");
    assert_eq!((page.offset, page.total), (1, 3));
    let uris: Vec<&str> = page.items.iter().map(|song| song.uri.as_str()).collect();
    assert_eq!(uris, ["spotify:track:b", "spotify:track:a"]);
    // Everything was added by one person, which is not worth a column.
    assert!(page.items.iter().all(|song| song.added_by.is_none()));

    let shared = hub
        .playlist_songs("spotify:playlist:shared", 0, 10)
        .await
        .expect("songs");
    let names: Vec<&str> = shared
        .items
        .iter()
        .map(|song| song.added_by.as_ref().expect("a person").name.as_str())
        .collect();
    assert_eq!(names, ["SAM", "INES"]);
    assert!(shared.items[0].playable && !shared.items[1].playable);
}

#[tokio::test(start_paused = true)]
async fn songs_are_shown_without_a_tempo_that_does_not_come_and_get_it_later() {
    let setup = Setup::new("tempo");
    let hub = setup.hub();
    let tempos = async || {
        let page = hub.playlist_songs("spotify:playlist:one", 0, 2).await.expect("songs");
        page.items.iter().map(|song| song.bpm).collect::<Vec<_>>()
    };
    let asked = || std::mem::take(&mut *setup.source.tuned.lock().expect("tuned"));
    assert_eq!(tempos().await, [None, None]);
    assert_eq!(asked().len(), 2);
    // Nobody waits for it again right away.
    *setup.source.tempo.lock().expect("tempo") = Some(120);
    assert_eq!(tempos().await, [None, None]);
    assert!(asked().is_empty());

    hub.tunings.lock().expect("tunings").pause_until = None;
    assert_eq!(tempos().await, [Some(120), None]);
    assert_eq!(asked().len(), 2);
    assert_eq!(tempos().await, [Some(120), None]);
    assert!(asked().is_empty());

    // It may know the second song later.
    for until in hub.tunings.lock().expect("tunings").unknown.values_mut() {
        *until = Instant::now();
    }
    assert_eq!(tempos().await, [Some(120), None]);
    assert_eq!(asked(), ["spotify:track:b"]);

    // One that failed has not to wait as long as one that Spotify does not know.
    hub.playlist_songs("spotify:playlist:shared", 0, 2).await.expect("songs");
    let known = hub.tunings.lock().expect("tunings");
    let asks_soon = |uri: &str| known.unknown[uri] < Instant::now() + MINUTE;
    assert!(asks_soon("spotify:track:gone") && !asks_soon("spotify:track:b"));
}

#[tokio::test]
async fn only_addresses_of_the_right_kind_are_asked_about() {
    let setup = Setup::new("addresses");
    let hub = setup.hub();
    for uri in [
        "",
        "spotify:artist:",
        "spotify:track:one",
        "spotify:artist:../x",
        "one",
    ] {
        assert!(
            matches!(hub.artist(uri).await, Err(LibraryError::InvalidInput(_))),
            "{uri}"
        );
    }
    assert!(
        hub.search("  ", SearchKind::All, 0, 10)
            .await
            .expect("nothing")
            .top
            .is_none()
    );
    assert_eq!(setup.source.asked(), 0);
    let liked = hub.playlist(LIKED_SONGS_URI).await.expect("liked songs");
    assert_eq!(liked.card.total_songs, Some(3));
}

/// The names of the songs in a playlist, as a page would show them.
async fn songs_in(hub: &LibraryHub, name: &str) -> String {
    let page = hub
        .playlist_songs(&format!("spotify:playlist:{name}"), 0, 100)
        .await;
    let songs = page.expect("songs").items;
    let names: Vec<&str> = songs
        .iter()
        .filter_map(|song| song.uri.rsplit(':').next())
        .collect();
    names.join(" ")
}

fn songs(names: &str) -> Vec<String> {
    let names = names.split_whitespace();
    names.map(|name| format!("spotify:track:{name}")).collect()
}

fn sizes(view: &LibraryView) -> Vec<(String, Option<i64>)> {
    let mut playlists = Vec::new();
    LibraryEntry::playlists(&view.library.entries, &mut playlists);
    let playlists = playlists.into_iter();
    playlists
        .map(|card| (card.name.clone(), card.total_songs))
        .collect()
}

#[tokio::test]
async fn songs_are_added_once_and_seen_at_once() {
    let setup = Setup::new("add");
    setup.source.fill(&[("one", "a b"), ("two", "")]);
    let hub = setup.hub();
    let one = "spotify:playlist:one";
    hub.library().await.expect("library");
    let asked = setup.source.asked();

    let added = hub.add_songs(one, songs("b c c d")).await.expect("added");
    assert_eq!((added.added, added.total_songs), (2, 4));
    assert_eq!(
        setup.source.sent(),
        ["add spotify:playlist:one spotify:track:c spotify:track:d"]
    );
    // One question for the rows, and none for the library, which knows the new number.
    let view = hub.library().await.expect("library");
    assert_eq!(setup.source.asked(), asked + 1);
    assert_eq!(
        sizes(&view),
        [("one".to_string(), Some(4)), ("two".to_string(), Some(0))]
    );

    // A second one goes without reading the playlist again, a page reads the ids of the new rows.
    let again = hub
        .add_songs(one, songs("d"))
        .await
        .expect("nothing to add");
    assert_eq!((again.added, again.total_songs), (0, 4));
    assert!(setup.source.sent().is_empty());
    assert_eq!(setup.source.asked(), asked + 1);
    assert_eq!(songs_in(&hub, "one").await, "a b c d");

    // Spotify does not know yet, but bside does.
    let held = hub.holding("spotify:track:c").await.expect("playlists");
    assert_eq!(held, [one]);
    hub.remove_song(one, "spotify:track:a", None)
        .await
        .expect("removed");
    assert!(
        hub.holding("spotify:track:a")
            .await
            .expect("playlists")
            .is_empty()
    );

    for wrong in [
        Vec::new(),
        vec!["spotify:local:x".to_string()],
        songs(&"a ".repeat(101)),
    ] {
        assert!(hub.add_songs(one, wrong).await.is_err());
    }
    assert!(hub.add_songs(LIKED_SONGS_URI, songs("a")).await.is_err());
}

#[tokio::test]
async fn simultaneous_adds_send_one_change_but_a_later_phone_removal_counts() {
    let setup = Setup::new("add-twice");
    setup.source.fill(&[("one", "b")]);
    setup.source.slow.store(true, Ordering::SeqCst);
    let hub = setup.hub();
    let one = "spotify:playlist:one";
    let (a, b) = tokio::join!(
        hub.add_songs(one, songs("a")),
        hub.add_songs(one, songs("a"))
    );
    assert_eq!(a.unwrap().added + b.unwrap().added, 1);
    assert_eq!(
        setup.source.sent(),
        ["add spotify:playlist:one spotify:track:a"]
    );

    // Once Spotify confirms the addition, the local mark must not block a new one.
    assert_eq!(hub.holding("spotify:track:a").await.unwrap(), [one]);
    setup.source.fill(&[("one", "b")]);
    assert_eq!(hub.add_songs(one, songs("a")).await.unwrap().added, 1);
    assert_eq!(
        setup.source.sent(),
        ["add spotify:playlist:one spotify:track:a"]
    );
}

#[tokio::test]
async fn adding_checks_what_changed_on_another_device() {
    let setup = Setup::new("other-device");
    setup.source.fill(&[("one", "a b")]);
    let hub = setup.hub();
    let one = "spotify:playlist:one";
    assert_eq!(songs_in(&hub, "one").await, "a b");
    setup.source.fill(&[("one", "a c")]);

    let added = hub.add_songs(one, songs("c b c")).await.unwrap();
    assert_eq!((added.added, added.total_songs), (1, 3));
    assert_eq!(
        setup.source.sent(),
        ["add spotify:playlist:one spotify:track:b"]
    );
    assert_eq!(songs_in(&hub, "one").await, "a c b");
}

#[tokio::test]
async fn a_failed_check_never_adds_from_the_cached_playlist() {
    let setup = Setup::new("failed-check");
    setup.source.fill(&[("one", "a")]);
    let hub = setup.hub();
    assert_eq!(songs_in(&hub, "one").await, "a");
    setup.source.fail(ServiceError::NoAnswer("offline".into()));
    assert!(
        hub.add_songs("spotify:playlist:one", songs("b"))
            .await
            .is_err()
    );
    assert!(setup.source.sent().is_empty());
    assert_eq!(songs_in(&hub, "one").await, "a");
}

#[tokio::test]
async fn removing_from_the_picker_checks_for_more_copies_on_another_device() {
    let setup = Setup::new("other-copies");
    setup.source.fill(&[("one", "a b")]);
    let hub = setup.hub();
    assert_eq!(songs_in(&hub, "one").await, "a b");
    setup.source.fill(&[("one", "a b a")]);
    let left = hub
        .remove_song("spotify:playlist:one", "spotify:track:a", None)
        .await;
    assert_eq!(left.unwrap(), 1);
    assert_eq!(
        setup.source.sent(),
        ["remove spotify:playlist:one one0 one2"]
    );
}

#[tokio::test]
async fn a_row_or_every_copy_of_a_song_is_removed() {
    let setup = Setup::new("remove");
    setup.source.fill(&[("one", "a b a c a")]);
    let hub = setup.hub();
    let one = "spotify:playlist:one";
    let left = hub.remove_song(one, "spotify:track:a", Some("one2")).await;
    assert_eq!(left.expect("removed"), 4);
    assert_eq!(songs_in(&hub, "one").await, "a b c a");
    let left = hub.remove_song(one, "spotify:track:a", None).await;
    assert_eq!(left.expect("removed"), 2);
    assert_eq!(songs_in(&hub, "one").await, "b c");
    assert_eq!(
        setup.source.sent(),
        [
            "remove spotify:playlist:one one2",
            "remove spotify:playlist:one one0 one4"
        ]
    );
    // It is what they wanted, so it is no error.
    let left = hub.remove_song(one, "spotify:track:a", None).await;
    assert_eq!(left.expect("nothing to do"), 2);
    assert!(setup.source.sent().is_empty());

    // Somebody added one on the phone after bside read the playlist.
    setup.source.fill(&[("one", "b c z")]);
    hub.remove_song(one, "spotify:track:z", None)
        .await
        .expect("removed");
    assert_eq!(songs_in(&hub, "one").await, "b c");
}

#[tokio::test]
async fn a_song_moves_in_front_of_another_one() {
    let setup = Setup::new("move");
    setup.source.fill(&[("one", "a b c d")]);
    let hub = setup.hub();
    let one = "spotify:playlist:one";
    hub.move_song(one, "one3", Some("one1"))
        .await
        .expect("moved");
    assert_eq!(songs_in(&hub, "one").await, "a d b c");
    hub.move_song(one, "one0", None).await.expect("moved");
    assert_eq!(songs_in(&hub, "one").await, "d b c a");
    assert_eq!(
        setup.source.sent(),
        [
            "move spotify:playlist:one one3 before one1",
            "move spotify:playlist:one one0 before the end"
        ]
    );
    // Where it already is.
    hub.move_song(one, "one3", Some("one1"))
        .await
        .expect("nothing");
    hub.move_song(one, "one0", None).await.expect("nothing");
    hub.move_song(one, "one0", Some("one0"))
        .await
        .expect("nothing");
    assert!(setup.source.sent().is_empty());
    assert!(hub.move_song(one, "gone", None).await.is_err());
}

#[tokio::test]
async fn a_whole_playlist_gets_another_order() {
    let setup = Setup::new("arrange");
    setup.source.fill(&[("one", "a b c d")]);
    let hub = setup.hub();
    let one = "spotify:playlist:one";
    let rows = |ids: &str| ids.split(' ').map(str::to_string).collect::<Vec<_>>();
    assert_eq!(songs_in(&hub, "one").await, "a b c d");
    // Somebody added a song on the phone. A stale save must not overwrite that edit.
    setup.source.fill(&[("one", "a b c d z")]);
    let stale = rows("one0 one1 one2 one3");
    assert!(hub.arrange_songs(one, &stale, &rows("one2 one0 one3 one1")).await.is_err());
    assert!(setup.source.sent().is_empty());
    assert_eq!(songs_in(&hub, "one").await, "a b c d z");

    let original = rows("one0 one1 one2 one3 one4");
    let preview = rows("one2 one0 one3 one1 one4");
    hub.arrange_songs(one, &original, &preview).await.expect("arranged");
    assert_eq!(songs_in(&hub, "one").await, "c a d b z");
    assert_eq!(
        setup.source.sent(),
        ["arrange spotify:playlist:one one2 one0 one3 one1 one4"]
    );

    // Where they already are.
    hub.arrange_songs(one, &preview, &preview).await.expect("nothing");
    assert!(hub.arrange_songs(one, &preview, &rows("gone")).await.is_err());
    assert!(hub.arrange_songs(one, &preview, &rows("one2 one0 one3 one1 one1")).await.is_err());
    // A reorder with the same rows is also a conflict, including on Undo.
    let different = rows("one1 one0 one2 one3 one4");
    assert!(hub.arrange_songs(one, &different, &original).await.is_err());
    assert!(setup.source.sent().is_empty());

    setup.source.refuse(ServiceError::NotAllowed);
    let refused = hub.arrange_songs(one, &preview, &original).await;
    assert_eq!(refused, Err(LibraryError::Spotify(ServiceError::NotAllowed)));
    assert_eq!(songs_in(&hub, "one").await, "c a d b z");
}

#[tokio::test]
async fn after_a_refused_change_everything_is_as_spotify_has_it() {
    let setup = Setup::new("refused");
    setup.source.fill(&[("one", "a b c")]);
    let hub = setup.hub();
    let one = "spotify:playlist:one";
    assert_eq!(songs_in(&hub, "one").await, "a b c");
    hub.library().await.expect("library");

    setup.source.refuse(ServiceError::NotAllowed);
    let refused = LibraryError::Spotify(ServiceError::NotAllowed);
    assert_eq!(hub.add_songs(one, songs("z")).await, Err(refused.clone()));
    assert_eq!(hub.move_song(one, "one2", None).await, Ok(()));
    assert_eq!(hub.move_song(one, "one0", None).await, Err(refused.clone()));
    assert_eq!(hub.rename_playlist(one, "New").await, Err(refused.clone()));
    assert_eq!(hub.mix_playlist(one, true).await, Err(refused.clone()));
    assert_eq!(hub.delete_playlist(one).await, Err(refused.clone()));
    assert_eq!(hub.save_songs(songs("a"), true).await, Err(refused));
    // Each of them was sent once.
    assert_eq!(setup.source.sent().len(), 6);

    // An answer that did not come may have been a yes.
    setup.source.fill(&[("one", "a b c z")]);
    assert_eq!(songs_in(&hub, "one").await, "a b c z");
    let view = hub.library().await.expect("library");
    assert_eq!(sizes(&view), [("one".to_string(), Some(4))]);
}

#[tokio::test]
async fn playlists_are_made_renamed_and_deleted() {
    let setup = Setup::new("playlists");
    setup.source.fill(&[("one", "a"), ("two", "b")]);
    let hub = setup.hub();
    hub.library().await.expect("library");
    let asked = setup.source.asked();
    let (folder, _) = hub.create_folder("Night", None).await.expect("folder");
    let made = hub
        .create_playlist(" Late  night ", Some(&folder))
        .await
        .expect("playlist");
    assert_eq!(made.playlist.name, "Late night");
    let entries = made.library.expect("library").library.entries;
    assert!(
        matches!(&entries[0], LibraryEntry::Folder { entries, .. } if entries.len() == 1),
        "{entries:?}"
    );
    // A folder that is gone is no reason to lose the playlist.
    let made = hub
        .create_playlist("Another", Some("gone"))
        .await
        .expect("playlist");
    assert_eq!(sizes(&made.library.expect("library")).len(), 4);

    let view = hub
        .rename_playlist("spotify:playlist:one", "First")
        .await
        .expect("renamed");
    assert!(sizes(&view).contains(&("First".to_string(), Some(1))));
    let pinned = hub
        .pin("spotify:playlist:one", None, None)
        .await
        .expect("pinned");
    assert_eq!(pinned.pins[0].name, "First");
    let view = hub
        .delete_playlist("spotify:playlist:one")
        .await
        .expect("deleted");
    assert_eq!((sizes(&view).len(), view.pins.len()), (3, 0));
    // All of that without reading the library again.
    assert_eq!(setup.source.asked(), asked);
    assert!(hub.create_playlist("  ", None).await.is_err());
    assert!(
        hub.delete_playlist("spotify:playlist:theirs")
            .await
            .is_err()
    );
    assert_eq!(setup.source.sent().len(), 4);

    // The next answer of Spotify says the same.
    hub.library.clear();
    assert_eq!(
        hub.library().await.expect("library").library.entries,
        view.library.entries
    );
}

#[tokio::test]
async fn mix_is_switched_without_reading_the_playlist_again() {
    let setup = Setup::new("mix");
    let hub = setup.hub();
    let one = "spotify:playlist:one";
    let is_mixed = async || hub.playlist(one).await.expect("playlist").is_mixed;
    assert_eq!(is_mixed().await, Some(false));
    let asked = setup.source.asked();
    hub.mix_playlist(one, true).await.expect("mixed");
    assert_eq!(is_mixed().await, Some(true));
    hub.mix_playlist(one, false).await.expect("no longer mixed");
    assert_eq!(is_mixed().await, Some(false));
    assert_eq!(setup.source.asked(), asked);
    assert_eq!(
        setup.source.sent(),
        [
            format!("mix {one} true playlist"),
            format!("mix {one} false playlist")
        ]
    );

    // If Spotify did not say yes, nobody knows, so it is asked.
    setup.source.refuse(ServiceError::NotAllowed);
    assert!(hub.mix_playlist(one, true).await.is_err());
    assert_eq!(is_mixed().await, Some(false));
    assert_eq!(setup.source.asked(), asked + 1);

    // Not to know it is no reason to refuse it.
    let setup = Setup::new("mix-unknown");
    let hub = setup.hub();
    setup.source.mixless.store(true, Ordering::SeqCst);
    let unknown = hub.playlist(one).await.expect("playlist");
    assert_eq!(unknown.is_mixed, None);
    hub.mix_playlist(one, true).await.expect("mixed");
    let known = hub.playlist(one).await.expect("playlist");
    assert_eq!(known.is_mixed, Some(true));
    assert!(playlist_is_good_for(&unknown) < playlist_is_good_for(&known));

    // Non-editable mixable playlists use per-user auto-mix.
    let setup = Setup::new("mix-auto");
    let hub = setup.hub();
    let auto = "spotify:playlist:auto";
    hub.mix_playlist(auto, true).await.expect("auto mixed");
    assert_eq!(hub.playlist(auto).await.expect("playlist").is_mixed, Some(true));
    assert_eq!(setup.source.sent(), [format!("mix {auto} true auto")]);

    // Unmixable playlists are refused without asking Spotify to change them.
    let setup = Setup::new("mix-theirs");
    let hub = setup.hub();
    let theirs = "spotify:playlist:theirs";
    let refused = LibraryError::Spotify(ServiceError::NotAllowed);
    assert_eq!(hub.mix_playlist(theirs, true).await, Err(refused));
    assert_eq!(hub.playlist(theirs).await.expect("playlist").is_mixed, None);
    assert!(setup.source.sent().is_empty());
}

#[tokio::test]
async fn the_arrangement_outlives_silence_restarts_and_signing_out() {
    let setup = Setup::new("arrangement");
    setup.source.fill(&[("one", "a"), ("two", "b")]);
    let hub = setup.hub();
    let (folder, _) = hub.create_folder("Night", None).await.expect("folder");
    let two = "spotify:playlist:two";
    let arranged = hub
        .move_entry(two, Some(&folder), None, false)
        .await
        .expect("moved");
    hub.pin(two, None, None).await.expect("pinned");
    assert!(matches!(&arranged.library.entries[..], [
        LibraryEntry::Folder { entries, .. }, LibraryEntry::Playlist(_)
    ] if entries.len() == 1));
    // Atomic move + unpin puts it back on top and clears the pin in one step.
    let unpinned = hub
        .move_entry(two, None, None, true)
        .await
        .expect("moved and unpinned");
    assert!(unpinned.pins.is_empty());
    let arranged = hub
        .move_entry(two, Some(&folder), None, false)
        .await
        .expect("moved");
    hub.pin(two, None, None).await.expect("pinned");

    setup
        .source
        .fail(ServiceError::NoAnswer("offline".to_string()));
    let silent = setup.hub().library().await.expect("last known library");
    assert!(!silent.is_current);
    assert_eq!(silent.library.entries, arranged.library.entries);
    assert_eq!(silent.pins.len(), 1);
    // It can be arranged as well, and before bside is connected too.
    *setup.source.account.lock().expect("account") = None;
    let hub = setup.hub();
    let renamed = hub.rename_folder(&folder, "Day").await.expect("renamed");
    assert!(
        matches!(&renamed.library.entries[0], LibraryEntry::Folder { name, .. } if name == "Day")
    );

    setup.source.fail(None);
    setup.source.sign_in("sam");
    hub.forget_account().await;
    setup.source.sign_in("ines");
    let other = hub.library().await.expect("library");
    assert_eq!((other.library.entries.len(), other.pins.len()), (2, 0));
    setup.source.sign_in("sam");
    let back = setup.hub().library().await.expect("library");
    assert_eq!(back.library.entries, renamed.library.entries);
}

#[tokio::test]
async fn liked_songs_follow_the_plus() {
    let setup = Setup::new("liked");
    let hub = setup.hub();
    let db = Database::open(&setup.dir.join("test.db")).expect("database");
    db.replace_liked_tracks(&songs("b a"), 1).expect("liked");
    hub.playlist_songs(LIKED_SONGS_URI, 0, 10)
        .await
        .expect("songs");
    assert_eq!(
        hub.library().await.expect("library").library.liked_total,
        Some(2)
    );

    hub.save_songs(songs("new a"), true).await.expect("saved");
    let page = hub
        .playlist_songs(LIKED_SONGS_URI, 0, 10)
        .await
        .expect("songs");
    assert_eq!(page.items[0].uri, "spotify:track:new");
    assert_eq!(
        hub.library().await.expect("library").library.liked_total,
        Some(3)
    );
    hub.save_songs(songs("new"), false)
        .await
        .expect("taken out");
    let page = hub
        .playlist_songs(LIKED_SONGS_URI, 0, 10)
        .await
        .expect("songs");
    assert!(
        page.items
            .iter()
            .all(|song| song.uri != "spotify:track:new")
    );
    assert_eq!(
        hub.library().await.expect("library").library.liked_total,
        Some(2)
    );
    assert_eq!(db.liked_track_uris().expect("liked").len(), 2);
}

#[tokio::test]
async fn albums_and_artists_are_kept_and_taken_out_again() {
    let setup = Setup::new("keep");
    let hub = setup.hub();
    let (album, artist) = ("spotify:album:one", "spotify:artist:one");
    hub.saved().await.expect("saved");
    assert!(!hub.album(album).await.expect("album").is_saved);

    assert!(hub.keep(album, true).await.expect("kept").is_none());
    assert!(hub.keep(artist, true).await.expect("kept").is_none());
    let sent = setup.source.sent();
    assert_eq!(
        sent,
        [
            "keep spotify:album:one true",
            "keep spotify:artist:one true"
        ]
    );
    let saved = hub.saved().await.expect("saved");
    assert_eq!((saved.albums.len(), saved.artists.len()), (1, 1));
    assert!(hub.album(album).await.expect("album").is_saved);
    assert!(hub.artist(artist).await.expect("artist").is_saved);
    // A second time it is not in there twice, and after a restart the page still knows.
    hub.keep(album, true).await.expect("kept");
    assert_eq!(hub.saved().await.expect("saved").albums.len(), 1);
    assert!(setup.hub().album(album).await.expect("album").is_saved);

    hub.keep(album, false).await.expect("taken out");
    let saved = hub.saved().await.expect("saved");
    assert_eq!((saved.albums.len(), saved.artists.len()), (0, 1));
    assert!(!hub.album(album).await.expect("album").is_saved);

    for uri in ["spotify:track:one", LIKED_SONGS_URI, "spotify:user:sam"] {
        assert!(hub.keep(uri, true).await.is_err(), "{uri}");
    }
}

#[tokio::test]
async fn a_playlist_of_somebody_is_kept_and_taken_out_again() {
    let setup = Setup::new("follow");
    setup.source.fill(&[("one", "a")]);
    let hub = setup.hub();
    let uri = "spotify:playlist:theirs";
    let names = |view: Option<LibraryView>| {
        let sizes = sizes(&view.expect("a library")).into_iter();
        sizes.map(|(name, _)| name).collect::<Vec<_>>()
    };
    assert!(!hub.playlist(uri).await.expect("playlist").is_saved);
    let kept = hub.keep(uri, true).await.expect("kept");
    assert_eq!(names(kept), ["theirs", "one"]);
    assert!(hub.playlist(uri).await.expect("playlist").is_saved);
    // It is in there already.
    hub.keep(uri, true).await.expect("kept");
    assert_eq!(setup.source.sent(), ["keep spotify:playlist:theirs true"]);

    let left = hub.keep(uri, false).await.expect("taken out");
    assert_eq!(names(left), ["one"]);
    assert!(!hub.playlist(uri).await.expect("playlist").is_saved);
    setup.source.sent();

    // To take out an own one would be to delete it.
    assert!(hub.keep("spotify:playlist:one", false).await.is_err());
    assert!(setup.source.sent().is_empty());

    setup
        .source
        .refuse(ServiceError::NoAnswer("offline".to_string()));
    let asked = setup.source.asked();
    assert!(hub.keep(uri, true).await.is_err());
    setup.source.refuse(None);
    // Whether Spotify did it is asked again.
    let view = hub.library().await.expect("library");
    assert_eq!(names(Some(view)), ["one"]);
    assert!(setup.source.asked() > asked);
}

#[tokio::test]
async fn whole_albums_and_playlists_have_songs_for_the_queue() {
    let setup = Setup::new("queue");
    setup.source.fill(&[("one", "a b c"), ("two", "a")]);
    let hub = setup.hub();
    // What cannot be played is left out.
    let (found, total) = hub
        .playable_songs("spotify:album:one", 10)
        .await
        .expect("songs");
    assert_eq!((found, total), (songs("a b"), 2));
    let (found, total) = hub
        .playable_songs("spotify:playlist:one", 2)
        .await
        .expect("songs");
    assert_eq!((found, total), (songs("a b"), 3));
    assert!(hub.playable_songs(LIKED_SONGS_URI, 2).await.is_ok());
    assert!(hub.playable_songs("spotify:artist:one", 2).await.is_err());
}

#[tokio::test]
async fn a_playlist_that_spotify_does_not_show_is_pinned_as_it_is_known() {
    let setup = Setup::new("pin");
    let hub = setup.hub();
    hub.library().await.expect("library");
    setup.source.fail(ServiceError::NotFound);
    let uri = "spotify:playlist:theirs";
    assert!(hub.pin(uri, None, None).await.is_err());
    let known = PlaylistCard {
        is_own: false,
        ..playlist("theirs")
    };
    let view = hub
        .pin(uri, Some(known.clone()), None)
        .await
        .expect("pinned");
    assert_eq!(view.pins[0].uri, uri);

    // What the page says is not taken at its word: others see it as well.
    let long = "a very long name ".repeat(1_000);
    let shown = |picture: &str| {
        let card = PlaylistCard {
            name: long.clone(),
            image_url: Some(picture.to_string()),
            ..known.clone()
        };
        let hub = &hub;
        async move {
            let view = hub.pin(uri, Some(card), None).await.expect("pinned");
            assert!(view.pins[0].name.chars().count() <= 100);
            view.pins[0].image_url.clone()
        }
    };
    for picture in [
        "https://i.scdn.co/image/ab67616d00004851",
        "https://image-cdn-ak.spotifycdn.com/image/ab67706c",
        "/api/demo/images/night.jpg",
    ] {
        assert_eq!(shown(picture).await.as_deref(), Some(picture));
    }
    for picture in [
        "https://example.com/a.jpg",
        "https://i.scdn.co.example.com/a.jpg",
        "https://i.scdn.co@example.com/a.jpg",
        "http://i.scdn.co/image/a",
        "//example.com/a.jpg",
        "/\\example.com/a.jpg",
        "data:image/png;base64,AAAA",
    ] {
        assert_eq!(shown(picture).await, None, "{picture}");
    }
    assert!(hub.unpin(uri).await.expect("unpinned").pins.is_empty());
}

#[tokio::test]
async fn podcast_and_discovery_rate_limits_never_poison_music_search() {
    let setup = Setup::new("rate-limit-isolation");
    let hub = setup.hub();

    // A 429 on podcasts (e.g. Web API) must not pause primary Pathfinder search or library calls.
    *setup.source.podcast_failure.lock().expect("podcast") =
        Some(ServiceError::Busy(Duration::from_secs(42)));
    let err = hub
        .podcasts(model::PodcastList::Shows, 0)
        .await
        .expect_err("podcasts rate limited");
    assert!(matches!(
        err,
        LibraryError::Spotify(ServiceError::Busy(_))
    ));
    // Primary music search, podcast search (Pathfinder), and artist lookup still work immediately.
    hub.search("daft punk", SearchKind::All, 0, 10)
        .await
        .expect("music search unaffected by podcast 429");
    hub.podcasts(model::PodcastList::Search("daft punk".into()), 0)
        .await
        .expect("podcast search unaffected by Web API 429");
    hub.artist("spotify:artist:abc")
        .await
        .expect("artist unaffected by podcast 429");

    // A 429 on secondary Home discovery shelves also must not pause primary search.
    *setup.source.discovery_failure.lock().expect("discovery") =
        Some(ServiceError::Busy(Duration::from_secs(42)));
    let discovery = hub.discovery().await.expect("discovery degrades cleanly");
    assert!(discovery.made_for_you.is_empty() && discovery.new_releases.is_empty());
    hub.search("radiohead", SearchKind::All, 0, 10)
        .await
        .expect("music search unaffected by discovery 429");
}

#[tokio::test]
async fn podcast_search_is_cached_and_reuses_all_search_results() {
    let setup = Setup::new("podcast-search-cache");
    *setup.source.search_podcasts.lock().expect("podcasts") = model::Podcasts {
        shows: vec![model::Show {
            uri: "spotify:show:abc".into(),
            name: "Airwaves".into(),
            publisher: "FM".into(),
            description: String::new(),
            image_url: None,
            is_saved: false,
        }],
        episodes: Vec::new(),
        next_offset: Some(10),
    };
    let hub = setup.hub();

    // Unified All search returns podcasts directly.
    let all = hub
        .search("Airwaves", SearchKind::All, 0, 10)
        .await
        .expect("all search");
    assert_eq!(all.podcasts.shows.len(), 1);
    assert_eq!(setup.source.podcasts_asked.load(Ordering::SeqCst), 0);

    // Switching to the Podcasts tab for page 0 reuses the cached All search without another call.
    let page0 = hub
        .podcasts(model::PodcastList::Search("  airwaves  ".into()), 0)
        .await
        .expect("reused page 0");
    assert_eq!(page0.shows[0].name, "Airwaves");
    assert_eq!(setup.source.podcasts_asked.load(Ordering::SeqCst), 0);

    // A direct podcast search (or page 2) hits the source once and caches subsequent calls.
    hub.podcasts(model::PodcastList::Search("airwaves".into()), 10)
        .await
        .expect("page 1");
    hub.podcasts(model::PodcastList::Search("AIRWAVES".into()), 10)
        .await
        .expect("cached page 1");
    assert_eq!(setup.source.podcasts_asked.load(Ordering::SeqCst), 1);

    // Saving a podcast clears the podcast caches so state refreshes.
    hub.keep("spotify:show:abc", true).await.expect("follow");
    hub.podcasts(model::PodcastList::Search("airwaves".into()), 10)
        .await
        .expect("refetched after keep");
    assert_eq!(setup.source.podcasts_asked.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn shelf_is_cached_in_memory_and_updated_on_mutations() {
    let setup = Setup::new("shelf-cache");
    setup.source.fill(&[("one", "a"), ("two", "b")]);
    let hub = setup.hub();

    // First call populates both library cache and in-memory shelf cache.
    let initial = hub.library().await.expect("initial library");
    assert_eq!(initial.library.entries.len(), 2);
    assert!(initial.pins.is_empty());

    // Mutate shelf through LibraryHub -> updates DB and in-memory shelf cache.
    let (folder, arranged) = hub.create_folder("Focus", None).await.expect("folder");
    assert!(matches!(
        &arranged.library.entries[0],
        LibraryEntry::Folder { name, .. } if name == "Focus"
    ));

    // Overwrite shelf row directly in SQLite behind the hub's back to prove subsequent
    // library() calls hit the in-memory shelf cache without re-opening SQLite.
    let db = Database::open(&setup.dir.join("test.db")).expect("open db");
    db.set_setting_json("library_shelf:sam", &serde_json::json!({}))
        .expect("overwrite db shelf");

    let cached_view = hub.library().await.expect("cached library");
    assert!(matches!(
        &cached_view.library.entries[0],
        LibraryEntry::Folder { name, .. } if name == "Focus"
    ));

    // Rename folder through LibraryHub -> still sees cached shelf, writes through to DB.
    let renamed = hub.rename_folder(&folder, "Deep Work").await.expect("rename");
    assert!(matches!(
        &renamed.library.entries[0],
        LibraryEntry::Folder { name, .. } if name == "Deep Work"
    ));

    // A fresh hub (simulating restart) reads the updated shelf from DB.
    let restarted = setup.hub().library().await.expect("restarted library");
    assert!(matches!(
        &restarted.library.entries[0],
        LibraryEntry::Folder { name, .. } if name == "Deep Work"
    ));

    // forget_account clears the in-memory shelf cache so a direct DB change is picked up next time.
    hub.forget_account().await;
    db.set_setting_json("library_shelf:sam", &serde_json::json!({}))
        .expect("clear db shelf");
    let after_forget = hub.library().await.expect("after forget");
    assert_eq!(after_forget.library.entries.len(), 2);
    assert!(
        after_forget
            .library
            .entries
            .iter()
            .all(|e| matches!(e, LibraryEntry::Playlist(_)))
    );
}

#[tokio::test]
async fn stale_shelf_load_cannot_overwrite_mutation_or_forget() {
    let setup = Setup::new("shelf-stale-race");
    setup.source.fill(&[("one", "a"), ("two", "b")]);
    let hub = setup.hub();

    // Simulate a cache-miss shelf() load that sampled gen0 before a concurrent create_folder().
    let gen0 = hub
        .shelf_cache_lookup_or_gen("sam")
        .expect_err("shelf cache starts empty");
    let _ = hub.create_folder("Focus", None).await.expect("folder");
    let mutated = hub
        .shelf_cache_lookup_or_gen("sam")
        .expect("mutated shelf should be cached");
    assert_ne!(mutated, Shelf::default());

    // Stale load finishes after mutation -> must NOT overwrite the cached "Focus" shelf.
    let returned = hub.cache_loaded_shelf("sam", gen0, Shelf::default());
    assert_eq!(
        returned, mutated,
        "stale load must return the newer cached shelf instead of stale data"
    );
    let cached = hub
        .shelf_cache_lookup_or_gen("sam")
        .expect("mutated shelf remains cached");
    assert_eq!(cached, mutated);

    // Simulate a cache-miss load that sampled gen1 right before forget_account().
    hub.forget_account().await;
    let gen1 = hub
        .shelf_cache_lookup_or_gen("sam")
        .expect_err("cache cleared by forget_account");
    hub.forget_account().await;
    let _ = hub.cache_loaded_shelf("sam", gen1, cached);
    assert!(
        hub.shelf_cache_lookup_or_gen("sam").is_err(),
        "stale load must not repopulate cache after forget_account"
    );
}
