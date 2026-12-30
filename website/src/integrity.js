// The play page's client checks (client/web/integrity.js) report here: POST /api/integrity { checks: ["...", ...], at: "start" | "compile" | ... }.
// Each report flags the signed-in account for the admin panel (flags.js, kind "client-tamper"). A changed client can stop sending these, so
// a report is evidence, and no report proves nothing: the game servers' own checks (GOATED's "remote-abuse" flags) don't depend on it.
import { accountFor } from "./accounts.js";
import { addFlag } from "./flags.js";
import { bodyJson, json } from "./http.js";
import { check } from "./ratelimit.js";

const clean = (v, n) => String(v ?? "").replace(/[^\x20-\x7e]/g, " ").trim().slice(0, n);

export async function handle(c) {
  if (c.path !== "/api/integrity") return null;
  if (c.method !== "POST") return json(405, { error: "POST only." });
  if (c.request.headers.get("Origin") && c.request.headers.get("Origin") !== c.url.origin) return json(403, { error: "wrong origin" });
  const me = await accountFor(c);
  if (!me) return json(401, { error: "Sign in first." });
  const limited = await check(c, "that", [["soft", `integrity:${me.id}`, 6, 600]], { me });
  if (limited) return limited;
  const body = await bodyJson(c.request, 4096);
  const checks = (Array.isArray(body.checks) ? body.checks : []).slice(0, 12).map((s) => clean(s, 60)).filter(Boolean);
  if (!checks.length) return json(200, { ok: true });
  await addFlag(c.env, { kind: "client-tamper", userId: me.id, name: me.name, detail: `play page (${clean(body.at, 20) || "?"}): ${checks.join(", ")}` });
  return json(200, { ok: true });
}
