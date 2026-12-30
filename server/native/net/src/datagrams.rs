//! The unreliable (datagram) side of a session (gameserver/datagrams.mjs),
//! as seen in a stock session:
//!   client `lane | seq | 0xF1 items...`, server `lane | seq | 0xF1 items...`
//! Each side sends a 0x14 ping about once a second and answers the other's
//! with a 0x9F pong echoing its 12 timestamp bytes; the client's 0x0A time
//! sync is answered with 0x03; physics datagrams (the other class-4 lanes)
//! are reassembled when fragmented and handed on normalized to
//! `lane | seq low | 00 | item`.
//!
//! Times are milliseconds since the session started, given by the caller.
//! Not ported: the DATAGRAM_REPLAY and PHYS07 experiments.

use crate::control::Lanes;
use std::collections::BTreeMap;

/// Fragments of one physics packet.
struct Fragments {
    total: u32,
    pieces: BTreeMap<u32, Vec<u8>>,
    at: u64,
}

/// More physics packets waiting for pieces than this: the oldest goes (the
/// JS only drops ones older than 2 s once there are over 32).
pub const PENDING_LIMIT: usize = 256;

#[derive(Default)]
pub struct Datagrams {
    seq: u32,
    sync_seq: u32,
    /// (lane, seq) -> pieces, in arrival order.
    pending: Vec<((u8, u32), Fragments)>,
}

/// What a datagram gave.
#[derive(Default, Debug)]
pub struct Handled {
    /// A whole physics packet, normalized.
    pub physics: Option<Vec<u8>>,
    /// Datagram payloads to send.
    pub replies: Vec<Vec<u8>>,
}

/// The seq varint of the datagram lanes: 1 byte up to 63, then 2 bytes big
/// endian with a 0x40 flag. Returns (seq, its length).
pub fn read_seq(payload: &[u8]) -> (u32, usize) {
    let b1 = payload.get(1).copied().unwrap_or(0);
    if b1 & 0xc0 != 0 {
        (((b1 & 0x3f) as u32) << 8 | payload.get(2).copied().unwrap_or(0) as u32, 2)
    } else {
        (b1 as u32, 1)
    }
}

/// The 0xF1 packet an unreliable remote event carries (`lane | seq | 00 | F1 ...`), if any.
pub fn unreliable_packet(payload: &[u8]) -> Option<&[u8]> {
    if payload.len() < 4 {
        return None;
    }
    let at = 1 + read_seq(payload).1;
    (payload.get(at) == Some(&0) && payload.get(at + 1) == Some(&0xf1)).then(|| &payload[at + 1..])
}

impl Datagrams {
    pub fn new() -> Self {
        let sync_seq = std::env::var("TIME_SYNC_FIRST_SEQ").ok().and_then(|v| v.parse().ok()).unwrap_or(1);
        Self { seq: 1, sync_seq, pending: Vec::new() }
    }

    /// `lane | seq varint | 00 | body` on the server's data lane.
    fn wrap(&mut self, lanes: &Lanes, body: &[u8]) -> Vec<u8> {
        let n = self.seq & 0x3fff;
        self.seq += 1;
        if self.seq > 0x3fff {
            self.seq = 0;
        }
        let lane = lanes.data_server() as u8;
        let mut out = Vec::with_capacity(4 + body.len());
        if n < 64 {
            out.extend_from_slice(&[lane, n as u8, 0]);
        } else {
            out.extend_from_slice(&[lane, 0x40 | (n >> 8) as u8, (n & 0xff) as u8, 0]);
        }
        out.extend_from_slice(body);
        out
    }

    /// The ping the server sends about once a second.
    pub fn ping(&mut self, lanes: &Lanes, now: u64) -> Vec<u8> {
        let mut body = [0u8; 29];
        body[0] = 0xf1;
        body[1] = 0x14;
        body[2] = 0x10;
        let t = now as u32;
        body[3..7].copy_from_slice(&t.to_le_bytes());
        body[11..15].copy_from_slice(&t.to_le_bytes());
        body[23] = 0x01;
        self.wrap(lanes, &body)
    }

    /// A datagram from the client, through the three handlers of
    /// datagrams.mjs in their order: physics, time sync, ping.
    pub fn on_datagram(&mut self, lanes: &Lanes, payload: &[u8], now: u64) -> Handled {
        let mut handled = Handled { physics: self.physics(lanes, payload, now), replies: Vec::new() };
        if let Some(reply) = self.time_sync(lanes, payload, now) {
            handled.replies.push(reply);
        }
        if let Some(reply) = self.pong(lanes, payload, now) {
            handled.replies.push(reply);
        }
        handled
    }

    fn physics(&mut self, lanes: &Lanes, payload: &[u8], now: u64) -> Option<Vec<u8>> {
        let &lane = payload.first()?;
        if !lanes.is_physics(lane) || payload.len() < 4 {
            return None;
        }
        let (seq, seq_len) = read_seq(payload);
        let at = 1 + seq_len;
        let normalized = |item: &[u8]| {
            let mut out = Vec::with_capacity(3 + item.len());
            out.extend_from_slice(&[lane, (seq & 0xff) as u8, 0]);
            out.extend_from_slice(item);
            out
        };
        let get = |i: usize| payload.get(i).copied();
        if get(at) == Some(0) {
            return Some(normalized(&payload[at + 1..]));
        }
        let first = get(at).unwrap_or(0);
        if first & 0xc0 != 0x40 {
            return None;
        }
        let total = ((first & 0x3f) as u32) << 8 | get(at + 1).unwrap_or(0) as u32;
        // The offset: 0x40|hi, lo; else one byte; a missing byte is JS's
        // undefined, whose piece is empty (it adds nothing wherever it sorts).
        let third = get(at + 2);
        let (offset, data): (Option<u32>, &[u8]) = match third {
            Some(b) if b & 0xc0 == 0x40 => (Some(((b & 0x3f) as u32) << 8 | get(at + 3).unwrap_or(0) as u32), payload.get(at + 4..).unwrap_or(&[])),
            Some(b) => (Some(b as u32), payload.get(at + 3..).unwrap_or(&[])),
            None => (None, &[]),
        };
        let key = (lane, seq);
        let index = match self.pending.iter().position(|(k, _)| *k == key) {
            Some(i) => i,
            None => {
                self.pending.push((key, Fragments { total, pieces: BTreeMap::new(), at: now }));
                self.pending.len() - 1
            }
        };
        let entry = &mut self.pending[index].1;
        if let Some(offset) = offset {
            entry.pieces.insert(offset, data.to_vec());
        }
        let have: usize = entry.pieces.values().map(Vec::len).sum();
        let mut whole = None;
        if have >= entry.total as usize {
            let (_, done) = self.pending.remove(index);
            let joined: Vec<u8> = done.pieces.into_values().flatten().collect();
            whole = Some(normalized(&joined));
        }
        if self.pending.len() > 32 {
            self.pending.retain(|(_, e)| now.saturating_sub(e.at) <= 2000);
        }
        if self.pending.len() > PENDING_LIMIT {
            let extra = self.pending.len() - PENDING_LIMIT;
            self.pending.drain(..extra);
        }
        whole
    }

    /// Time sync: client `0x0A` every ~5 s, answered with `0x03`. Both are
    /// datagrams like the others, `lane | seq varint | 00 | body`; the reply's
    /// body is `01 01 | u16 client seq | 6 zero bytes | u64 client time (echo)
    /// | u64 server receive µs | u64 server send µs | u64 client time plus the
    /// handling time` (45 bytes in all while the seq is below 64, as in the
    /// stock capture). Written as a u16 seq at fixed offsets, the 64th reply
    /// on read as a fragment to the client, which dropped it ("Unreliable
    /// fragment extends past claimed datagram size"); the client's fields are
    /// read past its own seq varint (datagrams.mjs, the same fix).
    fn time_sync(&mut self, lanes: &Lanes, payload: &[u8], now: u64) -> Option<Vec<u8>> {
        let &lane = payload.first()?;
        if !lanes.is_time_sync(lane) || payload.len() < 21 {
            return None;
        }
        let (client_seq, seq_len) = read_seq(payload);
        let at = 1 + seq_len;
        if payload.get(at) != Some(&0) || payload.len() < at + 1 + 18 {
            return None;
        }
        let body = &payload[at + 1..];
        let received = now * 1000;
        let n = self.sync_seq & 0x3fff;
        self.sync_seq += 1;
        if self.sync_seq > 0x3fff {
            self.sync_seq = 0;
        }
        let server = lanes.time_sync_server(lane) as u8;
        let mut reply = Vec::with_capacity(46);
        if n < 64 {
            reply.extend_from_slice(&[server, n as u8, 0]);
        } else {
            reply.extend_from_slice(&[server, 0x40 | (n >> 8) as u8, (n & 0xff) as u8, 0]);
        }
        let mut out = [0u8; 42];
        out[0] = 1;
        out[1] = 1;
        out[2..4].copy_from_slice(&(client_seq as u16).to_le_bytes());
        out[10..18].copy_from_slice(&body[10..18]);
        let sent = now * 1000;
        out[18..26].copy_from_slice(&received.to_le_bytes());
        out[26..34].copy_from_slice(&sent.to_le_bytes());
        let client = u64::from_le_bytes(body[10..18].try_into().unwrap());
        // A BigInt over 2^64 throws in the JS: no reply.
        let echo = client.checked_add(sent - received)?;
        out[34..42].copy_from_slice(&echo.to_le_bytes());
        reply.extend_from_slice(&out);
        Some(reply)
    }

    /// The client's ping (`lane | seq | 00 | F1 14 10 | 12 timestamp bytes ...`),
    /// answered with `F1 9F 01 | the 12 bytes | 3 x u32 server ms | 20 zero bytes | 01 00`.
    fn pong(&mut self, lanes: &Lanes, payload: &[u8], now: u64) -> Option<Vec<u8>> {
        let at = 1 + read_seq(payload).1 + 1;
        let &lane = payload.first()?;
        if !lanes.is_data(lane) || payload.get(at - 1) != Some(&0) || payload.get(at) != Some(&0xf1) || payload.get(at + 1) != Some(&0x14) || payload.len() < at + 15 {
            return None;
        }
        let mut body = [0u8; 49];
        body[0] = 0xf1;
        body[1] = 0x9f;
        body[2] = 0x01;
        body[3..15].copy_from_slice(&payload[at + 3..at + 15]);
        let t = (now as u32).to_le_bytes();
        body[15..19].copy_from_slice(&t);
        body[19..23].copy_from_slice(&t);
        body[23..27].copy_from_slice(&t);
        body[47] = 0x01;
        Some(self.wrap(lanes, &body))
    }

    /// Bytes held for incomplete physics packets.
    pub fn buffered(&self) -> usize {
        self.pending.iter().map(|(_, e)| e.pieces.values().map(Vec::capacity).sum::<usize>()).sum()
    }
}
