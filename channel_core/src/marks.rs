// SPDX-License-Identifier: GPL-3.0-or-later

//! The marks of a programme: subtitles, audio description, multi-channel
//! sound, age rating and genre, read from the component, content and parental
//! rating descriptors of its EIT entry (EN 300 468 clauses 6.2.8, 6.2.9 and
//! 6.2.28).
//!
//! What a component is follows from its type and its text together: the
//! public multiplexes announce "ohne DVB-Untertitel" and "ohne
//! Audiodeskription" with the types of a component that is there, and ZDF
//! announces its audio description as plain stereo with the text
//! "Audiodeskription" (docs/fritzbox.md, "Announced per programme").

use serde::{Deserialize, Serialize};

use crate::text;

const DESCRIPTOR_COMPONENT: u8 = 0x50;
const DESCRIPTOR_CONTENT: u8 = 0x54;
const DESCRIPTOR_PARENTAL_RATING: u8 = 0x55;

const SUBTITLES: u16 = 1;
const AUDIO_DESCRIPTION: u16 = 2;
const SURROUND: u16 = 4;
const AGE_SHIFT: u16 = 3;
const AGE_MASK: u16 = 0x1F;
const GENRE_SHIFT: u16 = 8;

/// Countries whose rating is shown, the first one with a rating counts. A
/// rating for another country says nothing to a German-speaking viewer.
const COUNTRIES: [&[u8]; 3] = [b"DEU", b"AUT", b"CHE"];

/// The marks in 16 bits, as they are kept: bit 0 subtitles, 1 audio
/// description, 2 multi-channel sound, 3 to 7 the age (0: none), 8 to 15 the
/// genre (the two nibbles of the content descriptor, 0: none).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Marks(u16);

/// The marks as the interface gets them; what is not announced is left out.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct MarksReply {
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub subs: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub ad: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub surround: bool,
    /// From this age, in years.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub age: Option<u8>,
    /// `content_nibble_level_1` and `_2` of EN 300 468 table 29.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub genre: Option<u8>,
}

impl Marks {
    /// Reads the descriptors of an event, given as `(tag, data)`.
    pub fn read<'a>(descriptors: impl Iterator<Item = (u8, &'a [u8])>) -> Self {
        let mut marks = 0;
        let mut genre = None;
        let mut ages = [None; COUNTRIES.len()];
        for (tag, data) in descriptors {
            match tag {
                DESCRIPTOR_COMPONENT => marks |= component(data),
                // the first genre is the main one
                DESCRIPTOR_CONTENT if genre.is_none() => {
                    genre = data.as_chunks::<2>().0.iter().map(|c| c[0]).find(|g| is_genre(*g));
                }
                DESCRIPTOR_PARENTAL_RATING => {
                    for entry in data.as_chunks::<4>().0 {
                        let country = COUNTRIES.iter().position(|c| *c == &entry[..3]);
                        // 0: not rated; from 0x10 on: defined by the broadcaster
                        if let (Some(country), 0x01..=0x0F) = (country, entry[3]) {
                            ages[country].get_or_insert(entry[3] + 3);
                        }
                    }
                }
                _ => (),
            }
        }
        let age = ages.into_iter().flatten().next().unwrap_or(0);
        Self(
            marks
                | u16::from(age) << AGE_SHIFT
                | u16::from(genre.unwrap_or(0)) << GENRE_SHIFT,
        )
    }

    pub fn is_empty(&self) -> bool {
        self.reply() == MarksReply::default()
    }

    pub fn reply(&self) -> MarksReply {
        let age = (self.0 >> AGE_SHIFT & AGE_MASK) as u8;
        let genre = (self.0 >> GENRE_SHIFT) as u8;
        MarksReply {
            subs: self.0 & SUBTITLES != 0,
            ad: self.0 & AUDIO_DESCRIPTION != 0,
            surround: self.0 & SURROUND != 0,
            age: (4..=18).contains(&age).then_some(age),
            genre: is_genre(genre).then_some(genre),
        }
    }
}

/// Genres are 0x1_ to 0xA_ and 0xC_ (adult). 0xB_ are properties ("live",
/// "original language"), the rest is reserved or for the broadcaster's use.
fn is_genre(content: u8) -> bool {
    matches!(content >> 4, 0x1..=0xA | 0xC) && content & 0x0F != 0x0F
}

/// `stream_content`, `component_type`, tag, language (3), text.
fn component(data: &[u8]) -> u16 {
    let (Some(&content), Some(&kind)) = (data.first(), data.get(1)) else {
        return 0;
    };
    let content = content & 0x0F;
    if !(2..=6).contains(&content) {
        return 0;
    }
    let text = text::decode(data.get(6..).unwrap_or_default()).to_lowercase();
    // "ohne …": the component is announced as missing; "wenn …" ("wenn
    // vorhanden"): as possibly missing
    if text.split_whitespace().next() == Some("ohne") || text.contains("wenn ") {
        return 0;
    }
    match (content, kind) {
        // teletext and DVB subtitles, the latter also for the hard of hearing
        (3, 0x01 | 0x10..=0x15 | 0x20..=0x25) => SUBTITLES,
        // for the visually impaired; its receiver-mixed and its mixed form
        (2 | 4 | 6, _) if text.contains("audiodeskription") => AUDIO_DESCRIPTION,
        (2 | 6, 0x40 | 0x47 | 0x48) => AUDIO_DESCRIPTION,
        // AC-3 (annex D): a main service (bits 3 to 5 clear) with more than
        // two channels. MPEG surround and HE-AAC surround do not count: they
        // are set for programmes that may be stereo as well.
        (4, _) if kind & 0x38 == 0 && kind & 0x07 >= 4 => SURROUND,
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn component(content: u8, kind: u8, text: &[u8]) -> (u8, Vec<u8>) {
        (0x50, [&[0xF0 | content, kind, 1][..], b"deu", text].concat())
    }

    fn read(descriptors: &[(u8, Vec<u8>)]) -> MarksReply {
        Marks::read(descriptors.iter().map(|(tag, data)| (*tag, data.as_slice()))).reply()
    }

    const NONE: MarksReply = MarksReply {
        subs: false,
        ad: false,
        surround: false,
        age: None,
        genre: None,
    };

    #[test]
    fn reads_a_programme_of_das_erste() {
        // the descriptors of the recordings, with the texts as sent
        let marks = read(&[
            component(5, 0x0B, b"HD-Video"),
            component(2, 0x03, b"stereo"),
            component(2, 0x48, b"mit Audiodeskription"),
            component(4, 0x44, b"Dolby Digital 5.1"),
            component(2, 0x41, b"Klare Sprache"),
            component(3, 0x01, b"Teletext-Untertitel"),
            component(3, 0x20, b"mit DVB-Untertitel"),
            (0x54, vec![0x10, 0x00]),
            (0x55, b"DEU\x09".to_vec()),
        ]);
        assert_eq!(
            marks,
            MarksReply { subs: true, ad: true, surround: true, age: Some(12), genre: Some(0x10) }
        );
    }

    #[test]
    fn believes_the_text_of_what_is_missing() {
        let marks = read(&[
            component(3, 0x20, b"ohne DVB-Untertitel"),
            component(2, 0x48, b"ohne Audiodeskription"),
            component(2, 0x03, b"\x05ohne Audiodeskription"),
            component(4, 0x44, b"ohne Dolby Digital 5.1"),
            component(2, 0x40, b"Audiodeskription (wenn vorhanden)"),
        ]);
        assert_eq!(marks, NONE);
    }

    #[test]
    fn knows_the_components() {
        let subs = MarksReply { subs: true, ..NONE };
        let ad = MarksReply { ad: true, ..NONE };
        let surround = MarksReply { surround: true, ..NONE };
        for (content, kind, text, marks) in [
            (3, 0x10, &b"\x05DVB-Untertitel"[..], subs),
            (3, 0x24, b"", subs),
            (3, 0x02, b"", NONE), // associated teletext
            (3, 0x30, b"", NONE), // open sign language
            // ZDF: plain stereo, only the text says it
            (2, 0x03, b"\x05Audiodeskription", ad),
            (2, 0x40, b"", ad),
            (6, 0x48, b"", ad),
            (4, 0x44, b"\x05Dolby Digital 5.1", surround),
            (4, 0xC4, b"", surround), // E-AC-3
            (4, 0x42, b"Dolby Digital 2.0", NONE),
            (4, 0x0C, b"Surround", NONE), // NDR Kultur, all day
            (6, 0x05, b"Stereo oder Surround", NONE),
            (2, 0x05, b"dolby digital", NONE),
        ] {
            assert_eq!(read(&[component(content, kind, text)]), marks, "{content} {kind:#x}");
        }
    }

    #[test]
    fn takes_the_first_genre() {
        let genre = |data: &[u8]| read(&[(0x54, data.to_vec())]).genre;
        assert_eq!(genre(&[0x90, 0, 0xA5, 0]), Some(0x90));
        // properties, undefined and the broadcaster's own are passed over
        assert_eq!(genre(&[0xB5, 0, 0x70, 0, 0xA2, 0]), Some(0x70));
        assert_eq!(genre(&[0x00, 0, 0x0F, 0, 0xF1, 0, 0x1F, 0]), None);
        assert_eq!(genre(&[0xC0, 0]), Some(0xC0));
        assert_eq!(
            read(&[(0x54, vec![0xB2, 0]), (0x54, vec![0xA6, 0])]).genre,
            Some(0xA6)
        );
        assert_eq!(genre(&[0x10]), None);
        assert_eq!(genre(&[]), None);
    }

    #[test]
    fn takes_the_rating_of_the_country() {
        let age = |data: &[u8]| read(&[(0x55, data.to_vec())]).age;
        assert_eq!(age(b"DEU\x03"), Some(6));
        assert_eq!(age(b"DEU\x0D"), Some(16));
        assert_eq!(age(b"DEU\x0F"), Some(18));
        assert_eq!(age(b"AUT\x07DEU\x09"), Some(12));
        assert_eq!(age(b"FRA\x0AAUT\x07"), Some(10));
        assert_eq!(age(b"FRA\x0A"), None);
        // not rated, defined by the broadcaster, cut off
        assert_eq!(age(b"DEU\x00"), None);
        assert_eq!(age(b"DEU\x10"), None);
        assert_eq!(age(b"DEU"), None);
    }

    #[test]
    fn stands_damaged_components() {
        for data in [&b""[..], b"\xF3", b"\xF3\x01", b"\xF3\x01\x01de"] {
            let marks = read(&[(0x50, data.to_vec())]);
            assert_eq!(marks.subs, data.len() > 1, "{data:?}");
        }
    }

    #[test]
    fn keeps_two_bytes() {
        let marks = Marks::read(
            [(0x54, &[0x11, 0][..]), (0x55, b"DEU\x0D")].into_iter(),
        );
        let json = serde_json::to_string(&marks).unwrap();
        assert_eq!(json, (0x1100 + (16 << 3)).to_string());
        assert_eq!(serde_json::from_str::<Marks>(&json).unwrap(), marks);
        assert_eq!(
            serde_json::to_string(&marks.reply()).unwrap(),
            r#"{"age":16,"genre":17}"#
        );
        // nonsense from storage shows nothing
        assert_eq!(Marks(0xFF << 3 & 0xF8 | 0xD000).reply(), NONE);
        assert!(Marks(0xB000).is_empty());
    }
}
