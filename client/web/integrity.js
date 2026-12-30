/*
 * integrity.js — the play page's checks that the engine is loaded by the browser's own WebAssembly functions.
 *
 * The client exploit reported in December 2026 hooked WebAssembly.compile and patched the engine's bytes as they were compiled (the
 * bytecode signature check turned off). This is the first script on the page: it keeps the functions as they are now, checks that they are
 * the browser's own (read with Function.prototype.toString from a fresh frame, which a hook in this page doesn't reach), and checks again
 * at times spread over the session that nothing replaced them. Anything wrong is posted to /api/integrity, which flags the account for the
 * admin panel (kind "client-tamper"). Nothing here stops the game: a changed client can remove this file, so the game servers check what
 * clients send on their own (GOATED's remote checks). boot.js and topbar.js carry smaller copies of some checks. Function.prototype.call,
 * bind and the like aren't checked: privacy extensions wrap those, and their players would be flagged for nothing.
 */
(() => {
  "use strict";
  const W = window.WebAssembly;
  if (typeof W !== "object" || !W) return;
  const NAMES = ["compile", "compileStreaming", "instantiate", "instantiateStreaming", "validate", "Module", "Instance"];
  const FP = Function.prototype;
  const kept = {
    wasm: W,
    fns: Object.fromEntries(NAMES.map((n) => [n, W[n]])),
    toString: FP.toString,
    describe: Object.getOwnPropertyDescriptor,
    reflectApply: Reflect.apply,
  };
  const sent = new Set();
  let realmToString = null;

  /** Function.prototype.toString from a new about:blank frame (its own globals: a hook made in this page isn't there). */
  function freshToString() {
    if (realmToString) return realmToString;
    try {
      const frame = document.createElement("iframe");
      frame.style.display = "none";
      frame.setAttribute("aria-hidden", "true");
      (document.body || document.documentElement).appendChild(frame);
      const fn = frame.contentWindow && frame.contentWindow.Function.prototype.toString;
      if (typeof fn === "function") realmToString = fn;
    } catch { /* no frame: this page's own toString below */ }
    return realmToString;
  }
  /** fn is the browser's own function named name ("function name() { [native code] }"; a Proxy around it prints no name). */
  function isNative(fn, name) {
    if (typeof fn !== "function") return false;
    const ts = freshToString() || kept.toString;
    let text;
    try { text = kept.reflectApply(ts, fn, []); } catch { return false; }
    return new RegExp(`^function ${name}\\(\\)\\s*\\{\\s*\\[native code\\]\\s*\\}$`).test(text);
  }

  function problems() {
    const out = [];
    const wasm = window.WebAssembly;
    if (wasm !== kept.wasm) out.push("WebAssembly replaced");
    for (const n of NAMES) {
      if (kept.fns[n] === undefined) continue; // (a browser without it)
      let d;
      try { d = kept.describe(kept.wasm, n); } catch { d = null; }
      if (d && (d.get || d.set)) out.push(`WebAssembly.${n} getter`);
      if (kept.wasm[n] !== kept.fns[n]) out.push(`WebAssembly.${n} replaced`);
      if (!isNative(kept.fns[n], n)) out.push(`WebAssembly.${n} not native`);
    }
    if (FP.toString !== kept.toString) out.push("toString replaced");
    if (!isNative(kept.toString, "toString")) out.push("toString not native");
    return out;
  }

  function report(at, found) {
    const fresh = found.filter((p) => !sent.has(p));
    if (!fresh.length) return;
    for (const p of fresh) sent.add(p);
    try {
      fetch("/api/integrity", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ at, checks: fresh }), keepalive: true, credentials: "same-origin" }).catch(() => {});
    } catch { /* offline */ }
  }
  const run = (at) => { try { report(at, problems()); } catch { /* never in the way of the game */ } };

  run("start");
  document.addEventListener("DOMContentLoaded", () => run("page"), { once: true });
  window.addEventListener("load", () => run("loaded"), { once: true });
  for (const s of [4, 15, 40]) setTimeout(() => run("starting"), s * 1000 + Math.random() * 3000);
  const later = () => setTimeout(() => { run("playing"); later(); }, 45_000 + Math.random() * 75_000);
  later();
  document.addEventListener("visibilitychange", () => { if (!document.hidden) run("back"); });
})();
