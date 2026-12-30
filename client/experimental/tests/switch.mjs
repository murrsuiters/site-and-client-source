// Low Graphics switched on and off in the middle of a game: the same page, the same picture as a game that began that way, and no errors.
//   node client/experimental/build.mjs && node client/experimental/tests/switch.mjs
// (the place, the page and `window.shot` are light.mjs's)
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
const here = new URL("./", import.meta.url), from = readFileSync(new URL("light.mjs", here), "utf8"), at = from.indexOf("const browser = await chromium.launch()");
const made = new URL(`.switch-${process.pid}.mjs`, here), end = from.indexOf("  const got = await p.evaluate(");
if (at < 0 || end < 0) throw new Error("light.mjs is not what it was");
let head = from.slice(at, end).replace(/\[\["computer".*?\]\]\.filter/s, '[["from high", 14, { viewport: { width: 400, height: 250 } }], ["low", 14, { viewport: { width: 400, height: 250 } }], ["all kinds", 14, { viewport: { width: 700, height: 420 } }], ["all kinds, low", 14, { viewport: { width: 700, height: 420 } }]].filter')
  .replace("await p.evaluate(map, hour);", "await p.evaluate(map, hour); if (who.startsWith('all')) await p.evaluate(kinds);")
  .replace('who.startsWith("low")', 'who.endsWith("low")');
// What light.mjs's place has none of: ground, water, particles, a beam, a mesh with bumps of its own, a cut-out picture.
const kinds = () => {
  const { world, terrain } = window.__lite, w = world.workspace.id, at = (x, y, z) => [x, y, z, 1, 0, 0, 0, 1, 0, 0, 0, 1]; let id = 9000;
  const add = (className, parent, p = {}) => { world.record(++id, className, parent, { Name: className, ...p }); return id; }, pic = "rbxasset://textures/face.png";
  const part = (Name, x, y, z, more = {}, kind = "Part") => add(kind, w, { Name, size: [3, 3, 3], CFrame: at(x, y, z), Anchored: true, CanCollide: false, CastShadow: true, Material: 272, Color3uint8: [200, 180, 120], ...more });
  const burning = part("Burning", -3, 5, -10); add("Fire", burning, { Enabled: true }); add("ParticleEmitter", burning, { Enabled: true, Rate: 30, Lifetime: [1, 2], Speed: [3, 5], TextureContent: "rbxasset://textures/particles/sparkles_main.dds" });
  const a = add("Attachment", burning, { CFrame: at(0, 1, 0) }), b = add("Attachment", part("Other", 6, 6, -10), { CFrame: at(0, 0, 0) }); add("Beam", burning, { Attachment0: a, Attachment1: b, Enabled: true, Width0: 1, Width1: 1, Segments: 10 });
  const mesh = part("Shiny", 1, 6, -10, { MeshContent: "rbxasset://avatar/meshes/torso.mesh", TextureContent: pic, InitialSize: [3, 3, 3] }, "MeshPart"); add("SurfaceAppearance", mesh, { ColorMapContent: pic, NormalMapContent: pic, RoughnessMapContent: pic, AlphaMode: 1 });
  part("Mirror", -8, 5, -12, { Reflectance: 0.6 }); part("Field", 9, 6, -12, { Material: 1584 }); add("Decal", part("Pictured", -6, 8, -12, { Material: 848 }), { Face: 2, TextureContent: pic, ColorMapContent: pic });
  const mat = new Uint8Array(4096), occ = new Uint8Array(4096).fill(255); for (let i = 0; i < 4096; i++) if (i >> 8 < 1) mat[i] = (i & 15) < 8 ? 2 : 1;
  terrain.add([{ x: -1, y: 0, z: -2, mat, occ }]);
};
const rest = `
  const settle = async () => { await p.waitForTimeout(900); return p.evaluate(() => { window.__lite.heavens.stars.mesh.removeFromParent(); window.tick(60); const s = window.shot(); return { w: s.w, h: s.h, out: [...s.out] }; }); };
  await p.evaluate(() => { window.mark = "same page"; });
  const flip = async (low) => {
    await p.evaluate((low) => { if (low) localStorage.setItem("lite-low", "1"); else localStorage.removeItem("lite-low"); window.__lite.stage.switchGraphics().then(() => { window.flipped = true; }); }, low);
    for (let i = 0; i < 100 && !(await p.evaluate(() => window.flipped)); i++) { await p.evaluate(() => window.tick(1)); await p.waitForTimeout(100); }
    const ok = await p.evaluate(() => { const f = window.flipped; window.flipped = false; return f && window.mark === "same page"; }); if (!ok) { bad++; console.log(who, "did not switch in place"); }
    for (let i = 0; i < 20; i++) { await p.evaluate(() => window.tick(3)); await p.waitForTimeout(60); }
  };
  if (who.startsWith("all")) { // as a player does it: the menu's own switch; and quickly back and forth
    const has = () => p.evaluate(() => { const { effects, terrain, parts } = window.__lite; return { live: effects.live.size, water: [...terrain.meshes.values()].some((m) => m.water), fine: [...parts.drawn.values()].flat().some((i) => i.look.fine), low: window.__lite.shadows.maps.length === 0 }; });
    const wait = async (low) => { for (let i = 0; i < 150; i++) { await p.evaluate(() => window.tick(2)); await p.waitForTimeout(60); if ((await has()).low === low && !(await p.locator(".menu .switching:not([hidden])").count())) return true; } return false; };
    for (let i = 0; i < 25; i++) { await p.evaluate(() => window.tick(3)); await p.waitForTimeout(40); }
    const began = who.endsWith("low"), first = await has(); await p.evaluate(() => window.__lite.core.settings());
    const press = () => p.locator(".menu .row").filter({ hasText: "Low Graphics" }).locator("button, span").first().evaluate((b) => b.click());
    for (const low of [!began, began]) { await p.evaluate(() => window.tick(30)); await press(); const ok = await wait(low), now = await has(); if (!ok || !now.live || !now.water || now.fine === low) { bad++; console.log("BAD", who, "to", low ? "low" : "high", ok, JSON.stringify(now)); } else console.log("ok ", who, "to", low ? "low" : "high", JSON.stringify(now)); }
    if (process.argv[2]) await p.screenshot({ path: process.argv[2] + "/" + who.replace(/\\W+/g, "_") + ".png" });
    await press(); await p.waitForTimeout(520); await press(); await p.waitForTimeout(100); if (!(await wait(began))) { bad++; console.log("BAD", who, "there and back at once"); }
    if (!(await p.evaluate(() => window.mark === "same page"))) { bad++; console.log("BAD", who, "began again"); } console.log("   ", who, JSON.stringify(first)); return;
  }
  const a = await settle(); await flip(who !== "low"); const b = await settle(); await flip(who === "low"); const c = await settle();
  shots[who] = [a, b, c]; console.log(who, "switched there and back");
}));
const far = (x, y) => { if (x.w !== y.w || x.h !== y.h) return "another size: " + [x.w, x.h, y.w, y.h]; let many = 0, most = 0; for (let i = 0; i < x.out.length; i++) { const d = Math.abs(x.out[i] - y.out[i]); if (d > most) most = d; if (d > 12) many++; } return { many, most }; };
const [h, hl, hh] = shots["from high"], [l, lh, ll] = shots.low;
for (const [name, x, y] of [["high to low, against begun low", hl, l], ["low to high, against begun high", lh, h], ["high, low and high again", hh, h], ["low, high and low again", ll, l]]) {
  const d = far(x, y), ok = d.many <= x.out.length * 0.004; if (!ok) bad++; console.log(ok ? "ok " : "BAD", name + ":", JSON.stringify(d));
}
const other = far(h, l); if (!(other.many > 1000)) { bad++; console.log("BAD high and low look the same", JSON.stringify(other)); }
if (process.argv[2]) for (const [k, list] of Object.entries(shots)) list.forEach((s, i) => writeFileSync(process.argv[2] + "/" + k.replace(" ", "_") + i + "-" + s.w + "x" + s.h + ".rgba", Buffer.from(s.out)));
console.log(bad ? bad + " wrong" : "all good"); await browser.close(); server.close(); process.exit(bad ? 1 : 0);
`;
writeFileSync(made, `${from.slice(0, at)}\nconst shots = {}, kinds = ${kinds};\n${head}${rest}`);
process.on("exit", () => rmSync(fileURLToPath(made), { force: true }));
await import(made);
