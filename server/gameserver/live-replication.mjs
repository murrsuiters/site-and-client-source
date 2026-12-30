// Live replication of the server DataModel to one client session (task 2.5).
//
// Wire behaviour, verified against the WASM client (LATE_TEST in rna-game.mjs):
//   - a 0xF1/0x8D record for an id the client doesn't know creates the instance;
//   - a record for a known id moves it to the record's parent (and updates
//     its properties);
//   - a nil parent alone is ignored; removal is item 0x75 (from the stock v6
//     capture, sent when the server Destroys an instance):
//     0x75 | u32le 1 | ref. LIVE_HOLDER=1 restores the old workaround (move
//     into a nil-parented Folder).
//   - property changes are 0x93 items (world.propertyUpdate).
//
// Instances from the place keep their rbx-reader object (node.source), which
// the replicator already has ids for. Instances created by scripts get a
// stand-in object of the same shape, shared by all sessions.
import { CLIENT_SERVICES } from "./place-source.mjs";
import { CLIENT_PEER } from "./world-replication.mjs";
import { encodeAttributes } from "./attributes.mjs";
import { scriptKeyReady, prepareScriptKey, sharedKeyReady, prepareSharedKeys } from "./script-codec.mjs";
import { gridOf } from "./terrain-api.mjs";
import { openSync, closeSync, unlinkSync, writeSync, readSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";

const VISIBLE_SERVICES = new Set(CLIENT_SERVICES);
const PRIVATE_CONTAINERS = new Set(["PlayerGui", "PlayerScripts"]);
const FLUSH_MS = 33;
// Pacing (N1/N2): a big copy (NepGame mirrors 157,308 morph instances into
// ReplicatedStorage) goes out as many small batches, at most RATE records a
// second, and only while the socket has room; one 157k-record batch made
// the client drop the connection (Error 260).
const RECORDS_PER_BATCH = Number(process.env.LIVE_BATCH || 256);
const RATE = Number(process.env.LIVE_RECORDS_PER_SECOND || 100000);
const MAX_BACKLOG = 1 << 20; // bytes waiting in the socket
const WORK_PER_TICK = 4000; // nodes turned into records per tick (keeps the server responsive)

/** Per-world state shared by every session: stand-ins and the holder. */
function shared(world) {
  world.live ??= {
    standIns: new WeakMap(), // node -> stand-in instance
    nodeOf: new WeakMap(), // stand-in or source instance -> node
    // node -> { rev, parentId, record }: encoded records every session can
    // reuse (templates outside Workspace; see cacheable()).
    records: new WeakMap(),
    holder: { ClassName: "Folder", Properties: { Name: { value: "__Removed" } } }
  };
  return world.live;
}

function instanceForNode(live, node) {
  if (node.source) {
    if (!node.released) live.nodeOf.set(node.source, node);
    return node.source;
  }
  let standIn = live.standIns.get(node);
  if (!standIn) {
    standIn = { ClassName: node.className, Properties: {} };
    live.standIns.set(node, standIn);
    live.nodeOf.set(standIn, node);
  }
  return standIn;
}

// Runtime values use place-file formats; references may be nodes.
function wireValue(model, live, key, value) {
  value = model.resolve(value);
  if (value && typeof value === "object" && model.nodes.get(value.id) === value) return instanceForNode(live, value);
  if (key === "Color3uint8" && Array.isArray(value) && value.every((c) => c <= 1)) return value.map((c) => Math.round(c * 255));
  return value;
}

/**
 * The nodes a node's properties refer to (Part0, Part1, ...) that clients
 * see: a record must not go out before them, or the reference reaches the
 * client empty (it is written as the referent's wire id).
 */
function visibleRefs(model, node, visible) {
  const out = [];
  for (const value of node.props.values()) {
    const target = model.resolve(value);
    if (target && typeof target === "object" && target !== node && model.nodes.get(target.id) === target && target.parent && visible(target)) out.push(target);
  }
  return out;
}
const VISIBLE_IN_SOME_SESSION = (model) => (node) => VISIBLE_SERVICES.has(topService(model, node));
/** Whether every visible node this node refers to has a wire id (its record can be kept for later joins). */
function refsReady(world, model, live, node) {
  return visibleRefs(model, node, VISIBLE_IN_SOME_SESSION(model)).every((t) => world.idOf(instanceForNode(live, t)) !== undefined);
}

/** The node's attributes on the instance its record is built from (AttributesReplicate). */
function setAttributes(node, instance) {
  const blob = node.attrRaw?.size ? encodeAttributes(node.attrRaw) : null;
  if (blob) instance.Properties.AttributesReplicate = { value: blob };
  else delete instance.Properties.AttributesReplicate;
}

// What script-codec.mjs needs to tell a script's content key from a node.
const SCRIPT_CLASSES = new Set(["LocalScript", "ModuleScript", "Script"]);
const scriptOf = (node) => ({ ClassName: node.className,
  Properties: { Source: { value: node.props.get("Source") }, RunContext: { value: node.props.get("RunContext") } } });
// A node's CollectionService tags, as the encoder sends them (a shared string, UTF-8).
const tagsPayload = (node) => { const t = node.props.get("Tags"); return typeof t === "string" && t ? Buffer.from(t, "utf8") : null; };
/**
 * A client script whose content key is not ready yet (see script-codec.mjs
 * scriptKeyReady), or a node whose tags' key is not: without it the record
 * goes without its tags (a copy of a tagged part from ServerStorage, such as
 * GOATED(ECH)'s SmartBone morphs, then never has its "SmartBone" tag on clients).
 */
const needsKey = (node) => (SCRIPT_CLASSES.has(node.className) && !scriptKeyReady(scriptOf(node))) || Boolean(tagsPayload(node) && !sharedKeyReady(tagsPayload(node)));
const prepareKey = (node) => Promise.all([prepareScriptKey(scriptOf(node)), tagsPayload(node) ? prepareSharedKeys([tagsPayload(node)]) : null]).catch(() => {});
/** Prepares the keys of the client scripts under node (node included). */
function prepareKeysUnder(node, out = []) {
  if (needsKey(node)) out.push(prepareKey(node));
  for (const child of node.children) prepareKeysUnder(child, out);
  return out;
}

function topService(model, node) {
  let top = node;
  while (top.parent && top.parent !== model.root) top = top.parent;
  return top.parent === model.root ? top.className : null;
}

/**
 * Whether a node's record is the same for every session and can be kept:
 * not client-owned (those get a per-session NetworkOwner), and in Workspace
 * not an unanchored part (client physics moves those without a change
 * record: characters, loose parts). Map geometry and templates qualify.
 */
const cacheable = (node, service) => Number(node.props.get("NetworkOwnerV3")) !== CLIENT_PEER &&
  (service !== "Workspace" || !node.props.has("CFrame") || node.props.get("Anchored") === true || node.className === "Attachment");

/** A cached record still valid for this parent (and kind), or null. */
function cachedRecord(live, node, parentId, light) {
  const entry = live.records.get(node);
  return entry && entry.rev === (node.rev ?? 0) && entry.parentId === parentId && entry.light === light ? entry.record : null;
}

// Cached records live in a file (K.6, F.5): GOATED(ECH)'s 56,000 records
// were 58 MB of memory (and NepGame's 206 MB), held for the next player to
// join. The process keeps where each one is; a join reads them back (the
// system's file cache usually has them). RECORD_CACHE=memory keeps them in
// memory, copied into 4 MB blocks (left where the encoder put them, each
// small record kept a whole 8 KB chunk of Node's buffer pool alive).
class OnDisk {
  constructor(at, length) { this.at = at; this.length = length; }
}
const records = (() => {
  if (process.env.RECORD_CACHE === "memory") return null;
  try {
    const path = join(tmpdir(), `rblx-records-${process.pid}-${randomBytes(6).toString("hex")}.bin`);
    const fd = openSync(path, "w+");
    // Gone when the process ends (Linux: at once; Windows: as the process exits).
    let unlinked = false;
    try { unlinkSync(path); unlinked = true; } catch {}
    if (!unlinked) process.once("exit", () => { try { closeSync(fd); unlinkSync(path); } catch {} });
    return { fd, size: 0, pending: Buffer.allocUnsafeSlow(1 << 20), used: 0 };
  } catch (error) {
    console.log(`[live] records stay in memory: ${error.message}`);
    return null;
  }
})();
function flushRecords() {
  if (!records || !records.used) return;
  writeSync(records.fd, records.pending, 0, records.used, records.size);
  records.size += records.used;
  records.used = 0;
}
const BLOCK = 4 << 20;
let block = null, blockUsed = 0;
function keep(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > BLOCK / 8) return bytes;
  if (records) {
    if (records.used + bytes.length > records.pending.length) flushRecords();
    bytes.copy(records.pending, records.used);
    const at = records.size + records.used;
    records.used += bytes.length;
    return new OnDisk(at, bytes.length);
  }
  if (!block || blockUsed + bytes.length > BLOCK) { block = Buffer.allocUnsafeSlow(BLOCK); blockUsed = 0; }
  const copy = block.subarray(blockUsed, blockUsed + bytes.length);
  bytes.copy(copy);
  blockUsed += bytes.length;
  return copy;
}
const keepRecord = (record) => (Buffer.isBuffer(record) ? keep(record) : record && { ...record, bytes: keep(record.bytes) });
/**
 * A batch's records with the bytes of those kept on disk read back (one
 * read for each run of records that lie next to each other in the file).
 */
function readBack(batch) {
  if (!records || !batch.some((r) => r instanceof OnDisk || r?.bytes instanceof OnDisk)) return batch;
  flushRecords();
  const out = new Array(batch.length);
  let i = 0;
  while (i < batch.length) {
    const first = batch[i] instanceof OnDisk ? batch[i] : batch[i]?.bytes instanceof OnDisk ? batch[i].bytes : null;
    if (!first) { out[i] = batch[i]; i++; continue; }
    // The run of following records that continue it in the file.
    let j = i + 1, end = first.at + first.length;
    for (; j < batch.length; j++) {
      const next = batch[j] instanceof OnDisk ? batch[j] : batch[j]?.bytes instanceof OnDisk ? batch[j].bytes : null;
      if (!next || next.at !== end) break;
      end += next.length;
    }
    const bytes = Buffer.allocUnsafe(end - first.at);
    readSync(records.fd, bytes, 0, bytes.length, first.at);
    for (let k = i, at = 0; k < j; k++) {
      const disk = batch[k] instanceof OnDisk ? batch[k] : batch[k].bytes;
      const piece = bytes.subarray(at, at + disk.length);
      at += disk.length;
      out[k] = batch[k] instanceof OnDisk ? piece : { ...batch[k], bytes: piece };
    }
    i = j;
  }
  return out;
}

/**
 * Encodes a cacheable node's record and keeps it; the stand-in's copy of its
 * properties is let go. Outside Workspace without geometry ("light").
 */
function encodeAndCache(world, model, live, node, instance, parentId, light) {
  instance.Properties ??= {};
  for (const [key, value] of node.props) instance.Properties[key] = { value: wireValue(model, live, key, value) };
  setAttributes(node, instance);
  const record = keepRecord(world.instanceRecord(instance, parentId, { light }));
  // A record with a reference written empty is not kept for later joins.
  if (record && refsReady(world, model, live, node)) live.records.set(node, { rev: node.rev ?? 0, parentId, light, record });
  if (!node.source) instance.Properties = null; // rebuilt from the node when needed
  return record;
}

/**
 * Encodes the records of everything outside Workspace that clients see
 * (ReplicatedStorage, StarterGui, ...) once, before players join, so a join
 * only sends them (NepGame: 314,616 morph instances). Resolves when done.
 * Then keeps doing so in the background for what scripts add later
 * (NepGame's ServerHandler makes its morph copy after startup).
 */
// trace (RPC_TRACE only, game-host.mjs): each warm's start ("warm", w) and
// how many nodes each step took off its stack ("warm-step"), so a replay
// encodes the same records at the same points (their ids are allocated then).
let warms = 0;
// Classic asset property names a script can set that the client has only as "<Name>Content" (world-replication.mjs CONTENT_ALIASES).
const CLASSIC_ASSET_PROPERTY = /^(TextureI[dD]|MeshId|SoundId|Texture|ColorMap|NormalMap|MetalnessMap|RoughnessMap|SkyboxBk|SkyboxDn|SkyboxFt|SkyboxLf|SkyboxRt|SkyboxUp|Video)$/;

export function warmRecords(world, model, { log = () => {}, roots = null, follow = true, trace = null } = {}) {
  const live = shared(world);
  const stack = [];
  if (roots) stack.push(...roots);
  else for (const service of model.root.children) {
    if (!VISIBLE_SERVICES.has(service.className)) continue;
    for (let i = service.children.length - 1; i >= 0; i--) stack.push(service.children[i]);
  }
  const w = ++warms;
  trace?.({ ev: "warm", w, roots: roots ? "follow" : "all" });
  if (follow && !live.warming) {
    live.warming = true;
    let pending = [], timer = null;
    model.onChange((change, node) => {
      if (change.kind !== "parent" || change.to === null) return;
      if (!VISIBLE_SERVICES.has(topService(model, node))) return;
      pending.push(node);
      // A while after the last change, when the scripts are quiet.
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        const nodes = pending; pending = [];
        void warmRecords(world, model, { log, roots: nodes, follow: false, trace });
      }, 500);
    });
  }
  const started = Date.now();
  let count = 0;
  // Client scripts' content keys first: a record encoded without one would
  // carry no Source (and be kept so).
  const keys = [];
  for (const node of stack) prepareKeysUnder(node, keys);
  return Promise.all(keys).then(() => new Promise((resolve) => {
    const step = () => {
      const until = Date.now() + 40;
      const before = stack.length;
      let pops = 0;
      while (stack.length && Date.now() < until) {
        for (let n = 0; n < 200 && stack.length; n++) {
          const node = stack.pop();
          pops++;
          if (!node.parent) continue; // removed meanwhile
          const service = topService(model, node);
          if (!VISIBLE_SERVICES.has(service)) continue;
          // An uncacheable node (a character part) still has cacheable children.
          if (!cacheable(node, service)) { for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]); continue; }
          const parentId = node.parent.parent === model.root ? world.roots[node.parent.className] : world.idOf(instanceForNode(live, node.parent));
          if (!parentId) continue;
          const instance = instanceForNode(live, node);
          // Place instances the client got in the initial data need no record.
          if (node.source && world.initialParents.has(world.idOf(instance))) { for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]); continue; }
          const light = service !== "Workspace";
          // A script changed since (no key yet): sync() sends it, its subtree after it.
          if (needsKey(node)) continue;
          // It refers to something not sent anywhere yet: sync() encodes it when that has an id.
          if (!refsReady(world, model, live, node)) { for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]); continue; }
          if (!cachedRecord(live, node, parentId, light) && !encodeAndCache(world, model, live, node, instance, parentId, light)) continue;
          count++;
          for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]);
        }
      }
      if (trace && before) trace({ ev: "warm-step", w, pops, id: world.nextWireId?.() });
      if (stack.length) setImmediate(step);
      else {
        if (count > 1000) log(`encoded ${count} records for joining players in ${((Date.now() - started) / 1000).toFixed(1)} s`);
        resolve(count);
      }
    };
    step();
  }));
}

// trace (RPC_TRACE only, rna-game.mjs): told of the attach, each flush and
// each packet queued, so a replay can compare the Rust server's packets.
export function attachLiveReplication({ world, model, send, backlog = () => 0, ownCharacter = () => null, ownPlayer = () => null, ownsLoose = () => false, known = [], knownHashes = [], log = () => {}, trace = null }) {
  const live = shared(world);
  // What this client has: instance id -> parent id (0 = nil), seeded with the
  // initial data every session receives.
  const clientParent = new Map(world.initialParents);
  // This session's own Player and character came in its initial data too.
  for (const [id, parent] of known) clientParent.set(id, parent);
  let holderSent = false;
  const dirty = new Set(); // nodes whose place in the tree may have changed
  let props = new Map(); // "nodeId:key" -> [node, key]
  let attrs = new Map(); // "nodeId:name" -> [node, name]
  // Terrain (J.5): network chunks changed since the last flush; each goes
  // out with the cells it has then, in cluster packets (terrain.mjs).
  const terrainDirty = new Set();
  let terrainNode = null;
  let timer = null;
  const stats = { created: 0, moved: 0, removed: 0, properties: 0, terrainChunks: 0 };
  const attachedAt = Date.now();

  const instanceFor = (node) => instanceForNode(live, node);
  const toWire = (key, value) => wireValue(model, live, key, value);
  // Copy the node's current properties onto the instance the record is built
  // from. Parts a client owns (NetworkOwnerV3 = the client peer, 5, as every
  // client is told it is peer 5) are sent server-owned (1) to every other
  // client, which then expects the server's physics for them (3.3).
  const isMine = (node) => {
    const mine = ownCharacter();
    for (let p = node; p; p = p.parent) if (p === mine) return true;
    return false;
  };
  // A part of some character (a Model with a Humanoid), not a loose part.
  const inCharacter = (node) => {
    for (let p = node.parent; p && p !== model.root; p = p.parent) if (p.children?.some((c) => c.className === "Humanoid")) return true;
    return false;
  };
  const refresh = (node, instance) => {
    // Place instances in server-only containers have had their parsed
    // properties freed (server.mjs pruneParsed): the node has them.
    instance.Properties ??= {};
    for (const [key, value] of node.props) {
      const wire = key === "NetworkOwnerV3" && Number(value) === CLIENT_PEER && !isMine(node) && !(ownsLoose() && !inCharacter(node)) ? 1 : toWire(key, value);
      instance.Properties[key] = { value: wire };
    }
    setAttributes(node, instance);
  };

  // The top-level service a node lives under, or null if it is outside the game tree.
  const serviceOf = (node) => topService(model, node);
  // A Player's PlayerGui and PlayerScripts replicate to that player only, as
  // on Roblox (GOATED(ECH)'s menu is thousands of buttons per player). Until
  // this session's Player is in the model, every PlayerGui there is someone
  // else's.
  const othersOnly = (node) => {
    for (let p = node; p && p.parent && p !== model.root; p = p.parent) {
      if (PRIVATE_CONTAINERS.has(p.className) && p.parent.className === "Player") return p.parent !== ownPlayer();
    }
    return false;
  };
  const isVisible = (node) => VISIBLE_SERVICES.has(serviceOf(node)) && !othersOnly(node);
  const serviceRootId = (node) => node.parent === model.root ? world.roots[node.className] : null;

  // Bring one node (and, when it newly appears, its subtree) in line with the model.
  // inline: part of a new client script's subtree, which goes with it (below).
  function sync(node, records, inline = false) {
    if (node === model.root || node.parent === model.root) return; // services are fixed
    if (node.serverOnly) return; // kept on the server (a SeatWeld)
    const instance = instanceFor(node);
    let id = world.idOf(instance);
    if (isVisible(node)) {
      const parent = node.parent;
      const parentId = serviceRootId(parent) ?? (sync(parent, records), world.idOf(instanceFor(parent)));
      if (!parentId) return;
      const known = id !== undefined && clientParent.has(id);
      if (known && clientParent.get(id) === parentId) return;
      // A client script made after startup goes once its content key is
      // ready (its children follow it), not without its Source.
      if (!known && needsKey(node)) {
        if (!awaitingKey.has(node)) {
          awaitingKey.add(node);
          void prepareKey(node).then(() => { awaitingKey.delete(node); dirty.add(node); schedule(); });
        }
        return;
      }
      // A new script that runs on the client waits for the rest of the work
      // at hand (see held), scripts waiting for their key included.
      if (!known && !inline && runsOnClient(node) && !releasing.has(node) && (workLeft() || awaitingKey.size)) { held.add(node); return; }
      // A new script that runs on the client and its subtree go together, in
      // one batch (a script reads its own children at once: script.res).
      releasing.delete(node);
      // What it refers to goes first (a morph's welds refer to parts next to them).
      if (!known) {
        for (const target of visibleRefs(model, node, isVisible)) {
          const targetId = world.idOf(instanceFor(target));
          if ((targetId === undefined || !clientParent.has(targetId)) && !referenced.has(target)) {
            referenced.add(target);
            sync(target, records);
            referenced.delete(target);
          }
        }
      }
      const whole = !known && !inline && runsOnClient(node);
      // Templates outside Workspace: the record every session shares (encoded
      // once, warmRecords), without geometry (world-replication.mjs HEAVY).
      const service = serviceOf(node);
      let record;
      if (whole && node.children.length && !node.props.get("Disabled")) {
        // The client runs a LocalScript the moment its record is applied,
        // before the rest of the batch (its own children): it goes disabled
        // and is enabled once its subtree is there (flush(): enableAfter).
        refresh(node, instance);
        const stored = instance.Properties.Disabled;
        instance.Properties.Disabled = { value: true };
        record = world.instanceRecord(instance, parentId, { light: service !== "Workspace" });
        if (stored) instance.Properties.Disabled = stored; else delete instance.Properties.Disabled;
        if (record) enableAfter.push(node);
      } else if (cacheable(node, service)) record = cachedRecord(live, node, parentId, service !== "Workspace") ?? encodeAndCache(world, model, live, node, instance, parentId, service !== "Workspace");
      else {
        refresh(node, instance);
        record = world.instanceRecord(instance, parentId, { light: service !== "Workspace" });
      }
      if (!record) return;
      id = world.idOf(instance);
      const group = whole ? [record] : null; // kept whole by flush()'s batching
      if (!group) records.push(record);
      clientParent.set(id, parentId);
      if (known) stats.moved++;
      else {
        stats.created++;
        if (process.env.LIVE_DEBUG) {
          // Which container (service.child) the created instances are under.
          let top = node;
          while (top.parent?.parent && top.parent.parent !== model.root) top = top.parent;
          const key = `${top.parent?.name}.${top.name}`;
          (stats.byTop ??= {})[key] = (stats.byTop[key] ?? 0) + 1;
        }
        if (group || inline) for (const child of node.children) sync(child, group ?? records, true);
        else for (const child of node.children) queueWork(child);
      }
      if (group) records.push(group);
    } else if (node.released && node.released < attachedAt) {
      // A leaving player's Player and character (3.9): released before this
      // session joined, so the ids in its initial data belong to whoever
      // adopts those place objects next (a rejoin), not to this old node.
      return;
    } else if (id !== undefined && clientParent.has(id) && process.env.LIVE_HOLDER !== "1") {
      removals.push(id);
      const forget = (n) => {
        const childId = world.idOf(instanceFor(n));
        if (childId !== undefined) clientParent.delete(childId);
        n.children.forEach(forget);
      };
      forget(node);
      stats.removed++;
    } else if (id !== undefined && clientParent.has(id) && clientParent.get(id) !== world.idOf(live.holder)) {
      if (!holderSent) {
        records.push(world.instanceRecord(live.holder, null));
        holderSent = true;
      }
      refresh(node, instance);
      records.push(world.instanceRecord(instance, live.holder));
      clientParent.set(id, world.idOf(live.holder));
      stats.removed++;
    }
  }

  // Outgoing packets in order; pump() sends them as the pace allows.
  const queue = []; // { packet, records }
  let pumpLog = 0;
  let pumping = null, windowStart = Date.now(), windowRecords = 0, queuedRecords = 0;
  function enqueue(packet, records = 0) {
    trace?.({ ev: "packet", b: Buffer.from(packet).toString("base64") });
    queue.push({ packet, records });
    queuedRecords += records;
    pump();
  }
  function pump() {
    pumping = null;
    while (queue.length) {
      const now = Date.now();
      if (now - windowStart >= 1000) { windowStart = now; windowRecords = 0; }
      const next = queue[0];
      if (next.records && windowRecords + next.records > RATE) break;
      if (backlog() > MAX_BACKLOG) break;
      queue.shift();
      queuedRecords -= next.records;
      windowRecords += next.records;
      send(next.packet);
    }
    if (process.env.LIVE_DEBUG && queue.length && (pumpLog = (pumpLog + 1) % 40) === 0) log(`live: pump waiting, queue ${queue.length} (${queuedRecords} records), backlog ${backlog()}, window ${windowRecords}`);
    if (queue.length) pumping ??= setTimeout(pump, 25);
    else if (!workLeft() && !held.size && !awaitingKey.size && !dirty.size && !terrainDirty.size) for (const resolve of idle.splice(0)) resolve();
  }
  const idle = []; // resolvers waiting for everything to be sent

  // Shared strings this client already has (an entry goes once, in the batch
  // of the first record that uses it; resending it in every batch made each
  // morph record about 2 KB): from its join packets on (knownHashes), since
  // the client drops the connection on a duplicate entry (Error 260).
  const sentHashes = new Set(knownHashes);
    // Nodes still to turn into records (subtrees of new instances): a queue
  // read from workHead (Array.shift() on 360,000 entries made each tick take
  // seconds), each node at most once.
  const work = [];
  let workHead = 0;
  const queued = new Set();
  const queueWork = (node) => { if (!queued.has(node)) { queued.add(node); work.push(node); } };
  const workLeft = () => work.length - workHead;
  // Scripts that run on the client start the moment they arrive. On Roblox a
  // new subtree (a ScreenGui copied into a PlayerGui) arrives whole, so its
  // LocalScripts find their siblings (GOATED(ECH)'s Settings reads
  // Intro.Triggered at once); here it spans several batches. So a new client
  // script is held until the rest of the work at hand has its records, then
  // goes with its own subtree in one batch, disabled until that is there
  // (the client starts a LocalScript as soon as its record is applied).
  const held = new Set(), releasing = new Set();
  const referenced = new Set(); // nodes sent ahead because a new record refers to them
  const enableAfter = []; // new client scripts sent disabled: enabled after their subtree
  const awaitingKey = new Set(); // client scripts whose content key is being prepared
  const runsOnClient = (node) => node.className === "LocalScript" || (node.className === "Script" && Number(node.props.get("RunContext")) === 2);
  let removals = [];
  let burst = 0; // records of the current catch-up / copy, for the log
  function flush() {
    trace?.({ ev: "flush", id: world.nextWireId?.() });
    timer = null;
    removals = [];
    const records = [];
    for (const node of dirty) queueWork(node);
    dirty.clear();
    // A respawn (Player.Character set to a new model): its Humanoid goes out
    // after the Character change, as on Roblox. The client points its camera
    // at a Humanoid that enters the local player's character; one that came
    // first would leave the camera on the old body.
    const respawned = new Set();
    for (const [node, key] of props.values()) {
      if (key !== "Character" || node.className !== "Player") continue;
      const character = model.resolve(node.props.get("Character"));
      if (character && typeof character === "object") respawned.add(character);
    }
    const later = [];
    let done = 0;
    const started = Date.now();
    while (done < WORK_PER_TICK) {
      if (!workLeft()) {
        if (!held.size || awaitingKey.size) break;
        releasing.clear(); // the last round's have all been through sync()
        for (const node of held) { releasing.add(node); queueWork(node); }
        held.clear();
      }
      const node = work[workHead++];
      queued.delete(node);
      if (respawned.size && node.className === "Humanoid" && respawned.has(node.parent)) { later.push(node); continue; }
      sync(node, records);
      done++;
    }
    if (workHead > 50000 && workHead * 2 > work.length) { work.splice(0, workHead); workHead = 0; }
    if (!workLeft()) { work.length = 0; workHead = 0; }
    if (process.env.LIVE_DEBUG && done > 100) log(`live: tick ${done} nodes -> ${records.length} records in ${Date.now() - started} ms, ${workLeft()} left, queue ${queue.length}, backlog ${backlog()}, heap ${(process.memoryUsage().heapUsed / 1e9).toFixed(2)} GB`);
    // Batches of RECORDS_PER_BATCH; a group (a new client script's subtree) is
    // not split, so the script arrives with its children.
    let batch = [];
    const sendBatch = () => { if (batch.length) enqueue(world.instanceBatch(readBack(batch), sentHashes), batch.length); burst += batch.length; batch = []; };
    for (const entry of records) {
      const group = Array.isArray(entry) ? entry.filter(Boolean) : entry ? [entry] : [];
      if (batch.length + group.length > RECORDS_PER_BATCH) sendBatch();
      batch.push(...group);
      if (batch.length >= RECORDS_PER_BATCH) sendBatch();
    }
    sendBatch();
    // The rest next tick (held scripts waiting on a key: when it is ready).
    if (workLeft() || (held.size && !awaitingKey.size)) timer = setTimeout(flush, 0);
    else if (burst) {
      log(`live: sent ${burst} instance records`);
      burst = 0;
    }
    const items = removals.map((id) => {
      const item = Buffer.alloc(10);
      item[0] = 0x75;
      item.writeUInt32LE(1, 1);
      item[5] = 1; // server peer
      item.writeUInt32LE(id, 6);
      return item;
    });
    // Client scripts that went disabled: their subtrees are in the batches
    // above, so now they start (unless a server script disabled them meanwhile).
    for (const node of enableAfter.splice(0)) {
      if (node.props.get("Disabled")) continue;
      let item = null;
      try { item = world.propertyUpdate(instanceFor(node), "Disabled", false); } catch {}
      if (item) items.push(item);
    }
    const shared = [];
    for (const [node, key] of props.values()) {
      const instance = instanceFor(node);
      const id = world.idOf(instance);
      if (id === undefined || !clientParent.has(id)) continue; // the record carries it
      if (key === "Tags") {
        // Tags are shared strings, which the client only keeps when a record
        // in the same block references them: re-send the instance's record
        // (an update for a known id), which now carries the Tags key.
        refresh(node, instance);
        const record = world.instanceRecord(instance, clientParent.get(id));
        if (record) shared.push(record);
        continue;
      }
      let item = null;
      try { item = world.propertyUpdate(instance, key, toWire(key, node.props.get(key))); } catch {}
      if (item) items.push(item);
      else if (CLASSIC_ASSET_PROPERTY.test(key)) {
        // A script set a classic asset property (TextureID, MeshId, SoundId, ...): the client's schema only has the
        // "<Name>Content" one, and a bare update for a Content value is not understood by the client. The instance's
        // record again names it (classicContent) and is an update for a known id.
        refresh(node, instance);
        const record = world.instanceRecord(instance, clientParent.get(id));
        if (record) shared.push(record);
      }
    }
    props = new Map();
    for (const [node, name] of attrs.values()) {
      const id = world.idOf(instanceFor(node));
      if (id === undefined || !clientParent.has(id)) continue;
      const value = node.attributes?.has(name) ? node.attrRaw?.get(name) ?? node.attributes.get(name) : null;
      const item = world.attributeItem?.(instanceFor(node), name, value ?? null);
      if (item) items.push(item);
      else {
        // Removed (or a value with no encoding): the instance's record again,
        // whose AttributesReplicate has what is left.
        const instance = instanceFor(node);
        refresh(node, instance);
        const record = world.instanceRecord(instance, clientParent.get(id), { light: serviceOf(node) !== "Workspace" });
        if (record) shared.push(record);
      }
    }
    attrs = new Map();
    if (shared.length) enqueue(world.instanceBatch(readBack(shared), sentHashes), shared.length);
    if (terrainDirty.size && terrainNode && world.terrainPackets) {
      const keys = [...terrainDirty];
      terrainDirty.clear();
      // Paced like instance records: a chunk counts as 16 records.
      for (const packet of world.terrainPackets(gridOf(terrainNode), keys)) enqueue(packet, 16 * Math.min(64, keys.length));
      stats.terrainChunks += keys.length;
    }
    for (let i = 0; i < items.length; i += 64) enqueue(world.liveItems(items.slice(i, i + 64)));
    stats.properties += items.length;
    // The held-back Humanoids: next tick, after the Character change.
    if (later.length) { for (const node of later) dirty.add(node); timer ??= setTimeout(flush, 0); }
    pump();
  }
  const schedule = () => { timer ??= setTimeout(flush, FLUSH_MS); };

  // Catch up with everything the scripts changed before this client joined.
  function reconcile() {
    const walk = (node) => {
      if (node !== model.root && node.parent !== model.root) {
        dirty.add(node);
        // A place instance this client got in its initial data, as the file
        // has it: the properties and attributes scripts changed since
        // (Terrain.WaterColor set at startup, ...).
        if ((node.changedKeys || node.changedAttrs) && clientParent.has(world.idOf(instanceFor(node)))) {
          for (const key of node.changedKeys ?? []) props.set(`${node.id}:${key}`, [node, key]);
          for (const name of node.changedAttrs ?? []) attrs.set(`${node.id}:${name}`, [node, name]);
        }
      }
      node.children.forEach(walk);
    };
    for (const service of model.root.children) if (VISIBLE_SERVICES.has(service.className)) walk(service);
    for (const id of clientParent.keys()) {
      const node = model.bySource.get(world.instanceOf(id)) ?? live.nodeOf.get(world.instanceOf(id));
      if (node && !isVisible(node)) dirty.add(node);
    }
    schedule();
  }

  const unsubscribe = model.onChange((change, node) => {
    if (change.kind === "parent") dirty.add(node);
    else if (change.kind === "attr") attrs.set(`${node.id}:${change.name}`, [node, change.name]);
    else if (change.kind === "terrain") {
      // Only Workspace's own Terrain is on clients.
      if (node.parent?.className !== "Workspace" || node.parent.parent !== model.root) return;
      terrainNode = node;
      for (const key of change.keys) terrainDirty.add(key);
    }
    else if (change.kind === "prop") {
      props.set(`${node.id}:${change.key}`, [node, change.key]);
      // Tags travel as shared strings: their key is hashed asynchronously first.
      if (change.key === "Tags" && typeof node.props.get("Tags") === "string") {
        void world.prepareSharedKeys?.([Buffer.from(node.props.get("Tags"), "utf8")]).then(schedule);
        return;
      }
    } else return;
    schedule();
  });
  reconcile();
  trace?.({ ev: "attach", known: clientParent.size });
  log(`live replication attached (${clientParent.size} instances known to the client)`);
  return {
    stats,
    /** Resolves once everything changed so far has been sent (the join's catch-up), or after timeoutMs. */
    caughtUp(timeoutMs = 120000) {
      return new Promise((resolve) => {
        const timeout = setTimeout(resolve, timeoutMs);
        idle.push(() => { clearTimeout(timeout); resolve(); });
        if (!timer && !queue.length && !workLeft() && !held.size && !awaitingKey.size && !dirty.size && !terrainDirty.size) pump();
      });
    },
    /** Records waiting to be sent (pacing). */
    pending: () => queuedRecords + workLeft() + held.size,
    close() {
      trace?.({ ev: "close" });
      unsubscribe();
      if (timer) clearTimeout(timer);
      if (pumping) clearTimeout(pumping);
      queue.length = 0;
      work.length = 0;
      workHead = 0;
      queued.clear();
    }
  };
}
