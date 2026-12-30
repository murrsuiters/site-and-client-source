// Server -> client physics (item 8): sends A1 items (physics.mjs encodeA1Item)
// on the server's physics lane, as the stock server does (lane kind 5;
// datagram 0x07 in stock sessions). Verified: a server-owned unanchored part
// moved only by these packets follows them on the client, with no errors.
//
// Datagram: lane | seq varint (1 byte < 64, else 0x40|hi, lo) | 00 | item.
// Items larger than one datagram are not fragmented yet: callers send one
// assembly per packet (a few dozen bytes each).
import { encodeA1Item } from "./physics.mjs";

const PHYSICS_KIND = 5;

export function createPhysicsSender(session, { classIdOf }) {
  let seq = 0;
  let step = 0;
  const start = Date.now();
  const lane = () => session.rnaChannels?.server.get(PHYSICS_KIND)
    ?? [...(session.rnaChannels?.server ?? [])].find(([kind]) => kind !== 3 && kind !== 1)?.[1];
  const header = () => {
    seq = (seq + 1) & 0x3fff;
    return seq < 64 ? Buffer.of(seq) : Buffer.of(0x40 | (seq >> 8), seq & 0xff);
  };
  /**
   * records: [{ id, className, position, rotation?, velocity?, angularVelocity? }]
   * (world space; rotation as 9 numbers). Returns how many were sent.
   */
  function send(records) {
    const id = lane();
    if (id === undefined || session.closed) return 0;
    // The step is simulation time (about 16 per 66 ms, as in stock traffic):
    // from the clock, not per call, so many sends in a burst (loose parts,
    // 3.4) do not push it ahead of real time.
    step = Math.max(step + 1, Math.round((Date.now() - start) * 16 / 66));
    let sent = 0;
    for (const record of records) {
      const classId = classIdOf(record.className);
      if (classId === undefined) continue;
      const item = encodeA1Item({ step, classId, ...record });
      session.sendDatagram(Buffer.concat([Buffer.of(id), header(), Buffer.of(0), item]));
      sent++;
    }
    return sent;
  }
  return { send };
}
