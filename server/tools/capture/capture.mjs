// Capture a stock Roblox web-client session for diffing against our server.
//
// On your own computer (Windows shown; any OS works):
//   1. Close Chrome, then start a separate Chrome profile with a debug port:
//        "C:\Program Files\Google\Chrome\Application\chrome.exe" ^
//          --remote-debugging-port=9222 --user-data-dir=%TEMP%\rbx-capture
//      (Chrome refuses the debug port on your normal profile; the separate
//      profile also keeps your main logins out of it.)
//   2. In that window, sign into the alt.
//   3. In this repo:  node tools/capture/capture.mjs
//   4. Join the test place, wait ~10 s, leave, then Ctrl-C the collector.
//   5. Upload logs/captures/*.bin.
//
// The collector injects capture-webtransport.js into every page (before page
// scripts run) and every dedicated worker (while it is paused at start), and
// drains captured WebTransport bytes every second into <out>/<target>.bin.
//   node tools/capture/capture.mjs [--port 9222] [--out logs/captures]
import { readFile, appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const port = Number(opt("port", 9222));
const out = opt("out", "logs/captures");
await mkdir(out, { recursive: true });
const captureSource = await readFile(new URL("./capture-webtransport.js", import.meta.url), "utf8");

const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
const ws = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = reject;
});

let nextId = 1;
let total = 0;
const waiting = new Map();
function send(method, params = {}, sessionId) {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  return new Promise((resolve) => waiting.set(id, resolve));
}

const sessions = new Map(); // sessionId -> { type, url, file }
// Engine log lines about transports/connections, from every page and worker.
const CONSOLE_FILTER = /transport|RbxTransport|WebTransport|WebSocket|Rna|NetworkClient|Replicator|connection|joinGame|LIFECYCLE/i;
const consoleFile = join(out, "console.txt");
const log = (line) => console.log(`[capture] ${line}`);

async function onAttached({ sessionId, targetInfo, waitingForDebugger }) {
  const { type, url, targetId } = targetInfo;
  if (!["page", "worker"].includes(type)) {
    if (waitingForDebugger) await send("Runtime.runIfWaitingForDebugger", {}, sessionId);
    return;
  }
  const file = join(out, `${type}-${targetId.slice(0, 8)}.bin`);
  sessions.set(sessionId, { type, url, file });
  // Children (workers) of this target must also pause until we inject.
  const autoAttach = await send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId);
  if (autoAttach?.message) log(`auto-attach not available in ${type}: ${autoAttach.message}`);
  await send("Runtime.enable", {}, sessionId);
  if (type === "page") {
    await send("Page.enable", {}, sessionId);
    await send("Page.addScriptToEvaluateOnNewDocument", { source: captureSource }, sessionId);
  }
  const injected = await send("Runtime.evaluate", { expression: captureSource }, sessionId);
  if (injected?.exceptionDetails) {
    log(`injection error in ${type}: ${injected.exceptionDetails.exception?.description ?? injected.exceptionDetails.text}`);
  }
  if (waitingForDebugger) await send("Runtime.runIfWaitingForDebugger", {}, sessionId);
  // After release, start the late-WebTransport check. Not awaited: a busy
  // worker answers only when it next yields.
  void send("Runtime.evaluate", { expression: "self.__wtCapture && self.__wtCapture.startLatePatch && self.__wtCapture.startLatePatch()" }, sessionId);
  log(`injected into ${type} ${url.slice(0, 100)}`);
}

ws.onmessage = (event) => {
  const message = JSON.parse(event.data);
  if (message.id && waiting.has(message.id)) {
    waiting.get(message.id)(message.result ?? message.error);
    waiting.delete(message.id);
    return;
  }
  if (message.method === "Target.attachedToTarget") void onAttached(message.params);
  if (message.method === "Target.detachedFromTarget") sessions.delete(message.params.sessionId);
  if (message.method === "Runtime.exceptionThrown") {
    const d = message.params.exceptionDetails;
    void appendFile(consoleFile, `${new Date().toISOString()} EXCEPTION ${d.exception?.description ?? d.text} @ ${d.url ?? ""}:${d.lineNumber}\n`);
  }
  if (message.method === "Runtime.consoleAPICalled") {
    const args = message.params.args ?? [];
    const session = sessions.get(message.sessionId);
    if (args[0]?.value === "__WTCAP__") {
      const bytes = Buffer.from(String(args[1]?.value ?? ""), "base64");
      total += bytes.length;
      const file = session?.file ?? join(out, "unknown.bin");
      void appendFile(file, bytes);
      if ((total >> 16) !== ((total - bytes.length) >> 16)) log(`captured ${total} B so far (latest -> ${file})`);
      return;
    }
    if (args[0]?.value === "__WTCAP_STATUS__") {
      log(`${session?.type ?? "?"}: ${args[1]?.value}`);
      return;
    }
    const text = args.map((a) => a.value ?? a.description ?? "").join(" ");
    if (process.env.CAPTURE_ALL_CONSOLE || CONSOLE_FILTER.test(text)) void appendFile(consoleFile, `${new Date().toISOString()} ${text}\n`);
  }
};

await send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
await send("Target.setDiscoverTargets", { discover: true });
// Attach to pages that already exist.
const { targetInfos } = await send("Target.getTargets");
for (const info of targetInfos.filter((t) => t.type === "page" && !t.attached)) {
  await send("Target.attachToTarget", { targetId: info.targetId, flatten: true });
}
log(`connected to ${version.Browser}; writing to ${out}`);

log("listening; join the game now (Ctrl-C to stop)");
