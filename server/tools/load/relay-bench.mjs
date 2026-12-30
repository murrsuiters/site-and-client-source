// The new movement relay under load: N players on real sockets, each sending
// 20 movement and 15 limb updates a second, as relay-bench.mjs does for the
// old send-on-arrival relay.
//   node relay-bench2.mjs <players> <seconds> <crowd|spread>
// crowd: everyone within 60 studs, all moving (the worst case).
// spread: over a 1,500-stud map, 40% standing still.
import { createServer } from "node:http";
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
const ROOT = fileURLToPath(new URL("../..", import.meta.url)).replace(/\/$/, "");
const N = Number(process.argv[2] ?? 50), SECONDS = Number(process.argv[3] ?? 8), MODE = process.argv[4] ?? "crowd";
if (process.argv[2] === "sink") {
  const { default: net } = await import("node:net");
  const count = Number(process.argv[3]), port = Number(process.argv[4]);
  let open = 0, bytes = 0;
  for (let i = 0; i < count; i++) {
    const socket = net.connect(port, "127.0.0.1", () => socket.write(`GET /rna HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`));
    socket.once("data", () => { if (++open === count) process.send({ ready: true }); });
    socket.on("data", (chunk) => { bytes += chunk.length; });
    socket.on("error", () => {});
  }
  process.on("message", () => process.send({ bytes }));
} else {
  const { attachWebSocket } = await import(`${ROOT}/gameserver/ws.mjs`);
  const { createPhysicsSender } = await import(`${ROOT}/gameserver/physics-sender.mjs`);
  const { createMovementRelay } = await import(`${ROOT}/gameserver/movement-relay.mjs`);
  const { EventEmitter } = await import("node:events");
  const server = createServer();
  let reliable = 0;
  const hub = createMovementRelay({
    propertyUpdate: (instance, prop, value) => Buffer.alloc(14, 3), // a Motor6D angle item is about this size
    sendItems: (session, items) => { reliable++; session.sendData(7, Buffer.concat(items)); }
  });
  const players = [];
  attachWebSocket(server, "/rna", (ws) => {
    const session = Object.assign(new EventEmitter(), { closed: false, ws, rnaChannels: { server: new Map([[5, 9]]) },
      sendDatagram: (payload) => ws.send(Buffer.concat([Buffer.from([4]), Buffer.from(payload)])),
      sendData: (id, payload) => { const head = Buffer.alloc(5); head[0] = 2; head.writeUInt32LE(id, 1); ws.send(Buffer.concat([head, Buffer.from(payload)])); } });
    const i = players.length;
    const range = MODE === "crowd" ? 60 : 1500;
    players.push({ entry: hub.add(session, createPhysicsSender(session, { classIdOf: () => 12 })), x: Math.random() * range, z: Math.random() * range,
      idle: MODE !== "crowd" && Math.random() < 0.4, heading: Math.random() * 6.28, motors: [0, 1, 2, 3, 4, 5].map((m) => ({ player: i, m })), t: 0 });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const child = fork(fileURLToPath(import.meta.url), ["sink", String(N), String(server.address().port)]);
  await new Promise((r) => child.once("message", r));
  const startCpu = process.cpuUsage(), start = Date.now();
  let rootDue = 0, jointDue = 0;
  await new Promise((done) => {
    const step = () => {
      const elapsed = (Date.now() - start) / 1000;
      if (elapsed >= SECONDS) return done();
      const rootTarget = Math.floor(elapsed * 20 * N), jointTarget = Math.floor(elapsed * 15 * N);
      while (rootDue < rootTarget) {
        const p = players[rootDue++ % N];
        if (!p.idle) { p.x += Math.cos(p.heading) * 0.8; p.z += Math.sin(p.heading) * 0.8; if (Math.random() < 0.02) p.heading += 1; }
        hub.update(p.entry, { id: 1000 + (rootDue % N), className: "Part", position: [p.x, 3, p.z], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
          velocity: p.idle ? [0, 0, 0] : [Math.cos(p.heading) * 16, 0, Math.sin(p.heading) * 16], angularVelocity: [0, 0, 0] });
      }
      while (jointDue < jointTarget) {
        const p = players[jointDue++ % N];
        p.t += 0.4;
        hub.joints(p.entry, p.motors, p.idle ? [0, 0, 0, 0, 0, 0] : [Math.sin(p.t), -Math.sin(p.t), -Math.sin(p.t), Math.sin(p.t), 0, 0], p);
      }
      setTimeout(step, 5);
    };
    step();
  });
  const cpu = process.cpuUsage(startCpu), wall = (Date.now() - start) / 1000;
  const bytes = await new Promise((r) => { child.once("message", (m) => r(m.bytes)); child.send("bytes"); });
  const s = hub.stats;
  console.log(`${String(N).padStart(3)} players, ${MODE}: server CPU ${(100 * (cpu.user + cpu.system) / 1e6 / wall).toFixed(0)}% of one core; ` +
    `${Math.round(s.roots / wall).toLocaleString()} movement + ${Math.round(s.joints / wall).toLocaleString()} limb updates/s in ${Math.round(s.writes / wall).toLocaleString()} socket writes/s; ` +
    `${(bytes * 8 / wall / 1e6).toFixed(1)} Mbit/s total, ${(bytes / wall / N / 1024).toFixed(1)} KB/s per player; slowest tick ${s.maxTickMs} ms; over budget ${Math.round(s.overBudget / wall)}/s`);
  child.kill(); server.close(); process.exit(0);
}
