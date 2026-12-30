/*
 * capture-webtransport.js: tee every WebTransport stream and datagram the
 * Roblox web client exchanges, for diffing a stock join against ours (D3).
 *
 * It must run before the engine creates its transport, in the page and in
 * every worker. tools/capture/capture.mjs injects it over the Chrome
 * DevTools Protocol (pages via addScriptToEvaluateOnNewDocument, workers while
 * they are paused at start).
 *
 * Captured bytes are pushed out as console.debug("__WTCAP__", base64) about
 * every 100 ms, and connection events as console.debug("__WTCAP_STATUS__", text).
 * Pushing matters: engine workers are often busy in WebAssembly, so asking them
 * to evaluate code (pulling) can hang, while their console messages are
 * delivered whenever they run.
 *
 * It also captures WebSocket traffic, in case the client uses WebSockets.
 *
 * drain() returns new records since the last call as base64, little endian:
 *   u8 kind (1 = recv stream, 2 = send stream, 3 = recv datagram, 4 = send datagram,
 *            5 = WebTransport opened: payload is the URL,
 *            6 = WebSocket opened: payload is the URL, 7 = WebSocket recv, 8 = WebSocket send)
 *   u32 stream id (0 for datagrams), f64 ms since start, u32 length, bytes
 * Decode with tools/decode-capture.mjs.
 */
(() => {
  if (self.__wtCapture) return;
  const Original = self.WebTransport;
  const stats = { webTransport: 0, webSocket: 0 };
  const start = performance.now();
  let pending = [];
  let nextId = 1;

  const debug = console.debug.bind(console);
  let flushTimer = null;
  function record(kind, id, bytes) {
    const view = bytes instanceof ArrayBuffer ? new Uint8Array(bytes)
      : new Uint8Array(bytes.buffer, bytes.byteOffset ?? 0, bytes.byteLength);
    pending.push({ kind, id, t: performance.now() - start, bytes: view.slice() });
    if (!flushTimer) {
      flushTimer = setTimeout(() => {
        flushTimer = null;
        const data = drain();
        for (let i = 0; i < data.length; i += 1 << 20) debug("__WTCAP__", data.slice(i, i + (1 << 20)));
      }, 100);
    }
  }
  function announce(text) {
    debug("__WTCAP_STATUS__", text);
  }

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
      writer.write = (chunk) => {
        record(kind, id, chunk);
        return write(chunk);
      };
      return writer;
    };
    return writable;
  }

  function drain() {
    const batch = pending;
    pending = [];
    if (!batch.length) return "";
    const size = batch.reduce((sum, r) => sum + 17 + r.bytes.byteLength, 0);
    const out = new Uint8Array(size);
    const view = new DataView(out.buffer);
    let p = 0;
    for (const r of batch) {
      view.setUint8(p, r.kind);
      view.setUint32(p + 1, r.id, true);
      view.setFloat64(p + 5, r.t, true);
      view.setUint32(p + 13, r.bytes.byteLength, true);
      out.set(r.bytes, p + 17);
      p += 17 + r.bytes.byteLength;
    }
    let binary = "";
    for (let i = 0; i < out.length; i += 0x8000) binary += String.fromCharCode.apply(null, out.subarray(i, i + 0x8000));
    return btoa(binary);
  }

  const CapturingWebTransport = typeof Original !== "function" ? null : class extends Original {
    constructor(url, ...rest) {
      super(url, ...rest);
      stats.webTransport++;
      announce(`WebTransport opened ${url}`);
      record(5, 0, new TextEncoder().encode(String(url)));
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
  if (CapturingWebTransport) {
    self.WebTransport = CapturingWebTransport;
  } else {
    // Not defined yet in this context: wrap whatever gets assigned later.
    let assigned;
    Object.defineProperty(self, "WebTransport", {
      configurable: true,
      get: () => assigned,
      set: (value) => {
        assigned = typeof value !== "function" ? value : class extends value {
          constructor(url, ...rest) {
            super(url, ...rest);
            stats.webTransport++;
            announce(`WebTransport (late) opened ${url}`);
          }
        };
      }
    });
  }

  // WebSocket capture.
  const OriginalSocket = self.WebSocket;
  if (typeof OriginalSocket === "function") {
    let socketId = 1000;
    const toBytes = (data) => {
      if (typeof data === "string") return new TextEncoder().encode(data);
      if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) return data;
      return null; // Blob: read asynchronously below
    };
    self.WebSocket = class extends OriginalSocket {
      constructor(url, protocols) {
        super(url, protocols);
        stats.webSocket++;
        const id = socketId++;
        announce(`WebSocket opened ${url}`);
        record(6, id, new TextEncoder().encode(String(url)));
        this.addEventListener("message", (event) => {
          const bytes = toBytes(event.data);
          if (bytes) record(7, id, bytes);
          else if (event.data instanceof Blob) event.data.arrayBuffer().then((b) => record(7, id, b));
        });
        const send = this.send.bind(this);
        this.send = (data) => {
          const bytes = toBytes(data);
          if (bytes) record(8, id, bytes);
          else if (data instanceof Blob) data.arrayBuffer().then((b) => record(8, id, b));
          return send(data);
        };
      }
    };
  }

  self.__wtCapture = {
    drain,
    count: () => pending.length,
    status: () => `WebTransport=${typeof Original === "function" ? "hooked" : "absent"} opened=${stats.webTransport}; ` +
      `WebSocket opened=${stats.webSocket}; pending=${pending.length}`
  };
})();
