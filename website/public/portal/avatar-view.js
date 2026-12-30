// The avatar on the site, live: the same scene and drawables as the picture
// renderer (avatar-render.js), drawn with WebGL so it turns smoothly while
// it is dragged (as Roblox's avatar editor does). Pictures that are saved
// (thumbnails) still come from renderAvatar.
//
//   const view = new AvatarView(canvas);   // throws without WebGL
//   await view.show(scene);
//   view.turn(30);                          // eased; view.turn(dx, false) follows a drag
//   view.dragWith(element);                 // orbit: drag any way to turn and tilt, wheel or pinch to zoom, double-click to reset
import { drawablesOf, ROOM } from "/portal/avatar-render.js";

const VERTEX = `
attribute vec3 aPos;
attribute vec3 aNormal;
attribute vec2 aUv;
uniform mat3 uTurn;
uniform vec3 uCenter;
uniform float uDistance, uFocal, uAspect, uNear, uFar;
varying vec3 vNormal;
varying vec2 vUv;
void main() {
  vec3 v = uTurn * (aPos - uCenter);
  float dz = v.z + uDistance;
  vNormal = uTurn * aNormal;
  vUv = aUv;
  // The camera faces the character, so its right side (+X) is on the left.
  float a = (uFar + uNear) / (uFar - uNear), b = -2.0 * uFar * uNear / (uFar - uNear);
  gl_Position = vec4(-v.x * uFocal / uAspect, v.y * uFocal, a * dz + b, dz);
}`;
// Modes: 0 opaque (texture times colour), 1 cut-out (see-through where the
// texture is), 2 under (the colour shows through the texture), 3 blended
// over what is drawn (the face). Textures are uploaded premultiplied.
const FRAGMENT = `
precision mediump float;
uniform sampler2D uTexture;
uniform bool uTextured;
uniform int uMode;
uniform vec3 uColor;
uniform vec3 uLight;
varying vec3 vNormal;
varying vec2 vUv;
void main() {
  vec3 n = normalize(vNormal);
  if (!gl_FrontFacing) n = -n;
  float shade = 0.62 + 0.48 * max(0.0, dot(n, uLight));
  vec3 rgb = uColor;
  if (uTextured) {
    vec4 t = texture2D(uTexture, vec2(vUv.x, 1.0 - vUv.y));
    if (uMode == 3) {
      if (t.a < 0.02) discard;
      gl_FragColor = vec4(t.rgb * shade, t.a);
      return;
    }
    if (uMode == 1 && t.a < 0.05) discard;
    vec3 straight = t.a > 0.0 ? t.rgb / t.a : vec3(0.0);
    rgb = uMode == 2 ? t.rgb + uColor * (1.0 - t.a) : straight * uColor;
  }
  gl_FragColor = vec4(rgb * shade, 1.0);
}`;
const LIGHT = normalize([0.45, 0.75, -0.5]);
function normalize(v) { const l = Math.hypot(...v) || 1; return v.map((x) => x / l); }

export class AvatarView {
  constructor(canvas, { yaw = -22, pitch = 8, fov = 28, margin = 1.06 } = {}) {
    const options = { antialias: true, alpha: true, premultipliedAlpha: true, preserveDrawingBuffer: false };
    const gl = canvas.getContext("webgl2", options) ?? canvas.getContext("webgl", options);
    if (!gl) throw new Error("WebGL is not available");
    this.canvas = canvas; this.gl = gl; this.webgl2 = typeof WebGL2RenderingContext !== "undefined" && gl instanceof WebGL2RenderingContext;
    this.bigIndices = this.webgl2 || Boolean(gl.getExtension("OES_element_index_uint"));
    this.anisotropy = gl.getExtension("EXT_texture_filter_anisotropic");
    this.yaw = yaw; this.pitch = pitch; this.fov = fov; this.margin = margin;
    this.home = { yaw, pitch, zoom: 1 }; this.zoom = 1;
    this.items = []; this.frame = null; this.seq = 0; this.scene = null;
    this.program = this.#program();
    canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); this.items = []; });
    canvas.addEventListener("webglcontextrestored", () => { this.program = this.#program(); if (this.scene) this.show(this.scene); });
  }

  /** Loads the scene's meshes and textures and draws it; resolves when it is on screen (a newer show wins). */
  async show(scene) {
    const seq = ++this.seq;
    this.scene = scene;
    const { drawables } = await drawablesOf(scene);
    if (seq !== this.seq) return false;
    this.#upload(drawables);
    this.draw();
    return true;
  }

  /** Shows nothing (and drops a show still loading). */
  clear() {
    this.seq++;
    this.scene = null;
    this.#upload([]);
    this.draw();
  }

  /** Turns the character by `by` degrees: eased (buttons), or at once (a drag). */
  turn(by, animate = true) {
    if (!animate) { this.target = null; this.yaw = this.#wrap(this.yaw + by); this.draw(); return; }
    this.target = (this.target ?? this.yaw) + by;
    const from = this.yaw, to = this.target, start = performance.now();
    const step = (now) => {
      if (this.target !== to) return;
      const t = Math.min(1, (now - start) / 260), ease = 1 - (1 - t) ** 3;
      this.yaw = this.#wrap(from + (to - from) * ease);
      this.#render();
      if (t < 1) requestAnimationFrame(step); else this.target = null;
    };
    requestAnimationFrame(step);
  }

  /**
   * Orbiting, as in Roblox's avatar editor: dragging (mouse, pen or finger) turns the
   * character sideways and tilts it up or down, the wheel or two fingers zoom, a double
   * click goes back to the first view.
   */
  dragWith(element) {
    const pointers = new Map();
    let pinch = null;
    element.style.touchAction = "none";
    element.addEventListener("pointerdown", (e) => {
      if (e.target.closest("button")) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      element.setPointerCapture(e.pointerId);
      this.target = null; // a drag stops an easing turn
      pinch = pointers.size === 2 ? { span: this.#span(pointers), zoom: this.zoom } : null;
      element.classList.add("grabbing");
    });
    element.addEventListener("pointermove", (e) => {
      const last = pointers.get(e.pointerId);
      if (!last) return;
      const now = { x: e.clientX, y: e.clientY };
      pointers.set(e.pointerId, now);
      if (pointers.size >= 2 && pinch) { this.#setZoom(pinch.zoom * (this.#span(pointers) / pinch.span)); return; }
      // Sideways follows the pointer; up tilts the view up (looking from above), down from below.
      this.orbit((now.x - last.x) * 0.6, -(now.y - last.y) * 0.45);
    });
    const end = (e) => { pointers.delete(e.pointerId); pinch = null; if (!pointers.size) element.classList.remove("grabbing"); };
    element.addEventListener("pointerup", end);
    element.addEventListener("pointercancel", end);
    element.addEventListener("wheel", (e) => { e.preventDefault(); this.#setZoom(this.zoom * Math.exp(-e.deltaY * 0.0015)); }, { passive: false });
    element.addEventListener("dblclick", (e) => { if (!e.target.closest("button")) this.reset(); });
  }

  /** Turns by dx degrees and tilts by dy (looking from above is positive), at once. */
  orbit(dx, dy) {
    this.target = null;
    this.yaw = this.#wrap(this.yaw + dx);
    this.pitch = Math.max(-80, Math.min(80, this.pitch + dy));
    this.draw();
  }

  /** The first view again. */
  reset() {
    const from = { yaw: this.yaw, pitch: this.pitch, zoom: this.zoom }, to = this.home, start = performance.now();
    let dyaw = this.#wrap(to.yaw - from.yaw);
    const run = (now) => {
      const t = Math.min(1, (now - start) / 300), ease = 1 - (1 - t) ** 3;
      this.yaw = this.#wrap(from.yaw + dyaw * ease); this.pitch = from.pitch + (to.pitch - from.pitch) * ease; this.zoom = from.zoom + (to.zoom - from.zoom) * ease;
      this.#render();
      if (t < 1) requestAnimationFrame(run);
    };
    this.target = null;
    requestAnimationFrame(run);
  }

  #setZoom(zoom) { this.zoom = Math.max(0.6, Math.min(2.4, zoom)); this.draw(); }
  #span(pointers) { const [a, b] = [...pointers.values()]; return Math.hypot(a.x - b.x, a.y - b.y) || 1; }

  /** Draws on the next frame (once however often it is asked for). */
  draw() {
    if (this.pending) return;
    this.pending = requestAnimationFrame(() => { this.pending = 0; this.#render(); });
  }

  #wrap(deg) { return ((deg % 360) + 540) % 360 - 180; }

  #program() {
    const gl = this.gl;
    const shader = (type, source) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, source);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s) ?? "shader");
      return s;
    };
    const program = gl.createProgram();
    gl.attachShader(program, shader(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(program) ?? "program");
    const where = {};
    for (const name of ["uTurn", "uCenter", "uDistance", "uFocal", "uAspect", "uNear", "uFar", "uTexture", "uTextured", "uMode", "uColor", "uLight"]) where[name] = gl.getUniformLocation(program, name);
    for (const name of ["aPos", "aNormal", "aUv"]) where[name] = gl.getAttribLocation(program, name);
    return { program, where };
  }

  // Every drawable in world space, once: positions, normals and texture
  // coordinates interleaved; the frame (a box around the whole character,
  // the same at every angle so it doesn't jump while turning).
  #upload(drawables) {
    const gl = this.gl;
    for (const item of this.items) { gl.deleteBuffer(item.vertices); gl.deleteBuffer(item.indices); }
    for (const texture of this.textures?.values() ?? []) gl.deleteTexture(texture);
    this.items = [];
    this.textures = new Map();
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    const bodyLo = [...lo], bodyHi = [...hi];
    const points = [];
    for (const d of drawables) {
      const { positions, normals, uvs, indices } = d.geometry;
      const count = positions.length / 3;
      const data = new Float32Array(count * 8);
      const { r, n: rot, t } = d.matrix;
      for (let i = 0; i < count; i++) {
        const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
        const wx = r[0] * x + r[1] * y + r[2] * z + t[0], wy = r[3] * x + r[4] * y + r[5] * z + t[1], wz = r[6] * x + r[7] * y + r[8] * z + t[2];
        const nx = normals[i * 3], ny = normals[i * 3 + 1], nz = normals[i * 3 + 2];
        data.set([wx, wy, wz, rot[0] * nx + rot[1] * ny + rot[2] * nz, rot[3] * nx + rot[4] * ny + rot[5] * nz, rot[6] * nx + rot[7] * ny + rot[8] * nz, uvs[i * 2], uvs[i * 2 + 1]], i * 8);
        if (wx < lo[0]) lo[0] = wx; if (wy < lo[1]) lo[1] = wy; if (wz < lo[2]) lo[2] = wz;
        if (wx > hi[0]) hi[0] = wx; if (wy > hi[1]) hi[1] = wy; if (wz > hi[2]) hi[2] = wz;
        if (!d.accessory) for (const [k, w] of [wx, wy, wz].entries()) { if (w < bodyLo[k]) bodyLo[k] = w; if (w > bodyHi[k]) bodyHi[k] = w; }
        if (i % 4 === 0) points.push(wx, wy, wz);
      }
      let index;
      if (count > 65535 && !this.bigIndices) continue;
      index = count > 65535 ? new Uint32Array(indices) : new Uint16Array(indices);
      const vertices = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      const indexBuffer = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW);
      this.items.push({
        vertices, indices: indexBuffer, count: index.length, type: index instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT,
        texture: d.texture ? this.#texture(d.texture) : null, color: d.color.map((c) => c / 255),
        mode: d.blend ? 3 : d.under ? 2 : d.cutout ? 1 : 0, twoSided: Boolean(d.twoSided), mirrored: Boolean(d.mirrored)
      });
    }
    // Opaque first, then cut-outs, then the blended face.
    const rank = (item) => (item.mode === 3 ? 2 : item.mode === 1 ? 1 : 0);
    this.items.sort((a, b) => rank(a) - rank(b));
    if (!this.items.length) { this.frame = { center: [0, 0, 0], radius: 4, reach: [[2, 3]] }; return; }
    // Framed around the body. Accessories widen the picture only so far: big
    // wings may leave it, the character doesn't shrink to a dot.
    const body = bodyLo[1] < bodyHi[1], from = body ? bodyLo : lo, to = body ? bodyHi : hi;
    const bottom = Math.max(lo[1], from[1] - ROOM), top = Math.min(hi[1], to[1] + ROOM);
    const center = [(from[0] + to[0]) / 2, (bottom + top) / 2, (from[2] + to[2]) / 2];
    const widest = Math.hypot(to[0] - from[0], to[2] - from[2]) / 2 + ROOM;
    let radius = 0;
    // The farthest points out, per height: [distance from the turning axis, height].
    const reach = new Map();
    for (let i = 0; i < points.length; i += 3) {
      const out = Math.hypot(points[i] - center[0], points[i + 2] - center[2]), up = points[i + 1] - center[1];
      radius = Math.max(radius, Math.hypot(out, up));
      const y = Math.min((top - bottom) / 2, Math.abs(up)), key = Math.round(y * 8), r = Math.min(widest, out), old = reach.get(key);
      if (!old) reach.set(key, [r, y]); else { old[0] = Math.max(old[0], r); old[1] = Math.max(old[1], y); }
    }
    this.frame = { center, radius, reach: [...reach.values()] };
  }

  // Textures go up premultiplied (clean edges when filtered), with mipmaps;
  // WebGL 1 needs power-of-two sizes for those and for repeating.
  #texture(image) {
    const known = this.textures.get(image);
    if (known) return known;
    const gl = this.gl;
    let { width, height, data } = image;
    const pot = (n) => 2 ** Math.round(Math.log2(n));
    if (!this.webgl2 && (width & (width - 1) || height & (height - 1))) {
      const w = Math.min(1024, pot(width)), h = Math.min(1024, pot(height));
      const from = document.createElement("canvas"), to = document.createElement("canvas");
      from.width = width; from.height = height; to.width = w; to.height = h;
      from.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(data), width, height), 0, 0);
      const ctx = to.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(from, 0, 0, w, h);
      ({ data } = ctx.getImageData(0, 0, w, h)); width = w; height = h;
    }
    const pixels = new Uint8Array(data.length);
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      pixels[i] = (data[i] * a + 127) / 255; pixels[i + 1] = (data[i + 1] * a + 127) / 255; pixels[i + 2] = (data[i + 2] * a + 127) / 255; pixels[i + 3] = a;
    }
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    if (this.anisotropy) gl.texParameterf(gl.TEXTURE_2D, this.anisotropy.TEXTURE_MAX_ANISOTROPY_EXT, 4);
    this.textures.set(image, texture);
    return texture;
  }

  #render() {
    const gl = this.gl, canvas = this.canvas;
    if (gl.isContextLost()) return;
    // The canvas at the size it is shown, in device pixels (at most 2x).
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round((canvas.clientWidth || canvas.width) * ratio)), h = Math.max(1, Math.round((canvas.clientHeight || canvas.height) * ratio));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (!this.frame || !this.items.length) return;
    const { program, where } = this.program;
    gl.useProgram(program);
    // Turned about the vertical axis through the middle, then tilted to be
    // seen from a little above (as avatar-render.js's toView).
    const turn = (this.yaw * Math.PI) / 180, tilt = (this.pitch * Math.PI) / 180;
    const cy = Math.cos(turn), sy = Math.sin(turn), cp = Math.cos(tilt), sp = Math.sin(tilt);
    // Column-major: v = M * p with x' = cy x + sy z, y' = cp y - sp (-sy x + cy z), z' = sp y + cp (-sy x + cy z).
    gl.uniformMatrix3fv(where.uTurn, false, [cy, sp * sy, -cp * sy, 0, cp, sp, sy, -sp * cy, cp * cy]);
    const { center, radius, reach } = this.frame;
    // As close as still shows all of it from every side (so it doesn't jump
    // while turning), closer or farther by the zoom.
    const focal = 1 / Math.tan((this.fov * Math.PI) / 360);
    let fit = 1;
    const across = Math.min(1, w / h), rise = Math.abs(sp), level = cp;
    for (const [r, y] of reach) fit = Math.max(fit, (y * level + r * rise) * focal * this.margin + r * 0.8, r * focal * this.margin / across);
    const distance = fit / this.zoom;
    gl.uniform3fv(where.uCenter, center);
    gl.uniform1f(where.uDistance, distance);
    gl.uniform1f(where.uFocal, focal);
    gl.uniform1f(where.uAspect, w / h);
    gl.uniform1f(where.uNear, Math.max(0.05, distance - radius * 1.5));
    gl.uniform1f(where.uFar, distance + radius * 2 + 1);
    gl.uniform3fv(where.uLight, LIGHT);
    gl.uniform1i(where.uTexture, 0);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.frontFace(gl.CCW); // as Roblox's meshes are, seen from outside
    for (const item of this.items) {
      if (item.twoSided) gl.disable(gl.CULL_FACE); else { gl.enable(gl.CULL_FACE); gl.cullFace(item.mirrored ? gl.FRONT : gl.BACK); }
      if (item.mode === 3) {
        gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
        gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(-1, -1);
      } else { gl.disable(gl.BLEND); gl.depthMask(true); gl.disable(gl.POLYGON_OFFSET_FILL); }
      gl.bindBuffer(gl.ARRAY_BUFFER, item.vertices);
      gl.enableVertexAttribArray(where.aPos);
      gl.vertexAttribPointer(where.aPos, 3, gl.FLOAT, false, 32, 0);
      if (where.aNormal >= 0) { gl.enableVertexAttribArray(where.aNormal); gl.vertexAttribPointer(where.aNormal, 3, gl.FLOAT, false, 32, 12); }
      if (where.aUv >= 0) { gl.enableVertexAttribArray(where.aUv); gl.vertexAttribPointer(where.aUv, 2, gl.FLOAT, false, 32, 24); }
      gl.uniform1i(where.uTextured, item.texture ? 1 : 0);
      gl.uniform1i(where.uMode, item.mode);
      gl.uniform3fv(where.uColor, item.color);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, item.texture);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, item.indices);
      gl.drawElements(gl.TRIANGLES, item.count, item.type, 0);
    }
    gl.depthMask(true);
  }
}
