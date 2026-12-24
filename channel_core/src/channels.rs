// SPDX-License-Identifier: GPL-3.0-or-later

//! The channel model (`Channel` of docs/engine-interface.md):
//! identity, number, kind, multiplex, PIDs and short label,
//! built from the downloaded lists.
//!
//! Numbering (docs/engine-interface.md): TV channels from 1 in list order;
//! with separate lists the SD list starts at 101; radio starts at 201. If
//! the numbers of the previous block reach the start of the next one, the
//! next block starts at the next free hundred (e.g. 120 HD channels: SD
//! from 201, radio from 301). A channel that occurs twice (same identity)
//! is listed once, at its first place.
//!
//! Kind: the HD and SD lists give it directly. For the combined `tv.m3u`,
//! the HD list decides if it was loaded as a hint (on the box measured
//! 2026-12-17, `tv.m3u` is exactly `tvhd.m3u` followed by `tvsd.m3u`, and
//! three HD channels have no "HD" in their name); without it, the name
//! decides as upstream does (the word "HD").

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use crate::{
    lists::ChannelList,
    m3u::FritzChannel,
    mux::{self, Mux, SERVICE_INFORMATION_PIDS},
    short,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Hd,
    Sd,
    Radio,
}

/// A channel as the interface sees it, plus what the engine needs to tune.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Channel {
    /// The query part of the URL ([`mux::identity`]).
    pub id: String,
    pub num: u32,
    pub name: String,
    /// Badge label, at most 7 characters.
    pub short: String,
    pub kind: Kind,
    /// The list the channel came from.
    pub list: ChannelList,
    pub url: String,
    /// `freq/msys/mtype/sr`, empty if the URL has no frequency.
    pub mux: String,
    /// The PIDs of the channel without the service information PIDs.
    pub pids: Vec<u16>,
    /// Known to be scrambled. Set later from the SDT.
    pub enc: bool,
}

/// The downloaded lists. `None` means the box answered 404 (or the list was
/// not requested).
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Lists {
    #[serde(default)]
    pub tv: Option<Vec<FritzChannel>>,
    #[serde(default)]
    pub hd: Option<Vec<FritzChannel>>,
    #[serde(default)]
    pub sd: Option<Vec<FritzChannel>>,
    #[serde(default)]
    pub radio: Option<Vec<FritzChannel>>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
pub struct Settings {
    /// HD and SD lists separately instead of `tv.m3u`.
    #[serde(default)]
    pub separate: bool,
    /// Include the radio list.
    #[serde(default = "yes")]
    pub radio: bool,
}

fn yes() -> bool {
    true
}

/// Channel ids in display order, as in the `channels` message.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct DisplayLists {
    pub all: Vec<String>,
    pub hd: Vec<String>,
    pub sd: Vec<String>,
    pub radio: Vec<String>,
}

#[derive(Clone, Debug, Default)]
pub struct Built {
    /// In number order.
    pub channels: Vec<Channel>,
    pub lists: DisplayLists,
    /// Multiplexes of all channels in the order of their first appearance.
    pub muxes: Vec<Mux>,
    /// Entries left out because their identity occurred before.
    pub duplicates: usize,
}

/// Returns the first number of a block that should start at `base`, after
/// a previous block that ended at `previous` (0: none).
pub fn block_start(base: u32, previous: u32) -> u32 {
    if previous < base {
        base
    } else {
        ((previous - 1) / 100 + 1) * 100 + 1
    }
}

struct Builder {
    built: Built,
    seen: BTreeSet<String>,
    next: u32,
}

impl Builder {
    /// Adds the entries of one list; `kind` decides the kind of each entry.
    /// Returns the ids added.
    fn add(
        &mut self,
        entries: &[FritzChannel],
        list: ChannelList,
        kind: impl Fn(&FritzChannel, &str) -> Kind,
    ) -> Vec<String> {
        let mut ids = Vec::new();
        for entry in entries {
            let id = mux::identity(&entry.url).to_owned();
            if !self.seen.insert(id.clone()) {
                self.built.duplicates += 1;
                continue;
            }
            let kind = kind(entry, &id);
            let grouped = mux::group(std::slice::from_ref(entry));
            let (mux_key, pids) = match grouped.into_iter().next() {
                Some(mut mux) => (mux.key, mux.channels.remove(0).pids),
                None => (String::new(), pids_of(&entry.url)),
            };
            self.built.channels.push(Channel {
                id: id.clone(),
                num: self.next,
                name: entry.name.clone(),
                short: short::short_label(&entry.name, kind == Kind::Radio),
                kind,
                list,
                url: entry.url.clone(),
                mux: mux_key,
                pids,
                enc: false,
            });
            self.next += 1;
            ids.push(id);
        }
        ids
    }

    fn last(&self) -> u32 {
        self.built.channels.last().map_or(0, |c| c.num)
    }
}

/// Whether the name has the word "HD": how televido-fritz tells the HD channels of
/// the combined list (its `src/fritzbox/tvapp.rs`). Words end at white space, `_`,
/// `/` and `+`; of a word only letters, digits, `*`, `(` and `)` count, so "H.D."
/// is the word "HD" and "UHD" is not.
fn has_hd_word(name: &str) -> bool {
    name.split(|c: char| c.is_whitespace() || matches!(c, '_' | '/' | '+'))
        .any(|word| {
            let mut kept = word.chars().flat_map(char::to_lowercase).filter(|c| {
                matches!(c, 'a'..='z' | '0'..='9' | '*' | '(' | ')' | 'ä' | 'ö' | 'ü' | 'ß')
            });
            kept.next() == Some('h') && kept.next() == Some('d') && kept.next().is_none()
        })
}

/// The PIDs of a URL without a frequency (not groupable).
fn pids_of(url: &str) -> Vec<u16> {
    mux::identity(url)
        .split('&')
        .find_map(|pair| pair.strip_prefix("pids="))
        .unwrap_or_default()
        .split(',')
        .filter_map(|pid| pid.trim().parse().ok())
        .filter(|pid| !SERVICE_INFORMATION_PIDS.contains(pid))
        .collect()
}

/// Builds the channels from the downloaded lists.
pub fn build(lists: &Lists, settings: Settings) -> Built {
    let mut builder = Builder {
        built: Built::default(),
        seen: BTreeSet::new(),
        next: 1,
    };
    let empty = Vec::new();
    let hd = lists.hd.as_ref().unwrap_or(&empty);
    let sd = lists.sd.as_ref().unwrap_or(&empty);

    if settings.separate {
        builder.built.lists.hd = builder.add(hd, ChannelList::Hd, |_, _| Kind::Hd);
        builder.next = block_start(101, builder.last());
        builder.built.lists.sd = builder.add(sd, ChannelList::Sd, |_, _| Kind::Sd);
    } else if let Some(tv) = &lists.tv {
        let hint: Option<BTreeSet<&str>> = lists
            .hd
            .as_ref()
            .map(|hd| hd.iter().map(|c| mux::identity(&c.url)).collect());
        builder.built.lists.all = builder.add(tv, ChannelList::Tv, |entry, id| match &hint {
            Some(hd) if hd.contains(id) => Kind::Hd,
            Some(_) => Kind::Sd,
            None if has_hd_word(&entry.name) => Kind::Hd,
            None => Kind::Sd,
        });
    } else {
        // older FRITZ!OS without tv.m3u: the HD and SD lists form the
        // combined list
        let mut all = builder.add(hd, ChannelList::Hd, |_, _| Kind::Hd);
        all.extend(builder.add(sd, ChannelList::Sd, |_, _| Kind::Sd));
        builder.built.lists.all = all;
    }

    if settings.radio {
        if let Some(radio) = &lists.radio {
            builder.next = block_start(201, builder.last());
            builder.built.lists.radio = builder.add(radio, ChannelList::Radio, |_, _| Kind::Radio);
        }
    }

    let entries: Vec<FritzChannel> = builder
        .built
        .channels
        .iter()
        .map(|c| FritzChannel {
            name: c.name.clone(),
            url: c.url.clone(),
        })
        .collect();
    builder.built.muxes = mux::group(&entries);
    builder.built
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(name: &str, freq: u32, pmt: u16) -> FritzChannel {
        FritzChannel {
            name: name.to_owned(),
            url: format!(
                "rtsp://192.168.178.1:554/?avm=1&freq={freq}&bw=8&msys=dvbc&mtype=256qam&sr=6900&specinv=0&pids=0,16,17,18,20,{pmt},{}",
                pmt + 1
            ),
        }
    }

    fn list(prefix: &str, n: u16, freq: u32) -> Vec<FritzChannel> {
        (0..n)
            .map(|i| entry(&format!("{prefix} {i}"), freq + u32::from(i % 3) * 8, 1000 + i * 10))
            .collect()
    }

    fn nums(built: &Built, ids: &[String]) -> Vec<u32> {
        ids.iter()
            .map(|id| built.channels.iter().find(|c| &c.id == id).unwrap().num)
            .collect()
    }

    #[test]
    fn numbers_blocks() {
        assert_eq!(block_start(101, 0), 101);
        assert_eq!(block_start(101, 46), 101);
        assert_eq!(block_start(101, 100), 101);
        assert_eq!(block_start(101, 101), 201);
        assert_eq!(block_start(201, 104), 201);
        assert_eq!(block_start(201, 200), 201);
        assert_eq!(block_start(201, 201), 301);
        assert_eq!(block_start(201, 300), 301);
        assert_eq!(block_start(201, 301), 401);
    }

    #[test]
    fn numbers_the_combined_list() {
        let lists = Lists {
            tv: Some(list("TV", 104, 314)),
            radio: Some(list("Radio", 103, 610)),
            ..Lists::default()
        };
        let built = build(&lists, Settings { separate: false, radio: true });
        assert_eq!(built.lists.all.len(), 104);
        assert_eq!(nums(&built, &built.lists.all)[..3], [1, 2, 3]);
        assert_eq!(*nums(&built, &built.lists.all).last().unwrap(), 104);
        assert_eq!(nums(&built, &built.lists.radio)[0], 201);
        assert_eq!(*nums(&built, &built.lists.radio).last().unwrap(), 303);
        assert!(built.lists.hd.is_empty() && built.lists.sd.is_empty());

        // without radio
        let built = build(&lists, Settings { separate: false, radio: false });
        assert!(built.lists.radio.is_empty());
        assert_eq!(built.channels.len(), 104);

        // many TV channels push radio to the next hundred
        let lists = Lists {
            tv: Some(list("TV", 230, 314)),
            radio: Some(list("Radio", 5, 610)),
            ..Lists::default()
        };
        let built = build(&lists, Settings { separate: false, radio: true });
        assert_eq!(nums(&built, &built.lists.radio)[0], 301);
    }

    #[test]
    fn numbers_separate_lists() {
        let lists = Lists {
            hd: Some(list("HD", 46, 314)),
            sd: Some(list("SD", 58, 410)),
            radio: Some(list("Radio", 3, 610)),
            ..Lists::default()
        };
        let built = build(&lists, Settings { separate: true, radio: true });
        assert_eq!(nums(&built, &built.lists.hd)[..2], [1, 2]);
        assert_eq!(nums(&built, &built.lists.sd)[..2], [101, 102]);
        assert_eq!(*nums(&built, &built.lists.sd).last().unwrap(), 158);
        assert_eq!(nums(&built, &built.lists.radio), [201, 202, 203]);
        assert!(built.lists.all.is_empty());
        assert!(built.channels.iter().all(|c| c.kind != Kind::Sd || c.list == ChannelList::Sd));

        // an empty HD list keeps SD at 101, more than 100 HD channels move it
        let lists = Lists {
            hd: None,
            sd: Some(list("SD", 2, 410)),
            ..Lists::default()
        };
        let built = build(&lists, Settings { separate: true, radio: true });
        assert_eq!(nums(&built, &built.lists.sd), [101, 102]);
        let lists = Lists {
            hd: Some(list("HD", 120, 314)),
            sd: Some(list("SD", 2, 410)),
            radio: Some(list("Radio", 1, 610)),
            ..Lists::default()
        };
        let built = build(&lists, Settings { separate: true, radio: true });
        assert_eq!(nums(&built, &built.lists.sd), [201, 202]);
        assert_eq!(nums(&built, &built.lists.radio), [301]);
    }

    #[test]
    fn falls_back_to_hd_and_sd_without_tv_list() {
        let lists = Lists {
            tv: None,
            hd: Some(list("HD", 2, 314)),
            sd: Some(list("SD", 2, 410)),
            ..Lists::default()
        };
        let built = build(&lists, Settings { separate: false, radio: true });
        assert_eq!(nums(&built, &built.lists.all), [1, 2, 3, 4]);
        assert_eq!(
            built.channels.iter().map(|c| c.kind).collect::<Vec<_>>(),
            [Kind::Hd, Kind::Hd, Kind::Sd, Kind::Sd]
        );
    }

    #[test]
    fn classifies_the_combined_list() {
        let tv = vec![
            entry("Das Erste HD", 314, 5100),
            entry("TV5MONDE", 538, 7000),
            entry("ProSieben", 466, 3000),
        ];
        // by name: TV5MONDE looks like SD
        let built = build(
            &Lists { tv: Some(tv.clone()), ..Lists::default() },
            Settings { separate: false, radio: false },
        );
        assert_eq!(
            built.channels.iter().map(|c| c.kind).collect::<Vec<_>>(),
            [Kind::Hd, Kind::Sd, Kind::Sd]
        );

        // the HD list as hint
        let built = build(
            &Lists { tv: Some(tv.clone()), hd: Some(tv[..2].to_vec()), ..Lists::default() },
            Settings { separate: false, radio: false },
        );
        assert_eq!(
            built.channels.iter().map(|c| c.kind).collect::<Vec<_>>(),
            [Kind::Hd, Kind::Hd, Kind::Sd]
        );
        // the hint doesn't add channels
        assert_eq!(built.channels.len(), 3);
        assert!(built.lists.hd.is_empty());
    }

    #[test]
    fn fills_the_channel_fields() {
        let built = build(
            &Lists {
                tv: Some(vec![
                    entry("Das Erste HD", 314, 5100),
                    entry("ZDF HD", 322, 650),
                    entry("Das Erste HD again", 314, 5100),
                    FritzChannel { name: "Broken".to_owned(), url: "rtsp://192.168.178.1:554/?avm=1&pids=0,16,99".to_owned() },
                ]),
                ..Lists::default()
            },
            Settings { separate: false, radio: true },
        );
        assert_eq!(built.duplicates, 1);
        assert_eq!(built.channels.len(), 3);
        let erste = &built.channels[0];
        assert_eq!(erste.id, "avm=1&freq=314&bw=8&msys=dvbc&mtype=256qam&sr=6900&specinv=0&pids=0,16,17,18,20,5100,5101");
        assert_eq!(erste.num, 1);
        assert_eq!(erste.short, "ERSTE");
        assert_eq!(erste.kind, Kind::Hd);
        assert_eq!(erste.list, ChannelList::Tv);
        assert_eq!(erste.mux, "314/dvbc/256qam/6900");
        assert_eq!(erste.pids, [5100, 5101]);
        let broken = &built.channels[2];
        assert_eq!(broken.mux, "");
        assert_eq!(broken.pids, [99]);
        assert_eq!(built.muxes.len(), 2);
        assert_eq!(built.muxes[0].key, "314/dvbc/256qam/6900");

        let json = serde_json::to_value(erste).unwrap();
        assert_eq!(json["kind"], "hd");
        assert_eq!(json["list"], "tv");
        assert_eq!(json["enc"], false);
    }

    #[test]
    fn tells_hd_names() {
        for name in ["Das Erste HD", "WDR HD Köln", "hd", "H.D.", "x/HD", "HD+1", "arte_hd", "HD,"] {
            assert!(has_hd_word(name), "{name:?}");
        }
        for name in ["TV5MONDE", "Shadow", "", "UHD", "HDTV", "H D", "(HD)", "ÄHD"] {
            assert!(!has_hd_word(name), "{name:?}");
        }
    }
}
