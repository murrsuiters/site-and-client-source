// Reggie's Client portal, the part every visitor gets: the sign-in form and
// the coming soon cover. Talks to the public site's Worker (website/src)
// or, on the host's PC, to server/gameserver/portal.mjs.
//
// Everything else (the pages, the avatar editor, the catalog, the admin
// panel) is a separate script and markup that the server sends only to a
// signed-in account that is let in (website/app/app.client.js, served as
// /api/portal/app.js), and the admin panel only to the admin. A visitor who
// is signed out, or kept out by the coming soon screen, gets none of it.

const $ = (id) => document.getElementById(id);
const state = { registering: false, soon: false, soonCover: false, config: { turnstile: null } };

async function api(path, body, method) {
  const response = await fetch(path, body === undefined ? {} : { method: method ?? "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  for (const child of children) if (child != null) node.append(child);
  return node;
};

// ---- sign in, with Cloudflare Turnstile when the site has it (5.19) ------------------
let captcha = { id: null, token: null };
function showCaptcha() {
  if (!state.config.turnstile) return;
  const draw = () => {
    if (captcha.id !== null) { window.turnstile.reset(captcha.id); captcha.token = null; return; }
    captcha.id = window.turnstile.render("#auth-captcha", { sitekey: state.config.turnstile, theme: "auto",
      callback: (token) => { captcha.token = token; }, "expired-callback": () => { captcha.token = null; } });
  };
  if (window.turnstile) return draw();
  if (showCaptcha.loading) return;
  showCaptcha.loading = true;
  const script = el("script", { src: "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit" });
  script.onload = draw;
  script.onerror = () => { showCaptcha.loading = false; $("auth-error").textContent = "The sign-in check could not load. Check your connection or ad blocker."; };
  document.head.append(script);
}
function showAuth() {
  $("auth").hidden = false;
  showReset(false);
  $("auth-back").hidden = !state.soonCover;
  // While the coming soon cover is up there is no sign-up: only accounts that exist (early testers) sign in.
  $("auth-switch").parentElement.hidden = state.soon;
  // Back from Discord (#signup?discord=linked | taken | banned | ...): the sign-up form, with what was typed and what Discord said.
  const back = /^#signup(?:\?discord=([\w-]+))?/.exec(location.hash);
  if (back && !state.soon) state.registering = true;
  setAuthMode(state.soon ? false : state.registering);
  if (back && !state.soon) {
    try { const name = sessionStorage.getItem("reggie.signup"); if (name) $("auth-form").username.value = name; } catch {}
    history.replaceState(null, "", location.pathname + location.search);
    refreshDiscordSignup(DISCORD_MESSAGES[back[1]] ?? "");
  }
  // Back from signing in with Discord without being signed in (#login?discord=not-linked | banned | ...).
  const login = /^#login\?discord=([\w-]+)/.exec(location.hash);
  if (login) {
    history.replaceState(null, "", location.pathname + location.search);
    $("auth-error").textContent = LOGIN_MESSAGES[login[1]] ?? "";
  }
  showCaptcha();
}
const LOGIN_MESSAGES = { "not-linked": "No account has that Discord account connected. Sign in with your username and password, then connect Discord in Settings.",
  banned: "That account can't sign in.", cancelled: "Discord was cancelled.", failed: "Signing in with Discord didn't work this time. Try again.",
  "not-set-up": "Signing in with Discord is not set up on this site." };
// Signing up needs a Discord account connected (website/src/discord.js): the button goes to Discord and comes back to #signup?discord=...
// with a one-time cookie; the sign-up then goes through. What was typed is kept in the tab while away at Discord.
const DISCORD_MESSAGES = { linked: "", taken: "That Discord account is already used by another account.", banned: "That Discord account can't be used on this site.",
  cancelled: "Discord was cancelled: connect it to sign up.", failed: "Discord didn't work this time. Try again.", "not-set-up": "Signing up is not open yet." };
async function refreshDiscordSignup(message = "") {
  const row = $("auth-discord");
  const show = state.registering && state.config.discordSignup;
  row.hidden = !show;
  if (!show) { state.discordLinked = null; return; }
  const status = await api("/api/discord/signup-status").catch(() => null);
  state.discordLinked = status?.linked ?? null;
  const button = $("auth-discord-btn");
  button.classList.toggle("linked", Boolean(state.discordLinked));
  button.textContent = state.discordLinked ? "Discord connected: change" : "Connect Discord";
  $("auth-discord-status").textContent = state.discordLinked ? `Connected as ${state.discordLinked.username}.` : message || "Connect your Discord account to sign up.";
  if (message && state.discordLinked) $("auth-error").textContent = message;
}
$("auth-discord-btn").addEventListener("click", () => {
  try { sessionStorage.setItem("reggie.signup", $("auth-form").username.value); } catch {}
  location.assign("/api/discord/signup");
});
function setAuthMode(registering) {
  state.registering = registering;
  $("auth-title").textContent = registering ? "Create an account" : "Sign in";
  $("auth-submit").textContent = registering ? "Sign up" : "Sign in";
  $("auth-switch").textContent = registering ? "I have an account" : "Create an account";
  $("auth-form").password.autocomplete = registering ? "new-password" : "current-password";
  $("auth-error").textContent = "";
  // Signing in (not up): with Discord, and the way back from a forgotten password, when Discord is set up.
  $("auth-discord-login").hidden = registering || !state.config.discordLogin;
  $("auth-forgot").hidden = registering || !state.config.passwordReset;
  refreshDiscordSignup();
}
$("auth-discord-login-btn").addEventListener("click", () => location.assign("/api/discord/login"));

// ---- a forgotten password: a code from Reggie's Discord bot (website/src/discord.js) ----------------------------------
let resetCaptcha = { id: null, token: null };
function drawResetCaptcha() {
  if (!state.config.turnstile || !window.turnstile) return;
  if (resetCaptcha.id !== null) { window.turnstile.reset(resetCaptcha.id); resetCaptcha.token = null; return; }
  resetCaptcha.id = window.turnstile.render("#reset-captcha", { sitekey: state.config.turnstile, theme: "auto",
    callback: (token) => { resetCaptcha.token = token; }, "expired-callback": () => { resetCaptcha.token = null; } });
}
function showReset(on) {
  $("reset-form").hidden = !on;
  $("auth-form").hidden = on;
  if (!on) return;
  const form = $("reset-form");
  form.username.value = $("auth-form").username.value;
  $("reset-error").textContent = ""; $("reset-status").textContent = "";
  $("reset-step2").hidden = true; $("reset-submit").hidden = true;
  showCaptcha(); // (loads Turnstile's script when the site uses it)
  const wait = setInterval(() => { if (window.turnstile || !state.config.turnstile) { clearInterval(wait); drawResetCaptcha(); } }, 200);
  form.username.focus();
}
$("auth-forgot-link").addEventListener("click", (e) => { e.preventDefault(); showReset(true); });
$("reset-back").addEventListener("click", (e) => { e.preventDefault(); showReset(false); });
$("reset-send").addEventListener("click", async () => {
  const form = $("reset-form");
  $("reset-error").textContent = ""; $("reset-status").textContent = "";
  if (!form.username.reportValidity()) return;
  if (state.config.turnstile && !resetCaptcha.token) { $("reset-error").textContent = "Wait for the check to finish."; return; }
  $("reset-send").disabled = true;
  try {
    const sent = await api("/api/discord/reset/request", { username: form.username.value, turnstile: resetCaptcha.token });
    $("reset-status").textContent = `A code was sent to your Discord (${sent.discord}) in a direct message from Reggie's bot.`;
    $("reset-send").textContent = "Send a new code";
    $("reset-step2").hidden = false; $("reset-submit").hidden = false;
    form.code.focus();
  } catch (error) {
    $("reset-error").textContent = error.message;
  } finally {
    $("reset-send").disabled = false;
    drawResetCaptcha(); // a token works once
  }
});
$("reset-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target;
  $("reset-error").textContent = "";
  if (!/^\d{6}$/.test(form.code.value.trim())) { $("reset-error").textContent = "Type the 6-digit code from Discord."; return; }
  if (form.password.value.length < 6) { $("reset-error").textContent = "Passwords need at least 6 characters."; return; }
  $("reset-submit").disabled = true;
  try {
    await api("/api/discord/reset/confirm", { username: form.username.value, code: form.code.value.trim(), password: form.password.value });
    form.reset();
    location.reload(); // signed in with the new password
  } catch (error) {
    $("reset-error").textContent = error.message;
  } finally { $("reset-submit").disabled = false; }
});
$("auth-switch").addEventListener("click", (e) => { e.preventDefault(); if (!state.soon) setAuthMode(!state.registering); });
$("auth-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target;
  if (state.registering && state.config.discordSignup && !state.discordLinked) { $("auth-error").textContent = "Connect your Discord account first."; return; }
  if (state.config.turnstile && !captcha.token) { $("auth-error").textContent = "Wait for the check to finish."; return; }
  $("auth-submit").disabled = true;
  try {
    await api(state.registering ? "/api/auth/register" : "/api/auth/login", { username: form.username.value, password: form.password.value, turnstile: captcha.token });
    form.reset();
    location.reload(); // the page then loads what this account may see
  } catch (error) {
    $("auth-error").textContent = error.message;
    showCaptcha(); // a token works once
  } finally { $("auth-submit").disabled = false; }
});
// The coming soon cover (admin panel): everyone but the admin and the early
// testers sees it instead of the site. Signing in stays open for them. Its
// page and code are fetched only when it is shown.
let soon = null;
async function coverFor() {
  if (soon) return soon;
  if (!document.getElementById("soon")) {
    const html = await fetch("/portal/soon.html").then((r) => r.text());
    document.body.insertAdjacentHTML("afterbegin", html);
  }
  const { createComingSoon } = await import("/portal/coming-soon.js");
  soon = createComingSoon(document.getElementById("soon"), {
    onOpen: () => location.reload(),
    onSignIn: () => { state.soonCover = true; soon.hide(); showAuth(); },
    onLogout: async () => { await api("/api/auth/logout", {}); location.reload(); }
  });
  return soon;
}
$("auth-back-link").addEventListener("click", (e) => { e.preventDefault(); state.soonCover = false; start(); });
let soonWatch = 0;
async function comingSoon() {
  const status = await api("/api/coming-soon").catch(() => null);
  clearInterval(soonWatch);
  if (!status?.active || status.access) { state.soon = false; soon?.hide(); return false; }
  // Closed to this visitor: the cover, unless they are on the sign-in screen.
  state.soon = true;
  soonWatch = setInterval(() => comingSoon().then((closed) => { if (!closed) location.reload(); }), 30000);
  return status;
}
async function start() {
  state.config = { ...state.config, ...(await api("/api/config").catch(() => ({}))) };
  const closed = await comingSoon();
  const me = await api("/api/auth/me");
  if (closed) {
    $("auth").hidden = true;
    if (!me.user && state.soonCover) return showAuth();
    state.soonCover = false;
    return (await coverFor()).show({ date: closed.date, signedIn: Boolean(me.user), name: me.user?.name ?? "" });
  }
  state.soonCover = false;
  if (!me.user) return showAuth();
  // Signed in and let in: the site itself is fetched now.
  $("auth").hidden = true;
  await (await import("/api/portal/app.js")).run(me);
}
// ---- first visit: "Are you 18 or older?" (kept in this browser: localStorage, and a cookie where storage is blocked) ----------
const AGE_KEY = "reggie.age18";
function ageConfirmed() {
  try { if (localStorage.getItem(AGE_KEY) === "yes") return true; } catch {}
  return /(?:^|;\s*)reggie_age18=yes/.test(document.cookie);
}
function rememberAge() {
  try { localStorage.setItem(AGE_KEY, "yes"); } catch {}
  document.cookie = "reggie_age18=yes; Path=/; Max-Age=31536000; SameSite=Lax; Secure";
}
function confirmAge() {
  if (ageConfirmed()) return Promise.resolve();
  $("age-attest").hidden = false;
  $("age-attest-yes").focus();
  return new Promise((resolve) => {
    $("age-attest-yes").addEventListener("click", () => { rememberAge(); $("age-attest").hidden = true; resolve(); });
    $("age-attest-no").addEventListener("click", () => {
      $("age-attest-error").textContent = "Sorry, this site is only for adults.";
      $("age-attest-yes").disabled = true;
      setTimeout(() => location.replace("https://www.google.com/"), 1500);
    });
  });
}

confirmAge().then(start).catch((error) => { document.body.prepend(el("p", { className: "error", textContent: `Could not reach the server: ${error.message}` })); });
