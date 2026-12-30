// Light that keeps up: something is moved, one frame is drawn, and that picture has to be the one that is still there half a second later. The built client on a made-up map, no server.
//   node client/experimental/build.mjs && node client/experimental/tests/light.mjs [folder for its pictures as plain bytes]
import { createServer } from "node:http"; import { readFileSync, writeFileSync, readdirSync, existsSync, statSync } from "node:fs"; import { fileURLToPath } from "node:url"; import { createRequire } from "node:module";
const root = fileURLToPath(new URL("../../../", import.meta.url)), { chromium } = createRequire(import.meta.url)("playwright"), TYPES = { js: "text/javascript", wasm: "application/wasm", json: "application/json", html: "text/html" };
const server = createServer((q, a) => {
  const u = decodeURIComponent(new URL(q.url, "http://x").pathname), f = root + (/^\/lite\/\d+$/.test(u) ? "client/web/lite/index.html" : u.startsWith("/webclient/") ? "client/engine" + u : (/^\/(portal|branding|coming-soon)\//.test(u) ? "website/public" : "client/web") + u);
  if (existsSync(f) && statSync(f).isFile()) { a.setHeader("content-type", TYPES[f.split(".").pop()] ?? "application/octet-stream"); a.end(readFileSync(f)); return; }
  a.statusCode = 503; a.end("{}");
}).listen(0);
const folder = root + "server/gameserver/schema/", schema = readFileSync(folder + readdirSync(folder).find((n) => /1ef59424f70d4932.*\.bin$/.test(n))), head = Buffer.alloc(4); head.writeUInt32LE(schema.length);
const map = (hour) => {
  const { world } = window.__lite, at = (x, y, z) => [x, y, z, 1, 0, 0, 0, 1, 0, 0, 0, 1]; let id = 1000;
  const s = Object.fromEntries(["Workspace", "Players", "Lighting", "ReplicatedFirst", "ReplicatedStorage", "StarterGui", "StarterPlayer", "StarterPack", "SoundService", "Teams", "Chat", "TextChatService", "MaterialService"].map((n) => { world.service(++id, n); return [n, id]; }));
  const add = (className, parent, p = {}) => { world.record(++id, className, parent, { Name: className, ...p }); return id; }, part = (Name, size, x, y, z, colour, more = {}) => add("Part", s.Workspace, { Name, size, CFrame: at(x, y, z), Anchored: true, CanCollide: true, CastShadow: true, Material: 272, Color3uint8: colour, ...more });
  Object.assign(world.get?.(s.Lighting)?.p ?? [...world.services.values()].find((i) => i.className === "Lighting").p, { ClockTime: hour, TimeOfDay: `${hour}:00:00`, Brightness: 2, Ambient: [0.25, 0.25, 0.3], OutdoorAmbient: [0.45, 0.45, 0.5], GlobalShadows: true, GeographicLatitude: 20, EnvironmentDiffuseScale: 0.5, EnvironmentSpecularScale: 0.5, Technology: 4 });
  part("Floor", [400, 1, 400], 0, -0.5, 0, [170, 170, 160]); part("Wall", [30, 14, 1], 0, 7, -12, [190, 120, 90]); part("Step", [8, 1, 4], 6, 0.5, -8, [90, 130, 190]); part("Post", [1, 9, 1], -7, 4.5, -6, [220, 220, 220]);
  part("Glass", [4, 4, 0.4], 9, 2, -4, [120, 220, 160], { Material: 1568, Transparency: 0.5 }); part("Glow", [1, 1, 1], -10, 0.5, -3, [255, 90, 60], { Material: 288 }); part("Veil", [3, 3, 0.2], -4, 1.5, -9, [60, 90, 220], { Transparency: 0.4 });
  add("PointLight", part("Lamp", [0.6, 0.6, 0.6], 4, 5, -9, [255, 240, 200]), { Range: 14, Brightness: 1.5, Enabled: true, Color: [1, 0.8, 0.5], Shadows: true });
  part("Mover", [2, 2, 2], 2, 1, -5, [90, 200, 90]); part("Head", [1.2, 1.2, 1.2], 2, 2.6, -5, [90, 200, 90]);
  const model = add("Model", s.Workspace, { Name: "local" }); add("Humanoid", model, { Health_XML: 100, MaxHealth: 100, WalkSpeed: 16, JumpPower: 50 });
  world.record(++id, "Part", model, { Name: "HumanoidRootPart", size: [2, 2, 1], CFrame: at(0, 3, 4), CanCollide: true, Transparency: 1, Material: 256, Color3uint8: [1, 1, 1] }); world.record(++id, "Part", model, { Name: "Head", size: [2, 1, 1], CFrame: at(0, 4.5, 4), Transparency: 1, Material: 256, Color3uint8: [1, 1, 1] });
  const me = add("Player", s.Players, { Name: "local", DisplayName: "local", UserId: 1, Character: model, Neutral: true }); add("PlayerGui", me); add("PlayerScripts", me); add("Backpack", me);
  world.done(12);
};
const browser = await chromium.launch(), only = process.env.ONLY; let bad = 0;
await Promise.all([["computer", 14, { viewport: { width: 400, height: 250 } }], ["night", 0, { viewport: { width: 400, height: 250 } }], ["low", 14, { viewport: { width: 400, height: 250 } }], ["low night", 0, { viewport: { width: 400, height: 250 } }], ["phone", 9, { viewport: { width: 400, height: 250 }, hasTouch: true, isMobile: true }]].filter(([who]) => !only || who === only).map(async ([who, hour, o]) => {
  const p = await (await browser.newContext(o)).newPage(); p.setDefaultTimeout(25000); p.on("pageerror", (e) => { bad++; console.log(who, "error:", e.stack.split("\n").slice(0, 3).join(" | ")); }); p.on("console", (m) => { if (/^drawing: |Error:|WebGL: |THREE/.test(m.text()) && !/KHR_parallel_shader_compile/.test(m.text())) { bad++; console.log(who, m.text().slice(0, 600)); } });
  if (who.startsWith("low")) await p.addInitScript(() => localStorage.setItem("lite-low", "1"));
  await p.addInitScript(() => {
    window.__liteReplay = { url: "/recorded", userId: 1 }; const real = window.requestAnimationFrame.bind(window); let next = null, held = false, clock = 0;
    window.requestAnimationFrame = (f) => { if (!held) return real((t) => { if (held) next = f; else { clock = t; f(t); } }); next = f; return 0; };
    window.hold = () => { held = true; }; window.held = () => Boolean(next);
    window.tick = (n = 1) => { while (n--) { const f = next; next = null; f((clock += 1000 / 60)); } };
    window.shot = () => { const { renderer } = window.__lite, gl = renderer.getContext(), { width: w, height: h } = renderer.domElement, out = new Uint8Array(w * h * 4); renderer.setRenderTarget(null); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, out); return { w, h, out }; };
    window.far = (a, b) => { let most = 0, many = 0; for (let i = 0; i < a.out.length; i++) { const d = Math.abs(a.out[i] - b.out[i]); if (d > most) most = d; if (d > 6) many++; } return { most, many }; };
  });
  await p.route("**/recorded", async (r) => { await p.evaluate(map, hour); await r.fulfill({ body: Buffer.concat([head, schema]) }); });
  await p.goto(`http://127.0.0.1:${server.address().port}/lite/1`); await p.waitForFunction(() => window.__lite?.playing, null, { polling: 100 }); await p.waitForFunction(() => window.__lite.heavens.uniforms.boxed.value === 1, null, { polling: 100 }); await p.waitForTimeout(300); await p.evaluate(() => window.hold()); await p.waitForFunction(() => window.held(), null, { polling: 50 });
  const got = await p.evaluate(() => {
    const { world, parts } = window.__lite, of = (n) => [...world.workspace.children].find((c) => c.p.Name === n), move = (n, x, y, z) => { const e = of(n), c = [...e.p.CFrame]; c[0] += x; c[1] += y; c[2] += z; e.p.CFrame = c; parts.move(e); };
    window.__lite.heavens.stars.mesh.removeFromParent(); // (they twinkle)
    window.tick(44); const first = window.shot(), steady = (window.tick(2), window.far(first, window.shot())), out = { steady };
    // One step (a walk's at 60 frames a second, then one of a tenth of a second), then many small ones, as something that never stops.
    for (const [name, by, times] of [["a step", 0.27, 1], ["a leap", 1.6, 1], ["on its way", -0.27, 8]]) {
      for (let n = 0; n < times; n++) { move("Mover", by, 0, 0); move("Head", by, 0, 0); window.tick(1); }
      const now = window.shot(); window.tick(44); const then = window.shot(); out[name] = window.far(now, then); (window.kept ??= {})[name.replaceAll(" ", "_")] = now; window.kept[name.replaceAll(" ", "_") + "_later"] = then;
    }
    return out;
  });
  const lines = Object.entries(got).map(([k, v]) => `${k}: ${v.many} values off, by up to ${v.most}`); console.log(who, "|", lines.join(" | "));
  if (got.steady.many > 0 || ["a step", "a leap", "on its way"].some((k) => got[k].many > 40)) { bad++; console.log(who, "the light is late"); }
  if (process.argv[2]) for (const name of ["", ...(await p.evaluate(() => Object.keys(window.kept)))]) { const s = await p.evaluate((name) => { const { w, h, out } = window.kept[name] ?? window.shot(); let t = ""; for (let i = 0; i < out.length; i += 8192) t += String.fromCharCode(...out.subarray(i, i + 8192)); return { w, h, b: btoa(t) }; }, name); writeFileSync(`${process.argv[2]}/${who}${name && "_" + name}-${s.w}x${s.h}.rgba`, Buffer.from(s.b, "base64")); }
}));
console.log(bad ? `${bad} wrong` : "all good"); await browser.close(); server.close(); process.exit(bad ? 1 : 0);
