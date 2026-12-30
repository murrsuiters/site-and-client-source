/*
 * diag.js: what the page was doing, kept so it can be read after Safari kills or reloads it (an iPhone's tab goes black or reloads and
 * nothing says why). Always records, about 1 line a second, into localStorage; shows itself only with ?diag=1:
 *   - a box top left with the last readings (frames the page draws and queue submits per second, the engine's WASM memory in MB,
 *     how many of its 64 KB pages, WebGPU device lost / uncaptured errors, page freeze / hide events, script errors)
 *   - a second line on where the time goes ("perf"): the time between frames (average, the slowest 5%, the slowest), how much of
 *     the second the page's thread was stuck (a 50 ms timer running late: the engine's work, which runs there) and the longest
 *     stall, and WebGL draw calls a frame. Stuck most of the second: the processor is the limit; hardly stuck and frames still
 *     slow: the graphics chip (or the browser) is.
 *   - after a reload that did not follow a normal leave, the last 14 readings of the session before, which is what was happening
 *     when it ended.
 * Loaded before the engine so it can see WebAssembly.Memory and the GPU device being made. Nothing here changes how the game runs.
 */
(() => {
  "use strict";
  const KEY = "reggie-diag-v1";
  const show = new URLSearchParams(location.search).get("diag") === "1";
  const store = {
    get() { try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch { return null; } },
    set(v) { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* private window or full */ } }
  };
  const t0 = Date.now();
  const lines = [];
  const events = [];
  const stamp = () => ((Date.now() - t0) / 1000).toFixed(0).padStart(3) + "s";
  const event = (text) => { events.push(`${stamp()} ${text}`); if (events.length > 30) events.shift(); };
  // Errors that repeat (a bad encoder says the same thing every frame) are kept once, first time and how often: the first one is the cause.
  const distinct = new Map();
  const state = { deep: new URLSearchParams(location.search).get("deep") === "1", encoders: 0 };
  const problem = (text, keyText = text) => {
    state.deep = true; // the first problem turns on the per-command check below, for the next encoders
    const key = keyText.slice(0, 160);
    const seen = distinct.get(key);
    if (seen) { seen.count++; return; }
    if (distinct.size < 40) distinct.set(key, { at: stamp(), count: 1 });
  };
  const distinctList = () => [...distinct].map(([text, v]) => `${v.at} x${v.count} ${text}`);

  // The game canvas's size changes, the text entry's focus and the visible viewport (the iPhone keyboard opening and closing), as
  // events: a crash after typing shows what the page went through.
  const watchPage = () => {
    const canvas = document.getElementById("canvas");
    if (canvas) {
      let last = "";
      new MutationObserver(() => {
        const size = `${canvas.width}x${canvas.height}`;
        if (size !== last) { last = size; event(`canvas ${size}`); }
      }).observe(canvas, { attributes: true, attributeFilter: ["width", "height"] });
      // WebGL (iPhone and iPad draw with it): Safari taking the GPU context away is a reason the picture stops or the page dies.
      canvas.addEventListener("webglcontextlost", () => { event("WEBGL CONTEXT LOST"); problem("WebGL context lost"); graphicsLost("the WebGL context was lost"); });
      canvas.addEventListener("webglcontextrestored", () => event("webgl context restored"));
    }
    addEventListener("pagehide", (e) => event(`pagehide${e.persisted ? " (kept)" : ""}`));
    addEventListener("pageshow", (e) => { if (e.persisted) event("pageshow (back from cache)"); });
    for (const id of ["input-input", "input-textarea"]) {
      const el = document.getElementById(id);
      if (el) { el.addEventListener("focus", () => event(`focus ${id}`)); el.addEventListener("blur", () => event(`blur ${id}`)); }
    }
    if (window.visualViewport) {
      let lastH = 0;
      visualViewport.addEventListener("resize", () => {
        const h = Math.round(visualViewport.height);
        if (Math.abs(h - lastH) < 40) return;
        lastH = h;
        event(`viewport ${Math.round(visualViewport.width)}x${h} window ${innerWidth}x${innerHeight}`);
      });
    }
  };
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", watchPage); else watchPage();

  // The session before: still "running" in the store means it did not leave normally.
  const before = store.get();
  const crashed = before && before.state === "running" ? before : null;

  // The engine's memory: every WebAssembly.Memory made after this point.
  const memories = [];
  try {
    const Original = WebAssembly.Memory;
    WebAssembly.Memory = new Proxy(Original, { construct(target, args, newTarget) { const memory = Reflect.construct(target, args, newTarget); memories.push(memory); return memory; } });
  } catch { /* not there */ }

  // ?nofeat=timestamp,tier1 : hides WebGPU adapter features whose name contains one of these words, so the engine does not ask for them
  // (it asks only for what the adapter lists). To find out which feature Safari can not keep up with.
  const hidden = (new URLSearchParams(location.search).get("nofeat") || "").split(",").map((w) => w.trim()).filter(Boolean);
  if (hidden.length) {
    try {
      const filter = (f) => !hidden.some((w) => f.includes(w));
      const desc = Object.getOwnPropertyDescriptor(GPUAdapter.prototype, "features");
      Object.defineProperty(GPUAdapter.prototype, "features", { get() { return new Set([...desc.get.call(this)].filter(filter)); } });
      const rd = GPUAdapter.prototype.requestDevice;
      GPUAdapter.prototype.requestDevice = function (d, ...rest) { if (d && d.requiredFeatures) d = { ...d, requiredFeatures: [...d.requiredFeatures].filter(filter) }; return rd.call(this, d, ...rest); };
    } catch { /* no WebGPU */ }
  }

  // The picture can stop while the game goes on (the player still moves, others see them): the browser took the GPU away (a lost WebGPU
  // device or WebGL context), or the engine simply stopped sending frames. boot.js (window.__reggieGraphicsLost) rejoins the game then,
  // with the same limit as its rejoin after a server restart; here only once a page.
  let lostOnce = false;
  function graphicsLost(why) {
    if (lostOnce) return;
    lostOnce = true;
    event(`GRAPHICS STOPPED: ${why}`);
    save("running");
    try { window.__reggieGraphicsLost?.(why); } catch { /* boot.js not there */ }
  }
  // The engine stopped submitting GPU work for 8 s while the page is visible and drawing (after it had been): a frozen picture.
  let everSubmitted = false, quiet = 0;

  // WebGPU: the device being lost is what turns the canvas black.
  let submits = 0;
  const passCount = { compute: 0, render: 0, encoders: 0 };
  try {
    if (typeof GPUQueue !== "undefined") {
      const submit = GPUQueue.prototype.submit;
      GPUQueue.prototype.submit = function (...args) { submits++; return submit.apply(this, args); };
    }
    if (typeof GPUAdapter !== "undefined") {
      const requestDevice = GPUAdapter.prototype.requestDevice;
      GPUAdapter.prototype.requestDevice = async function (...args) {
        const device = await requestDevice.apply(this, args);
        const has = (w) => [...this.features].some((f) => f.includes(w)) ? "yes" : "no";
        event(`adapter: bc ${has("compression-bc")} etc2 ${has("etc2")} astc ${has("compression-astc")} tier1 ${has("tier1")} timestamp ${has("timestamp")} f16 ${has("shader-f16")}`);
        event(`WebGPU device made (${[...device.features].length} features; asked ${((args[0] && args[0].requiredFeatures) || []).length})`);
        device.lost.then((info) => {
          event(`WebGPU DEVICE LOST: ${info.reason}: ${String(info.message).slice(0, 120)}`); problem(`DEVICE LOST ${info.reason}`);
          // ("destroyed": the engine let it go itself, leaving the game)
          if (info.reason !== "destroyed") graphicsLost(`the WebGPU device was lost: ${String(info.message).slice(0, 80)}`);
        });
        device.addEventListener("uncapturederror", (e) => problem(`uncaptured: ${String(e.error && e.error.message).slice(0, 150)}`));
        if (show) trace(device);
        return device;
      };
    }
    // ?diag=1 also asks the browser, around each call that makes a GPU object, whether it was valid: the first one to say no is the cause
    // of "encoder state is not valid" later (a shader or pipeline Safari did not accept). Only the first 600 calls, and only here.
    function trace(device) {
      const calls = ["createShaderModule", "createRenderPipeline", "createComputePipeline", "createBindGroupLayout", "createPipelineLayout", "createBindGroup", "createTexture", "createBuffer", "createSampler", "createTextureView"];
      let traced = 0;
      const shader = device.createShaderModule;
      device.createShaderModule = function (...args) {
        const module = shader.apply(this, args);
        if (traced < 600 && module.getCompilationInfo) module.getCompilationInfo().then((info) => { for (const m of info.messages) if (m.type === "error") problem(`shader "${String((args[0] && args[0].label) || "").slice(0, 30)}" line ${m.lineNum}: ${String(m.message).slice(0, 160)}`); }).catch(() => {});
        return module;
      };
      for (const name of calls) {
        const original = device[name];
        if (typeof original !== "function") continue;
        device[name] = function (...args) {
          if (traced++ > 600) return original.apply(this, args);
          this.pushErrorScope("validation");
          const result = original.apply(this, args);
          this.popErrorScope().then((error) => {
            if (!error) return;
            const d = args[0] || {};
            const what = d.label ? ` "${String(d.label).slice(0, 40)}"` : d.format ? ` ${d.format}${d.size ? " " + (d.size.width || d.size[0]) + "x" + (d.size.height || d.size[1]) : ""}` : d.size ? ` size ${d.size}` : "";
            problem(`${name}${what}: ${String(error.message).slice(0, 220)}`);
          }).catch(() => {});
          return result;
        };
      }
      // Command encoders: the passes begun in each and the pipelines set, kept per encoder; when finish() says it was not valid, say what was in it.
      const brief = (args) => args.map((a) => {
        if (typeof a === "number") return a;
        if (a && typeof a.size === "number" && typeof a.usage === "number") return `buf${a.size}`;
        if (Array.isArray(a) || (a && typeof a.length === "number" && typeof a !== "string")) return `[${a.length}${a.length && a.length < 5 ? ": " + [...a].join(",") : ""}]`;
        if (a && a.label) return String(a.label).slice(0, 18);
        return a === undefined ? "-" : typeof a === "object" ? "obj" : String(a).slice(0, 10);
      }).join(",");
      // Per pass command: ask the browser whether it was valid, naming the command and its arguments (only for the first 80 encoders after a problem).
      const wrapPass = (pass, kind, rec) => {
        if (!rec.deep) return pass;
        for (const method of ["setPipeline", "setBindGroup", "setVertexBuffer", "setIndexBuffer", "draw", "drawIndexed", "drawIndirect", "drawIndexedIndirect", "dispatchWorkgroups", "dispatchWorkgroupsIndirect", "setViewport", "setScissorRect", "end"]) {
          const original = pass[method];
          if (typeof original !== "function") continue;
          pass[method] = function (...args) {
            device.pushErrorScope("validation");
            let result, thrown = null;
            try { result = original.apply(this, args); } catch (error) { thrown = error; }
            device.popErrorScope().then((error) => {
              if (error) problem(`${kind}.${method}(${brief(args).slice(0, 90)}): ${String(error.message).slice(0, 120)}`, `${kind}.${method} ${error.message}`);
            }).catch(() => {});
            if (thrown) { problem(`${kind}.${method} THREW: ${String(thrown.message || thrown).slice(0, 120)}`); throw thrown; }
            return result;
          };
        }
        return pass;
      };
      const makeEncoder = device.createCommandEncoder;
      let encoders = 0;
      device.createCommandEncoder = function (...args) {
        const encoder = makeEncoder.apply(this, args);
        passCount.encoders++;
        const rec = { id: ++encoders, passes: [], pipes: [], deep: state.deep && state.encoders++ < 120 };
        // The calls on the encoder itself (copies, clears, timestamp resolves): checked one by one for the encoders traced.
        if (rec.deep) for (const method of ["copyBufferToBuffer", "copyBufferToTexture", "copyTextureToBuffer", "copyTextureToTexture", "clearBuffer", "resolveQuerySet", "writeTimestamp"]) {
          const original = encoder[method];
          if (typeof original !== "function") continue;
          encoder[method] = function (...args) {
            device.pushErrorScope("validation");
            let result, thrown = null;
            try { result = original.apply(this, args); } catch (error) { thrown = error; }
            device.popErrorScope().then((error) => { if (error) problem(`encoder.${method}(${brief(args).slice(0, 80)}): ${String(error.message).slice(0, 120)}`, `encoder.${method} ${error.message}`); }).catch(() => {});
            if (thrown) throw thrown;
            return result;
          };
        }
        const begin = encoder.beginRenderPass;
        encoder.beginRenderPass = function (d) {
          passCount.render++;
          if (rec.deep) device.pushErrorScope("validation");
          const pass = begin.call(this, d);
          if (rec.deep) device.popErrorScope().then((error) => {
            if (!error) return;
            const colors = ((d && d.colorAttachments) || []).map((c) => c && c.view && c.view.label ? c.view.label.slice(0, 14) : `${c && c.loadOp}/${c && c.storeOp}`).join("|");
            problem(`beginRenderPass(${colors}${d && d.depthStencilAttachment ? " +depth" : ""}${d && d.timestampWrites ? " +timestamps" : ""}): ${String(error.message).slice(0, 120)}`, `beginRenderPass ${error.message}`);
          }).catch(() => {});
          rec.passes.push(`render${d && d.label ? ` "${String(d.label).slice(0, 24)}"` : ""} c${(d && d.colorAttachments && d.colorAttachments.length) || 0}${d && d.depthStencilAttachment ? " depth" : ""}${d && d.timestampWrites ? " TIMESTAMPS" : ""}${d && d.occlusionQuerySet ? " OCCLUSION" : ""}`);
          const setPipeline = pass.setPipeline;
          pass.setPipeline = function (p) { if (rec.pipes.length < 6) rec.pipes.push(String((p && p.label) || "?").slice(0, 28)); return setPipeline.call(this, p); };
          return wrapPass(pass, "render", rec);
        };
        const beginCompute = encoder.beginComputePass;
        encoder.beginComputePass = function (d) {
          passCount.compute++;
          if (rec.deep) device.pushErrorScope("validation");
          const pass = beginCompute.call(this, d);
          if (rec.deep) device.popErrorScope().then((error) => { if (error) problem(`beginComputePass${d && d.timestampWrites ? "(+timestamps)" : ""}: ${String(error.message).slice(0, 120)}`, `beginComputePass ${error.message}`); }).catch(() => {});
          rec.passes.push(`compute${d && d.timestampWrites ? " TIMESTAMPS" : ""}`);
          return wrapPass(pass, "compute", rec);
        };
        const finish = encoder.finish;
        encoder.finish = function (...a) {
          this === encoder && device.pushErrorScope("validation");
          const buffer = finish.apply(this, a);
          device.popErrorScope().then((error) => {
            if (error) problem(`finish #${rec.id}${rec.deep ? " (checked)" : ""}: ${String(error.message).slice(0, 100)} | ${rec.passes.slice(0, 5).join("; ")}`, `finish ${error.message} ${rec.passes.slice(0, 5).join(";")}`);
          }).catch(() => {});
          return buffer;
        };
        return encoder;
      };
      const asyncPipeline = device.createRenderPipelineAsync;
      if (typeof asyncPipeline === "function") device.createRenderPipelineAsync = function (...args) {
        return asyncPipeline.apply(this, args).catch((error) => { problem(`createRenderPipelineAsync "${String(args[0] && args[0].label).slice(0, 40)}": ${String(error.message).slice(0, 220)}`); throw error; });
      };
    }
  } catch { /* old browser */ }

  addEventListener("error", (e) => event(`error: ${String(e.message).slice(0, 100)}`));
  addEventListener("unhandledrejection", (e) => event(`rejection: ${String(e.reason && (e.reason.message || e.reason)).slice(0, 100)}`));
  document.addEventListener("visibilitychange", () => event(`page ${document.visibilityState}`));
  addEventListener("freeze", () => event("page frozen by the browser"));
  addEventListener("resume", () => event("page resumed"));
  addEventListener("pagehide", (e) => { event(e.persisted ? "pagehide (kept)" : "pagehide"); save("left"); });

  let frames = 0, last = performance.now();
  // Where the time goes (see the top).
  const perf = { gaps: [], lastFrame: 0, stuck: 0, longest: 0, draws: 0 };
  const tick = (time) => { frames++; if (perf.lastFrame) perf.gaps.push(time - perf.lastFrame); perf.lastFrame = time; requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  try {
    for (const proto of [window.WebGL2RenderingContext && WebGL2RenderingContext.prototype, window.WebGLRenderingContext && WebGLRenderingContext.prototype]) {
      if (!proto) continue;
      for (const name of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced", "drawRangeElements"]) {
        const original = proto[name];
        if (typeof original !== "function") continue;
        proto[name] = function (...args) { perf.draws++; return original.apply(this, args); };
      }
    }
  } catch { /* old browser */ }
  // A 50 ms timer: what it runs late is time the page's thread was busy with something else (mostly the engine).
  let expected = performance.now() + 50;
  setInterval(() => {
    const now = performance.now();
    const late = Math.max(0, now - expected);
    perf.stuck += late; if (late > perf.longest) perf.longest = late;
    expected = now + 50;
  }, 50);
  const perfLine = (seconds) => {
    const gaps = perf.gaps.slice().sort((a, b) => a - b);
    const avg = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 0;
    const p95 = gaps.length ? gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * 0.95))] : 0;
    const max = gaps.length ? gaps[gaps.length - 1] : 0;
    const stuck = Math.min(100, perf.stuck / (seconds * 10));
    const line = `perf frame ${avg.toFixed(0)}/${p95.toFixed(0)}/${max.toFixed(0)} ms (avg/slowest 5%/slowest) thread stuck ${stuck.toFixed(0)}% (longest ${perf.longest.toFixed(0)} ms) draws ${(perf.draws / Math.max(1, frames)).toFixed(0)}/frame`;
    perf.gaps.length = 0; perf.stuck = 0; perf.longest = 0; perf.draws = 0;
    return line;
  };

  function save(state) {
    store.set({ state, started: t0, at: Date.now(), ua: navigator.userAgent.slice(0, 90), lines: lines.slice(-40), events, problems: distinctList() });
  }

  let box;
  function render(line) {
    if (!show) return;
    if (!box) {
      box = document.createElement("pre");
      box.style.cssText = "position:fixed;left:6px;top:46px;z-index:99999;margin:0;padding:6px 8px;max-width:92vw;max-height:78vh;overflow:hidden;pointer-events:none;" +
        "font:10px/1.3 ui-monospace,Menlo,monospace;color:#9f9;background:#000b;border-radius:6px;white-space:pre-wrap";
      (document.body || document.documentElement).appendChild(box);
    }
    const head = crashed
      ? "THE LAST SESSION ENDED WITHOUT LEAVING (read: what it was doing):\n" + crashed.lines.slice(-8).join("\n") + "\n" + (crashed.problems || []).slice(0, 8).join("\n") + "\n" + crashed.events.slice(-4).join("\n") + "\n--- now ---\n"
      : "";
    const all = distinctList();
    const detail = all.filter((x) => /(compute|render|encoder)\.|beginRenderPass|beginComputePass|shader|create[A-Z]/.test(x));
    const rest = all.filter((x) => !detail.includes(x));
    box.textContent = head + line + "\nPROBLEMS (" + all.length + " kinds):\n" + detail.concat(rest).slice(0, 11).map((x) => x.slice(0, 190)).join("\n") + "\n" + events.slice(-2).join("\n");
  }

  setInterval(() => {
    const now = performance.now();
    const seconds = (now - last) / 1000;
    const memory = memories.length ? memories[memories.length - 1] : null;
    let mb = "-", pages = "-";
    try { if (memory) { const bytes = memory.buffer.byteLength; mb = Math.round(bytes / 1048576); pages = Math.round(bytes / 65536); } } catch { /* detached */ }
    const timing = perfLine(seconds);
    const line = `${stamp()} page ${(frames / seconds).toFixed(0)}/s gpu ${(submits / seconds).toFixed(0)}/s enc ${(passCount.encoders / seconds).toFixed(0)} comp ${(passCount.compute / seconds).toFixed(0)} rend ${(passCount.render / seconds).toFixed(0)} wasm ${mb} MB (${pages}p) mem x${memories.length}`;
    if (submits > 0) { everSubmitted = true; quiet = 0; }
    else if (everSubmitted && frames > 0 && document.visibilityState === "visible") { if (++quiet >= 8) graphicsLost("no new frames for 8 seconds"); }
    else quiet = 0;
    frames = 0; submits = 0; passCount.compute = 0; passCount.render = 0; passCount.encoders = 0; last = now;
    lines.push(line); lines.push("    " + timing); if (lines.length > 80) lines.splice(0, lines.length - 80);
    if (show && lines.length % 10 === 0) console.log("[diag] " + line + " | " + timing);
    save("running");
    render(line + "\n" + timing);
  }, 1000);
  save("running");
})();
