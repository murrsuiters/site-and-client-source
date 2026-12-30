// Server-side script runtime.
//
// ServerDataModel is the host's authoritative instance tree, built from the
// whole place file (server-only containers included; they never replicate).
// LuauRuntime starts tools/luau-host/luau-host, runs every enabled server
// Script in it, and answers its requests (property reads/writes, method calls,
// Instance.new, event connections) against the DataModel.
//
// Changes made by scripts are recorded in `changes` for the replicator. Sending
// them to clients needs incremental replication, which
// is not implemented yet.
import { Props } from "./props.mjs";
import { PackedRef } from "./packed-storage.mjs";
import { DataStoreFile } from "./datastore-file.mjs";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, statSync } from "node:fs";
import { createInterface } from "node:readline";
import { dirname } from "node:path";
import { brickColors } from "../brick-colors.mjs";
import { loadSchema } from "./schema.mjs";
import { box, boxesOverlap } from "./touch.mjs";
import { findSurfaceJoints } from "./joints.mjs";
import { readEnumNames } from "./world-replication.mjs";
import * as api from "./roblox-api.mjs";
import { parse as parseModel } from "./rbx-binary.mjs";
import { typesOf as readerTypesOf } from "./place-reader.mjs";
import { decodeAttributes, plainAttribute } from "./attributes.mjs";
import { terrainCall, terrainProperty, NOT_TERRAIN, gridOf, raycastTerrain } from "./terrain-api.mjs";
import { zstdCompressSync, zstdDecompressSync, deflateRawSync, inflateRawSync, gunzipSync } from "node:zlib";
import { openTrace, traceEnv, DETERMINISTIC, deterministicRandom } from "./rpc-trace.mjs";

// LUAU_HOST overrides the binary (tests); Windows uses luau-host.exe.
const HOST = process.env.LUAU_HOST ? new URL(`file://${process.env.LUAU_HOST}`)
  : new URL(`../tools/luau-host/luau-host${process.platform === "win32" ? ".exe" : ""}`, import.meta.url);
const PRELUDE = new URL("../tools/luau-host/prelude.luau", import.meta.url);
// How long a name lookup that gave a Roblox user's id makes that id mean the Roblox user for
// GetHumanoidDescriptionFromUserId (scripts ask right after the lookup).
const ROBLOX_LOOKUP_MS = 10_000;

const BRICK_NAMES = {
  1: "White", 5: "Brick yellow", 21: "Bright red", 23: "Bright blue", 24: "Bright yellow",
  26: "Black", 28: "Dark green", 37: "Bright green", 194: "Medium stone grey",
  199: "Dark stone grey", 1001: "Institutional white", 1003: "Really black", 1004: "Really red",
  1010: "Really blue", 1009: "New Yeller", 1020: "Lime green"
};

// Which class each alias below belongs to (others keep Roblox's own name:
// a Frame's Size, a ParticleEmitter's Color).
const ALIAS_CLASS = { Size: "BasePart", Color: "BasePart", Shape: "BasePart", FormFactor: "BasePart", Velocity: "BasePart",
  AssemblyLinearVelocity: "BasePart", AssemblyAngularVelocity: "BasePart", Health: "Humanoid", CoordinateFrame: "Camera",
  WorldPivot: "Model" };
// Property names scripts use that differ from how the place file stores them.
const ALIASES = { Size: "size", Color: "Color3uint8", Shape: "shape", FormFactor: "formFactorRaw",
  className: "ClassName", Health: "Health_XML", Text: "Text", Velocity: "Velocity",
  AssemblyLinearVelocity: "Velocity", AssemblyAngularVelocity: "RotVelocity", CoordinateFrame: "CFrame",
  WorldPivot: "WorldPivotData" };

const DEFAULTS = {
  Part: { Anchored: false, CanCollide: true, Transparency: 0, Reflectance: 0, size: [4, 1.2, 2],
    CFrame: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1], Color3uint8: [163 / 255, 162 / 255, 165 / 255], BrickColor: 194 },
  Humanoid: { Health_XML: 100, MaxHealth: 100, WalkSpeed: 16, JumpPower: 50, JumpHeight: Math.fround(7.2) },
  Message: { Text: "" }, Hint: { Text: "" },
  IntValue: { Value: 0 }, NumberValue: { Value: 0 }, StringValue: { Value: "" }, BoolValue: { Value: false },
  ObjectValue: { Value: null }, Color3Value: { Value: [0, 0, 0] }, Vector3Value: { Value: [0, 0, 0] },
  BodyPosition: { position: [0, 0, 0], maxForce: [4000, 4000, 4000] }, BodyVelocity: { velocity: [0, 0, 0] },
  Sound: { SoundId: "", Volume: 0.5, Looped: false }
};
// Values a property has when the place file doesn't store it (read-only defaults).
const READ_DEFAULTS = {
  Humanoid: { Health_XML: 100, MaxHealth: 100, WalkSpeed: 16, JumpPower: 50, JumpHeight: Math.fround(7.2), UseJumpPower: true,
    HipHeight: 0, AutoRotate: true, RigType: 0, TargetPoint: [0, 0, 0] },
  Players: { CharacterAutoLoads: true, RespawnTime: 5, MaxPlayers: 12 },
  Workspace: { Gravity: 196.2 }
};
const PART_CLASSES = new Set(["Part", "WedgePart", "CornerWedgePart", "TrussPart", "SpawnLocation", "Seat",
  "VehicleSeat", "MeshPart", "UnionOperation", "SkateboardPlatform", "FlagStand"]);
const CLASS_PARENTS = { BasePart: PART_CLASSES, PVInstance: new Set([...PART_CLASSES, "Model", "Workspace"]),
  Model: new Set(["Model", "Workspace", "Tool"]), ValueBase: new Set(Object.keys(DEFAULTS).filter((k) => k.endsWith("Value"))),
  BaseScript: new Set(["Script", "LocalScript"]), LuaSourceContainer: new Set(["Script", "LocalScript", "ModuleScript"]) };

class Node {
  constructor(id, className, props = new Props()) {
    this.id = id;
    this.className = className;
    this.props = props;
    this.parent = null;
    this._children = [];
    this.source = null; // rbx-reader instance this came from, for replication mapping
    // A packed blob holding what is under this node (packed-storage.mjs):
    // its children become nodes the first time they are asked for.
    this.packed = null;
    // A copy of a packed container (K.7): the copy it belongs to (CopyScope).
    this.packedScope = null;
  }

  get children() {
    if (this.packed !== null) this.packed.model.unpack(this);
    return this._children;
  }

  set children(list) {
    this.packed = null;
    this._children = list;
  }

  get name() {
    return this.props.get("Name") ?? this.className;
  }
}

// Copies stay packed (K.7): Clone() of a container that is still packed
// gives a node with the same blob, whose objects are decoded from it when
// first asked for, as the original's are (GOATED(ECH)'s animation handler
// clones a KeyframeSequence for each emote; NepGame copies its 157,000-object
// Morphs folder twice at startup). A CopyScope belongs to one Clone() call:
// the copied containers' nodes by blob (roots), the nodes decoded for them so
// far (nodes), and the clone's map of copied nodes, so that references
// inside the copy reach the copy's objects and the others the original's.
// Measured: NepGame right after loading 586 -> 490 MB, but a minute later
// its scripts have walked the copy (360,355 nodes either way), and
// GOATED(ECH)'s clones go to Workspace or a character, which replication
// sends to every player (so they are unpacked at once). Off by default
// until replication can send packed copies without unpacking them;
// LAZY_CLONES=1 turns it on.
const LAZY_CLONES = process.env.LAZY_CLONES === "1";
class CopyScope {
  constructor(map) { this.roots = new Map(); this.nodes = new Map(); this.map = map; }
}
/** A reference to an object of a lazy copy: its scope, blob and index there. */
class ScopedRef {
  constructor(scope, blob, local) { this.scope = scope; this.blob = blob; this.local = local; }
}

export class ServerDataModel {
  // packed: the place's PackedStore (ServerStorage kept packed, packed-storage.mjs).
  constructor(roots, { packed = null } = {}) {
    this.nodes = new Map();
    this.bySource = new Map();
    this.nextId = 1;
    this.changes = [];
    this.listeners = [];
    this.root = new Node(0, "DataModel", new Props([["Name", "Game"]]));
    this.startedAt = Date.now();
    this.nodes.set(0, this.root);
    this.packed = packed;
    // This DataModel's view of the packed blobs: what it unpacked of each
    // (nodes) is its own; the blob itself (bytes, names) is the store's, which
    // several servers of one place can share (K.9).
    this.blobs = packed ? packed.blobs.map((blob) => Object.assign(Object.create(blob), { model: this, nodes: null })) : [];
    if (packed) {
      for (const [className, types] of packed.classTypes) {
        let known = CLASS_TYPES.get(className);
        if (!known) CLASS_TYPES.set(className, known = new Map());
        for (const [key, type] of types) if (!known.has(key)) known.set(key, type);
      }
    }
    for (const instance of roots) this.#adopt(instance, this.root);
  }

  #adopt(instance, parent) {
    // Property types as the place file stores them, one table per class
    // (a table per instance cost NepGame 0.5 GB).
    let types = CLASS_TYPES.get(instance.ClassName);
    if (!types) CLASS_TYPES.set(instance.ClassName, types = new Map());
    let props;
    if (instance.props instanceof Props) {
      // Read by place-reader.mjs: the node shares the instance's values
      // until either side changes one (copy on write), and the file's
      // types are per class there.
      props = Props.copyOf(instance.props);
      if (!READER_TYPES_TAKEN.has(instance.ClassName)) {
        READER_TYPES_TAKEN.add(instance.ClassName);
        for (const [key, type] of readerTypesOf(instance.ClassName)) if (!types.has(key)) types.set(key, type);
      }
    } else {
      // Instances of a class share one layout of their properties (props.mjs).
      props = new Props();
      for (const [key, property] of Object.entries(instance.Properties ?? {})) {
        if (key === "Parent") continue;
        props.set(key, property.value);
        if (property.type && !types.has(key)) types.set(key, property.type);
      }
    }
    const node = this.#create(instance.ClassName, props);
    this.#readAttributes(node);
    node.source = instance;
    // A worn avatar item's catalog id (avatar.mjs).
    if (instance.assetId) node.assetId = instance.assetId;
    this.bySource.set(instance, node);
    node.parent = parent;
    parent.children.push(node);
    // ServerStorage: what is under it stays packed until asked for.
    if (this.packed && parent === this.root) { const blob = this.packed.rootBlobOf(instance); node.packed = blob ? this.blobs[blob.id] : null; }
    for (const child of instance.Children ?? []) {
      if ((child.Parent ?? child.Properties?.Parent?.value) === instance) this.#adopt(child, node);
    }
    return node;
  }

  /**
   * A packed node's children (and what is under them, down to the next
   * packed containers) become nodes: the place's objects as the file has
   * them, not a change (nothing is recorded or fired).
   */
  unpack(node) {
    const blob = node.packed;
    node.packed = null;
    if (!blob?.data) return;
    const scope = node.packedScope;
    if (scope) {
      // A lazy copy's container: a fresh set of nodes from the same blob.
      const nodes = this.#fromBlob(blob, node, null, scope);
      scope.nodes.set(blob.id, nodes);
      this.unpacked = (this.unpacked ?? 0) + nodes.length;
      return;
    }
    if (blob.nodes) return;
    const nodes = this.#fromBlob(blob, node, null);
    blob.nodes = nodes;
    // The blob stays (on disk, K.5): copies made later decode it again.
    this.unpacked = (this.unpacked ?? 0) + nodes.length;
  }

  /**
   * Nodes for a blob's objects under owner. copies: null when unpacking (a
   * nested container's node keeps its own blob, packed), or a Map(blob id ->
   * nodes) when cloning (nested blobs are decoded too, into copies).
   */
  #fromBlob(blob, owner, copies, scope = null) {
    const d = this.packed.decode(blob);
    const nodes = new Array(d.count);
    for (let i = 0; i < d.count; i++) {
      const e = d.entries[i];
      const props = new Props();
      for (let k = 0; k < e.length; k += 2) props.set(e[k], e[k + 1]);
      const node = this.#create(d.classNames[i], props);
      this.#readAttributes(node);
      if (d.refs[i]) node.packedRefs = true;
      nodes[i] = node;
    }
    for (const local of d.order) {
      const node = nodes[local];
      const parent = d.parent[local] < 0 ? owner : nodes[d.parent[local]];
      node.parent = parent;
      parent._children.push(node);
    }
    if (copies) {
      copies.set(blob.id, nodes);
      for (let i = 0; i < d.count; i++) if (d.nested[i] >= 0) this.#fromBlob(this.blobs[d.nested[i]], nodes[i], copies);
    } else {
      for (let i = 0; i < d.count; i++) if (d.nested[i] >= 0) { nodes[i].packed = this.blobs[d.nested[i]]; nodes[i].packedScope = scope; }
      // References between objects of this blob; in a lazy copy, the others
      // become references within the copy (resolved when used).
      for (const node of nodes) {
        if (!node.packedRefs) continue;
        for (const [key, value] of node.props) {
          if (value instanceof PackedRef && value.blob === blob.id) node.props.set(key, nodes[value.local]);
          else if (scope && value instanceof PackedRef) node.props.set(key, new ScopedRef(scope, value.blob, value.local));
          else if (scope && value && typeof value === "object" && this.bySource.has(value)) {
            const target = this.bySource.get(value);
            if (scope.map.has(target)) node.props.set(key, scope.map.get(target));
          }
        }
      }
    }
    return nodes;
  }

  /** The node a PackedRef points at, unpacking what holds it (null if it is gone). */
  #materialize(ref) {
    const blob = this.blobs[ref.blob];
    if (!blob) return null;
    if (!blob.nodes) {
      const owner = blob.owner ? this.#materialize(blob.owner) : this.#rootOf(blob);
      if (!owner) return null;
      void owner.children; // unpacks it
    }
    return blob.nodes?.[ref.local] ?? null;
  }

  /** Whether blob b is one of a scope's copied containers or under one: that container's blob id, or -1. */
  #scopeRoot(scope, b) {
    for (let id = b; id !== undefined && id !== null;) {
      if (scope.roots.has(id)) return id;
      id = this.blobs[id]?.owner?.blob;
    }
    return -1;
  }

  /** The node a ScopedRef points at: in the copy if it is within it, else the original's (or its copy in the clone). */
  #materializeScoped(ref) {
    const { scope, blob: b, local } = ref;
    if (this.#scopeRoot(scope, b) < 0) {
      const original = this.#materialize(new PackedRef(b, local));
      return original && scope.map.has(original) ? scope.map.get(original) : original;
    }
    let nodes = scope.nodes.get(b);
    if (!nodes) {
      const holder = scope.roots.get(b) ?? (() => {
        const owner = this.blobs[b].owner;
        return owner ? this.#materializeScoped(new ScopedRef(scope, owner.blob, owner.local)) : null;
      })();
      if (!holder) return null;
      void holder.children; // unpacks it into the scope
      nodes = scope.nodes.get(b);
    }
    return nodes?.[local] ?? null;
  }

  #rootOf(blob) {
    for (const [instance, id] of this.packed.rootInstances) if (id === blob.id) return this.bySource.get(instance) ?? null;
    return null;
  }

  /** Attributes and CollectionService tags saved in the place file. */
  #readAttributes(node) {
    const props = node.props;
    const attributes = props.get("AttributesSerialize");
    if (typeof attributes === "string" && attributes.length > 4) {
      const decoded = decodeAttributes(Buffer.from(attributes, "latin1"));
      if (decoded.size) {
        node.attrRaw = decoded;
        node.attributes = new Map([...decoded].map(([k, v]) => [k, plainAttribute(v)]));
      }
    }
    const tags = props.get("Tags");
    if (typeof tags === "string" && tags) node.tags = new Set(Buffer.from(tags, "latin1").toString("utf8").split("\0").filter(Boolean));
  }

  /** Adds an rbx-reader-shaped instance tree under parent (once per source object). */
  adoptInto(instance, parent) {
    const existing = this.bySource.get(instance);
    if (existing) {
      if (existing.parent !== parent) this.setParent(existing, parent);
      return existing;
    }
    const node = this.#adopt(instance, parent);
    // Live replication sends it to the clients that don't have it yet (a
    // joining player's character, to the players already in the game).
    this.#record("parent", node, { from: null, to: parent.id });
    this.emit(parent, "ChildAdded", [node]);
    return node;
  }

  /** Adds an rbx-reader-shaped tree with no parent (assets: require(id), accessories). */
  adoptDetached(instance) {
    const holder = new Node(-1, "Folder");
    const node = this.#adopt(instance, holder);
    node.parent = null;
    return node;
  }

  #create(className, props) {
    const node = new Node(this.nextId++, className, props);
    this.nodes.set(node.id, node);
    return node;
  }

  // Instance references inside properties still point at rbx-reader objects
  // until resolved here.
  resolve(value) {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      if (this.bySource.has(value)) return this.bySource.get(value);
      if (value instanceof PackedRef) return this.#materialize(value);
      if (value instanceof ScopedRef) return this.#materializeScoped(value);
    }
    return value;
  }

  newInstance(className) {
    const node = this.#create(className, new Props(Object.entries(DEFAULTS[className] ?? {})));
    node.props.set("Name", className);
    this.#record("new", node);
    return node;
  }

  setParent(node, parent) {
    if (node === this.root) throw new Error("The DataModel cannot be reparented");
    if (node.locked) throw new Error(`The Parent property of ${node.name} is locked, current parent: NULL, new parent ${parent?.name ?? "NULL"}`);
    for (let p = parent; p; p = p.parent) if (p === node) throw new Error("Attempt to set parent to a descendant");
    const old = node.parent;
    if (old) old.children.splice(old.children.indexOf(node), 1);
    node.parent = parent;
    if (parent) parent.children.push(node);
    this.#record("parent", node, { from: old?.id ?? null, to: parent?.id ?? null });
    if (old) this.emit(old, "ChildRemoved", [node]);
    if (node.className === "Tool") {
      const isCharacter = (n) => n?.className === "Model" && n.children.some((c) => c.className === "Humanoid");
      if (isCharacter(old) && !isCharacter(parent)) this.emit(node, "Unequipped", []);
      if (isCharacter(parent) && !isCharacter(old)) this.emit(node, "Equipped", [null]);
    }
    if (parent) {
      this.emit(parent, "ChildAdded", [node]);
      if (node.className === "Player" && parent.className === "Players") this.emit(parent, "PlayerAdded", [node]);
      for (let p = parent; p; p = p.parent) this.emit(p, "DescendantAdded", [node]);
    }
  }

  clone(node) {
    // References to instances inside the cloned tree point at the copies
    // (Motor6D Part0/Part1, Model.PrimaryPart, ObjectValue.Value), as in Roblox.
    // What is packed in the tree is copied from its blobs (copies: blob id ->
    // the new nodes) and stays packed in the original.
    const map = new Map();
    const copies = new Map();
    const scope = LAZY_CLONES && this.packed ? new CopyScope(map) : null;
    const copy = this.#copyTree(node, map, copies, scope);
    const inCopy = (value) => {
      if (value instanceof PackedRef) {
        const made = copies.get(value.blob)?.[value.local];
        if (made) return made;
        // Into a container copied lazily: a reference within the copy.
        if (scope?.roots.size && this.#scopeRoot(scope, value.blob) >= 0) return new ScopedRef(scope, value.blob, value.local);
        const live = this.blobs[value.blob]?.nodes?.[value.local];
        return live && map.has(live) ? map.get(live) : null;
      }
      if (value instanceof ScopedRef) {
        const target = this.#materializeScoped(value);
        return target && map.has(target) ? map.get(target) : null;
      }
      const target = this.resolve(value);
      return target && typeof target === "object" && map.has(target) ? map.get(target) : null;
    };
    for (const copied of map.values()) {
      for (const [key, value] of copied.props) {
        const target = inCopy(value);
        if (target) copied.props.set(key, target);
      }
    }
    for (const nodes of copies.values()) {
      for (const copied of nodes) {
        if (!copied.packedRefs) continue;
        for (const [key, value] of copied.props) {
          if (!value || typeof value !== "object" || Array.isArray(value)) continue;
          const target = inCopy(value);
          if (target) copied.props.set(key, target);
        }
      }
    }
    return copy;
  }

  #copyTree(node, map, copies, scope = null) {
    const copy = this.#create(node.className, Props.copyOf(node.props));
    map.set(node, copy);
    if (node.tags) copy.tags = new Set(node.tags);
    if (node.attributes) copy.attributes = new Map(node.attributes);
    if (node.attrRaw) copy.attrRaw = new Map(node.attrRaw);
    if (node.assetId) copy.assetId = node.assetId;
    if (node.packedRefs) copy.packedRefs = true;
    if (node.packed !== null) {
      if (scope) {
        // Still packed: the copy keeps the blob and decodes it when asked (K.7).
        copy.packed = node.packed;
        copy.packedScope = scope;
        scope.roots.set(node.packed.id, copy);
        return copy;
      }
      this.#fromBlob(node.packed, copy, copies);
      return copy;
    }
    for (const child of node.children) {
      const childCopy = this.#copyTree(child, map, copies, scope);
      childCopy.parent = copy;
      copy.children.push(childCopy);
    }
    return copy;
  }

  destroy(node) {
    if (node.destroyed) return;
    node.destroyed = true;
    this.emit(node, "Destroying", []);
    node.packed = null; // what is still packed under it goes with it
    for (const child of [...node.children]) this.destroy(child);
    if (node.parent) this.setParent(node, null);
    node.locked = true; // Parent can't be set again (Roblox: "The Parent property ... is locked")
  }

  set(node, key, value) {
    node.props.set(key, value);
    node.rev = (node.rev ?? 0) + 1; // cached replication records are rebuilt
    // Place instances are in every join's initial data as the file has
    // them: what scripts changed since goes to each joining client
    // (live-replication.mjs reconcile).
    if (node.source) (node.changedKeys ??= new Set()).add(key);
    this.#record("prop", node, { key });
    this.emit(node, "Changed", [key === "Health_XML" ? "Health" : key]);
    // Humanoid death: Died fires once when Health reaches 0.
    if (node.className === "Humanoid" && key === "Health_XML" && Number(value) <= 0 && !node.dead) {
      node.dead = true;
      this.emit(node, "Died", []);
      this.onDied?.(node);
    }
  }

  /** Terrain voxels changed (network chunk keys, terrain.mjs): live replication sends them. */
  terrainChanged(node, keys) {
    this.#record("terrain", node, { keys });
  }

  attributeChanged(node, name) {
    node.rev = (node.rev ?? 0) + 1; // its record carries the attributes
    if (node.source) (node.changedAttrs ??= new Set()).add(name);
    this.#record("attr", node, { name });
    this.emit(node, "AttributeChanged", [name]);
  }

  /** Instances under the game tree with the tag. */
  tagged(tag) {
    const out = [];
    const walk = (n) => {
      if (n.tags?.has(tag)) out.push(n);
      if (n.packed !== null && !this.packed.hasTag(n.packed, tag)) return; // nothing packed under it has the tag
      n.children.forEach(walk);
    };
    walk(this.root);
    return out;
  }

  isA(node, className) {
    return node.className === className || className === "Instance" || api.isA(node.className, className) || CLASS_PARENTS[className]?.has(node.className) || false;
  }

  findFirstChild(node, name, recursive) {
    for (const child of node.children) {
      if (child.name === name) return child;
      // A packed child is searched only if its blobs have an object of that name.
      // (Not into a KeyframeSequence: its Keyframes and Poses are never what a script looking for a name in an animation folder wants.)
      if (recursive && child.className !== "KeyframeSequence" && (child.packed === null || this.packed.hasName(child.packed, name))) {
        const found = this.findFirstChild(child, name, true);
        if (found) return found;
      }
    }
    return null;
  }

  service(nameOrClass) {
    return this.root.children.find((c) => c.className === nameOrClass || c.name === nameOrClass) ?? null;
  }

  /** A service, created the first time it is asked for if Roblox has it (GetService). */
  ensureService(className) {
    const found = this.service(className);
    if (found || !api.isService(className)) return found;
    const node = this.#create(className, new Props([["Name", className]]));
    node.parent = this.root;
    this.root.children.push(node);
    return node;
  }

  fullName(node) {
    const parts = [];
    for (let n = node; n && n !== this.root; n = n.parent) parts.unshift(n.name);
    return parts.join(".");
  }

  onEvent(fn) {
    this.listeners.push(fn);
  }

  emit(node, event, args) {
    for (const fn of this.listeners) fn(node, event, args);
  }

  /** fn(change, node) for every change; returns an unsubscribe function. */
  onChange(fn) {
    (this.changeListeners ??= new Set()).add(fn);
    return () => this.changeListeners.delete(fn);
  }

  #record(kind, node, extra = {}) {
    const change = { kind, id: node.id, ...extra };
    for (const fn of this.changeListeners ?? []) fn(change, node);
    this.changes.push(change);
    if (this.changes.length > 10000) this.changes.splice(0, 5000);
  }
}

// Legacy APIs use lower-case names (findFirstChild, clone); map them to the canonical form.
const canonical = (name) => name[0].toUpperCase() + name.slice(1);

// className -> Map(property -> rbx-reader type), from the place file.
const CLASS_TYPES = new Map();
// Classes whose place-reader.mjs types are in CLASS_TYPES already.
const READER_TYPES_TAKEN = new Set();

// rbx-reader's names for the types place files store -> Roblox's.
const FILE_TYPES = { UDim: "UDim", UDim2: "UDim2", Ray: "Ray", Faces: "Faces", Axes: "Axes", BrickColor: "BrickColor",
  Color3: "Color3", Color3uint8: "Color3uint8", Vector2: "Vector2", Vector3: "Vector3", Vector2int16: "Vector2int16",
  Vector3int16: "Vector3int16", CFrame: "CFrame", NumberSequence: "NumberSequence", ColorSequence: "ColorSequence",
  NumberRange: "NumberRange", Rect2D: "Rect", PhysicalProperties: "PhysicalProperties" };
/** A property's type for Luau: "Enum:<name>", a data type's name, or null (primitives, instances, unknown). */
function typeOf(node, key, requested = key) {
  const info = api.property(node.className, requested) ?? (key !== requested ? api.property(node.className, key) : null);
  if (info) return info.category === "E" ? `Enum:${info.type}` : info.category === "D" ? info.type : null;
  return FILE_TYPES[CLASS_TYPES.get(node.className)?.get(key)] ?? null;
}
const enumOut = (enumName, v) => ({ $enum: `${enumName}.${api.enumItemName(enumName, v) ?? v}`, v });

// Densities of Roblox's materials (mass = density x volume).
const DENSITY = { Plastic: 0.7, SmoothPlastic: 0.7, Neon: 0.7, Wood: 0.35, WoodPlanks: 0.35, Marble: 2.56, Slate: 2.69,
  Concrete: 2.4, Granite: 2.69, Brick: 1.92, Pebble: 2.4, Cobblestone: 2.69, CorrodedMetal: 7.85, DiamondPlate: 7.85,
  Foil: 2.7, Metal: 7.85, Grass: 0.9, LeafyGrass: 0.9, Sand: 1.6, Fabric: 0.7, Ice: 0.919, Glacier: 0.919, Glass: 2.4,
  ForceField: 2.4, Snow: 0.9, Ground: 0.9, Mud: 0.9, Rock: 2.69, Sandstone: 2.69, Basalt: 2.69, Asphalt: 2.36,
  Limestone: 2.69, Pavement: 2.69, Salt: 2.16, CrackedLava: 2.69, Cardboard: 0.7, Carpet: 1.1, CeramicTiles: 2.4,
  ClayRoofTiles: 2, RoofShingles: 2.36, Leather: 0.86, Plaster: 0.75, Rubber: 1.3 };
function massOf(node) {
  const size = node.props.get("size") ?? node.props.get("Size");
  if (!Array.isArray(size)) return 0;
  const custom = node.props.get("CustomPhysicalProperties");
  const density = custom?.CustomPhysics ? Number(custom.Density) : DENSITY[api.enumItemName("Material", node.props.get("Material") ?? 256)] ?? 0.7;
  let volume = size[0] * size[1] * size[2];
  const shape = Number(node.props.get("shape") ?? node.props.get("Shape") ?? 1);
  if (node.className === "Part" && shape === 0) volume = 4 / 3 * Math.PI * (Math.min(...size) / 2) ** 3;
  else if (node.className === "Part" && shape === 2) volume = Math.PI * (Math.min(size[1], size[2]) / 2) ** 2 * size[0];
  else if (node.className === "WedgePart") volume /= 2;
  else if (node.className === "CornerWedgePart") volume /= 3;
  return density * volume;
}

// Orientation (Y, then X, then Z) and Rotation (X, Y, Z) in degrees <-> a CFrame's rotation.
const DEG = 180 / Math.PI;
function eulerOf(cf, order) {
  const r = (i, j) => cf[3 + i * 3 + j];
  const clamp = (v) => Math.max(-1, Math.min(1, v));
  const angles = order === "YXZ"
    ? [Math.asin(clamp(-r(1, 2))), Math.atan2(r(0, 2), r(2, 2)), Math.atan2(r(1, 0), r(1, 1))]
    : [Math.atan2(-r(1, 2), r(2, 2)), Math.asin(clamp(r(0, 2))), Math.atan2(-r(0, 1), r(0, 0))];
  return angles.map((a) => Math.round(a * DEG * 1e4) / 1e4 + 0);
}
function mat3(a, b) {
  const out = [];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) out.push(a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j]);
  return out;
}
function rotationFrom(degrees, order) {
  const [x, y, z] = degrees.map((d) => Number(d) / DEG);
  const X = [1, 0, 0, 0, Math.cos(x), -Math.sin(x), 0, Math.sin(x), Math.cos(x)];
  const Y = [Math.cos(y), 0, Math.sin(y), 0, 1, 0, -Math.sin(y), 0, Math.cos(y)];
  const Z = [Math.cos(z), -Math.sin(z), 0, Math.sin(z), Math.cos(z), 0, 0, 0, 1];
  return order === "YXZ" ? mat3(mat3(Y, X), Z) : mat3(mat3(X, Y), Z);
}
const IDENTITY = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
const ref = (n) => (n && typeof n === "object" && n.id !== undefined ? { $i: n.id } : null);
const NO = Symbol("not handled");
// A call the host can't answer yet (it is getting something from Roblox:
// roblox-fetch.mjs): the prelude waits a moment and asks again.
const WAIT = { $wait: true };
/** A Tool (or its forerunner) is this instance or somewhere in it: what a gear is. */
export const holdsTool = (node) => node.className === "Tool" || node.className === "HopperBin" || (node.children ?? []).some(holdsTool);
const assetIdOf = (value, method) => {
  const id = typeof value === "string" && /^\s*\d+\s*$/.test(value) ? Number(value) : value;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) throw new Error(`${method}: Unable to cast ${typeof value === "string" ? "string" : typeof value} to int64`);
  return id;
};
const ACCESSORY_PROPS = ["HatAccessory", "HairAccessory", "FaceAccessory", "NeckAccessory", "ShouldersAccessory",
  "FrontAccessory", "BackAccessory", "WaistAccessory"];
const LIMBS = ["Head", "Torso", "LeftArm", "RightArm", "LeftLeg", "RightLeg"];
// An R6 Head's attachments (where a classic head has them).
const R6_HEAD_ATTACHMENTS = { FaceCenterAttachment: [0, 0, 0], FaceFrontAttachment: [0, 0, -0.6], HairAttachment: [0, 0.6, 0], HatAttachment: [0, 0.6, 0] };
// R6 body part meshes by HumanoidDescription property (CharacterMesh.BodyPart).
const BODY_PART_OF = { Torso: 1, LeftArm: 2, RightArm: 3, LeftLeg: 4, RightLeg: 5 };
// AccessoryType of a rigid accessory by its HumanoidDescription property.
const ACCESSORY_TYPE_OF = { HatAccessory: "Hat", HairAccessory: "Hair", FaceAccessory: "Face", NeckAccessory: "Neck",
  ShouldersAccessory: "Shoulder", FrontAccessory: "Front", BackAccessory: "Back", WaistAccessory: "Waist" };
// A user's accessory adjustment (Roblox's avatar editor: the avatar API's
// asset "meta" { position, rotation, scale }, in a HumanoidDescription's
// AccessoryBlob as Position, Rotation, Scale): [x, y, z] each, or null.
const adjustVec = (v, fallback) => (v == null ? null : Array.isArray(v) ? [0, 1, 2].map((i) => Number(v[i] ?? fallback))
  : [Number(v.X ?? v.x ?? fallback), Number(v.Y ?? v.y ?? fallback), Number(v.Z ?? v.z ?? fallback)]);
function accessoryAdjustment(meta) {
  if (!meta || typeof meta !== "object") return null;
  const adjust = { position: adjustVec(meta.position ?? meta.Position, 0), rotation: adjustVec(meta.rotation ?? meta.Rotation, 0), scale: adjustVec(meta.scale ?? meta.Scale, 1) };
  return adjust.position || adjust.rotation || adjust.scale ? adjust : null;
}
// Catalog asset types: the name GetCharacterAppearanceInfoAsync gives each,
// and the HumanoidDescription property it fills ("layered:<type>" goes in
// AccessoryBlob).
const ASSET_TYPES = {
  2: ["TShirt", "GraphicTShirt"], 8: ["Hat", "HatAccessory"], 11: ["Shirt", "Shirt"], 12: ["Pants", "Pants"],
  17: ["Head", "Head"], 18: ["Face", "Face"], 27: ["Torso", "Torso"], 28: ["RightArm", "RightArm"], 29: ["LeftArm", "LeftArm"],
  30: ["LeftLeg", "LeftLeg"], 31: ["RightLeg", "RightLeg"], 41: ["HairAccessory", "HairAccessory"], 42: ["FaceAccessory", "FaceAccessory"],
  43: ["NeckAccessory", "NeckAccessory"], 44: ["ShoulderAccessory", "ShouldersAccessory"], 45: ["FrontAccessory", "FrontAccessory"],
  46: ["BackAccessory", "BackAccessory"], 47: ["WaistAccessory", "WaistAccessory"], 48: ["ClimbAnimation", "ClimbAnimation"],
  50: ["FallAnimation", "FallAnimation"], 51: ["IdleAnimation", "IdleAnimation"], 52: ["JumpAnimation", "JumpAnimation"],
  53: ["RunAnimation", "RunAnimation"], 54: ["SwimAnimation", "SwimAnimation"], 55: ["WalkAnimation", "WalkAnimation"],
  61: ["EmoteAnimation", null], 78: ["MoodAnimation", "MoodAnimation"], 79: ["DynamicHead", "Head"],
  64: ["TShirtAccessory", "layered:TShirt"], 65: ["ShirtAccessory", "layered:Shirt"], 66: ["PantsAccessory", "layered:Pants"],
  67: ["JacketAccessory", "layered:Jacket"], 68: ["SweaterAccessory", "layered:Sweater"], 69: ["ShortsAccessory", "layered:Shorts"],
  70: ["LeftShoeAccessory", "layered:LeftShoe"], 71: ["RightShoeAccessory", "layered:RightShoe"],
  72: ["DressSkirtAccessory", "layered:DressSkirt"], 76: ["EyebrowAccessory", "layered:Eyebrow"], 77: ["EyelashAccessory", "layered:Eyelash"]
};
const CLOTHING = [["Shirt", "Shirt"], ["Pants", "Pants"], ["GraphicTShirt", "ShirtGraphic"]];
const limbKey = (limb) => limb[0].toLowerCase() + limb.slice(1);

let enumNames = null;
/** An enum's index in this build's schema enum list (its wire id). */
function enumIndex(name) {
  enumNames ??= readEnumNames(readFileSync(new URL("./schema/version-1ef59424f70d4932.bin", import.meta.url)));
  const index = enumNames.indexOf(name);
  if (index < 0) throw new Error(`enum ${name} is not in the schema`);
  return index;
}

// How long a seat a script places takes to be sat on (ms): on Roblox the
// client sits once the seat has reached it (Seat.Occupant changes then, not at
// Seat:Sit), and it touches a seat only once it has it. GOATED(ECH)'s sync
// seats are made under both players and seated at once; their own script
// listens for Occupant only a second after they appear (it makes them
// invisible while occupied). As NEW_SEAT_MS in native/scripts/src/runtime.rs.
export const NEW_SEAT_MS = 1250;

export class LuauRuntime {
  constructor(model, { log = console.log, dataFile = null, placeId = null } = {}) {
    this.placeId = placeId;
    // DataStores persist to dataFile (JSON, 3.10); null keeps them in memory.
    this.dataFile = dataFile;
    this.model = model;
    this.log = log;
    // Seats a script placed in the game, and when (Date.now()): see NEW_SEAT_MS.
    this.seatsAdded = new Map();
    // Humanoids sitting in a seat (#sit .. #unsit): see the seat listener below.
    this.seated = new Set();
    this.schema = loadSchema();
    this.connections = new Map();
    this.nextConnection = 1;
    this.stats = { scripts: 0, requests: 0, errors: 0, prints: 0 };
    // Connected clients (remotes.mjs): { player, fire(node, values), invoke(node, values) }.
    this.clients = new Set();
    this.invokes = new Map(); // token -> { resolve, reject } for OnServerInvoke / OnInvoke calls
    this.nextToken = 1;
    this.clientInvokes = new Map(); // token -> promise of an InvokeClient
    this.barriers = new Map();
    // RPC_TRACE (rpc-trace.mjs, off by default): every line with luau-host and every call from outside.
    this.trace = openTrace(placeId);
    this.trace?.({ t: "start", placeId, startedAt: model.startedAt, nextId: model.nextId, env: traceEnv() });
    this.random = { seed: 1 };
    model.onEvent((node, event, args) => this.#fire(node, event, args));
    // Scripts start when they land in Workspace enabled, or are enabled there
    // (gear clones a disabled template into a projectile and enables it).
    // Scripts stop when they leave those places (Remove(), Destroy(), moved
    // to Lighting or ServerStorage), and a copy put back starts over: tycoon
    // kits clone an item, remove the original, and parent the clone on purchase.
    model.onChange((change, node) => {
      if (!this.child) return;
      const enabled = change.kind === "prop" && change.key === "Disabled" && node.props.get("Disabled") === false;
      const disabled = change.kind === "prop" && change.key === "Disabled" && node.props.get("Disabled") === true;
      if (change.kind === "parent" || disabled) {
        const stop = (n) => {
          if (n.ran && (disabled || !this.isRunnable(n))) {
            n.ran = false;
            // During a script's request, the stop rides on the reply so it
            // applies before any other thread resumes (see #onLine).
            if (this.pendingStops) this.pendingStops.push(n.id);
            else this.#send("K", { id: n.id });
          }
          // Nothing packed has run (packed-storage.mjs): it stays packed.
          if (!disabled && n.packed === null) n.children.forEach(stop);
        };
        stop(node);
      }
      if ((change.kind === "parent" && change.to !== null) || enabled) {
        if (this.isRunnable(node)) this.runScriptsIn(node);
      }
    });
    // A seat, or its SeatWeld, left the game (a script destroyed the seat): whoever sat
    // in it stands up now, as on Roblox (Sit false, SeatPart nil, Seated). GOATED(ECH)
    // destroys its sync seats and right after checks Humanoid.Sit to decide whether to
    // make new ones; a Sit still true left the players without seats after a switch.
    model.onChange((change) => {
      if (change.kind !== "parent" || !this.seated.size) return;
      const inGame = (n) => { for (let x = n; x; x = x.parent) if (x === model.root) return !n.destroyed; return false; };
      for (const h of [...this.seated]) if (!h.seatPart || !inGame(h.seatPart) || (h.seatWeld && !inGame(h.seatWeld))) this.#unsit(h);
    });
    // 2.8: respawn RespawnTime seconds after a player's character dies.
    this.templates = new Map(); // player id -> detached copy of the first character
    model.onDied = (humanoid) => {
      const character = humanoid.parent;
      const players = model.service("Players");
      const player = players?.children.find((p) => p.className === "Player" && model.resolve(p.props.get("Character")) === character);
      if (!player || players.props.get("CharacterAutoLoads") === false) return;
      const delay = Number(players.props.get("RespawnTime") ?? 5);
      setTimeout(() => this.#timer({ k: "respawn", player: player.id, character: character.id }, () => {
        if (model.resolve(player.props.get("Character")) === character && player.parent) this.loadCharacter(player);
      }), delay * 1000);
    };
  }

  start() {
    if (!existsSync(HOST)) throw new Error("tools/luau-host/luau-host is not built (see tools/luau-host/build.sh)");
    this.child = spawn(fileURLToPath(HOST), [fileURLToPath(PRELUDE)], { stdio: ["pipe", "pipe", "inherit"] });
    this.ready = new Promise((resolve) => (this.onReady = resolve));
    createInterface({ input: this.child.stdout }).on("line", (line) => this.#onLine(line));
    this.child.on("exit", (code) => this.log(`[luau] host exited (${code})`));
    return this.ready;
  }

  stop() {
    this.saveDataStores();
    this.child?.kill();
  }

  /**
   * The server is closing: every player leaves (PlayerRemoving), then
   * game:BindToClose handlers run (up to timeoutMs, 30 s as on Roblox), then
   * DataStores are saved. Games save player data in those handlers.
   */
  shutdown(timeoutMs = 30000) {
    return this.#outer("shutdown", {}, () => this.#shutdown(timeoutMs));
  }

  #shutdown(timeoutMs) {
    if (this.closing) return this.closing;
    if (!this.child) return Promise.resolve();
    const players = this.model.service("Players");
    for (const player of [...(players?.children ?? [])]) if (player.className === "Player") { try { this.removePlayer(player); } catch {} }
    const token = this.nextToken++;
    this.closing = new Promise((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      this.barriers.set(token, () => { clearTimeout(timer); resolve(); });
      this.#send("X", { token });
    }).then(() => this.saveDataStores());
    return this.closing;
  }

  /** Adds a Player for a joining client (fires Players.ChildAdded / PlayerAdded). */
  addPlayer(options = {}) {
    if (!this.trace) return this.#addPlayer(options);
    const { name, userId, outfit, identity } = options;
    return this.#outer("addPlayer", { name: name ?? null, userId: userId ?? null, outfit: outfit ?? null, identity: identity ?? null,
      hasCharacter: Boolean(options.character), hasPlayer: Boolean(options.playerInstance) }, () => {
      const player = this.#addPlayer(options);
      const character = this.model.resolve(player.props.get("Character"));
      this.trace({ t: "ret", fn: "addPlayer", r: { player: player.id, character: character?.id ?? null, ids: [...this.#ids(player), ...this.#ids(character?.id !== undefined ? character : null)] } });
      return player;
    });
  }

  #addPlayer({ name = "local", userId = 1, character = null, playerInstance = null, loaded = null, outfit = null } = {}) {
    // What the player's avatar wears (avatar.mjs applyAvatar): the appearance APIs answer from it.
    this.outfits ??= new Map();
    if (outfit) this.outfits.set(Number(userId), outfit);
    // A player with this id is here now: the id is theirs, not a Roblox user's a script looked up.
    this.lookedUp?.delete(Number(userId));
    // With playerInstance, the Player is the same object the client was sent,
    // so live replication doesn't create a second one on the client.
    const players = this.model.service("Players");
    let player;
    if (playerInstance) {
      const known = this.model.bySource.has(playerInstance);
      player = this.model.adoptInto(playerInstance, players);
      if (!known) this.model.emit(players, "PlayerAdded", [player]);
    } else {
      player = this.model.newInstance("Player");
      player.props.set("Name", name);
      player.props.set("UserId", userId);
      this.model.setParent(player, players);
    }
    let characterNode = null;
    if (character) {
      // The character the client was sent becomes the player's server-side character.
      characterNode = this.model.adoptInto(character, this.model.service("Workspace"));
      this.model.set(player, "Character", characterNode);
      this.#wearsOutfit(characterNode, userId);
      if (!this.templates.has(player.id)) this.templates.set(player.id, this.model.clone(characterNode));
    }
    // Chat (3.6): a TextSource per default channel, as Roblox's server adds.
    const channels = this.model.service("TextChatService")?.children.find((c) => c.name === "TextChannels");
    for (const channel of channels?.children ?? []) {
      if (channel.className !== "TextChannel" || channel.children.some((c) => c.className === "TextSource" && c.props.get("UserIdReplicated") === player.props.get("UserId"))) continue;
      const source = this.model.newInstance("TextSource");
      source.props.set("Name", player.name);
      source.props.set("UserIdReplicated", Number(player.props.get("UserId") ?? userId));
      source.props.set("CanSend", channel.name !== "RBXSystem");
      this.model.setParent(source, channel);
    }
    if (!player.starterCopies) {
      player.starterCopies = this.copyStarterContent(player, characterNode);
      // After the PlayerAdded handlers have run (they connect CharacterAdded).
      // CharacterAdded once the client has loaded (loaded: a promise from the
      // join), as on Roblox, where the character spawns after the join: a
      // script that moves the character then (NepGame's MapManager teleport)
      // moves it on the client too, instead of being overtaken by the
      // client's own physics while it still loads.
      if (characterNode) Promise.resolve(loaded).then(() => setTimeout(() => this.#timer({ k: "characterAdded", player: player.id, character: characterNode.id }, () => {
        if (!player.destroyed && !player.removedAt) this.model.emit(player, "CharacterAdded", [characterNode]);
      }), 200));
    }
    return player;
  }

  /**
   * Task 2.2: what the server copies for a spawning player. StarterPack goes
   * to the Backpack, StarterGui to the PlayerGui, StarterCharacterScripts to
   * the character. (StarterPlayerScripts is copied by the client itself.)
   * Live replication sends the copies to the client. Returns counts per source.
   */
  copyStarterContent(player, character, { respawn = false } = {}) {
    return this.#outer("copyStarterContent", { player: ref(player), character: ref(character), ...(respawn ? { respawn } : {}) }, () => this.#copyStarterContent(player, character, respawn));
  }

  #copyStarterContent(player, character, respawn = false) {
    const childOf = (node, className) => node?.children.find((child) => child.className === className) ?? null;
    const copy = (from, to, gui = false) => {
      if (!from || !to) return 0;
      let count = 0;
      for (const child of [...from.children]) {
        if (child.props.get("Archivable") === false) continue;
        // A respawn: GUIs with ResetOnSpawn off are still there from the first spawn.
        if (gui && respawn && keptOnSpawn(child)) continue;
        this.model.setParent(this.model.clone(child), to);
        count++;
      }
      return count;
    };
    const backpack = childOf(player, "Backpack");
    const counts = {
      backpack: copy(this.model.service("StarterPack"), backpack),
      playerGui: copy(this.model.service("StarterGui"), childOf(player, "PlayerGui"), true),
      character: copy(childOf(this.model.service("StarterPlayer"), "StarterCharacterScripts"), character)
    };
    // Server Scripts in tools and character scripts run, as in Roblox.
    if (this.child) { this.runScriptsIn(backpack); this.runScriptsIn(character); }
    return counts;
  }

  /**
   * A player left (3.9): PlayerRemoving, then the character and the Player
   * leave the game. The place-file objects they came from are released, so a
   * later join adopts fresh copies (a destroyed instance can't come back).
   */
  removePlayer(player) {
    return this.#outer("removePlayer", { player: ref(player) }, () => this.#removePlayer(player));
  }

  #removePlayer(player) {
    const m = this.model;
    if (!player || player.destroyed || player.removedAt) return;
    const players = m.service("Players");
    m.emit(players, "PlayerRemoving", [player]);
    const character = m.resolve(player.props.get("Character"));
    if (character && typeof character === "object" && character.id !== undefined) {
      m.emit(player, "CharacterRemoving", [character]);
      m.destroy(character);
    }
    // Its chat TextSources go too.
    const channels = m.service("TextChatService")?.children.find((c) => c.name === "TextChannels");
    for (const channel of channels?.children ?? []) {
      for (const source of [...channel.children]) {
        if (source.className === "TextSource" && source.props.get("UserIdReplicated") === player.props.get("UserId")) m.destroy(source);
      }
    }
    // The Player leaves the game but keeps its children for a while, as on
    // Roblox (it is removed, not destroyed, right away): handlers that run a
    // moment later still find player.PlayerGui (N13). Destroyed after 30 s.
    player.removedAt = Date.now();
    m.setParent(player, null);
    this.templates.delete(player.id);
    const released = Date.now();
    const gone = new Set();
    const mark = (node) => { gone.add(node); node.children.forEach(mark); };
    mark(player);
    for (const [source, node] of m.bySource) if (node.destroyed || gone.has(node)) { node.released = released; m.bySource.delete(source); }
    // Destroyed in pieces (about 500 nodes a step, 20 ms apart): the PlayerGui (the animation menu's lists alone hold thousands of buttons)
    // took 300 to 500 ms in one go, and nobody's movement was relayed meanwhile.
    const destroyInPieces = () => {
      const BUDGET = 500;
      const count = (n) => { let c = 1; for (const k of n.children) c += count(k); return c; };
      const stack = [[player, false]];
      const step = () => {
        let spent = 0;
        while (stack.length && spent < BUDGET) {
          const [n, expanded] = stack.pop();
          if (n.destroyed) continue;
          if (expanded) { m.destroy(n); spent++; continue; }
          const size = count(n);
          if (size <= BUDGET || !n.children.length) { m.destroy(n); spent += size; }
          else { stack.push([n, true]); for (const k of [...n.children]) stack.push([k, false]); }
        }
        if (stack.length) setTimeout(step, 20).unref?.();
      };
      step();
    };
    const timer = setTimeout(() => this.#timer({ k: "destroyPlayer", player: player.id }, destroyInPieces), 30000);
    timer.unref?.();
    this.log(`[luau] player ${player.name} left`);
  }

  /**
   * Player:LoadCharacter() (2.8): removes the current character and spawns a
   * fresh copy of the player's first one. The client is sent the new model
   * (live replication) and Player.Character, and takes control of it.
   */
  loadCharacter(player) {
    return this.#outer("loadCharacter", { player: ref(player) }, () => this.#loadCharacter(player));
  }

  #loadCharacter(player) {
    const m = this.model;
    const template = this.templates.get(player.id);
    if (!template) throw new Error("LoadCharacter: this player has no character template");
    const old = m.resolve(player.props.get("Character"));
    if (old && typeof old === "object" && old.id !== undefined) {
      m.emit(player, "CharacterRemoving", [old]);
      // Removed, not destroyed (Roblox's default PlayerCharacterDestroyBehavior):
      // handlers still running for the old body (a kill brick's Touched)
      // find its Humanoid and parts, as on Roblox.
      if (old.parent) m.setParent(old, null);
    }
    const character = m.clone(template);
    character.props.set("Name", player.name);
    this.#wearsOutfit(character, player.props.get("UserId"));
    m.setParent(character, m.service("Workspace"));
    m.set(player, "Character", character);
    character.spawnedAt = Date.now();
    // The Backpack starts over from StarterPack, as in Roblox. So does the
    // PlayerGui: everything in it goes except the GUIs with ResetOnSpawn
    // off, and StarterGui is copied again without those (they came at the
    // first spawn). Copying it all again added a second of everything on
    // each respawn (GOATED(ECH)'s intro came back after a reset).
    const backpack = player.children.find((c) => c.className === "Backpack");
    if (backpack) for (const child of [...backpack.children]) m.destroy(child);
    const playerGui = player.children.find((c) => c.className === "PlayerGui");
    if (playerGui) for (const child of [...playerGui.children]) if (!keptOnSpawn(child)) m.destroy(child);
    this.copyStarterContent(player, character, { respawn: true });
    m.emit(player, "CharacterAdded", [character]);
    this.onCharacter?.(player, character);
    return character;
  }

  /**
   * Whether server Scripts run at node's place: Workspace, ServerScriptService,
   * a player's Backpack or PlayerGui (GOATED(ECH)'s menu carries its morph,
   * colour and respawn handlers as Scripts that run in each PlayerGui).
   */
  isRunnable(node) {
    for (let p = node; p; p = p.parent) {
      if (p.parent === this.model.root) return p.className === "Workspace" || p.className === "ServerScriptService";
      if ((p.className === "Backpack" || p.className === "PlayerGui") && p.parent?.className === "Player") return true;
    }
    return false;
  }

  /** Runs the enabled server Scripts under node that haven't run yet. */
  runScriptsIn(node) {
    return this.#outer("runScriptsIn", { node: ref(node) }, () => this.#runScriptsIn(node));
  }

  #runScriptsIn(node) {
    if (!node) return 0;
    let count = 0;
    const visit = (n) => {
      if (n.className === "Script" && !n.ran && !n.props.get("Disabled") && Number(n.props.get("RunContext") ?? 0) !== 2) {
        const source = n.props.get("Source");
        if (typeof source === "string" && source.trim()) { this.runScript(n); count++; }
      }
      n.children.forEach(visit);
    };
    visit(node);
    return count;
  }

  /** Runs every enabled server Script (RunContext Legacy/Server) in Workspace and ServerScriptService. */
  runServerScripts() {
    return this.#outer("runServerScripts", {}, () => this.#runServerScripts());
  }

  #runServerScripts() {
    const scripts = [];
    const visit = (node) => {
      // (Not one already started: SERVER_FIRST_SCRIPT's, game-host.mjs.)
      if (node.className === "Script" && !node.ran && !node.props.get("Disabled") && Number(node.props.get("RunContext") ?? 0) !== 2) {
        const source = node.props.get("Source");
        if (typeof source === "string" && source.trim()) scripts.push(node);
      }
      node.children.forEach(visit);
    };
    for (const name of ["Workspace", "ServerScriptService"]) {
      const service = this.model.service(name);
      if (service) visit(service);
    }
    for (const node of scripts) this.runScript(node);
    return scripts.length;
  }

  runScript(node) {
    // A script the server made itself (the core script, SERVER_TEST_SCRIPT): its name and source go in the trace.
    return this.#outer("runScript", { node: ref(node), parent: ref(node.parent), name: node.props.get("Name") ?? null, source: node.props.get("Source") ?? null }, () => this.#runScript(node));
  }

  #runScript(node) {
    node.ran = true;
    this.stats.scripts++;
    this.#send("S", { id: node.id, name: this.model.fullName(node), source: node.props.get("Source") });
  }

  #send(kind, message) {
    const line = kind + JSON.stringify(message);
    this.trace?.({ t: "out", l: line });
    this.child.stdin.write(line + "\n");
  }

  /**
   * A call into the runtime from outside (RPC_TRACE): logged with its
   * arguments, unless it happens inside another (a request from luau-host, a
   * call already logged, a timer).
   */
  #outer(fn, args, body, node = null) {
    if (!this.trace || this.inside) return body();
    // at: where node is (child indexes from the DataModel), for a replay that has not seen it.
    const at = [];
    for (let n = node; n?.parent; n = n.parent) at.unshift(n.parent.children.indexOf(n));
    this.trace({ t: "call", fn, a: args, ...(node ? { at } : {}) });
    this.inside = true;
    try { return body(); } finally { this.inside = false; }
  }

  /**
   * A call into the runtime or its DataModel from another module (touch.mjs,
   * remotes.mjs, rna-game.mjs); see #outer. node: the instance it is about,
   * when the scripts may never have seen it (the trace records where it is).
   */
  external(fn, args, body, node = null) { return this.#outer(fn, args, body, node); }
  // The humanoid state the owning client reports in its movement packets: on Roblox the server's
  // GetState follows a client-owned humanoid (rna-game.mjs). Dead and None are handled elsewhere.
  clientHumanoidState(h, state) {
    if (!(state > 0 && state < 18) || state === 15) return;
    const old = h.state ?? 8;
    if (old === state || old === 15) return;
    h.state = state;
    this.model.emit(h, "StateChanged", [enumOut("HumanoidStateType", old), enumOut("HumanoidStateType", state)]);
  }

  /** A timer of another module firing (game-host.mjs); see #timer. */
  externalTimer(entry, body) { return this.#timer(entry, body); }

  /**
   * A server Script the server adds itself (the built-in core script,
   * SERVER_TEST_SCRIPT): made in parent and run.
   */
  addServerScript(name, source, parent) {
    return this.#outer("addServerScript", { name, source, parent: ref(parent) }, () => {
      const node = this.model.newInstance("Script");
      node.props.set("Name", name);
      node.props.set("Source", source);
      this.model.setParent(node, parent);
      this.runScript(node);
      return node;
    });
  }

  /** A timer of the runtime firing (RPC_TRACE: logged, so a replay fires the same). */
  #timer(entry, body) {
    if (!this.trace || this.inside) return body();
    this.trace({ t: "timer", ...entry });
    this.inside = true;
    try { return body(); } finally { this.inside = false; }
  }

  /** For the trace: the ids of node and everything under it, depth first. */
  #ids(node) {
    const out = [];
    const walk = (n) => { out.push(n.id); n.children.forEach(walk); };
    if (node) walk(node);
    return out;
  }

  #onLine(line) {
    this.trace?.({ t: "in", l: line });
    const kind = line[0];
    const body = line.slice(1);
    if (kind === "I") return this.#outer("ready", {}, () => this.onReady());
    if (kind === "E") {
      this.stats.errors++;
      return this.log(`[luau] host error: ${body}`);
    }
    if (kind === "P") {
      const { level, text } = JSON.parse(body);
      if (level === "error") this.stats.errors++;
      else this.stats.prints++;
      return this.log(`[luau ${level}] ${text}`);
    }
    if (kind === "C") {
      this.inside = true;
      try { return this.#request(body); } finally { this.inside = false; }
    }
  }

  #request(body) {
    {
      this.stats.requests++;
      let reply;
      this.pendingStops = [];
      const started = process.env.RPC_STATS ? performance.now() : 0;
      let request;
      try {
        request = JSON.parse(body);
        reply = { ok: true, v: this.#handle(request) };
      } catch (error) {
        reply = { ok: false, e: error.message };
      }
      if (process.env.RPC_STATS) {
        // RPC_STATS=1: time Node spends answering each kind of request (startup profiling).
        const key = request?.op === "call" ? `call ${request.method}` : request?.op === "index" ? "index" : request?.op ?? "?";
        const entry = ((this.rpcStats ??= new Map()).get(key) ?? this.rpcStats.set(key, { n: 0, ms: 0, bytes: 0 }).get(key));
        entry.n++; entry.ms += performance.now() - started; entry.bytes += body.length;
      }
      if (this.pendingStops.length) reply.k = this.pendingStops;
      this.pendingStops = null;
      const text = "R" + JSON.stringify(reply);
      this.trace?.({ t: "out", l: text });
      this.child.stdin.write(text + "\n");
    }
  }

  // ---- marshalling -------------------------------------------------------

  #out(value, key = "") {
    value = this.model.resolve(value);
    if (value instanceof Node) return { $i: value.id };
    if (value === undefined) return null;
    if (value && typeof value === "object" && !Array.isArray(value)) for (const k in value) { if (k[0] === "$") return value; break; }
    if (key === "BrickColor" && typeof value === "number") return { $bc: value };
    if (Array.isArray(value) && value.every((x) => typeof x === "number")) {
      if (value.length === 12) return { $cf: value };
      if (value.length === 3) return /colou?r/i.test(key) || key === "Color3uint8" ? { $c3: value } : { $v3: value };
    }
    if (typeof value === "bigint") return Number(value);
    if (value && typeof value === "object" && !Array.isArray(value)) return null; // unsupported (Content, etc.)
    return value;
  }

  /** A stored property for Luau, by its type: Roblox's API, else the place file's. */
  #outProp(node, key, requested = key) {
    return this.#typed(node.props.get(key), typeOf(node, key, requested), key);
  }

  #typed(value, type, key = "") {
    value = this.model.resolve(value);
    if (value === undefined || value === null) return null;
    if (!type || value instanceof Node) return this.#out(value, key);
    if (type.startsWith("Enum:")) {
      const enumName = type.slice(5);
      if (typeof value === "number") return { $enum: `${enumName}.${api.enumItemName(enumName, value) ?? value}`, v: value };
      if (typeof value === "string" && api.enums[enumName]?.[value] !== undefined) return { $enum: `${enumName}.${value}`, v: api.enums[enumName][value] };
      return this.#out(value, key);
    }
    const isNums = (n) => Array.isArray(value) && value.length === n && value.every((x) => typeof x === "number");
    switch (type) {
      case "Vector2": return isNums(2) ? { $v2: value } : this.#out(value, key);
      case "Vector2int16": return isNums(2) ? { $v2i: value } : null;
      case "Vector3int16": return isNums(3) ? { $v3i: value } : null;
      case "UDim": return isNums(2) ? { $ud: value } : null;
      case "UDim2":
        if (Array.isArray(value) && value.length === 2 && Array.isArray(value[0])) return { $ud2: [value[0][0], value[0][1], value[1][0], value[1][1]] };
        return isNums(4) ? { $ud2: value } : null;
      case "Rect": return isNums(4) ? { $rect: value } : null;
      case "NumberRange":
        if (typeof value === "number") return { $nr: [value, value] };
        return typeof value === "object" ? { $nr: [Number(value.Min ?? 0), Number(value.Max ?? value.Min ?? 0)] } : null;
      case "NumberSequence":
        if (typeof value === "number") return { $ns: [[0, value, 0], [1, value, 0]] };
        return Array.isArray(value) ? { $ns: value.map((k) => [k.Time ?? 0, k.Value ?? 0, k.Envelope ?? 0]) } : null;
      case "ColorSequence":
        return Array.isArray(value) ? { $cs: value.map((k) => [k.Time ?? 0, ...(k.Color ?? [1, 1, 1])]) } : null;
      case "Font":
        // From a place file: JSON text (rbx-binary.mjs fontsToStrings).
        if (typeof value === "string" && value.startsWith("{")) { try { value = JSON.parse(value); } catch { return null; } }
        return typeof value === "object" ? { $font: [value.family ?? value.Family ?? "rbxasset://fonts/families/SourceSansPro.json",
          Number(value.weight ?? value.Weight ?? 400), value.italic || value.Style === "Italic" ? "Italic" : "Normal"] } : null;
      case "PhysicalProperties":
        return typeof value === "object" && value.CustomPhysics
          ? { $pp: [value.Density, value.Friction, value.Elasticity, value.FrictionWeight ?? 1, value.ElasticityWeight ?? 1] } : null;
      case "Faces": return typeof value === "object" ? { $faces: value } : null;
      case "Axes": return typeof value === "object" ? { $axes: value } : null;
      case "Ray": return Array.isArray(value) && value.length === 2 ? { $ray: value } : null;
      case "Color3": case "Color3uint8":
        return isNums(3) ? { $c3: value.every((c) => c <= 1) ? value : value.map((c) => c / 255) } : null;
      case "Vector3": return isNums(3) ? { $v3: value } : this.#out(value, key);
      case "CFrame": case "OptionalCoordinateFrame": return isNums(12) ? { $cf: value } : null;
      case "BrickColor": return typeof value === "number" ? { $bc: value } : null;
      case "DateTime": return typeof value === "number" ? { $dt: value } : null;
      default: return this.#out(value, key);
    }
  }

  #in(value) {
    if (value === null || typeof value !== "object") return value;
    if ("$i" in value) return this.#node(value.$i);
    if (value.$v3) return value.$v3;
    if (value.$cf) return value.$cf;
    if (value.$c3) return value.$c3;
    if ("$bc" in value) return value.$bc;
    if ("$enum" in value) return value.v;
    if (value.$ud2) { const u = value.$ud2; return [[u[0], u[1]], [u[2], u[3]]]; }
    if (value.$ud) return value.$ud;
    if (value.$v2) return value.$v2;
    if (value.$v2i) return value.$v2i;
    if (value.$v3i) return value.$v3i;
    if (value.$nr) return { Min: value.$nr[0], Max: value.$nr[1] };
    if (value.$ns) return value.$ns.map(([Time, Value, Envelope]) => ({ Time, Value, Envelope }));
    if (value.$cs) return value.$cs.map(([Time, r, g, b]) => ({ Time, Color: [r, g, b], EnvelopeMaybe: 0 }));
    if (value.$rect) return value.$rect;
    if (value.$ray) return value.$ray;
    if (value.$font) return { family: value.$font[0], weight: value.$font[1], italic: value.$font[2] === "Italic" };
    if (value.$pp) { const [Density, Friction, Elasticity, FrictionWeight, ElasticityWeight] = value.$pp; return { CustomPhysics: true, Density, Friction, Elasticity, FrictionWeight, ElasticityWeight }; }
    if (value.$faces) return value.$faces;
    if (value.$axes) return value.$axes;
    if ("$dt" in value) return value.$dt;
    if (value.$r3) return value.$r3;
    if (value.$r3i) return value.$r3i;
    if (Array.isArray(value)) return value.map((v) => this.#in(v));
    return value;
  }

  #node(id) {
    const node = this.model.nodes.get(id);
    if (!node) throw new Error(`Unknown instance ${id}`);
    return node;
  }

  // ---- requests -------------------------------------------------------------

  #handle(request) {
    switch (request.op) {
      case "index": return this.#index(this.#node(request.id), request.k);
      case "set": return this.#set(this.#node(request.id), request.k, this.#in(request.v));
      case "call": {
        const node = this.#node(request.id);
        // Event arguments pass through as the script marshalled them (tables
        // stay tables; #in/#out would turn {1, 2, 3} into a Vector3).
        if (RAW_ARG_METHODS.has(canonical(request.method))) return this.#callRaw(node, canonical(request.method), request.args ?? [], request.n ?? (request.args ?? []).length);
        if (canonical(request.method) === "SetAttribute") (node.attrRaw ??= new Map()).set(String(request.args?.[0]), request.args?.[1] ?? null);
        return this.#call(node, request.method, (request.args ?? []).map((a) => this.#in(a)));
      }
      case "setcb": {
        const node = this.#node(request.id);
        (node.callbacks ??= new Set()).add(request.k);
        return null;
      }
      case "tagged": {
        if (request.tag === undefined) {
          const all = new Set();
          for (const n of this.model.nodes.values()) for (const t of n.tags ?? []) all.add(t);
          for (const t of this.model.packed?.allTags() ?? []) all.add(t);
          return [...all];
        }
        return this.model.tagged(request.tag).map((n) => this.#out(n));
      }
      case "datastore": return this.#dataStore(request);
      case "barrier": this.barriers.get(request.token)?.(); this.barriers.delete(request.token); return null;
      case "invokeResult": {
        const waiting = this.invokes.get(request.token);
        this.invokes.delete(request.token);
        if (request.ok) waiting?.resolve(request.values ?? []);
        else waiting?.reject(new Error(String(request.error)));
        return null;
      }
      case "new": return this.#out(this.model.newInstance(request.className));
      case "connect": {
        const id = this.nextConnection++;
        this.connections.set(id, { node: this.#node(request.id), event: request.event });
        return id;
      }
      case "disconnect": this.connections.delete(request.c); return null;
      case "brickcolor": return this.#brickColor(request);
      case "enums": return api.enums;
      case "alive": { const node = this.model.nodes.get(request.id); return Boolean(node?.ran && !node.destroyed && this.isRunnable(node)); }
      // require(): a ModuleScript's source, run by the host once per server.
      case "module": {
        const node = this.#node(request.id);
        if (node.className !== "ModuleScript") throw new Error("Attempted to call require with invalid argument(s).");
        return { name: this.model.fullName(node) || node.name, source: String(node.props.get("Source") ?? "") };
      }
      case "moduleAsset": return this.#out(this.#moduleAsset(Number(request.assetId)));
      case "assetInfo": {
        const entry = this.#assetIndex().ids?.[String(request.id)];
        return entry ? { assetType: entry.assetTypeId, name: null } : null;
      }
      case "compress": case "decompress": {
        const data = Buffer.from(String(request.data ?? ""), "base64");
        const zstd = !/deflate|zlib|gzip/i.test(String(request.algorithm ?? "Zstd"));
        const out = request.op === "compress"
          ? (zstd ? zstdCompressSync(data) : deflateRawSync(data, { level: Number(request.level) || 6 }))
          : (zstd ? zstdDecompressSync(data) : inflateRawSync(data));
        return Buffer.from(out).toString("base64");
      }
      default: throw new Error(`Unknown request ${request.op}`);
    }
  }

  /** The legacy storage name for k on this node's class (Size is "size" on parts, not on GUI objects). */
  #alias(node, k) {
    const name = k in ALIASES ? k : canonical(k);
    const alias = ALIASES[name];
    if (!alias) return null;
    const owner = ALIAS_CLASS[name];
    return !owner || api.isA(node.className, owner) ? alias : null;
  }

  #propertyKey(node, k) {
    if (node.props.has(k)) return k;
    const alias = this.#alias(node, k);
    if (alias && node.props.has(alias)) return alias;
    const stored = api.property(node.className, k)?.stored;
    if (stored && node.props.has(stored)) return stored;
    for (const key of node.props.keys()) if (key.toLowerCase() === k.toLowerCase()) return key;
    return null;
  }

  #index(node, k) {
    if (k === "Parent") return { kind: "prop", v: this.#out(node.parent) };
    if (node.className === "Workspace" && k === "DistributedGameTime") return { kind: "prop", v: (Date.now() - this.model.startedAt) / 1000 };
    if (node.className === "Players" && (k === "NumPlayers" || k === "numPlayers")) return { kind: "prop", v: node.children.filter((c) => c.className === "Player").length };
    if (node === this.model.root) {
      if (k === "PlaceId") return { kind: "prop", v: Number(this.placeId ?? process.env.PLACE_ID ?? 1818) };
      if (k === "GameId" || k === "CreatorId" || k === "PlaceVersion") return { kind: "prop", v: 0 };
      if (k === "JobId") return { kind: "prop", v: this.jobId ??= DETERMINISTIC ? "00000000-0000-4000-8000-000000000001" : crypto.randomUUID() };
      if (k === "CreatorType") return { kind: "prop", v: { $enum: "CreatorType.User", v: 0 } };
    }
    if (k === "Name" || k === "name") return { kind: "prop", v: node.name };
    if (k === "ClassName" || k === "className") return { kind: "prop", v: node.className };
    const computed = this.#computed(node, k);
    if (computed !== undefined) return { kind: "prop", v: computed };
    if (this.#isMethod(node, k)) return { kind: "method" };
    if ((k === "Position" || k === "position") && node.props.has("CFrame") && !node.props.has(k)) {
      return { kind: "prop", v: this.#out(node.props.get("CFrame").slice(0, 3), "Position") };
    }
    const key = this.#propertyKey(node, k);
    if (key) return { kind: "prop", v: this.#outProp(node, key, k) };
    // BrickColor of a part saved with only a Color3: the nearest BrickColor.
    if (k === "BrickColor" && Array.isArray(node.props.get("Color3uint8"))) {
      const c = node.props.get("Color3uint8");
      const rgb = c.every((v) => v <= 1) ? c : c.map((v) => v / 255);
      return { kind: "prop", v: { $bc: this.#brickColor({ rgb }).n } };
    }
    const fallback = READ_DEFAULTS[node.className];
    if (fallback) {
      const name = ALIASES[k] ?? k;
      if (name in fallback) return { kind: "prop", v: this.#typed(fallback[name], typeOf(node, name, k), name) };
    }
    if ((k === "Color" || k === "color") && node.props.has("BrickColor")) {
      const rgb = brickColors[node.props.get("BrickColor")] ?? 0xa3a2a5;
      return { kind: "prop", v: { $c3: [(rgb >> 16 & 255) / 255, (rgb >> 8 & 255) / 255, (rgb & 255) / 255] } };
    }
    const descriptor = this.schema.get(node.className);
    if (GENERIC_EVENTS.has(canonical(k)) || descriptor?.events.has(k) || descriptor?.events.has(canonical(k))) return { kind: "event" };
    if (api.hasEvent(node.className, k) && (api.hasExactMember(node.className, k) || !this.model.findFirstChild(node, k))) return { kind: "event" };
    // Roblox's API: a property this place file doesn't store has its default
    // (properties come before children, as in Roblox; a legacy lower-case
    // spelling only when no child has that name).
    const info = api.property(node.className, k);
    if (info && (info.name === k || !this.model.findFirstChild(node, k))) {
      if (info.category === "C") {
        const holder = node === this.model.root || node.className === "Workspace";
        return { kind: "prop", v: this.#out(holder ? node.children.find((c) => c.name === info.name || c.className === info.type) ?? null : null) };
      }
      return { kind: "prop", v: this.#typed(api.defaultValue(info), typeOf(node, info.name, info.name), info.name) };
    }
    const child = this.model.findFirstChild(node, k);
    if (child) return { kind: "prop", v: this.#out(child) };
    if (descriptor?.properties.has(k)) return { kind: "prop", v: null };
    throw new Error(`${k} is not a valid member of ${node.className} "${this.model.fullName(node)}"`);
  }

  /** Properties Roblox works out rather than stores, for Luau; undefined when k is not one. */
  #computed(node, k) {
    const m = this.model;
    const cls = node.className;
    if (cls === "Terrain" || cls === "TerrainRegion") {
      const value = terrainProperty(node, k);
      if (value !== undefined) return value;
    }
    const named = (n, ...names) => { for (const name of names) { const c = n?.children.find((x) => x.name === name); if (c) return c; } return null; };
    if (cls === "Humanoid") {
      switch (k) {
        // The character's root part (HumanoidRootPart in R6 and R15).
        case "Torso": case "torso": case "RootPart": return this.#out(node.parent ? named(node.parent, "HumanoidRootPart", "Torso", "UpperTorso") : null);
        // Deprecated R6 limb references (Crossroads' TeamBeacon colours them).
        case "LeftLeg": return this.#out(node.parent ? named(node.parent, "Left Leg", "LeftLowerLeg") : null);
        case "RightLeg": return this.#out(node.parent ? named(node.parent, "Right Leg", "RightLowerLeg") : null);
        case "SeatPart": return this.#out(node.seatPart && node.seatPart.parent ? node.seatPart : null);
        case "FloorMaterial": {
          // Standing on terrain: its material (J.6). Otherwise Plastic, as
          // before (the server's idea of where a character is can lag).
          const root = node.parent ? named(node.parent, "HumanoidRootPart", "Torso") : null;
          const cf = root?.props.get("CFrame");
          const terrain = Array.isArray(cf) ? m.service("Workspace")?.children.find((c) => c.className === "Terrain") : null;
          // Root centre to feet: 3 studs plus HipHeight (R15), and a margin.
          const reach = 5 + Math.max(0, Number(node.props.get("HipHeight") ?? 0));
          const hit = terrain && raycastTerrain(gridOf(terrain), cf.slice(0, 3), [0, -reach, 0]);
          return hit ? hit.material : enumOut("Material", 256);
        }
        case "MoveDirection": return node.props.has(k) ? undefined : { $v3: [0, 0, 0] };
      }
      return undefined;
    }
    if (PART_CLASSES.has(cls) || api.isA(cls, "BasePart")) {
      switch (k) {
        case "Mass": case "mass": return massOf(node);
        case "AssemblyMass": return this.#assembly(node).reduce((sum, p) => sum + (p.props.get("Massless") && p !== node ? 0 : massOf(p)), 0);
        case "Orientation": case "Rotation": case "rotation": {
          const cf = node.props.get("CFrame");
          return Array.isArray(cf) ? { $v3: eulerOf(cf, k === "Orientation" ? "YXZ" : "XYZ") } : undefined;
        }
        case "AssemblyRootPart": return this.#out(node);
        case "AssemblyCenterOfMass": case "CenterOfMass": {
          const cf = node.props.get("CFrame");
          return Array.isArray(cf) ? { $v3: cf.slice(0, 3) } : undefined;
        }
      }
      return undefined;
    }
    if (cls === "Attachment" && (k === "WorldPosition" || k === "WorldCFrame" || k === "WorldOrientation")) {
      const parentFrame = node.parent?.props.get("CFrame");
      const local = node.props.get("CFrame") ?? IDENTITY;
      const world = Array.isArray(parentFrame) ? cfMultiply(parentFrame, local) : local;
      if (k === "WorldPosition") return { $v3: world.slice(0, 3) };
      if (k === "WorldOrientation") return { $v3: eulerOf(world, "YXZ") };
      return { $cf: world };
    }
    if (cls === "Attachment" && k === "Orientation") return { $v3: eulerOf(node.props.get("CFrame") ?? IDENTITY, "YXZ") };
    if (cls === "Players" && k === "LocalPlayer") return null; // the server has no local player
    if (cls === "Player" && k === "DisplayName") return String(node.props.get("DisplayName") || node.name);
    if ((cls === "Script" || cls === "LocalScript") && k === "Enabled" && !node.props.has("Enabled")) return !node.props.get("Disabled");
    if (cls === "Lighting" && k === "ClockTime") return minutesOf(node) / 60;
    if (cls === "Model" && k === "WorldPivot" && !node.props.has(k)) {
      const stored = node.props.get("WorldPivotData");
      const pivot = Array.isArray(stored) && stored.length === 12 ? stored : this.#pivotOf(node);
      return { $cf: pivot ?? IDENTITY };
    }
    if (cls === "Workspace" && k === "CurrentCamera") {
      let camera = node.children.find((c) => c.className === "Camera");
      if (!camera) { camera = m.newInstance("Camera"); camera.props.set("Name", "Camera"); m.setParent(camera, node); }
      return this.#out(camera);
    }
    return undefined;
  }

  /** The parts joined to part by rigid joints (Weld, Motor6D, WeldConstraint, ...), part included. */
  #assembly(part, recursive = true) {
    const m = this.model;
    let top = part;
    while (top.parent && top.parent !== m.root && top.parent.className !== "Workspace") top = top.parent;
    const links = new Map();
    const link = (a, b) => { if (!links.has(a)) links.set(a, []); links.get(a).push(b); };
    const walk = (n) => {
      for (const c of n.children) {
        if (JOINT_CLASSES.has(c.className) || c.className === "RigidConstraint") {
          const a = m.resolve(c.props.get("Part0") ?? c.props.get("Part0Internal")), b = m.resolve(c.props.get("Part1") ?? c.props.get("Part1Internal"));
          if (a instanceof Node && b instanceof Node) { link(a, b); link(b, a); }
        }
        if (c.children.length) walk(c);
      }
    };
    walk(top);
    const out = new Set([part]);
    const queue = [part];
    while (queue.length) {
      for (const next of links.get(queue.shift()) ?? []) {
        if (out.has(next)) continue;
        out.add(next);
        if (recursive) queue.push(next);
      }
    }
    return [...out];
  }

  /** When a seat can be sat on (NEW_SEAT_MS after a script placed it), if later than now; else null. */
  seatReadyAt(seat) {
    const at = this.seatsAdded.get(seat);
    return at !== undefined && at + NEW_SEAT_MS > Date.now() ? at + NEW_SEAT_MS : null;
  }

  #set(node, k, value) {
    if (k === "Parent") {
      this.model.setParent(node, value ?? null);
      if (value) {
        const now = Date.now();
        for (const [seat, at] of this.seatsAdded) if (now - at > 10_000) this.seatsAdded.delete(seat);
        const walk = (n) => { if (n.className === "Seat" || n.className === "VehicleSeat") this.seatsAdded.set(n, now); n.children.forEach(walk); };
        walk(node);
      }
      // An accessory put in a character is worn: Roblox's Humanoid welds it
      // on, as Humanoid:AddAccessory does (GOATED(ECH)'s catalog parents the
      // Accessory InsertService:LoadAsset gave it to the character).
      const parent = this.model.resolve(value);
      if (parent instanceof Node && api.isA(node.className, "Accoutrement") && parent.children.some((c) => c.className === "Humanoid")) {
        const handle = node.children.find((c) => c.name === "Handle");
        if (handle && !handle.children.some((c) => c.className === "Weld" && c.name === "AccessoryWeld")) this.#addAccessory(parent, node);
      }
      return null;
    }
    if ((k === "Position" || k === "position") && node.props.has("CFrame")) {
      const cframe = [...node.props.get("CFrame")];
      cframe.splice(0, 3, ...value);
      this.model.set(node, "CFrame", cframe);
      return null;
    }
    if ((k === "Orientation" || k === "Rotation") && Array.isArray(node.props.get("CFrame")) && Array.isArray(value)) {
      const cf = node.props.get("CFrame");
      this.model.set(node, "CFrame", [...cf.slice(0, 3), ...rotationFrom(value, k === "Orientation" ? "YXZ" : "XYZ")]);
      return null;
    }
    if (k === "Enabled" && (node.className === "Script" || node.className === "LocalScript") && !node.props.has("Enabled")) {
      this.model.set(node, "Disabled", !value);
      return null;
    }
    if (k === "ClockTime" && node.className === "Lighting") { this.#setMinutes(node, Number(value) * 60); return null; }
    // A script getting a humanoid up (Sit = false, Jump = true).
    if (node.className === "Humanoid" && node.seatPart && ((k === "Sit" && value === false) || (k === "Jump" && value === true))) this.unsit(node);
    const info = api.property(node.className, k);
    if (info?.readOnly) throw new Error(`Unable to assign property ${info.name}. Property is read only`);
    if (info?.category === "E" && value !== null && value !== undefined) value = api.enumValue(info.type, value);
    if (k === "BrickColor") {
      const rgb = brickColors[value];
      if (rgb !== undefined) this.model.set(node, "Color3uint8", [(rgb >> 16 & 255) / 255, (rgb >> 8 & 255) / 255, (rgb & 255) / 255]);
    }
    // Where it is stored already, else the name place files save it under,
    // else Roblox's name for this class (ParticleEmitter.Color is not a
    // part's Color3uint8), else the legacy aliases.
    const key = this.#propertyKey(node, k) ?? this.#alias(node, k) ?? info?.stored ?? info?.name ?? k;
    // As on Roblox, setting a property to the value it has changes nothing: no Changed (OHIO's stats handlers).
    if (sameValue(node.props.get(key), value)) return null;
    this.model.set(node, key, value);
    return null;
  }

  #isMethod(node, k) {
    if (node.props.has(k)) return false;
    // A child of that name on a class without the method is the child (OHIO: Events3.LoadCharacter, a BindableFunction).
    if (METHOD_NAMES.has(canonical(k))) return !!api.hasFunction(node.className, k) || !this.model.findFirstChild(node, k);
    if (!api.hasFunction(node.className, k)) return false;
    return api.hasExactMember(node.className, k) || !this.model.findFirstChild(node, k);
  }

  #setMinutes(node, minutes) {
    minutes = ((Number(minutes) % 1440) + 1440) % 1440;
    const h = Math.floor(minutes / 60), mm = Math.floor(minutes % 60), s = Math.floor((minutes * 60) % 60);
    this.model.set(node, "TimeOfDay", `${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${String(s).padStart(2, "0")}`);
  }

  #call(node, method, args) {
    const name = canonical(method);
    const m = this.model;
    const special = this.#callClass(node, name, args);
    if (special !== NO) return special;
    switch (name) {
      case "FindFirstChild": return this.#out(m.findFirstChild(node, String(args[0]), Boolean(args[1])));
      case "FindFirstChildOfClass": return this.#out(node.children.find((c) => c.className === args[0]) ?? null);
      case "FindFirstChildWhichIsA": return this.#out(node.children.find((c) => m.isA(c, args[0])) ?? null);
      case "GetChildren": case "Children": return node.children.map((c) => this.#out(c));
      case "GetDescendants": {
        const out = [];
        const walk = (n) => n.children.forEach((c) => { out.push(this.#out(c)); walk(c); });
        walk(node);
        return out;
      }
      case "Clone": return this.#out(m.clone(node));
      case "Destroy": case "Remove": m.destroy(node); return null;
      case "ClearAllChildren": [...node.children].forEach((c) => m.destroy(c)); return null;
      case "IsA": return m.isA(node, args[0]);
      case "IsDescendantOf": { for (let p = node.parent; p; p = p.parent) if (p === args[0]) return true; return false; }
      case "GetFullName": return m.fullName(node);
      case "GetService": case "Service": case "FindService": {
        const service = name === "FindService" ? m.service(args[0]) : m.ensureService(String(args[0]));
        if (!service && name !== "FindService") throw new Error(`'${args[0]}' is not a valid Service name`);
        return this.#out(service);
      }
      case "FindFirstAncestor": { for (let p = node.parent; p; p = p.parent) if (p.name === args[0]) return this.#out(p); return null; }
      case "FindFirstAncestorOfClass": { for (let p = node.parent; p; p = p.parent) if (p.className === args[0]) return this.#out(p); return null; }
      case "FindFirstAncestorWhichIsA": { for (let p = node.parent; p; p = p.parent) if (m.isA(p, args[0])) return this.#out(p); return null; }
      case "FindFirstDescendant": return this.#out(m.findFirstChild(node, String(args[0]), true));
      case "IsAncestorOf": { for (let p = args[0]?.parent; p; p = p.parent) if (p === node) return true; return false; }
      case "GetActor": return null;
      case "GetDebugId": return `${node.id}`;
      case "MakeJoints": this.#makeJoints(node); return null;
      case "BreakJoints": {
        const walk = (n) => { for (const c of [...n.children]) { if (JOINT_CLASSES.has(c.className)) m.destroy(c); else walk(c); } };
        walk(node);
        return null;
      }
      case "Play": case "Stop": case "Pause": return null;
      case "SetNetworkOwner": case "SetNetworkOwnershipAuto": return null;
      // Moving whole models: every part keeps its place relative to the pivot
      // (the PrimaryPart, else the first part), as replicated changes.
      case "SetPrimaryPartCFrame": case "PivotTo": case "TranslateBy": case "MoveTo": case "SetPrimaryPartCFrameAsync": {
        const pivot = this.#pivotOf(node);
        if (!pivot) return null;
        let target;
        if (name === "TranslateBy") target = [pivot[0] + args[0][0], pivot[1] + args[0][1], pivot[2] + args[0][2], ...pivot.slice(3)];
        else if (name === "MoveTo") target = [args[0][0], args[0][1], args[0][2], ...pivot.slice(3)];
        else target = args[0];
        if (!Array.isArray(target) || target.length < 12) return null;
        this.#moveBy(node, cfMultiply(target, cfInverse(pivot)));
        return null;
      }
      case "GetPrimaryPartCFrame": case "GetPivot": case "GetModelCFrame": {
        const pivot = this.#pivotOf(node);
        return pivot ? this.#out(pivot, "CFrame") : null;
      }
      case "GetMass": return massOf(node);
      case "LoadCharacter": this.loadCharacter(node); return null;
      // Group, friend and moderation calls: no platform backend offline.
      case "IsInGroup": case "IsFriendsWith": case "IsBestFriendsWith": case "IsInGroupAsync": case "IsFriendsWithAsync": return false;
      case "GetRankInGroup": case "GetRankInGroupAsync": return 0;
      case "GetRoleInGroup": case "GetRoleInGroupAsync": return "Guest";
      case "HasAppearanceLoaded": return true;
      case "Kick": this.log(`[luau] ${node.name} kicked: ${args[0] ?? ""}`); return null;
      case "GetNetworkOwner": return null;
      case "CanSetNetworkOwnership": return true;
      case "GetAttribute": {
        const key = String(args[0]);
        if (!node.attributes?.has(key)) return null;
        return node.attrRaw?.get(key) ?? this.#out(node.attributes.get(key), key);
      }
      case "GetAttributes": {
        const out = {};
        for (const [k, v] of node.attributes ?? []) out[k] = node.attrRaw?.get(k) ?? this.#out(v, k);
        return out;
      }
      case "SetAttribute": {
        (node.attributes ??= new Map());
        if (args[1] === null || args[1] === undefined) node.attributes.delete(String(args[0]));
        else node.attributes.set(String(args[0]), args[1]);
        m.attributeChanged(node, String(args[0]));
        return null;
      }
      case "AddTag": case "RemoveTag": {
        node.tags ??= new Set();
        if (name === "AddTag") node.tags.add(String(args[0])); else node.tags.delete(String(args[0]));
        m.set(node, "Tags", [...node.tags].join("\0"));
        return null;
      }
      case "HasTag": return Boolean(node.tags?.has(String(args[0])));
      case "GetTags": return [...(node.tags ?? [])];
      case "Raycast": return this.#raycast(args[0], args[1], args[2]);
      case "GetPartsInPart": {
        const target = box(node);
        if (!target) return [];
        return this.#queryParts(args[1]).filter((p) => p !== node && boxesOverlap(box(p), target, 0)).map((p) => this.#out(p));
      }
      case "GetPartBoundsInRadius": {
        const [center, radius] = args;
        return this.#queryParts(args[2]).filter((p) => {
          const b = box(p);
          return Math.hypot(...b.center.map((v, i) => v - center[i])) <= radius + Math.hypot(...b.half);
        }).map((p) => this.#out(p));
      }
      case "GetMinutesAfterMidnight": return minutesOf(node);
      case "SetMinutesAfterMidnight": this.#setMinutes(node, args[0]); return null;
      case "GetPlayers": return node.children.filter((c) => c.className === "Player").map((c) => this.#out(c));
      case "GetPlayerFromCharacter": case "PlayerFromCharacter": {
        const players = m.service("Players");
        return this.#out(players?.children.find((p) => m.resolve(p.props.get("Character")) === args[0]) ?? null);
      }
      case "TakeDamage": {
        // A ForceField protects the character, as in Roblox.
        if (node.parent?.children.some((c) => c.className === "ForceField")) return null;
        const health = Number(node.props.get("Health_XML") ?? 100) - Number(args[0] ?? 0);
        m.set(node, "Health_XML", Math.max(0, health));
        return null;
      }
      default: {
        // In Roblox's API but not done here yet: a method without a result
        // does nothing (logged once); one with a result is an error the
        // script can pcall.
        const owner = api.hasFunction(node.className, method);
        const label = `${owner ?? node.className}:${method}`;
        const missing = (this.stats.missing ??= {});
        missing[label] = (missing[label] ?? 0) + 1;
        if (owner && api.isVoidFunction(node.className, method)) {
          if (missing[label] === 1) this.log(`[luau] ${label}() does nothing on this server yet`);
          return null;
        }
        throw new Error(owner ? `${label}() is not implemented on this server yet` : `${method} is not a valid member of ${node.className} "${m.fullName(node)}"`);
      }
    }
  }

  /** Moves every part under node (and node itself) by delta, as replicated changes. */
  #moveBy(node, delta) {
    const parts = [];
    if (Array.isArray(node.props.get("CFrame")) && node.className !== "Attachment") parts.push(node);
    const walk = (n) => { for (const c of n.children) { if (Array.isArray(c.props.get("CFrame")) && (PART_CLASSES.has(c.className) || api.isA(c.className, "BasePart"))) parts.push(c); walk(c); } };
    walk(node);
    for (const part of parts) this.model.set(part, "CFrame", cfMultiply(delta, part.props.get("CFrame")));
  }

  #playerOf(character) {
    if (!character) return null;
    return this.model.service("Players")?.children.find((p) => p.className === "Player" && this.model.resolve(p.props.get("Character")) === character) ?? null;
  }

  /** A model's bounding box, oriented by its pivot: { cframe, size }. */
  #boundingBox(node) {
    const pivot = this.#pivotOf(node) ?? IDENTITY;
    const parts = [];
    const walk = (n) => { for (const c of n.children) { if (PART_CLASSES.has(c.className) || api.isA(c.className, "BasePart")) parts.push(c); walk(c); } };
    if (PART_CLASSES.has(node.className)) parts.push(node);
    walk(node);
    const inverse = cfInverse(pivot);
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const part of parts) {
      const b = box(part);
      if (!b) continue;
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
        const world = [0, 1, 2].map((i) => b.center[i] + b.axes[0][i] * b.half[0] * sx + b.axes[1][i] * b.half[1] * sy + b.axes[2][i] * b.half[2] * sz);
        const local = cfMultiply(inverse, [...world, 1, 0, 0, 0, 1, 0, 0, 0, 1]).slice(0, 3);
        for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], local[i]); hi[i] = Math.max(hi[i], local[i]); }
      }
    }
    if (lo[0] === Infinity) return { cframe: pivot, size: [0, 0, 0] };
    const centre = lo.map((v, i) => (v + hi[i]) / 2);
    return { cframe: cfMultiply(pivot, [...centre, 1, 0, 0, 0, 1, 0, 0, 0, 1]), size: lo.map((v, i) => hi[i] - v) };
  }

  /** Model:ScaleTo(): sizes, positions, joints, attachments and meshes scale about the pivot. */
  #scaleModel(node, scale) {
    const m = this.model;
    const factor = Number(scale) / (node.scale ?? 1);
    if (!(factor > 0) || factor === 1) { node.scale = Number(scale) || node.scale; return; }
    const pivot = this.#pivotOf(node) ?? IDENTITY;
    const scalePos = (cf) => [...cf.slice(0, 3).map((v, i) => pivot[i] + (v - pivot[i]) * factor), ...cf.slice(3)];
    const scaleOffset = (cf) => [...cf.slice(0, 3).map((v) => v * factor), ...cf.slice(3)];
    const walk = (n) => {
      for (const c of n.children) {
        if (PART_CLASSES.has(c.className) || api.isA(c.className, "BasePart")) {
          const key = c.props.has("size") ? "size" : "Size";
          if (Array.isArray(c.props.get(key))) m.set(c, key, c.props.get(key).map((v) => v * factor));
          if (Array.isArray(c.props.get("CFrame"))) m.set(c, "CFrame", scalePos(c.props.get("CFrame")));
        } else if (JOINT_CLASSES.has(c.className)) {
          for (const k of ["C0", "C1"]) if (Array.isArray(c.props.get(k))) m.set(c, k, scaleOffset(c.props.get(k)));
        } else if (c.className === "Attachment" && Array.isArray(c.props.get("CFrame"))) {
          m.set(c, "CFrame", scaleOffset(c.props.get("CFrame")));
        } else if (c.className === "SpecialMesh" || c.className === "BlockMesh" || c.className === "CylinderMesh") {
          // A built-in shape (the classic head, MeshType Head) is drawn at the part's size times Scale and the part was just scaled: only a
          // mesh file is drawn at its own size and needs Scale scaled. The Offset is in studs either way.
          const fileMesh = c.className === "SpecialMesh" && (!!c.props.get("MeshId") || c.props.get("MeshType") === 5);
          for (const k of ["Scale", "Offset"]) {
            if (k === "Scale" && !fileMesh) continue;
            if (Array.isArray(c.props.get(k))) m.set(c, k, c.props.get(k).map((v) => v * factor));
          }
        }
        walk(c);
      }
    };
    walk(node);
    node.scale = Number(scale);
  }

  /** Methods particular to a class; NO when this class doesn't have it. */
  #callClass(node, name, args) {
    const m = this.model;
    const cls = node.className;
    if (cls === "Humanoid") return this.#humanoidCall(node, name, args);
    if (cls === "Terrain" || cls === "TerrainRegion") {
      const result = terrainCall({ model: m, out: (n) => this.#out(n), changed: (n, keys) => m.terrainChanged(n, keys) }, node, name, args);
      if (result !== NOT_TERRAIN) return result;
    }
    if (cls === "InsertService") {
      switch (name) {
        // The catalog item as a Model holding its objects (a Shirt, an
        // Accessory, a face Decal, ...), from the asset store; one not there
        // yet is downloaded first (the call waits).
        case "LoadAsset": case "LoadAssetVersion": {
          const id = assetIdOf(args[0], `InsertService:${name}()`);
          let nodes = this.#assetTemplate(id);
          if (!nodes) {
            const need = this.#need("asset", id);
            if (need.state === "pending") return WAIT;
            nodes = this.#assetTemplate(id);
            if (!nodes) throw new Error(`InsertService:LoadAsset() failed because the asset could not be downloaded${need.error ? ` (${need.error})` : ""}`);
          }
          // Gears are off: players gave themselves any gear by its id through a game's own item box. Whatever holds a Tool is refused, a
          // gear put into a model too; the tools a place has itself are not loaded this way.
          if (nodes.some(holdsTool)) throw new Error("InsertService:LoadAsset() failed because gears are turned off on this site");
          const model = m.newInstance("Model");
          model.props.set("Name", "Model");
          for (const n of nodes) m.setParent(m.clone(n), model);
          return this.#out(model);
        }
        case "GetFreeModels": case "GetFreeDecals": return [];
        case "ApproveAssetId": case "ApproveAssetVersionId": return null;
      }
      return NO;
    }
    if (cls === "Players") {
      const byId = (id) => node.children.find((p) => p.className === "Player" && Number(p.props.get("UserId")) === Number(id)) ?? null;
      switch (name) {
        case "GetPlayerByUserId": return this.#out(byId(args[0]));
        // Players in this game, then this site's accounts, then Roblox users.
        case "GetUserIdFromNameAsync": {
          const player = node.children.find((p) => p.className === "Player" && p.name.toLowerCase() === String(args[0]).toLowerCase());
          const id = player ? Number(player.props.get("UserId")) : this.lookupUser?.(String(args[0]));
          // Whose id it is, for GetHumanoidDescriptionFromUserId: a guest's id
          // here (1, 2, ...) can also be a Roblox user's ("Roblox" is 1).
          this.lookedUp ??= new Map();
          if (id) { this.lookedUp.set(Number(id), { roblox: false, at: Date.now() }); return id; }
          const need = this.#need("user-id", String(args[0]));
          if (need.state === "pending") return WAIT;
          if (need.value?.id) {
            (this.robloxUsers ??= new Map()).set(Number(need.value.id), need.value.name);
            this.lookedUp.set(Number(need.value.id), { roblox: true, at: Date.now() });
            return Number(need.value.id);
          }
          throw new Error("Players:GetUserIdFromNameAsync() failed because HTTP 400 (Bad Request)");
        }
        case "GetNameFromUserIdAsync": {
          const name = byId(args[0])?.name ?? this.robloxUsers?.get(Number(args[0])) ?? this.lookupUser?.(Number(args[0]));
          if (name) return name;
          const need = this.#need("user-name", Number(args[0]));
          if (need.state === "pending") return WAIT;
          if (need.value?.name) { (this.robloxUsers ??= new Map()).set(Number(args[0]), need.value.name); return need.value.name; }
          throw new Error("Players:GetNameFromUserIdAsync() failed because HTTP 400 (Bad Request)");
        }
        // A player in this game: what they wear. A Roblox user (a name a
        // script looked up, or an id no account here has): their avatar on Roblox.
        case "GetHumanoidDescriptionFromUserId": case "GetHumanoidDescriptionFromUserIdAsync": {
          const userId = Number(args[0]);
          const outfit = this.outfits?.get(userId);
          // The id's latest name lookup was a Roblox user's, just now: theirs, even if a player here
          // has the same id (site ids start at 1; "Roblox" is Roblox's user 1). Only for a little
          // while: GOATED(ECH) looks up "Roblox" every time someone loads an avatar by username,
          // and site user 1 then got Roblox's avatar at every later spawn in that server.
          const lookup = this.lookedUp?.get(userId);
          const roblox = Boolean(lookup?.roblox && Date.now() - lookup.at <= ROBLOX_LOOKUP_MS);
          if (!roblox && (outfit || byId(userId))) return this.#out(outfit ? this.#outfitDescription(outfit) : this.#describe(m.resolve(byId(userId)?.props.get("Character")) ?? null));
          if (this.robloxUsers?.has(userId) || !this.lookupUser?.(userId)) {
            const need = this.#need("avatar", userId);
            if (need.state === "pending") return WAIT;
            if (need.value) return this.#out(this.#outfitDescription(this.#robloxOutfit(need.value)));
            throw new Error("Players:GetHumanoidDescriptionFromUserId() failed because HTTP 400 (Bad Request)");
          }
          return this.#out(this.#describe(null));
        }
        case "GetHumanoidDescriptionFromOutfitId": case "GetHumanoidDescriptionFromOutfitIdAsync": return this.#out(this.#describe(null));
        case "CreateHumanoidModelFromDescription": case "CreateHumanoidModelFromDescriptionAsync":
        case "CreateHumanoidModelFromUserId": case "CreateHumanoidModelFromUserIdAsync": {
          const template = this.templates.values().next().value;
          if (!template) throw new Error(`Players:${name}() failed: no character to copy on this server yet`);
          const model = m.clone(template);
          model.props.set("Name", name.includes("UserId") ? byId(args[0])?.name ?? "Player" : "Player");
          const humanoid = model.children.find((c) => c.className === "Humanoid");
          const outfit = !(args[0] instanceof Node) && this.outfits?.get(Number(args[0]));
          const description = args[0] instanceof Node && args[0].className === "HumanoidDescription" ? args[0]
            : outfit ? this.#outfitDescription(outfit) : this.#describe(m.resolve(byId(args[0])?.props.get("Character")) ?? null);
          if (humanoid) this.#applyDescription(humanoid, description);
          return this.#out(model);
        }
        case "GetCharacterAppearanceInfoAsync": return this.#appearanceInfo(Number(args[0]), byId(args[0]));
      }
      return NO;
    }
    if (cls === "Player") {
      switch (name) {
        case "DistanceFromCharacter": {
          const character = m.resolve(node.props.get("Character"));
          const head = character?.children?.find((c) => c.name === "Head") ?? character?.children?.find((c) => c.name === "HumanoidRootPart");
          const cf = head?.props.get("CFrame");
          return Array.isArray(cf) && Array.isArray(args[0]) ? Math.hypot(...args[0].map((v, i) => v - cf[i])) : 0;
        }
        case "GetJoinData": return { SourceGameId: 0, SourcePlaceId: 0, Members: [], TeleportData: null };
        case "GetFriendsOnline": case "GetFriendsOnlineAsync": return [];
        case "IsVerified": return false;
        case "GetMouse": return null;
        case "LoadCharacterWithHumanoidDescription": case "LoadCharacterWithHumanoidDescriptionAsync": {
          if (!this.#descriptionReady(args[0])) return WAIT;
          const character = this.loadCharacter(node);
          const humanoid = character.children.find((c) => c.className === "Humanoid");
          if (humanoid) this.#applyDescription(humanoid, args[0]);
          return null;
        }
        case "ClearCharacterAppearance": {
          const character = m.resolve(node.props.get("Character"));
          for (const c of [...(character?.children ?? [])]) {
            if (api.isA(c.className, "Accoutrement") || ["Shirt", "Pants", "ShirtGraphic", "BodyColors", "CharacterMesh"].includes(c.className)) m.destroy(c);
          }
          return null;
        }
      }
      return NO;
    }
    // Animations as instances: KeyframeSequence > Keyframe > Pose > Pose...
    // (scripts that pose rigs themselves read them, e.g. GOATED(ECH)'s Beach NPC).
    const kids = (className) => node.children.filter((c) => c.className === className || api.isA(c.className, className));
    if (cls === "KeyframeSequence") {
      switch (name) {
        case "GetKeyframes":
          return kids("Keyframe").sort((a, b) => Number(a.props.get("Time") ?? 0) - Number(b.props.get("Time") ?? 0)).map((c) => this.#out(c));
        case "AddKeyframe": if (args[0] instanceof Node) m.setParent(args[0], node); return null;
        case "RemoveKeyframe": if (args[0] instanceof Node && args[0].parent === node) m.setParent(args[0], null); return null;
      }
    }
    if (cls === "Keyframe") {
      switch (name) {
        case "GetPoses": return kids("PoseBase").map((c) => this.#out(c));
        case "GetMarkers": return kids("KeyframeMarker").map((c) => this.#out(c));
        case "AddPose": case "AddMarker": if (args[0] instanceof Node) m.setParent(args[0], node); return null;
        case "RemovePose": case "RemoveMarker": if (args[0] instanceof Node && args[0].parent === node) m.setParent(args[0], null); return null;
      }
    }
    if (cls === "Pose" || cls === "NumberPose" || cls === "PoseBase") {
      switch (name) {
        case "GetSubPoses": return kids("PoseBase").map((c) => this.#out(c));
        case "AddSubPose": if (args[0] instanceof Node) m.setParent(args[0], node); return null;
        case "RemoveSubPose": if (args[0] instanceof Node && args[0].parent === node) m.setParent(args[0], null); return null;
      }
    }
    if (cls === "KeyframeSequenceProvider") {
      switch (name) {
        // A temporary id for an animation made in game: "rbxtemp://n", as on Roblox.
        case "RegisterKeyframeSequence": case "RegisterActiveKeyframeSequence": {
          if (!(args[0] instanceof Node)) throw new Error("KeyframeSequenceProvider:RegisterKeyframeSequence() expects a KeyframeSequence");
          this.tempAnimations ??= new Map();
          const id = `rbxtemp://${this.tempAnimations.size + 1}`;
          this.tempAnimations.set(id, args[0]);
          return id;
        }
        case "GetKeyframeSequenceAsync": case "GetKeyframeSequence": case "GetKeyframeSequenceById": {
          const key = String(args[0] ?? "");
          const temp = this.tempAnimations?.get(key);
          if (temp) return this.#out(m.clone(temp));
          const id = Number(/(\d{3,})/.exec(key)?.[1]);
          const sequence = id ? this.#assetTemplate(id)?.find((n) => n.className === "KeyframeSequence") : null;
          if (!sequence) throw new Error(`KeyframeSequenceProvider:${name}() failed: animation ${key} is not in this server's asset store`);
          return this.#out(m.clone(sequence));
        }
      }
    }
    if (cls === "HumanoidDescription") {
      // Rigid accessories live in the *Accessory id lists, layered ones in AccessoryBlob (JSON).
      const typeOfProp = { HatAccessory: "Hat", HairAccessory: "Hair", FaceAccessory: "Face", NeckAccessory: "Neck",
        ShouldersAccessory: "Shoulder", FrontAccessory: "Front", BackAccessory: "Back", WaistAccessory: "Waist" };
      const types = api.enums.AccessoryType ?? {};
      const layered = () => { try { return JSON.parse(String(node.props.get("AccessoryBlob") || "[]")); } catch { return []; } };
      switch (name) {
        case "GetAccessories": {
          const out = [];
          if (args[0]) for (const [prop, type] of Object.entries(typeOfProp)) {
            for (const part of String(node.props.get(prop) ?? "").split(",")) {
              if (Number(part)) out.push({ AssetId: Number(part), AccessoryType: enumOut("AccessoryType", types[type] ?? 0), IsLayered: false });
            }
          }
          for (const a of layered()) {
            const value = typeof a.AccessoryType === "number" ? a.AccessoryType : types[a.AccessoryType] ?? 0;
            out.push({ AssetId: Number(a.AssetId), AccessoryType: enumOut("AccessoryType", value), IsLayered: true, Order: a.Order ?? 0, Puffiness: a.Puffiness ?? 1 });
          }
          return out;
        }
        case "SetAccessories": {
          const list = Array.isArray(args[0]) ? args[0] : [];
          const typeName = (a) => typeof a.AccessoryType === "number" ? api.enumItemName("AccessoryType", a.AccessoryType)
            : typeof a.AccessoryType?.$enum === "string" ? a.AccessoryType.$enum.split(".")[1] : String(a.AccessoryType ?? "");
          if (args[1]) for (const [prop, type] of Object.entries(typeOfProp)) {
            m.set(node, prop, list.filter((a) => !a.IsLayered && typeName(a) === type).map((a) => Number(a.AssetId)).filter(Boolean).join(","));
          }
          m.set(node, "AccessoryBlob", JSON.stringify(list.filter((a) => a.IsLayered).map((a) => ({ AssetId: Number(a.AssetId), AccessoryType: typeName(a), Order: a.Order ?? 0, Puffiness: a.Puffiness ?? 1 }))));
          return null;
        }
      }
      return NO;
    }
    if ((cls === "Seat" || cls === "VehicleSeat") && name === "Sit") {
      // A player's character sits at once (scripts read SeatPart right
      // after); in a seat placed just now, Seat.Occupant follows once the seat
      // has reached their client (NEW_SEAT_MS), as Roblox sets it when the
      // client sits. An NPC: everything at once.
      const due = this.seatReadyAt(node), humanoid = args[0];
      if (due !== null && humanoid instanceof Node && humanoid.className === "Humanoid" && this.#playerOf(humanoid.parent)) {
        if (this.#sit(node, humanoid, true)) {
          setTimeout(() => this.#timer({ k: "sit", seat: node.id, humanoid: humanoid.id }, () => {
            if (humanoid.seatPart === node && !node.destroyed && !humanoid.destroyed && node.parent && !this.model.resolve(node.props.get("Occupant"))) this.model.set(node, "Occupant", humanoid);
          }), due - Date.now());
        }
        return null;
      }
      this.#sit(node, args[0]);
      return null;
    }
    if (cls === "Model" || cls === "Tool" || cls === "Workspace" || api.isA(cls, "Model")) {
      switch (name) {
        case "ScaleTo": this.#scaleModel(node, args[0]); return null;
        case "GetScale": return node.scale ?? 1;
        case "GetBoundingBox": { const b = this.#boundingBox(node); return { $tuple: [{ $cf: b.cframe }, { $v3: b.size }], n: 2 }; }
        case "GetExtentsSize": return { $v3: this.#boundingBox(node).size };
      }
    }
    if (cls === "Workspace") {
      const filter = (list, include) => ({ FilterDescendantsInstances: list.filter((n) => n instanceof Node).map((n) => ({ $i: n.id })), FilterType: { v: include ? 1 : 0 } });
      switch (name) {
        case "GetServerTimeNow": return Date.now() / 1000;
        case "GetRealPhysicsFPS": return 60;
        case "GetNumAwakeParts": return 0;
        case "GetPhysicsThrottling": return 100;
        case "FindPartOnRay": case "FindPartOnRayWithIgnoreList": case "FindPartOnRayWithWhitelist": {
          const ray = args[0];
          if (!Array.isArray(ray) || !Array.isArray(ray[0])) throw new Error(`Workspace:${name}(): Unable to cast value to Ray`);
          const list = name === "FindPartOnRay" ? [args[1]] : Array.isArray(args[1]) ? args[1] : [];
          // ignoreWater: FindPartOnRay(ray, ignore, cubes, ignoreWater), ...WithWhitelist(ray, list, ignoreWater).
          const ignoreWater = Boolean(name.endsWith("Whitelist") ? args[2] : args[3]);
          const hit = this.#raycast(ray[0], ray[1], { ...filter(list, name.endsWith("Whitelist")), IgnoreWater: ignoreWater });
          if (!hit) return { $tuple: [null, { $v3: ray[0].map((v, i) => v + ray[1][i]) }, { $v3: [0, 0, 0] }, enumOut("Material", 1792)], n: 4 };
          return { $tuple: [hit.Instance, hit.Position, hit.Normal, hit.Material], n: 4 };
        }
        case "FindPartsInRegion3": case "FindPartsInRegion3WithIgnoreList": case "FindPartsInRegion3WithWhiteList": {
          const region = args[0];
          if (!Array.isArray(region) || !Array.isArray(region[0])) throw new Error(`Workspace:${name}(): Unable to cast value to Region3`);
          const [lo, hi] = region;
          const area = { center: lo.map((v, i) => (v + hi[i]) / 2), half: lo.map((v, i) => Math.abs(hi[i] - v) / 2), axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] };
          const list = name === "FindPartsInRegion3" ? [args[1]] : Array.isArray(args[1]) ? args[1] : [];
          const max = Number(args[2]) || 20;
          return this.#queryParts(filter(list, name.endsWith("WhiteList"))).filter((p) => boxesOverlap(box(p), area, 0)).slice(0, max).map((p) => this.#out(p));
        }
        case "GetPartBoundsInBox": {
          const [cf, size, params] = args;
          if (!Array.isArray(cf) || !Array.isArray(size)) throw new Error("Workspace:GetPartBoundsInBox(): expects a CFrame and a size");
          const area = { center: cf.slice(0, 3), half: size.map((v) => v / 2), axes: [[cf[3], cf[6], cf[9]], [cf[4], cf[7], cf[10]], [cf[5], cf[8], cf[11]]] };
          return this.#queryParts(params).filter((p) => boxesOverlap(box(p), area, 0)).map((p) => this.#out(p));
        }
        case "BulkMoveTo": {
          const [parts, frames] = args;
          if (Array.isArray(parts) && Array.isArray(frames)) parts.forEach((p, i) => { if (p instanceof Node && Array.isArray(frames[i])) m.set(p, "CFrame", frames[i]); });
          return null;
        }
      }
    }
    if (PART_CLASSES.has(cls) || api.isA(cls, "BasePart")) {
      switch (name) {
        case "GetTouchingParts": {
          const own = box(node);
          return own ? this.#queryParts(null).filter((p) => p !== node && boxesOverlap(box(p), own, 0)).map((p) => this.#out(p)) : [];
        }
        case "GetConnectedParts": return this.#assembly(node, Boolean(args[0])).map((p) => this.#out(p));
        case "GetRootPart": return this.#out(node);
        case "CanCollideWith": return node.props.get("CanCollide") !== false && args[0]?.props?.get("CanCollide") !== false;
        case "GetVelocityAtPosition": return { $v3: node.props.get("Velocity") ?? [0, 0, 0] };
        case "GetNetworkOwnershipAuto": return true;
      }
    }
    if (cls === "TextChatService") {
      switch (name) {
        case "CanUserChatAsync": case "CanUsersChatAsync": return true;
        case "CanUsersDirectChatAsync": return Array.isArray(args[1]) ? args[1] : [];
      }
    }
    if (cls === "TextChannel" && name === "AddUserAsync") {
      const userId = Number(args[0]);
      let source = node.children.find((c) => c.className === "TextSource" && Number(c.props.get("UserIdReplicated")) === userId);
      if (!source) {
        const player = m.service("Players")?.children.find((p) => p.className === "Player" && Number(p.props.get("UserId")) === userId);
        source = m.newInstance("TextSource");
        source.props.set("Name", player?.name ?? String(userId));
        source.props.set("UserIdReplicated", userId);
        source.props.set("CanSend", true);
        m.setParent(source, node);
      }
      return { $tuple: [this.#out(source), true], n: 2 };
    }
    if (cls === "DataModel" || node === m.root) {
      if (name === "IsLoaded") return true;
      if (name === "GetMessage") return "";
    }
    return NO;
  }

  #humanoidCall(h, name, args) {
    const m = this.model;
    const character = h.parent;
    const isAccessory = (c) => c.className === "Accessory" || c.className === "Hat" || api.isA(c.className, "Accoutrement");
    switch (name) {
      case "GetAccessories": return (character?.children ?? []).filter(isAccessory).map((c) => this.#out(c));
      case "AddAccessory": this.#addAccessory(character, args[0]); return null;
      case "RemoveAccessories": for (const c of [...(character?.children ?? [])]) if (isAccessory(c)) m.destroy(c); return null;
      case "GetAppliedDescription": return this.#out(h.description ? m.clone(h.description) : this.#describe(character));
      case "ApplyDescription": case "ApplyDescriptionAsync": case "ApplyDescriptionReset": case "ApplyDescriptionResetAsync":
        if (!this.#descriptionReady(args[0])) return WAIT;
        this.#applyDescription(h, args[0], name.includes("Reset"));
        return null;
      case "MoveTo": this.#humanoidMoveTo(h, args[0], args[1]); return null;
      case "Move": return null;
      case "ChangeState": {
        const state = typeof args[0] === "number" ? args[0] : api.enumValue("HumanoidStateType", args[0]);
        const old = h.state ?? 8;
        if (h.disabledStates?.has(state)) return null;
        h.state = state;
        if (state === 15) m.set(h, "Health_XML", 0); // Dead
        if (old !== state) m.emit(h, "StateChanged", [enumOut("HumanoidStateType", old), enumOut("HumanoidStateType", state)]);
        return null;
      }
      case "GetState": return enumOut("HumanoidStateType", Number(h.props.get("Health_XML") ?? 100) <= 0 ? 15 : h.state ?? 8);
      case "SetStateEnabled": {
        const state = typeof args[0] === "number" ? args[0] : api.enumValue("HumanoidStateType", args[0]);
        h.disabledStates ??= new Set();
        if (args[1]) h.disabledStates.delete(state); else h.disabledStates.add(state);
        return null;
      }
      case "GetStateEnabled": return !h.disabledStates?.has(typeof args[0] === "number" ? args[0] : api.enumValue("HumanoidStateType", args[0]));
      case "EquipTool": if (args[0] instanceof Node && character) m.setParent(args[0], character); return null;
      case "UnequipTools": {
        const backpack = this.#playerOf(character)?.children.find((c) => c.className === "Backpack");
        for (const c of [...(character?.children ?? [])]) if ((c.className === "Tool" || c.className === "HopperBin") && backpack) m.setParent(c, backpack);
        return null;
      }
      case "GetMoveVelocity": return { $v3: [0, 0, 0] };
      case "PlayEmote": return false;
    }
    return NO;
  }

  /**
   * Humanoid:MoveTo(). A player's client walks its own character; the server
   * fires MoveToFinished when it should have arrived. An NPC is walked there
   * in a straight line, keeping its height (no server physics), facing the
   * way it goes. Gives up after 8 s, as Roblox does.
   */
  #humanoidMoveTo(h, target, part) {
    const m = this.model;
    if (!Array.isArray(target)) throw new Error("Humanoid:MoveTo(): expects a Vector3");
    if (part instanceof Node && Array.isArray(part.props.get("CFrame"))) target = part.props.get("CFrame").slice(0, 3);
    h.props.set("WalkToPoint", target);
    h.props.set("WalkToPart", part instanceof Node ? part : null);
    const token = (h.moveToken ?? 0) + 1;
    h.moveToken = token;
    const character = h.parent;
    const root = character?.children.find((c) => c.name === "HumanoidRootPart") ?? character?.children.find((c) => c.name === "Torso");
    const finish = (reached) => { if (h.moveToken === token && !h.destroyed) m.emit(h, "MoveToFinished", [reached]); };
    const start = root?.props.get("CFrame");
    const speed = Number(h.props.get("WalkSpeed") ?? 16);
    if (!Array.isArray(start) || !(speed > 0)) { setTimeout(() => this.#timer({ k: "moveToFinish", humanoid: h.id, token }, () => finish(false)), 8000); return; }
    const distance = Math.hypot(target[0] - start[0], target[2] - start[2]);
    if (this.#playerOf(character)) {
      const seconds = distance / speed;
      setTimeout(() => this.#timer({ k: "moveToFinish", humanoid: h.id, token }, () => finish(seconds < 8)), Math.min(8, seconds) * 1000);
      return;
    }
    const STEP = 0.2;
    const begin = Date.now();
    const tick = () => {
      if (h.moveToken !== token || h.destroyed || !character.parent || Number(h.props.get("Health_XML") ?? 100) <= 0) return;
      const now = root.props.get("CFrame");
      const dx = target[0] - now[0], dz = target[2] - now[2];
      const remaining = Math.hypot(dx, dz);
      if (remaining < 0.1) return finish(true);
      if (Date.now() - begin >= 8000) return finish(false);
      const step = Math.min(remaining, Number(h.props.get("WalkSpeed") ?? speed) * STEP);
      const ux = dx / remaining, uz = dz / remaining;
      const next = [now[0] + ux * step, now[1], now[2] + uz * step, -uz, 0, -ux, 0, 1, 0, ux, 0, -uz];
      this.#moveBy(character, cfMultiply(next, cfInverse(now)));
      setTimeout(() => this.#timer({ k: "moveToTick", humanoid: h.id, token }, tick), STEP * 1000);
    };
    tick();
  }

  /** Seat:Sit(humanoid): a SeatWeld, Occupant, Humanoid.Sit and Seated. */
  /** True when it sat; laterOccupant: Seat.Occupant is left for the caller to set later. */
  #sit(seat, humanoid, laterOccupant = false) {
    const m = this.model;
    if (!(humanoid instanceof Node) || humanoid.className !== "Humanoid") throw new Error("Seat:Sit(): expects a Humanoid");
    const character = humanoid.parent;
    const root = character?.children.find((c) => c.name === "HumanoidRootPart") ?? character?.children.find((c) => c.name === "Torso");
    const seatFrame = seat.props.get("CFrame");
    // Taken: an Occupant, or a SeatWeld whose Occupant is still to come.
    if (!root || !Array.isArray(seatFrame) || m.resolve(seat.props.get("Occupant")) || seat.children.some((c) => c.className === "Weld" && c.name === "SeatWeld")) return false;
    const height = (seat.props.get("size") ?? seat.props.get("Size") ?? [2, 1, 2])[1];
    const weld = m.newInstance("Weld");
    // The SeatWeld goes to the clients too, as on Roblox: it holds the
    // character in the seat on its own client (without it the client only
    // had Humanoid.Sit and a position, and a character in an animation or
    // walking onto a seat slid off: GOATED(ECH)'s sync seats, beach chairs).
    // A jump out of the seat drops it on the client; touch.mjs then sees the
    // root away from the seat and the server lets go (unsit).
    weld.props.set("Name", "SeatWeld");
    weld.props.set("Part0", seat);
    weld.props.set("Part1", root);
    weld.props.set("C0", [0, height / 2, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
    weld.props.set("C1", [0, -1.5, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
    const rootFrame = root.props.get("CFrame");
    if (Array.isArray(rootFrame)) this.#moveBy(character, cfMultiply(cfMultiply(seatFrame, [0, height / 2 + 1.5, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]), cfInverse(rootFrame)));
    m.setParent(weld, seat);
    if (!laterOccupant) m.set(seat, "Occupant", humanoid);
    m.set(humanoid, "Sit", true);
    humanoid.seatPart = seat;
    humanoid.seatWeld = weld;
    humanoid.satAt = Date.now();
    this.seated.add(humanoid);
    m.emit(humanoid, "Seated", [true, seat]);
    return true;
  }

  /** A character touched a seat (touch.mjs): it sits, as Roblox seats do. */
  sit(seat, humanoid) {
    return this.#outer("sit", { seat: ref(seat), humanoid: ref(humanoid) }, () => this.#sitTouched(seat, humanoid));
  }

  #sitTouched(seat, humanoid) {
    if (humanoid.seatPart || seat.props.get("Disabled") === true || Number(humanoid.props.get("Health_XML") ?? 100) <= 0) return;
    if (Date.now() - (humanoid.leftSeatAt ?? 0) < 3000) return; // just got up
    try { this.#sit(seat, humanoid); } catch {}
  }

  /** The humanoid leaves its seat (jumped, moved away, or a script cleared Sit). */
  unsit(humanoid) {
    return this.#outer("unsit", { humanoid: ref(humanoid) }, () => this.#unsit(humanoid));
  }

  #unsit(humanoid) {
    const m = this.model;
    const seat = humanoid.seatPart;
    if (!seat) return;
    this.seated.delete(humanoid);
    humanoid.seatPart = null;
    humanoid.leftSeatAt = Date.now();
    if (humanoid.seatWeld && !humanoid.seatWeld.destroyed) m.destroy(humanoid.seatWeld);
    humanoid.seatWeld = null;
    if (m.resolve(seat.props.get("Occupant")) === humanoid) m.set(seat, "Occupant", null);
    if (humanoid.props.get("Sit") !== false) m.set(humanoid, "Sit", false);
    m.emit(humanoid, "Seated", [false, null]);
  }

  /** Puts an accessory on a character, welded by matching attachments (Humanoid:AddAccessory). */
  #addAccessory(character, accessory, adjust = null) {
    const m = this.model;
    if (!character || !(accessory instanceof Node)) return;
    const handle = accessory.children.find((c) => c.name === "Handle");
    // A user's accessory adjustment, scale first (before the accessory is in
    // the world): the handle, its meshes and its attachment point.
    const scale = adjust?.scale;
    if (handle && scale && scale.some((v) => v !== 1) && scale.every((v) => v > 0)) {
      const sizeKey = handle.props.has("size") ? "size" : "Size";
      const size = handle.props.get(sizeKey);
      if (Array.isArray(size)) handle.props.set(sizeKey, size.map((v, i) => v * scale[i]));
      for (const c of handle.children) {
        if (c.className === "SpecialMesh") c.props.set("Scale", (c.props.get("Scale") ?? [1, 1, 1]).map((v, i) => v * scale[i]));
        if (c.className === "Attachment") { const cf = c.props.get("CFrame"); if (Array.isArray(cf)) c.props.set("CFrame", [cf[0] * scale[0], cf[1] * scale[1], cf[2] * scale[2], ...cf.slice(3)]); }
      }
    }
    if (accessory.parent !== character) m.setParent(accessory, character);
    if (!handle) return;
    const attachment = handle.children.find((c) => c.className === "Attachment");
    let part = null, c0, c1;
    if (attachment) {
      for (const p of character.children) {
        const match = p.children.find((c) => c.className === "Attachment" && c.name === attachment.name);
        if (match && Array.isArray(p.props.get("CFrame"))) { part = p; c0 = attachment.props.get("CFrame") ?? IDENTITY; c1 = match.props.get("CFrame") ?? IDENTITY; break; }
      }
    }
    if (!part) {
      // Legacy hats: AttachmentPoint, on top of the Head.
      part = character.children.find((c) => c.name === "Head");
      if (!part || !Array.isArray(part.props.get("CFrame"))) return;
      const headSize = part.props.get("size") ?? part.props.get("Size") ?? [2, 1, 1];
      c0 = accessory.props.get("AttachmentPoint") ?? IDENTITY;
      c1 = [0, headSize[1] / 2, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
    }
    // The adjustment's offset and turn, in the character attachment's space.
    if (adjust?.position || adjust?.rotation) c1 = cfMultiply(c1, cframeFromDegrees(adjust.position ?? [0, 0, 0], adjust.rotation ?? [0, 0, 0]));
    const weld = m.newInstance("Weld");
    weld.props.set("Name", "AccessoryWeld");
    weld.props.set("Part0", handle);
    weld.props.set("Part1", part);
    weld.props.set("C0", c0);
    weld.props.set("C1", c1);
    m.set(handle, "CFrame", cfMultiply(cfMultiply(part.props.get("CFrame"), c1), cfInverse(c0)));
    m.setParent(weld, handle);
  }

  /**
   * ApplyDescription's head and body: the Head (a classic or dynamic head in
   * its R6 form, a SpecialMesh and Vector3Values with the head's attachment
   * positions; 0 is the classic head) and R6 body part meshes (Torso, arms,
   * legs: the item's R6 folder of CharacterMesh), as gameserver/avatar.mjs
   * dresses a player's own avatar. Accessories already on the head follow
   * its attachments.
   */
  #applyBody(character, description, applied, reset, missing) {
    const m = this.model;
    const head = character.children.find((c) => c.name === "Head");
    const headId = Number(description.props.get("Head") ?? 0);
    if (head && (reset || headId !== Number(applied.props.get("Head") ?? 0))) {
      const roots = headId ? this.#assetTemplate(headId) : [];
      if (!roots) missing(headId, "head");
      else {
        const before = new Map(head.children.filter((c) => c.className === "Attachment").map((a) => [a.name, a.props.get("CFrame") ?? IDENTITY]));
        const mesh = roots.find((n) => n.className === "SpecialMesh");
        for (const old of head.children.filter((c) => c.className === "SpecialMesh")) m.destroy(old);
        const next = mesh ? m.clone(mesh) : m.newInstance("SpecialMesh");
        if (!mesh) { next.props.set("MeshType", 0); next.props.set("Scale", [1.25, 1.25, 1.25]); }
        next.props.set("Name", "Mesh");
        m.setParent(next, head);
        const positions = { ...R6_HEAD_ATTACHMENTS };
        for (const v of roots) if (v.className === "Vector3Value" && Array.isArray(v.props.get("Value"))) positions[v.name] = v.props.get("Value");
        for (const a of head.children) {
          if (a.className !== "Attachment" || !positions[a.name]) continue;
          m.set(a, "CFrame", [...positions[a.name].slice(0, 3).map(Number), ...(a.props.get("CFrame") ?? IDENTITY).slice(3)]);
        }
        // A dynamic head has its face in the mesh (or as face accessories).
        const dynamic = Number(this.#assetIndex().ids?.[String(headId)]?.assetTypeId) === 79;
        const face = head.children.find((c) => c.className === "Decal" && c.name === "face");
        if (face) m.set(face, "Transparency", dynamic ? 1 : 0);
        // Accessories on the head keep their place relative to the attachment they're on.
        for (const accessory of character.children) {
          const handle = accessory.children.find((c) => c.name === "Handle");
          const weld = handle?.children.find((c) => c.className === "Weld" && c.name === "AccessoryWeld" && m.resolve(c.props.get("Part1")) === head);
          const own = handle?.children.find((c) => c.className === "Attachment");
          const now = own && head.children.find((c) => c.className === "Attachment" && c.name === own.name);
          if (!weld || !now || !before.has(own.name)) continue;
          const c1 = cfMultiply(now.props.get("CFrame") ?? IDENTITY, cfMultiply(cfInverse(before.get(own.name)), weld.props.get("C1") ?? IDENTITY));
          m.set(weld, "C1", c1);
          if (Array.isArray(head.props.get("CFrame"))) m.set(handle, "CFrame", cfMultiply(cfMultiply(head.props.get("CFrame"), c1), cfInverse(weld.props.get("C0") ?? IDENTITY)));
        }
      }
    }
    for (const [prop, bodyPart] of Object.entries(BODY_PART_OF)) {
      const id = Number(description.props.get(prop) ?? 0);
      if (id === Number(applied.props.get(prop) ?? 0) && !reset) continue;
      const roots = id ? this.#assetTemplate(id) : [];
      if (!roots) { missing(id, prop); continue; }
      for (const old of character.children.filter((c) => c.className === "CharacterMesh" && Number(c.props.get("BodyPart")) === bodyPart)) m.destroy(old);
      const r6 = roots.find((n) => n.className === "Folder" && n.name === "R6");
      for (const meshNode of (r6 ? r6.children : roots).filter((n) => n.className === "CharacterMesh")) m.setParent(m.clone(meshNode), character);
    }
  }

  /** A player's avatar as a HumanoidDescription (what GetHumanoidDescriptionFromUserId gives on Roblox). */
  #outfitDescription(outfit) {
    const description = this.model.newInstance("HumanoidDescription");
    for (const limb of LIMBS) {
      const c = outfit.colors?.[limbKey(limb)];
      if (Array.isArray(c)) description.props.set(`${limb}Color`, c.map((v) => Number(v) / 255));
    }
    const lists = new Map(), layered = [];
    for (const asset of outfit.assets ?? []) {
      const prop = ASSET_TYPES[asset.assetTypeId]?.[1];
      if (!prop) continue;
      if (prop.startsWith("layered:")) layered.push({ AssetId: asset.id, AccessoryType: prop.slice(8), Order: layered.length, Puffiness: 1 });
      else if (ACCESSORY_PROPS.includes(prop)) {
        lists.set(prop, [...(lists.get(prop) ?? []), asset.id]);
        // Adjusted (moved, turned or resized in the avatar editor): listed in
        // AccessoryBlob too, with the adjustment, as Roblox does.
        const adjust = accessoryAdjustment(asset.meta);
        if (adjust) {
          const xyz = (v) => (v ? { X: v[0], Y: v[1], Z: v[2] } : undefined);
          layered.push({ AssetId: asset.id, AccessoryType: ACCESSORY_TYPE_OF[prop], IsLayered: false, Order: layered.length,
            Position: xyz(adjust.position), Rotation: xyz(adjust.rotation), Scale: xyz(adjust.scale) });
        }
      }
      else description.props.set(prop, asset.id);
    }
    for (const [prop, ids] of lists) description.props.set(prop, ids.join(","));
    if (layered.length) description.props.set("AccessoryBlob", JSON.stringify(layered));
    return description;
  }

  /** A spawned character wears its player's avatar: that is its applied description (GetAppliedDescription). */
  #wearsOutfit(character, userId) {
    const outfit = this.outfits?.get(Number(userId));
    const humanoid = character?.children.find((c) => c.className === "Humanoid");
    if (outfit && humanoid) humanoid.description = this.#outfitDescription(outfit);
  }

  /** Players:GetCharacterAppearanceInfoAsync(): the avatar's items and body colours (BrickColor ids), as Roblox's API. */
  #appearanceInfo(userId, player) {
    const outfit = this.outfits?.get(userId);
    const colors = { ...(outfit?.colors ?? {}) };
    if (!outfit) {
      // No avatar on record: the colours the character has.
      const character = player && this.model.resolve(player.props.get("Character"));
      for (const limb of LIMBS) {
        const part = character?.children?.find((c) => c.name === limb.replace(/([a-z])([A-Z])/, "$1 $2"));
        const c = part?.props.get("Color3uint8");
        if (Array.isArray(c)) colors[limbKey(limb)] = c.every((v) => v <= 1) ? c.map((v) => v * 255) : c;
      }
    }
    const bodyColors = {};
    for (const limb of LIMBS) {
      const c = colors[limbKey(limb)];
      bodyColors[`${limbKey(limb)}ColorId`] = Array.isArray(c) ? this.#brickColor({ rgb: c.map((v) => Number(v) / 255) }).n : 194;
    }
    return {
      assets: (outfit?.assets ?? []).map((a) => ({ id: a.id, name: a.name, assetType: { id: a.assetTypeId, name: ASSET_TYPES[a.assetTypeId]?.[0] ?? "Unknown" }, currentVersionId: 0 })),
      bodyColors, scales: { height: 1, width: 1, depth: 1, head: 1, proportion: 0, bodyType: 0 },
      playerAvatarType: "R6", defaultShirtApplied: false, defaultPantsApplied: false, emotes: []
    };
  }

  /** A HumanoidDescription of a character as it looks (colours, items put on by descriptions). */
  #describe(character) {
    const m = this.model;
    const description = m.newInstance("HumanoidDescription");
    const colors = character?.children.find((c) => c.className === "BodyColors");
    for (const limb of LIMBS) {
      const value = colors?.props.get(`${limb}Color3`);
      if (Array.isArray(value)) description.props.set(`${limb}Color`, value);
    }
    const hats = (character?.children ?? []).filter((c) => c.assetId && api.isA(c.className, "Accoutrement")).map((c) => c.assetId);
    if (hats.length) description.props.set("HatAccessory", hats.join(","));
    for (const [cls, prop] of [["Shirt", "Shirt"], ["Pants", "Pants"], ["ShirtGraphic", "GraphicTShirt"]]) {
      const item = character?.children.find((c) => c.className === cls);
      if (item?.assetId) description.props.set(prop, item.assetId);
    }
    return description;
  }

  /**
   * Humanoid:ApplyDescription(): body colours, clothing, face and accessories
   * from the asset store (items not stored are skipped and logged). As on
   * Roblox it changes what differs from the description applied before (a
   * spawned character's is its avatar): an item both list stays as it is,
   * even if a script has since replaced it with something of its own.
   * Reset (ApplyDescriptionReset) takes everything off first.
   */
  #applyDescription(humanoid, description, reset = false) {
    const m = this.model;
    if (!(description instanceof Node) || description.className !== "HumanoidDescription") throw new Error("Humanoid:ApplyDescription(): expects a HumanoidDescription");
    const character = humanoid.parent;
    if (!character) throw new Error("Humanoid:ApplyDescription(): the Humanoid must be in a character model");
    const applied = humanoid.description ?? this.#describe(character);
    humanoid.description = m.clone(description);
    const missing = (id, what) => this.log(`[luau] ApplyDescription: ${what} ${id} is not in the asset store`);
    // Body colours.
    if (LIMBS.some((limb) => description.props.has(`${limb}Color`))) {
      let colors = character.children.find((c) => c.className === "BodyColors");
      if (!colors) { colors = m.newInstance("BodyColors"); colors.props.set("Name", "Body Colors"); m.setParent(colors, character); }
      for (const limb of LIMBS) {
        const value = description.props.get(`${limb}Color`);
        if (!Array.isArray(value)) continue;
        m.set(colors, `${limb}Color3`, value);
        const part = character.children.find((c) => c.name === limb.replace(/([a-z])([A-Z])/, "$1 $2"));
        if (part) m.set(part, "Color3uint8", value);
      }
    }
    // Clothing.
    for (const [prop, cls] of CLOTHING) {
      const id = Number(description.props.get(prop) ?? 0);
      const before = Number(applied.props.get(prop) ?? 0);
      if (id === before && !reset) continue;
      const existing = character.children.find((c) => c.className === cls);
      if (!id) { if (existing && (reset || existing.assetId)) m.destroy(existing); continue; }
      const item = this.#assetTemplate(id)?.find((n) => n.className === cls);
      if (!item) { missing(id, prop); continue; }
      if (existing) m.destroy(existing);
      const copy = m.clone(item);
      copy.assetId = id;
      m.setParent(copy, character);
    }
    // Face.
    const faceId = Number(description.props.get("Face") ?? 0);
    if (faceId && (faceId !== Number(applied.props.get("Face") ?? 0) || reset)) {
      const decal = this.#assetTemplate(faceId)?.find((n) => n.className === "Decal");
      const face = character.children.find((c) => c.name === "Head")?.children.find((c) => c.className === "Decal");
      if (!decal) missing(faceId, "face");
      else if (face) m.set(face, "Texture", decal.props.get("Texture"));
    }
    // Head and body part meshes (before the accessories, which go on the head's attachments).
    this.#applyBody(character, description, applied, reset, missing);
    // Accessories.
    const listed = (d) => {
      const ids = new Set();
      for (const prop of ACCESSORY_PROPS) for (const part of String(d.props.get(prop) ?? "").split(",")) if (Number(part)) ids.add(Number(part));
      try { for (const a of JSON.parse(String(d.props.get("AccessoryBlob") || "[]"))) if (Number(a.AssetId)) ids.add(Number(a.AssetId)); } catch {}
      return ids;
    };
    const wanted = listed(description), had = reset ? new Set() : listed(applied);
    const adjustments = new Map();
    try { for (const a of JSON.parse(String(description.props.get("AccessoryBlob") || "[]"))) if (Number(a.AssetId) && !a.IsLayered) adjustments.set(Number(a.AssetId), accessoryAdjustment(a)); } catch {}
    for (const c of [...character.children]) {
      if (!api.isA(c.className, "Accoutrement")) continue;
      if (reset || (c.assetId && !wanted.has(c.assetId))) m.destroy(c);
    }
    const have = new Set(character.children.map((c) => c.assetId).filter(Boolean));
    for (const id of wanted) {
      // Already worn, or on the description applied before (a script may have
      // changed or removed it since; Roblox leaves that be).
      if (have.has(id) || had.has(id)) continue;
      const accessory = this.#assetTemplate(id)?.find((n) => api.isA(n.className, "Accoutrement"));
      if (!accessory) { missing(id, "accessory"); continue; }
      const copy = m.clone(accessory);
      copy.assetId = id;
      this.#addAccessory(character, copy, adjustments.get(id));
    }
  }

  /**
   * Something this server gets from Roblox through the main process
   * (gameserver/roblox-fetch.mjs; this.fetchRoblox is set by game-host.mjs):
   * { state: "pending" } until it arrives, then { state: "done", value } or
   * { state: "failed", error }. A failure is asked again after a minute.
   */
  #need(kind, key) {
    const id = `${kind}:${String(key).toLowerCase()}`;
    this.fetched ??= new Map();
    let entry = this.fetched.get(id);
    if (entry && entry.state !== "pending" && Date.now() - entry.at > (entry.state === "failed" ? 60e3 : 10 * 60e3)) entry = null;
    if (entry) return entry;
    if (!this.fetchRoblox) return { state: "failed", error: "this server can't reach Roblox" };
    entry = { state: "pending", at: Date.now() };
    this.fetched.set(id, entry);
    const done = (result) => {
      entry.at = Date.now();
      if (result?.error || result?.value === undefined) Object.assign(entry, { state: "failed", error: String(result?.error ?? "no answer") });
      else Object.assign(entry, { state: "done", value: result.value });
      // A downloaded item is read from the asset store the next time it is asked for.
      if (kind === "asset") { this.assetTemplates?.delete(Number(key)); this.assetIndexAt = null; }
    };
    Promise.resolve().then(() => this.fetchRoblox(kind, key)).then(done, (error) => done({ error: error?.message ?? String(error) }));
    // Nothing comes back (the main process went away): failed after 2 minutes.
    setTimeout(() => { if (entry.state === "pending") done({ error: "no answer" }); }, 120e3).unref?.();
    return entry;
  }

  /** Every item the description lists is in the asset store or couldn't be downloaded (false: some are on their way). */
  #descriptionReady(description) {
    if (!(description instanceof Node) || description.className !== "HumanoidDescription") return true;
    const ids = new Set();
    for (const prop of ["Shirt", "Pants", "GraphicTShirt", "Face", "Head", ...Object.keys(BODY_PART_OF), ...ACCESSORY_PROPS]) {
      for (const part of String(description.props.get(prop) ?? "").split(",")) if (Number(part) > 0) ids.add(Number(part));
    }
    try { for (const a of JSON.parse(String(description.props.get("AccessoryBlob") || "[]"))) if (Number(a.AssetId) > 0) ids.add(Number(a.AssetId)); } catch {}
    let ready = true;
    for (const id of ids) if (!this.#assetTemplate(id) && this.#need("asset", id).state === "pending") ready = false;
    return ready;
  }

  /** A Roblox user's avatar (avatar.roblox.com) as an outfit ({ colors, assets }, as a player's). */
  #robloxOutfit(avatar) {
    const colors = {};
    for (const limb of LIMBS) {
      const key = limbKey(limb);
      const hex = avatar?.bodyColor3s?.[`${key}Color3`];
      const rgb = typeof hex === "string" && /^#?[0-9a-f]{6}$/i.test(hex) ? parseInt(hex.replace("#", ""), 16) : brickColors[avatar?.bodyColors?.[`${key}ColorId`]];
      if (rgb !== undefined) colors[key] = [(rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255];
    }
    return { colors, assets: (avatar?.assets ?? []).map((a) => ({ id: Number(a.id), name: a.name, assetTypeId: Number(a.assetType?.id), ...(a.meta ? { meta: a.meta } : {}) })) };
  }

  /** assets/index.json, reread when it changes. */
  #assetIndex() {
    const file = new URL("../assets/index.json", import.meta.url);
    try {
      const mtime = statSync(file).mtimeMs;
      if (mtime !== this.assetIndexAt) { this.assetIndexCache = JSON.parse(readFileSync(file, "utf8")); this.assetIndexAt = mtime; }
    } catch { this.assetIndexCache ??= { ids: {} }; }
    return this.assetIndexCache;
  }

  /** An asset's instances (a model from the asset store), detached, made once; null if not stored. */
  #assetTemplate(id) {
    this.assetTemplates ??= new Map();
    if (this.assetTemplates.has(id)) return this.assetTemplates.get(id);
    let nodes = null;
    const entry = this.#assetIndex().ids?.[String(id)];
    if (entry && /^[0-9a-f]{16,64}$/i.test(String(entry.hash))) {
      try {
        let bytes = readFileSync(new URL(`../assets/blobs/${entry.hash}`, import.meta.url));
        if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzipSync(bytes);
        nodes = parseModel(bytes).result.map((root) => this.model.adoptDetached(root));
      } catch (error) {
        this.log(`[luau] asset ${id} could not be read: ${error.message}`);
      }
    }
    this.assetTemplates.set(id, nodes);
    return nodes;
  }

  /** require(<asset id>): the asset's MainModule (the same instance every time). */
  #moduleAsset(id) {
    const nodes = this.#assetTemplate(id);
    if (!nodes) throw new Error(`Unable to load module ${id}: it is not in this server's asset store (tools/assets/extract.mjs downloads the modules a place requires)`);
    const main = nodes.find((n) => n.className === "ModuleScript" && n.name === "MainModule") ?? nodes.find((n) => n.className === "ModuleScript");
    if (!main) throw new Error(`Unable to load module ${id}: the asset has no MainModule`);
    return main;
  }

  /**
   * Model:MakeJoints() (legacy surface joints, gameserver/joints.mjs): joins
   * the model's parts to each other and to touching parts around it.
   */
  #makeJoints(node) {
    const m = this.model;
    const own = [];
    const walk = (n) => { for (const c of n.children) { if (PART_CLASSES.has(c.className)) own.push(c); walk(c); } };
    if (PART_CLASSES.has(node.className)) own.push(node);
    walk(node);
    if (!own.length) return;
    // Neighbours: Workspace parts within the model's bounds (plus a margin).
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const p of own) {
      const cf = p.props.get("CFrame"), size = p.props.get("size") ?? p.props.get("Size");
      if (!Array.isArray(cf) || !Array.isArray(size)) continue;
      const r = Math.hypot(...size) / 2 + 1;
      for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], cf[i] - r); hi[i] = Math.max(hi[i], cf[i] + r); }
    }
    const mine = new Set(own);
    const near = [];
    const workspace = m.service("Workspace");
    const scan = (n) => {
      for (const c of n.children) {
        if (PART_CLASSES.has(c.className) && !mine.has(c)) {
          const cf = c.props.get("CFrame"), size = c.props.get("size") ?? c.props.get("Size");
          if (Array.isArray(cf) && Array.isArray(size)) {
            const r = Math.hypot(...size) / 2;
            if ([0, 1, 2].every((i) => cf[i] + r >= lo[i] && cf[i] - r <= hi[i])) near.push(c);
          }
        }
        scan(c);
      }
    };
    if (workspace && node.parent) scan(workspace);
    const existing = new Set();
    const pairKey = (a, b) => (a.id < b.id ? `${a.id}:${b.id}` : `${b.id}:${a.id}`);
    for (const p of [...own, ...near]) for (const c of p.children) {
      if (!JOINT_CLASSES.has(c.className)) continue;
      const a = m.resolve(c.props.get("Part0")), b = m.resolve(c.props.get("Part1"));
      if (a?.id !== undefined && b?.id !== undefined) existing.add(pairKey(a, b));
    }
    const joints = findSurfaceJoints([...own, ...near], {
      cframe: (p) => p.props.get("CFrame"), size: (p) => p.props.get("size") ?? p.props.get("Size"),
      surface: (p, name) => Number(p.props.get(name) ?? 0), anchored: (p) => Boolean(p.props.get("Anchored"))
    });
    for (const j of joints) {
      if (!mine.has(j.a) && !mine.has(j.b)) continue;
      if (existing.has(pairKey(j.a, j.b))) continue;
      existing.add(pairKey(j.a, j.b));
      const joint = m.newInstance(j.className);
      joint.props.set("Name", j.className);
      joint.props.set("Part0", j.a);
      joint.props.set("Part1", j.b);
      joint.props.set("C0", j.c0);
      joint.props.set("C1", j.c1);
      m.setParent(joint, j.a);
    }
  }

  /** A model's pivot: its PrimaryPart's CFrame, else its first part's; a part's own CFrame. */
  #pivotOf(node) {
    if (Array.isArray(node.props.get("CFrame"))) return node.props.get("CFrame");
    const primary = this.model.resolve(node.props.get("PrimaryPart"));
    if (primary && Array.isArray(primary.props?.get("CFrame"))) return primary.props.get("CFrame");
    let first = null;
    const walk = (n) => { for (const c of n.children) { if (first) return; if (Array.isArray(c.props.get("CFrame"))) { first = c; return; } walk(c); } };
    walk(node);
    return first?.props.get("CFrame") ?? null;
  }

  // Parts a spatial query looks at, after RaycastParams/OverlapParams filtering.
  #queryParts(params) {
    const list = (params?.FilterDescendantsInstances ?? []).map((v) => (v && "$i" in v ? this.model.nodes.get(v.$i) : null)).filter(Boolean);
    const include = params?.FilterType?.v === 1;
    const under = (n) => { for (let p = n; p; p = p.parent) if (list.includes(p)) return true; return false; };
    const out = [];
    const walk = (n) => {
      if (PART_CLASSES.has(n.className) && box(n) && (include ? under(n) : !under(n))) out.push(n);
      n.children.forEach(walk);
    };
    const workspace = this.model.service("Workspace");
    if (workspace) walk(workspace);
    return out;
  }

  #raycast(origin, direction, params) {
    if (!Array.isArray(origin) || !Array.isArray(direction)) throw new Error("Raycast expects origin and direction");
    let best = null;
    for (const part of this.#queryParts(params)) {
      const b = box(part);
      // Ray in the box's local frame, slab test.
      const d = origin.map((v, i) => v - b.center[i]);
      const o = b.axes.map((a) => a[0] * d[0] + a[1] * d[1] + a[2] * d[2]);
      const r = b.axes.map((a) => a[0] * direction[0] + a[1] * direction[1] + a[2] * direction[2]);
      let tMin = 0, tMax = 1, axis = -1, sign = 1;
      let miss = false;
      for (let i = 0; i < 3; i++) {
        if (Math.abs(r[i]) < 1e-12) { if (Math.abs(o[i]) > b.half[i]) { miss = true; break; } continue; }
        let t1 = (-b.half[i] - o[i]) / r[i], t2 = (b.half[i] - o[i]) / r[i];
        let s = -1;
        if (t1 > t2) { [t1, t2] = [t2, t1]; s = 1; }
        if (t1 > tMin) { tMin = t1; axis = i; sign = s; }
        if (t2 < tMax) tMax = t2;
        if (tMin > tMax) { miss = true; break; }
      }
      if (miss || axis < 0) continue;
      if (!best || tMin < best.t) best = { t: tMin, part, normal: b.axes[axis].map((v) => v * sign) };
    }
    // Terrain (J.6): cells at least half full along the ray; water too unless IgnoreWater.
    const terrain = this.model.service("Workspace")?.children.find((c) => c.className === "Terrain");
    let terrainHit = null;
    if (terrain && this.#queries(terrain, params)) {
      terrainHit = raycastTerrain(gridOf(terrain), origin, direction, Boolean(params?.IgnoreWater));
      if (terrainHit && best && best.t <= terrainHit.t) terrainHit = null;
    }
    if (!best && !terrainHit) return null;
    const round = (v) => Math.round(v * 1e6) / 1e6;
    const t = terrainHit ? terrainHit.t : best.t;
    const position = origin.map((v, i) => round(v + direction[i] * t));
    const length = Math.hypot(...direction);
    if (terrainHit) return { Instance: this.#out(terrain), Position: { $v3: position }, Normal: { $v3: terrainHit.normal }, Distance: t * length, Material: terrainHit.material };
    return { Instance: this.#out(best.part), Position: { $v3: position }, Normal: { $v3: best.normal.map(round) },
      Distance: best.t * length, Material: enumOut("Material", Number(best.part.props.get("Material") ?? 256)) };
  }

  /** Whether RaycastParams / OverlapParams filtering lets a query see this node. */
  #queries(node, params) {
    const list = (params?.FilterDescendantsInstances ?? []).map((v) => (v && "$i" in v ? this.model.nodes.get(v.$i) : null)).filter(Boolean);
    let under = false;
    for (let p = node; p; p = p.parent) if (list.includes(p)) { under = true; break; }
    return params?.FilterType?.v === 1 ? under : !under;
  }

  // DataStores (3.10): one JSON file per place, shared by every server of
  // the place (datastore-file.mjs: newer value per key wins, saved 0.2 s
  // after a change and on exit). Values are kept as the scripts marshalled them.
  #loadDataStores() {
    this.dataStores ??= new DataStoreFile(this.dataFile, { log: this.log });
    return this.dataStores;
  }
  saveDataStores() {
    try { this.dataStores?.save(); } catch (error) { this.log(`[luau] DataStores not saved: ${error.message}`); }
  }
  #dataStore({ kind, name, scope, action, key, value, ascending, pageSize }) {
    const stores = this.#loadDataStores();
    const id = `${kind}/${name}/${scope}`;
    if (action === "get") return stores.get(id, key) ?? null;
    if (action === "sorted") {
      const entries = stores.entries(id).filter(([, v]) => typeof v === "number")
        .sort((a, b) => (ascending ? a[1] - b[1] : b[1] - a[1])).slice(0, Math.max(1, Math.min(100, pageSize || 50)));
      return entries.map(([k, v]) => ({ key: k, value: v }));
    }
    stores.set(id, key, value);
    return null;
  }

  /**
   * Resolves once every script queued so far has had its first run (up to
   * its first wait): players join only after that, as on Roblox, where all
   * server scripts start before anyone can join.
   */
  settled() {
    return this.#outer("settled", {}, () => this.#settled());
  }

  #settled() {
    if (!this.child) return Promise.resolve();
    const token = this.nextToken++;
    return new Promise((resolve) => {
      this.barriers.set(token, resolve);
      this.#send("B", { token });
    });
  }

  /**
   * Chat (3.6): a client sent a message (TextChatService
   * ClientToServerMessageReplicateSignalV2-4). Every client gets
   * ServerToClientMessageReplicateSignal and server scripts get
   * Player.Chatted. CHAT_PROBE_SLOTS marks each string slot (to map them).
   */
  chatMessage(message) {
    const { player, chatService, text, messageId, channel, source } = message;
    return this.#outer("chatMessage", { player: ref(player), chatService: ref(chatService), text: text ?? null, messageId: messageId ?? null, channel: channel ?? null, source: source ?? null },
      () => this.#chatMessage(message));
  }

  #chatMessage({ player, chatService, text, messageId, channel, source }) {
    if (typeof text !== "string" || !text.trim()) return;
    text = text.slice(0, 200);
    this.log(`[chat] ${player.name}: ${text}`);
    // ServerToClientMessageReplicateSignalV2, exactly as a stock server sends
    // it (capture wasmtest1 v8): one dictionary with these 18 keys, status an
    // EnumItem (TextChatMessageStatus.Success = 2, enum id from this build's
    // schema) and timestamp an int64 of Unix milliseconds.
    const name = String(player.props?.get?.("DisplayName") || player.name);
    const dictionary = {
      presetId: "", chatActionType: "", rewrittenText: "", isHiddenMessage: false, rewrittenTranslation: "",
      originalText: "", status: { $enumIndex: enumIndex("TextChatMessageStatus"), v: 2 }, textSource: source,
      wasRewritten: false, timestamp: { $i64: Date.now() }, textChannel: channel, messageId,
      prefixText: `${name}:`, presetChatVersion: "", metadata: "", translation: "", forModeration: false, text
    };
    for (const client of this.clients) client.sendEvent(chatService, "ServerToClientMessageReplicateSignalV2", [dictionary]);
    this.model.emit(player, "Chatted", [text, null]);
  }

  /**
   * A friendship between accounts a and b changed (4.6, gameserver/friends.mjs):
   * tells the clients in this game, as a Roblox server does.
   *   Player.RemoteFriendRequestSignal(int64 fromUserId, FriendRequestEvent)
   *     on the other player's Player: Issue 0, Revoke 1, Accept 2, Deny 3.
   *   Player.FriendStatusChanged(Player other, FriendStatus) on each one's own
   *     Player when both are here: NotFriend 1, Friend 2, RequestSent 3,
   *     RequestReceived 4 (the player list and menu update from it).
   */
  friendNotify(change) {
    return this.#outer("friendNotify", change, () => this.#friendNotify(change));
  }

  #friendNotify({ a, b, statusForA, statusForB, quiet }) {
    const STATUS = { NotFriends: 1, Friends: 2, RequestSent: 3, RequestReceived: 4 };
    const clientOf = (userId) => [...this.clients].find((c) => Number(c.player.props.get("UserId")) === Number(userId)) ?? null;
    const ca = clientOf(a), cb = clientOf(b);
    // What b hears from a: a request, an acceptance, or a removal.
    const event = statusForB === "RequestReceived" ? 0 : statusForB === "Friends" ? 2 : 1;
    if (cb && !quiet) cb.sendEvent(cb.player, "RemoteFriendRequestSignal", [a, event]);
    if (ca && cb) {
      ca.sendEvent(ca.player, "FriendStatusChanged", [{ $i: cb.player.id }, STATUS[statusForA] ?? 0]);
      cb.sendEvent(cb.player, "FriendStatusChanged", [{ $i: ca.player.id }, STATUS[statusForB] ?? 0]);
      // The client's FriendService keeps its own cache of who is a friend of whom (Player:RevokeFriendship and RequestFriendship check it
      // before they send anything): FriendService.RemoteFriendStatusSignal(int64, int64, FriendStatus), the two user ids.
      const service = this.model.service?.("FriendService");
      if (service) {
        ca.sendEvent(service, "RemoteFriendStatusSignal", [a, b, STATUS[statusForA] ?? 0]);
        cb.sendEvent(service, "RemoteFriendStatusSignal", [b, a, STATUS[statusForB] ?? 0]);
      }
    }
    if ((ca || cb) && !(quiet && statusForA === "NotFriends" && statusForB === "NotFriends")) this.log(`[friends] told ${[ca && a, cb && b].filter(Boolean).join(" and ")}: ${statusForA}/${statusForB}`);
  }

  /** Fires a script event with already-marshalled arguments (remotes.mjs). */
  fireEvent(node, event, args) {
    this.#outer("fireEvent", { node: ref(node), event, args }, () => this.#fireRaw(node, event, args, args.length));
  }

  /** Calls a callback property (OnServerInvoke, ...) in the scripts; resolves with its marshalled results. */
  invokeCallback(node, key, args) {
    return this.#outer("invokeCallback", { node: ref(node), key, args }, () => this.#invokeCallback(node, key, args));
  }

  #invokeCallback(node, key, args) {
    if (!this.child || !node.callbacks?.has(key)) return Promise.reject(new Error(`${key} is not set`));
    const token = this.nextToken++;
    return new Promise((resolve, reject) => {
      this.invokes.set(token, { resolve, reject });
      this.#send("I", { token, id: node.id, k: key, args, n: args.length });
    });
  }

  #clientFor(playerRef) {
    const id = playerRef && typeof playerRef === "object" ? playerRef.$i : undefined;
    for (const client of this.clients) if (client.player.id === id) return client;
    return null;
  }

  /** Methods whose arguments are event payloads, passed to listeners unchanged. */
  #callRaw(node, name, args, n) {
    switch (name) {
      case "Fire": this.#fireRaw(node, "Event", args, n); return null;
      case "FireClient": {
        const client = this.#clientFor(args[0]);
        if (!args[0] || !args[0].$i) throw new Error("FireClient: player argument must be a Player object");
        client?.fire(node, args.slice(1, n));
        return null;
      }
      case "FireAllClients":
        for (const client of this.clients) client.fire(node, args.slice(0, n));
        return null;
      case "InvokeClient": {
        const client = this.#clientFor(args[0]);
        if (!client) throw new Error("InvokeClient: player is not connected");
        const token = this.nextToken++;
        client.invoke(node, args.slice(1, n)).then(
          (values) => this.#send("V", { token, ok: true, values }),
          (error) => this.#send("V", { token, ok: false, error: error.message }));
        return token;
      }
      default: return this.onRawCall?.(node, name, args, n) ?? null;
    }
  }

  #fireRaw(node, event, args, n) {
    if (!this.child) return;
    for (const [id, connection] of this.connections) {
      if (connection.node === node && canonical(connection.event) === event) this.#send("F", { c: id, args, n });
    }
  }

  #brickColor({ n, name, rgb, random }) {
    const numbers = Object.keys(brickColors).map(Number);
    if (random) n = numbers[Math.floor((DETERMINISTIC ? deterministicRandom(this.random) : Math.random()) * numbers.length)];
    if (name !== undefined) n = Number(Object.entries(BRICK_NAMES).find(([, v]) => v.toLowerCase() === String(name).toLowerCase())?.[0] ?? 194);
    if (rgb) {
      let best = 194, distance = Infinity;
      for (const number of numbers) {
        const c = brickColors[number];
        const d = ((c >> 16 & 255) / 255 - rgb[0]) ** 2 + ((c >> 8 & 255) / 255 - rgb[1]) ** 2 + ((c & 255) / 255 - rgb[2]) ** 2;
        if (d < distance) { distance = d; best = number; }
      }
      n = best;
    }
    const c = brickColors[n] ?? 0xa3a2a5;
    return { n, name: BRICK_NAMES[n] ?? `BrickColor ${n}`, r: (c >> 16 & 255) / 255, g: (c >> 8 & 255) / 255, b: (c & 255) / 255 };
  }

  #fire(node, event, args) {
    if (!this.child) return;
    for (const [id, connection] of this.connections) {
      if (connection.node === node && canonical(connection.event) === event) {
        this.#send("F", { c: id, args: args.map((a) => this.#out(a)), n: args.length });
      }
    }
  }
}

/** A GUI that stays in the PlayerGui when the character respawns (LayerCollector.ResetOnSpawn off). */
function keptOnSpawn(node) {
  return (node.className === "ScreenGui" || node.className === "BillboardGui" || node.className === "SurfaceGui" || node.className === "GuiMain")
    && node.props.get("ResetOnSpawn") === false;
}

function minutesOf(node) {
  const [h, m, s] = String(node.props.get("TimeOfDay") ?? "14:00:00").split(":").map(Number);
  return h * 60 + m + (s || 0) / 60;
}

// Events every Instance has; several are not replicated, so the schema omits them.
const GENERIC_EVENTS = new Set(["Changed", "ChildAdded", "ChildRemoved", "DescendantAdded", "DescendantRemoving",
  "AncestryChanged", "Destroying", "AttributeChanged"]);

/** Whether a stored property value and a new one are the same (numbers, strings, booleans, arrays of them). */
function sameValue(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => sameValue(x, b[i]));
  return false;
}
const METHOD_NAMES = new Set(["FindFirstChild", "FindFirstChildOfClass", "FindFirstChildWhichIsA", "GetChildren",
  "Children", "GetDescendants", "Clone", "Destroy", "Remove", "ClearAllChildren", "IsA", "IsDescendantOf",
  "GetFullName", "GetService", "Service", "FindService", "MakeJoints", "BreakJoints", "Play", "Stop", "Pause",
  "GetMinutesAfterMidnight", "SetMinutesAfterMidnight", "GetPlayers", "GetPlayerFromCharacter",
  "PlayerFromCharacter", "TakeDamage", "SetNetworkOwner", "SetNetworkOwnershipAuto", "GetNetworkOwner",
  "CanSetNetworkOwnership", "GetAttribute", "GetAttributes", "SetAttribute", "AddTag", "RemoveTag", "HasTag", "GetTags",
  "Raycast", "GetPartsInPart", "GetPartBoundsInRadius", "Fire", "FireServer", "FireClient", "FireAllClients",
  "InvokeServer", "InvokeClient", "LoadCharacter", "IsInGroup", "IsFriendsWith", "IsBestFriendsWith",
  "GetRankInGroup", "GetRoleInGroup", "HasAppearanceLoaded", "Kick", "GetMass", "SetPrimaryPartCFrame", "PivotTo",
  "TranslateBy", "MoveTo", "SetPrimaryPartCFrameAsync", "GetPrimaryPartCFrame", "GetPivot", "GetModelCFrame"]);

// CFrames as [x, y, z, r00..r22] (row-major rotation).
function cfMultiply(a, b) {
  const R = (m, r, c) => m[3 + r * 3 + c];
  const out = [0, 1, 2].map((r) => a[r] + R(a, r, 0) * b[0] + R(a, r, 1) * b[1] + R(a, r, 2) * b[2]);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) out.push(R(a, r, 0) * R(b, 0, c) + R(a, r, 1) * R(b, 1, c) + R(a, r, 2) * R(b, 2, c));
  return out;
}
// CFrame.new(position) * CFrame.fromEulerAnglesXYZ(rotation in degrees).
function cframeFromDegrees(position, rotation) {
  const [rx, ry, rz] = rotation.map((v) => (v * Math.PI) / 180);
  const cx = Math.cos(rx), sx = Math.sin(rx), cy = Math.cos(ry), sy = Math.sin(ry), cz = Math.cos(rz), sz = Math.sin(rz);
  return [...position, cy * cz, -cy * sz, sy, cx * sz + sx * sy * cz, cx * cz - sx * sy * sz, -sx * cy, sx * sz - cx * sy * cz, sx * cz + cx * sy * sz, cx * cy];
}
function cfInverse(m) {
  const t = [m[3], m[6], m[9], m[4], m[7], m[10], m[5], m[8], m[11]];
  return [...[0, 1, 2].map((r) => -(t[r * 3] * m[0] + t[r * 3 + 1] * m[1] + t[r * 3 + 2] * m[2])), ...t];
}
const JOINT_CLASSES = new Set(["Snap", "Weld", "Glue", "ManualWeld", "ManualGlue", "Motor", "Motor6D", "Rotate", "RotateP", "RotateV", "WeldConstraint"]);
const RAW_ARG_METHODS = new Set(["Fire", "FireClient", "FireAllClients", "InvokeClient"]);

