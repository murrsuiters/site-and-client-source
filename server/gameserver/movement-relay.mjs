// Players see each other move (3.3). Each client sends its own character's
// physics; the server passes it on to everyone else in the server.
//
// Sending every packet to every other player the moment it arrives costs
// players x players sends and socket writes (measured: one CPU core is full
// at about 55 players, and the upload grows the same way). So, as Roblox's
// own servers do, the relay keeps the latest state of each character and
// sends on a tick:
//   - 20 times a second each player gets one socket write holding the
//     updates due for it;
//   - a character that is near is updated every tick, one further away five
//     times a second, a distant one twice a second (the receiving client
//     interpolates between updates);
//   - a character that hasn't moved is sent once a second;
//   - at most BUDGET characters per player per tick, the nearest and the
//     longest-waiting first (about 36 KB a second per player at most, close
//     to the 38,760 bytes a second Roblox's own setting allows a connection);
//   - limbs (joint angles) go with a character's update, only for near and
//     mid-distance characters, only the angles that changed for that viewer,
//     and at most JOINT_BUDGET of them per player per tick.
// MP_RELAY=direct keeps the old send-on-arrival relay (rna-game.mjs).
const TICK_MS = Number(process.env.RELAY_TICK_MS ?? 50);
const NEAR = Number(process.env.RELAY_NEAR ?? 120);   // studs: every tick
const MID = Number(process.env.RELAY_MID ?? 400);     // studs: every 4th tick; beyond: every 10th
const EVERY = [1, 4, 10];
const KEEPALIVE_TICKS = Math.round(1000 / TICK_MS);
const BUDGET = Number(process.env.RELAY_BUDGET ?? 24);
const JOINT_BUDGET = Number(process.env.RELAY_JOINT_BUDGET ?? 36);
const JOINT_EPSILON = 0.01;

/**
 * One per server (place instance).
 *   propertyUpdate(instance, property, value) -> encoded item (world-replication.mjs)
 *   sendItems(session, items)  sends live items (reliable) to a session
 */
export function createMovementRelay({ propertyUpdate, sendItems }) {
  const entries = new Set();
  let timer = null, tick = 0;
  const stats = { ticks: 0, roots: 0, joints: 0, writes: 0, skippedIdle: 0, overBudget: 0, lastTickMs: 0, maxTickMs: 0 };
  const jointProps = (process.env.MP_JOINT_PROPS ?? "ReplicateCurrentAngle6D").split(",");

  function run() {
    const started = Date.now();
    tick++;
    stats.ticks++;
    for (const viewer of entries) {
      if (viewer.session.closed) { entries.delete(viewer); continue; }
      const due = [];
      let jointItems = null;
      for (const other of entries) {
        if (other === viewer || !other.root) continue;
        let seen = viewer.seen.get(other);
        if (!seen) viewer.seen.set(other, seen = { version: -1, tick: -1e9, epoch: -1, angles: [] });
        let tier = 0, distance2 = 0;
        if (viewer.root) {
          const a = viewer.root.position, b = other.root.position;
          const dx = a[0] - b[0], dy = a[1] - b[1], dz = a[2] - b[2];
          distance2 = dx * dx + dy * dy + dz * dz;
          tier = distance2 < NEAR * NEAR ? 0 : distance2 < MID * MID ? 1 : 2;
        }
        const age = tick - seen.tick;
        if (seen.version !== other.version ? age >= EVERY[tier] : age >= KEEPALIVE_TICKS) due.push({ other, seen, distance2, age, tier });
        else if (seen.version === other.version) stats.skippedIdle++;
      }
      if (!due.length) continue;
      if (due.length > BUDGET) {
        // Nearest first, and whoever waited longest.
        due.sort((x, y) => x.distance2 / (x.age * x.age) - y.distance2 / (y.age * y.age));
        stats.overBudget += due.length - BUDGET;
        due.length = BUDGET;
      }
      const socket = viewer.session.ws?.socket;
      socket?.cork?.();
      try {
        for (const { other, seen, tier } of due) {
          viewer.sender.send([other.root]);
          seen.version = other.version;
          seen.tick = tick;
          stats.roots++;
          // Limbs go with the character: near and mid-distance only, the
          // angles this viewer doesn't have yet, within the tick's budget.
          if (!other.joints || tier === 2 || (jointItems?.length ?? 0) >= JOINT_BUDGET) continue;
          if (seen.epoch !== other.joints.epoch) { seen.epoch = other.joints.epoch; seen.angles = []; }
          const { angles } = other.joints;
          for (let i = 0; i < angles.length; i++) {
            const angle = angles[i];
            if (angle === null || angle === undefined || Math.abs((seen.angles[i] ?? 99) - angle) < JOINT_EPSILON) continue;
            const items = jointItemsOf(other, i, angle);
            if (items.length) (jointItems ??= []).push(...items);
            seen.angles[i] = angle;
          }
        }
        if (jointItems) {
          for (let i = 0; i < jointItems.length; i += 256) sendItems(viewer.session, jointItems.slice(i, i + 256));
          stats.joints += jointItems.length;
        }
      } catch { /* a closing socket */ }
      socket?.uncork?.();
      stats.writes++;
    }
    stats.lastTickMs = Date.now() - started;
    if (stats.lastTickMs > stats.maxTickMs) stats.maxTickMs = stats.lastTickMs;
    if (entries.size < 2) { clearInterval(timer); timer = null; }
  }

  /** The encoded items for one joint angle of a character; shared by every viewer that gets this angle. */
  function jointItemsOf(entry, index, angle) {
    const cached = entry.joints.cache[index];
    if (cached && cached.angle === angle) return cached.items;
    const instance = entry.joints.instances[index];
    const items = [];
    if (instance) {
      for (const prop of jointProps) {
        let item = null;
        try { item = propertyUpdate(instance, prop, prop === "ReplicateCurrentAngle6D" ? [0, 0, angle] : angle); } catch { item = null; }
        if (item) items.push(item);
      }
    }
    entry.joints.cache[index] = { angle, items };
    return items;
  }

  return {
    stats,
    /** A session joins the relay: returns its handle. */
    add(session, sender) {
      const entry = { session, sender, root: null, version: 0, joints: null, seen: new Map(), phase: entries.size };
      entries.add(entry);
      session.once?.("close", () => { entries.delete(entry); for (const other of entries) other.seen.delete(entry); });
      return entry;
    },
    /** The character's root as its client last sent it (world space). */
    update(entry, root) {
      const before = entry.root;
      const same = before && before.id === root.id && near(before.position, root.position, 0.01) && near(before.rotation, root.rotation, 0.002)
        && near(before.velocity, root.velocity, 0.05) && near(before.angularVelocity, root.angularVelocity, 0.05);
      entry.root = root;
      if (!same) entry.version++;
      if (!timer && entries.size >= 2) { timer = setInterval(run, TICK_MS); timer.unref?.(); }
    },
    /** The character's joint angles (Motor6D instances in the client's order, and their angles). */
    joints(entry, instances, angles, epoch) {
      if (!entry.joints || entry.joints.epoch !== epoch) entry.joints = { instances, angles: [], cache: [], epoch };
      let moved = false;
      for (let i = 0; i < angles.length; i++) {
        if (angles[i] === null || angles[i] === undefined) continue;
        if (Math.abs((entry.joints.angles[i] ?? 99) - angles[i]) >= JOINT_EPSILON) moved = true;
        entry.joints.angles[i] = angles[i];
      }
      // A character that only moves its limbs (standing, waving) is due too.
      if (moved) entry.version++;
    },
    /** For tests: run one tick now. */
    tick: run,
    get size() { return entries.size; }
  };
}

function near(a, b, epsilon) {
  if (!a || !b) return a === b || (!a && !b);
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > epsilon) return false;
  return true;
}
