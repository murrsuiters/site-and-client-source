// Rate limits and request guards (website/src/ratelimit.js, http.js) against a local site:
//   node website/tools/build.mjs --local && (cd website/dist/cloudflare/local && npx wrangler dev --port 8787)
//   node website/tests/test-rate-limits.mjs [http://127.0.0.1:8787]
// Each check uses its own made-up client address (CF-Connecting-IP), so runs don't
// count against each other.
const site = process.argv[2] ?? "http://127.0.0.1:8787";
let failures = 0;
const check = (ok, what, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${what}${!ok && extra ? ` -- ${extra}` : ""}`); if (!ok) failures++; };
const tag = Date.now().toString(36).slice(-6);
let counter = 0;
const newIp = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${(++counter % 250) + 1}`;

class Client {
  constructor() { this.ip = newIp(); this.cookie = ""; }
  async call(method, path, body, headers = {}) {
    const response = await fetch(site + path, { method, redirect: "manual", headers: { "CF-Connecting-IP": this.ip, ...(body ? { "Content-Type": "application/json" } : {}), ...(this.cookie ? { Cookie: this.cookie } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    const set = response.headers.get("set-cookie");
    if (set) this.cookie = set.split(";")[0];
    return { status: response.status, headers: response.headers, data: await response.json().catch(() => null) };
  }
}
const times = async (n, fn) => { const out = []; for (let i = 0; i < n; i++) out.push(await fn(i)); return out; };

// Sign-ups from one address: 6 an hour.
const spammer = new Client();
const ups = await times(8, (i) => spammer.call("POST", "/api/auth/register", { username: `sp${tag}${i}`, password: "password-1" }));
check(ups.slice(0, 6).every((r) => r.status === 200) && ups[6].status === 429 && ups[7].status === 429, "sign-ups: 6 an hour per address, then 429", ups.map((r) => r.status).join(","));
check(Number(ups[6].headers.get("retry-after")) > 0 && /signing up/.test(ups[6].data?.error ?? ""), "a limit says how long to wait", JSON.stringify(ups[6].data));

// Guessing one account's password: 8 tries per 10 minutes.
const victim = new Client();
await victim.call("POST", "/api/auth/register", { username: `vic${tag}`, password: "the-real-password" });
const guesser = new Client();
const tries = await times(10, (i) => guesser.call("POST", "/api/auth/login", { username: `vic${tag}`, password: `guess-${i}` }));
check(tries.slice(0, 8).every((r) => r.status === 401) && tries[8].status === 429, "sign-in guesses: 8 per 10 minutes, then 429", tries.map((r) => r.status).join(","));
const right = await guesser.call("POST", "/api/auth/login", { username: `vic${tag}`, password: "the-real-password" });
check(right.status === 429, "even the right password waits once the limit is hit", String(right.status));
const other = new Client();
const fine = await other.call("POST", "/api/auth/login", { username: `vic${tag}`, password: "the-real-password" });
check(fine.status === 200, "another address still signs in normally", String(fine.status));
const unknown = await other.call("POST", "/api/auth/login", { username: `nobody${tag}`, password: "x-password" });
check(unknown.status === 401 && unknown.data?.error === "Wrong username or password.", "an unknown name gets the same answer as a wrong password");

// Importing items: 6 a minute, 30 an hour; copying a Roblox character: 2 a minute, 6 an hour.
const importer = new Client();
await importer.call("POST", "/api/auth/register", { username: `imp${tag}`, password: "password-1" });
const imports = await times(8, () => importer.call("POST", "/api/catalog/import", { assetId: 1 }));
check(imports.slice(0, 6).every((r) => r.status !== 429) && imports[6].status === 429, "importing items: 6 a minute, then 429", imports.map((r) => r.status).join(","));
check(/importing items/.test(imports[6].data?.error ?? ""), "the message names what was too fast", imports[6].data?.error);
const copier = new Client();
await copier.call("POST", "/api/auth/register", { username: `cop${tag}`, password: "password-1" });
const copies = await times(4, () => copier.call("POST", "/api/avatar/copy-roblox", { userId: 1 }));
check(copies[0].status !== 429 && copies[1].status !== 429 && copies[2].status === 429, "copying a Roblox character: 2 a minute, then 429", copies.map((r) => r.status).join(","));
const anon = new Client();
const notIn = await anon.call("POST", "/api/catalog/import", { assetId: 1 });
check(notIn.status === 401, "importing needs an account", String(notIn.status));

// Lookups: the item list, the hat search and avatar scenes.
const reader = new Client();
const reads = await times(125, () => reader.call("GET", "/api/catalog"));
check(reads.slice(0, 120).every((r) => r.status === 200) && reads[124].status === 429, "the item list: 120 a minute per address", [reads[0].status, reads[119].status, reads[124].status].join(","));
const scener = new Client();
await scener.call("POST", "/api/auth/register", { username: `scn${tag}`, password: "password-1" });
const scenes = await times(124, () => scener.call("GET", "/api/avatar/scene"));
check(scenes[119].status !== 429 && scenes[123].status === 429, "avatar scenes: 120 a minute per account", [scenes[119].status, scenes[123].status].join(","));

const hatter = new Client();
check((await hatter.call("GET", "/api/avatar/hats?q=x")).status === 401, "the hat search needs an account");
await hatter.call("POST", "/api/auth/register", { username: `hat${tag}`, password: "password-1" });
const hats = await times(32, () => hatter.call("GET", "/api/avatar/hats?q=x")); // (one letter: answered without asking Roblox)
check(hats[29].status === 200 && hats[30].status === 429, "hat searches: 30 a minute per account", [hats[29].status, hats[30].status].join(","));

// Request guards.
const big = await fetch(site + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": newIp() }, body: JSON.stringify({ username: "x", password: "y".repeat(200000) }) });
check(big.status === 413 || big.status === 500, "a 200 KB sign-in body is refused before it is read", String(big.status));
const page = await fetch(site + "/api/coming-soon", { headers: { "CF-Connecting-IP": newIp() } });
check(page.headers.get("x-content-type-options") === "nosniff" && page.headers.get("x-frame-options") === "DENY", "answers carry nosniff and no-framing headers");
const foreign = await new Client().call("POST", "/api/auth/logout", {}, { Origin: "https://evil.example" });
check(foreign.status === 403, "a state-changing call from another site's page is refused", String(foreign.status));
const ratio = await new Client().call("GET", "/api/admin");
check(ratio.status === 401, "the admin API refuses a visitor", String(ratio.status));

console.log(failures ? `${failures} FAILED` : "all passed");
process.exit(failures ? 1 : 0);
