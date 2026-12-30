// ==UserScript==
// @name         Roblox web client capture
// @namespace    rblx-wasm-private-server
// @version      1.2
// @description  Records a Roblox web client session (WebTransport, WebSocket, and Roblox API requests such as the join reply and client settings) to a file, for comparing a stock join with the private server.
// @match        https://www.roblox.com/games/*
// @match        https://play.roblox.com/*
// @run-at       document-start
// @grant        none
// @inject-into  page
// ==/UserScript==
//
// How to use (Tampermonkey or Violentmonkey, desktop Chrome or Edge):
//   1. Install this script and make sure it is enabled.
//   2. Open a game and press Play so the web client starts. A small
//      "Save capture" button appears at the bottom left of the play page.
//   3. Play for about a minute: walk with W, jump, turn the camera.
//   4. Press "Save capture". It downloads rbx-capture-<time>.bin.
//      Automatic: in the PrivateServerTest place the AutoRun script plays
//      the test by itself; the capture saves on its own when the game
//      sends "[test] autorun done" (its LogRelay RemoteEvent), or 180 s
//      after the game connects.
//   5. Upload that file. It contains your session's join ticket and tokens,
//      so don't post it publicly; it's kept out of git on our side.
//
// File format (same as tools/capture/capture-webtransport.js, little endian):
//   u8 kind | u32 id | f64 ms since start | u32 length | bytes
//   kind 1 recv stream, 2 send stream, 3 recv datagram, 4 send datagram,
//   5 WebTransport URL, 6 WebSocket URL, 7 WebSocket recv, 8 WebSocket send,
//   9 context note (text), 10 HTTP exchange (JSON: url, method, status,
//   request and response bodies), 11 console line (text: "level text";
//   only lines with "[test]", "CreatorOutput", "CreatorError" or "Error").
// Decode with: node tools/capture/decode-capture.mjs <file>
//              node tools/capture/capture-http.mjs <file> <out.json>

(function () {
  "use strict";

  // Everything in HOOK runs in the page and again inside each engine worker,
  // so it must be self-contained (it is copied into workers as source text).
  const HOOK = function (contextName, channelName) {
    if (self.__rbxCapture) return;
    const start = Date.now();
    const channel = new BroadcastChannel(channelName);
    const done = new BroadcastChannel(channelName + "-done");
    let nextId = (Math.floor(Math.random() * 4000) + 1) * 1000000;
    let pending = [];
    let timer = null;

    function toBytes(data) {
      if (typeof data === "string") return new TextEncoder().encode(data);
      if (data instanceof ArrayBuffer) return new Uint8Array(data);
      if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      return null;
    }
    // The test place's LogRelay sends "[test] autorun done" to the server
    // as a plain string; seeing it on a send stream means the run is over.
    const DONE = new TextEncoder().encode("[test] autorun done");
    function hasDone(bytes) {
      outer: for (let i = 0; i + DONE.length <= bytes.length; i++) {
        if (bytes[i] !== DONE[0]) continue;
        for (let j = 1; j < DONE.length; j++) if (bytes[i + j] !== DONE[j]) continue outer;
        return true;
      }
      return false;
    }
    function record(kind, id, data) {
      const bytes = toBytes(data);
      if (!bytes) return;
      pending.push({ kind, id, t: Date.now() - start, bytes: bytes.slice() });
      if (!timer) timer = setTimeout(flush, 100);
      if (kind === 2 && hasDone(bytes)) setTimeout(() => { flush(); done.postMessage(contextName); }, 2000);
    }
    function flush() {
      timer = null;
      if (!pending.length) return;
      const batch = pending;
      pending = [];
      const size = batch.reduce((sum, r) => sum + 17 + r.bytes.byteLength, 0);
      const out = new Uint8Array(size);
      const view = new DataView(out.buffer);
      let p = 0;
      for (const r of batch) {
        view.setUint8(p, r.kind);
        view.setUint32(p + 1, r.id >>> 0, true);
        view.setFloat64(p + 5, r.t + start, true);
        view.setUint32(p + 13, r.bytes.byteLength, true);
        out.set(r.bytes, p + 17);
        p += 17 + r.bytes.byteLength;
      }
      channel.postMessage(out.buffer, [out.buffer]);
    }
    const note = (text) => record(9, 0, `context ${contextName}: ${text}`);

    // --- Console: keep the game's own output ([test] lines, errors) -------
    for (const level of ["log", "info", "warn", "error", "debug"]) {
      const original = console[level];
      if (typeof original !== "function") continue;
      console[level] = function () {
        try {
          const text = Array.prototype.map.call(arguments, (a) => typeof a === "string" ? a : String(a)).join(" ");
          if (/\[test\]|CreatorOutput|CreatorError|Error/.test(text)) {
            record(11, 0, `${level} ${text.slice(0, 4000)}`);
            if (text.includes("[test] autorun done")) { flush(); done.postMessage(contextName); }
          }
        } catch (error) {}
        return original.apply(this, arguments);
      };
    }

    // --- WebTransport ---------------------------------------------------
    function teeReadable(readable, kind, id) {
      const [mine, theirs] = readable.tee();
      (async () => {
        const reader = mine.getReader();
        for (;;) {
          const { value, done } = await reader.read().catch(() => ({ done: true }));
          if (done) break;
          if (value) record(kind, id, value);
        }
      })();
      return theirs;
    }
    function wrapWritable(writable, kind, id) {
      const getWriter = writable.getWriter.bind(writable);
      writable.getWriter = () => {
        const writer = getWriter();
        const write = writer.write.bind(writer);
        writer.write = (chunk) => { record(kind, id, chunk); return write(chunk); };
        return writer;
      };
      return writable;
    }
    function hookWebTransport(Original) {
      return class extends Original {
        constructor(url, ...rest) {
          super(url, ...rest);
          note(`WebTransport opened ${url}`);
          record(5, 0, String(url));
          const incoming = this.incomingUnidirectionalStreams;
          Object.defineProperty(this, "incomingUnidirectionalStreams", {
            value: incoming.pipeThrough(new TransformStream({
              transform: (stream, controller) => controller.enqueue(teeReadable(stream, 1, nextId++))
            }))
          });
          const datagrams = this.datagrams;
          const readable = teeReadable(datagrams.readable, 3, 0);
          const writable = wrapWritable(datagrams.writable, 4, 0);
          Object.defineProperty(this, "datagrams", {
            value: new Proxy(datagrams, {
              get: (target, key) => {
                if (key === "readable") return readable;
                if (key === "writable") return writable;
                const value = Reflect.get(target, key);
                return typeof value === "function" ? value.bind(target) : value;
              }
            })
          });
        }
        async createUnidirectionalStream(...args) {
          return wrapWritable(await super.createUnidirectionalStream(...args), 2, nextId++);
        }
      };
    }
    if (typeof self.WebTransport === "function") self.WebTransport = hookWebTransport(self.WebTransport);

    // --- WebSocket ------------------------------------------------------
    if (typeof self.WebSocket === "function") {
      const OriginalSocket = self.WebSocket;
      self.WebSocket = class extends OriginalSocket {
        constructor(url, protocols) {
          super(url, protocols);
          const id = nextId++;
          record(6, id, String(url));
          this.addEventListener("message", (event) => {
            if (event.data instanceof Blob) event.data.arrayBuffer().then((b) => record(7, id, b));
            else record(7, id, event.data);
          });
          const send = this.send.bind(this);
          this.send = (data) => {
            if (data instanceof Blob) data.arrayBuffer().then((b) => record(8, id, b));
            else record(8, id, data);
            return send(data);
          };
        }
      };
    }

    // --- HTTP: Roblox API calls (join reply, client settings, ...) -------
    const MAX_BODY = 4 * 1024 * 1024;
    function interesting(url) {
      try {
        const u = new URL(url, self.location.href);
        return /(^|\.)roblox\.com$/.test(u.hostname);
      } catch { return false; }
    }
    function textOf(body) {
      if (body == null) return "";
      if (typeof body === "string") return body.slice(0, MAX_BODY);
      if (body instanceof URLSearchParams) return body.toString();
      const bytes = toBytes(body);
      return bytes ? new TextDecoder().decode(bytes.subarray(0, MAX_BODY)) : `[${Object.prototype.toString.call(body)}]`;
    }
    function http(entry) {
      record(10, 0, JSON.stringify({ context: contextName, ...entry }));
    }
    if (typeof self.fetch === "function") {
      const originalFetch = self.fetch;
      self.fetch = function (input, init) {
        const url = typeof input === "string" ? input : input && input.url;
        const promise = originalFetch.apply(this, arguments);
        if (!url || !interesting(url)) return promise;
        const method = (init && init.method) || (input && input.method) || "GET";
        const requestBody = textOf(init && init.body);
        promise.then((response) => {
          const type = response.headers.get("content-type") || "";
          if (!/json|text|javascript|xml/.test(type)) {
            http({ url, method, status: response.status, requestBody, responseType: type, responseBody: null });
            return;
          }
          response.clone().text().then((text) => http({
            url, method, status: response.status, requestBody, responseType: type,
            responseBody: text.slice(0, MAX_BODY)
          }), () => {});
        }, (error) => http({ url, method, requestBody, error: String(error) }));
        return promise;
      };
    }
    if (typeof self.XMLHttpRequest === "function") {
      const proto = self.XMLHttpRequest.prototype;
      const open = proto.open;
      const send = proto.send;
      proto.open = function (method, url) {
        this.__rbxCap = { method, url: String(url) };
        return open.apply(this, arguments);
      };
      proto.send = function (body) {
        const info = this.__rbxCap;
        if (info && interesting(info.url)) {
          const requestBody = textOf(body);
          this.addEventListener("loadend", () => {
            const done = (responseBody) => http({ url: info.url, method: info.method, status: this.status,
              requestBody, responseType: this.responseType, responseBody });
            try {
              // The engine's own requests (join-game among them) come from its
              // workers with responseType "arraybuffer".
              const type = this.responseType;
              if (type === "" || type === "text") done(this.responseText.slice(0, MAX_BODY));
              else if (type === "json") done(JSON.stringify(this.response).slice(0, MAX_BODY));
              else if (type === "arraybuffer" && this.response) done(textOf(this.response));
              else if (type === "blob" && this.response) this.response.text().then((t) => done(t.slice(0, MAX_BODY)), () => done(null));
              else done(null);
            } catch { done(null); }
          });
        }
        return send.apply(this, arguments);
      };
    }

    // --- Workers: start engine workers through a hooking wrapper ---------
    if (typeof self.Worker === "function") {
      const OriginalWorker = self.Worker;
      const hookSource = self.__rbxCaptureHookSource;
      self.Worker = function (url, options) {
        try {
          if (hookSource && !(options && options.type === "module")) {
            const href = new URL(String(url), self.location.href).href;
            // The engine loads workers through stub.js?src=<engine script>,
            // which reads its own location; a wrapper has a blob: location,
            // so load the engine script directly (the stub only checks it).
            const parsed = new URL(href);
            const target = /\/stub\.js$/.test(parsed.pathname) && parsed.searchParams.get("src") || href;
            const name = (options && options.name) || "worker";
            const source = `self.__rbxCaptureHookSource=${JSON.stringify(hookSource)};` +
              `(${hookSource})(${JSON.stringify(contextName + "/" + name)}, ${JSON.stringify(channelName)});` +
              `importScripts(${JSON.stringify(target)});`;
            const blob = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
            return new OriginalWorker(blob, options);
          }
        } catch (error) {
          note(`worker wrap failed: ${error}`);
        }
        return new OriginalWorker(url, options);
      };
      self.Worker.prototype = OriginalWorker.prototype;
    }

    note(`hooked ${self.location.href}`);
    self.__rbxCapture = { flush };
  };

  // --- Page side: collect batches from every context, offer a download ----
  const CHANNEL = "rbx-capture-" + Math.random().toString(36).slice(2);
  const chunks = [];
  let total = 0;
  const collector = new BroadcastChannel(CHANNEL);
  let fallback = null;
  collector.onmessage = (event) => {
    const bytes = new Uint8Array(event.data);
    chunks.push(bytes);
    total += event.data.byteLength;
    updateButton();
    // Fallback auto-save: 180 s after the first game datagram (kind 3/4).
    if (!fallback && !saved) {
      const view = new DataView(event.data);
      for (let p = 0; p + 17 <= bytes.length; p += 17 + view.getUint32(p + 13, true)) {
        const kind = bytes[p];
        if (kind === 3 || kind === 4) { fallback = setTimeout(() => autoSave("timer"), 180000); break; }
      }
    }
  };
  // The game printed "[test] autorun done": save once, a moment later.
  let saved = false;
  function autoSave(why) {
    if (saved) return;
    saved = true;
    clearTimeout(fallback);
    if (button) button.textContent = `Saving (${why})...`;
    setTimeout(save, 1500);
  }
  new BroadcastChannel(CHANNEL + "-done").onmessage = () => autoSave("autorun done");

  window.__rbxCaptureHookSource = HOOK.toString();
  HOOK("page", CHANNEL);

  let button = null;
  function updateButton() {
    if (!button) return;
    button.textContent = `Save capture (${(total / 1024).toFixed(0)} KB)`;
  }
  function save() {
    window.__rbxCapture && window.__rbxCapture.flush();
    setTimeout(() => {
      const blob = new Blob(chunks, { type: "application/octet-stream" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `rbx-capture-${new Date().toISOString().replace(/[:.]/g, "-")}.bin`;
      document.body.appendChild(a);
      a.click();
      a.remove();
    }, 300);
  }
  function addButton() {
    if (button || !document.body) return;
    button = document.createElement("button");
    button.style.cssText = "position:fixed;left:12px;bottom:12px;z-index:2147483647;padding:8px 12px;" +
      "font:600 13px system-ui,sans-serif;background:#1f6feb;color:#fff;border:0;border-radius:6px;cursor:pointer;opacity:.9";
    button.addEventListener("click", save);
    document.body.appendChild(button);
    updateButton();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", addButton);
  else addButton();
})();
