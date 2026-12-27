//! Two blends for the library of the demo, made out of what its people like.

use super::dataset::{Catalog, OWNER, weighted_sample};
use super::rng::Rng;
use crate::library::model::{Blend, BlendPerson, BlendReason, BlendStory, BlendedFor};

const SONGS: usize = 50;
/// Who is in them besides the owner of the demo.
const FRIENDS: &[&[usize]] = &[&[3], &[1, 7, 9]];
const DARK: &str = "#2f2a4a";
const LIGHT: &str = "#f4d9c6";

pub struct DemoBlend {
    pub uri: String,
    pub name: String,
    people: Vec<usize>,
    pub songs: Vec<DemoBlendSong>,
}

pub struct DemoBlendSong {
    pub track: usize,
    people: Vec<(usize, BlendReason)>,
}

impl DemoBlend {
    /// With numbers of their own, so that everything else about a seed stays as it is.
    pub fn all(cat: &Catalog) -> Vec<Self> {
        let mut rng = Rng::derive(cat.seed, "blends");
        FRIENDS
            .iter()
            .map(|friends| Self::new(cat, friends, &mut rng))
            .collect()
    }

    fn new(cat: &Catalog, friends: &[usize], rng: &mut Rng) -> Self {
        let people: Vec<usize> = std::iter::once(OWNER).chain(friends.iter().copied()).collect();
        // How much somebody likes a song, next to the other songs they like.
        let likes: Vec<Vec<f64>> = people
            .iter()
            .map(|&person| {
                let affinity = &cat.people[person].affinity;
                let liked = affinity.iter().filter(|&&love| love > 0.0);
                let usual = affinity.iter().sum::<f64>() / liked.count().max(1) as f64;
                affinity.iter().map(|love| love / usual).collect()
            })
            .collect();
        let weights: Vec<f64> = (0..cat.tracks.len())
            .map(|track| likes.iter().map(|likes| likes[track].powi(2)).sum())
            .collect();
        let songs = weighted_sample(&weights, SONGS, rng)
            .into_iter()
            .map(|track| {
                let most = likes.iter().map(|likes| likes[track]).fold(0.0, f64::max);
                let reason = |love: f64| match love {
                    love if love >= most * 0.6 => Some(BlendReason::PlaysSong),
                    love if love >= most * 0.35 => Some(BlendReason::PlaysArtist),
                    _ => None,
                };
                let mut attributed: Vec<(f64, usize, BlendReason)> = people
                    .iter()
                    .zip(&likes)
                    .filter_map(|(&person, likes)| {
                        let love = likes[track];
                        Some((love, person, reason(love)?))
                    })
                    .collect();
                // Weakest on the left, who likes it most on the right, like Spotify's own order.
                attributed.sort_by(|a, b| a.0.total_cmp(&b.0));
                DemoBlendSong {
                    track,
                    people: attributed
                        .into_iter()
                        .map(|(_, person, because)| (person, because))
                        .collect(),
                }
            })
            .collect();
        let names: Vec<&str> = friends
            .iter()
            .chain([&OWNER])
            .map(|&person| cat.people[person].name.as_str())
            .collect();
        Self {
            uri: format!("spotify:playlist:{}", rng.base62_id(22)),
            name: names.join(" + "),
            people,
            songs,
        }
    }

    pub fn cover_url(&self, cat: &Catalog) -> Option<String> {
        Some(cat.track_cover_url(self.songs.first()?.track))
    }

    pub fn blended_for(&self, cat: &Catalog, song: &DemoBlendSong) -> Vec<BlendedFor> {
        song.people
            .iter()
            .map(|&(person, because)| BlendedFor {
                person: blend_person(cat, person),
                because,
            })
            .collect()
    }

    pub fn details(&self, cat: &Catalog) -> Blend {
        let taste_match = match self.people[..] {
            [one, other] => Some(taste_match(cat, one, other)),
            _ => None,
        };
        Blend {
            people: self
                .people
                .iter()
                .map(|&person| blend_person(cat, person))
                .collect(),
            taste_match,
            stories: match taste_match {
                Some(percent) => self.stories_of_two(cat, percent),
                None => self.stories_of_many(cat),
            },
        }
    }

    fn stories_of_two(&self, cat: &Catalog, percent: u8) -> Vec<BlendStory> {
        let shared = self
            .songs
            .iter()
            .find(|song| song.people.len() == 2)
            .or(self.songs.first());
        let mut stories = vec![story(
            format!("Your taste match is {percent}%"),
            Some("This is something to brag about.".to_string()),
            Some("Here is a mix of what you both play".to_string()),
        )];
        stories.extend(shared.map(|song| BlendStory {
            image_url: Some(cat.track_cover_url(song.track)),
            background: LIGHT.to_string(),
            title_color: DARK.to_string(),
            text_color: DARK.to_string(),
            ..story(
                self.name.clone(),
                Some(format!("{percent}% taste match")),
                Some(format!(
                    "The song that brings you two together is “{}”",
                    cat.tracks[song.track].name
                )),
            )
        }));
        stories
    }

    fn stories_of_many(&self, cat: &Catalog) -> Vec<BlendStory> {
        let mut matches: Vec<(u8, &str)> = self.people[1..]
            .iter()
            .map(|&friend| {
                let name = cat.people[friend].name.as_str();
                (taste_match(cat, OWNER, friend), name)
            })
            .collect();
        matches.sort_unstable();
        let mut stories = vec![story(
            "You all should start your own band".to_string(),
            Some("Who is on drums?".to_string()),
            None,
        )];
        let ends = [("highest", matches.last()), ("lowest", matches.first())];
        stories.extend(ends.into_iter().filter_map(|(end, found)| {
            let (percent, name) = found?;
            Some(story(
                format!("Your {end} taste match is {name}"),
                Some(format!("{percent}% match")),
                None,
            ))
        }));
        stories
    }
}

fn blend_person(cat: &Catalog, person: usize) -> BlendPerson {
    BlendPerson {
        uri: cat.people[person].uri.clone(),
        name: cat.people[person].name.clone(),
        image_url: Some(cat.avatar_url(person)),
    }
}

/// From the angle between what two people like. Friends never hear that they have nothing in common.
fn taste_match(cat: &Catalog, one: usize, other: usize) -> u8 {
    let (one, other) = (&cat.people[one].affinity, &cat.people[other].affinity);
    let dot = |a: &[f64], b: &[f64]| a.iter().zip(b).map(|(a, b)| a * b).sum::<f64>();
    let alike = dot(one, other) / (dot(one, one) * dot(other, other)).sqrt().max(f64::MIN_POSITIVE);
    (55.0 + 45.0 * alike.clamp(0.0, 1.0)).round() as u8
}

fn story(title: String, subtitle: Option<String>, body: Option<String>) -> BlendStory {
    BlendStory {
        title,
        subtitle,
        body,
        image_url: None,
        background: DARK.to_string(),
        title_color: LIGHT.to_string(),
        text_color: LIGHT.to_string(),
    }
}
