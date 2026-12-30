// Screenshots a game with the client's default WebGPU renderer, on a machine
// without a GPU: full Chromium with software Vulkan (SwiftShader) on a
// virtual display. Headless Chrome can't present a WebGPU canvas ("Could not
// find SharedImageBackingFactory ... WebgpuSwapChainTexture": device lost), a
// headful one on Xvfb can.
//   xvfb-run -a -s "-screen 0 1280x800x24" node client/tools/webgpu-shot.mjs [placeId] [seconds] [out.png]
// (The server must be running. Material test: place 9000100 with
// CHARACTER_SCRIPTS=material-camera on the server.)
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const [place = "1818", seconds = "25", out = "logs/webgpu.png"] = process.argv.slice(2);
if (!process.env.DISPLAY) { console.log('needs a display: xvfb-run -a -s "-screen 0 1280x800x24" node client/tools/webgpu-shot.mjs ...'); process.exit(1); }
const browser = await chromium.launch({ executablePath: process.env.E2E_CHROME || "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome", headless: false,
  args: ["--enable-unsafe-webgpu", "--ignore-gpu-blocklist", "--enable-features=Vulkan", "--use-vulkan=swiftshader", "--use-angle=swiftshader",
    "--autoplay-policy=no-user-gesture-required", "--window-size=1280,760"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
let cleared = false, lost = null, renderer = null;
page.on("console", (m) => {
  const t = m.text();
  if (t.includes("defaultLoadingScreenRemoved")) cleared = true;
  if (/Device LOST|Aborted\(/.test(t)) lost ??= t;
  if (/Selected (WebGPU|WebGL)/.test(t)) renderer = t;
});
await page.goto(`http://localhost:8080/play/${place}`);
for (let i = 0; i < 180 && !cleared && !lost; i++) await page.waitForTimeout(500);
await page.waitForTimeout(Number(seconds) * 1000);
// Page screenshots can time out while software WebGPU renders: grab the display.
execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "x11grab", "-video_size", "1280x800", "-i", process.env.DISPLAY, "-frames:v", "1", out]);
console.log(`loaded ${cleared}${lost ? `, failed: ${lost}` : ""}; ${renderer ?? "renderer unknown"}; ${out}`);
await browser.close();
