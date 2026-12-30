// The game connection: asks the site for a ticket, then speaks the game's
// protocol over a WebSocket (client/web/wt-polyfill.js carries the same frames
// for Roblox's client; server/gameserver/rna-control.mjs and datagrams.mjs answer).
import { Writer, latin1 } from "./wire.js";
import { low } from "./quality.js";

const OPEN = 1, DATA = 2, DATAGRAM = 5, CLOSE = 6;
const REPLY = 7; // the server's game stream
// Datagram lanes: 2 -> 5 carries pings, 4 -> 7 movement (client id -> server id = client id + 3).
const PING_LANE = 2, MOVE_LANE = 4;
const CHANNEL = Uint8Array.of(6, 1, 4, 0, 0, 0, 1), CONTROL = Uint8Array.of(6, 1, 4, 0x63, 0x74, 0x72, 0x6c);

const join = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
const record = (body) => { const head = new Uint8Array(4); new DataView(head.buffer).setUint32(0, 0x80000000 + body.length); return join(head, body); };
const lane = (kind, id) => { const b = new Uint8Array(10); b[0] = 2; b[1] = 4; const v = new DataView(b.buffer); v.setUint32(2, kind); v.setUint32(6, id); return record(b); };

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** The join from the site: { ticket, port, userId, name }. Waits while every server is full. */
export async function requestJoin(placeId, say) {
  for (;;) {
    const response = await fetch("/v1/join-game", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ placeId }) });
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(answer.error || `The site refused the join (${response.status}).`);
    if (answer.joinScript) {
      const s = answer.joinScript;
      return { ticket: s.ClientTicket, port: s.NetStackPort || s.ServerPort, userId: s.UserId, name: s.DisplayName || s.UserName };
    }
    say(answer.message || "Waiting for a free server...");
    await wait(5000);
  }
}

export class Connection {
  /** on: { packet(bytes), datagram(bytes), closed(reason) } */
  constructor(on) {
    this.on = on;
    this.bytesIn = 0;
    this.ping = null;
    this.held = []; // the pieces of a record that hasn't all arrived
    this.heldBytes = 0;
    this.headed = false;
    this.seq = { [PING_LANE]: 0, [MOVE_LANE]: 0 };
    this.ended = false;
  }

  async open({ ticket, port, userId }) {
    const response = await fetch("/api/rna/token", { method: "POST", cache: "no-store" });
    if (!response.ok) throw new Error(`The game server didn't answer (${response.status}).`);
    const { token } = await response.json();
    const url = new URL("/rna", location.href.replace(/^http/, "ws"));
    url.searchParams.set("token", token);
    url.searchParams.set("port", port);
    if (low) url.searchParams.set("perfopts", "lowdetail"); // the map's small parts come from nearer by
    url.searchParams.set("lite", "1"); // leaves out the map and morph templates only the server clones
    const ws = (this.ws = new WebSocket(url));
    ws.binaryType = "arraybuffer";
    ws.onmessage = (event) => this.frame(new Uint8Array(event.data));
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onclose = ws.onerror = () => reject(new Error("Couldn't connect to the game server.")); });
    ws.onerror = null;
    ws.onclose = () => this.end("Lost the connection to the game server.");
    this.send(OPEN, 0);
    this.send(DATA, 0, join(CONTROL, record(Uint8Array.of(0, 0)), lane(3, PING_LANE), lane(5, MOVE_LANE)));
    this.send(OPEN, 4);
    const id = [];
    for (let v = userId * 2; ; v = Math.floor(v / 128)) { if (v < 128) { id.push(v); break; } id.push((v % 128) | 128); }
    const text = new TextEncoder().encode(ticket);
    this.send(DATA, 4, join(CHANNEL, record(join(Uint8Array.of(0x90), new Uint8Array(20))), record(Uint8Array.of(0x92, 1, 2, 3)),
      record(join(Uint8Array.of(0x8a, ...id, text.length), text, new Uint8Array(4)))));
    this.timer = setInterval(() => this.sendPing(), 1000);
  }

  send(type, id, body = new Uint8Array(0)) {
    if (this.ws?.readyState !== 1) return;
    const head = type === DATAGRAM ? Uint8Array.of(type) : new Writer(5).u8(type).u32(id).done();
    this.ws.send(join(head, body));
  }
  datagram(laneId, item) {
    const seq = (this.seq[laneId] = (this.seq[laneId] + 1) & 0x3fff);
    this.send(DATAGRAM, 0, join(seq < 64 ? Uint8Array.of(laneId, seq, 0) : Uint8Array.of(laneId, 0x40 | (seq >> 8), seq & 255, 0), item));
  }
  /** A packet of the game's (remote events and the like), in order. */
  game(packet) { this.send(DATA, 4, record(packet)); }
  move(item) { this.datagram(MOVE_LANE, item); }
  sendPing() {
    const t = Math.round(performance.now());
    this.datagram(PING_LANE, new Writer(29).u8(0xf1, 0x14, 0x10).u32(t).u32(0).u32(t).u32(0).u32(0).u8(1).u32(0).u8(0).done());
  }

  frame(bytes) {
    this.bytesIn += bytes.length;
    const type = bytes[0];
    if (type === DATAGRAM) {
      const d = bytes.subarray(1), at = 1 + (d[1] & 0xc0 ? 2 : 1) + 1;
      if (d[0] === PING_LANE + 3) { if (d[at] === 0xf1 && d[at + 1] === 0x9f) this.ping = performance.now() - new DataView(d.buffer, d.byteOffset).getUint32(at + 3, true); return; }
      this.on.datagram(d);
    } else if (type === DATA && new DataView(bytes.buffer, bytes.byteOffset).getUint32(1, true) === REPLY) this.stream(bytes.subarray(5));
    else if (type === CLOSE) this.end(latin1.decode(bytes.subarray(3)) || "The game server closed the connection.");
  }

  /** The reply stream, cut into its packets (u32 0x80000000 + length, then the packet). */
  stream(chunk) {
    this.held.push(chunk);
    this.heldBytes += chunk.length;
    if (this.need && this.heldBytes < this.need) return; // a big packet still arriving: joined once, not per piece
    let buffer = this.held.length === 1 ? chunk : join(...this.held);
    if (!this.headed) {
      if (buffer.length < CHANNEL.length) { this.held = [buffer]; return; }
      buffer = buffer.subarray(CHANNEL.length);
      this.headed = true;
    }
    this.need = 0;
    while (buffer.length >= 4) {
      const size = new DataView(buffer.buffer, buffer.byteOffset).getUint32(0) - 0x80000000;
      if (buffer.length < 4 + size) { this.need = 4 + size; break; }
      this.on.packet(buffer.subarray(4, 4 + size));
      buffer = buffer.subarray(4 + size);
    }
    this.held = buffer.length ? [buffer] : [];
    this.heldBytes = buffer.length;
  }

  end(reason) {
    if (this.ended) return;
    this.ended = true;
    clearInterval(this.timer);
    try { this.ws?.close(); } catch {}
    this.on.closed(reason);
  }
}
