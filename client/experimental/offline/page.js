// The start of the page: unpacks what build.mjs put in it, lets the player
// open a place file, runs the game server in a worker (server.js) and then
// the light client, which asks for its files and its server here.
import { gunzipSync } from "fflate";
import { robloxAssets } from "./roblox.js";
const $ = (id) => document.getElementById(id), status = (text) => { $("status").textContent = text; };
const TYPES = { ttf: "font/ttf", otf: "font/otf", json: "application/json", wasm: "application/wasm", js: "text/javascript", png: "image/png", webp: "image/webp", jpg: "image/jpeg", mp3: "audio/mpeg", ogg: "audio/ogg" };
const onSite = /(^|\.)reggies-client\.com$/.test(location.hostname);

// Some apps that show local files keep pages from storing anything: settings then last until the page is closed.
try { localStorage.getItem("x"); } catch { const kept = new Map(); Object.defineProperty(window, "localStorage", { value: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, String(v)); }, removeItem: (k) => { kept.delete(k); } } }); }

// ---- the packed files ----
const files = new Map(), urls = new Map(); // path -> bytes; path -> blob url
function unpack() {
  const element = $("pack"), text = atob(element.textContent), zipped = new Uint8Array(text.length);
  element.remove();
  for (let i = 0; i < text.length; i++) zipped[i] = text.charCodeAt(i);
  const all = gunzipSync(zipped), size = new DataView(all.buffer, all.byteOffset).getUint32(0, true);
  let at = 4 + size;
  for (const [path, length] of JSON.parse(new TextDecoder().decode(all.subarray(4, at)))) { files.set(path, all.subarray(at, at + length)); at += length; }
}
const textOf = (path) => new TextDecoder().decode(files.get(path));
const lower = new Map();
/** A path of the site as the pack has it (asset ids: the extra files that were opened too), or null. */
function find(url) {
  const s = String(url), id = /^\/v1\/asset\?id=(\d+)/.exec(s)?.[1], path = id ? `/asset/${id}` : decodeURIComponent(s.split("?")[0]);
  return files.has(path) ? path : lower.get(path.toLowerCase()) ?? null;
}
const typeOf = (path) => TYPES[path.slice(path.lastIndexOf(".") + 1).toLowerCase()] ?? "";
/** For the browser itself (pictures, fonts, css): a url it can load. */
window.__local = (url) => {
  const path = typeof url === "string" && url.startsWith("/") ? find(url) : null;
  if (!path) return url;
  if (!urls.has(path)) urls.set(path, URL.createObjectURL(new Blob([files.get(path)], { type: typeOf(path) })));
  return urls.get(path);
};
let player = "Player", roblox = null; // (roblox: when the player let it fetch from there)
const answers = { "/v1/join-game": () => ({ joinScript: { ClientTicket: "local", NetStackPort: 1, UserId: 1, UserName: player, DisplayName: player } }), "/api/rna/token": () => ({ token: "local" }) };
const realFetch = window.fetch.bind(window);
window.fetch = async (url, options) => {
  if (typeof url !== "string" || !url.startsWith("/")) return realFetch(url, options);
  if (answers[url]) return new Response(JSON.stringify(answers[url]()), { headers: { "Content-Type": "application/json" } });
  const path = find(url);
  if (path) return new Response(files.get(path), { headers: { "Content-Type": typeOf(path) || "application/octet-stream" } });
  const id = roblox && /^\/v1\/asset\?id=(\d+)/.exec(url)?.[1];
  if (id) { const bytes = await roblox.asset(id); if (bytes) { files.set(`/asset/${id}`, bytes); return new Response(bytes); } return new Response("", { status: 404 }); }
  return onSite ? realFetch(url, options) : new Response("", { status: 404 }); // (a phone's own file can't ask the site: the browser doesn't let it)
};

// ---- saves: what the game's DataStores wrote, kept in the browser where it allows that ----
const stored = (mode, work) => new Promise((done, fail) => {
  const open = indexedDB.open("reggie-offline", 1);
  open.onupgradeneeded = () => open.result.createObjectStore("files");
  open.onerror = () => fail(open.error);
  open.onsuccess = () => { const t = open.result.transaction("files", mode), out = work(t.objectStore("files")); t.oncomplete = () => { open.result.close(); done(out?.result); }; t.onerror = () => fail(t.error); };
});
async function loadSaves() { try { let keys; const values = await stored("readonly", (s) => { keys = s.getAllKeys(); return s.getAll(); }); return keys.result.map((k, i) => [k, values[i]]); } catch { return []; } }

// ---- the server ----
let worker = null;
const log = (window.__serverLog = []);
class LocalSocket {
  constructor() { this.readyState = 1; LocalSocket.now = this; worker.postMessage({ connect: player }); setTimeout(() => this.onopen?.()); }
  send(bytes) { const own = new Uint8Array(bytes).slice(); worker.postMessage({ frame: own.buffer }, [own.buffer]); }
  close() { if (this.readyState !== 1) return; this.readyState = 3; worker.postMessage({ close: true }); }
}
function serve(name, place, from) {
  return new Promise((ready, fail) => {
    worker = new Worker(URL.createObjectURL(new Blob([textOf("/offline/server.js")], { type: "text/javascript" })));
    worker.onerror = (event) => fail(new Error(event.message || "The game server could not start in this app."));
    worker.onmessage = ({ data }) => {
      if (data.frame) LocalSocket.now?.onmessage?.({ data: data.frame });
      else if (data.log) { log.push(data.log); if (log.length > 500) log.shift(); const step = /^\[place\] \d+: ([^(]+)/.exec(data.log); if (step && !worker.up) status(`Loading ${name}... (${step[1].trim()})`); }
      else if (data.step) status(`Loading ${name}... (${data.step})`);
      else if (data.ready) { worker.up = true; ready(data.summary); }
      else if (data.fail) fail(new Error(data.fail));
      else if (data.save) stored("readwrite", (s) => { s.put(data.bytes, data.save); }).catch(() => {});
      else if (data.closed && LocalSocket.now?.readyState === 1) { LocalSocket.now.readyState = 3; LocalSocket.now.onclose?.(); }
    };
    loadSaves().then((saves) => {
      const own = [...files].filter(([path]) => path.startsWith("/r/")).map(([path, bytes]) => [path, bytes.slice()]);
      // (only whether a file is there matters for these: server/gameserver/world-replication.mjs contentFileExists)
      for (const path of files.keys()) if (path.startsWith("/webclient/content/")) own.push([`/r/client/engine${path}`, new Uint8Array(0)]);
      const have = new Set(own.filter(([, b]) => b.length).map(([p]) => p));
      const list = own.filter(([p, b]) => b.length || !have.has(p));
      worker.postMessage({ start: { files: [...list, ...saves], modules: { compiler: files.get("/offline/compiler.wasm").slice(), server: files.get("/offline/server.wasm").slice() }, name, place, build: textOf("/offline/build"), roblox: from } }, [place.buffer]);
    });
  });
}

// ---- opening a place ----
async function play(chosen) {
  const places = chosen.filter((f) => /\.rbxlx?$/i.test(f.name)), place = places[0];
  if (!place) { status("That isn't a Roblox place. Choose a file that ends in .rbxl or .rbxlx."); return; }
  // Extra files named by their asset id (12345.mesh, 12345.png) are that asset's.
  for (const f of chosen) { const id = /^(\d{3,})(\D|$)/.exec(f.name)?.[1]; if (id && f !== place) files.set(`/asset/${id}`, new Uint8Array(await f.arrayBuffer())); }
  player = $("name").value.trim().replace(/[^\w ]/g, "").slice(0, 20) || "Player"; localStorage.setItem("offline-name", player);
  // Kept in this page only, until it closes: a cookie opens the whole account.
  const from = $("roblox").checked ? { relay: __RELAY__, cookie: $("cookie").value.trim().replace(/^["']|["']$/g, "").replace(/^\.ROBLOSECURITY=/i, "").replace(/;\s*$/, "") } : null;
  if (from?.cookie && (from.cookie.length < 100 || /[^\x21-\x7e]|;/.test(from.cookie))) { status("That cookie doesn't look whole. Paste all of the .ROBLOSECURITY value, or leave it empty."); return; }
  roblox = from && robloxAssets(from.relay, from.cookie);
  if (roblox) window.__roblox = roblox.count;
  $("cookie").value = "";
  $("pick").hidden = true;
  status(`Loading ${place.name}...`);
  try {
    await serve(place.name, new Uint8Array(await place.arrayBuffer()), from);
    window.WebSocket = LocalSocket;
    status("Starting...");
    const app = document.createElement("script");
    app.type = "module"; app.textContent = textOf("/offline/app.js");
    document.head.append(app);
  } catch (error) { console.error(error); worker?.terminate(); $("pick").hidden = false; status(`${place.name} didn't load: ${error.message}`); }
}
setTimeout(() => {
  try { unpack(); } catch (error) { status(`This file is damaged (${error.message}). Download it again.`); return; }
  for (const path of files.keys()) lower.set(path.toLowerCase(), path);
  if (!__RELAY__) $("from").hidden = true;
  $("roblox").onchange = () => { $("cookie").hidden = !$("roblox").checked; };
  $("name").value = localStorage.getItem("offline-name") ?? "";
  $("file").onchange = (event) => { const list = [...event.target.files]; event.target.value = ""; if (list.length) play(list); };
  addEventListener("dragover", (e) => e.preventDefault()); addEventListener("drop", (e) => { e.preventDefault(); if (!worker) play([...e.dataTransfer.files]); });
  $("pick").hidden = false;
  status("Open a Roblox place (.rbxl or .rbxlx) from your device. It runs here, on your own device.");
}, 30);
