// Logs where exceptions are thrown inside the WASM client.
//
//   node client/tools/wasm-trace.mjs [--port 9222] [--out logs/wasm-trace.jsonl] [--match text]
//
// Attaches to a Chromium started with --remote-debugging-port, follows the
// page and every worker, pauses on every exception (including WebAssembly
// exceptions), records the reason and the top stack frames
// (wasm-function[N] plus byte offset), then resumes immediately. Use it to find
// the function that raises an engine error such as "bytecode corrupted".
import { appendFile, writeFile } from "node:fs/promises";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const port = Number(opt("port", 9222));
const out = opt("out", "logs/wasm-trace.jsonl");
await writeFile(out, "");

const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
const ws = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = reject;
});
let nextId = 1;
const waiting = new Map();
const send = (method, params = {}, sessionId) => {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  return new Promise((resolve) => waiting.set(id, resolve));
};
const sessions = new Map();
let pauses = 0;

async function onAttached({ sessionId, targetInfo, waitingForDebugger }) {
  const { type, url } = targetInfo;
  sessions.set(sessionId, { type, url });
  if (["page", "worker"].includes(type)) {
    await send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId);
    await send("Runtime.enable", {}, sessionId);
    await send("Runtime.setAsyncCallStackDepth", { maxDepth: 0 }, sessionId);
    await send("Debugger.enable", {}, sessionId);
    await send("Debugger.setPauseOnExceptions", { state: "all" }, sessionId);
  }
  if (waitingForDebugger) await send("Runtime.runIfWaitingForDebugger", {}, sessionId);
}

ws.onmessage = (event) => {
  const message = JSON.parse(event.data);
  if (message.id && waiting.has(message.id)) {
    waiting.get(message.id)(message.result ?? message.error);
    waiting.delete(message.id);
    return;
  }
  if (message.method === "Target.attachedToTarget") void onAttached(message.params);
  if (message.method === "Runtime.consoleAPICalled") {
    const text = (message.params.args ?? []).map((a) => a.value ?? a.description ?? "").join(" ");
    if (new RegExp(opt("match", "corrupted"), "i").test(text)) {
      const stack = (message.params.stackTrace?.callFrames ?? []).map((f) => `${f.functionName || "?"}@${f.columnNumber}`);
      void appendFile(out, JSON.stringify({ t: Date.now(), console: text.slice(0, 300), stack }) + "\n");
    }
  }
  if (message.method === "Debugger.paused") {
    const { reason, data, callFrames } = message.params;
    pauses++;
    const frames = (callFrames ?? []).slice(0, 14).map((f) => `${f.functionName || "?"}@${f.location.columnNumber}`);
    void appendFile(out, JSON.stringify({
      t: Date.now(), target: sessions.get(message.sessionId)?.type, reason,
      description: data?.description?.slice(0, 200), frames
    }) + "\n");
    void send("Debugger.resume", {}, message.sessionId);
  }
};

await send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
const { targetInfos } = await send("Target.getTargets");
for (const info of targetInfos.filter((t) => t.type === "page" && !t.attached)) {
  await send("Target.attachToTarget", { targetId: info.targetId, flatten: true });
}
console.log(`[trace] attached; writing exception pauses to ${out}`);
setInterval(() => console.log(`[trace] ${pauses} pauses so far`), 10000);
