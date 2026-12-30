// Memory of the Rust game server's process with many RNA sessions open
// (per-session memory kept small). Starts the process
// through the real server pool, opens N sessions through its proxy, each
// with the client's control streams, a game channel with protocol sync
// and place verification, and datagram pings, keeps them open a few
// seconds, and reads the process's memory (stats) before and after.
//
//   node tools/rust/net-load.mjs [--sessions 500]
import { createServer } from "node:http";
import { connect } from "node:net";
import { randomBytes } from "node:crypto";

process.env.GAME_ENGINE = "rust";
const { createServerPool } = await import("../../gameserver/server-pool.mjs");
const args = process.argv.slice(2);
const N = Number(args[args.indexOf("--sessions") + 1] || 500);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const u32le = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; };
const u32be = (v) => { const b = Buffer.alloc(4); b.writeUInt32BE(v >>> 0); return b; };
const rec = (body) => Buffer.concat([u32be(0x80000000 + body.length), body]);
const bridge = (type, id, payload = Buffer.alloc(0)) => Buffer.concat([Buffer.of(type), id === undefined ? Buffer.alloc(0) : u32le(id), payload]);
function frame(payload) {
  const mask = randomBytes(4), body = Buffer.from(payload);
  for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
  const head = body.length < 126 ? Buffer.of(0x82, 0x80 | body.length) : Buffer.of(0x82, 0x80 | 126, body.length >> 8, body.length & 0xff);
  return Buffer.concat([head, mask, body]);
}

const pool = createServerPool({ entry: "gameserver/game-worker.mjs", log: () => {} });
await pool.ready("7777");
const worker = pool.workerOfRoute(pool.routeOf("7777"));
const front = createServer();
front.on("upgrade", (req, socket, head) => pool.proxy("7777", req, socket, head));
await new Promise((r) => front.listen(0, "127.0.0.1", r));
const memory = async () => { pool.send("7777", { type: "gc" }); await wait(400); return pool.list().find((s) => s.server === "7777")?.memoryMb; };
const before = await memory();

const sockets = [];
let received = 0;
for (let i = 0; i < N; i++) {
  const socket = connect(front.address().port, "127.0.0.1");
  socket.on("error", () => {});
  socket.on("data", (d) => { received += d.length; });
  await new Promise((r) => socket.once("connect", r));
  socket.write(`GET /rna HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\nOrigin: http://localhost:8080\r\n\r\n`);
  await wait(2);
  socket.write(frame(bridge(1, 0)));
  socket.write(frame(bridge(2, 0, Buffer.concat([Buffer.of(6, 1, 4), Buffer.from("ctrl"), rec(Buffer.of(0, 0)), rec(Buffer.concat([Buffer.of(2, 4), u32be(3), u32be(2)])), rec(Buffer.concat([Buffer.of(2, 4), u32be(5), u32be(6)]))]))));
  socket.write(frame(bridge(1, 4)));
  socket.write(frame(bridge(2, 4, Buffer.concat([Buffer.of(6, 1, 4, 0, 0, 0, 1), rec(Buffer.concat([Buffer.of(0x90), randomBytes(400)])), rec(Buffer.of(0x92, 1, 2, 3))]))));
  socket.write(frame(bridge(5, undefined, Buffer.concat([Buffer.of(2, 1, 0, 0xf1, 0x14, 0x10), randomBytes(26)]))));
  sockets.push(socket);
}
await wait(3000);
const during = await memory();
for (const s of sockets) s.destroy();
await wait(1000);
const after = await memory();
console.log(`${N} sessions: ${before} MB before, ${during} MB with them open (${((during - before) * 1024 / N).toFixed(1)} KB a session), ${after} MB after they left; ${(received / 1024).toFixed(0)} KB sent to them`);
await pool.shutdown(10000);
front.close();
process.exit(0);
