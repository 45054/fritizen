// SPDX-FileCopyrightText: 2026 Televido contributors
// SPDX-FileContributor: Claude (Anthropic)
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Derived from televido-fritz (https://github.com/45054/televido-fritz, commit 29efd33),
// file src/fritzbox/epg/store.rs. Modified for Fritizen on 2026-12-17: `BTreeMap`/`BTreeSet`
// instead of the hash maps (deterministic order, no random keys on wasm32); events
// remember whether they came from a schedule table (`Event::schedule`, for the status
// `pf`/`full`); a limit on the number of services; `add_eit` returns whether events were
// kept; new accessors for the incremental feed of `core.rs` (`set_channel`,
// `mark_scanned`, `touch`, `upcoming`, `status`, `last_scan`) and `try_from_json`.
// The rules (overlap replacement, rescan times, urgency) and the upstream tests are
// unchanged. Modified on 2026-12-21: a horizon of 36 hours and up to 128 events per service
// (upstream: 12 hours, 8 events), for programme data that is kept across starts; the test
// of the event limit follows the constant. Modified on 2026-12-23: events have marks
// (marks.rs), and the store keeps the operator's channel numbers (nit.rs) and what the last
// reading of a multiplex said about its services (`Reading`); a multiplex with a channel that was
// never looked up is due (`scan_urgency`).

//! The programme data collected from the multiplexes.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use crate::{
    marks::Marks,
    mux::{match_services, Mux},
    nit::{Numbers, MAX_NUMBERS},
    scan::Scan,
    si::{Eit, Pat, Sdt, ServiceKey},
};

/// Events starting later than this are not kept. Fritizen: 36 hours (upstream: 12), so that
/// what one evening's reading brought still serves the next evening (the kept snapshot).
const HORIZON: i64 = 36 * 3600;
/// Number of upcoming events kept per service. Fritizen: 128 (upstream: 8); in 36 hours the
/// recordings had 1 to 100 events per service, half of the services up to about 50.
const MAX_EVENTS: usize = 128;
/// A multiplex is not scanned again within this time.
const MIN_RESCAN: i64 = 5 * 60;
/// Services without any events are checked again after this time.
const NO_DATA_RETRY: i64 = 30 * 60;
/// Data older than this is refreshed.
const MAX_AGE: i64 = 45 * 60;
/// Events of more services than this are only kept for known channels.
const MAX_SERVICES: usize = 2000;
/// Bytes of event texts kept. The programmes of a cable network with some
/// hundred channels take two to three megabytes; beyond this budget no new
/// events are taken until old ones have ended.
const TEXT_BUDGET: usize = 12 * 1024 * 1024;
/// The texts are counted every so many sections (and every section while the
/// budget is used up).
const COUNT_EVERY: u32 = 128;
/// Times a snapshot may name: 2000-01-01 to 2100-01-01.
const TIME_MIN: i64 = 946_684_800;
const TIME_MAX: i64 = 4_102_444_800;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Event {
    pub id: u16,
    /// Unix timestamp.
    pub start: i64,
    /// Unix timestamp.
    pub end: i64,
    pub title: String,
    pub subtitle: Option<String>,
    pub description: Option<String>,
    /// The event came from a schedule table (0x50–0x6F), not only from
    /// present/following.
    #[serde(default)]
    pub schedule: bool,
    /// Subtitles, sound, age and genre as one number; left out of the
    /// snapshot when nothing is announced (and missing in older ones).
    #[serde(rename = "m", default, skip_serializing_if = "Marks::is_empty")]
    pub marks: Marks,
}

/// What is known about the programme of a channel.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum EpgStatus {
    /// No current or future events.
    None,
    /// Only events of the present/following tables.
    Pf,
    /// Events of the schedule tables, too.
    Full,
}

/// The running and the following event of a channel.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NowNext {
    pub current: Option<Event>,
    pub next: Option<Event>,
}

/// Why a multiplex should be scanned, from the least to the most urgent.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Urgency {
    /// The data is old, or a channel without data is checked again.
    Refresh,
    /// A channel shows no programme: the multiplex was never scanned, or the
    /// events of a channel ran out.
    Missing,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
struct ServiceEvents {
    /// Sorted by start time, without overlaps.
    events: Vec<Event>,
    /// When events were last received.
    updated: i64,
}

impl ServiceEvents {
    fn current(&self, now: i64) -> Option<&Event> {
        self.events
            .iter()
            .find(|event| event.start <= now && now < event.end)
    }

    fn sort(&mut self) {
        self.events.sort_by_key(|event| event.start);
    }
}

/// What the last reading of a multiplex said about its services. A list that
/// comes later has other channels as a rule (the radio list shown, HD and SD
/// apart): they are matched against this, without another reading.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
struct Reading {
    onid: u16,
    tsid: u16,
    /// Service id, PMT PID and name of the services with a name.
    services: Vec<(u16, u16, String)>,
    /// The channels of the list of that time that are no service of it.
    without: Vec<String>,
}

#[derive(Clone, Debug, Default)]
pub struct EpgStore {
    services: BTreeMap<ServiceKey, ServiceEvents>,
    /// The service of every channel, by [`crate::mux::identity`].
    channels: BTreeMap<String, ServiceKey>,
    /// When every multiplex was scanned the last time, by [`Mux::key`].
    scans: BTreeMap<String, i64>,
    /// By [`Mux::key`].
    readings: BTreeMap<String, Reading>,
    /// The operator's channel numbers, of all services of the network, and
    /// the id of the network they are of (unknown in older snapshots).
    numbers: Numbers,
    network: Option<u16>,
    /// Sections taken since the texts were counted, and whether the count was
    /// over [`TEXT_BUDGET`].
    since_count: u32,
    full: bool,
}

#[derive(Deserialize)]
struct Snapshot {
    services: Vec<(ServiceKey, ServiceEvents)>,
    channels: Vec<(String, ServiceKey)>,
    scans: Vec<(String, i64)>,
    /// By multiplex: original network id, transport stream id, and service
    /// id and number in turn. Missing in older snapshots.
    #[serde(default)]
    numbers: Vec<(u16, u16, Vec<u16>)>,
    #[serde(default)]
    network: Option<u16>,
    /// Missing in older snapshots, too.
    #[serde(default)]
    readings: Vec<(String, Reading)>,
}

/// [`Snapshot`] for writing: nothing is copied.
#[derive(Serialize)]
struct SnapshotRef<'a> {
    services: Vec<(ServiceKey, &'a ServiceEvents)>,
    channels: Vec<(&'a String, ServiceKey)>,
    scans: Vec<(&'a String, i64)>,
    numbers: Vec<(u16, u16, Vec<u16>)>,
    network: Option<u16>,
    readings: Vec<(&'a String, &'a Reading)>,
}

fn pack_numbers(numbers: &Numbers) -> Vec<(u16, u16, Vec<u16>)> {
    let mut packed: Vec<(u16, u16, Vec<u16>)> = Vec::new();
    for (key, number) in numbers {
        let (onid, tsid) = (key.original_network_id, key.transport_stream_id);
        match packed.last_mut() {
            Some(last) if (last.0, last.1) == (onid, tsid) => {
                last.2.extend([key.service_id, *number]);
            }
            _ => packed.push((onid, tsid, vec![key.service_id, *number])),
        }
    }
    packed
}

fn unpack_numbers(packed: &[(u16, u16, Vec<u16>)]) -> Numbers {
    packed
        .iter()
        .flat_map(|(onid, tsid, services)| {
            services.as_chunks::<2>().0.iter().map(|[service_id, number]| {
                let key = ServiceKey {
                    original_network_id: *onid,
                    transport_stream_id: *tsid,
                    service_id: *service_id,
                };
                (key, *number)
            })
        })
        .filter(|(_, number)| *number != 0)
        .take(MAX_NUMBERS)
        .collect()
}

impl EpgStore {
    pub fn from_json(json: &[u8], now: i64) -> Self {
        Self::try_from_json(json, now).unwrap_or_default()
    }

    /// Like [`Self::from_json`], but `None` if `json` is not a snapshot.
    pub fn try_from_json(json: &[u8], now: i64) -> Option<Self> {
        let snapshot = serde_json::from_slice::<Snapshot>(json).ok()?;

        let mut store = Self {
            services: snapshot.services.into_iter().collect(),
            channels: snapshot.channels.into_iter().collect(),
            scans: snapshot.scans.into_iter().collect(),
            readings: snapshot.readings.into_iter().collect(),
            numbers: unpack_numbers(&snapshot.numbers),
            network: snapshot.network,
            since_count: 0,
            full: false,
        };
        // A snapshot comes back from storage: it is held to what `add_eit`
        // keeps, whatever wrote it.
        for service in store.services.values_mut() {
            service.events.retain(|event| {
                TIME_MIN <= event.start && event.start < event.end && event.end <= TIME_MAX
            });
            service.sort();
            let mut end = i64::MIN;
            service.events.retain(|event| {
                let after = event.start >= end;
                if after {
                    end = event.end;
                }
                after
            });
            service.events.truncate(MAX_EVENTS);
            service.updated = service.updated.clamp(0, now.max(0));
        }
        store.scans.retain(|_, time| (TIME_MIN..=now).contains(time));
        store.prune(now);
        store.full = store.text_bytes() > TEXT_BUDGET;
        if store.full {
            return None;
        }
        Some(store)
    }

    /// Bytes of all event texts.
    fn text_bytes(&self) -> usize {
        self.services
            .values()
            .flat_map(|service| &service.events)
            .map(|event| {
                event.title.len()
                    + event.subtitle.as_ref().map_or(0, String::len)
                    + event.description.as_ref().map_or(0, String::len)
            })
            .sum()
    }

    /// Serializes the data of the known channels. Events of services that
    /// were only announced by other multiplexes are dropped.
    pub fn to_json(&self) -> serde_json::Result<Vec<u8>> {
        let known: BTreeSet<_> = self.channels.values().collect();

        serde_json::to_vec(&SnapshotRef {
            services: self
                .services
                .iter()
                .filter(|(key, _)| known.contains(key))
                .map(|(key, events)| (*key, events))
                .collect(),
            channels: self
                .channels
                .iter()
                .map(|(identity, key)| (identity, *key))
                .collect(),
            scans: self.scans.iter().map(|(key, time)| (key, *time)).collect(),
            numbers: pack_numbers(&self.numbers),
            network: self.network,
            readings: self.readings.iter().collect(),
        })
    }

    /// Adds the result of a scan of `mux`.
    pub fn add_scan(&mut self, mux: &Mux, scan: &Scan, now: i64) {
        if let (Some(pat), Some(original_network_id)) = (&scan.pat, scan.original_network_id()) {
            for (identity, service) in
                match_services(mux, original_network_id, pat, scan.sdt.as_ref())
            {
                self.channels.insert(identity, service);
            }
            // without the tables nothing was received from the multiplex
            self.scans.insert(mux.key.clone(), now);
            self.note_reading(mux, original_network_id, pat, scan.sdt.as_ref());
        }
        for eit in &scan.eit {
            self.add_eit(eit, now);
        }
    }

    /// Adds the events of an EIT section. Events that overlap with new ones
    /// are replaced. Returns `true` if events were kept.
    pub fn add_eit(&mut self, eit: &Eit, now: i64) -> bool {
        let events: Vec<_> = eit
            .events
            .iter()
            .filter(|event| event.end > now && event.start < now + HORIZON)
            .collect();
        if events.is_empty() {
            return false;
        }
        if self.services.len() >= MAX_SERVICES
            && !self.services.contains_key(&eit.service)
            && !self.channels.values().any(|key| *key == eit.service)
        {
            return false;
        }
        self.since_count += 1;
        if self.since_count >= COUNT_EVERY || self.full {
            self.since_count = 0;
            self.full = self.text_bytes() > TEXT_BUDGET;
        }
        if self.full {
            return false;
        }

        let schedule = !eit.is_present_following();
        let service = self.services.entry(eit.service).or_default();
        for new in events {
            service.events.retain(|known| {
                known.id != new.event_id && (known.end <= new.start || new.end <= known.start)
            });
            service.events.push(Event {
                id: new.event_id,
                start: new.start,
                end: new.end,
                title: new.title.clone(),
                subtitle: new.subtitle.clone(),
                description: new.description.clone(),
                schedule,
                marks: new.marks,
            });
        }
        service.sort();
        service.events.truncate(MAX_EVENTS);
        service.updated = now;
        true
    }

    /// Removes events that have ended.
    ///
    /// The services of known channels are kept without events, which tells
    /// channels whose events ran out from channels without any.
    pub fn prune(&mut self, now: i64) {
        let known: BTreeSet<_> = self.channels.values().copied().collect();
        for service in self.services.values_mut() {
            service.events.retain(|event| event.end > now);
        }
        self.services
            .retain(|key, service| !service.events.is_empty() || known.contains(key));
    }

    /// Returns the running and the following event of a channel.
    pub fn now_next(&self, identity: &str, now: i64) -> Option<NowNext> {
        let service = self.services.get(self.channels.get(identity)?)?;
        let current = service.current(now).cloned();
        let following_start = current.as_ref().map_or(now, |current| current.end);
        let next = service
            .events
            .iter()
            .find(|event| event.start >= following_start && event.start > now)
            .cloned();

        (current.is_some() || next.is_some()).then_some(NowNext { current, next })
    }

    /// Returns whether scanning `mux` is useful, and how urgent it is: it was
    /// never scanned, a channel of it was not looked up by a scan (a new list
    /// entry), or the events of its channels ran out or are old.
    ///
    /// Multiplexes that announce the events of other multiplexes ("EIT
    /// other") keep the data of all channels up to date, so that they don't
    /// need to be scanned themselves.
    pub fn scan_urgency(&self, mux: &Mux, now: i64) -> Option<Urgency> {
        let Some(&last_scan) = self.scans.get(&mux.key) else {
            return Some(Urgency::Missing);
        };
        if mux.channels.iter().any(|c| !self.looked_up(&mux.key, &c.identity)) {
            return Some(Urgency::Missing);
        }
        let since_scan = now - last_scan;
        if since_scan < MIN_RESCAN {
            return None;
        }

        mux.channels
            .iter()
            .filter_map(|channel| {
                let events = self
                    .channels
                    .get(&channel.identity)
                    .and_then(|service| self.services.get(service));
                match events {
                    // the service doesn't provide events, or isn't known
                    None => (since_scan >= NO_DATA_RETRY).then_some(Urgency::Refresh),
                    Some(events) if events.events.iter().all(|event| event.end <= now) => {
                        if events.updated >= last_scan {
                            // the events ran out, although the last scan
                            // still provided some
                            Some(Urgency::Missing)
                        } else {
                            // the last scan provided no events anymore
                            (since_scan >= NO_DATA_RETRY).then_some(Urgency::Refresh)
                        }
                    }
                    Some(events) => (events.current(now).is_none()
                        || now - events.updated >= MAX_AGE)
                        .then_some(Urgency::Refresh),
                }
            })
            .max()
    }
}

// Fritizen additions: accessors for the incremental feed and the queries.
impl EpgStore {
    /// The service of a channel, by [`crate::mux::identity`].
    pub fn service(&self, identity: &str) -> Option<ServiceKey> {
        self.channels.get(identity).copied()
    }

    /// Remembers the service of a channel. Returns `true` if it changed.
    pub fn set_channel(&mut self, identity: &str, service: ServiceKey) -> bool {
        if self.channels.get(identity) == Some(&service) {
            return false;
        }
        self.channels.insert(identity.to_owned(), service);
        true
    }

    /// Forgets the service of a channel that is no longer matched. Returns
    /// whether it had one.
    pub fn unset_channel(&mut self, identity: &str) -> bool {
        self.channels.remove(identity).is_some()
    }

    /// Remembers what a reading of `mux` said, after its channels got their
    /// services: the services, and which channels are none of them.
    pub fn note_reading(&mut self, mux: &Mux, onid: u16, pat: &Pat, sdt: Option<&Sdt>) {
        let reading = self.readings.entry(mux.key.clone()).or_default();
        if let Some(sdt) = sdt {
            reading.onid = onid;
            reading.tsid = pat.transport_stream_id;
            reading.services = pat
                .programs
                .iter()
                .filter_map(|(id, pmt_pid)| {
                    let (_, name) = sdt.services.iter().find(|(service, _)| service == id)?;
                    Some((*id, *pmt_pid, name.clone()))
                })
                .collect();
        }
        reading.without = mux
            .channels
            .iter()
            .filter(|c| !self.channels.contains_key(&c.identity))
            .map(|c| c.identity.clone())
            .collect();
    }

    /// Whether a reading of its multiplex said which service a channel is, or
    /// that it is none.
    pub fn looked_up(&self, mux_key: &str, identity: &str) -> bool {
        self.channels.contains_key(identity)
            || self
                .readings
                .get(mux_key)
                .is_some_and(|reading| reading.without.iter().any(|id| id == identity))
    }

    /// Matches channels that no reading looked up with the services the last
    /// reading of their multiplex named. Only a service of the channel's own
    /// name counts: the PIDs of a list that is newer than the reading may mean
    /// other services by now. A channel that finds none stays not looked up.
    /// A service goes over to the new channel of its name, as in a reading.
    pub fn match_known(&mut self, muxes: &[Mux]) {
        for mux in muxes {
            let Some(reading) = self.readings.get(&mux.key) else {
                continue;
            };
            let mut without = Vec::new();
            let new: Vec<_> = mux
                .channels
                .iter()
                .filter(|c| !self.looked_up(&mux.key, &c.identity))
                .collect();
            if new.is_empty() {
                continue;
            }
            let pat = Pat {
                transport_stream_id: reading.tsid,
                programs: reading.services.iter().map(|(id, pid, _)| (*id, *pid)).collect(),
            };
            let sdt = Sdt {
                original_network_id: reading.onid,
                transport_stream_id: reading.tsid,
                services: reading.services.iter().map(|(id, _, name)| (*id, name.clone())).collect(),
                scrambled: Vec::new(),
            };
            let matches = match_services(mux, reading.onid, &pat, Some(&sdt));
            for channel in &mux.channels {
                let found = matches.iter().find(|(identity, _)| *identity == channel.identity);
                if !new.iter().any(|c| c.identity == channel.identity) {
                    // A known channel gives its service up only to a new entry that has it
                    // by its name. That the reading no longer finds it says nothing: the
                    // reading may hold a part of the services (a tune left early, a lost
                    // section).
                    let taken = found.is_none()
                        && self.channels.get(&channel.identity).is_some_and(|known| {
                            matches.iter().any(|(identity, service)| {
                                service.service_id == known.service_id
                                    && new.iter().any(|c| {
                                        c.identity == *identity
                                            && sdt.services.iter().any(|(id, name)| *id == service.service_id && *name == c.name)
                                    })
                            })
                        });
                    if taken {
                        self.channels.remove(&channel.identity);
                        without.push(channel.identity.clone());
                    }
                } else if let Some((identity, service)) = found.filter(|(_, service)| {
                    sdt.services.iter().any(|(id, name)| *id == service.service_id && *name == channel.name)
                }) {
                    self.channels.insert(identity.clone(), *service);
                }
            }
            if let Some(reading) = self.readings.get_mut(&mux.key) {
                reading.without.append(&mut without);
            }
        }
    }

    /// Adds what a snapshot has and this store has not: what was read since
    /// the start stays, whenever the snapshot arrives.
    pub fn merge(&mut self, kept: Self, now: i64) {
        for (key, old) in kept.services {
            let service = self.services.entry(key).or_default();
            let new = service.events.len();
            for event in old.events {
                let known = service.events[..new].iter().any(|e| {
                    e.id == event.id || (e.start < event.end && event.start < e.end)
                });
                if !known {
                    service.events.push(event);
                }
            }
            service.sort();
            service.events.truncate(MAX_EVENTS);
            service.updated = service.updated.max(old.updated);
        }
        for (identity, service) in kept.channels {
            if !self.readings.values().any(|r| r.without.contains(&identity)) {
                self.channels.entry(identity).or_insert(service);
            }
        }
        for (key, time) in kept.scans {
            let scan = self.scans.entry(key).or_insert(time);
            *scan = time.max(*scan);
        }
        for (key, reading) in kept.readings {
            self.readings.entry(key).or_insert(reading);
        }
        let other_network = matches!((self.network, kept.network), (Some(a), Some(b)) if a != b);
        if self.numbers.is_empty() && !other_network {
            self.numbers = kept.numbers;
            self.network = self.network.or(kept.network);
        }
        self.prune(now);
        self.full = self.text_bytes() > TEXT_BUDGET;
    }

    /// Replaces the operator's channel numbers with those of the complete
    /// table of `network`. Returns `true` if they changed. A table without any
    /// number changes nothing, unless it is of another network than the
    /// numbers: those are a former operator's.
    pub fn set_numbers(&mut self, network: u16, numbers: Numbers) -> bool {
        if numbers.is_empty() && !self.numbers.is_empty() && self.network.is_none_or(|n| n == network) {
            return false;
        }
        self.network = Some(network);
        let changed = numbers != self.numbers;
        self.numbers = numbers;
        changed
    }

    /// How many services have a number.
    pub fn numbers(&self) -> usize {
        self.numbers.len()
    }

    /// The operator's number of a channel, by [`crate::mux::identity`].
    pub fn number(&self, identity: &str) -> Option<u16> {
        self.numbers.get(self.channels.get(identity)?).copied()
    }

    /// Remembers when a multiplex was scanned (as `add_scan` does when the
    /// scan identified the multiplex).
    pub fn mark_scanned(&mut self, mux_key: &str, now: i64) {
        self.scans.insert(mux_key.to_owned(), now);
    }

    /// When a multiplex was scanned the last time.
    pub fn last_scan(&self, mux_key: &str) -> Option<i64> {
        self.scans.get(mux_key).copied()
    }

    /// Marks the events of `service` as received at `now`.
    pub fn touch(&mut self, service: ServiceKey, now: i64) {
        if let Some(events) = self.services.get_mut(&service) {
            events.updated = now;
        }
    }

    /// The events of a channel that have not ended, sorted by start.
    pub fn upcoming(&self, identity: &str, now: i64) -> Vec<&Event> {
        self.channels
            .get(identity)
            .and_then(|service| self.services.get(service))
            .map(|service| {
                service
                    .events
                    .iter()
                    .filter(|event| event.end > now)
                    .collect()
            })
            .unwrap_or_default()
    }

    /// What is known about the programme of a channel.
    pub fn status(&self, identity: &str, now: i64) -> EpgStatus {
        let events = self.upcoming(identity, now);
        if events.is_empty() {
            EpgStatus::None
        } else if events.iter().any(|event| event.schedule) {
            EpgStatus::Full
        } else {
            EpgStatus::Pf
        }
    }

    /// The events of a service, sorted by start (including ended ones that
    /// were not pruned yet).
    pub fn service_events(&self, service: ServiceKey) -> &[Event] {
        self.services
            .get(&service)
            .map_or(&[], |events| events.events.as_slice())
    }

    /// `(services, channels, multiplexes)` in the store.
    pub fn counts(&self) -> (usize, usize, usize) {
        (self.services.len(), self.channels.len(), self.scans.len())
    }
}

#[cfg(test)]
mod tests {
    use super::{
        super::{
            mux::group,
            scan::Scan,
            si::{EitEvent, Pat},
        },
        *,
    };
    use crate::m3u::FritzChannel;

    const NOW: i64 = 1_700_000_000;
    const URL: &str = "rtsp://192.168.178.1:554/?avm=1&freq=450&msys=dvbc&mtype=256qam&sr=6900&pids=0,16,17,18,20,100,110";

    fn mux() -> Mux {
        group(&[FritzChannel {
            name: "Channel".to_owned(),
            url: URL.to_owned(),
        }])
        .remove(0)
    }

    fn service() -> ServiceKey {
        ServiceKey {
            original_network_id: 1,
            transport_stream_id: 2,
            service_id: 3,
        }
    }

    fn event(id: u16, start: i64, end: i64, title: &str) -> EitEvent {
        EitEvent {
            event_id: id,
            start,
            end,
            title: title.to_owned(),
            subtitle: None,
            description: Some(format!("About {title}")),
            marks: Marks::default(),
        }
    }

    fn eit(section_number: u8, events: Vec<EitEvent>) -> Eit {
        Eit {
            table_id: 0x4E,
            service: service(),
            version: 0,
            section_number,
            events,
        }
    }

    fn scan(events: Vec<EitEvent>) -> Scan {
        Scan {
            pat: Some(Pat {
                transport_stream_id: 2,
                programs: vec![(3, 100)],
            }),
            sdt: None,
            eit: vec![eit(0, events)],
        }
    }

    fn identity() -> String {
        mux().channels[0].identity.clone()
    }

    #[test]
    fn returns_current_and_next_event() {
        let mut store = EpgStore::default();
        // the service of the channel is unknown before the first scan
        store.add_eit(&eit(0, vec![event(1, NOW - 60, NOW + 60, "A")]), NOW);
        assert_eq!(store.now_next(&identity(), NOW), None);

        store.add_scan(
            &mux(),
            &scan(vec![
                event(1, NOW - 60, NOW + 60, "A"),
                event(2, NOW + 60, NOW + 600, "B"),
            ]),
            NOW,
        );

        let now_next = store.now_next(&identity(), NOW).unwrap();
        assert_eq!(now_next.current.unwrap().title, "A");
        assert_eq!(now_next.next.unwrap().title, "B");

        // the next event becomes current without new data
        let now_next = store.now_next(&identity(), NOW + 120).unwrap();
        assert_eq!(now_next.current.unwrap().title, "B");
        assert_eq!(now_next.next, None);

        // everything has ended
        assert_eq!(store.now_next(&identity(), NOW + 700), None);
        assert_eq!(store.now_next("unknown", NOW), None);
    }

    #[test]
    fn finds_next_event_without_current_one() {
        let mut store = EpgStore::default();
        store.add_scan(
            &mux(),
            &scan(vec![event(2, NOW + 600, NOW + 900, "B")]),
            NOW,
        );

        let now_next = store.now_next(&identity(), NOW).unwrap();
        assert_eq!(now_next.current, None);
        assert_eq!(now_next.next.unwrap().title, "B");
    }

    #[test]
    fn replaces_overlapping_events() {
        let mut store = EpgStore::default();
        store.add_scan(
            &mux(),
            &scan(vec![
                event(1, NOW - 60, NOW + 60, "Old"),
                event(2, NOW + 60, NOW + 600, "Later"),
            ]),
            NOW,
        );
        // the broadcaster changed the schedule: a longer event with a new ID
        store.add_eit(&eit(0, vec![event(5, NOW - 60, NOW + 300, "New")]), NOW + 1);
        // and updated an event with the same ID
        store.add_eit(
            &eit(1, vec![event(2, NOW + 300, NOW + 900, "Later!")]),
            NOW + 1,
        );

        let now_next = store.now_next(&identity(), NOW).unwrap();
        assert_eq!(now_next.current.unwrap().title, "New");
        let next = now_next.next.unwrap();
        assert_eq!((next.title.as_str(), next.end), ("Later!", NOW + 900));
    }

    #[test]
    fn ignores_ended_and_distant_events() {
        let mut store = EpgStore::default();
        store.add_scan(
            &mux(),
            &scan(vec![
                event(1, NOW - 600, NOW - 1, "Ended"),
                event(2, NOW + HORIZON + 1, NOW + HORIZON + 100, "Far away"),
            ]),
            NOW,
        );
        assert_eq!(store.now_next(&identity(), NOW), None);
    }

    #[test]
    fn decides_which_multiplexes_to_scan() {
        let mux = mux();
        let mut store = EpgStore::default();
        assert_eq!(
            store.scan_urgency(&mux, NOW),
            Some(Urgency::Missing),
            "never scanned"
        );

        store.add_scan(&mux, &scan(vec![event(1, NOW - 60, NOW + 600, "A")]), NOW);
        assert_eq!(store.scan_urgency(&mux, NOW + 10), None, "just scanned");
        assert_eq!(store.scan_urgency(&mux, NOW + 400), None, "data is current");

        // the events ran out
        assert_eq!(
            store.scan_urgency(&mux, NOW + 601 + MIN_RESCAN),
            Some(Urgency::Missing),
            "data ran out"
        );

        // data that EIT other of another multiplex provides keeps it fresh
        store.add_eit(
            &eit(0, vec![event(2, NOW + 600, NOW + 5000, "B")]),
            NOW + 700,
        );
        assert_eq!(store.scan_urgency(&mux, NOW + 1000), None);
        // but not forever
        assert_eq!(
            store.scan_urgency(&mux, NOW + 700 + MAX_AGE),
            Some(Urgency::Refresh)
        );
    }

    #[test]
    fn refreshes_channels_between_events() {
        let mux = mux();
        let mut store = EpgStore::default();
        store.add_scan(
            &mux,
            &scan(vec![event(1, NOW + 600, NOW + 900, "Later")]),
            NOW,
        );
        assert_eq!(
            store.scan_urgency(&mux, NOW + MIN_RESCAN),
            Some(Urgency::Refresh)
        );
    }

    #[test]
    fn prioritizes_channels_whose_events_ran_out() {
        let mux = mux();
        let mut store = EpgStore::default();
        store.add_scan(&mux, &scan(vec![event(1, NOW - 60, NOW + 600, "A")]), NOW);

        // the scan of another multiplex removes the ended events
        store.prune(NOW + 700);
        assert_eq!(store.now_next(&identity(), NOW + 700), None);
        assert_eq!(store.scan_urgency(&mux, NOW + 700), Some(Urgency::Missing));

        // the same after a restart
        let loaded = EpgStore::from_json(&store.to_json().unwrap(), NOW + 700);
        assert_eq!(loaded.scan_urgency(&mux, NOW + 700), Some(Urgency::Missing));

        // if the next scan provides no events, the service is checked rarely
        store.add_scan(&mux, &scan(vec![]), NOW + 700);
        assert_eq!(store.scan_urgency(&mux, NOW + 700 + MIN_RESCAN), None);
        assert_eq!(
            store.scan_urgency(&mux, NOW + 700 + NO_DATA_RETRY),
            Some(Urgency::Refresh)
        );
    }

    #[test]
    fn rescans_services_without_events_rarely() {
        let mux = mux();
        let mut store = EpgStore::default();
        store.add_scan(&mux, &scan(vec![]), NOW);

        assert_eq!(store.scan_urgency(&mux, NOW + MIN_RESCAN + 1), None);
        assert_eq!(
            store.scan_urgency(&mux, NOW + NO_DATA_RETRY),
            Some(Urgency::Refresh)
        );
    }

    #[test]
    fn does_not_remember_scans_without_data() {
        let mux = mux();
        let mut store = EpgStore::default();
        store.add_scan(&mux, &Scan::default(), NOW);
        assert_eq!(store.scan_urgency(&mux, NOW + 1), Some(Urgency::Missing));
    }

    #[test]
    fn keeps_a_limited_number_of_events() {
        let mut store = EpgStore::default();
        let events = (0..MAX_EVENTS as u16 + 12)
            .map(|i| event(i, NOW + i as i64 * 100, NOW + (i as i64 + 1) * 100, "Show"))
            .collect();
        store.add_scan(&mux(), &scan(events), NOW);

        assert_eq!(store.services[&service()].events.len(), MAX_EVENTS);
        // the earliest ones are kept
        assert_eq!(store.services[&service()].events[0].id, 0);
    }

    #[test]
    fn only_caches_services_of_known_channels() {
        let mut store = EpgStore::default();
        store.add_scan(&mux(), &scan(vec![event(1, NOW - 60, NOW + 60, "A")]), NOW);

        let other = Eit {
            service: ServiceKey {
                original_network_id: 9,
                transport_stream_id: 9,
                service_id: 9,
            },
            ..eit(0, vec![event(2, NOW - 60, NOW + 60, "Other")])
        };
        store.add_eit(&other, NOW);
        assert_eq!(store.services.len(), 2);

        let loaded = EpgStore::from_json(&store.to_json().unwrap(), NOW);
        assert_eq!(loaded.services.len(), 1);
        assert!(loaded.services.contains_key(&service()));

        // after the events ended, only the service of the channel is kept
        store.prune(NOW + 100);
        assert_eq!(store.services.len(), 1);
        assert!(store.services[&service()].events.is_empty());
    }

    #[test]
    fn round_trips_through_json() {
        let mut store = EpgStore::default();
        store.add_scan(
            &mux(),
            &scan(vec![
                event(1, NOW - 60, NOW + 60, "A"),
                event(2, NOW + 60, NOW + 600, "B"),
            ]),
            NOW,
        );

        let json = store.to_json().unwrap();
        // events that ended in the meantime are dropped
        let loaded = EpgStore::from_json(&json, NOW + 100);
        let now_next = loaded.now_next(&identity(), NOW + 100).unwrap();
        assert_eq!(now_next.current.unwrap().title, "B");
        assert_eq!(loaded.scan_urgency(&mux(), NOW + 100), None);

        assert!(EpgStore::from_json(b"{ not json", NOW).services.is_empty());
        assert!(EpgStore::from_json(b"", NOW).channels.is_empty());
    }

    // Fritizen additions

    #[test]
    fn reports_the_status_of_a_channel() {
        let mut store = EpgStore::default();
        assert_eq!(store.status(&identity(), NOW), EpgStatus::None);
        store.add_scan(&mux(), &scan(vec![event(1, NOW - 60, NOW + 60, "A")]), NOW);
        assert_eq!(store.status(&identity(), NOW), EpgStatus::Pf);
        let schedule = Eit {
            table_id: 0x50,
            ..eit(0, vec![event(2, NOW + 60, NOW + 600, "B")])
        };
        assert!(store.add_eit(&schedule, NOW));
        assert_eq!(store.status(&identity(), NOW), EpgStatus::Full);
        assert_eq!(
            store.upcoming(&identity(), NOW).iter().map(|e| e.id).collect::<Vec<_>>(),
            [1, 2]
        );
        // only the schedule event is left
        assert_eq!(store.status(&identity(), NOW + 61), EpgStatus::Full);
        assert_eq!(store.status(&identity(), NOW + 601), EpgStatus::None);
        // the flag survives the snapshot
        let loaded = EpgStore::from_json(&store.to_json().unwrap(), NOW);
        assert_eq!(loaded.status(&identity(), NOW + 61), EpgStatus::Full);
    }

    #[test]
    fn limits_the_number_of_services() {
        let mut store = EpgStore::default();
        store.add_scan(&mux(), &scan(vec![]), NOW);
        for id in 0..MAX_SERVICES as u16 + 10 {
            let other = Eit {
                service: ServiceKey {
                    original_network_id: 9,
                    transport_stream_id: 9,
                    service_id: id,
                },
                ..eit(0, vec![event(1, NOW - 60, NOW + 60, "Other")])
            };
            store.add_eit(&other, NOW);
        }
        assert_eq!(store.services.len(), MAX_SERVICES);
        // a known channel is still accepted
        assert!(store.add_eit(&eit(0, vec![event(1, NOW - 60, NOW + 60, "A")]), NOW));
        assert_eq!(store.now_next(&identity(), NOW).unwrap().current.unwrap().title, "A");
    }

    #[test]
    fn tracks_channels_and_scans_incrementally() {
        let mut store = EpgStore::default();
        assert!(store.set_channel("x", service()));
        assert!(!store.set_channel("x", service()));
        assert_eq!(store.service("x"), Some(service()));
        assert_eq!(store.last_scan("m"), None);
        store.mark_scanned("m", NOW);
        assert_eq!(store.last_scan("m"), Some(NOW));
        assert!(EpgStore::try_from_json(b"[]", NOW).is_none());
        assert_eq!(store.counts(), (0, 1, 1));
    }

    #[test]
    fn holds_a_snapshot_to_what_the_store_keeps() {
        let mut store = EpgStore::default();
        store.add_scan(&mux(), &scan(vec![event(1, NOW - 60, NOW + 60, "A")]), NOW);
        let plain = |id: u16, start: i64, end: i64| Event {
            id,
            start,
            end,
            title: format!("E{id}"),
            subtitle: None,
            description: None,
            marks: Marks::default(),
            schedule: true,
        };
        {
            let kept = store.services.get_mut(&service()).unwrap();
            kept.updated = i64::MAX;
            // out of order, one inside another, the end before the start, times no clock shows
            kept.events = vec![
                plain(5, NOW + 900, NOW + 1200),
                plain(2, NOW + 60, NOW + 600),
                plain(3, NOW + 100, NOW + 200),
                plain(4, NOW + 700, NOW + 650),
                plain(6, i64::MIN, i64::MAX),
                plain(7, NOW + 2000, i64::MAX),
                plain(8, -5, NOW + 50),
            ];
            for n in 0..2 * MAX_EVENTS as i64 {
                kept.events
                    .push(plain(100 + n as u16, NOW + 3000 + n * 10, NOW + 3010 + n * 10));
            }
        }
        store.scans.insert("later".to_owned(), NOW + 5);
        store.scans.insert("never".to_owned(), i64::MIN);

        let loaded = EpgStore::try_from_json(&store.to_json().unwrap(), NOW).unwrap();
        let kept = &loaded.services[&service()];
        assert_eq!(kept.updated, NOW);
        assert_eq!(kept.events.len(), MAX_EVENTS);
        let ids: Vec<_> = kept.events.iter().take(4).map(|event| event.id).collect();
        assert_eq!(ids, [2, 5, 100, 101]);
        assert!(kept.events.windows(2).all(|pair| pair[0].end <= pair[1].start));
        assert_eq!(loaded.scans.len(), 1);
        let now_next = loaded.now_next(&identity(), NOW + 100).unwrap();
        assert_eq!(now_next.current.unwrap().title, "E2");
        assert_eq!(now_next.next.unwrap().title, "E5");
    }

    #[test]
    fn takes_no_more_text_than_the_budget() {
        let mut store = EpgStore::default();
        let text = "x".repeat(4000);
        let section = |service_id: u16, n: i64| Eit {
            service: ServiceKey {
                original_network_id: 9,
                transport_stream_id: 9,
                service_id,
            },
            ..eit(
                0,
                vec![EitEvent {
                    description: Some(text.clone()),
                    ..event(n as u16, NOW + n * 600, NOW + (n + 1) * 600, "T")
                }],
            )
        };
        let mut refused = 0;
        for service_id in 0..300 {
            for n in 0..16 {
                if !store.add_eit(&section(service_id, n), NOW) {
                    refused += 1;
                }
            }
        }
        assert!(refused > 0);
        // counted every COUNT_EVERY sections: at most that many sections over
        assert!(store.text_bytes() <= TEXT_BUDGET + COUNT_EVERY as usize * 4100);
        assert!(!store.add_eit(&section(1000, 0), NOW));

        // when events have ended, there is room again
        store.prune(NOW + 15 * 600);
        assert!(store.add_eit(&section(1000, 15), NOW + 15 * 600));
    }

    #[test]
    fn snapshot_keeps_marks_and_numbers() {
        let marks: Marks = serde_json::from_str("4193").unwrap(); // 0x1061: Film, 12, subtitles
        let mut store = EpgStore::default();
        store.set_channel("a", service());
        let marked = EitEvent { marks, ..event(1, NOW - 10, NOW + 10, "A") };
        store.add_eit(&eit(0, vec![marked, event(2, NOW + 10, NOW + 20, "B")]), NOW);
        let other = ServiceKey { service_id: 4, ..service() };
        let numbers = Numbers::from([(service(), 7), (other, 300)]);
        assert!(store.set_numbers(9, numbers.clone()));
        assert!(!store.set_numbers(9, numbers));
        assert!(!store.set_numbers(9, Numbers::new()));

        let json = String::from_utf8(store.to_json().unwrap()).unwrap();
        assert_eq!(json.matches("\"m\":").count(), 1);
        assert!(json.contains(r#""numbers":[[1,2,[3,7,4,300]]]"#), "{json}");
        let store = EpgStore::from_json(json.as_bytes(), NOW);
        assert_eq!(store.now_next("a", NOW).unwrap().current.unwrap().marks, marks);
        assert_eq!((store.numbers(), store.number("a"), store.number("b")), (2, Some(7), None));

        // the snapshot of a version without marks and numbers
        let old = json.replace(r#","m":4193"#, "").replace(r#","numbers":[[1,2,[3,7,4,300]]]"#, "");
        assert!(!old.contains("\"m\":") && !old.contains("numbers"));
        let store = EpgStore::try_from_json(old.as_bytes(), NOW).unwrap();
        assert!(store.now_next("a", NOW).unwrap().current.unwrap().marks.is_empty());
        assert_eq!(store.numbers(), 0);
    }

    #[test]
    fn drops_the_numbers_of_another_network() {
        let numbers = Numbers::from([(service(), 7)]);
        let mut store = EpgStore::default();
        assert!(store.set_numbers(9, numbers.clone()));
        let kept = store.to_json().unwrap();
        // the next start, in another network whose table has no numbers
        let mut store = EpgStore::from_json(&kept, NOW);
        assert!(!store.set_numbers(9, Numbers::new()));
        assert_eq!(store.numbers(), 1);
        assert!(store.set_numbers(8, Numbers::new()));
        assert_eq!(store.numbers(), 0);
        // a snapshot that arrives after that does not bring them back
        store.merge(EpgStore::from_json(&kept, NOW), NOW);
        assert_eq!(store.numbers(), 0);

        // a snapshot that does not say the network is read, and learns it with the next table
        let old = String::from_utf8(kept).unwrap().replace("\"network\":9,", "").replace(",\"readings\":[]", "");
        assert!(!old.contains("network\"") && !old.contains("readings"));
        let mut store = EpgStore::try_from_json(old.as_bytes(), NOW).unwrap();
        assert!(!store.set_numbers(8, Numbers::new()));
        assert_eq!(store.numbers(), 1);
        assert!(!store.set_numbers(9, numbers));
        assert!(store.set_numbers(8, Numbers::new()));
    }

    #[test]
    fn a_snapshot_adds_to_what_was_read_since_the_start() {
        let titles = |store: &EpgStore, id: &str| -> Vec<String> {
            store.upcoming(id, NOW).iter().map(|e| e.title.clone()).collect()
        };
        let other = ServiceKey { service_id: 4, ..service() };
        let mut kept = EpgStore::default();
        kept.set_channel("a", service());
        kept.set_channel("b", other);
        kept.add_eit(&eit(0, vec![event(1, NOW - 10, NOW + 10, "old"), event(2, NOW + 10, NOW + 20, "later")]), NOW - 100);
        kept.add_eit(&Eit { service: other, ..eit(0, vec![event(1, NOW, NOW + 10, "B")]) }, NOW - 100);
        kept.mark_scanned("m1", NOW - 100);
        kept.mark_scanned("m2", NOW - 100);
        kept.set_numbers(9, Numbers::from([(other, 5)]));

        let mut store = EpgStore::default();
        store.set_channel("a", service());
        store.add_eit(&eit(0, vec![event(1, NOW - 10, NOW + 10, "new")]), NOW);
        store.mark_scanned("m1", NOW);
        store.merge(kept, NOW);
        assert_eq!(titles(&store, "a"), ["new", "later"]);
        assert_eq!(titles(&store, "b"), ["B"]);
        assert_eq!((store.last_scan("m1"), store.last_scan("m2")), (Some(NOW), Some(NOW - 100)));
        assert_eq!(store.number("b"), Some(5));
    }
}
