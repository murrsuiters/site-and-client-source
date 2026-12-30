// Reggie's Client's service worker: it only lets the browser offer "Install app". It caches nothing and answers no request itself
// (a page of the game must always come from the site: the engine, the places and the assets change).
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});
