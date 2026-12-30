(() => {
  "use strict";

  const launch = new URL(location.href);
  if (launch.searchParams.get("localLook") !== "1" || !window.WebGL2RenderingContext) return;
  launch.searchParams.set("renderer", "webgl");
  history.replaceState(history.state, "", launch);

  const canvas = document.getElementById("canvas");
  document.documentElement.classList.add("local-look");
  canvas.style.touchAction = "none";

  const radians = Math.PI / 180;
  let yaw = 0;
  let pitch = 0;
  let zoom = 1;
  let drag;
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const length = (v) => Math.sqrt(dot(v, v));

  let position = null;
  if (launch.searchParams.get("placeId") === "1818") {
    const channel = new BroadcastChannel("local-crossroads-controls");
    const keys = new Set();
    const touches = new Map();
    const buttons = document.getElementById("local-controls");
    const supported = ["KeyW", "KeyA", "KeyS", "KeyD", "Space"];
    let jump = false;
    let wasActive = false;

    channel.onmessage = ({ data }) => {
      if (Array.isArray(data) && data.length === 3 && data.every(Number.isFinite)) {
        position = data;
      }
    };
    const setKey = (event, pressed) => {
      if (!supported.includes(event.code)) return;
      if (pressed && event.target !== canvas && event.target !== document.body) return;
      event.preventDefault();
      if (pressed && event.code === "Space" && !event.repeat) jump = true;
      if (pressed) keys.add(event.code);
      else keys.delete(event.code);
    };
    window.addEventListener("keydown", (event) => setKey(event, true), true);
    window.addEventListener("keyup", (event) => setKey(event, false), true);
    window.addEventListener("blur", () => {
      keys.clear();
      touches.clear();
      jump = false;
    });
    for (const button of buttons.querySelectorAll("button")) {
      button.addEventListener("pointerdown", (event) => {
        event.preventDefault();
        button.setPointerCapture(event.pointerId);
        touches.set(event.pointerId, button.dataset.key);
        if (button.dataset.key === "Space") jump = true;
      });
      button.addEventListener("lostpointercapture", (event) => touches.delete(event.pointerId));
    }

    const timer = setInterval(() => {
      if (!document.getElementById("loading-overlay").hidden || document.hidden) return;
      const held = new Set([...keys, ...touches.values()]);
      const x = Number(held.has("KeyD")) - Number(held.has("KeyA"));
      const z = Number(held.has("KeyS")) - Number(held.has("KeyW"));
      const active = Boolean(x || z || jump || held.has("Space"));
      if (!position || active || wasActive) {
        const dx = Math.cos(yaw) * x + Math.sin(yaw) * z;
        const dz = Math.cos(yaw) * z - Math.sin(yaw) * x;
        const scale = 127 / Math.max(1, Math.hypot(dx, dz));
        channel.postMessage(Int8Array.of(Math.round(dx * scale), Math.round(dz * scale), Number(jump || held.has("Space"))));
      }
      wasActive = active;
      jump = false;
    }, 66);
    window.addEventListener("pagehide", () => {
      clearInterval(timer);
      channel.close();
    }, { once: true });
  }

  canvas.addEventListener("contextmenu", (event) => event.preventDefault());
  canvas.addEventListener("pointerdown", (event) => {
    if (drag || (event.pointerType !== "touch" && event.button !== 2)) return;
    event.preventDefault();
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener("pointermove", (event) => {
    if (drag?.id !== event.pointerId) return;
    yaw = clamp(yaw - (event.clientX - drag.x) * 0.16 * radians, -35 * radians, 35 * radians);
    pitch = clamp(pitch - (event.clientY - drag.y) * 0.16 * radians, -22 * radians, 22 * radians);
    drag.x = event.clientX;
    drag.y = event.clientY;
  });
  canvas.addEventListener("lostpointercapture", (event) => {
    if (drag?.id === event.pointerId) drag = undefined;
  });
  canvas.addEventListener("wheel", (event) => {
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? canvas.clientHeight : 1;
    zoom = clamp(zoom * Math.exp(-event.deltaY * unit * 0.001), 1, 2.2);
  }, { passive: false });
  canvas.addEventListener("keydown", (event) => {
    if (event.code !== "KeyR" || event.repeat) return;
    yaw = pitch = 0;
    zoom = 1;
  });

  function isPerspectiveView(values) {
    const right = values.subarray(32, 35);
    const up = values.subarray(36, 39);
    const back = values.subarray(40, 43);
    const w = values.subarray(12, 15);
    const unit = (v) => Math.abs(length(v) - 1) < 0.002;
    return unit(right) && unit(up) && unit(back) &&
      Math.abs(dot(w, back) + 1) < 0.002 &&
      dot(values.subarray(0, 3), right) > 0.3 &&
      dot(values.subarray(4, 7), up) > 1.05 &&
      values[47] === 1;
  }

  function rotateView(values) {
    const right = values.slice(32, 35);
    const up = values.slice(36, 39);
    const back = values.slice(40, 43);
    const eye = values.slice(44, 47);
    const horizontal = dot(values.subarray(0, 3), right);
    const vertical = dot(values.subarray(4, 7), up);
    const depthScale = -dot(values.subarray(8, 11), back);
    const depthOffset = values[11] - depthScale * values[15];
    if (position) {
      for (let axis = 0; axis < 3; axis++) eye[axis] += position[axis];
      values.set(eye, 44);
    }
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const aroundY = ([x, y, z]) => [cy * x + sy * z, y, cy * z - sy * x];
    const nextRight = aroundY(right);
    const tiltedUp = up.map((value, axis) => cp * value + sp * back[axis]);
    const tiltedBack = back.map((value, axis) => cp * value - sp * up[axis]);
    const nextUp = aroundY(tiltedUp);
    const nextBack = aroundY(tiltedBack);
    const writeRow = (offset, axis, scale, bias = 0) => {
      values[offset] = axis[0] * scale;
      values[offset + 1] = axis[1] * scale;
      values[offset + 2] = axis[2] * scale;
      values[offset + 3] = -dot(axis, eye) * scale + bias;
    };
    writeRow(0, nextRight, horizontal * zoom);
    writeRow(4, nextUp, vertical * zoom);
    writeRow(8, nextBack, -depthScale, depthOffset);
    writeRow(12, nextBack, -1);
    values.set(nextRight, 32);
    values.set(nextUp, 36);
    values.set(nextBack, 40);
  }

  const prototype = WebGL2RenderingContext.prototype;
  const upload = prototype.bufferSubData;
  prototype.bufferSubData = function (target, offset, data, start = 0, count = 0) {
    const size = count || data?.length - start;
    if (this.canvas === canvas && target === this.UNIFORM_BUFFER &&
        data instanceof Uint8Array && size >= 976 && size % 16 === 0 && (position || yaw || pitch || zoom !== 1)) {
      // The mirrored WebGL renderer uploads this build's main-scene Globals block here.
      const bytes = data.slice(start, start + 48 * Float32Array.BYTES_PER_ELEMENT);
      const values = new Float32Array(bytes.buffer);
      if (isPerspectiveView(values)) {
        rotateView(values);
        upload.apply(this, arguments);
        return upload.call(this, target, offset, bytes);
      }
    }
    return upload.apply(this, arguments);
  };
})();
