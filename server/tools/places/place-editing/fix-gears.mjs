// Turns gears off in GOATED(ECH)'s accessory menu, in the site's current file ("Fix Gears.bat").
//
// The menu's boxes send an item's id to ServerScriptService's ServerHandler, which put whatever came back on the character: a gear, or a
// model with scripts in it. Now it takes clothes, T-shirts, faces and accessories only, and takes any tool or script out of those.
//
// It gets the file the site has now, changes that one script (tools/places/patch-sources.mjs: nothing is written unless it is found
// exactly once), and hands the result to upload.mjs, which asks first and keeps a backup. A Goat.rbxl of yours is not touched.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const OLD = `				FoundObj = model:GetChildren()[1]
				if FoundObj then FoundObj.Parent = chr end
				model:Destroy()
`;
const NEW = `				FoundObj = model:GetChildren()[1]
				-- reggie: only what is worn (a gear's id, or a model with scripts in it, was put on the character too)
				if FoundObj and not (FoundObj:IsA("Accoutrement") or FoundObj:IsA("Clothing") or FoundObj:IsA("ShirtGraphic") or FoundObj:IsA("Decal")) then FoundObj = nil end
				if FoundObj then
					for _, d in ipairs(FoundObj:GetDescendants()) do
						if d:IsA("LuaSourceContainer") or d:IsA("Tool") or d:IsA("HopperBin") then d:Destroy() end
					end
					FoundObj.Parent = chr
				end
				model:Destroy()
`;
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\n/g, "\\r?\\n");
export const RULES = [{ why: "gears are off in the accessory menu", select: "CatalogEvent\\.OnServerEvent:Connect\\([\\s\\S]*InsertService\\.LoadAsset", expect: 1,
  cuts: [{ pattern: escaped(OLD), with: NEW }] }];

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const HERE = dirname(fileURLToPath(import.meta.url));
  const stop = (text) => { console.log(`\nStopped: ${text}`); process.exit(1); };
  // The install folder: this one, or the one "Goat Editing" is in.
  const ROOT = [process.env.REGGIE_ROOT, HERE, join(HERE, "..")].filter(Boolean).map((p) => resolve(p)).find((p) => existsSync(join(p, "..", "website", "site.json")));
  if (!ROOT) stop("put Fix Gears.bat and fix-gears.mjs in the install folder, next to Host Online.bat.");
  const keyFile = process.env.HOST_KEY_FILE || join(ROOT, "cloudflare-host-key.txt");
  if (!existsSync(keyFile)) stop(`cloudflare-host-key.txt isn't in ${ROOT}.`);
  const patcher = join(ROOT, "tools", "places", "patch-sources.mjs");
  const uploader = [join(ROOT, "Goat Editing", "upload.mjs"), join(ROOT, "tools", "places", "place-editing", "upload.mjs")].find((p) => existsSync(p));
  if (!existsSync(patcher) || !uploader) stop(`${ROOT} hasn't got tools\\places. Let Host Online update itself first.`);
  const site = (process.env.PUBLIC_ORIGIN || JSON.parse(readFileSync(join(ROOT, "..", "website", "site.json"), "utf8")).url).replace(/\/+$/, "");
  const work = mkdtempSync(join(tmpdir(), "fix-gears-"));
  process.on("exit", () => rmSync(work, { recursive: true, force: true }));
  console.log(`Getting the current game from ${site} (about 85 MB) ...`);
  const response = await fetch(`${site}/__host/place/1`, { headers: { "X-Reggie-Key": readFileSync(keyFile, "utf8").trim() } }).catch((error) => stop(`can't reach the site (${error.message}).`));
  if (!response.ok) stop(response.status === 403 ? "the site didn't accept this PC's host key." : `the site answered HTTP ${response.status}.`);
  const before = join(work, "before.rbxl"), after = join(work, "Goat-no-gears.rbxl"), rules = join(work, "rules.json");
  writeFileSync(before, Buffer.from(await response.arrayBuffer()));
  writeFileSync(rules, JSON.stringify(RULES));
  console.log("Changing the accessory menu's script ...");
  const patched = spawnSync(process.execPath, [patcher, before, after, rules], { encoding: "utf8" });
  if (patched.status !== 0) stop(/a cut matched 0 times/.test(patched.stderr) ? "that script is not as expected: it is fixed already, or was changed since. Nothing was uploaded." : `the script could not be changed. Nothing was uploaded.\n${patched.stderr}`);
  console.log(patched.stdout);
  const sent = spawnSync(process.execPath, [uploader, after, ...process.argv.slice(2)], { stdio: "inherit", env: { ...process.env, REGGIE_ROOT: ROOT } });
  if (sent.status === 0) console.log("\nLast step: type  update now  in the Host Online window. Gears are off once the game servers are back.");
  process.exitCode = sent.status ?? 1;
}
