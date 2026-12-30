// RNA control streams, answered the way the stock server does
// (logs/stock-capture/).
//
// The client opens two control streams at connect, headed
//   06 01 04 "ctrl"   and   06 01 00 "ctrl"
// and sends length-prefixed records (u32be 0x80000000 + length): first 00 00,
// then 02 <class> <u32le a> <u32le b> records. The stock server opens its own
// two control streams within ~30 ms, sends 00 00 on each, and answers every
// 02 <class> a b (u32 big-endian) with its own datagram id for that lane. Unanswered, the client falls back
// to opening flag-06 streams half a second later. RNA_CONTROL=0 disables this.
const PREFIX = 0x80000000;
const CTRL = Buffer.from("ctrl", "latin1");
export const RNA_CONTROL = process.env.RNA_CONTROL !== "0";
// Server-initiated unidirectional stream ids (3, 7, 11, ...): 7 is the game reply stream.
export const SERVER_CONTROL_STREAMS = { 4: 3, 0: 11, 6: 15 };

const record = (body) => {
  const out = Buffer.alloc(4 + body.length);
  out.writeUInt32BE(PREFIX + body.length);
  body.copy(out, 4);
  return out;
};

export function attachRnaControl(session) {
  if (!RNA_CONTROL) return;
  const buffers = new Map(); // client stream id -> { cls, pending } | null (not control)
  // Datagram lanes negotiated on the control streams (task 1.11):
  //   client: client datagram id -> { cls, kind }; server: kind -> server datagram id.
  const channels = { client: new Map(), server: new Map() };
  session.rnaChannels = channels;
  const opened = new Set();
  const serverStream = (cls) => {
    const id = SERVER_CONTROL_STREAMS[cls];
    if (id === undefined) return null;
    if (!opened.has(cls)) {
      opened.add(cls);
      session.sendOpen(id);
      session.sendData(id, Buffer.concat([Buffer.of(6, 1, cls), CTRL, record(Buffer.of(0, 0))]));
    }
    return id;
  };

  session.on("streamData", (id, chunk) => {
    let state = buffers.get(id);
    if (state === null) return;
    if (state === undefined) {
      const head = chunk;
      if (head.length < 7 || head[0] !== 6 || head[1] !== 1 || !head.subarray(3, 7).equals(CTRL)) {
        buffers.set(id, null);
        return;
      }
      if (buffers.size >= 64) { buffers.set(id, null); return; } // a client has a few control streams, not hundreds
      state = { cls: head[2], pending: head.subarray(7) };
      buffers.set(id, state);
      serverStream(state.cls);
    } else {
      state.pending = Buffer.concat([state.pending, chunk]);
    }
    if (state.pending.length > 1 << 20) { buffers.set(id, null); return; } // a record that claims to be megabytes long is not coming; stop holding it
    while (state.pending.length >= 4) {
      const size = state.pending.readUInt32BE(0) - PREFIX;
      if (size < 0 || state.pending.length < 4 + size) break;
      const body = state.pending.subarray(4, 4 + size);
      state.pending = state.pending.subarray(4 + size);
      if (body.length === 10 && body[0] === 2) {
        // 02 <class> <u32be lane kind> <u32be client datagram id>. The server
        // answers with its own datagram id for the lane: b + 3 on class 4
        // (stock: 2→5, 4→7, 6→9, 8→11) and 3 for the class-0 time-sync lane
        // (stock: 10→3). Datagram first bytes are these ids.
        const cls = body[1], kind = body.readUInt32BE(2), clientId = body.readUInt32BE(6);
        const serverId = cls === 0 ? 3 : clientId + 3;
        if ((channels.client.size >= 64 && !channels.client.has(clientId)) || (channels.server.size >= 64 && !channels.server.has(kind))) continue;
        channels.client.set(clientId, { cls, kind });
        channels.server.set(kind, serverId);
        // A client id near 2^32 has no answer (it used to throw out of the socket handler and end the process).
        if (serverId > 0xffffffff) { console.log(`rna: control lane id out of range (${clientId})`); break; }
        const reply = Buffer.from(body);
        reply.writeUInt32BE(serverId, 6);
        const out = serverStream(cls);
        if (out !== null) session.sendData(out, record(reply));
      }
    }
  });
  session.on("streamEnd", (id) => buffers.delete(id));
  session.on("streamReset", (id) => buffers.delete(id));
}
