// SPDX-FileCopyrightText: 2026 Televido contributors
// SPDX-FileContributor: Claude (Anthropic)
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Derived from televido-fritz (https://github.com/45054/televido-fritz, commit 29efd33),
// file src/fritzbox/epg/scan.rs. Modified for Fritizen on 2026-12-17: only the pure parts
// are kept. `Scan` and `Scan::original_network_id` are unchanged. The `Collector` no
// longer reads from an RTSP stream and keeps no copies of the EIT sections: the caller
// feeds the parsed tables and the collector remembers the version and CRC of every EIT
// section (to skip repetitions), whether the present/following events of all wanted
// services arrived (`is_complete`, unchanged rule) and when the scan should end
// (`deadline`, unchanged rule, with times in milliseconds passed in by the caller).
// The upstream tests of this file need the mock FRITZ!Box and are not carried over;
// the tests below are new.

//! Reads the programme information of one multiplex.
//!
//! A scan tunes the multiplex with a stream that only requests the PIDs of
//! the service information (PAT, SDT, EIT) and collects the tables until the
//! present/following events of the wanted services are complete.

use std::collections::{BTreeMap, BTreeSet};

use crate::si::{Eit, Pat, Sdt, ServiceKey};

/// The scan stops after this time, whatever was received.
pub const MAX_DURATION_MS: i64 = 8_000;
/// The scan stops if no new present/following section was received for this
/// long (the actual transport stream repeats them every 2 seconds).
pub const QUIET_TIME_MS: i64 = 3_500;

const TABLE_EIT_PF_ACTUAL: u8 = 0x4E;
/// More EIT sections than this in one scan clear the memory of the seen ones.
const MAX_SEEN_SECTIONS: usize = 20_000;
/// Services remembered of one multiplex's SDT.
const MAX_SDT_SERVICES: usize = 512;

/// Collects the tables of a multiplex.
#[derive(Debug, Default)]
pub struct Collector {
    /// PMT PIDs of the services the caller is interested in.
    wanted_pmt_pids: BTreeSet<u16>,
    pub pat: Option<Pat>,
    pub sdt: Option<Sdt>,
    /// `(version, crc)` of the newest copy of every EIT section.
    sections: BTreeMap<(u8, ServiceKey, u8), (u8, u32)>,
    /// `(transport_stream_id, original_network_id)` from the EIT
    /// present/following of the actual transport stream.
    eit_actual: Option<(u16, u16)>,
    pub last_new_present_following: Option<i64>,
}

impl Collector {
    pub fn new(wanted_pmt_pids: BTreeSet<u16>) -> Self {
        Self {
            wanted_pmt_pids,
            ..Self::default()
        }
    }

    /// Another channel list came while the scan runs.
    pub fn set_wanted(&mut self, wanted_pmt_pids: BTreeSet<u16>) {
        self.wanted_pmt_pids = wanted_pmt_pids;
    }

    /// Takes a PAT. Returns `true` if it differs from the known one.
    pub fn set_pat(&mut self, pat: Pat) -> bool {
        if self.pat.as_ref() == Some(&pat) {
            return false;
        }
        self.pat = Some(pat);
        true
    }

    /// Takes a section of the SDT. Sections of the same transport stream are
    /// merged. Returns `true` if something changed.
    pub fn add_sdt(&mut self, sdt: Sdt) -> bool {
        match &mut self.sdt {
            Some(known)
                if known.original_network_id == sdt.original_network_id
                    && known.transport_stream_id == sdt.transport_stream_id =>
            {
                let mut changed = false;
                for (service_id, name) in sdt.services {
                    let scrambled = sdt.scrambled.contains(&service_id);
                    let at = known.services.iter().position(|(id, _)| *id == service_id);
                    match at {
                        Some(at) if known.services[at].1 == name => (),
                        Some(at) => {
                            known.services[at].1 = name;
                            changed = true;
                        }
                        // a multiplex has some dozen services
                        None if known.services.len() >= MAX_SDT_SERVICES => continue,
                        None => {
                            known.services.push((service_id, name));
                            changed = true;
                        }
                    }
                    let was_scrambled = known.scrambled.contains(&service_id);
                    if scrambled != was_scrambled {
                        if scrambled {
                            known.scrambled.push(service_id);
                        } else {
                            known.scrambled.retain(|id| *id != service_id);
                        }
                        changed = true;
                    }
                }
                changed
            }
            _ => {
                self.sdt = Some(sdt);
                true
            }
        }
    }

    /// Returns `true` (and remembers it) if this EIT section was not seen in
    /// this version and with this CRC before. Cheap enough for every
    /// repetition of a section.
    pub fn is_new_eit(
        &mut self,
        table_id: u8,
        service: ServiceKey,
        section_number: u8,
        version: u8,
        crc: u32,
    ) -> bool {
        let key = (table_id, service, section_number);
        if self.sections.get(&key) == Some(&(version, crc)) {
            return false;
        }
        if self.sections.len() >= MAX_SEEN_SECTIONS && !self.sections.contains_key(&key) {
            self.sections.clear();
        }
        self.sections.insert(key, (version, crc));
        true
    }

    /// Returns `true` if this EIT section was seen in this version and with
    /// this CRC before (without remembering anything).
    pub fn knows_eit(
        &self,
        table_id: u8,
        service: ServiceKey,
        section_number: u8,
        version: u8,
        crc: u32,
    ) -> bool {
        self.sections.get(&(table_id, service, section_number)) == Some(&(version, crc))
    }

    /// Notes a new EIT section that was parsed successfully.
    pub fn note_eit(&mut self, eit: &Eit, now_ms: i64) {
        if eit.is_present_following() {
            self.last_new_present_following = Some(now_ms);
        }
        if eit.table_id == TABLE_EIT_PF_ACTUAL && self.eit_actual.is_none() {
            self.eit_actual = Some((
                eit.service.transport_stream_id,
                eit.service.original_network_id,
            ));
        }
    }

    /// The `original_network_id` of the multiplex, from the SDT or from the
    /// EIT of one of its services (the rule of [`Scan::original_network_id`]).
    pub fn original_network_id(&self) -> Option<u16> {
        let pat = self.pat.as_ref()?;
        self.sdt
            .as_ref()
            .filter(|sdt| sdt.transport_stream_id == pat.transport_stream_id)
            .map(|sdt| sdt.original_network_id)
            .or_else(|| {
                self.eit_actual
                    .filter(|(tsid, _)| *tsid == pat.transport_stream_id)
                    .map(|(_, onid)| onid)
            })
    }

    /// Returns `true` if the present and following events of all wanted
    /// services of this multiplex were received.
    pub fn is_complete(&self) -> bool {
        let (Some(pat), Some(sdt)) = (&self.pat, &self.sdt) else {
            return false;
        };

        let mut wanted = pat
            .programs
            .iter()
            .filter(|(_, pmt_pid)| self.wanted_pmt_pids.contains(pmt_pid))
            .peekable();
        wanted.peek().is_some()
            && wanted.all(|(service_id, _)| {
                let service = ServiceKey {
                    original_network_id: sdt.original_network_id,
                    transport_stream_id: pat.transport_stream_id,
                    service_id: *service_id,
                };
                [0, 1].iter().all(|number| {
                    self.sections
                        .contains_key(&(TABLE_EIT_PF_ACTUAL, service, *number))
                })
            })
    }

    /// Returns when the scan should end at the latest, given what was
    /// received so far.
    pub fn deadline(&self, start_ms: i64) -> i64 {
        match self.last_new_present_following {
            Some(last) => last
                .saturating_add(QUIET_TIME_MS)
                .min(start_ms.saturating_add(MAX_DURATION_MS)),
            None => start_ms.saturating_add(MAX_DURATION_MS),
        }
    }

    pub fn eit_sections(&self) -> usize {
        self.sections.len()
    }
}

/// The result of a scan.
#[derive(Debug, Default)]
pub struct Scan {
    pub pat: Option<Pat>,
    pub sdt: Option<Sdt>,
    pub eit: Vec<Eit>,
}

impl Scan {
    /// The `original_network_id` of the multiplex, from the SDT or from the
    /// EIT of one of its services.
    pub fn original_network_id(&self) -> Option<u16> {
        let pat = self.pat.as_ref()?;
        self.sdt
            .as_ref()
            .filter(|sdt| sdt.transport_stream_id == pat.transport_stream_id)
            .map(|sdt| sdt.original_network_id)
            .or_else(|| {
                self.eit
                    .iter()
                    .find(|eit| {
                        eit.table_id == 0x4E
                            && eit.service.transport_stream_id == pat.transport_stream_id
                    })
                    .map(|eit| eit.service.original_network_id)
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(service_id: u16) -> ServiceKey {
        ServiceKey {
            original_network_id: 1,
            transport_stream_id: 2,
            service_id,
        }
    }

    fn eit(table_id: u8, service_id: u16, section_number: u8) -> Eit {
        Eit {
            table_id,
            service: key(service_id),
            version: 0,
            section_number,
            events: vec![],
        }
    }

    fn collector() -> Collector {
        let mut collector = Collector::new(BTreeSet::from([0x100, 0x200]));
        collector.set_pat(Pat {
            transport_stream_id: 2,
            programs: vec![(10, 0x100), (11, 0x200), (12, 0x300)],
        });
        collector
    }

    #[test]
    fn completes_with_present_following_of_wanted_services() {
        let mut collector = collector();
        for (service, number) in [(10, 0), (10, 1), (11, 0)] {
            assert!(collector.is_new_eit(0x4E, key(service), number, 0, 7));
        }
        // the SDT is missing
        assert!(!collector.is_complete());
        collector.add_sdt(Sdt {
            original_network_id: 1,
            transport_stream_id: 2,
            services: vec![],
            scrambled: vec![],
        });
        assert!(!collector.is_complete());
        // service 12 is not wanted
        assert!(collector.is_new_eit(0x4E, key(11), 1, 0, 7));
        assert!(collector.is_complete());
    }

    #[test]
    fn skips_repeated_sections() {
        let mut collector = collector();
        assert!(collector.is_new_eit(0x4E, key(10), 0, 3, 0xABCD));
        assert!(!collector.is_new_eit(0x4E, key(10), 0, 3, 0xABCD));
        assert!(collector.is_new_eit(0x4E, key(10), 0, 4, 0xABCD));
        assert!(collector.is_new_eit(0x4E, key(10), 0, 4, 0x1234));
        assert!(collector.is_new_eit(0x4F, key(10), 0, 4, 0x1234));
        assert_eq!(collector.eit_sections(), 2);
    }

    #[test]
    fn ends_after_quiet_time_or_maximum_duration() {
        let mut collector = collector();
        assert_eq!(collector.deadline(1000), 1000 + MAX_DURATION_MS);
        collector.note_eit(&eit(0x50, 10, 0), 2000);
        assert_eq!(collector.deadline(1000), 1000 + MAX_DURATION_MS);
        collector.note_eit(&eit(0x4F, 10, 0), 2000);
        assert_eq!(collector.deadline(1000), 2000 + QUIET_TIME_MS);
        collector.note_eit(&eit(0x4E, 10, 0), 7000);
        assert_eq!(collector.deadline(1000), 1000 + MAX_DURATION_MS);
    }

    #[test]
    fn finds_the_network_from_sdt_or_eit() {
        let mut collector = collector();
        assert_eq!(collector.original_network_id(), None);
        // EIT of another transport stream doesn't count
        let mut other = eit(0x4E, 10, 0);
        other.service.transport_stream_id = 9;
        collector.note_eit(&other, 0);
        assert_eq!(collector.original_network_id(), None);

        let mut collector = super::tests::collector();
        collector.note_eit(&eit(0x4E, 10, 0), 0);
        assert_eq!(collector.original_network_id(), Some(1));
        collector.add_sdt(Sdt {
            original_network_id: 5,
            transport_stream_id: 2,
            services: vec![],
            scrambled: vec![],
        });
        assert_eq!(collector.original_network_id(), Some(5));
    }

    #[test]
    fn merges_sdt_sections() {
        let mut collector = collector();
        let sdt = |services: Vec<(u16, &str)>, scrambled: Vec<u16>| Sdt {
            original_network_id: 1,
            transport_stream_id: 2,
            services: services
                .into_iter()
                .map(|(id, name)| (id, name.to_owned()))
                .collect(),
            scrambled,
        };
        assert!(collector.add_sdt(sdt(vec![(10, "A")], vec![])));
        assert!(collector.add_sdt(sdt(vec![(11, "B")], vec![11])));
        assert!(!collector.add_sdt(sdt(vec![(11, "B")], vec![11])));
        assert!(collector.add_sdt(sdt(vec![(10, "A2")], vec![])));
        let known = collector.sdt.as_ref().unwrap();
        assert_eq!(
            known.services,
            [(10, "A2".to_owned()), (11, "B".to_owned())]
        );
        assert_eq!(known.scrambled, [11]);
    }

    #[test]
    fn keeps_a_limited_number_of_sdt_services() {
        let mut collector = collector();
        let sdt = |services: Vec<(u16, String)>| Sdt {
            original_network_id: 1,
            transport_stream_id: 2,
            services,
            scrambled: vec![],
        };
        for chunk in 0..7u16 {
            collector.add_sdt(sdt((0..100)
                .map(|n| (chunk * 100 + n, format!("S{n}")))
                .collect()));
        }
        assert_eq!(collector.sdt.as_ref().unwrap().services.len(), MAX_SDT_SERVICES);
        // a known service still takes a new name, an unknown one is left out
        assert!(collector.add_sdt(sdt(vec![(5, "Neu".to_owned())])));
        assert!(!collector.add_sdt(sdt(vec![(699, "Mehr".to_owned())])));
        let known = collector.sdt.as_ref().unwrap();
        assert!(known.services.contains(&(5, "Neu".to_owned())));
        assert_eq!(known.services.len(), MAX_SDT_SERVICES);
    }

    #[test]
    fn has_a_deadline_at_any_time() {
        let collector = collector();
        assert_eq!(collector.deadline(1_000), 1_000 + MAX_DURATION_MS);
        assert_eq!(collector.deadline(i64::MAX), i64::MAX);
        assert_eq!(collector.deadline(i64::MIN), i64::MIN + MAX_DURATION_MS);
    }
}
