// ViewportFrames: small 3D views inside menus. What is in the frame is drawn by
// the same code as the map (Parts, with the frame as its workspace) and the same
// graphics card context, into a picture that is then copied to the menu.
import * as THREE from "three";
import { Parts, matrixOf } from "./scene.js";
import { descendants, isPart } from "./world.js";
import { U } from "./light.js";
import { low, phone } from "./quality.js";

const LOOK = ["CFrame", "size", "Transparency", "Color3uint8", "Material", "MeshContent", "TextureContent", "TextureID"];
const zeros = (like) => like.map(() => new THREE.Vector3());
const eye = new THREE.PerspectiveCamera(70, 1, 0.1, 5000);
// Its own light, in place of the map's: Ambient everywhere, LightColor from one side. (Put back after each drawing.)
const light = {
  sunLight: new THREE.Vector3(), backLight: new THREE.Vector3(), sunWay: new THREE.Vector3(), flatIn: new THREE.Vector3(), flatSky: new THREE.Vector3(),
  cubeIn: zeros(U.cubeIn.value), cubeSky: zeros(U.cubeSky.value), fogBy: new THREE.Vector4(0, 0, 0, 0), exposure: 4, envSpec: 0, viewEnd: 1e6, shadowOn: 0,
  roomAt: new THREE.Vector4(0, 0, 0, 0), lampCorner: new THREE.Vector2(1e6, 1e6)
};

class View {
  constructor(world, frame) {
    this.world = world; this.frame = frame;
    this.parts = new Parts({ workspace: frame, byId: world.byId });
    this.scene = new THREE.Scene(); this.scene.add(this.parts.root);
    this.canvas = document.createElement("canvas");
    this.canvas.style.cssText = "position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;border-radius:inherit;";
    this.known = new Map(); // part -> what it looked like
    this.target = null; this.last = 0; this.seen = "";
  }
  /** Follows what is in the frame; true if anything is different. */
  follow() {
    let other = false;
    const now = new Set();
    for (const i of descendants(this.frame)) {
      if (!isPart(i) || !i.p.CFrame || !i.p.size) continue;
      now.add(i);
      const is = LOOK.map((k) => i.p[k]), was = this.known.get(i), extra = [...i.children ?? []];
      is.push(extra.length, extra.map((c) => `${c.p.Transparency ?? 0}`).join());
      if (was && is.every((v, n) => v === was[n])) continue;
      other = true; this.known.set(i, is);
      if (was && is.every((v, n) => n === 0 || v === was[n])) this.parts.move(i); else this.parts.refresh(i);
    }
    for (const i of this.known.keys()) if (!now.has(i)) { this.known.delete(i); this.parts.clear(i); other = true; }
    if (this.parts.dirty.size) other = true; // a shape or picture arrived
    return other;
  }
  draw(renderer) {
    const f = this.frame.p, shown = this.canvas.getBoundingClientRect(), sharp = Math.min(devicePixelRatio || 1, phone ? 1.5 : 2);
    const w = Math.min(1024, Math.round(shown.width * sharp)), h = Math.min(1024, Math.round(shown.height * sharp));
    if (w < 2 || h < 2) return;
    const other = this.follow(), cam = f.CurrentCamera ? this.world.byId.get(f.CurrentCamera) : null;
    if (!cam || cam.gone) { if (this.seen) { this.seen = ""; this.canvas.width = this.canvas.width; } return; }
    const seen = JSON.stringify([w, h, cam.p.CFrame, cam.p.FieldOfView, f.Ambient, f.LightColor, f.LightDirection, f.ImageColor3]);
    if (!other && seen === this.seen) return;
    this.seen = seen;
    if (!this.target || this.target.width !== w || this.target.height !== h) {
      this.target?.dispose();
      this.target = new THREE.WebGLRenderTarget(w, h, { samples: 4 });
      this.canvas.width = w; this.canvas.height = h;
      this.bytes = new Uint8Array(w * h * 4);
    }
    eye.fov = cam.p.FieldOfView ?? 70; eye.aspect = w / h; eye.updateProjectionMatrix();
    matrixOf(cam.p.CFrame ?? [0, 20, 20, 1, 0, 0, 0, 1, 0, 0, 0, 1], eye.matrix).decompose(eye.position, eye.quaternion, eye.scale);
    eye.updateMatrixWorld();
    this.parts.eye.copy(eye.position); this.parts.settle();
    const ambient = f.Ambient ?? [0.784314, 0.784314, 0.784314], sun = f.LightColor ?? [0.54902, 0.54902, 0.54902], way = f.LightDirection ?? [-1, -1, -1];
    light.flatIn.fromArray(ambient.map((v) => v * v)); // (the shader's light is squared colour)
    light.sunLight.fromArray(ambient.map((v, i) => (v + sun[i]) ** 2 - v * v));
    light.sunWay.fromArray(way).multiplyScalar(-1).normalize();
    const kept = {};
    for (const k in light) { kept[k] = U[k].value; U[k].value = light[k]; }
    const target = renderer.getRenderTarget(), clear = renderer.autoClear, colour = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha();
    try {
      renderer.setRenderTarget(this.target); renderer.autoClear = true; renderer.setClearColor(0, 0);
      renderer.render(this.scene, eye);
      renderer.readRenderTargetPixels(this.target, 0, 0, w, h, this.bytes);
    } finally {
      for (const k in light) U[k].value = kept[k];
      renderer.setRenderTarget(target); renderer.autoClear = clear; renderer.setClearColor(colour, alpha);
    }
    // Upside down, and its edges mixed with nothing: turned into a picture's own order.
    const image = new ImageData(w, h), to = image.data, from = this.bytes, tint = f.ImageColor3 ?? [1, 1, 1];
    for (let y = 0; y < h; y++) for (let x = 0, a = (h - 1 - y) * w * 4, b = y * w * 4; x < w; x++, a += 4, b += 4) {
      const see = from[a + 3];
      if (!see) continue;
      for (let c = 0; c < 3; c++) to[b + c] = from[a + c] * 255 / see * tint[c];
      to[b + 3] = see;
    }
    this.canvas.getContext("2d").putImageData(image, 0, 0);
  }
  end() { for (const i of this.known.keys()) this.parts.clear(i); this.known.clear(); this.target?.dispose(); this.canvas.remove(); }
}

export class Viewports {
  constructor(world, renderer) { this.world = world; this.renderer = renderer; this.views = new Map(); }
  /** gui.js: this frame is on screen, in this element. */
  place(frame, body) {
    let v = this.views.get(frame);
    if (!v) this.views.set(frame, (v = new View(this.world, frame)));
    if (v.canvas.parentNode !== body) body.prepend(v.canvas);
    v.canvas.style.opacity = 1 - (frame.p.ImageTransparency ?? 0);
  }
  draw(now) {
    for (const [frame, v] of this.views) {
      if (frame.gone) { v.end(); this.views.delete(frame); continue; }
      if (now - v.last < (low ? 95 : 30) || !v.canvas.isConnected || !v.canvas.getClientRects().length) continue;
      v.last = now;
      v.draw(this.renderer);
    }
  }
}
