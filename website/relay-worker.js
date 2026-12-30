// Temporary relay used while deploying the public site (website/README.md):
// it lets the machine that builds the site hand files (the assets manifest,
// the built worker.js, upload tokens) to the Cloudflare API session through
// KV, instead of pasting them into API calls. Deployed for one deploy and
// deleted afterwards. PUT/GET /<name> with X-Reggie-Key; values expire in 2 h.
//
// Bindings: KV (the site's KV namespace) and SITE (a service binding to the
// site's Worker). Only the host key opens it: the relay asks the site, which
// holds the key's hash, so no token of its own exists.
export default {
  async fetch(request, env) {
    const name = new URL(request.url).pathname.slice(1);
    const key = request.headers.get("X-Reggie-Key") ?? "";
    if (key.length < 20 || !/^[\w.-]{1,64}$/.test(name)) return new Response("not found", { status: 404 });
    // The site answers 403 to anything under /__host/ without the right key.
    const check = await env.SITE.fetch("https://site/__host/key-check", { headers: { "X-Reggie-Key": key } });
    if (check.status === 403 || check.status >= 500) return new Response("not found", { status: 404 });
    if (request.method === "PUT") {
      await env.KV.put(`relay:${name}`, await request.text(), { expirationTtl: 7200 });
      return new Response("ok");
    }
    if (request.method === "GET") {
      const value = await env.KV.get(`relay:${name}`);
      return value === null ? new Response("none", { status: 404 }) : new Response(value);
    }
    return new Response("use PUT or GET", { status: 405 });
  }
};
