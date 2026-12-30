// "Install app": Reggie's Client as a web app, so it opens fullscreen with no browser bars (manifest.json: display fullscreen).
// Android / desktop Chrome: the browser's own install prompt. iPhone and iPad Safari have none: the button shows the Share menu steps.
// Only a touch screen, only when the site isn't already running as an app; "Not now" is remembered.
(() => {
  const standalone = matchMedia("(display-mode: fullscreen), (display-mode: standalone)").matches || navigator.standalone === true;
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
  if (standalone) return;
  const touch = matchMedia("(any-pointer: coarse)").matches || navigator.maxTouchPoints > 1;
  if (!touch) return;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  try { if (localStorage.getItem("rc-install-dismissed") === "1") return; } catch {}

  let deferred = null;
  window.addEventListener("beforeinstallprompt", (event) => { event.preventDefault(); deferred = event; show(); });
  window.addEventListener("appinstalled", () => bar?.remove());

  let bar = null;
  function show() {
    if (bar) return;
    bar = document.createElement("div");
    bar.style.cssText = "position:fixed;left:12px;right:12px;bottom:calc(12px + env(safe-area-inset-bottom));z-index:99999;display:flex;gap:10px;align-items:center;" +
      "padding:10px 12px;border-radius:14px;background:#1d1220f2;color:#fff;font:600 14px system-ui,sans-serif;box-shadow:0 6px 24px #0008";
    const label = document.createElement("span");
    label.style.flex = "1";
    label.textContent = "Install Reggie's Client for fullscreen";
    const install = document.createElement("button");
    install.textContent = "Install";
    install.style.cssText = "border:0;border-radius:999px;padding:8px 16px;background:#e85d9c;color:#fff;font:700 14px system-ui,sans-serif";
    const close = document.createElement("button");
    close.textContent = "Not now";
    close.style.cssText = "border:0;background:none;color:#ffffffb0;font:600 13px system-ui,sans-serif;padding:8px 4px";
    bar.append(label, install, close);
    document.body.append(bar);
    close.onclick = () => { bar.remove(); try { localStorage.setItem("rc-install-dismissed", "1"); } catch {} };
    install.onclick = async () => {
      if (deferred) { deferred.prompt(); await deferred.userChoice.catch(() => {}); deferred = null; bar.remove(); return; }
      label.innerHTML = "Tap <b>Share</b> (the square with an arrow), then <b>Add to Home Screen</b>, then open it from your home screen.";
      install.remove();
    };
  }
  // iOS never fires beforeinstallprompt: show the bar once the page is up.
  if (ios) addEventListener("load", () => setTimeout(show, 1500));
})();
