// A player's join as the game server sends it, captured on the wire: the
// game process (Node.js gameserver/game-worker.mjs, or the Rust reggie-game
// with --engine rust) started through the real server pool for a place, a
// ticket sent to it as the main process does, and a raw RNA player (no
// browser) that opens a control stream and the game channel (protocol sync,
// place verification, ticket) and records every record the server sends on
// its reply stream (7) until the join is complete and the server is quiet.
//
//   node tools/rust/join-capture.mjs --engine node|rust --place 1818 [--players 2] [--out <dir>] [--quiet-ms 2500]
//
// Writes <out>/<engine>-<place>-p<n>.bin per player: each record as u32le
// length + bytes, in the order received. Players join one after the other
// and stay until the last one is captured (the second player joins a server
// with a player in it). Used by join-compare.mjs; importable (captureJoins).
import { createServer } from "node:http";
import { connect } from "node:net";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const u32le = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; };
const u32be = (v) => { const b = Buffer.alloc(4); b.writeUInt32BE(v >>> 0); return b; };
const rec = (body) => Buffer.concat([u32be(0x80000000 + body.length), body]);
const bridge = (type, id, payload = Buffer.alloc(0)) => Buffer.concat([Buffer.of(type), id === undefined ? Buffer.alloc(0) : u32le(id), payload]);
const OPEN = 1, DATA = 2, DATAGRAM = 5, CLOSE = 6;
const GAME_CHANNEL = Buffer.of(6, 1, 4, 0, 0, 0, 1);
const ORIGIN = "http://localhost:8080";

function ticketPacket(userId, ticket) {
  const t = Buffer.from(ticket, "latin1");
  return Buffer.concat([Buffer.of(0x8a, userId * 2, t.length), t]);
}

/** A raw WebSocket player: reply-stream records collected as they arrive. */
function rawPlayer(port, origin) {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1");
    const player = {
      records: [], lastData: 0, closeCode: null, ended: false, rnaClose: null, opened: false,
      send(payload) {
        const mask = randomBytes(4), body = Buffer.from(payload);
        for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
        const n = body.length;
        const head = n < 126 ? Buffer.of(0x82, 0x80 | n) : n < 65536 ? Buffer.of(0x82, 0x80 | 126, n >> 8, n & 0xff)
          : Buffer.concat([Buffer.of(0x82, 0x80 | 127), Buffer.from([0, 0, 0, 0, (n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255])]);
        socket.write(Buffer.concat([head, mask, body]));
      },
      destroy() { socket.destroy(); }
    };
    let buffer = Buffer.alloc(0), upgraded = false, stream = Buffer.alloc(0), headed = false;
    const onMessage = (m) => {
      if (m[0] === OPEN && m.readUInt32LE(1) === 7) { player.opened = true; return; }
      if (m[0] === CLOSE) { player.rnaClose = m; return; }
      if (m[0] !== DATA || m.readUInt32LE(1) !== 7) return;
      player.lastData = Date.now();
      stream = Buffer.concat([stream, m.subarray(5)]);
      if (!headed) {
        if (stream.length < GAME_CHANNEL.length) return;
        if (!stream.subarray(0, 7).equals(GAME_CHANNEL)) throw new Error("reply stream not headed with the game channel");
        stream = stream.subarray(7);
        headed = true;
      }
      while (stream.length >= 4) {
        const size = stream.readUInt32BE(0) - 0x80000000;
        if (stream.length < 4 + size) break;
        player.records.push(Buffer.from(stream.subarray(4, 4 + size)));
        stream = stream.subarray(4 + size);
      }
    };
    socket.on("connect", () => socket.write(`GET /rna?port=1 HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\nOrigin: ${origin}\r\n\r\n`));
    socket.on("data", (chunk) => {
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
      if (!upgraded) {
        const end = buffer.indexOf("\r\n\r\n");
        if (end < 0) return;
        player.status = buffer.subarray(0, 12).toString("latin1");
        upgraded = true;
        buffer = buffer.subarray(end + 4);
        resolve(player);
      }
      let at0 = 0;
      while (buffer.length - at0 >= 2) {
        const b = buffer.subarray(at0);
        let len = b[1] & 0x7f, at = 2;
        if (len === 126) { if (b.length < 4) break; len = b.readUInt16BE(2); at = 4; }
        else if (len === 127) { if (b.length < 10) break; len = Number(b.readBigUInt64BE(2)); at = 10; }
        if (b.length < at + len) break;
        const opcode = b[0] & 0x0f, payload = b.subarray(at, at + len);
        at0 += at + len;
        if (opcode === 2) onMessage(payload);
        else if (opcode === 8) player.closeCode = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
      }
      buffer = buffer.subarray(at0);
    });
    socket.on("close", () => { player.ended = true; if (!upgraded) reject(new Error("closed before the upgrade")); });
    socket.on("error", () => {});
  });
}

/**
 * One player joins server `key` of the pool (its front WebSocket server on
 * `frontPort`): the ticket sent to the game process, the handshake, then the
 * reply stream's records until the completion tags and `quietMs` of quiet.
 * The player stays connected (p.destroy() leaves).
 */
export async function joinPlayer(pool, key, frontPort, spec, { quietMs = 2500, timeoutMs = 240000, afterCompleteMs = Infinity, log = () => {} } = {}) {
  const ticket = randomBytes(18).toString("base64url");
  pool.send(key, { type: "ticket", ticket, entry: { origin: ORIGIN, placeId: Number(String(key).split(":")[0]), server: key, expiresAt: Date.now() + 600000, ...spec } });
  await wait(150);
  const p = await rawPlayer(frontPort, ORIGIN);
  const t0 = Date.now();
  // Control stream with a ping lane (as test-rust-worker.mjs), then the game channel.
  p.send(bridge(OPEN, 0));
  p.send(bridge(DATA, 0, Buffer.concat([Buffer.of(6, 1, 4), Buffer.from("ctrl"), rec(Buffer.of(0, 0)), rec(Buffer.concat([Buffer.of(2, 4), u32be(3), u32be(2)]))])));
  p.send(bridge(OPEN, 4));
  p.send(bridge(DATA, 4, Buffer.concat([GAME_CHANNEL, rec(Buffer.concat([Buffer.of(0x90), Buffer.alloc(20)])), rec(Buffer.of(0x92, 1, 2, 3)), rec(ticketPacket(spec.userId, ticket))])));
  // Until the completion tags (F1 72 ...) have come and the stream has been quiet a while.
  const until = Date.now() + timeoutMs;
  let completeAt = null;
  for (;;) {
    await wait(100);
    if (p.ended || p.rnaClose) break;
    const complete = p.records.some((r) => r[0] === 0xf1 && r[1] === 0x72);
    if (complete) completeAt ??= Date.now();
    if (complete && Date.now() - p.lastData > quietMs) break;
    // A place whose scripts never go quiet (tycoons): this long after the completion tags.
    if (complete && Date.now() - completeAt > afterCompleteMs) break;
    if (Date.now() > until) { log(`player ${spec.userId}: timed out`); break; }
  }
  p.ms = Date.now() - t0;
  // When the completion tags came (the rest of p.ms is the quiet wait, or live changes after them).
  p.completeMs = completeAt === null ? null : completeAt - t0;
  return p;
}

/**
 * Joins `players` players to `place` on the engine and returns their
 * captured records: [{ userId, userName, records: [Buffer], ms }].
 * players: [{ userId, userName, ...entry fields }].
 */
export async function captureJoins({ engine, place, players = [{ userId: 1, userName: "local" }], quietMs = 2500, timeoutMs = 240000, afterCompleteMs = Infinity, log = () => {} }) {
  if (engine === "rust") process.env.GAME_ENGINE = "rust"; else delete process.env.GAME_ENGINE;
  process.env.SERVER_IDLE_MS ??= "600000";
  const { createServerPool } = await import(`${ROOT}/gameserver/server-pool.mjs?engine=${engine}`);
  const pool = createServerPool({ entry: join(ROOT, "gameserver", "game-worker.mjs"), log });
  const key = String(place);
  const started = Date.now();
  try {
    if (!await Promise.race([pool.ready(key), wait(timeoutMs).then(() => false)])) throw new Error(`${engine}: server ${key} not ready`);
    const readyMs = Date.now() - started;
    const worker = pool.workerOfRoute(pool.routeOf(key));
    if (worker.engine !== engine) throw new Error(`asked for ${engine}, the pool started ${worker.engine}`);
    const front = createServer();
    front.on("upgrade", (req, socket, head) => pool.proxy(key, req, socket, head));
    await new Promise((r) => front.listen(0, "127.0.0.1", r));
    const out = [];
    const open = [];
    try {
      for (const spec of players) {
        const p = await joinPlayer(pool, key, front.address().port, spec, { quietMs, timeoutMs, afterCompleteMs, log: (l) => log(`${engine}: ${l}`) });
        open.push(p);
        out.push({ ...spec, records: p.records, ms: p.ms, completeMs: p.completeMs, closed: p.rnaClose ? p.rnaClose.toString("hex") : null });
      }
    } finally {
      for (const p of open) p.destroy();
      front.close();
    }
    return { readyMs, players: out, pid: worker.child.pid };
  } finally {
    await pool.shutdown(15000).catch(() => {});
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
  const engine = arg("engine", "node"), place = arg("place", "1818"), count = Number(arg("players", "1"));
  const outDir = arg("out", join(ROOT, "logs", "rust-join"));
  mkdirSync(outDir, { recursive: true });
  const players = Array.from({ length: count }, (_, i) => ({ userId: i + 1, userName: i ? `Player${i + 1}` : "local" }));
  const result = await captureJoins({ engine, place, players, quietMs: Number(arg("quiet-ms", "2500")), log: (l) => console.log(`  | ${l}`) });
  console.log(`${engine} ${place}: ready in ${result.readyMs} ms`);
  result.players.forEach((p, i) => {
    const file = join(outDir, `${engine}-${place}-p${i + 1}.bin`);
    writeFileSync(file, Buffer.concat(p.records.flatMap((r) => [u32le(r.length), r])));
    console.log(`  player ${p.userId}: ${p.records.length} records, ${p.records.reduce((s, r) => s + r.length, 0)} bytes in ${p.ms} ms -> ${file}${p.closed ? ` (closed ${p.closed})` : ""}`);
  });
}
