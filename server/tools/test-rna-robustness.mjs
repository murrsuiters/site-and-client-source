// Node.js game server robustness: a control lane record with client id 0xFFFFFFFE (found by the Rust port, L.4) must not throw out of the socket handler; a listener that throws closes only its own session.
//   node tools/test-rna-robustness.mjs
import { EventEmitter } from "node:events";
const { RnaSession, T } = await import("../gameserver/rna.mjs");
const { attachRnaControl } = await import("../gameserver/rna-control.mjs");
class FakeWs extends EventEmitter { constructor() { super(); this.sent = []; this.closed = false; } send(b) { this.sent.push(Buffer.from(b)); } close() { this.closed = true; } }
const frame = (type, id, payload = Buffer.alloc(0)) => { const h = Buffer.alloc(5); h[0] = type; h.writeUInt32LE(id, 1); return Buffer.concat([h, payload]); };
const record = (body) => { const h = Buffer.alloc(4); h.writeUInt32BE(0x80000000 + body.length); return Buffer.concat([h, body]); };
let failures = 0;
const check = (ok, what) => { console.log(`${ok ? "PASS" : "FAIL"} ${what}`); if (!ok) failures++; };
process.on("uncaughtException", (e) => { console.log("FAIL uncaught: " + e.message); process.exit(1); });

const ws = new FakeWs();
const session = new RnaSession(ws, { log: () => {} });
attachRnaControl(session);
const ctrl = Buffer.from([6, 1, 4, 0x63, 0x74, 0x72, 0x6c]);
const bad = Buffer.alloc(10); bad[0] = 2; bad[1] = 4; bad.writeUInt32BE(5, 2); bad.writeUInt32BE(0xfffffffe, 6);
const good = Buffer.alloc(10); good[0] = 2; good[1] = 4; good.writeUInt32BE(3, 2); good.writeUInt32BE(2, 6);
ws.emit("message", frame(T.OPEN, 2), true);
ws.emit("message", frame(T.DATA, 2, Buffer.concat([ctrl, record(bad)])), true);
check(!ws.closed, "client id 0xFFFFFFFE: no throw, session stays open");
const before = ws.sent.length;
ws.emit("message", frame(T.OPEN, 6), true);
ws.emit("message", frame(T.DATA, 6, Buffer.concat([ctrl, record(good)])), true);
check(ws.sent.length > before, "a good lane record on another stream is still answered");

const ws2 = new FakeWs();
const s2 = new RnaSession(ws2, { log: () => {} });
s2.on("streamData", () => { throw new Error("listener bug"); });
ws2.emit("message", frame(T.OPEN, 2), true);
ws2.emit("message", frame(T.DATA, 2, Buffer.from("x")), true);
check(ws2.closed, "a listener that throws closes only its session");
console.log(failures ? `${failures} FAILED` : "all passed");
process.exit(failures ? 1 : 0);
