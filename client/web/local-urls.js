/* local URL rewrite */
(() => {
  if (self.__localUrlRewrite) return;
  self.__localUrlRewrite = true;

  const syntheticUrl = /^https?:\/\/(?:[a-z0-9-]+\.)*localclient\.test(?=[:/?#]|$)/i;
  const secureLoopback = /^https:\/\/(localhost|127\.0\.0\.1)(?=[:/?#]|$)/;

  function localUrl(value) {
    if (typeof value !== "string") return value;
    // Always use the build-matched settings snapshot so runs are reproducible.
    // Opt out with ?liveSettings=1 to compare against the live CDN.
    // The client asks for its platform's file (WindowsWebClientApp,
    // MacWebClientApp, AndroidWebClientApp, iOSWebClientApp; WebClientApp on
    // Linux), sometimes with /bucket/<channel>: all get the same snapshot.
    if (/^https:\/\/clientsettingscdn\.roblox\.com\/v2\/settings\/application\/(?:Windows|Mac|iOS|Android)?WebClientApp(?:\/bucket\/[^?#]*)?$/.test(value) &&
        new URL(self.location.href).searchParams.get("liveSettings") !== "1") {
      const topbar = new URL(self.location.href).searchParams.get("topbar");
      return self.location.origin + "/api/settings/WebClientApp" + (topbar === "roblox" ? "?topbar=roblox" : "");
    }
    if (syntheticUrl.test(value)) {
      const url = new URL(value);
      if (url.hostname === "localclient.test" || url.hostname.endsWith(".localclient.test")) {
        return atEncoded(self.location.origin + url.pathname + url.search + url.hash);
      }
    }
    // Thumbnail images (thumbnails.roblox.com answers point here, as Roblox's
    // do): served by this server under /tr/.
    if (/^https:\/\/tr\.rbxcdn\.com\//.test(value)) return self.location.origin + "/tr/" + value.slice("https://tr.rbxcdn.com/".length);
    return atEncoded(value.replace(secureLoopback, "http://$1"));
  }

  // "@" in this site's file paths (textures like chatOff@2x.png): Cloudflare's
  // static files answer it with a redirect to "%40", so ask for that at once.
  function atEncoded(value) {
    if (typeof value !== "string" || !value.includes("@")) return value;
    let url;
    try { url = new URL(value, self.location.href); } catch { return value; }
    if (url.origin !== self.location.origin || !url.pathname.includes("@")) return value;
    return url.origin + url.pathname.replaceAll("@", "%40") + url.search + url.hash;
  }

  // Telemetry the client sends while it runs (events, counters, timings,
  // traces): about nine requests a minute per player that nobody reads here.
  // They are answered in the page, with what the server would say (an empty
  // 200; 202 for /pe), so they never reach the site, where every request
  // counts. ?telemetry=1 lets them through.
  const TELEMETRY = [/^\/pe$/, /^\/(client|timespent)\/pbe$/, /^\/experience-signals-ingest\//, /^\/v1\.\d\/(Counters|SequenceStatistics)\//, /^\/v1\/traces$/];
  const keepTelemetry = new URL(self.location.href).searchParams.get("telemetry") === "1";
  function telemetryStatus(url) {
    if (keepTelemetry) return 0;
    let path;
    try { const parsed = new URL(url, self.location.href); if (parsed.origin !== self.location.origin) return 0; path = parsed.pathname.replace(/^\/{2,}/, "/"); } catch { return 0; }
    return TELEMETRY.some((pattern) => pattern.test(path)) ? (path === "/pe" ? 202 : 200) : 0;
  }
  self.__telemetryAnswered = 0;

  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...args) {
    const target = localUrl(String(url));
    this.__telemetry = telemetryStatus(target);
    this.__telemetryUrl = target;
    return open.call(this, method, target, ...args);
  };
  const send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (body) {
    if (!this.__telemetry) return send.call(this, body);
    // Finished at once, as an empty answer: nothing goes out.
    self.__telemetryAnswered += 1;
    const status = this.__telemetry, type = this.responseType;
    const empty = type === "arraybuffer" ? new ArrayBuffer(0) : type === "blob" ? new Blob([]) : type === "json" ? null : "";
    const values = { readyState: 4, status, statusText: status === 202 ? "Accepted" : "OK", response: empty, responseURL: this.__telemetryUrl };
    if (type === "" || type === "text") values.responseText = "";
    for (const [name, value] of Object.entries(values)) Object.defineProperty(this, name, { configurable: true, get: () => value });
    this.getAllResponseHeaders = () => "content-length: 0\r\n";
    this.getResponseHeader = (name) => (String(name).toLowerCase() === "content-length" ? "0" : null);
    const finish = () => {
      for (const name of ["readystatechange", "load", "loadend"]) {
        try { this.dispatchEvent(name === "readystatechange" ? new Event(name) : new ProgressEvent(name, { lengthComputable: true, loaded: 0, total: 0 })); } catch {}
      }
    };
    if (typeof queueMicrotask === "function") queueMicrotask(finish); else setTimeout(finish, 0);
  };

  const fetch = self.fetch;
  self.fetch = function (input, init) {
    if (input instanceof Request) {
      const url = localUrl(input.url);
      if (url !== input.url) input = new Request(url, input);
    } else {
      input = localUrl(String(input));
    }
    const status = telemetryStatus(input instanceof Request ? input.url : input);
    if (status) { self.__telemetryAnswered += 1; return Promise.resolve(new Response("", { status, statusText: status === 202 ? "Accepted" : "OK" })); }
    return fetch.call(this, input, init);
  };

  // Reggie's Client top bar (server/tools/client-scripts/topbar, #reggie-topbar in
  // index.html): the game script prints "[reggie-ui] state chat=1 menu=0"
  // lines; the page shows them on its top bar. The engine logs from worker
  // threads, so workers pass the lines to the page over a BroadcastChannel.
  const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("reggie-ui") : null;
  const isPage = typeof document !== "undefined";
  function uiMessage(text) {
    if (isPage) self.dispatchEvent(new CustomEvent("reggie-ui", { detail: text }));
    else channel?.postMessage(text);
  }
  if (isPage && channel) channel.onmessage = (event) => uiMessage(String(event.data));
  for (const level of ["log", "info", "warn"]) {
    const original = console[level];
    if (typeof original !== "function") continue;
    console[level] = function (...args) {
      try {
        const text = typeof args[0] === "string" ? args[0] : "";
        const at = text.indexOf("[reggie-ui] ");
        if (at >= 0) uiMessage(text.slice(at + 12).trim());
      } catch {}
      return original.apply(this, args);
    };
  }
})();
