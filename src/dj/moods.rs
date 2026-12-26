//! Moods: requests for the DJ that are kept, each one a record in its own color or with a picture.
//!
//! There are a few to begin with. The first change takes them over, and from then on they are like
//! all the others.

use std::io::Cursor;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{ImageReader, Limits};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::{GONE, MAX_WORDS};
use crate::library::LibraryError;

const MAX_MOODS: usize = 60;
const MAX_NAME: usize = 60;
/// The page makes pictures small before it sends them.
const MAX_PICTURE_BYTES: usize = 1_500_000;
const MAX_PICTURE_SIDE: u32 = 4_000;
/// Sharp on the largest record on the page.
const PICTURE_SIDE: u32 = 512;
const PICTURE_QUALITY: u8 = 86;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Mood {
    pub id: String,
    pub name: String,
    /// What the DJ is asked for.
    pub words: String,
    /// Of the record, as `#rrggbb`.
    pub color: String,
    /// Of the paper in the middle.
    pub label: String,
    /// Printed on the whole record.
    pub picture: Option<String>,
}

/// A mood as somebody wrote it.
#[derive(Debug, Clone, Deserialize)]
pub struct MoodForm {
    /// Without one it is a new mood.
    pub id: Option<String>,
    pub name: String,
    pub words: String,
    pub color: String,
    pub label: String,
    /// The name of the one it has, or a new one as a `data:` address.
    pub picture: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewPicture {
    pub id: String,
    pub jpeg: Vec<u8>,
}

const READY: [(&str, &str, &str, &str, &str); 7] = [
    ("night-drive", "Night drive", "Late night drive. Calm synths, getting faster little by little.", "#4a1a7a", "#ff8a3d"),
    ("workout", "Workout", "Hard rap for lifting. No slow songs.", "#d4301f", "#ffd93d"),
    ("sunday-morning", "Sunday morning", "Soft and sunny, for coffee.", "#e8dbb9", "#3a78d0"),
    ("dinner", "Dinner with friends", "Easy soul and old favorites everybody knows.", "#e39a26", "#8c1f45"),
    ("pre-party", "Pre-party", "Loud pop from the 2000s.", "#d8327f", "#35e3d4"),
    ("rainy-day", "Rainy day", "Slow guitars and shoegaze.", "#4d6076", "#a7d6ff"),
    ("deep-focus", "Deep focus", "Instrumental only, steady, nothing that pulls me out.", "#0f5a56", "#e6f3c5"),
];

/// The ones everybody has to begin with.
pub fn ready_made() -> Vec<Mood> {
    READY
        .iter()
        .map(|(id, name, words, color, label)| Mood {
            id: id.to_string(),
            name: name.to_string(),
            words: words.to_string(),
            color: color.to_string(),
            label: label.to_string(),
            picture: None,
        })
        .collect()
}

/// Puts a new mood in front of the others, or changes one that is there. Tells how it is now.
pub fn save(moods: &mut Vec<Mood>, form: MoodForm, picture: Option<String>) -> Result<Mood, LibraryError> {
    let name = form.name.split_whitespace().collect::<Vec<_>>().join(" ");
    let words = form.words.trim().to_string();
    if name.is_empty() {
        return Err(LibraryError::InvalidInput("Give the mood a name"));
    }
    if name.chars().count() > MAX_NAME {
        return Err(LibraryError::InvalidInput("This name is too long"));
    }
    check_words(&words)?;
    let mut mood = Mood {
        id: String::new(),
        name,
        words,
        color: color(&form.color)?,
        label: color(&form.label)?,
        picture,
    };
    match form.id {
        Some(id) => {
            let place = moods.iter_mut().find(|mood| mood.id == id).ok_or(GONE)?;
            mood.id = id;
            *place = mood.clone();
        }
        None => {
            if moods.len() >= MAX_MOODS {
                return Err(LibraryError::InvalidInput("There are too many moods. Delete one first"));
            }
            let mut number = chrono::Utc::now().timestamp_millis();
            while moods.iter().any(|mood| mood.id == format!("mood-{number}")) {
                number += 1;
            }
            mood.id = format!("mood-{number}");
            moods.insert(0, mood.clone());
        }
    }
    Ok(mood)
}

pub fn check_words(words: &str) -> Result<(), LibraryError> {
    if words.is_empty() {
        return Err(LibraryError::InvalidInput("Tell the DJ what to play"));
    }
    if words.chars().count() > MAX_WORDS {
        return Err(LibraryError::InvalidInput("This is too long for the DJ. Say it shorter"));
    }
    Ok(())
}

fn color(text: &str) -> Result<String, LibraryError> {
    let digits = text.strip_prefix('#').unwrap_or_default();
    if digits.len() == 6 && digits.bytes().all(|digit| digit.is_ascii_hexdigit()) {
        Ok(text.to_ascii_lowercase())
    } else {
        Err(LibraryError::InvalidInput("This is not a color"))
    }
}

/// Cuts a picture to a square and makes it small. It takes a moment, so not on a thread that
/// answers requests.
pub fn read_picture(address: &str) -> Result<NewPicture, LibraryError> {
    const UNREADABLE: LibraryError =
        LibraryError::InvalidInput("bside could not read this picture. Try another one");
    let (_, data) = address
        .strip_prefix("data:image/")
        .and_then(|rest| rest.split_once(";base64,"))
        .ok_or(UNREADABLE)?;
    if data.len() / 4 * 3 > MAX_PICTURE_BYTES {
        return Err(LibraryError::InvalidInput("This picture is too large"));
    }
    let bytes = STANDARD.decode(data).map_err(|_| UNREADABLE)?;
    let mut reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|_| UNREADABLE)?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_PICTURE_SIDE);
    limits.max_image_height = Some(MAX_PICTURE_SIDE);
    reader.limits(limits);
    let picture = reader.decode().map_err(|_| UNREADABLE)?;
    let side = picture.width().min(picture.height()).min(PICTURE_SIDE);
    let square = picture.resize_to_fill(side, side, FilterType::Triangle).to_rgb8();
    let mut jpeg = Vec::new();
    JpegEncoder::new_with_quality(&mut jpeg, PICTURE_QUALITY)
        .encode_image(&square)
        .map_err(|_| UNREADABLE)?;
    let id = Sha256::digest(&jpeg)
        .iter()
        .take(12)
        .map(|byte| format!("{byte:02x}"))
        .collect();
    Ok(NewPicture { id, jpeg })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn form(name: &str) -> MoodForm {
        MoodForm {
            id: None,
            name: name.to_string(),
            words: " Slow jazz ".to_string(),
            color: "#AABBCC".to_string(),
            label: "#010203".to_string(),
            picture: None,
        }
    }

    #[test]
    fn a_new_mood_comes_first_and_a_changed_one_stays_where_it_is() {
        let mut moods = ready_made();
        let new = save(&mut moods, form("  Late   night "), None).expect("save");
        assert_eq!((new.name.as_str(), new.words.as_str()), ("Late night", "Slow jazz"));
        assert_eq!(new.color, "#aabbcc");
        assert_eq!(moods[0], new);
        assert_eq!(moods.len(), 8);

        let other = save(&mut moods, form("Late night"), None).expect("save");
        assert_ne!(other.id, new.id);

        let changed = MoodForm { id: Some("rainy-day".to_string()), ..form("Storm") };
        let place = moods.iter().position(|mood| mood.id == "rainy-day");
        let storm = save(&mut moods, changed, Some("cat".to_string())).expect("change");
        assert_eq!(storm.picture.as_deref(), Some("cat"));
        assert_eq!(moods.iter().position(|mood| mood.name == "Storm"), place);
    }

    #[test]
    fn a_mood_needs_a_name_and_words() {
        let mut moods = Vec::new();
        assert!(save(&mut moods, form(" "), None).is_err());
        assert!(save(&mut moods, form(&"x".repeat(61)), None).is_err());
        assert!(save(&mut moods, MoodForm { words: " ".into(), ..form("a") }, None).is_err());
        assert!(save(&mut moods, MoodForm { words: "я".repeat(MAX_WORDS + 1), ..form("a") }, None).is_err());
        assert!(save(&mut moods, MoodForm { color: "red".into(), ..form("a") }, None).is_err());
        assert!(save(&mut moods, MoodForm { id: Some("gone".into()), ..form("a") }, None).is_err());
        assert!(moods.is_empty());
        for number in 0..MAX_MOODS {
            save(&mut moods, form(&number.to_string()), None).expect("room for it");
        }
        assert!(save(&mut moods, form("one more"), None).is_err());
    }

    #[test]
    fn a_picture_becomes_a_small_square() {
        let mut png = Cursor::new(Vec::new());
        image::RgbImage::from_pixel(900, 600, image::Rgb([200, 30, 30]))
            .write_to(&mut png, image::ImageFormat::Png)
            .expect("png");
        let address = format!("data:image/png;base64,{}", STANDARD.encode(png.into_inner()));
        let picture = read_picture(&address).expect("read");
        let small = image::load_from_memory(&picture.jpeg).expect("jpeg");
        assert_eq!((small.width(), small.height()), (512, 512));
        assert_eq!(picture.id.len(), 24);
        assert_eq!(read_picture(&address).expect("read").id, picture.id);

        for bad in ["", "https://example.com/a.png", "data:image/png;base64,AAAA", "data:text/html;base64,AAAA"] {
            assert!(read_picture(bad).is_err(), "{bad}");
        }
    }
}
