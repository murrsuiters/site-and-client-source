// Roblox game-protocol payloads: the packets that travel inside RakNet frames
// (native) or RNA channels (web).
//
// Only the parts needed to get a client from "connected" to "has a DataModel"
// are implemented, and every encoder is written so the bytes can be inspected
// rather than guessed at:
//
//   0x90 ID_PROTOCOL_SYNC   schema version + join parameters (AES encrypted)
//   0x83 ID_DATA            container of subpackets, terminated by 0x00
//     0x0B ID_REPLIC_JOIN_DATA
//                           u32 count | u32 compressedLen | u32 rawLen | zstd(records)
//     0x02 ID_REPLIC_NEW_INSTANCE
//     0x03 ID_REPLIC_PROP
//
// The instance records themselves are schema driven (class ids, property ids,
// type encodings per engine build). `emptyJoinData()` is the honest starting
// point: a valid join with zero instances. Filling `instances` requires the
// schema table for the build being served.

import { zstdCompressSync, zstdDecompressSync } from "node:zlib";

export const SUBPACKET = {
  0x00: "END",
  0x01: "DELETE_INSTANCE",
  0x02: "NEW_INSTANCE",
  0x03: "PROP",
  0x04: "MARKER",
  0x05: "PING",
  0x06: "PING_BACK",
  0x07: "EVENT",
  0x08: "REQUEST_CHAR",
  0x09: "ROCKY",
  0x0a: "CFRAME_ACK",
  0x0b: "JOIN_DATA",
  0x0c: "UPDATE_CLIENT_QUOTA",
  0x0d: "STREAM_DATA",
  0x0e: "REGION_REMOVAL",
  0x0f: "INSTANCE_REMOVAL",
  0x10: "TAG",
  0x11: "STATS",
  0x12: "HASH",
  0x13: "ATOMIC",
  0x14: "STREAM_DATA_INFO"
};

export const PACKET = {
  0x00: "CONNECTED_PING",
  0x01: "UNCONNECTED_PING",
  0x03: "CONNECTED_PONG",
  0x05: "OPEN_CONNECTION_REQUEST_1",
  0x06: "OPEN_CONNECTION_REPLY_1",
  0x07: "OPEN_CONNECTION_REQUEST_2",
  0x08: "OPEN_CONNECTION_REPLY_2",
  0x09: "CONNECTION_REQUEST",
  0x10: "CONNECTION_REQUEST_ACCEPTED",
  0x13: "NEW_INCOMING_CONNECTION",
  0x15: "DISCONNECTION_NOTIFICATION",
  0x1b: "TIMESTAMP",
  0x1c: "UNCONNECTED_PONG",
  0x81: "SET_GLOBALS",
  0x82: "TEACH_DESCRIPTOR_DICTIONARIES",
  0x83: "DATA",
  0x84: "MARKER",
  0x85: "PHYSICS",
  0x86: "TOUCHES",
  0x87: "CHAT_ALL",
  0x8a: "SUBMIT_TICKET",
  0x8d: "CLUSTER",
  0x8f: "PREFERRED_SPAWN_NAME",
  0x90: "PROTOCOL_SYNC",
  0x91: "SCHEMA_SYNC",
  0x92: "PLACEID_VERIFICATION",
  0x93: "DICTIONARY_FORMAT",
  0x94: "HASH_MISMATCH",
  0x95: "SECURITYKEY_MISMATCH",
  0x96: "REQUEST_STATS",
  0x97: "NEW_SCHEMA"
};

export const packetName = (id) => PACKET[id] ?? `0x${id.toString(16).padStart(2, "0")}`;

// ---------------------------------------------------------------------------
// writer / reader

export class Writer {
  constructor() {
    this.parts = [];
  }

  u8(v) {
    this.parts.push(Buffer.from([v & 0xff]));
    return this;
  }

  u16be(v) {
    const b = Buffer.alloc(2);
    b.writeUInt16BE(v & 0xffff);
    this.parts.push(b);
    return this;
  }

  u24le(v) {
    const b = Buffer.alloc(3);
    b[0] = v & 0xff;
    b[1] = (v >>> 8) & 0xff;
    b[2] = (v >>> 16) & 0xff;
    this.parts.push(b);
    return this;
  }

  u32be(v) {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(v >>> 0);
    this.parts.push(b);
    return this;
  }

  u32le(v) {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(v >>> 0);
    this.parts.push(b);
    return this;
  }

  u64be(v) {
    const b = Buffer.alloc(8);
    b.writeBigUInt64BE(BigInt(v));
    this.parts.push(b);
    return this;
  }

  bytes(v) {
    this.parts.push(Buffer.isBuffer(v) ? v : Buffer.from(v));
    return this;
  }

  /** RakNet variable length string: 7-bit encoded length, then bytes. */
  varString(str) {
    const b = Buffer.from(String(str), "utf8");
    let n = b.length;
    const len = [];
    do {
      let byte = n & 0x7f;
      n >>>= 7;
      if (n) byte |= 0x80;
      len.push(byte);
    } while (n);
    this.parts.push(Buffer.from(len), b);
    return this;
  }

  get length() {
    return this.parts.reduce((n, p) => n + p.length, 0);
  }

  build() {
    return Buffer.concat(this.parts);
  }
}

export class Reader {
  constructor(buf) {
    this.buf = buf;
    this.offset = 0;
  }

  get remaining() {
    return this.buf.length - this.offset;
  }

  u8() {
    return this.buf[this.offset++];
  }

  u16be() {
    const v = this.buf.readUInt16BE(this.offset);
    this.offset += 2;
    return v;
  }

  u24le() {
    const b = this.buf;
    const v = b[this.offset] | (b[this.offset + 1] << 8) | (b[this.offset + 2] << 16);
    this.offset += 3;
    return v;
  }

  u32be() {
    const v = this.buf.readUInt32BE(this.offset);
    this.offset += 4;
    return v;
  }

  u32le() {
    const v = this.buf.readUInt32LE(this.offset);
    this.offset += 4;
    return v;
  }

  u64be() {
    const v = this.buf.readBigUInt64BE(this.offset);
    this.offset += 8;
    return v;
  }

  bytes(n) {
    const v = this.buf.subarray(this.offset, this.offset + n);
    this.offset += n;
    return v;
  }

  varString() {
    let len = 0;
    let shift = 0;
    for (;;) {
      const byte = this.u8();
      len |= (byte & 0x7f) << shift;
      if (!(byte & 0x80)) break;
      shift += 7;
    }
    return this.bytes(len).toString("utf8");
  }
}

// ---------------------------------------------------------------------------
// join data

/**
 * Build the body of an 0x0B ID_REPLIC_JOIN_DATA subpacket.
 * @param {Buffer[]} records already-encoded instance records
 */
export function buildJoinData(records = []) {
  if (!records.length) {
    return new Writer().u32be(0).build();
  }
  const raw = Buffer.concat(records);
  const compressed = zstdCompressSync(raw);
  return new Writer().u32be(records.length).u32be(compressed.length).u32be(raw.length).bytes(compressed).build();
}

/** Parse an 0x0B body back into raw records (for taps and round-trip tests). */
export function parseJoinData(body) {
  const r = new Reader(body);
  const count = r.u32be();
  if (count === 0) return { count: 0, records: [], raw: Buffer.alloc(0) };
  const compressedLen = r.u32be();
  const rawLen = r.u32be();
  const compressed = r.bytes(compressedLen);
  const raw = zstdDecompressSync(compressed);
  if (raw.length !== rawLen) throw new Error(`join data length mismatch ${raw.length} != ${rawLen}`);
  return { count, compressedLen, rawLen, raw, records: [] };
}

/**
 * Wrap subpackets in an 0x83 ID_DATA container.
 * @param {{id:number, payload:Buffer}[]} subpackets
 */
export function buildData(subpackets) {
  const w = new Writer();
  for (const sp of subpackets) {
    w.u8(sp.id).bytes(sp.payload);
  }
  w.u8(0x00);
  return w.build();
}

/** Walk an 0x83 body and return the subpacket ids it contains. */
export function scanData(body) {
  const ids = [];
  let o = 0;
  while (o < body.length) {
    const id = body[o++];
    if (id === 0) break;
    ids.push({ id, name: SUBPACKET[id] ?? `0x${id.toString(16)}`, at: o - 1 });
    if (id === 0x0b) {
      const count = body.readUInt32BE(o);
      if (count === 0) {
        o += 4;
        continue;
      }
      const compressedLen = body.readUInt32BE(o + 4);
      o += 12 + compressedLen;
      continue;
    }
    // Unknown subpacket: we cannot know its length, so stop walking.
    if (id !== 0x05 && id !== 0x06) break;
    o += 8;
  }
  return ids;
}

// ---------------------------------------------------------------------------
// 0x90 protocol sync

/**
 * Build an 0x90 payload.
 *
 * Layout (before the optional AES layer):
 *   u8  marker
 *   u32 schemaVersion
 *   u8  flags
 *   u16 requestedFlagCount, then varstrings
 *   varstring joinData
 *   u32 x5 version id (with conditional padding words)
 *
 * Roblox encrypts this packet with a build-specific AES key. Pass `aesKey`
 * (16/32 bytes) once you have extracted it from the engine; without it the
 * payload is emitted in the clear, which is what a permissive local server
 * wants for debugging.
 */
export function buildProtocolSync({
  schemaVersion = 0,
  marker = 0,
  flags = 0,
  requestedFlags = [],
  joinData = "",
  versionId = [0, 0, 0, 0, 0]
} = {}) {
  const w = new Writer();
  w.u8(marker);
  w.u32be(schemaVersion);
  w.u8(flags);
  w.u16be(requestedFlags.length);
  for (const f of requestedFlags) w.varString(f);
  w.varString(joinData);

  const pad = (bit) => (versionId[0] & bit) === 0;
  w.u32be(versionId[0]);
  if (pad(0xc)) w.u32be(versionId[0]);
  w.u32be(versionId[1]);
  if (pad(0x50)) w.u32be(versionId[0]);
  w.u32be(versionId[2]);
  if (pad(0xa0)) w.u32be(versionId[0]);
  w.u32be(versionId[3]);
  if (pad(0x900)) w.u32be(versionId[0]);
  w.u32be(versionId[4]);

  return w.build();
}

/** Parse an 0x90 payload (cleartext form). */
export function parseProtocolSync(payload) {
  const r = new Reader(payload);
  const marker = r.u8();
  const schemaVersion = r.u32be();
  const flags = r.u8();
  const flagCount = r.u16be();
  const requestedFlags = [];
  for (let i = 0; i < flagCount; i++) requestedFlags.push(r.varString());
  const joinData = r.varString();
  const versionId = [r.u32be(), r.u32be(), r.u32be(), r.u32be(), r.u32be()];
  return { marker, schemaVersion, flags, requestedFlags, joinData, versionId };
}

/**
 * The join parameters the client sends in 0x90. Newer clients send JSON; older
 * ones send a query string. Both are produced here so the shape can be checked
 * against a live capture.
 */
export function buildJoinDataString({
  userId = 1,
  userName = "local",
  placeId = 1818,
  gameId = 0,
  format = "json",
  extra = {}
} = {}) {
  const fields = {
    CharacterAppearance: "",
    GameChatType: "AllUsers",
    FollowUserId: 0,
    OsPlatform: "Windows",
    AccountAge: 0,
    SuperSafeChat: false,
    VrDevice: "",
    MembershipType: "None",
    Locale2IdRef: "",
    RawJoinData: "",
    Locale2Id: "en_us",
    UserName: userName,
    IsTeleportedIn: false,
    LocaleId: "en_us",
    CharacterAppearanceId: 0,
    UserId: userId,
    ...extra
  };
  if (format === "json") return JSON.stringify(fields);
  const params = new URLSearchParams({
    placeId: String(placeId),
    gameId: String(gameId),
    userId: String(userId),
    userName,
    ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, String(v)]))
  });
  return params.toString();
}
