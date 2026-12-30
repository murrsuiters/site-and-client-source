//! Roblox game-protocol payloads (gameserver/protocol.mjs): the packets
//! that travel in RNA channel records (web client) or RakNet frames
//! (native clients, not ported: see the crate docs).
//!
//!   0x90 ID_PROTOCOL_SYNC   schema version + join parameters
//!   0x83 ID_DATA            container of subpackets, terminated by 0x00
//!     0x0B ID_REPLIC_JOIN_DATA  u32 count | u32 compressedLen | u32 rawLen | zstd(records)
//!
//! `Reader` keeps the JavaScript reader's behaviour exactly, including past
//! the end of its buffer (where `u8` gives `undefined` and the multi-byte
//! reads throw), so packets decode the same as in Node.js, garbage included.

use crate::js;

/// Subpacket names inside an 0x83 ID_DATA (protocol.mjs SUBPACKET).
pub fn subpacket_name(id: u8) -> Option<&'static str> {
    Some(match id {
        0x00 => "END",
        0x01 => "DELETE_INSTANCE",
        0x02 => "NEW_INSTANCE",
        0x03 => "PROP",
        0x04 => "MARKER",
        0x05 => "PING",
        0x06 => "PING_BACK",
        0x07 => "EVENT",
        0x08 => "REQUEST_CHAR",
        0x09 => "ROCKY",
        0x0a => "CFRAME_ACK",
        0x0b => "JOIN_DATA",
        0x0c => "UPDATE_CLIENT_QUOTA",
        0x0d => "STREAM_DATA",
        0x0e => "REGION_REMOVAL",
        0x0f => "INSTANCE_REMOVAL",
        0x10 => "TAG",
        0x11 => "STATS",
        0x12 => "HASH",
        0x13 => "ATOMIC",
        0x14 => "STREAM_DATA_INFO",
        _ => return None,
    })
}

/// Packet names (protocol.mjs PACKET).
pub fn packet_name_of(id: u8) -> Option<&'static str> {
    Some(match id {
        0x00 => "CONNECTED_PING",
        0x01 => "UNCONNECTED_PING",
        0x03 => "CONNECTED_PONG",
        0x05 => "OPEN_CONNECTION_REQUEST_1",
        0x06 => "OPEN_CONNECTION_REPLY_1",
        0x07 => "OPEN_CONNECTION_REQUEST_2",
        0x08 => "OPEN_CONNECTION_REPLY_2",
        0x09 => "CONNECTION_REQUEST",
        0x10 => "CONNECTION_REQUEST_ACCEPTED",
        0x13 => "NEW_INCOMING_CONNECTION",
        0x15 => "DISCONNECTION_NOTIFICATION",
        0x1b => "TIMESTAMP",
        0x1c => "UNCONNECTED_PONG",
        0x81 => "SET_GLOBALS",
        0x82 => "TEACH_DESCRIPTOR_DICTIONARIES",
        0x83 => "DATA",
        0x84 => "MARKER",
        0x85 => "PHYSICS",
        0x86 => "TOUCHES",
        0x87 => "CHAT_ALL",
        0x8a => "SUBMIT_TICKET",
        0x8d => "CLUSTER",
        0x8f => "PREFERRED_SPAWN_NAME",
        0x90 => "PROTOCOL_SYNC",
        0x91 => "SCHEMA_SYNC",
        0x92 => "PLACEID_VERIFICATION",
        0x93 => "DICTIONARY_FORMAT",
        0x94 => "HASH_MISMATCH",
        0x95 => "SECURITYKEY_MISMATCH",
        0x96 => "REQUEST_STATS",
        0x97 => "NEW_SCHEMA",
        _ => return None,
    })
}

/// `packetName(id)`: the name, or 0x.. for an unknown id.
pub fn packet_name(id: u8) -> String {
    packet_name_of(id).map(String::from).unwrap_or_else(|| format!("0x{id:02x}"))
}

/// A read past the end of the buffer (Node's ERR_OUT_OF_RANGE), or bad data.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Error {
    OutOfRange,
    /// zstd data that doesn't decompress.
    Zstd(String),
    /// Join data whose decompressed size isn't the stated one.
    Length { got: usize, stated: u32 },
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::OutOfRange => write!(f, "read past the end of the buffer"),
            Error::Zstd(e) => write!(f, "zstd: {e}"),
            Error::Length { got, stated } => write!(f, "join data length mismatch {got} != {stated}"),
        }
    }
}
impl std::error::Error for Error {}

// ---------------------------------------------------------------------------
// writer / reader

/// protocol.mjs Writer: appends to one buffer.
#[derive(Default, Debug, Clone)]
pub struct Writer {
    buf: Vec<u8>,
}

impl Writer {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn with_capacity(n: usize) -> Self {
        Self { buf: Vec::with_capacity(n) }
    }
    pub fn u8(&mut self, v: u8) -> &mut Self {
        self.buf.push(v);
        self
    }
    pub fn u16be(&mut self, v: u16) -> &mut Self {
        self.buf.extend_from_slice(&v.to_be_bytes());
        self
    }
    /// The low 24 bits, little endian.
    pub fn u24le(&mut self, v: u32) -> &mut Self {
        self.buf.extend_from_slice(&v.to_le_bytes()[..3]);
        self
    }
    pub fn u32be(&mut self, v: u32) -> &mut Self {
        self.buf.extend_from_slice(&v.to_be_bytes());
        self
    }
    pub fn u32le(&mut self, v: u32) -> &mut Self {
        self.buf.extend_from_slice(&v.to_le_bytes());
        self
    }
    pub fn u64be(&mut self, v: u64) -> &mut Self {
        self.buf.extend_from_slice(&v.to_be_bytes());
        self
    }
    pub fn bytes(&mut self, v: &[u8]) -> &mut Self {
        self.buf.extend_from_slice(v);
        self
    }
    /// RakNet variable length string: 7-bit encoded length, then the UTF-8 bytes.
    pub fn var_string(&mut self, s: &str) -> &mut Self {
        let mut n = s.len() as u32;
        loop {
            let mut byte = (n & 0x7f) as u8;
            n >>= 7;
            if n != 0 {
                byte |= 0x80;
            }
            self.buf.push(byte);
            if n == 0 {
                break;
            }
        }
        self.buf.extend_from_slice(s.as_bytes());
        self
    }
    pub fn len(&self) -> usize {
        self.buf.len()
    }
    pub fn is_empty(&self) -> bool {
        self.buf.is_empty()
    }
    pub fn build(self) -> Vec<u8> {
        self.buf
    }
    pub fn as_slice(&self) -> &[u8] {
        &self.buf
    }
}

/// protocol.mjs Reader, with its exact behaviour at and past the end: the
/// offset is a JavaScript number that keeps moving (it can even go
/// negative after a varString with a length over 2^31), `u8` and `u24le`
/// read missing bytes as `undefined` (0 in arithmetic), the others fail.
#[derive(Debug, Clone)]
pub struct Reader<'a> {
    buf: &'a [u8],
    offset: i64,
}

impl<'a> Reader<'a> {
    pub fn new(buf: &'a [u8]) -> Self {
        Self { buf, offset: 0 }
    }
    pub fn offset(&self) -> i64 {
        self.offset
    }
    /// `remaining`: buffer length minus offset (negative past the end).
    pub fn remaining(&self) -> i64 {
        self.buf.len() as i64 - self.offset
    }
    fn at(&self, i: i64) -> Option<u8> {
        if i < 0 {
            None
        } else {
            self.buf.get(i as usize).copied()
        }
    }
    fn range(&self, n: i64) -> Result<usize, Error> {
        if self.offset < 0 || self.offset + n > self.buf.len() as i64 {
            Err(Error::OutOfRange)
        } else {
            Ok(self.offset as usize)
        }
    }
    /// A byte, or None (JS `undefined`) past the end; the offset moves either way.
    pub fn u8(&mut self) -> Option<u8> {
        let v = self.at(self.offset);
        self.offset += 1;
        v
    }
    pub fn u16be(&mut self) -> Result<u16, Error> {
        let o = self.range(2)?;
        self.offset += 2;
        Ok(u16::from_be_bytes([self.buf[o], self.buf[o + 1]]))
    }
    /// Missing bytes count as 0 (JS `undefined << n` is 0).
    pub fn u24le(&mut self) -> u32 {
        let b = |i: i64| self.at(self.offset + i).unwrap_or(0) as u32;
        let v = b(0) | (b(1) << 8) | (b(2) << 16);
        self.offset += 3;
        v
    }
    pub fn u32be(&mut self) -> Result<u32, Error> {
        let o = self.range(4)?;
        self.offset += 4;
        Ok(u32::from_be_bytes(self.buf[o..o + 4].try_into().unwrap()))
    }
    pub fn u32le(&mut self) -> Result<u32, Error> {
        let o = self.range(4)?;
        self.offset += 4;
        Ok(u32::from_le_bytes(self.buf[o..o + 4].try_into().unwrap()))
    }
    pub fn u64be(&mut self) -> Result<u64, Error> {
        let o = self.range(8)?;
        self.offset += 8;
        Ok(u64::from_be_bytes(self.buf[o..o + 8].try_into().unwrap()))
    }
    /// `buf.subarray(offset, offset + n)` (clamped; negative positions count from the end), then offset += n.
    pub fn bytes(&mut self, n: i64) -> &'a [u8] {
        let len = self.buf.len() as i64;
        let rel = |p: i64| if p < 0 { (len + p).max(0) } else { p.min(len) };
        let (start, end) = (rel(self.offset), rel(self.offset + n));
        self.offset += n;
        if end > start {
            &self.buf[start as usize..end as usize]
        } else {
            &[]
        }
    }
    /// The 7-bit length (as JS computes it: `len |= (byte & 0x7f) << shift`
    /// in 32-bit integers, shifts modulo 32), then that many bytes as UTF-8
    /// (invalid sequences as U+FFFD).
    pub fn var_string(&mut self) -> String {
        let mut len: i32 = 0;
        let mut shift: u32 = 0;
        loop {
            let byte = self.u8().unwrap_or(0) as i32;
            len |= (byte & 0x7f).wrapping_shl(shift & 31);
            if byte & 0x80 == 0 {
                break;
            }
            shift += 7;
        }
        String::from_utf8_lossy(self.bytes(len as i64)).into_owned()
    }
}

// ---------------------------------------------------------------------------
// join data

/// The body of an 0x0B ID_REPLIC_JOIN_DATA with no instances (`buildJoinData()`).
pub fn build_join_data_empty() -> Vec<u8> {
    vec![0, 0, 0, 0]
}

/// The body of an 0x0B ID_REPLIC_JOIN_DATA from records that are already
/// zstd-compressed: count | compressed length | raw length | compressed.
/// (`buildJoinData` compresses with libzstd; any valid zstd frame is
/// accepted by the client, see `compress`.)
pub fn build_join_data_compressed(count: u32, raw_len: u32, compressed: &[u8]) -> Vec<u8> {
    if count == 0 {
        return build_join_data_empty();
    }
    let mut w = Writer::with_capacity(12 + compressed.len());
    w.u32be(count).u32be(compressed.len() as u32).u32be(raw_len).bytes(compressed);
    w.build()
}

/// `buildJoinData(records)`: records concatenated and zstd-compressed (pure
/// Rust zstd: its frame isn't byte-identical to libzstd's, its content is).
pub fn build_join_data(records: &[&[u8]]) -> Vec<u8> {
    if records.is_empty() {
        return build_join_data_empty();
    }
    let raw: Vec<u8> = records.concat();
    let compressed = compress(&raw);
    build_join_data_compressed(records.len() as u32, raw.len() as u32, &compressed)
}

/// zstd compression (ruzstd, pure Rust).
pub fn compress(raw: &[u8]) -> Vec<u8> {
    ruzstd::encoding::compress_to_vec(raw, ruzstd::encoding::CompressionLevel::Fastest)
}

/// zstd decompression (ruzstd, pure Rust): every frame in `data`.
pub fn decompress(data: &[u8]) -> Result<Vec<u8>, Error> {
    use std::io::Read;
    let mut out = Vec::new();
    let mut decoder = ruzstd::decoding::StreamingDecoder::new(data).map_err(|e| Error::Zstd(e.to_string()))?;
    decoder.read_to_end(&mut out).map_err(|e| Error::Zstd(e.to_string()))?;
    Ok(out)
}

/// A parsed 0x0B body (`parseJoinData`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JoinData {
    pub count: u32,
    pub compressed_len: u32,
    pub raw_len: u32,
    pub raw: Vec<u8>,
}

/// `parseJoinData(body)`: the header, and the records decompressed (their length checked).
pub fn parse_join_data(body: &[u8]) -> Result<JoinData, Error> {
    let mut r = Reader::new(body);
    let count = r.u32be()?;
    if count == 0 {
        return Ok(JoinData { count: 0, compressed_len: 0, raw_len: 0, raw: Vec::new() });
    }
    let compressed_len = r.u32be()?;
    let raw_len = r.u32be()?;
    let compressed = r.bytes(compressed_len as i64);
    let raw = decompress(compressed)?;
    if raw.len() != raw_len as usize {
        return Err(Error::Length { got: raw.len(), stated: raw_len });
    }
    Ok(JoinData { count, compressed_len, raw_len, raw })
}

/// `buildData(subpackets)`: an 0x83 ID_DATA body, each subpacket's id and payload, then 0x00.
pub fn build_data(subpackets: &[(u8, &[u8])]) -> Vec<u8> {
    let mut w = Writer::with_capacity(1 + subpackets.iter().map(|(_, p)| 1 + p.len()).sum::<usize>());
    for (id, payload) in subpackets {
        w.u8(*id).bytes(payload);
    }
    w.u8(0);
    w.build()
}

/// One subpacket `scanData` found: its id and where it starts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Subpacket {
    pub id: u8,
    pub at: usize,
}

impl Subpacket {
    /// SUBPACKET name, or 0x.. (without padding, as scanData writes it).
    pub fn name(&self) -> String {
        subpacket_name(self.id).map(String::from).unwrap_or_else(|| format!("0x{:x}", self.id))
    }
}

/// `scanData(body)`: the subpacket ids of an 0x83 body, as far as their
/// lengths are known (join data, ping and ping back); fails where the JS
/// would read past the end.
pub fn scan_data(body: &[u8]) -> Result<Vec<Subpacket>, Error> {
    let mut ids = Vec::new();
    let mut o: usize = 0;
    let read = |at: usize| -> Result<u32, Error> {
        body.get(at..at.checked_add(4).ok_or(Error::OutOfRange)?)
            .map(|b| u32::from_be_bytes(b.try_into().unwrap()))
            .ok_or(Error::OutOfRange)
    };
    while o < body.len() {
        let id = body[o];
        o += 1;
        if id == 0 {
            break;
        }
        ids.push(Subpacket { id, at: o - 1 });
        if id == 0x0b {
            let count = read(o)?;
            if count == 0 {
                o += 4;
                continue;
            }
            let compressed_len = read(o + 4)?;
            o += 12 + compressed_len as usize;
            continue;
        }
        if id != 0x05 && id != 0x06 {
            break;
        }
        o += 8;
    }
    Ok(ids)
}

// ---------------------------------------------------------------------------
// 0x90 protocol sync

/// The fields of an 0x90 payload (cleartext form, as protocol.mjs guesses it
/// for RakNet clients; the web client's own 0x90 doesn't parse this way).
#[derive(Debug, Clone, PartialEq, Default)]
pub struct ProtocolSync {
    /// None: JS `undefined` (read past the end).
    pub marker: Option<u8>,
    pub schema_version: u32,
    pub flags: Option<u8>,
    pub requested_flags: Vec<String>,
    pub join_data: String,
    pub version_id: [u32; 5],
}

/// `buildProtocolSync(...)`.
pub fn build_protocol_sync(sync: &ProtocolSync) -> Vec<u8> {
    let mut w = Writer::new();
    w.u8(sync.marker.unwrap_or(0));
    w.u32be(sync.schema_version);
    w.u8(sync.flags.unwrap_or(0));
    w.u16be(sync.requested_flags.len() as u16);
    for f in &sync.requested_flags {
        w.var_string(f);
    }
    w.var_string(&sync.join_data);
    let v = sync.version_id;
    let pad = |bit: u32| v[0] & bit == 0;
    w.u32be(v[0]);
    if pad(0xc) {
        w.u32be(v[0]);
    }
    w.u32be(v[1]);
    if pad(0x50) {
        w.u32be(v[0]);
    }
    w.u32be(v[2]);
    if pad(0xa0) {
        w.u32be(v[0]);
    }
    w.u32be(v[3]);
    if pad(0x900) {
        w.u32be(v[0]);
    }
    w.u32be(v[4]);
    w.build()
}

/// `parseProtocolSync(payload)` (cleartext form). Note it reads the five
/// version words straight, without the padding words the builder adds.
pub fn parse_protocol_sync(payload: &[u8]) -> Result<ProtocolSync, Error> {
    let mut r = Reader::new(payload);
    let marker = r.u8();
    let schema_version = r.u32be()?;
    let flags = r.u8();
    let count = r.u16be()?;
    let mut requested_flags = Vec::with_capacity((count as usize).min(64));
    for _ in 0..count {
        requested_flags.push(r.var_string());
    }
    let join_data = r.var_string();
    let version_id = [r.u32be()?, r.u32be()?, r.u32be()?, r.u32be()?, r.u32be()?];
    Ok(ProtocolSync { marker, schema_version, flags, requested_flags, join_data, version_id })
}

/// The `byte & 0x7f` arithmetic of SUBMIT_TICKET's UserId (rna-game.mjs):
/// a zigzag varint summed in floating point, as JS does.
pub(crate) fn zigzag_user_id(packet: &[u8], mut at: usize) -> (f64, usize) {
    let mut zigzag = 0.0f64;
    let mut shift = 0i32;
    loop {
        let byte = packet.get(at).copied().unwrap_or(0) as i32;
        at += 1;
        zigzag += ((byte & 0x7f) as f64) * js::pow2(shift);
        shift += 7;
        if !(byte & 0x80 != 0 && at < packet.len()) {
            break;
        }
    }
    let m = zigzag % 2.0;
    let id = if m != 0.0 && !m.is_nan() { -(zigzag + 1.0) / 2.0 } else { zigzag / 2.0 };
    (id, at)
}

/// A SUBMIT_TICKET (0x8a) packet's UserId and ticket, as rna-game.mjs reads
/// them: `8a | UserId (zigzag varint) | ticket length (< 0x80) | ticket
/// (latin1)`. None when the length byte is missing, 0, >= 0x80 or longer than the packet.
pub fn parse_submit_ticket(packet: &[u8]) -> Option<(f64, String)> {
    let (user_id, at) = zigzag_user_id(packet, 1);
    let length = *packet.get(at)? as usize;
    if length == 0 || length >= 0x80 || packet.len() < at + 1 + length {
        return None;
    }
    let ticket: String = packet[at + 1..at + 1 + length].iter().map(|&b| b as char).collect();
    Some((user_id, ticket))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_join() {
        assert_eq!(build_data(&[(0x0b, &build_join_data_empty())]), [0x0b, 0, 0, 0, 0, 0]);
        let body = build_join_data(&[b"abc", b"defg"]);
        let parsed = parse_join_data(&body).unwrap();
        assert_eq!((parsed.count, parsed.raw_len, parsed.raw.as_slice()), (2, 7, &b"abcdefg"[..]));
    }

    #[test]
    fn reader_past_end() {
        let mut r = Reader::new(&[0x85]);
        // Length 5 (0x85, then a missing byte read as 0), so the offset moves to 2 + 5.
        assert_eq!(r.var_string(), "");
        assert_eq!(r.offset(), 7);
        assert_eq!(r.u8(), None);
        assert_eq!(r.u32be(), Err(Error::OutOfRange));
    }

    #[test]
    fn ticket() {
        let mut p = vec![0x8a, 0x04, 3];
        p.extend_from_slice(b"abc");
        assert_eq!(parse_submit_ticket(&p), Some((2.0, "abc".into())));
        assert_eq!(parse_submit_ticket(&[0x8a, 0x01, 0]), None);
    }
}
