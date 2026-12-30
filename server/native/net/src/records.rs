//! Channels and records on RNA streams (gameserver/rna-game.mjs).
//!
//! A stream starts with a channel header, `06 01 <class> <4 bytes>`: the
//! game channel is `06 01 04 00 00 00 01`, control channels are
//! `06 01 <class> "ctrl"`. Then records, each `u32be (0x80000000 + length)`
//! and the packet.

/// Version 1 reliable stream for the game join channel.
pub const GAME_CHANNEL: [u8; 7] = [6, 1, 4, 0, 0, 0, 1];
/// The server's class-4 control channel header (used when RNA_CONTROL=0).
pub const CONTROL_CHANNEL: [u8; 7] = [6, 1, 4, 0x63, 0x74, 0x72, 0x6c];
pub const RECORD_PREFIX: u32 = 0x8000_0000;
/// The largest game record accepted (8 MB, as rna-game.mjs).
pub const RECORD_LIMIT: u32 = 8 * 1024 * 1024;
/// The server's control stream (class 4).
pub const CONTROL_STREAM: u32 = 3;
/// The server's game reply stream.
pub const REPLY_STREAM: u32 = 7;

/// `encodeRecord(packet)`: u32be (0x80000000 + length), then the packet.
pub fn encode_record(packet: &[u8]) -> Vec<u8> {
    let mut b = Vec::with_capacity(4 + packet.len());
    b.extend_from_slice(&(RECORD_PREFIX.wrapping_add(packet.len() as u32)).to_be_bytes());
    b.extend_from_slice(packet);
    b
}

/// Where the game channel's bytes stand on one stream.
enum Pending {
    /// Not the game channel (or its records went wrong): ignored from now on.
    Dropped,
    Bytes(Vec<u8>),
}

/// The game channel of a session (rna-game.mjs "streamData"): the first
/// stream that starts with GAME_CHANNEL is the game stream; its records are
/// the client's game packets.
#[derive(Default)]
pub struct GameChannel {
    streams: std::collections::HashMap<u32, Pending>,
    stream: Option<u32>,
}

/// What a chunk gave: packets, and whether the stream's records went wrong.
#[derive(Default, Debug)]
pub struct Chunk {
    pub packets: Vec<Vec<u8>>,
    /// An unsupported record header (length 0 or over RECORD_LIMIT, or no 0x80000000 bit).
    pub bad_header: bool,
}

impl GameChannel {
    /// The game stream's id, once known.
    pub fn stream(&self) -> Option<u32> {
        self.stream
    }

    pub fn on_data(&mut self, id: u32, chunk: &[u8]) -> Chunk {
        let mut result = Chunk::default();
        if matches!(self.streams.get(&id), Some(Pending::Dropped)) || self.stream.is_some_and(|s| s != id) {
            return result;
        }
        let mut pending = match self.streams.remove(&id) {
            Some(Pending::Bytes(mut b)) => {
                b.extend_from_slice(chunk);
                b
            }
            _ => chunk.to_vec(),
        };
        let mut at = 0;
        if self.stream.is_none() {
            if pending.len() < GAME_CHANNEL.len() {
                self.streams.insert(id, Pending::Bytes(pending));
                return result;
            }
            if pending[..GAME_CHANNEL.len()] != GAME_CHANNEL {
                self.streams.insert(id, Pending::Dropped);
                return result;
            }
            self.stream = Some(id);
            self.streams.clear();
            at = GAME_CHANNEL.len();
        }
        while pending.len() - at >= 4 {
            let size = (u32::from_be_bytes(pending[at..at + 4].try_into().unwrap()) as i64) - RECORD_PREFIX as i64;
            if size <= 0 || size > RECORD_LIMIT as i64 {
                result.bad_header = true;
                self.streams.insert(id, Pending::Dropped);
                return result;
            }
            let size = size as usize;
            if pending.len() - at < 4 + size {
                break;
            }
            result.packets.push(pending[at + 4..at + 4 + size].to_vec());
            at += 4 + size;
        }
        if at < pending.len() {
            pending.drain(..at);
            pending.shrink_to(pending.len().max(64));
            self.streams.insert(id, Pending::Bytes(pending));
        }
        result
    }

    /// The stream ended or was reset.
    pub fn end(&mut self, id: u32) {
        self.streams.remove(&id);
    }

    pub fn clear(&mut self) {
        self.streams.clear();
    }

    /// Bytes held for incomplete records.
    pub fn buffered(&self) -> usize {
        self.streams.values().map(|p| if let Pending::Bytes(b) = p { b.capacity() } else { 0 }).sum()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn game_records() {
        let mut ch = GameChannel::default();
        let mut bytes = GAME_CHANNEL.to_vec();
        bytes.extend(encode_record(&[0x90, 1, 2]));
        bytes.extend(encode_record(&[0x92]));
        let (a, b) = bytes.split_at(9);
        assert!(ch.on_data(4, a).packets.is_empty());
        let got = ch.on_data(4, b);
        assert_eq!(got.packets, vec![vec![0x90, 1, 2], vec![0x92]]);
        assert_eq!(ch.stream(), Some(4));
        // Another stream is ignored once the game stream is known.
        assert!(ch.on_data(8, &bytes).packets.is_empty());
        assert!(ch.on_data(4, &[0, 0, 0, 1]).bad_header);
    }
}
