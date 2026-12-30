import { readFileSync } from "node:fs";
// Server side of the unreliable (datagram) channel, as seen in a stock
// session (logs/stock-capture/):
//   client 0x02 | u16 seq | 0xF1 items...   server 0x05 | u16 seq | 0xF1 items...
// Each side sends a 0x14 ping about once a second and answers the other's
// with a 0x9F pong that echoes its 12 timestamp bytes. The stock client starts
// its physics datagrams (0x04, item 0xA1) only in a session where this runs.
//   pong: 05 seq | F1 9F 01 | echo[12] | 3 x u32 server ms | 20 zero bytes | 01 00
//   ping: 05 seq | F1 14 10 | u32 t | u32 0 | u32 t | 8 zero bytes | 01 | 4 zero bytes | 00
// Also answers the client's 0x0A time sync with 0x03. DATAGRAM_PING=0 turns both off.
export const DATAGRAM_PING = process.env.DATAGRAM_PING !== "0";

export function attachDatagramPing(session, { intervalMs = 1000 } = {}) {
  if (!DATAGRAM_PING) return;
  const start = Date.now();
  let seq = 1;
  const now = () => (Date.now() - start) >>> 0;
  // Datagram lanes come from the control-stream records (rna-control.mjs):
  // the first byte of a datagram is a lane id. Lane kind 3 carries 0xF1 items
  // (pings), the class-0 lane is time sync, and the other class-4 lanes carry
  // physics. Before the table exists, fall back to the stock ids.
  const lanes = {
    table: () => session.rnaChannels,
    isTimeSync: (id) => (session.rnaChannels?.client.get(id)?.cls === 0) || (!session.rnaChannels?.client.size && id === 0x0a),
    timeSyncServer: (id) => session.rnaChannels?.server.get(session.rnaChannels.client.get(id)?.kind) ?? 0x03,
    isData: (id) => { const lane = session.rnaChannels?.client.get(id); return lane ? lane.cls === 4 && lane.kind === 3 : id === 0x02; },
    dataServer: () => session.rnaChannels?.server.get(3) ?? 0x05,
    isPhysics: (id) => { const lane = session.rnaChannels?.client.get(id); return Boolean(lane && lane.cls === 4 && lane.kind !== 3); }
  };
  // Physics datagrams are handed on as "physicsDatagram", reassembled first
  // when fragmented. Header: lane | seq (1 or 2 bytes) | length | [offset] | data.
  //   length 00                 -> not fragmented, data follows (offset absent)
  //   length 0x40|hi, lo        -> fragment of a packet of (hi << 8 | lo) bytes;
  //   offset 00 (first piece) or 0x40|hi, lo, then this piece's data.
  // Verified: 1200-byte first pieces carry 1195 data bytes, the next piece's
  // offset is 1195, and the pieces add up to the stated total.
  const pending = new Map(); // "lane:seq" -> { total, pieces: Map(offset -> data), at }
  // The sequence number is a varint: 1 byte up to 63, then 2 bytes big-endian
  // with a 0x40 flag (40 40 = 64, 41 00 = 256), like the length field.
  // Packets are handed on normalized to lane | seq low | 00 | item, so the
  // item always starts at byte 3.
  session.on("datagram", (payload) => {
    if (!lanes.isPhysics(payload[0]) || payload.length < 4) return;
    const seqLength = payload[1] & 0xc0 ? 2 : 1;
    const seq = seqLength === 2 ? ((payload[1] & 0x3f) << 8) | payload[2] : payload[1];
    const at = 1 + seqLength; // the length field
    const normalized = (item) => Buffer.concat([Buffer.of(payload[0], seq & 0xff, 0), item]);
    if (payload[at] === 0x00) { session.emit("physicsDatagram", normalized(payload.subarray(at + 1))); return; }
    if ((payload[at] & 0xc0) !== 0x40) return;
    const total = ((payload[at] & 0x3f) << 8) | payload[at + 1];
    let offset, data;
    if ((payload[at + 2] & 0xc0) === 0x40) { offset = ((payload[at + 2] & 0x3f) << 8) | payload[at + 3]; data = payload.subarray(at + 4); }
    else { offset = payload[at + 2]; data = payload.subarray(at + 3); }
    const key = `${payload[0]}:${seq}`;
    let entry = pending.get(key);
    if (!entry) { entry = { total, pieces: new Map(), at: Date.now() }; pending.set(key, entry); }
    entry.pieces.set(offset, Buffer.from(data));
    const have = [...entry.pieces.values()].reduce((sum, piece) => sum + piece.length, 0);
    if (have >= entry.total) {
      pending.delete(key);
      const whole = Buffer.concat([...entry.pieces.entries()].sort((a, b) => a[0] - b[0]).map(([, piece]) => piece));
      session.emit("physicsDatagram", normalized(whole));
    }
    // Drop packets that never completed (lost pieces).
    if (pending.size > 32) for (const [k, e] of pending) if (Date.now() - e.at > 2000) pending.delete(k);
  });
  // lane | seq varint | 00 (not fragmented) | body. The seq is a varint like
  // on the physics lanes (1 byte up to 63, then 0x40|hi, lo): a plain u16
  // looks the same up to 63, but at 64 ("40 00") the client read a fragment
  // header and dropped the connection about a minute into every session.
  const send = (body) => {
    const n = seq++ & 0x3fff;
    if (seq > 0x3fff) seq = 0;
    const head = n < 64 ? Buffer.of(lanes.dataServer(), n, 0) : Buffer.of(lanes.dataServer(), 0x40 | (n >> 8), n & 0xff, 0);
    session.sendDatagram(Buffer.concat([head, body]));
  };
  // Time sync: client 0x0A (45 B) every ~5 s, answered with 0x03 (45 B), as in
  // the stock capture: 03 | u16 server seq | 01 01 | u16 client seq | 6 zero
  // bytes | u64 client time (echo) | u64 server receive us | u64 server send us |
  // u64 (stock: the client time plus a small offset; here the echo plus the
  // server's handling time). Server times are microseconds since session start.
  // Both are datagrams like the others: lane | seq varint | 00 | body. The
  // stock capture had fewer than 64 of them, where the varint and its 00 look
  // like a u16; this server wrote the seq as a u16 and copied the client's
  // fields from fixed offsets, so from the 64th time sync on ("40 00" then
  // "01 01") the client read a fragment header, logged "Unreliable fragment
  // extends past claimed datagram size" / "Received illegal datagram
  // fragment" and dropped every reply (about every 5 s from 5.5 minutes into
  // a session), and the client time it echoed came from the wrong bytes once
  // the client's own seq passed 63. TIME_SYNC_FIRST_SEQ: start the count
  // there (tests).
  let syncSeq = Number(process.env.TIME_SYNC_FIRST_SEQ || 1);
  session.on("datagram", (payload) => {
    if (!lanes.isTimeSync(payload[0]) || payload.length < 21) return;
    const clientSeqLength = payload[1] & 0xc0 ? 2 : 1;
    const at = 1 + clientSeqLength; // the client's length byte (00), then its body
    const clientSeq = clientSeqLength === 2 ? ((payload[1] & 0x3f) << 8) | payload[2] : payload[1];
    if (payload[at] !== 0 || payload.length < at + 1 + 18) return;
    const body = payload.subarray(at + 1); // 01 01 | ... | u64 client time at 10
    const received = BigInt(Date.now() - start) * 1000n;
    const n = syncSeq++ & 0x3fff;
    if (syncSeq > 0x3fff) syncSeq = 0;
    const head = n < 64 ? Buffer.of(lanes.timeSyncServer(payload[0]), n, 0) : Buffer.of(lanes.timeSyncServer(payload[0]), 0x40 | (n >> 8), n & 0xff, 0);
    // The body as before (42 bytes): 01 01 | u16 client seq | 6 zero bytes |
    // u64 client time | u64 received | u64 sent | u64 client time + handling.
    const reply = Buffer.alloc(42);
    reply[0] = 1; reply[1] = 1;
    reply.writeUInt16LE(clientSeq, 2);
    body.copy(reply, 10, 10, 18);
    const sent = BigInt(Date.now() - start) * 1000n;
    reply.writeBigUInt64LE(received, 18);
    reply.writeBigUInt64LE(sent, 26);
    reply.writeBigUInt64LE(body.readBigUInt64LE(10) + (sent - received), 34);
    session.sendDatagram(Buffer.concat([head, reply]));
  });

  session.on("datagram", (payload) => {
    // lane | seq varint (1 or 2 bytes) | 00 | F1 14 10 | 12 timestamp bytes ...
    const at = 1 + (payload[1] & 0xc0 ? 2 : 1) + 1;
    if (!lanes.isData(payload[0]) || payload[at - 1] !== 0 || payload[at] !== 0xf1 || payload[at + 1] !== 0x14 || payload.length < at + 15) return;
    const body = Buffer.alloc(49);
    body[0] = 0xf1; body[1] = 0x9f; body[2] = 0x01;
    payload.copy(body, 3, at + 3, at + 15);
    const t = now();
    body.writeUInt32LE(t, 15); body.writeUInt32LE(t, 19); body.writeUInt32LE(t, 23);
    body[47] = 0x01; body[48] = 0x00;
    send(body);
  });
  // DATAGRAM_REPLAY=<file of hex lines>: send these datagrams 2 s after the
  // session starts, 70 ms apart (experiment, task 1.11).
  if (process.env.DATAGRAM_REPLAY) {
    const lines = readFileSync(process.env.DATAGRAM_REPLAY, "utf8").split("\n").filter(Boolean);
    lines.forEach((hex, i) => setTimeout(() => !session.closed && session.sendDatagram(Buffer.from(hex.trim(), "hex")), Number(process.env.DATAGRAM_REPLAY_DELAY ?? 2000) + i * 70));
  }
  // PHYS07=<instance id>: send server physics datagrams for that instance in the
  // stock A1 layout (header fields from the stock capture, stock 12-byte
  // payload), every 70 ms for 4 s after DATAGRAM_REPLAY_DELAY (experiment, 1.11).
  if (process.env.PHYS07) {
    const instance = Number(process.env.PHYS07);
    const payload = Buffer.from(process.env.PHYS07_PAYLOAD || "602180fd10181d000380ccff", "hex");
    let step = 440, physSeq = 1;
    const send07 = () => {
      const b = Buffer.alloc(3 + 36 + payload.length);
      b[0] = 0x07; b.writeUInt16LE(physSeq++, 1);
      let o = 3;
      b[o] = 0xa1; b.writeUInt32LE(step, o + 1); b.writeUInt32LE(1, o + 5); b.writeInt32LE(0x7fffffff, o + 9);
      b.writeUInt32LE(1, o + 13); b[o + 17] = 1; b.writeUInt32LE(instance, o + 18);
      b.writeUInt16LE(373, o + 22); b.writeUInt16LE(3, o + 24); b.writeUInt16LE(4, o + 26);
      b.writeUInt16LE(payload.length, o + 34); payload.copy(b, o + 36);
      step += 16;
      if (!session.closed) session.sendDatagram(b);
    };
    setTimeout(() => {
      const t = setInterval(send07, 70);
      setTimeout(() => clearInterval(t), 4000);
    }, Number(process.env.DATAGRAM_REPLAY_DELAY ?? 2000));
  }
  const timer = setInterval(() => {
    const body = Buffer.alloc(29);
    body[0] = 0xf1; body[1] = 0x14; body[2] = 0x10;
    const t = now();
    body.writeUInt32LE(t, 3); body.writeUInt32LE(t, 11);
    body[23] = 0x01;
    send(body);
  }, intervalMs);
  session.on("close", () => clearInterval(timer));
}
