import { attachRnaControl } from "./rna-control.mjs";
// Game server: RakNet (UDP, native clients) + RNA bridge (WebSocket, web client).
//
// What it does today:
//   - completes the RakNet handshake, keeps reliability/ordering/acks/splits
//   - logs every game packet with a decoded name
//   - answers 0x90 ID_PROTOCOL_SYNC with a valid (empty) 0x83 ID_DATA join
//   - reads the WASM join channel and sends the local place's initial instances
//
// The native UDP path still replies with an empty join.

import { attachDatagramPing } from "./datagrams.mjs";
import { dumpClientTraffic } from "./traffic-dump.mjs";
import { RakNetServer, Reliability } from "./raknet.mjs";
import { mountRna } from "./rna.mjs";
import { attachRnaGame } from "./rna-game.mjs";
import { buildData, buildJoinData, packetName, scanData, parseProtocolSync } from "./protocol.mjs";
import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

export async function startGameServer({
  port = Number(process.env.GAME_PORT || 53640),
  host = "0.0.0.0",
  logPath = null,
  captureDir = null,
  authorizeRna,
  acceptRnaJoinTicket,
  preparePlace,
  onLog = () => {},
  httpServer = null
} = {}) {
  const lines = [];
  const log = (line) => {
    const text = `[game] ${line}`;
    lines.push(text);
    onLog(text);
    if (lines.length > 500) lines.shift();
    if (logPath) {
      appendFile(logPath, JSON.stringify({ t: new Date().toISOString(), line }) + "\n").catch(() => {});
    }
  };

  if (logPath) await mkdir(dirname(logPath), { recursive: true }).catch(() => {});

  const server = new RakNetServer({ port, host, log });

  server.on("connect", ({ address, port: p }) => {
    log(`raknet connect ${address}:${p}`);
  });

  server.on("packet", (data) => {
    if (!data.length) return;
    const id = data[0];
    log(`raknet packet 0x${id.toString(16)} ${packetName(id)} ${data.length}B`);

    if (id === 0x90) {
      try {
        const sync = parseProtocolSync(data.subarray(1));
        log(`protocol sync schema=${sync.schemaVersion} flags=${sync.requestedFlags.length} joinData=${sync.joinData.slice(0, 200)}`);
      } catch (err) {
        log(`protocol sync parse failed (encrypted?): ${err.message}`);
      }
      // Reply with a valid but empty join. Real instances need the schema.
      const body = buildData([{ id: 0x0b, payload: buildJoinData([]) }]);
      server.send(Buffer.concat([Buffer.from([0x83]), body]), Reliability.RELIABLE_ORDERED, 0);
      log("sent 0x83 ID_DATA join (0 instances)");
      return;
    }

    if (id === 0x83) {
      const ids = scanData(data.subarray(1));
      log(`data subpackets: ${ids.map((s) => s.name).join(", ") || "(none)"}`);
    }
  });

  server.on("disconnect", () => log("raknet disconnect"));
  server.on("drop", (info) => log(`drop ${JSON.stringify(info)}`));

  await server.listen();

  let sessions = null;
  if (httpServer) {
    sessions = mountRna(httpServer, {
      log,
      captureDir,
      authorize: authorizeRna,
      onSession: (session) => {
        attachRnaGame(session, { acceptTicket: acceptRnaJoinTicket, preparePlace });
        attachDatagramPing(session);
        attachRnaControl(session);
        // Kind 3: raw stream data, prefixed with the u32le stream id.
        session.on("streamData", (id, payload) => {
          const head = Buffer.alloc(4);
          head.writeUInt32LE(id);
          dumpClientTraffic(3, Buffer.concat([head, payload]));
        });
        session.on("datagram", (payload) => {
          dumpClientTraffic(2, payload);
          // DATAGRAM_ECHO=<hex byte>: answer each 0x0C datagram with the same
          // bytes under that first byte (experiment, task 1.11).
          if (process.env.DATAGRAM_ECHO && payload[0] === 0x0c) {
            const reply = Buffer.from(payload);
            reply[0] = parseInt(process.env.DATAGRAM_ECHO, 16);
            session.sendDatagram(reply);
          }
          log(`rna datagram ${payload.length}B first=0x${payload[0]?.toString(16) ?? "??"} ${packetName(payload[0] ?? 0)}`);
        });
      }
    });
  }

  return {
    port: server.port,
    server,
    sessions,
    lines,
    log,
    stop() {
      server.close();
    }
  };
}

// Standalone: node gameserver/index.mjs
if (import.meta.url === `file://${process.argv[1].replace(/\\/g, "/")}`) {
  const gs = await startGameServer({
    port: Number(process.env.GAME_PORT || 53640),
    captureDir: process.env.RNA_CAPTURE_DIR || null
  });
  console.log(`game server on udp://127.0.0.1:${gs.port}`);
}
