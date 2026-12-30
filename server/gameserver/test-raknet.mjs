// RakNet transport test: handshake, ordered delivery, split reassembly, both
// directions, and unconnected ping.
//
//   node gameserver/test-raknet.mjs

import assert from "node:assert/strict";
import { RakNetServer, RakNetClient, Reliability, ID, MAGIC, encodeAck, decodeAck } from "./raknet.mjs";

const verbose = process.argv.includes("-v");
const log = verbose ? (line) => console.log("   " + line) : () => {};

const wait = (fn, timeout = 5000) =>
  new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      if (fn()) return resolve();
      if (Date.now() - started > timeout) return reject(new Error("timeout"));
      setTimeout(tick, 10);
    };
    tick();
  });

const results = [];
const check = (name, fn) => {
  try {
    fn();
    results.push({ name, ok: true });
    console.log(`ok   ${name}`);
  } catch (err) {
    results.push({ name, ok: false, err });
    console.log(`FAIL ${name}: ${err.message}`);
  }
};

// ack codec
check("ack round trip", () => {
  const buf = encodeAck([1, 2, 3, 9, 10]);
  const { seqs, isNak } = decodeAck(buf);
  assert.equal(isNak, false);
  assert.deepEqual(seqs, [1, 2, 3, 9, 10]);
});

const server = new RakNetServer({ port: 0, log });
await server.listen();
console.log(`server on udp 127.0.0.1:${server.port}`);

const serverGot = [];
server.on("packet", (data) => serverGot.push(Buffer.from(data)));

const client = new RakNetClient({ host: "127.0.0.1", port: server.port, log });
const clientGot = [];
client.on("packet", (data) => clientGot.push(Buffer.from(data)));

await client.connect();
check("handshake completes", () => assert.equal(client.connected, true));
check("server sees the connection", () => assert.equal(server.connected, true));

// 1. small ordered packet
client.send(Buffer.from("hello world"), Reliability.RELIABLE_ORDERED, 0);
await wait(() => serverGot.length >= 1);
check("small ordered packet arrives", () => assert.equal(serverGot[0].toString(), "hello world"));

// 2. packet large enough to split
const big = Buffer.alloc(20000);
for (let i = 0; i < big.length; i++) big[i] = i & 0xff;
client.send(big, Reliability.RELIABLE_ORDERED, 0);
await wait(() => serverGot.length >= 2);
check("split packet reassembles", () => {
  assert.equal(serverGot[1].length, big.length);
  assert.ok(serverGot[1].equals(big), "split payload differs");
});

// 3. ordering across several sends
for (let i = 0; i < 5; i++) client.send(Buffer.from([0xa0 + i]), Reliability.RELIABLE_ORDERED, 0);
await wait(() => serverGot.length >= 7);
check("ordered delivery", () => {
  const tail = serverGot.slice(2).map((b) => b[0]);
  assert.deepEqual(tail, [0xa0, 0xa1, 0xa2, 0xa3, 0xa4]);
});

// 4. unreliable still arrives on a healthy link
client.send(Buffer.from("unreliable"), Reliability.UNRELIABLE, 0);
await wait(() => serverGot.length >= 8);
check("unreliable packet arrives", () => assert.equal(serverGot[7].toString(), "unreliable"));

// 5. server -> client
server.send(Buffer.from("from-server"), Reliability.RELIABLE_ORDERED, 0);
await wait(() => clientGot.length >= 1);
check("server to client", () => assert.equal(clientGot[0].toString(), "from-server"));

// 6. a large reply
server.send(big, Reliability.RELIABLE_ORDERED, 0);
await wait(() => clientGot.length >= 2);
check("server to client split", () => assert.ok(clientGot[1].equals(big)));

// 7. unconnected ping
const { createSocket } = await import("node:dgram");
const ping = createSocket("udp4");
const pong = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("no pong")), 2000);
  ping.on("message", (msg) => {
    clearTimeout(timer);
    resolve(msg);
  });
  const payload = Buffer.alloc(9);
  payload[0] = ID.UNCONNECTED_PING;
  payload.writeBigUInt64BE(BigInt(Date.now()), 1);
  ping.send(payload, server.port, "127.0.0.1");
});
ping.close();
check("unconnected ping -> pong", () => {
  assert.equal(pong[0], ID.UNCONNECTED_PONG);
  assert.ok(pong.subarray(17, 33).equals(MAGIC), "magic missing in pong");
});

check("no retransmits needed on loopback", () => assert.equal(server.stats.retransmits + client.stats.retransmits, 0));

client.close();
server.close();

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
