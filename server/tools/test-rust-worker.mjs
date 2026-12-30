// The Rust game server's process (native/, GAME_ENGINE=rust) through the
// real server pool: it starts, says hello and its port, reports ready and
// its memory, takes tickets, a second server of the place (K.9), a
// player's WebSocket passed through the main process (and refuses one that
// skipped it), an RNA session through it (L.4: bridge frames, a control
// stream opened and answered, datagram ping and pong, a bad ticket
// refused, a good one accepted and answered with the join data, the
// ticket's origin checked, a kick), a real place's join
// (Crossroads, L.2/L.3), and stops on shutdown.
//   cargo build --release --manifest-path native/Cargo.toml && node tools/test-rust-worker.mjs
import { createServer } from "node:http";
import { connect } from "node:net";
import { randomBytes } from "node:crypto";

process.env.GAME_ENGINE = "rust";
process.env.SERVER_IDLE_MS = "600000";
const { createServerPool, rustGameServer } = await import("../gameserver/server-pool.mjs");

let failures = 0;
const check = (ok, what, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${what}${!ok && extra ? ` -- ${extra}` : ""}`); if (!ok) failures++; };
const within = (promise, ms, what) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(`${what}: no answer in ${ms} ms`)), ms))]);

const binary = rustGameServer();
check(Boolean(binary), "the Rust game server is built", "cargo build --release --manifest-path native/Cargo.toml");
if (!binary) process.exit(1);

const lines = [];
const joinedMessages = [], leftMessages = [];
const pool = createServerPool({ entry: "gameserver/game-worker.mjs", log: (line) => { lines.push(line); console.log(`  | ${line}`); },
  onJoined: (w, m) => joinedMessages.push(m), onLeft: (w, m) => leftMessages.push(m) });
const started = Date.now();
check(await within(pool.ready("9999"), 10000, "ready"), "server 9999 ready");
console.log(`  (ready ${Date.now() - started} ms after starting)`);
const worker = pool.workerOfRoute(pool.routeOf("9999"));
check(worker?.engine === "rust", "it is the Rust process");
check(lines.some((l) => /pid \d+, Rust/.test(l)), "the log says so");
const port = await worker.port;
check(port > 0, "it listens on a loopback port", String(port));

await new Promise((r) => setTimeout(r, 300));
const listed = pool.list().find((s) => s.server === "9999");
check(listed?.memoryMb > 0 && listed.memoryMb < 50, "memory reported", JSON.stringify(listed));
console.log(`  (memory ${listed?.memoryMb} MB)`);

check(pool.send("9999", { type: "ticket", ticket: "t1", entry: { userId: 1, placeId: 9999, server: "9999", expiresAt: Date.now() + 60000 } }), "a ticket is sent");
check(await within(pool.ready("9999:2"), 10000, "ready 9999:2"), "a second server of the place starts in the same process (K.9)");
check(pool.workerOfRoute(pool.routeOf("9999:2")) === worker, "same process");

// gc: stats come back marked collected.
pool.send("9999", { type: "gc" });
await new Promise((r) => setTimeout(r, 300));
check(pool.list().find((s) => s.server === "9999")?.collected === true, "gc answered");

// A player's WebSocket through the main process (the pool's proxy adds the secret).
const front = createServer((req, res) => res.end("front"));
front.on("upgrade", (req, socket, head) => pool.proxy("9999", req, socket, head));
await new Promise((r) => front.listen(0, "127.0.0.1", r));
const opened = await within(new Promise((resolve) => {
  const ws = new WebSocket(`ws://127.0.0.1:${front.address().port}/rna?port=${worker.route}`);
  ws.binaryType = "arraybuffer";
  ws.onopen = () => resolve(true);
  ws.onerror = () => resolve(false);
}), 5000, "websocket");
check(opened, "a player's WebSocket through the main process is accepted");

// Straight to its port, without the main process's secret: refused.
const raw = (request) => within(new Promise((resolve) => {
  const s = connect(port, "127.0.0.1", () => s.write(request));
  let got = "";
  s.on("data", (d) => { got += d.toString("latin1"); });
  s.on("close", () => resolve(got));
  s.on("error", () => resolve(got));
  setTimeout(() => s.destroy(), 2000);
}), 4000, "raw");
const upgrade = (extra) => `GET /rna HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n${extra}\r\n`;
check(/^HTTP\/1\.1 403/.test(await raw(upgrade(""))), "without the secret: 403");
check(/^HTTP\/1\.1 403/.test(await raw(upgrade("X-Game-Internal: wrong\r\n"))), "with a wrong secret: 403");
check(/^HTTP\/1\.1 101/.test(await raw(upgrade(`X-Game-Internal: ${pool.secret}\r\n`))), "with the secret: 101");
check(/^HTTP\/1\.1 404/.test(await raw(upgrade(`X-Game-Internal: ${pool.secret}\r\n`).replace("/rna", "/other"))), "another path: 404");

// ---------------------------------------------------------------------------
// An RNA session through the main process (L.4), on a raw WebSocket so the
// Origin header and the close frame can be seen.
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const u32le = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; };
const u32be = (v) => { const b = Buffer.alloc(4); b.writeUInt32BE(v >>> 0); return b; };
const rec = (body) => Buffer.concat([u32be(0x80000000 + body.length), body]);
const bridge = (type, id, payload = Buffer.alloc(0)) => Buffer.concat([Buffer.of(type), id === undefined ? Buffer.alloc(0) : u32le(id), payload]);
const OPEN = 1, DATA = 2, DATAGRAM = 5, CLOSE = 6;
const GAME_CHANNEL = Buffer.of(6, 1, 4, 0, 0, 0, 1);
function ticketPacket(userId, ticket) {
  const t = Buffer.from(ticket, "latin1");
  return Buffer.concat([Buffer.of(0x8a, userId * 2, t.length), t]);
}
/** A WebSocket client on a socket of its own: binary messages in a queue, the close frame's code. */
function rawPlayer(port, origin) {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1");
    const player = { messages: [], closeCode: null, ended: false, status: null,
      send(payload) {
        const mask = randomBytes(4), body = Buffer.from(payload);
        for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
        const head = body.length < 126 ? Buffer.of(0x82, 0x80 | body.length) : Buffer.of(0x82, 0x80 | 126, body.length >> 8, body.length & 0xff);
        socket.write(Buffer.concat([head, mask, body]));
      },
      /** The next message whose first byte is `type` (and that passes `test`), within ms; null if none. */
      async next(type, ms = 3000, test = () => true) {
        const until = Date.now() + ms;
        for (;;) {
          const i = player.messages.findIndex((m) => m[0] === type && test(m));
          if (i >= 0) return player.messages.splice(i, 1)[0];
          if (Date.now() > until || player.ended) return null;
          await wait(10);
        }
      },
      destroy() { socket.destroy(); } };
    let buffer = Buffer.alloc(0), upgraded = false;
    socket.on("connect", () => socket.write(`GET /rna?port=1 HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\n${origin ? `Origin: ${origin}\r\n` : ""}\r\n`));
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!upgraded) {
        const end = buffer.indexOf("\r\n\r\n");
        if (end < 0) return;
        player.status = buffer.subarray(0, 12).toString("latin1");
        upgraded = true;
        buffer = buffer.subarray(end + 4);
        resolve(player);
      }
      while (buffer.length >= 2) {
        let len = buffer[1] & 0x7f, at = 2;
        if (len === 126) { if (buffer.length < 4) return; len = buffer.readUInt16BE(2); at = 4; }
        else if (len === 127) { if (buffer.length < 10) return; len = Number(buffer.readBigUInt64BE(2)); at = 10; }
        if (buffer.length < at + len) return;
        const opcode = buffer[0] & 0x0f, payload = buffer.subarray(at, at + len);
        buffer = buffer.subarray(at + len);
        if (opcode === 2) player.messages.push(Buffer.from(payload));
        else if (opcode === 8) player.closeCode = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
      }
    });
    socket.on("close", () => { player.ended = true; if (!upgraded) reject(new Error("closed before the upgrade")); });
    socket.on("error", () => {});
  });
}
const frontPort = front.address().port;
const ORIGIN = "http://localhost:8080";

{
  const p = await within(rawPlayer(frontPort, ORIGIN), 5000, "rna player");
  check(/ 101/.test(p.status), "an RNA session through the main process", p.status);
  // Control stream: class 4 with the ping lane (kind 3, client datagram id 2); the server opens its own and answers.
  p.send(bridge(OPEN, 0));
  p.send(bridge(DATA, 0, Buffer.concat([Buffer.of(6, 1, 4), Buffer.from("ctrl"), rec(Buffer.of(0, 0)), rec(Buffer.concat([Buffer.of(2, 4), u32be(3), u32be(2)]))])));
  const open = await p.next(OPEN);
  check(open?.readUInt32LE(1) === 3, "the client's control stream is answered: the server opens its stream 3", open?.toString("hex"));
  const head = await p.next(DATA);
  check(head?.subarray(5).equals(Buffer.concat([Buffer.of(6, 1, 4), Buffer.from("ctrl"), rec(Buffer.of(0, 0))])), "... headed 06 01 04 ctrl, 00 00", head?.toString("hex"));
  const lane = await p.next(DATA);
  check(lane?.subarray(5).equals(rec(Buffer.concat([Buffer.of(2, 4), u32be(3), u32be(5)]))), "... and the lane record answered with the server's datagram id (2 + 3)", lane?.toString("hex"));
  // Datagram ping: the client's 0x14 is answered with 0x9F echoing its 12 bytes, on the server's lane 5.
  const stamp = randomBytes(12);
  p.send(bridge(DATAGRAM, undefined, Buffer.concat([Buffer.of(2, 1, 0, 0xf1, 0x14, 0x10), stamp, Buffer.alloc(14)])));
  const pong = await p.next(DATAGRAM, 3000, (m) => m[4] === 0xf1 && m[5] === 0x9f);
  check(Boolean(pong) && pong[1] === 5 && pong.subarray(7, 19).equals(stamp), "a datagram ping is answered (pong on lane 5, the 12 bytes echoed)", pong?.toString("hex"));
  const ping = await p.next(DATAGRAM, 2500, (m) => m[4] === 0xf1 && m[5] === 0x14);
  check(Boolean(ping) && ping[1] === 5, "the server pings every second", ping?.toString("hex"));
  // The game channel: protocol sync, place verification, then a ticket the main process never issued.
  p.send(bridge(OPEN, 4));
  p.send(bridge(DATA, 4, Buffer.concat([GAME_CHANNEL, rec(Buffer.concat([Buffer.of(0x90), randomBytes(20)])), rec(Buffer.of(0x92, 1, 2, 3)), rec(ticketPacket(1, "not-a-ticket"))])));
  check(await p.next(OPEN, 700) === null && !p.ended, "a ticket the main process didn't issue is refused (no reply stream, the session stays)");
  // An expired ticket, and one issued to another origin: refused too.
  pool.send("9999", { type: "ticket", ticket: "expired", entry: { origin: ORIGIN, userId: 5, placeId: 9999, server: "9999", userName: "Late", expiresAt: Date.now() - 1000 } });
  pool.send("9999", { type: "ticket", ticket: "elsewhere", entry: { origin: "http://example.com", userId: 6, placeId: 9999, server: "9999", userName: "Other", expiresAt: Date.now() + 60000 } });
  await wait(100);
  p.send(bridge(DATA, 4, rec(ticketPacket(5, "expired"))));
  p.send(bridge(DATA, 4, rec(ticketPacket(6, "elsewhere"))));
  check(await p.next(OPEN, 700) === null && !p.ended, "an expired ticket and another origin's ticket are refused");
  // A ticket the main process sent: accepted, the reply stream opens, then the join (place 9999 has no file: the empty join data, as in Node.js).
  pool.send("9999", { type: "ticket", ticket: "good-ticket", entry: { origin: ORIGIN, userId: 7, placeId: 9999, server: "9999", userName: "Seven", expiresAt: Date.now() + 60000 } });
  await wait(100);
  p.send(bridge(DATA, 4, rec(ticketPacket(7, "good-ticket"))));
  const reply = await p.next(OPEN);
  check(reply?.readUInt32LE(1) === 7, "a ticket the main process sent is accepted: the reply stream (7) opens", reply?.toString("hex"));
  const channel = await p.next(DATA);
  check(channel?.readUInt32LE(1) === 7 && channel.subarray(5).equals(GAME_CHANNEL), "... headed with the game channel", channel?.toString("hex"));
  const empty = await p.next(DATA);
  check(empty?.readUInt32LE(1) === 7 && empty.subarray(5).equals(rec(Buffer.of(0x83, 0x0b, 0, 0, 0, 0, 0))),
    "... then the empty join data (0x83, 0x0B with no instances: no file for place 9999)", empty?.toString("hex"));
  // The player leaves (its RNA close).
  p.send(bridge(CLOSE, undefined, Buffer.concat([Buffer.of(0xe8, 0x03), Buffer.from("bye")])));
  await wait(300);
  check(p.closeCode === 1000, "... and when the player closes, the WebSocket closes (1000)", String(p.closeCode));
  check(joinedMessages.some((m) => m.ticket === "good-ticket" && m.userId === 7 && m.placeId === 9999 && m.server === "9999" && m.userName === "Seven"), "the main process hears the join", JSON.stringify(joinedMessages));
  check(leftMessages.some((m) => m.userId === 7), "... and the leave", JSON.stringify(leftMessages));
  p.destroy();
}
{
  // The other origin's ticket still works from its own origin (a refusal doesn't use it up).
  const p = await within(rawPlayer(frontPort, "http://example.com"), 5000, "rna player 2");
  p.send(bridge(OPEN, 8));
  p.send(bridge(DATA, 8, Buffer.concat([GAME_CHANNEL, rec(Buffer.of(0x90)), rec(Buffer.of(0x92)), rec(ticketPacket(6, "elsewhere"))])));
  const reply = await p.next(OPEN);
  check(reply?.readUInt32LE(1) === 7, "a ticket refused from another origin is still good from its own", reply?.toString("hex"));
  p.destroy();
}
{
  // A kick: a player in server 8888, then the main process kicks them.
  check(await within(pool.ready("8888"), 10000, "ready 8888"), "server 8888");
  const front2 = createServer();
  front2.on("upgrade", (req, socket, head) => pool.proxy("8888", req, socket, head));
  await new Promise((r) => front2.listen(0, "127.0.0.1", r));
  pool.send("8888", { type: "ticket", ticket: "kick-me", entry: { origin: ORIGIN, userId: 42, placeId: 8888, server: "8888", userName: "Kicked", expiresAt: Date.now() + 60000 } });
  await wait(100);
  const p = await within(rawPlayer(front2.address().port, ORIGIN), 5000, "rna player 3");
  p.send(bridge(OPEN, 0));
  p.send(bridge(DATA, 0, Buffer.concat([GAME_CHANNEL, rec(Buffer.of(0x90)), rec(Buffer.of(0x92)), rec(ticketPacket(42, "kick-me"))])));
  check((await p.next(OPEN))?.readUInt32LE(1) === 7, "server 8888 accepts the ticket");
  check(await p.next(CLOSE, 500) === null && !p.ended, "... and holds the session open");
  pool.send("8888", { type: "kick", userId: 43, reason: "someone else" });
  check(await p.next(CLOSE, 400) === null && !p.ended, "a kick for another player leaves it alone");
  pool.send("8888", { type: "kick", userId: 42, reason: "Removed by a test" });
  const kicked = await p.next(CLOSE);
  check(kicked?.subarray(3).toString("utf8") === "Removed by a test", "a kick closes the player's session with the reason", kicked?.toString("hex"));
  await wait(300);
  check(p.closeCode === 1000 && leftMessages.some((m) => m.userId === 42), "... the WebSocket closes and the main process hears the leave", `${p.closeCode} ${JSON.stringify(leftMessages)}`);
  p.destroy();
  front2.close();
}
{
  // A real place (L.2/L.3): Crossroads' join, as the Node.js server sends it
  // (tools/rust/join-compare.mjs compares it byte for byte).
  check(await within(pool.ready("1818"), 30000, "ready 1818"), "server 1818 (Crossroads) loads");
  const front3 = createServer();
  front3.on("upgrade", (req, socket, head) => pool.proxy("1818", req, socket, head));
  await new Promise((r) => front3.listen(0, "127.0.0.1", r));
  pool.send("1818", { type: "ticket", ticket: "crossroads", entry: { origin: ORIGIN, userId: 1, placeId: 1818, server: "1818", userName: "local", expiresAt: Date.now() + 60000 } });
  await wait(100);
  const p = await within(rawPlayer(front3.address().port, ORIGIN), 5000, "rna player crossroads");
  p.send(bridge(OPEN, 4));
  p.send(bridge(DATA, 4, Buffer.concat([GAME_CHANNEL, rec(Buffer.of(0x90)), rec(Buffer.of(0x92)), rec(ticketPacket(1, "crossroads"))])));
  check((await p.next(OPEN, 5000))?.readUInt32LE(1) === 7, "Crossroads: the ticket is accepted");
  // The reply stream's records, until the completion tags.
  let stream = Buffer.alloc(0);
  const records = [];
  const until = Date.now() + 20000;
  while (Date.now() < until && !records.some((r) => r[0] === 0xf1 && r[1] === 0x72)) {
    const m = await p.next(DATA, 2000, (m) => m.readUInt32LE(1) === 7);
    if (!m) continue;
    stream = Buffer.concat([stream, m.subarray(5)]);
    if (stream.subarray(0, 7).equals(GAME_CHANNEL)) stream = stream.subarray(7);
    while (stream.length >= 4 && stream.length >= 4 + stream.readUInt32BE(0) - 0x80000000) {
      const n = stream.readUInt32BE(0) - 0x80000000;
      records.push(stream.subarray(4, 4 + n));
      stream = stream.subarray(4 + n);
    }
  }
  check(records[0]?.[0] === 0x97 && records[1]?.[0] === 0x81, "... the schema and the globals first", records.slice(0, 2).map((r) => r[0].toString(16)).join(","));
  const batches = records.filter((r) => r[0] === 0xf1 && r[1] === 0x8d);
  // With server scripts (the default), live replication's catch-up (what the scripts built) follows in more batches.
  check(process.env.SERVER_SCRIPTS === "0" ? batches.length === 35 : batches.length >= 35, "... 34 initial-data batches and the character", String(batches.length));
  check(records.some((r) => r[0] === 0xf1 && r[1] === 0x72), "... and the completion tags");
  console.log(`  (${records.length} records, ${records.reduce((n, r) => n + r.length, 0)} bytes)`);
  p.destroy();
  front3.close();
}
{
  // The client's own CLOSE frame ends the session.
  const p = await within(rawPlayer(frontPort, ORIGIN), 5000, "rna player 4");
  p.send(bridge(CLOSE, undefined, Buffer.concat([Buffer.of(0xe8, 0x03), Buffer.from("bye")])));
  await wait(400);
  check(p.closeCode === 1000, "the client's RNA close closes the WebSocket", String(p.closeCode));
  p.destroy();
}

// Shutdown: the process ends.
const exited = new Promise((resolve) => worker.child.once("exit", (code) => resolve(code)));
const t = Date.now();
await pool.shutdown(10000);
const code = await within(exited, 11000, "exit");
check(code === 0, "shutdown ends the process cleanly", `code ${code}`);
console.log(`  (stopped in ${Date.now() - t} ms)`);
front.close();
console.log(failures ? `${failures} FAILED` : "all passed");
process.exit(failures ? 1 : 0);
