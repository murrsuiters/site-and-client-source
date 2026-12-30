// Script delivery policy and the wire form of the protected `Source` field
// (schema type 47), as established against build version-1ef59424f70d4932.
//
// What the client accepts (verified headless):
//   1. In the instance record, Source (type 47) is a 16-byte key:
//      BLAKE2b with a 16-byte digest of the content.
//   2. The content follows the records in the same decompressed initial-data
//      block as a shared-string dictionary entry:
//        key[16] | u8 0 (new content) | varint length | content
//   3. The content is Luau bytecode with every opcode byte encoded as
//      (op * 227) mod 256, wrapped in the RSB1 envelope:
//        "RSB1" | u32le size | zstd(bytecode), XOR-keyed with XXH32(plain, 42).
//      The client's loader accepts bytecode versions 3..14, type versions 1..3.
//   4. TRAILER: bytecode of 256 bytes or more carries a 24-byte trailer
//      (see bytecodeTrailer). With BYTECODE_TRAILER=0 it is not sent, and
//      compiled mode leaves Source out for scripts over CLIENT_BYTECODE_LIMIT.
//
// SCRIPT_SOURCE selects what is sent:
//   omit      never send Source. Scripts replicate as metadata only.
//   compiled  (default when tools/rbxcompile exists) compile and send the
//             client format above, leaving out scripts over the size limit.
//             BYTECODE_ENCODE=0 skips opcode encoding, BYTECODE_ENVELOPE=raw skips
//             RSB1, BYTECODE_ZSTD=raw uses stored zstd blocks, BYTECODE_HEX sends
//             fixed bytecode bytes instead of compiling (loader experiments).
//   probe | empty | text | bytecode   earlier experiments, kept for comparison.
// SCRIPT_SOURCE_ONLY=Canary limits Source to the named scripts.

import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { blake2b, blake3, xxhash128, xxhash3 } from "hash-wasm";
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { zstdCompressSync, constants as zlibConstants } from "node:zlib";
import { Writer } from "./protocol.mjs";

// Default: compiled when tools/rbxcompile is built, so the small client
// scripts (tools/client-scripts) run; otherwise omit.
export const SCRIPT_SOURCE = process.env.SCRIPT_SOURCE ||
  (existsSync(new URL(`../tools/rbxcompile/rbxcompile${process.platform === "win32" ? ".exe" : ""}`, import.meta.url)) ? "compiled" : "omit");
// Which type-47 property carries the payload (experiments): source or cachedremotesource.
export const SCRIPT_SOURCE_FIELD = (process.env.SCRIPT_SOURCE_FIELD || "source").toLowerCase();
// Comma-separated script names that may carry Source (experiments); empty = all client scripts.
const SCRIPT_SOURCE_ONLY = new Set((process.env.SCRIPT_SOURCE_ONLY || "").split(",").filter(Boolean));

const RUN_CONTEXT_CLIENT = 2;
const BYTECODE_DIR = new URL("../vendor/bytecode/", import.meta.url);

/** True when the client may receive this script's executable content. */
export function isClientScript(instance) {
  if (instance.ClassName === "LocalScript" || instance.ClassName === "ModuleScript") return true;
  if (instance.ClassName === "Script") return Number(instance.Properties?.RunContext?.value) === RUN_CONTEXT_CLIENT;
  return false;
}

export function sourceText(instance) {
  const value = instance.Properties?.Source?.value;
  return typeof value === "string" ? value : "";
}

export function payloadFor(instance) {
  const text = sourceText(instance);
  switch (SCRIPT_SOURCE) {
    case "probe":
      return Buffer.concat([Buffer.of(0), Buffer.from(`SOURCE-PROBE ${instance.Properties?.Name?.value ?? "?"}`)]);
    case "empty":
      return Buffer.alloc(0);
    case "text":
      return Buffer.from(text, "utf8");
    case "bytecode": {
      const hash = createHash("sha256").update(text).digest("hex");
      const file = new URL(`${hash}.luauc`, BYTECODE_DIR);
      return existsSync(file) ? readFileSync(file) : null;
    }
    case "compiled":
      return checkedClientBytecode(instance, text);
    default:
      return null;
  }
}

/**
 * Encoded type-47 value for a script instance, or null to leave the field out.
 * Server scripts always return null: their content never leaves the host.
 *
 * Wire format (read from the client: decoder func 10243 case 47 -> 9649,
 * dictionary parser 9627): the property value is the 16-byte BLAKE2b key of the
 * content. The content itself travels as a shared-string dictionary entry
 * appended after the records of the same decompressed initial-data block:
 *   key[16] | u8 marker (0 = new content) | varint length | content
 * `shared` collects { key, payload } so the batch builder can append entries.
 */
export function encodeScriptSource(instance, shared) {
  if (!isClientScript(instance)) return null;
  if (SCRIPT_SOURCE_ONLY.size && !SCRIPT_SOURCE_ONLY.has(instance.Properties?.Name?.value)) return null;
  const payload = payloadFor(instance);
  if (payload === null) return null;
  const key = sharedStringKey(payload);
  shared?.push({ key, payload });
  return key;
}

// Marker byte after the MD5: 0 = new content (1 = "new string with sender id", rejected
// by the client as an unknown echo sender; 2+ = unknown format).
const SHARED_MARKER = Number(process.env.SHARED_MARKER ?? 0);

// 16-byte key the client recomputes over the content: BLAKE2b with a 16-byte
// digest (confirmed: the client accepts it; md5/sha*/blake3/xxh128 are rejected
// with "Invalid shared string data"). SHARED_HASH overrides it for experiments.
const SHARED_HASH = process.env.SHARED_HASH || "blake2b-128";
const WASM_HASHES = {
  "blake2b-128": (data) => blake2b(data, 128),
  "blake3-128": (data) => blake3(data, 128),
  xxh128: (data) => xxhash128(data),
  "xxh3-64x2": async (data) => (await xxhash3(data)).repeat(2)
};
// hash-wasm is async; keys are precomputed by prepareSharedKeys() before encoding.
const precomputed = new Map();
export async function prepareSharedKeys(payloads) {
  const fn = WASM_HASHES[SHARED_HASH];
  if (!fn) return;
  for (const payload of payloads) precomputed.set(payload.toString("latin1"), Buffer.from(await fn(payload), "hex"));
}
/** Whether a shared string's key is ready (prepareSharedKeys), or needs none (a synchronous hash). */
export function sharedKeyReady(payload) {
  return !WASM_HASHES[SHARED_HASH] || precomputed.has(payload.toString("latin1"));
}
export function sharedStringKey(payload) {
  if (WASM_HASHES[SHARED_HASH]) {
    const key = precomputed.get(payload.toString("latin1"));
    if (!key) throw new Error("shared string key was not prepared");
    return key;
  }
  return createHash(SHARED_HASH).update(payload).digest().subarray(0, 16);
}

// A client script that a server script makes after startup (GOATED(ECH)'s
// animation handler clones a LocalScript from ServerScriptService into each
// PlayerGui) has no prepared key: live replication waits for
// prepareScriptKey() before sending it, or it would go without its Source.
// `instance` needs ClassName, Properties.Source and (for a Script) RunContext.
function scriptPayload(instance) {
  if (!isClientScript(instance)) return null;
  if (SCRIPT_SOURCE !== "compiled") return payloadFor(instance);
  try { return clientBytecode(sourceText(instance)); } catch { return null; } // payloadFor without its size report
}
/** Whether the script's content key is ready (true when it carries no content). */
export function scriptKeyReady(instance) {
  const payload = scriptPayload(instance);
  return !payload || !WASM_HASHES[SHARED_HASH] || precomputed.has(payload.toString("latin1"));
}
export async function prepareScriptKey(instance) {
  const payload = scriptPayload(instance);
  if (payload) await prepareSharedKeys([payload]);
}

/** One shared-string dictionary entry carrying new content. */
export function sharedStringEntry({ key, payload }) {
  return Buffer.concat([key, Buffer.of(SHARED_MARKER), varint(payload.length), payload]);
}

function varint(value) {
  const bytes = [];
  do {
    let byte = value & 0x7f;
    value >>>= 7;
    if (value) byte |= 0x80;
    bytes.push(byte);
  } while (value);
  return Buffer.from(bytes);
}

/** Source for the client-side canary used by the delivery experiments. */
export const CANARY_SOURCE = `print("[canary] ReplicatedFirst LocalScript is running")
local part = Instance.new("Part")
part.Name = "CanaryMarker"
part.Anchored = true
part.Size = Vector3.new(8, 8, 8)
part.Material = Enum.Material.Neon
part.Color = Color3.fromRGB(255, 0, 255)
local camera = workspace.CurrentCamera
part.CFrame = camera.CFrame * CFrame.new(0, 0, -20)
part.Parent = workspace
`;

export { Writer };

// ---------------------------------------------------------------------------
// Client bytecode: Luau bytecode with opcodes encoded (op * 227), wrapped in the
// RSB1 envelope: "RSB1" | u32le size | zstd(bytecode), XOR-keyed with
// XXH32(plain, seed 42): byte i ^= key[i % 4] + i * 41.

const COMPILER = new URL(`../tools/rbxcompile/rbxcompile${process.platform === "win32" ? ".exe" : ""}`, import.meta.url);
const BYTECODE_ENCODE = process.env.BYTECODE_ENCODE !== "0";
const BYTECODE_ENVELOPE = process.env.BYTECODE_ENVELOPE || "rsb1";
const compiled = new Map();

export function compileLuau(source, { encode = BYTECODE_ENCODE } = {}) {
  const key = `${encode}:${source}`;
  if (!compiled.has(key)) {
    let bytecode;
    try {
      // Debug level 0 by default: line info and local names cost bytes the
      // 256-byte client limit cannot spare. BYTECODE_DEBUG=1 restores them.
      const flags = [...(encode ? [] : ["--raw"]), `-g${process.env.BYTECODE_DEBUG ?? 0}`];
      bytecode = execFileSync(fileURLToPath(COMPILER), flags, { input: source, maxBuffer: 64 << 20 });
    } catch (error) {
      const out = error.stdout ?? Buffer.alloc(0);
      throw new Error(`Luau compile failed: ${out.subarray(1).toString() || error.message}`);
    }
    compiled.set(key, bytecode);
  }
  return compiled.get(key);
}

export function rsb1Envelope(bytecode, variant = BYTECODE_ENVELOPE) {
  const header = Buffer.alloc(8);
  header.write("RSB1", 0, "latin1");
  // RSB1_DECLARED_SIZE overrides the declared size (experiments only).
  header.writeUInt32LE(Number(process.env.RSB1_DECLARED_SIZE || bytecode.length), 4);
  const plain = Buffer.concat([header, ZSTD_MODE === "raw" ? zstdStored(bytecode)
    : zstdCompressSync(bytecode, { params: { [zlibConstants.ZSTD_c_compressionLevel]: Number(process.env.BYTECODE_ZSTD_LEVEL || 3) } })]);
  if (variant === "rsb1-plain") return plain;
  const key = variant === "rsb1-zstdhash" ? xxh32(plain.subarray(8), 42) : xxh32(plain, 42);
  const keyBytes = [key & 0xff, (key >>> 8) & 0xff, (key >>> 16) & 0xff, key >>> 24];
  const out = Buffer.alloc(plain.length);
  for (let i = 0; i < plain.length; i++) out[i] = plain[i] ^ ((keyBytes[i % 4] + i * 41) & 0xff);
  return out;
}

const ZSTD_MODE = process.env.BYTECODE_ZSTD || "compress";

/** A zstd frame made only of raw (stored) blocks: valid zstd, no compression. */
export function zstdStored(data, { contentSize = process.env.BYTECODE_ZSTD_FCS !== "0" } = {}) {
  const MAX_BLOCK = 128 * 1024;
  const parts = [];
  if (contentSize) {
    parts.push(Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0xa0])); // magic, single segment, 4-byte content size
    const size = Buffer.alloc(4);
    size.writeUInt32LE(data.length);
    parts.push(size);
  } else {
    parts.push(Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0x38])); // magic, no content size, 128 KiB window
  }
  let offset = 0;
  do {
    const chunk = data.subarray(offset, offset + MAX_BLOCK);
    offset += chunk.length;
    const last = offset >= data.length ? 1 : 0;
    const head = (chunk.length << 3) | last; // block type 0 = raw
    parts.push(Buffer.from([head & 0xff, (head >>> 8) & 0xff, (head >>> 16) & 0xff]), chunk);
  } while (offset < data.length);
  return Buffer.concat(parts);
}

// ---------------------------------------------------------------------------
// Client size limit. The stock server appends a 24-byte trailer to every
// script whose bytecode exceeds 256 bytes, and the client rejects larger
// bytecode without it ("bytecode corrupted"). rbxcompile cannot produce the
// trailer, so scripts over the limit are left without Source instead of
// being sent in a form the client will reject. CLIENT_BYTECODE_LIMIT
// overrides the limit (0 disables the check, for loader experiments).
//
// BYTECODE_TRAILER (default 1) appends the trailer instead, so the limit only
// applies with BYTECODE_TRAILER=0.
export const BYTECODE_TRAILER = process.env.BYTECODE_TRAILER !== "0";
export const CLIENT_BYTECODE_LIMIT = BYTECODE_TRAILER ? 0 : Number(process.env.CLIENT_BYTECODE_LIMIT ?? 256);

// The 24-byte trailer. The loader peels the last 24 bytes off a decompressed
// payload of 280 bytes or more; 279 or less is read whole. The stock server
// appends it once the bytecode reaches 256 bytes (256 + 24 = 280). Layout,
// little-endian, from one 32-bit value V (any V is accepted):
//   [0..3] V ^ 0x74171870 | [4..15] unused | [16..19] V | [20..23] V ^ 0x757DDC42
export const TRAILER_FROM = 256;
export function bytecodeTrailer(bytecode) {
  const v = xxh32(bytecode, 0);
  const trailer = Buffer.alloc(24);
  trailer.writeUInt32LE((v ^ 0x74171870) >>> 0, 0);
  trailer.writeUInt32LE(v, 16);
  trailer.writeUInt32LE((v ^ 0x757ddc42) >>> 0, 20);
  return trailer;
}
export function withTrailer(bytecode) {
  return BYTECODE_TRAILER && bytecode.length >= TRAILER_FROM ? Buffer.concat([bytecode, bytecodeTrailer(bytecode)]) : bytecode;
}

/** Per-script results of the size checks, keyed by instance (names can repeat). */
export const clientScriptReport = new Map();

function fullName(instance) {
  const parts = [];
  // A parsed place instance whose properties were freed (server.mjs
  // pruneParsed: server-only containers) throws on .Parent and .ClassName:
  // a script a server script moved out of one (GOATED(ECH)'s chat installer
  // moves TopbarPlus into ReplicatedStorage) lost its Source over its name.
  try {
    for (let node = instance; node; node = node.Parent) parts.unshift(node.Properties?.Name?.value ?? node.ClassName);
  } catch {}
  return parts.join(".");
}

/** Raw (decompressed) bytecode size of a source, or { error } if it does not compile. */
export function measureClientScript(source) {
  try {
    const bytecode = process.env.BYTECODE_HEX ? Buffer.from(process.env.BYTECODE_HEX, "hex") : compileLuau(source);
    return { size: bytecode.length };
  } catch (error) {
    return { error: error.message };
  }
}

/** Client bytecode for a script, or null (with one clear log line) when it is over the limit. */
export function checkedClientBytecode(instance, source) {
  const name = fullName(instance);
  const { size, error } = measureClientScript(source);
  const over = error ? false : CLIENT_BYTECODE_LIMIT > 0 && size > CLIENT_BYTECODE_LIMIT;
  const status = error ? "compile-error" : over ? "too-large" : "sent";
  if (!clientScriptReport.has(instance)) {
    if (error) console.warn(`[scripts] ${name}: compile failed, Source left out: ${error.slice(0, 160)}`);
    else if (over) console.warn(`[scripts] ${name}: ${size} bytes of bytecode exceeds the ${CLIENT_BYTECODE_LIMIT}-byte client limit, Source left out`);
    else if (process.env.SCRIPT_SIZE_LOG) console.log(`[scripts] ${name}: ${size} bytes, sent`);
  }
  clientScriptReport.set(instance, { name, className: instance.ClassName, size: size ?? null, status, limit: CLIENT_BYTECODE_LIMIT });
  if (error || over) return null;
  return clientBytecode(source);
}

export function clientBytecode(source) {
  // BYTECODE_HEX replaces the compiled bytecode with fixed bytes (loader experiments).
  const bytecode = withTrailer(process.env.BYTECODE_HEX ? Buffer.from(process.env.BYTECODE_HEX, "hex") : compileLuau(source));
  return BYTECODE_ENVELOPE === "raw" ? bytecode : rsb1Envelope(bytecode);
}

const P1 = 0x9e3779b1, P2 = 0x85ebca77, P3 = 0xc2b2ae3d, P4 = 0x27d4eb2f, P5 = 0x165667b1;
const rotl = (x, r) => ((x << r) | (x >>> (32 - r))) >>> 0;
const mul = (a, b) => Math.imul(a, b) >>> 0;
const round = (acc, lane) => mul(rotl((acc + mul(lane, P2)) >>> 0, 13), P1);

/** xxHash32. */
export function xxh32(buf, seed = 0) {
  let p = 0;
  const len = buf.length;
  let h;
  if (len >= 16) {
    let v1 = (seed + P1 + P2) >>> 0, v2 = (seed + P2) >>> 0, v3 = seed >>> 0, v4 = (seed - P1) >>> 0;
    for (; p <= len - 16; p += 16) {
      v1 = round(v1, buf.readUInt32LE(p));
      v2 = round(v2, buf.readUInt32LE(p + 4));
      v3 = round(v3, buf.readUInt32LE(p + 8));
      v4 = round(v4, buf.readUInt32LE(p + 12));
    }
    h = (rotl(v1, 1) + rotl(v2, 7) + rotl(v3, 12) + rotl(v4, 18)) >>> 0;
  } else {
    h = (seed + P5) >>> 0;
  }
  h = (h + len) >>> 0;
  for (; p <= len - 4; p += 4) h = mul(rotl((h + mul(buf.readUInt32LE(p), P3)) >>> 0, 17), P4);
  for (; p < len; p++) h = mul(rotl((h + mul(buf[p], P5)) >>> 0, 11), P1);
  h = mul(h ^ (h >>> 15), P2);
  h = mul(h ^ (h >>> 13), P3);
  return (h ^ (h >>> 16)) >>> 0;
}
