// Put an edited place file on the public site, or fetch the site's current one.
//
//   node upload.mjs [file.rbxl] [--id 1] [--yes]      upload (default: Goat.rbxl next to this script)
//   node upload.mjs --download [--id 1]               save the site's current file as Goat.rbxl
//
// It runs from this PC's install folder (the one with cloudflare-host-key.txt and
// cloudflare\site.json): the key is what lets it answer for the site, so keep it private.
// An upload keeps the game's settings on the site (name, genre, players per server, how many
// servers, listed or hidden, name tags; 18+ is not touched at all) and first saves the file
// that is there now to backups\, so a bad edit can be put back by uploading that backup.
// Then restart Host Online: it downloads the new file by itself when the site's copy changed.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { createInterface } from "node:readline/promises";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.REGGIE_ROOT ? resolve(process.env.REGGIE_ROOT) : resolve(HERE, "..");
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const idAt = args.indexOf("--id");
const placeId = idAt >= 0 ? Number(args[idAt + 1]) : 1;
const file = args.find((a, i) => !a.startsWith("--") && !(idAt >= 0 && i === idAt + 1)) ?? join(HERE, "Goat.rbxl");
const say = (text = "") => console.log(text);
const fail = (text) => { say(`\nStopped: ${text}`); process.exit(1); };

const keyFile = process.env.HOST_KEY_FILE || join(ROOT, "cloudflare-host-key.txt");
if (!existsSync(keyFile)) fail(`cloudflare-host-key.txt isn't in ${ROOT}. Put the "Goat Editing" folder inside the install folder (next to Host Online.bat).`);
const key = readFileSync(keyFile, "utf8").trim();
const site = (process.env.PUBLIC_ORIGIN || JSON.parse(readFileSync(join(ROOT, "..", "website", "site.json"), "utf8")).url).replace(/\/+$/, "");
const headers = { "X-Reggie-Key": key };
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex").slice(0, 16);

async function call(path, init = {}) {
  let response;
  try { response = await fetch(site + path, { ...init, headers: { ...headers, ...(init.headers ?? {}) } }); }
  catch (error) { fail(`can't reach ${site} (${error.message}). Check your internet.`); }
  if (response.status === 403) fail("the site didn't accept this PC's host key (cloudflare-host-key.txt).");
  return response;
}
async function download() {
  say(`Getting place ${placeId} from ${site} ...`);
  const response = await call(`/__host/place/${placeId}`);
  if (!response.ok) fail(`the site has no file for place ${placeId} (HTTP ${response.status}).`);
  return Buffer.from(await response.arrayBuffer());
}

if (flag("--download")) {
  const bytes = await download();
  const out = join(HERE, "Goat.rbxl");
  if (existsSync(out) && !flag("--yes")) {
    const old = readFileSync(out);
    if (sha(old) !== sha(bytes)) {
      mkdirSync(join(HERE, "backups"), { recursive: true });
      const keep = join(HERE, "backups", `Goat-your-copy-${new Date().toISOString().replace(/[:.]/g, "-")}.rbxl`);
      writeFileSync(keep, old);
      say(`Your Goat.rbxl here was different: kept as ${keep}`);
    }
  }
  writeFileSync(out, bytes);
  say(`Saved ${out} (${(bytes.length / 1e6).toFixed(1)} MB). Open it in Roblox Studio, edit, save, then run "Upload Goat".`);
  process.exit(0);
}

// ---- upload ----
if (!existsSync(file)) fail(`${file} isn't there.`);
const data = readFileSync(file);
const head = data.subarray(0, 8).toString("latin1");
if (data.length < 100 || !head.startsWith("<roblox")) fail("that isn't a Roblox place file (.rbxl or .rbxlx). In Studio use File > Save to File, as .rbxl.");
if (data.length > 95 * 1024 * 1024) fail(`${(data.length / 1e6).toFixed(0)} MB is too big: place files can be up to 95 MB.`);

const listed = await (await call("/__host/places")).json().catch(() => ({}));
const current = (listed.places ?? []).find((p) => p.placeId === placeId);
say(`File to upload: ${file}`);
say(`                ${(data.length / 1e6).toFixed(1)} MB, ${head.startsWith("<roblox!") ? ".rbxl" : ".rbxlx"}, fingerprint ${sha(data)}`);
if (current) {
  say(`On the site now: "${current.name}" (place ${placeId}), ${(current.size / 1e6).toFixed(1)} MB, ${current.listed ? "listed" : "hidden"}, ${current.maxPlayers} players x ${current.maxServers ?? 1} server(s)${current.nameTags ? ", name tags on" : ""}${(listed.adult ?? []).includes(placeId) ? ", 18+" : ""}`);
  say("It will keep that name, those limits, hidden or listed, and name tags; 18+ is left as it is.");
} else say(`The site has no place ${placeId} yet: this adds it with the default settings (admin panel > Places to change them).`);
if (!flag("--yes")) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question("\nUpload it to the live site now? Type y and press Enter: ")).trim().toLowerCase();
  rl.close();
  if (answer !== "y") fail("not uploaded (you didn't type y).");
}

// A copy of what is there first.
let backup = null;
if (current) {
  const old = await call(`/__host/place/${placeId}`);
  if (old.ok) {
    mkdirSync(join(HERE, "backups"), { recursive: true });
    backup = join(HERE, "backups", `Goat-on-site-${new Date().toISOString().replace(/[:.]/g, "-")}.rbxl`);
    writeFileSync(backup, Buffer.from(await old.arrayBuffer()));
    say(`\nSaved what the site had to ${backup}`);
  }
}

say(`\nSending ${(data.length / 1e6).toFixed(1)} MB ...`);
const query = new URLSearchParams({ name: current?.name ?? `Place ${placeId}`, genre: current?.genre ?? "Game", max: String(current?.maxPlayers ?? 12), servers: String(current?.maxServers ?? 1) });
const put = await call(`/__host/place/${placeId}?${query}`, { method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: data });
const answer = await put.json().catch(() => ({}));
if (!put.ok) fail(`the site refused it: ${answer.error ?? `HTTP ${put.status}`}`);

// An upload lists the game again and drops its name tags switch: put them back.
if (current && (current.listed === false || current.nameTags)) {
  const restore = await call("/__host/place", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ placeId, listed: current.listed !== false, nameTags: Boolean(current.nameTags) }) });
  if (!restore.ok) say(`Uploaded, but putting the ${current.listed === false ? "hidden " : ""}${current.nameTags ? "name tags " : ""}setting back failed (HTTP ${restore.status}): check admin panel > Places.`);
}

// Is what the site has now what was sent?
const back = await call(`/__host/place/${placeId}`);
const same = back.ok && sha(Buffer.from(await back.arrayBuffer())) === sha(data);
say(same ? "\nDone: the site has your file." : "\nUploaded, but the site's copy doesn't match what was sent. Run it again.");
say("Now restart Host Online on the PC that hosts the game: it downloads the new file by itself.");
if (backup) say(`To undo: upload ${backup} the same way (drag it onto "Upload Goat.bat").`);
process.exit(same ? 0 : 1);
