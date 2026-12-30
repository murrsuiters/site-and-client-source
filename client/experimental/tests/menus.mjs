// The menus' layout and drawing (gui.js) on a page of their own, without a game: node client/experimental/tests/menus.mjs [picture.png]
// Needs Playwright's Chromium. Checks places against Roblox's rules, colours in a picture, scrolling by hand, and that
// drawing only what changed ends the same as drawing everything.
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
const at = (...p) => fileURLToPath(new URL(`../../../${p.join("/")}`, import.meta.url)), require = createRequire(import.meta.url);
const { build } = require("esbuild"), { chromium } = require("playwright");

const page = (await build({ stdin: { resolveDir: at("client", "experimental", "src"), contents: `
import { Gui } from "./gui.js"; import { World } from "./world.js"; import { Api } from "./api.js"; import { Input } from "./input.js"; import * as THREE from "three";
const api = new Api(await (await fetch("/lite/api.json")).json()), world = new World(api), players = world.make(5, "Players"), mine = world.make(6, "PlayerGui");
world.adopt(players, world.game); world.adopt(mine, players);
const quiet = new Proxy({}, { get: () => () => false }), scripts = { api, world, fire(i, e) { (window.heard ??= []).push(e); }, moved() {}, service: () => null, release() {}, actions: new Map(), begun: false };
const controls = { holdMouse() { this.asked = true; }, keys: new Set(), down() {}, up() {}, drag() {}, wheel(w) { this.wheeled = w; } };
const stage = { playerGui: () => mine, three: new THREE.PerspectiveCamera(), space: { between: () => [], sight: () => null }, scripts, controls, mouse: {}, pointer() {}, press() {}, release() {}, grips: { down: () => false, up() {}, drag() {}, hover() {} }, core: { key: () => false } };
const gui = new Gui(world, api, document.getElementById("gui"), stage); world.menus = gui; gui.asleep = false;
const input = new Input({ scripts, gui, controls, stage, view: window }); input.fire = () => {}; stage.input = input;
let id = 100;
const make = (className, props = {}, kids = []) => { const i = world.make(id++, className), known = api.of(className).props; for (const [k, v] of Object.entries(props)) i.p[known.get(k)?.key ?? k] = v; for (const c of kids) world.adopt(c, i); return i; };
const show = (i) => { world.adopt(i, mine); gui.moved(i, null); return i; };
Object.assign(window, { gui, world, api, make, show, controls, input, u: (sx, ox, sy, oy) => [[sx, ox], [sy, oy]], box: (i) => { const b = gui.box(i); return [b.x, b.y, b.w, b.h].map((v) => Math.round(v * 100) / 100); }, drawn: (i) => { const r = i.el.getBoundingClientRect(); return [r.x, r.y - gui.inset, r.width, r.height].map((v) => Math.round(v * 100) / 100); }, done: true });
(function loop() { input.frame(); gui.draw(); requestAnimationFrame(loop); })();` }, bundle: true, format: "esm", write: false, external: ["/lite/*"], logLevel: "error" })).outputFiles[0].text;
const html = readFileSync(at("client", "web", "lite", "index.html"), "utf8").replace('src="/lite/app.js"', 'src="/t.js"');
const half = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="20" fill="#fff"/></svg>'; // the top half white, the rest clear
const server = createServer((q, a) => {
  const url = decodeURIComponent(q.url.split("?")[0]), send = (type, body) => { a.setHeader("content-type", type); a.end(body); };
  if (url === "/") return send("text/html", html);
  if (url === "/t.js") return send("text/javascript", page);
  if (url === "/v1/asset") return send("image/svg+xml", half);
  const file = url.startsWith("/webclient/") ? at("client", "engine", url.slice(1)) : at(...(/^\/(portal|branding|coming-soon)\//.test(url) ? ["website", "public"] : ["client", "web"]), url.slice(1));
  if (existsSync(file)) return a.end(readFileSync(file));
  a.statusCode = 404; a.end();
}).listen(0);
const browser = await chromium.launch(), tab = await browser.newPage({ viewport: { width: 800, height: 636 } });
let bad = 0;
const check = (name, got, want) => { if (JSON.stringify(got) === JSON.stringify(want)) return; bad++; console.log(`WRONG ${name}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`); };
const near = (name, got, want, by) => { if (got.length === want.length && got.every((v, i) => Math.abs(v - want[i]) <= by)) return; bad++; console.log(`WRONG ${name}: ${got}, not about ${want}`); };
tab.on("pageerror", (e) => { bad++; console.log("ERROR", e.stack.slice(0, 500)); });
await tab.goto(`http://127.0.0.1:${server.address().port}/`);
await tab.waitForFunction("window.done", null, { timeout: 15000 });
await tab.evaluate(() => { document.getElementById("cover")?.remove(); document.body.style.background = "#000"; });
const frames = (n = 2) => tab.evaluate((k) => new Promise((ok) => { const f = () => (k-- > 0 ? requestAnimationFrame(f) : ok()); f(); }), n);

// ---- places -------------------------------------------------------------------------------------
const places = await tab.evaluate(() => {
  const out = {}, F = (size, props = {}, kids = []) => make("Frame", { Size: size, BorderSizePixel: 0, ...props }, kids), px = (w, h) => u(0, w, 0, h);
  const row = (list, items) => { const f = F(px(300, 40), {}, [make("UIListLayout", { FillDirection: 0, ...list }), ...items]); show(make("ScreenGui", {}, [f])); return items.map(box); };
  const flex = (p) => [make("UIFlexItem", p)];
  out.fill = row({ HorizontalFlex: 1 }, [F(px(50, 40)), F(px(50, 40)), F(px(50, 40))]);
  out.custom = row({}, [F(px(50, 40), {}, flex({ FlexMode: 4, GrowRatio: 1, ShrinkRatio: 0 })), F(px(50, 40), {}, flex({ FlexMode: 4, GrowRatio: 3, ShrinkRatio: 0 }))]);
  out.grow = row({}, [F(px(50, 40)), F(px(50, 40), {}, flex({ FlexMode: 1 }))]);
  out.shrink = row({}, [F(px(200, 40), {}, flex({ FlexMode: 2 })), F(px(200, 40), {}, flex({ FlexMode: 2 }))]);
  out.between = row({ HorizontalFlex: 3 }, [F(px(50, 40)), F(px(50, 40)), F(px(50, 40))]);
  const scroller = (p, kids = []) => { const s = make("ScrollingFrame", { Size: u(1, 0, 0.5, 0), BorderSizePixel: 0, ScrollBarThickness: 10, ...p }, kids); show(make("ScreenGui", {}, [F(px(200, 200), {}, [s])])); return s; };
  const all = (s) => { const c = gui.canvas(s); return [c.w, c.h, c.ww, c.wh, ...gui.most(s)]; };
  out.canvas = all(scroller({ CanvasSize: u(0, 0, 1, 0) })); // the parent's height, twice the frame's own
  const wide = F(u(1, 0, 0, 30)), inset = scroller({ CanvasSize: u(0, 0, 2, 0), VerticalScrollBarInset: 1, VerticalScrollBarPosition: 1 }, [wide]);
  out.inset = [all(inset), box(wide)];
  const items = [1, 2, 3, 4].map(() => F(u(1, 0, 0, 60))), auto = scroller({ CanvasSize: px(0, 0), AutomaticCanvasSize: 2 }, [make("UIListLayout", { Padding: [0, 5] }), ...items]);
  out.auto = [all(auto), box(items[3])];
  gui.scroll(auto, [0, 1000]);
  out.scrolled = [auto.p.CanvasPosition, box(items[3])];
  const kid = F(u(0.5, 0, 0.5, 0)), scaled = F(px(100, 100), { AnchorPoint: [0.5, 0.5], Position: u(0.5, 0, 0.5, 0) }, [make("UIScale", { Scale: 2 }), kid]);
  show(make("ScreenGui", { ScreenInsets: 1 }, [scaled])); out.scaled = [box(scaled), box(kid)];
  // A phone with a notch, held sideways.
  gui.safe = { t: 0, r: 40, b: 20, l: 50, any: true }; gui.all();
  const full = [0, 1, 2].map((k) => { const f = F(u(1, 0, 1, 0)); show(make("ScreenGui", { ScreenInsets: k }, [f])); return f; });
  gui.draw(); out.safe = full.map(box); out.grown = drawn(full[1]);
  gui.fit(); gui.all(); for (const l of [...gui.layers]) world.drop(l);
  return out;
});
const H = 636 - 36;
check("Fill shares the room", places.fill, [[0, 0, 100, 40], [100, 0, 100, 40], [200, 0, 100, 40]]);
check("Custom grows by its ratio", places.custom, [[0, 0, 100, 40], [100, 0, 200, 40]]);
check("Grow takes what is left", places.grow, [[0, 0, 50, 40], [50, 0, 250, 40]]);
check("Shrink", places.shrink, [[0, 0, 150, 40], [150, 0, 150, 40]]);
check("SpaceBetween", places.between, [[0, 0, 50, 40], [125, 0, 50, 40], [250, 0, 50, 40]]);
check("CanvasSize counts from the parent", places.canvas, [200, 200, 200, 100, 0, 100]);
check("the bar's room, on the left", places.inset, [[190, 400, 190, 100, 0, 300], [10, 0, 190, 30]]);
check("AutomaticCanvasSize", places.auto, [[200, 255, 200, 100, 0, 155], [0, 195, 200, 60]]);
check("scrolled to the end", places.scrolled, [[0, 155], [0, 40, 200, 60]]);
check("UIScale", places.scaled, [[300, H / 2 - 100 - 18, 200, 200], [300, H / 2 - 100 - 18, 100, 100]]);
check("the notch's insets", places.safe, [[0, -36, 800, 636], [50, -36, 710, 616], [50, 0, 710, 580]]);
check("a full frame reaches the edges", places.grown, [0, -36, 800, 636]);

// ---- colours ------------------------------------------------------------------------------------
await tab.evaluate(() => {
  const red = [1, 0, 0], green = [0, 1, 0], blue = [0, 0, 1], white = [1, 1, 1], F = (x, y, w, h, colour, props = {}, kids = []) => make(props.c ?? "Frame", { Position: u(0, x, 0, y), Size: u(0, w, 0, h), BackgroundColor3: colour, BorderSizePixel: 0, ...props, c: undefined }, kids);
  const corner = (r = 20) => make("UICorner", { CornerRadius: [0, r] }), cover = (props = {}) => F(0, 0, 80, 80, green, props), slope = (props) => make("UIGradient", { Color: [[0, 1, 0, 0], [1, 0, 0, 1]], ...props });
  const pic = (x, y, props, kids) => F(x, y, 80, 80, white, { c: "ImageLabel", BackgroundTransparency: 1, Image: "rbxassetid://1", ...props }, kids);
  show(make("ScreenGui", { ScreenInsets: 0, ZIndexBehavior: 1 }, [
    F(10, 10, 80, 80, red, { ClipsDescendants: true }, [corner(), cover()]), // corners don't cut what is inside
    F(110, 10, 80, 80, red, { c: "CanvasGroup" }, [corner(), cover()]), // a group's do
    F(210, 10, 80, 80, red, {}, [make("UIStroke", { Thickness: 10, Color: blue, BorderStrokePosition: 2 })]),
    F(320, 20, 60, 60, red, {}, [make("UIStroke", { Thickness: 10, Color: blue })]), // round at a sharp corner
    F(420, 20, 60, 60, red, {}, [make("UIStroke", { Thickness: 10, Color: blue, LineJoinMode: 2 })]),
    F(520, 20, 60, 60, red, { ClipsDescendants: true }, [make("UIStroke", { Thickness: 10, Color: white, BorderStrokePosition: 1 }, [slope()])]),
    F(10, 110, 80, 80, white, {}, [slope()]), F(110, 110, 80, 80, white, {}, [slope({ Rotation: 90 })]), F(210, 110, 80, 80, white, {}, [slope({ Offset: [0.5, 0] })]), F(310, 110, 80, 80, white, {}, [slope({ Rotation: 90, Offset: [0, 0.5] })]),
    pic(410, 110, {}, [slope()]), pic(510, 110, { ImageColor3: green }), pic(610, 110, {}, [make("UIGradient", { Transparency: [[0, 0, 0], [1, 1, 0]] })]),
    F(10, 210, 80, 80, red, { ZIndex: 2 }), F(50, 210, 80, 80, blue, { ZIndex: 1 }), F(150, 210, 80, 80, blue, {}, [F(0, 0, 80, 40, green, { ZIndex: 9 })]), F(150, 230, 80, 40, red),
  ]));
  show(make("ScreenGui", { ScreenInsets: 0, ZIndexBehavior: 0 }, [F(260, 210, 80, 80, blue, {}, [F(0, 0, 80, 40, green, { ZIndex: 9 })]), F(260, 230, 80, 40, red)]));
});
await tab.waitForTimeout(500);
const shot = await tab.screenshot(process.argv[2] ? { path: process.argv[2] } : {});
const pixels = await tab.evaluate(async ([url, points]) => { const i = new Image(); i.src = url; await i.decode(); const c = document.createElement("canvas"); c.width = i.width; c.height = i.height; const g = c.getContext("2d"); g.drawImage(i, 0, 0); return points.map(([x, y]) => [...g.getImageData(x, y, 1, 1).data.slice(0, 3)]); },
  [`data:image/png;base64,${shot.toString("base64")}`, [[12, 12], [112, 12], [150, 50], [212, 50], [222, 50], [312, 12], [315, 50], [412, 12], [517, 50], [583, 50], [530, 50], [11, 150], [88, 150], [150, 111], [150, 188], [215, 150], [350, 115], [412, 120], [488, 120], [450, 170], [550, 120], [612, 120], [688, 120], [70, 250], [190, 235], [300, 235]]]);
const [R, G, B, K] = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [0, 0, 0]];
[["clipped by its sides only", G], ["a group's corner", K], ["a group's inside", G], ["an inner stroke", B], ["inside of it", R], ["a round join", K], ["its side", B], ["a mitred join", B], ["a stroke's gradient, left", [245, 0, 10]], ["right", [10, 0, 245]], ["inside of it", R],
  ["a gradient, left", [252, 0, 3]], ["right", [3, 0, 252]], ["turned, top", [252, 0, 3]], ["bottom", [3, 0, 252]], ["moved across", R], ["moved down", R], ["on a picture, left", [247, 0, 8]], ["right", [6, 0, 249]], ["its clear half", K], ["a coloured picture", G], ["a fading picture", [247, 247, 247]], ["its end", [6, 6, 6]],
  ["ZIndex", R], ["Sibling: a child stays with its parent", R], ["Global: a child's own ZIndex", G]].forEach(([name, want], i) => near(name, pixels[i], want, 6));

// ---- scrolling by hand ---------------------------------------------------------------------------
await tab.evaluate(() => {
  for (const l of [...gui.layers]) world.drop(l);
  const items = Array.from({ length: 20 }, () => make("TextButton", { Size: u(1, 0, 0, 50), Text: "hi", BorderSizePixel: 0 }));
  window.list = make("ScrollingFrame", { Size: u(0, 200, 0, 200), Position: u(0, 100, 0, 100), CanvasSize: u(0, 0, 0, 0), AutomaticCanvasSize: 2, BorderSizePixel: 0 }, [make("UIListLayout", {}), ...items]);
  window.first = items[0]; show(make("ScreenGui", {}, [list]));
});
await frames();
const where = () => tab.evaluate(() => Math.round(list.p.CanvasPosition?.[1] ?? 0));
await tab.mouse.move(200, 200); await tab.mouse.wheel(0, 100); await tab.waitForTimeout(500);
check("a wheel's step", await where(), 80);
check("its insides moved on screen", await tab.evaluate(() => [drawn(first)[1], box(first)[1]]), [20, 20]);
check("the wheel didn't zoom", await tab.evaluate(() => controls.wheeled ?? null), null);
await tab.mouse.move(296, 200); await tab.mouse.down(); await tab.mouse.move(296, 500); await frames(); await tab.mouse.up();
check("the bar dragged to its end", await where(), 800);
const finger = (type, y) => tab.evaluate(([t, v]) => dispatchEvent.call(document.elementFromPoint(200, 200) ?? window, new PointerEvent(t, { pointerId: 7, pointerType: "touch", clientX: 200, clientY: v, bubbles: true, cancelable: true })), [type, y]);
await tab.evaluate(() => { window.heard = []; gui.scroll(list, [0, 0]); });
await finger("pointerdown", 200);
for (let y = 190; y >= 100; y -= 10) { await finger("pointermove", y); await tab.waitForTimeout(8); }
await finger("pointerup", 100);
const after = await where(); await tab.waitForTimeout(900);
if (!(after >= 80 && after <= 200) || !((await where()) > after + 10)) { bad++; console.log(`WRONG a finger's push: ${after}, then ${await where()}`); }
check("scrolling presses no button", await tab.evaluate(() => heard.includes("MouseButton1Click")), false);
await tab.evaluate(() => { gui.glides.clear(); gui.scroll(list, [0, 0]); });
await finger("pointerdown", 200); await finger("pointermove", 215); await finger("pointermove", 260); await frames();
check("pulled past its start", await tab.evaluate(() => [Math.round(-list.stretch[1]), list.p.CanvasPosition[1], drawn(first)[1]]), [30, 0, 130]);
await tab.waitForTimeout(120); await finger("pointerup", 260); await tab.waitForTimeout(700);
check("and back", await tab.evaluate(() => [list.stretch ?? null, drawn(first)[1]]), [null, 100]);

// ---- typing --------------------------------------------------------------------------------------
const typed = await tab.evaluate(async () => {
  const t = make("TextBox", { Size: u(0, 200, 0, 60), Position: u(0, 400, 0, 100), Text: "", PlaceholderText: "Search", TextSize: 20, TextYAlignment: 0, BorderSizePixel: 0 }); show(make("ScreenGui", {}, [t])); gui.draw(); gui.focus(t); gui.draw();
  const e = gui.inputBox, r = e.getBoundingClientRect(), out = [e.placeholder, Math.round(r.top) - gui.inset, Math.round(r.height)]; e.value = "abc"; e.dispatchEvent(new Event("input")); gui.blur(t, true); out.push(t.p.Text); return out;
});
check("a text box while typing", typed, ["Search", 100, 20, "abc"]);
check("a Modal button frees the mouse", await tab.evaluate(() => { const b = make("TextButton", { Size: u(0, 50, 0, 50), Modal: true, Text: "" }), l = show(make("ScreenGui", {}, [b])); gui.draw(); const on = controls.modal; world.put(l, "Enabled", false); gui.draw(); return [on, controls.modal]; }), [true, false]);

// ---- only what changed --------------------------------------------------------------------------
const same = await tab.evaluate(() => {
  for (const l of [...gui.layers]) world.drop(l);
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, pick = (a) => a[Math.floor(rnd() * a.length)], colour = () => [rnd(), rnd(), rnd()].map((v) => Math.round(v * 255) / 255), dim = () => u(Math.round(rnd() * 10) / 10, Math.round(rnd() * 60), Math.round(rnd() * 10) / 10, Math.round(rnd() * 60)), all = [];
  const grow = (deep) => {
    const c = pick(["Frame", "Frame", "TextLabel", "TextButton", "ScrollingFrame", "CanvasGroup", "ImageLabel"]), kids = [];
    if (deep) for (let n = 0; n < 3; n++) kids.push(grow(deep - 1));
    if (rnd() < 0.3) kids.push(make("UICorner", { CornerRadius: [0, 8] })); if (rnd() < 0.3) kids.push(make("UIStroke", { Thickness: 3 }));
    if (rnd() < 0.2) kids.push(make("UIListLayout", {})); if (rnd() < 0.2) kids.push(make("UIPadding", { PaddingLeft: [0, 5] })); if (rnd() < 0.2) kids.push(make("UIGradient", { Rotation: 40 }));
    const i = make(c, { Size: dim(), Position: dim(), BackgroundColor3: colour(), ...(c.startsWith("Text") ? { Text: "hello there", TextWrapped: rnd() < 0.5 } : c === "ImageLabel" ? { Image: "rbxassetid://1" } : {}), ...(rnd() < 0.15 ? { AutomaticSize: 3 } : {}) }, kids);
    all.push(i, ...kids.filter((k) => /^UI/.test(k.className))); return i;
  };
  for (const z of [0, 1]) show(make("ScreenGui", { ZIndexBehavior: z }, [grow(3), grow(3), grow(3)]));
  gui.draw();
  const change = () => {
    const i = pick(all), k = gui.kind(i), put = (n, v) => world.put(i, api.of(i.className).props.get(n)?.key ?? n, v);
    if (k === 3) return i.className === "UICorner" ? put("CornerRadius", [0, Math.round(rnd() * 20)]) : i.className === "UIStroke" ? put(...pick([["Thickness", 1 + Math.round(rnd() * 6)], ["Color", colour()], ["Enabled", rnd() < 0.5], ["BorderStrokePosition", pick([0, 1, 2])]])) : i.className === "UIGradient" ? put("Offset", [rnd() - 0.5, 0]) : i.className === "UIPadding" ? put("PaddingLeft", [0, Math.round(rnd() * 20)]) : put("Padding", [0, Math.round(rnd() * 9)]);
    const some = [["Position", dim()], ["Size", dim()], ["AnchorPoint", [rnd(), rnd()]], ["BackgroundColor3", colour()], ["BackgroundTransparency", rnd()], ["ZIndex", Math.round(rnd() * 5)], ["Rotation", pick([0, 0, 20])], ["Visible", rnd() < 0.7], ["LayoutOrder", Math.round(rnd() * 5)]];
    if (i.className === "Frame") some.push(["ClipsDescendants", rnd() < 0.5]);
    if (i.className.startsWith("Text")) some.push(["Text", pick(["a", "some longer words", ""])], ["TextSize", 10 + Math.round(rnd() * 10)], ["TextColor3", colour()], ["TextScaled", rnd() < 0.4]);
    if (i.className === "ScrollingFrame") some.push(["CanvasPosition", [0, Math.round(rnd() * 80)]], ["CanvasPosition", [0, Math.round(rnd() * 80)]]);
    if (i.className === "CanvasGroup") some.push(["GroupTransparency", rnd()]);
    const [n, v] = pick(some); put(n, v); return `${i.className}.${n}`;
  };
  const what = () => all.filter((i) => gui.kind(i) === 2).map((i) => (i.el?.isConnected ? [i.id, i.className, i.css, i.layers.paint?.css, i.layers.text?.css, i.layers.over?.css, i.layers.text?.textContent, i.layers.image?.css, i.layers.page?.css, i.layers.room?.css, i.layers.bar?.css, i.layers.bar2?.css, (i.layers.edges ?? []).map((e) => e.css).join(), [...i.el.querySelectorAll("*")].filter((e) => e.of?.parent === i).map((e) => e.of.id).join(), box(i).join()].join("|") : `${i.id} hidden`));
  const alike = (a, b) => { if (a === b) return true; const x = a.split(/(-?\d+\.?\d*)/), y = b.split(/(-?\d+\.?\d*)/); return x.length === y.length && x.every((v, k) => v === y[k] || (k % 2 && Math.abs(v - y[k]) < 0.02)); }; // (the last digit of a rounding)
  for (let n = 0; n < 400; n++) {
    const did = []; for (let k = 0; k < 1 + (n % 4); k++) did.push(change());
    gui.draw(); const quick = what(); gui.all(); gui.draw(); const whole = what(), wrong = quick.findIndex((v, k) => !alike(v, whole[k]));
    if (wrong >= 0) return `after ${did} (${n}): ${quick[wrong]}\n  whole: ${whole[wrong]}`;
  }
  return true;
});
check("drawing only what changed", same, true);
console.log(bad ? `${bad} wrong` : "all good");
await browser.close(); server.close();
process.exit(bad ? 1 : 0);
