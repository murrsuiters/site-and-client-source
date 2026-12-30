// A player's RNA session run by the Node.js server's own code, frame by
// frame with a scripted clock, for the Rust checks (net-vectors.mjs,
// net-captures.mjs): gameserver/rna.mjs RnaSession with rna-game.mjs,
// datagrams.mjs and rna-control.mjs attached in index.mjs's order, on a
// fake WebSocket that records what the server sends.
//
// scenario: { origin (string or null), tickets: [{ ticket, origin, placeId, userId }], acceptAny (any ticket is good),
//             steps: [{ t (ms since start), f (hex of one binary message) | ping: true | idle: true }] }
// returns: { frames: [hex | "close <code> <reason>"], packets: ["NAME length hex96"],
//            tickets: ["ticket-hex origin accepted"], game: ["phys hex" | "dgram hex"] }
// The game's place is never ready (preparePlace doesn't resolve): what the
// session does up to the hand-off to the game is what's compared.
import { EventEmitter } from "node:events";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

process.env.JOIN_DUMP = "0";
process.env.LOG_CLIENT_PACKETS = "1";
delete process.env.CLIENT_TRAFFIC_DUMP;
delete process.env.DATAGRAM_REPLAY;
delete process.env.PHYS07;

const gs = (file) => join(dirname(fileURLToPath(import.meta.url)), "..", "..", "gameserver", file);
const { RnaSession } = await import(gs("rna.mjs"));
const { attachRnaControl } = await import(gs("rna-control.mjs"));
const { attachDatagramPing } = await import(gs("datagrams.mjs"));
const { attachRnaGame } = await import(gs("rna-game.mjs"));

const hex = (b) => Buffer.from(b).toString("hex");
const BASE_TIME = 1_700_000_000_000;

export function runSession(scenario) {
  const realNow = Date.now;
  const realSetInterval = globalThis.setInterval, realClearInterval = globalThis.clearInterval;
  let now = BASE_TIME;
  Date.now = () => now;
  const timers = [];
  globalThis.setInterval = (fn, ms) => { const t = { fn, ms, unref() {}, ref() {} }; timers.push(t); return t; };
  globalThis.clearInterval = () => {};
  const frames = [], packets = [], tickets = [], game = [];
  const ws = new EventEmitter();
  ws.req = { headers: scenario.origin === null ? {} : { origin: scenario.origin } };
  ws.remoteAddress = "test";
  ws.socket = { writableLength: 0, destroy() {} };
  let closed = false;
  ws.send = (b) => { if (!closed) frames.push(hex(b)); };
  ws.close = (code = 1000, reason = "") => { if (closed) return; closed = true; frames.push(`close ${code} ${reason}`); ws.emit("close"); };
  try {
    const session = new RnaSession(ws, {
      log: (line) => {
        const m = / game (\S+) \((\d+)B\)(?: ([0-9a-f]*))?$/.exec(line);
        if (m) packets.push(`${m[1]} ${m[2]} ${m[3] ?? ""}`);
      }
    });
    const book = new Map(scenario.tickets.map((t) => [t.ticket, t]));
    attachRnaGame(session, {
      acceptTicket: (ticket, origin) => {
        const entry = book.get(ticket) ?? (scenario.acceptAny ? { origin: scenario.origin, placeId: 1, userId: 1 } : undefined);
        const ok = Boolean(entry && entry.origin === (origin ?? null));
        tickets.push(`${Buffer.from(ticket, "latin1").toString("hex")} ${origin ?? "-"} ${ok}`);
        if (!ok) return null;
        book.delete(ticket);
        // What the game hears after the join (rna-game.mjs attaches these once the place is ready).
        session.on("physicsDatagram", (d) => game.push(`phys ${hex(d)}`));
        session.on("datagram", (d) => game.push(`dgram ${hex(d)}`));
        return { placeId: entry.placeId, userId: entry.userId };
      },
      preparePlace: () => new Promise(() => {})
    });
    attachDatagramPing(session);
    attachRnaControl(session);
    for (const step of scenario.steps) {
      now = BASE_TIME + step.t;
      if (session.closed) break;
      if (step.f !== undefined) ws.emit("message", Buffer.from(step.f, "hex"), true);
      else if (step.ping) timers.find((t) => t.ms === 1000)?.fn();
      else if (step.idle) timers.find((t) => t.ms === 5000)?.fn();
    }
  } finally {
    Date.now = realNow;
    globalThis.setInterval = realSetInterval;
    globalThis.clearInterval = realClearInterval;
  }
  return { frames, packets, tickets, game };
}
