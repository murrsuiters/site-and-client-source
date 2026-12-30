// The admin panel's FPS reports: every player's client measures its frames and reports every 30 s (server/tools/client-scripts/fps-report),
// the game server checks and prints each report (server/tools/server-scripts/fps-report), the host's pool sends them here in batches
// (POST /__host/fpslog, server.mjs), and the admin reads a summary with GET /api/admin/fps (admin.js).
//
// One row per report: when, the game, the account and the numbers (no names, nothing typed by a player). Kept KEEP_DAYS days and at
// most KEEP_ROWS reports.
import { all, run } from "./db.js";
import { accountFor } from "./accounts.js";
import { bodyJson, json } from "./http.js";
import { check } from "./ratelimit.js";
import { open, seal } from "./crypto.js";

const KEEP_DAYS = 14;
const KEEP_ROWS = 300_000;
const MAX_BATCH = 200;
const READ_ROWS = 20_000;
const whole = (value) => (Number.isFinite(Number(value)) ? Math.trunc(Number(value)) : 0);
const num = (value, lo, hi) => {
  const v = Number(value);
  return value === null || value === undefined || !Number.isFinite(v) ? null : Math.min(hi, Math.max(lo, Math.round(v * 10) / 10));
};

/** One report as it is kept: a fixed set of numbers and short fields. */
function clean(entry, now) {
  const at = whole(entry?.at);
  return {
    at: at > 0 && at <= now + 60_000 ? at : now,
    place: whole(entry?.place),
    uid: whole(entry?.uid),
    data: {
      fps: num(entry?.fps, 0, 1000),
      low: num(entry?.low, 0, 1000),
      worst: num(entry?.worst, 0, 600_000),
      spikes: num(entry?.spikes, 0, 100_000),
      frame: num(entry?.frame, 0, 100_000),
      cpu: num(entry?.cpu, 0, 10_000),
      gpu: num(entry?.gpu, 0, 10_000),
      beat: num(entry?.beat, 0, 10_000),
      phys: num(entry?.phys, 0, 10_000),
      draws: num(entry?.draws, 0, 1e7),
      tris: num(entry?.tris, 0, 1e9),
      mem: num(entry?.mem, 0, 1e5),
      touch: entry?.touch === true,
      vw: num(entry?.vw, 0, 20_000),
      vh: num(entry?.vh, 0, 20_000),
      quality: num(entry?.quality, 0, 21),
      perf: String(entry?.perf ?? "").replace(/[^a-z,]/g, "").slice(0, 60),
      // The steps adaptive quality (server/tools/client-scripts/adaptive-quality) had taken: "scale85,post".
      auto: String(entry?.auto ?? "").replace(/[^a-z0-9,]/g, "").slice(0, 60),
      // The slow frames (over 34 ms) of the period and what each looked like: hn frames; hs a game script step, hp physics, hr render
      // preparation, hl a burst of new instances (a player or map loading), hw none of those (waiting for the graphics chip or the page);
      // hgap the median seconds between them, hreg the % of gaps within 15% of that (high: something regular).
      hn: num(entry?.hn, 0, 100_000),
      hs: num(entry?.hs, 0, 100_000),
      hp: num(entry?.hp, 0, 100_000),
      hr: num(entry?.hr, 0, 100_000),
      hl: num(entry?.hl, 0, 100_000),
      hw: num(entry?.hw, 0, 100_000),
      hgap: num(entry?.hgap, 0, 3600),
      hreg: num(entry?.hreg, 0, 100),
      players: num(entry?.players, 0, 1000),
      near: num(entry?.near, 0, 1000),
      server: String(entry?.server ?? "").replace(/[^\w:.-]/g, "").slice(0, 40)
    }
  };
}

/** Stores a batch from the host (POST /__host/fpslog { entries }); returns how many. */
export async function store(env, entries) {
  const now = Date.now();
  const rows = (Array.isArray(entries) ? entries : []).slice(0, MAX_BATCH).map((e) => clean(e, now)).filter((e) => e.uid && e.data.fps !== null);
  if (!rows.length) return 0;
  await env.DB.batch(rows.map((r) => env.DB.prepare("INSERT INTO fps_log (at, place_id, user_id, data) VALUES (?, ?, ?, ?)").bind(r.at, r.place, r.uid, JSON.stringify(r.data))));
  if (Math.random() < 0.05) {
    await run(env, "DELETE FROM fps_log WHERE at < ?", now - KEEP_DAYS * 86_400_000);
    await run(env, "DELETE FROM fps_log WHERE id <= (SELECT MAX(id) FROM fps_log) - ?", KEEP_ROWS);
  }
  return rows.length;
}

// ---- the lag reports ----------------------------------------------------------------------------------------------------------------
// server/tools/client-scripts/lag-report records 12 s every 3 minutes (the frames and each freeze, what the scripts cost, who is animating) and
// the host posts it here (POST /__host/lagreport { uid, place, at, text }): each player has one, the newest, sealed (other players'
// names are in it). The admin panel's FPS players table links to it (GET /api/admin/lag?uid=).
const LAG_SEAL = "lagreport";
export async function storeLag(env, body) {
  const uid = whole(body?.uid);
  if (uid <= 0 || typeof body.text !== "string" || !body.text) return false;
  const text = body.text.replace(/[^\n\t\x20-\x7e\u00a0-\uffff]/g, " ").slice(0, 16000);
  const now = Date.now();
  await run(env, "INSERT INTO lag_report (user_id, at, place_id, data) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET at = excluded.at, place_id = excluded.place_id, data = excluded.data",
    uid, now, whole(body.place), await seal(env, `${LAG_SEAL}:${uid}`, { text }));
  return true;
}
/** One player's newest lag report: { at, place, text } or null. */
export async function lagOf(env, uid) {
  const [row] = await all(env, "SELECT at, place_id, data FROM lag_report WHERE user_id = ?", whole(uid));
  if (!row) return null;
  try { return { at: row.at, place: row.place_id, text: (await open(env, `${LAG_SEAL}:${whole(uid)}`, row.data)).text }; } catch { return null; }
}
/** When each of these players' newest lag report came: Map(uid -> at). */
async function lagTimes(env, uids) {
  const map = new Map();
  const list = [...uids];
  for (let i = 0; i < list.length; i += 90) {
    const part = list.slice(i, i + 90);
    for (const r of await all(env, `SELECT user_id, at FROM lag_report WHERE user_id IN (${part.map(() => "?").join(",")})`, ...part)) map.set(r.user_id, r.at);
  }
  return map;
}

// ---- the browser's own side: hardware and page timing ------------------------------------------------------------------------
// client/web/boot.js posts (signed in) POST /api/fps/page { hw, page } about every minute: hw is what the browser is (graphics renderer,
// processor threads, memory, browser, system), page is how the page's frames went (requestAnimationFrame gaps, long tasks). The hardware
// is kept per account (the latest), the page timing like the reports.
const clip = (value, n) => String(value ?? "").replace(/[^\x20-\x7e]/g, "").slice(0, n);
function cleanHw(hw) {
  if (!hw || typeof hw !== "object") return null;
  return {
    renderer: ["webgl", "webgpu"].includes(hw.renderer) ? hw.renderer : "",
    gpu: clip(hw.gpu, 100),
    adapter: clip(hw.adapter, 80),
    browser: clip(hw.browser, 24),
    os: clip(hw.os, 16),
    cores: num(hw.cores, 0, 512),
    ram: num(hw.ram, 0, 512),
    dpr: num(hw.dpr, 0, 10),
    scale: num(hw.scale, 0, 4),
    hz: num(hw.hz, 0, 1000)
  };
}
function cleanPage(page) {
  if (!page || typeof page !== "object") return null;
  return {
    frames: num(page.frames, 0, 1e6),
    p50: num(page.p50, 0, 10_000),
    p95: num(page.p95, 0, 10_000),
    p99: num(page.p99, 0, 10_000),
    missed: num(page.missed, 0, 100),
    longs: num(page.longs, 0, 100_000),
    longMs: num(page.longMs, 0, 1e7),
    gap: num(page.gap, 0, 3600),
    reg: num(page.reg, 0, 100),
    hidden: num(page.hidden, 0, 1e6),
    scale: num(page.scale, 0, 4)
  };
}

/** The site's own endpoints: POST /api/fps/page. */
export async function handle(c) {
  if (c.path !== "/api/fps/page") return null;
  if (c.method !== "POST") return json(405, { error: "POST only." });
  if (c.request.headers.get("Origin") && c.request.headers.get("Origin") !== c.url.origin) return json(403, { error: "wrong origin" });
  const me = await accountFor(c);
  if (!me) return json(401, { error: "Sign in first." });
  const limited = await check(c, "that", [["soft", `fpspage:${me.id}`, 12, 60]], { me });
  if (limited) return limited;
  const body = await bodyJson(c.request, 4096);
  const now = Date.now();
  const hw = cleanHw(body.hw);
  const page = cleanPage(body.page);
  if (hw) await run(c.env, "INSERT INTO fps_hw (user_id, at, data) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET at = excluded.at, data = excluded.data", me.id, now, JSON.stringify(hw));
  if (page && page.frames) {
    await run(c.env, "INSERT INTO fps_page (at, user_id, data) VALUES (?, ?, ?)", now, me.id, JSON.stringify({ ...page, renderer: hw?.renderer || "" }));
    if (Math.random() < 0.03) {
      await run(c.env, "DELETE FROM fps_page WHERE at < ?", now - KEEP_DAYS * 86_400_000);
      await run(c.env, "DELETE FROM fps_page WHERE id <= (SELECT MAX(id) FROM fps_page) - ?", KEEP_ROWS / 3);
    }
  }
  return json(200, { ok: true });
}

/** The kept hardware of these accounts: Map(uid -> hw). */
async function hardwareOf(env, uids) {
  const map = new Map();
  const list = [...uids];
  for (let i = 0; i < list.length; i += 90) {
    const part = list.slice(i, i + 90);
    for (const r of await all(env, `SELECT user_id, data FROM fps_hw WHERE user_id IN (${part.map(() => "?").join(",")})`, ...part)) {
      try { map.set(r.user_id, JSON.parse(r.data)); } catch { /* skipped */ }
    }
  }
  return map;
}
const hwLabel = (hw) => (hw ? `${hw.browser || "?"} · ${hw.os || "?"}` : "unknown");
const gpuLabel = (hw) => (hw ? hw.gpu.replace(/^ANGLE \(|\)$/g, "").replace(/\s*Direct3D\d*.*$/i, "").replace(/\(0x[0-9a-f]+\)/gi, "").trim().slice(0, 60) || hw.adapter || "unknown" : "unknown");

const median = (values) => {
  const v = values.filter((x) => x !== null && x !== undefined).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : Math.round(((v[m - 1] + v[m]) / 2) * 10) / 10;
};
const share = (rows, test) => (rows.length ? Math.round((rows.filter(test).length / rows.length) * 100) : null);
const device = (d) => (d.touch ? "Phone / tablet" : "Computer");
const mode = (d) => (d.perf ? (d.touch ? "lite (always on phones)" : "Performance mode") : "Normal");

/** What a frame takes beyond preparing the picture and the game's own step: mostly waiting for the graphics chip (ms). */
const other = (d) => (d.frame ? Math.max(0, Math.round((d.frame - (d.cpu ?? 0) - (d.beat ?? 0)) * 10) / 10) : null);

/** A group's numbers: reports, players, the median FPS and slow-frame FPS, the share under 30 fps, engine times, draw calls. */
function summarize(rows) {
  const d = rows.map((r) => r.d);
  return {
    reports: rows.length,
    players: new Set(rows.map((r) => r.uid)).size,
    fps: median(d.map((x) => x.fps)),
    low: median(d.map((x) => x.low)),
    under30: share(d, (x) => x.fps < 30),
    spikes: median(d.map((x) => x.spikes)),
    frame: median(d.map((x) => x.frame)),
    cpu: median(d.map((x) => x.cpu)),
    beat: median(d.map((x) => x.beat)),
    other: median(d.map(other)),
    gpu: median(d.map((x) => x.gpu)),
    draws: median(d.map((x) => x.draws)),
    tris: median(d.map((x) => x.tris)),
    mem: median(d.map((x) => x.mem))
  };
}


/**
 * Where slow frames come from: from the game's own reports (what each slow frame looked like), and from the page (requestAnimationFrame
 * gaps and long tasks, client/web/boot.js). { causes (share of slow frames), gap (seconds between them), reg (% of gaps near that),
 * page: median frame gap p50 / p95 / p99, % of frames that missed a refresh, long tasks a minute and their ms }.
 */
function stutterOf(rows, pages) {
  const part = (list) => {
    const d = list.map((r) => r.d).filter((x) => x.hn !== null && x.hn !== undefined);
    const n = d.reduce((a, x) => a + (x.hn ?? 0), 0);
    const sum = (k) => d.reduce((a, x) => a + (x[k] ?? 0), 0);
    const pct = (k) => (n ? Math.round((sum(k) / n) * 100) : null);
    return {
      reports: d.length, slowFrames: n, perReport: d.length ? Math.round((n / d.length) * 10) / 10 : null,
      script: pct("hs"), physics: pct("hp"), render: pct("hr"), loading: pct("hl"), waiting: pct("hw"),
      gap: median(d.map((x) => x.hgap)), reg: median(d.map((x) => x.hreg))
    };
  };
  const pagePart = (list) => {
    const d = list.map((p) => p.d);
    return {
      samples: d.length, p50: median(d.map((x) => x.p50)), p95: median(d.map((x) => x.p95)), p99: median(d.map((x) => x.p99)),
      missed: median(d.map((x) => x.missed)), longs: median(d.map((x) => x.longs)), longMs: median(d.map((x) => x.longMs)),
      gap: median(d.map((x) => x.gap)), reg: median(d.map((x) => x.reg))
    };
  };
  const byDevice = {};
  for (const r of rows) (byDevice[device(r.d)] ??= []).push(r);
  return { total: part(rows), groups: Object.entries(byDevice).map(([key, list]) => ({ key, ...part(list) })), page: pagePart(pages), pageGroups: groupBy(pages.map((p) => ({ d: { ...p.d }, hw: p.hw, key: p.d.renderer || "unknown" })), (r) => (r.d.renderer ? r.d.renderer.toUpperCase() : "unknown"), null, pagePart) };
}

function groupBy(rows, keyOf, order, summary = summarize) {
  const groups = new Map();
  for (const r of rows) {
    const k = keyOf(r);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const out = [...groups].map(([key, list]) => ({ key, ...summary(list) }));
  if (order) out.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
  else out.sort((a, b) => b.reports - a.reports);
  return out;
}

const PLAYER_BUCKETS = ["1-5", "6-10", "11-20", "21-40", "41+"];
const playerBucket = (n) => (n <= 5 ? "1-5" : n <= 10 ? "6-10" : n <= 20 ? "11-20" : n <= 40 ? "21-40" : "41+");
const NEAR_BUCKETS = ["0", "1-2", "3-5", "6-10", "11+"];
const nearBucket = (n) => (n <= 0 ? "0" : n <= 2 ? "1-2" : n <= 5 ? "3-5" : n <= 10 ? "6-10" : "11+");

/**
 * The admin's view of the last `hours` (1 to 336) for one game or all (`place` 0):
 * { total, groups (device and mode), byServerPlayers, byNearby, bySwitches, byQuality, players (each player's latest report and
 *   their median over the period, slowest first), since }.
 */
export async function report(env, { hours = 24, place = 0 } = {}) {
  hours = Math.min(Math.max(whole(hours) || 24, 1), KEEP_DAYS * 24);
  const since = Date.now() - hours * 3_600_000;
  const raw = place
    ? await all(env, "SELECT at, place_id, user_id, data FROM fps_log WHERE at >= ? AND place_id = ? ORDER BY id DESC LIMIT ?", since, whole(place), READ_ROWS)
    : await all(env, "SELECT at, place_id, user_id, data FROM fps_log WHERE at >= ? ORDER BY id DESC LIMIT ?", since, READ_ROWS);
  const rows = [];
  for (const r of raw) {
    try { rows.push({ at: r.at, place: r.place_id, uid: r.user_id, d: JSON.parse(r.data) }); } catch { /* skipped */ }
  }
  const byPlayer = new Map();
  for (const r of rows) {
    if (!byPlayer.has(r.uid)) byPlayer.set(r.uid, []);
    byPlayer.get(r.uid).push(r); // (newest first)
  }
  const hardware = await hardwareOf(env, byPlayer.keys());
  const lags = await lagTimes(env, byPlayer.keys());
  for (const r of rows) r.hw = hardware.get(r.uid) ?? null;
  const players = [...byPlayer].map(([uid, list]) => {
    const latest = list[0];
    return { uid, reports: list.length, at: latest.at, place: latest.place, fps: median(list.map((r) => r.d.fps)), low: median(list.map((r) => r.d.low)), latest: latest.d, hw: hardware.get(uid) ?? null, lagAt: lags.get(uid) ?? null };
  }).sort((a, b) => (a.fps ?? 0) - (b.fps ?? 0)).slice(0, 200);
  const pages = [];
  for (const r of await all(env, "SELECT user_id, data FROM fps_page WHERE at >= ? ORDER BY id DESC LIMIT ?", since, 20_000)) {
    try { pages.push({ uid: r.user_id, d: JSON.parse(r.data), hw: hardware.get(r.user_id) ?? null }); } catch { /* skipped */ }
  }
  return {
    total: summarize(rows),
    groups: groupBy(rows, (r) => `${device(r.d)} · ${mode(r.d)}`),
    byServerPlayers: groupBy(rows, (r) => playerBucket(r.d.players ?? 0), PLAYER_BUCKETS),
    byNearby: groupBy(rows, (r) => nearBucket(r.d.near ?? 0), NEAR_BUCKETS),
    bySwitches: groupBy(rows.filter((r) => r.d.perf), (r) => r.d.perf.split(",").filter((o) => o !== "lite").join(" + ") || "no switches"),
    byQuality: groupBy(rows, (r) => (r.d.quality ? `level ${r.d.quality}` : "automatic")),
    byRenderer: groupBy(rows, (r) => `${device(r.d)} · ${r.hw?.renderer ? r.hw.renderer.toUpperCase() : "unknown renderer"}`),
    byBrowser: groupBy(rows, (r) => `${device(r.d)} · ${hwLabel(r.hw)}`),
    byGpu: groupBy(rows, (r) => gpuLabel(r.hw)).slice(0, 25),
    stutter: stutterOf(rows, pages),
    players,
    since,
    capped: raw.length >= READ_ROWS
  };
}
