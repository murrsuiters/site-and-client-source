// The coming soon screen (website/src/comingsoon.js) against a local site:
//   node website/tools/build.mjs --local && (cd website/dist/cloudflare/local && npx wrangler dev --port 8787)
//   node website/tests/test-coming-soon.mjs [http://127.0.0.1:8787]
// Makes accounts (reggie as admin, a player, a tester) and checks: off by
// default, on without a date, a date ahead and one that has passed, who gets
// past it (admin, early tester) and who does not, that a join is refused while
// it is up, and that only the admin can change it.
import { readFileSync } from "node:fs";

const site = process.argv[2] ?? "http://127.0.0.1:8787";
const hostKey = readFileSync(new URL("../../server/cloudflare-host-key.txt", import.meta.url), "utf8").trim();
let failures = 0;
const check = (ok, what, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${what}${!ok && extra ? ` -- ${extra}` : ""}`); if (!ok) failures++; };

class Visitor {
  cookie = "";
  ip = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`; // its own address, so the rate limits don't pool runs
  async call(method, path, body, headers = {}) {
    const response = await fetch(site + path, { method, redirect: "manual", headers: { "CF-Connecting-IP": this.ip, ...(body ? { "Content-Type": "application/json" } : {}), ...(this.cookie ? { Cookie: this.cookie } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    const set = response.headers.get("set-cookie");
    if (set) this.cookie = set.split(";")[0];
    return { status: response.status, data: await response.json().catch(() => null) };
  }
}
const suffix = Date.now().toString(36).slice(-5);
const player = new Visitor(), tester = new Visitor(), admin = new Visitor(), guest = new Visitor();
const names = { player: `player${suffix}`, tester: `tester${suffix}` };

// reggie: the admin account (a name that is taken keeps its password: sign in instead).
const password = `pw-${suffix}-test`;
const adminPassword = "reggie-test-pw-1"; // the same in website/tests/test-coming-soon.mjs and the browser test, so either runs first
let made = await admin.call("POST", "/api/auth/register", { username: "reggie", password: adminPassword });
if (made.status !== 200) made = await admin.call("POST", "/api/auth/login", { username: "reggie", password: adminPassword });
if (made.status !== 200) { console.log("SKIP: an account named reggie exists here with another password; use a fresh database (rm -r dist/cloudflare/local/.wrangler)"); process.exit(0); }
const given = await admin.call("POST", "/__host/admin", { username: "reggie", admin: true }, { "X-Reggie-Key": hostKey });
check(given.status === 200, "the host's key gives reggie the admin role", JSON.stringify(given));
const me = await player.call("POST", "/api/auth/register", { username: names.player, password });
check(me.status === 200, "a player signs up");
const testerAccount = await tester.call("POST", "/api/auth/register", { username: names.tester, password });
check(testerAccount.status === 200, "another account signs up");

// Every account says its age before it can join anything (host.js join).
for (const who of [admin, player, tester]) await who.call("POST", "/api/account/profile", { age: 25 });
const status = async (who) => (await who.call("GET", "/api/coming-soon")).data;
const join = async (who) => (await who.call("POST", "/v1/join-game", { placeId: 1 }));

let s = await status(guest);
check(s?.active === false, "off by default", JSON.stringify(s));
let j = await join(player);
check(j.status !== 403, "a join is not refused while it is off", `${j.status} ${JSON.stringify(j.data)}`);

// Only the admin changes it.
check((await player.call("POST", "/api/admin/coming-soon", { enabled: true })).status === 403, "a player can't turn it on");
check((await guest.call("POST", "/api/admin/coming-soon", { enabled: true })).status === 401, "a visitor can't turn it on");

// On, no date.
let r = await admin.call("POST", "/api/admin/coming-soon", { enabled: true, date: null });
check(r.status === 200 && r.data.comingSoon.enabled === true && r.data.comingSoon.date === null, "the admin turns it on without a date", JSON.stringify(r));
s = await status(guest);
check(s?.active === true && s.date === null && s.access === false, "visitors see it, no date", JSON.stringify(s));
s = await status(player);
check(s?.active === true && s.access === false && s.signedIn === true, "a signed-in player still sees it", JSON.stringify(s));
s = await status(admin);
check(s?.active === true && s.access === true, "the admin gets past it", JSON.stringify(s));
j = await join(player);
check(j.status === 403 && /coming soon/i.test(j.data?.error ?? ""), "a join is refused for a player", `${j.status} ${JSON.stringify(j.data)}`);
j = await join(guest);
check(j.status === 403, "a join is refused for a guest", `${j.status}`);
j = await join(admin);
check(j.status !== 403, "the admin's join is not refused here", `${j.status} ${JSON.stringify(j.data)}`);

// The early tester role.
const list = await admin.call("GET", "/api/admin");
const testerId = list.data.accounts.find((a) => a.name === names.tester)?.id;
check(Boolean(testerId) && list.data.comingSoon?.enabled === true, "the panel lists the accounts and the setting");
r = await admin.call("POST", "/api/admin/tester", { userId: testerId, tester: true });
check(r.status === 200, "the admin gives the early tester role", JSON.stringify(r));
s = await status(tester);
check(s?.active === true && s.access === true, "the tester gets past it", JSON.stringify(s));
j = await join(tester);
check(j.status !== 403, "the tester's join is not refused", `${j.status} ${JSON.stringify(j.data)}`);
check((await admin.call("GET", "/api/admin")).data.accounts.find((a) => a.id === testerId)?.tester === true, "the panel shows who is a tester");
check((await player.call("POST", "/api/admin/tester", { userId: testerId, tester: false })).status === 403, "a player can't take the role away");

// A date ahead, then one that passed.
const ahead = Date.now() + 3 * 864e5;
r = await admin.call("POST", "/api/admin/coming-soon", { enabled: true, date: ahead });
check(r.status === 200 && r.data.comingSoon.date === ahead, "a date ahead is kept", JSON.stringify(r));
s = await status(guest);
check(s?.active === true && s.date === ahead, "visitors get the date for the countdown", JSON.stringify(s));
r = await admin.call("POST", "/api/admin/coming-soon", { enabled: true, date: new Date(Date.now() + 1000).toISOString() });
check(r.status === 200, "a date can be sent as text");
await new Promise((resolve) => setTimeout(resolve, 1500));
s = await status(guest);
check(s?.active === false, "the site opens by itself when the date passes", JSON.stringify(s));
j = await join(player);
check(j.status !== 403, "joins open with it", `${j.status}`);
check((await admin.call("POST", "/api/admin/coming-soon", { enabled: true, date: "not a date" })).status === 400, "a bad date is refused");
check((await admin.call("POST", "/api/admin/coming-soon", { enabled: true, date: Date.now() + 20 * 365 * 864e5 })).status === 400, "a date decades away is refused");

// Off again; the role goes away.
r = await admin.call("POST", "/api/admin/coming-soon", { enabled: false, date: null });
check(r.status === 200 && (await status(guest)).active === false, "the admin turns it off");
await admin.call("POST", "/api/admin/tester", { userId: testerId, tester: false });
check((await admin.call("GET", "/api/admin")).data.accounts.find((a) => a.id === testerId)?.tester === false, "the role is taken away");
const audit = (await admin.call("GET", "/api/admin")).data.audit.map((a) => a.action);
check(["coming soon on", "coming soon off", "early tester given", "early tester taken"].every((a) => audit.includes(a)), "every change is in the audit log", audit.slice(0, 8).join(", "));

console.log(failures ? `${failures} FAILED` : "all passed");
process.exit(failures ? 1 : 0);
