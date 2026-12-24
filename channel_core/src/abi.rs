// SPDX-License-Identifier: GPL-3.0-or-later

//! The C ABI used by the hand-written JavaScript glue (`js/core.js`).
//!
//! Conventions:
//!
//! - Memory for inputs is obtained with [`cc_alloc`] and released with
//!   [`cc_free`] (same length). Inputs are `(ptr, len)` pairs: UTF-8 JSON,
//!   a UTF-8 string (ids) or raw bytes (M3U, TS packets).
//! - Functions returning `i32` write their result to an output buffer owned
//!   by the module: `n >= 0` means `n` bytes of UTF-8 JSON at
//!   [`cc_out_ptr`]; `n < 0` means `-n` bytes of an error object
//!   `{"code", "detail"}` there. The buffer is valid until the next call.
//! - [`cc_feed`] is the exception: it returns the number of pending changes
//!   and writes no JSON, so the packet path does not serialize anything.
//! - Times are milliseconds since the Unix epoch as `f64` (a JavaScript
//!   number).
//!
//! The module has one state per instance.

use std::{
    alloc::{alloc, dealloc, Layout},
    cell::RefCell,
    collections::BTreeMap,
};

use serde::{Deserialize, Serialize};

use crate::{
    channels::{Channel, DisplayLists, Lists, Settings},
    lists,
    m3u::{self, FritzChannel},
    order::Order,
    si::ServiceKey,
    state::Core,
};

/// Version of this interface, checked by the glue.
pub const ABI_VERSION: u32 = 1;

struct State {
    core: Core,
    out: Vec<u8>,
}

thread_local! {
    static STATE: RefCell<State> = RefCell::new(State {
        core: Core::new(),
        out: Vec::with_capacity(64 * 1024),
    });
}

fn with_state<R>(f: impl FnOnce(&mut State) -> R) -> R {
    STATE.with(|state| f(&mut state.borrow_mut()))
}

/// # Safety
///
/// `ptr` must point to `len` readable bytes (or `len` must be 0).
unsafe fn input<'a>(ptr: *const u8, len: usize) -> &'a [u8] {
    if len == 0 || ptr.is_null() {
        &[]
    } else {
        // SAFETY: guaranteed by the caller
        unsafe { std::slice::from_raw_parts(ptr, len) }
    }
}

fn time(now_ms: f64) -> i64 {
    // saturating; NaN becomes 0
    now_ms as i64
}

fn reply(state: &mut State, value: &impl Serialize) -> i32 {
    state.out.clear();
    match serde_json::to_writer(&mut state.out, value) {
        Ok(()) => state.out.len() as i32,
        Err(e) => error(state, "INTERNAL", &e.to_string()),
    }
}

fn error(state: &mut State, code: &str, detail: &str) -> i32 {
    #[derive(Serialize)]
    struct Error<'a> {
        code: &'a str,
        detail: &'a str,
    }
    state.out.clear();
    let _ = serde_json::to_writer(&mut state.out, &Error { code, detail });
    -(state.out.len() as i32)
}

fn parse_json<'a, T: Deserialize<'a>>(state: &mut State, data: &'a [u8]) -> Result<T, i32> {
    serde_json::from_slice(data).map_err(|e| error(state, "BAD_INPUT", &e.to_string()))
}

#[no_mangle]
pub extern "C" fn cc_abi_version() -> u32 {
    ABI_VERSION
}

/// Allocates `len` bytes (8-byte aligned). Returns null on failure.
#[no_mangle]
pub extern "C" fn cc_alloc(len: usize) -> *mut u8 {
    match Layout::from_size_align(len.max(1), 8) {
        // SAFETY: the layout has a non-zero size
        Ok(layout) => unsafe { alloc(layout) },
        Err(_) => std::ptr::null_mut(),
    }
}

/// Releases memory of [`cc_alloc`].
///
/// # Safety
///
/// `ptr` must come from `cc_alloc(len)` and not be released before.
#[no_mangle]
pub unsafe extern "C" fn cc_free(ptr: *mut u8, len: usize) {
    if ptr.is_null() {
        return;
    }
    if let Ok(layout) = Layout::from_size_align(len.max(1), 8) {
        // SAFETY: guaranteed by the caller
        unsafe { dealloc(ptr, layout) }
    }
}

/// The output buffer of the last call.
#[no_mangle]
pub extern "C" fn cc_out_ptr() -> *const u8 {
    with_state(|state| state.out.as_ptr())
}

/// Decodes, checks and parses one downloaded list.
///
/// Result: `{"channels": [{"name", "url"}]}`; error `NO_CHANNEL_LIST` if the
/// data is not a playlist (e.g. the login page of the box).
///
/// # Safety
///
/// `(ptr, len)` must be readable.
#[no_mangle]
pub unsafe extern "C" fn cc_parse_m3u(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller
    let data = unsafe { input(ptr, len) };
    with_state(|state| match m3u::read(data) {
        Some(channels) => {
            #[derive(Serialize)]
            struct Reply {
                channels: Vec<FritzChannel>,
            }
            reply(state, &Reply { channels })
        }
        None => error(state, "NO_CHANNEL_LIST", "the answer is not a channel list"),
    })
}

fn yes() -> bool {
    true
}

/// Input `{"box", "separate", "radio"}`; result: [`lists::Plan`]. Error
/// `INVALID_ADDRESS`.
///
/// # Safety
///
/// `(ptr, len)` must be readable.
#[no_mangle]
pub unsafe extern "C" fn cc_plan_lists(ptr: *const u8, len: usize) -> i32 {
    #[derive(Deserialize)]
    struct Input {
        #[serde(rename = "box", default)]
        address: String,
        #[serde(default)]
        separate: bool,
        #[serde(default = "yes")]
        radio: bool,
    }
    // SAFETY: guaranteed by the caller
    let data = unsafe { input(ptr, len) };
    with_state(|state| {
        let input: Input = match parse_json(state, data) {
            Ok(input) => input,
            Err(e) => return e,
        };
        match lists::plan(&input.address, input.separate, input.radio) {
            Some(plan) => reply(state, &plan),
            None => error(
                state,
                "INVALID_ADDRESS",
                &format!("“{}” is not a valid address", input.address.trim()),
            ),
        }
    })
}

/// Input `{"lists": {"tv", "hd", "sd", "radio"}, "separate", "radio",
/// "numbers"}` with the parsed entries of each list (`null`: missing);
/// `numbers`: in the order of the operator's channel numbers.
/// Result: `{"channels", "lists", "muxes", "duplicates", "order"}`, `order`
/// ([`Order`]) only with `numbers`. Makes the list the
/// current one (ends a running session).
///
/// # Safety
///
/// `(ptr, len)` must be readable.
#[no_mangle]
pub unsafe extern "C" fn cc_build_channels(ptr: *const u8, len: usize, now_ms: f64) -> i32 {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Input {
        #[serde(default)]
        lists: Lists,
        #[serde(default)]
        separate: bool,
        #[serde(default = "yes")]
        radio: bool,
        #[serde(default)]
        numbers: bool,
    }
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct MuxOut<'a> {
        key: &'a str,
        scan_url: &'a str,
        fallback_url: &'a str,
        channels: Vec<&'a str>,
    }
    #[derive(Serialize)]
    struct Reply<'a> {
        channels: &'a [Channel],
        lists: &'a DisplayLists,
        muxes: Vec<MuxOut<'a>>,
        duplicates: usize,
        #[serde(skip_serializing_if = "Option::is_none")]
        order: Option<Order>,
    }
    // SAFETY: guaranteed by the caller
    let data = unsafe { input(ptr, len) };
    with_state(|state| {
        let input: Input = match parse_json(state, data) {
            Ok(input) => input,
            Err(e) => return e,
        };
        let settings = Settings {
            separate: input.separate,
            radio: input.radio,
        };
        let (duplicates, order) = if input.numbers {
            let (duplicates, order) =
                state.core.build_channels_by_number(&input.lists, settings, time(now_ms));
            (duplicates, Some(order))
        } else {
            (state.core.build_channels(&input.lists, settings, time(now_ms)), None)
        };
        let core = &state.core;
        let reply_value = Reply {
            channels: core.channels(),
            lists: core.display_lists(),
            muxes: core
                .muxes()
                .iter()
                .map(|mux| MuxOut {
                    key: &mux.key,
                    scan_url: &mux.scan_url,
                    fallback_url: &mux.fallback_url,
                    channels: mux.channels.iter().map(|c| c.identity.as_str()).collect(),
                })
                .collect(),
            duplicates,
            order,
        };
        match serde_json::to_vec(&reply_value) {
            Ok(bytes) => {
                state.out = bytes;
                state.out.len() as i32
            }
            Err(e) => error(state, "INTERNAL", &e.to_string()),
        }
    })
}

/// Starts the session of a multiplex: input is a channel id or a multiplex
/// key (UTF-8). Result: `{"mux": key | null}`.
///
/// # Safety
///
/// `(ptr, len)` must be readable.
#[no_mangle]
pub unsafe extern "C" fn cc_tune(ptr: *const u8, len: usize, now_ms: f64) -> i32 {
    // SAFETY: guaranteed by the caller
    let data = unsafe { input(ptr, len) };
    let target = String::from_utf8_lossy(data);
    with_state(|state| {
        #[derive(Serialize)]
        struct Reply {
            mux: Option<String>,
        }
        let mux = state.core.tune(&target, time(now_ms)).map(str::to_owned);
        reply(state, &Reply { mux })
    })
}

/// Ends the session. Result: `{}`.
#[no_mangle]
pub extern "C" fn cc_untune(now_ms: f64) -> i32 {
    with_state(|state| {
        state.core.untune(time(now_ms));
        reply(state, &serde_json::Map::new())
    })
}

/// Feeds `len` bytes of 188-byte TS packets. Returns the number of pending
/// changes (0: nothing changed). Writes no JSON.
///
/// # Safety
///
/// `(ptr, len)` must be readable.
#[no_mangle]
pub unsafe extern "C" fn cc_feed(ptr: *const u8, len: usize, now_ms: f64) -> i32 {
    // SAFETY: guaranteed by the caller
    let data = unsafe { input(ptr, len) };
    with_state(|state| state.core.feed(data, time(now_ms)) as i32)
}

/// Returns and clears the pending changes: a JSON array of
/// `{"type": "service" | "epg" | "mux" | "numbers" | "time", …}`.
#[no_mangle]
pub extern "C" fn cc_changes(now_ms: f64) -> i32 {
    with_state(|state| {
        let changes = state.core.take_changes(time(now_ms));
        reply(state, &changes)
    })
}

/// Input: channel id. Result: `{"channelId", "status", "events"}` with at
/// most `max` programmes that have not ended.
///
/// # Safety
///
/// `(ptr, len)` must be readable.
#[no_mangle]
pub unsafe extern "C" fn cc_epg(ptr: *const u8, len: usize, now_ms: f64, max: u32) -> i32 {
    // SAFETY: guaranteed by the caller
    let id = String::from_utf8_lossy(unsafe { input(ptr, len) });
    with_state(|state| {
        let value = state.core.epg(&id, time(now_ms), max as usize);
        reply(state, &value)
    })
}

/// Input: channel id. Result: `{"now": Programme | null, "next": …}`.
///
/// # Safety
///
/// `(ptr, len)` must be readable.
#[no_mangle]
pub unsafe extern "C" fn cc_now_next(ptr: *const u8, len: usize, now_ms: f64) -> i32 {
    // SAFETY: guaranteed by the caller
    let id = String::from_utf8_lossy(unsafe { input(ptr, len) });
    with_state(|state| {
        let value = state.core.now_next(&id, time(now_ms));
        reply(state, &value)
    })
}

/// Input: channel id. Result: `{"channelId", "status", "service", "scrambled",
/// "mux", "lastScan"}`.
///
/// # Safety
///
/// `(ptr, len)` must be readable.
#[no_mangle]
pub unsafe extern "C" fn cc_status(ptr: *const u8, len: usize, now_ms: f64) -> i32 {
    // SAFETY: guaranteed by the caller
    let id = String::from_utf8_lossy(unsafe { input(ptr, len) });
    with_state(|state| {
        let value = state.core.status(&id, time(now_ms));
        reply(state, &value)
    })
}

/// Result: the state of every multiplex, in list order.
#[no_mangle]
pub extern "C" fn cc_mux_status(now_ms: f64) -> i32 {
    with_state(|state| {
        let value = state.core.mux_status(time(now_ms));
        reply(state, &value)
    })
}

/// Input `{"retryAt": {"<mux key>": ms}}` (may be empty). Result: the
/// multiplex to scan next, or `null`.
///
/// # Safety
///
/// `(ptr, len)` must be readable.
#[no_mangle]
pub unsafe extern "C" fn cc_next_scan(ptr: *const u8, len: usize, now_ms: f64) -> i32 {
    #[derive(Deserialize, Default)]
    #[serde(rename_all = "camelCase")]
    struct Input {
        #[serde(default)]
        retry_at: BTreeMap<String, f64>,
    }
    // SAFETY: guaranteed by the caller
    let data = unsafe { input(ptr, len) };
    with_state(|state| {
        let input: Input = if data.is_empty() {
            Input::default()
        } else {
            match parse_json(state, data) {
                Ok(input) => input,
                Err(e) => return e,
            }
        };
        let retry_at = input
            .retry_at
            .into_iter()
            .map(|(key, at)| (key, time(at)))
            .collect();
        let value = state.core.next_scan(time(now_ms), &retry_at);
        reply(state, &value)
    })
}

/// Result: the tables of the running session, or `null`.
#[no_mangle]
pub extern "C" fn cc_session() -> i32 {
    with_state(|state| {
        let value = state.core.session();
        reply(state, &value)
    })
}

/// Result: the programmes of a service (also of services without a channel).
#[no_mangle]
pub extern "C" fn cc_service_events(onid: u32, tsid: u32, sid: u32, now_ms: f64) -> i32 {
    with_state(|state| {
        let key = ServiceKey {
            original_network_id: onid as u16,
            transport_stream_id: tsid as u16,
            service_id: sid as u16,
        };
        let value = state.core.service_events(key, time(now_ms));
        reply(state, &value)
    })
}

/// Result: the snapshot of the EPG store (JSON, for IndexedDB).
#[no_mangle]
pub extern "C" fn cc_export() -> i32 {
    with_state(|state| {
        state.out = state.core.export();
        state.out.len() as i32
    })
}

/// Replaces the EPG store with a snapshot of [`cc_export`]; ended events
/// are dropped. Result: `{"services", "channels", "muxes"}`. Error
/// `BAD_SNAPSHOT` (the store is kept).
///
/// # Safety
///
/// `(ptr, len)` must be readable.
#[no_mangle]
pub unsafe extern "C" fn cc_import(ptr: *const u8, len: usize, now_ms: f64) -> i32 {
    // SAFETY: guaranteed by the caller
    let data = unsafe { input(ptr, len) };
    with_state(|state| {
        if !state.core.import(data, time(now_ms)) {
            return error(state, "BAD_SNAPSHOT", "not a programme data snapshot");
        }
        let (services, channels, muxes) = state.core.store_counts();
        #[derive(Serialize)]
        struct Reply {
            services: usize,
            channels: usize,
            muxes: usize,
        }
        reply(
            state,
            &Reply {
                services,
                channels,
                muxes,
            },
        )
    })
}

/// Removes ended events. Result: `{}`.
#[no_mangle]
pub extern "C" fn cc_prune(now_ms: f64) -> i32 {
    with_state(|state| {
        state.core.prune(time(now_ms));
        reply(state, &serde_json::Map::new())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Calls an ABI function with `input` and returns `(ok, json)`.
    fn call(f: impl FnOnce(*const u8, usize) -> i32, input: &[u8]) -> (bool, serde_json::Value) {
        let ptr = cc_alloc(input.len());
        // SAFETY: `ptr` has room for `input`
        unsafe { std::ptr::copy_nonoverlapping(input.as_ptr(), ptr, input.len()) };
        let n = f(ptr, input.len());
        // SAFETY: from `cc_alloc(input.len())`
        unsafe { cc_free(ptr, input.len()) };
        out(n)
    }

    fn out(n: i32) -> (bool, serde_json::Value) {
        let len = n.unsigned_abs() as usize;
        // SAFETY: the module wrote `len` bytes there
        let bytes = unsafe { std::slice::from_raw_parts(cc_out_ptr(), len) };
        (n >= 0, serde_json::from_slice(bytes).unwrap())
    }

    #[test]
    fn parses_and_plans_through_the_abi() {
        let (ok, json) = call(|p, l| unsafe { cc_parse_m3u(p, l) }, b"#EXTM3U\n#EXTINF:0,ZDF HD\nrtsp://x/?freq=322\n");
        assert!(ok);
        assert_eq!(json["channels"][0]["name"], "ZDF HD");
        let (ok, json) = call(|p, l| unsafe { cc_parse_m3u(p, l) }, b"<html>");
        assert!(!ok);
        assert_eq!(json["code"], "NO_CHANNEL_LIST");

        let (ok, json) = call(|p, l| unsafe { cc_plan_lists(p, l) }, br#"{"box":"192.168.178.1","separate":false,"radio":true}"#);
        assert!(ok);
        assert_eq!(json["steps"][0]["url"], "http://192.168.178.1/dvb/m3u/tv.m3u");
        assert_eq!(json["steps"][0]["on404"][1]["list"], "sd");
        assert_eq!(json["hint"]["list"], "hd");
        let (ok, json) = call(|p, l| unsafe { cc_plan_lists(p, l) }, br#"{"box":"fritz box"}"#);
        assert!(!ok);
        assert_eq!(json["code"], "INVALID_ADDRESS");
        let (ok, json) = call(|p, l| unsafe { cc_plan_lists(p, l) }, b"{");
        assert!(!ok);
        assert_eq!(json["code"], "BAD_INPUT");
    }

    #[test]
    fn builds_and_exports_through_the_abi() {
        let input = br#"{"lists":{"tv":[{"name":"Das Erste HD","url":"rtsp://192.168.178.1:554/?avm=1&freq=314&msys=dvbc&mtype=256qam&sr=6900&pids=0,16,17,18,20,5100"}],"radio":[{"name":"Bayern 1","url":"rtsp://192.168.178.1:554/?avm=1&freq=610&msys=dvbc&mtype=256qam&sr=6900&pids=0,16,17,18,20,7000"}]},"separate":false,"radio":true}"#;
        let (ok, json) = call(|p, l| unsafe { cc_build_channels(p, l, 1.0e12) }, input);
        assert!(ok, "{json}");
        assert_eq!(json["channels"][0]["num"], 1);
        assert_eq!(json["channels"][1]["num"], 201);
        assert_eq!(json["channels"][1]["kind"], "radio");
        assert_eq!(json["lists"]["radio"].as_array().unwrap().len(), 1);
        assert_eq!(json["muxes"][0]["key"], "314/dvbc/256qam/6900");

        let (ok, json) = out(cc_mux_status(1.0e12));
        assert!(ok);
        assert_eq!(json[0]["urgency"], "missing");
        let (ok, json) = call(|p, l| unsafe { cc_next_scan(p, l, 1.0e12) }, b"");
        assert!(ok);
        assert_eq!(json["mux"], "314/dvbc/256qam/6900");

        let n = cc_export();
        let (ok, snapshot) = out(n);
        assert!(ok);
        let text = serde_json::to_vec(&snapshot).unwrap();
        let (ok, json) = call(|p, l| unsafe { cc_import(p, l, 1.0e12) }, &text);
        assert!(ok, "{json}");
        let (ok, json) = call(|p, l| unsafe { cc_import(p, l, 1.0e12) }, b"nope");
        assert!(!ok);
        assert_eq!(json["code"], "BAD_SNAPSHOT");
    }
}
