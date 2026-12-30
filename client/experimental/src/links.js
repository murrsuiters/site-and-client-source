// Joints in the whole game, by the parts they join: what hangs together, and
// on what. Rigs (character.js) are made from it, seats and carries too.
import { isPart } from "./world.js";
import { mul, inverse } from "./maths.js";

export const JOINT = /^(Motor6D|Motor|Weld|ManualWeld|Snap|WeldConstraint|RigidConstraint)$/;
export class Links {
  constructor(world) { this.world = world; this.of = new Map(); /* part id -> Set of joints */ this.ends = new Map(); /* joint -> [a, b] */ this.missing = new Map(); /* id not here yet -> the joints that name it */ }
  /** A joint's end: the part, or the part a Bone or Attachment named there sits in. */
  end(j, id) {
    let e = this.world.byId.get(id);
    if (!e) { if (id) { let s = this.missing.get(id); if (!s) this.missing.set(id, (s = new Set())); s.add(j); } return id || 0; }
    while (e && (e.className === "Bone" || e.className === "Attachment")) e = e.parent;
    return e?.id ?? 0;
  }
  /** How a WeldConstraint holds its second part, as the first sees it: as the server says, else as they are when it takes hold of them. */
  keep(j, was, now) {
    const told = j.p.CFrame0; if (told !== j.told) { j.told = told; if (told) { j.kept = told; return; } }
    if (j.kept && was[0] === now[0] && was[1] === now[1]) return;
    const [a, b] = now.map((id) => { const part = this.world.byId.get(id); return part?.p.CFrame && this.frame(part); });
    if (a && b) j.kept = mul(inverse(a), b);
  }
  /** Where a part is now (main.js knows better: characters move). */
  frame(part) { return part.p.CFrame; }
  /** A joint came, changed or went. Returns the parts it joined and joins now. */
  update(j) {
    const was = this.ends.get(j) ?? [0, 0];
    let now = [0, 0];
    if (!j.gone && j.parent && this.world.inGame(j) && j.p.Enabled !== false) {
      now = [this.end(j, j.p.Part0), this.end(j, j.p.Part1)];
      if (j.className === "RigidConstraint") now = [j.p.Attachment0, j.p.Attachment1].map((id) => this.world.byId.get(id)?.parent?.id ?? 0);
      if (!now[0] || !now[1] || now[0] === now[1]) now = [0, 0];
    }
    if (now[0] && j.className === "WeldConstraint") this.keep(j, was, now);
    if (was[0] === now[0] && was[1] === now[1]) return now;
    for (const id of was) if (id) { const s = this.of.get(id); s?.delete(j); if (s && !s.size) this.of.delete(id); }
    for (const id of now) if (id) { let s = this.of.get(id); if (!s) this.of.set(id, (s = new Set())); s.add(j); }
    if (now[0]) this.ends.set(j, now); else this.ends.delete(j);
    return [...new Set([...was, ...now])];
  }
  /** [joint, the part at its other end] of a part. */
  *from(part) { const s = this.of.get(part.id); if (s) for (const j of s) { const [a, b] = this.ends.get(j), other = this.world.byId.get(a === part.id ? b : a); if (other && isPart(other)) yield [j, other]; } }
  /** What an anchored part takes along when it is put somewhere: everything joined to it that nothing else holds. */
  hanging(part, not) { const seen = new Set([part]), queue = [part], out = []; while (queue.length) for (const [, o] of this.from(queue.pop())) if (!seen.has(o)) { seen.add(o); if (!o.p.Anchored && !not(o)) { out.push(o); queue.push(o); } } return out; }
  assembly(part) { const seen = new Set([part]), queue = [part]; while (queue.length) for (const [, o] of this.from(queue.pop())) if (!seen.has(o)) { seen.add(o); queue.push(o); } return seen; }
}
