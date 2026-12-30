// Reads the build's replication schema (0x97 packet) into class descriptors
// with property and event names. world-replication.mjs keeps its own reader
// for the wire encoder; this one is for the server runtime.
import { readFileSync } from "node:fs";
import { zstdDecompressSync } from "node:zlib";

export function readSchema(packet) {
  const raw = zstdDecompressSync(packet.subarray(9));
  let p = 0;
  const varint = () => {
    let value = 0;
    for (let shift = 0; ; shift += 7) {
      const byte = raw[p++];
      value += (byte & 0x7f) * 2 ** shift;
      if (!(byte & 0x80)) return value;
    }
  };
  const name = () => {
    const length = varint();
    const text = raw.toString("utf8", p, p + length);
    p += length;
    return text;
  };
  if (varint() !== 3) throw new Error("Unexpected schema version");
  p += 8;
  const enumCount = varint();
  for (let i = 0; i < enumCount; i++) {
    name();
    p++;
  }
  const classCount = varint();
  varint();
  varint();
  const classes = new Map();
  for (let id = 0; id < classCount; id++) {
    const className = name();
    const properties = new Map();
    const propertyCount = varint();
    for (let index = 0; index < propertyCount; index++) {
      const propertyName = name();
      const type = raw[p++];
      if (type === 7) p += 2;
      if (type === 60) varint();
      properties.set(propertyName, { index, type });
    }
    p += 2;
    const events = new Set();
    const eventCount = varint();
    for (let e = 0; e < eventCount; e++) {
      events.add(name());
      const argumentCount = varint(); // read before advancing p: `p += 3 * varint()` would drop the varint's own bytes
      p += 3 * argumentCount;
    }
    classes.set(className, { id, properties, events });
  }
  return classes;
}

let cached;
export function loadSchema(build = "version-1ef59424f70d4932") {
  cached ??= readSchema(readFileSync(new URL(`./schema/${build}.bin`, import.meta.url)));
  return cached;
}
