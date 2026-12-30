// The shop: Reggie Coin packs, paid through SellAuth (sellauth.com). Bought coins are their own balance (coin_purchases), apart from the
// minutes played, so they never reach the leaderboard or the game.
//
//   GET  /api/shop            { enabled, packs: [{ id, minutes, cents }] }   (minutes: the coins a pack gives)
//   POST /api/shop/checkout   { pack }  ->  { url }: SellAuth's payment page for that pack (signed-in accounts)
//   POST /api/shop/webhook    SellAuth's events (Standard Webhooks, signed): invoice.completed credits the coins once, invoice.refunded and
//                             invoice.charged_back take them back
//
// Each checkout makes a one-off ("custom") item on SellAuth with our own price, and writes the order down (coin_orders: invoice, account,
// pack), so the webhook only needs the invoice's id: what was bought and for whom is never read back from the request.
// Keys (admin panel, state "sellauth-shop"; or Worker secrets SELLAUTH_API_KEY, SELLAUTH_SHOP_ID, SELLAUTH_WEBHOOK_SECRET): an API key of a
// shop on a plan with the Checkout API, the shop's id, and the webhook endpoint's signing secret (whsec_...).
import { first, getState, run, setState } from "./db.js";
import { accountFor, idOfName, userById } from "./accounts.js";
import { lookupKey } from "./crypto.js";
import { json, sameText } from "./http.js";

export const PACKS = [
  { id: "m500", minutes: 500, cents: 299 },
  { id: "m2500", minutes: 2500, cents: 1199 },
  { id: "m10000", minutes: 10000, cents: 3999 }
];
const API = "https://api.sellauth.com/v1";
// Buying is switched off for now (the site has no Shop tab; checkout answers "not open"). The webhook stays, so an order already paid still counts.
const SHOP_OPEN = false;

// The admin panel's keys, or the Worker secrets.
export async function shopConfig(env) {
  const stored = (await getState(env, "sellauth-shop", null)).value;
  if (stored?.apiKey) return stored;
  return env.SELLAUTH_API_KEY && env.SELLAUTH_SHOP_ID && env.SELLAUTH_WEBHOOK_SECRET
    ? { apiKey: env.SELLAUTH_API_KEY, shopId: env.SELLAUTH_SHOP_ID, webhookSecret: env.SELLAUTH_WEBHOOK_SECRET, at: 0 } : null;
}

async function sellauth(config, method, path, body) {
  const response = await fetch(`${API}/shops/${encodeURIComponent(config.shopId)}${path}`, {
    method,
    headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json", Accept: "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.message || data.error || `SellAuth answered HTTP ${response.status}`), { status: response.status });
  return data;
}

/** Standard Webhooks: webhook-signature "v1,<base64 HMAC-SHA-256 of '<id>.<timestamp>.<body>'>" (space separated if several), the key
 *  being the base64 after "whsec_". Within 5 minutes of now. */
export async function signatureOk(secret, headers, body, now = Date.now()) {
  const id = headers.get("webhook-id"), timestamp = headers.get("webhook-timestamp"), given = headers.get("webhook-signature");
  if (!secret || !id || !timestamp || !given || !Number.isFinite(Number(timestamp)) || Math.abs(now / 1000 - Number(timestamp)) > 300) return false;
  let raw;
  try { raw = Uint8Array.from(atob(String(secret).replace(/^whsec_/, "")), (ch) => ch.charCodeAt(0)); } catch { return false; }
  const key = await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${timestamp}.${body}`)));
  let expected = "";
  for (const b of mac) expected += String.fromCharCode(b);
  expected = btoa(expected);
  return given.split(" ").some((part) => part.startsWith("v1,") && sameText(part.slice(3), expected));
}

async function webhook(c) {
  const config = await shopConfig(c.env);
  const body = await c.request.text();
  if (body.length > 1024 * 1024) return json(413, { error: "Too large." });
  if (!config || !(await signatureOk(config.webhookSecret, c.request.headers, body))) return json(400, { error: "Bad signature." });
  let event;
  try { event = JSON.parse(body); } catch { return json(400, { error: "Not JSON." }); }
  const invoice = Number(event?.data?.invoice?.id);
  if (!Number.isInteger(invoice) || invoice <= 0) return json(200, { received: true });
  const order = await first(c.env, "SELECT user_id, coins, cents FROM coin_orders WHERE invoice_id = ?", invoice);
  if (!order) return json(200, { received: true }); // (not one of ours)
  const key = `sellauth:${invoice}`;
  if (event.type === "invoice.completed") {
    // (each invoice is credited once: its row in coin_purchases is the key)
    await run(c.env, "INSERT OR IGNORE INTO coin_purchases (session_id, user_id, coins, cents, at) VALUES (?, ?, ?, ?, ?)", key, order.user_id, order.coins, order.cents, Date.now());
  } else if (["invoice.refunded", "invoice.charged_back", "invoice.partially_charged_back"].includes(event.type)) {
    await run(c.env, "UPDATE coin_purchases SET refunded = 1 WHERE session_id = ?", key);
  } else if (["invoice.refund_reversed", "invoice.chargeback_reversed", "invoice.partial_chargeback_reversed"].includes(event.type)) {
    await run(c.env, "UPDATE coin_purchases SET refunded = 0 WHERE session_id = ?", key);
  }
  return json(200, { received: true });
}

export async function handle(c) {
  const { path, method, env } = c;
  if (!path.startsWith("/api/shop")) return null;
  if (path === "/api/shop/webhook" && method === "POST") return webhook(c);
  if (method !== "GET" && c.request.headers.get("Origin") && c.request.headers.get("Origin") !== c.url.origin) return json(403, { error: "wrong origin" });
  const config = SHOP_OPEN ? await shopConfig(env) : null;
  if (path === "/api/shop" && method === "GET") return json(200, { enabled: Boolean(config), packs: PACKS });
  if (path === "/api/shop/checkout" && method === "POST") {
    const me = await accountFor(c);
    if (!me) return json(401, { error: "Sign in first." });
    if (!config) return json(503, { error: "The shop is not open yet." });
    const body = await c.request.json().catch(() => ({}));
    const pack = PACKS.find((p) => p.id === body.pack);
    if (!pack) return json(400, { error: "Unknown pack." });
    try {
      const made = await sellauth(config, "POST", "/checkout", {
        currency: "USD",
        cart: [{ name: `${pack.minutes.toLocaleString("en-US")} Reggie Coins`, price: pack.cents / 100, quantity: 1, redirect_url: `${c.url.origin}/#shop`, redirect_label: "Back to Reggie's Client" }],
        metadata: { user_id: String(me.id), pack: pack.id }
      });
      const invoice = Number(made.invoice_id);
      if (!Number.isInteger(invoice) || !made.url) return json(502, { error: "SellAuth gave no payment page." });
      await run(env, "INSERT OR IGNORE INTO coin_orders (invoice_id, user_id, pack, coins, cents, at) VALUES (?, ?, ?, ?, ?, ?)", invoice, me.id, pack.id, pack.minutes, pack.cents, Date.now());
      return json(200, { url: made.url });
    } catch (error) {
      return json(502, { error: `SellAuth: ${error.message}` });
    }
  }
  return json(404, { error: "Unknown shop call." });
}

// ---- admin panel ---------------------------------------------------------------------------
/** Checks the keys with SellAuth (the key has to reach the shop) and stores them. */
export async function setShop(env, body) {
  const apiKey = String(body.key ?? "").trim();
  const shopId = String(body.shopId ?? "").trim();
  const webhookSecret = String(body.webhookSecret ?? "").trim();
  if (apiKey.length < 20 || /\s/.test(apiKey)) return { status: 400, error: "Paste the SellAuth API key (Account, Developers)." };
  if (!/^\d{1,12}$/.test(shopId)) return { status: 400, error: "Paste the shop's id (a number)." };
  if (!/^whsec_[A-Za-z0-9+/=]{16,}$/.test(webhookSecret)) return { status: 400, error: "Paste the webhook's signing secret (whsec_...)." };
  try { await sellauth({ apiKey, shopId }, "GET", ""); }
  catch (error) { return { status: 422, error: `SellAuth did not accept that: ${error.message}` }; }
  const stored = { apiKey, shopId, webhookSecret, at: Date.now() };
  await setState(env, "sellauth-shop", stored);
  return { shop: { live: true, at: stored.at } };
}
export async function shopSummary(env) {
  const c = await shopConfig(env);
  return c ? { live: true, at: c.at } : null;
}

/**
 * Gives Reggie Coins (a prize, cents 0) to the site accounts linked to the Discord ids in text (any 15-20 digit numbers)
 * and to the site accounts written as @username.
 * gift names the giveaway: each account gets one gift of that name, so running it again gives nothing twice.
 * Returns { given: ["@name"], already: ["@name"], notLinked: ["<discord id>"] }.
 */
export async function giftCoins(env, text, coins, gift) {
  coins = Math.floor(Number(coins));
  if (!(coins > 0 && coins <= 1000000)) throw new Error("Coins must be 1 to 1,000,000.");
  gift = String(gift ?? "").replace(/[^\w .-]/g, "").trim().slice(0, 60) || new Date().toISOString().slice(0, 10);
  const ids = [...new Set([...String(text ?? "").matchAll(/\b\d{15,20}\b/g)].map((m) => m[0]))];
  // Site usernames written as @name.
  const names = [...new Set([...String(text ?? "").matchAll(/(?:^|[\s,])@([A-Za-z0-9_]{2,30})\b/g)].map((m) => m[1].toLowerCase()))];
  if (!ids.length && !names.length) throw new Error("No Discord ids (long numbers) or @usernames found.");
  const out = { given: [], already: [], notLinked: [], gift, coins };
  const rows = [];
  for (const name of names) {
    const id = await idOfName(env, name);
    if (id) rows.push({ user_id: id }); else out.notLinked.push(`@${name}`);
  }
  for (const id of ids) {
    const row = await first(env, "SELECT user_id FROM discord_links WHERE discord_key = ?", await lookupKey(env, "discord", id));
    if (!row) { out.notLinked.push(id); continue; }
    rows.push(row);
  }
  for (const row of rows) {
    const user = await userById(env, row.user_id);
    const name = user ? `@${user.name}` : `#${row.user_id}`;
    const key = `gift:${gift}:${row.user_id}`;
    if (await first(env, "SELECT session_id FROM coin_purchases WHERE session_id = ?", key)) { out.already.push(name); continue; }
    await run(env, "INSERT OR IGNORE INTO coin_purchases (session_id, user_id, coins, cents, at) VALUES (?, ?, ?, 0, ?)", key, row.user_id, coins, Date.now());
    out.given.push(name);
  }
  return out;
}
