// Server side of the WebTransport-over-WebSocket bridge, plus a byte-level tap
// for the RNA channel protocol that rides on top of it.
//
// The browser shim (client/web/wt-polyfill.js) turns WebTransport into these frames.
// Everything the engine sends arrives here as either:
//   - a unidirectional stream (opened once per RNA send channel), or
//   - a datagram (unreliable channel traffic).
//
// We do not know the RNA channel header yet, so this module's job is to capture
// it faithfully: every stream is logged and, optionally, written to
// logs/rna/<session>-<stream>.bin for offline decoding.

import { EventEmitter } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { attachWebSocket } from "./ws.mjs";

const CAPTURE_LIMIT = 4 * 1024 * 1024;

export const T = {
  OPEN: 0x01,
  DATA: 0x02,
  FIN: 0x03,
  RESET: 0x04,
  DATAGRAM: 0x05,
  CLOSE: 0x06,
  OPEN_ACK: 0x07
};

const hex = (buf, max = 64) =>
  Buffer.from(buf.subarray(0, max))
    .toString("hex")
    .replace(/(..)/g, "$1 ")
    .trim();

const ascii = (buf, max = 64) => {
  let out = "";
  for (const b of buf.subarray(0, max)) out += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : ".";
  return out;
};

/** Human readable dump of the first bytes of an unknown protocol buffer. */
export function describe(buf) {
  const b = Buffer.from(buf);
  const lines = [`len=${b.length}`, `hex ${hex(b)}`, `asc ${ascii(b)}`];
  if (b.length >= 2) lines.push(`u16le ${b.readUInt16LE(0)}`);
  if (b.length >= 4) {
    lines.push(`u32le ${b.readUInt32LE(0)}`);
    lines.push(`u16be ${b.readUInt16BE(0)}`);
    lines.push(`u32be ${b.readUInt32BE(0)}`);
  }
  if (b.length >= 8) {
    const vals = [];
    for (let i = 0; i + 4 <= Math.min(b.length, 32); i += 4) vals.push(b.readUInt32LE(i));
    lines.push(`words ${vals.join(",")}`);
  }
  return lines.join("\n");
}

export class RnaSession extends EventEmitter {
  /**
   * @param {import("./ws.mjs").WebSocket} ws
   * @param {object} opts
   * @param {(line:string)=>void} [opts.log]
   * @param {string} [opts.captureDir]
   */
  constructor(ws, opts = {}) {
    super();
    this.ws = ws;
    this.log = opts.log ?? (() => {});
    this.captureDir = opts.captureDir ?? null;
    this.captureBudget = CAPTURE_LIMIT;
    this.id = Math.random().toString(36).slice(2, 10);
    this.streams = new Map();
    this.closed = false;
    this.bytesIn = 0;
    this.datagramsIn = 0;

    this.log(`rna: session ${this.id} from ${ws.remoteAddress}`);

    ws.on("error", (error) => {
      this.log(`rna: session ${this.id} socket error: ${error.code ?? error.message}`);
    });

    // Keepalive (3.9): a live client sends pings and data several times a
    // second; one silent for SESSION_TIMEOUT seconds (default 30) has gone
    // (closed tab, lost network) and is dropped so its player leaves.
    this.lastSeen = Date.now();
    const timeout = Number(process.env.SESSION_TIMEOUT || 30) * 1000;
    this.idleTimer = setInterval(() => {
      if (Date.now() - this.lastSeen <= timeout) return;
      this.log(`rna: session ${this.id} timed out after ${Math.round((Date.now() - this.lastSeen) / 1000)} s without data`);
      clearInterval(this.idleTimer);
      ws.close(1001, "timeout");
      ws.socket?.destroy?.();
    }, 5000);
    this.idleTimer.unref?.();

    ws.on("message", (data, isBinary) => {
      this.lastSeen = Date.now();
      if (!isBinary) {
        this.log(`rna: text frame ignored (${String(data).slice(0, 80)})`);
        return;
      }
      // A bad frame, or a listener's error on it, ends this player's session, not the game process.
      try { this._onFrame(Buffer.from(data)); }
      catch (error) {
        this.log(`rna: session ${this.id}: ${error.stack ?? error.message}; closing it`);
        try { this.ws.close(); } catch {}
      }
    });

    ws.on("close", (code, reason) => {
      clearInterval(this.idleTimer);
      this.closed = true;
      // Why it ended, as native/net socket.rs logs it: the code the player's side sent, 1006 when the connection just broke.
      const text = String(reason ?? "");
      const why = code === 1006 ? "the connection broke without a goodbye: the network or the tunnel dropped, or the player's browser froze or was killed"
        : `closed with code ${code}${text ? `, "${text}"` : ""}${code === 1000 ? " (normal: the player left or closed the tab)" : code === 1001 ? " (going away: page closed or reloaded, or the tunnel restarting)" : ""}`;
      this.log(`rna: session ${this.id} closed (in=${this.bytesIn}B streams=${this.streams.size}): ${why}`);
      for (const entry of this.streams.values()) this._captureStream(entry, true);
      this.streams.clear();
      this.emit("close");
    });
  }

  _onFrame(buf) {
    if (!buf.length) return;
    const type = buf[0];
    if (type >= T.OPEN && type <= T.RESET && buf.length < 5) {
      this.log(`rna: short bridge frame type=0x${type.toString(16)}`);
      return;
    }

    if (type === T.OPEN) {
      const id = buf.readUInt32LE(1);
      if (this.streams.has(id)) return;
      const entry = { id, chunks: [], bytes: 0, writes: 0, capturedBytes: 0 };
      this.streams.set(id, entry);
      this.log(`rna: stream open id=${id}`);
      this.emit("stream", id);
      return;
    }

    if (type === T.DATA) {
      const id = buf.readUInt32LE(1);
      const payload = buf.subarray(5);
      const entry = this.streams.get(id);
      if (!entry) {
        this.log(`rna: data for unknown stream ${id} (${payload.length}B)`);
        return;
      }
      if (this.captureDir && this.captureBudget > 0 && payload.length) {
        const size = Math.min(this.captureBudget, payload.length);
        entry.chunks.push(Buffer.from(payload.subarray(0, size)));
        entry.capturedBytes += size;
        this.captureBudget -= size;
      }
      entry.bytes += payload.length;
      entry.writes++;
      this.bytesIn += payload.length;
      if (entry.bytes === payload.length) {
        this.log(`rna: stream ${id} first bytes\n${describe(payload)}`);
      }
      this.emit("streamData", id, payload);
      return;
    }

    if (type === T.FIN) {
      const id = buf.readUInt32LE(1);
      const entry = this.streams.get(id);
      if (entry) {
        this.log(`rna: stream ${id} fin (${entry.bytes}B in ${entry.writes} writes)`);
        this._captureStream(entry, false);
        this.emit("streamEnd", id);
        this.streams.delete(id);
      }
      return;
    }

    if (type === T.RESET) {
      const id = buf.readUInt32LE(1);
      this.log(`rna: stream ${id} reset`);
      const entry = this.streams.get(id);
      if (entry) this._captureStream(entry, true);
      this.streams.delete(id);
      this.emit("streamReset", id);
      return;
    }

    // Host-only input frame. The engine never sees this message.
    if (type === 0x08 && buf.length === 4 && buf[3] <= 1) {
      this.emit("localInput", buf.subarray(1));
      return;
    }

    if (type === T.DATAGRAM) {
      const payload = buf.subarray(1);
      this.datagramsIn++;
      if (this.datagramsIn <= 5) this.log(`rna: datagram #${this.datagramsIn}\n${describe(payload)}`);
      this.emit("datagram", Buffer.from(payload));
      return;
    }

    if (type === T.CLOSE) {
      const code = buf.length >= 3 ? buf.readUInt16LE(1) : 0;
      const reason = buf.length > 3 ? buf.subarray(3).toString("utf8") : "";
      this.log(`rna: client close code=${code} reason=${reason}`);
      this.ws.close();
      return;
    }

    this.log(`rna: unknown frame type 0x${type.toString(16)} (${buf.length}B)`);
  }

  _captureStream(entry, incomplete) {
    if (!this.captureDir || (incomplete && entry.capturedBytes === 0)) return;
    const partial = incomplete || entry.capturedBytes < entry.bytes;
    const suffix = partial ? "-partial" : "";
    void this._capture(`stream-${entry.id}${suffix}`, Buffer.concat(entry.chunks));
  }

  async _capture(name, data) {
    if (!this.captureDir) return;
    try {
      await mkdir(this.captureDir, { recursive: true });
      await writeFile(join(this.captureDir, `${this.id}-${name}.bin`), data);
    } catch (err) {
      this.log(`rna: capture failed ${err.message}`);
    }
  }

  // -- server -> client -----------------------------------------------------

  /** Bytes written to the socket that haven't gone out yet (pacing). */
  backlog() {
    return this.ws?.socket?.writableLength ?? 0;
  }

  sendOpen(id) {
    const b = Buffer.alloc(5);
    b[0] = T.OPEN;
    b.writeUInt32LE(id >>> 0, 1);
    this.ws.send(b);
  }

  sendData(id, payload) {
    const head = Buffer.alloc(5);
    head[0] = T.DATA;
    head.writeUInt32LE(id >>> 0, 1);
    this.ws.send(Buffer.concat([head, Buffer.from(payload)]));
  }

  sendFin(id) {
    const b = Buffer.alloc(5);
    b[0] = T.FIN;
    b.writeUInt32LE(id >>> 0, 1);
    this.ws.send(b);
  }

  sendDatagram(payload) {
    if (process.env.LOG_OUT_DATAGRAMS) this.log(`out datagram ${payload.length}B ${Buffer.from(payload).subarray(0, 24).toString("hex")}`);
    this.ws.send(Buffer.concat([Buffer.from([T.DATAGRAM]), Buffer.from(payload)]));
  }

  sendClose(code = 0, reason = "") {
    const r = Buffer.from(reason, "utf8");
    const head = Buffer.alloc(3);
    head[0] = T.CLOSE;
    head.writeUInt16LE(code & 0xffff, 1);
    this.ws.send(Buffer.concat([head, r]));
  }
}

/**
 * Mount the bridge on an http server.
 * @param {import("node:http").Server} server
 * @param {object} opts
 */
export function mountRna(server, opts = {}) {
  const sessions = new Set();
  attachWebSocket(server, opts.path ?? "/rna", (ws) => {
    const session = new RnaSession(ws, opts);
    sessions.add(session);
    session.on("close", () => sessions.delete(session));
    opts.onSession?.(session);
  }, opts.authorize);
  return sessions;
}
