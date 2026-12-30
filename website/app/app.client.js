// The site for a signed-in account: its pages, avatar editor, games,
// friends, search, profiles, settings and (for the admin) the admin panel.
// Not a file of the site: the Worker sends it (GET /api/portal/app.js, with
// app.client.html beside it) only to a signed-in account that is let in, and
// the PC's own portal does the same (website/src/appfiles.js,
// server/gameserver/portal.mjs). A visitor who is signed out, or kept out by the
// coming soon screen, never gets these pages or this code: portal.js only has
// the sign-in form and the cover.
import { renderAvatar } from "/portal/avatar-render.js";
import { AvatarView } from "/portal/avatar-view.js";

// The pages' markup goes into the page before anything below looks for it.
{
  const html = await fetch("/api/portal/app.html").then((r) => r.text());
  const template = document.createElement("template");
  template.innerHTML = html;
  const main = document.getElementById("main");
  for (const node of [...template.content.children]) {
    const into = node.dataset.into;
    if (into === "top") document.body.prepend(node);
    else if (into === "end") main.after(node);
    else main.append(node);
  }
}

const $ = (id) => document.getElementById(id);
const PAGES = ["home", "avatar", "games", "game", "friends", "chat", "search", "profile", "settings", "admin"];
const state = { user: null, avatar: null, items: [], byId: new Map(), games: [], config: { turnstile: null, badges: [] },
  wardrobeFilter: "All", friends: { friends: [], incoming: [], outgoing: [] }, thumbs: Date.now().toString(36), yaw: null, admin: null,
  myProfile: { bio: "", age: null, gender: null, preference: null, friendsPublic: true, freeUse: false }, viewed: null, age: null };
// The avatar drawn live (WebGL, avatar-view.js), or null: pictures instead.
const avatarView = liveView($("avatar-canvas")), profileView = liveView($("profile-canvas"));

async function api(path, body, method) {
  const response = await fetch(path, body === undefined ? {} : { method: method ?? "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401 && path !== "/api/auth/login") { location.reload(); throw new Error("Signed out."); }
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  for (const child of children) if (child != null) node.append(child);
  return node;
};
function status(id, text, kind = "") { const node = $(id); node.textContent = text; node.className = `small status ${kind}`; }
let toastTimer = null;
function toast(text) {
  $("toast").textContent = text; $("toast").hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $("toast").hidden = true; }, 2600);
}
const headshot = (id) => `/tr/180DAY-local-headshot-${id}-${state.thumbs}/150/150/AvatarHeadshot/Png/noFilter`;

// ---- names: the verified mark and custom badges (5.13, 5.14) ---------------------
const VERIFIED = '<svg class="verified" viewBox="0 0 24 24" aria-label="Verified"><rect x="3.600" y="3.600" width="16.800" height="16.800" rx="4.200" fill="currentColor"/><rect x="3.600" y="3.600" width="16.800" height="16.800" rx="4.200" fill="currentColor" transform="rotate(45 12 12)"/><path fill="none" stroke="#fff" stroke-width="2.200" stroke-linecap="round" stroke-linejoin="round" d="M8 12.300l2.700 2.700L16 9.600"/></svg>';
function nameNode(person, text = person.displayName || person.name) {
  const node = el("span", { className: "name" }, el("span", { textContent: text }));
  if (person.verified) node.insertAdjacentHTML("beforeend", VERIFIED);
  for (const id of person.badges ?? []) {
    const badge = state.config.badges.find((b) => b.id === id);
    if (badge) node.append(el("span", { className: "chip", textContent: badge.icon, title: badge.name, style: `background:${badge.color}` }));
  }
  return node;
}

// ---- data --------------------------------------------------------------------------
async function loadItems() {
  const { items } = await api("/api/catalog");
  state.items = items;
  state.byId = new Map(items.map((i) => [i.id, i]));
}
async function loadGames() { state.games = (await api("/api/games")).games; }

$("logout").addEventListener("click", async () => { await api("/api/auth/logout", {}); location.hash = ""; location.reload(); });

// ---- cards -----------------------------------------------------------------------------
// The account's items: the ones it added (hat search, import, a player's worn
// items). Only those are on the avatar page and can be worn.
const owns = (item) => Boolean(state.avatar?.owned?.includes(item.id));
/** where: "wardrobe" (the avatar page: wear or take off, remove), "hats" (its search: the same once added) or "profile" (add or remove). */
function itemCard(item, where = "profile") {
  const worn = state.avatar?.assets.includes(item.id);
  const owned = owns(item);
  const buttons = [];
  if (where === "wardrobe" || (where === "hats" && owned)) {
    const wear = el("button", { className: worn ? "ghost" : "", textContent: worn ? "Take off" : "Wear", type: "button" });
    wear.addEventListener("click", () => { toggleWear(item); });
    buttons.push(wear, removeButton(item));
  } else if (owned) buttons.push(removeButton(item));
  else if (where === "hats") {
    const wear = el("button", { textContent: "Wear", type: "button" }), add = el("button", { className: "ghost", textContent: "Add", type: "button", title: "Add to your items" });
    wear.addEventListener("click", () => addHat(item, true, [wear, add]));
    add.addEventListener("click", () => addHat(item, false, [wear, add]));
    buttons.push(wear, add);
  } else {
    const add = el("button", { textContent: "Add", type: "button" });
    add.addEventListener("click", () => changeItems(item, "add", add));
    buttons.push(add);
  }
  const card = el("article", { className: `card item${worn ? " worn" : ""}${owned && where !== "wardrobe" ? " owned" : ""}` },
    item.thumb ? el("img", { src: item.thumb, alt: "", loading: "lazy" }) : el("div", { className: "noimg" }),
    el("div", { className: "label", title: item.name, textContent: item.name }),
    el("div", { className: "meta", textContent: owned && where !== "wardrobe" ? `${item.type} · Added` : item.type }),
    el("div", { className: "buttons" }, ...buttons));
  card.dataset.id = item.id;
  return card;
}
function removeButton(item) {
  const button = el("button", { className: "ghost", textContent: "Remove", type: "button", title: "Remove from your items" });
  button.addEventListener("click", () => changeItems(item, "remove", button));
  return button;
}
/** Adds an item to the account's items, or removes it (and takes it off). */
async function changeItems(item, action, button) {
  button.disabled = true;
  try {
    const { avatar } = await api(`/api/inventory/${action}`, { assetId: item.id });
    state.avatar.owned = avatar.owned;
    if (action === "remove" && state.avatar.assets.includes(item.id)) {
      // Taken off as well (the site already saved that); the picture follows.
      state.avatar.assets = state.avatar.assets.filter((id) => id !== item.id);
      if (state.avatar.adjust) delete state.avatar.adjust[item.id];
      avatarChanged();
    }
    renderAll();
    toast(action === "add" ? `Added ${item.name} to your avatar items` : `Removed ${item.name}`);
  } catch (error) { toast(error.message); button.disabled = false; }
}
/** A game's picture on its card: its first uploaded one (a game's page has them all), or the client's own. */
const gamePicture = (game) => game.thumb ?? (game.placeId === 1818 ? "/branding/thumbnail.png" : "/branding/logo.png");
function gameCard(game) {
  // The public site lists games while the host's PC is off (online: false).
  const play = game.online === false
    ? el("span", { className: "button ghost disabled", textContent: "Offline" })
    : el("a", { className: "button", href: `/play/${game.placeId}`, textContent: "Play" });
  const picture = gamePicture(game);
  return el("article", { className: "card game" },
    el("a", { href: `#game/${game.placeId}`, className: "game-link", ariaLabel: game.name }, el("img", { className: picture === "/branding/logo.png" ? "thumb logo" : "thumb", src: picture, alt: "", loading: "lazy" })),
    el("div", { className: "body" }, el("div", {}, el("a", { href: `#game/${game.placeId}`, className: "title" }, game.name, game.adult ? el("span", { className: "chip adult", textContent: "18+", title: "For verified adults" }) : null, game.playtest ? el("span", { className: "chip", textContent: "Playtest", title: "In playtesting: only playtesters see it" }) : null),
      el("div", { className: `small ${game.players ? "players" : "muted"}`, textContent: game.players ? `${game.players} playing` : game.genre })), play));
}

// ---- a game's page: pictures, About, Servers (gamepage.js) ---------------------------------------
const gamePage = { id: null, data: null, picture: 0, timer: 0, seq: 0 };
const compact = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}B+` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M+` : n >= 1e4 ? `${(n / 1e3).toFixed(1)}K+` : n.toLocaleString());
function showPicture(n) {
  const pictures = gamePage.pictures ?? [];
  if (!pictures.length) return;
  gamePage.picture = (n + pictures.length) % pictures.length;
  const logo = pictures[gamePage.picture] === "/branding/logo.png";
  $("game-main").src = pictures[gamePage.picture];
  $("game-main").classList.toggle("logo", logo);
  [...$("game-strip").children].forEach((node, i) => node.classList.toggle("on", i === gamePage.picture));
  $("game-prev").hidden = $("game-next").hidden = pictures.length < 2;
}
function playGame(placeId, server = null, job = null) {
  // A server picked on this page: the join takes it (host.js, server.mjs) if it has room.
  const secure = location.protocol === "https:" ? "; Secure" : "";
  document.cookie = server ? `reggie_server=${encodeURIComponent(`${placeId}|${server}${job ? `|${job}` : ""}`)}; Path=/; Max-Age=90; SameSite=Lax${secure}` : `reggie_server=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
  location.href = `/play/${placeId}`;
}
function serverCard(server, { people = server.users, max }) {
  const shown = people.slice(0, 5), more = server.players - shown.length;
  const grid = el("div", { className: "srv-faces" }, ...shown.map((id) => el("img", { className: "face", src: headshot(id), alt: "", loading: "lazy" })));
  if (more > 0) grid.append(el("span", { className: "face more", textContent: `+${more}` }));
  const full = max && server.players >= max;
  const join = el("button", { type: "button", className: "ghost", textContent: full ? "Full" : "Join", disabled: Boolean(full || gamePage.data?.game.online === false) });
  join.addEventListener("click", () => playGame(gamePage.id, server.id, server.job));
  return el("article", { className: "srv" }, grid,
    el("div", { className: "srv-count", textContent: max ? `${server.players} of ${max} people max` : `${server.players} playing` }),
    max ? el("div", { className: "srv-bar" }, el("span", { style: `width:${Math.min(100, Math.round(server.players / max * 100))}%` })) : null,
    join, el("div", { className: "srv-id small muted", textContent: `ID: ${server.tag}` }));
}
function renderServers() {
  const data = gamePage.data;
  if (!data) return;
  const max = data.game.maxPlayers;
  const friendsHere = new Map();
  for (const f of state.friends.friends ?? []) {
    if (f.online && f.placeId === gamePage.id) {
      const key = String(f.gameId ?? "").replace(/^local-/, "") || String(gamePage.id);
      if (Number(key.split(":")[1] ?? 1) >= 50) continue; // (a private server: private.js)
      (friendsHere.get(key) ?? friendsHere.set(key, []).get(key)).push(f.id);
    }
  }
  const byId = new Map(data.servers.map((s) => [s.id, s]));
  const mine = [...friendsHere].map(([key, ids]) => ({ server: byId.get(key) ?? { id: key, tag: "—", players: ids.length, users: ids }, ids }));
  $("srv-friends").replaceChildren(...mine.map(({ server, ids }) => serverCard(server, { people: ids, max })));
  $("srv-friends-empty").hidden = mine.length > 0;
  let list = [...data.servers];
  if (max) list = list.filter((s) => s.players < max); // (full servers are not listed)
  const sort = $("srv-sort").value;
  if (sort === "fewest") list.sort((a, b) => a.players - b.players);
  else list.sort((a, b) => b.players - a.players);
  $("srv-others").replaceChildren(...list.map((s) => serverCard(s, { max })));
  $("srv-empty").hidden = list.length > 0;
}
// ---- Private servers (src/private.js): bought with coins, for the owner and the players they let in ----
function timeLeft(until) {
  const ms = until - Date.now();
  if (ms <= 0) return "ended";
  const d = Math.floor(ms / 86400e3), h = Math.floor(ms % 86400e3 / 3600e3), m = Math.max(1, Math.floor(ms % 3600e3 / 60e3));
  return d ? `${d}d ${h}h left` : h ? `${h}h ${m}m left` : `${m}m left`;
}
async function loadPrivate(placeId) {
  let data = null;
  try { data = await api(`/api/private?place=${placeId}`); } catch {}
  if (gamePage.id !== placeId) return;
  $("private-servers").hidden = !data?.available;
  if (data?.available) renderPrivate(data);
}
async function privateAction(path, body) {
  try {
    const data = await api(`/api/private/${path}`, { place: gamePage.id, ...body });
    renderPrivate({ available: true, ...data });
    return data;
  } catch (error) { status("ps-status", error.message, "bad"); return null; }
}
function renderPrivate(data) {
  status("ps-status", "");
  const mine = data.mine, running = mine?.active;
  const box = $("ps-mine");
  if (!mine) box.replaceChildren();
  else {
    const play = el("button", { type: "button", textContent: running ? "Join my server" : "Ended", disabled: !running || gamePage.data?.game.online === false });
    play.addEventListener("click", () => playGame(gamePage.id, `p${mine.id}`));
    const invite = el("input", { type: "text", placeholder: "Username to let in", maxLength: 40, autocomplete: "off" });
    const add = el("button", { type: "button", className: "ghost", textContent: "Add" });
    const doInvite = async () => { const name = invite.value.trim(); if (!name) return; if (await privateAction("invite", { name })) toast(`@${name.replace(/^@/, "")} can join your private server`); };
    add.addEventListener("click", doInvite);
    invite.addEventListener("keydown", (e) => { if (e.key === "Enter") doInvite(); });
    const friends = el("input", { type: "checkbox", checked: mine.friends });
    friends.addEventListener("change", () => privateAction("friends", { on: friends.checked }));
    const link = el("input", { type: "text", className: "ps-link", readOnly: true, value: mine.link });
    const copy = el("button", { type: "button", className: "ghost", textContent: "Copy link" });
    copy.addEventListener("click", async () => { try { await navigator.clipboard.writeText(mine.link); toast("Invite link copied"); } catch { link.select(); } });
    const renew = el("button", { type: "button", className: "ghost", textContent: "New link", title: "The old link stops working" });
    renew.addEventListener("click", async () => { if (await privateAction("new-link", {})) toast("New invite link made: the old one no longer works"); });
    const members = mine.members.map((m) => {
      const remove = el("button", { type: "button", className: "ghost", textContent: "✕", ariaLabel: `Remove @${m.name}` });
      remove.addEventListener("click", () => privateAction("remove", { userId: m.id }));
      return el("span", { className: "ps-member" }, el("a", { href: `#profile/${m.id}`, textContent: `@${m.name}` }), remove);
    });
    box.replaceChildren(
      el("div", { className: "ps-row" }, el("strong", { textContent: running ? `Your server · ${timeLeft(mine.expires)}` : "Your server has ended. Buy time to start it again." }), play),
      running ? el("div", { className: "ps-row" }, invite, add) : null,
      running ? el("div", { className: "ps-members" }, ...(members.length ? members : [el("span", { className: "small muted", textContent: "Nobody else on the list yet." })])) : null,
      running ? el("label", { className: "check" }, friends, " My friends can join") : null,
      running ? el("div", { className: "ps-row" }, link, copy, renew) : null);
  }
  $("ps-buy").replaceChildren(el("span", { className: "small muted", textContent: `You have ${Number(data.coins ?? 0).toLocaleString()} coins${running ? " · add time:" : ""}` }),
    ...data.plans.map((plan) => {
      const b = el("button", { type: "button", className: running ? "ghost" : "", textContent: `${plan.label} · ${plan.coins.toLocaleString()} coins`, disabled: Number(data.coins ?? 0) < plan.coins });
      b.addEventListener("click", async () => {
        if (!confirm(`${running ? "Add" : "Buy"} ${plan.label} of private server for ${plan.coins.toLocaleString()} coins?`)) return;
        b.disabled = true;
        if (await privateAction("buy", { plan: plan.id })) toast(running ? `Added ${plan.label}` : "Your private server is ready");
        b.disabled = false;
      });
      return b;
    }));
  $("ps-invited").replaceChildren(...data.invited.map((s) => {
    const join = el("button", { type: "button", className: "ghost", textContent: "Join", disabled: gamePage.data?.game.online === false });
    join.addEventListener("click", () => playGame(gamePage.id, `p${s.id}`));
    return el("article", { className: "srv" }, el("div", { className: "srv-faces" }, el("img", { className: "face", src: headshot(s.owner?.id), alt: "", loading: "lazy" })),
      el("div", { className: "srv-count", textContent: `@${s.owner?.name ?? "?"}'s private server` }), el("div", { className: "srv-id small muted", textContent: timeLeft(s.expires) }), join);
  }));
}
async function redeemPrivate(code) {
  try {
    const { placeId } = await api("/api/private/redeem", { code });
    toast("You're on the list for this private server");
    location.hash = `#game/${placeId}`;
    setTimeout(() => showGameTab("servers"), 0);
  } catch (error) { toast(error.message); location.hash = "#games"; }
}
// ---- Performance mode: the phone's performance settings on a computer (client/web/boot.js, wt-polyfill.js read the same key) ----
const PERF_KEY = "reggie.performance";
const perfOn = () => { try { return localStorage.getItem(PERF_KEY) === "1"; } catch { return false; } };
function setPerf(on) {
  try { localStorage.setItem(PERF_KEY, on ? "1" : "0"); } catch { toast("This browser won't keep the setting."); return; }
  try { // (the engine's worker threads read it from IndexedDB: client/web/wt-polyfill.js)
    const open = indexedDB.open("reggie-settings", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("kv");
    open.onsuccess = () => { try { open.result.transaction("kv", "readwrite").objectStore("kv").put(on ? "1" : "0", "performance"); } catch {} };
  } catch {}
  for (const box of document.querySelectorAll("input.perf-box")) box.checked = on;
  toast(on ? "Performance mode on: it applies the next time you join a game" : "Performance mode off");
}
$("performance-on").classList.add("perf-box");
$("performance-on").addEventListener("change", (e) => setPerf(e.target.checked));
// ---- Experimental client: Play opens the new client (the default, it can be turned off; kept on the account, website/src/index.js playsNew) ----
$("lite-on").addEventListener("change", async (e) => {
  const box = e.target;
  box.disabled = true;
  try {
    state.user.lite = (await api("/api/account/lite", { on: box.checked })).lite;
    toast(state.user.lite ? "Experimental client on: Play opens it" : "Experimental client off: Play opens the normal client");
  } catch (error) { toast(error.message); }
  finally { box.checked = Boolean(state.user?.lite); box.disabled = false; }
});
// Its Low Graphics: the key its own Settings use too (client/experimental/src/quality.js), on this device.
const lowGraphics = () => { try { return localStorage.getItem("lite-low") === "1"; } catch { return false; } };
$("lite-low").addEventListener("change", (e) => {
  try { if (e.target.checked) localStorage.setItem("lite-low", "1"); else localStorage.removeItem("lite-low"); } catch { toast("This browser won't keep the setting."); e.target.checked = lowGraphics(); return; }
  toast(`Low Graphics ${e.target.checked ? "on" : "off"}: it applies the next time you join a game`);
});
// Performance mode's switches (localStorage "reggie.perf.<name>"; client/web/boot.js passes them on to the game): Low detail on unless switched off.
const PERF_OPTIONS = { lowdetail: true, plain: false, nolights: false };
const perfOption = (name) => { try { const v = localStorage.getItem(`reggie.perf.${name}`); return v === null ? PERF_OPTIONS[name] : v === "1"; } catch { return PERF_OPTIONS[name]; } };
for (const name of Object.keys(PERF_OPTIONS)) {
  const box = $(`perf-${name}`);
  box.checked = perfOption(name);
  box.addEventListener("change", () => {
    try { localStorage.setItem(`reggie.perf.${name}`, box.checked ? "1" : "0"); } catch { toast("This browser won't keep the setting."); return; }
    toast("Saved: it applies the next time you join a game");
  });
}
function renderGame() {
  const { game } = gamePage.data;
  $("game-title").textContent = game.name;
  $("game-chips").replaceChildren(el("span", { className: "chip", textContent: game.genre ?? "Game" }), ...(game.adult ? [el("span", { className: "chip adult", textContent: "18+", title: "For verified adults" })] : []), ...(game.playtest ? [el("span", { className: "chip", textContent: "Playtest", title: "In playtesting: only playtesters see it" })] : []));
  $("game-playing").textContent = game.players ? `${game.players} playing now` : "";
  const play = game.online === false
    ? el("span", { className: "button disabled big", textContent: "Offline" })
    : el("button", { type: "button", className: "big", ariaLabel: `Play ${game.name}`, innerHTML: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M7 4.500v15l13-7.500z"/></svg>' });
  play.addEventListener?.("click", () => playGame(game.placeId));
  const perfBox = el("input", { type: "checkbox", className: "perf-box", checked: perfOn() });
  perfBox.addEventListener("change", () => setPerf(perfBox.checked));
  $("game-play").replaceChildren(play, el("label", { className: "check perf-line", title: "The phone performance settings on this computer (also in Settings)" }, perfBox, " Performance Mode"));
  $("game-description").textContent = game.description || `${game.name} is a ${String(game.genre ?? "game").toLowerCase()} game on Reggie's Client.`;
  const stat = (label, value) => el("div", {}, el("strong", { textContent: label }), el("span", { textContent: value }));
  $("game-stats").replaceChildren(stat("Active", game.players.toLocaleString()), stat("Visits", compact(game.visits)), stat("Genre", game.genre ?? "Game"), stat("Server Size", game.maxPlayers ? String(game.maxPlayers) : "—"));
  const pictures = game.thumbs.length ? game.thumbs : [game.placeId === 1818 ? "/branding/thumbnail.png" : "/branding/logo.png"];
  const changed = JSON.stringify(pictures) !== JSON.stringify(gamePage.pictures);
  gamePage.pictures = pictures;
  if (changed) {
    $("game-strip").replaceChildren(...(pictures.length > 1 ? pictures.map((url, i) => { const b = el("button", { type: "button", className: "ghost", ariaLabel: `Picture ${i + 1}` }, el("img", { src: url, alt: "", loading: "lazy" })); b.addEventListener("click", () => showPicture(i)); return b; }) : []));
    showPicture(0);
  }
  renderServers();
}
async function loadGamePage(placeId, quiet = false) {
  const seq = ++gamePage.seq;
  if (!quiet) {
    gamePage.data = null; gamePage.pictures = null;
    $("game-title").textContent = "";
    for (const id of ["game-chips", "game-playing", "game-play", "game-stats", "srv-friends", "srv-others", "game-strip"]) $(id).replaceChildren();
    $("game-description").textContent = "";
    $("game-main").removeAttribute("src");
    showGameTab("about");
    $("private-servers").hidden = true;
    loadPrivate(placeId);
  }
  try {
    const data = await api(`/api/game/${placeId}`);
    if (seq !== gamePage.seq || gamePage.id !== placeId) return;
    gamePage.data = data;
    renderGame();
  } catch (error) {
    if (seq !== gamePage.seq) return;
    if (!quiet) { $("game-title").textContent = "Game not found"; $("game-description").textContent = error.message; }
  }
}
function showGameTab(tab) {
  for (const name of ["about", "servers"]) {
    $(`game-${name}`).hidden = name !== tab;
    const button = $(`game-tab-${name}`);
    button.classList.toggle("active", name === tab);
    button.setAttribute("aria-selected", String(name === tab));
  }
}
function openGame(arg) {
  const placeId = Number(arg);
  clearInterval(gamePage.timer);
  if (!Number.isSafeInteger(placeId) || placeId <= 0) { location.hash = "#games"; return; }
  gamePage.id = placeId;
  loadGamePage(placeId);
  // The server list follows the game while it is open.
  gamePage.timer = setInterval(() => { if (!document.hidden && !$("game").hidden) loadGamePage(placeId, true); }, 15000);
}
$("game-tab-about").addEventListener("click", () => showGameTab("about"));
$("game-tab-servers").addEventListener("click", () => showGameTab("servers"));
$("game-prev").addEventListener("click", () => showPicture(gamePage.picture - 1));
$("game-next").addEventListener("click", () => showPicture(gamePage.picture + 1));
for (const id of ["srv-refresh", "srv-refresh-friends"]) $(id).addEventListener("click", () => { loadFriends().then(renderServers); loadGamePage(gamePage.id, true); });
$("srv-sort").addEventListener("change", renderServers);
function filters(container, current, onPick, items = state.items) {
  const types = ["All", ...new Set(items.map((i) => i.type))];
  container.replaceChildren(...types.map((t) => {
    const b = el("button", { className: t === current ? "on" : "", textContent: t, type: "button" });
    b.addEventListener("click", () => onPick(t));
    return b;
  }));
}

// ---- avatar: every change saves itself (5.8); pictures by avatar-render.js (5.10) -----
const SINGLE = new Set([2, 11, 12, 17, 18, 27, 28, 29, 30, 31, 79]);
function toggleWear(item) {
  const assets = state.avatar.assets.filter((id) => id !== item.id);
  const typeOf = (id) => state.byId.get(id)?.assetTypeId;
  if (!state.avatar.assets.includes(item.id)) {
    const drop = new Set(SINGLE.has(item.assetTypeId) ? [item.assetTypeId] : []);
    // A classic face needs the classic head, and a dynamic head has its own face (5.9).
    if (item.assetTypeId === 18) drop.add(79);
    if (item.assetTypeId === 79) drop.add(18);
    for (let i = assets.length - 1; i >= 0; i--) if (drop.has(typeOf(assets[i]))) assets.splice(i, 1);
    assets.push(item.id);
  }
  state.avatar.assets = assets;
  renderAll();
  for (const card of document.querySelectorAll(`.item[data-id="${item.id}"]`)) card.classList.add("pop");
  avatarChanged();
}
let saveTimer = null, saving = Promise.resolve();
// Dragging a slider (accessory adjustments, colours) changes the avatar dozens of times a second. Each change used to ask the site for
// a new scene, which ran into its limit (120 a minute: "You're doing loading your avatar too fast") after a few seconds of dragging and
// left the preview, and so the adjustment, not working for a minute. Now one scene is asked for at a time, at most about three a
// second, and the last values always get drawn.
let drawTimer = null, lastDraw = 0;
function drawLatest() {
  if (drawTimer) return; // (one is already waiting: it draws what the avatar is by then)
  drawTimer = setTimeout(() => { drawTimer = null; lastDraw = Date.now(); draw({ quick: true }); }, Math.max(0, 350 - (Date.now() - lastDraw)));
}
function avatarChanged() {
  $("avatar-saved").classList.remove("show");
  drawLatest();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { saving = saving.then(saveAvatar); }, 700);
}
async function saveAvatar() {
  try {
    const sent = JSON.stringify(state.avatar);
    const { avatar } = await api("/api/avatar", state.avatar);
    // Changes made while saving stay; otherwise the server's cleaned copy is kept.
    if (JSON.stringify(state.avatar) === sent) state.avatar = avatar;
    $("avatar-saved").textContent = "Saved ✓";
    $("avatar-saved").classList.add("show");
    status("avatar-status", "");
    await draw({ upload: true });
  } catch (error) { status("avatar-status", error.message, "bad"); }
}
const PARTS = [["head", "Head"], ["torso", "Torso"], ["leftArm", "L arm"], ["rightArm", "R arm"], ["leftLeg", "L leg"], ["rightLeg", "R leg"]];
function renderColors() {
  $("colors").replaceChildren(...PARTS.map(([key, label]) => {
    const input = el("input", { type: "color", value: `#${state.avatar.bodyColors[key]}` });
    input.addEventListener("input", () => { state.avatar.bodyColors[key] = input.value.slice(1); avatarChanged(); });
    return el("label", {}, input, label);
  }));
}
let drawSeq = 0, lastScene = null, lastSceneKey = "";
async function draw({ quick = false, upload = false, sceneOnly = false } = {}) {
  if (!state.avatar) return;
  const seq = ++drawSeq;
  $("avatar-loading").classList.remove("done");
  try {
    const key = JSON.stringify(state.avatar);
    if (key !== lastSceneKey) { lastScene = await api("/api/avatar/scene", state.avatar); lastSceneKey = key; }
    if (seq !== drawSeq || sceneOnly) return;
    if (avatarView) {
      // Live (WebGL): turns smoothly; a newer scene replaces this one.
      if (!(await avatarView.show(lastScene)) || seq !== drawSeq) return;
    } else {
      const canvas = await renderAvatar(lastScene, { size: quick ? 210 : 420, view: "body", yaw: state.yaw });
      if (seq !== drawSeq) return;
      const target = $("avatar-canvas").getContext("2d");
      target.clearRect(0, 0, 420, 420);
      target.imageSmoothingEnabled = true;
      target.drawImage(canvas, 0, 0, 420, 420);
    }
    $("avatar-loading").classList.add("done");
    if (upload) await uploadPictures(lastScene);
  } catch (error) {
    if (seq === drawSeq) { $("avatar-loading").classList.add("done"); status("avatar-status", error.message, "bad"); }
  }
}
/** The player's pictures (in game, friends lists, here): a headshot and the full body, as Roblox's thumbnails frame them. */
async function uploadPictures(scene) {
  const [head, body] = await Promise.all([renderAvatar(scene, { size: 150, view: "head" }), renderAvatar(scene, { size: 352, view: "body" })]);
  await api("/api/avatar/thumbnails", { headshot: head.toDataURL("image/png"), avatar: body.toDataURL("image/png") });
  state.thumbs = Date.now().toString(36);
  for (const id of ["me-icon", "home-icon", "settings-icon"]) $(id).src = head.toDataURL("image/png");
}
// Turning: the arrows, or a drag across the avatar. With WebGL the avatar
// is drawn live (avatar-view.js) and turns smoothly; without it, pictures
// are drawn again at each angle.
function liveView(canvas) {
  try { return new AvatarView(canvas); } catch (error) { console.warn(`avatar: drawing pictures instead (${error.message})`); return null; }
}
function turning(viewer, view, pictureTurn, left, right) {
  $(left).addEventListener("click", () => (view ? view.turn(-30) : pictureTurn(-30)));
  $(right).addEventListener("click", () => (view ? view.turn(30) : pictureTurn(30)));
  if (view) { view.dragWith($(viewer)); return; }
  let dragX = null;
  $(viewer).addEventListener("pointerdown", (e) => { if (e.target.closest("button")) return; dragX = e.clientX; $(viewer).setPointerCapture(e.pointerId); });
  $(viewer).addEventListener("pointermove", (e) => { if (dragX === null || Math.abs(e.clientX - dragX) < 6) return; pictureTurn((e.clientX - dragX) * 0.7); dragX = e.clientX; });
  $(viewer).addEventListener("pointerup", () => { dragX = null; });
}
const turn = (by) => { state.yaw = ((state.yaw ?? -22) + by + 540) % 360 - 180; draw({ quick: true }); clearTimeout(turn.timer); turn.timer = setTimeout(() => draw(), 250); };
turning("viewer", avatarView, turn, "turn-left", "turn-right");

// ---- accessory adjustments -------------------------------------------------------------
const ACCESSORY_TYPES = new Set([8, 41, 42, 43, 44, 45, 46, 47]);
const SLIDERS = [
  ["position", 0, "Move X", -1, 1, 0.01], ["position", 1, "Move Y", -1, 1, 0.01], ["position", 2, "Move Z", -1, 1, 0.01],
  ["rotation", 0, "Tilt X", -180, 180, 1], ["rotation", 1, "Turn Y", -180, 180, 1], ["rotation", 2, "Roll Z", -180, 180, 1],
  ["scale", null, "Size", 0.5, 1.5, 0.01]
];
function adjustOf(id) {
  state.avatar.adjust ??= {};
  const a = state.avatar.adjust[id] ??= { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };
  if (!Array.isArray(a.scale)) a.scale = [a.scale, a.scale, a.scale];
  return a;
}
function renderAdjust() {
  const worn = state.avatar.assets.map((id) => state.byId.get(id)).filter((i) => i && ACCESSORY_TYPES.has(i.assetTypeId));
  $("adjust").hidden = !worn.length;
  if (!worn.length) return;
  const select = $("adjust-item");
  const current = Number(select.value) && worn.some((i) => i.id === Number(select.value)) ? Number(select.value) : worn[0].id;
  select.replaceChildren(...worn.map((i) => el("option", { value: i.id, textContent: i.name, selected: i.id === current })));
  const a = state.avatar.adjust?.[current] ?? { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };
  const scales = Array.isArray(a.scale) ? a.scale : [a.scale, a.scale, a.scale];
  $("adjust-sliders").replaceChildren(...SLIDERS.flatMap(([key, axis, label, min, max, step]) => {
    // Size: one slider for all axes (Roblox's per-axis stretch is kept until moved).
    const value = axis === null ? +(scales.reduce((x, y) => x + y, 0) / 3).toFixed(2) : a[key][axis];
    const input = el("input", { type: "range", min, max, step, value, ariaLabel: label });
    const out = el("output", {}, String(value));
    input.addEventListener("input", () => {
      const adj = adjustOf(current);
      if (axis === null) adj.scale = [0, 1, 2].map(() => Number(input.value)); else adj[key][axis] = Number(input.value);
      out.textContent = input.value;
      avatarChanged();
    });
    return [el("label", { textContent: label }), input, out];
  }));
}
$("adjust-item").addEventListener("change", renderAdjust);
$("adjust-reset").addEventListener("click", () => { delete state.avatar.adjust?.[Number($("adjust-item").value)]; renderAdjust(); avatarChanged(); });
// ---- saved outfits: named looks. The server keeps them (portal.js changeLooks); wearing one copies it into the avatar, which saves itself.
const sameLook = (look) => {
  const a = state.avatar;
  if (!a) return false;
  const adjust = (x) => JSON.stringify(Object.entries(x ?? {}).sort(([p], [q]) => p - q));
  return JSON.stringify([...a.assets].sort()) === JSON.stringify([...look.assets].sort()) && PARTS.every(([k]) => a.bodyColors[k] === look.bodyColors[k]) && adjust(a.adjust) === adjust(look.adjust);
};
function renderOutfits() {
  const looks = state.outfits ?? [];
  $("outfits-count").textContent = looks.length ? `(${looks.length})` : "";
  $("outfits-empty").hidden = looks.length > 0;
  $("outfit-list").replaceChildren(...looks.map((look) => {
    const row = el("li", { className: sameLook(look) ? "on" : "" });
    const name = el("span", { className: "outfit-name", textContent: look.name, title: look.name });
    const wear = el("button", { type: "button", className: "small-button", textContent: "Wear" });
    const rename = el("button", { type: "button", className: "ghost small-button", textContent: "Rename" });
    const del = el("button", { type: "button", className: "ghost small-button", textContent: "✕", title: "Delete this outfit", ariaLabel: `Delete ${look.name}` });
    wear.addEventListener("click", () => {
      const have = new Set(state.avatar.owned);
      const missing = look.assets.filter((id) => !have.has(id));
      state.avatar.assets = look.assets.filter((id) => have.has(id));
      state.avatar.bodyColors = { ...look.bodyColors };
      state.avatar.adjust = JSON.parse(JSON.stringify(look.adjust ?? {}));
      avatarChanged();
      renderAll();
      toast(missing.length ? `Wearing ${look.name} (${missing.length} item${missing.length > 1 ? "s" : ""} you no longer have left off)` : `Wearing ${look.name}`);
    });
    rename.addEventListener("click", () => {
      const input = el("input", { className: "outfit-rename", value: look.name, maxLength: 30, ariaLabel: "New name" });
      const ok = el("button", { type: "button", className: "small-button", textContent: "OK" });
      const finish = async () => {
        const next = input.value.trim();
        if (!next || next === look.name) return renderOutfits();
        try { state.outfits = (await api("/api/avatar/outfits/rename", { id: look.id, name: next })).outfits; renderOutfits(); toast("Renamed"); }
        catch (error) { status("avatar-status", error.message, "bad"); renderOutfits(); }
      };
      ok.addEventListener("click", finish);
      input.addEventListener("keydown", (e) => { if (e.key === "Enter") finish(); else if (e.key === "Escape") renderOutfits(); });
      row.replaceChildren(input, ok);
      input.focus(); input.select();
    });
    del.addEventListener("click", async () => {
      if (!confirm(`Delete the outfit "${look.name}"?`)) return;
      try { state.outfits = (await api("/api/avatar/outfits/delete", { id: look.id })).outfits; renderOutfits(); toast("Deleted"); }
      catch (error) { status("avatar-status", error.message, "bad"); }
    });
    row.append(name, wear, rename, del);
    return row;
  }));
}
async function loadOutfits() {
  try { state.outfits = (await api("/api/avatar/outfits")).outfits; } catch { state.outfits = state.outfits ?? []; }
  renderOutfits();
}
$("outfit-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("outfit-name").value.trim();
  if (!name) return;
  const exists = (state.outfits ?? []).some((l) => l.name.toLowerCase() === name.toLowerCase());
  if (exists && !confirm(`You already have an outfit called "${name}". Save over it?`)) return;
  $("outfit-save").disabled = true;
  try {
    await saving; // (the avatar's own pending save first, so the server has what is worn)
    state.outfits = (await api("/api/avatar/outfits/save", { name, avatar: state.avatar })).outfits;
    $("outfit-name").value = "";
    renderOutfits();
    toast(exists ? `Saved over ${name}` : `Saved outfit ${name}`);
  } catch (error) { status("avatar-status", error.message, "bad"); }
  finally { $("outfit-save").disabled = false; }
});
$("copy-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("copy-button").disabled = true;
  status("avatar-status", "Copying…");
  try {
    const { avatar, missing } = await api("/api/avatar/copy-roblox", { userId: $("copy-id").value.trim() });
    state.avatar = avatar;
    await loadItems();
    renderAll();
    status("avatar-status", missing.length ? `Not imported: ${missing.join(", ")}` : "", missing.length ? "bad" : "");
    $("avatar-saved").textContent = "Saved ✓"; $("avatar-saved").classList.add("show");
    await draw({ upload: true });
  } catch (error) { status("avatar-status", error.message, "bad"); }
  finally { $("copy-button").disabled = false; }
});

// ---- pages -----------------------------------------------------------------------------
function renderAll() {
  const me = state.user;
  $("me-name").replaceChildren(...nameNode(me).childNodes);
  $("home-name").replaceChildren(nameNode(me));
  $("settings-name").replaceChildren(nameNode(me));
  $("settings-username").textContent = `@${me.name}`;
  $("lite-card").hidden = me.lite === undefined;
  $("lite-on").checked = Boolean(me.lite);
  $("lite-low").checked = lowGraphics();
  if (document.activeElement !== $("settings-display")) $("settings-display").value = me.displayName || me.name;
  if (document.activeElement !== $("settings-new-username")) $("settings-new-username").value = me.name;
  usernameLock();
  if (me.admin && !document.getElementById("tab-admin")) {
    $("tabs").querySelector(".discord-tab").before(el("a", { href: "#admin", id: "tab-admin", textContent: "Admin" }));
    $("tabs").querySelector("#tab-admin").dataset.tab = "admin";
    $("logout").before(el("a", { className: "button ghost", href: "#admin", id: "settings-admin", textContent: "Admin panel" }));
  }
  $("password-notice").hidden = !me.mustChange;
  $("home-games").replaceChildren(...state.games.slice(0, 4).map(gameCard));
  $("games-list").replaceChildren(...state.games.map(gameCard));
  // The avatar page: the account's items only.
  const mine = state.items.filter(owns);
  if (state.wardrobeFilter !== "All" && !mine.some((i) => i.type === state.wardrobeFilter)) state.wardrobeFilter = "All";
  const wardrobe = mine.filter((i) => state.wardrobeFilter === "All" || i.type === state.wardrobeFilter);
  $("wardrobe").replaceChildren(...wardrobe.map((i) => itemCard(i, "wardrobe")));
  $("wardrobe-empty").hidden = mine.length > 0;
  filters($("wardrobe-filters"), state.wardrobeFilter, (t) => { state.wardrobeFilter = t; renderAll(); }, mine);
  if (hats.query) renderHats();
  renderColors();
  renderOutfits();
  renderAdjust();
  renderHomeFriends();
  if (!$("profile").hidden && state.viewed) renderProfile();
}
function route() {
  if (!state.user) return;
  let [page, ...rest] = (location.hash || "#home").slice(1).split("/");
  let arg = "";
  try { arg = decodeURIComponent(rest.join("/")); } catch {}
  // An invite link to a private server (#private/<code>): put on its list, then its game's page.
  if (page === "private") { redeemPrivate(arg); return; }
  if (page === "catalog") page = "avatar"; // (old links: its search and import are there now)
  if (!PAGES.includes(page) || (page === "admin" && !state.user.admin)) page = "home";
  if (state.user.mustChange) page = "settings"; // a reset password has to be changed first
  for (const id of PAGES) { const node = document.getElementById(id); if (node) node.hidden = id !== page; }
  for (const a of document.querySelectorAll("[data-tab]")) a.classList.toggle("active", a.dataset.tab === page);
  if (page === "friends" || page === "home") loadFriends();
  if (page === "home") loadMinutes();
  // The first look at the avatar also renews the account's pictures (they may be from before a fix to the renderer).
  if (page === "avatar") { draw({ upload: !state.picturesRenewed }); state.picturesRenewed = true; }
  if (page === "admin") openAdmin();
  // Back from Stripe's page (#settings/age): ask how the check went.
  if (page === "settings") loadAge(arg === "age");
  // Back from Discord (#settings/discord?discord=<result>).
  if (page === "settings" && arg.startsWith("discord")) {
    const result = new URLSearchParams(arg.split("?")[1] ?? "").get("discord");
    const said = { linked: "Discord connected.", taken: "That Discord account is already linked to another account.", cancelled: "Discord wasn't connected.",
      failed: "Discord couldn't be connected. Try again.", "not-set-up": "Discord isn't set up on the site yet.", banned: "This account is banned." }[result];
    if (said) toast(said);
    if (result === "banned") { location.hash = ""; location.reload(); return; }
    requestAnimationFrame(() => $("discord-card").scrollIntoView({ block: "center" }));
  }
  if (page !== "game") clearInterval(gamePage.timer);
  if (page === "game") openGame(arg);
  if (page === "search") openSearch(arg);
  if (page === "profile") loadProfile(arg || String(state.user.id));
  if (page === "chat") openChatPage(arg);
  else if (chat.current || chat.listTimer) { clearInterval(chat.timer); clearInterval(chat.listTimer); chat.listTimer = null; chat.current = null; }
  // After the browser's own jump to the #section.
  window.scrollTo(0, 0);
  requestAnimationFrame(() => (page === "settings" && arg === "age" ? $("age-card").scrollIntoView({ block: "center" }) : window.scrollTo(0, 0)));
}
window.addEventListener("hashchange", route);

// ---- friends ---------------------------------------------------------------------------
const gameName = (placeId) => state.games.find((g) => g.placeId === placeId)?.name ?? "a game";
function person(p, where, ...buttons) {
  return el("div", { className: "card person" },
    el("a", { href: `#profile/${p.id}`, className: "pic-link", ariaLabel: `${p.displayName || p.name}'s profile` }, el("img", { className: "headshot lg", src: headshot(p.id), alt: "", loading: "lazy" })),
    el("div", { className: "who" }, el("a", { href: `#profile/${p.id}`, className: "name-link" }, el("strong", {}, nameNode(p))), el("span", { className: "muted small", textContent: `@${p.name}` }), where),
    el("div", { className: "actions" }, ...buttons));
}
function action(label, path, userId, ghost = false) {
  const button = el("button", { textContent: label, className: ghost ? "ghost" : "", type: "button" });
  button.addEventListener("click", async () => {
    button.disabled = true;
    try { state.friends = await api(`/api/friends/${path}`, { userId }); renderFriends(); if (path === "request") toast("Request sent"); }
    catch (error) { status("friend-status", error.message, "bad"); button.disabled = false; }
  });
  return button;
}
function chatButton(userId) {
  const button = el("button", { textContent: "Chat", className: "ghost", type: "button" });
  button.addEventListener("click", () => chatWith(userId));
  return button;
}
function renderHomeFriends() {
  const friends = [...state.friends.friends].sort((a, b) => Number(b.online) - Number(a.online));
  $("home-friends").replaceChildren(
    ...friends.slice(0, 20).map((f) => el("a", { className: "friend", href: f.online ? `/play/${f.placeId}` : `#profile/${f.id}`, title: f.online ? `Join ${gameName(f.placeId)}` : "" },
      el("span", { className: "pic" }, el("img", { className: "headshot lg", src: headshot(f.id), alt: "", loading: "lazy" }), f.online ? el("span", { className: "dot" }) : null),
      nameNode(f), f.online ? el("span", { className: "join", textContent: "Join" }) : null)),
    el("a", { className: "friend add", href: "#search" }, el("span", { className: "pic", textContent: "+" }), el("span", { textContent: "Find" })));
}
function renderFriends() {
  const { friends, incoming, outgoing } = state.friends;
  $("friend-list").replaceChildren(...friends.map((f) => person(f,
    el("span", { className: `where${f.online ? " on" : ""}`, textContent: f.online ? gameName(f.placeId) : "Offline" }),
    ...(f.online ? [el("a", { className: "button", href: `/play/${f.placeId}`, textContent: "Join" })] : []),
    chatButton(f.id), action("Unfriend", "unfriend", f.id, true))));
  $("friend-count").textContent = friends.length ? String(friends.length) : "";
  $("friend-empty").hidden = friends.length > 0;
  $("friend-incoming").replaceChildren(...incoming.map((r) => person(r, null, action("Accept", "accept", r.id), action("Decline", "decline", r.id, true))));
  $("friend-incoming-wrap").hidden = !incoming.length;
  $("friend-outgoing").replaceChildren(...outgoing.map((r) => person(r, null, action("Cancel", "cancel", r.id, true))));
  $("friend-outgoing-wrap").hidden = !outgoing.length;
  for (const id of ["friends-badge", "friends-badge-2"]) { $(id).textContent = incoming.length; $(id).hidden = !incoming.length; }
  renderHomeFriends();
}
async function loadMinutes() {
  try {
    const m = await api("/api/minutes");
    $("minutes-count").textContent = Number(m.coins ?? m.minutes ?? 0).toLocaleString();
    $("minutes-chip").hidden = false;
    const rows = (m.top || []).map((r) => el("li", { style: "display:flex;gap:10px;align-items:center" },
      el("img", { className: "headshot", src: headshot(r.userId), alt: "", width: 28, height: 28, loading: "lazy" }),
      el("a", { href: `#profile/${r.userId}`, textContent: r.displayName || r.name, style: "flex:1" }),
      el("b", { textContent: `${Number(r.minutes).toLocaleString()} min` })));
    $("minutes-board").replaceChildren(...(rows.length ? rows : [el("li", { textContent: "Play GOATED(ECH) to get on the board." })]));
  } catch {}
}
async function loadFriends() {
  try { state.friends = await api("/api/friends"); renderFriends(); } catch {}
}
// ---- chat (sitechat.js): direct chats with friends and groups ---------------------------------
const chat = { chats: [], current: null, messages: [], newest: 0, oldest: 0, timer: null, listTimer: null, busy: false, sending: false, groupMax: 10, unread: 0 };
const CHAT_SYS = {
  created: (who) => `${who} made the group`,
  left: (who) => `${who} left the group`,
  added: (who, m) => `${who} added ${m}`,
  removed: (who, m) => `${who} removed ${m}`,
  renamed: (who, _m, msg) => `${who} named the group “${msg.name}”`
};
const chatPeople = () => new Map((chat.current?.members ?? []).concat(...chat.chats.map((c) => c.members)).filter(Boolean).map((p) => [p.id, p]));
function chatTitle(c) {
  if (c.kind === "group") return c.name || c.members.map((p) => p.displayName).join(", ");
  const other = c.members.find((p) => p && p.id !== state.user.id) ?? c.members[0];
  return other?.displayName ?? "Chat";
}
function chatOther(c) { return c.kind === "dm" ? c.members.find((p) => p && p.id !== state.user.id) : null; }
function chatPic(c) {
  const other = chatOther(c);
  if (other) {
    const online = state.friends.friends.find((f) => f.id === other.id)?.online;
    return el("span", { className: "chat-pic" }, el("img", { src: headshot(other.id), alt: "", loading: "lazy" }), online ? el("span", { className: "dot" }) : null);
  }
  return el("span", { className: "chat-pic group", textContent: (chatTitle(c)[0] ?? "#").toUpperCase() });
}
function chatPreview(c) {
  const last = c.last;
  if (!last) return c.kind === "group" ? `${c.members.length} people` : "Say hi!";
  const who = last.userId === state.user.id ? "You" : chatPeople().get(last.userId)?.displayName ?? "Someone";
  if (last.sys) return CHAT_SYS[last.sys]?.(who, chatPeople().get(last.target)?.displayName ?? "someone", last) ?? "";
  return c.kind === "group" || last.userId === state.user.id ? `${who}: ${last.text}` : last.text;
}
function renderChatList() {
  const q = $("chat-search").value.trim().toLowerCase();
  const match = (...words) => !q || words.some((w) => String(w ?? "").toLowerCase().includes(q));
  const chats = chat.chats.filter((c) => match(chatTitle(c), ...c.members.map((p) => p?.name)));
  $("chat-list").replaceChildren(...chats.map((c) => el("a", { className: `chat-row${c.unread ? " unread" : ""}${chat.current?.id === c.id ? " active" : ""}`, href: `#chat/${c.id}` },
    chatPic(c), el("span", { className: "who" }, el("strong", { textContent: chatTitle(c) }), el("span", { textContent: chatPreview(c) })),
    c.unread ? el("span", { className: "count", textContent: c.unread > 99 ? "99+" : String(c.unread) }) : el("span"))));
  $("chat-list-empty").hidden = chat.chats.length > 0;
  // Friends without a direct chat in the list yet (or all of them while searching).
  const dmWith = new Set(chat.chats.filter((c) => c.kind === "dm").map((c) => chatOther(c)?.id));
  const friends = [...state.friends.friends].sort((a, b) => Number(b.online) - Number(a.online) || (a.displayName ?? a.name).localeCompare(b.displayName ?? b.name))
    .filter((f) => (q ? match(f.displayName, f.name) : !dmWith.has(f.id)));
  $("chat-friends").replaceChildren(...friends.map((f) => {
    const row = el("button", { className: "chat-row", type: "button" },
      el("span", { className: "chat-pic" }, el("img", { src: headshot(f.id), alt: "", loading: "lazy" }), f.online ? el("span", { className: "dot" }) : null),
      el("span", { className: "who" }, el("strong", { textContent: f.displayName ?? f.name }), el("span", { textContent: f.online ? `Playing ${gameName(f.placeId)}` : `@${f.name}` })), el("span"));
    row.addEventListener("click", () => chatWith(f.id));
    return row;
  }));
  $("chat-friends-empty").hidden = state.friends.friends.length > 0;
}
function setChatBadge(n) {
  chat.unread = n;
  for (const id of ["chat-badge", "chat-badge-2"]) { $(id).textContent = n > 99 ? "99+" : String(n); $(id).hidden = !n; }
}
async function loadChats() {
  try {
    const data = await api("/api/chat");
    chat.chats = data.chats; chat.groupMax = data.groupMax ?? 10;
    // The chat on screen is read (its read mark may still be on its way).
    const open = !$("chat").hidden && !document.hidden && chat.chats.find((c) => c.id === chat.current?.id);
    if (open) open.unread = 0;
    setChatBadge(chat.chats.reduce((n, c) => n + c.unread, 0));
    if (!$("chat").hidden) renderChatList();
  } catch {}
}
async function pollChatBadge() {
  if (document.hidden || !$("chat").hidden) return;
  try { setChatBadge((await api("/api/chat/unread")).unread); } catch {}
}
/** Opens (making it the first time) the direct chat with a friend. */
async function chatWith(userId) {
  try {
    const { chat: c } = await api("/api/chat/dm", { userId });
    location.hash = `#chat/${c.id}`;
  } catch (error) { toast(error.message); }
}
function openChatPage(arg) {
  clearInterval(chat.listTimer);
  chat.listTimer = setInterval(() => { if (!document.hidden && !$("chat").hidden) loadChats(); }, 8000);
  if (!state.friends.friends.length) loadFriends().then(renderChatList);
  loadChats().then(renderChatList);
  renderChatList();
  const id = Number(arg);
  if (id) openConversation(id);
  else closeConversation();
}
function closeConversation() {
  clearInterval(chat.timer);
  chat.current = null;
  $("chat-convo").hidden = true; $("chat-empty").hidden = false;
  $("chat-shell").classList.remove("open");
  renderChatList();
}
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
const chatTime = (at) => new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
function chatDay(at) {
  const d = new Date(at), today = new Date();
  if (sameDay(at, today)) return "Today";
  if (sameDay(at, today.getTime() - 864e5)) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}
function renderMessages({ keepPlace = false } = {}) {
  const box = $("chat-messages");
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  const fromBottom = box.scrollHeight - box.scrollTop;
  const people = chatPeople();
  const nodes = [];
  if (chat.oldest && chat.hasOlder) {
    const more = el("button", { className: "ghost small-button chat-older", type: "button", textContent: "Older messages" });
    more.addEventListener("click", loadOlder);
    nodes.push(more);
  }
  let prev = null, day = null;
  for (const m of chat.messages) {
    if (!day || !sameDay(day, m.at)) { nodes.push(el("div", { className: "chat-day", textContent: chatDay(m.at) })); prev = null; }
    day = m.at;
    const who = people.get(m.userId) ?? { id: m.userId, name: "deleted", displayName: m.userId === state.user.id ? state.user.displayName : "Someone" };
    if (m.sys) {
      const name = m.userId === state.user.id ? "You" : who.displayName;
      nodes.push(el("div", { className: "chat-sys", textContent: CHAT_SYS[m.sys]?.(name, people.get(m.target)?.displayName ?? "someone", m) ?? "" }));
      prev = null;
      continue;
    }
    const joined = prev && !prev.sys && prev.userId === m.userId && m.at - prev.at < 5 * 60e3 && sameDay(prev.at, m.at);
    if (joined) nodes.push(el("div", { className: "chat-more chat-text", textContent: m.text, title: chatTime(m.at) }));
    else nodes.push(el("div", { className: "chat-msg" },
      el("a", { className: "pic", href: `#profile/${m.userId}` }, el("img", { src: headshot(m.userId), alt: "", loading: "lazy" })),
      el("div", {}, el("div", { className: "meta" }, el("a", { href: `#profile/${m.userId}`, textContent: who.displayName }), el("time", { textContent: chatTime(m.at) })),
        el("div", { className: "chat-text", textContent: m.text }))));
    prev = m;
  }
  if (!chat.messages.length) nodes.push(el("div", { className: "chat-sys", textContent: "No messages yet. Say hi!" }));
  box.replaceChildren(...nodes);
  if (keepPlace) box.scrollTop = box.scrollHeight - fromBottom;
  else if (atBottom || chat.stick) box.scrollTop = box.scrollHeight;
  chat.stick = false;
}
function renderConversationHead() {
  const c = chat.current;
  $("chat-title").textContent = chatTitle(c);
  const other = chatOther(c);
  if (other) {
    const f = state.friends.friends.find((x) => x.id === other.id);
    $("chat-sub").replaceChildren(el("a", { href: `#profile/${other.id}`, textContent: `@${other.name}` }), f?.online ? ` · Playing ${gameName(f.placeId)}` : "");
  } else $("chat-sub").textContent = `${c.members.length} of ${chat.groupMax} people`;
  $("chat-head-pic").replaceChildren(chatPic(c));
  $("chat-info-button").textContent = c.kind === "group" ? "Members" : "Info";
  renderChatInfo();
}
function renderChatInfo() {
  const c = chat.current;
  const group = c.kind === "group";
  $("chat-info-title").textContent = group ? `Members (${c.members.length})` : "Chat";
  $("chat-rename-row").hidden = !(group && c.mine);
  if (group && c.mine && document.activeElement !== $("chat-rename")) $("chat-rename").value = c.name;
  $("chat-members").replaceChildren(...c.members.filter(Boolean).map((p) => {
    const row = el("div", { className: "chat-member" }, el("img", { src: headshot(p.id), alt: "", loading: "lazy" }),
      el("div", { style: "display:grid;min-width:0" }, el("a", { href: `#profile/${p.id}`, textContent: p.displayName }), p.id === c.owner ? el("span", { className: "owner", textContent: "Owner" }) : el("span", { className: "owner", textContent: `@${p.name}` })));
    if (group && c.mine && p.id !== state.user.id) {
      const remove = el("button", { className: "ghost small-button", type: "button", textContent: "Remove" });
      remove.addEventListener("click", () => chatAction("remove", { userId: p.id }));
      row.append(remove);
    } else row.append(el("span"));
    return row;
  }));
  const addable = state.friends.friends.filter((f) => !c.members.some((p) => p?.id === f.id));
  $("chat-add-row").hidden = !(group && c.mine && c.members.length < chat.groupMax && addable.length);
  $("chat-add").replaceChildren(...addable.map((f) => el("option", { value: f.id, textContent: f.displayName ?? f.name })));
  $("chat-leave").textContent = group ? "Leave group" : "Remove from my list";
}
async function chatAction(what, body = {}) {
  const c = chat.current;
  try {
    const answer = await api(`/api/chat/${c.id}/${what}`, body);
    if (what === "leave") { toast(c.kind === "group" ? "You left the group." : "Removed from your list."); location.hash = "#chat"; loadChats(); return; }
    if (answer.chat) { chat.current = answer.chat; renderConversationHead(); }
    await pollConversation();
    loadChats();
  } catch (error) { status("chat-status", error.message, "bad"); }
}
async function openConversation(id) {
  clearInterval(chat.timer);
  const fresh = chat.current?.id !== id;
  if (fresh) { chat.messages = []; chat.newest = 0; chat.oldest = 0; chat.hasOlder = false; $("chat-messages").replaceChildren(); $("chat-info").hidden = true; $("chat-info-button").setAttribute("aria-expanded", "false"); }
  status("chat-status", "");
  try {
    const data = await api(`/api/chat/${id}`);
    chat.current = data.chat;
    chat.messages = data.messages;
    chat.newest = data.messages.at(-1)?.id ?? 0;
    chat.oldest = data.messages[0]?.id ?? 0;
    chat.hasOlder = data.messages.length >= 60;
  } catch (error) { toast(error.message); location.hash = "#chat"; return; }
  $("chat-empty").hidden = true; $("chat-convo").hidden = false;
  $("chat-shell").classList.add("open");
  renderConversationHead();
  chat.stick = true;
  renderMessages();
  markRead();
  renderChatList();
  if (fresh && matchMedia("(min-width: 761px)").matches) $("chat-input").focus();
  chat.timer = setInterval(() => { if (!document.hidden && !$("chat").hidden) pollConversation(); }, 3000);
}
async function pollConversation() {
  const c = chat.current;
  if (!c || chat.busy) return;
  chat.busy = true;
  try {
    const data = await api(`/api/chat/${c.id}?after=${chat.newest}`);
    if (chat.current?.id !== c.id) return;
    const changed = JSON.stringify(data.chat.members) !== JSON.stringify(c.members) || data.chat.name !== c.name || data.chat.owner !== c.owner;
    chat.current = data.chat;
    if (changed) renderConversationHead();
    const known = new Set(chat.messages.map((m) => m.id));
    const added = data.messages.filter((m) => !known.has(m.id));
    if (added.length) {
      chat.messages.push(...added);
      chat.newest = chat.messages.at(-1).id;
      renderMessages();
      markRead();
    }
  } catch (error) {
    // Taken out of a group (or the chat is gone): back to the list.
    if (/No such chat/.test(error.message)) { toast("You're no longer in that chat."); location.hash = "#chat"; loadChats(); }
  } finally { chat.busy = false; }
}
async function loadOlder() {
  const c = chat.current;
  try {
    const data = await api(`/api/chat/${c.id}?before=${chat.oldest}`);
    if (!data.messages.length) { chat.hasOlder = false; renderMessages({ keepPlace: true }); return; }
    chat.messages.unshift(...data.messages);
    chat.oldest = data.messages[0].id;
    chat.hasOlder = data.messages.length >= 60;
    renderMessages({ keepPlace: true });
  } catch (error) { toast(error.message); }
}
function markRead() {
  const c = chat.current;
  if (!c || !chat.newest || document.hidden) return;
  const row = chat.chats.find((x) => x.id === c.id);
  if (row && row.unread) { row.unread = 0; setChatBadge(chat.chats.reduce((n, x) => n + x.unread, 0)); renderChatList(); }
  api(`/api/chat/${c.id}/read`, { id: chat.newest }).catch(() => {});
}
async function sendChat() {
  const input = $("chat-input");
  const text = input.value.trim();
  if (!text || !chat.current || chat.sending) return;
  chat.sending = true; $("chat-send").disabled = true;
  try {
    const { message } = await api(`/api/chat/${chat.current.id}/send`, { text });
    input.value = ""; sizeChatInput();
    status("chat-status", "");
    if (!chat.messages.some((m) => m.id === message.id)) chat.messages.push(message);
    chat.newest = Math.max(chat.newest, message.id);
    chat.stick = true;
    renderMessages();
    loadChats();
  } catch (error) { status("chat-status", error.message, "bad"); }
  finally { chat.sending = false; $("chat-send").disabled = false; input.focus(); }
}
function sizeChatInput() { const t = $("chat-input"); t.style.height = "auto"; t.style.height = `${Math.min(t.scrollHeight + 2, 140)}px`; }
$("chat-compose").addEventListener("submit", (e) => { e.preventDefault(); sendChat(); });
$("chat-input").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing && matchMedia("(pointer: fine)").matches) { e.preventDefault(); sendChat(); } });
$("chat-input").addEventListener("input", sizeChatInput);
$("chat-search").addEventListener("input", renderChatList);
$("chat-back").addEventListener("click", () => { location.hash = "#chat"; });
$("chat-info-button").addEventListener("click", () => { const open = $("chat-info").hidden; $("chat-info").hidden = !open; $("chat-info-button").setAttribute("aria-expanded", String(open)); });
$("chat-rename-save").addEventListener("click", () => chatAction("rename", { name: $("chat-rename").value }));
$("chat-add-button").addEventListener("click", () => chatAction("add", { userId: Number($("chat-add").value) }));
$("chat-leave").addEventListener("click", () => {
  const group = chat.current?.kind === "group";
  if (group && !confirm("Leave this group? You'll need someone in it to add you back.")) return;
  chatAction("leave");
});
document.addEventListener("visibilitychange", () => { if (!document.hidden && !$("chat").hidden && chat.current) { pollConversation(); markRead(); } });
// A new group: up to groupMax - 1 friends.
function renderGroupPick() {
  const picked = [...$("chat-group-pick").querySelectorAll("input:checked")].length;
  $("chat-group-count").textContent = `${picked} of ${chat.groupMax - 1} friends picked`;
  for (const box of $("chat-group-pick").querySelectorAll("input")) box.disabled = !box.checked && picked >= chat.groupMax - 1;
}
$("chat-new-group").addEventListener("click", () => {
  if (!state.friends.friends.length) return toast("Add friends first to make a group.");
  $("chat-group-name").value = ""; status("chat-group-status", "");
  $("chat-group-pick").replaceChildren(...state.friends.friends.map((f) => el("label", {},
    el("input", { type: "checkbox", value: f.id }), el("img", { src: headshot(f.id), alt: "", loading: "lazy" }),
    el("span", {}, el("strong", { textContent: f.displayName ?? f.name }), el("span", { className: "muted small", textContent: ` @${f.name}` })))));
  renderGroupPick();
  $("chat-group-dialog").showModal();
});
$("chat-group-pick").addEventListener("change", renderGroupPick);
$("chat-group-cancel").addEventListener("click", () => $("chat-group-dialog").close());
$("chat-group-create").addEventListener("click", async () => {
  const userIds = [...$("chat-group-pick").querySelectorAll("input:checked")].map((b) => Number(b.value));
  if (!userIds.length) return status("chat-group-status", "Pick at least one friend.", "bad");
  $("chat-group-create").disabled = true;
  try {
    const { chat: c } = await api("/api/chat/group", { name: $("chat-group-name").value, userIds });
    $("chat-group-dialog").close();
    await loadChats();
    location.hash = `#chat/${c.id}`;
  } catch (error) { status("chat-group-status", error.message, "bad"); }
  finally { $("chat-group-create").disabled = false; }
});

// ---- search: people (the site looks them up), games and items (from the lists here) ----
let searchSeq = 0, searchTimer = null;
function relationOf(id) {
  if (id === state.user.id) return "Self";
  if (state.friends.friends.some((f) => f.id === id)) return "Friends";
  if (state.friends.outgoing.some((f) => f.id === id)) return "RequestSent";
  if (state.friends.incoming.some((f) => f.id === id)) return "RequestReceived";
  return "NotFriends";
}
function friendButton(p, after) {
  const relation = relationOf(p.id);
  if (relation === "Self") return null;
  if (relation === "Friends") return el("span", { className: "muted small", textContent: "Friend" });
  if (relation === "RequestSent") return el("span", { className: "muted small", textContent: "Request sent" });
  const button = el("button", { textContent: relation === "RequestReceived" ? "Accept" : "Add friend", type: "button" });
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      state.friends = await api(`/api/friends/${relation === "RequestReceived" ? "accept" : "request"}`, { userId: p.id });
      toast(relationOf(p.id) === "Friends" ? "You are now friends" : "Request sent");
      renderFriends();
      after();
    } catch (error) { toast(error.message); button.disabled = false; }
  });
  return button;
}
function openSearch(query) {
  if ($("search-input").value.trim() !== query) $("search-input").value = query;
  if (document.activeElement !== $("top-search-input")) $("top-search-input").value = query;
  runSearch(query);
  if (!query && matchMedia("(min-width: 761px)").matches) $("search-input").focus();
}
async function runSearch(query) {
  const q = query.trim().toLowerCase();
  const seq = ++searchSeq;
  const has = (text) => String(text ?? "").toLowerCase().includes(q);
  const games = q ? state.games.filter((g) => has(g.name) || has(g.genre)) : [];
  $("search-games").replaceChildren(...games.map(gameCard));
  $("search-games-wrap").hidden = !games.length;
  let people = [];
  if (q) {
    try { people = (await api(`/api/search?q=${encodeURIComponent(q)}`)).people ?? []; } catch {}
    if (seq !== searchSeq) return;
  }
  const draw = () => $("search-people").replaceChildren(...people.map((p) => person(p, null, friendButton(p, draw))));
  draw();
  $("search-people-wrap").hidden = !people.length;
  const nothing = !people.length && !games.length;
  $("search-empty").hidden = !nothing;
  $("search-empty").textContent = q ? "Nothing found" : "Type a name or a game";
}
function searchFor(query) {
  const hash = `#search/${encodeURIComponent(query.trim())}`;
  $("top-search-input").value = query.trim();
  if (location.hash.startsWith("#search")) { history.replaceState(null, "", hash); runSearch(query); }
  else location.hash = hash;
}
$("search-input").addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => searchFor($("search-input").value), 250); });
$("search-form").addEventListener("submit", (e) => { e.preventDefault(); clearTimeout(searchTimer); searchFor($("search-input").value); $("search-input").blur(); });
$("top-search").addEventListener("submit", (e) => { e.preventDefault(); location.hash = `#search/${encodeURIComponent($("top-search-input").value.trim())}`; $("top-search-input").blur(); });

// ---- profiles --------------------------------------------------------------------------
let profileSeq = 0, profileScene = null, profileYaw = null;
async function drawProfile(quick = false) {
  if (!profileScene) return;
  const seq = profileSeq;
  if (profileView) {
    if (await profileView.show(profileScene) && seq === profileSeq) $("profile-canvas").style.background = "";
    return;
  }
  const canvas = await renderAvatar(profileScene, { size: quick ? 210 : 420, view: "body", yaw: profileYaw });
  if (seq !== profileSeq) return;
  const target = $("profile-canvas").getContext("2d");
  target.clearRect(0, 0, 420, 420);
  target.drawImage(canvas, 0, 0, 420, 420);
}
const profileTurn = (by) => { profileYaw = ((profileYaw ?? -22) + by + 540) % 360 - 180; drawProfile(true); clearTimeout(profileTurn.timer); profileTurn.timer = setTimeout(() => drawProfile(), 250); };
turning("profile-viewer", profileView, profileTurn, "profile-turn-left", "profile-turn-right");

async function loadProfile(who) {
  const seq = ++profileSeq;
  profileScene = null; profileYaw = null;
  status("profile-status", "");
  let data;
  try { data = await api(`/api/profile/${encodeURIComponent(who)}`); }
  catch (error) {
    if (seq !== profileSeq) return;
    $("profile-name").textContent = "Not found";
    for (const id of ["profile-username", "profile-facts", "profile-bio", "profile-actions", "profile-items", "profile-friends", "profile-friend-count"]) $(id).replaceChildren();
    $("profile-items-wrap").hidden = true; $("profile-friends-note").hidden = true;
    if (profileView) { profileView.clear(); $("profile-canvas").style.background = ""; }
    else $("profile-canvas").getContext("2d").clearRect(0, 0, 420, 420);
    status("profile-status", error.message, "bad");
    return;
  }
  if (seq !== profileSeq) return;
  state.viewed = data;
  renderProfile();
  // The saved picture first, then the live avatar.
  const pictureUrl = `/tr/180DAY-local-avatar-${data.user.id}-${data.thumbs ?? state.thumbs}/352/352/Avatar/Png/noFilter`;
  if (profileView) {
    profileView.clear();
    $("profile-canvas").style.background = `url("${pictureUrl}") center / contain no-repeat`;
  } else {
    const context = $("profile-canvas").getContext("2d");
    context.clearRect(0, 0, 420, 420);
    const picture = new Image();
    picture.onload = () => { if (seq === profileSeq && !profileScene) context.drawImage(picture, 0, 0, 420, 420); };
    picture.src = pictureUrl;
  }
  try {
    const scene = await api(`/api/profile/${data.user.id}/scene`);
    if (seq !== profileSeq) return;
    profileScene = scene;
    await drawProfile();
  } catch {}
}
function renderProfile() {
  const { user, profile, wearing, presence, relation, friends, friendCount } = state.viewed;
  $("profile-name").replaceChildren(nameNode(user));
  $("profile-username").textContent = `@${user.name}`;
  $("profile-headshot").src = `/tr/180DAY-local-headshot-${user.id}-${state.viewed.thumbs ?? state.thumbs}/150/150/AvatarHeadshot/Png/noFilter`;
  $("profile-presence").hidden = !presence.online;
  $("profile-presence").title = presence.online ? `Playing ${gameName(presence.placeId)}` : "";
  const facts = [];
  if (presence.online) facts.push(el("span", { className: "fact on", textContent: `Playing ${gameName(presence.placeId)}` }));
  if (profile.age) facts.push(el("span", { className: "fact", textContent: `Age ${profile.age}` }));
  if (profile.freeUse) facts.push(el("span", { className: "fact on", textContent: "Free use" }));
  if (profile.gender) facts.push(el("span", { className: "fact", textContent: profile.gender }));
  if (profile.preference) facts.push(el("span", { className: "fact", textContent: profile.preference }));
  $("profile-facts").replaceChildren(...facts);
  // The counts under the header (Roblox: Friends, Followers, Following; here Friends and when they joined).
  const joined = profile.created ? new Date(profile.created) : null;
  const stats = [];
  if (friendCount !== null) stats.push(el("a", { className: "pf-stat", href: "#friends-of-profile", textContent: `${friendCount} Friend${friendCount === 1 ? "" : "s"}` }));
  if (joined && !Number.isNaN(joined.getTime())) stats.push(el("span", { className: "pf-stat", textContent: `Joined ${joined.toLocaleDateString(undefined, { year: "numeric", month: "short" })}` }));
  stats.push(el("span", { className: "pf-stat", textContent: `${wearing.length} item${wearing.length === 1 ? "" : "s"} worn` }));
  for (const s of stats) if (s.tagName === "A") s.addEventListener("click", (e) => { e.preventDefault(); $("profile-friends").scrollIntoView({ behavior: "smooth", block: "center" }); });
  $("profile-stats").replaceChildren(...stats);
  $("profile-bio").textContent = profile.bio;
  $("profile-bio").hidden = !profile.bio;
  $("profile-bio-empty").hidden = Boolean(profile.bio);

  // What the viewer can do.
  const act = (label, path, ghost = false) => {
    const button = el("button", { textContent: label, className: ghost ? "ghost" : "", type: "button" });
    button.addEventListener("click", async () => {
      button.disabled = true;
      try { state.friends = await api(`/api/friends/${path}`, { userId: user.id }); renderFriends(); await loadProfile(String(user.id)); }
      catch (error) { status("profile-status", error.message, "bad"); button.disabled = false; }
    });
    return button;
  };
  const actions = [];
  if (presence.online && relation !== "Self") actions.push(el("a", { className: "button", href: `/play/${presence.placeId}`, textContent: "Join" }));
  if (relation === "Self") actions.push(el("a", { className: "button ghost", href: "#settings", textContent: "Edit profile" }), el("a", { className: "button ghost", href: "#avatar", textContent: "Edit avatar" }));
  else if (relation === "Friends") {
    const message = el("button", { textContent: "Message", type: "button" });
    message.addEventListener("click", () => chatWith(user.id));
    actions.push(message, act("Unfriend", "unfriend", true));
  }
  else if (relation === "RequestSent") actions.push(act("Cancel request", "cancel", true));
  else if (relation === "RequestReceived") actions.push(act("Accept", "accept"), act("Decline", "decline", true));
  else actions.push(act("Add friend", "request"));
  // Staff can redraw a player's picture from their current avatar (it is drawn in the owner's browser, so it can be stale).
  if (state.user.admin && relation !== "Self") {
    const redraw = el("button", { textContent: "Refresh picture", className: "ghost", type: "button" });
    redraw.addEventListener("click", async () => {
      redraw.disabled = true;
      try {
        const scene = await api(`/api/profile/${user.id}/scene`);
        const [head, body] = await Promise.all([renderAvatar(scene, { size: 150, view: "head" }), renderAvatar(scene, { size: 352, view: "body" })]);
        await api(`/api/avatar/thumbnails/${user.id}`, { headshot: head.toDataURL("image/png"), avatar: body.toDataURL("image/png") });
        await loadProfile(String(user.id));
        $("profile-headshot").src = head.toDataURL("image/png");
        status("profile-status", "Picture refreshed.", "ok");
      } catch (error) { status("profile-status", error.message, "bad"); }
      redraw.disabled = false;
    });
    actions.push(redraw);
  }
  $("profile-actions").replaceChildren(...actions);

  // Worn items, so they can be added and tried on.
  const cards = wearing.map((w) => itemCard(state.byId.get(w.id) ?? { ...w, price: 0 }));
  $("profile-items").replaceChildren(...cards);
  $("profile-items-wrap").hidden = !cards.length;

  $("profile-friend-count").textContent = friendCount === null ? "" : `(${friendCount})`;
  // Friends as round pictures with their names, as on Roblox; a green dot when they are in a game.
  $("profile-friends").replaceChildren(...(friends ?? []).map((f) => el("a", { className: "pf-friend", href: `#profile/${f.id}`, title: f.online ? `Playing ${gameName(f.placeId)}` : f.displayName ?? f.name },
    el("span", { className: "pf-friend-pic" }, el("img", { src: headshot(f.id), alt: "", loading: "lazy", width: 84, height: 84 }), ...(f.online ? [el("span", { className: "pf-presence" })] : [])),
    el("span", { className: "pf-friend-name", textContent: f.displayName ?? f.name }),
    el("span", { className: "muted small", textContent: f.online ? gameName(f.placeId) : `@${f.name}` }))));
  $("profile-friends-note").hidden = friends !== null && friends.length > 0;
  $("profile-friends-note").textContent = friends === null ? "This friends list is private" : "No friends yet";
}

// ---- settings --------------------------------------------------------------------------
$("settings-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("settings-save").disabled = true;
  try {
    state.user = { ...state.user, ...(await api("/api/account/settings", { displayName: $("settings-display").value })).user };
    renderAll();
    status("settings-status", "Saved", "ok");
  } catch (error) { status("settings-status", error.message, "bad"); }
  finally { $("settings-save").disabled = false; }
});
// A new username: once a day (website/src/accounts.js changeUsername). The owner's account keeps its own.
function usernameLock() {
  const me = state.user, owner = String(me.name).toLowerCase() === "reggie" && me.admin;
  const wait = Number(me.renameAt) > Date.now() ? Number(me.renameAt) : 0;
  $("username-form").hidden = Boolean(owner);
  $("username-save").disabled = Boolean(wait);
  $("username-save").title = wait ? `You can change it again at ${new Date(wait).toLocaleString()}` : "";
  if (wait && !$("username-status").textContent) status("username-status", `Changed recently: you can change it again at ${new Date(wait).toLocaleString()}.`, "");
}
$("username-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("settings-new-username").value.trim();
  if (name === state.user.name) return status("username-status", "That is already your username.", "bad");
  if (!confirm(`Change your username from @${state.user.name} to @${name}?\n\nYou can't change it again for a day, and @${state.user.name} becomes free for anyone to take.`)) return;
  $("username-save").disabled = true;
  try {
    state.user = { ...state.user, ...(await api("/api/account/username", { username: name })).user };
    status("username-status", `Your username is now @${state.user.name}`, "ok");
    renderAll();
  } catch (error) { status("username-status", error.message, "bad"); usernameLock(); }
});
$("profile-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("profile-save").disabled = true;
  try {
    const result = await api("/api/account/profile", { bio: $("profile-bio-input").value, age: $("profile-age-input").value.trim() === "" ? null : Number($("profile-age-input").value), gender: $("profile-gender-input").value || null, friendsPublic: $("profile-friends-public").checked,
      ...(state.user.freeUseOk && (Number(state.myProfile.age) >= 18 || Number($("profile-age-input").value) >= 18) ? { preference: $("profile-preference-input").value || null } : {}),
      ...(state.user.freeUseOk ? { freeUse: $("profile-free-use").checked } : {}) });
    state.myProfile = result.profile;
    if (result.freeUseOk !== undefined) state.user.freeUseOk = result.freeUseOk;
    fillProfileForm();
    status("profile-form-status", "Saved", "ok");
  } catch (error) { status("profile-form-status", error.message, "bad"); }
  finally { $("profile-save").disabled = false; }
});
function fillProfileForm() {
  $("profile-bio-input").value = state.myProfile.bio ?? "";
  $("profile-age-input").value = state.myProfile.age ?? "";
  $("profile-gender-input").value = state.myProfile.gender ?? "";
  // Top / Switch / Bottom: shown to whoever may have free use (on the name tag in games that have them).
  $("preference-row").hidden = !(state.user?.freeUseOk && Number(state.myProfile.age) >= 18); // free use's check, and 18 or over
  $("profile-preference-input").value = state.myProfile.preference ?? "";
  $("profile-friends-public").checked = Boolean(state.myProfile.friendsPublic);
  // Free use is for adults (18 and over): nobody else sees the switch.
  $("free-use-row").hidden = !state.user?.freeUseOk;
  $("profile-free-use").checked = Boolean(state.myProfile.freeUse);
}
$("password-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target;
  $("password-save").disabled = true;
  try {
    state.user = { ...state.user, mustChange: false, ...(await api("/api/account/password", { current: form.current.value, password: form.password.value })).user };
    form.reset();
    renderAll();
    status("password-status", "Password changed", "ok");
  } catch (error) { status("password-status", error.message, "bad"); }
  finally { $("password-save").disabled = false; }
});

// ---- age check for 18+ games (website/src/age.js, Stripe Identity) ------------------------
const AGE_ERRORS = {
  abandoned: "you left before it was finished", consent_declined: "consent was declined", document_expired: "the ID has expired",
  document_type_not_supported: "that kind of ID isn't accepted", document_unverified_other: "the ID couldn't be verified",
  selfie_face_mismatch: "the selfie didn't match the ID", selfie_document_missing_photo: "the ID has no photo",
  selfie_manipulated: "the selfie couldn't be used", selfie_unverified_other: "the selfie couldn't be verified",
  device_not_supported: "this device can't take the photos", country_not_supported: "IDs from that country aren't supported"
};
let agePoll = null;
async function loadAge(check = false) {
  clearTimeout(agePoll);
  try { state.age = await api(check ? "/api/age/check" : "/api/age", check ? {} : undefined); }
  catch (error) { if (check) status("age-status", error.message, "bad"); state.age ??= null; }
  // The PC's own portal has no age checks (18+ games are joined on the site).
  // Not set up on this site (no Stripe keys): nothing to show in Settings.
  if (!state.age || (!state.age.available && !state.age.verified && !state.age.pending)) { $("age-card").hidden = true; return; }
  const was = state.user.ageVerified;
  state.user.ageVerified = state.age.verified;
  renderAge();
  if (state.age.verified && !was) { toast("Age verified: 18+ games are open to you"); loadGames().then(renderAll).catch(() => {}); }
  // Stripe takes a minute or two after the photos: ask again meanwhile.
  if (state.age.pending?.status === "processing" && !$("settings").hidden) agePoll = setTimeout(() => loadAge(true), 5000);
}
function renderAge() {
  const a = state.age;
  $("age-card").hidden = false;
  let text;
  if (a.verified) text = `Verified as an adult${a.at ? ` on ${new Date(a.at).toLocaleDateString()}` : ""}. 18+ games are open to you.`;
  else if (a.blockedUntil) text = "The check showed an age under 18, so 18+ games stay closed for this account.";
  else if (!a.available) text = "Age checks aren't set up on this site yet.";
  else if (a.pending?.status === "processing") text = "Stripe is checking your ID and selfie. This usually takes a minute or two.";
  else if (a.pending?.error) text = `The last attempt didn't go through: ${AGE_ERRORS[a.pending.error] ?? a.pending.error.replace(/_/g, " ")}. You can try again.`;
  else if (a.result === "no-dob") text = "That ID didn't show a date of birth. Try another document.";
  else if (a.pending) text = "You started a check but didn't finish it.";
  else text = "Not verified.";
  $("age-state").textContent = text + (a.test && !a.verified ? " (Stripe test mode: no real check.)" : "");
  $("age-state").className = a.verified ? "ok" : "";
  $("age-start").hidden = a.verified || Boolean(a.blockedUntil) || !a.available || a.pending?.status === "processing";
  $("age-start").textContent = a.pending ? "Start again" : "Verify my age";
  $("age-refresh").hidden = !a.pending;
  $("age-actions").hidden = $("age-start").hidden && $("age-refresh").hidden;
}
$("age-start").addEventListener("click", async () => {
  $("age-start").disabled = true;
  status("age-status", "Opening Stripe…");
  try { location.href = (await api("/api/age/start", {})).url; }
  catch (error) { status("age-status", error.message, "bad"); $("age-start").disabled = false; }
});
$("age-refresh").addEventListener("click", () => { status("age-status", ""); loadAge(true); });

// ---- the avatar page's hat search and import ------------------------------------------------
const HAT_TYPES = new Set([8, 41, 42, 43, 44, 45, 46, 47]);
const hats = { query: "", site: [], found: [], next: null, seq: 0, timer: 0 };
/** What the search shows: the site's own matching items first (added at once), then Roblox's. */
function hatResults() {
  const shown = new Map();
  for (const item of [...hats.site, ...hats.found]) if (!shown.has(item.id)) {
    const stored = state.byId.get(item.id);
    shown.set(item.id, stored ? { ...stored, thumb: stored.thumb ?? item.thumb } : item); // (the site's own picture comes a little after an import)
  }
  return [...shown.values()];
}
const renderHats = () => $("hat-items").replaceChildren(...hatResults().map((i) => itemCard(i, "hats")));
async function searchHats(more = false) {
  clearTimeout(hats.timer);
  const query = $("hat-search").value.trim();
  if (query.length < 2) { closeHats(false); return; }
  if (!more && query === hats.query && !$("hat-status").classList.contains("bad")) return; // (typed, then Enter: shown or on its way already)
  const seq = ++hats.seq;
  if (!more) {
    const q = query.toLowerCase();
    Object.assign(hats, { query, found: [], next: null, site: state.items.filter((i) => HAT_TYPES.has(i.assetTypeId) && i.name.toLowerCase().includes(q)).slice(0, 12) });
    $("hat-results").hidden = false; $("my-items").hidden = true;
    renderHats();
  }
  $("hat-more").disabled = true; $("hat-more").hidden = !more;
  status("hat-status", more ? "" : "Searching…");
  try {
    const { items, next } = await api(`/api/avatar/hats?q=${encodeURIComponent(hats.query)}${more ? `&cursor=${encodeURIComponent(hats.next)}` : ""}`);
    if (seq !== hats.seq) return;
    hats.found.push(...items); hats.next = next;
    renderHats();
    status("hat-status", hatResults().length ? "" : "Nothing found");
  } catch (error) { if (seq === hats.seq) status("hat-status", error.message, "bad"); }
  if (seq === hats.seq) { $("hat-more").disabled = false; $("hat-more").hidden = !hats.next; }
}
function closeHats(clear = true) {
  clearTimeout(hats.timer);
  hats.seq++;
  Object.assign(hats, { query: "", site: [], found: [], next: null });
  if (clear) $("hat-search").value = "";
  $("hat-results").hidden = true; $("my-items").hidden = false;
  $("hat-items").replaceChildren();
}
$("hat-search").addEventListener("input", () => { clearTimeout(hats.timer); hats.timer = setTimeout(() => searchHats(), 600); });
$("hat-form").addEventListener("submit", (e) => { e.preventDefault(); searchHats(); });
$("hat-close").addEventListener("click", () => closeHats());
$("hat-more").addEventListener("click", () => searchHats(true));

/** Imports an item or a bundle from Roblox into the account's items: the API's answer. */
async function importItem(assetId) {
  const result = await api("/api/catalog/import", { assetId });
  await loadItems();
  if (result.avatar?.owned) state.avatar.owned = result.avatar.owned;
  return result;
}
// One at a time: each answer carries the whole list of the account's items.
let adding = Promise.resolve();
/** A search result's Add or Wear: imported first if the site doesn't have it. */
function addHat(item, wear, buttons) {
  for (const b of buttons) b.disabled = true;
  buttons[wear ? 0 : 1].textContent = "Adding…";
  adding = adding.then(async () => {
    try {
      if (!owns(item)) {
        if (state.byId.has(item.id)) state.avatar.owned = (await api("/api/inventory/add", { assetId: item.id })).avatar.owned;
        else await importItem(item.id);
      }
      const now = state.byId.get(item.id);
      if (wear && now && !state.avatar.assets.includes(item.id)) toggleWear(now); else renderAll();
      toast(wear ? `Wearing ${item.name}` : `Added ${item.name} to your items`);
    } catch (error) { toast(error.message); renderHats(); }
  });
}
$("import-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("import-button").disabled = true;
  status("import-status", "Importing…");
  try {
    const { item, items, bundle } = await importItem($("import-id").value.trim());
    status("import-status", items?.length > 1 ? `Added ${items.length} items${bundle ? ` from ${bundle}` : ""} to your items: ${items.map((i) => i.name).join(", ")}` : `Added ${item.name} to your items`, "ok");
    $("import-id").value = "";
    closeHats();
    state.wardrobeFilter = "All"; // (so what was added is on screen)
    renderAll();
  } catch (error) { status("import-status", error.message, "bad"); }
  finally { $("import-button").disabled = false; }
});

// ---- admin: its page and code come from the Worker, for the admin only ---------------------
let adminPanel = null;
async function openAdmin() {
  let section = document.getElementById("admin");
  if (!section) { section = el("section", { id: "admin", className: "page" }); $("main").append(section); }
  section.hidden = false;
  try {
    if (!adminPanel) adminPanel = (await import("/api/admin/panel.js")).mount({ section, $, el, api, status, toast, state, headshot, nameNode, loadGames });
    adminPanel.load();
  } catch (error) { toast("The admin panel did not load."); }
}

/** Settings' Discord card (website/src/discord.js): shown once Discord is set up on the site. */
function renderDiscordCard() {
  const d = state.discord;
  $("discord-card").hidden = !d?.available;
  if (!d?.available) return;
  $("discord-card-state").textContent = d.linked
    ? `Connected: ${d.linked.username}.`
    : d.required ? "Connect your Discord account to play games." : "Connect your Discord account.";
  $("discord-connect").textContent = d.linked ? "Connect another Discord account" : "Connect Discord";
}

/** Starts the site for the signed-in account `me` (the answer of /api/auth/me). */
/**
 * Every account says its age before it can use the site: until it has one, only this screen shows
 * (the Worker also refuses a join without it, so skipping the screen gets nobody into a game).
 * Resolves with the saved profile.
 */
function askAge() {
  return new Promise((resolve) => {
    $("auth").hidden = true;
    $("age-gate").hidden = false;
    document.body.classList.add("gated");
    $("age-gate-age").focus();
    $("age-gate-logout").addEventListener("click", async () => { await api("/api/auth/logout", {}).catch(() => {}); location.hash = ""; location.reload(); });
    $("age-gate-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const age = Number($("age-gate-age").value);
      if (!Number.isInteger(age) || age < 16) return status("age-gate-status", "This site is for people 16 and over.", "bad");
      $("age-gate-save").disabled = true;
      try {
        const result = await api("/api/account/profile", { age, gender: $("age-gate-gender").value || null });
        $("age-gate").hidden = true;
        document.body.classList.remove("gated");
        resolve(result.profile);
      } catch (error) { status("age-gate-status", error.message, "bad"); $("age-gate-save").disabled = false; }
    });
  });
}

/**
 * Linking Discord is required (website/src/discord.js) and this account hasn't: like the age question, only this shows until
 * it does (the Worker refuses the join anyway). Connect goes to Discord, which sends the browser back to the site; the page then
 * starts over and the gate stays away once linked. What came back (a refusal) is said on the gate.
 */
function askDiscord() {
  $("auth").hidden = true;
  $("discord-gate").hidden = false;
  document.body.classList.add("gated");
  const result = new URLSearchParams((location.hash.split("?")[1] ?? "")).get("discord");
  const said = { taken: "That Discord account is already linked to another account. Connect your own.", cancelled: "Discord wasn't connected. Connect it to carry on.",
    failed: "Discord couldn't be connected. Try again.", "not-set-up": "Discord isn't set up on the site yet." }[result];
  if (said) status("discord-gate-status", said, "bad");
  $("discord-gate-logout").addEventListener("click", async () => { await api("/api/auth/logout", {}).catch(() => {}); location.hash = ""; location.reload(); });
}

export async function run(me) {
  // (the config, the items and the game list are asked at the same time: they were asked one after the other, a round trip each)
  const configAnswer = api("/api/config").catch(() => ({}));
  const firstLoads = Promise.all([loadItems(), loadGames()]);
  firstLoads.catch(() => {});
  state.config = { ...state.config, ...(await configAnswer) };
  state.user = me.user;
  state.discord = me.discord ?? null;
  renderDiscordCard();
  state.avatar = me.avatar;
  state.myProfile = { ...state.myProfile, ...(me.profile ?? {}) };
  if (!state.myProfile.age) state.myProfile = { ...state.myProfile, ...(await askAge()) };
  if (state.discord?.required) askDiscord();
  fillProfileForm();
  $("auth").hidden = true; $("top").hidden = false; $("bottom").hidden = false;
  for (const id of ["me-icon", "home-icon", "settings-icon"]) $(id).src = headshot(me.user.id);
  for (const id of ["home-games", "games-list"]) $(id).replaceChildren(el("div", { className: "skeleton" }), el("div", { className: "skeleton" }));
  await firstLoads.catch(() => Promise.all([loadItems(), loadGames()])); // (refused before the age was given: asked again)
  $("performance-on").checked = perfOn();
  renderAll();
  route();
  loadOutfits();
  loadFriends();
  setInterval(loadFriends, 15000);
  loadMinutes();
  setInterval(() => { if (!document.hidden) loadMinutes(); }, 60000);
  loadChats();
  setInterval(pollChatBadge, 20000);
  setInterval(() => loadGames().then(() => { $("home-games").replaceChildren(...state.games.slice(0, 4).map(gameCard)); $("games-list").replaceChildren(...state.games.map(gameCard)); }).catch(() => {}), 30000);
  // Names and pictures of new items arrive in the background: refresh once.
  if (state.items.some((i) => !i.thumb)) setTimeout(() => loadItems().then(renderAll), 6000);
}
