// The host PC's HTTP server and WebSocket against hostile requests (server.mjs foreignRequest,
// urlOf, the join's place id checks; gameserver/ws.mjs size caps). Starts its own server:
//   node tools/test-server-hardening.mjs
import { spawn } from "node:child_process";
import { connect } from "node:net";
import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = 18000 + Math.floor(Math.random() * 1000);
let failures = 0;
const check = (ok, what, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${what}${!ok && extra ? ` -- ${extra}` : ""}`); if (!ok) failures++; };

const child = spawn(process.execPath, ["server.mjs"], { cwd: root, env: { ...process.env, PORT: String(port), GAME_PORT: String(port + 1000), GAME_PROCESSES: "0" }, stdio: ["ignore", "pipe", "pipe"] });
let log = "";
child.stdout.on("data", (d) => { log += d; }); child.stderr.on("data", (d) => { log += d; });
for (let i = 0; i < 120 && !/rna ws|game server/.test(log); i++) await new Promise((r) => setTimeout(r, 500));

const raw = (text) => new Promise((resolve) => {
  const socket = connect(port, "127.0.0.1", () => socket.write(text));
  let data = "";
  socket.on("data", (d) => { data += d; if (data.includes("\r\n\r\n")) socket.end(); });
  socket.on("close", () => resolve(data)); socket.on("error", () => resolve(data));
  setTimeout(() => { socket.destroy(); resolve(data); }, 4000);
});
const status = (answer) => Number(/^HTTP\/1\.1 (\d+)/.exec(answer)?.[1] ?? 0);
const alive = async () => status(await raw(`GET /api/state HTTP/1.1\r\nHost: localhost:${port}\r\nConnection: close\r\n\r\n`)) === 200;

check(await alive(), "the server answers on localhost");
check(status(await raw(`GET / HTTP/1.1\r\nHost: a b\r\nConnection: close\r\n\r\n`)) === 400 && await alive(), "a malformed Host header is refused and the server stays up");
check(status(await raw(`GET /api/log HTTP/1.1\r\nHost: evil.example:${port}\r\nConnection: close\r\n\r\n`)) === 403, "a request with another site's Host (DNS rebinding) is refused");
check(status(await raw(`POST /api/shutdown HTTP/1.1\r\nHost: localhost:${port}\r\nOrigin: https://evil.example\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`)) === 403 && await alive(), "another site's page can't shut the server down");
check(status(await raw(`POST /api/log/clear HTTP/1.1\r\nHost: localhost:${port}\r\nOrigin: https://evil.example\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`)) === 403, "another site's page can't clear the log");

const join = (body) => raw(`POST /v1/join-game HTTP/1.1\r\nHost: localhost:${port}\r\nOrigin: http://localhost:${port}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
check(status(await join('{"placeId":"1:2"}')) === 400, `a place id like "1:2" is refused`);
check(status(await join('{"placeId":"abc"}')) === 400, "a place id that is not a number is refused");
check(status(await join('{"placeId":777001}')) === 404, "a place that doesn't exist is refused (no game process is started)");
check(status(await join('{"placeId":1818}')) === 200, "a real place still joins");

// WebSocket frame caps (gameserver/ws.mjs).
const { WebSocket } = await import("../gameserver/ws.mjs");
const fake = () => { const s = new EventEmitter(); s.written = []; s.write = (b) => s.written.push(b); s.end = () => {}; s.destroyed = false; s.destroy = () => { s.destroyed = true; }; return s; };
const sock = fake(); new WebSocket(sock, { socket: { remoteAddress: "x", remotePort: 1 } });
const header = Buffer.alloc(10); header[0] = 0x82; header[1] = 0xff; header.writeBigUInt64BE(2n ** 40n, 2);
sock.emit("data", header);
check(sock.destroyed, "a frame claiming 1 TB closes the connection at once");
const sock2 = fake(); new WebSocket(sock2, { socket: { remoteAddress: "x", remotePort: 1 } });
const piece = Buffer.concat([Buffer.from([0x02, 0x80 | 126, 0xff, 0xff, 0, 0, 0, 0]), Buffer.alloc(0xffff)]); // a first fragment of 64 KB
const more = Buffer.concat([Buffer.from([0x00, 0x80 | 126, 0xff, 0xff, 0, 0, 0, 0]), Buffer.alloc(0xffff)]);
sock2.emit("data", piece);
for (let i = 0; i < 80 && !sock2.destroyed; i++) sock2.emit("data", more);
check(sock2.destroyed, "endless fragments are cut off at 4 MB");

// The variant decoder (gameserver/variant.mjs): deep nesting, and keys that mean something to the scripts.
const { VariantReader, readVariant } = await import("../gameserver/variant.mjs");
const decode = (bytes) => readVariant(new VariantReader(Buffer.from(bytes)), () => null);
const deep = (n) => [...Array(n).fill([0x1e, 1]).flat(), 0x00]; // an array holding an array holding ... nil
let ok = true; try { decode(deep(10)); } catch { ok = false; }
check(ok, "a sensibly nested value decodes");
let refused = false; try { decode(deep(200000)); } catch (e) { refused = /too deep/.test(e.message); }
check(refused, "a value nested 200,000 deep is refused (not a stack overflow)");
const key = (k) => [...Buffer.from([k.length]), ...Buffer.from(k)];
const dict = decode([0x1f, 3, ...key("$i"), 0x09, 1, ...key("__proto__"), 0x09, 1, ...key("ok"), 0x09, 1]);
check(Object.keys(dict).join() === "ok" && Object.getPrototypeOf(dict) === Object.prototype, "a client's dictionary can't carry a $ key or __proto__");

// An ACK that claims a long range (gameserver/raknet.mjs).
const { decodeAck } = await import("../gameserver/raknet.mjs");
const range = Buffer.from([0xc0, 0, 1, 0, 0, 0, 0, 0xff, 0xff, 0xff]); // ACK, one record: range 0 .. 16 million
const t0 = Date.now(); const seqs = decodeAck(range);
check(seqs.seqs.length === 65536 && Date.now() - t0 < 500, "an ACK range of 16 million is cut short", `${(seqs.seqs ?? seqs).length}`);

child.kill();
console.log(failures ? `${failures} FAILED` : "all passed");
process.exit(failures ? 1 : 0);
