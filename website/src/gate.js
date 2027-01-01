// One password in front of the whole site (testing): on while the Worker has the secret SITE_PASSWORD, off without it.
//
//   npx wrangler secret put SITE_PASSWORD -c website/wrangler.json      (wrangler secret delete SITE_PASSWORD: off)
//
// Who typed it gets a cookie for 30 days, made from the password, so a new password asks everybody again.
// Static files must reach the Worker first for this ("run_worker_first" in website/wrangler.example.json); the engine's own
// files and the logos are left out there: they are the same for everyone and there are thousands.
// Let through: the host's PC (its key), and the addresses others call, which check their callers themselves.
import { bodyText, cookieOf, isolated, sameText, sha256hex } from "./http.js";
import { strict, tooMany, ipOf } from "./ratelimit.js";
import { ensureSchema } from "./db.js";

const COOKIE = "reggie_gate", DAYS = 30;
const OPEN = /^\/(__host(\/.*)?|install\/[A-Za-z0-9]+|api\/(age|shop)\/webhook|local-asset\/[0-9a-f]+)$/;

/** The answer for somebody who hasn't typed the password, or null to go on. `fromHostPC` as in host.js. */
export async function gate(c, fromHostPC) {
  const { env, request, path, method, url } = c;
  if (!env.SITE_PASSWORD) return null;
  const pass = await sha256hex(`site-gate:${env.SITE_PASSWORD}`);
  if (path === "/__gate" && method === "POST") {
    if (request.headers.get("Origin") && request.headers.get("Origin") !== url.origin) return page(403, "Open the site's own page and try again.");
    await ensureSchema(env);
    const tries = await strict(env, `gate:${ipOf(c)}`, 15, 600);
    if (!tries.ok) return tooMany(tries.retry, "guessing");
    const form = new URLSearchParams(await bodyText(request, 4096));
    // (hashed first, so the comparison says nothing about the length either)
    if (!sameText(await sha256hex(`site-gate:${(form.get("password") ?? "").trim()}`), pass)) return page(401, "That's not the password.", form.get("to"));
    return new Response(null, { status: 303, headers: { Location: safe(form.get("to")), "Cache-Control": "no-store",
      "Set-Cookie": `${COOKIE}=${pass}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${DAYS * 86400}${url.protocol === "https:" ? "; Secure" : ""}` } });
  }
  if (OPEN.test(path) || sameText(cookieOf(request, COOKIE), pass) || (await fromHostPC(c))) return null;
  if ((request.headers.get("Accept") ?? "").includes("text/html")) return page(401, "", path + url.search);
  return new Response(JSON.stringify({ error: "This site needs its password. Reload the page." }), { status: 401, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
}

/** A static file, which the platform would have answered with were the Worker not asked first; null when there is none. */
export async function staticFile(c) {
  if (!c.env.SITE_PASSWORD || (c.method !== "GET" && c.method !== "HEAD") || c.path === "/") return null;
  const response = await c.env.ASSETS.fetch(c.request);
  return response.status === 404 ? null : isolated(response);
}

/** Only a path of this site: never "//elsewhere". */
function safe(to) {
  try { const at = new URL(String(to ?? "/"), "https://here.invalid"); return at.origin === "https://here.invalid" && at.pathname !== "/__gate" && !at.pathname.startsWith("//") ? at.pathname + at.search : "/"; } catch { return "/"; }
}
const escaped = (text) => String(text).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
function page(status, message, to = "/") {
  return new Response(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>Reggie's Client</title><link rel="icon" href="/branding/logo-192.png">
<style>
  body { margin: 0; min-height: 100dvh; display: grid; place-items: center; background: #140a0f; color: #fff; font: 16px/1.5 system-ui, sans-serif; }
  form { width: min(320px, calc(100vw - 48px)); display: grid; gap: 12px; text-align: center; }
  img { width: 88px; height: 88px; margin: 0 auto; border-radius: 20px; }
  h1 { margin: 0; font-size: 24px; } p { margin: 0; color: #d9c3cd; } p[role=alert] { color: #ffb3c9; }
  input, button { font: inherit; padding: 11px 14px; border-radius: 10px; border: 1px solid #ffffff40; }
  input { background: #ffffff12; color: #fff; } button { background: #ff6fae; border-color: #ff6fae; color: #1a0a12; font-weight: 600; cursor: pointer; }
  :focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
</style></head>
<body><form method="post" action="/__gate">
  <img src="/branding/logo-192.png" alt="">
  <h1>Reggie's Client</h1>
  <p>Testing only. Enter the password to come in.</p>
  <input type="hidden" name="to" value="${escaped(safe(to))}">
  <input type="password" name="password" aria-label="Password" placeholder="Password" autocomplete="current-password" required autofocus>
  ${message ? `<p role="alert">${escaped(message)}</p>` : ""}
  <button>Enter</button>
</form></body></html>`, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY", "Referrer-Policy": "same-origin",
    "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'" } });
}
