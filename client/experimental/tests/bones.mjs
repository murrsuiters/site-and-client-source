// Meshes that scripts bend by their bones, many at once, in the built client
// with a made-up map: ropes that fly, stick to what they meet and go along
// with it. No game server, nothing recorded.
//   node client/experimental/build.mjs && node client/experimental/tests/bones.mjs
import { createServer } from "node:http";
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { clientBytecode } from "../../../server/gameserver/script-codec.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url)), { chromium } = createRequire(import.meta.url)("playwright");
const TYPES = { js: "text/javascript", wasm: "application/wasm", json: "application/json", html: "text/html" };
/** A tube of 10 studs along y with six bones, in three levels of detail, as a mesh file (version 4.01). */
function tube() {
  const spots = [], pulls = [], faces = [], starts = [0], BONES = 6;
  for (const [rings, round] of [[60, 24], [40, 16], [12, 8]]) {
    const first = spots.length;
    for (let a = 0; a <= rings; a++) for (let b = 0; b < round; b++) { const y = a / rings, t = (b / round) * 2 * Math.PI, at = y * (BONES - 1), k = Math.min(BONES - 2, Math.floor(at)), w = Math.round((at - k) * 255); spots.push([Math.cos(t) * 0.5, y * 10 - 5, Math.sin(t) * 0.5, Math.cos(t), 0, Math.sin(t), b / round, y]); pulls.push([k, k + 1, 0, 0, 255 - w, w, 0, 0]); }
    for (let a = 0; a < rings; a++) for (let b = 0; b < round; b++) { const p = first + a * round + b, q = first + a * round + ((b + 1) % round); faces.push([p, p + round, q], [q, p + round, q + round]); }
    starts.push(faces.length);
  }
  const names = Buffer.from(Array.from({ length: BONES }, (_, k) => `B${k}\0`).join("")), head = Buffer.alloc(24), v = Buffer.alloc(spots.length * 40), f = Buffer.alloc(faces.length * 12), l = Buffer.alloc(16), bones = Buffer.alloc(BONES * 60), set = Buffer.alloc(72, 0xff);
  head.writeUInt16LE(24, 0); head.writeUInt32LE(spots.length, 4); head.writeUInt32LE(faces.length, 8); head.writeUInt16LE(4, 12); head.writeUInt16LE(BONES, 14); head.writeUInt32LE(names.length, 16); head.writeUInt16LE(1, 20); head[22] = 1;
  spots.forEach((s, i) => s.forEach((n, k) => v.writeFloatLE(n, i * 40 + k * 4))); faces.forEach((t, i) => t.forEach((n, k) => f.writeUInt32LE(n, i * 12 + k * 4))); starts.forEach((n, i) => l.writeUInt32LE(n, i * 4));
  for (let k = 0; k < BONES; k++) { const o = k * 60; bones.writeUInt32LE(k * 3, o); bones.writeUInt16LE(0xffff, o + 4); bones.writeUInt16LE(0xffff, o + 6); [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, k * 2 - 5, 0].forEach((n, i) => bones.writeFloatLE(n, o + 12 + i * 4)); }
  [0, faces.length, 0, spots.length, BONES].forEach((n, i) => set.writeUInt32LE(n, i * 4)); for (let k = 0; k < BONES; k++) set.writeUInt16LE(k, 20 + k * 2);
  return Buffer.concat([Buffer.from("version 4.01\n"), head, v, Buffer.from(pulls.flat()), f, l, bones, names, set]);
}
const MESH = tube();
const server = createServer((q, a) => {
  const u = decodeURIComponent(new URL(q.url, "http://x").pathname), f = root + (/^\/lite\/\d+$/.test(u) ? "client/web/lite/index.html" : u.startsWith("/webclient/") ? "client/engine" + u : (/^\/(portal|branding|coming-soon)\//.test(u) ? "website/public" : "client/web") + u);
  if (/id=77$/.test(q.url)) { a.end(MESH); return; }
  if (existsSync(f) && statSync(f).isFile()) { a.setHeader("content-type", TYPES[f.split(".").pop()] ?? "application/octet-stream"); a.end(readFileSync(f)); return; }
  a.statusCode = 503; a.end("{}");
}).listen(0);
const folder = root + "server/gameserver/schema/", schema = readFileSync(folder + readdirSync(folder).find((n) => /1ef59424f70d4932.*\.bin$/.test(n))), head = Buffer.alloc(4); head.writeUInt32LE(schema.length);
// (the way games do it: every bone falls by itself, a ray ahead of it; what it meets holds it, and the first thing it meets carries the part)
const code = clientBytecode(`
local rope, params, all = game.ReplicatedStorage:WaitForChild("Rope"), RaycastParams.new(), {}
params.RespectCanCollide = true
local function fly(at, v)
	local model = rope:Clone() model:ScaleTo(0.2) local part, bones = model.Tube, {} part.Anchored = true part.CFrame = CFrame.new(at)
	for k = 0, 5 do local b = part["B" .. k] b.Position = Vector3.zero bones[#bones + 1] = {b, v * (1 - k * 0.04)} end
	model.Parent = workspace all[#all + 1] = {model, part, bones, 0}
end
game:GetService("RunService").RenderStepped:Connect(function(dt)
	for _, r in all do if not r[1].Parent then continue end local last
		for _, y in r[3] do local b = y[1]
			if not y[3] then y[2] -= Vector3.yAxis * 60 * dt local by = y[2] * dt local hit = workspace:Raycast(b.WorldPosition, by, params)
				if hit then y[3] = hit.Instance
					if not r[5] then r[5] = hit.Instance local w = Instance.new("WeldConstraint") w.Part0 = part w.Part0 = r[2] w.Part1 = hit.Instance w.Parent = r[2] r[2].Anchored = false end
					b.WorldCFrame = CFrame.new(hit.Position, hit.Position + hit.Normal)
				else b.WorldPosition += by end
			end
			b.Transform = CFrame.fromOrientation(math.pi / 2, 0, 0)
			if last and (b.WorldPosition - last).Magnitude > 0.001 then b.WorldCFrame = CFrame.new(last, b.WorldPosition) + (b.WorldPosition - last) end
			if y[3] then y[4] = y[4] or y[3].CFrame:ToObjectSpace(b.WorldCFrame) b.WorldCFrame = y[3].CFrame * y[4] end
			last = b.WorldPosition
		end
	end
end)
workspace:GetAttributeChangedSignal("Go"):Connect(function() local go = workspace:GetAttribute("Go")
	if go == "many" then for k = 1, 24 do fly(Vector3.new(k % 8 * 2 - 7, 5 + k % 3, -12 + k % 5), Vector3.new(k % 7 - 3, 4, -8)) end
	elseif go == "head" then fly(workspace.Bob.Head.Position + Vector3.new(0, 3, 0), Vector3.new(0, 0, 0))
	elseif go == "lift" then fly(workspace.Lift.Position + Vector3.new(0, 3, 0), Vector3.new(0, 0, 0))
	elseif go == "up" then workspace.Lift.CFrame += Vector3.new(2, 3, 0)
	elseif go == "gone" then for _, r in all do r[1]:Destroy() end
	elseif go == "posed" then local p = rope:Clone().Tube local b = p.B2 local was = b.WorldPosition b.Transform = CFrame.new(0, 3, 0) * CFrame.Angles(1, 0, 0) workspace:SetAttribute("Same", (b.WorldPosition - was).Magnitude) workspace:SetAttribute("Bent", (b.TransformedWorldCFrame.Position - was).Magnitude) end
end)`.replace("w.Part0 = part ", "")).toString("base64");
const map = (code) => {
  const { world } = window.__lite, at = (x, y, z) => [x, y, z, 1, 0, 0, 0, 1, 0, 0, 0, 1]; let id = 1000;
  const s = Object.fromEntries(["Workspace", "Players", "Lighting", "ReplicatedFirst", "ReplicatedStorage", "StarterGui", "StarterPlayer", "StarterPack", "SoundService", "Teams", "Chat", "TextChatService", "MaterialService"].map((n) => { world.service(++id, n); return [n, id]; }));
  const add = (className, parent, p = {}) => { world.record(++id, className, parent, { Name: className, ...p }); return id; };
  add("Part", s.Workspace, { Name: "Floor", size: [200, 1, 200], CFrame: at(0, -0.5, 0), Anchored: true, CanCollide: true, CastShadow: true, Material: 256, Color3uint8: [0.7, 0.7, 0.7] });
  add("Part", s.Workspace, { Name: "Lift", size: [4, 1, 4], CFrame: at(9, 1, -8), Anchored: true, CanCollide: true, CastShadow: true, Material: 256, Color3uint8: [0.4, 0.7, 0.4] });
  const model = add("Model", s.ReplicatedStorage, { Name: "Rope", ScaleFactor: 1 }), tube = add("MeshPart", model, { Name: "Tube", size: [1, 10, 1], InitialSize: [1, 10, 1], MeshContent: "rbxassetid://77", CFrame: at(0, 0, 0), Anchored: true, CanCollide: false, CanQuery: false, Massless: true, CastShadow: true, Material: 256, Color3uint8: [0.2, 0.3, 0.8] });
  for (let k = 0; k < 6; k++) add("Bone", tube, { Name: "B" + k, CFrame: at(0, k * 2 - 5, 0) });
  for (const [name, user, x, z] of [["local", 1, 0, 4], ["Bob", 2, -9, -4]]) {
    const who = add("Model", s.Workspace, { Name: name }), body = (n, size, y) => add("Part", who, { Name: n, size, CFrame: at(x, y, z), CanCollide: true, CastShadow: true, Transparency: n === "HumanoidRootPart" ? 1 : 0, Material: 256, Color3uint8: [0.6, 0.5, 0.4] });
    add("Humanoid", who, { Health_XML: 100, MaxHealth: 100, WalkSpeed: 16, JumpPower: 50 }); const r = body("HumanoidRootPart", [2, 2, 1], 3), t = body("Torso", [2, 2, 1], 3), h = body("Head", [2, 1, 1], 4.5);
    add("Motor6D", r, { Name: "RootJoint", Part0: r, Part1: t, C0: at(0, 0, 0), C1: at(0, 0, 0) }); add("Motor6D", t, { Name: "Neck", Part0: t, Part1: h, C0: at(0, 1, 0), C1: at(0, -0.5, 0) });
    const player = add("Player", s.Players, { Name: name, DisplayName: name, UserId: user, Character: who, Neutral: true }); if (user === 1) { window.gui = add("PlayerGui", player); add("PlayerScripts", player); add("Backpack", player); }
  }
  window.addScript = () => { window.__lite.scripts.schema.shared.set("ropes", Uint8Array.from(atob(code), (c) => c.charCodeAt(0))); add("LocalScript", window.gui, { Name: "Ropes", Source: "ropes" }); world.arrived(); };
  world.done(12);
};

const browser = await chromium.launch(), p = await (await browser.newContext({ viewport: { width: 400, height: 250 } })).newPage(); let wrong = 0;
const check = (what, ok, seen) => { console.log(`${ok ? "ok  " : "BAD "} ${what}${seen === undefined ? "" : `: ${seen}`}`); if (!ok) wrong++; };
p.on("pageerror", (e) => check("no errors", false, e.message)); p.on("console", (m) => { if (/\[error\]|drawing:/.test(m.text())) check("no script errors", false, m.text().slice(0, 200)); });
await p.addInitScript(() => {
  window.__liteReplay = { url: "/recorded", userId: 1 }; const real = window.requestAnimationFrame.bind(window); let next = null, held = false, clock = 0;
  window.requestAnimationFrame = (f) => { if (!held) return real((t) => { if (held) next = f; else { clock = t; f(t); } }); next = f; return 0; };
  window.hold = () => { held = true; }; window.held = () => Boolean(next);
  window.run = async (n) => { while (n--) { const f = next; next = null; f((clock += 1000 / 60)); await new Promise((r) => setTimeout(r, 0)); } };
});
await p.route("**/recorded", async (r) => { await p.evaluate(map, code); await r.fulfill({ body: Buffer.concat([head, schema]) }); });
await p.goto(`http://127.0.0.1:${server.address().port}/lite/1?log`); await p.waitForFunction(() => window.__lite?.playing, null, { polling: 100, timeout: 25000 });
await p.evaluate(() => window.addScript()); await p.waitForTimeout(1200); await p.evaluate(() => window.hold()); await p.waitForFunction(() => window.held(), null, { polling: 50 });
const go = async (what, n) => { await p.evaluate(async ([what, n]) => { const { world, scripts } = window.__lite; scripts.attribute(world.workspace, "Go", what); await window.run(n); }, [what, n]); };
await p.evaluate(() => {
  const { world, scripts, stage, parts, links } = window.__lite, kid = (i, n) => [...i.children].find((c) => c.p.Name === n);
  window.ropes = () => [...world.workspace.children].filter((c) => c.p.Name === "Rope").map((c) => kid(c, "Tube")); window.thing = (...names) => names.reduce(kid, world.workspace);
  /** Where a rope's middle bone is, as a part sees it. */
  window.seen = (rope, part) => { const b = scripts.get(kid(rope, "B3"), "WorldCFrame").v, f = stage.frame(part), d = [b[0] - f[0], b[1] - f[1], b[2] - f[2]]; return [0, 1, 2].map((k) => f[3 + k] * d[0] + f[6 + k] * d[1] + f[9 + k] * d[2]); };
  window.state = () => ({ skins: parts.skins.size, going: parts.going.size, joints: links.ends.size, drawn: parts.drawn.size });
});
await go("posed", 2);
const posed = await p.evaluate(() => { const { scripts, world } = window.__lite, a = scripts.attributes(world.workspace); return [a.get("Same"), a.get("Bent")]; });
check("a bone's WorldPosition leaves out its Transform", posed[0] < 1e-4, posed[0]); check("TransformedWorldCFrame has it", Math.abs(posed[1] - 3) < 1e-3, posed[1]);
const before = await p.evaluate(() => window.state());

await go("head", 60); await p.waitForTimeout(500); await go(null, 5);
const stuck = await p.evaluate(async () => {
  const { stage, parts } = window.__lite, [rope] = window.ropes(), head = window.thing("Bob", "Head"), root = window.thing("Bob", "HumanoidRootPart"), was = window.seen(rope, head), hung = parts.rigOf(rope) === parts.rigOf(head); let far = 0;
  for (let k = 1; k <= 30; k++) { const c = Math.cos(k * 0.06), s = Math.sin(k * 0.06); stage.place(root, [-9 + k * 0.2, 3 + Math.sin(k / 4) * 0.2, -4, c, 0, s, 0, 1, 0, -s, 0, c]); await window.run(1); far = Math.max(far, Math.hypot(...window.seen(rope, head).map((v, i) => v - was[i]))); }
  return { was, hung, far, anchored: rope.p.Anchored };
});
check("what lands on somebody's head lies on it", Math.abs(stuck.was[1] - 0.5) < 0.05, stuck.was.map((v) => v.toFixed(2))); check("and belongs to them (WeldConstraint of a local script)", stuck.hung && stuck.anchored === false);
check("and goes along with them, turning too", stuck.far < 1e-3, stuck.far.toFixed(5));

await go("lift", 60);
const lifted = await p.evaluate(async () => { const { stage, scripts, world } = window.__lite, rope = window.ropes().at(-1), a = stage.frame(rope).slice(0, 3); scripts.attribute(world.workspace, "Go", "up"); await window.run(3); return stage.frame(rope).slice(0, 3).map((v, i) => v - a[i]); });
check("an anchored part a script moves takes along what is welded to it", Math.hypot(lifted[0] - 2, lifted[1] - 3, lifted[2]) < 1e-3, lifted.map((v) => v.toFixed(3)));

await go("many", 70); await p.waitForTimeout(2300); await go(null, 5); await p.waitForTimeout(600); await go(null, 10);
const many = await p.evaluate(async () => {
  const { parts, renderer } = window.__lite, own = [...parts.batches.values()].filter((b) => b.bends), levels = [...parts.skins].map((s) => s.item.level); let redone = 0;
  for (const s of parts.skins) { const f = s.update; s.update = function () { const r = f.call(this); if (r) redone++; return r; }; }
  await window.run(5); const V = parts.eye.constructor, ball = [...parts.skins].map((s) => s.r);
  // Every bone's own place has to be inside the ball that says where a rope is.
  let out = 0; for (const s of parts.skins) { const c = s.at.clone().applyMatrix4(s.item.matrix); for (const b of s.part.children) if (b.className === "Bone") { const at = new V(...window.__lite.scripts.get(b, "WorldCFrame").v.slice(0, 3)); out = Math.max(out, at.distanceTo(c) - s.r); } }
  return { ropes: parts.skins.size, batches: own.length, coarse: levels.filter(Boolean).length, redone, big: Math.max(...ball), out, going: parts.going.size };
});
check("26 ropes of one mesh are drawn together", many.ropes === 26 && many.batches <= 6, `${many.batches} batches`); check("small on the screen, with fewer triangles", many.coarse >= 20, many.coarse);
check("lying still they cost nothing", many.redone === 0 && many.going === 0, `${many.redone} redone, ${many.going} going`); check("it is known how far they reach", many.big < 8 && many.out < 0.01, `${many.big.toFixed(2)} studs, ${many.out.toFixed(3)} out`);
await go("gone", 5); await p.waitForTimeout(2300); await go(null, 5); const after = await p.evaluate(() => window.state());
check("nothing is left of them", JSON.stringify(after) === JSON.stringify(before), JSON.stringify(after));
await browser.close(); server.close(); console.log(wrong ? `${wrong} WRONG` : "all good"); process.exit(wrong ? 1 : 0);
