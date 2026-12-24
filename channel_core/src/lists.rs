// SPDX-FileCopyrightText: 2026 Televido contributors
// SPDX-FileContributor: Claude (Anthropic)
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Derived from televido-fritz (https://github.com/45054/televido-fritz, commit 29efd33),
// file src/fritzbox/mod.rs. Modified for Fritizen on 2026-12-17: only the pure parts are
// kept (`ChannelList`, the list paths, the address rules). `base_url` is rewritten without
// the `url` crate and returns a string; the HTTP requests are replaced by `plan`, which
// returns the requests and the 404 fallbacks for the caller to perform. The upstream
// tests are kept (adapted to the string result).

//! The channel lists of a FRITZ!Box Cable.
//!
//! The FRITZ!Box exposes the result of its own channel scan as M3U playlists
//! at `http://<address>/dvb/m3u/{tv,tvhd,tvsd,radio}.m3u`. `tv.m3u` lists
//! every TV channel once in the best available quality; older FRITZ!OS
//! versions only provide the separate HD and SD lists.

use std::net::{Ipv4Addr, Ipv6Addr};

use serde::{Deserialize, Serialize};

pub const DEFAULT_ADDRESS: &str = "fritz.box";
/// Time limits of the list requests: connect 5 s, request 15 s.
pub const CONNECT_TIMEOUT_MS: u32 = 5_000;
pub const REQUEST_TIMEOUT_MS: u32 = 15_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChannelList {
    Tv,
    Hd,
    Sd,
    Radio,
}

impl ChannelList {
    /// Returns the lists to load, in display order.
    pub fn selected(separate_hd_sd: bool, show_radio: bool) -> Vec<ChannelList> {
        let mut lists = if separate_hd_sd {
            vec![ChannelList::Hd, ChannelList::Sd]
        } else {
            vec![ChannelList::Tv]
        };
        if show_radio {
            lists.push(ChannelList::Radio);
        }
        lists
    }

    pub fn path(self) -> &'static str {
        match self {
            ChannelList::Tv => "dvb/m3u/tv.m3u",
            ChannelList::Hd => "dvb/m3u/tvhd.m3u",
            ChannelList::Sd => "dvb/m3u/tvsd.m3u",
            ChannelList::Radio => "dvb/m3u/radio.m3u",
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            ChannelList::Tv => "tv",
            ChannelList::Hd => "hd",
            ChannelList::Sd => "sd",
            ChannelList::Radio => "radio",
        }
    }
}

/// Builds the base URL from a user-provided address such as `fritz.box`,
/// `192.168.178.1`, `192.168.178.1:8080` or `http://fritz.box/`.
///
/// Returns `None` if the address is not a valid host with an optional port.
pub fn base_url(address: &str) -> Option<String> {
    let address = address.trim();
    let lower = address.to_ascii_lowercase();
    let address = if lower.starts_with("http://") {
        &address[7..]
    } else if lower.starts_with("https://") {
        &address[8..]
    } else {
        address
    };
    let host = address
        .split(['/', '?', '#'])
        .next()
        .unwrap_or_default();
    let host = if host.is_empty() {
        DEFAULT_ADDRESS
    } else {
        host
    };

    let (host, port) = split_port(host)?;
    let host = normalize_host(host)?;
    Some(match port {
        Some(port) if port != 80 => format!("http://{host}:{port}/"),
        _ => format!("http://{host}/"),
    })
}

/// Splits `host[:port]` and `[v6][:port]`. An empty port counts as none.
fn split_port(host: &str) -> Option<(&str, Option<u16>)> {
    let (host, port) = if let Some(rest) = host.strip_prefix('[') {
        let end = rest.find(']')?;
        let after = &rest[end + 1..];
        let port = match after {
            "" => None,
            _ => Some(after.strip_prefix(':')?),
        };
        (&host[..end + 2], port)
    } else {
        match host.split_once(':') {
            Some((host, port)) => (host, Some(port)),
            None => (host, None),
        }
    };
    let port = match port {
        None | Some("") => None,
        Some(port) if port.bytes().all(|b| b.is_ascii_digit()) => Some(port.parse().ok()?),
        Some(_) => return None,
    };
    Some((host, port))
}

fn normalize_host(host: &str) -> Option<String> {
    if let Some(v6) = host.strip_prefix('[').and_then(|h| h.strip_suffix(']')) {
        return Some(format!("[{}]", v6.parse::<Ipv6Addr>().ok()?));
    }
    if let Ok(v4) = host.parse::<Ipv4Addr>() {
        return Some(v4.to_string());
    }
    let valid = !host.is_empty()
        && host.len() <= 253
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_'))
        && !host.starts_with('.')
        && !host.contains("..");
    valid.then(|| host.to_ascii_lowercase())
}

/// One HTTP GET of a list.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Request {
    pub list: ChannelList,
    pub url: String,
}

/// A list to load, with the lists to load instead if it is missing (404).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Step {
    pub list: ChannelList,
    pub url: String,
    /// Loaded in this order if the box answers 404. A 404 there means the
    /// list is empty, not an error.
    pub on404: Vec<Request>,
}

/// What to download for the given settings. The caller performs the
/// requests:
///
/// - a step's URL answering 200 with a playlist gives that list;
/// - 200 with anything else (e.g. the login page) is the error
///   "… is not a channel list";
/// - 404 means: load the `on404` requests instead (each 404 there is an
///   empty list); a 404 of a step without `on404` is an empty list;
/// - other answers and timeouts mean the box is unreachable.
///
/// `hint` is an optional extra request: with the combined list, the HD list
/// tells which channels of `tv.m3u` are HD (some HD channels have no "HD" in
/// their name). Errors of the hint are ignored.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub base: String,
    pub steps: Vec<Step>,
    pub hint: Option<Request>,
    pub connect_timeout_ms: u32,
    pub request_timeout_ms: u32,
}

pub fn plan(address: &str, separate_hd_sd: bool, show_radio: bool) -> Option<Plan> {
    let base = base_url(address)?;
    let request = |list: ChannelList| Request {
        list,
        url: format!("{base}{}", list.path()),
    };
    let steps = ChannelList::selected(separate_hd_sd, show_radio)
        .into_iter()
        .map(|list| Step {
            list,
            url: format!("{base}{}", list.path()),
            // older FRITZ!OS versions only provide the separate lists
            on404: if list == ChannelList::Tv {
                vec![request(ChannelList::Hd), request(ChannelList::Sd)]
            } else {
                vec![]
            },
        })
        .collect();
    let hint = (!separate_hd_sd).then(|| request(ChannelList::Hd));

    Some(Plan {
        base,
        steps,
        hint,
        connect_timeout_ms: CONNECT_TIMEOUT_MS,
        request_timeout_ms: REQUEST_TIMEOUT_MS,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_base_url() {
        for (address, expected) in [
            ("fritz.box", "http://fritz.box/"),
            ("  192.168.178.1 ", "http://192.168.178.1/"),
            ("192.168.178.1:8080", "http://192.168.178.1:8080/"),
            ("http://fritz.box/", "http://fritz.box/"),
            ("https://fritz.box/dvb/m3u/tvhd.m3u", "http://fritz.box/"),
            ("[fd00::1]", "http://[fd00::1]/"),
            ("", "http://fritz.box/"),
        ] {
            assert_eq!(base_url(address).unwrap().as_str(), expected, "{address}");
        }

        assert_eq!(
            format!("{}{}", base_url("fritz.box").unwrap(), ChannelList::Tv.path()),
            "http://fritz.box/dvb/m3u/tv.m3u"
        );
    }

    #[test]
    fn selects_channel_lists() {
        assert_eq!(
            ChannelList::selected(false, true),
            [ChannelList::Tv, ChannelList::Radio]
        );
        assert_eq!(ChannelList::selected(false, false), [ChannelList::Tv]);
        assert_eq!(
            ChannelList::selected(true, true),
            [ChannelList::Hd, ChannelList::Sd, ChannelList::Radio]
        );
        assert_eq!(
            ChannelList::selected(true, false),
            [ChannelList::Hd, ChannelList::Sd]
        );
    }

    #[test]
    fn rejects_invalid_addresses() {
        assert!(base_url("fritz box").is_none());
        assert!(base_url("192.168.178.1:99999").is_none());
    }

    // Fritizen additions

    #[test]
    fn normalizes_more_addresses() {
        for (address, expected) in [
            ("FRITZ.BOX", "http://fritz.box/"),
            ("HTTP://Fritz.Box:80/x", "http://fritz.box/"),
            ("fritz.box:", "http://fritz.box/"),
            ("fritz.box?x", "http://fritz.box/"),
            ("[FD00:0:0::1]:8080", "http://[fd00::1]:8080/"),
            ("  http://  ", "http://fritz.box/"),
        ] {
            assert_eq!(base_url(address).unwrap(), expected, "{address}");
        }
        for address in ["[fd00::1", "[zz::1]", "a:b:c", "fritz.box:8x", "..", "ä.box", "[::1]x"] {
            assert!(base_url(address).is_none(), "{address}");
        }
    }

    #[test]
    fn plans_the_requests() {
        let plan = plan("192.168.178.1", false, true).unwrap();
        assert_eq!(plan.base, "http://192.168.178.1/");
        assert_eq!(plan.steps.len(), 2);
        assert_eq!(plan.steps[0].list, ChannelList::Tv);
        assert_eq!(plan.steps[0].url, "http://192.168.178.1/dvb/m3u/tv.m3u");
        assert_eq!(
            plan.steps[0]
                .on404
                .iter()
                .map(|r| r.url.as_str())
                .collect::<Vec<_>>(),
            [
                "http://192.168.178.1/dvb/m3u/tvhd.m3u",
                "http://192.168.178.1/dvb/m3u/tvsd.m3u"
            ]
        );
        assert_eq!(plan.steps[1].list, ChannelList::Radio);
        assert!(plan.steps[1].on404.is_empty());
        assert_eq!(
            plan.hint.unwrap().url,
            "http://192.168.178.1/dvb/m3u/tvhd.m3u"
        );

        let plan = super::plan("", true, false).unwrap();
        assert_eq!(
            plan.steps.iter().map(|s| s.url.as_str()).collect::<Vec<_>>(),
            [
                "http://fritz.box/dvb/m3u/tvhd.m3u",
                "http://fritz.box/dvb/m3u/tvsd.m3u"
            ]
        );
        assert!(plan.steps.iter().all(|s| s.on404.is_empty()));
        assert_eq!(plan.hint, None);

        assert!(super::plan("fritz box", false, true).is_none());
    }
}
