// SPDX-License-Identifier: GPL-3.0-or-later

//! `channel_core`: the channel and programme-data logic of Fritizen.
//!
//! Most of it comes from televido-fritz (<https://github.com/45054/televido-fritz>,
//! GPL-3.0-or-later): the M3U parser, the list and address rules, the
//! multiplex grouping and service matching, the transport stream and SI
//! parsers, the DVB text decoding and the EPG store. Every
//! derived file names its upstream file and the changes.
//!
//! Everything is pure: no I/O, no threads, no clock. The caller passes the
//! downloaded lists, the TS packets of the SI PIDs and the current time in.
//! [`abi`] is the C interface for the WebAssembly build (`js/core.js`).

pub mod abi;
pub mod channels;
pub mod lists;
pub mod m3u;
pub mod marks;
pub mod mux;
pub mod nit;
pub mod order;
pub mod scan;
pub mod short;
pub mod si;
pub mod state;
pub mod store;
pub mod sweep;
pub mod text;
pub mod ts;
