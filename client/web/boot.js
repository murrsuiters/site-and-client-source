/*
 * boot.js — wires the mirrored engine to this host.
 *
 * The engine's URL helpers expect a website hostname with subdomains.
 * local-urls.js maps requests for that synthetic domain to this local host.
 */
(() => {
  "use strict";

  // ---- while the game server this join started is still booting, the engine's "Loading experience…" says so ---------------------------
  // The host sets reggie_boot=<server> on a join whose server is still starting (server.mjs); /api/server-ready says when it is up.
  (() => {
    const status = document.getElementById("status");
    if (!status) return;
    const SAID = "Server is starting... Please wait a little.";
    const secure = location.protocol === "https:" ? "; Secure" : "";
    const clear = () => { document.cookie = `reggie_boot=; Path=/; Max-Age=0; SameSite=Lax${secure}`; };
    clear(); // (one left from an earlier visit)
    const booting = () => { const m = /(?:^|;\s*)reggie_boot=([^;]+)/.exec(document.cookie); return m ? decodeURIComponent(m[1]) : null; };
    // (the engine may show "Loading experience…" before its join's answer, and the cookie, are in: looked at once a second meanwhile)
    let engineText = "", timer = null, asking = false;
    const tick = async () => {
      const server = booting();
      if (!/^\s*Loading experience/i.test(engineText) || !server) {
        if (status.textContent === SAID) status.textContent = engineText;
        if (!/^\s*Loading experience/i.test(engineText)) { clearInterval(timer); timer = null; }
        return;
      }
      if (status.textContent !== SAID) status.textContent = SAID;
      if (asking) return;
      asking = true;
      try {
        const answer = await fetch(`/api/server-ready?server=${encodeURIComponent(server)}`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null));
        if (answer?.ready) { clear(); if (status.textContent === SAID) status.textContent = engineText; }
      } catch {}
      asking = false;
    };
    new MutationObserver(() => {
      if (status.textContent === SAID) return;
      engineText = status.textContent;
      if (/^\s*Loading experience/i.test(engineText) && !timer) timer = setInterval(tick, 1000);
      tick();
    }).observe(status, { childList: true, characterData: true, subtree: true });
  })();

  // ---- a second, separate check that the engine is compiled by the browser's own WebAssembly (client/web/integrity.js has the full one) -------
  // A changed client that removes integrity.js still has this one, and the one in topbar.js: each posts to /api/integrity on its own.
  (() => {
    const wasm = window.WebAssembly;
    if (!wasm) return;
    const names = ["compileStreaming", "instantiate", "compile"];
    const at = names.map((n) => wasm[n]);
    let told = false;
    const look = (when) => {
      if (told) return;
      const bad = [];
      try {
        const frame = document.createElement("iframe");
        frame.style.display = "none";
        (document.body || document.documentElement).appendChild(frame);
        const text = frame.contentWindow.Function.prototype.toString;
        names.forEach((n, i) => {
          if (window.WebAssembly !== wasm || wasm[n] !== at[i]) bad.push(`boot: ${n} swapped`);
          else if (!/\{\s*\[native code\]\s*\}$/.test(text.call(at[i])) || !text.call(at[i]).includes(n)) bad.push(`boot: ${n} wrapped`);
        });
        frame.remove();
      } catch { return; }
      if (!bad.length) return;
      told = true;
      fetch("/api/integrity", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ at: when, checks: bad }), keepalive: true }).catch(() => {});
    };
    setTimeout(() => look("boot"), 2500 + Math.random() * 4000);
    setTimeout(() => look("boot-late"), 90_000 + Math.random() * 120_000);
  })();

  // ---- the engine's big files are kept by the browser between visits -------------------------------------------------------------------
  // WebClient.wasm is about 100 MB and the shader packs tens more. The browser's own HTTP cache often won't keep a file that big (Firefox
  // stores nothing over 50 MB, phones have small caches), so every launch downloaded them again. They go in the page's Cache Storage instead:
  // the next launch only asks the site for the file's headers (a HEAD, no download) and uses the kept copy when its ETag still matches (a new
  // engine has a new ETag: downloaded once, and the old copy replaced). Without Cache Storage, or on any error, it is a plain download.
  (() => {
    if (!("caches" in window) || !window.fetch) return;
    const BIG = /\/(WebClient\.wasm|[^/]+\.pack)$/;
    const CACHE = "reggie-engine-1";
    const realFetch = window.fetch.bind(window);
    try { navigator.storage?.persist?.(); } catch {}
    const same = (kept, head) => {
      // (the site sends it compressed with a weak ETag, W/"...": the same file either way)
      const etag = (r) => (r.headers.get("ETag") || "").replace(/^W\//, "");
      const tag = etag(kept), headTag = etag(head);
      if (tag && headTag) return tag === headTag;
      const size = kept.headers.get("Content-Length"), headSize = head.headers.get("Content-Length");
      return Boolean(size) && size === headSize;
    };
    window.fetch = async (input, init) => {
      let url = null;
      try { url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input?.url, location.href); } catch {}
      const method = String(init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
      if (!url || method !== "GET" || url.origin !== location.origin || !BIG.test(url.pathname)) return realFetch(input, init);
      try {
        const cache = await caches.open(CACHE);
        const kept = await cache.match(url.href);
        if (kept) {
          const head = await realFetch(url.href, { method: "HEAD", cache: "no-store" }).catch(() => null);
          if (!head || !head.ok || same(kept, head)) { console.log(`[engine cache] ${url.pathname}: kept copy used`); return kept; }
          await cache.delete(url.href);
        }
        const response = await realFetch(input, init);
        if (response.ok && response.status === 200) {
          const copy = response.clone();
          (async () => {
            // (an older copy of the same file under another address, a different engine's: dropped)
            const name = url.pathname.slice(url.pathname.lastIndexOf("/") + 1);
            for (const key of await cache.keys()) if (key.url !== url.href && new URL(key.url).pathname.endsWith("/" + name)) await cache.delete(key);
            await cache.put(url.href, copy);
            console.log(`[engine cache] ${url.pathname}: kept for next time`);
          })().catch(() => {});
        }
        return response;
      } catch {
        return realFetch(input, init);
      }
    };
  })();

  // The engine's own failure panel ("Unable to start Roblox. Check the console and reload.") points at the browser console. Keep what the
  // console got (errors, warnings, uncaught errors, failed promises) and show it in a dropdown under that message.
  const consoleLog = [];
  const switchToWebGL = (text) => {
    if (!/webgpu/i.test(text) || !/failed|unavailable|did not provide|requires|not valid|device/i.test(text)) return;
    if (new URLSearchParams(location.search).get("renderer") === "webgl" || window.__reggieWebglSwitch) return;
    window.__reggieWebglSwitch = true;
    try { localStorage.setItem("reggie.webglFallback", "1"); } catch {}
    const status = document.getElementById("status");
    if (status) status.textContent = "WebGPU isn't available here. Switching to WebGL…";
    const next = new URL(location.href);
    next.searchParams.set("renderer", "webgl");
    setTimeout(() => location.replace(next), 300);
  };
  // Safari and Firefox print an Error's stack without its message ("$e@https://…/WasmPlayer.js:1:6617"): the name and message go in front, so the
  // console panel says what failed, and the WebGPU check above can see it.
  const errorText = (e) => {
    const head = `${e.name || "Error"}: ${e.message || ""}`;
    return e.stack && !String(e.stack).includes(e.message || "\u0000") ? `${head}\n${e.stack}` : (e.stack || head);
  };
  const keepLine = (kind, parts) => {
    let text;
    try { text = parts.map((x) => (x instanceof Error ? errorText(x) : typeof x === "object" && x !== null ? JSON.stringify(x) : String(x))).join(" "); } catch { text = "(unprintable)"; }
    if (consoleLog.length >= 80) consoleLog.shift();
    consoleLog.push(`${new Date().toLocaleTimeString()} [${kind}] ${text.slice(0, 1500)}`);
    if (kind === "error") switchToWebGL(text);
  };
  for (const kind of ["error", "warn"]) {
    const original = console[kind].bind(console);
    // The engine logs everything as a warning or error; keep the warnings that read like a problem.
    console[kind] = (...parts) => {
      if (kind === "error" || /error|fail|abort|exception|unable|denied|not allowed|cannot|can't|lost|invalid|out of memory/i.test(String(parts[0]))) keepLine(kind, parts);
      try { window.__reggieNoticeLost?.(parts); } catch {}
      original(...parts);
    };
  }
  addEventListener("error", (e) => keepLine("uncaught", [e.message || "error", e.filename ? `(${e.filename}:${e.lineno})` : "", e.error ? errorText(e.error) : ""]));
  addEventListener("unhandledrejection", (e) => keepLine("promise", [e.reason instanceof Error ? errorText(e.reason) : (e.reason || "rejected")]));
  const watchErrorPanel = () => {
    const panel = document.querySelector(".loading-error-panel");
    const copy = panel?.querySelector(".loading-error-copy");
    if (!panel || !copy) return;
    const refresh = () => {
      const message = document.getElementById("loading-error-message")?.textContent || "";
      let box = document.getElementById("loading-error-console");
      if (panel.hidden || !/console/i.test(message)) { if (box) box.hidden = true; return; }
      if (!box) {
        box = document.createElement("details");
        box.id = "loading-error-console";
        box.style.cssText = "margin-top:8px;text-align:left";
        const summary = document.createElement("summary");
        summary.textContent = "Console errors";
        summary.style.cssText = "cursor:pointer;color:#f3dbe4;font-size:13px";
        const pre = document.createElement("pre");
        pre.style.cssText = "max-width:min(80vw,560px);max-height:40vh;overflow:auto;white-space:pre-wrap;word-break:break-word;margin:6px 0;padding:8px;background:#111;border-radius:6px;color:#ff9db5;font-size:11px;text-align:left";
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = "Copy";
        button.style.cssText = "font-size:12px;padding:3px 10px;cursor:pointer";
        button.addEventListener("click", () => { navigator.clipboard?.writeText(pre.textContent).then(() => { button.textContent = "Copied"; }, () => {}); });
        box.append(summary, pre, button);
        copy.append(box);
      }
      box.hidden = false;
      box.querySelector("pre").textContent = consoleLog.length ? consoleLog.join("\n") : "(nothing in the console yet)";
    };
    new MutationObserver(refresh).observe(panel, { attributes: true, attributeFilter: ["hidden"], subtree: false });
    new MutationObserver(refresh).observe(document.getElementById("loading-error-message"), { childList: true, characterData: true, subtree: true });
    refresh();
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", watchErrorPanel); else watchErrorPanel();

  // ---- the browser's side of the admin panel's FPS reports (website/src/fpslog.js) ------------------------------------------------
  // Every minute, signed in: what the browser is (renderer, graphics chip, threads, memory, browser, system) and how the page's frames went
  // (requestAnimationFrame gaps, long tasks), to POST /api/fps/page. Nothing typed or personal: no address, no name.
  let seenRenderer = new URLSearchParams(location.search).get("renderer") === "webgl" ? "webgl" : "";
  window.__reggieScale = 1;
  // Luau (server/tools/client-scripts/adaptive-quality) asks for a smaller picture by printing "[reggie-scale] 0.7"; the engine's own resize
  // (WasmPlayer.js, patched in server/gameserver/webclient-patch.mjs) then reads window.__reggieScale.
  // ---- the game server restarted ("reggie update now", a crash, a lost connection): rejoin by itself ---------------------------------------
  // The engine logs "Lost connection to the game server" when its connection ends. Then this page waits until the host
  // answers again, and reloads: the join picks a server as it did the first time. A page that comes up with the server still down
  // (the engine's failure panel) tries again, at most 15 times in 15 minutes; a kick or a ban (another message) is left as it is.
  const REJOIN_KEY = "reggie.rejoin";
  const rejoinState = () => { try { const v = JSON.parse(sessionStorage.getItem(REJOIN_KEY) || "null"); return v && Date.now() - v.first < 15 * 60e3 ? v : null; } catch { return null; } };
  let rejoining = false;
  // (No banner while it reconnects: players rejoin quietly. Only "couldn't reconnect" says something, as nothing else will happen.)
  const rejoinBanner = (text) => {
    if (!/^Couldn't/.test(text)) return;
    let el = document.getElementById("reggie-rejoin");
    if (!el) {
      el = document.createElement("div");
      el.id = "reggie-rejoin";
      el.style.cssText = "position:fixed;top:0;left:0;right:0;z-index:2147483647;padding:10px 14px;background:#1b1b22;color:#fff;font:600 14px system-ui,sans-serif;text-align:center;border-bottom:2px solid #e0559c;pointer-events:none";
      document.body.appendChild(el);
    }
    el.textContent = text;
  };
  const autoRejoin = () => {
    if (rejoining || !/^\/play\//.test(location.pathname)) return;
    const state = rejoinState() || { n: 0, first: Date.now() };
    if (state.n >= 15) return;
    rejoining = true;
    state.n += 1;
    try { sessionStorage.setItem(REJOIN_KEY, JSON.stringify(state)); } catch {}
    rejoinBanner(`Reconnecting… the game server restarted (try ${state.n} of 15)`);
    const started = Date.now();
    const poll = async () => {
      let up = false;
      try {
        // The host's process answers this with 405 (POST only); while it is down the tunnel answers with a 5xx.
        const r = await fetch("/api/rna/token", { cache: "no-store" });
        up = r.status < 500;
      } catch {}
      if (up) {
        rejoinBanner("The server is back. Rejoining…");
        setTimeout(() => location.reload(), 6000); // (the game server inside it needs a few seconds to load its place)
        return;
      }
      if (Date.now() - started > 4 * 60e3) { rejoinBanner("Couldn't reconnect. Reload the page to try again."); rejoining = false; return; }
      setTimeout(poll, 3000);
    };
    setTimeout(poll, 4000);
  };
  // The picture stopped while the game went on (diag.js: a lost WebGPU device or WebGL context, or no new frames for 8 s): the game is
  // joined again (a reload), within the same 15-in-15-minutes limit as above, with a line saying why.
  window.__reggieGraphicsLost = (why) => {
    if (rejoining || !/^\/play\//.test(location.pathname)) return;
    const state = rejoinState() || { n: 0, first: Date.now() };
    if (state.n >= 15) { rejoinBanner("Couldn't recover the picture. Reload the page to try again."); return; }
    rejoining = true;
    state.n += 1;
    try { sessionStorage.setItem(REJOIN_KEY, JSON.stringify(state)); } catch {}
    console.warn(`[reggie] the picture stopped (${why}): rejoining`);
    let el = document.getElementById("reggie-rejoin");
    if (!el) {
      el = document.createElement("div");
      el.id = "reggie-rejoin";
      el.style.cssText = "position:fixed;top:0;left:0;right:0;z-index:2147483647;padding:10px 14px;background:#1b1b22;color:#fff;font:600 14px system-ui,sans-serif;text-align:center;border-bottom:2px solid #e0559c;pointer-events:none";
      document.body.appendChild(el);
    }
    el.textContent = "The picture froze, so the game is rejoining…";
    setTimeout(() => location.reload(), 1500);
  };
  // ---- a restart the host announced (server/tools/host-online.mjs: a 5-minute countdown; the site's GET /__host/restart) -----------------------
  // A strip across the top with the time left and a line that shrinks; the game moves down under it while it shows (the engine
  // measures the mouse from the canvas and follows its size, so nothing is covered or off). At 0 the servers restart and this page
  // rejoins by itself (above). Asked every 30 s; no answer (a PC's own server) shows nothing.
  if (/^\/play\//.test(location.pathname)) {
    const STRIP = 34, TOTAL = 5 * 60e3;
    let restartAt = 0, strip = null, label = null, line = null, ticking = 0;
    const style = document.createElement("style");
    style.textContent = `html.reggie-restart #canvas{top:${STRIP}px;height:calc(100% - ${STRIP}px)}
html.reggie-restart #input-container{margin-top:${STRIP}px}
#reggie-restart{position:fixed;top:0;left:0;right:0;height:${STRIP}px;z-index:2147483646;background:rgba(18,18,24,.92);box-shadow:inset 0 -2px 0 #ff4fa3;color:#fff;font:600 14px/${STRIP}px system-ui,"Segoe UI",sans-serif;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding:0 10px;pointer-events:none}
#reggie-restart b{color:#ff7ec0;font-variant-numeric:tabular-nums}
#reggie-restart i{position:absolute;left:0;bottom:0;height:2px;background:#fff;transition:width 1s linear}`;
    document.head.appendChild(style);
    const hide = () => {
      if (strip) { strip.remove(); strip = null; document.documentElement.classList.remove("reggie-restart"); }
      if (ticking) { clearInterval(ticking); ticking = 0; }
    };
    const render = () => {
      const left = restartAt - Date.now();
      if (!restartAt || left < -60e3) return hide();
      if (!strip) {
        strip = document.createElement("div");
        strip.id = "reggie-restart";
        strip.setAttribute("role", "status");
        label = document.createElement("span");
        line = document.createElement("i");
        strip.append(label, line);
        document.body.appendChild(strip);
        document.documentElement.classList.add("reggie-restart");
      }
      if (left > 0) {
        const s = Math.ceil(left / 1000);
        const time = document.createElement("b");
        time.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
        label.replaceChildren("🔄 The server restarts in ", time, " · you'll rejoin by yourself");
      } else label.textContent = "🔄 The server is restarting… you'll rejoin by yourself";
      line.style.width = `${Math.max(0, Math.min(1, left / TOTAL)) * 100}%`;
      if (!ticking) ticking = setInterval(render, 1000);
    };
    const ask = async () => {
      try {
        const r = await fetch("/__host/restart", { cache: "no-store" });
        if (r.ok) { const at = Number((await r.json()).at) || 0; if (at !== restartAt) { restartAt = at; render(); } }
      } catch {}
    };
    ask();
    setInterval(ask, 30000);
  }

  const LOST = /Lost connection to the game server|Disconnected from game, please reconnect/;
  window.__reggieNoticeLost = (parts) => noticeLost(parts);
  const noticeLost = (parts) => { const line = parts[0]; if (typeof line === "string" && LOST.test(line)) autoRejoin(); };
  // After a reload that is part of this: the join may fail while the server is still loading: the failure panel means try again.
  if (rejoinState()) {
    rejoinBanner("Rejoining…");
    setInterval(() => {
      const panel = document.querySelector(".loading-error-panel");
      if (panel && !panel.hidden && !rejoining && rejoinState()) autoRejoin();
    }, 3000);
    setTimeout(() => { if (!rejoining) document.getElementById("reggie-rejoin")?.remove(); }, 90000);
  }

  const watchLog = (parts) => {
    const line = parts[0];
    if (typeof line !== "string") return;
    noticeLost(parts);
    if (line.charCodeAt(0) === 91 /* [ */) {
      if (line.startsWith("[WasmPlayer] Selected ")) seenRenderer = /WebGPU/i.test(line) ? "webgpu" : "webgl";
    }
    const at = line.indexOf("[reggie-scale] ");
    if (at >= 0) {
      const f = parseFloat(line.slice(at + 15));
      if (f >= 0.3 && f <= 1 && f !== window.__reggieScale) { window.__reggieScale = f; try { window.__reggieResize?.(); } catch {} }
    }
  };
  for (const kind of ["log", "info"]) {
    const original = console[kind].bind(console);
    console[kind] = (...parts) => { watchLog(parts); original(...parts); };
  }
  try {
    const control = new BroadcastChannel("reggie-ctl");
    control.onmessage = (e) => {
      if (e.data?.lost) autoRejoin();
      const f = e.data?.scale;
      if (typeof f === "number" && f >= 0.3 && f <= 1 && f !== window.__reggieScale) { window.__reggieScale = f; try { window.__reggieResize?.(); } catch {} }
    };
  } catch {}
  const frameSampler = (() => {
    let last = 0, deltas = [], times = [], hidden = 0, longs = 0, longMs = 0, clock = 0;
    const tick = (t) => {
      if (last) {
        const d = t - last;
        if (d > 1000) hidden++;
        else if (deltas.length < 20000) { deltas.push(d); clock += d; times.push(clock); }
      }
      last = t;
      requestAnimationFrame(tick);
    };
    document.addEventListener("visibilitychange", () => { last = 0; });
    try { new PerformanceObserver((list) => { for (const e of list.getEntries()) { longs++; longMs += e.duration; } }).observe({ entryTypes: ["longtask"] }); } catch {}
    requestAnimationFrame(tick);
    const med = (a) => { const v = [...a].sort((x, y) => x - y); return v.length ? v[v.length >> 1] : 0; };
    return {
      take() {
        const n = deltas.length;
        const sorted = [...deltas].sort((x, y) => x - y);
        const at = (q) => sorted[Math.min(n - 1, Math.floor(n * q))] ?? 0;
        const p50 = at(0.5);
        // frames that took clearly longer than usual (a refresh missed), and how regular the gaps between them are
        const slowAt = [];
        for (let i = 0; i < n; i++) if (deltas[i] > p50 * 1.8 && deltas[i] > 25) slowAt.push(times[i]);
        const gaps = [];
        for (let i = 1; i < slowAt.length; i++) gaps.push(slowAt[i] - slowAt[i - 1]);
        const gap = med(gaps);
        const reg = gaps.length > 3 ? Math.round(100 * gaps.filter((g) => Math.abs(g - gap) <= gap * 0.15).length / gaps.length) : 0;
        const out = {
          frames: n, p50, p95: at(0.95), p99: at(0.99), missed: n ? Math.round(1000 * slowAt.length / n) / 10 : 0,
          longs, longMs: Math.round(longMs), gap: Math.round(gap) / 1000, reg, hidden, scale: window.__reggieScale,
          hz: p50 ? Math.round(1000 / p50) : 0
        };
        deltas = []; times = []; hidden = 0; longs = 0; longMs = 0; clock = 0;
        return out;
      }
    };
  })();
  const browserOf = () => {
    const ua = navigator.userAgent;
    const ver = (re) => (re.exec(ua)?.[1] ?? "").split(".")[0];
    const browser = /Edg\//.test(ua) ? `Edge ${ver(/Edg\/([\d.]+)/)}` : /OPR\//.test(ua) ? `Opera ${ver(/OPR\/([\d.]+)/)}` : /Firefox\//.test(ua) ? `Firefox ${ver(/Firefox\/([\d.]+)/)}`
      : /CriOS\//.test(ua) ? `Chrome iOS ${ver(/CriOS\/([\d.]+)/)}` : /Chrome\//.test(ua) ? `${navigator.brave ? "Brave" : "Chrome"} ${ver(/Chrome\/([\d.]+)/)}` : /Safari\//.test(ua) ? `Safari ${ver(/Version\/([\d.]+)/)}` : "other";
    const os = /Windows/.test(ua) ? "Windows" : /Android/.test(ua) ? "Android" : /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? "iOS" : /Mac OS X/.test(ua) ? "macOS" : /CrOS/.test(ua) ? "ChromeOS" : /Linux/.test(ua) ? "Linux" : "other";
    return { browser, os };
  };
  const hardwareNow = async () => {
    const hw = { renderer: seenRenderer, ...browserOf(), cores: navigator.hardwareConcurrency || 0, ram: navigator.deviceMemory || 0, dpr: window.devicePixelRatio || 1, scale: window.__reggieScale };
    try {
      const canvas = document.createElement("canvas");
      const gl = canvas.getContext("webgl");
      const info = gl?.getExtension("WEBGL_debug_renderer_info");
      if (gl && info) hw.gpu = String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL) || "");
      gl?.getExtension("WEBGL_lose_context")?.loseContext();
    } catch {}
    try {
      const adapter = navigator.gpu ? await navigator.gpu.requestAdapter() : null;
      const i = adapter?.info;
      if (i) hw.adapter = [i.vendor, i.architecture, i.device, i.description].filter(Boolean).join(" ");
    } catch {}
    return hw;
  };
  let pageSent = 0;
  const postPage = async () => {
    if (document.hidden) { frameSampler.take(); return; }
    const page = frameSampler.take();
    if (page.frames < 200) return;
    try {
      const body = { page };
      if (pageSent % 10 === 0) body.hw = await hardwareNow();
      pageSent++;
      await fetch("/api/fps/page", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), keepalive: true });
    } catch {}
  };
  setTimeout(() => { frameSampler.take(); setInterval(postPage, 60000); }, 25000);

  window.robloxWasmHostConfig = {
    server: "prod",
    useCdnBinary: false,
    workerStubUrl: "/stub.js",
    canStoreTelemetry: false
  };

  // This game's WASM memory block (64 KB pages), from /api/age/place
  // (server/gameserver/client-memory.mjs); null keeps the client's 2 GB.
  let memoryPages = null;
  // This game's texture budget in MB on every device (big maps: server/gameserver/client-memory.mjs PLACE_TEXTURE_MB), or null.
  let textureMB = null;
  // iPhone and iPad (iPadOS says "Macintosh" with touch): Safari kills the page at about 1.86 GB (measured with the iOS Play Test
  // page), so the WASM memory may grow to 1.25 GB at most, whatever the game's own cap is.
  // ?ios=1 takes this path on any device (to test it).
  const onIos = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1) ||
    new URLSearchParams(location.search).get("ios") === "1";
  const IOS_MEMORY_PAGES = 20480; // 1.25 GB in 64 KB pages
  // Performance mode on a computer: the phone settings below (lowest graphics quality, smaller picture, 24 MB of textures) and the lite
  // connection (client/web/wt-polyfill.js) and the phone's lighter lighting and effects (server/tools/client-scripts/phone-graphics). Switched on in
  // the site's Settings (localStorage "reggie.performance" = "1"); ?perf=1 / ?perf=0 on the address wins. A phone always has it.
  const perfParam = new URLSearchParams(location.search).get("perf");
  let perfStored = null;
  try { perfStored = localStorage.getItem("reggie.performance"); } catch {}
  const performanceMode = perfParam === "1" || (perfParam !== "0" && perfStored === "1");
  const lowGfx = onIos || performanceMode;
  // The engine's worker threads can't read localStorage or this address: IndexedDB database "reggie-settings" is how client/web/wt-polyfill.js
  // learns the setting (key "performance_override" holds ?perf= for this visit only, removed when there is none).
  try {
    const open = indexedDB.open("reggie-settings", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("kv");
    open.onsuccess = () => {
      try {
        const store = open.result.transaction("kv", "readwrite").objectStore("kv");
        if (perfParam === "1" || perfParam === "0") store.put(perfParam, "performance_override"); else store.delete("performance_override");
        store.put(perfStored === "1" ? "1" : "0", "performance");
        // The Performance mode switches (the site's Settings, localStorage "reggie.perf.<name>"): Low detail on unless switched off,
        // Plain materials and No map lights off unless switched on. ?perfopts=lowdetail,plain,nolights (or "none") for this visit.
        const opt = (name, on) => { try { const v = localStorage.getItem(`reggie.perf.${name}`); return v === null ? on : v === "1"; } catch { return on; } };
        store.put([opt("lowdetail", true) && "lowdetail", opt("plain", false) && "plain", opt("nolights", false) && "nolights"].filter(Boolean).join(","), "perf_options");
        const optsParam = new URLSearchParams(location.search).get("perfopts");
        if (optsParam !== null) store.put(optsParam === "none" ? "" : optsParam, "perf_options_override"); else store.delete("perf_options_override");
      } catch {}
    };
  } catch {}
  // iPhone and iPad draw with WebGL: Safari's WebGPU rejects the engine's command encoders (about 6 s in, "encoder state is not valid", the
  // world and the colours disappear), WebGL runs Crossroads smoothly (checked on an iPhone 16e, iOS 27). ?renderer=webgpu keeps WebGPU.
  const rendererParam = new URLSearchParams(location.search).get("renderer");
  // A browser whose WebGPU won't start ("did not provide a WebGPU adapter", "WebGPU is unavailable", no usable device) switches to WebGL by
  // itself: the failure reloads the page with ?renderer=webgl, and the next visits start with WebGL straight away (?renderer=webgpu tries WebGPU again).
  let webglFallback = false;
  try { webglFallback = localStorage.getItem("reggie.webglFallback") === "1"; } catch {}
  const useWebGL = rendererParam === "webgl" || ((onIos || webglFallback) && rendererParam !== "webgpu");
  if (useWebGL && rendererParam !== "webgl") {
    const launch = new URL(location.href);
    launch.searchParams.set("renderer", "webgl");
    history.replaceState(history.state, "", launch);
  }
  // iPhone and iPad draw smaller: the engine already caps a phone at 1.31x pixel density (WasmPlayer.js, "Mobi" in the user agent)
  // and multiplies that by ?renderScale=; 0.75 here (about 1x) is about 44% fewer pixels to draw and to keep in GPU memory, for
  // Safari's slower WebGL and tighter memory. ?renderScale= on the address wins (1 = the engine's own).
  // (Performance mode on a computer keeps the engine's own picture size: only a phone, iPhone or Android, draws smaller.)
  const onPhone = onIos || /Android|Mobi/.test(navigator.userAgent);
  if (lowGfx && onPhone && !new URLSearchParams(location.search).has("renderScale")) {
    const launch = new URL(location.href);
    launch.searchParams.set("renderScale", "0.75");
    history.replaceState(history.state, "", launch);
  }
  // ?wasmMB=N caps the engine's WASM memory at N MB on any device (tests; WebAssembly memory only grows and can not page out, so a
  // cap below what the game needs makes the engine fail).
  const wasmMB = Number(new URLSearchParams(location.search).get("wasmMB")) || 0;
  const pagesFor = () => wasmMB > 0 ? Math.round(wasmMB * 16) : onIos ? Math.min(memoryPages || 32768, IOS_MEMORY_PAGES) : memoryPages;
  window.__wasmDevSettings = {
    baseUrl: "www.localclient.test",
    apiProxy: undefined,
    authCookie: "local-session",
    isCookieFromPool: () => false,
    getFlagOverrides: () => ({
      // ?flags=Name=Value,Name2=Value2 overrides client flags (experiments).
      ...Object.fromEntries((new URLSearchParams(location.search).get("flags") || "")
        .split(",").filter((pair) => pair.includes("=")).map((pair) => pair.split("=").map((s) => s.trim()))),
      // ?flog=PlayerScripts,Network turns on FLog channels at level 6.
      ...Object.fromEntries((new URLSearchParams(location.search).get("flog") || "")
        .split(",").filter(Boolean).flatMap((name) => [[`FLog${name}`, "6"], [`DFLog${name}`, "6"]])),
      FFlagWasmPrefetchAllAssets: "False",
      // Occlusion culling: what walls and terrain hide is not drawn. The engine's software occlusion (SwOcc) culls terrain, grass,
      // particles, beams, lights and its newer models; server/gameserver/fixtures/flag-overrides.json adds model clusters (the merged map
      // parts, most of a place: off in Roblox's own settings). SwOcc stays off on machines with 4 logical cores or fewer, as
      // Roblox has it (its occlusion threads would cost more than they save there). ?occlusion=0 turns the clusters' culling off
      // for this visit; ?occlusion=all also runs it on those machines.
      // Performance mode and phones run it on those machines too: they are the ones that turn it on, and what it saves (the draws and the
      // lighting of everything behind walls) is the GPU's work, which is what such a machine lacks most.
      ...(() => {
        const o = new URLSearchParams(location.search).get("occlusion");
        if (o === "0") return { DFFlagRenderModelClusterOcclusionCulling: "False" };
        // Phones (always on the lite connection, client/web/wt-polyfill.js) get it the same way.
        const phone = /Mobi|Android|iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
        if (o === "all" || performanceMode || phone) return { DFFlagRenderModelClusterOcclusionCulling: "True", FFlagRenderDisableSwoccOnLowCoreDevices: "False" };
        return {};
      })(),
      // iPhone and iPad: the engine's lowest graphics quality (1 of 10: no shadows, fewer effects, shorter detail distance);
      // ?quality=N picks another level, ?quality=auto leaves it to the engine.
      ...(() => {
        const q = new URLSearchParams(location.search).get("quality");
        if (q === "auto" || (!lowGfx && !q)) return {};
        const level = Math.max(1, Math.min(10, Number(q) || 1));
        return { DFIntDebugFRMQualityLevelOverride: String(level) };
      })(),
      // iPhone and iPad: the engine keeps at most 24 MB of textures (65 MB without: the same look on a phone screen,
      // tested in the phone emulation); ?texMB=N picks another budget, ?texMB=0 leaves it to the engine. Both flag
      // prefixes are set (the engine reads one of them).
      ...(() => {
        const t = new URLSearchParams(location.search).get("texMB");
        // (a big map's own budget on other devices: textureMB, from /api/age/place)
        const mb = t === null ? (lowGfx ? 24 : textureMB || 0) : Number(t) || 0;
        if (mb <= 0) return {};
        const out = {};
        for (const p of ["FInt", "DFInt"]) {
          out[`${p}RenderTextureTotalBudgetMB`] = String(mb);
          out[`${p}RenderTextureOrphanBudgetMB`] = "0";
          out[`${p}RenderTextureOrphanMinBudgetMB`] = "0";
          out[`${p}RenderTextureOrphanMaxBudgetMB`] = "4";
          out[`${p}RenderMeshOrphanBudgetMB`] = "0";
          out[`${p}RenderTextureLoadingBudgetMB`] = "8";
        }
        return out;
      })(),
      ...(pagesFor() ? { FIntWasmMemoryPages: String(pagesFor()) } : {}),
      ...(document.documentElement.classList.contains("local-look") || useWebGL ? { FFlagWasmPreferWebGPU: "False" } : {})
    })
  };

  // ---- tap panel ----------------------------------------------------
  const logEl = document.getElementById("log");
  const metaEl = document.getElementById("meta");
  let since = 0;
  let rendered = 0;

  function addRow(entry) {
    if (rendered === 0) logEl.textContent = "";
    const row = document.createElement("div");
    row.className = "row" + (/join|PlaceLauncher|assetdelivery/i.test(entry.path) ? " join" : "");
    const m = document.createElement("span");
    m.className = "m";
    m.textContent = entry.method;
    const p = document.createElement("span");
    p.className = "p";
    p.textContent = entry.path;
    if (entry.joinReply) {
      const { status, mode, transport } = entry.joinReply;
      const reply = document.createElement("span");
      reply.className = "reply";
      reply.textContent = `Reply ${status} · ${mode} · ${transport}`;
      p.appendChild(reply);
    }
    row.append(m, p);
    logEl.appendChild(row);
    rendered += 1;
    while (logEl.childElementCount > 300) logEl.firstElementChild.remove();
    logEl.scrollTop = logEl.scrollHeight;
  }

  async function pollLog() {
    try {
      const res = await fetch(`/api/log?since=${since}`);
      if (res.ok) {
        const data = await res.json();
        since = data.total;
        for (const entry of data.entries) addRow(entry);
      }
    } catch {
      /* server restarting */
    }
    setTimeout(pollLog, 1000);
  }

  async function loadMeta() {
    try {
      const res = await fetch("/api/state");
      if (!res.ok) return;
      const state = await res.json();
      const upload = state.manifest?.upload || "not mirrored";
      metaEl.textContent = `${upload} · ${state.places.length} place(s) · ${state.tap ? "tap echo" : "log only"}`;
    } catch {
      metaEl.textContent = "state unavailable";
    }
  }

  loadMeta();
  // The request log exists on the host's own PC only; on the public site it
  // is always empty, and a poll every second would count against the site's
  // daily request allowance for as long as someone plays.
  if (/^(localhost$|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\])/.test(location.hostname)) pollLog();

  const canvas = document.getElementById("canvas");
  canvas.addEventListener("pointerdown", () => canvas.focus({ preventScroll: true }));

  // Phones and tablets: the canvas keeps its size while the on-screen keyboard opens and closes. Opening it shrinks the page (on iPhone
  // and iPad in steps as it slides, on many Android browsers at once); the engine sized its canvas at every step, so the game's menus,
  // chat and buttons came out bigger while typing (a shorter picture is scaled to fill the screen), and on iOS (Safari reallocated the
  // GPU's screen buffers) pressing a text box and then the game again crashed the page. The canvas takes a new size only when the
  // page's width changes (turning the phone) or after the page's size has held for 0.6 s with no text entry focused.
  if (onIos || matchMedia("(any-pointer: coarse)").matches || navigator.maxTouchPoints > 1) {
    const typing = () => /^input-(input|textarea)$/.test(document.activeElement?.id ?? "");
    let size = { w: innerWidth, h: innerHeight };
    const apply = () => { canvas.style.width = `${size.w}px`; canvas.style.height = `${size.h}px`; };
    let timer = 0;
    const settle = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (typing()) return settle();
        if (innerWidth !== size.w || innerHeight !== size.h) { size = { w: innerWidth, h: innerHeight }; apply(); }
      }, 600);
    };
    addEventListener("resize", () => {
      if (innerWidth !== size.w && !typing()) { size = { w: innerWidth, h: innerHeight }; apply(); return; }
      settle();
    });
    addEventListener("orientationchange", settle);
    apply();
  }

  // ---- touch screens: no page gestures, fullscreen on the first tap ----
  // Safari takes drags for scrolling and pinch zoom unless the page says no (touch-action in index.html covers most of it; these
  // two are for iOS, which still starts pinch and double-tap zoom from touchmove / gesture events).
  const touchScreen = matchMedia("(any-pointer: coarse)").matches || navigator.maxTouchPoints > 1;
  if (touchScreen) {
    for (const type of ["gesturestart", "gesturechange", "gestureend"]) document.addEventListener(type, (e) => e.preventDefault());
    // A tap makes the browser send mouse events after the touch ones (mousemove, mousedown, mouseup). The engine takes them for a mouse and
    // Roblox's scripts then hide the thumbstick and the jump button (UserInputService.PreferredInput becomes KeyboardAndMouse), which is what
    // happened after opening and closing the pause menu with taps. Those mouse events are dropped before the engine sees them.
    let lastTouch = -1e9;
    const touched = () => { lastTouch = performance.now(); };
    for (const type of ["touchstart", "touchend", "touchcancel"]) window.addEventListener(type, touched, { capture: true, passive: true });
    window.addEventListener("pointerdown", (e) => { if (e.pointerType === "touch" || e.pointerType === "pen") touched(); }, { capture: true, passive: true });
    for (const type of ["mousemove", "mousedown", "mouseup", "mouseenter", "mouseleave", "mouseover", "mouseout", "click", "dblclick", "contextmenu"]) {
      window.addEventListener(type, (e) => {
        if (!e.isTrusted) return;
        if (e.sourceCapabilities?.firesTouchEvents === true || performance.now() - lastTouch < 800) e.stopImmediatePropagation();
      }, true);
    }
    document.addEventListener("touchmove", (e) => { if (e.target.tagName !== "TEXTAREA" && e.target.tagName !== "INPUT") e.preventDefault(); }, { passive: false });
    // The game's page is opened by a link, so the tap that pressed Play is gone by the time this runs (a browser leaves fullscreen when
    // the page changes). The first tap on this page goes fullscreen and turns the screen to landscape. iPhone Safari has no fullscreen
    // API: there only "Add to Home Screen" removes the bars. ?fullscreen=0 turns this off.
    const root = document.documentElement;
    const request = root.requestFullscreen || root.webkitRequestFullscreen;
    if (request && new URLSearchParams(location.search).get("fullscreen") !== "0") {
      const goFullscreen = () => {
        if (document.fullscreenElement || document.webkitFullscreenElement) return true;
        try {
          const before = document.activeElement;
          const r = request.call(root, { navigationUI: "hide" });
          // Going fullscreen takes the keyboard focus away (the "/" key stopped opening the chat, and a chat box tapped as the first tap lost
          // its keyboard): give it back to what had it, or to the game.
          const refocus = () => { const el = before && before !== document.body && before.isConnected ? before : canvas; try { el.focus({ preventScroll: true }); } catch {} };
          document.addEventListener("fullscreenchange", () => setTimeout(refocus, 50));
          document.addEventListener("webkitfullscreenchange", () => setTimeout(refocus, 50));
          if (r && r.then) r.then(() => screen.orientation?.lock?.("landscape").catch(() => {}), () => {});
          return true;
        } catch { return false; }
      };
      const once = () => { if (goFullscreen()) { document.removeEventListener("pointerup", once, true); document.removeEventListener("touchend", once, true); } };
      document.addEventListener("pointerup", once, true);
      document.addEventListener("touchend", once, true);
    }
  }

  // ---- 18+ games (website/src/age.js) ----------------------------
  // The site says whether this game is for verified adults only and whether
  // this account may play it. If not, the engine isn't even loaded: the
  // error panel says why and leads to Settings. (The join is refused anyway;
  // this only explains it.) The host's PC has no such answer: go on.
  function showAdultOnly(signedIn, local) {
    const overlay = document.getElementById("loading-overlay");
    const panel = overlay?.querySelector(".loading-error-panel");
    const message = local
      ? "This game is for verified adults (18+). Join it on the site after verifying your age there."
      : signedIn
        ? "This game is for verified adults (18+). Verify your age in Settings to play it."
        : "Sign in to play. Guests can't join games.";
    const status = document.getElementById("status");
    if (status) status.textContent = message;
    if (!overlay || !panel) return;
    document.getElementById("loading-error-title").textContent = !local && !signedIn ? "Sign in" : "18+ game";
    document.getElementById("loading-error-message").textContent = message;
    document.getElementById("loading-error-code").textContent = "";
    const leave = document.getElementById("loading-error-leave");
    leave.textContent = local ? "Leave" : signedIn ? "Go to Settings" : "Sign in";
    leave.addEventListener("click", () => location.assign(signedIn && !local ? "/#settings/age" : "/"));
    panel.hidden = false;
    overlay.classList.add("loading-failed");
    overlay.setAttribute("aria-busy", "false");
  }
  // The engine needs JSPI (WebAssembly.Suspending): Chrome 137+, Safari and every iPhone/iPad browser from iOS 27. Without it the
  // engine stops at startup with "undefined is not a constructor", so say what is missing instead.
  function jspiMissing() {
    return typeof WebAssembly !== "object" || typeof WebAssembly.Suspending !== "function" || typeof WebAssembly.promising !== "function";
  }
  function showCannotRun() {
    const message = onIos
      ? "This iPhone or iPad can't run the game yet: its browser lacks a feature the game needs (JSPI), which arrived with iOS 27. Update in Settings > General > Software Update, then open this page again."
      : "This browser can't run the game: it lacks a feature the game needs (JSPI). Update Chrome or Edge to version 137 or newer, or use another browser.";
    const overlay = document.getElementById("loading-overlay");
    const panel = overlay?.querySelector(".loading-error-panel");
    const status = document.getElementById("status");
    if (status) status.textContent = message;
    if (!overlay || !panel) return;
    document.getElementById("loading-error-title").textContent = "Browser not supported";
    document.getElementById("loading-error-message").textContent = message;
    document.getElementById("loading-error-code").textContent = "";
    const leave = document.getElementById("loading-error-leave");
    leave.textContent = "Leave";
    leave.addEventListener("click", () => location.assign("/"));
    panel.hidden = false;
    overlay.classList.add("loading-failed");
    overlay.setAttribute("aria-busy", "false");
  }
  // Discord (website/src/discord.js): an account has to link its Discord account before it plays.
  function showDiscordNeeded() {
    const overlay = document.getElementById("loading-overlay");
    const panel = overlay?.querySelector(".loading-error-panel");
    const message = "Connect your Discord account in Settings before you play.";
    const status = document.getElementById("status");
    if (status) status.textContent = message;
    if (!overlay || !panel) return;
    document.getElementById("loading-error-title").textContent = "Connect Discord";
    document.getElementById("loading-error-message").textContent = message;
    document.getElementById("loading-error-code").textContent = "";
    const leave = document.getElementById("loading-error-leave");
    leave.textContent = "Go to Settings";
    leave.addEventListener("click", () => location.assign("/#settings/discord"));
    panel.hidden = false;
    overlay.classList.add("loading-failed");
    overlay.setAttribute("aria-busy", "false");
  }
  // The Windows app (client/windows/launcher): it shows the site in a WebView2 and marks every page with
  // window.reggieNative. There the game runs in the app's native player, not in this page.
  const nativeApp = Boolean(window.reggieNative && window.chrome?.webview);
  async function mayPlay() {
    if (!nativeApp && jspiMissing() && new URLSearchParams(location.search).get("nojspicheck") !== "1") { showCannotRun(); return false; }
    const placeId = new URLSearchParams(location.search).get("placeId") || "1818";
    try {
      const response = await Promise.race([fetch(`/api/age/place/${encodeURIComponent(placeId)}`), new Promise((_, no) => setTimeout(no, 5000))]);
      if (!response.ok) return true;
      const answer = await response.json();
      if (Number(answer.memoryPages) > 0) memoryPages = Number(answer.memoryPages);
      if (Number(answer.textureMB) > 0) textureMB = Number(answer.textureMB);
      if (answer.allowed === false && answer.discord === "link") { showDiscordNeeded(); return false; }
      if (answer.allowed === false) { showAdultOnly(Boolean(answer.signedIn), Boolean(answer.local)); return false; }
    } catch {}
    return true;
  }

  // ---- engine -------------------------------------------------------
  mayPlay().then((ok) => {
    if (!ok) return;
    if (nativeApp) {
      // The checks above passed: the app copies this session to its player and starts the game there
      // (the chosen server, the reggie_server cookie, goes along with the session).
      const placeId = Number(new URLSearchParams(location.search).get("placeId") || "1818");
      const status = document.getElementById("status");
      if (status) status.textContent = "Starting the game in Reggie's Client…";
      window.chrome.webview.postMessage({ type: "play", placeId, memoryPages: memoryPages || 0 });
      return;
    }
    const loader = document.createElement("script");
    loader.src = "/webclient/WasmLoader.js";
    loader.onerror = () => {
      const status = document.getElementById("status");
      if (status) status.textContent = "WasmLoader.js missing — run: npm run mirror";
    };
    document.body.appendChild(loader);
  });
})();
