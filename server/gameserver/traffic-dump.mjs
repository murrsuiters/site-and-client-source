// CLIENT_TRAFFIC_DUMP=<file> appends every inbound client game packet and
// datagram to a binary file for offline analysis (never to the terminal):
//   u8 kind (1 = reliable game packet, 2 = datagram, 3 = raw stream data: u32le stream id + bytes) | f64le ms since start | u32le length | bytes
import { appendFileSync } from "node:fs";

const FILE = process.env.CLIENT_TRAFFIC_DUMP;
const start = Date.now();

export function dumpClientTraffic(kind, payload) {
  if (!FILE) return;
  const head = Buffer.alloc(13);
  head[0] = kind;
  head.writeDoubleLE(Date.now() - start, 1);
  head.writeUInt32LE(payload.length, 9);
  appendFileSync(FILE, Buffer.concat([head, payload]));
}
