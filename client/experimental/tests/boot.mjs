// The built client itself (client/web/lite/app.js) on its page, without a server: up to asking for one, and then a small made-up game (a floor, two
// players, loose parts, menus, a script) played for a few seconds. Whatever fails anywhere in the frame is told.
//   node client/experimental/build.mjs && node client/experimental/tests/boot.mjs [show]
import { createServer } from "node:http"; import { readFileSync, readdirSync, existsSync, statSync } from "node:fs"; import { clientBytecode } from "../../../server/gameserver/script-codec.mjs"; import { fileURLToPath } from "node:url"; import { createRequire } from "node:module";
const root = fileURLToPath(new URL("../../../", import.meta.url)), { chromium } = createRequire(import.meta.url)("playwright"), TYPES = { js: "text/javascript", wasm: "application/wasm", json: "application/json", html: "text/html" };
let asked = 0;
const server = createServer((q, a) => {
  const u = decodeURIComponent(new URL(q.url, "http://x").pathname), f = root + (/^\/lite\/\d+$/.test(u) ? "client/web/lite/index.html" : u.startsWith("/webclient/") ? "client/engine" + u : (/^\/(portal|branding|coming-soon)\//.test(u) ? "website/public" : "client/web") + u);
  if (existsSync(f) && statSync(f).isFile()) { a.setHeader("content-type", TYPES[f.split(".").pop()] ?? "application/octet-stream"); a.end(readFileSync(f)); return; }
  if (!/\.(ico|png|otf|ttf)$/.test(u)) asked++;
  a.statusCode = 503; a.setHeader("content-type", "application/json"); a.end('{"message":"no servers in this test"}');
}).listen(0);
const browser = await chromium.launch(); let bad = 0; const wrong = (...m) => { bad++; console.log(...m); };
await Promise.all([{ viewport: { width: 1280, height: 720 } }, { viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true }].map(async (o) => {
  const p = await (await browser.newContext(o)).newPage(), at = Date.now(), who = o.hasTouch ? "phone" : "computer"; p.on("pageerror", (e) => wrong(who, "error:", e.stack.split("\n").slice(0, 4).join(" | ")));
  const said = []; await p.exposeFunction("told", (t) => said.push(`${Date.now() - at} ms: ${t}`)); await p.addInitScript(() => addEventListener("DOMContentLoaded", () => { const s = document.getElementById("status"); window.told(s.textContent); new MutationObserver(() => window.told(s.textContent)).observe(s, { childList: true, characterData: true, subtree: true }); }));
  await p.goto(`http://127.0.0.1:${server.address().port}/lite/1`); await p.waitForFunction(() => !document.getElementById("again").hidden, null, { timeout: 15000 }).catch(() => wrong(who, "never got to an answer"));
  if (process.argv[2]) console.log(who, said.join("  ->  "));
  if (!said.some((t) => /Asking for a server/.test(t))) wrong(who, "never asked for a server; it said:", said.join("  ->  "));
  await p.evaluate(() => { const { core } = window.__lite; if (!core || !window.__lite.gui || !window.__lite.input) throw new Error("not everything was made"); core.menu(); core.settings(); core.menu(false); core.list(); core.backpack(); }).catch((e) => wrong(who, e.message.split("\n").slice(0, 3).join(" | ")));
}));
if (!asked) wrong("no server was asked for");

// ---- the made-up game ---------------------------------------------------------------
const folder = root + "server/gameserver/schema/", file = readdirSync(folder).find((n) => /1ef59424f70d4932.*\.bin$/.test(n)), schema = readFileSync(folder + file), head = Buffer.alloc(4); head.writeUInt32LE(schema.length);
const SCRIPT = `local me = game.Players.LocalPlayer
local gui = me:WaitForChild("PlayerGui"):WaitForChild("Screen")
gui.Panel.Title.Text = "from a script"
gui.Panel.Go.Activated:Connect(function() gui.Panel.Title.Text = "pressed" end)
local n = 0
game:GetService("RunService").RenderStepped:Connect(function() n += 1; gui.Panel.Count.Text = tostring(n); gui.Panel.Go.Position = UDim2.fromOffset(10 + n % 5, 40) end)
print(gui.Panel.AbsoluteSize, gui.Panel.List.AbsoluteCanvasSize)`;
const code = clientBytecode(SCRIPT).toString("base64"); // (as the server packs it)
const tagsCode = clientBytecode(readFileSync(root + "server/tools/client-scripts/player-tags/PlayerTags.client.luau", "utf8")).toString("base64");
const game = ([code, tagsCode]) => {
  const { world, scripts, stage } = window.__lite, at = (x, y, z) => [x, y, z, 1, 0, 0, 0, 1, 0, 0, 0, 1]; let id = 1000;
  const names = ["Workspace", "Players", "Lighting", "ReplicatedFirst", "ReplicatedStorage", "StarterGui", "StarterPlayer", "StarterPack", "SoundService", "Teams", "Chat", "TextChatService", "MaterialService"], s = Object.fromEntries(names.map((n) => { world.service(++id, n); return [n, id]; }));
  const add = (className, parent, p = {}) => { world.record(++id, className, parent, { Name: className, ...p }); return id; }, part = (parent, p) => add("Part", parent, { size: [2, 2, 2], CanCollide: true, Anchored: false, Material: 256, Color3uint8: [0.6, 0.6, 0.7], ...p });
  part(s.Workspace, { Name: "Floor", size: [400, 1, 400], CFrame: at(0, -0.5, 0), Anchored: true }); part(s.Workspace, { Name: "Wall", size: [40, 20, 1], CFrame: at(0, 10, -30), Anchored: true, Material: 848 });
  const lamp = part(s.Workspace, { Name: "Lamp", CFrame: at(10, 9, 0), Anchored: true, Material: 288 }); add("PointLight", lamp, { Range: 20, Brightness: 2, Enabled: true }); add("Fire", lamp, { Enabled: true });
  for (let n = 0; n < 6; n++) part(s.Workspace, { Name: "Loose" + n, CFrame: at(6 + (n % 2), 5 + n * 3, 4) });
  const door = part(s.Workspace, { Name: "Door", CFrame: at(-8, 6, 0) }), post = part(s.Workspace, { Name: "Post", CFrame: at(-8, 10, 0), Anchored: true }); add("RopeConstraint", s.Workspace, { Attachment0: add("Attachment", door, { CFrame: at(0, 1, 0) }), Attachment1: add("Attachment", post, { CFrame: at(0, -1, 0) }), Length: 5, Visible: true, Enabled: true });
  const people = [["local", 1, 0], ["Bunny", 2, 8]].map(([name, user, x]) => {
    const model = add("Model", s.Workspace, { Name: name }), body = (n, size, y, dx = 0) => part(model, { Name: n, size, CFrame: at(x + dx, y, 0), CanCollide: n !== "HumanoidRootPart", Transparency: n === "HumanoidRootPart" ? 1 : 0 });
    add("Humanoid", model, { Health_XML: 100, MaxHealth: 100, WalkSpeed: 16, JumpPower: 50 }); const r = body("HumanoidRootPart", [2, 2, 1], 3), t = body("Torso", [2, 2, 1], 3), h = body("Head", [2, 1, 1], 4.5), arms = [body("Left Arm", [1, 2, 1], 3, -1.5), body("Right Arm", [1, 2, 1], 3, 1.5), body("Left Leg", [1, 2, 1], 1, -0.5), body("Right Leg", [1, 2, 1], 1, 0.5)];
    const joint = (n, a, b, c0, c1) => add("Motor6D", a, { Name: n, Part0: a, Part1: b, C0: at(...c0), C1: at(...c1) }); joint("RootJoint", r, t, [0, 0, 0], [0, 0, 0]); joint("Neck", t, h, [0, 1, 0], [0, -0.5, 0]); ["Left Shoulder", "Right Shoulder", "Left Hip", "Right Hip"].forEach((n, k) => joint(n, t, arms[k], [[-1.5, 0, 0], [1.5, 0, 0], [-0.5, -1, 0], [0.5, -1, 0]][k], [0, k > 1 ? 1 : 0, 0]));
    const player = add("Player", s.Players, { Name: name, DisplayName: name, UserId: user, Character: model, Neutral: true }), stats = add("Folder", player, { Name: "leaderstats" }); add("IntValue", stats, { Name: "Minutes", Value: 1234 * user });
    return player;
  });
  const gui = add("PlayerGui", people[0]), screen = add("ScreenGui", gui, { Name: "Screen", Enabled: true }), box = (x, y, w, h) => ({ Position: [[0, x], [0, y]], Size: [[0, w], [0, h]] });
  const panel = add("Frame", screen, { Name: "Panel", ...box(420, 40, 220, 300), Visible: true, BackgroundColor3: [0.1, 0.1, 0.1] }); for (const [n, y] of [["Title", 0], ["Count", 80]]) add("TextLabel", panel, { Name: n, ...box(10, y, 200, 30), Visible: true, Text: n, TextSize: 20 }); add("TextButton", panel, { Name: "Go", ...box(10, 40, 100, 30), Visible: true, Text: "Go", TextSize: 20, Active: true });
  const list = add("ScrollingFrame", panel, { Name: "List", ...box(10, 120, 200, 100), Visible: true, CanvasSize: [[0, 0], [0, 400]], ScrollingEnabled: true }); for (let n = 0; n < 8; n++) add("TextLabel", list, { Name: "Row" + n, ...box(0, n * 50, 180, 40), Visible: true, Text: "Row " + n, TextSize: 16 });
  add("PlayerScripts", people[0]); add("Backpack", people[0]);
  window.addScript = (schema) => { schema.shared.set("made-up", Uint8Array.from(atob(code), (c) => c.charCodeAt(0))); add("LocalScript", gui, { Name: "Test", Source: "made-up" }); world.arrived(); };
  // The server's name tags (tags.js draws them; luau/tags.luau has the button, made like the game's own).
  const mine = [...world.byId.values()].find((i) => i.className === "PlayerScripts").id;
  window.addTags = (schema) => { add("TextButton", add("ScreenGui", gui, { Name: "Settings", Enabled: true }), { Name: "Teleport", ...box(300, 5, 60, 20), Visible: true, Text: "Teleports", TextSize: 12 }); add("Folder", mine, { Name: "GuiClickRelay" });
    schema.shared.set("tags", Uint8Array.from(atob(tagsCode), (c) => c.charCodeAt(0))); add("LocalScript", mine, { Name: "PlayerTags", Source: "tags" }); world.arrived(); };
  window.leave = () => { const it = [...world.services.get("Players").children].find((c) => c.p.Name === "Bunny"); world.drop(it); };
  world.done(12);
};
await Promise.all([{ viewport: { width: 1280, height: 720 } }, { viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true }].map(async (o) => {
  const who = o.hasTouch ? "phone" : "computer", p = await (await browser.newContext(o)).newPage(); p.setDefaultTimeout(20000); p.on("pageerror", (e) => wrong(who, "error:", e.stack.split("\n").slice(0, 4).join(" | ")));
  const lines = []; p.on("console", (m) => { const t = m.text(); lines.push(t); if (/^drawing: |^\[scripts\]|^packet |^\[error\]|Error:/.test(t)) wrong(who, t.slice(0, 500)); });
  await p.addInitScript(() => { window.__liteReplay = { url: "/recorded", userId: 1 }; });
  await p.route("**/recorded", async (r) => { await p.evaluate(game, [code, tagsCode]); await r.fulfill({ body: Buffer.concat([head, schema]) }); });
  await p.goto(`http://127.0.0.1:${server.address().port}/lite/1?log`);
  const got = await p.waitForFunction(() => window.__lite.playing, null, { timeout: 25000 }).then(() => true, () => false); if (!got) { wrong(who, "never came into the game; it says:", await p.locator("#status").textContent()); if (process.argv[2]) console.log(lines.slice(0, 20).join("\n")); return; }
  const seen = (f) => p.evaluate(f), told = []; await seen(() => window.addScript(window.__lite.scripts.schema)); await p.waitForTimeout(6000);
  const text = (n) => seen(`[...document.querySelectorAll("#gui *")].some((e) => e.children.length === 0 && e.textContent === ${JSON.stringify(n)})`);
  if (!(await text("from a script"))) wrong(who, "the script didn't change the menu");
  const y = await seen(() => { const { world, stage } = window.__lite, l = [...world.workspace.children].find((c) => c.p.Name === "Loose5"); return (stage.frame(l) ?? l.p.CFrame)[1]; }); if (!(y < 17)) wrong(who, "loose parts don't fall:", y); else told.push(`the top box fell from 20 to ${y.toFixed(1)}`);
  // Walking, pressing the game's button, the Roblox menu.
  const from = await seen(() => window.__lite.walker.p.toArray()); if (o.hasTouch) { const c = await p.context().newCDPSession(p), to = (type, x, y2) => c.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y: y2 }] }); await to("touchStart", 60, 340); await to("touchMove", 60, 300); await p.waitForTimeout(900); await to("touchEnd"); } else { await p.keyboard.down("s"); await p.waitForTimeout(900); await p.keyboard.up("s"); }
  const now = await seen(() => window.__lite.walker.p.toArray()), went = Math.hypot(now[0] - from[0], now[2] - from[2]); if (!(went > 3)) wrong(who, "can't walk:", went); else told.push(`walked ${went.toFixed(1)}`);
  const [bx, by] = await seen(() => { const r = [...document.querySelectorAll("#gui *")].find((e) => e.children.length === 0 && e.textContent === "Go").getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }); await (o.hasTouch ? p.touchscreen.tap(bx, by) : p.mouse.click(bx, by)); await p.waitForTimeout(400); if (!(await text("pressed"))) wrong(who, "the game's button doesn't work");
  if (!o.hasTouch) { told.push(await p.locator(".players").innerText().then((t) => t.replace(/\s+/g, " "))); await p.keyboard.press("Escape"); } else await p.locator(".logo").tap();
  if (!(await p.locator(".menu nav").isVisible())) wrong(who, "the Roblox menu doesn't open"); await p.locator(".menu .resume").click(); await p.waitForTimeout(400);
  const tag = () => seen(() => { const e = [...document.querySelectorAll("#gui > .g > div")].find((e) => !e.of && e.textContent.startsWith("Bunny")); return !e ? "none" : e.getClientRects().length ? "shown" : "hidden"; });
  await seen(() => { window.addTags(window.__lite.scripts.schema); const { stage, world } = window.__lite; stage.option("stats", true); stage.core.stats(); const bunny = [...world.services.get("Players").children].find((c) => c.p.Name === "Bunny"), local = world.byId.get(bunny.p.Character); window.__lite.controls.yaw = Math.atan2(window.__lite.walker.p.x - 8, window.__lite.walker.p.z); void local; });
  if (!(await p.waitForFunction(() => [...document.querySelectorAll("#gui > .g > div")].some((e) => !e.of && e.textContent.startsWith("Bunny") && e.getClientRects().length), null, { timeout: 8000 }).then(() => true, () => false))) wrong(who, "no name tag:", await tag());
  const toggle = () => seen(() => { const b = [...document.querySelectorAll("#gui *")].find((e) => e.children.length === 0 && /^Tags: /.test(e.textContent)); const r = b?.getBoundingClientRect(); return r ? [r.x + r.width / 2, r.y + r.height / 2, b.textContent] : null; });
  const button = await toggle(); if (!button || button[2] !== "Tags: On") wrong(who, "no button for the tags:", button); else { await (o.hasTouch ? p.touchscreen.tap(button[0], button[1]) : p.mouse.click(button[0], button[1])); await p.waitForTimeout(500); if ((await tag()) !== "hidden" || (await toggle())[2] !== "Tags: Off") wrong(who, "the button doesn't hide the tags:", await tag(), await toggle()); }
  await seen(() => window.leave()); await p.waitForTimeout(400); await seen(() => { [...window.__lite.world.byId.values()].find((i) => i.p.Name === "ReggieTags").p.Enabled = true; }); await p.waitForTimeout(400); if ((await tag()) !== "none") wrong(who, "somebody who left keeps a tag:", await tag());
  const numbers = await p.locator(".stats").innerText(); told.push(numbers.replaceAll("\n", " / ")); if (!/processor [\d.]+ ms a frame/.test(numbers) || !/scripts [\d.]+/.test(numbers)) wrong(who, "the numbers don't tell where the time goes:", numbers);
  const drew = await seen(() => ({ calls: window.__lite.renderer.info.render.calls, errors: [...window.__lite.scripts.errors.keys?.() ?? []].slice(0, 5) })); if (drew.errors.length) wrong(who, "script errors:", JSON.stringify(drew.errors).slice(0, 400));
  // Made bigger and smaller, as the server's Model:ScaleTo tells it: the feet stay on the floor (its top is at 0).
  let big = 1; for (const size of [1.2, 0.8, 1]) {
    await seen(`(() => { const by = ${size / big}, { world, me, stage } = window.__lite, rig = me.rig, at = stage.frame(rig.root), stack = [...rig.model.children];
      while (stack.length) { const i = stack.pop(), p = i.p; stack.push(...(i.children ?? [])); if (p.size) { const c = stage.frame(i); world.put(i, "size", p.size.map((v) => v * by)); world.put(i, "CFrame", [...c.slice(0, 3).map((v, n) => at[n] + (v - at[n]) * by), ...c.slice(3)]); }
        for (const n of ["C0", "C1"]) if (p[n]) world.put(i, n, [...p[n].slice(0, 3).map((v) => v * by), ...p[n].slice(3)]); } })()`); big = size; await p.waitForTimeout(1500);
    const feet = await seen(() => { const { me, stage } = window.__lite; return [...me.rig.model.children].filter((c) => / Leg$/.test(c.p.Name)).map((c) => stage.frame(c)[1] - c.p.size[1] / 2); }); if (feet.length !== 2 || feet.some((y) => Math.abs(y) > 0.12)) wrong(who, `${size} times as big, the feet are not on the floor:`, feet); else told.push(`feet at ${feet[0].toFixed(2)} when ${size}`);
  }
  if (process.argv[2]) { console.log(who, told.join("; "), JSON.stringify(drew)); await p.screenshot({ path: `${process.argv[3] ?? "/tmp"}/boot-${who}.png` }); }
}));
console.log(bad ? `${bad} wrong` : "all good"); await browser.close(); server.close(); process.exit(bad ? 1 : 0);
