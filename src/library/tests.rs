use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use super::model::{AlbumKind, ArtistCard};
use super::*;

/// Answers with little lists, counts the questions and fails when told to.
#[derive(Default)]
struct FakeSource {
    account: Mutex<Option<String>>,
    failure: Mutex<Option<ServiceError>>,
    asked: AtomicUsize,
    slow: AtomicBool,
    /// Spotify wants a pause when it is asked for the covers of the playlists.
    plain: AtomicBool,
    nameless: AtomicBool,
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
    }
}

impl LibrarySource for FakeSource {
    fn account(&self) -> BoxFuture<'_, Option<String>> {
        Box::pin(std::future::ready(
            self.account.lock().expect("account").clone(),
        ))
    }

    fn entries(&self) -> Answer<'_, Vec<LibraryEntry>> {
        self.answer(vec![LibraryEntry::Playlist(playlist("one"))])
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
        })
    }

    fn saved(&self) -> Answer<'_, Saved> {
        self.answer(Saved::default())
    }

    fn playlist(&self, _uri: String) -> Answer<'_, PlaylistDetails> {
        self.answer(PlaylistDetails {
            card: playlist("one"),
            ..liked_songs(3)
        })
    }

    fn rows(&self, uri: String) -> Answer<'_, Vec<Row>> {
        let row = |uri: &str, person: &str| Row {
            uri: uri.to_string(),
            added_at_ms: Some(1),
            added_by: Some(person.to_string()),
            row_id: Some(uri.to_string()),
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
            songs: Vec::new(),
            total_songs: 0,
            is_saved: false,
            more_by_artist: Vec::new(),
        })
    }

    fn search(
        &self,
        _text: String,
        _kind: SearchKind,
        _offset: usize,
        _limit: usize,
    ) -> Answer<'_, SearchResults> {
        self.answer(SearchResults::default())
    }

    fn person_name(&self, user_uri: String) -> BoxFuture<'_, Option<String>> {
        let name = user_uri.rsplit(':').next().map(str::to_uppercase);
        let name = name.filter(|_| !self.nameless.load(Ordering::SeqCst));
        Box::pin(std::future::ready(name))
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
    fn hub(&self) -> LibraryHub {
        let source = Arc::clone(&self.source) as Arc<dyn LibrarySource>;
        LibraryHub::new(source, self.dir.join("test.db"))
    }
}

impl Drop for Setup {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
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
    hub.keep_library("sam".to_string(), &library).await;
    assert_eq!(hub.last_library(None).await, None);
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
