// The game's instances as this client knows them: a class, a parent and the
// properties kept (wire.js). Both the server and the scripts change them
// here; the picture, the menus and the scripts' events all hear of it here.
export const LOCAL = 0x40000000, GAME = LOCAL - 1; // numbers of instances made in the page start there

export class World {
  constructor(api = null) {
    this.api = api;
    this.byId = new Map();
    this.services = new Map();
    this.changed = new Set(); // instances to look at again
    this.removed = [];
    this.props = []; // [instance, name, value]: live property changes, in order
    this.terrainChunks = [];
    this.loaded = false;
    this.tags = 0;
    this.nextId = LOCAL;
    this.fire = null; // (instance, event, args): tells the scripts (script.js)
    this.menus = null; // gui.js: hears of every change to a menu
    this.early = new Map(); // the id of a parent that is not here yet -> what came before it
    this.fresh = []; // arrived with this packet; the scripts hear of them once all of it is in
    this.bodyless = new Map(); // a character's id, set as a Player's Character before it is here -> that Player (CharacterAdded when it comes)
    this.game = this.make(GAME, "DataModel");
    this.game.p.Name = "Game";
  }
  // ---- told by wire.js readPacket ------------------------------------------------
  service(id, className) { const s = this.make(id, className); this.services.set(className, s); s.p.Name = className; this.adopt(s, this.game); }
  record(id, className, parentId, properties) {
    let i = this.byId.get(id);
    if (i) { for (const name in properties) this.put(i, name, properties[name]); }
    else { i = this.make(id, className); i.p = properties; }
    const parent = this.byId.get(parentId) ?? null;
    if (i.parent !== parent) {
      const was = i.parent;
      if (was) this.leaving(i, was);
      this.adopt(i, parent);
      if (this.fire) this.fresh.push(i);
      this.menus?.moved(i, was);
    }
    i.waits = parent ? 0 : parentId || 0;
    if (i.waits) { const s = this.early.get(parentId); if (s) s.add(i); else this.early.set(parentId, new Set([i])); }
    this.changed.add(i);
    const early = this.early.get(id);
    if (early) { this.early.delete(id); for (const e of early) if (!e.gone && !e.parent && e.waits === id) this.joins(e, i); }
  }
  /** Something the server sent before its parent (a script's contents: the script itself waits for its code) goes in its place. */
  joins(i, parent) {
    i.waits = 0;
    this.adopt(i, parent);
    if (this.fire) { i.late = true; this.fresh.push(i); }
    this.menus?.moved(i, null);
    this.changed.add(i); for (const d of descendants(i)) this.changed.add(d);
  }
  property(id, name, value) { const i = this.byId.get(id); if (i) this.put(i, name, value); }
  attributes(id, bytes) { const i = this.byId.get(id); if (i) i.packed = bytes; }
  attribute(id, name, bytes) { const i = this.byId.get(id); if (i) this.setAttribute?.(i, name, bytes); }
  event(id, event, reader) { this.remote?.(this.byId.get(id), event, reader); }
  remove(id) { const i = this.byId.get(id); if (i) this.drop(i); }
  done(tag) { this.tags++; if (tag === 12) this.first = true; this.loaded = true; }
  terrain(chunks) { this.terrainChunks.push(...chunks); }
  /** The end of a packet: the scripts hear of what came with it. */
  arrived() {
    if (!this.fresh.length) return;
    const list = this.fresh; this.fresh = [];
    for (const i of new Set(list)) if (!i.gone && i.parent) { const late = i.late === true; i.late = false; this.came(i, i.parent, late); }
  }

  // ---- changing things -------------------------------------------------------------
  make(id, className) { const i = { id, className, parent: null, children: null, p: {}, listen: null }; this.byId.set(id, i); return i; }
  /** An instance of the page's own: scripts' Instance.new, clones. */
  create(className, name = className) { const i = this.make(this.nextId++, className); i.p.Name = name; i.own = true; return i; }
  adopt(i, parent) {
    if (i.parent) { i.parent.children?.delete(i); i.parent.names = null; }
    i.parent = parent;
    if (parent) { (parent.children ??= new Set()).add(i); parent.names = null; }
  }
  /** Sets a kept property (its file name): the picture, the menus and the scripts' Changed events follow. */
  put(i, name, value) {
    const was = name === "Character" && i.className === "Player" ? i.p.Character : undefined;
    i.p[name] = value;
    if (was !== undefined || (name === "Character" && i.className === "Player")) this.recast(i, was, value);
    if (name === "Name" && i.parent) i.parent.names = null;
    this.props.push([i, name, value]);
    this.menus?.changed(i, name);
    if (i.listen !== null || name === "Disabled" || name === "Source") this.told?.(i, name);
  }
  /** A Player's Character changed: CharacterRemoving for the one before, CharacterAdded for this one (now, or once it is here), as Roblox's clients fire them. */
  recast(player, was, now) {
    if (was === now || !this.fire) return;
    const old = was ? this.byId.get(was) : null;
    if (old) this.fire(player, "CharacterRemoving", [old]);
    if (!now) return;
    const model = this.byId.get(now);
    if (model?.parent && this.inGame(model)) this.fire(player, "CharacterAdded", [model]); else this.bodyless.set(now, player);
  }
  /** Moves an instance (null: out of the game). */
  move(i, parent) {
    const was = i.parent;
    if (was === parent) return;
    for (let e = parent; e; e = e.parent) if (e === i) throw new Error(`Attempt to set parent of ${i.p.Name} to ${parent.p.Name} would result in circular reference`);
    if (was) this.leaving(i, was);
    this.adopt(i, parent);
    this.changed.add(i);
    if (!parent || !this.inGame(parent)) { if (was && this.inGame(was)) for (const e of [i, ...descendants(i)]) this.removed.push(e); }
    this.menus?.moved(i, was);
    if (parent) this.came(i, parent, true); else this.ancestry(i, i, null);
  }
  inGame(i) { for (; i; i = i.parent) if (i === this.game) return true; return false; }
  leaving(i, was) {
    const { fire } = this;
    if (!fire) return;
    if (i.className === "Player" && was.className === "Players") fire(was, "PlayerRemoving", [i]);
    for (let a = was; a; a = a.parent) if (a.listen?.has("DescendantRemoving")) { fire(a, "DescendantRemoving", [i]); for (const d of descendants(i)) fire(a, "DescendantRemoving", [d]); }
    if (was.listen?.has("ChildRemoved")) fire(was, "ChildRemoved", [i]);
    this.gone?.(i);
  }
  /** Tells everyone who listens that i is in its place now (deep: with everything in it). */
  came(i, parent, deep) {
    const { fire } = this;
    if (!fire) return;
    const all = deep && i.children ? [i, ...descendants(i)] : [i];
    for (const e of all) this.entered?.(e);
    if (parent.listen?.has("ChildAdded")) fire(parent, "ChildAdded", [i]);
    if (i.className === "Player" && parent.className === "Players") { fire(parent, "PlayerAdded", [i]); const c = i.p.Character; if (c && !this.byId.get(c)?.parent) this.bodyless.set(c, i); }
    if (this.bodyless.size) for (const e of all) { const player = this.bodyless.get(e.id); if (player) { this.bodyless.delete(e.id); if (!player.gone && player.p.Character === e.id) fire(player, "CharacterAdded", [e]); } }
    for (let a = parent; a; a = a.parent) if (a.listen?.has("DescendantAdded")) for (const e of all) fire(a, "DescendantAdded", [e]);
    this.ancestry(i, i, parent);
  }
  ancestry(i, moved, parent) {
    const { fire } = this;
    if (!fire) return;
    if (i.listen) { if (i.listen.has("AncestryChanged")) fire(i, "AncestryChanged", [moved, parent]); if (i === moved) this.told?.(i, "Parent"); }
    if (i.children) for (const c of [...i.children]) if (c.listen || c.children) this.ancestry(c, moved, parent);
  }
  /** Destroys an instance and everything in it. */
  drop(i) {
    if (i.gone) return;
    const { fire } = this, all = [i, ...descendants(i)];
    if (fire) for (const e of all) if (e.listen?.has("Destroying")) fire(e, "Destroying", []);
    const was = i.parent;
    if (was) { this.leaving(i, was); was.children?.delete(i); was.names = null; }
    this.ended?.(all);
    for (const e of all) { e.gone = true; if (e.held > 0) this.keep?.(e); this.byId.delete(e.id); this.changed.delete(e); this.removed.push(e); }
    this.menus?.moved(i, was);
    if (fire) { if (i.listen?.has("AncestryChanged")) fire(i, "AncestryChanged", [i, null]); for (const e of all) if (e.listen) { e.listen = null; this.unlisten?.(e); } }
    i.parent = null;
  }
  get workspace() { return this.services.get("Workspace") ?? null; }
}
export function child(i, className, name = null) {
  if (i?.children) for (const c of i.children) if (c.className === className && (name === null || c.p.Name === name)) return c;
  return null;
}
/** Everything in i, in Roblox's order: each thing before what is in it, first to last. */
export function* descendants(i) {
  if (!i?.children) return;
  const stack = [i.children.values()];
  while (stack.length) {
    const { value, done } = stack[stack.length - 1].next();
    if (done) { stack.pop(); continue; }
    yield value;
    if (value.children?.size) stack.push(value.children.values());
  }
}
export const under = (i, root) => { for (let e = i; e; e = e.parent) if (e === root) return true; return false; };
const PARTS = new Set(["Part", "MeshPart", "WedgePart", "CornerWedgePart", "TrussPart", "UnionOperation", "IntersectOperation", "PartOperation", "Seat", "VehicleSeat", "SpawnLocation", "SkateboardPlatform", "FlagStand"]);
export const isPart = (i) => PARTS.has(i.className);
