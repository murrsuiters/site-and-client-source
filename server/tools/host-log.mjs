#!/usr/bin/env node
// Reads the host PC's log from the site (website/src/hostlog.js) with the host key (cloudflare-host-key.txt, or HOST_KEY_FILE).
//   node tools/host-log.mjs                    the newest 300 lines
//   node tools/host-log.mjs -n 2000            the newest 2,000
//   node tools/host-log.mjs --grep catch-up    only lines containing "catch-up" (any case)
//   node tools/host-log.mjs --since 30m        only the last 30 minutes (s, m, h, d)
//   node tools/host-log.mjs -f                 and keep following, every 5 s
// SITE=https://... picks another site (default https://reggies-client.com).
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (name, fallback = null) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const SITE = (process.env.SITE || "https://reggies-client.com").replace(/\/+$/, "");
const key = readFileSync(process.env.HOST_KEY_FILE || join(ROOT, "cloudflare-host-key.txt"), "utf8").trim();
const limit = Number(opt("-n", "300")) || 300;
const q = opt("--grep", "") ?? "";
const sinceArg = opt("--since");
const since = sinceArg ? Date.now() - Number(sinceArg.slice(0, -1)) * { s: 1e3, m: 6e4, h: 3.6e6, d: 8.64e7 }[sinceArg.slice(-1)] : 0;
const follow = args.includes("-f");

async function get(params) {
  const url = new URL(SITE + "/__host/log");
  for (const [k, v] of Object.entries(params)) if (v) url.searchParams.set(k, String(v));
  const r = await fetch(url, { headers: { "X-Reggie-Key": key } });
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  return (await r.json()).rows;
}
const show = (rows) => { for (const r of rows) console.log(`${new Date(r.at).toISOString().slice(5, 19).replace("T", " ")}  ${r.line}`); };

let rows = await get({ limit, q, since });
show(rows);
let newest = rows.length ? rows[rows.length - 1].id : 0;
while (follow) {
  await new Promise((r) => setTimeout(r, 5000));
  try {
    rows = await get({ after: newest, limit: 5000, q });
    show(rows);
    if (rows.length) newest = rows[rows.length - 1].id;
  } catch (error) { console.error(`[host-log] ${error.message}`); }
}
