// Accounts flagged for the admin to look at (the panel's "Flags" card): a sync request across the age gap and two unsynced players doing both halves of an animation within 5 studs (flag only), two synced players with too big an age gap (the game server took them
// out: server/tools/server-scripts/age-gap, POST /__host/flag), and bios that say an age under 16 or one written backwards (profiles.js).
// Newest first, 300 at most, in D1's encrypted state; the same flag again (account, kind, detail) just updates its time and count.
import { getState, setState } from "./db.js";

const MAX = 300;
const clean = (v, n) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, n);

/** flag: { kind: "age-gap" | "age-request" | "unsynced-pair" | "bio-age" | "remote-abuse" | "client-tamper", userId, name?, detail } */
export async function addFlag(env, flag) {
  const userId = Number(flag?.userId);
  if (!userId) return;
  const kind = ["bio-age", "age-request", "unsynced-pair", "remote-abuse", "client-tamper"].includes(flag.kind) ? flag.kind : "age-gap";
  const detail = clean(flag.detail, 300);
  const { value } = await getState(env, "flags", []);
  const same = value.find((f) => f.userId === userId && f.kind === kind && f.detail === detail);
  if (same) { same.at = Date.now(); same.count = (same.count ?? 1) + 1; }
  else value.unshift({ id: Date.now() * 1000 + Math.floor(Math.random() * 1000), at: Date.now(), kind, userId, name: clean(flag.name, 40), detail, count: 1 });
  await setState(env, "flags", value.slice(0, MAX));
}
export const listFlags = async (env) => (await getState(env, "flags", [])).value;
/** Takes one flag off (by id), or every flag of an account (userId). */
export async function clearFlags(env, { id, userId }) {
  const { value } = await getState(env, "flags", []);
  const next = value.filter((f) => (id ? f.id !== Number(id) : f.userId !== Number(userId)));
  if (next.length !== value.length) await setState(env, "flags", next);
  return next;
}
