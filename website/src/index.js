// Reggie's Client public site: a Cloudflare Worker at
// https://<name>.<account>.workers.dev (website/site.json). Everything but
// the game servers runs here, so the site stays up while the host's PC is
// off; website/README.md has the layout and the deploy steps.
//
//   static assets    the pages (client/web/), the engine (client/engine/webclient, its
//                    two biggest files in pieces: BIG_FILES), settings
//   D1 (DB)          accounts, friends, outfits, catalog, asset index (db.js)
//   R2 (FILES)       asset bytes, item and player pictures
//   KV (HOST)        where the host's PC is (host.js)
//   the host's PC    joins and the game's WebSocket only (host.js)
import { ensureSchema, getState } from "./db.js";
import { ISOLATION, cookieOf, isolated, json } from "./http.js";
import { accountFor, liteOn } from "./accounts.js";
import * as host from "./host.js";
import { gate, staticFile } from "./gate.js";
import * as portal from "./portal.js";
import * as friends from "./friends.js";
import * as roblox from "./roblox.js";
import * as admin from "./admin.js";
import * as profiles from "./profiles.js";
import * as age from "./age.js";
import * as fpsPage from "./fpslog.js";
import * as integrity from "./integrity.js";
import * as discord from "./discord.js";
import * as comingSoon from "./comingsoon.js";
import * as appFiles from "./appfiles.js";
import * as gamePage from "./gamepage.js";
import * as siteChat from "./sitechat.js";
import * as minutes from "./minutes.js";
import * as shop from "./shop.js";
import * as privateServers from "./private.js";

// The site's address. www and the old workers.dev address
// send pages there; the old address still answers the host's PC and APIs,
// so a PC with an older site.json keeps working.
// (website/site.json's url, filled in by website/tools/build.mjs).
/* global __SITE_HOST__ */
const CANONICAL = __SITE_HOST__;

// Set by website/tools/build.mjs (esbuild define):
// { "/path": { size, type, etag, parts: [[piecePath, size], ...] } } and the engine's version.
/* global __BIG_FILES__, __ENGINE_VERSION__ */
const BIG_FILES = __BIG_FILES__;
const ENGINE_VERSION = __ENGINE_VERSION__;

export default {
  async fetch(request, env, ctx) {
    // "//v1/..." (Roblox builds some URLs with a doubled slash) is a path, not a host.
    const url = new URL(request.url.replace(/^(https?:\/\/[^/]+)\/{2,}/, "$1/"));
    const c = {
      request, env, ctx, url, path: url.pathname, method: request.method,
      asset: async (path) => isolated(await env.ASSETS.fetch(new Request(new URL(path, url), { headers: { Accept: request.headers.get("Accept") ?? "*/*" } })))
    };
    try {
      if (url.hostname === `www.${CANONICAL}`) return Response.redirect(`https://${CANONICAL}${url.pathname}${url.search}`, 301);
      if (url.hostname !== CANONICAL && url.hostname.endsWith(".workers.dev") && c.method === "GET" && (c.path === "/" || c.path === "/home" || /^\/play\/\d+\/?$/.test(c.path)) &&
          (request.headers.get("Accept") ?? "").includes("text/html")) return Response.redirect(`https://${CANONICAL}${url.pathname}${url.search}`, 302);
      // One password for the whole site, while it has one (gate.js).
      const closed = await gate(c, host.fromHostPC);
      if (closed) return closed;
      const big = BIG_FILES[c.path];
      if (big && (c.method === "GET" || c.method === "HEAD")) return serveBig(c, big);
      const page = pages(c);
      if (page) return await page;
      const file = await staticFile(c);
      if (file) return file;
      await ensureSchema(env);
      // The experimental client (client/experimental/): the default client, for any signed-in account (joining checks bans, coming soon, etc. as for the other). (No engine, no shared memory, so no isolation headers either.)
      if (/^\/lite\/\d+\/?$/.test(c.path)) {
        const me = await accountFor(c);
        if (me) return await portalPage(c, "/lite/index.html");
        return new Response("Sign in on the home page first, then open this page again.", { status: 401, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
      }
      for (const module of [host, gamePage, admin, age, fpsPage, integrity, discord, comingSoon, appFiles, profiles, siteChat, minutes, shop, privateServers, portal, friends, roblox]) {
        const answer = await module.handle(c);
        if (answer) return answer;
      }
      return json(404, { tapped: true, path: c.path });
    } catch (error) {
      console.error("[site]", c.method, c.path, error?.stack ?? error);
      return json(error?.status ?? 500, { error: error?.status === 413 ? "Too large." : "Something went wrong on the site." });
    }
  }
};

/** Pages and fixed answers that need no data. */
function pages(c) {
  const { path, url } = c;
  if ((path === "/" && !url.searchParams.has("placeId")) || path === "/home") return portalPage(c);
  // How to have your account and data deleted (the right to be forgotten): a page anyone can open, signed in or not.
  if (path === "/delete-my-data" || path === "/privacy") return portalPage(c, "/portal/delete-my-data.html");
  // A game whose id changed (admin.js renamePlace): its old link goes to the new one.
  const play = /^\/play\/(\d+)\/?$/.exec(path);
  if (play) {
    return getState(c.env, "renamed-places", { map: {} }).catch(() => ({ value: { map: {} } })).then(async ({ value }) => {
      const moved = value?.map?.[play[1]];
      if (moved) return Response.redirect(new URL(`/play/${moved}${url.search}`, url).toString(), 302);
      return url.searchParams.get("client") !== "full" && await playsNew(c) ? toNewClient(play[1]) : c.asset("/index.html");
    });
  }
  if (path === "/" || path === "/index.html") return c.asset("/index.html");
  // The engine's settings snapshot (server.mjs: flag-overrides applied; ?topbar=roblox keeps Roblox's new top bar).
  if (path === "/api/settings/WebClientApp") return c.asset(url.searchParams.get("topbar") === "roblox" ? "/__settings/roblox.json" : "/__settings/default.json");
  // The play page's status line (client/web/boot.js) and log panel.
  if (path === "/api/state") return Promise.resolve(json(200, { manifest: { upload: ENGINE_VERSION }, places: [], tap: false, port: 443, endpoints: {} }));
  if (path === "/api/log") return Promise.resolve(json(200, { total: 0, entries: [] }));
  return null;
}

/** Whose Play button opens the experimental client (client/experimental/): every signed-in account's, unless it turned it off (Settings). ?client=full, and signed out, open the normal one. */
async function playsNew(c) {
  if (!cookieOf(c.request, "rps")) return false;
  try { await ensureSchema(c.env); return liteOn(await accountFor(c)); } catch (error) { console.error("[site] which client", error?.stack ?? error); return false; }
}
/** On to the experimental client; in the Windows app (which only its page can tell) on to the current one, which the app plays in its own player. */
const toNewClient = (placeId) => new Response(`<!DOCTYPE html><meta charset="utf-8"><title>Reggie's Client</title><style>body{background:#111}</style><script>
const q = new URLSearchParams(location.search);
if (window.reggieNative) { q.set("client", "full"); location.replace("/play/${placeId}?" + q); }
else location.replace("/lite/${placeId}" + (String(q) && "?" + q));
</script>`, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });

/**
 * The portal page, without the engine's isolation headers: the sign-in check
 * (Cloudflare Turnstile, 5.19) can't load on a page with
 * Cross-Origin-Embedder-Policy. Only the play page runs the engine.
 */
async function portalPage(c, file = "/portal/index.html") {
  const response = await c.env.ASSETS.fetch(new Request(new URL(file, c.url)));
  const headers = new Headers(response.headers);
  for (const name of ["Cross-Origin-Opener-Policy", "Cross-Origin-Embedder-Policy"]) headers.delete(name);
  headers.set("Cache-Control", "no-cache");
  return new Response(response.body, { status: response.status, headers });
}

// ---- files stored in pieces ------------------------------------------------------
function serveBig(c, big) {
  const { request, env, ctx } = c;
  const total = big.size;
  const headers = { ...ISOLATION, "Content-Type": big.type, "Accept-Ranges": "bytes", "Cache-Control": "public, max-age=86400", ETag: `"${big.etag}"` };
  if ((request.headers.get("If-None-Match") ?? "").includes(big.etag)) return new Response(null, { status: 304, headers });
  let start = 0, end = total - 1, status = 200;
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("Range") ?? "");
  if (range && (range[1] || range[2])) {
    if (range[1] === "") start = Math.max(0, total - Number(range[2]));
    else { start = Number(range[1]); if (range[2] !== "") end = Math.min(Number(range[2]), total - 1); }
    if (start > end || start >= total) return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${total}` } });
    status = 206;
    headers["Content-Range"] = `bytes ${start}-${end}/${total}`;
  }
  const length = end - start + 1;
  if (request.method === "HEAD") return new Response(null, { status, headers: { ...headers, "Content-Length": String(length) } });
  const { readable, writable } = new FixedLengthStream(length);
  ctx.waitUntil((async () => {
    let offset = 0;
    for (const [piece, pieceSize] of big.parts) {
      const pieceStart = offset;
      offset += pieceSize;
      if (offset - 1 < start || pieceStart > end) continue;
      const from = Math.max(start, pieceStart) - pieceStart, to = Math.min(end, offset - 1) - pieceStart;
      const whole = from === 0 && to === pieceSize - 1;
      const part = await env.ASSETS.fetch(new Request(new URL(piece, request.url), { headers: whole ? {} : { Range: `bytes=${from}-${to}` } }));
      if (!part.ok || !part.body) throw new Error(`piece ${piece}: ${part.status}`);
      await part.body.pipeTo(writable, { preventClose: true });
    }
    await writable.close();
  })().catch((error) => writable.abort(error)));
  return new Response(readable, { status, headers });
}
