// WebTransport shim over a WebSocket.
//
// The Roblox web client's game transport (RbxTransport "RNA") is WebTransport
// over HTTP/3. Running an HTTP/3 + QUIC + TLS stack locally is a big lift, so we
// substitute the transport instead of reimplementing it: this file replaces
// globalThis.WebTransport with a shim that speaks the same API over a WebSocket
// to server/gameserver/rna.mjs.
//
// The engine only touches this part of the API:
//   new WebTransport(url, { serverCertificateHashes })
//   .ready, .closed, .close({ closeCode, reason })
//   .datagrams.readable / .datagrams.writable / .datagrams.maxDatagramSize
//   .incomingUnidirectionalStreams  (a stream of streams)
//   .createUnidirectionalStream()   (a promise of a WritableStream)
//
// Wire framing (little endian):
//   0x01 OPEN      u32 streamId
//   0x02 DATA      u32 streamId, bytes
//   0x03 FIN       u32 streamId
//   0x04 RESET     u32 streamId, u32 code
//   0x05 DATAGRAM  bytes
//   0x06 CLOSE     u16 code, utf8 reason
//   0x07 OPEN_ACK  u32 streamId

(function () {
  if (globalThis.__localWebTransport) return;
  globalThis.__localWebTransport = true;

  // Luau's print runs in an engine worker thread, so only this file (it is in front of the engine in every thread) sees it there.
  // server/tools/client-scripts/adaptive-quality prints "[reggie-scale] 0.85" to ask for a smaller picture; client/web/boot.js, on the page,
  // listens on this channel (window.__reggieScale, which the engine's resize reads).
  try {
    const control = typeof BroadcastChannel === "function" ? new BroadcastChannel("reggie-ctl") : null;
    if (control) {
      // (Also the engine's "Lost connection to the game server" (a warning from a worker thread): the page rejoins by itself, boot.js.)
      for (const kind of ["log", "info", "warn", "error"]) {
        const original = console[kind].bind(console);
        console[kind] = (...parts) => {
          const line = parts[0];
          if (typeof line === "string") {
            const at = kind === "log" || kind === "info" ? line.indexOf("[reggie-scale] ") : -1;
            if (at >= 0) { const f = parseFloat(line.slice(at + 15)); if (f >= 0.3 && f <= 1) control.postMessage({ scale: f }); }
            else if (/Lost connection to the game server|Disconnected from game, please reconnect/.test(line)) control.postMessage({ lost: true });
          }
          original(...parts);
        };
      }
    }
  } catch { /* no channel: the picture keeps its size */ }

  // The engine's fullscreen (F11 / the menu's button) asks for the canvas alone. Only that element and what is inside it stays on
  // screen then: the text entry the engine moves over a TextBox (#input-textarea, in #stage next to the canvas), our chat bar and
  // the top bar disappear, so "/" opened the chat but nothing showed and nothing could be typed. Fullscreen the whole page instead.
  if (typeof HTMLCanvasElement !== "undefined" && HTMLCanvasElement.prototype.requestFullscreen) {
    const requestCanvasFullscreen = HTMLCanvasElement.prototype.requestFullscreen;
    HTMLCanvasElement.prototype.requestFullscreen = function (options) {
      if (this.id === "canvas" && document.documentElement.requestFullscreen) return document.documentElement.requestFullscreen(options);
      return requestCanvasFullscreen.call(this, options);
    };
  }

  const T = {
    OPEN: 0x01,
    DATA: 0x02,
    FIN: 0x03,
    RESET: 0x04,
    DATAGRAM: 0x05,
    CLOSE: 0x06,
    OPEN_ACK: 0x07
  };

  const log = (...args) => console.log("[WT]", ...args);

  // Performance mode on a computer (the site's Settings): "1" under the key "performance" in IndexedDB database "reggie-settings" (the
  // site writes it; localStorage "reggie.performance" is the same for the pages), "performance_override" is what ?perf=1 / ?perf=0 on
  // the play page's address says for this visit (client/web/boot.js).
  async function performanceMode() {
    const read = (key) => new Promise((resolve) => {
      try {
        const open = indexedDB.open("reggie-settings", 1);
        open.onupgradeneeded = () => open.result.createObjectStore("kv");
        open.onerror = () => resolve(null);
        open.onsuccess = () => {
          try {
            const get = open.result.transaction("kv").objectStore("kv").get(key);
            get.onsuccess = () => { open.result.close(); resolve(get.result ?? null); };
            get.onerror = () => resolve(null);
          } catch { resolve(null); }
        };
      } catch { resolve(null); }
    });
    try {
      const forced = await read("performance_override");
      if (forced === "1" || forced === "0") return forced === "1";
      return (await read("performance")) === "1";
    } catch { return false; }
  }

  // The Performance mode switches (the site's Settings, written by client/web/boot.js under "perf_options": "lowdetail,plain,nolights";
  // ?perfopts= on the play address for one visit under "perf_options_override"). Nothing stored yet: Low detail only.
  async function performanceOptions() {
    const read = (key) => new Promise((resolve) => {
      try {
        const open = indexedDB.open("reggie-settings", 1);
        open.onupgradeneeded = () => open.result.createObjectStore("kv");
        open.onerror = () => resolve(null);
        open.onsuccess = () => {
          try {
            const get = open.result.transaction("kv").objectStore("kv").get(key);
            get.onsuccess = () => { open.result.close(); resolve(get.result ?? null); };
            get.onerror = () => resolve(null);
          } catch { resolve(null); }
        };
      } catch { resolve(null); }
    });
    try {
      const value = (await read("perf_options_override")) ?? (await read("perf_options")) ?? "lowdetail";
      return String(value).split(",").filter((o) => /^[a-z]{1,16}$/.test(o)).slice(0, 4).join(",");
    } catch { return "lowdetail"; }
  }

  function pushStream() {
    const queue = [];
    let controller = null;
    let done = false;
    const stream = new ReadableStream({
      start(c) {
        controller = c;
        for (const item of queue) c.enqueue(item);
        queue.length = 0;
        if (done) c.close();
      },
      pull() {},
      cancel() {
        done = true;
      }
    });
    return {
      stream,
      push(chunk) {
        if (done) return;
        if (controller) controller.enqueue(chunk);
        else queue.push(chunk);
      },
      close() {
        if (done) return;
        done = true;
        if (controller) {
          try {
            controller.close();
          } catch {}
        }
      }
    };
  }

  function encode(type, id, payload) {
    const body = payload ? new Uint8Array(payload) : new Uint8Array(0);
    const out = new Uint8Array((id === undefined ? 1 : 5) + body.length);
    out[0] = type;
    let offset = 1;
    if (id !== undefined) {
      const v = id >>> 0;
      out[1] = v & 0xff;
      out[2] = (v >>> 8) & 0xff;
      out[3] = (v >>> 16) & 0xff;
      out[4] = (v >>> 24) & 0xff;
      offset = 5;
    }
    out.set(body, offset);
    return out;
  }

  class LocalWebTransport {
    constructor(url, options) {
      this.url = String(url);
      this.options = options || {};
      // The engine's requested URL carries X-Rbx-Capabilities (compare with stock).
      log("engine url " + this.url.replace(/([?&][^=]*[Tt]oken[^=]*=)[^&]*/g, "$1…"));
      this.ready = new Promise((resolve, reject) => {
        this._resolveReady = resolve;
        this._rejectReady = reject;
      });
      this.closed = new Promise((resolve) => {
        this._resolveClosed = resolve;
      });

      this._nextStreamId = 0; // client-initiated unidirectional: 0, 4, 8...
      this._nextIncomingId = 3; // matches the engine shim's expectation
      this._streams = new Map(); // local stream id -> writer state
      this._incoming = pushStream();
      this._datagrams = pushStream();
      this._open = false;
      this._closed = false;
      this._stats = { packetsSent: 0, bytesSent: 0, packetsReceived: 0, bytesReceived: 0 };
      if (new URLSearchParams(location.search).get("wtStats") !== "0") {
        this.getStats = async () => ({
          smoothedRtt: 20, minRtt: 10, rttVariation: 5,
          estimatedSendRate: 20_000_000,
          packetsSent: this._stats.packetsSent, bytesSent: this._stats.bytesSent, bytesSentOverhead: 0,
          packetsReceived: this._stats.packetsReceived, bytesReceived: this._stats.bytesReceived,
          packetsLost: 0, bytesLost: 0,
          datagrams: { droppedIncoming: 0, expiredIncoming: 0, expiredOutgoing: 0, lostOutgoing: 0 }
        });
      }

      const datagrams = this._datagrams;
      this.datagrams = {
        maxDatagramSize: 1200,
        readable: datagrams.stream,
        writable: new WritableStream({
          write: async (chunk) => {
            await this.ready;
            if (this._closed) throw new Error("transport closed");
            const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
            this._send(T.DATAGRAM, undefined, bytes);
          }
        })
      };

      this.incomingUnidirectionalStreams = this._incoming.stream;

      const endpoint =
        globalThis.__rnaBridge || location.origin.replace(/^http/, "ws") + "/rna";

      void this._connect(endpoint);
    }

    async _connect(endpoint) {
      try {
        const socketUrl = new URL(endpoint);
        if (socketUrl.origin.replace(/^ws/, "http") !== location.origin) {
          throw new Error("bridge must use the local page origin");
        }
        const response = await fetch(new URL("/api/rna/token", location.origin), {
          method: "POST",
          cache: "no-store"
        });
        if (!response.ok) throw new Error(`bridge token request failed (${response.status})`);
        const { token } = await response.json();
        if (typeof token !== "string" || !token) throw new Error("missing bridge token");
        if (this._closed) return;
        socketUrl.searchParams.set("token", token);
        // The port the engine was told to connect to says which game server
        // this is for, when each runs in a process of its own (server-pool.mjs).
        try { const port = new URL(this.url).port; if (port) socketUrl.searchParams.set("port", port); } catch {}
        // The lite connection for phones: the server leaves ReplicatedStorage.Maps / .Morphs (templates only the server clones) out
        // of what it sends (server/native/replication world.rs lite_packets; the Rust game server), and waits longer for a phone that goes
        // quiet. On a phone or tablet (as in client/web/boot.js); ?lite=1 forces it on, ?lite=0 off.
        const liteParam = new URLSearchParams(location.search).get("lite");
        const phone = /Mobi|Android|iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
        // Performance mode (the site's Settings; ?perf=1 / ?perf=0 on the address): the same on a computer. Read from IndexedDB, which the
        // engine's worker threads can read and the site and the play page write (localStorage is the pages' only).
        const perf = await performanceMode();
        if (liteParam === "1" || ((phone || perf) && liteParam !== "0")) {
          socketUrl.searchParams.set("lite", "1");
          const opts = await performanceOptions();
          if (opts) socketUrl.searchParams.set("perfopts", opts);
          this._lite = true;
        }
        this._ws = new WebSocket(socketUrl);
      } catch (err) {
        this._fail(err);
        return;
      }
      this._ws.binaryType = "arraybuffer";
      this._ws.onopen = () => {
        this._open = true;
        log(this._lite ? "bridge open (lite connection)" : "bridge open");
        this._resolveReady();
        this._localControls = new BroadcastChannel("local-crossroads-controls");
        this._localControls.onmessage = ({ data }) => {
          if (!(data instanceof Int8Array) || data.length !== 3) return;
          this._send(0x08, undefined, new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
        };
      };
      this._ws.onerror = () => this._fail(new Error("bridge socket error"));
      this._ws.onclose = (ev) => {
        this._localControls?.close();
        this._localControls = null;
        if (!this._open) this._rejectReady(new Error("bridge closed before opening"));
        if (!this._closed) {
          this._closed = true;
          this._closeReaders();
          this._resolveClosed({ closeCode: ev.code || 0, reason: ev.reason || "" });
        }
      };
      this._ws.onmessage = (ev) => this._onMessage(new Uint8Array(ev.data));
    }

    _fail(err) {
      log("failed", err && err.message ? err.message : err);
      try {
        this._rejectReady(err);
      } catch {}
      if (!this._closed) {
        this._closed = true;
        this._closeReaders();
        this._resolveClosed({ closeCode: 0, reason: String(err && err.message) });
      }
    }

    _closeReaders() {
      for (const state of this._streams.values()) state.incoming.close();
      this._streams.clear();
      this._incoming.close();
      this._datagrams.close();
    }

    _send(type, id, payload) {
      if (!this._ws || this._ws.readyState !== 1) return;
      const frame = encode(type, id, payload);
      this._stats.packetsSent++;
      this._stats.bytesSent += frame.length;
      this._ws.send(frame);
    }

    // Native WebTransport exposes these; the engine's RNA glue reads getStats()
    // every few seconds (RTT, estimated send rate, counters) and skips it
    // entirely when the method is missing. The loopback bridge has no real
    // congestion controller, so RTT and send rate are fixed, generous values.
    // ?wtStats=0 leaves getStats out (the old behaviour).
    get reliability() { return "supports-unreliable"; }
    get congestionControl() { return "default"; }

    _onMessage(bytes) {
      if (!bytes.length) return;
      this._stats.packetsReceived++;
      this._stats.bytesReceived += bytes.length;
      const type = bytes[0];
      if (type === T.OPEN || type === T.DATA || type === T.FIN || type === T.RESET) {
        const wireId = bytes[1] | (bytes[2] << 8) | (bytes[3] << 16) | (bytes[4] << 24);
        const payload = bytes.subarray(5);

        if (type === T.OPEN) {
          const localId = this._nextIncomingId;
          this._nextIncomingId += 4;
          const incoming = pushStream();
          this._streams.set(wireId, { localId, incoming });
          log("incoming stream", wireId, "->", localId);
          this._incoming.push(incoming.stream);
          return;
        }

        const entry = this._streams.get(wireId);
        if (!entry) {
          log("data for unknown stream", wireId);
          return;
        }
        if (type === T.DATA) entry.incoming.push(payload);
        else if (type === T.FIN) {
          entry.incoming.close();
          this._streams.delete(wireId);
        } else if (type === T.RESET) {
          entry.incoming.close();
          this._streams.delete(wireId);
        }
        return;
      }

      if (type === 0x09 && bytes.length === 13) {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        this._localControls?.postMessage([1, 5, 9].map(offset => view.getFloat32(offset, true)));
        return;
      }

      if (type === T.DATAGRAM) {
        this._datagrams.push(bytes.subarray(1));
        return;
      }

      if (type === T.CLOSE) {
        const code = bytes.length >= 3 ? bytes[1] | (bytes[2] << 8) : 0;
        const reason = bytes.length > 3 ? new TextDecoder().decode(bytes.subarray(3)) : "";
        log("server closed", code, reason);
        this._closed = true;
        this._closeReaders();
        this._resolveClosed({ closeCode: code, reason });
        try {
          this._ws.close();
        } catch {}
      }
    }

    async createUnidirectionalStream() {
      await this.ready;
      if (this._closed) throw new Error("transport closed");
      const id = this._nextStreamId;
      this._nextStreamId += 4;
      this._send(T.OPEN, id);
      log("outgoing stream", id);
      const self = this;
      return Promise.resolve(
        new WritableStream({
          write(chunk) {
            const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
            self._send(T.DATA, id, bytes);
          },
          close() {
            self._send(T.FIN, id);
          },
          abort(reason) {
            self._send(T.RESET, id, new Uint8Array([0, 0, 0, 0]));
            void reason;
          }
        })
      );
    }

    createBidirectionalStream() {
      return Promise.reject(new Error("bidirectional streams are not supported by the local bridge"));
    }

    close(info) {
      if (this._closed) return;
      this._closed = true;
      if (!this._open) this._rejectReady(new Error("transport closed before opening"));
      const code = (info && info.closeCode) || 0;
      const reason = (info && info.reason) || "";
      const reasonBytes = new TextEncoder().encode(reason);
      const body = new Uint8Array(2 + reasonBytes.length);
      body[0] = code & 0xff;
      body[1] = (code >> 8) & 0xff;
      body.set(reasonBytes, 2);
      this._send(T.CLOSE, undefined, body);
      this._closeReaders();
      this._resolveClosed({ closeCode: code, reason });
      setTimeout(() => {
        try {
          this._ws?.close();
        } catch {}
      }, 20);
    }
  }

  Object.defineProperty(globalThis, "WebTransport", {
    configurable: true,
    writable: true,
    value: LocalWebTransport
  });

  log("WebTransport shim installed");
})();
