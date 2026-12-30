import { performance } from "node:perf_hooks";

const STEP = 1 / 15;
const SPEED = 9;
const GRAVITY = 53;
const JUMP_SPEED = 13;

export function attachLocalMotion(session, sendPose) {
  let inputX = 0;
  let inputZ = 0;
  let jumpHeld = false;
  let jumpRequested = false;
  let lastInput = 0;
  let timer;
  let x = 0;
  let y = 0;
  let z = 0;
  let verticalSpeed = 0;
  let stride = 0;

  function send() {
    sendPose(x, y, z, stride);
    const packet = Buffer.alloc(13);
    packet[0] = 0x09;
    packet.writeFloatLE(x, 1);
    packet.writeFloatLE(y, 5);
    packet.writeFloatLE(z, 9);
    session.ws.send(packet);
  }

  function tick() {
    const expired = performance.now() - lastInput > 450;
    const dx = expired ? 0 : inputX;
    const dz = expired ? 0 : inputZ;
    if (jumpRequested && !expired && y === 0) verticalSpeed = JUMP_SPEED;
    jumpRequested = false;
    if (!dx && !dz && !verticalSpeed && !y && !stride) return;

    const scale = SPEED * STEP / Math.max(1, Math.hypot(dx, dz));
    const nextX = Math.max(-6, Math.min(6, x + dx * scale));
    const nextZ = Math.max(-8, Math.min(7, z + dz * scale));
    stride = nextX === x && nextZ === z ? 0 : (stride + 0.88) % (Math.PI * 2);
    x = nextX;
    z = nextZ;
    if (verticalSpeed || y) {
      y = Math.max(0, y + verticalSpeed * STEP);
      verticalSpeed = y === 0 ? 0 : verticalSpeed - GRAVITY * STEP;
    }
    send();
  }

  session.on("localInput", (packet) => {
    inputX = packet.readInt8(0) / 127;
    inputZ = packet.readInt8(1) / 127;
    const jumping = packet[2] === 1;
    jumpRequested ||= jumping && !jumpHeld;
    jumpHeld = jumping;
    lastInput = performance.now();

    if (!timer) {
      send();
      timer = setInterval(tick, STEP * 1000);
      session.once("close", () => clearInterval(timer));
    }
  });
}
