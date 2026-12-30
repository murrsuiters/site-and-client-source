// Live replication on the Node.js and on the Rust server, compared byte for
// byte: the same place, the same session (the first
// player: its prebuilt character's ids and shared strings known, the loose
// parts' owner), the same sequence of DataModel changes (property sets,
// new instances, reparenting, clones, attributes, tags, destroy, client
// scripts with children), and every packet live replication sends after
// each step, in order.
//
//   node tools/rust/live-compare.mjs [--places 1818,9000001,1] [--keep <dir>]
//
// Node.js: gameserver/live-replication.mjs attached to a ServerDataModel of
// the place (no Luau runtime: the changes are made here, as the runtime
// makes them). Rust: native/target/release/examples/live (cargo build
// --release -p rbx-replication --example live) with the same script.
// Nodes are named by their wire id in the initial data (the joins are the
// same bytes, so the ids are the same) or by a handle for new ones.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
process.env.SERVER_SCRIPTS = "0";
process.env.JOIN_DUMP = "0";
const gs = (f) => join(ROOT, "gameserver", f);
const { loadPlaceSource } = await import(gs("place-source.mjs"));
const { buildWorldReplication } = await import(gs("world-replication.mjs"));
const { ServerDataModel } = await import(gs("server-runtime.mjs"));
const { attachLiveReplication } = await import(gs("live-replication.mjs"));
const { placeFileFor } = await import(gs("place-files.mjs"));
const { legacyPhysics } = await import(gs("game-host.mjs"));
const { compareCaptures } = await import("./join-compare.mjs");

const arg = (k, f) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : f; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** The change script for a place: nodes picked from its initial data by class. */
function makeScript(world, model, place) {
  const byClass = (cls, service, n = 1, test = () => true) => {
    const out = [];
    for (const [id] of world.initialParents) {
      const node = model.bySource.get(world.instanceOf(id));
      if (!node || node.className !== cls || !test(node)) continue;
      let top = node; while (top.parent && top.parent !== model.root) top = top.parent;
      if (service && top.className !== service) continue;
      out.push(id);
      if (out.length >= n) break;
    }
    return out;
  };
  const parts = byClass("Part", "Workspace", 6);
  const models = byClass("Model", "Workspace", 3, (n) => n.children.length > 0 && n.children.length < 40);
  const folders = byClass("Folder", null, 2);
  const steps = [];
  const v = (x) => x;
  if (parts.length >= 4) steps.push([
    { op: "set", node: { id: parts[0] }, key: "Transparency", value: 0.5 },
    { op: "set", node: { id: parts[0] }, key: "Color3uint8", value: { c3: [1, 0.5, 0] } },
    { op: "set", node: { id: parts[1] }, key: "CFrame", value: { cf: [10, 20, 30, 0, 0, 1, 0, 1, 0, -1, 0, 0] } },
    { op: "set", node: { id: parts[1] }, key: "Anchored", value: true },
    { op: "set", node: { id: parts[2] }, key: "Name", value: "Renamed ∑" },
    { op: "set", node: { id: parts[0] }, key: "Transparency", value: 0.25 }
  ]);
  steps.push([
    { op: "new", class: "Part", as: "p1" },
    { op: "set", node: { h: "p1" }, key: "size", value: { v3: [3, 4, 5] } },
    { op: "set", node: { h: "p1" }, key: "Anchored", value: true },
    { op: "set", node: { h: "p1" }, key: "CFrame", value: { cf: [1, 2, 3, 1, 0, 0, 0, 1, 0, 0, 0, 1] } },
    { op: "parent", node: { h: "p1" }, to: { service: "Workspace" } }
  ]);
  steps.push([
    { op: "new", class: "Folder", as: "f1" },
    { op: "set", node: { h: "f1" }, key: "Name", value: "Live folder" },
    { op: "new", class: "StringValue", as: "s1" },
    { op: "set", node: { h: "s1" }, key: "Value", value: "hello" },
    { op: "parent", node: { h: "s1" }, to: { h: "f1" } },
    { op: "new", class: "ObjectValue", as: "o1" },
    { op: "set", node: { h: "o1" }, key: "Value", value: { ref: { h: "p1" } } },
    { op: "parent", node: { h: "o1" }, to: { h: "f1" } },
    { op: "parent", node: { h: "f1" }, to: { service: "ReplicatedStorage" } }
  ]);
  if (models.length) steps.push([
    { op: "clone", node: { id: models[0] }, as: "c1" },
    { op: "parent", node: { h: "c1" }, to: { service: "Workspace" } }
  ]);
  if (parts.length >= 4 && models.length >= 2) steps.push([
    { op: "parent", node: { id: parts[3] }, to: { id: models[1] } }
  ]);
  if (parts.length >= 3) steps.push([
    { op: "attr", node: { id: parts[0] }, name: "Speed", value: 5 },
    { op: "attr", node: { id: parts[0] }, name: "Label", value: "fast" },
    { op: "attr", node: { id: parts[1] }, name: "Where", value: { v3: [1, 2, 3] } },
    { op: "attr", node: { h: "p1" }, name: "Flag", value: true }
  ]);
  if (parts.length >= 3) steps.push([
    { op: "attr", node: { id: parts[0] }, name: "Speed", value: null },
    { op: "tag", node: { id: parts[2] }, tag: "Lava", add: true },
    { op: "tag", node: { h: "p1" }, tag: "Spawned", add: true }
  ]);
  steps.push([
    { op: "new", class: "LocalScript", as: "ls" },
    { op: "set", node: { h: "ls" }, key: "Name", value: "LiveClient" },
    { op: "set", node: { h: "ls" }, key: "Source", value: `local m = require(script.Helper)\nprint('live ${place}', m.answer)\n` },
    { op: "new", class: "ModuleScript", as: "ms" },
    { op: "set", node: { h: "ms" }, key: "Name", value: "Helper" },
    { op: "set", node: { h: "ms" }, key: "Source", value: `return { answer = ${place % 1000} }\n` },
    { op: "parent", node: { h: "ms" }, to: { h: "ls" } },
    { op: "parent", node: { h: "ls" }, to: { service: "ReplicatedFirst" } },
    { op: "new", class: "Part", as: "p2" },
    { op: "parent", node: { h: "p2" }, to: { h: "f1" } }
  ]);
  steps.push([
    ...(models.length >= 3 ? [{ op: "destroy", node: { id: models[2] } }] : []),
    { op: "destroy", node: { h: "s1" } },
    ...(folders.length ? [{ op: "parent", node: { id: folders[0] }, to: { service: "ServerStorage" } }] : [])
  ]);
  if (parts.length >= 6) steps.push([
    { op: "set", node: { id: parts[4] }, key: "Transparency", value: 1 },
    { op: "parent", node: { id: parts[5] }, to: null },
    { op: "set", node: { h: "p1" }, key: "Color3uint8", value: { c3: [1 / 255, 0, 0] } }
  ]);
  void v;
  return steps;
}

async function runNode(place, file) {
  const source = await loadPlaceSource(file);
  const world = await buildWorldReplication(source, "version-1ef59424f70d4932", { canary: false, dropHeight: 0, legacyPhysics: legacyPhysics(place) });
  const synthesized = source.services.map((s) => s.instances[0].instance).filter((r) => !source.roots.includes(r));
  const model = new ServerDataModel([...source.roots, ...synthesized], { packed: source.packed });
  // (Script sources name the place: a client script's content key, once
  // prepared, stays prepared in the process, which changes its timing.)
  const script = makeScript(world, model, place);
  const local = world.prebuiltLocal;
  const sent = [];
  const live = attachLiveReplication({
    world, model, send: (p) => sent.push(Buffer.from(p)), backlog: () => 0, ownCharacter: () => null, ownPlayer: () => null, ownsLoose: () => true,
    known: local.entries.map(({ instance, parent }) => [world.idOf(instance), typeof parent === "string" ? world.roots[parent] : world.idOf(parent)]),
    knownHashes: local.hashes
  });
  await live.caughtUp(20000);
  const steps = [sent.splice(0)];
  const handles = new Map();
  const nodeOf = (ref) => {
    if (!ref) return null;
    if (ref.h) return handles.get(ref.h);
    if (ref.service) return model.service(ref.service);
    return model.bySource.get(world.instanceOf(ref.id));
  };
  const valueOf = (v) => {
    if (v === null || typeof v !== "object") return v;
    if (v.v3) return v.v3; if (v.c3) return v.c3; if (v.cf) return v.cf;
    if (v.ref) return nodeOf(v.ref);
    return v;
  };
  for (const ops of script) {
    for (const op of ops) {
      const node = nodeOf(op.node);
      if (op.op === "set") model.set(node, op.key, valueOf(op.value));
      else if (op.op === "new") handles.set(op.as, model.newInstance(op.class));
      else if (op.op === "parent") model.setParent(node, op.to === null ? null : nodeOf(op.to));
      else if (op.op === "clone") handles.set(op.as, model.clone(node));
      else if (op.op === "destroy") model.destroy(node);
      else if (op.op === "attr") {
        // As the runtime's SetAttribute: the raw value, the plain one, then attributeChanged.
        const raw = op.value && typeof op.value === "object" && op.value.v3 ? { $v3: op.value.v3 } : op.value;
        (node.attrRaw ??= new Map()).set(op.name, raw ?? null);
        node.attributes ??= new Map();
        if (op.value === null) node.attributes.delete(op.name); else node.attributes.set(op.name, op.value?.v3 ?? op.value);
        model.attributeChanged(node, op.name);
      } else if (op.op === "tag") {
        node.tags ??= new Set();
        if (op.add) node.tags.add(op.tag); else node.tags.delete(op.tag);
        model.set(node, "Tags", [...node.tags].join("\0"));
      }
    }
    await wait(5);
    await live.caughtUp(20000);
    await wait(50);
    steps.push(sent.splice(0));
  }
  live.close();
  return { script, steps, stats: live.stats };
}

function runRust(place, scriptFile, outFile) {
  const bin = join(ROOT, "native", "target", "release", "examples", `live${process.platform === "win32" ? ".exe" : ""}`);
  const r = spawnSync(bin, [String(place), scriptFile, outFile], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error(`rust live example failed: ${r.stderr}`);
  // Steps: u32 count, then per step u32 packets, each u32 length + bytes.
  const b = readFileSync(outFile);
  let at = 0;
  const u32 = () => { const v = b.readUInt32LE(at); at += 4; return v; };
  const steps = [];
  for (let s = u32(); s > 0; s--) {
    const packets = [];
    for (let n = u32(); n > 0; n--) { const len = u32(); packets.push(b.subarray(at, at + len)); at += len; }
    steps.push(packets);
  }
  return { steps, log: r.stderr };
}

const places = arg("places", "1818,9000001,1").split(",");
const keep = arg("keep", join(tmpdir(), `live-compare-${process.pid}`));
mkdirSync(keep, { recursive: true });
let failed = 0;
for (const place of places) {
  const file = await placeFileFor(Number(place));
  const node = await runNode(Number(place), file);
  const scriptFile = join(keep, `script-${place}.json`);
  writeFileSync(scriptFile, JSON.stringify(node.script, null, 1));
  const rust = runRust(place, scriptFile, join(keep, `rust-live-${place}.bin`));
  let same = 0, packets = 0, bytes = 0;
  const lines = [];
  for (let s = 0; s < Math.max(node.steps.length, rust.steps.length); s++) {
    const a = node.steps[s] ?? [], b = rust.steps[s] ?? [];
    packets += a.length; bytes += a.reduce((n, p) => n + p.length, 0);
    const result = compareCaptures(a, b);
    if (result.same) same++;
    else lines.push(`  step ${s} (${s === 0 ? "catch-up" : node.script[s - 1].map((o) => o.op).join(",")}): ${result.sameRecords}/${result.total} packets the same`, ...result.lines.map((l) => `    ${l}`));
  }
  const total = Math.max(node.steps.length, rust.steps.length);
  console.log(`place ${place}: ${same === total ? "SAME" : "DIFFERENT"} ${same}/${total} steps identical (${packets} packets, ${bytes} bytes from Node.js; stats ${JSON.stringify(node.stats)})`);
  for (const l of lines) console.log(l);
  if (same !== total) failed++;
}
console.log(failed ? `${failed} places differ` : "live replication is the same, byte for byte");
process.exit(failed ? 1 : 0);
