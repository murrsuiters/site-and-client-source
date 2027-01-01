// Response helpers shared by the public site's Worker modules. Every answer
// carries the isolation headers the engine needs (SharedArrayBuffer), as
// server.mjs's baseHeaders() does.
export const ISOLATION = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
  // The answer is what it says it is, and no other site frames this one.
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin"
};

export function json(status, value, headers = {}) {
  return new Response(JSON.stringify(value, null, 2), {
    status, headers: { ...ISOLATION, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-cache", ...headers }
  });
}
export function text(status, body, headers = {}) {
  return new Response(body, { status, headers: { ...ISOLATION, "Cache-Control": "no-cache", ...headers } });
}
export function bytes(body, type = "application/octet-stream", headers = {}) {
  return new Response(body, { status: 200, headers: { ...ISOLATION, "Content-Type": type, ...headers } });
}
/** A response with the isolation headers added (static assets fetched through ASSETS). */
export function isolated(response, extra = {}) {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries({ ...ISOLATION, ...extra })) headers.set(k, v);
  return new Response(response.body, { status: response.status, headers });
}

export function cookieOf(request, name) {
  for (const part of String(request.headers.get("Cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}

/** The request body as text, at most `limit` bytes. */
export async function bodyText(request, limit) {
  if (Number(request.headers.get("Content-Length")) > limit) throw Object.assign(new Error("too large"), { status: 413 });
  const raw = await request.text().catch(() => "");
  if (raw.length > limit) throw Object.assign(new Error("too large"), { status: 413 });
  return raw;
}

/** The request body as JSON ({} when empty or not JSON), at most `limit` bytes. */
export async function bodyJson(request, limit = 64 * 1024) {
  // Refused by its declared size before any of it is read.
  if (Number(request.headers.get("Content-Length")) > limit) throw Object.assign(new Error("too large"), { status: 413 });
  const raw = await request.text().catch(() => "");
  if (raw.length > limit) throw Object.assign(new Error("too large"), { status: 413 });
  try { return JSON.parse(raw || "{}"); } catch { return {}; }
}

export async function sha256hex(value) {
  const data = typeof value === "string" ? new TextEncoder().encode(value) : value;
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export function sameText(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
export function randomToken(bytes = 24) {
  const raw = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...raw)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
