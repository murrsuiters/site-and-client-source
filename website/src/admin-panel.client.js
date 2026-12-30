// The admin panel's page and code. It is not a file of the
// site: the Worker sends it only to the admin (GET /api/admin/panel.js,
// admin.js), so nobody else gets its markup or its code, only the API calls
// that the server refuses anyway. portal.js imports it when the admin opens
// the Admin page.
//
//   const panel = mount({ section, $, el, api, status, toast, state, headshot, nameNode, loadGames });
//   panel.load();

const HTML = `
      <h1>Admin</h1>
      <div class="admin-grid">
        <div class="card">
          <h2>Roblox alt</h2>
          <p class="small" id="cookie-state"></p>
          <form class="inline-form" id="cookie-form">
            <input id="cookie-input" type="password" placeholder=".ROBLOSECURITY of an alt account" aria-label=".ROBLOSECURITY cookie of an alt account" autocomplete="off" required />
            <button type="submit" id="cookie-save">Set</button>
            <button type="button" class="ghost" id="cookie-remove" hidden>Remove</button>
          </form>
          <p class="small status" id="cookie-status" role="status"></p>
        </div>
        <div class="card">
          <h2>Coming soon screen</h2>
          <p class="small" id="soon-state"></p>
          <form class="stack-form" id="soon-form">
            <label class="check"><input id="soon-enabled" type="checkbox" /> Show the coming soon screen</label>
            <label>Opens at (optional) <input id="soon-date" type="datetime-local" /></label>
            <div class="row"><button type="submit" id="soon-save">Save</button><button type="button" class="ghost" id="soon-clear">No date</button></div>
          </form>
          <p class="small muted">While it is on, only you and accounts with the Early tester button below can see the site and play. With a date it counts down and the site opens by itself then; without one it stays until you turn it off.</p>
          <p class="small status" id="soon-status" role="status"></p>
        </div>
        <div class="card">
          <h2>Age checks <span class="chip adult">18+</span></h2>
          <p class="small" id="stripe-state"></p>
          <form class="stack-form" id="stripe-form">
            <input id="stripe-key" type="password" placeholder="Stripe restricted key (rk_...)" aria-label="Stripe restricted key" autocomplete="off" required />
            <input id="stripe-webhook" type="password" placeholder="Webhook signing secret (whsec_...)" aria-label="Stripe webhook signing secret" autocomplete="off" required />
            <div class="row"><button type="submit" id="stripe-save">Set</button><button type="button" class="ghost" id="stripe-remove" hidden>Remove</button></div>
          </form>
          <p class="small muted">Stripe webhook: <code id="stripe-webhook-url"></code>, events <code>identity.verification_session.*</code></p>
          <p class="small status" id="stripe-status" role="status"></p>
        </div>
        <div class="card">
          <h2>Shop (minute packs)</h2>
          <p class="small" id="shop-state"></p>
          <form class="stack-form" id="shop-form">
            <input id="shop-key" type="password" placeholder="SellAuth API key" aria-label="SellAuth API key" autocomplete="off" required />
            <input id="shop-id" type="text" inputmode="numeric" placeholder="SellAuth shop id (a number)" aria-label="SellAuth shop id" autocomplete="off" required />
            <input id="shop-webhook" type="password" placeholder="Webhook signing secret (whsec_...)" aria-label="Shop webhook signing secret" autocomplete="off" required />
            <div class="row"><button type="submit" id="shop-save">Set</button><button type="button" class="ghost" id="shop-remove" hidden>Close shop</button></div>
          </form>
          <p class="small muted">SellAuth webhook: <code id="shop-webhook-url"></code>, events <code>invoice.completed</code>, <code>invoice.refunded</code>, <code>invoice.charged_back</code></p>
          <p class="small status" id="shop-status" role="status"></p>
        </div>
        <div class="card" id="card-discord">
          <h2>Discord</h2>
          <p class="small" id="discord-state"></p>
          <form class="stack-form" id="discord-form">
            <input id="discord-client-id" inputmode="numeric" placeholder="Application's Client ID (a long number)" aria-label="Discord Client ID" autocomplete="off" />
            <input id="discord-secret" type="password" placeholder="Client Secret (blank: keep the one set)" aria-label="Discord Client Secret" autocomplete="off" />
            <input id="discord-guild" inputmode="numeric" placeholder="Server id to add new sign-ups to (blank: nobody is added)" aria-label="Discord server id" autocomplete="off" />
            <input id="discord-bot" type="password" placeholder="Bot token, for password-reset DMs (blank: keep the one set)" aria-label="Discord bot token" autocomplete="off" />
            <label class="check"><input id="discord-required" type="checkbox" /> Everyone must link Discord to play</label>
            <div class="row"><button type="submit" id="discord-save">Save</button><button type="button" class="ghost" id="discord-remove" hidden>Remove</button></div>
          </form>
          <p class="small muted">Discord Developer Portal, your application, OAuth2: add the redirect <code id="discord-redirect"></code>. To add new members to the server too: the application's Bot page, Reset Token, paste it here with the server's id; the bot must be in the server (OAuth2, URL Generator: scope bot, permission Create Instant Invite). A token pasted anywhere else, or shown to anyone, has to be reset.</p>
          <p class="small status" id="discord-status" role="status"></p>
          <h3 style="margin:12px 0 4px;font-size:14px">Ban list <span class="muted" id="discord-ban-count"></span></h3>
          <p class="small muted">Discord accounts that can't play: an account that links one is banned, and accounts already linked to one are banned when it is added. Paste ids and usernames ("UID: ..." and "User: ..."); a username alone works too.</p>
          <textarea id="discord-ban-text" rows="4" placeholder="UID: 123456789012345678&#10;User: someone" aria-label="Discord accounts to ban"></textarea>
          <div class="row"><button type="button" id="discord-ban-add">Add to the list</button><button type="button" class="ghost" id="discord-ban-replace">Replace the list</button></div>
          <input id="discord-ban-search" type="search" placeholder="Find in the list" aria-label="Find in the ban list" />
          <div id="discord-ban-list" class="small" style="max-height:260px;overflow:auto"></div>
          <h3 style="margin:12px 0 4px;font-size:14px">Give Reggie Coins</h3>
          <p class="small muted">To the accounts linked to the pasted Discord ids (a winners list works as is), or site accounts written as @username. Each account gets one gift of a name, so pasting the list again gives nothing twice.</p>
          <textarea id="gift-text" rows="4" placeholder="someone 123456789012345678&#10;..." aria-label="Discord ids to give coins to"></textarea>
          <div class="row"><input id="gift-coins" type="number" min="1" value="1000" aria-label="Coins each" style="width:110px" /><input id="gift-name" placeholder="Gift name (e.g. giveaway-dec)" aria-label="Gift name" /><button type="button" id="gift-give">Give</button></div>
          <p class="small status" id="gift-status" role="status"></p>
        </div>
        <div class="card">
          <h2>Badges</h2>
          <div class="badge-list" id="badge-list"></div>
          <form class="inline-form" id="badge-form">
            <input id="badge-icon" placeholder="🐭" aria-label="Badge icon (an emoji or a letter)" maxlength="4" required />
            <input id="badge-name" placeholder="Name" aria-label="Badge name" maxlength="24" required />
            <input id="badge-color" type="color" value="#e85d9c" aria-label="Badge colour" />
            <button type="submit">Create</button>
          </form>
          <p class="small status" id="badge-status" role="status"></p>
        </div>
        <div class="card wide">
          <h2>Accounts <span class="muted" id="account-count"></span></h2>
          <input id="account-search" placeholder="Search (name or Discord)" aria-label="Search accounts by name, display name, Discord username or id" />
          <div class="accounts" id="accounts"></div>
        </div>
        <div class="card wide" id="card-places">
          <h2>Places</h2>
          <div class="places" id="places"></div>
          <form class="place-form" id="place-form">
            <input id="place-file" type="file" accept=".rbxl,.rbxlx" aria-label="Place file" required />
            <input id="place-name" placeholder="Name" aria-label="Place name" maxlength="50" required />
            <input id="place-genre" placeholder="Genre" aria-label="Genre" maxlength="30" />
            <input id="place-max" type="number" min="1" max="50" value="12" aria-label="Players per server" title="Players per server" />
            <label class="check" title="For verified adults only, from the moment it is uploaded"><input id="place-adult" type="checkbox" /> 18+</label>
            <button type="submit" id="place-upload">Upload</button>
          </form>
          <p class="small status" id="place-status" role="status"></p>
        </div>
        <div class="card wide" id="card-gamepages">
          <h2>Game pages</h2>
          <p class="muted small">What a game's own page shows: its description and pictures (the first picture is the big one).</p>
          <select id="gp-game" aria-label="Game"></select>
          <textarea id="gp-description" rows="4" maxlength="2000" placeholder="Description" aria-label="Description"></textarea>
          <div class="row"><button type="button" id="gp-save">Save description</button><span class="small status" id="gp-status" role="status"></span></div>
          <div class="gp-thumbs" id="gp-thumbs"></div>
          <label class="button ghost gp-upload">Add a picture<input id="gp-file" type="file" accept="image/png,image/jpeg,image/webp" hidden /></label>
        </div>
        <div class="card wide">
          <h2>Chat monitor <span class="muted" id="chat-count"></span></h2>
          <p class="small muted">Every chat message in the games on the host's PC: public, in rooms and private whispers. Newest at the bottom; kept 14 days.</p>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:8px 0">
            <input id="chat-filter" type="search" placeholder="Filter: names, a room or words (separate several with commas)" style="flex:1;min-width:180px" />
            <select id="chat-kind">
              <option value="">Everything</option>
              <option value="public">Public chat</option>
              <option value="room">Rooms</option>
              <option value="private">Whispers</option>
              <option value="team">Team</option>
            </select>
            <label class="small" style="display:flex;gap:4px;align-items:center"><input id="chat-pause" type="checkbox" /> Pause</label>
            <button type="button" class="ghost" id="chat-older">Older</button>
            <button type="button" class="ghost" id="chat-all">Show all</button>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:8px 0">
            <label class="small" style="display:flex;gap:6px;align-items:center">Day <input id="chat-day" type="date" style="width:auto" /></label>
            <button type="button" id="chat-search">Search all 14 days</button>
            <button type="button" class="ghost" id="chat-live" hidden>Back to live chat</button>
            <span class="small muted" id="chat-found" role="status">Finds every kept message that matches the filter, the kind and the day (leave the day empty for all of them).</span>
          </div>
          <div id="chat-log" style="max-height:420px;overflow:auto;font-size:13px;line-height:1.45;border:1px solid var(--line, #3a3a44);border-radius:8px;padding:6px 8px"></div>
        </div>
        <div class="card wide" id="card-sitechat">
          <h2>Site chat logs <span class="muted" id="sc-count"></span></h2>
          <p class="small muted">Every direct and group chat on the site's Chat page, newest first. Pick one to read it; kept 180 days.</p>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:8px 0">
            <input id="sc-filter" type="search" placeholder="Filter: a name or a group name" style="flex:1;min-width:180px" />
            <button type="button" class="ghost" id="sc-refresh">Refresh</button>
          </div>
          <div style="display:grid;grid-template-columns:minmax(200px,300px) minmax(0,1fr);gap:10px" id="sc-grid">
            <div id="sc-list" style="max-height:440px;overflow:auto;border:1px solid var(--line, #3a3a44);border-radius:8px;padding:4px"></div>
            <div style="display:grid;grid-template-rows:auto 1fr;min-width:0">
              <div id="sc-head" class="small muted" style="padding:2px 4px 6px">Pick a chat.</div>
              <div id="sc-log" style="max-height:410px;overflow:auto;font-size:13px;line-height:1.45;border:1px solid var(--line, #3a3a44);border-radius:8px;padding:6px 8px"></div>
            </div>
          </div>
        </div>
        <div class="card wide" id="card-fps">
          <h2>FPS reports <span class="muted" id="fps-count"></span></h2>
          <p class="small muted">Every player's frame rate, sent by their game every 30 s (from 20 s after joining). <b>FPS</b>: frames a second; <b>slow</b>: the frame rate of the slowest 5% of frames (what stutters feel like); <b>under 30</b>: the share of reports below 30 fps; <b>Frame</b>: the engine's time per frame (ms), split into <b>Render</b> (preparing the picture on the processor), <b>Game</b> (the game's scripts and physics) and <b>GPU / other</b> (the rest, mostly waiting for the graphics chip): the biggest of the three is what holds the frame rate back; <b>draws</b>: draw calls a frame. Kept 14 days.</p>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:8px 0">
            <select id="fps-place" aria-label="Game" style="width:auto"><option value="0">All games</option></select>
            <select id="fps-hours" aria-label="Period" style="width:auto">
              <option value="1">Last hour</option>
              <option value="24" selected>Last 24 hours</option>
              <option value="168">Last 7 days</option>
              <option value="336">Last 14 days</option>
            </select>
            <button type="button" class="ghost" id="fps-refresh">Refresh</button>
          </div>
          <div id="fps-body" class="small"></div>
          <div id="fps-lag" class="small"></div>
        </div>
        <div class="card wide" id="card-hostlog">
          <h2>Host log <span class="muted" id="hostlog-count"></span></h2>
          <p class="small muted">What the host PC's game server prints (joins, catch-ups, stalls, script errors, updates), a few seconds behind. Kept 7 days.</p>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:8px 0">
            <input id="hostlog-filter" type="search" placeholder="Only lines with: a word, a session, an error" style="flex:1;min-width:180px" />
            <label class="small" style="display:flex;gap:4px;align-items:center"><input id="hostlog-errors" type="checkbox" /> Problems only</label>
            <label class="small" style="display:flex;gap:4px;align-items:center"><input id="hostlog-pause" type="checkbox" /> Pause</label>
            <button type="button" class="ghost" id="hostlog-older">Older</button>
          </div>
          <pre id="hostlog" style="max-height:480px;overflow:auto;font-size:12px;line-height:1.4;border:1px solid var(--line, #3a3a44);border-radius:8px;padding:6px 8px;white-space:pre-wrap;word-break:break-word;margin:0"></pre>
        </div>
        <div class="card wide">
          <h2>Flags <button type="button" class="ghost" id="flags-scan" style="margin-left:8px">Scan every bio</button></h2>
          <p class="small muted">Accounts to look at: two players synced in the game with an age gap of more than 2 years (both were kicked), and bios that say an age under 16 or one written backwards (51 for 15).</p>
          <div class="audit" id="flags"></div>
        </div>
        <div class="card wide">
          <h2>Log</h2>
          <div class="audit" id="audit"></div>
        </div>
      </div>
    
`;

export function mount({ section, $, el, api, status, toast, state, headshot, nameNode, loadGames }) {
  section.innerHTML = HTML;
  // ---- admin (5.11-5.18) -----------------------------------------------------------------
  /** ms -> the value of a datetime-local input (the browser's own time zone). */
  const localInput = (ms) => new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  $("soon-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const value = $("soon-date").value;
    const date = value ? new Date(value).getTime() : null;
    if (value && !Number.isFinite(date)) return status("soon-status", "That date is not valid.", "bad");
    if (await adminDo("coming-soon", { enabled: $("soon-enabled").checked, date }, "soon-status")) status("soon-status", "Saved.", "ok");
  });
  $("soon-clear").addEventListener("click", () => { $("soon-date").value = ""; });
  async function adminDo(path, body, statusId = null) {
    try { const result = await api(`/api/admin/${path}`, body); await loadAdmin(); return result; }
    catch (error) { if (statusId) status(statusId, error.message, "bad"); else toast(error.message); return null; }
  }
  async function loadAdmin() {
    try { state.admin = await api("/api/admin"); } catch (error) { toast(error.message); return; }
    state.config.badges = state.admin.badges;
    renderAdmin();
  }
  function renderAdmin() {
    const { accounts, badges, cookie, places, audit, stripe, shop, comingSoon, flags = [] } = state.admin;
    renderDiscord();
    const adult = new Set(state.admin.adult ?? []);
    // A co-admin has no say over games: those two cards are not shown.
    $("card-places").hidden = $("card-gamepages").hidden = Boolean(state.admin.limited);
    // The coming soon screen.
    if (document.activeElement?.closest("#soon-form") === null) {
      $("soon-enabled").checked = Boolean(comingSoon?.enabled);
      $("soon-date").value = comingSoon?.date ? localInput(comingSoon.date) : "";
    }
    $("soon-state").textContent = !comingSoon?.enabled ? "Off: the site is open."
      : !comingSoon.date ? "On: visitors see coming soon until you turn it off."
      : comingSoon.date <= Date.now() ? "On, but its date has passed, so the site is open."
      : `On: counting down to ${new Date(comingSoon.date).toLocaleString()}; the site opens then.`;
    // The alt's cookie: never shown again, only who it signs in as.
    $("cookie-state").textContent = cookie ? `Set as ${cookie.name}` : "Use an alt account, never a main one.";
    $("cookie-remove").hidden = !cookie;
    // Stripe Identity: never shown again, only live or test.
    $("stripe-state").textContent = stripe
      ? `${stripe.live ? "Live keys" : "Test keys (no real checks)"}${stripe.source === "secret" ? ", set as Worker secrets" : stripe.at ? `, set ${new Date(stripe.at).toLocaleDateString()}` : ""}.${stripe.webhook ? "" : " No webhook secret yet."}`
      : "Not set: nobody can verify their age, so 18+ games are closed to everyone.";
    $("stripe-remove").hidden = stripe?.source !== "panel";
    $("stripe-webhook-url").textContent = `${location.origin}/api/age/webhook`;
    $("shop-state").textContent = shop ? `SellAuth connected${shop.at ? `, set ${new Date(shop.at).toLocaleDateString()}` : " (Worker secrets)"}. The shop is open.` : "Not set: the shop is closed.";
    $("shop-remove").hidden = !shop;
    $("shop-webhook-url").textContent = `${location.origin}/api/shop/webhook`;
    // Badges.
    $("badge-list").replaceChildren(...badges.map((b) => {
      const remove = el("button", { textContent: "×", title: "Delete", type: "button" });
      remove.addEventListener("click", () => { if (confirm(`Delete the badge "${b.name}"?`)) adminDo("badge", { action: "delete", badgeId: b.id }, "badge-status"); });
      return el("span", { className: "badge-def" }, el("span", { className: "chip", textContent: b.icon, style: `background:${b.color}` }), b.name, remove);
    }));
    // Accounts.
    const search = $("account-search").value.trim().toLowerCase();
    const shown = accounts.filter((a) => !search || a.name.toLowerCase().includes(search) || (a.displayName ?? "").toLowerCase().includes(search)
      || (a.discord && (a.discord.username.toLowerCase().includes(search) || a.discord.id.includes(search))));
    $("account-count").textContent = String(accounts.length);
    $("accounts").replaceChildren(...shown.map((a) => {
      const tool = (label, run, cls = "ghost") => { const b = el("button", { textContent: label, className: cls, type: "button" }); b.addEventListener("click", run); return b; };
      const tools = el("div", { className: "tools" });
      tools.append(tool(a.verified ? "Unverify" : "Verify", () => adminDo("verify", { userId: a.id, verified: !a.verified })));
      if (!a.admin) {
        // A toggle: ticked, the account plays without linking Discord.
        const box = el("input", { type: "checkbox", checked: Boolean(a.discordExempt) });
        box.addEventListener("change", () => adminDo("no-discord", { userId: a.id, exempt: box.checked }));
        tools.append(el("label", { className: "check", style: "display:inline-flex;gap:6px;align-items:center;font-size:13px" }, box, "No Discord needed"));
      }
      if (!a.admin) tools.append(tool(a.playtester ? "Remove playtester" : "Playtester", () => adminDo("playtester", { userId: a.id, playtester: !a.playtester }), a.playtester ? "danger" : "ghost"));
      if (!a.admin) tools.append(tool(a.tester ? "Remove early tester" : "Early tester", () => adminDo("tester", { userId: a.id, tester: !a.tester }), a.tester ? "danger" : "ghost"));
      // 18+ verification comes from Stripe's check only; the panel can take it away, not give it.
      if (a.ageVerified) tools.append(tool("Revoke 18+", () => { if (confirm(`Take @${a.name}'s 18+ verification away? They'd have to verify again.`)) adminDo("age-revoke", { userId: a.id }); }, "danger"));
      if (badges.length) {
        const select = el("select", { ariaLabel: "Badge", style: "width:auto;min-height:30px" }, el("option", { value: "", textContent: "Badge…" }),
          ...badges.map((b) => el("option", { value: b.id, textContent: `${a.badges.includes(b.id) ? "✓ " : ""}${b.icon} ${b.name}` })));
        select.addEventListener("change", () => { const id = Number(select.value); if (id) adminDo("badge", { action: a.badges.includes(id) ? "take" : "give", badgeId: id, userId: a.id }); });
        tools.append(select);
      }
      tools.append(tool("Reset password", async () => {
        if (!confirm(`Reset the password of @${a.name}? Their sessions end.`)) return;
        const result = await adminDo("reset-password", { userId: a.id });
        if (result) prompt(`One-time password for @${a.name} (shown once):`, result.password);
      }));
      if (!a.admin) tools.append(a.banned
        ? tool("Unban", () => adminDo("unban", { userId: a.id }))
        : tool("Ban", () => {
          const reason = prompt(`Ban @${a.name}: reason`);
          if (reason === null) return;
          const days = prompt("For how many days? (empty: until unbanned)", "");
          if (days === null) return;
          adminDo("ban", { userId: a.id, reason, days: Number(days) || 0 });
        }, "danger"));
      // The right to be forgotten (/delete-my-data): the owner only, with the username typed again.
      if (!a.admin && !state.admin.limited) tools.append(tool("Delete account", async () => {
        const typed = prompt(`Delete @${a.name} and everything the site keeps about them (account, profile, avatar and inventory, friends, site chats, in-game chat history, Discord link, performance reports)? This can't be undone.\n\nType their username to confirm:`);
        if (typed === null) return;
        if (typed.trim().replace(/^@/, "").toLowerCase() !== a.name.toLowerCase()) { toast("The username didn't match; nothing was deleted."); return; }
        const result = await adminDo("delete-account", { userId: a.id, confirm: typed });
        if (!result) return;
        toast(`@${a.name} deleted. Clearing their in-game chat history…`);
        let after = 0, removed = 0;
        try {
          for (let page = 0; page < 500; page++) {
            const step = await api("/api/admin/delete-account-chat", { uid: a.id, after });
            removed += step.removed;
            if (step.next == null) break;
            after = step.next;
          }
          toast(`@${a.name} deleted (in-game chat messages removed: ${removed}).`);
        } catch (error) { toast(`Account deleted, but clearing its in-game chat history stopped (${error.message}); what's left drops off the log within 14 days.`); }
      }, "danger"));
      return el("div", { className: "account" },
        el("img", { className: "headshot", src: headshot(a.id), alt: "", loading: "lazy" }),
        el("div", { className: "who" }, el("strong", {}, nameNode(a)), el("span", { className: `muted small${a.age && a.age < 18 ? " minor" : ""}`, textContent: `@${a.name} · ${a.id}${a.admin ? " · admin" : ""}${a.tester ? " · early tester" : ""}${a.playtester ? " · playtester" : ""}${a.discordExempt ? " · no Discord needed" : ""}${a.ageVerified ? " · 18+ verified" : ""} · ${a.age ? `age ${a.age}` : "no age"} · ${(a.coins ?? 0).toLocaleString("en-US")} coins` }),
          // The linked Discord account: username and id (the id selectable, to copy into Discord's search or a ban).
          a.discord
            ? el("span", { className: "muted small", title: "Linked Discord account" }, `Discord: @${a.discord.username || "?"} · id `, el("code", { textContent: a.discord.id, style: "user-select:all" }))
            : el("span", { className: "muted small", textContent: "Discord: not linked" }),
          a.banned ? el("span", { className: "banned", textContent: `Banned${a.banned.until ? ` until ${new Date(a.banned.until).toISOString().slice(0, 10)}` : ""}${a.banned.reason ? `: ${a.banned.reason}` : ""}` }) : null),
        tools);
    }));
    // Places.
    $("places").replaceChildren(...places.map((p) => {
      const name = el("input", { value: p.name, ariaLabel: "Name", maxLength: 50 });
      const genre = el("input", { value: p.genre, ariaLabel: "Genre", maxLength: 30 });
      const max = el("input", { type: "number", min: 1, max: 50, value: p.maxPlayers, ariaLabel: "Players per server", title: "Players per server" });
      const servers = el("input", { type: "number", min: 1, max: 10, value: p.maxServers ?? 1, ariaLabel: "Servers at most", title: "Servers at most (when all are full, new players wait)" });
      const save = el("button", { textContent: "Save", className: "ghost", type: "button" });
      save.addEventListener("click", () => adminDo("place", { placeId: p.placeId, name: name.value, genre: genre.value, maxPlayers: Number(max.value), maxServers: Number(servers.value) }, "place-status"));
      const list = el("button", { textContent: p.listed ? "Hide" : "List", className: "ghost", type: "button" });
      list.addEventListener("click", () => adminDo("place", { placeId: p.placeId, listed: !p.listed }, "place-status"));
      const remove = el("button", { textContent: "Remove", className: "danger", type: "button" });
      remove.addEventListener("click", () => { if (confirm(`Remove "${p.name}" from the site?`)) adminDo("place", { placeId: p.placeId, remove: true }, "place-status"); });
      // Name tags (display name, age, gender) over players: the host's PC picks it up when Host Online starts.
      const tags = el("button", { textContent: p.nameTags ? "Tags ✓" : "Tags", className: p.nameTags ? "" : "ghost", type: "button",
        title: p.nameTags ? "Players show name tags (display name, age, gender). Click to turn them off." : "Show name tags (display name, age 18+, gender) over players in this game" });
      tags.addEventListener("click", async () => { if (await adminDo("place", { placeId: p.placeId, nameTags: !p.nameTags }, "place-status")) status("place-status", "Saved. The host's PC uses it the next time Host Online starts.", "ok"); });
      return el("div", { className: "place", title: `Place ${p.placeId}, ${(p.size / 1e6).toFixed(1)} MB` }, name, genre, max, servers, el("div", { className: "tools" }, save, list, tags, adultToggle(p, adult), playtestToggle(p), remove));
    }));
    // The host PC's own games: only shown or hidden.
    for (const p of state.admin.hostPlaces ?? []) {
      const list = el("button", { textContent: p.listed ? "Hide" : "List", className: "ghost", type: "button" });
      list.addEventListener("click", () => adminDo("place", { placeId: p.placeId, listed: !p.listed }, "place-status").then(loadGames));
      $("places").append(el("div", { className: "place fixed", title: `Place ${p.placeId}, on the host's PC` },
        el("span", { textContent: p.name }), el("span", { className: "muted", textContent: p.genre }), el("span", { className: "muted", textContent: p.listed ? "Listed" : "Hidden" }), el("div", { className: "tools" }, list, adultToggle(p, adult), playtestToggle(p))));
    }
    $("flags").replaceChildren(...(flags.length ? flags : [null]).map((f) => !f ? el("div", { className: "muted", textContent: "Nothing flagged." }) : el("div", { className: "entry" },
      el("span", { className: "muted", textContent: new Date(f.at).toLocaleString() }),
      el("strong", { textContent: `${{ "age-gap": "Age gap", "age-request": "Age-gap sync request", "unsynced-pair": "Unsynced pair", "bio-age": "Bio age", "remote-abuse": "Changed client (game server)", "client-tamper": "Changed client (play page)" }[f.kind] || "Flag"}: @${f.name || "id " + f.userId}${f.count > 1 ? ` (x${f.count})` : ""}` }),
      el("span", { textContent: f.detail }),
      (() => { const b = el("button", { type: "button", className: "ghost", textContent: "Clear" }); b.addEventListener("click", () => adminDo("flag-clear", { id: f.id })); return b; })())));
    $("flags-scan").onclick = async () => { const r = await adminDo("flag-scan", {}); if (r) toast(`${r.found} bio(s) flagged`); };
    $("audit").replaceChildren(...audit.map((entry) => el("div", { className: "entry" },
      el("span", { className: "muted", textContent: new Date(entry.at).toLocaleString() }), el("strong", { textContent: entry.by }), el("span", { textContent: `${entry.action}${entry.detail ? `: ${entry.detail}` : ""}` }))));
  }
  /** A game's 18+ switch: only verified adults see it and can join it. */
  function adultToggle(p, adult) {
    const on = adult.has(p.placeId);
    const button = el("button", { textContent: on ? "18+ ✓" : "Mark 18+", className: on ? "" : "ghost", type: "button", title: on ? "For verified adults only. Click to open it to everyone." : "Make this game for verified adults only" });
    button.addEventListener("click", () => {
      if (!confirm(on ? `Open "${p.name}" to everyone, not only verified adults?` : `Make "${p.name}" 18+? Only accounts that passed the age check will see and join it; others in it now are taken out.`)) return;
      adminDo("place", { placeId: p.placeId, adult: !on }, "place-status").then(loadGames);
    });
    return button;
  }
  /** A game's playtest switch: on, only the admins and playtesters see and join it. */
  function playtestToggle(p) {
    const on = (state.admin.playtest ?? []).includes(p.placeId);
    const button = el("button", { textContent: on ? "Playtest ✓" : "Playtest", className: on ? "" : "ghost", type: "button",
      title: on ? "In playtesting: only admins and playtesters see and join it. Click to release it to everyone." : "Only admins and playtesters (Accounts → Playtester) see and join it" });
    button.addEventListener("click", () => {
      if (!confirm(on ? `Release "${p.name}" to everyone?` : `Put "${p.name}" in playtesting? Only admins and playtesters will see and join it.`)) return;
      adminDo("place", { placeId: p.placeId, playtest: !on }, "place-status").then(loadGames);
    });
    return button;
  }
  $("account-search").addEventListener("input", () => state.admin && renderAdmin());
  // ---- Discord (discord.js) ----
  function renderDiscord() {
    const d = state.admin?.discord;
    if (!d) return;
    const owner = !state.admin.limited;
    $("discord-form").hidden = !owner;
    $("discord-redirect").textContent = `${location.origin}/api/discord/callback`;
    $("discord-state").textContent = d.clientId && d.secretSet
      ? `Set up (application ${d.clientId}). ${d.required ? "Everyone must link Discord to play." : "Linking is optional."} ${d.linked} account${d.linked === 1 ? "" : "s"} linked. ${d.botSet ? "The bot sends password-reset codes." : "No bot token: no password resets."} ${d.guildId && d.botSet ? `New sign-ups are added to server ${d.guildId}.` : "New sign-ups are not added to a server."}`
      : "Not set up: nobody can link Discord yet, and nobody is asked to.";
    if (document.activeElement?.closest("#discord-form") === null) {
      $("discord-client-id").value = d.clientId;
      $("discord-required").checked = d.required;
      $("discord-guild").value = d.guildId ?? "";
    }
    $("discord-remove").hidden = !(d.clientId && d.secretSet);
    $("discord-ban-count").textContent = `(${d.bans})`;
    const q = $("discord-ban-search").value.trim().toLowerCase();
    const shown = d.list.filter((b) => !q || b.id.includes(q) || b.name.toLowerCase().includes(q));
    $("discord-ban-list").replaceChildren(...shown.slice(0, 400).map((b) => {
      const remove = el("button", { type: "button", className: "ghost small", textContent: "Lift" });
      remove.addEventListener("click", async () => {
        if (!confirm(`Lift the Discord ban on ${b.name || b.id}? (A site account banned for it stays banned: unban it in Accounts.)`)) return;
        await adminDo("discord-bans", { remove: b.id || b.name }, "discord-status");
        renderDiscord();
      });
      return el("div", { style: "display:flex;gap:8px;align-items:center;justify-content:space-between;padding:2px 0" },
        el("span", { textContent: `${b.name || "(no username)"} · ${b.id || "(no id)"}` }), remove);
    }));
  }
  $("discord-ban-search").addEventListener("input", renderDiscord);
  $("discord-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("discord-save").disabled = true;
    status("discord-status", "Checking with Discord…");
    const result = await adminDo("discord", { clientId: $("discord-client-id").value, clientSecret: $("discord-secret").value, required: $("discord-required").checked, guildId: $("discord-guild").value, botToken: $("discord-bot").value }, "discord-status");
    $("discord-secret").value = "";
    $("discord-bot").value = "";
    if (result) status("discord-status", "Saved", "ok");
    $("discord-save").disabled = false;
    renderDiscord();
  });
  $("discord-remove").addEventListener("click", async () => {
    if (!confirm("Remove the Discord setup? Nobody can link Discord, and nobody is asked to, until it is set up again.")) return;
    await adminDo("discord", { remove: true }, "discord-status");
    renderDiscord();
  });
  for (const [id, replace] of [["discord-ban-add", false], ["discord-ban-replace", true]]) {
    $(id).addEventListener("click", async () => {
      const text = $("discord-ban-text").value;
      if (!text.trim()) return status("discord-status", "Paste ids or usernames first.", "bad");
      if (replace && !confirm("Replace the whole ban list with what is pasted?")) return;
      const answer = await adminDo("discord-bans", { text, replace }, "discord-status");
      if (answer?.result) {
        $("discord-ban-text").value = "";
        status("discord-status", `${answer.result.added} added, ${answer.result.total} on the list${answer.result.banned.length ? `; banned now: ${answer.result.banned.join(", ")}` : ""}`, "ok");
      }
      renderDiscord();
    });
  }
  $("gift-give").addEventListener("click", async () => {
    const text = $("gift-text").value, coins = Number($("gift-coins").value);
    if (!text.trim()) return status("gift-status", "Paste the Discord ids first.", "bad");
    if (!confirm(`Give ${coins.toLocaleString("en-US")} Reggie Coins to each linked account in the list?`)) return;
    const answer = await adminDo("give-coins", { text, coins, gift: $("gift-name").value }, "gift-status");
    const r = answer?.result;
    if (r) status("gift-status", `Given to ${r.given.join(", ") || "nobody"}${r.already.length ? `; already had "${r.gift}": ${r.already.join(", ")}` : ""}${r.notLinked.length ? `; no linked account: ${r.notLinked.join(", ")}` : ""}`, r.notLinked.length ? "bad" : "ok");
  });
  $("stripe-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("stripe-save").disabled = true;
    status("stripe-status", "Checking with Stripe…");
    const result = await adminDo("stripe", { key: $("stripe-key").value, webhookSecret: $("stripe-webhook").value }, "stripe-status");
    $("stripe-key").value = ""; $("stripe-webhook").value = "";
    if (result) status("stripe-status", "Saved", "ok");
    $("stripe-save").disabled = false;
  });
  $("stripe-remove").addEventListener("click", () => { if (confirm("Remove the Stripe keys? Nobody can verify their age until new ones are set.")) adminDo("stripe", { remove: true }, "stripe-status"); });
  $("shop-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("shop-save").disabled = true;
    status("shop-status", "Checking with SellAuth…");
    const result = await adminDo("shop", { key: $("shop-key").value, shopId: $("shop-id").value, webhookSecret: $("shop-webhook").value }, "shop-status");
    $("shop-key").value = ""; $("shop-webhook").value = "";
    if (result) status("shop-status", "Saved", "ok");
    $("shop-save").disabled = false;
  });
  $("shop-remove").addEventListener("click", () => { if (confirm("Close the shop and clear its keys?")) adminDo("shop", { remove: true }, "shop-status"); });
  $("cookie-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("cookie-save").disabled = true;
    status("cookie-status", "Checking with Roblox…");
    const result = await adminDo("cookie", { cookie: $("cookie-input").value }, "cookie-status");
    $("cookie-input").value = "";
    if (result) status("cookie-status", "Saved", "ok");
    $("cookie-save").disabled = false;
  });
  $("cookie-remove").addEventListener("click", () => { if (confirm("Remove the alt's cookie from the site?")) adminDo("cookie", { remove: true }, "cookie-status"); });
  $("badge-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const result = await adminDo("badge", { action: "create", name: $("badge-name").value, icon: $("badge-icon").value, color: $("badge-color").value }, "badge-status");
    if (result) { e.target.reset(); status("badge-status", ""); }
  });
  $("place-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const file = $("place-file").files[0];
    if (!file) return;
    $("place-upload").disabled = true;
    status("place-status", `Uploading ${(file.size / 1e6).toFixed(1)} MB…`);
    try {
      // The next free place id (9000010 and up).
      const used = new Set([...state.admin.places.map((p) => p.placeId), ...state.games.map((g) => g.placeId)]);
      let placeId = 9000010; while (used.has(placeId)) placeId++;
      const query = new URLSearchParams({ name: $("place-name").value, genre: $("place-genre").value, max: $("place-max").value, ...($("place-adult").checked ? { adult: "1" } : {}) });
      const response = await fetch(`/api/admin/place/${placeId}?${query}`, { method: "PUT", body: file });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      e.target.reset();
      status("place-status", "Uploaded. The host's PC gets it the next time Host Online starts.", "ok");
      await Promise.all([loadAdmin(), loadGames()]);
    } catch (error) { status("place-status", error.message, "bad"); }
    finally { $("place-upload").disabled = false; }
  });

  // ---- game pages (gamepage.js) ----
  async function loadGamePage() {
    const select = $("gp-game");
    const keep = select.value;
    select.replaceChildren(...state.games.map((g) => el("option", { value: String(g.placeId), textContent: `${g.name} (${g.placeId})` })));
    if (keep && state.games.some((g) => String(g.placeId) === keep)) select.value = keep;
    if (!select.value) return;
    try {
      const { game } = await api(`/api/game/${select.value}`);
      $("gp-description").value = game.description ?? "";
      $("gp-thumbs").replaceChildren(...game.thumbs.map((url) => {
        const n = Number(url.split("/").pop());
        const remove = el("button", { type: "button", className: "danger", textContent: "Remove" });
        remove.addEventListener("click", async () => { if (await adminDo("game-info", { placeId: Number(select.value), removeThumb: n }, "gp-status")) loadGamePage(); });
        return el("figure", {}, el("img", { src: url, alt: "", loading: "lazy" }), remove);
      }));
    } catch (error) { status("gp-status", error.message, "bad"); }
  }
  $("gp-game").addEventListener("change", loadGamePage);
  $("gp-save").addEventListener("click", async () => {
    if (await adminDo("game-info", { placeId: Number($("gp-game").value), description: $("gp-description").value }, "gp-status")) status("gp-status", "Saved.", "ok");
  });
  $("gp-file").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    status("gp-status", "Uploading…");
    try {
      const response = await fetch(`/api/admin/game-thumb/${Number($("gp-game").value)}`, { method: "PUT", body: file });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      status("gp-status", "Added.", "ok");
      loadGamePage();
    } catch (error) { status("gp-status", error.message, "bad"); }
  });

  // ---- chat monitor (chatlog.js) ----
  const chat = { rows: [], newest: 0, oldest: 0, started: false, busy: false, all: false, found: null, search: 0 }; // found: a search's messages, shown instead of the live ones
  const CHAT_KEEP = 3000;
  const CHAT_ALL_MAX = 20000; // "Show all" stops here: a page of more rows than this gets slow to draw
  const pad = (n) => String(n).padStart(2, "0");
  /** The kind a row counts as in the monitor: team, whisper, room or public. */
  const chatKind = (r) => (r.kind === "private" ? "private" : r.kind === "team" ? "team" : r.scope.startsWith("room:") ? "room" : "public");
  function chatRow(r) {
    const when = new Date(r.at);
    const kind = chatKind(r);
    const [label, color] = kind === "private" ? [`WHISPER to ${r.to}`, "#ff80c4"] : kind === "team" ? ["TEAM", "#e0b040"] : kind === "room" ? [`ROOM ${r.room || r.scope.slice(5)}`, "#6cb4ff"] : ["PUBLIC", "#9a9aa6"];
    const who = r.dn && r.dn !== r.name ? `${r.dn} (${r.name})` : r.name;
    return el("div", { style: "padding:1px 0;word-break:break-word" },
      el("span", { style: "color:#8a8a96", textContent: `${when.toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${pad(when.getHours())}:${pad(when.getMinutes())}:${pad(when.getSeconds())} ` }),
      el("span", { style: `color:${color};font-weight:600;font-size:11px`, textContent: `[${label}] ` }),
      el("b", { textContent: `${who}: ` }),
      el("span", { textContent: r.text }));
  }
  function chatMatches(r) {
    const kind = $("chat-kind").value;
    if (kind && chatKind(r) !== kind) return false;
    // Several players (or words) at once: separate them with commas; a message shows when it matches any of them.
    const terms = $("chat-filter").value.toLowerCase().split(",").map((t) => t.trim()).filter(Boolean);
    return !terms.length || terms.some((q) => [r.name, r.dn, r.to, r.room, r.text].some((v) => String(v ?? "").toLowerCase().includes(q)));
  }
  function chatRender(stick = true) {
    const box = $("chat-log");
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    const from = chat.found ?? chat.rows, shown = from.filter(chatMatches);
    box.replaceChildren(...(shown.length ? shown.map(chatRow) : [el("div", { className: "muted", textContent: chat.found ? "Nothing found." : chat.rows.length ? "Nothing matches the filter." : "No chat yet." })]));
    $("chat-count").textContent = from.length ? `${shown.length} of ${from.length} ${chat.found ? "found" : "messages"}` : "";
    if (stick && atBottom) box.scrollTop = box.scrollHeight;
  }
  async function chatPoll(first = false) {
    if (chat.busy) return;
    chat.busy = true;
    try {
      const { rows } = await api(chat.newest ? `/api/admin/chat?after=${chat.newest}` : "/api/admin/chat");
      if (rows.length) {
        chat.rows.push(...rows);
        const keep = chat.all ? CHAT_ALL_MAX : CHAT_KEEP;
        if (chat.rows.length > keep) chat.rows.splice(0, chat.rows.length - keep);
        chat.newest = rows[rows.length - 1].id;
        if (!chat.oldest) chat.oldest = rows[0].id;
        if (!chat.found) chatRender(true);
      } else if (first) chatRender(true);
      if (first) $("chat-log").scrollTop = $("chat-log").scrollHeight;
    } catch (error) { if (first) toast(error.message); }
    finally { chat.busy = false; }
  }
  $("chat-filter").addEventListener("input", () => chatRender(false));
  $("chat-kind").addEventListener("change", () => chatRender(false));
  $("chat-older").addEventListener("click", async () => {
    if (chat.found) chatLive();
    try {
      const { rows } = await api(`/api/admin/chat?before=${chat.oldest || chat.newest + 1}&limit=300`);
      if (!rows.length) return toast("That is all there is.");
      chat.rows.unshift(...rows);
      chat.oldest = rows[0].id;
      chatRender(false);
    } catch (error) { toast(error.message); }
  });
  // Search: pages back through everything kept (or one day of it) and keeps only what matches.
  function chatLive() {
    chat.search++;
    chat.found = null;
    $("chat-live").hidden = true;
    $("chat-found").textContent = "";
    chatRender(false);
    $("chat-log").scrollTop = $("chat-log").scrollHeight;
  }
  $("chat-live").addEventListener("click", chatLive);
  $("chat-search").addEventListener("click", async () => {
    const day = $("chat-day").value;
    if (!day && !$("chat-filter").value.trim() && !$("chat-kind").value) return toast("Type a name or words in the filter, or pick a day.");
    const mine = ++chat.search, button = $("chat-search");
    let range = "", before = 0, read = 0;
    if (day) {
      const [y, m, d] = day.split("-").map(Number);
      range = `&from=${new Date(y, m - 1, d).getTime()}&to=${new Date(y, m - 1, d + 1).getTime()}`;
    } else range = "&from=1";
    chat.found = [];
    $("chat-live").hidden = false;
    button.disabled = true;
    try {
      for (;;) {
        const { rows } = await api(`/api/admin/chat?limit=500${range}${before ? `&before=${before}` : ""}`);
        if (mine !== chat.search) return;
        if (!rows.length) break;
        before = rows[0].id;
        read += rows.length;
        chat.found.unshift(...rows.filter(chatMatches));
        if (chat.found.length >= CHAT_ALL_MAX) { toast(`Stopped at ${chat.found.length} messages: narrow the filter or pick a day.`); break; }
        $("chat-found").textContent = `Searching… ${read} messages read, ${chat.found.length} found`;
      }
      $("chat-found").textContent = `${read} messages read, ${chat.found.length} found`;
    } catch (error) {
      toast(error.message);
      if (mine === chat.search) $("chat-found").textContent = `Stopped after ${read} messages (${chat.found.length} found): try again`;
    } finally {
      button.disabled = false;
      if (mine === chat.search) { chatRender(false); $("chat-log").scrollTop = 0; }
    }
  });
  // Show all: pages back through the whole kept history (14 days), up to CHAT_ALL_MAX messages.
  $("chat-all").addEventListener("click", async () => {
    if (chat.found) chatLive();
    const button = $("chat-all");
    button.disabled = true;
    try {
      chat.all = true;
      let pages = 0;
      for (;;) {
        if (chat.rows.length >= CHAT_ALL_MAX) { toast(`Showing the newest ${CHAT_ALL_MAX} messages: use Search all 14 days for older ones.`); break; }
        const { rows } = await api(`/api/admin/chat?before=${chat.oldest || chat.newest + 1}&limit=500`);
        if (!rows.length) break;
        chat.rows.unshift(...rows);
        chat.oldest = rows[0].id;
        button.textContent = `Loading… ${chat.rows.length}`;
        if (++pages % 4 === 0) await new Promise((r) => setTimeout(r, 0));
      }
      $("chat-kind").value = "";
      $("chat-filter").value = "";
      chatRender(false);
      $("chat-log").scrollTop = 0;
    } catch (error) { toast(error.message); }
    finally { button.disabled = false; button.textContent = "Show all"; }
  });
  // Every few seconds while the panel is on screen (the Admin page is open, the tab is in front, not paused).
  function chatStart() {
    if (chat.started) return;
    chat.started = true;
    chatPoll(true);
    setInterval(() => { if (!$("chat-pause").checked && !document.hidden && section.offsetParent !== null) chatPoll(); }, 3000);
  }

  // ---- site chat logs (sitechat.js) ----
  const sc = { chats: [], open: null, oldest: 0, rows: [], people: new Map(), timer: null };
  const scWhen = (at) => { const d = new Date(at); return `${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const scName = (p) => (p ? (p.displayName && p.displayName !== p.name ? `${p.displayName} (@${p.name})` : `@${p.name}`) : "?");
  async function scLoad() {
    try {
      const { chats } = await api(`/api/admin/sitechat?q=${encodeURIComponent($("sc-filter").value.trim())}`);
      sc.chats = chats;
      $("sc-count").textContent = chats.length ? `${chats.length} chats` : "";
      $("sc-list").replaceChildren(...(chats.length ? chats.map((c) => {
        const title = c.kind === "group" ? `👥 ${c.name || "Group"}` : c.members.map((p) => p?.displayName ?? "?").join(" ↔ ");
        const row = el("button", { type: "button", className: "ghost", style: `display:grid;width:100%;text-align:left;justify-items:start;justify-content:stretch;gap:1px;padding:6px 8px;margin:2px 0;min-height:0;${sc.open === c.id ? "outline:2px solid var(--accent)" : ""}` },
          el("strong", { textContent: title, style: "font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%" }),
          el("span", { className: "small muted", textContent: `${c.count} messages · ${scWhen(c.updated)}${c.kind === "group" ? ` · ${c.members.length} people` : ""}` }));
        row.addEventListener("click", () => scOpen(c.id));
        return row;
      }) : [el("div", { className: "muted small", style: "padding:6px", textContent: "No chats yet." })]));
    } catch (error) { toast(error.message); }
  }
  function scRender(stick) {
    const box = $("sc-log");
    const rows = sc.rows.map((m) => {
      const who = sc.people.get(m.userId);
      if (m.sys) return el("div", { className: "muted", style: "padding:1px 0;font-style:italic", textContent: `${scWhen(m.at)} ${scName(who)} ${m.sys}${m.target ? ` ${scName(sc.people.get(m.target))}` : ""}${m.name ? ` “${m.name}”` : ""}` });
      return el("div", { style: "padding:1px 0;word-break:break-word;white-space:pre-wrap" }, el("span", { style: "color:#8a8a96", textContent: `${scWhen(m.at)} ` }), el("b", { textContent: `${scName(who)}: ` }), el("span", { textContent: m.text }));
    });
    if (sc.rows.length >= 200 && sc.oldest) {
      const older = el("button", { type: "button", className: "ghost", textContent: "Older", style: "min-height:28px;margin-bottom:6px" });
      older.addEventListener("click", scOlder);
      rows.unshift(older);
    }
    box.replaceChildren(...(rows.length ? rows : [el("div", { className: "muted", textContent: "No messages." })]));
    if (stick) box.scrollTop = box.scrollHeight;
  }
  async function scOpen(id) {
    sc.open = id;
    try {
      const data = await api(`/api/admin/sitechat/${id}`);
      sc.people = new Map(data.people.map((p) => [p.id, p]));
      sc.rows = data.messages; sc.oldest = data.messages[0]?.id ?? 0;
      const c = data.chat;
      $("sc-head").textContent = `${c.kind === "group" ? `Group “${c.name}” · owner ${scName(sc.people.get(c.owner))} · ` : "Direct chat · "}members: ${c.memberIds.map((m) => scName(sc.people.get(m))).join(", ")}`;
      scRender(true);
      scLoad();
    } catch (error) { toast(error.message); }
  }
  async function scOlder() {
    try {
      const data = await api(`/api/admin/sitechat/${sc.open}?before=${sc.oldest}`);
      for (const p of data.people) sc.people.set(p.id, p);
      if (!data.messages.length) return toast("That is all there is.");
      sc.rows.unshift(...data.messages); sc.oldest = data.messages[0].id;
      scRender(false);
    } catch (error) { toast(error.message); }
  }
  let scFilterTimer = null;
  $("sc-filter").addEventListener("input", () => { clearTimeout(scFilterTimer); scFilterTimer = setTimeout(scLoad, 300); });
  $("sc-refresh").addEventListener("click", () => (sc.open ? scOpen(sc.open) : scLoad()));

  // ---- FPS reports (fpslog.js) ----
  const FPS_COLORS = { bad: "#e5484d", meh: "#f5a524", good: "#3dd68c" };
  const fpsColor = (v) => (v === null || v === undefined ? "" : v < 30 ? FPS_COLORS.bad : v < 50 ? FPS_COLORS.meh : FPS_COLORS.good);
  const fmt = (v, unit = "") => (v === null || v === undefined ? "–" : `${Math.round(v * 10) / 10}${unit}`);
  const big = (v) => (v === null || v === undefined ? "–" : v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(1)}k` : String(Math.round(v)));
  const ago = (at) => { const m = Math.round((Date.now() - at) / 60000); return m < 1 ? "now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
  const fpsCell = (v) => el("td", { textContent: fmt(v), style: `color:${fpsColor(v)};font-weight:600;text-align:right` });
  const cell = (text, right = true) => el("td", { textContent: text, style: right ? "text-align:right" : "" });
  const TABLE_STYLE = "width:100%;border-collapse:collapse;margin:4px 0 14px";
  function fpsTable(title, first, rows) {
    const head = el("tr", {}, ...[first, "Reports", "Players", "FPS", "Slow", "Under 30", "Spikes", "Frame ms", "Render ms", "Game ms", "GPU / other ms", "Draws", "Memory"].map((h, i) => el("th", { textContent: h, style: `text-align:${i ? "right" : "left"};padding:3px 6px;border-bottom:1px solid var(--line, #3a3a44)` })));
    const body = rows.map((g) => el("tr", {}, cell(g.key, false), cell(String(g.reports)), cell(String(g.players)), fpsCell(g.fps), fpsCell(g.low), cell(g.under30 === null ? "–" : `${g.under30}%`), cell(fmt(g.spikes)), cell(fmt(g.frame)), cell(fmt(g.cpu)), cell(fmt(g.beat)), cell(fmt(g.other)), cell(big(g.draws)), cell(g.mem ? `${Math.round(g.mem)} MB` : "–")));
    for (const tr of body) for (const td of tr.children) td.style.padding = "3px 6px";
    return [el("h3", { textContent: title, style: "margin:10px 0 2px;font-size:14px" }), el("div", { style: "overflow-x:auto" }, el("table", { style: TABLE_STYLE }, head, ...body))];
  }
  const simpleTable = (title, headers, rows, note) => [
    el("h3", { textContent: title, style: "margin:10px 0 2px;font-size:14px" }),
    ...(note ? [el("p", { className: "muted", textContent: note, style: "margin:0 0 4px;font-size:12px" })] : []),
    el("div", { style: "overflow-x:auto" }, el("table", { style: TABLE_STYLE },
      el("tr", {}, ...headers.map((h, i) => el("th", { textContent: h, style: `text-align:${i ? "right" : "left"};padding:3px 6px;white-space:nowrap` }))),
      ...rows.map((row) => el("tr", {}, ...row.map((v, i) => { const td = cell(String(v ?? "–"), i === 0 ? false : true); td.style.padding = "3px 6px"; return td; }))))) ];
  const pc = (v) => (v === null || v === undefined ? "–" : `${v}%`);
  function stutterTables(st) {
    if (!st) return [];
    const rows = [{ key: "All", ...st.total }, ...st.groups];
    const out = simpleTable("Slow frames (over 34 ms): what each looked like", ["Device", "Reports", "Slow frames", "Per report", "Game script", "Physics", "Render prep", "Loading", "Waiting (GPU / page)", "Gap s", "Regular %"],
      rows.map((g) => [g.key, g.reports, g.slowFrames, fmt(g.perReport), pc(g.script), pc(g.physics), pc(g.render), pc(g.loading), pc(g.waiting), fmt(g.gap), pc(g.reg)]),
      "From the game's own reports. Gap is the median seconds between slow frames, Regular the share of gaps within 15% of it: a high Regular points at something on a timer. Waiting means the frame was slow with no game, physics, render or loading cause: the graphics chip or the page.");
    const pg = [{ key: "All", ...st.page }, ...st.pageGroups];
    return [...out, ...simpleTable("Page timing (the browser's own frame gaps, every minute)", ["Renderer", "Samples", "Median gap ms", "Slowest 5% ms", "Slowest 1% ms", "Missed refreshes", "Long tasks / min", "Long task ms / min", "Gap s", "Regular %"],
      pg.map((g) => [g.key, g.samples, fmt(g.p50), fmt(g.p95), fmt(g.p99), pc(g.missed), fmt(g.longs), fmt(g.longMs), fmt(g.gap), pc(g.reg)]))];
  }
  function playersTable(players) {
    const byId = new Map((state.admin?.accounts ?? []).map((a) => [a.id, a]));
    const places = new Map((state.admin?.places ?? []).map((p) => [p.placeId, p.name]));
    const head = el("tr", {}, ...["Player", "Device", "FPS", "Slow", "Last FPS", "Spikes", "Frame ms", "Render ms", "Game ms", "Draws", "Memory", "In server", "Nearby", "Graphics", "Screen", "Game", "Browser · GPU", "Last report", "Lag report"].map((h, i) => el("th", { textContent: h, style: `text-align:${i < 2 ? "left" : "right"};padding:3px 6px;border-bottom:1px solid var(--line, #3a3a44);white-space:nowrap` })));
    const body = players.map((p) => {
      const a = byId.get(p.uid);
      const d = p.latest;
      const kind = `${d.touch ? "Phone" : "Computer"}${d.perf ? ` · ${d.perf.split(",").filter((o) => o !== "lite").join(", ") || "lite"}` : ""}${d.auto ? ` · auto: ${d.auto}` : ""}`;
      const tr = el("tr", {}, el("td", {}, a ? nameNode(a) : el("span", { textContent: `#${p.uid}` })), cell(kind, false), fpsCell(p.fps), fpsCell(p.low), fpsCell(d.fps), cell(fmt(d.spikes)), cell(fmt(d.frame)), cell(fmt(d.cpu)), cell(fmt(d.beat)), cell(big(d.draws)), cell(d.mem ? `${Math.round(d.mem)} MB` : "–"),
        cell(fmt(d.players)), cell(fmt(d.near)), cell(d.quality ? String(d.quality) : "auto"), cell(d.vw ? `${Math.round(d.vw)}×${Math.round(d.vh)}` : "–"), cell(places.get(p.place) ?? String(p.place), false), cell(p.hw ? `${p.hw.browser} · ${p.hw.os} · ${(p.hw.renderer || "?").toUpperCase()} · ${(p.hw.gpu || p.hw.adapter || "").replace(/^ANGLE \(|\)$/g, "").slice(0, 50)}${p.hw.cores ? ` · ${p.hw.cores} threads` : ""}` : "–", false), cell(ago(p.at)),
        el("td", {}, p.lagAt ? el("button", { type: "button", className: "ghost", textContent: `View (${ago(p.lagAt)})`, style: "padding:1px 8px;font-size:12px", onclick: () => showLag(p.uid, a ? a.name : `#${p.uid}`) }) : el("span", { className: "muted", textContent: "–" })));
      for (const td of tr.children) { td.style.padding = "3px 6px"; td.style.whiteSpace = "nowrap"; }
      return tr;
    });
    return [el("h3", { textContent: "Players (slowest first; FPS and Slow are their medians over the period)", style: "margin:10px 0 2px;font-size:14px" }), el("div", { style: "overflow-x:auto;max-height:420px;overflow-y:auto" }, el("table", { style: TABLE_STYLE }, head, ...body))];
  }
  // A player's newest lag report (server/tools/client-scripts/lag-report): shown under the FPS card, with a download.
  async function showLag(uid, who) {
    const box = $("fps-lag");
    box.replaceChildren(el("p", { className: "muted", textContent: `Loading ${who}'s lag report ...` }));
    try {
      const r = await api(`/api/admin/lag?uid=${uid}`);
      const save = el("button", { type: "button", className: "ghost", textContent: "Download", onclick: () => {
        const url = URL.createObjectURL(new Blob([r.text], { type: "text/plain;charset=utf-8" }));
        const link = el("a", { href: url, download: `lag-report-${who.replace(/[^\w-]/g, "")}-${new Date(r.at).toISOString().slice(0, 16).replace(/[:T]/g, "-")}.txt` });
        document.body.appendChild(link); link.click(); link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      } });
      const close = el("button", { type: "button", className: "ghost", textContent: "Close", onclick: () => box.replaceChildren() });
      box.replaceChildren(
        el("h3", { textContent: `Lag report: ${who} (${ago(r.at)}, the newest; every 3 minutes, 12 s each)`, style: "margin:10px 0 4px;font-size:14px" }),
        el("div", { style: "display:flex;gap:8px;margin-bottom:6px" }, save, close),
        el("pre", { textContent: r.text, style: "white-space:pre;overflow:auto;max-height:520px;font-size:12px;padding:8px;border:1px solid var(--line, #3a3a44);border-radius:6px" }));
      box.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } catch (e) { box.replaceChildren(el("p", { className: "muted", textContent: e.message || "No lag report." })); }
  }
  let fpsBusy = false;
  async function loadFps() {
    if (fpsBusy) return;
    fpsBusy = true;
    const box = $("fps-body");
    try {
      const placeSelect = $("fps-place");
      if (placeSelect.options.length === 1) for (const p of state.admin?.places ?? []) placeSelect.append(el("option", { value: String(p.placeId), textContent: p.name }));
      const r = await api(`/api/admin/fps?hours=${$("fps-hours").value}&place=${placeSelect.value}`);
      const t = r.total;
      $("fps-count").textContent = t.reports ? `${t.reports} reports from ${t.players} players` : "";
      if (!t.reports) { box.replaceChildren(el("p", { className: "muted", textContent: "No reports in this period yet. Games send them once the host PC has the update with the FPS reporter." })); return; }
      const line = el("p", {}, "Overall: ", el("b", { textContent: `${fmt(t.fps)} fps`, style: `color:${fpsColor(t.fps)}` }), ` median, slow frames ${fmt(t.low)} fps, ${t.under30}% of reports under 30 fps; a frame ${fmt(t.frame, " ms")}: render ${fmt(t.cpu, " ms")}, game ${fmt(t.beat, " ms")}, GPU / other ${fmt(t.other, " ms")}; ${big(t.draws)} draws, ${big(t.tris)} triangles.${r.capped ? " (Only the newest 20,000 reports are counted.)" : ""}`);
      box.replaceChildren(line,
        ...fpsTable("By device", "Device · mode", r.groups),
        ...fpsTable("By players in the server", "Players", r.byServerPlayers),
        ...fpsTable("By other players within 100 studs", "Nearby", r.byNearby),
        ...(r.bySwitches.length ? fpsTable("Phones and Performance mode, by switches", "Switches", r.bySwitches) : []),
        ...fpsTable("By graphics level", "Graphics", r.byQuality),
        ...fpsTable("By renderer", "Device · renderer", r.byRenderer ?? []),
        ...fpsTable("By browser and system", "Device · browser", r.byBrowser ?? []),
        ...fpsTable("By graphics chip", "Graphics chip", r.byGpu ?? []),
        ...stutterTables(r.stutter),
        ...playersTable(r.players));
    } catch (error) { box.replaceChildren(el("p", { className: "muted", textContent: error.message })); }
    finally { fpsBusy = false; }
  }
  $("fps-refresh").addEventListener("click", loadFps);
  $("fps-place").addEventListener("change", loadFps);
  $("fps-hours").addEventListener("change", loadFps);
  setInterval(() => { if (!document.hidden && section.offsetParent !== null) loadFps(); }, 60_000);

  // ---- host log (hostlog.js) ----
  const hostlog = { rows: [], newest: 0, oldest: 0, busy: false, started: false };
  const HOSTLOG_KEEP = 5000;
  const PROBLEM = /error|panic|stalled|slow:|failed|warn|refused|crash|exit|closed|timed? ?out/i;
  const time = (at) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  function hostlogRender(stick) {
    const box = $("hostlog");
    const atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 30;
    const q = $("hostlog-filter").value.trim().toLowerCase();
    const problems = $("hostlog-errors").checked;
    const shown = hostlog.rows.filter((r) => (!q || r.line.toLowerCase().includes(q)) && (!problems || PROBLEM.test(r.line)));
    box.textContent = shown.length ? shown.map((r) => `${time(r.at)}  ${r.line}`).join("\n") : (hostlog.rows.length ? "Nothing matches." : "No log yet: the host sends it once it has the update with the log forwarder.");
    $("hostlog-count").textContent = hostlog.rows.length ? `${shown.length} of ${hostlog.rows.length} lines` : "";
    if (stick && atBottom) box.scrollTop = box.scrollHeight;
  }
  async function hostlogPoll(first = false) {
    if (hostlog.busy) return;
    hostlog.busy = true;
    try {
      const { rows } = await api(hostlog.newest ? `/api/admin/hostlog?after=${hostlog.newest}&limit=2000` : "/api/admin/hostlog?limit=1000");
      if (rows.length) {
        hostlog.rows.push(...rows);
        if (hostlog.rows.length > HOSTLOG_KEEP) hostlog.rows.splice(0, hostlog.rows.length - HOSTLOG_KEEP);
        hostlog.newest = rows[rows.length - 1].id;
        if (!hostlog.oldest) hostlog.oldest = rows[0].id;
      }
      hostlogRender(true);
      if (first) $("hostlog").scrollTop = $("hostlog").scrollHeight;
    } catch (error) { if (first) toast(error.message); }
    finally { hostlog.busy = false; }
  }
  $("hostlog-filter").addEventListener("input", () => hostlogRender(false));
  $("hostlog-errors").addEventListener("change", () => hostlogRender(false));
  $("hostlog-older").addEventListener("click", async () => {
    try {
      const { rows } = await api(`/api/admin/hostlog?before=${hostlog.oldest || hostlog.newest + 1}&limit=1000`);
      if (!rows.length) return toast("That is all there is.");
      hostlog.rows.unshift(...rows);
      hostlog.oldest = rows[0].id;
      hostlogRender(false);
    } catch (error) { toast(error.message); }
  });
  function hostlogStart() {
    if (hostlog.started) return;
    hostlog.started = true;
    hostlogPoll(true);
    setInterval(() => { if (!$("hostlog-pause").checked && !document.hidden && section.offsetParent !== null) hostlogPoll(); }, 5000);
  }

  return { load: () => { loadAdmin().then(loadFps); loadGamePage(); chatStart(); hostlogStart(); scLoad(); } };
}
