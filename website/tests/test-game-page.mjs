// A game's page (website/src/gamepage.js) against a local site:
//   node website/tools/build.mjs --local && (cd website/dist/cloudflare/local && npx wrangler dev --port 8787)
//   node website/tests/test-game-page.mjs [http://127.0.0.1:8787]
// Uploads a small place as the admin, fills the presence table as the host's PC does, and checks the
// page's data (figures, servers and who is in them), the description and pictures only the admin
// can change, what a picture may be, and that a join counts as a visit.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";

const site = process.argv[2] ?? "http://127.0.0.1:8787";
const hostKey = readFileSync(new URL("../../server/cloudflare-host-key.txt", import.meta.url), "utf8").trim();
let failures = 0;
const check = (ok, what, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${what}${!ok && extra ? ` -- ${extra}` : ""}`); if (!ok) failures++; };

class Visitor {
  cookie = "";
  ip = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
  async call(method, path, body, headers = {}, raw = false) {
    const response = await fetch(site + path, { method, redirect: "manual", headers: { "CF-Connecting-IP": this.ip, ...(body && !raw ? { "Content-Type": "application/json" } : {}), ...(this.cookie ? { Cookie: this.cookie } : {}), ...headers }, body: body ? (raw ? body : JSON.stringify(body)) : undefined });
    const set = response.headers.get("set-cookie");
    if (set) this.cookie = set.split(";")[0];
    const type = response.headers.get("content-type") ?? "";
    return { status: response.status, type, data: type.includes("json") ? await response.json().catch(() => null) : null };
  }
}
const suffix = Date.now().toString(36).slice(-5);
const admin = new Visitor(), player = new Visitor(), guest = new Visitor();
const adminPassword = "reggie-test-pw-1";
let made = await admin.call("POST", "/api/auth/register", { username: "reggie", password: adminPassword });
if (made.status !== 200) made = await admin.call("POST", "/api/auth/login", { username: "reggie", password: adminPassword });
if (made.status !== 200) { console.log("SKIP: an account named reggie exists here with another password; use a fresh database"); process.exit(0); }
await admin.call("POST", "/__host/admin", { username: "reggie", admin: true }, { "X-Reggie-Key": hostKey });
check((await player.call("POST", "/api/auth/register", { username: `pg${suffix}`, password: `pw-${suffix}-test` })).status === 200, "a player signs up");
await admin.call("POST", "/api/account/profile", { age: 30 });

// A place with 20 players per server, and the host's PC online.
const place = 9000010 + Math.floor(Math.random() * 1000);
const file = "<roblox!" + "x".repeat(200);
const up = await fetch(`${site}/api/admin/place/${place}?name=Tower%20of%20Test&genre=Obby&max=20`, { method: "PUT", headers: { Cookie: admin.cookie, "CF-Connecting-IP": admin.ip }, body: file });
check(up.status === 200, "the admin uploads a place", `${up.status}`);
// The site checks that the PC answers before it takes its address: a stand-in that does.
const fakePc = createServer((req, res) => { res.setHeader("Content-Type", "application/json"); res.end("{}"); }).listen(0, "127.0.0.1");
await new Promise((resolve) => fakePc.once("listening", resolve));
const reg = await admin.call("POST", "/__host", { key: hostKey, origin: `http://127.0.0.1:${fakePc.address().port}`, places: [{ placeId: place, name: "Tower of Test", genre: "Obby" }] });
check(reg.status === 200, "the host's PC registers", JSON.stringify(reg.data));
const presence = (userId, gameId) => admin.call("POST", "/__host/presence", { userId, online: true, placeId: place, gameId, name: `u${userId}` }, { "X-Reggie-Key": hostKey });
for (let i = 0; i < 7; i++) await presence(5000 + i, `local-${place}`);
for (let i = 0; i < 3; i++) await presence(5100 + i, `local-${place}:2`);

let r = await player.call("GET", `/api/game/${place}`);
check(r.status === 200 && r.data.game.name === "Tower of Test" && r.data.game.maxPlayers === 20, "the page's data has the game", JSON.stringify(r.data?.game));
check(r.data?.game.players === 10 && r.data.game.online === true, "ten playing, host online");
check(r.data?.servers.length === 2 && r.data.servers[0].id === String(place) && r.data.servers[0].players === 7 && r.data.servers[1].id === `${place}:2` && r.data.servers[1].players === 3, "two servers, the fuller first", JSON.stringify(r.data?.servers));
check(r.data?.servers[0].users.length === 7 && /^[0-9a-f]{4}(-[0-9a-f]{4}){1,2}$/.test(r.data.servers[0].tag), "each server lists its players and has an id");
check((await guest.call("GET", `/api/game/${place}`)).status === 200, "a visitor can open it too");
// The host tells the site each server's random id (a join's presence call, and the 20 s sync); the page shows it, and nothing derived from the number.
const jobA = "4c35-43a6-0b9e", jobB = "9f02-1d7a-c3e8";
await admin.call("POST", "/__host/presence", { userId: 5000, online: true, placeId: place, gameId: `local-${place}`, jobId: jobA, name: "u5000" }, { "X-Reggie-Key": hostKey });
await admin.call("POST", "/__host/presence-sync", { at: Date.now(), players: [...Array(7)].map((_, i) => ({ userId: 5000 + i, placeId: place, gameId: `local-${place}`, name: `u${5000 + i}` })).concat([...Array(3)].map((_, i) => ({ userId: 5100 + i, placeId: place, gameId: `local-${place}:2`, name: `u${5100 + i}` }))), jobs: { [`local-${place}`]: jobA, [`local-${place}:2`]: jobB } }, { "X-Reggie-Key": hostKey });
r = await player.call("GET", `/api/game/${place}`);
check(r.data?.servers[0].tag === jobA && r.data.servers[1].tag === jobB && r.data.servers[0].job === jobA, "each server shows the random id the host gave it", JSON.stringify(r.data?.servers.map((x) => [x.id, x.tag])));
// (the site keeps rows younger than 3 s, a join that arrived meanwhile: so the sync comes later than that)
await new Promise((resolve) => setTimeout(resolve, 3500));
await admin.call("POST", "/__host/presence-sync", { at: Date.now(), players: [{ userId: 5100, placeId: place, gameId: `local-${place}:2`, name: "u5100" }], jobs: { [`local-${place}:2`]: jobB } }, { "X-Reggie-Key": hostKey });
r = await player.call("GET", `/api/game/${place}`);
check(r.data?.servers.length === 1 && r.data.servers[0].tag === jobB, "a server that is gone from the host's list is gone from the page, and its id with it", JSON.stringify(r.data?.servers.map((x) => [x.id, x.tag])));
for (let i = 0; i < 7; i++) await presence(5000 + i, `local-${place}`);
for (let i = 1; i < 3; i++) await presence(5100 + i, `local-${place}:2`);
check((await player.call("GET", "/api/game/777000111")).status === 404, "a game that doesn't exist is a 404");
check((await player.call("GET", "/api/game/12abc")).status === 404, "a bad id is a 404");
const list = (await player.call("GET", "/api/games")).data.games.find((g) => g.placeId === place);
check(list && !list.thumb, "the games list has no picture before one is added");

// The description and pictures: the admin only.
check((await player.call("POST", "/api/admin/game-info", { placeId: place, description: "x" })).status === 403, "a player can't change the description");
check((await guest.call("POST", "/api/admin/game-info", { placeId: place, description: "x" })).status === 401, "a visitor can't either");
r = await admin.call("POST", "/api/admin/game-info", { placeId: place, description: "Can you be the first to the top?\nNo checkpoints." });
check(r.status === 200 && r.data.description.startsWith("Can you"), "the admin sets the description", JSON.stringify(r));
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const put = (who, body) => fetch(`${site}/api/admin/game-thumb/${place}`, { method: "PUT", headers: { Cookie: who.cookie, "CF-Connecting-IP": who.ip }, body });
check((await put(player, png)).status === 403, "a player can't add a picture");
check((await put(admin, Buffer.from("<html><script>alert(1)</script></html>"))).status === 400, "a page that says it is a picture is refused");
check((await put(admin, Buffer.alloc(3.5 * 1024 * 1024, 0x89))).status === 413, "a picture over 3 MB is refused");
const added = await put(admin, png);
check(added.status === 200, "the admin adds a picture", `${added.status}`);
r = await player.call("GET", `/api/game/${place}`);
check(r.data?.game.thumbs.length === 1 && r.data.game.description.includes("No checkpoints"), "the page has the picture and the description");
const img = await fetch(site + r.data.game.thumbs[0]);
check(img.status === 200 && img.headers.get("content-type") === "image/png" && img.headers.get("x-content-type-options") === "nosniff" && Buffer.from(await img.arrayBuffer()).equals(png), "the picture is served as a PNG");
check((await player.call("GET", "/api/games")).data.games.find((g) => g.placeId === place)?.thumb === r.data.game.thumbs[0], "the games list carries its first picture");
for (let i = 0; i < 8; i++) await put(admin, png);
check((await put(admin, png)).status === 400, "a game has at most 8 pictures");
const n = Number(r.data.game.thumbs[0].split("/").pop());
check((await admin.call("POST", "/api/admin/game-info", { placeId: place, removeThumb: n })).status === 200 && (await fetch(site + r.data.game.thumbs[0])).status === 404, "a picture can be removed");

// Ages (profile-rules.mjs, host.js join): required, 16 to 99, and under 18 stays out of games with name tags.
const joinAs = (who) => who.call("POST", "/v1/join-game", { placeId: place });
let r2 = await joinAs(player);
check(r2.status === 403 && /age/i.test(r2.data?.error ?? ""), "an account with no age can't join", `${r2.status} ${JSON.stringify(r2.data)}`);
check((await player.call("POST", "/api/account/profile", { age: null })).status === 400, "an age can't be emptied");
check((await player.call("POST", "/api/account/profile", { age: 15 })).status === 400, "an age under 16 is refused");
check((await player.call("POST", "/api/account/profile", { age: 100 })).status === 400, "an age over 99 is refused");
check((await player.call("POST", "/api/account/profile", { age: 34, gender: "Female" })).status === 200, "a 34-year-old is accepted (the old limit was 29)");
check((await admin.call("POST", "/api/admin/place", { placeId: place, nameTags: true })).status === 200, "the admin turns name tags on for the game");
const kid = new Visitor();
await kid.call("POST", "/api/auth/register", { username: `kid${suffix}`, password: `pw-${suffix}-test` });
await kid.call("POST", "/api/account/profile", { age: 17 });
r2 = await joinAs(kid);
check(r2.status === 403 && /18/.test(r2.data?.error ?? ""), "a 17-year-old can't join a game with name tags", `${r2.status} ${JSON.stringify(r2.data)}`);
check(((await admin.call("GET", "/api/admin")).data.audit ?? []).some((e) => e.action === "under-18 join refused" && e.detail.includes(`kid${suffix}`)), "the refused 17-year-old is named in the admin log");
await kid.call("POST", "/api/account/profile", { age: 25 });
check(((await admin.call("GET", "/api/admin")).data.audit ?? []).some((e) => e.action === "age changed" && e.detail.includes("17 -> 25")), "changing an age is logged (17 -> 25)");
const listed = (await admin.call("GET", "/api/admin")).data.accounts.find((a) => a.name === `kid${suffix}`);
check(listed?.age === 25, "the admin's account list has each account's age", JSON.stringify(listed));
r2 = await joinAs(player);
check(r2.status !== 403, "an adult with an age joins the game with name tags", `${r2.status} ${JSON.stringify(r2.data)}`);
await admin.call("POST", "/api/admin/place", { placeId: place, nameTags: false });

// A join counts as a visit.
const before = (await player.call("GET", `/api/game/${place}`)).data.game.visits;
await player.call("POST", "/v1/join-game", { placeId: place }, { Cookie: `${player.cookie}; reggie_server=${encodeURIComponent(`${place}|${place}:2`)}` });
await new Promise((resolve) => setTimeout(resolve, 400));
check((await player.call("GET", `/api/game/${place}`)).data.game.visits === before + 1, "a join adds a visit");

fakePc.close();
console.log(failures ? `${failures} FAILED` : "all passed");
process.exit(failures ? 1 : 0);
