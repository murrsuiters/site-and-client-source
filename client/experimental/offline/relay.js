// A small Cloudflare Worker of its own for the offline file: a browser won't
// let a page send Roblox's cookie, so the page posts "<asset id>\n<cookie or
// nothing>" here and gets the asset. The cookie goes to
// assetdelivery.roblox.com only; nothing is stored or logged.
// env.KEY: the path the page knows (build.mjs: RELAY).
const answer = (status, body, headers = {}) => new Response(body, { status, headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers } });
export default {
  async fetch(request, env) {
    if (!env.KEY || new URL(request.url).pathname !== `/${env.KEY}`) return answer(404, "not found");
    if (request.method !== "POST" || Number(request.headers.get("content-length") ?? 0) > 8192) return answer(400, "bad request");
    const [id, cookie = ""] = (await request.text()).split("\n");
    if (!/^\d{1,18}$/.test(id) || cookie.length > 6000 || /[^\x21-\x7e]|;/.test(cookie)) return answer(400, "bad request");
    const headers = { "User-Agent": "Roblox/WinInet" };
    if (cookie) headers.Cookie = `.ROBLOSECURITY=${cookie}`;
    try {
      const found = await fetch(`https://assetdelivery.roblox.com/v1/asset/?id=${id}`, { headers, redirect: "manual" }), location = found.headers.get("location");
      if (!location) return answer(found.status >= 400 ? found.status : 502, `Roblox: ${found.status}`);
      const to = new URL(location);
      if (to.protocol !== "https:" || !/(^|\.)rbxcdn\.com$/.test(to.hostname)) return answer(502, "an unexpected address");
      const file = await fetch(to); // (the files' own server needs no cookie, and isn't given it)
      return file.ok ? answer(200, file.body, { "Content-Type": "application/octet-stream" }) : answer(502, `Roblox's files: ${file.status}`);
    } catch { return answer(502, "Roblox didn't answer"); }
  }
};
