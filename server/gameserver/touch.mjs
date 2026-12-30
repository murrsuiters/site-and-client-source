// Server-side character position and Touched (task 1.11, step 3).
//
// The client owns and simulates its character; its physics datagrams give the
// HumanoidRootPart's world position (physics.mjs). Each update moves the
// server's copy of the character by the same offset (all body parts, rotation
// kept) WITHOUT recording a change, so live replication doesn't echo it back
// to the client that owns it. Then every part with a server Touched
// connection is tested against the character's body parts (oriented boxes,
// separating-axis test), and Touched(hit) / TouchEnded(hit) fire on contact
// changes, with hit = the body part (hit.Parent is the character, which is
// what scripts look for).
//
// The body moves rigidly with the root (position and rotation). Not modelled:
// touches between parts that aren't the character, and limb animation.

const PART_CLASSES = new Set(["Part", "WedgePart", "CornerWedgePart", "TrussPart", "SpawnLocation", "Seat",
  "VehicleSeat", "MeshPart", "UnionOperation", "SkateboardPlatform", "FlagStand"]);
const sizeOf = (node) => node.props.get("size") ?? node.props.get("Size");

export function box(node) {
  const cf = node.props.get("CFrame");
  const size = sizeOf(node);
  if (!Array.isArray(cf) || cf.length < 12 || !Array.isArray(size)) return null;
  const [x, y, z, r00, r01, r02, r10, r11, r12, r20, r21, r22] = cf;
  return {
    center: [x, y, z],
    // Columns of the rotation matrix are the box's local axes in world space.
    axes: [[r00, r10, r20], [r01, r11, r21], [r02, r12, r22]],
    half: size.map((v) => v / 2)
  };
}

/** Whether node is in the game tree (not removed, not destroyed). */
function inGame(node, model) {
  for (let n = node; n; n = n.parent) if (n === model.root) return !node.destroyed;
  return false;
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// CFrames as [x, y, z, r00, r01, r02, r10, r11, r12, r20, r21, r22].
function multiply(a, b) {
  const R = (m, r, c) => m[3 + r * 3 + c];
  const out = [0, 0, 0];
  for (let r = 0; r < 3; r++) out[r] = a[r] + R(a, r, 0) * b[0] + R(a, r, 1) * b[1] + R(a, r, 2) * b[2];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    out.push(R(a, r, 0) * R(b, 0, c) + R(a, r, 1) * R(b, 1, c) + R(a, r, 2) * R(b, 2, c));
  }
  return out;
}
function inverse(m) {
  const t = [m[3], m[6], m[9], m[4], m[7], m[10], m[5], m[8], m[11]]; // transpose
  const p = [0, 1, 2].map((r) => -(t[r * 3] * m[0] + t[r * 3 + 1] * m[1] + t[r * 3 + 2] * m[2]));
  return [...p, ...t];
}
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Separating-axis test for two oriented boxes; touching (gap <= eps) counts. */
export function boxesOverlap(a, b, eps = 0.05) {
  const d = [b.center[0] - a.center[0], b.center[1] - a.center[1], b.center[2] - a.center[2]];
  const axes = [...a.axes, ...b.axes];
  for (const u of a.axes) for (const v of b.axes) {
    const c = cross(u, v);
    if (dot(c, c) > 1e-9) axes.push(c);
  }
  for (const axis of axes) {
    const length = Math.sqrt(dot(axis, axis));
    const n = axis.map((v) => v / length);
    const ra = a.half.reduce((sum, h, i) => sum + h * Math.abs(dot(a.axes[i], n)), 0);
    const rb = b.half.reduce((sum, h, i) => sum + h * Math.abs(dot(b.axes[i], n)), 0);
    if (Math.abs(dot(d, n)) > ra + rb + eps) return false;
  }
  return true;
}

// RPC_TRACE: trackers are numbered, so a replay can tell them apart.
let trackers = 0;
const traced = (runtime, fn, args, body) => (runtime.external ? runtime.external(fn, args, body) : body());

/**
 * The rest offsets of a character's parts from its root, from the rig's
 * joints (Motor6D, Weld): Part1 = Part0 * C0 * C1^-1, animation left out.
 * Map(part -> offset), the root included.
 */
export function rigOffsets(model, characterNode, rootNode) {
  const parts = new Set(characterNode.children.filter((c) => PART_CLASSES.has(c.className)));
  const joints = [];
  const walk = (n) => {
    for (const c of n.children) {
      if (c.className === "Motor6D" || c.className === "Weld") {
        const a = model.resolve(c.props.get("Part0") ?? c.props.get("Part0Internal")), b = model.resolve(c.props.get("Part1") ?? c.props.get("Part1Internal"));
        const c0 = c.props.get("C0"), c1 = c.props.get("C1");
        if (parts.has(a) && parts.has(b) && a !== b) joints.push([a, b, Array.isArray(c0) ? c0 : IDENTITY, Array.isArray(c1) ? c1 : IDENTITY]);
      }
      if (c.children.length) walk(c);
    }
  };
  walk(characterNode);
  const known = new Map([[rootNode, IDENTITY]]);
  for (let grew = true; grew;) {
    grew = false;
    for (const [a, b, c0, c1] of joints) {
      if (known.has(a) && !known.has(b)) { known.set(b, multiply(multiply(known.get(a), c0), inverse(c1))); grew = true; }
      else if (known.has(b) && !known.has(a)) { known.set(a, multiply(multiply(known.get(b), c1), inverse(c0))); grew = true; }
    }
  }
  return known;
}
const IDENTITY = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];

export function createCharacterTracker({ runtime, characterNode, rootNode, log = () => {} }) {
  const model = runtime.model;
  const traceId = ++trackers;
  traced(runtime, "track.new", { tracker: traceId, character: { $i: characterNode.id }, root: { $i: rootNode.id } }, () => {});
  const touching = new Set(); // "partId:bodyId"
  const stats = { updates: 0, touches: 0, touchEnds: 0 };

  const bodyParts = () => characterNode.children.filter((child) => PART_CLASSES.has(child.className));
  // Each limb's offset from the root, taken once: limbs follow the root
  // rigidly even when a server script moves the root alone (a teleport sets
  // HumanoidRootPart.CFrame; moving limbs by the root's change since the last
  // update would leave them behind for good).
  // The rig's joints give them first: the server's copy of the character can
  // have its root and limbs apart when tracking starts (GOATED(ECH)'s intro
  // moves the root alone), and offsets taken from that put the limbs
  // ~1,600 studs from the player, so nothing was ever touched.
  const offsets = rigOffsets(model, characterNode, rootNode);
  const offsetOf = (part) => {
    if (!offsets.has(part)) {
      const rootFrame = rootNode.props.get("CFrame"), cf = part.props.get("CFrame");
      offsets.set(part, Array.isArray(rootFrame) && Array.isArray(cf) ? multiply(inverse(rootFrame), cf) : null);
    }
    return offsets.get(part);
  };
  bodyParts().forEach(offsetOf);
  // Seats in Workspace (N10): touching one sits the character, with or
  // without a Touched connection. The list is refreshed every 2 s.
  let seats = [], seatsAt = 0;
  const seatList = () => {
    if (process.env.SEATS === "0") return seats;
    if (Date.now() - seatsAt > 2000) {
      seatsAt = Date.now();
      seats = [];
      const walk = (n) => { for (const c of n.children) { if (c.className === "Seat" || c.className === "VehicleSeat") seats.push(c); if (c.children.length) walk(c); } };
      const workspace = model.service("Workspace");
      if (workspace) walk(workspace);
    }
    return seats;
  };
  const humanoid = () => characterNode.children.find((c) => c.className === "Humanoid") ?? null;
  const touchTargets = () => {
    const targets = new Set();
    for (const { node, event } of runtime.connections.values()) {
      if (/^touched$/i.test(event) && PART_CLASSES.has(node.className) && node.parent) targets.add(node);
    }
    for (const seat of seatList()) if (seat.parent) targets.add(seat);
    return targets;
  };

  /**
   * position: the root part's decoded world position [x, y, z]; rotation: its
   * world rotation (9 numbers) or null when the packet left it out (unchanged).
   */
  function update(position, rotation = null, velocity = null, angularVelocity = null) {
    traced(runtime, "track.update", { tracker: traceId, position, rotation, velocity, angularVelocity }, () => updateNow(position, rotation, velocity, angularVelocity));
  }
  function updateNow(position, rotation, velocity, angularVelocity) {
    // Velocities as the client simulated them, for server scripts that read
    // them (not recorded as changes, so not echoed back).
    if (velocity) rootNode.props.set("Velocity", velocity);
    if (angularVelocity) rootNode.props.set("RotVelocity", angularVelocity);
    const rootFrame = rootNode.props.get("CFrame");
    if (!Array.isArray(rootFrame)) return;
    // A body that left the game (respawned, removed) touches nothing.
    if (!inGame(characterNode, model)) return;
    // Seated: the client left the seat when its root is away from where the
    // seat holds it (it jumped: the client drops the weld itself).
    const seated = humanoid();
    if (seated?.seatPart && Date.now() - (seated.satAt ?? 0) > 1500) {
      const seatFrame = seated.seatPart.props.get("CFrame");
      const size = sizeOf(seated.seatPart) ?? [2, 1, 2];
      if (!Array.isArray(seatFrame) || !seated.seatPart.parent ||
          Math.hypot(position[0] - seatFrame[0], position[1] - (seatFrame[1] + size[1] / 2 + 1.5), position[2] - seatFrame[2]) > 3) runtime.unsit?.(seated);
    }
    const newRoot = [...position, ...(rotation ?? rootFrame.slice(3, 12))];
    stats.updates++;
    // Move the whole body rigidly with the root, without recording changes
    // (no echo to the client): part = newRoot * (oldRoot^-1 * part).
    for (const part of bodyParts()) {
      if (part === rootNode) continue;
      const offset = offsetOf(part);
      if (offset) part.props.set("CFrame", multiply(newRoot, offset));
    }
    rootNode.props.set("CFrame", newRoot);
    // Touch detection.
    const body = bodyParts().filter((part) => part !== rootNode).map((part) => [part, box(part)]).filter(([, b]) => b);
    const now = new Set();
    for (const target of touchTargets()) {
      if (target === rootNode || bodyParts().includes(target) || !inGame(target, model)) continue;
      const isSeat = target.className === "Seat" || target.className === "VehicleSeat";
      // A seat a script just placed isn't touched yet (NEW_SEAT_MS in
      // server-runtime.mjs): on Roblox the client detects the touch once the
      // seat has reached it.
      if (isSeat && runtime.seatReadyAt?.(target) != null) continue;
      const targetBox = box(target);
      if (!targetBox) continue;
      // Cheap reject: centers far apart.
      const r = Math.hypot(...targetBox.half) + 4;
      const c = targetBox.center;
      if (Math.hypot(c[0] - position[0], c[1] - position[1], c[2] - position[2]) > r) continue;
      for (const [part, partBox] of body) {
        if (!boxesOverlap(partBox, targetBox)) continue;
        const key = `${target.id}:${part.id}`;
        now.add(key);
        if (!touching.has(key)) {
          touching.add(key);
          stats.touches++;
          log(`touch: ${model.fullName(part)} touched ${model.fullName(target)}`);
          model.emit(target, "Touched", [part]);
          if (isSeat) { const h = humanoid(); if (h) runtime.sit?.(target, h); }
        }
        break; // one body part per target per update is enough
      }
    }
    for (const key of [...touching]) {
      if (now.has(key)) continue;
      touching.delete(key);
      const [targetId, partId] = key.split(":").map(Number);
      const target = model.nodes.get(targetId), part = model.nodes.get(partId);
      stats.touchEnds++;
      if (target && part) model.emit(target, "TouchEnded", [part]);
    }
  }
  return { update, stats };
}

/**
 * Touches between loose parts and parts with server Touched connections
 * (physics item 9). Loose parts are moved on the server from the client's
 * physics records (rna-game.mjs); call check(node) after moving one.
 */
export function createPartTouchTracker({ runtime, log = () => {} }) {
  const model = runtime.model;
  const traceId = ++trackers;
  traced(runtime, "parts.new", { tracker: traceId }, () => {});
  const touching = new Set(); // "targetId:partId"
  const stats = { checks: 0, touches: 0, touchEnds: 0 };
  function targets() {
    const out = new Set();
    for (const { node, event } of runtime.connections.values()) {
      if (/^touched$/i.test(event) && PART_CLASSES.has(node.className) && node.parent) out.add(node);
    }
    return out;
  }
  const hasTouched = (node) => {
    for (const { node: n, event } of runtime.connections.values()) if (n === node && /^touched$/i.test(event)) return true;
    return false;
  };
  // A moving part with its own Touched handler (a projectile): what it hits.
  const hitting = new Set(); // "partId:otherId"
  function checkOwn(part, partBox) {
    const reach = Math.hypot(...partBox.half);
    const workspace = model.service("Workspace");
    const now = new Set();
    const walk = (node) => {
      for (const other of node.children) {
        if (other !== part && PART_CLASSES.has(other.className)) {
          const cf = other.props.get("CFrame");
          const size = sizeOf(other);
          if (Array.isArray(cf) && Array.isArray(size) &&
              Math.hypot(cf[0] - partBox.center[0], cf[1] - partBox.center[1], cf[2] - partBox.center[2]) <= reach + Math.hypot(...size) / 2 + 0.1) {
            const otherBox = box(other);
            if (otherBox && boxesOverlap(partBox, otherBox)) {
              const key = `${part.id}:${other.id}`;
              now.add(key);
              if (!hitting.has(key)) { hitting.add(key); stats.touches++; model.emit(part, "Touched", [other]); }
            }
          }
        }
        if (other.children.length) walk(other);
      }
    };
    if (workspace) walk(workspace);
    for (const key of [...hitting]) if (key.startsWith(`${part.id}:`) && !now.has(key)) hitting.delete(key);
  }
  function check(part) {
    traced(runtime, "parts.check", { tracker: traceId, node: { $i: part.id } }, () => checkNow(part));
  }
  function checkNow(part) {
    const partBox = box(part);
    if (!partBox || !inGame(part, model)) return;
    stats.checks++;
    if (hasTouched(part)) checkOwn(part, partBox);
    const reach = Math.hypot(...partBox.half);
    for (const target of targets()) {
      if (target === part || !inGame(target, model)) continue;
      const key = `${target.id}:${part.id}`;
      const targetBox = box(target);
      if (!targetBox) continue;
      const near = Math.hypot(...targetBox.center.map((v, i) => v - partBox.center[i])) <= reach + Math.hypot(...targetBox.half) + 0.1;
      const hit = near && boxesOverlap(partBox, targetBox);
      if (hit && !touching.has(key)) {
        touching.add(key);
        stats.touches++;
        log(`touch: ${model.fullName(part)} touched ${model.fullName(target)}`);
        model.emit(target, "Touched", [part]);
      } else if (!hit && touching.has(key)) {
        touching.delete(key);
        stats.touchEnds++;
        model.emit(target, "TouchEnded", [part]);
      }
    }
  }
  return { check, stats };
}
