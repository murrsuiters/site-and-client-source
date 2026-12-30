// A phone-like Chromium (Pixel 7, landscape, touch, Android UA) on the Xvfb display, inside a 2 GB memory cgroup (mobile-demo.sh).
// usage: node mobile-demo.cjs <url> <outDir> <seconds>
const { chromium } = require("playwright");
const fs = require("fs");
const URL_ = process.argv[2];
const OUT = process.argv[3];
const SECONDS = Number(process.argv[4] || 240);
const W = Number(process.env.PHONE_W || 916), H = Number(process.env.PHONE_H || 412);
const DSF = Number(process.env.PHONE_DSF || 1);
fs.mkdirSync(OUT, { recursive: true });
const t0 = Date.now();
const at = () => ((Date.now() - t0) / 1000).toFixed(0).padStart(4);
const UA = "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Mobile Safari/537.36";
(async () => {
  const browser = await chromium.launch({
    executablePath: "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome", headless: false,
    args: ["--enable-unsafe-webgpu", "--ignore-gpu-blocklist", "--enable-features=Vulkan", "--use-vulkan=swiftshader", "--use-angle=swiftshader",
      "--autoplay-policy=no-user-gesture-required", `--window-size=${W},${H + 88}`, "--window-position=0,0", "--no-sandbox", ...(process.env.LEAN === "1" ? ["--disable-extensions", "--disable-sync", "--disable-background-networking", "--disable-component-update", "--no-first-run", "--disable-features=Translate,MediaRouter,OptimizationHints,AutofillServerCommunication,CertificateTransparencyComponentUpdater", "--enable-features=NetworkServiceInProcess", "--disable-dev-shm-usage", "--disable-gpu-shader-disk-cache", "--password-store=basic"] : [])] });
  const context = await browser.newContext({ viewport: { width: W, height: H }, screen: { width: W, height: H }, deviceScaleFactor: DSF, isMobile: true, hasTouch: true, userAgent: UA, locale: "en-US" });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setUserAgentOverride", { userAgent: UA, platform: "Linux armv81", userAgentMetadata: { platform: "Android", platformVersion: "14", architecture: "", model: "Pixel 7", mobile: true,
    brands: [{ brand: "Chromium", version: "137" }, { brand: "Google Chrome", version: "137" }], fullVersion: "137.0.0.0" } });
  const log = fs.openSync(`${OUT}/phone.console.txt`, "w");
  let loaded = false, renderer = null;
  page.on("console", (m) => {
    const t = m.text();
    fs.writeSync(log, `${at()} [${m.type()}] ${t}\n`);
    if (/Selected (WebGPU|WebGL)/.test(t)) { renderer = t.slice(0, 120); console.log(at(), t.slice(0, 140)); }
    if (t.includes("defaultLoadingScreenRemoved")) { loaded = true; console.log(at(), "in game"); }
    if (/Device LOST|Aborted\(|could not grow|out of memory/i.test(t)) console.log(at(), "!!", t.slice(0, 200));
  });
  page.on("pageerror", (e) => fs.writeSync(log, `${at()} [pageerror] ${String(e)}\n`));
  page.on("crash", () => console.log(at(), "!! the tab crashed"));
  page.on("load", () => {});
  // NO_BC=1: a GPU like an iPhone's (no BC texture compression; ETC2 and ASTC stay), to see what the engine asks for then.
  if (process.env.NO_BC === "1") await page.addInitScript(() => {
    const hide = (name) => /-bc/.test(name);
    const desc = Object.getOwnPropertyDescriptor(GPUAdapter.prototype, "features");
    Object.defineProperty(GPUAdapter.prototype, "features", { get() { return new Set([...desc.get.call(this)].filter((f) => !hide(f))); } });
    const requestDevice = GPUAdapter.prototype.requestDevice;
    GPUAdapter.prototype.requestDevice = function (d) { if (d && d.requiredFeatures) d.requiredFeatures = [...d.requiredFeatures].filter((f) => !hide(f)); return requestDevice.call(this, d); };
    console.log("[nobc] BC texture compression hidden");
  });
  // HWC=N: navigator.hardwareConcurrency (the engine starts its threads by it); DPR=X: devicePixelRatio. For measuring phone settings.
  if (process.env.HWC || process.env.DPR_OVERRIDE || process.env.DEVMEM) await page.addInitScript(({ hwc, dpr, mem }) => {
    if (hwc) Object.defineProperty(Navigator.prototype, "hardwareConcurrency", { get() { return hwc; } });
    if (mem !== undefined && mem !== null) Object.defineProperty(Navigator.prototype, "deviceMemory", { get() { return mem; } });
    if (dpr) Object.defineProperty(window, "devicePixelRatio", { get() { return dpr; } });
  }, { hwc: Number(process.env.HWC) || 0, dpr: Number(process.env.DPR_OVERRIDE) || 0, mem: process.env.DEVMEM === undefined ? null : Number(process.env.DEVMEM) });
  // Frames: counts WebGPU queue submits per 5 s, and the worker threads the engine starts.
  await page.addInitScript(() => {
    if (typeof GPUQueue === "undefined") return;
    let n = 0, last = performance.now();
    const submit = GPUQueue.prototype.submit;
    GPUQueue.prototype.submit = function (...a) { n++; return submit.apply(this, a); };
    setInterval(() => { const now = performance.now(); console.log(`[fps] submits/s ${(n / ((now - last) / 1000)).toFixed(1)} hwc ${navigator.hardwareConcurrency} dpr ${window.devicePixelRatio}`); n = 0; last = now; }, 5000);
  });
  await page.addInitScript(() => {
    const orig = EventTarget.prototype.addEventListener;
    const seen = new Set();
    EventTarget.prototype.addEventListener = function (type, fn, opts) {
      if (/^(touch|pointer|mouse)/.test(type)) { const key = `${this.tagName || this.constructor.name}#${this.id || ""} ${type} ${JSON.stringify(opts ?? null)}`; if (!seen.has(key)) { seen.add(key); console.log("[listener] " + key); } }
      return orig.call(this, type, fn, opts);
    };
  });
  await page.addInitScript(() => {
    for (const type of ["touchstart", "touchmove", "touchend", "pointerdown", "pointermove", "pointerup", "pointercancel", "touchcancel", "mousedown"]) {
      window.addEventListener(type, (e) => {  const t = e.touches?.[0] ?? e; console.log(`[touchtest] ${type} ${Math.round(t.clientX ?? -1)},${Math.round(t.clientY ?? -1)} target=${e.target?.tagName}#${e.target?.id || ""} ${e.pointerType || ""}`); }, { capture: true, passive: true });
    }
  });
  await page.goto(URL_, { waitUntil: "commit" }).catch((e) => console.log(at(), "goto:", e.message));
  // TOUCH_MODE=mouse: touches made from mouse events by the browser itself (Input.emulateTouchFromMouseEvent), which carry what a real touch does.
  let lastXY = [0, 0];
  const touch = process.env.TOUCH_MODE === "mouse"
    ? async (type, x, y) => {
        if (type !== "touchEnd") lastXY = [x, y];
        const m = { touchStart: "mousePressed", touchMove: "mouseMoved", touchEnd: "mouseReleased" }[type];
        return cdp.send("Input.emulateTouchFromMouseEvent", { type: m, x: lastXY[0], y: lastXY[1], button: "left", clickCount: type === "touchMove" ? 0 : 1, timestamp: Date.now() / 1000 });
      }
    : async (type, x, y, id = 1) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id, radiusX: 8, radiusY: 8, force: 0.5 }] });
  // COMPAT_MOUSE=1: after each tap the mouse events a real phone's browser sends after a touch (mousemove, mousedown, mouseup).
  const tap = async (x, y) => {
    await touch("touchStart", x, y, 2); await new Promise((r) => setTimeout(r, 80)); await touch("touchEnd", x, y, 2);
    if (process.env.COMPAT_MOUSE) for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await cdp.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", clickCount: type === "mouseMoved" ? 0 : 1 }).catch(() => {});
  };
  const drag = async (x0, y0, x1, y1, ms) => { await touch("touchStart", x0, y0); for (let i = 1; i <= 10; i++) { await new Promise((r) => setTimeout(r, ms / 10)); await touch("touchMove", x0 + (x1 - x0) * i / 10, y0 + (y1 - y0) * i / 10); } };
  // The intro's Play button sits low in the middle of the screen: tapped until the game is on.
  let plays = 0;
  const loop = setInterval(async () => {
    if (!loaded || plays > 4) return;
    plays++;
    await tap(Math.round(W * 0.5), Math.round(H * 0.93)).catch(() => {});
  }, 4000);
  // After the intro: walk with the left thumbstick area, jump with the button at the right, look around with a drag.
  const walk = async () => {
    while (!loaded) await new Promise((r) => setTimeout(r, 1000));
    await new Promise((r) => setTimeout(r, Number(process.env.WALK_AFTER || 25_000)));
    const sx = Math.round(W * 0.072), sy = Math.round(H * 0.855); // the thumbstick's own circle
    for (let round = 0; round < 6; round++) {
      console.log(at(), "thumbstick forward");
      await touch("touchStart", sx, sy);
      for (let i = 1; i <= 12; i++) { await new Promise((r) => setTimeout(r, 250)); await touch("touchMove", sx, sy - Math.round(i * 5)); }
      await new Promise((r) => setTimeout(r, 3500));
      await touch("touchEnd", 0, 0).catch(() => {});
      console.log(at(), "look around");
      await drag(Math.round(W * 0.55), Math.round(H * 0.4), Math.round(W * 0.85), Math.round(H * 0.4), 1500); await touch("touchEnd", 0, 0).catch(() => {});
      console.log(at(), "jump");
      await tap(Math.round(W * 0.93), Math.round(H * 0.85)).catch(() => {});
      await new Promise((r) => setTimeout(r, 3000));
    }
  };
  walk().catch(() => {});
  // TAPS="x,y@seconds after the game is on;..." taps those places (a button, a panel) one after the other.
  (async () => {
    if (!process.env.TAPS) return;
    while (!loaded) await new Promise((r) => setTimeout(r, 1000));
    const start = Date.now();
    for (const item of process.env.TAPS.split(";")) {
      const [xy, when] = item.split("@"); const [x, y] = xy.split(",").map(Number);
      await new Promise((r) => setTimeout(r, Math.max(0, Number(when) * 1000 - (Date.now() - start))));
      console.log(at(), "tap", x, y); await tap(x, y).catch(() => {});
    }
  })();
  // FOCUS_LOG=1: every 3 seconds, whether the page is fullscreen, what has the focus, and whether the engine's text entry box is showing.
  if (process.env.FOCUS_LOG) setInterval(async () => {
    const r = await page.evaluate(() => { const a = document.activeElement; const ta = document.getElementById("input-textarea"), inp = document.getElementById("input-input");
      return `fs=${document.fullscreenElement ? 1 : 0} active=${a?.tagName}#${a?.id} textarea=${ta && getComputedStyle(ta).display} input=${inp && getComputedStyle(inp).display}`; }).catch(() => "?");
    console.log(at(), "focus", r);
  }, 3000);
  for (let s = 0; s < SECONDS; s += 5) await new Promise((r) => setTimeout(r, 5000));
  clearInterval(loop);
  console.log(at(), "renderer:", renderer, "| loaded:", loaded);
  await browser.close().catch(() => {});
})();
