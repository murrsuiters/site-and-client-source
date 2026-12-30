// Friends, as the site keeps them: who is one, who asked whom, and asking and
// answering. The game server says when one of that changes while playing.
export const [UNKNOWN, STRANGER, FRIEND, SENT, RECEIVED] = [0, 1, 2, 3, 4]; // Enum.FriendStatus
const NEXT = { request: SENT, accept: FRIEND, decline: STRANGER, cancel: STRANGER, unfriend: STRANGER };

export class Friends {
  /** `changed(id, status, before, made)` hears of every change (made: somebody did it just now; otherwise it is only what the site or the server says is so); `failed(words)` of what the site refused. */
  constructor(changed, failed) { this.changed = changed; this.failed = failed; this.known = false; this.with = new Map(); this.names = new Map(); }
  /** UNKNOWN until the site said who they are (and for good where there is no site: a file of one's own). */
  of(id) { return this.with.get(id) ?? (this.known ? STRANGER : UNKNOWN); }
  load() { return (this.loading ??= this.site("").then(() => true, () => false)); }
  /** Asks the site anew, once for all that comes within a moment. */
  again() { this.asking ??= setTimeout(() => { this.asking = null; this.site("").catch(() => {}); }, 300); }
  async site(path, body) {
    const r = await fetch(`/api/friends${path}`, { credentials: "same-origin", ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) }), said = await r.json().catch(() => ({}));
    if (!r.ok || !Array.isArray(said.friends)) throw new Error(said.error ?? "The site did not answer. Try again in a moment.");
    const now = new Map(); for (const [list, status] of [["friends", FRIEND], ["outgoing", SENT], ["incoming", RECEIVED]]) for (const p of said[list] ?? []) { now.set(p.id, status); this.names.set(p.id, p.displayName || p.name); }
    for (const id of new Set([...this.with.keys(), ...now.keys()])) this.set(id, now.get(id) ?? STRANGER, id === body?.userId);
    this.known = true;
  }
  set(id, status, made = false) { const before = this.of(id); this.with.set(id, status); if (status !== before) this.changed(id, status, before, made); }
  /** What the game server says is so, about each player who joins. Its own list can lack the site's friends: that somebody is no friend any more, the site has to say. */
  told(id, status) { if (this.of(id) === FRIEND && status !== FRIEND) this.again(); else this.set(id, status); }
  /** "request", "accept", "decline", "cancel" or "unfriend". It shows at once, and goes back when the site says no. */
  async do(what, id) {
    const before = this.of(id);
    this.set(id, what === "request" && before === RECEIVED ? FRIEND : NEXT[what], true);
    try { await this.site(`/${what}`, { userId: id }); } catch (e) { this.set(id, before); this.failed(e.message); }
  }
  /** What one press on the friend button does. */
  press(id) { const s = this.of(id); return this.do(s === FRIEND ? "unfriend" : s === SENT ? "cancel" : s === RECEIVED ? "accept" : "request", id); }
}
