// Headless launch harness.
//
//   node tools/e2e.mjs [--url /?placeId=1818] [--wait 60] [--out logs/e2e] [--keys [--jump]]
//
// Launches Chromium against the running host, records every console line to
// <out>/console.txt, waits for the loading screen to clear (or the timeout),
// takes screenshots, and optionally holds W / presses Space / right-drags so
// native controls can be compared frame to frame.
import { mkdir, writeFile, appendFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);
let playwright;
try {
  playwright = require("playwright");
} catch {
  playwright = require(require.resolve("playwright", { paths: ["/opt/node_modules", "/usr/lib/node_modules", "/usr/local/lib/node_modules"] }));
}

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const base = opt("base", "http://localhost:8080");
const url = base + opt("url", "/?placeId=1818");
const waitSeconds = Number(opt("wait", 60));
const out = opt("out", "logs/e2e");
const keys = args.includes("--keys");

await mkdir(out, { recursive: true });
const consolePath = join(out, "console.txt");
await writeFile(consolePath, "");
const start = Date.now();
const stamp = () => ((Date.now() - start) / 1000).toFixed(1).padStart(6);

// A LAN address (3.8) is not a secure context. Chrome treats it as one with
// --unsafely-treat-insecure-origin-as-secure, honoured only by full Chrome
// with its own profile directory (as Join Friend.bat starts it).
const lan = !/^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(base + "/");
const FULL_CHROMIUM = "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome";
const launchOptions = {
  ...(lan ? { executablePath: process.env.E2E_CHROME || FULL_CHROMIUM, headless: true } : {}),
  args: [
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
    "--ignore-gpu-blocklist",
    "--autoplay-policy=no-user-gesture-required",
    // A LAN address (3.8) is not a secure context; the client needs one
    // (cross-origin isolation). Join Friend.bat passes the same flag.
    ...(lan ? [`--unsafely-treat-insecure-origin-as-secure=${new URL(base).origin}`, "--headless=new", "--no-proxy-server"] : [])
  ]
};
let browser, page;
if (lan) {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  browser = await playwright.chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "e2e-lan-")), { ...launchOptions, viewport: { width: 1280, height: 720 } });
  page = browser.pages()[0] ?? await browser.newPage();
} else {
  browser = await playwright.chromium.launch(launchOptions);
  page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
}
let cleared = false;
let failed = false;
page.on("console", (msg) => {
  const text = msg.text();
  if (text.includes("defaultLoadingScreenRemoved")) cleared = true;
  if (text.includes("Lost connection") || text.includes("Error while processing packet")) failed = true;
  appendFile(consolePath, `${stamp()} [${msg.type()}] ${text}\n`).catch(() => {});
});
page.on("pageerror", (err) => appendFile(consolePath, `${stamp()} [pageerror] ${err.message}\n`).catch(() => {}));

await page.goto(url);
const deadline = Date.now() + waitSeconds * 1000;
while (!cleared && !failed && Date.now() < deadline) await page.waitForTimeout(500);
if (failed && !cleared) {
  console.log(`connection failed after ${stamp()}s`);
  await page.waitForTimeout(500);
  await browser.close();
  process.exit(2);
}
console.log(cleared ? `loading screen cleared after ${stamp()}s` : `timeout after ${waitSeconds}s (loading screen not cleared)`);
await page.waitForTimeout(Number(opt("linger", 3)) * 1000);
await page.screenshot({ path: join(out, "0-idle.png") });

if (keys && cleared) {
  const canvas = page.locator("#canvas");
  await canvas.click({ position: { x: 640, y: 360 } });
  await page.keyboard.down("KeyW");
  // --hold <seconds>: how long W is held (headless frame rates vary; longer is steadier).
  await page.waitForTimeout(Number(opt("hold", 1.5)) * 1000);
  await page.screenshot({ path: join(out, "1-holding-w.png") });
  await page.keyboard.up("KeyW");
  await page.keyboard.press("Space");
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(out, "2-jump.png") });
  await page.waitForTimeout(1000);
  await page.mouse.move(640, 360);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(900, 360, { steps: 10 });
  await page.mouse.up({ button: "right" });
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(out, "3-orbit.png") });
  if (args.includes("--jump")) {
    // A jump from standing still, after any landing has settled.
    await page.waitForTimeout(2000);
    // Held like a real key press: an instant press can fall between frames
    // at headless frame rates, and the stock Keyboard module samples per frame.
    await page.keyboard.down("Space");
    await page.waitForTimeout(250);
    await page.keyboard.up("Space");
    await page.waitForTimeout(50);
    await page.screenshot({ path: join(out, "4-standing-jump.png") });
    await page.waitForTimeout(1500);
  }
}

await browser.close();
console.log(`console: ${consolePath}`);
