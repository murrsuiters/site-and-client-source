/*
 * Reggie's Client top bar: Roblox's new top bar look, in dark mode, drawn
 * over the game. Roblox's own new bar doesn't draw offline and its scripts are
 * signed, so this page draws the round Roblox button and the pill (menu, chat)
 * exactly over the classic bar's buttons and drives the game with keys:
 *   Roblox button  Escape (Roblox's menu)
 *   ☰              Tab (the player list)
 *   Chat           F13, which server/tools/client-scripts/topbar toggles the chat on
 * The game script reports "state chat=0|1 menu=0|1" (client/web/local-urls.js),
 * which sets the chat icon and the close icon. It appears once that script
 * runs, so the loading screen and games without it keep the classic bar.
 * ?topbar=classic leaves it out (Roblox's classic bar); ?topbar=roblox shows
 * Roblox's own new top bar instead (server.mjs leaves Chrome on).
 */
(() => {
  "use strict";

  // A third check that nothing replaced the browser's WebAssembly functions or Function.prototype.toString after the page started
  // (client/web/integrity.js and boot.js have the others): every few minutes, posts to /api/integrity once if one was.
  (() => {
    const W = window.WebAssembly, FP = Function.prototype;
    if (!W) return;
    const was = [W, W.instantiateStreaming, W.instantiate, W.Module, FP.toString];
    const now = () => [window.WebAssembly, W.instantiateStreaming, W.instantiate, W.Module, FP.toString];
    const what = ["WebAssembly", "instantiateStreaming", "instantiate", "Module", "toString"];
    const tick = () => {
      const changed = now().map((v, i) => (v !== was[i] ? `topbar: ${what[i]} changed` : "")).filter(Boolean);
      if (changed.length) {
        try { fetch("/api/integrity", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ at: "topbar", checks: changed }), keepalive: true }).catch(() => {}); } catch {}
        return;
      }
      setTimeout(tick, 120_000 + Math.random() * 180_000);
    };
    setTimeout(tick, 30_000 + Math.random() * 60_000);
  })();
  // ?topbar=classic: Roblox's classic bar; ?topbar=roblox: Roblox's new one.
  if (["classic", "roblox"].includes(new URLSearchParams(location.search).get("topbar"))) return;
  const TEXTURES = "/webclient/content/textures/ui";
  const ICONS = {
    logo: `${TEXTURES}/TopBar/coloredlogo%402x.png`,
    close: `${TEXTURES}/TopBar/close%402x.png`,
    menu: `${TEXTURES}/Menu/Hamburger%402x.png`,
    chatOff: `${TEXTURES}/TopBar/chatOff%402x.png`,
    chatOn: `${TEXTURES}/TopBar/chatOn%402x.png`
  };

  const style = document.createElement("style");
  style.textContent = `
    #reggie-topbar { position: absolute; left: 10px; top: 2px; z-index: 20; display: none; gap: 8px; pointer-events: none;
      font: 14px "Builder Sans", "Segoe UI", system-ui, sans-serif; user-select: none; -webkit-user-select: none; }
    #reggie-topbar.on { display: flex; }
    #reggie-topbar .round, #reggie-topbar .pill { pointer-events: auto; height: 40px; display: flex; align-items: center;
      background: rgba(25, 27, 31, 0.9); box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.12), 0 2px 8px rgba(0, 0, 0, 0.35);
      border-radius: 20px; backdrop-filter: blur(6px); }
    #reggie-topbar .round { width: 40px; justify-content: center; }
    #reggie-topbar button { all: unset; box-sizing: border-box; width: 40px; height: 40px; border-radius: 20px;
      display: grid; place-items: center; cursor: pointer; transition: background-color 0.1s; }
    #reggie-topbar button:hover { background: rgba(255, 255, 255, 0.1); }
    #reggie-topbar button:active { background: rgba(255, 255, 255, 0.2); }
    #reggie-topbar button.active { background: rgba(255, 255, 255, 0.14); }
    #reggie-topbar img { display: block; pointer-events: none; }
    #reggie-topbar .logo { width: 24px; height: 24px; }
    #reggie-topbar .close { width: 16px; height: 16px; }
    #reggie-topbar .menu { width: 20px; height: 16px; }
    #reggie-topbar .chat { width: 24px; height: 24px; }
    /* A touch screen: the engine takes no key presses there (isKeyboardDevice = 0), so these buttons' keys (Escape, Tab, F13) did
       nothing. The bar is only drawn there; a tap goes through to the engine's own top bar underneath, which works with touch. */
    @media (pointer: coarse) { #reggie-topbar .round, #reggie-topbar .pill { pointer-events: none; } }
  `;
  document.head.appendChild(style);

  const bar = document.createElement("div");
  bar.id = "reggie-topbar";
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", "Roblox menu and chat");
  bar.innerHTML = `
    <div class="round"><button type="button" tabindex="-1" data-act="roblox" aria-label="Roblox menu"><img class="logo" alt=""></button></div>
    <div class="pill">
      <button type="button" tabindex="-1" data-act="menu" aria-label="Player list"><img class="menu" alt=""></button>
      <button type="button" tabindex="-1" data-act="chat" aria-label="Chat"><img class="chat" alt=""></button>
    </div>`;
  const [logo, menuIcon, chatIcon] = bar.querySelectorAll("img");
  logo.src = ICONS.logo;
  menuIcon.src = ICONS.menu;
  chatIcon.src = ICONS.chatOff;
  const chatButton = bar.querySelector('[data-act="chat"]');

  const canvas = () => document.getElementById("canvas");
  function press(code, key, keyCode) {
    const target = canvas() || document.body;
    for (const type of ["keydown", "keyup"]) {
      const event = new KeyboardEvent(type, { key, code, bubbles: true, cancelable: true });
      Object.defineProperty(event, "keyCode", { get: () => keyCode });
      Object.defineProperty(event, "which", { get: () => keyCode });
      target.dispatchEvent(event);
    }
  }
  const ACTIONS = {
    roblox: () => press("Escape", "Escape", 27),
    menu: () => press("Tab", "Tab", 9),
    chat: () => press("F13", "F13", 124)
  };
  for (const button of bar.querySelectorAll("button")) {
    // Keep keyboard focus on the game: a focused button would take WASD.
    button.addEventListener("mousedown", (event) => event.preventDefault());
    button.addEventListener("pointerdown", (event) => event.stopPropagation());
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      ACTIONS[button.dataset.act]();
      canvas()?.focus({ preventScroll: true });
    });
  }

  // Shown once the game script reports in and the loading screen is going
  // away: on a slow join the script runs while the loading screen is still up.
  let reported = false;
  const loadingDone = () => {
    const overlay = document.getElementById("loading-overlay");
    return !overlay || overlay.hidden || overlay.classList.contains("loading-exiting") || getComputedStyle(overlay).display === "none";
  };
  const update = () => bar.classList.toggle("on", reported && loadingDone());
  const overlay = document.getElementById("loading-overlay");
  if (overlay) new MutationObserver(update).observe(overlay, { attributes: true, attributeFilter: ["hidden", "class", "style"] });

  addEventListener("reggie-ui", (event) => {
    const match = /^state chat=(\d) menu=(\d)/.exec(event.detail);
    if (!match) return;
    const chat = match[1] === "1", menu = match[2] === "1";
    reported = true;
    update();
    chatIcon.src = chat ? ICONS.chatOn : ICONS.chatOff;
    chatButton.classList.toggle("active", chat);
    logo.src = menu ? ICONS.close : ICONS.logo;
    logo.className = menu ? "close" : "logo";
  });

  const mount = () => (document.getElementById("stage") || document.body).appendChild(bar);
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", mount);
  else mount();
})();
