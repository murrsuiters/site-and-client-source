// Remote events and functions, and other client-sent events .
//Formats from the stock v6 capture (tools/capture/test-place):
//
//   event item 0x19: 01 <u32 instance id> <u16 global event id> <parameters>
//   (global event id: events numbered across classes in schema order; each
//   parameter is encoded by its schema type, Tuple = count + Variants, see
//   variant.mjs).
//
//   client -> server: RemoteEvent / UnreliableRemoteEvent OnRemoteServerEvent
//     (Tuple), RemoteFunction RemoteOnInvokeServer (int call id, Instance
//     player, Tuple) and RemoteOnInvokeSuccess / RemoteOnInvokeError (answers
//     to InvokeClient), Tool Activated / Deactivated (no parameters).
//   server -> client: OnClientEvent (Tuple), RemoteOnInvokeSuccess /
//     RemoteOnInvokeError (int call id, Tuple / string), RemoteOnInvokeClient
//     (int call id, Tuple).
//
// Client game packets are not parsed item by item yet (several item formats
// are unknown), so event items are found by their exact signature: 0x19,
// peer 1, the id of an instance the client has, and an event id that belongs
// to that instance's class. Unreliable events arrive the same way inside
// datagrams.
import { readFileSync } from "node:fs";
import { readDescriptors } from "./world-replication.mjs";
import { VariantReader, readTyped, encodeTyped } from "./variant.mjs";

let index;
function eventIndex() {
  if (index) return index;
  const descriptors = readDescriptors(readFileSync(new URL("./schema/version-1ef59424f70d4932.bin", import.meta.url)));
  const byGlobal = new Map();
  const byName = new Map();
  let global = 0;
  let properties = 0;
  const clientProperties = new Map(); // global id -> { className, name, type }
  const allProperties = new Map(); // global id -> "Class.Name" (DEBUG_CLIENT_GAME)
  for (const [className, d] of [...descriptors].sort((a, b) => a[1].id - b[1].id)) {
    for (const property of d.properties) {
      if (CLIENT_PROPERTIES.has(`${className}.${property.name}`)) clientProperties.set(properties + property.index, { className, ...property });
      allProperties.set(properties + property.index, `${className}.${property.name}`);
    }
    properties += d.properties.length;
    for (const event of d.events) {
      const entry = { global, className, name: event.name, types: event.args.map((a) => a[0]) };
      byGlobal.set(global, entry);
      byName.set(`${className}.${event.name}`, entry);
      global++;
    }
  }
  // Parent changes use the property id one past the last schema property.
  return (index = { byGlobal, byName, parentId: properties, clientProperties, allProperties });
}

// Properties the owning client may set on its own character, applied on the
// server (classic gear reads Humanoid.TargetPoint, set from the mouse).
const CLIENT_PROPERTIES = new Set(["Humanoid.TargetPoint"]);

const HANDLED = new Set(["ClickDetector.MouseActionReplicated",
  "ProximityPrompt.TriggeredActionReplicated", "ProximityPrompt.TriggerEndedActionReplicated",
  "ProximityPrompt.ButtonHoldBeganActionReplicated", "ProximityPrompt.ButtonHoldEndedActionReplicated",
  "RemoteEvent.OnRemoteServerEvent", "UnreliableRemoteEvent.OnRemoteServerEvent",
  "RemoteFunction.RemoteOnInvokeServer", "RemoteFunction.RemoteOnInvokeSuccess", "RemoteFunction.RemoteOnInvokeError",
  "Tool.Activated", "Tool.Deactivated", "TextChatService.ClientToServerMessageReplicateSignalV2",
  "TextChatService.ClientToServerMessageReplicateSignalV3", "TextChatService.ClientToServerMessageReplicateSignalV4"]);

/**
 * world: the place's replication (source); model/runtime: the server
 * DataModel and Luau runtime; player: this session's Player node;
 * send(packet): sends one 0xF1 game packet to this client.
 */
// Animator.OnCombinedUpdate (client -> server): one AnimationTrack change
// of the client's own character (play, stop, weight, speed). Layout from
// client traffic: asset id (tag 0x0B + zigzag varint, wire type 33) | bool
// playing | 4 floats (fade, weight, speed, time position) | enum varint
// (priority) | bool | zigzag varint. Returns the item's end, or -1.
function animatorUpdateEnd(packet, at) {
  const varint = () => { let n = 0; while (at < packet.length && packet[at] & 0x80) { at++; if (++n > 9) return false; } at++; return at <= packet.length; };
  if (packet[at] !== 0x0b) return -1;
  at++;
  if (!varint()) return -1;
  at += 1 + 16;
  if (!varint()) return -1;
  at += 1;
  if (!varint()) return -1;
  return at <= packet.length ? at : -1;
}

// RPC_TRACE: each attachment is numbered, so a replay can tell them apart.
let attachments = 0;

export function attachRemotes({ world, runtime, player, send, relay = null, log = () => {} }) {
  const model = runtime.model;
  const traceId = ++attachments;
  const traced = (fn, args, body) => (runtime.external ? runtime.external(fn, args, body) : body());
  traced("remotes.new", { remotes: traceId, player: { $i: player.id } }, () => {});
  const { byGlobal, byName, parentId, clientProperties } = eventIndex();
  const stats = { received: 0, sent: 0, invokes: 0, errors: 0 };
  const live = () => world.live;
  const nodeOf = (id) => {
    const instance = world.instanceOf?.(id);
    if (!instance) return null;
    return live()?.nodeOf.get(instance) ?? model.bySource.get(instance) ?? null;
  };
  const idOf = (nodeId) => {
    const node = model.nodes.get(nodeId);
    if (!node) return undefined;
    const instance = node.source ?? live()?.standIns.get(node);
    return instance ? world.idOf(instance) : undefined;
  };

  // ---- client -> server ----------------------------------------------------
  // DEBUG_CLIENT_GAME=1: what the client sends, with the property items named.
  const debug = process.env.DEBUG_CLIENT_GAME === "1";
  function describe(packet) {
    const named = [];
    for (let i = 0; i + 9 <= packet.length; i++) {
      if (packet[i] !== 0x93 || packet[i + 1] !== 1) continue;
      const global = packet.readUInt16LE(i + 6);
      const node = nodeOf(packet.readUInt32LE(i + 2));
      if (node) named.push(`${node.name ?? node.className}.${global === parentId ? "Parent" : eventIndex().allProperties.get(global) ?? global}`);
    }
    log(`client game packet ${packet.length}B: ${(process.env.DEBUG_CLIENT_GAME_FULL === "1" ? packet : packet.subarray(0, 96)).toString("hex")}${named.length ? ` | ${named.join(", ")}` : ""}`);
  }
  function scan(packet, from = 0) {
    if (debug) describe(packet);
    for (let i = from; i + 8 <= packet.length; i++) {
      // Client Parent change: 93 01 <u32 id> <u16 parentId> 00 <ref>. The
      // client may reparent its own tools (equip / unequip).
      if (packet[i] === 0x93 && packet[i + 1] === 1 && i + 10 <= packet.length && packet.readUInt16LE(i + 6) === parentId && packet[i + 8] === 0) {
        const node = nodeOf(packet.readUInt32LE(i + 2));
        if (node?.className === "Tool") {
          const peer = packet[i + 9];
          const parent = peer ? nodeOf(packet.readUInt32LE(i + 10)) : null;
          if (parent && (parent === player || parent.parent === player || isCharacterOf(parent))) {
            stats.received++;
            traced("remotes.parent", { remotes: traceId, node: { $i: node.id }, parent: { $i: parent.id } }, () => { if (node.parent !== parent) model.setParent(node, parent); });
          }
        }
        continue;
      }
      // Client property on its own character: 93 01 <u32 id> <u16 global> 00 <value>.
      if (packet[i] === 0x93 && packet[i + 1] === 1 && i + 9 <= packet.length && packet[i + 8] === 0) {
        const property = clientProperties.get(packet.readUInt16LE(i + 6));
        if (property) {
          const node = nodeOf(packet.readUInt32LE(i + 2));
          if (node?.className === property.className && isCharacterOf(node.parent) && property.type === 22 && i + 21 <= packet.length) {
            const r = new VariantReader(packet, i + 9);
            const point = readTyped(r, 22, nodeOf).$v3;
            traced("silent", { node: { $i: node.id }, key: property.name, value: point }, () => node.props.set(property.name, point)); // not recorded: no echo to the owner
            stats.received++;
            i = r.o - 1;
            continue;
          }
        }
      }
      if (packet[i] !== 0x19 || packet[i + 1] !== 1) continue;
      const id = packet.readUInt32LE(i + 2);
      const node = nodeOf(id);
      if (!node) continue;
      const event = byGlobal.get(packet.readUInt16LE(i + 6));
      if (!event || event.className !== node.className) continue;
      const key = `${event.className}.${event.name}`;
      // Animation tracks of this player's character: forward the item as is
      // to the other players' clients (same instance ids), which play it.
      if (key === "Animator.OnCombinedUpdate" && relay) {
        const end = animatorUpdateEnd(packet, i + 8);
        // Only the sender's own character's Animator (character > Humanoid > Animator): a changed client could otherwise play animations on
        // anyone's character for everyone (native/scripts/src/wire.rs does the same).
        if (end > 0 && isCharacterOf(node.parent?.parent)) {
          relay(packet.subarray(i, end));
          stats.animations = (stats.animations ?? 0) + 1;
          i = end - 1;
        }
        continue;
      }
      if (!HANDLED.has(key)) {
        if (event.className === "TextChatService" || event.className === "TextChannel" || event.className === "Player" || (process.env.REMOTE_LOG === "1" && /Button$/.test(event.className))) {
          try {
            const r = new VariantReader(packet, i + 8);
            log(`remotes: event ${key} ${JSON.stringify(event.types.map((type) => readTyped(r, type, nodeOf)))}`);
          } catch (error) { log(`remotes: event ${key} (undecoded: ${error.message})`); }
        }
        continue;
      }
      try {
        const r = new VariantReader(packet, i + 8);
        const values = event.types.map((type) => readTyped(r, type, nodeOf));
        stats.received++;
        traced("remotes.event", { remotes: traceId, node: { $i: node.id }, event: `${event.className}.${event.name}`, values }, () => handle(node, event, values));
        i = r.o - 1;
      } catch (error) {
        stats.errors++;
        log(`remotes: could not decode ${key}: ${error.message}`);
      }
    }
  }

  // The game's CumEvent (every shot is sent on to every player, who makes the drops): a bucket of shots, refilled over time. Someone
  // spamming it filled everyone's screen with streaks and dropped the frame rate of the whole server; more shots are dropped.
  const CUM_BURST = 8, CUM_PER_SECOND = 4;
  let cumTokens = CUM_BURST, cumAt = Date.now();
  const playerRef = () => ({ $i: player.id });
  const GUI_CLICKS = new Set(["MouseButton1Click", "MouseButton2Click", "MouseButton1Down", "MouseButton1Up", "Activated"]);
  function guiClick([target, name, x, y]) {
    const button = target && typeof target === "object" ? model.nodes.get(target.$i) : null;
    if (!button || button.destroyed || !GUI_CLICKS.has(name) || (button.className !== "TextButton" && button.className !== "ImageButton")) return;
    let p = button.parent;
    while (p && !(p.className === "PlayerGui" && p.parent === player)) p = p.parent;
    if (!p) return;
    const xy = name === "MouseButton1Down" || name === "MouseButton1Up" ? [Number.isFinite(x) ? x : 0, Number.isFinite(y) ? y : 0] : [];
    model.emit(button, name, xy);
  }
  const isCharacterOf = (node) => model.resolve(player.props.get("Character")) === node;
  // Whether this player's character is within `node`'s MaxActivationDistance (`fallback` when unset), with room for lag, of what `node` is
  // in (a part, an attachment's part, a model's primary part). Nothing with a position: allowed (native/scripts/src/remotes.rs within_reach).
  const withinReach = (node, fallback) => {
    if (!node.parent || node.parent === node) return true;
    const character = model.resolve(player.props.get("Character"));
    const rootFrame = character?.children.find((c) => c.name === "HumanoidRootPart")?.props.get("CFrame");
    if (!Array.isArray(rootFrame)) return false;
    let frame = null;
    let at = node.parent;
    for (let k = 0; k < 4 && at && !frame; k++, at = at.parent) {
      const own = at.props?.get?.("CFrame");
      if (Array.isArray(own)) frame = own;
      else if (at.className === "Model") {
        const primary = model.resolve(at.props?.get?.("PrimaryPart"));
        const pf = primary?.props?.get?.("CFrame");
        if (Array.isArray(pf)) frame = pf;
      }
    }
    if (!frame) return true;
    const set = Number(node.props?.get?.("MaxActivationDistance"));
    const range = Math.min(Math.max(Number.isFinite(set) ? set : fallback, 0), 1000);
    return Math.hypot(frame[0] - rootFrame[0], frame[1] - rootFrame[1], frame[2] - rootFrame[2]) <= range * 1.5 + 15;
  };
  function handle(node, event, values) {
    // REMOTE_LOG=1: every client remote call, by instance name (diagnostics).
    if (process.env.REMOTE_LOG === "1" && /^Remote|^Unreliable/.test(event.className)) log(`remotes: ${event.name} on ${node.parent?.name ?? "?"}.${node.name}`);
    switch (`${event.className}.${event.name}`) {
      case "RemoteEvent.OnRemoteServerEvent":
        if (node.name === "TargetPointRelay" && node.parent?.className === "Tool") {
          // Linked classic gear (place-source.mjs): the aim, for Humanoid.TargetPoint.
          const point = values[0]?.[0]?.$v3;
          const character = model.resolve(player.props.get("Character"));
          const humanoid = character?.children?.find((c) => c.className === "Humanoid");
          if (point && humanoid) humanoid.props.set("TargetPoint", point);
          break;
        }
        // A click on a GUI button (tools/client-scripts/gui-click-relay): the
        // button's own event fires on the server, for server Scripts that
        // listen to it, as on Roblox; only buttons in this player's PlayerGui.
        if (node.name === "GuiClick" && node.parent?.name === "GuiClickRelay" && node.parent.parent?.className === "StarterPlayerScripts") {
          guiClick(values[0] ?? []);
          break;
        }
        if (node.name === "CumEvent") {
          const now = Date.now();
          cumTokens = Math.min(CUM_BURST, cumTokens + (now - cumAt) / 1000 * CUM_PER_SECOND);
          cumAt = now;
          if (cumTokens < 1) break;
          cumTokens -= 1;
        }
        runtime.fireEvent(node, "OnServerEvent", [playerRef(), ...values[0]]);
        break;
      case "UnreliableRemoteEvent.OnRemoteServerEvent":
        runtime.fireEvent(node, "OnServerEvent", [playerRef(), ...values[0]]);
        break;
      case "RemoteFunction.RemoteOnInvokeServer": {
        const [callId, , args] = values;
        stats.invokes++;
        runtime.invokeCallback(node, "OnServerInvoke", [playerRef(), ...args]).then(
          (results) => sendEvent(node, "RemoteOnInvokeSuccess", [callId, results]),
          (error) => sendEvent(node, "RemoteOnInvokeError", [callId, String(error?.message ?? error)]));
        break;
      }
      case "RemoteFunction.RemoteOnInvokeSuccess":
        pending.get(values[0])?.resolve(values[1]);
        pending.delete(values[0]);
        break;
      case "RemoteFunction.RemoteOnInvokeError":
        pending.get(values[0])?.reject(new Error(values[1]));
        pending.delete(values[0]);
        break;
      // Only a tool this player holds (in its character): a changed client could name anyone's tool.
      case "Tool.Activated":
      case "Tool.Deactivated":
        if (node.className === "Tool" && isCharacterOf(node.parent)) model.emit(node, event.name, []);
        break;
      // What the mouse does on a part with a ClickDetector, as the web client reports it: MouseActionReplicated(player, action), 0 a click, 1 the
      // mouse came onto the part, 2 it went off it (3 a right click). The detector's own event fires with this player (tic-tac-toe, the chess
      // table's start button and pieces); the player is the session's, never the client's word.
      case "ClickDetector.MouseActionReplicated": {
        // Only from within the detector's MaxActivationDistance (32 unless set), as Roblox's server checks.
        if (node.className !== "ClickDetector" || !withinReach(node, 32)) break;
        const name = ["MouseClick", "MouseHoverEnter", "MouseHoverLeave", "RightMouseClick"][Number(values[1])];
        if (name) runtime.fireEvent(node, name, [playerRef()]);
        break;
      }
      // A ProximityPrompt the player used (native/scripts/src/remotes.rs does the same, with a distance check): the prompt's event with this
      // player, and ProximityPromptService's with the prompt and the player. A prompt switched off is ignored.
      case "ProximityPrompt.TriggeredActionReplicated":
      case "ProximityPrompt.TriggerEndedActionReplicated":
      case "ProximityPrompt.ButtonHoldBeganActionReplicated":
      case "ProximityPrompt.ButtonHoldEndedActionReplicated": {
        if (node.props?.get?.("Enabled") === false || node.className !== "ProximityPrompt" || !withinReach(node, 10)) break;
        const [own, service] = {
          TriggeredActionReplicated: ["Triggered", "PromptTriggered"], TriggerEndedActionReplicated: ["TriggerEnded", "PromptTriggerEnded"],
          ButtonHoldBeganActionReplicated: ["PromptButtonHoldBegan", "PromptButtonHoldBegan"], ButtonHoldEndedActionReplicated: ["PromptButtonHoldEnded", "PromptButtonHoldEnded"]
        }[event.name];
        runtime.fireEvent(node, own, [playerRef()]);
        const pps = [...(model.root?.children ?? [])].find((c) => c.className === "ProximityPromptService");
        if (pps) runtime.fireEvent(pps, service, [{ $i: node.id }, playerRef()]);
        break;
      }
      case "TextChatService.ClientToServerMessageReplicateSignalV2":
      case "TextChatService.ClientToServerMessageReplicateSignalV3":
      case "TextChatService.ClientToServerMessageReplicateSignalV4":
        // Arguments (stock capture v8): text, "", messageId, TextSource, TextChannel, ...
        runtime.chatMessage?.({ player, chatService: node, text: values[0], messageId: values[2], source: values[3], channel: values[4] });
        break;
    }
  }

  // ---- server -> client ------------------------------------------------------
  function eventItem(node, eventName, values) {
    const event = byName.get(`${node.className}.${eventName}`);
    const id = idOf(node.id);
    if (!event || id === undefined) return null;
    const head = Buffer.alloc(8);
    head[0] = 0x19; head[1] = 1;
    head.writeUInt32LE(id, 2);
    head.writeUInt16LE(event.global, 6);
    return Buffer.concat([head, ...event.types.map((type, i) => encodeTyped(type, values[i], idOf))]);
  }
  function sendEvent(node, eventName, values) {
    const item = eventItem(node, eventName, values);
    if (!item) { stats.errors++; return false; }
    send(Buffer.concat([Buffer.of(0xf1), item, Buffer.of(0)]));
    stats.sent++;
    return true;
  }

  // InvokeClient: call ids this session is waiting on.
  let nextCall = 1;
  const pending = new Map();
  const client = {
    player,
    fire(node, values) { return sendEvent(node, "OnClientEvent", [values]); },
    sendEvent,
    invoke(node, values) {
      const callId = nextCall++;
      return new Promise((resolve, reject) => {
        pending.set(callId, { resolve, reject });
        if (!sendEvent(node, "RemoteOnInvokeClient", [callId, values])) {
          pending.delete(callId);
          reject(new Error("InvokeClient could not be sent"));
        }
      });
    }
  };
  runtime.clients.add(client);
  return {
    stats,
    packet(packet) { if (packet[0] === 0xf1) scan(packet, 1); },
    close() {
      traced("remotes.close", { remotes: traceId }, () => {});
      runtime.clients.delete(client);
      for (const { reject } of pending.values()) reject(new Error("Player has left"));
    }
  };
}
