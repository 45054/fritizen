// SPDX-FileCopyrightText: 2026 Televido contributors
// SPDX-FileContributor: Claude (Anthropic)
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Derived from televido-fritz (https://github.com/45054/televido-fritz, commit 29efd33),
// file src/fritzbox/epg/sweep.rs. Modified for Fritizen on 2026-12-17: only the choice of
// the next multiplex (`next_mux`) and the timing constants are kept; the loop that opens
// the RTSP sessions belongs to the engine. Times are milliseconds passed in by the
// caller instead of `Instant`. The upstream test is kept with that change.

//! Keeps the programme guide up to date by visiting the multiplexes while
//! the tuner is idle. The engine runs the sweep; this module decides which
//! multiplex comes next.

use std::{cmp::Reverse, collections::BTreeMap};

use crate::{
    mux::Mux,
    store::{EpgStore, Urgency},
};

/// Pause after playback ended before the tuner is used again.
pub const SETTLE_MS: i64 = 3_000;
/// How often is checked whether a multiplex needs to be scanned.
pub const POLL_MS: i64 = 60_000;
/// Pause before a multiplex that failed is tried again.
pub const RETRY_MS: i64 = 5 * 60_000;

/// Returns the multiplex to scan next: the most urgent one, and of equally
/// urgent ones the first, so that the channels at the top of the list are
/// filled first. Multiplexes that failed are skipped until they are retried.
///
/// `now` is in seconds (the unit of the store), `retry_at` and `now_ms` in
/// milliseconds.
pub fn next_mux<'a>(
    store: &EpgStore,
    muxes: &'a [Mux],
    retry_at: &BTreeMap<String, i64>,
    now: i64,
    now_ms: i64,
) -> Option<(Urgency, &'a Mux)> {
    muxes
        .iter()
        .filter(|mux| retry_at.get(&mux.key).is_none_or(|retry| *retry <= now_ms))
        .filter_map(|mux| Some((store.scan_urgency(mux, now)?, mux)))
        // unlike `max_by_key`, `min_by_key` returns the first of equal ones
        .min_by_key(|(urgency, _)| Reverse(*urgency))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        m3u::FritzChannel,
        mux,
        scan::Scan,
        si::{Eit, EitEvent, Pat, ServiceKey},
    };

    const NOW: i64 = 1_700_000_000;

    /// Three multiplexes with one channel each.
    fn muxes() -> Vec<Mux> {
        mux::group(&[450, 338, 594].map(|frequency| FritzChannel {
            name: format!("Channel {frequency}"),
            url: format!(
                "rtsp://192.168.178.1:554/?avm=1&freq={frequency}&msys=dvbc&mtype=256qam&sr=6900&pids=0,16,17,18,20,100,110"
            ),
        }))
    }

    /// A scan at `time` that provides a long event of the channel.
    fn scan(transport_stream_id: u16, time: i64) -> Scan {
        Scan {
            pat: Some(Pat {
                transport_stream_id,
                programs: vec![(3, 100)],
            }),
            sdt: None,
            eit: vec![Eit {
                table_id: 0x4E,
                service: ServiceKey {
                    original_network_id: 1,
                    transport_stream_id,
                    service_id: 3,
                },
                version: 0,
                section_number: 0,
                events: vec![EitEvent {
                    event_id: 1,
                    start: time - 60,
                    end: time + 24 * 3600,
                    title: "Show".to_owned(),
                    subtitle: None,
                    description: None,
                    marks: Default::default(),
                }],
            }],
        }
    }

    #[test]
    fn scans_channels_without_programme_first() {
        let muxes = muxes();
        let instant = 0;
        let mut retry_at = BTreeMap::new();
        let mut store = EpgStore::default();
        let next = |store: &EpgStore, retry_at: &BTreeMap<String, i64>, instant| {
            next_mux(store, &muxes, retry_at, NOW, instant).map(|(_, mux)| mux.key.clone())
        };

        // the data of the first multiplex is old, the others have none
        store.add_scan(&muxes[0], &scan(1, NOW - 3600), NOW - 3600);
        assert_eq!(store.scan_urgency(&muxes[0], NOW), Some(Urgency::Refresh));
        assert_eq!(
            next(&store, &retry_at, instant),
            Some(muxes[1].key.clone()),
            "the first multiplex without data comes first"
        );

        // multiplexes that failed are skipped until they are retried
        retry_at.insert(muxes[1].key.clone(), instant + 60_000);
        assert_eq!(next(&store, &retry_at, instant), Some(muxes[2].key.clone()));
        assert_eq!(
            next(&store, &retry_at, instant + 60_000),
            Some(muxes[1].key.clone())
        );

        // old data is refreshed afterwards
        store.add_scan(&muxes[1], &scan(2, NOW), NOW);
        store.add_scan(&muxes[2], &scan(3, NOW), NOW);
        assert_eq!(next(&store, &retry_at, instant), Some(muxes[0].key.clone()));

        store.add_scan(&muxes[0], &scan(1, NOW), NOW);
        assert_eq!(next(&store, &retry_at, instant), None);
    }
}
