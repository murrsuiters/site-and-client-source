//! The WebTransport-over-WebSocket bridge's frames (gameserver/rna.mjs,
//! client/web/wt-polyfill.js). One binary WebSocket message per frame, little
//! endian:
//!
//!   0x01 OPEN      u32 streamId
//!   0x02 DATA      u32 streamId, bytes
//!   0x03 FIN       u32 streamId
//!   0x04 RESET     u32 streamId, u32 code
//!   0x05 DATAGRAM  bytes
//!   0x06 CLOSE     u16 code, utf8 reason
//!   0x07 OPEN_ACK  u32 streamId (defined by both sides; neither sends it)
//!   0x08           host-only input (3 bytes: x, z, jump), page -> server
//!   0x09           host-only pose (3 f32 LE), server -> page
//!
//! Streams are unidirectional: the client opens 0, 4, 8, ...; the server
//! 3, 7, 11, ... (the polyfill numbers incoming streams itself).

pub const OPEN: u8 = 0x01;
pub const DATA: u8 = 0x02;
pub const FIN: u8 = 0x03;
pub const RESET: u8 = 0x04;
pub const DATAGRAM: u8 = 0x05;
pub const CLOSE: u8 = 0x06;
pub const OPEN_ACK: u8 = 0x07;
pub const LOCAL_INPUT: u8 = 0x08;
pub const LOCAL_POSE: u8 = 0x09;

fn with_id(kind: u8, id: u32, payload: &[u8]) -> Vec<u8> {
    let mut b = Vec::with_capacity(5 + payload.len());
    b.push(kind);
    b.extend_from_slice(&id.to_le_bytes());
    b.extend_from_slice(payload);
    b
}

pub fn open(id: u32) -> Vec<u8> {
    with_id(OPEN, id, &[])
}

pub fn data(id: u32, payload: &[u8]) -> Vec<u8> {
    with_id(DATA, id, payload)
}

pub fn fin(id: u32) -> Vec<u8> {
    with_id(FIN, id, &[])
}

pub fn open_ack(id: u32) -> Vec<u8> {
    with_id(OPEN_ACK, id, &[])
}

pub fn datagram(payload: &[u8]) -> Vec<u8> {
    let mut b = Vec::with_capacity(1 + payload.len());
    b.push(DATAGRAM);
    b.extend_from_slice(payload);
    b
}

/// `sendClose(code, reason)`: u16 LE code (`code & 0xffff`), then the reason in UTF-8.
pub fn close(code: u16, reason: &str) -> Vec<u8> {
    let mut b = Vec::with_capacity(3 + reason.len());
    b.push(CLOSE);
    b.extend_from_slice(&code.to_le_bytes());
    b.extend_from_slice(reason.as_bytes());
    b
}

/// The host-only pose frame local-motion.mjs sends the page (x, y, z as f32 LE).
pub fn local_pose(x: f64, y: f64, z: f64) -> Vec<u8> {
    let mut b = Vec::with_capacity(13);
    b.push(LOCAL_POSE);
    for v in [x, y, z] {
        b.extend_from_slice(&(v as f32).to_le_bytes());
    }
    b
}

/// A frame from the client, as rna.mjs `_onFrame` sorts them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Frame<'a> {
    Open(u32),
    Data(u32, &'a [u8]),
    Fin(u32),
    Reset(u32),
    /// Host-only input: x, z (int8 / 127) and jump (0 or 1).
    LocalInput([u8; 3]),
    Datagram(&'a [u8]),
    /// The client closes: code and reason (the reason as UTF-8, lossy).
    Close(u16, String),
    /// OPEN..RESET shorter than 5 bytes.
    Short(u8),
    Unknown(u8),
}

/// Sorts one binary message as rna.mjs does (None for an empty one).
pub fn parse(buf: &[u8]) -> Option<Frame<'_>> {
    let &kind = buf.first()?;
    if (OPEN..=RESET).contains(&kind) && buf.len() < 5 {
        return Some(Frame::Short(kind));
    }
    let id = || u32::from_le_bytes(buf[1..5].try_into().unwrap());
    Some(match kind {
        OPEN => Frame::Open(id()),
        DATA => Frame::Data(id(), &buf[5..]),
        FIN => Frame::Fin(id()),
        RESET => Frame::Reset(id()),
        LOCAL_INPUT if buf.len() == 4 && buf[3] <= 1 => Frame::LocalInput([buf[1], buf[2], buf[3]]),
        DATAGRAM => Frame::Datagram(&buf[1..]),
        CLOSE => {
            let code = if buf.len() >= 3 { u16::from_le_bytes([buf[1], buf[2]]) } else { 0 };
            let reason = if buf.len() > 3 { String::from_utf8_lossy(&buf[3..]).into_owned() } else { String::new() };
            Frame::Close(code, reason)
        }
        other => Frame::Unknown(other),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames() {
        assert_eq!(parse(&open(4)), Some(Frame::Open(4)));
        assert_eq!(parse(&data(7, b"ab")), Some(Frame::Data(7, b"ab")));
        assert_eq!(parse(&[2, 1, 0]), Some(Frame::Short(2)));
        assert_eq!(parse(&close(0, "bye")), Some(Frame::Close(0, "bye".into())));
        assert_eq!(parse(&[8, 1, 2, 1]), Some(Frame::LocalInput([1, 2, 1])));
        assert_eq!(parse(&[8, 1, 2, 3]), Some(Frame::Unknown(8)));
        assert_eq!(parse(&[]), None);
    }
}
