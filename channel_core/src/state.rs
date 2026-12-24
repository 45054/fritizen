// SPDX-License-Identifier: GPL-3.0-or-later

//! The state behind the wasm interface: the channel list, the EPG store and
//! the session of the multiplex that is currently tuned.
//!
//! A session starts with [`Core::tune`] (a channel id or a multiplex key) and
//! ends with [`Core::untune`] or the next `tune`. While it runs, [`Core::feed`]
//! takes the transport stream packets of the SI PIDs and updates the store
//! right away: the service of every channel of the multiplex (PAT/SDT),
//! the events (EIT present/following and schedule, actual and other), the
//! operator's channel numbers (NIT) and the time (TDT/TOT). Repeated sections are recognized by version and CRC and
//! skipped before parsing; feeding does not allocate unless a section is new.
//!
//! When a session ends, the multiplex counts as scanned at that time and the
//! services that delivered events count as updated at that time — the same
//! state upstream's `EpgStore::add_scan` leaves after a scan.
//!
//! All times passed in are milliseconds since the Unix epoch; the store works
//! in seconds like upstream.

use std::collections::{BTreeMap, BTreeSet};

use serde::Serialize;

use crate::{
    channels::{self, Channel, DisplayLists, Lists, Settings},
    marks::MarksReply,
    mux::{match_services, Mux, SERVICE_INFORMATION_PIDS},
    nit::{Nit, NitCollector, PID_NIT, TABLE_NIT_ACTUAL},
    order::{self, Order},
    scan::{Collector, MAX_DURATION_MS},
    si::{Eit, Pat, Sdt, ServiceKey, TimeSection, PID_EIT, PID_PAT, PID_SDT, PID_TDT},
    store::{EpgStatus, EpgStore, Event, Urgency},
    sweep,
    ts::{Section, SectionAssembler},
};

const TABLE_PAT: u8 = 0x00;
const TABLE_SDT_ACTUAL: u8 = 0x42;
const TABLE_EIT_FIRST: u8 = 0x4E;
const TABLE_EIT_LAST: u8 = 0x6F;
const TABLE_TDT: u8 = 0x70;
const TABLE_TOT: u8 = 0x73;
/// Expired events are removed at most this often while feeding (ms).
const PRUNE_INTERVAL_MS: i64 = 60_000;

fn seconds(ms: i64) -> i64 {
    ms.div_euclid(1000)
}

/// Schedule tables beyond the first of a kind (0x51–0x5F, 0x61–0x6F) cover
/// day 4 and later and can't contain events within the horizon of the store
/// (36 hours), so they are not parsed.
fn is_relevant_eit(table_id: u8) -> bool {
    matches!(table_id, 0x4E | 0x4F | 0x50 | 0x60)
}

/// A programme as the interface sees it (`Programme` of
/// docs/engine-interface.md, plus `id` and `sub`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Programme {
    pub id: u16,
    pub start: i64,
    pub end: i64,
    pub title: String,
    /// The extended description, or the short text if there is none.
    pub desc: String,
    /// The short text (often episode title or genre), may be empty.
    pub sub: String,
    /// What the programme is announced with; left out when nothing is.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub marks: Option<MarksReply>,
}

impl From<&Event> for Programme {
    fn from(event: &Event) -> Self {
        let sub = event.subtitle.clone().unwrap_or_default();
        Self {
            id: event.id,
            start: event.start * 1000,
            end: event.end * 1000,
            title: event.title.clone(),
            desc: event.description.clone().unwrap_or_else(|| sub.clone()),
            sub,
            marks: (!event.marks.is_empty()).then(|| event.marks.reply()),
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EpgReply {
    pub channel_id: String,
    pub status: EpgStatus,
    pub events: Vec<Programme>,
}

#[derive(Clone, Debug, Serialize)]
pub struct NowNextReply {
    pub now: Option<Programme>,
    pub next: Option<Programme>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelStatus {
    pub channel_id: String,
    pub status: EpgStatus,
    pub service: Option<ServiceKey>,
    pub scrambled: bool,
    pub mux: String,
    pub last_scan: Option<i64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MuxStatus {
    pub key: String,
    pub scan_url: String,
    pub fallback_url: String,
    pub channels: Vec<String>,
    /// When the multiplex was last scanned (ms), `None` if never.
    pub last_scan: Option<i64>,
    /// `missing` before `refresh`; `None`: no scan needed now.
    pub urgency: Option<&'static str>,
    /// This multiplex is tuned now.
    pub tuned: bool,
    /// Tuned and the present/following events of all its channels arrived.
    pub complete: bool,
    /// Tuned: when a sweep scan should end at the latest (ms).
    pub deadline: Option<i64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NextScan {
    pub mux: String,
    pub scan_url: String,
    pub fallback_url: String,
    pub reason: &'static str,
    /// Multiplexes that need a scan now, this one included.
    pub pending: usize,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub mux: Option<String>,
    pub started: i64,
    pub transport_stream_id: Option<u16>,
    pub original_network_id: Option<u16>,
    /// `(service_id, pmt_pid)` from the PAT.
    pub programs: Vec<(u16, u16)>,
    /// `(service_id, name)` from the SDT.
    pub services: Vec<(u16, String)>,
    pub scrambled: Vec<u16>,
    pub eit_sections: usize,
    pub complete: bool,
    pub deadline: i64,
    pub last_new_pf: Option<i64>,
    pub mapped: Vec<(String, ServiceKey)>,
    pub sections: SectionCounts,
}

/// Counts of the sections seen in the session (for diagnostics).
#[derive(Clone, Copy, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SectionCounts {
    pub total: u32,
    pub parsed: u32,
    pub invalid: u32,
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Change {
    /// A channel was matched with a service (or its scrambling changed).
    #[serde(rename_all = "camelCase")]
    Service {
        channel_id: String,
        onid: u16,
        tsid: u16,
        sid: u16,
        scrambled: bool,
        sdt_name: Option<String>,
    },
    /// The programme data of a channel changed; query it with `epg`.
    #[serde(rename_all = "camelCase")]
    Epg {
        channel_id: String,
        status: EpgStatus,
    },
    /// The tuned multiplex was identified, or its present/following data is
    /// complete.
    #[serde(rename_all = "camelCase")]
    Mux {
        mux: String,
        tsid: u16,
        onid: u16,
        complete: bool,
    },
    /// The operator's channel numbers were read and differ from the ones
    /// known before. The current list keeps its order.
    Numbers { count: usize },
    /// Time from the TDT or TOT.
    #[serde(rename_all = "camelCase")]
    Time {
        utc: i64,
        source: &'static str,
        offset_min: Option<i32>,
        next_change: Option<i64>,
        next_offset_min: Option<i32>,
    },
}

struct Session {
    mux: Option<usize>,
    started: i64,
    collector: Collector,
    mapped: bool,
    complete: bool,
    /// Services that received events in this session.
    touched: BTreeSet<ServiceKey>,
    counts: SectionCounts,
    /// CRC of the last PAT and of every SDT section, to skip repetitions.
    pat_crc: Option<u32>,
    sdt_crcs: BTreeMap<u8, u32>,
    nit: NitCollector,
}

#[derive(Default)]
struct Pending {
    services: BTreeSet<usize>,
    epg: BTreeSet<usize>,
    mux: Option<(u16, u16, bool)>,
    time: Option<TimeSection>,
    numbers: bool,
}

impl Pending {
    fn len(&self) -> usize {
        self.services.len() + self.epg.len() + usize::from(self.mux.is_some())
            + usize::from(self.time.is_some())
            + usize::from(self.numbers)
    }
}

pub struct Core {
    channels: Vec<Channel>,
    lists: DisplayLists,
    by_id: BTreeMap<String, usize>,
    muxes: Vec<Mux>,
    /// Channel indices per service, rebuilt when mappings change.
    by_service: BTreeMap<ServiceKey, Vec<usize>>,
    scrambled: BTreeSet<ServiceKey>,
    sdt_names: BTreeMap<ServiceKey, String>,
    store: EpgStore,
    session: Option<Session>,
    assembler: SectionAssembler,
    pending: Pending,
    last_prune: i64,
}

impl Default for Core {
    fn default() -> Self {
        Self::new()
    }
}

impl Core {
    pub fn new() -> Self {
        Self {
            channels: Vec::new(),
            lists: DisplayLists::default(),
            by_id: BTreeMap::new(),
            muxes: Vec::new(),
            by_service: BTreeMap::new(),
            scrambled: BTreeSet::new(),
            sdt_names: BTreeMap::new(),
            store: EpgStore::default(),
            session: None,
            assembler: SectionAssembler::new(&[PID_PAT, PID_NIT, PID_SDT, PID_EIT, PID_TDT]),
            pending: Pending::default(),
            last_prune: i64::MIN,
        }
    }

    // ---- channels ----

    /// Builds the channel list and makes it the current one. A running
    /// session goes on with the new list, unless its multiplex is not in it.
    pub fn build_channels(
        &mut self,
        lists: &Lists,
        settings: Settings,
        now_ms: i64,
    ) -> usize {
        self.build(lists, settings, false, now_ms).0
    }

    /// Like [`Self::build_channels`], in the order of the operator's numbers
    /// as far as they are known by now ([`order::apply`]).
    pub fn build_channels_by_number(
        &mut self,
        lists: &Lists,
        settings: Settings,
        now_ms: i64,
    ) -> (usize, Order) {
        let (duplicates, order) = self.build(lists, settings, true, now_ms);
        (duplicates, order.expect("asked for"))
    }

    fn build(
        &mut self,
        lists: &Lists,
        settings: Settings,
        by_number: bool,
        now_ms: i64,
    ) -> (usize, Option<Order>) {
        let mut built = channels::build(lists, settings);
        let tuned = self.session.as_ref().and_then(|s| s.mux);
        let tuned = tuned.and_then(|m| built.muxes.iter().position(|b| b.key == self.muxes[m].key));
        if tuned.is_none() {
            self.untune(now_ms);
        }
        self.store.match_known(&built.muxes);
        let order = by_number.then(|| {
            order::apply(
                &mut built,
                self.store.numbers(),
                // a channel without a frequency has no multiplex to read
                |c| c.mux.is_empty() || self.store.looked_up(&c.mux, &c.id),
                |c| self.store.number(&c.id),
            )
        });
        let mut channels = built.channels;
        for channel in &mut channels {
            channel.enc = self
                .store
                .service(&channel.id)
                .is_some_and(|key| self.scrambled.contains(&key));
        }
        self.by_id = channels
            .iter()
            .enumerate()
            .map(|(i, c)| (c.id.clone(), i))
            .collect();
        self.channels = channels;
        self.lists = built.lists;
        self.muxes = built.muxes;
        self.rebuild_by_service();
        self.pending = Pending::default();
        if let Some((session, m)) = self.session.as_mut().zip(tuned) {
            session.mux = Some(m);
            session.mapped = false;
            session.complete = false;
            session.collector.set_wanted(self.muxes[m].channel_pids().collect());
            self.try_map(now_ms);
        }
        (built.duplicates, order)
    }

    pub fn channels(&self) -> &[Channel] {
        &self.channels
    }

    pub fn display_lists(&self) -> &DisplayLists {
        &self.lists
    }

    pub fn muxes(&self) -> &[Mux] {
        &self.muxes
    }

    fn rebuild_by_service(&mut self) {
        self.by_service.clear();
        for (i, channel) in self.channels.iter().enumerate() {
            if let Some(key) = self.store.service(&channel.id) {
                self.by_service.entry(key).or_default().push(i);
            }
        }
    }

    fn channel_index(&self, id: &str) -> Option<usize> {
        self.by_id.get(id).copied()
    }

    // ---- sessions ----

    /// Starts reading the SI of a multiplex: `target` is a channel id or a
    /// multiplex key; anything else starts a session without channels (the
    /// events are still stored by service). Returns the multiplex key.
    pub fn tune(&mut self, target: &str, now_ms: i64) -> Option<&str> {
        self.untune(now_ms);
        let mux = self
            .channel_index(target)
            .map(|i| self.channels[i].mux.as_str())
            .or(Some(target))
            .and_then(|key| self.muxes.iter().position(|m| m.key == key));
        let wanted = mux
            .map(|m| self.muxes[m].channel_pids().collect())
            .unwrap_or_default();
        self.assembler.reset();
        self.session = Some(Session {
            mux,
            started: now_ms,
            collector: Collector::new(wanted),
            mapped: false,
            complete: false,
            touched: BTreeSet::new(),
            counts: SectionCounts::default(),
            pat_crc: None,
            sdt_crcs: BTreeMap::new(),
            nit: NitCollector::default(),
        });
        mux.map(|m| self.muxes[m].key.as_str())
    }

    /// Ends the session: the multiplex counts as scanned now.
    pub fn untune(&mut self, now_ms: i64) {
        let Some(session) = self.session.take() else {
            return;
        };
        let now = seconds(now_ms);
        if let (true, Some(m)) = (session.mapped, session.mux) {
            let mux = &self.muxes[m];
            self.store.mark_scanned(&mux.key, now);
            // no names came in all that time: a channel without a service has none
            let collector = &session.collector;
            if let (None, Some(pat), Some(onid)) =
                (&collector.sdt, &collector.pat, collector.original_network_id())
            {
                if now_ms - session.started >= MAX_DURATION_MS {
                    self.store.note_reading(mux, onid, pat, None);
                }
            }
        }
        for service in session.touched {
            self.store.touch(service, now);
        }
        self.store.prune(now);
        self.last_prune = now_ms;
    }

    /// Feeds transport stream packets (a multiple of 188 bytes; a remainder
    /// is ignored). Returns the number of pending changes.
    pub fn feed(&mut self, data: &[u8], now_ms: i64) -> usize {
        if self.session.is_none() {
            return self.pending.len();
        }
        let mut assembler = std::mem::take(&mut self.assembler);
        assembler.push_data_with(data, |pid, section| self.on_section(pid, section, now_ms));
        self.assembler = assembler;

        if now_ms.saturating_sub(self.last_prune) >= PRUNE_INTERVAL_MS {
            self.store.prune(seconds(now_ms));
            self.last_prune = now_ms;
        }
        self.pending.len()
    }

    fn on_section(&mut self, pid: u16, data: &[u8], now_ms: i64) {
        let Some(&table_id) = data.first() else {
            return;
        };
        let Some(session) = &mut self.session else {
            return;
        };
        session.counts.total += 1;
        // the CRC at the end of a long section, used to recognize repetitions
        let crc = || -> u32 {
            data.len()
                .checked_sub(4)
                .and_then(|start| data[start..].try_into().ok())
                .map_or(0, u32::from_be_bytes)
        };
        match (pid, table_id) {
            (PID_PAT, TABLE_PAT) => {
                if session.pat_crc == Some(crc()) {
                    return;
                }
                if !Section::is_valid(data) {
                    session.counts.invalid += 1;
                    return;
                }
                session.pat_crc = Some(crc());
                let Some(pat) = Section::new(data.to_vec()).and_then(|s| Pat::parse(&s)) else {
                    return;
                };
                session.counts.parsed += 1;
                if session.collector.set_pat(pat) {
                    self.try_map(now_ms);
                }
            }
            (PID_NIT, TABLE_NIT_ACTUAL) => {
                if data.len() < 12 || session.nit.knows(u16::from_be_bytes([data[3], data[4]]), (data[5] >> 1) & 0x1F, data[6]) {
                    return;
                }
                if !Section::is_valid(data) {
                    session.counts.invalid += 1;
                    return;
                }
                let Some(nit) = Section::new(data.to_vec()).and_then(|s| Nit::parse(&s)) else {
                    return;
                };
                session.counts.parsed += 1;
                if let Some((network, numbers)) = session.nit.add(nit) {
                    if self.store.set_numbers(network, numbers) {
                        self.pending.numbers = true;
                    }
                }
            }
            (PID_SDT, TABLE_SDT_ACTUAL) => {
                let number = data.get(6).copied().unwrap_or_default();
                if session.sdt_crcs.get(&number) == Some(&crc()) {
                    return;
                }
                if !Section::is_valid(data) {
                    session.counts.invalid += 1;
                    return;
                }
                session.sdt_crcs.insert(number, crc());
                let Some(sdt) = Section::new(data.to_vec()).and_then(|s| Sdt::parse(&s)) else {
                    return;
                };
                session.counts.parsed += 1;
                if session.collector.add_sdt(sdt) {
                    self.try_map(now_ms);
                }
            }
            (PID_EIT, TABLE_EIT_FIRST..=TABLE_EIT_LAST) => {
                if !is_relevant_eit(table_id) || data.len() < 18 || data[1] & 0x80 == 0 {
                    return;
                }
                let service = ServiceKey {
                    original_network_id: u16::from_be_bytes([data[10], data[11]]),
                    transport_stream_id: u16::from_be_bytes([data[8], data[9]]),
                    service_id: u16::from_be_bytes([data[3], data[4]]),
                };
                let version = (data[5] >> 1) & 0x1F;
                let crc = crc();
                if session.collector.knows_eit(table_id, service, data[6], version, crc) {
                    return;
                }
                if !Section::is_valid(data) {
                    session.counts.invalid += 1;
                    return;
                }
                session.collector.is_new_eit(table_id, service, data[6], version, crc);
                let Some(eit) = Section::new(data.to_vec()).and_then(|s| Eit::parse(&s)) else {
                    return;
                };
                session.counts.parsed += 1;
                session.collector.note_eit(&eit, now_ms);
                self.add_eit(&eit, now_ms);
            }
            (PID_TDT, TABLE_TDT | TABLE_TOT) => {
                if let Some(time) = TimeSection::parse(data) {
                    session.counts.parsed += 1;
                    self.pending.time = Some(time);
                } else {
                    session.counts.invalid += 1;
                }
            }
            _ => (),
        }
    }

    fn add_eit(&mut self, eit: &Eit, now_ms: i64) {
        if self.store.add_eit(eit, seconds(now_ms)) {
            if let Some(session) = &mut self.session {
                session.touched.insert(eit.service);
            }
            if let Some(indices) = self.by_service.get(&eit.service) {
                self.pending.epg.extend(indices.iter().copied());
            }
        }
        let first_actual_pf = eit.table_id == TABLE_EIT_FIRST
            && self.session.as_ref().is_some_and(|s| !s.mapped);
        if first_actual_pf {
            self.try_map(now_ms);
        }
        self.check_complete();
    }

    /// Matches the channels of the tuned multiplex with the services, as
    /// soon as the PAT and the network id are known.
    fn try_map(&mut self, now_ms: i64) {
        let Some(session) = &self.session else {
            return;
        };
        let (Some(m), Some(pat), Some(onid)) = (
            session.mux,
            session.collector.pat.as_ref(),
            session.collector.original_network_id(),
        ) else {
            return;
        };
        let mux = &self.muxes[m];
        let sdt = session.collector.sdt.as_ref();
        let tsid = pat.transport_stream_id;
        let first = !session.mapped;
        let mux_key = mux.key.clone();
        let matches: Vec<(String, ServiceKey, bool, Option<String>)> =
            match_services(mux, onid, pat, sdt)
                .into_iter()
                .map(|(identity, service)| {
                    let scrambled =
                        sdt.is_some_and(|sdt| sdt.scrambled.contains(&service.service_id));
                    let name = sdt.and_then(|sdt| {
                        sdt.services
                            .iter()
                            .find(|(id, _)| *id == service.service_id)
                            .map(|(_, name)| name.clone())
                    });
                    (identity, service, scrambled, name)
                })
                .collect();
        // with the SDT the matching is final: channels that lost their service
        // (an earlier match by PMT PID went to a channel of the same name)
        let unmatched: Vec<String> = if sdt.is_some() {
            mux.channels
                .iter()
                .filter(|c| !matches.iter().any(|(identity, ..)| *identity == c.identity))
                .map(|c| c.identity.clone())
                .collect()
        } else {
            Vec::new()
        };

        let mut changed_mapping = false;
        for identity in unmatched {
            if self.store.unset_channel(&identity) {
                if let Some(i) = self.by_id.get(&identity).copied() {
                    self.channels[i].enc = false;
                    self.pending.epg.insert(i);
                }
                changed_mapping = true;
            }
        }
        for (identity, service, scrambled, name) in matches {
            let Some(i) = self.by_id.get(&identity).copied() else {
                continue;
            };
            let new_mapping = self.store.set_channel(&identity, service);
            let new_scrambled = scrambled != self.scrambled.contains(&service);
            if scrambled {
                self.scrambled.insert(service);
            } else {
                self.scrambled.remove(&service);
            }
            if let Some(name) = name {
                self.sdt_names.insert(service, name);
            }
            self.channels[i].enc = scrambled;
            if new_mapping || new_scrambled {
                self.pending.services.insert(i);
            }
            if new_mapping {
                self.pending.epg.insert(i);
                changed_mapping = true;
            }
        }
        if sdt.is_some() {
            self.store.note_reading(&self.muxes[m], onid, pat, sdt);
        }
        if changed_mapping {
            self.rebuild_by_service();
        }
        if first {
            if let Some(session) = &mut self.session {
                session.mapped = true;
            }
            self.store.mark_scanned(&mux_key, seconds(now_ms));
            self.pending.mux = Some((tsid, onid, false));
        }
        self.check_complete();
    }

    fn check_complete(&mut self) {
        let Some(session) = &mut self.session else {
            return;
        };
        if session.complete || !session.mapped || !session.collector.is_complete() {
            return;
        }
        session.complete = true;
        if let (Some(pat), Some(onid)) = (
            session.collector.pat.as_ref(),
            session.collector.original_network_id(),
        ) {
            self.pending.mux = Some((pat.transport_stream_id, onid, true));
        }
    }

    /// Returns and clears the pending changes.
    pub fn take_changes(&mut self, now_ms: i64) -> Vec<Change> {
        let pending = std::mem::take(&mut self.pending);
        let now = seconds(now_ms);
        let mut changes = Vec::with_capacity(pending.len());
        for i in pending.services {
            let channel = &self.channels[i];
            if let Some(key) = self.store.service(&channel.id) {
                changes.push(Change::Service {
                    channel_id: channel.id.clone(),
                    onid: key.original_network_id,
                    tsid: key.transport_stream_id,
                    sid: key.service_id,
                    scrambled: self.scrambled.contains(&key),
                    sdt_name: self.sdt_names.get(&key).cloned(),
                });
            }
        }
        for i in pending.epg {
            let channel = &self.channels[i];
            changes.push(Change::Epg {
                channel_id: channel.id.clone(),
                status: self.store.status(&channel.id, now),
            });
        }
        if let (Some((tsid, onid, complete)), Some(m)) = (
            pending.mux,
            self.session.as_ref().and_then(|s| s.mux),
        ) {
            changes.push(Change::Mux {
                mux: self.muxes[m].key.clone(),
                tsid,
                onid,
                complete,
            });
        }
        if pending.numbers {
            changes.push(Change::Numbers {
                count: self.store.numbers(),
            });
        }
        if let Some(time) = pending.time {
            let offset = time.local_offset.as_ref();
            changes.push(Change::Time {
                utc: time.utc * 1000,
                source: if time.is_tot { "tot" } else { "tdt" },
                offset_min: offset.map(|o| o.offset),
                next_change: offset.and_then(|o| o.time_of_change).map(|t| t * 1000),
                next_offset_min: offset.map(|o| o.next_offset),
            });
        }
        changes
    }

    // ---- queries ----

    /// The programmes of a channel that have not ended, at most `max`.
    pub fn epg(&self, channel_id: &str, now_ms: i64, max: usize) -> EpgReply {
        let now = seconds(now_ms);
        EpgReply {
            channel_id: channel_id.to_owned(),
            status: self.store.status(channel_id, now),
            events: self
                .store
                .upcoming(channel_id, now)
                .into_iter()
                .take(max)
                .map(Programme::from)
                .collect(),
        }
    }

    pub fn now_next(&self, channel_id: &str, now_ms: i64) -> NowNextReply {
        let now_next = self.store.now_next(channel_id, seconds(now_ms));
        NowNextReply {
            now: now_next
                .as_ref()
                .and_then(|n| n.current.as_ref())
                .map(Programme::from),
            next: now_next.as_ref().and_then(|n| n.next.as_ref()).map(Programme::from),
        }
    }

    pub fn status(&self, channel_id: &str, now_ms: i64) -> ChannelStatus {
        let service = self.store.service(channel_id);
        let mux = self
            .channel_index(channel_id)
            .map(|i| self.channels[i].mux.clone())
            .unwrap_or_default();
        ChannelStatus {
            channel_id: channel_id.to_owned(),
            status: self.store.status(channel_id, seconds(now_ms)),
            service,
            scrambled: service.is_some_and(|key| self.scrambled.contains(&key)),
            last_scan: self.store.last_scan(&mux).map(|t| t * 1000),
            mux,
        }
    }

    fn urgency(&self, mux: &Mux, now_ms: i64) -> Option<Urgency> {
        self.store.scan_urgency(mux, seconds(now_ms))
    }

    pub fn mux_status(&self, now_ms: i64) -> Vec<MuxStatus> {
        let tuned = self.session.as_ref().and_then(|s| s.mux);
        self.muxes
            .iter()
            .enumerate()
            .map(|(i, mux)| {
                let session = self.session.as_ref().filter(|_| tuned == Some(i));
                MuxStatus {
                    key: mux.key.clone(),
                    scan_url: mux.scan_url.clone(),
                    fallback_url: mux.fallback_url.clone(),
                    channels: mux.channels.iter().map(|c| c.identity.clone()).collect(),
                    last_scan: self.store.last_scan(&mux.key).map(|t| t * 1000),
                    urgency: self.urgency(mux, now_ms).map(urgency_name),
                    tuned: session.is_some(),
                    complete: session.is_some_and(|s| s.complete),
                    deadline: session.map(|s| s.collector.deadline(s.started)),
                }
            })
            .collect()
    }

    /// The multiplex the sweep should scan next (most urgent first, then
    /// list order). `retry_at` holds multiplexes that failed, with the time
    /// (ms) from which they may be tried again.
    pub fn next_scan(&self, now_ms: i64, retry_at: &BTreeMap<String, i64>) -> Option<NextScan> {
        let now = seconds(now_ms);
        let (urgency, mux) = sweep::next_mux(&self.store, &self.muxes, retry_at, now, now_ms)?;
        let pending = self
            .muxes
            .iter()
            .filter(|m| retry_at.get(&m.key).is_none_or(|retry| *retry <= now_ms))
            .filter(|m| self.store.scan_urgency(m, now).is_some())
            .count();
        Some(NextScan {
            mux: mux.key.clone(),
            scan_url: mux.scan_url.clone(),
            fallback_url: mux.fallback_url.clone(),
            reason: urgency_name(urgency),
            pending,
        })
    }

    pub fn session(&self) -> Option<SessionInfo> {
        let session = self.session.as_ref()?;
        let collector = &session.collector;
        let mux = session.mux.map(|m| &self.muxes[m]);
        Some(SessionInfo {
            mux: mux.map(|m| m.key.clone()),
            started: session.started,
            transport_stream_id: collector.pat.as_ref().map(|p| p.transport_stream_id),
            original_network_id: collector.original_network_id(),
            programs: collector.pat.as_ref().map(|p| p.programs.clone()).unwrap_or_default(),
            services: collector.sdt.as_ref().map(|s| s.services.clone()).unwrap_or_default(),
            scrambled: collector.sdt.as_ref().map(|s| s.scrambled.clone()).unwrap_or_default(),
            eit_sections: collector.eit_sections(),
            complete: session.complete,
            deadline: collector.deadline(session.started),
            last_new_pf: collector.last_new_present_following,
            mapped: mux
                .map(|m| {
                    m.channels
                        .iter()
                        .filter_map(|c| Some((c.identity.clone(), self.store.service(&c.identity)?)))
                        .collect()
                })
                .unwrap_or_default(),
            sections: session.counts,
        })
    }

    /// The programmes of a service (diagnostics; events of services without
    /// a channel are kept, too).
    pub fn service_events(&self, service: ServiceKey, now_ms: i64) -> Vec<Programme> {
        let now = seconds(now_ms);
        self.store
            .service_events(service)
            .iter()
            .filter(|e| e.end > now)
            .map(Programme::from)
            .collect()
    }

    // ---- persistence ----

    pub fn export(&self) -> Vec<u8> {
        self.store.to_json().unwrap_or_else(|_| b"{}".to_vec())
    }

    /// Adds a snapshot to the store; what was read since the start stays, and
    /// a running session goes on. Returns `false` (and keeps the store as it
    /// is) if `json` is not a snapshot.
    pub fn import(&mut self, json: &[u8], now_ms: i64) -> bool {
        let Some(store) = EpgStore::try_from_json(json, seconds(now_ms)) else {
            return false;
        };
        self.store.merge(store, seconds(now_ms));
        self.store.match_known(&self.muxes);
        self.rebuild_by_service();
        true
    }

    pub fn store_counts(&self) -> (usize, usize, usize) {
        self.store.counts()
    }

    pub fn prune(&mut self, now_ms: i64) {
        self.store.prune(seconds(now_ms));
    }
}

fn urgency_name(urgency: Urgency) -> &'static str {
    match urgency {
        Urgency::Missing => "missing",
        Urgency::Refresh => "refresh",
    }
}

/// The SI PIDs the engine forwards, for documentation and the JS glue.
pub const FORWARDED_PIDS: [u16; 5] = SERVICE_INFORMATION_PIDS;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        m3u::FritzChannel,
        nit::tests::{multiplex, nit_section, nit_section_of, numbers_descriptor, specifier},
        si::tests::{eit_section, event, pat_section, sdt_section_ca, short_event_descriptor, tdt_section},
        ts::tests::packetize,
    };

    const NOW: i64 = 1_766_000_000;
    const NOW_MS: i64 = NOW * 1000;

    fn entry(name: &str, freq: u32, pmt: u16) -> FritzChannel {
        FritzChannel {
            name: name.to_owned(),
            url: format!(
                "rtsp://192.168.178.1:554/?avm=1&freq={freq}&bw=8&msys=dvbc&mtype=256qam&sr=6900&specinv=0&pids=0,16,17,18,20,{pmt},{}",
                pmt + 1
            ),
        }
    }

    fn core() -> Core {
        let mut core = Core::new();
        core.build_channels(
            &Lists {
                tv: Some(vec![
                    entry("Das Erste HD", 314, 0x100),
                    entry("arte HD", 314, 0x200),
                    entry("ZDF HD", 322, 0x300),
                ]),
                ..Lists::default()
            },
            Settings { separate: false, radio: true },
            NOW_MS,
        );
        core
    }

    fn key(tsid: u16, sid: u16) -> ServiceKey {
        ServiceKey {
            original_network_id: 0x85,
            transport_stream_id: tsid,
            service_id: sid,
        }
    }

    fn pf(service: ServiceKey, table_id: u8, number: u8, id: u16, start: i64, secs: i64, title: &str) -> Vec<u8> {
        let descriptor = short_event_descriptor(b"deu", title.as_bytes(), b"Kurz");
        eit_section(table_id, service, number, &[event(id, start, secs, &descriptor)])
    }

    /// The SI of multiplex 314: PAT, SDT, EIT p/f of both services and EIT
    /// other p/f of ZDF on 322.
    fn mux_314() -> Vec<u8> {
        mux_314_from(0)
    }

    /// The same with continuity counters starting at `counter`.
    fn mux_314_from(counter: u8) -> Vec<u8> {
        let mut data = packetize(0, &[pat_section(0x0401, &[(0x2841, 0x100), (0x2842, 0x200)])], counter);
        data.extend(packetize(0x11, &[sdt_section_ca(0x85, 0x0401, &[(0x2841, b"Das Erste HD"), (0x2842, b"arte HD")], &[])], counter));
        let erste = key(0x0401, 0x2841);
        let arte = key(0x0401, 0x2842);
        let zdf = key(0x0402, 0x2B66);
        data.extend(packetize(
            0x12,
            &[
                pf(erste, 0x4E, 0, 1, NOW - 600, 1800, "Tagesschau"),
                pf(erste, 0x4E, 1, 2, NOW + 1200, 900, "Wetter"),
                pf(arte, 0x4E, 0, 3, NOW - 60, 3600, "Doku"),
                pf(arte, 0x4E, 1, 4, NOW + 3540, 3600, "Film"),
                pf(zdf, 0x4F, 0, 5, NOW - 100, 1000, "heute"),
            ],
            counter,
        ));
        data.extend(packetize(0x14, &[tdt_section(NOW + i64::from(counter))], counter));
        data
    }

    #[test]
    fn feeds_si_and_answers_queries() {
        let mut core = core();
        let erste = core.channels()[0].id.clone();
        let zdf = core.channels()[2].id.clone();
        assert_eq!(core.tune(&erste, NOW_MS), Some("314/dvbc/256qam/6900"));

        let pending = core.feed(&mux_314(), NOW_MS);
        assert!(pending > 0);
        let changes = core.take_changes(NOW_MS);
        let json = serde_json::to_value(&changes).unwrap();
        let types: Vec<&str> = json.as_array().unwrap().iter().map(|c| c["type"].as_str().unwrap()).collect();
        assert_eq!(types, ["service", "service", "epg", "epg", "mux", "time"]);
        assert_eq!(json[0]["channelId"], erste.as_str());
        assert_eq!(json[0]["sid"], 0x2841);
        assert_eq!(json[0]["sdtName"], "Das Erste HD");
        assert_eq!(json[2]["status"], "pf");
        assert_eq!(json[4]["complete"], true);
        assert_eq!(json[5]["utc"], NOW_MS);
        assert!(core.take_changes(NOW_MS).is_empty());

        let epg = core.epg(&erste, NOW_MS, 8);
        assert_eq!(epg.status, EpgStatus::Pf);
        assert_eq!(
            epg.events.iter().map(|e| e.title.as_str()).collect::<Vec<_>>(),
            ["Tagesschau", "Wetter"]
        );
        assert_eq!(epg.events[0].start, (NOW - 600) * 1000);
        assert_eq!(epg.events[0].desc, "Kurz");
        let now_next = core.now_next(&erste, NOW_MS);
        assert_eq!(now_next.now.unwrap().title, "Tagesschau");
        assert_eq!(now_next.next.unwrap().title, "Wetter");

        // repeated packets change nothing
        assert_eq!(core.feed(&mux_314_from(8), NOW_MS + 2000), 1); // only the time
        assert_eq!(core.take_changes(NOW_MS).len(), 1);

        // ZDF's EIT other is stored, but its channel isn't mapped yet
        assert_eq!(core.status(&zdf, NOW_MS).status, EpgStatus::None);
        assert_eq!(core.session().unwrap().eit_sections, 5);
        assert_eq!(core.service_events(key(0x0402, 0x2B66), NOW_MS)[0].title, "heute");

        let status = core.status(&erste, NOW_MS);
        assert_eq!(status.service, Some(key(0x0401, 0x2841)));
        assert_eq!(status.last_scan, Some(NOW_MS));
        let muxes = core.mux_status(NOW_MS);
        assert!(muxes[0].tuned && muxes[0].complete);
        assert_eq!(muxes[0].urgency, None);
        assert_eq!(muxes[1].urgency, Some("missing"));
        let next = core.next_scan(NOW_MS, &BTreeMap::new()).unwrap();
        assert_eq!((next.mux.as_str(), next.reason, next.pending), ("322/dvbc/256qam/6900", "missing", 1));

        // the session ends; a restart with the exported store knows everything
        core.untune(NOW_MS + 5000);
        assert_eq!(core.status(&erste, NOW_MS).last_scan, Some(NOW_MS + 5000));
        let exported = core.export();
        let mut restarted = super::tests::core();
        assert!(restarted.import(&exported, NOW_MS + 6000));
        assert_eq!(restarted.now_next(&erste, NOW_MS + 6000).now.unwrap().title, "Tagesschau");
        assert!(!restarted.import(b"<html>", NOW_MS));
        assert_eq!(restarted.now_next(&erste, NOW_MS + 6000).now.unwrap().title, "Tagesschau");
    }

    #[test]
    fn learns_the_mapping_when_tuning_the_other_multiplex() {
        let mut core = core();
        let zdf = core.channels()[2].id.clone();
        core.tune(&core.channels()[0].id.clone(), NOW_MS);
        core.feed(&mux_314(), NOW_MS);
        core.take_changes(NOW_MS);

        core.tune(&zdf, NOW_MS + 10_000);
        let mut data = packetize(0, &[pat_section(0x0402, &[(0x2B66, 0x300)])], 0);
        data.extend(packetize(0x11, &[sdt_section_ca(0x85, 0x0402, &[(0x2B66, b"ZDF HD")], &[0x2B66])], 0));
        core.feed(&data, NOW_MS + 10_000);
        let changes = serde_json::to_value(core.take_changes(NOW_MS + 10_000)).unwrap();
        assert_eq!(changes[0]["type"], "service");
        assert_eq!(changes[0]["scrambled"], true);
        // the events from the EIT other of the first multiplex appear
        assert_eq!(changes[1]["type"], "epg");
        assert_eq!(changes[1]["status"], "pf");
        assert_eq!(core.now_next(&zdf, NOW_MS + 10_000).now.unwrap().title, "heute");
        assert!(core.channels()[2].enc);
        assert!(core.status(&zdf, NOW_MS).scrambled);
    }

    #[test]
    fn identifies_the_network_from_the_eit_without_sdt() {
        let mut core = core();
        let erste = core.channels()[0].id.clone();
        core.tune("314/dvbc/256qam/6900", NOW_MS);
        let mut data = packetize(0, &[pat_section(0x0401, &[(0x2841, 0x100)])], 0);
        data.extend(packetize(0x12, &[pf(key(0x0401, 0x2841), 0x4E, 0, 1, NOW - 60, 600, "A")], 0));
        core.feed(&data, NOW_MS);
        assert_eq!(core.status(&erste, NOW_MS).service, Some(key(0x0401, 0x2841)));
        assert_eq!(core.now_next(&erste, NOW_MS).now.unwrap().title, "A");
        // without SDT the scan isn't complete
        assert!(!core.session().unwrap().complete);
    }

    #[test]
    fn ignores_feeds_without_session_and_corrupt_sections() {
        let mut core = core();
        assert_eq!(core.feed(&mux_314(), NOW_MS), 0);
        core.tune("unknown", NOW_MS);
        let mut section = pf(key(1, 2), 0x4E, 0, 1, NOW - 60, 600, "A");
        let last = section.len() - 1;
        section[last] ^= 0xFF;
        core.feed(&packetize(0x12, &[section], 0), NOW_MS);
        let session = core.session().unwrap();
        assert_eq!(session.mux, None);
        assert_eq!(session.sections.invalid, 1);
        assert_eq!(session.eit_sections, 0);
        // a session without multiplex stores the events by service
        core.feed(&packetize(0x12, &[pf(key(1, 2), 0x4E, 0, 1, NOW - 60, 600, "A")], 1), NOW_MS);
        assert_eq!(core.service_events(key(1, 2), NOW_MS).len(), 1);
    }

    #[test]
    fn skips_schedule_tables_beyond_the_horizon() {
        let mut core = core();
        core.tune(&core.channels()[0].id.clone(), NOW_MS);
        let far = eit_section(0x51, key(0x0401, 0x2841), 0, &[event(9, NOW + 5 * 86400, 600, &short_event_descriptor(b"deu", b"Far", b""))]);
        core.feed(&packetize(0x12, &[far], 0), NOW_MS);
        assert_eq!(core.session().unwrap().sections.parsed, 0);
    }

    #[test]
    fn marks_full_status_from_schedule() {
        let mut core = core();
        let erste = core.channels()[0].id.clone();
        core.tune(&erste, NOW_MS);
        core.feed(&mux_314(), NOW_MS);
        let schedule = eit_section(
            0x50,
            key(0x0401, 0x2841),
            0,
            &[event(7, NOW + 2100, 1800, &short_event_descriptor(b"deu", b"Spielfilm", b""))],
        );
        core.feed(&packetize(0x12, &[schedule], 5), NOW_MS);
        assert_eq!(core.epg(&erste, NOW_MS, 8).status, EpgStatus::Full);
        assert_eq!(core.epg(&erste, NOW_MS, 2).events.len(), 2);
        assert_eq!(core.epg(&erste, NOW_MS, 8).events.len(), 3);
    }

    // The list entry of "Bremen Eins" has an outdated PMT PID, the test channel
    // "ARD-Test-R" has its PMT PID (real box, 2026-12-17).
    #[test]
    fn remaps_when_the_sdt_names_the_service() {
        let mut core = Core::new();
        core.build_channels(
            &Lists {
                tv: Some(vec![entry("ARD-Test-R", 306, 0x300)]),
                radio: Some(vec![entry("Bremen Eins", 306, 0x54)]),
                ..Lists::default()
            },
            Settings { separate: false, radio: true },
            NOW_MS,
        );
        let test_r = core.channels()[0].id.clone();
        let bremen = core.channels()[1].id.clone();
        let service = key(0xF001, 10426);
        core.tune(&bremen, NOW_MS);

        // PAT and EIT first: the PMT PID decides
        let mut data = packetize(0, &[pat_section(0xF001, &[(10426, 0x300)])], 0);
        data.extend(packetize(0x12, &[pf(service, 0x4E, 0, 1, NOW - 60, 3600, "Musikclub")], 0));
        core.feed(&data, NOW_MS);
        assert_eq!(core.status(&test_r, NOW_MS).service, Some(service));
        assert_eq!(core.status(&bremen, NOW_MS).service, None);
        core.take_changes(NOW_MS);

        // the SDT names the service: it belongs to the channel of that name
        let sdt = packetize(0x11, &[sdt_section_ca(0x85, 0xF001, &[(10426, b"Bremen Eins")], &[])], 0);
        core.feed(&sdt, NOW_MS + 1000);
        assert_eq!(core.status(&bremen, NOW_MS).service, Some(service));
        assert_eq!(core.status(&test_r, NOW_MS).service, None);
        assert_eq!(core.now_next(&bremen, NOW_MS).now.unwrap().title, "Musikclub");
        assert!(core.now_next(&test_r, NOW_MS).now.is_none());
        let json = serde_json::to_value(core.take_changes(NOW_MS)).unwrap();
        let changes: Vec<(&str, &str)> = json
            .as_array()
            .unwrap()
            .iter()
            .map(|c| (c["type"].as_str().unwrap(), c["channelId"].as_str().unwrap_or("")))
            .collect();
        assert!(changes.contains(&("service", bremen.as_str())));
        assert!(changes.contains(&("epg", bremen.as_str())));
        assert!(changes.contains(&("epg", test_r.as_str())));
        assert_eq!(core.status(&test_r, NOW_MS).status, EpgStatus::None);
    }

    #[test]
    fn tells_the_marks_of_a_programme() {
        let mut core = core();
        core.tune("314/dvbc/256qam/6900", NOW_MS);
        let mut data = mux_314();
        let descriptors = [
            short_event_descriptor(b"deu", b"Film", b""),
            b"\x50\x19\xF3\x01\x01deuTeletext-Untertitel\x54\x02\x10\x00\x55\x04DEU\x09".to_vec(),
        ]
        .concat();
        let film = event(9, NOW + 9000, 60, &descriptors);
        data.extend(packetize(0x12, &[eit_section(0x50, key(0x0401, 0x2841), 0, &[film])], 9));
        core.feed(&data, NOW_MS);
        let id = core.channels()[0].id.clone();
        let json = serde_json::to_value(core.epg(&id, NOW_MS, 8)).unwrap();
        assert_eq!(json["events"][0].get("marks"), None);
        assert_eq!(
            json["events"][2]["marks"],
            serde_json::json!({ "subs": true, "age": 12, "genre": 16 })
        );
    }

    #[test]
    fn orders_the_list_by_the_numbers_read_from_one_multiplex() {
        let lists = Lists {
            tv: Some(vec![
                entry("Das Erste HD", 314, 0x100),
                entry("arte HD", 314, 0x200),
                entry("ZDF HD", 322, 0x300),
            ]),
            ..Lists::default()
        };
        let settings = Settings { separate: false, radio: true };
        let names = |core: &Core| -> Vec<(u32, String)> {
            core.display_lists()
                .all
                .iter()
                .map(|id| {
                    let c = core.channels().iter().find(|c| c.id == *id).unwrap();
                    (c.num, c.name.clone())
                })
                .collect()
        };
        let box_order = [(1, "Das Erste HD"), (2, "arte HD"), (3, "ZDF HD")].map(|(n, s)| (n, s.to_owned()));
        let mut core = core();
        let nit = |version| {
            packetize(
                0x10,
                &[
                    nit_section(version, 0, 1, &[multiplex(0x0401, 0x85, &[specifier(0x29), numbers_descriptor(&[(0x2841, 21), (0x2842, 20)])])]),
                    nit_section(version, 1, 1, &[multiplex(0x0402, 0x85, &[specifier(0x29), numbers_descriptor(&[(0x2B66, 2)])])]),
                ],
                0,
            )
        };
        core.tune("314/dvbc/256qam/6900", NOW_MS);
        core.feed(&mux_314(), NOW_MS);
        core.take_changes(NOW_MS);
        core.feed(&nit(3), NOW_MS);
        let json = serde_json::to_value(core.take_changes(NOW_MS)).unwrap();
        assert_eq!(json, serde_json::json!([{ "type": "numbers", "count": 3 }]));
        // nothing jumps while the list is shown
        assert_eq!(names(&core), box_order);

        // the numbers of ZDF are there, but which service it is is not known yet
        let (_, order) = core.build_channels_by_number(&lists, settings, NOW_MS);
        assert_eq!(order, Order { applied: false, numbers: 3, unread: 1 });
        assert_eq!(names(&core), box_order);

        core.tune("322/dvbc/256qam/6900", NOW_MS);
        let mut data = packetize(0, &[pat_section(0x0402, &[(0x2B66, 0x300)])], 0);
        data.extend(packetize(0x11, &[sdt_section_ca(0x85, 0x0402, &[(0x2B66, b"ZDF HD")], &[])], 0));
        core.feed(&data, NOW_MS);
        core.feed(&nit(3), NOW_MS);
        assert!(core.take_changes(NOW_MS).iter().all(|c| !matches!(c, Change::Numbers { .. })));

        // the next start: the snapshot, then the list
        let snapshot = core.export();
        let mut core = Core::new();
        assert!(core.import(&snapshot, NOW_MS));
        let (_, order) = core.build_channels_by_number(&lists, settings, NOW_MS);
        assert_eq!(order, Order { applied: true, numbers: 3, unread: 0 });
        assert_eq!(names(&core), [(2, "ZDF HD".to_owned()), (20, "arte HD".to_owned()), (21, "Das Erste HD".to_owned())]);
        let id = core.display_lists().all[0].clone();
        assert_eq!(core.status(&id, NOW_MS).service, Some(key(0x0402, 0x2B66)));
        // and back to the box's order
        core.build_channels(&lists, settings, NOW_MS);
        assert_eq!(names(&core), box_order);
    }

    /// The tables of multiplex 306: services 1 to 4 with the PMT PIDs 0x100, 0x200 and so on.
    fn mux_306(counter: u8) -> Vec<u8> {
        let mut data = packetize(0, &[pat_section(7, &[(1, 0x100), (2, 0x200), (3, 0x300), (4, 0x400)])], counter);
        let names: [(u16, &[u8]); 4] = [(1, b"TV"), (2, b"Radio A"), (3, b"Radio B"), (4, b"Radio C")];
        data.extend(packetize(0x11, &[sdt_section_ca(0x85, 7, &names, &[])], counter));
        data
    }

    fn numbers_306() -> Vec<u8> {
        nit_section(1, 0, 1, &[multiplex(7, 0x85, &[specifier(0x29), numbers_descriptor(&[(1, 9), (2, 602), (3, 601)])])])
    }

    const KEY_306: &str = "306/dvbc/256qam/6900";

    fn numbers_of(core: &Core) -> Vec<(u32, &str)> {
        core.channels().iter().map(|c| (c.num, c.name.as_str())).collect()
    }

    #[test]
    fn matches_new_list_entries_with_the_last_reading() {
        let lists = |radio: Vec<FritzChannel>| Lists {
            tv: Some(vec![entry("TV", 306, 0x100)]),
            radio: Some(radio),
            ..Lists::default()
        };
        let radio = || vec![entry("Radio A", 306, 0x200), entry("Radio B", 306, 0x300)];
        let (hidden, shown) = (Settings { separate: false, radio: false }, Settings { separate: false, radio: true });
        let mut core = Core::new();
        core.build_channels_by_number(&lists(radio()), hidden, NOW_MS);
        core.tune(KEY_306, NOW_MS);
        core.feed(&mux_306(0), NOW_MS);
        let event = pf(ServiceKey { service_id: 2, ..key(7, 0) }, 0x4E, 0, 1, NOW - 60, 3600, "Musik");
        core.feed(&packetize(0x12, &[event], 0), NOW_MS);
        core.feed(&packetize(0x10, &[numbers_306(), nit_section(1, 1, 1, &[])], 0), NOW_MS);
        core.untune(NOW_MS);

        // the radio list is shown: known without another reading, also after a new start
        let kept = core.export();
        for start in [false, true] {
            if start {
                core = Core::new();
                assert!(core.import(&kept, NOW_MS));
            }
            let (_, order) = core.build_channels_by_number(&lists(radio()), shown, NOW_MS);
            assert_eq!(order, Order { applied: true, numbers: 3, unread: 0 });
            assert_eq!(numbers_of(&core), [(9, "TV"), (601, "Radio B"), (602, "Radio A")]);
            assert_eq!(core.next_scan(NOW_MS, &BTreeMap::new()).map(|n| n.pending), None);
            if !start {
                let id = core.display_lists().radio[1].clone();
                assert_eq!(core.now_next(&id, NOW_MS).now.unwrap().title, "Musik");
            }
        }

        // the box was scanned anew: other URLs, the names decide which PIDs still count
        let anew = || vec![entry("Radio A", 306, 0x700), entry("Radio D", 306, 0x400), entry("Radio D", 306, 0x800)];
        let (_, order) = core.build_channels_by_number(&lists(anew()), shown, NOW_MS);
        assert_eq!(order, Order { applied: false, numbers: 3, unread: 2 });
        assert_eq!(numbers_of(&core)[0], (1, "TV"));
        // so the multiplex is due at once, and after the reading no more: the entry that is
        // no service of it was looked up
        let due = |core: &Core, ms| core.next_scan(ms, &BTreeMap::new()).map(|n| (n.mux, n.reason));
        assert_eq!(due(&core, NOW_MS), Some((KEY_306.to_owned(), "missing")));
        core.tune(KEY_306, NOW_MS);
        core.feed(&mux_306(0), NOW_MS);
        core.untune(NOW_MS);
        assert_eq!(due(&core, NOW_MS), None);
        let kept = core.export();
        core = Core::new();
        assert!(core.import(&kept, NOW_MS));
        let (_, order) = core.build_channels_by_number(&lists(anew()), shown, NOW_MS);
        assert_eq!(order, Order { applied: true, numbers: 3, unread: 0 });
        assert_eq!(due(&core, NOW_MS + 20 * 60_000), None);
    }

    #[test]
    fn a_table_of_another_network_ends_the_numbers() {
        let lists = Lists { tv: Some(vec![entry("TV", 306, 0x100)]), ..Lists::default() };
        let settings = Settings { separate: false, radio: true };
        let mut core = Core::new();
        core.build_channels(&lists, settings, NOW_MS);
        let mut read = |nit: Vec<Vec<u8>>| {
            core.tune(KEY_306, NOW_MS);
            core.feed(&mux_306(0), NOW_MS);
            core.feed(&packetize(0x10, &nit, 0), NOW_MS);
            core.untune(NOW_MS);
            core.build_channels_by_number(&lists, settings, NOW_MS).1.numbers
        };
        assert_eq!(read(vec![numbers_306(), nit_section(1, 1, 1, &[])]), 3);
        assert_eq!(read(vec![nit_section(2, 0, 0, &[])]), 3, "the same network");
        assert_eq!(read(vec![nit_section_of(7, 0, 0, 1, &[])]), 3, "not complete");
        assert_eq!(read(vec![nit_section_of(7, 0, 0, 0, &[])]), 0);
    }

    // "Bremen Eins" and "ARD-Test-R" again (above), the radio list hidden while they are read.
    #[test]
    fn a_service_goes_over_to_the_new_entry_of_its_name() {
        let lists = Lists {
            tv: Some(vec![entry("ARD-Test-R", 306, 0x200)]),
            radio: Some(vec![entry("Radio A", 306, 0x54)]),
            ..Lists::default()
        };
        let mut core = Core::new();
        core.build_channels(&lists, Settings { separate: false, radio: false }, NOW_MS);
        core.tune(KEY_306, NOW_MS);
        core.feed(&mux_306(0), NOW_MS);
        core.feed(&packetize(0x10, &[numbers_306(), nit_section(1, 1, 1, &[])], 0), NOW_MS);
        core.untune(NOW_MS);
        let (_, order) = core.build_channels_by_number(&lists, Settings { separate: false, radio: true }, NOW_MS);
        assert_eq!(order, Order { applied: true, numbers: 3, unread: 0 });
        assert_eq!(numbers_of(&core), [(602, "Radio A"), (701, "ARD-Test-R")]);
    }

    // The reading names one of the multiplex's services only (a tune left after the first
    // section, a lost section); then the list gets a new entry on that multiplex.
    #[test]
    fn a_known_channel_keeps_its_service_when_a_part_reading_meets_a_new_entry() {
        let lists = |more: bool| Lists {
            tv: Some(vec![entry("TV", 306, 0x100), entry("Radio A", 306, 0x200)]),
            radio: Some(if more { vec![entry("Radio B", 306, 0x300)] } else { vec![] }),
            ..Lists::default()
        };
        let settings = Settings { separate: false, radio: true };
        let mut core = Core::new();
        core.build_channels(&lists(false), settings, NOW_MS);
        core.tune(KEY_306, NOW_MS);
        let mut data = packetize(0, &[pat_section(7, &[(1, 0x100), (2, 0x200), (3, 0x300)])], 0);
        data.extend(packetize(0x11, &[sdt_section_ca(0x85, 7, &[(1, b"TV")], &[])], 0));
        let event = pf(ServiceKey { service_id: 2, ..key(7, 0) }, 0x4E, 0, 1, NOW - 60, 3600, "Musik");
        data.extend(packetize(0x12, &[event], 0));
        core.feed(&data, NOW_MS);
        core.untune(NOW_MS + 11_000);
        let id = core.channels()[1].id.clone();
        let title = |core: &Core| core.now_next(&id, NOW_MS).now.map(|e| e.title);
        assert_eq!(title(&core).as_deref(), Some("Musik"));
        core.build_channels(&lists(true), settings, NOW_MS + 12_000);
        assert_eq!(title(&core).as_deref(), Some("Musik"), "after the list got a new entry");
    }

    #[test]
    fn a_multiplex_without_names_is_looked_up_after_a_full_reading() {
        let lists = Lists { tv: Some(vec![entry("TV", 306, 0x100), entry("Other", 306, 0x700)]), ..Lists::default() };
        let mut core = Core::new();
        core.build_channels(&lists, Settings { separate: false, radio: true }, NOW_MS);
        let mut data = packetize(0, &[pat_section(7, &[(1, 0x100)])], 0);
        data.extend(packetize(0x12, &[pf(key(7, 1), 0x4E, 0, 1, NOW - 60, 36000, "A")], 0));
        for (ms, due) in [(2_000, true), (11_000, false)] {
            core.tune(KEY_306, NOW_MS);
            core.feed(&data, NOW_MS);
            core.untune(NOW_MS + ms);
            assert_eq!(core.next_scan(NOW_MS + ms, &BTreeMap::new()).is_some(), due, "after {ms} ms");
        }
    }

    #[test]
    fn a_session_goes_on_with_a_new_list() {
        let lists = Lists {
            tv: Some(vec![entry("ZDF HD", 322, 0x300), entry("TV", 306, 0x100)]),
            radio: Some(vec![entry("Radio A", 306, 0x200), entry("Else", 330, 0x100)]),
            ..Lists::default()
        };
        let (hidden, shown) = (Settings { separate: false, radio: false }, Settings { separate: false, radio: true });
        let mut core = Core::new();
        core.build_channels(&lists, hidden, NOW_MS);
        core.tune(KEY_306, NOW_MS);
        core.feed(&mux_306(0), NOW_MS);
        core.feed(&packetize(0x10, &[numbers_306()], 0), NOW_MS);
        // the list changes between the two sections of the numbers
        core.build_channels(&lists, shown, NOW_MS + 2000);
        assert_eq!(core.session().unwrap().mux.as_deref(), Some(KEY_306));
        core.feed(&packetize(0x10, &[nit_section(1, 1, 1, &[])], 1), NOW_MS + 3000);
        let event = pf(ServiceKey { service_id: 2, ..key(7, 0) }, 0x4E, 0, 1, NOW - 60, 3600, "Musik");
        core.feed(&packetize(0x12, &[event], 0), NOW_MS + 3000);
        let changes = core.take_changes(NOW_MS + 3000);
        assert!(changes.iter().any(|c| matches!(c, Change::Numbers { count: 3 })));
        let radio = core.display_lists().radio[0].clone();
        assert!(changes.iter().any(|c| matches!(c, Change::Epg { channel_id, .. } if *channel_id == radio)));
        core.untune(NOW_MS + 11_000);
        assert_eq!(core.status(&radio, NOW_MS).last_scan, Some(NOW_MS + 11_000));

        // a list without the multiplex ends it
        core.tune("330/dvbc/256qam/6900", NOW_MS);
        core.build_channels(&lists, hidden, NOW_MS);
        assert!(core.session().is_none());
    }

    #[test]
    fn a_snapshot_arrives_while_a_session_runs() {
        let mut before = core();
        before.tune("322/dvbc/256qam/6900", NOW_MS);
        let mut data = packetize(0, &[pat_section(0x0402, &[(0x2B66, 0x300)])], 0);
        data.extend(packetize(0x11, &[sdt_section_ca(0x85, 0x0402, &[(0x2B66, b"ZDF HD")], &[])], 0));
        data.extend(packetize(0x12, &[pf(key(0x0402, 0x2B66), 0x4E, 0, 5, NOW - 100, 1000, "heute")], 0));
        before.feed(&data, NOW_MS);
        before.untune(NOW_MS);
        let kept = before.export();

        let mut core = core();
        core.tune("314/dvbc/256qam/6900", NOW_MS);
        core.feed(&mux_314(), NOW_MS);
        assert!(core.import(&kept, NOW_MS));
        core.untune(NOW_MS + 1000);
        let title = |i: usize| core.now_next(&core.channels()[i].id, NOW_MS).now.map(|e| e.title);
        assert_eq!([title(0), title(1), title(2)], ["Tagesschau", "Doku", "heute"].map(|t| Some(t.to_owned())));
        assert_eq!(core.store_counts().2, 2);
    }
}
