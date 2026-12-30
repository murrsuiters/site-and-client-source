//! RNA control streams (gameserver/rna-control.mjs), answered the way the
//! stock server does.
//!
//! The client opens two control streams at connect, headed
//! `06 01 04 "ctrl"` and `06 01 00 "ctrl"`, and sends records
//! (`u32be 0x80000000 + length`): first `00 00`, then
//! `02 <class> <u32be lane kind> <u32be client datagram id>`. The server
//! opens its own control stream for that class (class 4 -> stream 3, 0 -> 11,
//! 6 -> 15) with `00 00`, and answers every lane record with its own
//! datagram id for that lane: client id + 3 on class 4, 3 on class 0. The
//! first byte of a datagram is such a lane id.

use crate::records::{encode_record, RECORD_PREFIX};
use std::collections::HashMap;

/// The server's control stream for a client control stream's class.
pub fn server_control_stream(class: u8) -> Option<u32> {
    match class {
        4 => Some(3),
        0 => Some(11),
        6 => Some(15),
        _ => None,
    }
}

const CTRL: &[u8; 4] = b"ctrl";

/// A control stream's buffer can't grow past this (the JS has no limit; a
/// record header without the 0x80000000 bit would hold the stream forever).
pub const CONTROL_LIMIT: usize = 64 * 1024;

/// A datagram lane the client announced.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Lane {
    pub class: u8,
    pub kind: u32,
}

/// The lanes negotiated on the control streams (`session.rnaChannels`):
/// client datagram id -> lane, and lane kind -> the server's datagram id.
/// Both keep insertion order, as the JS Maps do.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Lanes {
    pub client: Vec<(u32, Lane)>,
    pub server: Vec<(u32, u32)>,
}

impl Lanes {
    pub fn client_lane(&self, id: u32) -> Option<Lane> {
        self.client.iter().find(|(k, _)| *k == id).map(|(_, l)| *l)
    }
    pub fn server_id(&self, kind: u32) -> Option<u32> {
        self.server.iter().find(|(k, _)| *k == kind).map(|(_, v)| *v)
    }
    // A client has a handful of lanes; one that announces thousands is only making the table slow (every lookup is a scan).
    fn set_client(&mut self, id: u32, lane: Lane) {
        match self.client.iter().position(|(k, _)| *k == id) {
            Some(i) => self.client[i].1 = lane,
            None if self.client.len() < MAX_LANES => self.client.push((id, lane)),
            None => {}
        }
    }
    fn set_server(&mut self, kind: u32, id: u32) {
        match self.server.iter().position(|(k, _)| *k == kind) {
            Some(i) => self.server[i].1 = id,
            None if self.server.len() < MAX_LANES => self.server.push((kind, id)),
            None => {}
        }
    }

    /// The class-0 lane is time sync (0x0A before any lane is known).
    pub fn is_time_sync(&self, id: u8) -> bool {
        self.client_lane(id as u32).map(|l| l.class == 0).unwrap_or(false) || (self.client.is_empty() && id == 0x0a)
    }
    /// The server's time-sync lane for the client's (3 when unknown).
    pub fn time_sync_server(&self, id: u8) -> u32 {
        self.client_lane(id as u32).and_then(|l| self.server_id(l.kind)).unwrap_or(0x03)
    }
    /// Lane kind 3 on class 4 carries 0xF1 items (pings); 0x02 before the table exists.
    pub fn is_data(&self, id: u8) -> bool {
        match self.client_lane(id as u32) {
            Some(l) => l.class == 4 && l.kind == 3,
            None => id == 0x02,
        }
    }
    /// The server's data lane (0x05 when unknown).
    pub fn data_server(&self) -> u32 {
        self.server_id(3).unwrap_or(0x05)
    }
    /// The other class-4 lanes carry physics.
    pub fn is_physics(&self, id: u8) -> bool {
        self.client_lane(id as u32).map(|l| l.class == 4 && l.kind != 3).unwrap_or(false)
    }
    /// The server's physics lane (physics-sender.mjs): kind 5, else the first that isn't 3 or 1.
    pub fn physics_server(&self) -> Option<u32> {
        self.server_id(5).or_else(|| self.server.iter().find(|(kind, _)| *kind != 3 && *kind != 1).map(|(_, id)| *id))
    }
}

/// The most lanes of each kind a connection may have.
const MAX_LANES: usize = 64;

enum State {
    NotControl,
    Control { pending: Vec<u8> },
}

/// The control streams of one session.
#[derive(Default)]
pub struct ControlStreams {
    streams: HashMap<u32, State>,
    opened: Vec<u8>,
}

/// What the control layer sends: frames for the outbox.
pub enum Out {
    Open(u32),
    Data(u32, Vec<u8>),
}

impl ControlStreams {
    /// The server's control stream for `class`, opened (with its header and `00 00`) the first time.
    fn server_stream(&mut self, class: u8, out: &mut Vec<Out>) -> Option<u32> {
        let id = server_control_stream(class)?;
        if !self.opened.contains(&class) {
            self.opened.push(class);
            out.push(Out::Open(id));
            let mut head = vec![6, 1, class];
            head.extend_from_slice(CTRL);
            head.extend_from_slice(&encode_record(&[0, 0]));
            out.push(Out::Data(id, head));
        }
        Some(id)
    }

    /// Stream data from the client (rna-control.mjs "streamData"). Returns
    /// false when a lane id overflowed (the JS throws there: the tables are
    /// set, no reply is sent and the rest waits for the next chunk).
    pub fn on_data(&mut self, id: u32, chunk: &[u8], lanes: &mut Lanes, out: &mut Vec<Out>) -> bool {
        match self.streams.get_mut(&id) {
            Some(State::NotControl) => return true,
            Some(State::Control { pending, .. }) => {
                pending.extend_from_slice(chunk);
            }
            None => {
                if chunk.len() < 7 || chunk[0] != 6 || chunk[1] != 1 || &chunk[3..7] != CTRL {
                    self.streams.insert(id, State::NotControl);
                    return true;
                }
                let class = chunk[2];
                self.streams.insert(id, State::Control { pending: chunk[7..].to_vec() });
                self.server_stream(class, out);
            }
        }
        let Some(State::Control { pending, .. }) = self.streams.get_mut(&id) else { return true };
        let mut taken = 0;
        let mut ok = true;
        let mut replies = Vec::new();
        while pending.len() - taken >= 4 {
            let head = u32::from_be_bytes(pending[taken..taken + 4].try_into().unwrap()) as i64;
            let size = head - RECORD_PREFIX as i64;
            if size < 0 || ((pending.len() - taken) as i64) < 4 + size {
                break;
            }
            let body = &pending[taken + 4..taken + 4 + size as usize];
            taken += 4 + size as usize;
            if body.len() == 10 && body[0] == 2 {
                let class = body[1];
                let kind = u32::from_be_bytes(body[2..6].try_into().unwrap());
                let client_id = u32::from_be_bytes(body[6..10].try_into().unwrap());
                let server_id = if class == 0 { 3u64 } else { client_id as u64 + 3 };
                lanes.set_client(client_id, Lane { class, kind });
                lanes.set_server(kind, server_id as u32);
                if server_id > u32::MAX as u64 {
                    ok = false;
                    break;
                }
                let mut reply = body.to_vec();
                reply[6..10].copy_from_slice(&(server_id as u32).to_be_bytes());
                replies.push((class, reply));
            }
        }
        pending.drain(..taken);
        let too_big = pending.len() > CONTROL_LIMIT;
        if too_big {
            self.streams.insert(id, State::NotControl);
        }
        for (class, reply) in replies {
            if let Some(stream) = self.server_stream(class, out) {
                out.push(Out::Data(stream, encode_record(&reply)));
            }
        }
        ok
    }

    /// The stream ended or was reset.
    pub fn end(&mut self, id: u32) {
        self.streams.remove(&id);
    }
}
