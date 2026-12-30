//! Server -> client physics (gameserver/physics-sender.mjs): A1 items on
//! the server's physics lane, as the stock server sends them.
//!
//! Datagram: `lane | seq varint (1 byte < 64, else 0x40|hi, lo) | 00 | item`.
//! Not fragmented: one assembly per datagram (a few dozen bytes each).

use crate::control::Lanes;
use crate::js;
use crate::physics::{encode_a1_item, Assembly, OutOfRange, A1_CLOCK_UNKNOWN};

/// One part to send: its client id, class id (the server's schema; None:
/// unknown class, skipped) and where it is (world space).
#[derive(Debug, Clone, PartialEq)]
pub struct PhysicsRecord {
    pub id: u32,
    pub class_id: Option<u16>,
    pub assembly: Assembly,
}

/// One per session.
#[derive(Debug, Clone)]
pub struct PhysicsSender {
    seq: u32,
    step: f64,
    start: u64,
}

impl PhysicsSender {
    /// `start`: the session clock (ms) now.
    pub fn new(start: u64) -> Self {
        Self { seq: 0, step: 0.0, start }
    }

    fn header(&mut self) -> Vec<u8> {
        self.seq = (self.seq + 1) & 0x3fff;
        if self.seq < 64 {
            vec![self.seq as u8]
        } else {
            vec![0x40 | (self.seq >> 8) as u8, (self.seq & 0xff) as u8]
        }
    }

    /// `send(records)` at time `now` (ms): the datagram payloads to send (in
    /// order; nothing without a physics lane or when the session is closed).
    /// An Err is where the JS throws (a position it can't encode): the
    /// datagrams before it are in `sent`.
    pub fn send(&mut self, lanes: &Lanes, closed: bool, now: u64, records: &[PhysicsRecord], sent: &mut Vec<Vec<u8>>) -> Result<usize, OutOfRange> {
        let Some(lane) = lanes.physics_server() else { return Ok(0) };
        if closed {
            return Ok(0);
        }
        // Simulation time (about 16 per 66 ms, as in stock traffic), from the clock.
        self.step = js::max(self.step + 1.0, js::round((now as f64 - self.start as f64) * 16.0 / 66.0));
        let mut count = 0;
        for record in records {
            let Some(class_id) = record.class_id else { continue };
            let item = encode_a1_item(js::to_uint32(self.step), record.id, class_id, &record.assembly, A1_CLOCK_UNKNOWN)?;
            let mut datagram = vec![lane as u8];
            datagram.extend(self.header());
            datagram.push(0);
            datagram.extend(item);
            sent.push(datagram);
            count += 1;
        }
        Ok(count)
    }
}
