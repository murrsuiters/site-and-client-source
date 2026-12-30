// Client physics datagrams (task 1.11), decoded from our own sessions with
// known ground truth (tools/client-scripts/teleport-probe and probe).
//
// Datagram: <lane id> | u16 seq | item. The lane comes from the control-
// stream records (rna-control.mjs); datagrams.mjs emits "physicsDatagram".
// Item 0x1B (the client's own assemblies in our sessions; stock sessions also
// use 0xA1 with a different header, not decoded):
//   1B | u32 clock | u32 (418) | u32 seq | 4 zero bytes | F8, then 01 | u32 instance id
//   | 00 01 | flags | 06 | 4 joint entries | 2 bytes | section byte | position
// Joint entry: 00 (unchanged) or 02 + 4 bytes (angle; see parseCharacterRecord).
// Position: see decodePosition. Verified against known positions: holds at
// (5,20,5), (100,20,50), (-200,40,300), (1000,20,-1000), (30.5,60.25,-7.75),
// the spawn, walking, and resting on parts (ground-probe: exact to ~0.02).
// Rotation and velocity follow the position and are not decoded yet.

/**
 * Position block at `at`: exponent byte E, then the packed axes. Returns
 * { position, length } (length in bytes including E), or null when the
 * layout is not known yet.
 *   range = 2^(E >> 3); sign flags E & 4 (X), E & 2 (Y), E & 1 (Z);
 *   a negative axis is stored as 2^bits - magnitude.
 *   E >> 3 <= 4: 4 bytes, one LE 32-bit word, 10 bits per axis, Z in the
 *                lowest bits, then Y, then X.
 *   5 <= E >> 3 <= 10: 6 bytes, X, Y, Z as u16 LE.
 *   E >> 3 >= 11: 8 bytes, 21 bits per axis (see below).
 */
export function decodePosition(buffer, at) {
  const exponent = buffer[at];
  const e = exponent >> 3;
  const range = 2 ** e;
  const axis = (raw, bits, signBit) => {
    const negative = (exponent & signBit) !== 0;
    const magnitude = (negative ? 2 ** bits - raw : raw) / 2 ** bits * range;
    return negative ? -magnitude : magnitude;
  };
  if (e <= 4) {
    if (at + 5 > buffer.length) return null;
    const word = buffer.readUInt32LE(at + 1);
    const z = word & 0x3ff, y = (word >>> 10) & 0x3ff, x = (word >>> 20) & 0x3ff;
    return { position: [axis(x, 10, 4), axis(y, 10, 2), axis(z, 10, 1)], length: 5 };
  }
  if (e <= 10) {
    if (at + 7 > buffer.length) return null;
    return { position: [0, 1, 2].map((i) => axis(buffer.readUInt16LE(at + 1 + i * 2), 16, [4, 2, 1][i])), length: 7 };
  }
  // e >= 11 (beyond +-1024 studs): 8 bytes, one u64 LE with 21 bits per axis:
  // Y high 11 bits = bits 0-10, X = bits 11-31, Z = bits 32-52, Y low 10 bits
  // = bits 53-62. Verified (far-probe): (1500,20,10), (-2000,30,0),
  // (0,40,3000), (5000,10,-6000), (100,2000,100), (-1100.5,1200.25,1300.75).
  if (at + 9 > buffer.length) return null;
  const word = buffer.readBigUInt64LE(at + 1);
  const field = (offset, width) => Number((word >> BigInt(offset)) & ((1n << BigInt(width)) - 1n));
  const x = field(11, 21), z = field(32, 21), y = (field(0, 11) << 10) | field(53, 10);
  return { position: [axis(x, 21, 4), axis(y, 21, 2), axis(z, 21, 1)], length: 9 };
}

// Record framing inside a 0x1B item (after the 20-byte header and one F8 byte):
//   { 01 <u32 instance id> <record> <ref> } ... 00
// Character record: 00 01 | flags | joint count N (6 for R6) | N joint entries
// (00, or 02 + 4 bytes) | section byte | position | extras | ref, where the
// extras present depend on the section bits (bit clear = present):
//   0x01 rotation (6 bytes), 0x40 linear velocity (5), 0x20 angular velocity (5)
// and ref is 00 (absolute) or 01 <u32 id> (relative to that part: the one the
// character stands on). Other assemblies (e.g. loose parts the client
// simulates) use a different record body; they are skipped by searching for
// the character's record. Large packets arrive fragmented (first byte 0x44/0x45
// after the lane and sequence); their records are searched the same way.
/**
 * Rotation: 6 bytes, three u16 LE fields, a quaternion with its largest
 * component dropped (recomputed as sqrt(1 - others^2), taken positive).
 *   f2 top 2 bits = index of the dropped component (0 x, 1 y, 2 z, 3 w)
 *   the three kept components, in x, y, z, w order, are stored as:
 *     first  -> f0's low 15 bits, signed, / 23170
 *     second -> f2's low 14 bits (signed) * 4 + f0's top bit * 2 + f1's top bit, / 46340
 *     third  -> f1's low 15 bits, signed, / 23170
 * Verified with index 3 (w dropped): X 30, Y 45, Z 60 degrees and
 * CFrame.Angles(20, -70, 10) decode exactly. Other indices follow the same
 * order by assumption (not yet seen in a capture).
 * Returns the 12-number rotation part of a CFrame (r00 r01 r02 r10 ... r22).
 */
export function decodeRotation(buffer, at) {
  const w0 = buffer.readUInt16LE(at), w1 = buffer.readUInt16LE(at + 2), f2 = buffer.readUInt16LE(at + 4);
  const index = f2 >> 14;
  // The first and third components are 15-bit signed (/ 23170): the top bit
  // of each word is not their sign but the second component's two low bits
  // (it is 16 bits, / 46340: 14 in f2, then f0's top bit, then f1's).
  // Checked against the client (rot2-probe): yaw 120 -> w 11585 (0.5),
  // yaw -120 -> 21183 (-0.5 as 15 bits), yaw 150 + pitch 20 -> 1041, -1943,
  // 5905 (x 0.0449, z -0.1677, w 0.2549). Read as int16, every negative
  // component came out as a large positive one (and 0x8000 as -1.41):
  // relayed characters turned over on the other players' screens.
  const s15 = (w) => { const v = w & 0x7fff; return v >= 0x4000 ? v - 0x8000 : v; };
  const low = f2 & 0x3fff;
  const second = (((low >= 0x2000 ? low - 0x4000 : low) * 4) + ((w0 >> 15) << 1) + (w1 >> 15)) / 46340;
  const kept = [s15(w0) / 23170, second, s15(w1) / 23170];
  const q = [0, 0, 0, 0];
  let k = 0;
  for (let i = 0; i < 4; i++) if (i !== index) q[i] = kept[k++];
  q[index] = Math.sqrt(Math.max(0, 1 - kept.reduce((sum, v) => sum + v * v, 0)));
  const [x, y, z, w] = q;
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)
  ];
}

/**
 * Linear or angular velocity: 5 bytes. Byte 0: high nibble h gives the range
 * 2^(h - 1); low nibble = Z's low 4 bits. Then a u32 LE word: X = bits 20-31,
 * Y = bits 8-19, Z's high 8 bits = bits 0-7. Each axis is a signed 12-bit
 * value / 2048 * range. Verified (vel-probe): (10,0,0), (0,20,0), (0,0,-30),
 * (5,-7,3), (60,0,-45) linear and (0,2,0), (1.5,0,-0.5) angular.
 */
export function decodeVector5(buffer, at) {
  const head = buffer[at];
  const range = 2 ** ((head >> 4) - 1);
  const word = buffer.readUInt32LE(at + 1);
  const s12 = (v) => (v >= 0x800 ? v - 0x1000 : v);
  const x = s12(word >>> 20), y = s12((word >>> 8) & 0xfff), z = s12(((word & 0xff) << 4) | (head & 0x0f));
  return [x, y, z].map((v) => v / 2048 * range);
}

// Built-in orientations (section low nibble), verified with rot-probe holds.
// Other codes appear (e.g. on building parts) but aren't mapped yet.
const ORIENTATION_CODES = {
  1: [1, 0, 0, 0, 1, 0, 0, 0, 1], // identity
  6: [0, 0, 1, 0, 1, 0, -1, 0, 0], // Y +90
  10: [0, 0, -1, 0, 1, 0, 1, 0, 0], // Y -90
  13: [-1, 0, 0, 0, 1, 0, 0, 0, -1] // Y 180
};

/**
 * One assembly record, starting at its 00 01 (after "01 <u32 id>"):
 *   00 01 | flags | [joint count N | N joint entries]  (absent when flags & 0x40)
 *   | section | position | [rotation] | [velocity] | [angular velocity] | ref
 * section low nibble 0: a 6-byte quaternion follows; otherwise a built-in
 *   orientation code with no bytes (ORIENTATION_CODES: 1 identity, 6 Y+90,
 *   10 Y-90, 13 Y180, verified; other codes not mapped yet).
 * section 0x40 set: no linear velocity; 0x20 set: no angular velocity.
 * Velocities are 5 bytes (decodeVector5), or 3 bytes when flags & 0x40
 * (compact form, not decoded). ref: 00, or 01 <u32 id> (position relative to
 * that part). Characters use flags 0x2x with N = 6 (R6); loose parts 0x20
 * (N = 0) or 0x60 (no joint list, compact velocities).
 * Verified on 1,900+ records: every packet in a regression session parses to
 * its end.
 */
export function parseCharacterRecord(buffer, at) {
  let o = at;
  if (buffer[o] !== 0x00 || buffer[o + 1] !== 0x01) return null;
  o += 2;
  const flags = buffer[o++];
  const joints = [];
  if (!(flags & 0x40)) {
    const count = buffer[o++];
    if (count > 16) return null;
    for (let i = 0; i < count; i++) {
      // 02 + u32 LE: low 10 bits = signed angle in units of pi/1024 (checked
      // against the probe's shoulder angle while walking); top 2 bits were
      // always 11, bits 10-29 always 0. Order in an R6 rig: two shoulders, two
      // hips, then two joints that never changed (likely neck and root joint);
      // which of each pair is left or right is not established yet.
      if (buffer[o] === 2) {
        if (o + 5 > buffer.length) return null;
        const raw = buffer.readUInt32LE(o + 1) & 0x3ff;
        joints.push((raw >= 512 ? raw - 1024 : raw) * Math.PI / 1024);
        o += 5;
      } else if (buffer[o] === 0) { joints.push(null); o += 1; }
      else return null;
    }
  }
  const section = buffer[o++];
  const decoded = decodePosition(buffer, o);
  if (!decoded) return null;
  o += decoded.length;
  let rotation = null;
  const orientationCode = section & 0x0f;
  if (orientationCode === 0) { if (o + 6 > buffer.length) return null; rotation = decodeRotation(buffer, o); o += 6; }
  else rotation = ORIENTATION_CODES[orientationCode] ?? null; // null: unknown code, rotation unchanged
  const compact = (flags & 0x40) !== 0;
  let velocity = null, angularVelocity = null;
  const size = compact ? 3 : 5;
  if (!(section & 0x40)) { if (o + size > buffer.length) return null; if (!compact) velocity = decodeVector5(buffer, o); o += size; }
  if (!(section & 0x20)) { if (o + size > buffer.length) return null; if (!compact) angularVelocity = decodeVector5(buffer, o); o += size; }
  let relativeTo = null;
  if (buffer[o] === 1) { if (o + 5 > buffer.length) return null; relativeTo = buffer.readUInt32LE(o + 1); o += 5; }
  else if (buffer[o] === 0) o += 1;
  else return null;
  return { flags, section, joints, position: decoded.position, rotation, orientationCode, velocity, angularVelocity, relativeTo, end: o };
}

/**
 * All assembly records in a reassembled physics packet: the 20-byte 0x1B
 * header, F8, then one or more lists { 01 <u32 id> <record> } ... 00.
 * Returns [{ id, ...record }] (stops at the first record it can't parse).
 */
export function parsePhysicsRecords(datagram) {
  const out = [];
  if (datagram.length < 22 || datagram[3] !== 0x1b || datagram[20] !== 0xf8) return out;
  let q = 21;
  while (q < datagram.length) {
    if (datagram[q] === 0 && datagram[q + 1] === 1) { q++; continue; } // next list
    if (datagram[q] !== 1 || q + 5 > datagram.length) break;
    const id = datagram.readUInt32LE(q + 1);
    const record = parseCharacterRecord(datagram, q + 5);
    if (!record) break;
    out.push({ id, ...record });
    q = record.end;
  }
  return out;
}

/**
 * Finds and parses the record for `rootId` (the character's HumanoidRootPart)
 * in a physics datagram. Without rootId, the first record of an unfragmented
 * 0x1B item is used. Returns { id, position, relativeTo, ... } or null.
 */
export function parsePhysicsDatagram(datagram, rootId = null) {
  if (rootId === null) {
    if (datagram.length < 28 || datagram[3] !== 0x1b || datagram[20] !== 0xf8 || datagram[21] !== 0x01) return null;
    const id = datagram.readUInt32LE(22);
    const record = parseCharacterRecord(datagram, 26);
    return record ? { id, ...record } : null;
  }
  const walked = parsePhysicsRecords(datagram).filter((r) => r.id === rootId);
  if (walked.length) return walked.at(-1);
  const marker = Buffer.alloc(7);
  marker[0] = 1;
  marker.writeUInt32LE(rootId, 1);
  marker[5] = 0; marker[6] = 1;
  let found = null;
  for (let at = datagram.indexOf(marker); at >= 0; at = datagram.indexOf(marker, at + 1)) {
    const record = parseCharacterRecord(datagram, at + 5);
    if (record) found = { id: rootId, ...record };
  }
  return found;
}

/** Rotation (9 numbers) relative to a part's CFrame, in world space. */
export function rotationToWorld(rotation, cframe) {
  if (!rotation || !cframe) return rotation;
  const a = cframe.slice(3, 12), b = rotation, out = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) out.push(a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c]);
  return out;
}

/** cframe: [x, y, z, r00, r01, r02, r10, r11, r12, r20, r21, r22] (place-file order). */
export function toWorld(position, cframe) {
  if (!cframe) return position;
  const [x, y, z, r00, r01, r02, r10, r11, r12, r20, r21, r22] = cframe;
  const [a, b, c] = position;
  return [x + r00 * a + r01 * b + r02 * c, y + r10 * a + r11 * b + r12 * c, z + r20 * a + r21 * b + r22 * c];
}

// ---------------------------------------------------------------------------
// Encoders (server -> client physics, item 8). Inverses of the decoders above.

/** Position block: exponent byte + packed axes (smallest range that fits). */
export function encodePosition(position) {
  const max = Math.max(...position.map(Math.abs), 1e-6);
  let e = Math.max(1, Math.ceil(Math.log2(max * 1.0001)));
  if (e > 31) throw new Error("position out of range");
  const range = 2 ** e;
  const bits = e <= 4 ? 10 : e <= 10 ? 16 : 21;
  const signs = (position[0] < 0 ? 4 : 0) | (position[1] < 0 ? 2 : 0) | (position[2] < 0 ? 1 : 0);
  const raw = position.map((v) => {
    const r = Math.min(2 ** bits - 1, Math.round(Math.abs(v) / range * 2 ** bits));
    return v < 0 ? (2 ** bits - r) % 2 ** bits : r;
  });
  const head = Buffer.of((e << 3) | signs);
  if (bits === 10) {
    const word = Buffer.alloc(4);
    word.writeUInt32LE(((raw[0] << 20) | (raw[1] << 10) | raw[2]) >>> 0);
    return Buffer.concat([head, word]);
  }
  if (bits === 16) {
    const out = Buffer.alloc(6);
    raw.forEach((r, i) => out.writeUInt16LE(r, i * 2));
    return Buffer.concat([head, out]);
  }
  const [x, y, z] = raw.map(BigInt);
  const word = (y >> 10n) | (x << 11n) | (z << 32n) | ((y & 0x3ffn) << 53n);
  const out = Buffer.alloc(8);
  out.writeBigUInt64LE(word);
  return Buffer.concat([head, out]);
}

/** Rotation matrix (9 numbers) -> 6-byte smallest-three quaternion. */
export function encodeRotation(m) {
  const [r00, r01, r02, r10, r11, r12, r20, r21, r22] = m;
  let x, y, z, w;
  const trace = r00 + r11 + r22;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    w = s / 4; x = (r21 - r12) / s; y = (r02 - r20) / s; z = (r10 - r01) / s;
  } else if (r00 > r11 && r00 > r22) {
    const s = Math.sqrt(1 + r00 - r11 - r22) * 2;
    w = (r21 - r12) / s; x = s / 4; y = (r01 + r10) / s; z = (r02 + r20) / s;
  } else if (r11 > r22) {
    const s = Math.sqrt(1 + r11 - r00 - r22) * 2;
    w = (r02 - r20) / s; x = (r01 + r10) / s; y = s / 4; z = (r12 + r21) / s;
  } else {
    const s = Math.sqrt(1 + r22 - r00 - r11) * 2;
    w = (r10 - r01) / s; x = (r02 + r20) / s; y = (r12 + r21) / s; z = s / 4;
  }
  let q = [x, y, z, w];
  const index = q.reduce((best, v, i) => (Math.abs(v) > Math.abs(q[best]) ? i : best), 3);
  if (q[index] < 0) q = q.map((v) => -v);
  const kept = q.filter((_, i) => i !== index);
  const out = Buffer.alloc(6);
  // decodeRotation's layout: 15-bit first and third, a 16-bit second split
  // over f2's low 14 bits and the top bits of f0 and f1.
  const first = Math.max(-16384, Math.min(16383, Math.round(kept[0] * 23170))) & 0x7fff;
  const third = Math.max(-16384, Math.min(16383, Math.round(kept[2] * 23170))) & 0x7fff;
  const second = Math.max(-32768, Math.min(32767, Math.round(kept[1] * 46340))) & 0xffff;
  out.writeUInt16LE(first | ((second >> 1) & 1) << 15, 0);
  out.writeUInt16LE(third | (second & 1) << 15, 2);
  out.writeUInt16LE((index << 14) | (second >> 2), 4);
  return out;
}

/** Velocity (3 numbers) -> 5 bytes (decodeVector5's format). */
export function encodeVector5(v) {
  const max = Math.max(...v.map(Math.abs), 1e-6);
  const h = Math.min(15, Math.max(1, Math.ceil(Math.log2(max * 1.0001)) + 1));
  const range = 2 ** (h - 1);
  const q = v.map((c) => Math.max(-2048, Math.min(2047, Math.round(c / range * 2048))) & 0xfff);
  const out = Buffer.alloc(5);
  out[0] = (h << 4) | (q[2] & 0x0f);
  out.writeUInt32LE(((q[0] << 20) | (q[1] << 8) | (q[2] >> 4)) >>> 0, 1);
  return out;
}

/**
 * One assembly record (without the leading 01 <u32 id>):
 * { flags = 0x20, position, rotation?, velocity?, angularVelocity?, relativeTo? }
 */
export function encodeRecord({ flags = 0x20, position, rotation = null, velocity = null, angularVelocity = null, relativeTo = null }) {
  let section = 0;
  if (!rotation) section |= 0x01; // built-in identity
  if (!velocity) section |= 0x40;
  if (!angularVelocity) section |= 0x20;
  const parts = [Buffer.of(0x00, 0x01, flags, 0x00, section), encodePosition(position)];
  if (rotation) parts.push(encodeRotation(rotation));
  if (velocity) parts.push(encodeVector5(velocity));
  if (angularVelocity) parts.push(encodeVector5(angularVelocity));
  if (relativeTo) { const ref = Buffer.alloc(5); ref[0] = 1; ref.writeUInt32LE(relativeTo, 1); parts.push(ref); }
  else parts.push(Buffer.of(0));
  return Buffer.concat(parts);
}

/** A 0x1B physics item: header + one list of { id, record } + 00. */
export function encodePhysicsItem(records, { clock, seq }) {
  // 1B | u32 clock | u32 418 | u32 seq | 4 zero bytes | F8 (18 bytes; F8 at
  // datagram byte 20 after the 3-byte lane/seq/length prefix).
  const head = Buffer.alloc(18);
  head[0] = 0x1b;
  head.writeUInt32LE(clock >>> 0, 1);
  head.writeUInt32LE(418, 5);
  head.writeUInt32LE(seq >>> 0, 9);
  head[17] = 0xf8;
  const body = [];
  for (const { id, ...record } of records) {
    const marker = Buffer.alloc(5); marker[0] = 1; marker.writeUInt32LE(id, 1);
    body.push(marker, encodeRecord(record));
  }
  return Buffer.concat([head, ...body, Buffer.of(0)]);
}

/**
 * Server -> client physics as the stock server sends it: item 0xA1 (seen in
 * stock captures; the client rejects our 0x1B items from a server with "Read
 * past end"). Layout, from the stock capture:
 *   A1 | u32 step | u32 1 | i32 clock offset (0x7FFFFFFF until known) | u32 1 |
 *   u8 1 | u32 instance id | u16 class id | u16 3 | u16 4 | u32 0 | u16 0 |
 *   u16 payload length | payload
 * The payload is a record body without joints or ref: section | position |
 * [rotation] | [velocity] | [angular velocity] (the stock payload
 * 60 | 21 80fd1018 | 1d0003 80ccff is section 0x60, a 10-bit position and a
 * rotation).
 */
export function encodeA1Item({ step, id, classId, position, rotation = null, velocity = null, angularVelocity = null, clockOffset = 0x7fffffff }) {
  let section = 0;
  if (!rotation) section |= 0x01;
  if (!velocity) section |= 0x40;
  if (!angularVelocity) section |= 0x20;
  const payload = Buffer.concat([Buffer.of(section), encodePosition(position),
    ...(rotation ? [encodeRotation(rotation)] : []), ...(velocity ? [encodeVector5(velocity)] : []),
    ...(angularVelocity ? [encodeVector5(angularVelocity)] : [])]);
  const head = Buffer.alloc(36);
  head[0] = 0xa1;
  head.writeUInt32LE(step >>> 0, 1);
  head.writeUInt32LE(1, 5);
  head.writeInt32LE(clockOffset, 9);
  head.writeUInt32LE(1, 13);
  head[17] = 1;
  head.writeUInt32LE(id, 18);
  head.writeUInt16LE(classId, 22); // the instance's class id in this server's schema (stock: 373 = Part)
  head.writeUInt16LE(3, 24);
  head.writeUInt16LE(4, 26);
  head.writeUInt32LE(0, 28);
  head.writeUInt16LE(0, 32);
  head.writeUInt16LE(payload.length, 34);
  return Buffer.concat([head, payload]);
}
