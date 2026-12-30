// Age verification for 18+ games, with Stripe Identity: a photo ID (driving
// licence, ID card or passport) checked against a live selfie.
//
// An account counts as a verified adult once Stripe has verified the ID and
// the selfie and the date of birth on the ID is at least 18 years ago. The
// site keeps only that result (when, and Stripe's session id) in the
// encrypted account record: never the birth date, the ID or the photos,
// which stay with Stripe. Accounts start unverified; the admin can take the
// mark away (admin.js), not give it.
//
// Games marked 18+ in the admin panel (state "adult-places", admin.js):
//   - only verified adults see them in the Games list (portal.js gamesList),
//   - the join refuses everyone else (host.js join), and the host's PC
//     checks again: it lets players into those games only when the site
//     vouches for the account (server.mjs), never from the local network.
//
//   GET  /api/age                  the signed-in account's state
//   POST /api/age/start            { url }: Stripe's page for the check (one at a time)
//   POST /api/age/check            asks Stripe how the last check went (the webhook does too)
//   GET  /api/age/place/<placeId>  { adult, allowed, signedIn, memoryPages, textureMB } for the play page
//   POST /api/age/webhook          Stripe's events, signed with the webhook's secret
//
// Stripe's keys are set in the admin panel (state "stripe-identity",
// encrypted) or as the Worker secrets STRIPE_KEY and STRIPE_WEBHOOK_SECRET.
// The key has to be a restricted key: Stripe gives the birth date only to
// restricted keys allowed to read verification results, and only for 48
// hours after the check. STRIPE_API_BASE (tests only) points at a fake Stripe.
import { getState, setState } from "./db.js";
import { accountFor, updateUser, userById } from "./accounts.js";
import { bodyJson, json, sameText } from "./http.js";
import { memoryPagesFor, textureBudgetFor } from "../../server/gameserver/client-memory.mjs";

export const ADULT_AGE = 16;
const TRIES_PER_DAY = 5;
const UNDER_AGE_WAIT_DAYS = 30;
const SIGNATURE_TOLERANCE_S = 300;

/** True for an account that passed the check (and still holds the mark). */
export const isAdult = (user) => Boolean(user?.adult?.at);
/**
 * Free use (GOATED(ECH), profiles.js): who may have the setting. Until the ID check above is in use for everyone, a profile age
 * of 18 or over is enough (the same rule as joining an 18+ game, host.js); set FREE_USE_NEEDS_ID_CHECK to true to ask for the
 * ID check as well.
 */
export const FREE_USE_NEEDS_ID_CHECK = false;
export const canFreeUse = (user) => Boolean(user);
/** Ids of the games for verified adults only. */
export const adultPlaces = async (env) => (await getState(env, "adult-places", [])).value.map(Number);

// ---- Stripe -----------------------------------------------------------------------------
export async function stripeConfig(env) {
  const stored = (await getState(env, "stripe-identity", null)).value;
  const key = stored?.key || env.STRIPE_KEY || null;
  return { key, webhookSecret: stored?.webhookSecret || env.STRIPE_WEBHOOK_SECRET || null, live: /^[rs]k_live_/.test(key ?? ""), at: stored?.at ?? null,
    source: stored?.key ? "panel" : env.STRIPE_KEY ? "secret" : null };
}
/** Nested values as Stripe's form encoding: a[b][c]=v, a[]=v. */
function form(value, prefix = "", out = new URLSearchParams()) {
  if (Array.isArray(value)) for (const v of value) form(v, `${prefix}[]`, out);
  else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) form(v, prefix ? `${prefix}[${k}]` : k, out);
  else if (value !== undefined && value !== null) out.append(prefix, String(value));
  return out;
}
export async function stripe(env, key, method, path, params = null) {
  const base = (env.STRIPE_API_BASE || "https://api.stripe.com").replace(/\/+$/, "");
  const query = method === "GET" && params ? `?${form(params)}` : "";
  const response = await fetch(`${base}${path}${query}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: method === "GET" ? undefined : form(params ?? {})
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error?.message || `Stripe answered HTTP ${response.status}`), { stripeStatus: response.status, code: data.error?.code });
  return data;
}

/** Stripe-Signature: "t=<unix>,v1=<hex>[,v1=...]", HMAC-SHA-256 of "<t>.<body>" with the endpoint's secret. */
export async function signatureOk(secret, header, body, now = Date.now()) {
  if (!secret || !header) return false;
  const parts = String(header).split(",").map((p) => p.split("="));
  const t = Number(parts.find(([k]) => k === "t")?.[1]);
  const given = parts.filter(([k]) => k === "v1").map(([, v]) => v);
  if (!Number.isFinite(t) || !given.length || Math.abs(now / 1000 - t) > SIGNATURE_TOLERANCE_S) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${body}`)));
  const expected = [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
  return given.some((v) => sameText(v, expected));
}

/**
 * Whole years since a birth date ({ year, month, day }). Counted on the
 * calendar day of the last place on Earth to reach it (UTC-12), so nobody
 * counts as 18 before their 18th birthday anywhere.
 */
export function yearsSince(dob, now = Date.now()) {
  if (!dob || !Number(dob.year) || !Number(dob.month) || !Number(dob.day)) return null;
  const today = new Date(now - 12 * 3600e3);
  let years = today.getUTCFullYear() - Number(dob.year);
  const m = today.getUTCMonth() + 1, d = today.getUTCDate();
  if (m < Number(dob.month) || (m === Number(dob.month) && d < Number(dob.day))) years--;
  return years;
}

// ---- an account's check -----------------------------------------------------------------
/** What the Settings card shows. */
export async function ageState(env, user) {
  const config = await stripeConfig(env);
  const check = user.ageCheck ?? {};
  return {
    verified: isAdult(user), at: user.adult?.at ?? null,
    available: Boolean(config.key), test: Boolean(config.key) && !config.live,
    pending: check.pending ? { status: check.pending.status, error: check.pending.error ?? null, at: check.pending.at } : null,
    blockedUntil: check.blockedUntil && check.blockedUntil > Date.now() ? check.blockedUntil : null,
    result: check.result ?? null
  };
}

/**
 * Brings an account up to date with one of its Stripe sessions. A verified
 * session is read again with the birth date (Stripe sends it to no one
 * else), and only the outcome is kept.
 */
async function settle(env, user, session, config) {
  const check = { ...(user.ageCheck ?? {}) };
  if (!check.pending || check.pending.id !== session.id) return user; // not this account's current check
  if (session.status === "verified") {
    const full = await stripe(env, config.key, "GET", `/v1/identity/verification_sessions/${encodeURIComponent(session.id)}`, { expand: ["verified_outputs.dob"] });
    if (full.status !== "verified") return settle(env, user, full, config);
    const years = yearsSince(full.verified_outputs?.dob);
    check.pending = null;
    if (years === null) {
      check.result = "no-dob";
      return updateUser(env, user.id, { ageCheck: check });
    }
    if (years < ADULT_AGE) {
      check.result = "under-age";
      check.blockedUntil = Date.now() + UNDER_AGE_WAIT_DAYS * 864e5;
      return updateUser(env, user.id, { ageCheck: check, adult: null });
    }
    check.result = "verified";
    return updateUser(env, user.id, { ageCheck: check, adult: { at: Date.now(), session: session.id } });
  }
  if (session.status === "canceled") check.pending = null;
  // Stripe itself found the person too young for its check.
  else if (session.last_error?.code === "under_supported_age") {
    check.pending = null;
    check.result = "under-age";
    check.blockedUntil = Date.now() + UNDER_AGE_WAIT_DAYS * 864e5;
    return updateUser(env, user.id, { ageCheck: check, adult: null });
  } else check.pending = { ...check.pending, status: session.status, error: session.last_error?.code ?? session.last_error?.reason ?? null };
  return updateUser(env, user.id, { ageCheck: check });
}

async function start(c, user) {
  const { env } = c;
  const config = await stripeConfig(env);
  if (!config.key) return json(503, { error: "Age checks aren't set up on this site yet." });
  // A check that finished while nobody was told (no webhook yet) counts first.
  if (user.ageCheck?.pending?.id) user = await refresh(env, user);
  if (isAdult(user)) return json(400, { error: "This account is already verified." });
  const check = { ...(user.ageCheck ?? {}) };
  if (check.blockedUntil && check.blockedUntil > Date.now()) return json(403, { error: `The last check showed an age under ${ADULT_AGE}. 18+ games stay closed for this account.` });
  if (check.pending?.status === "processing") return json(409, { error: "Stripe is still checking your last attempt. This page updates when it's done." });
  const tries = (check.tries ?? []).filter((at) => at > Date.now() - 864e5);
  if (tries.length >= TRIES_PER_DAY) return json(429, { error: `${TRIES_PER_DAY} attempts a day at most. Try again tomorrow.` });
  // An unfinished check is replaced (Stripe's link works once).
  if (check.pending?.id) await stripe(env, config.key, "POST", `/v1/identity/verification_sessions/${encodeURIComponent(check.pending.id)}/cancel`).catch(() => {});
  const session = await stripe(env, config.key, "POST", "/v1/identity/verification_sessions", {
    type: "document",
    options: { document: { require_matching_selfie: "true", require_live_capture: "true", allowed_types: ["driving_license", "id_card", "passport"] } },
    metadata: { user_id: String(user.id) },
    return_url: `${c.url.origin}/#settings/age`
  });
  if (!session?.id || !session.url) return json(502, { error: "Stripe did not give a verification link." });
  check.pending = { id: session.id, at: Date.now(), status: session.status ?? "requires_input" };
  check.tries = [...tries, Date.now()];
  check.result = null;
  await updateUser(env, user.id, { ageCheck: check });
  return json(200, { url: session.url });
}

async function refresh(env, user) {
  const config = await stripeConfig(env);
  const pending = user.ageCheck?.pending;
  if (!config.key || !pending?.id) return user;
  const session = await stripe(env, config.key, "GET", `/v1/identity/verification_sessions/${encodeURIComponent(pending.id)}`);
  return (await settle(env, user, session, config)) ?? user;
}

async function webhook(c) {
  const { env } = c;
  const config = await stripeConfig(env);
  const body = await c.request.text();
  if (body.length > 256 * 1024) return json(413, { error: "Too large." });
  if (!(await signatureOk(config.webhookSecret, c.request.headers.get("Stripe-Signature"), body))) return json(400, { error: "Bad signature." });
  let event;
  try { event = JSON.parse(body); } catch { return json(400, { error: "Not JSON." }); }
  const session = event?.data?.object;
  if (!String(event?.type ?? "").startsWith("identity.verification_session.") || session?.object !== "identity.verification_session") return json(200, { received: true });
  const user = await userById(env, Number(session.metadata?.user_id ?? session.client_reference_id));
  if (user && config.key) await settle(env, user, session, config);
  return json(200, { received: true });
}

// ---- routes ------------------------------------------------------------------------------
export async function handle(c) {
  const { path, method, env } = c;
  if (!path.startsWith("/api/age")) return null;
  if (path === "/api/age/webhook" && method === "POST") return webhook(c);
  if (method !== "GET" && c.request.headers.get("Origin") && c.request.headers.get("Origin") !== c.url.origin) return json(403, { error: "wrong origin" });
  const me = await accountFor(c);
  let m;
  if ((m = /^\/api\/age\/place\/(\d+)$/.exec(path)) && method === "GET") {
    const adult = (await adultPlaces(env)).includes(Number(m[1]));
    const memoryPages = memoryPagesFor(m[1], (await getState(env, "place-memory-mb", {})).value ?? {});
    // (no guests: allowed needs an account, for every game)
    const { linkNeeded } = await import("./discord.js");
    const discord = await linkNeeded(env, me);
    return json(200, { adult, allowed: Boolean(me) && (!adult || isAdult(me)) && !discord, signedIn: Boolean(me), memoryPages, textureMB: textureBudgetFor(m[1]), ...(discord ? { discord: "link" } : {}) });
  }
  if (!me) return json(401, { error: "Sign in first." });
  try {
    if (path === "/api/age" && method === "GET") return json(200, await ageState(env, me));
    if (path === "/api/age/start" && method === "POST") return await start(c, me);
    if (path === "/api/age/check" && method === "POST") return json(200, await ageState(env, await refresh(env, me)));
  } catch (error) {
    if (error.stripeStatus) return json(502, { error: `Stripe: ${error.message}` });
    throw error;
  }
  return json(404, { error: "Unknown age-check call." });
}

// ---- admin panel ---------------------------------------------------------------------------
/** Checks a key with Stripe (it has to be able to create verification sessions) and stores it. */
export async function setStripe(env, body) {
  const key = String(body.key ?? "").trim();
  const webhookSecret = String(body.webhookSecret ?? "").trim();
  if (!/^rk_(live|test)_[A-Za-z0-9]{20,}$/.test(key)) {
    return { status: 400, error: /^sk_/.test(key)
      ? "Use a restricted key (rk_...), not the secret key: Stripe gives birth dates only to restricted keys allowed to read verification results."
      : "Paste a restricted key (rk_live_... or rk_test_...)." };
  }
  if (!/^whsec_[A-Za-z0-9+/=]{20,}$/.test(webhookSecret)) return { status: 400, error: "Paste the webhook's signing secret (whsec_...)." };
  try { await stripe(env, key, "GET", "/v1/identity/verification_sessions", { limit: 1 }); }
  catch (error) { return { status: 422, error: `Stripe did not accept that key: ${error.message}` }; }
  const stored = { key, webhookSecret, at: Date.now() };
  await setState(env, "stripe-identity", stored);
  return { stripe: { live: key.startsWith("rk_live_"), at: stored.at, source: "panel" } };
}
export async function stripeSummary(env) {
  const config = await stripeConfig(env);
  return config.key ? { live: config.live, at: config.at, source: config.source, webhook: Boolean(config.webhookSecret) } : null;
}
