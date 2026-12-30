// RakNet 4.x peer (server + client), zero dependencies.
//
// This is the transport under Roblox's native client. The web client cannot open
// UDP sockets, so it uses the WebTransport bridge in rna.mjs instead - but the
// payloads that travel over both are the same 0x83/0x90 packets, so this module
// is the reference implementation of the wire format.
//
// Layout implemented here (matching RakNet 4.0 and the layout Roblox uses):
//
//   offline : [id][magic 16] ...
//   datagram: [0x84][seq u24le][frame...]
//   frame   : [flags u8][lengthBits u16be][reliability header][payload]
//   ack/nak : [0xC0|0xA0][count u16be][record...]
//
// flags = (reliability << 5) | (0x10 when split). Reliability values follow
// RakNet: 0 unreliable, 1 unreliable sequenced, 2 reliable, 3 reliable ordered,
// 4 reliable sequenced.

import dgram from "node:dgram";
import { EventEmitter } from "node:events";
import crypto from "node:crypto";

export const MAGIC = Buffer.from([
  0x00, 0xff, 0xff, 0x00, 0xfe, 0xfe, 0xfe, 0xfe,
  0xfd, 0xfd, 0xfd, 0xfd, 0x12, 0x34, 0x56, 0x78
]);

export const Reliability = {
  UNRELIABLE: 0,
  UNRELIABLE_SEQUENCED: 1,
  RELIABLE: 2,
  RELIABLE_ORDERED: 3,
  RELIABLE_SEQUENCED: 4
};

export const ID = {
  CONNECTED_PING: 0x00,
  UNCONNECTED_PING: 0x01,
  CONNECTED_PONG: 0x03,
  OPEN_REQ1: 0x05,
  OPEN_REPLY1: 0x06,
  OPEN_REQ2: 0x07,
  OPEN_REPLY2: 0x08,
  CONNECTION_REQUEST: 0x09,
  CONNECTION_ACCEPTED: 0x10,
  NEW_INCOMING: 0x13,
  DISCONNECT: 0x15,
  UNCONNECTED_PONG: 0x1C,
  DATAGRAM: 0x84,
  ACK: 0xc0,
  NAK: 0xa0
};

// ---------------------------------------------------------------------------
// byte helpers

const u16be = (v) => {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(v & 0xffff);
  return b;
};

const u24le = (v) => {
  const b = Buffer.alloc(3);
  b[0] = v & 0xff;
  b[1] = (v >>> 8) & 0xff;
  b[2] = (v >>> 16) & 0xff;
  return b;
};

const u32be = (v) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(v >>> 0);
  return b;
};

const u64be = (v) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(v));
  return b;
};

const readU24le = (b, o) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);

/** 7-byte RakNet system address: version, ipv4, port. */
export function encodeAddress(host, port) {
  const out = Buffer.alloc(7);
  out[0] = 4;
  const parts = String(host).split(".").map(Number);
  for (let i = 0; i < 4; i++) out[1 + i] = parts[i] || 0;
  out.writeUInt16BE(port & 0xffff, 5);
  return out;
}

export function decodeAddress(buf, offset = 0) {
  const version = buf[offset];
  const host = [buf[offset + 1], buf[offset + 2], buf[offset + 3], buf[offset + 4]].join(".");
  const port = buf.readUInt16BE(offset + 5);
  return { version, host, port };
}

export const addressKey = (addr) => `${addr.address}:${addr.port}`;

// ---------------------------------------------------------------------------
// reliability frames

/**
 * Encode one reliability frame.
 * @param {object} f
 * @param {number} f.reliability
 * @param {Buffer} f.data
 * @param {number} [f.reliableIndex]
 * @param {number} [f.sequenceIndex]
 * @param {number} [f.orderIndex]
 * @param {number} [f.orderChannel]
 * @param {{count:number,id:number,index:number}} [f.split]
 */
export function encodeFrame(f) {
  const parts = [];
  let flags = (f.reliability << 5) | (f.split ? 0x10 : 0);
  parts.push(Buffer.from([flags]));
  parts.push(u16be(f.data.length * 8));

  const r = f.reliability;
  if (r >= 2 && r <= 4) parts.push(u24le(f.reliableIndex >>> 0));
  if (r === 1 || r === 4) parts.push(u24le(f.sequenceIndex >>> 0));
  if (r === 1 || r === 3 || r === 4 || r === 7) {
    parts.push(u24le(f.orderIndex >>> 0));
    parts.push(Buffer.from([f.orderChannel & 0xff]));
  }
  if (f.split) {
    parts.push(u32be(f.split.count));
    parts.push(u16be(f.split.id));
    parts.push(u32be(f.split.index));
  }
  parts.push(f.data);
  return Buffer.concat(parts);
}

/** Decode a sequence of frames from a datagram payload. */
export function decodeFrames(buf) {
  const frames = [];
  let o = 0;
  while (o < buf.length) {
    const flags = buf[o++];
    if (o + 2 > buf.length) break;
    const lengthBits = buf.readUInt16BE(o);
    o += 2;
    if (lengthBits < 8) break;

    const reliability = (flags >> 5) & 0x07;
    const split = (flags & 0x10) !== 0;
    const frame = { reliability, split: null };

    if (reliability >= 2 && reliability <= 4) {
      frame.reliableIndex = readU24le(buf, o);
      o += 3;
    }
    if (reliability === 1 || reliability === 4) {
      frame.sequenceIndex = readU24le(buf, o);
      o += 3;
    }
    if (reliability === 1 || reliability === 3 || reliability === 4 || reliability === 7) {
      frame.orderIndex = readU24le(buf, o);
      o += 3;
      frame.orderChannel = buf[o++];
    }
    if (split) {
      const count = buf.readUInt32BE(o);
      o += 4;
      const id = buf.readUInt16BE(o);
      o += 2;
      const index = buf.readUInt32BE(o);
      o += 4;
      frame.split = { count, id, index };
    }
    const len = (lengthBits + 7) >> 3;
    if (o + len > buf.length) break;
    frame.data = buf.subarray(o, o + len);
    o += len;
    frames.push(frame);
  }
  return frames;
}

export function encodeAckRecord(seq) {
  return Buffer.concat([Buffer.from([1]), u24le(seq)]);
}

export function encodeAck(seqs, nak = false) {
  // collapse contiguous runs into ranges
  const sorted = [...new Set(seqs)].sort((a, b) => a - b);
  const parts = [Buffer.from([nak ? ID.NAK : ID.ACK]), u16be(sorted.length ? 1 : 0)];
  if (!sorted.length) return Buffer.concat(parts);
  const records = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i <= sorted.length; i++) {
    const cur = sorted[i];
    if (cur === prev + 1) {
      prev = cur;
      continue;
    }
    if (start === prev) records.push(Buffer.concat([Buffer.from([1]), u24le(start)]));
    else records.push(Buffer.concat([Buffer.from([0]), u24le(start), u24le(prev)]));
    start = cur;
    prev = cur;
  }
  parts[1] = u16be(records.length);
  return Buffer.concat([...parts, ...records]);
}

export function decodeAck(buf) {
  const isNak = buf[0] === ID.NAK;
  const count = buf.readUInt16BE(1);
  let o = 3;
  const seqs = [];
  for (let i = 0; i < count; i++) {
    if (o >= buf.length) break; // a forged count: no more records than there are bytes
    const single = buf[o++];
    const min = readU24le(buf, o);
    o += 3;
    let max = min;
    if (!single) {
      max = readU24le(buf, o);
      o += 3;
    }
    for (let s = min; s <= max && seqs.length < 65536; s++) seqs.push(s);
  }
  return { isNak, seqs };
}

// ---------------------------------------------------------------------------
// peer

const MAX_ORDER_WINDOW = 4096;

export class RakNetPeer extends EventEmitter {
  /**
   * @param {object} opts
   * @param {"server"|"client"} opts.role
   * @param {number} [opts.port]
   * @param {string} [opts.host]
   * @param {number} [opts.mtu]
   * @param {(line:string)=>void} [opts.log]
   */
  constructor(opts) {
    super();
    this.role = opts.role;
    this.port = opts.port ?? 0;
    this.host = opts.host ?? "0.0.0.0";
    this.targetHost = this.host;
    this.targetPort = this.port;
    this.localPort = 0;
    this.mtu = opts.mtu ?? 1400;
    this.log = opts.log ?? (() => {});
    this.guid = crypto.randomBytes(8).readBigUInt64BE(0);

    this.socket = null;
    this.connected = false;
    this.remote = null;
    this.handshake = "new";

    this.sendSeq = 0;
    this.reliableIndex = 0;
    this.orderIndex = new Map(); // channel -> next
    this.splitId = 1;

    this.pending = new Map(); // datagram seq -> { buf, at }
    this.ackQueue = [];
    this.ackTimer = null;
    this.retryTimer = null;

    this.reorder = new Map(); // channel -> Map(orderIndex -> frame)
    this.expectedOrder = new Map();
    this.splits = new Map(); // splitId -> { count, parts: Map, at }
    this.seen = new Set(); // reliable indexes already delivered

    this.stats = { rx: 0, tx: 0, rxDatagrams: 0, txDatagrams: 0, rxPackets: 0, txPackets: 0, retransmits: 0 };
  }

  // -- lifecycle ------------------------------------------------------------

  listen() {
    return new Promise((resolve, reject) => {
      this.socket = dgram.createSocket("udp4");
      this.socket.on("error", reject);
      this.socket.on("message", (msg, rinfo) => { try { this._onMessage(msg, rinfo); } catch { /* a malformed packet from anyone on the network is dropped, not fatal */ } });
      this.socket.bind(this.port, this.host, () => {
        this.port = this.socket.address().port;
        this._startTimers();
        this.log(`raknet server listening on ${this.host}:${this.port}`);
        resolve({ port: this.port });
      });
    });
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.socket = dgram.createSocket("udp4");
      this.socket.on("error", reject);
      this.socket.on("message", (msg, rinfo) => { try { this._onMessage(msg, rinfo); } catch { /* a malformed packet from anyone on the network is dropped, not fatal */ } });
      this.socket.bind(0, () => {
        this.localPort = this.socket.address().port;
        this.port = this.localPort;
        this._startTimers();
        this.remote = { address: this.targetHost, port: this.targetPort };
        this.log(`raknet client ${this.socket.address().address}:${this.localPort} -> ${this.targetHost}:${this.targetPort}`);
        this._sendOpenRequest1();
        this._connectTimer = setTimeout(() => {
          if (!this.connected) reject(new Error("raknet handshake timeout"));
        }, 8000);
        this.once("connect", () => {
          clearTimeout(this._connectTimer);
          resolve(this);
        });
      });
    });
  }

  close() {
    if (this.connected && this.remote) {
      this._sendRaw(Buffer.concat([Buffer.from([ID.DISCONNECT]), Buffer.alloc(4)]), this.remote);
    }
    clearInterval(this.ackTimer);
    clearInterval(this.retryTimer);
    clearTimeout(this._connectTimer);
    if (this.socket) {
      try {
        this.socket.close();
      } catch {}
    }
    this.connected = false;
    this.emit("close");
  }

  _startTimers() {
    this.ackTimer = setInterval(() => this._flushAcks(), 40);
    this.retryTimer = setInterval(() => this._retransmit(), 200);
    this.ackTimer.unref?.();
    this.retryTimer.unref?.();
  }

  // -- send -----------------------------------------------------------------

  _sendRaw(buf, addr) {
    if (!this.socket || !addr) return;
    this.stats.tx += buf.length;
    this.socket.send(buf, addr.port, addr.address);
  }

  /** Split `data` into frames, pack them into datagrams, transmit reliably. */
  send(data, reliability = Reliability.RELIABLE_ORDERED, channel = 0) {
    if (!this.connected) throw new Error("not connected");
    const payload = Buffer.isBuffer(data) ? data : Buffer.from(data);

    const overhead = 4 + 3 + 10 + 4 + 9;
    const maxChunk = Math.max(64, this.mtu - overhead);
    const chunks = [];
    for (let o = 0; o < payload.length; o += maxChunk) {
      chunks.push(payload.subarray(o, Math.min(o + maxChunk, payload.length)));
    }
    if (!chunks.length) chunks.push(Buffer.alloc(0));

    const splitId = chunks.length > 1 ? this.splitId++ & 0xffff : 0;

    // group frames into datagrams under the mtu
    let datagram = [];
    let datagramBytes = 4;

    const flush = () => {
      if (!datagram.length) return;
      const seq = this.sendSeq++ & 0xffffff;
      const buf = Buffer.concat([Buffer.from([ID.DATAGRAM]), u24le(seq), ...datagram]);
      this.pending.set(seq, { buf, at: Date.now(), addr: this.remote });
      this.stats.txDatagrams++;
      this._sendRaw(buf, this.remote);
      datagram = [];
      datagramBytes = 4;
    };

    for (let i = 0; i < chunks.length; i++) {
      const ordered = reliability === Reliability.RELIABLE_ORDERED;
      const frame = encodeFrame({
        reliability,
        data: chunks[i],
        reliableIndex: this.reliableIndex++,
        sequenceIndex: this.reliableIndex,
        orderIndex: ordered ? (this.orderIndex.get(channel) ?? 0) : 0,
        orderChannel: channel,
        split: chunks.length > 1 ? { count: chunks.length, id: splitId, index: i } : null
      });
      if (ordered && i === chunks.length - 1) {
        this.orderIndex.set(channel, ((this.orderIndex.get(channel) ?? 0) + 1) & 0xffffff);
      }
      if (datagramBytes + frame.length > this.mtu) flush();
      datagram.push(frame);
      datagramBytes += frame.length;
      this.stats.txPackets++;
    }
    flush();
    return payload.length;
  }

  _flushAcks() {
    if (!this.ackQueue.length || !this.remote) return;
    const seqs = this.ackQueue;
    this.ackQueue = [];
    this._sendRaw(encodeAck(seqs), this.remote);
  }

  _retransmit() {
    if (!this.pending.size) return;
    const now = Date.now();
    for (const [seq, entry] of this.pending) {
      if (now - entry.at > 400) {
        this.stats.retransmits++;
        this._sendRaw(entry.buf, entry.addr);
        entry.at = now;
      }
    }
  }

  // -- receive --------------------------------------------------------------

  _onMessage(msg, rinfo) {
    this.stats.rx += msg.length;
    if (msg.length < 1) return;
    const id = msg[0];

    if (id === ID.OPEN_REQ1 && this.role === "server") return this._onOpenRequest1(msg, rinfo);
    if (id === ID.OPEN_REPLY1 && this.role === "client") return this._onOpenReply1(msg, rinfo);
    if (id === ID.OPEN_REQ2 && this.role === "server") return this._onOpenRequest2(msg, rinfo);
    if (id === ID.OPEN_REPLY2 && this.role === "client") return this._onOpenReply2(msg, rinfo);
    if (id === ID.CONNECTION_REQUEST && this.role === "server") return this._onConnectionRequest(msg, rinfo);
    if (id === ID.CONNECTION_ACCEPTED && this.role === "client") return this._onConnectionAccepted(msg, rinfo);
    if (id === ID.UNCONNECTED_PING) return this._onUnconnectedPing(msg, rinfo);
    if (id === ID.DATAGRAM) return this._onDatagram(msg, rinfo);
    if (id === ID.ACK || id === ID.NAK) return this._onAck(msg, rinfo);
    if (id === ID.CONNECTED_PING) return this._onConnectedPing(msg, rinfo);
    if (id === ID.DISCONNECT) {
      this.log("raknet: remote disconnected");
      this.connected = false;
      this.emit("disconnect");
      return;
    }

    this.emit("raw", msg, rinfo);
  }

  _onUnconnectedPing(msg, rinfo) {
    const time = msg.length >= 9 ? msg.readBigUInt64BE(1) : 0n;
    const name = Buffer.from("localclient");
    const out = Buffer.concat([
      Buffer.from([ID.UNCONNECTED_PONG]),
      u64be(time),
      u64be(this.guid),
      MAGIC,
      u16be(name.length),
      name
    ]);
    this._sendRaw(out, rinfo);
  }

  _sendOpenRequest1() {
    // Stock RakNet signals MTU by the packet length, so pad the request.
    const padding = Buffer.alloc(1200);
    this._sendRaw(
      Buffer.concat([Buffer.from([ID.OPEN_REQ1]), MAGIC, Buffer.from([11]), padding]),
      this.remote
    );
  }

  _onOpenRequest1(msg, rinfo) {
    const mtu = msg.length >= 18 ? Math.min(Math.max(msg.length, 576), 1492) : 1400;
    this.log(`raknet: open request 1 from ${addressKey(rinfo)} mtu=${mtu}`);
    this.remote = { address: rinfo.address, port: rinfo.port };
    this.mtu = mtu;
    this.handshake = "open1";
    this._sendRaw(
      Buffer.concat([
        Buffer.from([ID.OPEN_REPLY1]),
        MAGIC,
        u64be(this.guid),
        Buffer.from([0]),
        u16be(mtu)
      ]),
      rinfo
    );
  }

  _onOpenReply1(msg) {
    const mtu = msg.length >= 28 ? msg.readUInt16BE(26) : 1400;
    this.log(`raknet: open reply 1 mtu=${mtu}`);
    this.mtu = mtu;
    this.handshake = "open2";
    const out = Buffer.concat([
      Buffer.from([ID.OPEN_REQ2]),
      MAGIC,
      encodeAddress(this.targetHost, this.targetPort),
      u16be(mtu),
      u64be(this.guid)
    ]);
    this._sendRaw(out, this.remote);
  }

  _onOpenRequest2(msg, rinfo) {
    const clientAddr = decodeAddress(msg, 17);
    const mtu = msg.readUInt16BE(24);
    this.log(`raknet: open request 2 from ${addressKey(rinfo)} mtu=${mtu}`);
    this.mtu = mtu;
    this.handshake = "open2";
    this._sendRaw(
      Buffer.concat([
        Buffer.from([ID.OPEN_REPLY2]),
        MAGIC,
        u64be(this.guid),
        encodeAddress(rinfo.address, rinfo.port),
        u16be(mtu),
        Buffer.from([0])
      ]),
      rinfo
    );
    void clientAddr;
  }

  _onOpenReply2() {
    this.handshake = "connecting";
    this._sendRaw(
      Buffer.concat([
        Buffer.from([ID.CONNECTION_REQUEST]),
        u64be(this.guid),
        u64be(BigInt(Date.now())),
        Buffer.from([0])
      ]),
      this.remote
    );
  }

  _onConnectionRequest(msg, rinfo) {
    const clientGuid = msg.readBigUInt64BE(1);
    this.remote = { address: rinfo.address, port: rinfo.port };
    this.clientGuid = clientGuid;
    const empty = Buffer.alloc(7);
    const out = Buffer.concat([
      Buffer.from([ID.CONNECTION_ACCEPTED]),
      encodeAddress(rinfo.address, rinfo.port),
      u16be(0),
      ...Array.from({ length: 10 }, () => empty),
      u64be(msg.length >= 17 ? msg.readBigUInt64BE(9) : 0n),
      u64be(BigInt(Date.now()))
    ]);
    this._sendRaw(out, rinfo);
    this.connected = true;
    this.handshake = "connected";
    this.log(`raknet: connected ${addressKey(rinfo)}`);
    this.emit("connect", { address: rinfo.address, port: rinfo.port });
  }

  _onConnectionAccepted(msg, rinfo) {
    this.connected = true;
    this.handshake = "connected";
    this.remote = { address: rinfo.address, port: rinfo.port };
    this.log(`raknet: handshake complete with ${addressKey(rinfo)}`);
    this.emit("connect", { address: rinfo.address, port: rinfo.port });
  }

  _onAck(msg) {
    const { isNak, seqs } = decodeAck(msg);
    for (const seq of seqs) {
      if (isNak) {
        const entry = this.pending.get(seq);
        if (entry) this._sendRaw(entry.buf, entry.addr);
      } else {
        this.pending.delete(seq);
      }
    }
    this.emit("ack", { isNak, seqs });
  }

  _onConnectedPing(msg) {
    const time = msg.length >= 9 ? msg.readBigUInt64BE(1) : 0n;
    this._sendRaw(
      Buffer.concat([Buffer.from([ID.CONNECTED_PONG]), u64be(time), u64be(BigInt(Date.now()))]),
      this.remote
    );
  }

  _onDatagram(msg, rinfo) {
    this.stats.rxDatagrams++;
    this.remote = { address: rinfo.address, port: rinfo.port };
    const seq = readU24le(msg, 1);
    this.ackQueue.push(seq);
    this.emit("datagram", { seq, bytes: msg.length });

    const frames = decodeFrames(msg.subarray(4));
    for (const frame of frames) {
      if (frame.split) {
        const assembled = this._reassemble(frame);
        if (!assembled) continue;
        frame.data = assembled;
      }
      this._deliver(frame);
    }
  }

  _reassemble(frame) {
    const { id, count, index } = frame.split;
    let entry = this.splits.get(id);
    if (!entry) {
      entry = { count, parts: new Map(), at: Date.now() };
      this.splits.set(id, entry);
    }
    entry.parts.set(index, Buffer.from(frame.data));
    if (entry.parts.size < entry.count) return null;
    const ordered = [];
    for (let i = 0; i < entry.count; i++) {
      const part = entry.parts.get(i);
      if (!part) return null;
      ordered.push(part);
    }
    this.splits.delete(id);
    return Buffer.concat(ordered);
  }

  _deliver(frame) {
    if (frame.reliableIndex !== undefined) {
      if (this.seen.has(frame.reliableIndex)) return; // duplicate
      this.seen.add(frame.reliableIndex);
      if (this.seen.size > 8192) {
        const oldest = Math.min(...this.seen);
        this.seen.delete(oldest);
      }
    }

    const ordered = frame.reliability === 1 || frame.reliability === 3 || frame.reliability === 4;
    if (!ordered) {
      this._emitPacket(frame);
      return;
    }

    const channel = frame.orderChannel ?? 0;
    const expected = this.expectedOrder.get(channel) ?? 0;
    const index = frame.orderIndex >>> 0;

    if (index === expected) {
      this._emitPacket(frame);
      let next = expected + 1;
      const queue = this.reorder.get(channel);
      if (queue) {
        while (queue.has(next)) {
          const queued = queue.get(next);
          queue.delete(next);
          this._emitPacket(queued);
          next++;
        }
        if (!queue.size) this.reorder.delete(channel);
      }
      this.expectedOrder.set(channel, next & 0xffffff);
      return;
    }

    // future packet: hold it until the gap closes
    if (((index - expected) >>> 0) < MAX_ORDER_WINDOW) {
      if (!this.reorder.has(channel)) this.reorder.set(channel, new Map());
      this.reorder.get(channel).set(index, frame);
      return;
    }
    this.emit("drop", { reason: "order-window", index, expected });
  }

  _emitPacket(frame) {
    this.stats.rxPackets++;
    this.emit("packet", frame.data, frame);
  }
}

export class RakNetServer extends RakNetPeer {
  constructor(opts = {}) {
    super({ ...opts, role: "server" });
    this.sessions = new Map();
  }

  listen() {
    return super.listen();
  }
}

export class RakNetClient extends RakNetPeer {
  constructor(opts = {}) {
    super({ ...opts, role: "client" });
  }

  connect() {
    return super.connect();
  }
}
