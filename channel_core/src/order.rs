// SPDX-License-Identifier: GPL-3.0-or-later

//! The channel list in the order of the operator's numbers.
//!
//! A channel is identified by the tune parameters of its URL, a number
//! belongs to a service. Which service a channel is, is known once it was
//! looked up in a reading of its multiplex (the PMT PID of its URL in the PAT,
//! `mux::match_services`; also in one from before the channel was in the list,
//! `EpgStore::match_known`), so the numbers of a list are complete when every
//! channel of the list was looked up. While many are missing the list stays
//! as it is: a list of which a few channels jump to the front and the rest
//! stays behind helps nobody.

use std::collections::BTreeSet;

use serde::Serialize;

use crate::channels::{Built, Channel};

/// How the list that was built is ordered, for a list that was asked for by
/// the operator's numbers.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Order {
    /// The list has the operator's numbers and their order.
    pub applied: bool,
    /// Services with a number in the network; 0: the table was not read yet.
    pub numbers: usize,
    /// Channels that were not looked up in a reading of their multiplex.
    pub unread: usize,
}

/// Of ten channels one may be unread: a multiplex the box cannot receive must
/// not hold the order back for good.
const UNREAD_ONE_IN: usize = 10;

/// Decides whether the numbers are good enough and renumbers the list then.
pub fn apply(
    built: &mut Built,
    numbers: usize,
    is_read: impl Fn(&Channel) -> bool,
    number: impl Fn(&Channel) -> Option<u16>,
) -> Order {
    let unread = built.channels.iter().filter(|c| !is_read(c)).count();
    let applied = numbers > 0 && unread * UNREAD_ONE_IN <= built.channels.len();
    if applied {
        renumber(built, number);
    }
    Order {
        applied,
        numbers,
        unread,
    }
}

/// Gives the channels their numbers and sorts them and every list by number.
/// A channel without a number, or whose number an earlier channel has, gets
/// one of [`own_numbers`].
fn renumber(built: &mut Built, number: impl Fn(&Channel) -> Option<u16>) {
    let mut taken = BTreeSet::new();
    let given: Vec<Option<u32>> = built
        .channels
        .iter()
        .map(|c| number(c).map(u32::from).filter(|n| taken.insert(*n)))
        .collect();
    let mut own = own_numbers(&taken, given.iter().filter(|n| n.is_none()).count()).into_iter();
    // the channels are in the order of the lists here: TV before radio
    for (channel, given) in built.channels.iter_mut().zip(given) {
        channel.num = given.or_else(|| own.next()).expect("one for each");
    }
    built.channels.sort_by_key(|c| c.num);
    let lists = &mut built.lists;
    for list in [&mut lists.all, &mut lists.hd, &mut lists.sd, &mut lists.radio] {
        let members: BTreeSet<&str> = list.iter().map(String::as_str).collect();
        let sorted = built
            .channels
            .iter()
            .filter(|c| members.contains(c.id.as_str()))
            .map(|c| c.id.clone())
            .collect();
        *list = sorted;
    }
}

/// The highest number that can be entered (three digits).
const LAST: u32 = 999;

/// `count` numbers for the channels without one of the operator's, rising:
/// from the next hundred after the highest number, so that they come after the
/// others; where that passes [`LAST`], from the highest hundred with room for
/// all of them; without such a hundred, the highest free ones. Above [`LAST`]
/// only when no other is left.
fn own_numbers(taken: &BTreeSet<u32>, count: usize) -> Vec<u32> {
    let run = |hundred: u32| (hundred * 100 + 1..).take(count);
    let fits = |hundred: &u32| run(*hundred).all(|n| n <= LAST && !taken.contains(&n));
    let after = taken.last().map_or(0, |highest| highest / 100 + 1);
    if let Some(hundred) = std::iter::once(after).chain((0..=LAST / 100).rev()).find(fits) {
        return run(hundred).collect();
    }
    let mut free: Vec<u32> = (1..=LAST).filter(|n| !taken.contains(n)).collect();
    free.drain(..free.len().saturating_sub(count));
    let above = (LAST + 1..).filter(|n| !taken.contains(n));
    let missing = count - free.len();
    free.extend(above.take(missing));
    free
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        channels::{build, Lists, Settings},
        m3u::FritzChannel,
    };

    fn entry(name: &str, freq: u32) -> FritzChannel {
        FritzChannel {
            name: name.to_owned(),
            url: format!("rtsp://192.168.178.1:554/?avm=1&freq={freq}&msys=dvbc&mtype=256qam&sr=6900&pids=0,16,17,18,20,{}", name.len() + 100),
        }
    }

    fn built(separate: bool) -> Built {
        let hd = vec![entry("Two", 1), entry("Four HD", 1), entry("NoneHD", 2)];
        let sd = vec![entry("Three", 2), entry("One", 3), entry("Four again", 3)];
        let lists = Lists {
            tv: Some([hd.clone(), sd.clone()].concat()),
            hd: Some(hd),
            sd: Some(sd),
            radio: Some(vec![entry("R 612", 4), entry("Radio 550", 4), entry("Radio none", 5)]),
        };
        build(&lists, Settings { separate, radio: true })
    }

    fn number(c: &Channel) -> Option<u16> {
        match c.name.as_str() {
            "One" => Some(1),
            "Two" => Some(2),
            "Three" => Some(3),
            "Four HD" | "Four again" => Some(4),
            "R 612" => Some(612),
            "Radio 550" => Some(550),
            _ => None,
        }
    }

    fn names(built: &Built, ids: &[String]) -> Vec<(u32, String)> {
        ids.iter()
            .map(|id| {
                let c = built.channels.iter().find(|c| c.id == *id).unwrap();
                (c.num, c.name.clone())
            })
            .collect()
    }

    fn list(entries: &[(u32, &str)]) -> Vec<(u32, String)> {
        entries.iter().map(|(n, name)| (*n, (*name).to_owned())).collect()
    }

    #[test]
    fn orders_by_number_with_the_rest_behind() {
        let mut b = built(false);
        let order = apply(&mut b, 530, |_| true, number);
        assert_eq!(order, Order { applied: true, numbers: 530, unread: 0 });
        assert_eq!(
            names(&b, &b.lists.all),
            list(&[(1, "One"), (2, "Two"), (3, "Three"), (4, "Four HD"), (701, "NoneHD"), (702, "Four again")])
        );
        assert_eq!(
            names(&b, &b.lists.radio),
            list(&[(550, "Radio 550"), (612, "R 612"), (703, "Radio none")])
        );
        assert!(b.channels.is_sorted_by_key(|c| c.num));
        // the multiplexes keep the order of the box's lists
        assert_eq!(b.muxes[0].key, "1/dvbc/256qam/6900");
    }

    #[test]
    fn keeps_hd_and_sd_apart() {
        let mut b = built(true);
        apply(&mut b, 1, |_| true, number);
        assert_eq!(names(&b, &b.lists.hd), list(&[(2, "Two"), (4, "Four HD"), (701, "NoneHD")]));
        assert_eq!(names(&b, &b.lists.sd), list(&[(1, "One"), (3, "Three"), (702, "Four again")]));
        assert!(b.lists.all.is_empty());
    }

    // the measured network has the numbers 990 to 992
    #[test]
    fn own_numbers_have_three_digits() {
        let own = |taken: &[u32], count| own_numbers(&taken.iter().copied().collect(), count);
        assert_eq!(own(&[1, 612], 2), [701, 702]);
        assert_eq!(own(&[], 2), [1, 2]);
        assert_eq!(own(&[1, 899], 99), (901..=999).collect::<Vec<_>>());
        // a channel in the last hundred: the highest hundred with room
        assert_eq!(own(&[1, 612, 990], 3), [901, 902, 903]);
        assert_eq!(own(&[1, 612, 902], 3), [801, 802, 803]);
        assert_eq!(own(&[1, 612, 990], 95), (801..=895).collect::<Vec<_>>());
        assert_eq!(own(&[1, 1234], 2), [901, 902]);
        // no hundred has room: the highest free numbers
        let every_tenth: Vec<u32> = (0..100).map(|n| n * 10 + 3).collect();
        assert_eq!(own(&every_tenth, 4), [996, 997, 998, 999]);
        assert_eq!(own(&every_tenth, 12)[..3], [987, 988, 989]);
        // more channels than numbers
        let all = own(&[2, 1001], 1000);
        assert_eq!((all[0], all[1], all[997], all[998], all[999]), (1, 3, 999, 1000, 1002));
    }

    #[test]
    fn keeps_every_number_enterable_with_a_channel_above_900() {
        let mut b = built(false);
        apply(&mut b, 530, |_| true, |c| if c.name == "One" { Some(992) } else { number(c) });
        assert_eq!(
            names(&b, &b.lists.all),
            list(&[(2, "Two"), (3, "Three"), (4, "Four HD"), (901, "NoneHD"), (902, "Four again"), (992, "One")])
        );
        assert_eq!(names(&b, &b.lists.radio)[2], (903, "Radio none".to_owned()));
    }

    #[test]
    fn waits_until_enough_is_known() {
        let before = built(false).channels;
        let mut b = built(false);
        // the table was not read yet
        assert!(!apply(&mut b, 0, |_| true, |_| None).applied);
        // 2 of 9 channels are on multiplexes never read
        let order = apply(&mut b, 530, |c| !c.mux.starts_with("1/"), number);
        assert_eq!(order, Order { applied: false, numbers: 530, unread: 2 });
        assert_eq!(b.channels, before);
    }
}
