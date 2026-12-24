// SPDX-License-Identifier: GPL-3.0-or-later

//! Short labels for the channel badge (at most 7 characters).
//!
//! The rule, in order (the first step that yields a label wins):
//!
//! 1. Clean the name (control characters removed, white space collapsed) and
//!    split it into words at spaces, `_` and `/`. Drop the quality words `HD`,
//!    `SD`, `UHD`, `4K` and parenthesised parts, e.g. "WDR HD Köln" →
//!    "WDR Köln", "WDR Mediathek (Internet)" → "WDR Mediathek".
//! 2. Well-known short forms ([`ALIASES`], matched on the lowercase letters
//!    and digits of the result of 1), e.g. "Das Erste" → "ERSTE",
//!    "ProSieben" → "Pro7". The forms of the mockup are in this table.
//! 3. TV channels of the ARD regional broadcasters (first word BR, HR, MDR,
//!    NDR, RBB, SR, SWR, WDR, also before a hyphen as in "hr-fernsehen") are
//!    labelled with the broadcaster alone: "NDR FS HH" → "NDR".
//! 4. If the result of 1 fits, it is the label: "ZDFinfo", "TELE 5",
//!    "WDR 2".
//! 5. Otherwise the words are shortened step by step until something fits:
//!    a. a number as second word is kept with the first ("NDR 2 NDS" →
//!    "NDR 2", "rbb 88.8" → "rbb88.8"); German number words count as
//!    numbers ("Bremen Eins" → "Bremen1");
//!    b. a leading number (radio frequency) is dropped ("98.8 Kiss FM" →
//!    "Kiss FM");
//!    c. generic words are dropped (TV, Television, Channel, Radio,
//!    Deutschland, German, Germany, Europe, International, and the
//!    articles Die/Der/Das at the start): "Bibel TV" → "Bibel",
//!    "Radio Potsdam" → "Potsdam";
//!    d. two words that fit are kept;
//!    e. a first word of up to 5 characters is kept with the initial of the
//!    second: "Dlf Kultur" → "Dlf K", "ALEX BERLIN" → "ALEX B";
//!    f. the first word alone if it fits: "Comedy Central" → "Comedy";
//!    g. a single long word loses a "TV"/".tv"/".fm" ending ("EspresoTV" →
//!    "Espreso"), is split at hyphens ("ARD-Test-1" → "ARD T"), and is
//!    finally cut to 6 characters and a dot ("Spreekanal" → "Spreek.").
//!
//! Labels need not be unique; the name is always shown next to the badge.

use crate::m3u::clean_name;

/// The maximum length of a label in characters.
pub const MAX_LEN: usize = 7;

/// Well-known short forms, by the lowercase letters and digits of the name
/// without quality words.
pub const ALIASES: &[(&str, &str)] = &[
    // from the mockup
    ("daserste", "ERSTE"),
    ("zdfneo", "neo"),
    ("tagesschau24", "ts24"),
    ("sat1", "SAT.1"),
    ("prosieben", "Pro7"),
    ("kabeleins", "kabel1"),
    ("rtlzwei", "RTL2"),
    ("superrtl", "SRTL"),
    ("bayern3", "B3"),
    // further well-known forms
    ("bayern1", "B1"),
    ("bayern2", "B2"),
    ("ardalpha", "alpha"),
    ("radiobremen", "RB"),
    ("rtlnitro", "NITRO"),
    ("kabeleinsdoku", "k1 Doku"),
    ("tv5monde", "TV5"),
    ("eurosport1", "Eurosp1"),
    ("eurosport1deutschland", "Eurosp1"),
    ("berlinerrundfunk914", "BRF91.4"),
    ("radioeins", "radio1"),
];

/// First words of the ARD regional broadcasters.
const REGIONAL: &[&str] = &["br", "hr", "mdr", "ndr", "rbb", "sr", "swr", "wdr"];
const QUALITY: &[&str] = &["hd", "sd", "uhd", "4k"];
const GENERIC: &[&str] = &[
    "tv",
    "television",
    "channel",
    "radio",
    "deutschland",
    "german",
    "germany",
    "europe",
    "international",
];
const ARTICLES: &[&str] = &["die", "der", "das"];
const NUMBER_WORDS: &[(&str, &str)] = &[
    ("eins", "1"),
    ("zwei", "2"),
    ("drei", "3"),
    ("vier", "4"),
    ("fünf", "5"),
];

/// Returns the badge label of a channel. `radio` selects the rules for radio
/// channels (step 3 only applies to TV).
pub fn short_label(name: &str, radio: bool) -> String {
    let cleaned = clean_name(name);
    let mut words = words(&cleaned);
    if words.is_empty() {
        words = cleaned.split(' ').filter(|w| !w.is_empty()).map(str::to_owned).collect();
    }
    if words.is_empty() {
        return String::new();
    }

    // 2. well-known forms
    let key: String = words
        .concat()
        .chars()
        .flat_map(char::to_lowercase)
        .filter(|c| c.is_alphanumeric())
        .collect();
    if let Some((_, label)) = ALIASES.iter().find(|(alias, _)| *alias == key) {
        return (*label).to_owned();
    }

    // 3. regional broadcasters
    if !radio {
        let first = words[0].split('-').next().unwrap_or_default();
        if REGIONAL.contains(&first.to_lowercase().as_str()) {
            return first.to_owned();
        }
    }

    shorten(words)
}

/// Step 1: the words without quality words and parentheses.
fn words(name: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut depth = 0usize;
    for word in name.split([' ', '_', '/']).filter(|w| !w.is_empty()) {
        let opens = word.starts_with('(');
        if opens {
            depth += 1;
        }
        let inside = depth > 0;
        if word.ends_with(')') {
            depth = depth.saturating_sub(1);
        }
        if inside || QUALITY.contains(&word.to_lowercase().as_str()) {
            continue;
        }
        words.push(word.to_owned());
    }
    words
}

fn len(text: &str) -> usize {
    text.chars().count()
}

fn fits(text: &str) -> bool {
    len(text) <= MAX_LEN
}

fn is_word_in(word: &str, list: &[&str]) -> bool {
    list.contains(&word.to_lowercase().as_str())
}

/// A number such as `2`, `88.8`, `90,3`, `5.1` or `80s`, or a German number
/// word. Returns the digits to show.
fn number(word: &str) -> Option<String> {
    let lower = word.to_lowercase();
    if let Some((_, digits)) = NUMBER_WORDS.iter().find(|(w, _)| *w == lower) {
        return Some((*digits).to_owned());
    }
    let starts_with_digit = word.chars().next().is_some_and(|c| c.is_ascii_digit());
    let letters = word.chars().filter(|c| c.is_alphabetic()).count();
    let valid = word
        .chars()
        .all(|c| c.is_ascii_digit() || c == '.' || c == ',' || c.is_alphabetic());
    (starts_with_digit && letters <= 1 && valid).then(|| word.to_owned())
}

/// Step 4 and 5.
fn shorten(mut words: Vec<String>) -> String {
    loop {
        let joined = words.join(" ");
        if fits(&joined) {
            return joined;
        }
        if words.len() == 1 {
            return shorten_word(&words[0]);
        }

        // a. a number as second word
        if let Some(digits) = number(&words[1]) {
            for label in [format!("{} {digits}", words[0]), format!("{}{digits}", words[0])] {
                if fits(&label) {
                    return label;
                }
            }
        }
        // b. a leading number
        if number(&words[0]).is_some() {
            words.remove(0);
            continue;
        }
        // c. generic words
        let before = words.len();
        if is_word_in(&words[0], ARTICLES) {
            words.remove(0);
        }
        let mut kept: Vec<String> = words
            .iter()
            .filter(|w| !is_word_in(w, GENERIC))
            .cloned()
            .collect();
        if kept.is_empty() {
            kept.push(words[0].clone());
        }
        words = kept;
        if words.len() != before {
            continue;
        }
        // d. two words
        let two = format!("{} {}", words[0], words[1]);
        if fits(&two) {
            return two;
        }
        // e. a short first word and the initial of the second
        if len(&words[0]) <= 5 {
            let initial: String = words[1].chars().take(1).collect();
            return format!("{} {initial}", words[0]);
        }
        // f. the first word
        return shorten_word(&words[0]);
    }
}

/// Step 5 g.
fn shorten_word(word: &str) -> String {
    if fits(word) {
        return word.to_owned();
    }
    let lower = word.to_lowercase();
    for suffix in [".tv", ".fm", "tv"] {
        if lower.ends_with(suffix) && len(word) - suffix.len() >= 3 {
            let stripped: String = word.chars().take(len(word) - suffix.len()).collect();
            if fits(&stripped) {
                return stripped;
            }
            return cut(&stripped);
        }
    }
    if word.contains('-') {
        let parts: Vec<String> = word
            .split('-')
            .filter(|p| !p.is_empty())
            .map(str::to_owned)
            .collect();
        if parts.len() > 1 {
            return shorten(parts);
        }
    }
    cut(word)
}

fn cut(word: &str) -> String {
    if fits(word) {
        return word.to_owned();
    }
    let mut label: String = word.chars().take(MAX_LEN - 1).collect();
    label.push('.');
    label
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The labels of the design mockup.
    const MOCKUP: &[(&str, bool, &str)] = &[
        ("Das Erste HD", false, "ERSTE"),
        ("ZDF HD", false, "ZDF"),
        ("3sat HD", false, "3sat"),
        ("arte HD", false, "arte"),
        ("KiKA HD", false, "KiKA"),
        ("phoenix HD", false, "phoenix"),
        ("ZDFinfo HD", false, "ZDFinfo"),
        ("zdf_neo HD", false, "neo"),
        ("tagesschau24 HD", false, "ts24"),
        ("ONE HD", false, "ONE"),
        ("WDR HD Köln", false, "WDR"),
        ("NDR FS HH HD", false, "NDR"),
        ("BR Fernsehen Süd HD", false, "BR"),
        ("hr-fernsehen HD", false, "hr"),
        ("MDR Sachsen HD", false, "MDR"),
        ("rbb Berlin HD", false, "rbb"),
        ("SWR BW HD", false, "SWR"),
        ("RTL Television", false, "RTL"),
        ("Sat.1", false, "SAT.1"),
        ("ProSieben", false, "Pro7"),
        ("VOX", false, "VOX"),
        ("Kabel Eins", false, "kabel1"),
        ("RTLZWEI", false, "RTL2"),
        ("SUPER RTL", false, "SRTL"),
        ("sixx", false, "sixx"),
        ("DMAX", false, "DMAX"),
        ("TELE 5", false, "TELE 5"),
        ("RTL HD", false, "RTL"),
        ("ProSieben HD", false, "Pro7"),
        ("Das Erste", false, "ERSTE"),
        ("ZDF", false, "ZDF"),
        ("arte", false, "arte"),
        ("Dlf", true, "Dlf"),
        ("Dlf Kultur", true, "Dlf K"),
        ("WDR 2", true, "WDR 2"),
        ("1LIVE", true, "1LIVE"),
        ("BAYERN 3", true, "B3"),
        ("SWR3", true, "SWR3"),
        ("NDR 2 NDS", true, "NDR 2"),
        ("hr3", true, "hr3"),
    ];

    /// Channels of the real lists (2026-12-17) whose labels come from the
    /// generic steps.
    const GENERIC_CASES: &[(&str, bool, &str)] = &[
        ("DF 1 HD", false, "DF 1"),
        ("Netz Infokanal HD", false, "Netz I"),
        ("QVC ZWEI HD", false, "QVC 2"),
        ("1-2-3.tv HD", false, "1-2-3"),
        ("wedotv Movies HD", false, "wedotv"),
        ("Bibel TV HD", false, "Bibel"),
        ("ALEX BERLIN HD", false, "ALEX B"),
        ("EspresoTV HD", false, "Espreso"),
        ("Saudi TV HD", false, "Saudi"),
        ("ARD-Test-1", false, "ARD T"),
        ("TV BERLIN", false, "BERLIN"),
        ("SAT.1 Gold", false, "SAT.1 G"),
        ("Pro7 MAXX", false, "Pro7 M"),
        ("Disney Channel", false, "Disney"),
        ("Comedy Central", false, "Comedy"),
        ("Service 11000", false, "Service"),
        ("Spreekanal", false, "Spreek."),
        ("WDR Mediathek (Internet)", false, "WDR"),
        ("rbb 88.8", true, "rbb88.8"),
        ("NDR 90,3", true, "NDR90,3"),
        ("SWR 5.1 Kultur", true, "SWR 5.1"),
        ("Bremen Eins", true, "Bremen1"),
        ("98.8 Kiss FM", true, "Kiss FM"),
        ("104.6 RTL", true, "RTL"),
        ("MEGA 90s", true, "MEGA90s"),
        ("Radio Potsdam", true, "Potsdam"),
        ("Klassik Radio", true, "Klassik"),
        ("Die Maus", true, "Maus"),
        ("MDR S-ANHALT MD", true, "MDR S"),
        ("BR-KLASSIK", true, "BR K"),
        ("hr INFO", true, "hr INFO"),
        ("detektor.fm", true, "detekt."),
        ("\u{86}ROCK ANT\u{87}ENNE", true, "ROCK A"),
    ];

    #[test]
    fn matches_the_mockup() {
        for (name, radio, label) in MOCKUP {
            assert_eq!(short_label(name, *radio), *label, "{name}");
        }
    }

    #[test]
    fn shortens_real_names() {
        for (name, radio, label) in GENERIC_CASES {
            assert_eq!(short_label(name, *radio), *label, "{name}");
        }
    }

    #[test]
    fn labels_are_short_and_not_empty() {
        for (name, radio, _) in MOCKUP.iter().chain(GENERIC_CASES) {
            let label = short_label(name, *radio);
            assert!(!label.is_empty() && len(&label) <= MAX_LEN, "{name} → {label}");
        }
        for (_, label) in ALIASES {
            assert!(len(label) <= MAX_LEN, "{label}");
        }
        assert_eq!(short_label("", false), "");
        assert_eq!(short_label("HD", false), "HD");
        assert_eq!(short_label("Österreichischer Rundfunk", false), "Österr.");
        assert_eq!(short_label("ABCDEFGHIJKLMNOP", false), "ABCDEF.");
    }
}
