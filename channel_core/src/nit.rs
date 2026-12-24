// SPDX-License-Identifier: GPL-3.0-or-later

//! The operator's channel numbers from the Network Information Table
//! (EN 300 468 clause 5.2.1, PID 16). The table of one multiplex lists all
//! multiplexes of the network, each with the numbers of its services.
//!
//! A descriptor tag from 0x80 on means what the private data specifier before
//! it says. Read are:
//!
//! - 0x83 under 0x00000029 (NorDig, version 1): service id, a visible flag,
//!   one reserved bit, a number of 14 bits. What the measured network sends.
//! - 0x83 under 0x00000028 (EACEM): the same with five reserved bits and a
//!   number of 10 bits.
//! - 0x87 under 0x00000029 (NorDig, version 2): named lists of such entries
//!   with 10 bits; the first list counts.
//!
//! The same tags without a specifier, or under another one, are left alone,
//! and so is EACEM's 0x88, which gives the HD version of a service the number
//! the SD version already has. Number 0 means "no number". The visible flag is
//! not looked at: whether a channel is shown is the FRITZ!Box's list's matter.

use std::collections::BTreeMap;

use crate::{
    si::{descriptors_iter, ServiceKey},
    ts::Section,
};

pub const PID_NIT: u16 = 0x10;
pub const TABLE_NIT_ACTUAL: u8 = 0x40;

const DESCRIPTOR_PRIVATE_DATA_SPECIFIER: u8 = 0x5F;
const SPECIFIER_EACEM: u32 = 0x28;
const SPECIFIER_NORDIG: u32 = 0x29;
/// Numbers kept at most; the measured network has 530.
pub const MAX_NUMBERS: usize = 10_000;

/// Channel numbers by service.
pub type Numbers = BTreeMap<ServiceKey, u16>;

/// One section of the table of the network that is received.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Nit {
    pub network_id: u16,
    pub version: u8,
    pub section_number: u8,
    pub last_section_number: u8,
    pub numbers: Vec<(ServiceKey, u16)>,
}

impl Nit {
    pub fn parse(section: &Section) -> Option<Self> {
        if section.table_id() != TABLE_NIT_ACTUAL || !section.current_next() {
            return None;
        }
        let body = section.body();
        let length = |at: usize| -> Option<usize> {
            Some(usize::from(u16::from_be_bytes([*body.get(at)?, *body.get(at + 1)?]) & 0x0FFF))
        };
        // network descriptors, then the multiplexes
        let start = 2 + length(0)?;
        let mut rest = body.get(start + 2..start + 2 + length(start)?)?;
        let mut numbers = Vec::new();
        while rest.len() >= 6 {
            let descriptors_length = usize::from(u16::from_be_bytes([rest[4], rest[5]]) & 0x0FFF);
            let descriptors = rest.get(6..6 + descriptors_length)?;
            let service = |id: [u8; 2]| ServiceKey {
                original_network_id: u16::from_be_bytes([rest[2], rest[3]]),
                transport_stream_id: u16::from_be_bytes([rest[0], rest[1]]),
                service_id: u16::from_be_bytes(id),
            };
            let mut specifier = 0;
            for (tag, data) in descriptors_iter(descriptors) {
                let (entries, mask) = match (tag, specifier) {
                    (DESCRIPTOR_PRIVATE_DATA_SPECIFIER, _) => {
                        specifier = data.try_into().map_or(0, u32::from_be_bytes);
                        continue;
                    }
                    (0x83, SPECIFIER_NORDIG) => (data, 0x3FFF),
                    (0x83, SPECIFIER_EACEM) => (data, 0x03FF),
                    (0x87, SPECIFIER_NORDIG) => (first_list(data).unwrap_or_default(), 0x03FF),
                    _ => continue,
                };
                for entry in entries.as_chunks::<4>().0 {
                    let number = u16::from_be_bytes([entry[2], entry[3]]) & mask;
                    if number != 0 {
                        numbers.push((service([entry[0], entry[1]]), number));
                    }
                }
            }
            rest = &rest[6 + descriptors_length..];
        }
        Some(Self {
            network_id: section.id_extension(),
            version: section.version(),
            section_number: section.section_number(),
            last_section_number: section.last_section_number(),
            numbers,
        })
    }
}

/// The entries of the first channel list of a NorDig descriptor of version 2:
/// list id, name (length and text), country (3), length of the entries.
fn first_list(data: &[u8]) -> Option<&[u8]> {
    let at = 2 + usize::from(*data.get(1)?) + 3;
    data.get(at + 1..at + 1 + usize::from(*data.get(at)?))
}

/// Collects the sections of the table until all of one version are there.
#[derive(Debug, Default)]
pub struct NitCollector {
    network_id: u16,
    version: u8,
    last: u8,
    sections: BTreeMap<u8, Vec<(ServiceKey, u16)>>,
}

impl NitCollector {
    /// Whether this section was added before (and is part of the same version).
    pub fn knows(&self, network_id: u16, version: u8, section_number: u8) -> bool {
        self.network_id == network_id
            && self.version == version
            && self.sections.contains_key(&section_number)
    }

    /// Adds a section. Returns the network's id and the numbers when it was
    /// the last one missing.
    pub fn add(&mut self, nit: Nit) -> Option<(u16, Numbers)> {
        if nit.section_number > nit.last_section_number {
            return None;
        }
        if (self.network_id, self.version, self.last)
            != (nit.network_id, nit.version, nit.last_section_number)
        {
            self.sections.clear();
            self.network_id = nit.network_id;
            self.version = nit.version;
            self.last = nit.last_section_number;
        }
        self.sections.insert(nit.section_number, nit.numbers);
        if self.sections.len() <= usize::from(self.last) {
            return None;
        }
        let mut numbers = Numbers::new();
        for (service, number) in self.sections.values().flatten().take(MAX_NUMBERS) {
            numbers.entry(*service).or_insert(*number);
        }
        Some((self.network_id, numbers))
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::{si::tests::section, ts::tests::long_section};

    /// One multiplex of a table: ids and descriptors.
    pub fn multiplex(tsid: u16, onid: u16, descriptors: &[Vec<u8>]) -> Vec<u8> {
        let descriptors = descriptors.concat();
        let mut data = tsid.to_be_bytes().to_vec();
        data.extend_from_slice(&onid.to_be_bytes());
        data.extend_from_slice(&(0xF000 | descriptors.len() as u16).to_be_bytes());
        data.extend(descriptors);
        data
    }

    pub fn specifier(value: u32) -> Vec<u8> {
        [vec![0x5F, 4], value.to_be_bytes().to_vec()].concat()
    }

    /// The descriptor of version 1, all reserved bits set as broadcast.
    pub fn numbers_descriptor(entries: &[(u16, u16)]) -> Vec<u8> {
        let data: Vec<u8> = entries
            .iter()
            .flat_map(|(sid, number)| [sid.to_be_bytes(), (0xC000 | number).to_be_bytes()].concat())
            .collect();
        [vec![0x83, data.len() as u8], data].concat()
    }

    pub fn nit_section(version: u8, number: u8, last: u8, multiplexes: &[Vec<u8>]) -> Vec<u8> {
        nit_section_of(0xF101, version, number, last, multiplexes)
    }

    pub fn nit_section_of(network: u16, version: u8, number: u8, last: u8, multiplexes: &[Vec<u8>]) -> Vec<u8> {
        let name = [vec![0x40, 3], b"Net".to_vec()].concat();
        let loop_ = multiplexes.concat();
        let mut body = (0xF000 | name.len() as u16).to_be_bytes().to_vec();
        body.extend(name);
        body.extend_from_slice(&(0xF000 | loop_.len() as u16).to_be_bytes());
        body.extend(loop_);
        long_section(TABLE_NIT_ACTUAL, network, version, number, last, &body)
    }

    fn key(onid: u16, tsid: u16, sid: u16) -> ServiceKey {
        ServiceKey {
            original_network_id: onid,
            transport_stream_id: tsid,
            service_id: sid,
        }
    }

    #[test]
    fn reads_the_numbers_of_all_multiplexes() {
        let nit = Nit::parse(&section(nit_section(
            6,
            1,
            3,
            &[
                multiplex(
                    7,
                    156,
                    &[vec![0x44, 2, 1, 2], specifier(0x29), numbers_descriptor(&[(301, 3), (302, 1234)]), numbers_descriptor(&[(303, 0)])],
                ),
                multiplex(8, 133, &[]),
                multiplex(9, 1, &[specifier(0x29), numbers_descriptor(&[(301, 5)])]),
            ],
        )))
        .unwrap();
        assert_eq!((nit.network_id, nit.version), (0xF101, 6));
        assert_eq!((nit.section_number, nit.last_section_number), (1, 3));
        assert_eq!(
            nit.numbers,
            [(key(156, 7, 301), 3), (key(156, 7, 302), 1234), (key(1, 9, 301), 5)]
        );
    }

    #[test]
    fn tells_the_variants_apart() {
        let read = |descriptors: &[Vec<u8>]| {
            let nit = Nit::parse(&section(nit_section(0, 0, 0, &[multiplex(1, 1, descriptors)])));
            nit.unwrap().numbers.iter().map(|(_, n)| *n).collect::<Vec<_>>()
        };
        // EACEM: visible, five reserved bits (set), 10 bits
        let eacem = vec![0x83, 4, 0, 1, 0xFC, 42];
        assert_eq!(read(&[specifier(0x28), eacem.clone()]), [42]);
        // NorDig version 2: two lists, "A" and "BC"
        let v2 = [
            &[0x87, 21, 1, 1][..], b"Adeu", &[4, 0, 1, 0xFC, 7],
            &[2, 2], b"BCdeu", &[4, 0, 1, 0xFC, 8],
        ]
        .concat();
        assert_eq!(read(&[specifier(0x29), v2.clone()]), [7]);
        // without a specifier, or under another one, the tags mean something else
        assert_eq!(read(std::slice::from_ref(&eacem)), [0u16; 0]);
        assert_eq!(read(&[specifier(0x05), eacem.clone(), v2]), [0u16; 0]);
        assert_eq!(read(&[specifier(0x28), specifier(0x05), eacem.clone()]), [0u16; 0]);
        // of the next multiplex the specifier has to be said again
        let nit = nit_section(0, 0, 0, &[multiplex(1, 1, &[specifier(0x28)]), multiplex(2, 1, &[eacem])]);
        assert_eq!(Nit::parse(&section(nit)).unwrap().numbers, []);
    }

    #[test]
    fn stands_damaged_sections() {
        // lengths that point past the end
        let mut body = vec![0xF0, 0x00, 0xF0, 0x20];
        body.extend(multiplex(1, 1, &[]));
        assert_eq!(Nit::parse(&section(long_section(0x40, 1, 0, 0, 0, &body))), None);
        assert_eq!(Nit::parse(&section(long_section(0x40, 1, 0, 0, 0, &[0xFF, 0xFF]))), None);
        assert_eq!(Nit::parse(&section(long_section(0x40, 1, 0, 0, 0, &[]))), None);
        let mut cut = multiplex(1, 1, &[specifier(0x29), numbers_descriptor(&[(1, 1)])]);
        cut[5] = 40;
        assert_eq!(Nit::parse(&section(nit_section(0, 0, 0, &[cut]))), None);
        // a descriptor that is no multiple of an entry, or runs past the end
        let odd = vec![0x83, 6, 0, 1, 0xC0, 9, 0, 2];
        let long = vec![0x83, 200, 0, 3, 0xC0, 9];
        let v2 = vec![0x87, 3, 1, 200, 0x41];
        let nit = nit_section(0, 0, 0, &[multiplex(1, 1, &[specifier(0x29), v2, odd, long])]);
        assert_eq!(Nit::parse(&section(nit)).unwrap().numbers, [(key(1, 1, 1), 9)]);
        // the table of another network
        assert_eq!(Nit::parse(&section(long_section(0x41, 1, 0, 0, 0, &[0xF0, 0, 0xF0, 0]))), None);
    }

    #[test]
    fn waits_for_all_sections_of_a_version() {
        let part = |version: u8, number: u8, last: u8, sid: u16| Nit {
            network_id: 5,
            version,
            section_number: number,
            last_section_number: last,
            numbers: vec![(key(1, 1, sid), sid)],
        };
        let mut collector = NitCollector::default();
        assert_eq!(collector.add(part(3, 1, 1, 11)), None);
        assert!(collector.knows(5, 3, 1) && !collector.knows(5, 3, 0) && !collector.knows(5, 4, 1));
        // a new version starts again
        assert_eq!(collector.add(part(4, 0, 1, 20)), None);
        let (network, numbers) = collector.add(part(4, 1, 1, 21)).unwrap();
        assert_eq!(network, 5);
        assert_eq!(numbers.into_iter().map(|(_, n)| n).collect::<Vec<_>>(), [20, 21]);
        assert_eq!(collector.add(part(4, 5, 1, 1)), None);
        // so does the table of another network
        assert!(!collector.knows(6, 4, 0));
        assert_eq!(collector.add(Nit { network_id: 6, ..part(4, 0, 1, 30) }), None);
        let (network, numbers) = collector.add(Nit { network_id: 6, ..part(4, 1, 1, 31) }).unwrap();
        assert_eq!((network, numbers.into_values().collect::<Vec<_>>()), (6, vec![30, 31]));
    }
}
