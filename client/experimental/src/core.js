// Roblox's own menus, made here: the top bar, the Roblox menu, the player
// list, the chat, the backpack, the health bar and proximity prompts.
import { urlOf } from "./assets.js";
import { Val } from "./api.js";
import { icon } from "./icons.js";
import { Menu, fullscreen as full } from "./menu.js";
import { Friends, UNKNOWN, STRANGER, FRIEND, SENT, RECEIVED } from "./friends.js";
import { glide, tween, still, SINE_IN_OUT } from "./move.js";
import { rich } from "./text.js";

const el = (tag, className = "", text = "") => { const e = document.createElement(tag); if (className) e.className = className; if (text) e.textContent = text; return e; };
const CREATOR = 1; // the account the places belong to, as the full client is told (server/gameserver/join.mjs)
const [LIST, HEALTH, BACKPACK, CHAT, ALL] = [0, 1, 2, 3, 4]; // Enum.CoreGuiType
const NAME_COLOURS = ["#fd2943", "#01a2ff", "#02b857", "#6b327c", "#da8541", "#f5cd30", "#e8bac8", "#d7c59a"];
function nameColour(name) { let v = 0; for (let i = 0; i < name.length; i++) { const c = name.charCodeAt(i); let r = name.length - i; if (name.length % 2 === 1) r -= 1; v += r % 4 >= 2 ? -c : c; } return NAME_COLOURS[((v % 8) + 8) % 8]; }
// A press on the friend button of a player, by what they are to you now: words and sign.
const FRIENDLY = { [STRANGER]: ["Send Friend Request", "befriend"], [FRIEND]: ["Unfriend", "unfriend"], [SENT]: ["Cancel Request", "asked"], [RECEIVED]: ["Accept", "befriend"] };
const picture = (id) => { const e = el("img"); e.src = `/lite/thumb?type=AvatarHeadShot&id=${id}`; e.onerror = () => { e.style.visibility = "hidden"; }; return e; };
const KEY_NAMES = { 32: "Space", 13: "Enter" };

/** A number as Roblox's list writes it: 12,345, from seven digits on 1.2M. */
export function written(v) {
  if (v === undefined || v === null) return "-";
  if (typeof v !== "number") return String(v);
  const text = String(Math.abs(v) < 1e21 ? v : v.toExponential(2));
  if (text.length >= 7 && Math.abs(v) >= 1e3) for (const [n, unit] of [[1e12, "T"], [1e9, "B"], [1e6, "M"], [1e3, "K"]]) if (Math.abs(v) >= n) { const x = Math.trunc((v / n) * 10) / 10; return `${x}${unit}`; }
  return v.toLocaleString("en-US", { maximumFractionDigits: 3 });
}

export class Core {
  constructor(root, stage) {
    this.root = root; this.stage = stage; this.on = [true, true, true, true]; this.values = new Map();
    this.unread = 0; this.lines = []; this.channel = null; this.muted = new Set(JSON.parse(localStorage.getItem("lite-muted") ?? "[]"));
    this.friends = new Friends((...change) => this.befriended(...change), (words) => this.note("Friends", words, 5)); this.toShow = []; this.whose = 0;
    root.innerHTML = `
      <div class="bar" data-ui><button class="logo" title="Menu"></button><div class="pill"><button class="moreb" title="More"></button><button class="chatb" title="Chat"></button></div></div>
      <div class="more" data-ui hidden><button class="listb"><span>Leaderboard</span></button><button class="setb"><span>Settings</span></button><button class="fullb"><span>Fullscreen</span></button></div>
      <div class="players" data-ui><div class="head"></div><div class="rows"></div></div><div class="who" data-ui hidden></div>
      <div class="chat" data-ui><div class="tabs"></div><div class="lines"></div><form><input maxlength="200" placeholder="To chat click here or press / key" autocomplete="off" enterkeyhint="send"><button class="send" title="Send">➤</button></form></div>
      <div class="pack" data-ui></div><div class="health"><i></i></div><div class="prompts"></div><div class="notes"></div><div class="dialog" data-ui hidden></div>
      <pre class="stats" hidden></pre><div class="menu"></div>`;
    const q = (s) => root.querySelector(s);
    this.e = { bar: q(".bar"), players: q(".players"), rows: q(".players .rows"), head: q(".players .head"), chat: q(".chat"), tabs: q(".tabs"), lines: q(".lines"), form: q("form"), input: q("form input"), pack: q(".pack"), health: q(".health"), prompts: q(".prompts"), notes: q(".notes"), menu: q(".menu"), stats: q("pre.stats"), chatb: q(".chatb"), listb: q(".listb"), more: q(".more"), moreb: q(".moreb"), who: q(".who"), dialog: q(".dialog") };
    this.esc = new Menu(this.e.menu, this, () => { location.href = "/#games"; }); q(".logo").onclick = () => this.menu();
    const { e } = this;
    e.moreb.append(icon("menu", 24)); q(".setb").prepend(icon("gear", 20)); q(".fullb").prepend(icon("full", 20));
    e.moreb.onclick = () => { e.more.hidden = !e.more.hidden; e.moreb.classList.toggle("open", !e.more.hidden); }; const less = () => { e.more.hidden = true; e.moreb.classList.remove("open"); };
    addEventListener("pointerdown", (d) => { if (!e.more.hidden && !e.more.contains(d.target) && !e.moreb.contains(d.target)) less(); if (this.whose && !e.who.contains(d.target) && !e.players.contains(d.target)) this.about(0); }, true);
    q(".setb").onclick = () => { less(); this.settings(); }; q(".fullb").onclick = () => { less(); full(); };
    e.listb.onclick = () => { less(); this.toggle("players"); }; this.e.chatb.onclick = () => this.toggle("chat");
    this.e.form.onsubmit = (e) => { e.preventDefault(); const text = this.e.input.value.trim(); this.e.input.value = ""; this.e.input.blur(); if (text) this.say(text); };
    this.e.input.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Escape") this.e.input.blur(); });
    this.e.input.addEventListener("focus", () => { this.open.chat = true; this.show(); });
    // Open from the start, unless the screen is a phone's held upright: no room there. Closed or opened by hand, it stays so, next time too.
    const kept = localStorage.getItem("lite-board");
    this.open = { players: kept ? kept === "1" : !(stage.touch && Math.min(innerWidth, screen.width) < 640),
      chat: !stage.touch };
    e.players.hidden = true; this.show();
  }
  // ---- StarterGui:SetCoreGuiEnabled, SetCore ----
  enable(type, on) { if (type === ALL) this.on.fill(on); else if (type < 4) this.on[type] = on; this.show(); }
  /** Whether Roblox's own chat is on: muting is for that one (a game with its own chat has its own way). */
  get chats() { return this.on[CHAT]; }
  enabled(type) { return type === ALL ? this.on.every(Boolean) : this.on[type] ?? false; }
  set(name, v) {
    this.values.set(name, v);
    if (name === "TopbarEnabled") this.show();
    else if (name === "SendNotification") this.note(v?.Title ?? "", v?.Text ?? "", v?.Duration ?? 5, v);
    else if (name === "ChatMakeSystemMessage") this.line({ text: v?.Text ?? "", colour: v?.Color instanceof Val ? `rgb(${v.Color.v.map((c) => Math.round(c * 255))})` : null });
    else if (name === "PromptSendFriendRequest" || name === "PromptUnfriend") this.askFriend(v, name === "PromptUnfriend");
    else if (name === "ChatActive") { this.open.chat = v === true; this.show(); }
  }
  get(name) { return name === "ChatActive" ? this.open.chat && this.on[CHAT] : this.values.get(name) ?? null; }
  toggle(what) { this.open[what] = !this.open[what]; if (what === "players") localStorage.setItem("lite-board", this.open.players ? "1" : "0"); if (what === "chat" && this.open.chat) this.unread = 0; this.show(); }
  show() {
    const { e } = this, up = this.stage.ready;
    e.bar.hidden = this.values.get("TopbarEnabled") === false;
    this.board(up && this.on[LIST] && this.open.players); if (up && !this.asked) { this.asked = true; this.boardOn ??= false; this.friends.load().then(() => { if (this.esc.open && this.esc.tab === "people") this.esc.draw(); }); } e.listb.hidden = !this.on[LIST]; e.chatb.hidden = !this.on[CHAT];
    for (const [b, on, a, z, size] of [[e.chatb, this.open.chat && !this.esc?.open, "chatOn", "chat", 24], [e.listb, this.open.players, "boardOn", "board", 20]]) if (b.dataset.on !== String(on)) { b.dataset.on = on; b.querySelector(".icon")?.remove(); b.prepend(icon(on ? a : z, size)); }
    this.stage.gui.barEnd = this.on[CHAT] ? 146 : 106;
    e.chat.hidden = !up || !this.on[CHAT] || !this.open.chat; e.pack.hidden = !this.on[BACKPACK];
    e.chatb.dataset.n = this.unread && !this.open.chat ? this.unread : ""; e.chatb.classList.toggle("open", this.open.chat && !this.esc?.open); e.listb.classList.toggle("open", this.open.players);
    this.listKey = null; if (up && this.stage.options.stats && !this.statsAt) this.stats();
  }
  /** The player list, open or not. As Roblox's: it comes in from a fifth of its width to the right, and leaves to the right; not when the game starts. */
  board(on) {
    const e = this.e.players;
    if (on === Boolean(this.boardOn)) return;
    const first = this.boardOn === undefined; this.boardOn = on;
    if (!on) this.about(0);
    if (on) { e.hidden = false; this.listKey = null; this.list(); if (!first) glide(e, 0.2, 0, 7); } else if (!first) glide(e, 0, 1.1, 7, () => { e.hidden = !this.boardOn; });
  }
  /** Roblox's own keys. True when one was taken. */
  key(key, e) {
    if (key === 27) { this.menu(); return true; }
    if (this.esc.open) return this.esc.key(key);
    if (key === 9 && this.on[LIST] && !e?.altKey && !e?.ctrlKey && !e?.metaKey) { this.toggle("players"); return true; }
    if (key === 47 && this.on[CHAT]) { this.open.chat = true; this.show(); this.e.input.focus(); return true; }
    if (key >= 48 && key <= 57 && this.on[BACKPACK]) { const t = this.tools?.[key === 48 ? 9 : key - 49]; if (t) { this.stage.equip(t.parent === this.stage.character() ? null : t); return true; } }
    return false;
  }
  // ---- the Roblox menu ----
  menu(on = !this.esc.open) { this.esc.show(on); this.show(); document.body.classList.toggle("menuon", on); const b = this.e.bar.querySelector(".logo"); b.replaceChildren(...(on ? [icon("close", 24)] : [])); b.classList.toggle("close", on); }
  settings() { this.esc.tab = "settings"; this.menu(true); }
  /** What the client is doing, kept on screen while "Performance Stats" is on. */
  stats() {
    clearTimeout(this.statsAt); const on = this.stage.options.stats === true, e = this.e.stats; e.hidden = !on;
    if (on) { e.textContent = this.stage.readout(); this.statsAt = setTimeout(() => this.stats(), 500); }
  }
  // ---- players ----
  // As Roblox's own list is laid out (its PlayerList/CreateLayoutValues): a title row of 20, rows of 40, 66 for each number, up to four of them,
  // half the screen's height at most.
  list() {
    const { e } = this;
    if (!this.boardOn) return;
    const st = this.stage, all = st.players(), teams = [...(st.world.services.get("Teams")?.children ?? [])].filter((t) => t.className === "Team"), most = st.touch && Math.min(innerWidth, innerHeight) <= 500 ? 1 : 4;
    const kid = (i, name) => [...(i.children ?? [])].find((c) => c.p.Name === name), own = (s, name) => { const c = kid(s, name); return c && /Value$/.test(c.className) ? c.p.Value ?? st.gui.v(c, "Value") : undefined; };
    const stats = new Map(all.map((p) => [p, [...(kid(p, "leaderstats")?.children ?? [])].filter((c) => /Value$/.test(c.className))])), value = (p, n) => { const s = stats.get(p).find((c) => c.p.Name === n); return s ? s.p.Value ?? st.gui.v(s, "Value") : undefined; };
    // Which numbers, and in what order: the one marked IsPrimary, then by Priority, then as they came.
    const seen = new Map(); for (const p of all) for (const s of stats.get(p)) if (!seen.has(s.p.Name)) seen.set(s.p.Name, [own(s, "IsPrimary") ? 0 : 1, -(Number(own(s, "Priority")) || 0), seen.size]);
    const names = [...seen].sort(([, a], [, b]) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]).map(([n]) => n), shown = names.slice(0, most);
    const order = (a, b) => { const x = value(a, names[0]), y = value(b, names[0]); return (typeof x === "number" && typeof y === "number" ? y - x : 0) || (String(a.p.Name).toLowerCase() < String(b.p.Name).toLowerCase() ? -1 : 1); };
    const sign = (id) => { const f = this.friends.of(id); return f === FRIEND ? "friend" : f === RECEIVED ? "asked" : id === CREATOR ? "owner" : ""; }, row = (p) => [[p.p.UserId, sign(p.p.UserId)], p.p.DisplayName || p.p.Name, ...shown.map((n) => written(value(p, n)))], sums = (l) => shown.map((n) => { const v = l.map((p) => value(p, n)).filter((x) => typeof x === "number"); return v.length ? written(v.reduce((x, y) => x + y, 0)) : ""; });
    const groups = teams.length ? [...teams.map((t) => [t, all.filter((p) => p.p.Neutral === false && p.p.TeamColor === t.p.TeamColor)]), [null, all.filter((p) => p.p.Neutral !== false)]] : [[null, all]];
    const model = groups.filter(([t, l]) => t || l.length).map(([t, l]) => [t ? [t.p.Name, t.p.TeamColor, ...sums(l)] : teams.length ? ["Neutral", 1, ...sums(l)] : null, l.sort(order).map(row)]), key = JSON.stringify([shown, model]);
    if (key === this.listKey) return;
    this.listKey = key;
    e.players.style.setProperty("--n", shown.length);
    const cells = (v) => v.map((x) => el("span", "", x));
    e.head.replaceChildren(el("b", "", "People"), ...cells(shown));
    e.rows.replaceChildren(...model.flatMap(([t, l]) => {
      const out = [];
      if (t) { const h = el("div", "team"); h.append(el("b", "", t[0]), ...cells(t.slice(2))); h.style.background = `rgba(${st.scripts.api.brick(t[1]).map((v) => Math.round(v * 255))},.5)`; out.push(h); }
      for (const [[id, sign], name, ...v] of l) { const r = el("div", "row1"), i = sign ? icon(sign, 16) : el("i", "icon"); r.append(i, el("b", "", name), ...cells(v)); r.onclick = () => this.about(id, r); out.push(r); }
      return out;
    }));
  }
  /** What one can do about a player, beside their row: it slides out from behind the list, as Roblox's does. No one: it goes back in. */
  about(id, row) {
    const st = this.stage, p = id && st.players().find((x) => x.p.UserId === id), w = this.e.who, shown = this.whose;
    if (!p || shown === id) { if (shown) { this.whose = 0; glide(w.firstChild, 0, 1, 4, () => { if (!this.whose) w.hidden = true; }); } return; }
    this.whose = id;
    const names = el("div"), top = el("div", "top"), box = el("div", "sheet"), me = p === st.scripts.player();
    names.append(el("b", "", p.p.DisplayName || p.p.Name), el("small", "", `@${p.p.Name}`)); top.append(picture(id), names); box.append(top);
    if (!me && this.friends.of(id) !== UNKNOWN) { const f = el("div", "fr"); f.append(this.friendly(id)); box.append(f); }
    if (!me && this.chats) box.append(this.line1(this.muted.has(id) ? "Unmute Chat" : "Mute Chat", "mute", () => { this.about(0); this.mute(id); }));
    if (me) box.append(this.line1("Settings", "gear", () => { this.about(0); this.settings(); }));
    w.replaceChildren(box); w.hidden = false;
    const at = row.getBoundingClientRect(), list = this.e.players.getBoundingClientRect(); const left = list.left - 4 - w.offsetWidth, room = left >= 4; // (no room beside the list on a narrow phone: over it then, under the row)
    w.style.zIndex = room ? "" : 1; w.style.left = `${room ? left : Math.max(4, innerWidth - 4 - w.offsetWidth)}px`; w.style.top = `${Math.max(4, Math.min(room ? at.top - 15 : at.bottom + 4, innerHeight - w.offsetHeight - 4))}px`;
    if (!shown) glide(box, 1, 0, 4);
  }
  line1(words, sign, f) { const b = el("button", "entry"); b.append(icon(sign, 24), el("span", "", words)); b.onclick = f; return b; }
  /** The friend button there. Ending a friendship asks once more, and someone who asked you can be turned down: a tick and a cross on the right. */
  friendly(id, sure = false) {
    const { friends } = this, s = friends.of(id), [words, sign] = FRIENDLY[s], e = el("div", "entry2"), swap = () => e.replaceWith(this.friendly(id, !sure));
    e.dataset.s = s; e.append(this.line1(words, sign, s === FRIEND && !sure ? swap : () => friends.press(id)));
    if (sure || s === RECEIVED) for (const [name, f] of [["yes", () => friends.press(id)], ["no", sure ? swap : () => friends.do("decline", id)]]) { const b = el("button", "opt"); b.title = name === "yes" ? "Yes" : "No"; b.append(icon(name, 24)); b.onclick = f; e.append(b); }
    return e;
  }
  // ---- friends ----
  /** The other became, or stopped being, a friend: the list, the menu and the popup show it; a new friend gets Roblox's notice. */
  befriended(id, status, before, made) {
    this.listKey = null; this.list(); if (this.esc.open && this.esc.tab === "people") this.esc.draw();
    const f = this.whose === id && this.e.who.querySelector(".fr");
    if (f) {
      const old = f.lastChild, now = this.friendly(id), way = status === FRIEND || status === SENT ? 1 : -1; f.append(now);
      if (old && old.dataset.s !== now.dataset.s) { old.classList.add("old"); glide(old, 0, way, 4, () => old.remove()); glide(now, -way, 0, 4); } else old?.remove();
    }
    if (made && status === FRIEND) this.note("New Friend", this.nameOf(id), 5, { picture: id });
  }
  nameOf(id) { const p = this.stage.players().find((x) => x.p.UserId === id); return p?.p.DisplayName || p?.p.Name || this.friends.names.get(id) || "Someone"; }
  /** What the game server says about friends (its RemoteFriendRequestSignal and FriendStatusChanged). True when it was that. */
  heard(name, args) {
    const n = (v) => Number(v?.v ?? v), { friends } = this;
    if (name === "FriendStatusChanged") { const id = args[0]?.p?.UserId; if (id) friends.told(id, n(args[1])); } else if (name === "RemoteFriendStatusSignal") friends.told(n(args[1]), n(args[2]));
    else if (name === "RemoteFriendRequestSignal") {
      const id = n(args[0]), what = n(args[1]); friends.set(id, [RECEIVED, STRANGER, FRIEND, STRANGER][what] ?? STRANGER, true);
      if (what === 0) this.note(this.nameOf(id), "Sent you a friend request!", 5, { picture: id, Button1: "Accept", Button2: "Decline", pressed: (b) => { if (friends.of(id) === RECEIVED) friends.do(b === "Accept" ? "accept" : "decline", id); } });
    } else return false;
    return true;
  }
  /** SetCore("PromptSendFriendRequest" / "PromptUnfriend", player): the game may ask, the player decides. */
  askFriend(player, end) {
    const id = player?.p?.UserId, d = this.e.dialog, close = () => { d.hidden = true; }, s = this.friends.of(id);
    if (!id || player === this.stage.scripts.player() || s === UNKNOWN || (s === FRIEND) !== end || s === SENT) return;
    const no = el("button", "", "Cancel"), yes = el("button", "yes", end ? "Unfriend" : "Send Request"); no.onclick = close; yes.onclick = () => { close(); this.friends.press(id); };
    d.replaceChildren(el("p", "", end ? `Would you like to remove ${this.nameOf(id)} from your friends list?` : `Would you like to send ${this.nameOf(id)} a Friend Request?`), no, yes); d.hidden = false;
  }
  mute(id) { if (!this.muted.delete(id)) this.muted.add(id); localStorage.setItem("lite-muted", JSON.stringify([...this.muted])); }
  // ---- chat ----
  channels() { const { world } = this.stage, f = [...(world.services.get("TextChatService")?.children ?? [])].find((c) => c.p.Name === "TextChannels"); return [...(f?.children ?? [])].filter((c) => c.className === "TextChannel"); }
  say(text) {
    if (text[0] === "/") { const w = /^\/(e|emote)\s+(\w+)/.exec(text); if (w) { this.stage.emote(w[2]); return; } if (/^\/(console|clear|cls)$/.test(text)) { this.lines = []; this.e.lines.replaceChildren(); return; } }
    const c = this.channel ?? this.channels().find((x) => x.p.Name === "RBXGeneral") ?? this.channels()[0];
    this.stage.sendChat(c, text, "");
  }
  /** A message that arrived: { from: user id, prefix, text, channel, system }. */
  line({ from = 0, name = "", prefix = "", text, colour = null }) {
    if (from && this.muted.has(from)) return;
    const row = el("div"), put = (source, e) => { const runs = rich(source); if (!runs) { e.append(source); return; } for (const [t, s] of runs) { const span = el("span", "", t); if (s.color) span.style.color = s.color; if (s.weight) span.style.fontWeight = s.weight; if (s.italic) span.style.fontStyle = "italic"; e.append(span); } };
    if (prefix) { const p = el("b"); if (name) p.style.color = nameColour(name); put(prefix, p); row.append(p, " "); }
    const body = el("span"); if (colour) body.style.color = colour; put(text, body); row.append(body);
    const box = this.e.lines, low = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    box.append(row); if (box.childElementCount > 250) box.firstChild.remove();
    if (low) box.scrollTop = 1e9;
    if (!this.open.chat) { this.unread++; this.show(); }
    box.classList.remove("old"); clearTimeout(this.fade); this.fade = setTimeout(() => box.classList.add("old"), 12000);
  }
  // ---- backpack ----
  backpack() {
    const st = this.stage, me = st.scripts.player();
    if (!me) return;
    const pack = [...(me.children ?? [])].find((c) => c.className === "Backpack"), body = st.character(), have = new Set([...(pack?.children ?? []), ...(body?.children ?? [])].filter((c) => c.className === "Tool" || c.className === "HopperBin"));
    this.tools = [...(this.tools ?? []).filter((t) => have.has(t)), ...[...have].filter((t) => !this.tools?.includes(t))];
    const key = JSON.stringify(this.tools.map((t) => [t.id, t.p.Name, t.p.TextureContent ?? "", t.parent === body]));
    if (key === this.packKey) return;
    this.packKey = key;
    this.e.pack.replaceChildren(...this.tools.slice(0, 10).map((t, n) => { const b = el("button", t.parent === body ? "held" : ""), url = urlOf(t.p.TextureContent); b.append(el("i", "", String((n + 1) % 10))); if (url) { const img = el("img"); img.src = url; b.append(img); } else b.append(el("span", "", t.p.Name)); b.title = t.p.ToolTip || t.p.Name; b.onclick = () => st.equip(t.parent === body ? null : t); return b; }));
  }
  health(h) { const full = h ? h.p.MaxHealth ?? 100 : 100, now = h ? h.p.Health_XML ?? 100 : 100, on = this.on[HEALTH] && this.stage.ready && now < full; this.e.health.classList.toggle("on", on); if (on) this.e.health.firstChild.style.width = `${Math.max(0, Math.min(1, now / full)) * 100}%`; }
  // ---- notices ----
  // As Roblox's own (its NotificationScript2): 200 wide, 64 high, at the right with the lowest at 92% of the screen's height; in from the right and out again in 0.35 s;
  // three at most, the others after them. `v`: Icon, Button1, Button2 and Callback of SetCore("SendNotification"); `picture`: a player's; `pressed`: hears of a button.
  note(title, text, seconds, v = {}) { this.toShow.push({ title, text, seconds, v: v ?? {} }); this.nextNote(); }
  nextNote() {
    const box = this.e.notes;
    while (this.toShow.length && box.childElementCount < 3) {
      const { title, text, seconds, v } = this.toShow.shift(), n = el("div", "note"), top = el("div", "top"), words = el("div"), url = v.picture ? "" : urlOf(v.Icon ?? ""); n.dataset.ui = "";
      if (v.picture) top.append(picture(v.picture)); else if (url) { const img = el("img"); img.src = url; top.append(img); }
      words.append(el("b", "", String(title)), el("p", "", String(text))); top.append(words); n.append(top);
      const gone = () => { if (n.gone) return; n.gone = true; clearTimeout(n.at); const end = () => { this.moved(() => n.remove()); this.nextNote(); }; if (still()) end(); else tween(n, [{ translate: "0 0" }, { translate: "calc(100% + 12px) 0" }], 350, SINE_IN_OUT, end); };
      const buttons = [v.Button1, v.Button2].filter(Boolean); if (buttons.length) { const row = el("div", "two"); for (const b of buttons) { const e = el("button", "", String(b)); e.onclick = () => { if (n.gone) return; gone(); v.pressed?.(b); if (v.Callback) this.stage.scripts.callback(v.Callback, "OnInvoke", [b]); }; row.append(e); } n.append(row); }
      this.moved(() => box.append(n)); if (!still()) tween(n, [{ translate: "calc(100% + 12px) 0" }, { translate: "0 0" }], 350, SINE_IN_OUT);
      n.at = setTimeout(gone, 700 + Math.min(60, Math.max(0, Number(seconds) || 5)) * 1000);
    }
  }
  /** The notices already there slide to where they go when one comes or goes. */
  moved(change) {
    const all = [...this.e.notes.children], at = all.map((n) => n.offsetTop); change();
    if (!still()) all.forEach((n, i) => { const d = n.isConnected ? at[i] - n.offsetTop : 0; if (d) n.animate([{ transform: `translateY(${d}px)` }, { transform: "none" }], { duration: 350, easing: SINE_IN_OUT }); });
  }
  // ---- proximity prompts ----
  prompts(list) {
    const have = new Set();
    for (const { i, x, y, held } of list) {
      let e = i.promptEl;
      if (!e) {
        e = i.promptEl = el("button", "prompt"); e.dataset.ui = "";
        e.append(el("i"), el("div")); e.addEventListener("pointerdown", (ev) => { ev.preventDefault(); this.stage.prompt(i, true); }); for (const t of ["pointerup", "pointercancel", "pointerleave"]) e.addEventListener(t, () => this.stage.prompt(i, false));
        this.e.prompts.append(e);
      }
      const v = (k) => this.stage.gui.v(i, k), key = v("KeyboardKeyCode") ?? 101, words = `${v("ObjectText") ?? ""}\n${v("ActionText") ?? "Interact"}`;
      e.firstChild.textContent = this.stage.touch ? "☝" : KEY_NAMES[key] ?? String.fromCharCode(key).toUpperCase();
      if (e.words !== words) { e.words = words; const [a, b] = words.split("\n"); e.lastChild.replaceChildren(...(a ? [el("small", "", a)] : []), el("b", "", b)); }
      e.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px) translate(-50%, -50%)`; e.style.setProperty("--held", held);
      have.add(e);
    }
    for (const e of [...this.e.prompts.children]) if (!have.has(e)) { e.remove(); for (const i of this.shownPrompts ?? []) if (i.promptEl === e) i.promptEl = null; }
    this.shownPrompts = list.map((p) => p.i);
  }
}
