// Disassembler for the Luau bytecode inside the client's CoreScript package
// (read-only: to understand what the client's own UI waits for).
//
//   node tools/coregui/luau-dis.mjs <file with a script's Source bytes> [function-name-filter]
//
// A package Source is: 8-byte header | Luau bytecode (v14, opcodes encoded as
// op * 227 mod 256) | 24-byte trailer when the bytecode is >= 256 bytes.
// Files come from tools/coregui/dump-package.mjs.
import { readFileSync } from "node:fs";

const OPS = "NOP BREAK LOADNIL LOADB LOADN LOADK MOVE GETGLOBAL SETGLOBAL GETUPVAL SETUPVAL CLOSEUPVALS GETIMPORT GETTABLE SETTABLE GETTABLEKS SETTABLEKS GETTABLEN SETTABLEN NEWCLOSURE NAMECALL CALL RETURN JUMP JUMPBACK JUMPIF JUMPIFNOT JUMPIFEQ JUMPIFLE JUMPIFLT JUMPIFNOTEQ JUMPIFNOTLE JUMPIFNOTLT ADD SUB MUL DIV MOD POW ADDK SUBK MULK DIVK MODK POWK AND OR ANDK ORK CONCAT NOT MINUS LENGTH NEWTABLE DUPTABLE SETLIST FORNPREP FORNLOOP FORGLOOP FORGPREP_INEXT FASTCALL3 FORGPREP_NEXT NATIVECALL GETVARARGS DUPCLOSURE PREPVARARGS LOADKX JUMPX FASTCALL COVERAGE CAPTURE SUBRK DIVRK FASTCALL1 FASTCALL2 FASTCALL2K FORGPREP JUMPXEQKNIL JUMPXEQKB JUMPXEQKN JUMPXEQKS IDIV IDIVK GETUDATAKS SETUDATAKS NAMECALLUDATA NEWCLASSMEMBER CALLFB CMPPROTO FASTPCALL NEWCLASS CONSTRUCT FINCONSTRUCT GETPRIVATEFIELD SETPRIVATEFIELD".split(" ");
const AUX = new Set("GETGLOBAL SETGLOBAL GETIMPORT GETTABLEKS SETTABLEKS NAMECALL JUMPIFEQ JUMPIFLE JUMPIFLT JUMPIFNOTEQ JUMPIFNOTLE JUMPIFNOTLT NEWTABLE SETLIST FORGLOOP LOADKX FASTCALL2 FASTCALL2K FASTCALL3 JUMPXEQKNIL JUMPXEQKB JUMPXEQKN JUMPXEQKS GETUDATAKS SETUDATAKS NAMECALLUDATA NEWCLASSMEMBER CALLFB CMPPROTO NEWCLASS CONSTRUCT GETPRIVATEFIELD SETPRIVATEFIELD".split(" "));

export function parse(source) {
  let b = source;
  if (b.subarray(0, 8).toString("hex") === "527a104a5b3209e0") b = b.subarray(8);
  let p = 0;
  const u8 = () => b[p++];
  const varint = () => { let r = 0, s = 0, x; do { x = b[p++]; r += (x & 0x7f) * 2 ** s; s += 7; } while (x & 0x80); return r; };
  const version = u8(), typesVersion = u8();
  const strings = [null];
  for (let n = varint(), i = 0; i < n; i++) { const l = varint(); strings.push(b.toString("utf8", p, p + l)); p += l; }
  if (typesVersion === 3) { for (let index = u8(); index !== 0; index = u8()) varint(); }
  const protos = [];
  const count = varint();
  for (let i = 0; i < count; i++) {
    const size = version >= 12 ? varint() : 0;
    const start = p;
    const proto = { id: i, maxstack: u8(), params: u8(), nups: u8(), vararg: u8(), flags: u8() };
    { const typeSize = varint(); p += typeSize; } // type info
    proto.code = [];
    for (let n = varint(), j = 0; j < n; j++) { proto.code.push(b.readUInt32LE(p)); p += 4; }
    proto.k = [];
    for (let n = varint(), j = 0; j < n; j++) {
      const type = u8();
      if (type === 0) proto.k.push({ t: "nil" });
      else if (type === 1) proto.k.push({ t: "bool", v: !!u8() });
      else if (type === 2) { proto.k.push({ t: "num", v: b.readDoubleLE(p) }); p += 8; }
      else if (type === 3) proto.k.push({ t: "str", v: strings[varint()] });
      else if (type === 4) { proto.k.push({ t: "import", id: b.readUInt32LE(p) }); p += 4; }
      else if (type === 5) { const keys = []; for (let n2 = varint(), q = 0; q < n2; q++) keys.push(varint()); proto.k.push({ t: "table", keys }); }
      else if (type === 6) proto.k.push({ t: "closure", fid: varint() });
      else if (type === 7) { proto.k.push({ t: "vector" }); p += 16; }
      else if (type === 8) { const keys = [], values = []; for (let n2 = varint(), q = 0; q < n2; q++) { keys.push(varint()); values.push(b.readInt32LE(p)); p += 4; } proto.k.push({ t: "table", keys, values }); } // (values: constants too, or -1)
      else if (type === 11) { proto.k.push({ t: "vector" }); p += 32; }
      else throw new Error(`constant type ${type} in proto ${i}`);
    }
    proto.children = [];
    for (let n = varint(), j = 0; j < n; j++) proto.children.push(varint());
    proto.line = varint();
    proto.name = strings[varint()] ?? "";
    protos.push(proto);
    if (size) p = start + size;
    else throw new Error("bytecode version without proto sizes");
  }
  return { version, strings, protos, main: varint() };
}

const kText = (proto, i) => {
  const k = proto.k[i];
  if (!k) return `K${i}?`;
  if (k.t === "str") return JSON.stringify(k.v);
  if (k.t === "num") return String(k.v);
  if (k.t === "bool") return String(k.v);
  if (k.t === "import") return importText(proto, k.id);
  if (k.t === "closure") return `closure#${k.fid}`;
  if (k.t === "table") return `{${k.keys.map((key, n) => proto.k[key]?.v + (k.values?.[n] >= 0 ? ` = ${kText(proto, k.values[n])}` : "")).join(",")}}`;
  return k.t;
};
const importText = (proto, id) => {
  const n = id >>> 30, names = [];
  for (let i = 0; i < n; i++) names.push(proto.k[(id >>> (20 - 10 * i)) & 1023]?.v ?? "?");
  return names.join(".");
};

export function listing(chunk, proto) {
  const out = [`function #${proto.id} ${proto.name || "(anonymous)"} (params ${proto.params}, upvalues ${proto.nups}, line ${proto.line})${proto.id === chunk.main ? " [main]" : ""}`];
  const code = proto.code;
  for (let pc = 0; pc < code.length;) {
    const word = code[pc];
    const op = OPS[((word & 0xff) * 203) & 0xff] ?? `OP${((word & 0xff) * 203) & 0xff}`;
    const A = (word >>> 8) & 0xff, B = (word >>> 16) & 0xff, C = (word >>> 24) & 0xff;
    const D = word >> 16, E = word >> 8;
    const aux = AUX.has(op) ? code[pc + 1] : undefined;
    let text;
    const jump = (d) => `-> ${pc + 1 + d}`;
    switch (op) {
      case "GETIMPORT": text = `R${A} = ${importText(proto, aux)}`; break;
      case "GETGLOBAL": text = `R${A} = _G.${proto.k[aux]?.v}`; break;
      case "SETGLOBAL": text = `_G.${proto.k[aux]?.v} = R${A}`; break;
      case "GETTABLEKS": text = `R${A} = R${B}.${proto.k[aux]?.v}`; break;
      case "SETTABLEKS": text = `R${B}.${proto.k[aux]?.v} = R${A}`; break;
      case "NAMECALL": text = `R${A} = R${B}:${proto.k[aux]?.v}`; break;
      case "LOADK": text = `R${A} = ${kText(proto, D)}`; break;
      case "LOADKX": text = `R${A} = ${kText(proto, aux)}`; break;
      case "LOADN": text = `R${A} = ${D}`; break;
      case "LOADB": text = `R${A} = ${!!B}${C ? ` ${jump(C)}` : ""}`; break;
      case "LOADNIL": text = `R${A} = nil`; break;
      case "MOVE": text = `R${A} = R${B}`; break;
      case "GETUPVAL": text = `R${A} = U${B}`; break;
      case "SETUPVAL": text = `U${B} = R${A}`; break;
      case "CALL": text = `R${A}(${B === 0 ? "..." : `${B - 1} args`}) -> ${C === 0 ? "..." : `${C - 1} results`}`; break;
      case "RETURN": text = `return ${B === 0 ? `R${A}...` : B === 1 ? "" : `R${A}${B > 2 ? `..R${A + B - 2}` : ""}`}`; break;
      case "JUMP": case "JUMPBACK": text = jump(D); break;
      case "JUMPIF": text = `if R${A} ${jump(D)}`; break;
      case "JUMPIFNOT": text = `if not R${A} ${jump(D)}`; break;
      case "JUMPIFEQ": case "JUMPIFLE": case "JUMPIFLT": case "JUMPIFNOTEQ": case "JUMPIFNOTLE": case "JUMPIFNOTLT":
        text = `R${A} ${op.slice(6)} R${aux} ${jump(D)}`; break;
      case "JUMPXEQKNIL": text = `if R${A} ${aux >>> 31 ? "~=" : "=="} nil ${jump(D)}`; break;
      case "JUMPXEQKB": text = `if R${A} ${aux >>> 31 ? "~=" : "=="} ${!!(aux & 1)} ${jump(D)}`; break;
      case "JUMPXEQKN": case "JUMPXEQKS": text = `if R${A} ${aux >>> 31 ? "~=" : "=="} ${kText(proto, aux & 0xffffff)} ${jump(D)}`; break;
      case "NEWCLOSURE": text = `R${A} = function #${proto.children[D]}`; break;
      case "DUPCLOSURE": text = `R${A} = function #${proto.k[D]?.fid}`; break;
      case "DUPTABLE": text = `R${A} = ${kText(proto, D)}`; break;
      case "NEWTABLE": text = `R${A} = {}`; break;
      case "NOT": text = `R${A} = not R${B}`; break;
      case "GETTABLE": text = `R${A} = R${B}[R${C}]`; break;
      case "SETTABLE": text = `R${B}[R${C}] = R${A}`; break;
      case "CAPTURE": text = `capture ${["val", "ref", "upval"][A] ?? A} ${A === 2 ? "U" : "R"}${B}`; break;
      case "AND": case "OR": text = `R${A} = R${B} ${op.toLowerCase()} R${C}`; break;
      case "ANDK": case "ORK": text = `R${A} = R${B} ${op.slice(0, -1).toLowerCase()} ${kText(proto, C)}`; break;
      case "FORGPREP": case "FORGPREP_NEXT": case "FORGPREP_INEXT": case "FORNPREP": case "FORNLOOP": case "FORGLOOP": text = `R${A} ${jump(D)}`; break;
      case "FASTCALL": case "FASTCALL1": case "FASTCALL2": case "FASTCALL2K": case "FASTCALL3": text = `builtin ${A}`; break;
      default: text = `A${A} B${B} C${C}`;
    }
    out.push(`${String(pc).padStart(5)}  ${op.padEnd(12)} ${text}`);
    pc += AUX.has(op) ? 2 : 1;
  }
  return out.join("\n");
}

if (process.argv[1]?.endsWith("luau-dis.mjs")) {
  const [file, filter] = process.argv.slice(2);
  if (!file) { console.log("usage: node tools/coregui/luau-dis.mjs <source-file> [function-name-filter]"); process.exit(1); }
  const chunk = parse(readFileSync(file));
  for (const proto of chunk.protos) {
    if (filter && !(proto.name || "").includes(filter) && String(proto.id) !== filter) continue;
    console.log(listing(chunk, proto) + "\n");
  }
}
