import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { createJoinDump, schemaIndex } from "./dump.mjs";
import { readDescriptors, CLIENT_PEER as CLIENT_PEER_ID } from "./world-replication.mjs";
import { createCharacterTracker, createPartTouchTracker } from "./touch.mjs";
import { parsePhysicsDatagram, parsePhysicsRecords, toWorld, rotationToWorld } from "./physics.mjs";
import { createPhysicsSender } from "./physics-sender.mjs";
import { createMovementRelay } from "./movement-relay.mjs";
import { attachLiveReplication } from "./live-replication.mjs";
import { RNA_CONTROL } from "./rna-control.mjs";
import { dumpClientTraffic } from "./traffic-dump.mjs";
import { attachLocalMotion } from "./local-motion.mjs";
import { attachRemotes } from "./remotes.mjs";
import { gridOf } from "./terrain-api.mjs";
import { buildData, buildJoinData, packetName } from "./protocol.mjs";

// Version 1 reliable stream for the game join channel in the mirrored client.
const GAME_CHANNEL = Buffer.from([6, 1, 4, 0, 0, 0, 1]);
const RECORD_PREFIX = 0x80000000;
const RECORD_LIMIT = 8 * 1024 * 1024;
const CONTROL_STREAM = 3;
const REPLY_STREAM = 7;
const CONTROL_CHANNEL = Buffer.from([6, 1, 4, 0x63, 0x74, 0x72, 0x6c]);

const u32 = (value) => { const b = Buffer.alloc(4); b.writeUInt32LE(value); return b; };

let schemaCache = null;
function joinDumpSchema() {
  schemaCache ??= schemaIndex(readDescriptors(readFileSync(new URL("./schema/version-1ef59424f70d4932.bin", import.meta.url))));
  return schemaCache;
}

function encodeRecord(packet) {
  const record = Buffer.alloc(4 + packet.length);
  record.writeUInt32BE(RECORD_PREFIX + packet.length);
  packet.copy(record, 4);
  return record;
}

export function attachRnaGame(session, { acceptTicket, preparePlace } = {}) {
  const streams = new Map();
  const state = {
    protocolSyncReceived: false,
    placeVerificationReceived: false,
    ticketAccepted: false,
    placeId: null,
    worldSource: null,
    initialDataPacketsSent: 0,
    worldInstancesSent: 0,
    replicationCompletionSent: false
  };
  session.game = state;
  let gameStream;
  // Join dump (D1): every record sent on the reply stream, decoded
  // independently of the encoder, to logs/joins/join-<session>.jsonl.
  const dump = createJoinDump(session.id, joinDumpSchema());
  state.joinDump = dump.file ? fileURLToPath(dump.file) : null;
  const sendData = session.sendData.bind(session);
  session.sendData = (id, payload) => {
    if (id === REPLY_STREAM && payload.length >= 4 && payload.readUInt32BE(0) - RECORD_PREFIX === payload.length - 4) {
      dump.packet(payload.subarray(4));
    }
    return sendData(id, payload);
  };

  let remotes = null;
  function onPacket(packet) {
    const id = packet[0];
    dumpClientTraffic(1, packet);
    try { remotes?.packet(packet); } catch (error) { session.log(`rna: session ${session.id} remotes: ${error.message}`); }
    session.log(`rna: session ${session.id} game ${packetName(id)} (${packet.length}B)` +
      (process.env.LOG_CLIENT_PACKETS ? ` ${packet.subarray(0, 96).toString("hex")}` : ""));
    if (id === 0x90) state.protocolSyncReceived = true;
    if (id === 0x92) state.placeVerificationReceived = true;
    if (id !== 0x8a || state.ticketAccepted || !state.protocolSyncReceived ||
        !state.placeVerificationReceived) return;

    // SUBMIT_TICKET: 8a | UserId (zigzag varint: 1 -> 02, 2 -> 04) | ticket
    // length | ticket | ...
    let at = 1, zigzag = 0, shift = 0, byte;
    do { byte = packet[at++]; zigzag += (byte & 0x7f) * 2 ** shift; shift += 7; } while (byte & 0x80 && at < packet.length);
    const ticketUserId = zigzag % 2 ? -(zigzag + 1) / 2 : zigzag / 2;
    const length = packet[at];
    if (!length || length >= 0x80 || packet.length < at + 1 + length) return;
    const ticket = packet.toString("latin1", at + 1, at + 1 + length);
    const join = acceptTicket?.(ticket, session.ws.req.headers.origin);
    if (!join) {
      session.log(`rna: session ${session.id} rejected join ticket`);
      return;
    }
    state.ticketAccepted = true;
    state.placeId = join.placeId;
    if (join.userId !== undefined && join.userId !== ticketUserId) session.log(`rna: session ${session.id} ticket UserId ${ticketUserId} != join ${join.userId}`);
    session.once("close", () => { try { join.leave?.(); } catch {} });

    // With RNA_CONTROL the control streams are already open (rna-control.mjs).
    if (!RNA_CONTROL) {
      session.sendOpen(CONTROL_STREAM);
      session.sendData(CONTROL_STREAM, CONTROL_CHANNEL);
      session.sendData(CONTROL_STREAM, encodeRecord(Buffer.from([0, 0])));
    }
    session.sendOpen(REPLY_STREAM);
    session.sendData(REPLY_STREAM, GAME_CHANNEL);
    join.session = session; // for kicks (server.mjs /__game/kick)
    void Promise.resolve().then(() => preparePlace?.(join.server ?? join.placeId)).then(async (source) => {
      if (session.closed) return;
      if (!source) {
        const packetData = buildData([{ id: 0x0b, payload: buildJoinData() }]);
        session.sendData(REPLY_STREAM, encodeRecord(Buffer.concat([Buffer.from([0x83]), packetData])));
        state.initialDataPacketsSent++;
        return;
      }
      state.worldSource = { ...source.summary, skippedClasses: source.skippedClasses };
      // 3.3: this session's own Player and character. The first player uses
      // the prebuilt one; while it is taken, others get a fresh one.
      // The identity comes from the join (UserId 1 = "local"). The prebuilt
      // character is the guest "local" in the default avatar: only a join
      // that is exactly that takes it. A site account with UserId 1 (the
      // site's ids start at 1) gets its own, with its name and outfit.
      const userId = join.userId ?? 1;
      const isPrebuiltGuest = userId === 1 && (join.userName ?? "local") === "local" && !join.avatar && !join.verified && [null, undefined, "local"].includes(join.displayName);
      let local;
      if (isPrebuiltGuest && !source.prebuiltTaken) {
        source.prebuiltTaken = true;
        local = { ...source.prebuiltLocal, packet: source.character };
        // Once: when that player leaves, its character is destroyed (scripts see it go), so
        // "local" joining again gets a fresh one (it got the destroyed one: an empty character).
      } else {
        local = await source.spawnLocal({ name: join.userName ?? `Player${userId}`, displayName: join.displayName ?? null, userId, avatar: join.avatar ?? null, verified: Boolean(join.verified), tag: join.tag ?? null });
        session.log(`rna: session ${session.id} player ${local.name} (UserId ${userId}), root ${local.rootId}`);
      }
      if (session.closed) return;
      state.local = local;
      state.player = local.name;
      // Resolved when the client has everything and its loading screen ends.
      let markLoaded;
      local.loaded = new Promise((resolve) => { markLoaded = resolve; });
      session.once("close", () => markLoaded());
      join.join?.(local);
      for (const packet of source.packets) session.sendData(REPLY_STREAM, encodeRecord(packet));
      // Terrain voxels as they are now (cluster packets, J.2); later changes
      // follow through live replication, attached below in this same turn.
      {
        const terrain = source.runtime?.()?.model.service("Workspace")?.children.find((c) => c.className === "Terrain");
        const packets = source.terrainPackets?.(terrain ? gridOf(terrain) : null) ?? [];
        for (const packet of packets) session.sendData(REPLY_STREAM, encodeRecord(packet));
        if (packets.length) session.log(`rna: session ${session.id} sent terrain in ${packets.length} cluster packets`);
      }
      // LATE_CHARACTER=<ms>: send the character after the completion tags,
      // like a stock server spawning it after the join (experiment, task 1.11).
      const lateCharacter = Number(process.env.LATE_CHARACTER || 0);
      if (!lateCharacter) session.sendData(REPLY_STREAM, encodeRecord(local.packet));
      // The completion tags end the client's loading screen. They go out once
      // what the server's scripts made before this join (live replication's
      // catch-up, below) has been streamed, as Roblox's own join does: the
      // client starts with ReplicatedStorage complete (N1).
      let completed = false;
      const complete = () => {
        if (completed || session.closed) return;
        completed = true;
        session.sendData(REPLY_STREAM, encodeRecord(source.completion));
        markLoaded();
        // Service properties (Lighting, TextChatService.ChatVersion, ...).
        if (process.env.SERVICE_PROPS !== "0") {
          const items = source.serviceItems?.() ?? [];
          for (let i = 0; i < items.length; i += 64) session.sendData(REPLY_STREAM, encodeRecord(source.liveItems(items.slice(i, i + 64))));
          state.serviceProperties = items.length;
        }
      };
      if (lateCharacter) setTimeout(() => !session.closed && session.sendData(REPLY_STREAM, encodeRecord(local.packet)), lateCharacter);
      // STEP_ITEMS=1: send the 0x88 step item stock servers send about 15
      // times a second (F1 88 <u32le counter> 00, counter += 16). Experiment, task 1.11.
      if (process.env.STEP_ITEMS === "1") {
        let counter = 0x100;
        const step = setInterval(() => {
          if (session.closed) return clearInterval(step);
          const item = Buffer.alloc(7);
          item[0] = 0xf1; item[1] = 0x88; item.writeUInt32LE(counter, 2); item[6] = 0;
          counter += 16;
          session.sendData(REPLY_STREAM, encodeRecord(item));
        }, 66);
      }
      if (process.env.PHYS_SEND_TEST && source.instanceRecord) {
        // Item 8 test: a server-owned part moved only by server physics
        // (physics-sender.mjs). PHYS_SEND_TEST=1.
        const part = { ClassName: "Part", Properties: Object.fromEntries(Object.entries({
          Name: "PhysTest", Anchored: false, CanCollide: false, size: [4, 4, 4],
          CFrame: [0, 40, 30, 1, 0, 0, 0, 1, 0, 0, 0, 1], Color3uint8: [0, 255, 0], NetworkOwnerV3: 1
        }).map(([k, v]) => [k, { value: v }])) };
        // Start once the client simulates (its first decoded physics), not
        // at a fixed time: a slow headless client may still be loading.
        const begin = Date.now();
        const ready = (go) => {
          if (session.closed) return;
          if (state.physics || Date.now() - begin > 30000) setTimeout(go, 1000);
          else setTimeout(() => ready(go), 250);
        };
        setTimeout(() => ready(() => {
          if (session.closed) return;
          session.sendData(REPLY_STREAM, encodeRecord(source.instanceBatch([source.instanceRecord(part, source.roots.Workspace)])));
          // RPC_TRACE: a wire id given outside live replication (a replay allocates one too).
          source.runtime?.()?.trace?.({ t: "live", ev: "alloc", what: "PHYS_SEND_TEST" });
          const id = source.idOf(part);
          const sender = createPhysicsSender(session, { classIdOf: source.classIdOf });
          let n = 0;
          const timer = setInterval(() => {
            if (session.closed) return clearInterval(timer);
            const t = n++ * 0.1;
            sender.send([{ id, className: "Part", position: [10 * Math.cos(t), 40, 30 + 10 * Math.sin(t)] }]);
          }, 100);
          session.log(`phys send test: part ${id}`);
        }), 4000);
      }
      if (process.env.LATE_TEST === "1" && source.instanceRecord) {
        // Wire test for task 2.5: create a part after the join, then remove it.
        const part = { ClassName: "Part", Properties: Object.fromEntries(Object.entries({
          Name: "LatePart", Anchored: true, size: [6, 6, 6], CFrame: [35.8, 30, 39.7, 1, 0, 0, 0, 1, 0, 0, 0, 1],
          Color3uint8: [255, 0, 255], Material: 288
        }).map(([k, v]) => [k, { value: v }])) };
        setTimeout(() => !session.closed && session.sendData(REPLY_STREAM, encodeRecord(source.instanceBatch([source.instanceRecord(part, source.roots.Workspace)]))), 4000);
        // LATE_DELETE_ITEM=0xNN sends F1 NN <ref> 00 instead of a nil-parent record.
        const item = process.env.LATE_DELETE_ITEM;
        setTimeout(() => {
          if (session.closed) return;
          const id = source.idOf(part);
          if (process.env.LATE_REMOVE_TO === "holder") {
            const holder = { ClassName: "Folder", Properties: { Name: { value: "__Removed" } } };
            session.sendData(REPLY_STREAM, encodeRecord(source.instanceBatch([source.instanceRecord(holder, null), source.instanceRecord(part, holder)])));
            session.log(`late test: moved id ${source.idOf(part)} into a nil-parented holder`);
            return;
          }
          const extra = Buffer.from(process.env.LATE_DELETE_EXTRA_HEX || "", "hex");
          const packet = item ? Buffer.concat([Buffer.of(0xf1, Number(item)), Buffer.of(1), u32(id), extra, Buffer.of(0)])
            : source.instanceBatch([source.instanceRecord(part, process.env.LATE_REMOVE_TO ? source.roots[process.env.LATE_REMOVE_TO] : null)]);
          session.log(`late test: removing id ${id} with ${item ?? "nil parent"}`);
          session.sendData(REPLY_STREAM, encodeRecord(packet));
        }, 9000);
      }
      // Item-type probe: PROBE_ITEM=0xNN sends one 0xF1 item with
      // that id followed by PROBE_BYTES zero bytes, 3 s after the join, so the
      // client's error names the reader that handles the id.
      // PROBE_HEX sends an exact payload instead (after the leading 0xF1).
      if (process.env.PROBE_ITEM || process.env.PROBE_HEX) {
        let probe = Buffer.alloc(2 + Number(process.env.PROBE_BYTES ?? 24));
        probe[0] = 0xf1;
        probe[1] = Number(process.env.PROBE_ITEM ?? 0);
        if (process.env.PROBE_HEX) probe = Buffer.concat([Buffer.of(0xf1), Buffer.from(process.env.PROBE_HEX, "hex")]);
        setTimeout(() => !session.closed && session.sendData(REPLY_STREAM, encodeRecord(probe)), Number(process.env.PROBE_DELAY ?? 3000));
      }
      // Client physics (task 1.11): decode the character's position from its
      // physics datagrams (physics.mjs) and keep the latest in world space.
      let tracker = null;
      let trackedCharacter = null;
      let lastRelay = 0;
      let lastJoints = 0;
      let jointsOf = null;
      // This session in the place's list, for the physics relay (3.3).
      const relay = { session, sender: createPhysicsSender(session, { classIdOf: source.classIdOf }) };
      (source.sessions ??= new Set()).add(relay);
      // Characters' movement goes to the other players through the place's
      // relay (movement-relay.mjs): on a tick, near players more often.
      source.movement ??= createMovementRelay({
        propertyUpdate: (instance, prop, value) => source.propertyUpdate(instance, prop, value),
        sendItems: (to, items) => to.sendData(REPLY_STREAM, encodeRecord(source.liveItems(items)))
      });
      const mover = source.movement.add(session, relay.sender);
      // Loose parts (3.4): one session owns them all (the place's records
      // say "client-owned", peer 5, which every client is); every other
      // session is told the server owns them and gets the owner's physics
      // for them, relayed below. When the owner leaves, the next session
      // takes over. LOOSE_SHARED=0 keeps the old behaviour (each client
      // simulates its own copy).
      const looseShared = process.env.LOOSE_SHARED !== "0";
      const setLooseOwnership = (peer, mine) => {
        const items = [];
        for (const instance of source.looseParts ?? []) {
          if (source.idOf(instance) === undefined) continue;
          let item = null;
          try { item = source.propertyUpdate(instance, "NetworkOwnerV3", mine ? CLIENT_PEER_ID : 1); } catch {}
          if (item) items.push(item);
        }
        for (let i = 0; i < items.length; i += 256) peer.session.sendData(REPLY_STREAM, encodeRecord(source.liveItems(items.slice(i, i + 256))));
        peer.session.log(`rna: session ${peer.session.id} loose parts: ${mine ? "owner" : "server-owned"} (${items.length})`);
      };
      if (looseShared) {
        if (!source.looseOwner || source.looseOwner.session.closed) source.looseOwner = relay;
        else setLooseOwnership(relay, false);
      }
      session.once("close", () => {
        source.sessions.delete(relay);
        if (looseShared && source.looseOwner === relay) {
          source.looseOwner = [...source.sessions].find((peer) => !peer.session.closed) ?? null;
          if (source.looseOwner) setLooseOwnership(source.looseOwner, true);
        }
      });
      let partTouches = null;
      // The player's current character and its root's client id (it changes
      // on respawn, 2.8); falls back to the character sent at join.
      const currentCharacter = () => {
        const model = source.runtime?.()?.model;
        const player = model?.bySource.get(local.player);
        const character = player && model.resolve(player.props.get("Character"));
        if (!character || character.id === undefined) return null;
        const root = character.children.find((c) => c.name === "HumanoidRootPart");
        const instance = root && (root.source ?? source.live?.standIns.get(root));
        const rootId = instance ? source.idOf(instance) : undefined;
        return root && rootId !== undefined ? { character, root, rootId } : null;
      };
      // Unreliable remote events: 0xF1 packets in datagrams on any lane
      // (lane | seq varint | 00 | packet).
      session.on("datagram", (payload) => {
        if (!remotes || payload.length < 4) return;
        const at = 1 + (payload[1] & 0xc0 ? 2 : 1);
        if (payload[at] === 0 && payload[at + 1] === 0xf1) { try { remotes.packet(payload.subarray(at + 1)); } catch {} }
      });
      session.on("physicsDatagram", (datagram) => {
        if (datagram[3] === 0xf1) return; // remote events (handled above)
        const counts = (source.physicsCounts ??= { datagrams: 0, decoded: 0, unresolved: 0 });
        counts.datagrams++;
        let parsed = null;
        try {
          parsed = parsePhysicsDatagram(datagram, currentCharacter()?.rootId ?? local.rootId ?? null);
        } catch (error) {
          // A malformed packet must never take the server down.
          counts.errors = (counts.errors ?? 0) + 1;
          return;
        }
        // DEBUG_PHYSICS=1: each record's id, flags, section, joint count and height.
        if (process.env.DEBUG_PHYSICS === "1") {
          try {
            const records = parsePhysicsRecords(datagram);
            session.log(`rna: session ${session.id} physics ${datagram.length}B root ${currentCharacter()?.rootId ?? local.rootId}: ` +
              records.map((r) => `${r.id} f${r.flags.toString(16)} s${r.section.toString(16)} j${r.joints.length} y${r.position[1].toFixed(1)}${r.relativeTo ? ` rel${r.relativeTo}` : ""}`).join(" | "));
          } catch {}
        }
        // Loose parts the client simulates (e.g. pieces of a regenerated
        // building): keep the server's copies where the client has them, so
        // positions relative to them (a character standing on one) resolve
        // correctly. Not recorded as changes (no echo to the owner).
        try {
          const model = source.runtime?.()?.model;
          if (model) {
            for (const record of parsePhysicsRecords(datagram)) {
              if (record.id === (currentCharacter()?.rootId ?? local.rootId) || record.joints.length) continue;
              const instance = source.instanceOf?.(record.id);
              // Place parts, or parts scripts created (projectiles).
              const node = instance && (model.bySource.get(instance) ?? source.live?.nodeOf.get(instance));
              const frame = node?.props.get("CFrame");
              if (!Array.isArray(frame) || node.props.get("Anchored")) continue;
              // Never a part of a character (a player's, a bot's): another client can send records for a character that touches or is
              // welded to its own (a sync seat, a carry, a collar), at the place where IT sees it; applied, that froze the player for everyone.
              let inCharacter = false;
              for (let p = node.parent; p && !inCharacter; p = p.parent) inCharacter = p.children.some((c) => c.className === "Humanoid");
              if (inCharacter) continue;
              let base = null;
              if (record.relativeTo) {
                const refNode = model.bySource.get(source.instanceOf?.(record.relativeTo));
                base = refNode?.props.get("CFrame") ?? null;
                if (!base) continue;
              }
              // Only the owner's simulation counts (others may still send
              // stale records right after a handover).
              if (looseShared && source.looseOwner && source.looseOwner !== relay) continue;
              const position = toWorld(record.position, base);
              const rotation = record.rotation ? rotationToWorld(record.rotation, base) : frame.slice(3, 12);
              const runtime = source.runtime();
              // (wire: the client's id for it; node, last: where it is. For a replay.)
              runtime.external("silent", { node: { $i: node.id }, wire: record.id, key: "CFrame", value: [...position, ...rotation] }, () => node.props.set("CFrame", [...position, ...rotation]), node);
              // ...and the other players see it move: server physics to them.
              if (looseShared) {
                for (const peer of source.sessions ?? []) {
                  if (peer === relay || peer.session.closed) continue;
                  peer.sender.send([{ id: record.id, className: node.className, position, rotation,
                    velocity: record.velocity, angularVelocity: record.angularVelocity }]);
                }
                counts.looseRelayed = (counts.looseRelayed ?? 0) + 1;
                if (counts.looseRelayed <= 3 || counts.looseRelayed % 500 === 0) session.log(`rna: session ${session.id} loose relay #${counts.looseRelayed} ${node.name} id ${record.id} y ${position[1].toFixed(1)} to ${(source.sessions?.size ?? 1) - 1} peers`);
              }
              counts.parts = (counts.parts ?? 0) + 1;
              partTouches ??= createPartTouchTracker({ runtime: source.runtime(), log: (line) => session.log(`rna: session ${session.id} ${line}`) });
              partTouches.check(node);
            }
          }
        } catch { counts.errors = (counts.errors ?? 0) + 1; }
        if (!parsed?.position) return;
        counts.decoded++;
        // The owner's humanoid state rides in its root record's flags (low 5
        // bits, HumanoidStateType; parts without a humanoid send 0). Dead (15):
        // the client killed its own character (Reset Character, falling out of
        // the world). The server's humanoid dies too, and the player respawns
        // after Players.RespawnTime, as on Roblox.
        if ((parsed.flags & 0x1f) === 15) {
          const current = currentCharacter();
          const humanoid = current?.character.children.find((c) => c.className === "Humanoid");
          if (humanoid && !humanoid.dead && current.rootId === parsed.id) {
            session.log(`rna: session ${session.id} ${current.character.name} died on the client`);
            const runtime = source.runtime?.();
            runtime?.external("set", { node: { $i: humanoid.id }, key: "Health_XML", value: 0 }, () => runtime.model.set(humanoid, "Health_XML", 0));
          }
        } else {
          // Any other state: the server's humanoid follows the client that owns it, as on
          // Roblox (OHIO's ChangeState(GettingUp) after a ragdoll otherwise sticks and its
          // melee and door checks refuse the player). 0 and None (18) carry no state.
          const state = parsed.flags & 0x1f;
          const current = currentCharacter();
          const humanoid = current?.character.children.find((c) => c.className === "Humanoid");
          if (state > 0 && state < 18 && humanoid && !humanoid.dead && current.rootId === parsed.id) {
            source.runtime?.()?.clientHumanoidState?.(humanoid, state);
          }
        }
        let frame = null;
        if (parsed.relativeTo) {
          const instance = source.instanceOf?.(parsed.relativeTo);
          // Place parts, or parts scripts created (a regenerated building).
          const node = instance && (source.runtime?.()?.model?.bySource.get(instance) ?? source.live?.nodeOf.get(instance));
          frame = node?.props.get("CFrame") ?? instance?.Properties?.CFrame?.value ?? null;
          if (!frame) { // relative to something we can't place
            counts.unresolved++;
            if (counts.unresolved <= 3) session.log(`rna: session ${session.id} root position relative to unknown id ${parsed.relativeTo}${instance ? ` (${instance.ClassName} ${instance.Properties?.Name?.value ?? ""})` : ""}`);
            return;
          }
        }
        const world = toWorld(parsed.position, frame);
        const rotation = parsed.rotation ? rotationToWorld(parsed.rotation, frame) : null;
        state.physics = { instance: parsed.id, position: world.map((v) => Math.round(v * 100) / 100), relativeTo: parsed.relativeTo, at: Date.now() };
        source.lastPhysics = state.physics;
        // Step 3: move the server's character and run Touched (touch.mjs).
        const runtime = source.runtime?.();
        const current = currentCharacter();
        if (tracker && current && current.character !== trackedCharacter) tracker = null; // respawned
        if (runtime?.model && !tracker) {
          const characterNode = current?.character ?? runtime.model.bySource.get(local.model);
          const rootNode = current?.root ?? runtime.model.bySource.get(local.root);
          trackedCharacter = characterNode;
          if (!characterNode || !rootNode) counts.noCharacter = (counts.noCharacter ?? 0) + 1;
          if (characterNode && rootNode) {
            tracker = createCharacterTracker({ runtime, characterNode, rootNode,
              log: (line) => session.log(`rna: session ${session.id} ${line}`) });
            state.touch = tracker.stats;
            source.touchStats = tracker.stats;
            session.log(`rna: session ${session.id} touch tracking started`);
          }
        }
        // A script holds the character anchored, and may just have moved it: the client's word for where it is came from before that,
        // and would undo the move (a teleport that left the player where they were).
        if (current?.root?.props.get("Anchored") === true) return;
        tracker?.update(world, rotation, parsed.velocity, parsed.angularVelocity);
        // 3.3: the other players see this character move. Their clients don't
        // own it (live replication sends it server-owned), so the server
        // relays it to each other session, straight (not recorded as a
        // change, so never echoed to this client):
        //  - the root as server physics (A1: position, rotation, velocity,
        //    angular velocity; the receiving client interpolates);
        //  - joint angles as Motor6D.ReplicateCurrentAngle6D (limbs animate).
        // (Clients that seemed to disconnect on A1 were place-teleporting:
        // Crossroads' teleporter, which a test character walked into.)
        const rootNode = current?.root;
        const now = Date.now();
        // MP_RELAY: a1 (default, physics stream: position, rotation,
        // velocity; the receiving client interpolates), cframe (property
        // updates, ~15/s, the fallback), 0 (off).
        // MP_RELAY=direct is the old relay: every packet to every other
        // player as it arrives.
        const relayMode = process.env.MP_RELAY ?? "a1";
        if (rootNode && (relayMode === "a1" || relayMode === "direct")) {
          const frame = rootNode.props.get("CFrame");
          const root = { id: current.rootId, className: "Part", position: frame.slice(0, 3), rotation: frame.slice(3, 12),
            velocity: parsed.velocity, angularVelocity: parsed.angularVelocity };
          if (relayMode === "a1") source.movement.update(mover, root);
          else for (const peer of source.sessions ?? []) { if (peer !== relay && !peer.session.closed) peer.sender.send([root]); }
        }
        // Limbs (3.3): the client's character records carry its joint angles
        // (R6: Right Shoulder, Left Shoulder, Right Hip, Left Hip, Neck,
        // RootJoint, the rig's Motor6Ds in id order). Relayed to the other
        // clients as Motor6D.ReplicateCurrentAngle6D = (0, 0, angle), ~15
        // times a second, only the ones that changed. (ReplicateCurrentAngle
        // alone has no visible effect; MP_JOINT_PROPS overrides the list.)
        if (relayMode !== "0" && current?.character && parsed.joints?.length && (relayMode === "a1" || now - lastJoints >= 66)) {
          lastJoints = now;
          if (jointsOf?.character !== current.character) {
            const motors = [];
            const walk = (n) => { for (const c of n.children) { if (c.className === "Motor6D") motors.push(c); walk(c); } };
            walk(current.character);
            const idOfNode = (n) => source.idOf(n.source ?? source.live?.standIns.get(n)) ?? Infinity;
            motors.sort((a, b) => idOfNode(a) - idOfNode(b));
            jointsOf = { character: current.character, motors, sent: [] };
          }
          // The relay sends each viewer the angles that changed for it.
          if (relayMode === "a1") {
            source.movement.joints(mover, jointsOf.motors.map((motor) => motor.source ?? source.live?.standIns.get(motor)), parsed.joints, current.character);
            return;
          }
          const items = [];
          parsed.joints.forEach((angle, i) => {
            const motor = jointsOf.motors[i];
            if (angle === null || !motor || Math.abs((jointsOf.sent[i] ?? 99) - angle) < 0.01) return;
            const instance = motor.source ?? source.live?.standIns.get(motor);
            let item = null;
            const props = (process.env.MP_JOINT_PROPS ?? "ReplicateCurrentAngle6D").split(",");
            for (const prop of props) {
              const value = prop === "ReplicateCurrentAngle6D" ? [0, 0, angle] : angle;
              try { item = instance && source.propertyUpdate(instance, prop, value); } catch { item = null; }
              if (item) items.push(item);
            }
            jointsOf.sent[i] = angle;
          });
          if (process.env.MP_DEBUG && Math.random() < 0.05) session.log(`rna: session ${session.id} joints ${parsed.joints.map((j) => j === null ? "-" : j.toFixed(2)).join(",")} -> ${items.length} items, motors ${jointsOf.motors.map((m) => m.name).join("/")}`);
          if (items.length) {
            const packet = encodeRecord(source.liveItems(items));
            for (const peer of source.sessions ?? []) if (peer !== relay && !peer.session.closed) peer.session.sendData(REPLY_STREAM, packet);
          }
        }
        if (rootNode?.source && relayMode === "cframe" && now - lastRelay >= 66) {
          lastRelay = now;
          let item = null;
          try { item = source.propertyUpdate(rootNode.source, "CFrame", rootNode.props.get("CFrame")); } catch {}
          if (item) {
            const packet = encodeRecord(source.liveItems([item]));
            for (const peer of source.sessions ?? []) if (peer !== relay && !peer.session.closed) peer.session.sendData(REPLY_STREAM, packet);
          }
        }
      });
      // Live replication (task 2.5): instances the server scripts create, move
      // or remove, and their property changes, about 30 times a second.
      const model = source.runtime?.()?.model;
      if (model && source.instanceRecord && process.env.LIVE_REPLICATION !== "0") {
        const live = attachLiveReplication({
          world: source, model,
          // Other players' characters are sent server-owned (3.3).
          // (Player.Character itself: while a respawned character is first
          // sent, its root has no id yet, so currentCharacter() is null.)
          // This session simulates loose parts (3.4): parts outside any
          // character keep the client-owner peer in its records.
          ownsLoose: () => process.env.LOOSE_SHARED !== "0" && source.looseOwner === relay,
          ownCharacter: () => {
            const player = model.bySource.get(local.player);
            const character = player && model.resolve(player.props.get("Character"));
            return character?.id !== undefined ? character : model.bySource.get(local.model);
          },
          ownPlayer: () => model.bySource.get(local.player) ?? null,
          known: (local.entries ?? []).map(({ instance, parent }) => [source.idOf(instance),
            typeof parent === "string" ? source.roots[parent] : source.idOf(parent)]),
          // The shared strings its join packets carried (no entry twice: Error 260).
          knownHashes: local.hashes ?? [],
          send: (packet) => !session.closed && session.sendData(REPLY_STREAM, encodeRecord(packet)),
          backlog: () => session.backlog?.() ?? 0,
          log: (line) => session.log(`rna: session ${session.id} ${line}`),
          // RPC_TRACE: the packets, for a replay (who: the join's identity, for its character).
          trace: source.runtime?.()?.trace ? (entry) => source.runtime().trace({ t: "live", s: userId, ...entry,
            ...(entry.ev === "attach" ? { identity: { userName: join.userName ?? null, displayName: join.displayName ?? null, userId: join.userId ?? null, avatar: join.avatar ?? null, verified: Boolean(join.verified) } } : {}) }) : null
        });
        state.live = live.stats;
        session.once("close", () => live.close());
        const catchUpStarted = Date.now();
        // The server's scripts start first (on Roblox they run before anyone
        // can join), so what they build at startup (NepGame's morph copy) is
        // part of this join's catch-up, behind the loading screen. The place
        // data has gone out already: the client waits for the completion
        // tags for minutes, but drops a join with no data after about 50 s.
        const scripts = source.runtime?.()?.scriptsStarted;
        const waitScripts = scripts ? Promise.race([scripts, new Promise((resolve) => setTimeout(resolve, Number(process.env.JOIN_WAIT_SCRIPTS_MS || 60000)))]) : Promise.resolve();
        void waitScripts.then(() => live.caughtUp(Number(process.env.JOIN_CATCHUP_MS || 120000))).then(() => {
          if (session.closed) return;
          const seconds = (Date.now() - catchUpStarted) / 1000;
          if (live.stats.created) session.log(`rna: session ${session.id} join catch-up: ${live.stats.created} instances in ${seconds.toFixed(1)} s`);
          if (live.stats.byTop) session.log(`rna: session ${session.id} created under: ${JSON.stringify(live.stats.byTop)}`);
          complete();
        });
        // Remote events and functions (2.7), tool events (2.1): once the
        // server has this session's Player.
        const attach = (tries = 0) => {
          if (session.closed) return;
          const runtime = source.runtime?.();
          const player = runtime?.model.bySource.get(local.player);
          if (!runtime || !player) { if (tries < 100) setTimeout(() => attach(tries + 1), 100); return; }
          remotes = attachRemotes({ world: source, runtime, player,
            send: (packet) => !session.closed && session.sendData(REPLY_STREAM, encodeRecord(packet)),
            // Animator track updates to the other sessions (3.3 animations).
            relay: process.env.ANIMATION_RELAY === "0" ? null : (item) => {
              const packet = encodeRecord(Buffer.concat([Buffer.of(0xf1), item, Buffer.of(0)]));
              for (const peer of source.sessions ?? []) if (peer !== relay && !peer.session.closed) peer.session.sendData(REPLY_STREAM, packet);
            },
            log: (line) => session.log(`rna: session ${session.id} ${line}`) });
          state.remotes = remotes.stats;
          session.once("close", () => remotes.close());
        };
        attach();
      }
      if (!model || !source.instanceRecord || process.env.LIVE_REPLICATION === "0") complete();
      state.initialDataPacketsSent = source.packets.length - 2;
      state.worldInstancesSent = source.instanceCount;
      state.replicationCompletionSent = true;
      attachLocalMotion(session, (x, y, z, stride) => {
        session.sendData(REPLY_STREAM, encodeRecord(source.localPose(x, y, z, stride)));
        state.localPlayerPosition = [x, y, z];
      });
      session.log(`rna: session ${session.id} sent ${source.instanceCount} Workspace descendants in ${state.initialDataPacketsSent} initial packets`);
    }).catch((error) => {
      session.log(`rna: session ${session.id} could not send the local place: ${error.message}`);
    });
  }

  session.on("streamData", (id, chunk) => {
    if (streams.get(id) === null || (gameStream !== undefined && id !== gameStream)) return;
    let pending = streams.get(id) ?? Buffer.alloc(0);
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    if (gameStream === undefined) {
      if (pending.length < GAME_CHANNEL.length) {
        streams.set(id, pending);
        return;
      }
      if (!pending.subarray(0, GAME_CHANNEL.length).equals(GAME_CHANNEL)) {
        streams.set(id, null);
        return;
      }
      gameStream = id;
      streams.clear();
      pending = pending.subarray(GAME_CHANNEL.length);
    }

    while (pending.length >= 4) {
      const size = pending.readUInt32BE(0) - RECORD_PREFIX;
      if (size <= 0 || size > RECORD_LIMIT) {
        session.log(`rna: session ${session.id} unsupported game record header`);
        streams.set(id, null);
        return;
      }
      if (pending.length < 4 + size) break;
      onPacket(pending.subarray(4, 4 + size));
      pending = pending.subarray(4 + size);
    }
    if (pending.length === 0) streams.delete(id);
    else streams.set(id, pending);
  });

  session.on("streamEnd", (id) => streams.delete(id));
  session.on("streamReset", (id) => streams.delete(id));
  session.on("close", () => streams.clear());
}
