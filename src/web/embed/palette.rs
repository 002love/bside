//! Colours for the embed cards: reading them off cover art and keeping them legible and apart.

use std::collections::HashMap;
use std::io::Cursor;

use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{DynamicImage, ImageReader, Limits, RgbImage};

use super::svg::EmbedTheme;

/// Swatches read off a cover.
const PALETTE_SIZE: usize = 6;
/// Clusters closer than this look like one colour and are merged.
const MERGE_DISTANCE: f32 = 0.055;
/// Two artists closer than this are hard to tell apart in the legend.
const DISTINCT_DISTANCE: f32 = 0.13;
/// Below this a colour reads as grey, whatever its hue.
const MIN_HUE_CHROMA: f32 = 0.035;
/// The thumbnail is drawn at 18 px, so this stays sharp at 3x.
const THUMBNAIL_PX: u32 = 54;
const MAX_COVER_SIDE_PX: u32 = 4_096;
const MAX_DECODE_BYTES: u64 = 96 * 1024 * 1024;

/// Used when an artist's own cover has no colour left that stands apart.
const SPARE_COLORS: [&str; 10] = [
    "#f99e29", "#4b86b4", "#dc1364", "#7fbf00", "#8b6fd6", "#1fa39a", "#d9552b", "#b9946a",
    "#e6c229", "#5a7a4c",
];

type Rgb = (u8, u8, u8);

/// One colour of a cover and the part of its area it fills (`0.0..=1.0`).
#[derive(Debug, Clone, PartialEq)]
pub struct Swatch {
    pub hex: String,
    pub share: f32,
}

/// What the cards need from a decoded cover.
#[derive(Debug, Clone)]
pub struct CoverColors {
    /// Largest area first.
    pub palette: Vec<Swatch>,
    pub accent_hex: String,
    pub thumbnail_jpeg: Vec<u8>,
}

/// Validates and normalizes an optional 6-digit hex color (with or without leading `#`).
pub fn sanitize_hex_color(raw: &str) -> Option<String> {
    let trimmed = raw.trim().strip_prefix('#').unwrap_or(raw.trim());
    if trimmed.len() == 6 && trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        Some(format!("#{}", trimmed.to_ascii_lowercase()))
    } else {
        None
    }
}

fn fnv1a_bytes(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        hash ^= u64::from(b);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    hash
}

fn rgb_to_hsl(r: u8, g: u8, b: u8) -> (f64, f64, f64) {
    let rn = f64::from(r) / 255.0;
    let gn = f64::from(g) / 255.0;
    let bn = f64::from(b) / 255.0;
    let max = rn.max(gn).max(bn);
    let min = rn.min(gn).min(bn);
    let l = (max + min) / 2.0;

    if (max - min).abs() < f64::EPSILON {
        return (0.0, 0.0, l);
    }

    let d = max - min;
    let s = if l > 0.5 {
        d / (2.0 - max - min)
    } else {
        d / (max + min)
    };
    let h = if (max - rn).abs() < f64::EPSILON {
        (gn - bn) / d + if gn < bn { 6.0 } else { 0.0 }
    } else if (max - gn).abs() < f64::EPSILON {
        (bn - rn) / d + 2.0
    } else {
        (rn - gn) / d + 4.0
    };
    (h * 60.0, s, l)
}

fn hsl_to_hex(h: f64, s: f64, l: f64) -> String {
    let hn = ((h % 360.0) + 360.0) % 360.0;
    let c = (1.0 - (2.0 * l - 1.0).abs()) * s;
    let x = c * (1.0 - ((hn / 60.0) % 2.0 - 1.0).abs());
    let m = l - c / 2.0;

    let (rp, gp, bp) = if hn < 60.0 {
        (c, x, 0.0)
    } else if hn < 120.0 {
        (x, c, 0.0)
    } else if hn < 180.0 {
        (0.0, c, x)
    } else if hn < 240.0 {
        (0.0, x, c)
    } else if hn < 300.0 {
        (x, 0.0, c)
    } else {
        (c, 0.0, x)
    };

    let r = ((rp + m) * 255.0).round().clamp(0.0, 255.0) as u8;
    let g = ((gp + m) * 255.0).round().clamp(0.0, 255.0) as u8;
    let b = ((bp + m) * 255.0).round().clamp(0.0, 255.0) as u8;
    format!("#{r:02x}{g:02x}{b:02x}")
}

fn parse_hex_rgb(hex: &str) -> Option<(u8, u8, u8)> {
    let clean = hex.trim().strip_prefix('#').unwrap_or(hex.trim());
    if clean.len() != 6 {
        return None;
    }
    let r = u8::from_str_radix(&clean[0..2], 16).ok()?;
    let g = u8::from_str_radix(&clean[2..4], 16).ok()?;
    let b = u8::from_str_radix(&clean[4..6], 16).ok()?;
    Some((r, g, b))
}

/// Tunes a raw RGB accent color so it stays vivid and legible on either dark or light surfaces.
pub fn tune_accent_for_theme(hex: &str, theme: EmbedTheme) -> String {
    let Some((r, g, b)) = parse_hex_rgb(hex) else {
        return default_accent_hex(theme).to_string();
    };
    let (h, s, l) = rgb_to_hsl(r, g, b);
    if s < 0.08 {
        return match theme {
            EmbedTheme::Dark => "#d4d4dc".to_string(),
            EmbedTheme::Light => "#3f3f46".to_string(),
        };
    }
    match theme {
        EmbedTheme::Dark => {
            let ns = (s * 1.15).clamp(0.58, 0.90);
            let nl = l.clamp(0.58, 0.68);
            hsl_to_hex(h, ns, nl)
        }
        EmbedTheme::Light => {
            let ns = (s * 1.10).clamp(0.55, 0.88);
            let nl = l.clamp(0.38, 0.48);
            hsl_to_hex(h, ns, nl)
        }
    }
}

pub fn default_accent_hex(theme: EmbedTheme) -> &'static str {
    match theme {
        EmbedTheme::Dark => "#e88b5a",
        EmbedTheme::Light => "#c95b2a",
    }
}

/// Picks the most vivid hex color found inside an SVG cover image.
pub fn extract_accent_from_svg(svg_text: &str) -> Option<String> {
    let bytes = svg_text.as_bytes();
    let mut best: Option<(f64, u8, u8, u8)> = None;
    let mut i = 0;
    while i + 7 <= bytes.len() {
        if bytes[i] == b'#' {
            let slice = &bytes[i + 1..i + 7];
            let next_is_hex = bytes.get(i + 7).is_some_and(u8::is_ascii_hexdigit);
            if !next_is_hex && slice.iter().all(u8::is_ascii_hexdigit) {
                if let Ok(hex_str) = std::str::from_utf8(slice)
                    && let Some((r, g, b)) = parse_hex_rgb(hex_str)
                {
                    let (_, s, l) = rgb_to_hsl(r, g, b);
                    if s >= 0.25 && (0.18..=0.84).contains(&l) {
                        let lightness_score = 1.0 - ((l - 0.54).abs() * 1.4).min(0.9);
                        let score = s * 0.72 + lightness_score * 0.28;
                        if best.is_none_or(|(prev, _, _, _)| score > prev) {
                            best = Some((score, r, g, b));
                        }
                    }
                }
                i += 7;
                continue;
            }
        }
        i += 1;
    }
    best.map(|(_, r, g, b)| format!("#{r:02x}{g:02x}{b:02x}"))
}

/// Derives a rich, consistent dynamic accent color from cover bytes or a track/artist seed.
pub fn accent_from_seed(seed_bytes: &[u8]) -> String {
    const CURATED_HUES: [f64; 12] = [
        18.0, 345.0, 212.0, 152.0, 268.0, 36.0, 188.0, 326.0, 128.0, 242.0, 8.0, 168.0,
    ];
    if seed_bytes.is_empty() {
        return "#e88b5a".to_string();
    }
    let h = fnv1a_bytes(seed_bytes);
    let base_hue = CURATED_HUES[(h as usize) % CURATED_HUES.len()];
    let jitter = (((h >> 8) % 21) as f64) - 10.0;
    hsl_to_hex(base_hue + jitter, 0.76, 0.62)
}

fn to_hex((r, g, b): Rgb) -> String {
    format!("#{r:02x}{g:02x}{b:02x}")
}

fn linear(channel: u8) -> f32 {
    let c = f32::from(channel) / 255.0;
    if c <= 0.040_45 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}

fn oklab((r, g, b): Rgb) -> [f32; 3] {
    let (r, g, b) = (linear(r), linear(g), linear(b));
    let l = (0.412_221_46 * r + 0.536_332_55 * g + 0.051_445_995 * b).cbrt();
    let m = (0.211_903_5 * r + 0.680_699_5 * g + 0.107_396_96 * b).cbrt();
    let s = (0.088_302_46 * r + 0.281_718_85 * g + 0.629_978_7 * b).cbrt();
    [
        0.210_454_26 * l + 0.793_617_8 * m - 0.004_072_047 * s,
        1.977_998_5 * l - 2.428_592_2 * m + 0.450_593_7 * s,
        0.025_904_037 * l + 0.782_771_77 * m - 0.808_675_77 * s,
    ]
}

/// Back to sRGB, or `None` when no screen colour matches.
fn from_oklab([l, a, b]: [f32; 3]) -> Option<Rgb> {
    let lms = [
        l + 0.396_337_78 * a + 0.215_803_76 * b,
        l - 0.105_561_346 * a - 0.063_854_17 * b,
        l - 0.089_484_18 * a - 1.291_485_5 * b,
    ]
    .map(|v| v * v * v);
    let channel = |r: f32, g: f32, b: f32| {
        let c = r * lms[0] + g * lms[1] + b * lms[2];
        if !(-0.002..=1.002).contains(&c) {
            return None;
        }
        let c = c.clamp(0.0, 1.0);
        let encoded = if c <= 0.003_130_8 {
            c * 12.92
        } else {
            1.055 * c.powf(1.0 / 2.4) - 0.055
        };
        Some((encoded * 255.0).round() as u8)
    };
    Some((
        channel(4.076_741_7, -3.307_711_6, 0.230_969_94)?,
        channel(-1.268_438, 2.609_757_4, -0.341_319_38)?,
        channel(-0.004_196_086_3, -0.703_418_6, 1.707_614_7)?,
    ))
}

fn distance(a: [f32; 3], b: [f32; 3]) -> f32 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt()
}

fn chroma(lab: [f32; 3]) -> f32 {
    lab[1].hypot(lab[2])
}

fn luminance((r, g, b): Rgb) -> f32 {
    0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}

fn contrast(a: Rgb, b: Rgb) -> f32 {
    let (a, b) = (luminance(a), luminance(b));
    (a.max(b) + 0.05) / (a.min(b) + 0.05)
}

/// Moves a cover colour just far enough from GitHub's page background to be seen on it.
pub fn visible_on_page(hex: &str, theme: EmbedTheme) -> String {
    let Some(rgb) = parse_hex_rgb(hex) else {
        return default_accent_hex(theme).to_string();
    };
    let (page, wanted, step) = match theme {
        EmbedTheme::Dark => ((0x0d, 0x11, 0x17), 3.6, 0.01),
        EmbedTheme::Light => ((0xff, 0xff, 0xff), 1.9, -0.01),
    };
    let (h, s, mut l) = rgb_to_hsl(rgb.0, rgb.1, rgb.2);
    let mut current = rgb;
    while contrast(current, page) < wanted && (0.0..=1.0).contains(&(l + step)) {
        l += step;
        current = parse_hex_rgb(&hsl_to_hex(h, s, l)).unwrap_or(current);
    }
    to_hex(current)
}

/// Decodes a JPEG or PNG cover. `None` for other formats, broken or oversized files.
pub fn read_cover(bytes: &[u8]) -> Option<CoverColors> {
    let mut reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .ok()?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_COVER_SIDE_PX);
    limits.max_image_height = Some(MAX_COVER_SIDE_PX);
    limits.max_alloc = Some(MAX_DECODE_BYTES);
    reader.limits(limits);
    let cover = reader.decode().ok()?;

    let sample = cover.thumbnail_exact(64, 64).to_rgb8();
    let palette = palette_of(&sample);
    let accent_hex = most_vivid(&palette)?;

    let thumbnail = cover.resize_to_fill(THUMBNAIL_PX, THUMBNAIL_PX, FilterType::Triangle);
    let mut thumbnail_jpeg = Vec::with_capacity(2_048);
    DynamicImage::ImageRgb8(thumbnail.to_rgb8())
        .write_with_encoder(JpegEncoder::new_with_quality(&mut thumbnail_jpeg, 82))
        .ok()?;
    Some(CoverColors {
        palette,
        accent_hex,
        thumbnail_jpeg,
    })
}

/// Weighted k-means over a coarse histogram. Deterministic, so a cover always looks the same.
fn palette_of(image: &RgbImage) -> Vec<Swatch> {
    let mut bins: HashMap<u16, ([u32; 3], u32)> = HashMap::new();
    for pixel in image.pixels() {
        let [r, g, b] = pixel.0;
        let key = (u16::from(r >> 4) << 8) | (u16::from(g >> 4) << 4) | u16::from(b >> 4);
        let bin = bins.entry(key).or_default();
        for (sum, channel) in bin.0.iter_mut().zip([r, g, b]) {
            *sum += u32::from(channel);
        }
        bin.1 += 1;
    }
    let mut points: Vec<(Rgb, [f32; 3], f32, u16)> = bins
        .into_iter()
        .map(|(key, (sum, n))| {
            let rgb = ((sum[0] / n) as u8, (sum[1] / n) as u8, (sum[2] / n) as u8);
            (rgb, oklab(rgb), n as f32, key)
        })
        .collect();
    points.sort_by(|a, b| b.2.total_cmp(&a.2).then_with(|| a.3.cmp(&b.3)));
    let total: f32 = points.iter().map(|p| p.2).sum();
    let Some(first) = points.first() else {
        return Vec::new();
    };

    // Spread the starting centres: far from the ones taken, but not on a stray pixel.
    let mut centers = vec![first.1];
    while centers.len() < PALETTE_SIZE {
        let next = points
            .iter()
            .map(|p| {
                let nearest = centers
                    .iter()
                    .map(|c| distance(p.1, *c))
                    .fold(f32::MAX, f32::min);
                (nearest * nearest * p.2.sqrt(), p.1)
            })
            .max_by(|a, b| a.0.total_cmp(&b.0));
        match next {
            Some((score, lab)) if score > 0.0 => centers.push(lab),
            _ => break,
        }
    }

    let nearest = |lab: [f32; 3], centers: &[[f32; 3]]| {
        (0..centers.len())
            .min_by(|&a, &b| distance(lab, centers[a]).total_cmp(&distance(lab, centers[b])))
            .unwrap_or(0)
    };
    for _ in 0..12 {
        let mut sums = vec![([0f32; 3], 0f32); centers.len()];
        for (_, lab, weight, _) in &points {
            let sum = &mut sums[nearest(*lab, &centers)];
            for (total, value) in sum.0.iter_mut().zip(lab) {
                *total += value * weight;
            }
            sum.1 += weight;
        }
        for (center, (sum, weight)) in centers.iter_mut().zip(sums) {
            if weight > 0.0 {
                *center = sum.map(|v| v / weight);
            }
        }
    }

    let mut clusters: Vec<([f32; 3], f32)> = vec![([0.0; 3], 0.0); centers.len()];
    for ((r, g, b), lab, weight, _) in &points {
        let cluster = &mut clusters[nearest(*lab, &centers)];
        for (total, value) in cluster.0.iter_mut().zip([*r, *g, *b]) {
            *total += f32::from(value) * weight;
        }
        cluster.1 += weight;
    }
    clusters.retain(|(_, weight)| *weight > 0.0);

    let mean = |(sum, weight): &([f32; 3], f32)| -> Rgb {
        let channel = |i: usize| (sum[i] / weight).round().clamp(0.0, 255.0) as u8;
        (channel(0), channel(1), channel(2))
    };
    loop {
        let close = (0..clusters.len())
            .flat_map(|a| (a + 1..clusters.len()).map(move |b| (a, b)))
            .find(|&(a, b)| {
                distance(oklab(mean(&clusters[a])), oklab(mean(&clusters[b]))) < MERGE_DISTANCE
            });
        let Some((a, b)) = close else { break };
        let (sum, weight) = clusters.swap_remove(b);
        for (total, value) in clusters[a].0.iter_mut().zip(sum) {
            *total += value;
        }
        clusters[a].1 += weight;
    }

    clusters.sort_by(|a, b| b.1.total_cmp(&a.1));
    clusters
        .iter()
        .map(|cluster| Swatch {
            hex: to_hex(mean(cluster)),
            share: cluster.1 / total,
        })
        .collect()
}

/// How well a swatch stands for the whole cover: colourful first, then large.
fn presence(swatch: &Swatch) -> f32 {
    let color = parse_hex_rgb(&swatch.hex).map_or(0.0, |rgb| chroma(oklab(rgb)));
    swatch.share.sqrt() * (color + 0.02)
}

fn most_vivid(palette: &[Swatch]) -> Option<String> {
    palette
        .iter()
        .max_by(|a, b| presence(a).total_cmp(&presence(b)))
        .map(|s| s.hex.clone())
}

/// Turns the hue of a cover colour into one that works as a legend key: never grey, and light
/// enough for the page. `None` if the colour is too close to grey to have a hue.
fn legend_color(lab: [f32; 3], theme: EmbedTheme) -> Option<Rgb> {
    let strength = chroma(lab);
    if strength < MIN_HUE_CHROMA {
        return None;
    }
    let lightness = match theme {
        EmbedTheme::Dark => lab[0].clamp(0.62, 0.82),
        EmbedTheme::Light => lab[0].clamp(0.52, 0.76),
    };
    let mut wanted = strength.clamp(0.115, 0.21);
    loop {
        let scale = wanted / strength;
        // Some hues cannot be this strong on a screen; fade until they can.
        if let Some(rgb) = from_oklab([lightness, lab[1] * scale, lab[2] * scale]) {
            return Some(rgb);
        }
        wanted -= 0.005;
        if wanted <= 0.0 {
            return None;
        }
    }
}

/// Picks one colour per artist, in order, so that no two are easily confused.
///
/// Each artist gets the strongest colour of their own cover that is still free, and a spare one
/// when the cover has nothing left to offer. Spares start from the artist's name, so cards that
/// count different things tend to agree. The choice does not depend on the theme, so an artist
/// keeps the same hue in both versions of a README image.
pub fn distinct_colors(artists: &[(&str, &[Swatch])], theme: EmbedTheme) -> Vec<String> {
    let key = |lab: [f32; 3]| legend_color(lab, EmbedTheme::Dark).map(oklab);
    let spares: Vec<[f32; 3]> = SPARE_COLORS
        .iter()
        .filter_map(|hex| parse_hex_rgb(hex))
        .map(oklab)
        .collect();
    let mut taken: Vec<[f32; 3]> = Vec::new();
    artists
        .iter()
        .map(|(name, palette)| {
            let room = |lab: &[f32; 3]| {
                key(*lab).map_or(0.0, |lab| {
                    taken
                        .iter()
                        .map(|t| distance(lab, *t))
                        .fold(f32::MAX, f32::min)
                })
            };
            let mut own: Vec<&Swatch> = palette.iter().collect();
            own.sort_by(|a, b| presence(b).total_cmp(&presence(a)));
            let picked = own
                .into_iter()
                .filter_map(|swatch| parse_hex_rgb(&swatch.hex))
                .map(oklab)
                .find(|lab| room(lab) >= DISTINCT_DISTANCE)
                .or_else(|| {
                    // The first spare that stands apart, or the best of a crowded lot.
                    let start = fnv1a_bytes(name.as_bytes()) as usize % spares.len();
                    let mut from_name = spares[start..].iter().chain(&spares[..start]);
                    let free = from_name.find(|lab| room(lab) >= DISTINCT_DISTANCE);
                    free.or_else(|| spares.iter().max_by(|a, b| room(a).total_cmp(&room(b))))
                        .copied()
                });
            taken.extend(picked.and_then(key));
            picked
                .and_then(|lab| legend_color(lab, theme))
                .map_or_else(|| default_accent_hex(theme).to_string(), to_hex)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgb as Pixel;

    fn cover(paint: impl Fn(u32, u32) -> [u8; 3]) -> Vec<u8> {
        let image = RgbImage::from_fn(120, 120, |x, y| Pixel(paint(x, y)));
        let mut jpeg = Vec::new();
        DynamicImage::ImageRgb8(image)
            .write_with_encoder(JpegEncoder::new_with_quality(&mut jpeg, 92))
            .unwrap();
        jpeg
    }

    fn close(hex: &str, wanted: Rgb) -> bool {
        distance(oklab(parse_hex_rgb(hex).unwrap()), oklab(wanted)) < 0.04
    }

    #[test]
    fn cover_colors_come_from_the_picture_with_their_area() {
        // Two thirds dark grey, one third orange.
        let jpeg = cover(|_, y| if y < 80 { [40, 40, 44] } else { [240, 140, 30] });
        let colors = read_cover(&jpeg).expect("decode");

        assert!(
            close(&colors.palette[0].hex, (40, 40, 44)),
            "{:?}",
            colors.palette
        );
        assert!(
            (colors.palette[0].share - 0.66).abs() < 0.05,
            "{:?}",
            colors.palette
        );
        assert!(
            close(&colors.accent_hex, (240, 140, 30)),
            "{}",
            colors.accent_hex
        );
        let shares: f32 = colors.palette.iter().map(|s| s.share).sum();
        assert!((shares - 1.0).abs() < 0.01);

        let thumbnail = image::load_from_memory(&colors.thumbnail_jpeg).expect("thumbnail");
        assert_eq!(
            (thumbnail.width(), thumbnail.height()),
            (THUMBNAIL_PX, THUMBNAIL_PX)
        );
        assert!(colors.thumbnail_jpeg.len() < 6_000);
    }

    #[test]
    fn broken_or_foreign_files_are_not_a_cover() {
        assert!(read_cover(b"").is_none());
        assert!(read_cover(b"<svg xmlns='http://www.w3.org/2000/svg'/>").is_none());
        let jpeg = cover(|_, _| [10, 200, 90]);
        assert!(read_cover(&jpeg[..40]).is_none());
    }

    fn swatches(colors: &[(&str, f32)]) -> Vec<Swatch> {
        colors
            .iter()
            .map(|(hex, share)| Swatch {
                hex: hex.to_string(),
                share: *share,
            })
            .collect()
    }

    fn named(palettes: &[Vec<Swatch>]) -> Vec<(&str, &[Swatch])> {
        ["A", "B", "C", "D", "E", "F"]
            .into_iter()
            .zip(palettes.iter().map(Vec::as_slice))
            .collect()
    }

    #[test]
    fn artists_get_distinct_colors_and_never_grey() {
        let palettes = [
            swatches(&[("#f99e29", 0.8), ("#2f6fb0", 0.2)]),
            swatches(&[("#f99e29", 0.8), ("#2f6fb0", 0.2)]),
            swatches(&[("#f89d28", 1.0)]),
            swatches(&[("#101010", 0.7), ("#e8e8e8", 0.3)]),
            swatches(&[("#000000", 1.0)]),
            Vec::new(),
        ];
        for theme in [EmbedTheme::Dark, EmbedTheme::Light] {
            let colors: Vec<[f32; 3]> = distinct_colors(&named(&palettes), theme)
                .iter()
                .map(|hex| oklab(parse_hex_rgb(hex).unwrap()))
                .collect();
            assert_eq!(colors.len(), palettes.len());
            for (i, a) in colors.iter().enumerate() {
                assert!(chroma(*a) >= 0.08, "{i} is grey on {theme:?}");
                for (j, b) in colors.iter().enumerate().skip(i + 1) {
                    assert!(distance(*a, *b) >= 0.09, "{i} and {j} on {theme:?}");
                }
            }
        }
        let dark = distinct_colors(&named(&palettes), EmbedTheme::Dark);
        assert!(close(&dark[0], (0xf9, 0x9e, 0x29)), "{dark:?}");
    }

    #[test]
    fn an_artist_keeps_the_same_hue_on_both_themes() {
        let palettes = [
            swatches(&[("#5b1a2b", 0.6), ("#e6d8c8", 0.4)]),
            swatches(&[("#23304a", 0.9), ("#dc1364", 0.1)]),
        ];
        let dark = distinct_colors(&named(&palettes), EmbedTheme::Dark);
        let light = distinct_colors(&named(&palettes), EmbedTheme::Light);
        for (dark, light) in dark.iter().zip(&light) {
            let hue = |hex: &str| {
                let lab = oklab(parse_hex_rgb(hex).unwrap());
                lab[2].atan2(lab[1]).to_degrees()
            };
            assert!((hue(dark) - hue(light)).abs() < 4.0, "{dark} {light}");
        }
    }

    #[test]
    fn colors_stay_visible_on_both_github_themes() {
        for hex in ["#000000", "#ffffff", "#291f13", "#f6e2d3", "#23304a"] {
            let dark = parse_hex_rgb(&visible_on_page(hex, EmbedTheme::Dark)).unwrap();
            let light = parse_hex_rgb(&visible_on_page(hex, EmbedTheme::Light)).unwrap();
            assert!(contrast(dark, (0x0d, 0x11, 0x17)) >= 3.5, "{hex}");
            assert!(contrast(light, (0xff, 0xff, 0xff)) >= 1.85, "{hex}");
        }
        assert_eq!(visible_on_page("#f99e29", EmbedTheme::Dark), "#f99e29");
    }
}
