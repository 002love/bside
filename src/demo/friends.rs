//! Two made-up friends who come to every Jam the demo starts on its own relay.
//!
//! They come through the relay like everyone else. No Spotify plays for them, so they only say
//! that they are in sync.

use std::sync::Arc;
use std::time::Duration;

use tokio::sync::watch;
use tokio::task::JoinSet;
use tokio::time::Instant;

use crate::jam::follow::Sync;
use crate::jam::{JamManager, JamRole, RoomNow};
use crate::party::GuestTrackMetadataHint;
use crate::party::jam::JamAct;
use crate::web::relay::party::member::{RoomClient, RoomEvent, RoomLink};

use super::dataset::{Catalog, weighted_sample};
use super::rng::Rng;

/// Who comes, and after how long.
const FRIENDS: [(usize, Duration); 2] = [
    (1, Duration::from_millis(2_500)),
    (3, Duration::from_millis(6_000)),
];
const TUNING_IN: Duration = Duration::from_secs(2);
const REPORT_EVERY: Duration = Duration::from_secs(20);
const FIRST_SONG_AFTER: Duration = Duration::from_secs(4);
const SONG_EVERY: Duration = Duration::from_secs(75);
/// They leave some of the queue to others.
const ENOUGH_SONGS: usize = 3;

/// Sends the friends to every Jam that starts, until `shutdown`.
pub async fn come_along(
    jam: Arc<JamManager>,
    catalog: Arc<Catalog>,
    relay_url: String,
    mut shutdown: watch::Receiver<bool>,
) {
    let mut parties = jam.party().subscribe_guest_updates();
    let mut there: Option<RoomLink> = None;
    let mut friends = JoinSet::new();
    loop {
        let state = jam.state().await;
        let link = state.link.filter(|_| state.role == JamRole::Host);
        let link = link.and_then(|link| RoomLink::parse(&link));
        let link = link.filter(|link| link.relay_url == relay_url);
        if link != there {
            friends.abort_all();
            for (person, delay) in FRIENDS {
                let Some(link) = link.clone() else { break };
                let person_name = catalog.people[person].name.clone();
                let mut rng = Rng::derive(catalog.seed, &format!("jam-{person}"));
                let songs = weighted_sample(&catalog.people[person].affinity, 30, &mut rng);
                let songs = songs
                    .into_iter()
                    .map(|song| catalog.tracks[song].uri.clone());
                let songs: Vec<String> = songs.collect();
                friends.spawn(async move {
                    tokio::time::sleep(delay).await;
                    listen(link, &person_name, songs).await
                });
            }
            there = link;
        }
        tokio::select! {
            _ = parties.recv() => {}
            // Also how the end of a Jam shows.
            Some(_) = friends.join_next() => {}
            _ = shutdown.wait_for(|is_over| *is_over) => return,
        }
    }
}

/// Returns once the Jam is over.
async fn listen(link: RoomLink, name: &str, songs: Vec<String>) -> Option<()> {
    let client = RoomClient::new(link).ok()?;
    client.join(name, None).await.ok()?;
    let mut events = client.watch().await.ok()?;
    let mut room: Option<RoomNow> = None;
    let mut songs = songs.into_iter();
    let since = Instant::now();
    let mut next_song_at = since + FIRST_SONG_AFTER;
    let mut said: Option<(Sync, Instant)> = None;
    let mut timer = tokio::time::interval(Duration::from_secs(1));
    loop {
        tokio::select! {
            event = events.next() => match event? {
                RoomEvent::Room(now) => room = Some(*now),
                RoomEvent::Over => return None,
                RoomEvent::You(_) | RoomEvent::HostAway => {}
            },
            _ = timer.tick() => {}
        }
        let Some(room) = &room else { continue };
        let sync = match (&room.track, room.is_playing) {
            (None, _) => Sync::Waiting,
            (Some(_), false) => Sync::Paused,
            (Some(_), true) if since.elapsed() < TUNING_IN => Sync::CatchingUp,
            (Some(_), true) => Sync::InSync,
        };
        if said.is_none_or(|(said, at)| said != sync || at.elapsed() > REPORT_EVERY) {
            client.act(JamAct::Listening(sync)).await.ok()?;
            said = Some((sync, Instant::now()));
        }
        let waiting = room.songs.iter().filter(|song| !song.is_playing).count();
        if Instant::now() >= next_song_at && waiting < ENOUGH_SONGS {
            next_song_at = Instant::now() + SONG_EVERY;
            let hint = GuestTrackMetadataHint::default();
            // Somebody else may have added it already.
            let _ = client.queue(&songs.next()?, hint, false).await;
        }
    }
}
