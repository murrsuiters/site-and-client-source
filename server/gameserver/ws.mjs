// Minimal RFC 6455 WebSocket server, zero dependencies.
//
// Only what the WebTransport bridge needs: binary frames, ping/pong, close,
// and fragmentation reassembly. No extensions, no compression, no subprotocols.

import crypto from "node:crypto";
import { EventEmitter } from "node:events";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

const OP = {
  CONT: 0x0,
  TEXT: 0x1,
  BINARY: 0x2,
  CLOSE: 0x8,
  PING: 0x9,
  PONG: 0xa
};

function frame(opcode, payload) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  header[0] = 0x80 | opcode;
  return Buffer.concat([header, payload]);
}

// A client may not make this process hold more than this for one message (a frame
// header can claim any size, and fragments could go on forever).
const MAX_MESSAGE = 4 * 1024 * 1024;
export class WebSocket extends EventEmitter {
  constructor(socket, req) {
    super();
    this.socket = socket;
    this.req = req;
    this.buffer = Buffer.alloc(0);
    this.fragments = [];
    this.fragmentBytes = 0;
    this.fragmentOpcode = 0;
    this.closed = false;
    this.remoteAddress = `${req.socket.remoteAddress}:${req.socket.remotePort}`;

    socket.on("data", (chunk) => this._onData(chunk));
    socket.on("close", () => this._finish());
    socket.on("error", (err) => {
      this.emit("error", err);
      this._finish();
    });
  }

  _onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const parsed = this._parseFrame();
      if (!parsed) return;
      const { fin, opcode, payload } = parsed;
      this._handleFrame(fin, opcode, payload);
    }
  }

  _parseFrame() {
    const b = this.buffer;
    if (b.length < 2) return null;

    const fin = (b[0] & 0x80) !== 0;
    const opcode = b[0] & 0x0f;
    const masked = (b[1] & 0x80) !== 0;
    let len = b[1] & 0x7f;
    let offset = 2;

    if (len === 126) {
      if (b.length < 4) return null;
      len = b.readUInt16BE(2);
      offset = 4;
    } else if (len === 127) {
      if (b.length < 10) return null;
      len = Number(b.readBigUInt64BE(2));
      offset = 10;
    }
    if (len > MAX_MESSAGE) { this.close(1009); this.socket.destroy(); this.buffer = Buffer.alloc(0); return null; } // 1009: message too big

    let mask = null;
    if (masked) {
      if (b.length < offset + 4) return null;
      mask = b.subarray(offset, offset + 4);
      offset += 4;
    }

    if (b.length < offset + len) return null;

    let payload = b.subarray(offset, offset + len);
    if (mask) {
      const out = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i++) out[i] = payload[i] ^ mask[i & 3];
      payload = out;
    } else {
      payload = Buffer.from(payload);
    }

    this.buffer = b.subarray(offset + len);
    return { fin, opcode, payload };
  }

  _handleFrame(fin, opcode, payload) {
    if (opcode === OP.CLOSE) {
      this.close(payload.length >= 2 ? payload.readUInt16BE(0) : 1000);
      return;
    }
    if (opcode === OP.PING) {
      this._write(frame(OP.PONG, payload));
      return;
    }
    if (opcode === OP.PONG) {
      this.emit("pong", payload);
      return;
    }

    if (opcode === OP.CONT) {
      this.fragmentBytes += payload.length;
      if (this.fragmentBytes > MAX_MESSAGE) { this.fragments = []; this.fragmentBytes = 0; this.close(1009); this.socket.destroy(); return; }
      this.fragments.push(payload);
      if (fin) {
        const whole = Buffer.concat(this.fragments);
        const op = this.fragmentOpcode;
        this.fragments = [];
        this.fragmentBytes = 0;
        this.fragmentOpcode = 0;
        this._deliver(op, whole);
      }
      return;
    }

    if (!fin) {
      this.fragmentOpcode = opcode;
      this.fragments = [payload];
      this.fragmentBytes = payload.length;
      return;
    }

    this._deliver(opcode, payload);
  }

  _deliver(opcode, payload) {
    if (opcode === OP.TEXT) this.emit("message", payload.toString("utf8"), false);
    else this.emit("message", payload, true);
  }

  _write(buf) {
    if (this.closed) return false;
    try {
      this.socket.write(buf);
      return true;
    } catch {
      this._finish();
      return false;
    }
  }

  send(data) {
    const payload = Buffer.isBuffer(data) ? data : Buffer.from(data);
    return this._write(frame(OP.BINARY, payload));
  }

  sendText(text) {
    return this._write(frame(OP.TEXT, Buffer.from(String(text), "utf8")));
  }

  ping() {
    return this._write(frame(OP.PING, Buffer.alloc(0)));
  }

  close(code = 1000, reason = "") {
    if (this.closed) return;
    const r = Buffer.from(reason, "utf8");
    const payload = Buffer.alloc(2 + r.length);
    payload.writeUInt16BE(code, 0);
    r.copy(payload, 2);
    this._write(frame(OP.CLOSE, payload));
    this._finish();
  }

  _finish() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.socket.end();
    } catch {}
    this.emit("close");
  }
}

/**
 * Attach a WebSocket endpoint to an existing http.Server.
 * @param {import("node:http").Server} server
 * @param {string} path
 * @param {(ws: WebSocket, req: import("node:http").IncomingMessage) => void} onConnection
 */
export function attachWebSocket(server, path, onConnection, authorize) {
  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname !== path) {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const key = req.headers["sec-websocket-key"];
    if (!key) {
      socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    if (authorize && !authorize(req, url)) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    const accept = crypto.createHash("sha1").update(key + WS_GUID).digest("base64");
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "",
        ""
      ].join("\r\n")
    );
    if (head && head.length) socket.unshift(head);
    const ws = new WebSocket(socket, req);
    onConnection(ws, req);
  });
}
