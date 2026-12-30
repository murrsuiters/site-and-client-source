// The scripts' side of the game: what they may ask of an instance (its
// properties, methods and events), which scripts run and when, and the
// network events between them and the server. The virtual machine is vm.js,
// the types and the scheduler client/experimental/luau/prelude.luau, the API's lists api.js.
// Methods are in methods.js, the worked-out properties in computed.js.
import { T, Val, same, vec3 } from "./api.js";
import { Vm, EVENT, METHOD, Many, unpack } from "./vm.js";
import { Reader } from "./wire.js";
import { readTyped, readAttributes, readAttribute, eventPacket } from "./values.js";
import { descendants, GAME } from "./world.js";
import { COMPUTED } from "./computed.js";
import { METHODS, ASYNC } from "./methods.js";
import { Tweens } from "./tweens.js";

import { CUT } from "./cut.js";

const SCRIPTS = new Set(["LocalScript", "Script", "ModuleScript"]);
// Scripts for Roblox's own client that this one does itself (character controls, camera, footsteps, and our own patches of it).
const BUILT_IN = new Set(["PlayerScriptsLoader", "RbxCharacterSounds"]);
// Our own scripts that work around something in Roblox's web client, or that measure it (server/tools/client-scripts): nothing for them to do here.
const OLD_CLIENT = new Set(["LightBudget", "PerfDetail", "LagReport", "FpsReport", "AccessoryQuality", "AdaptiveQuality", "PhoneGraphics", "TopBar", "ChatBar", "ChatUI", "Bubbles", "TouchTextBoxes", "FloatGuard", "RemoteAnimate"]);

export class Scripts {
  /** stage: what the picture and the input know (main.js). */
  constructor(world, api, stage) {
    this.world = world; this.api = api; this.stage = stage;
    this.vm = null; this.schema = null;
    this.graves = new Map(); // destroyed instances a script still holds
    this.forgotten = [];
    this.missing = new Map(); // what scripts asked for that isn't here -> how often
    this.lines = []; // the last lines they printed
    this.errors = new Map(); // error -> how often
    this.starting = []; this.running = new Set();
    this.steps = new Map(); // BindToRenderStep: name -> priority
    this.actions = new Map(); // ContextActionService
    this.calls = new Map(); this.token = 0; // answers scripts wait for
    this.held = new Map(); // remote events that came before anybody listened: id -> [args]
    this.tagged = null; // tag -> instances (CollectionService)
    this.tweens = new Tweens(this);
    this.callbacks = new Set(); // "id:Property" of functions set on instances
    this.time = 0;
    this.enums = null;
  }
  // ---- starting ----------------------------------------------------------------------
  async start(schema, code, prelude) {
    this.schema = schema;
    this.table();
    this.enums = { to: this.api.enumList.map((e) => schema.enums.indexOf(e.name)), from: schema.enums.map((n) => this.api.enums.get(n)?.index ?? null) };
    const { world } = this;
    world.fire = (i, event, args) => this.fire(i, event, args);
    world.told = (i, key) => this.told(i, key);
    world.entered = (i) => this.entered(i);
    world.gone = (i) => this.leaving(i);
    // Destroyed: its scripts stop. (One that is only moved out of the game runs on.)
    world.ended = (all) => { for (const e of all) if (this.running.delete(e.id)) this.vm.fire(0, "stop", [e.id]); };
    world.keep = (i) => this.graves.set(i.id, i);
    world.unlisten = (i) => { this.forgotten.push(i.id); };
    world.setAttribute = (i, name, bytes) => { try { this.attribute(i, name, readAttribute(new Reader(bytes), this.api)); } catch (error) { console.warn(`[scripts] attribute ${name}: ${error.message}`); } };
    world.remote = (i, event, r) => this.remote(i, event, r);
    const vm = new Vm({
      get: (id, name) => this.get(this.find(id), name), set: (id, name, value) => this.set(this.find(id), name, value), call: (op, args) => this.ops[op](...args),
      source: (id) => this.source(this.find(id)), held: (id, by) => this.holds(id, by), find: (id) => this.find(id), push: (i) => { if (i.gone) this.graves.set(i.id, i); else if (!world.byId.has(i.id)) world.byId.set(i.id, i); }, print: (text) => this.report("error", text, ""),
    });
    await vm.load(code);
    this.vm = vm;
    vm.prelude(prelude);
  }
  /** The place is here: the scripts may run, ReplicatedFirst's first. */
  begin() {
    const { world } = this, player = this.player();
    if (player && !this.childOf(player, "PlayerScripts")) {
      const mine = world.create("PlayerScripts");
      world.move(mine, player);
      const from = this.childOf(this.service("StarterPlayer"), "StarterPlayerScripts");
      if (from?.children) for (const c of [...from.children]) { const copy = this.clone(c); if (copy) world.move(copy, mine); }
    }
    if (world.workspace) this.attribute(world.workspace, "ReggieMeshCut", true); // (this client can cut a mesh, cut.js: server/tools/client-scripts/body-clip)
    this.begun = true;
    for (const root of [world.services.get("ReplicatedFirst"), this.childOf(player, "PlayerScripts"), this.childOf(player, "PlayerGui"), this.childOf(player, "Backpack"), this.character(), world.workspace, world.services.get("ReplicatedStorage")]) for (const i of descendants(root)) this.entered(i);
  }
  player() { return this.stage.player(); }
  character() { const p = this.player(); return p ? this.world.byId.get(p.p.Character) ?? null : null; }
  service(name) {
    const { world } = this;
    let s = world.services.get(name);
    if (!s && this.api.of(name).service) { s = world.create(name, name === "RunService" ? "Run Service" : name === "ScriptContext" ? "Script Context" : name); world.services.set(name, s); world.adopt(s, world.game); }
    return s ?? null;
  }
  childOf(i, className) { if (i?.children) for (const c of i.children) if (c.className === className) return c; return null; }

  // ---- which scripts run ----------------------------------------------------------------
  entered(i) {
    if (this.tagged && i.p.Tags) for (const tag of this.tags(i)) this.tag(i, tag, true, true);
    if (SCRIPTS.has(i.className) && this.begun) this.starting.push(i);
  }
  mayRun(i) {
    if (i.gone || i.className === "ModuleScript" || i.p.Disabled === true || this.running.has(i.id) || !i.p.Source) return false;
    if (i.className === "Script" && i.p.RunContext !== 2) return false;
    const { services } = this.world;
    if (BUILT_IN.has(i.p.Name) || (OLD_CLIENT.has(i.p.Name) && this.ours(i))) return false;
    const mine = this.player(), character = this.character();
    for (let e = i.parent; e; e = e.parent) {
      if (e === character || e.className === "PlayerScripts" || e.className === "PlayerGui" || e.className === "Backpack") return e === character || e.parent === mine;
      if (e.className === "ReplicatedFirst") return true;
      if (i.className === "Script" && (e === services.get("Workspace") || e === services.get("ReplicatedStorage"))) return true;
    }
    return false;
  }
  leaving(i) {
    for (const e of [i, ...descendants(i)]) {
      if (this.tagged && e.p.Tags) for (const tag of this.tags(e)) this.tag(e, tag, false, true);
    }
  }
  /** Starts what waits to start, for at most ms. */
  launch(ms) {
    const end = performance.now() + ms;
    while (this.starting.length) {
      const i = this.starting.shift();
      if (this.mayRun(i)) { this.running.add(i.id); this.vm.fire(0, "run", [i, this.nameOf(i)]); }
      if (performance.now() > end) break;
    }
  }
  /** Sent by the server with our own scripts, not made by the game. */
  ours(i) { return i.parent?.className === "PlayerScripts" && Boolean(this.named(i.parent, "GuiClickRelay")); }
  source(i) {
    if (i.p.Name === "PlayerTags" && this.tagsCode && this.ours(i)) { this.stage.tags.on = true; return this.tagsCode; } // (tags.js draws them)
    const key = i.p.Source, held = this.schema.shared.get(key);
    if (!held) return null;
    try { return unpack(held); } catch (error) { this.report("error", `${this.nameOf(i)}: its code can't be read (${error.message})`, ""); return null; }
  }

  // ---- time ----------------------------------------------------------------------------
  /** Before the picture: input has come in; camera() puts the camera in its place. */
  before(dt, camera) {
    if (!this.begun) { camera(); return; }
    this.time += dt;
    const run = this.service("RunService");
    this.tweens.step(dt);
    const steps = [...this.steps].sort((a, b) => a[1] - b[1]);
    for (const [name, at] of steps) if (at <= 200) this.vm.fire(0, "rendered", [name, dt]);
    camera(); // (Enum.RenderPriority.Camera is 200)
    for (const [name, at] of steps) if (at > 200 && this.steps.has(name)) this.vm.fire(0, "rendered", [name, dt]);
    this.fire(run, "PreRender", [dt]); this.fire(run, "RenderStepped", [dt]); this.fire(run, "PreAnimation", [dt]);
  }
  after(dt) {
    if (!this.begun) return;
    const run = this.service("RunService");
    this.fire(run, "Stepped", [this.time, dt]); this.fire(run, "PreSimulation", [dt]); this.fire(run, "PostSimulation", [dt]); this.fire(run, "Heartbeat", [dt]);
    this.vm.fire(0, "step", [this.time]);
    this.launch(this.stage.ready ? Math.max(6, dt * 200) : 40);
    if (this.forgotten.length) { for (const id of this.forgotten) this.vm.fire(0, "forget", [id]); this.forgotten.length = 0; }
  }

  // ---- instances ------------------------------------------------------------------------
  find(id) {
    if (!id) return null;
    const i = this.world.byId.get(id) ?? this.graves.get(id);
    if (!i) throw new Error(`instance ${id} is gone`);
    return i;
  }
  /** Told while Luau collects its garbage: nothing here may call it. */
  holds(id, by) {
    const i = this.world.byId.get(id) ?? this.graves.get(id);
    if (!i) return;
    i.held = (i.held ?? 0) + by;
    if (i.held > 0) return;
    if (i.gone) { this.graves.delete(id); return; }
    if (i.own && !i.parent) this.release(i);
  }
  release(i) {
    if (i.held > 0 || i.parent || i.busy) return;
    for (const e of [i, ...descendants(i)]) if (!(e.held > 0)) { this.world.byId.delete(e.id); if (e.listen) this.forgotten.push(e.id); }
  }
  class(i) { return (i.c ??= this.api.of(i.className)); }
  isA(i, name) { return this.class(i).up.has(name); }
  nameOf(i) { const out = []; for (let e = i; e && e.id !== GAME; e = e.parent) out.unshift(e.p.Name ?? e.className); return out.join("."); }
  /** The first child with a name; parents with many keep a list (world.js forgets it when they change). */
  named(i, name) {
    const { children } = i;
    if (!children) return null;
    if (children.size < 16) { for (const c of children) if ((c.p.Name ?? c.className) === name) return c; return null; }
    if (!i.names) { const m = new Map(); for (const c of children) { const n = c.p.Name ?? c.className; if (!m.has(n)) m.set(n, c); } i.names = m; }
    return i.names.get(name) ?? null;
  }

  prop(i, name) {
    const c = this.class(i), p = c.props.get(name);
    if (p && p.computed === undefined) p.computed = COMPUTED[`${p.owner}.${name}`] ?? null;
    return p;
  }
  get(i, name) {
    const c = this.class(i), p = this.prop(i, name);
    if (p) {
      if (p.computed?.get) return p.computed.get.call(this, i, p);
      const raw = i.p[p.key];
      if (p.t === T.INSTANCE) return raw && raw !== true ? this.world.byId.get(raw) ?? this.graves.get(raw) ?? null : null;
      if (p.t === T.NIL) { this.lack(`${p.owner}.${name}`); return null; }
      if (p.key === "Tags") return [...this.tags(i)].join("\0");
      return p.out(raw, this.api.enums);
    }
    if (c.events.has(name)) return EVENT;
    if (c.methods.has(name) || this.impl(i, name)) return METHOD;
    const found = this.named(i, name);
    if (found) return found;
    if (/^[a-z]/.test(name)) { // names from before 2010: "className", "connect"
      const now = name[0].toUpperCase() + name.slice(1);
      if (c.props.has(now)) return this.get(i, now);
      if (c.events.has(now)) return EVENT;
      if (c.methods.has(now)) return METHOD;
    }
    if (i === this.world.game && this.api.of(name).service && this.api.of(name).known) return this.service(name);
    throw new Error(`${name} is not a valid member of ${i.className} "${this.nameOf(i)}"`);
  }
  set(i, name, value) {
    let p = this.prop(i, name);
    if (!p && /^[a-z]/.test(name)) p = this.prop(i, name[0].toUpperCase() + name.slice(1));
    if (!p) throw new Error(`${name} is not a valid member of ${i.className} "${this.nameOf(i)}"`);
    if (p.computed?.set) { p.computed.set.call(this, i, value, p); return; }
    if (p.locked || (p.computed && !p.computed.set)) throw new Error(`Unable to assign property ${name}. Property is read only`);
    if (p.t === T.NIL) { i.p[p.key] = value instanceof Val ? value.v : value; return; }
    let raw;
    try { raw = p.in(value, this.api); } catch (error) { throw new Error(`Unable to assign property ${name}. ${error.message.replace(/^invalid argument #3 \((.*) expected, got (.*)\)$/, "$1 expected, got $2")}`); }
    this.put(i, p.key, raw, p.def);
  }
  put(i, key, raw, def) {
    if (same(i.p[key] ?? def, raw)) return;
    this.world.put(i, key, raw);
  }

  // ---- events ---------------------------------------------------------------------------
  fire(i, event, args = []) { if (i?.listen?.has(event) && this.vm) this.vm.fire(i.id, event, args); }
  /** A kept property changed: Changed and GetPropertyChangedSignal, for every name scripts have for it. */
  told(i, key) {
    const { listen } = i;
    if ((key === "Disabled" || key === "Source") && this.begun && SCRIPTS.has(i.className)) { // switched on or off, by a script here or by the server
      if (i.p.Disabled !== true) this.starting.push(i); else if (this.running.delete(i.id)) this.vm.fire(0, "stop", [i.id]);
    }
    if (!listen) return;
    const c = this.class(i);
    if (!c.byKey) {
      c.byKey = new Map();
      for (const p of c.props.values()) { this.prop(i, p.name); for (const k of p.computed?.of ?? [p.key]) { const l = c.byKey.get(k); if (l) l.push(p.name); else c.byKey.set(k, [p.name]); } }
    }
    const names = c.byKey.get(key) ?? [key];
    for (const name of names) if (listen.has(`~${name}`)) this.vm.fire(i.id, `~${name}`, []);
    if (listen.has("Changed")) {
      if (c.up.has("ValueBase")) { if (key === "Value") this.vm.fire(i.id, "Changed", [this.get(i, "Value")]); }
      else for (const name of names) this.vm.fire(i.id, "Changed", [name]);
    }
    if (key === "Health_XML") this.fire(i, "HealthChanged", [i.p.Health_XML]);
  }
  /** Something worked out changed without a kept property behind it (AbsoluteSize, MoveDirection, ...). */
  moved(i, name) {
    const { listen } = i;
    if (!listen) return;
    if (listen.has(`~${name}`)) this.vm.fire(i.id, `~${name}`, []);
    if (listen.has("Changed") && !this.isA(i, "ValueBase")) this.vm.fire(i.id, "Changed", [name]);
  }
  listen(id, event, on) {
    let i;
    try { i = this.find(id); } catch { return; }
    if (on) {
      (i.listen ??= new Set()).add(event);
      const held = event === "OnClientEvent" && this.held.get(id);
      if (held) { this.held.delete(id); this.after1(() => { for (const args of held) this.fire(i, event, args); }); }
    } else if (i.listen) { i.listen.delete(event); if (!i.listen.size) i.listen = null; }
    this.stage.listening?.(i, event, on);
  }
  after1(f) { queueMicrotask(f); }

  // ---- attributes and tags ----------------------------------------------------------------
  attributes(i) { if (i.packed) { i.attrs = new Map([...readAttributes(i.packed, this.api), ...(i.attrs ?? [])]); i.packed = null; } return (i.attrs ??= new Map()); }
  attribute(i, name, value) {
    const all = this.attributes(i), was = all.get(name);
    if (value === null || value === undefined) { if (!all.delete(name)) return; }
    else { if (was === value || (was instanceof Val && value instanceof Val && was.t === value.t && same(was.v, value.v))) return; all.set(name, value); }
    if (name === CUT) this.stage.parts.recut(i);
    this.fire(i, `@${name}`); this.fire(i, "AttributeChanged", [name]);
  }
  tags(i) {
    if (i.tagsOf !== i.p.Tags) { i.tagsOf = i.p.Tags; const b = this.schema?.shared.get(i.p.Tags); i.tagSet = new Set(b ? new TextDecoder().decode(b).split("\0").filter(Boolean) : []); }
    return (i.tagSet ??= new Set());
  }
  allTags() {
    if (!this.tagged) { this.tagged = new Map(); for (const i of descendants(this.world.game)) if (i.p.Tags || i.tagSet?.size) for (const tag of this.tags(i)) this.tag(i, tag, true, false); }
    return this.tagged;
  }
  tag(i, tag, on, tell) {
    let s = this.tagged.get(tag);
    if (!s) this.tagged.set(tag, (s = new Set()));
    if (s.has(i) === on) return;
    if (on) s.add(i); else s.delete(i);
    if (tell) this.fire(this.service("CollectionService"), (on ? "+" : "-") + tag, [i]);
  }

  // ---- the network ---------------------------------------------------------------------------
  by = { find: (id) => this.world.byId.get(id) ?? null, enumAt: (n) => this.enums.from[n] ?? null, known: (i) => i && !i.own && !i.gone, enumOf: (n) => this.enums.to[n] ?? -1 };
  remote(i, event, r) {
    if (event.name === "OnCombinedUpdate") { this.stage.animations.hear(i, r); return; }
    const args = event.types.map((type) => readTyped(r, type, this.by));
    if (!i) return;
    if (event.name === "OnClientEvent") {
      if (i.listen?.has("OnClientEvent")) this.vm.fire(i.id, "OnClientEvent", args[0]);
      else { const l = this.held.get(i.id) ?? []; if (l.length < 256) l.push(args[0]); this.held.set(i.id, l); }
    } else if (event.name === "RemoteOnInvokeClient") this.vm.fire(0, "invoke", [i, args[0], ...args[1]]);
    else if (event.name === "RemoteOnInvokeSuccess" || event.name === "RemoteOnInvokeError") {
      const good = event.name === "RemoteOnInvokeSuccess";
      this.done(args[0], good, good ? { v: new Map(args[1].map((v, n) => [n + 1, v])), n: args[1].length } : args[1]);
    } else if (!this.stage.heard?.(i, event.name, args)) this.fire(i, event.name, args.length === 1 && event.types[0] === 29 ? args[0] : args);
  }
  /** An event to the server: "RemoteEvent.OnRemoteServerEvent" on an instance the server knows. */
  send(i, className, name, values) {
    const event = this.schema.eventId.get(`${className}.${name}`);
    if (!event || !this.by.known(i)) return false;
    this.stage.send(eventPacket(i.id, event, values, this.by));
    return true;
  }
  /** The answer to something a script waits for. */
  done(token, ok, result) { this.vm?.fire(0, "done", [token, ok, result]); }
  promise(p) { const token = ++this.token + 1e9; p.then((v) => this.done(token, true, v), (e) => this.done(token, false, String(e?.message ?? e))); return token; }
  /** Calls a function a script set on an instance (OnIncomingMessage, ...): its result, later. */
  callback(i, name, args) {
    if (!this.callbacks.has(`${i.id}:${name}`)) return Promise.resolve(undefined);
    const token = ++this.token;
    return new Promise((resolve) => { this.calls.set(token, resolve); this.vm.fire(0, "callback", [i, name, token, ...args]); });
  }

  mouseOf() { return this.player() ? METHODS.Player.GetMouse.call(this, this.player()) : null; }
  many(...list) { return new Many(...list); }
  /** The parts in an instance (itself too, when it is one). */
  *parts(i) { if (this.isA(i, "BasePart")) yield i; for (const d of descendants(i)) if (this.isA(d, "BasePart")) yield d; }

  // ---- telling -------------------------------------------------------------------------------
  lack(what) { const n = this.missing.get(what) ?? 0; this.missing.set(what, n + 1); if (!n) console.warn(`[scripts] not here yet: ${what}`); }
  report(level, text, trace) {
    this.lines.push([level, text]); if (this.lines.length > 500) this.lines.shift();
    this.fire(this.service("LogService"), "MessageOut", [text, this.api.enum("MessageType", level === "error" ? 3 : level === "warn" ? 2 : 0)]);
    if (level === "error") {
      const n = this.errors.get(text) ?? 0; this.errors.set(text, n + 1);
      if (n < 3) console.warn(`[script error] ${text}${trace ? `\n${trace.trim().split("\n").slice(0, 6).join("\n")}` : ""}`);
    } else if (this.stage.loud) console.log(`[script ${level}] ${text}`);
  }

  // ---- copies ---------------------------------------------------------------------------------
  clone(i) {
    if (i.p.Archivable === false) return null;
    const { world } = this, twin = new Map();
    const copy = (from) => {
      const to = world.make(world.nextId++, from.className);
      to.own = true; to.p = { ...from.p }; to.c = from.c;
      if (from.packed) to.packed = from.packed;
      if (from.attrs) to.attrs = new Map(from.attrs);
      if (from.tagSet) { to.tagSet = new Set(from.tagSet); to.tagsOf = from.tagsOf; }
      twin.set(from.id, to);
      if (from.children) for (const c of from.children) if (c.p.Archivable !== false) { const k = copy(c); k.parent = to; (to.children ??= new Set()).add(k); }
      return to;
    };
    const out = copy(i);
    for (const to of twin.values()) for (const p of this.refs(to)) { const t = twin.get(to.p[p]); if (t) to.p[p] = t.id; }
    return out;
  }
  refs(i) { const c = this.class(i); return (c.refs ??= [...new Set([...c.props.values()].filter((p) => p.t === T.INSTANCE).map((p) => p.key))]); }

  // ---- requests: numbered functions ---------------------------------------------------------------
  impl(i, name) {
    const c = this.class(i);
    let f = (c.impl ??= new Map()).get(name);
    if (f === undefined) { f = null; for (let e = c; e && !f; e = e.base) f = METHODS[e.name]?.[name] ?? null; f ??= METHODS.Instance[name] ?? null; c.impl.set(name, f); }
    return f;
  }
  table() {
    const ops = (this.ops = []), names = {}, methods = {}, async = {};
    const op = (name, f) => { names[name] = ops.length; ops.push(f); };
    op("list", () => ({ ops: names, methods, async, game: GAME }));
    op("enumNames", () => this.api.enumList.map((e) => e.name));
    op("enum", (key) => { const e = typeof key === "number" ? this.api.enumList[key] : this.api.enums.get(key); return e ? { name: e.name, index: e.index, items: [...e.byName].map(([n, v]) => [n, v]).sort((a, b) => a[1] - b[1]) } : null; });
    op("brick", (what, i) => {
      const { api } = this, info = (n) => { const b = api.bricks.get(n) ?? api.bricks.get(194); return { n: api.bricks.has(n) ? n : 194, name: b.name, color: new Val(T.COLOR, b.c) }; };
      if (what === "random") return info([...api.bricks.keys()][Math.floor(Math.random() * api.bricks.size)]);
      if (what === "palette") return info([...api.bricks.keys()][i] ?? 194);
      if (typeof what === "number") return info(what);
      if (typeof what === "string") { for (const [n, b] of api.bricks) if (b.name === what) return info(n); return info(194); }
      return info(what instanceof Val ? api.nearest(what.v) : 194);
    });
    op("workspace", () => this.world.workspace);
    op("report", (level, text, trace) => this.report(level, text, trace));
    op("listen", (id, event, on) => this.listen(id, event, on));
    op("hasProperty", (i, name) => { if (!this.prop(i, name)) throw new Error(`${name} is not a valid property name.`); });
    op("invokeServer", (i, ...args) => { const token = ++this.token; if (!this.send(i, "RemoteFunction", "RemoteOnInvokeServer", [token, this.player(), args])) throw new Error("the server doesn't know this RemoteFunction"); return token; });
    op("answer", (i, call, ok, ...results) => this.send(i, "RemoteFunction", ok ? "RemoteOnInvokeSuccess" : "RemoteOnInvokeError", [call, ok ? results : String(results[0])]));
    op("renderStep", (name, priority) => { if (priority === undefined) this.steps.delete(name); else this.steps.set(name, priority); });
    op("bindAction", (name, priority, button, inputs) => { if (inputs) this.actions.set(name, { name, priority, button, inputs }); else this.actions.delete(name); this.stage.actions?.(this.actions); });
    op("sunk", (name, yes) => { this.stage.input.sunk = yes; });
    op("callback", (i, name, on) => { if (on) this.callbacks.add(`${i.id}:${name}`); else this.callbacks.delete(`${i.id}:${name}`); });
    op("called", (token, ok, result) => { const f = this.calls.get(token); this.calls.delete(token); if (!ok) this.report("error", String(result), ""); f?.(ok ? result : undefined); });
    op("guiTween", (i, name, goal, direction, style, time, override) => this.tweens.gui(i, name, goal, direction, style, time, override));
    op("controls", (on) => { this.stage.controls.enabled = on !== false; });
    op("moveVector", () => this.stage.moveVector());
    op("module", (i) => (i.className !== "ModuleScript" ? null : i.p.Name === "PlayerModule" && i.parent?.className === "PlayerScripts" ? "player" : new Many("module", this.nameOf(i))));
    op("new", (name) => {
      const c = this.api.of(String(name));
      if (!c.known || c.service || this.api.data.classes[name].nc) throw new Error(`Unable to create an Instance of type "${name}"`);
      const i = this.world.create(name);
      if (c.up.has("GuiObject")) i.p.Size ??= [[0, 0], [0, 0]];
      if (name === "ScrollingFrame") i.p.Active = true;
      if (c.up.has("BasePart")) Object.assign(i.p, { CFrame: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1], size: name === "MeshPart" ? [1, 1, 1] : [4, 1.2, 2], Color3uint8: [163, 162, 165], CanCollide: true, Material: 256 });
      return i;
    });
    op("copy", (i) => this.clone(i));
    for (const [name, f] of Object.entries(this.stage.space.table())) op(name, f);
    op("cameraRay", (x, y, depth, inset) => { const r = this.stage.ray(x, y + (inset ? this.stage.gui.inset : 0)); return [vec3(...r.from.map((v, i) => v + r.way[i] * depth)), vec3(...r.way)]; });
    op("mouseRay", () => { const r = this.stage.ray(this.stage.mouse.x, this.stage.mouse.y); return [vec3(...r.from), vec3(...r.way)]; });
    op("now", () => Date.now() / 1000);
    const all = new Set();
    for (const c of Object.values(this.api.data.classes)) for (const f of c.f ?? []) all.add(f);
    for (const group of Object.values(METHODS)) for (const f in group) all.add(f);
    for (const name of all) {
      if (ASYNC[name]) { async[name] = ops.length; ops.push((i, ...args) => this.promise(Promise.resolve().then(() => ASYNC[name].call(this, i, ...args)))); continue; }
      methods[name] = ops.length;
      ops.push((i, ...args) => {
        if (!i?.className) throw new Error("Expected ':' not '.' calling member function " + name);
        const f = this.impl(i, name);
        if (f) return f.call(this, i, ...args);
        if (!this.class(i).methods.has(name)) throw new Error(`${name} is not a valid member of ${i.className} "${this.nameOf(i)}"`);
        this.lack(`${i.className}:${name}()`);
        return undefined;
      });
    }
  }
}
