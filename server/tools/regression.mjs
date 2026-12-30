// End-to-end regression check.
//   npm test            (or: node tools/regression.mjs [--keep])
//
// Starts the host with test probes, drives headless Chromium through
// tools/e2e.mjs (load, hold W, jump from standing), then checks:
//   load        the loading screen clears; no packet errors or disconnects
//   scripts     no "bytecode corrupted"; all server scripts run with 0 errors
//   leaderstats LeaderboardV3's leaderstats reach the client (live replication)
//   backpack    the 6 StarterPack tools are in the Backpack (Starter copies)
//   walk        holding W moves the character (native controls, client physics)
//   jump        a standing jump lifts it and it lands again
//   regen       a building is removed and cloned back (RegenerationTime=20)
//   physics     the server's decoded character position matches the probe
//   serverphys  a part moved only by server physics packets moves on the client
//   joindump    the session's join dump decodes with no errors and leaks no server Source
// Needs port 8080 free and WebClient.wasm (npm run mirror). Output goes to
// logs/regression/; --keep leaves the host running afterwards.
import { fileURLToPath } from "node:url";
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, openSync } from "node:fs";
import { join } from "node:path";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const OUT = join(ROOT, "logs", "regression");
mkdirSync(OUT, { recursive: true });

// --touch: the Touched scenario instead (tools/client-scripts/tele-probe steps
// into the spawn teleporter; the server's TouchScript must react).
const TOUCH = process.argv.includes("--touch");
// --gear: the Crossroads gear (LinkedSource, task 2.1); tools/client-scripts/
// gear-probe equips and fires each tool.
const GEAR = process.argv.includes("--gear");
// --tycoon: Mansion Tycoon, place 9000001 (node tools/places/fetch-place.mjs mansion);
// tools/client-scripts/tycoon-probe owns a tycoon, buys the dropper and collects.
const TYCOON = process.argv.includes("--tycoon");
const env = TYCOON ? { ...process.env, STARTER_PLAYER_SCRIPTS: "tycoon-probe" } : GEAR ? { ...process.env, STARTER_PLAYER_SCRIPTS: "gear-probe" } : TOUCH ? { ...process.env, CHARACTER_SCRIPTS: "tele-probe" } : {
  ...process.env,
  SERVER_SET: "RegenerationTime=20",
  STARTER_PLAYER_SCRIPTS: "starter-probe,live-probe,phys-watch",
  PHYS_SEND_TEST: "1",
  CHARACTER_SCRIPTS: "probe"
};
// Refuse to run against a host that is already up: it would have other
// settings, and this run's own host would fail to bind the port.
try {
  await fetch("http://localhost:8080/", { signal: AbortSignal.timeout(1000) });
  console.log("FAIL  harness      port 8080 is already in use; stop the running host first");
  process.exit(1);
} catch {}
const serverLog = openSync(join(OUT, "server.log"), "w");
const server = spawn("node", ["server.mjs"], { cwd: ROOT, env, stdio: ["ignore", serverLog, serverLog] });
let exited = null;
server.on("exit", (code) => { exited = code; });
const stop = () => { if (!process.argv.includes("--keep")) server.kill(); };

async function waitForHost() {
  for (let i = 0; i < 60; i++) {
    if (exited !== null) throw new Error(`host exited with code ${exited} (see logs/regression/server.log)`);
    try { if ((await fetch("http://localhost:8080/")).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("host did not start on :8080 (is the port in use?)");
}

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail });

try {
  await waitForHost();
  let e2eOut = "";
  try {
    const drive = TYCOON ? ["--linger", "100"] : GEAR ? ["--linger", "45"] : TOUCH ? ["--linger", "12"] : ["--linger", "25", "--hold", "4", "--keys", "--jump"];
    // --tycoon opens Mansion Tycoon by its local place id (3.7).
    e2eOut = execFileSync("node", ["tools/e2e.mjs", "--url", `/?placeId=${TYCOON ? 9000001 : 1818}&renderer=webgl&flog=Output`,
      "--wait", "60", ...drive, "--out", OUT], { cwd: ROOT, timeout: 240000 }).toString();
  } catch (error) {
    e2eOut = String(error.stdout ?? error.message);
  }
  let api = {};
  try { api = await (await fetch("http://localhost:8080/api/game")).json(); } catch {}
  const consoleText = readFileSync(join(OUT, "console.txt"), "utf8");
  const output = (tag) => consoleText.split("\n").filter((l) => l.includes(`[FLog::CreatorOutput] [${tag}]`))
    .map((l) => l.slice(l.indexOf(`[${tag}]`) + tag.length + 3));

  const cleared = /loading screen cleared after\s+([\d.]+)s/.exec(e2eOut);
  const packetErrors = (consoleText.match(/Error while processing packet|Lost connection/g) ?? []).length;
  check("load", cleared && !packetErrors, cleared ? `cleared after ${cleared[1]} s, ${packetErrors} packet errors` : "loading screen never cleared");

  if (TYCOON) {
    const lines = output("tycoon");
    const has = (re) => lines.find((l) => re.test(l));
    check("owner", has(/^owner local$/), has(/^owner/) ?? "no owner line");
    check("dropper", has(/^dropper bought true$/), has(/^dropper/) ?? "no dropper line");
    const collected = lines.map((l) => /^collector Cash to collect : (\d+)$/.exec(l)?.[1]).filter(Boolean).map(Number);
    check("drops", Math.max(0, ...collected) > 0, `collector reached ${Math.max(0, ...collected)}`);
    const cash = Number(/^cash (\d+)$/.exec(has(/^cash \d+$/) ?? "")?.[1] ?? 0);
    check("collect", cash > 0, `leaderstats Cash ${cash} after Collect`);
    const errors = (readFileSync(join(OUT, "server.log"), "utf8").match(/\[luau( \d+)? error\]/g) ?? []).length;
    // 7 known errors are the game's own bugs (a syntax error in 6 copies of
    // a steering-wheel script, string.lower(Player) in supervip_manual).
    check("scripts", errors <= 7, `${errors} server script errors (7 are the game's own bugs)`);
    throw "done";
  }
  if (GEAR) {
    const gear = output("gear");
    const expect = { LinkedSuperball: "Cannon Shot", LinkedSlingshot: "Pellet", LinkedRocketLauncher: "Rocket",
      LinkedTrowel: "Wall", LinkedTimebomb: "Bomb" };
    for (const [tool, made] of Object.entries(expect)) {
      const at = gear.indexOf(`activate ${tool}`);
      const seen = at >= 0 && gear.slice(at + 1).some((l) => l.startsWith(`added ${made} `));
      check(tool.replace("Linked", "").toLowerCase(), seen, seen ? `made ${made}` : `no ${made} after activating`);
    }
    const explosions = gear.filter((l) => l === "added Explosion Explosion").length;
    check("explosions", explosions >= 2, `${explosions} explosions (rocket, bomb)`);
    const errors = (readFileSync(join(OUT, "server.log"), "utf8").match(/\[luau( \d+)? error\]/g) ?? []).length;
    check("scripts", errors === 0, `${errors} server script errors`);
    throw "done";
  }
  if (TOUCH) {
    const serverLog = readFileSync(join(OUT, "server.log"), "utf8");
    const touched = serverLog.split("\n").find((l) => / touch: .*touched Workspace\.Teleporter\.teleBeam/.test(l));
    check("touched", touched, touched ? touched.slice(touched.indexOf("touch:")) : "the server saw no touch on the teleporter beam");
    const tele = output("tele");
    const rise = tele.some((l) => l.startsWith("torso got BodyVelocity Rise"));
    const spin = tele.some((l) => l.startsWith("torso got BodyGyro Spin"));
    check("movers", rise && spin, `Rise ${rise}, Spin ${spin} on the client's torso`);
    const teleported = /Teleported\./.test(consoleText);
    check("teleport", teleported, teleported ? "the cloned TeleportScript ran and the client teleported" : "no teleport");
    throw "done";
  }
  const corrupted = (consoleText.match(/bytecode corrupted/g) ?? []).length;
  const ss = api.serverScripts ?? {};
  check("scripts", !corrupted && ss.scripts > 0 && ss.errors === 0,
    `${corrupted} corrupted; server scripts ${ss.scripts ?? "?"} with ${ss.errors ?? "?"} errors`);

  const stats = output("live").find((l) => l.startsWith("leaderstats"));
  check("leaderstats", stats && /^leaderstats 2 /.test(stats), stats ?? "no leaderstats seen");

  const backpack = output("starter").find((l) => l.startsWith("backpack"));
  check("backpack", backpack && /^backpack 6 /.test(backpack), backpack ?? "no backpack report");

  const samples = output("probe").map((l) => l.split(/[ ,]+/).slice(0, 3).map(Number)).filter((p) => p.every(Number.isFinite));
  const first = samples[0];
  const moved = first ? Math.max(...samples.map(([x, , z]) => Math.hypot(x - first[0], z - first[2]))) : 0;
  check("walk", moved > 3, `${samples.length} samples, moved ${moved.toFixed(1)} studs`);

  // A jump is a rise of more than 3 studs above the lowest of the few
  // samples before it, followed by a sample at least 2 studs lower again
  // (landed). Measured locally, so walking off the raised spawn doesn't count.
  let best = null;
  for (let i = 1; i < samples.length; i++) {
    const before = samples.slice(Math.max(0, i - 4), i).map((p) => p[1]);
    const standY = Math.min(...before);
    const peakY = samples[i][1];
    const landed = samples.slice(i + 1).some((p) => p[1] < peakY - 2);
    if (landed && (!best || peakY - standY > best.rise)) best = { rise: peakY - standY, standY, peakY };
  }
  check("jump", best && best.rise > 3,
    best ? `stood at Y ${best.standY.toFixed(2)}, peak ${best.peakY.toFixed(2)} (rise ${best.rise.toFixed(1)})` : "no rise and landing seen");

  // The server decodes the character's position from client physics (1.11);
  // its last value should match where the probe last saw the character.
  const phys = api.physics?.position;
  const lastProbe = samples.at(-1);
  const gap = phys && lastProbe ? Math.hypot(phys[0] - lastProbe[0], phys[1] - lastProbe[1], phys[2] - lastProbe[2]) : Infinity;
  check("physics", gap < 1.5, phys ? `server ${phys.map((v) => v.toFixed(2)).join(", ")} vs probe ${lastProbe?.map((v) => v.toFixed(2)).join(", ")} (${gap.toFixed(2)} studs)` : "no decoded physics on the server");

  // Server -> client physics: the server moves a part it owns with A1 packets.
  const watched = output("watch").filter((l) => !l.startsWith("part")).map((l) => l.split(/[ ,]+/).slice(0, 3).map(Number));
  const span = watched.length > 1 ? Math.max(...watched.map((p) => Math.hypot(p[0] - watched[0][0], p[2] - watched[0][2]))) : 0;
  const isr = (consoleText.match(/during ISR|physics packet/g) ?? []).length;
  check("serverphys", span > 5 && !isr, `server-moved part travelled ${span.toFixed(1)} studs on the client, ${isr} physics errors`);

  // Join dump (D1): the newest logs/joins file must decode with no errors,
  // and no server Script may carry Source.
  try {
    const { readdirSync, statSync } = await import("node:fs");
    const dir = join(ROOT, "logs", "joins");
    const newest = readdirSync(dir).map((f) => join(dir, f)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
    // The Rust game server keeps the records themselves (join-<session>.bin): decoded here as gameserver/dump.mjs decodes them.
    const lines = newest.endsWith(".bin") ? await (async () => {
      const { decodePacket, schemaIndex } = await import("../gameserver/dump.mjs");
      const { readDescriptors } = await import("../gameserver/world-replication.mjs");
      const schema = schemaIndex(readDescriptors(readFileSync(join(ROOT, "gameserver", "schema", "version-1ef59424f70d4932.bin"))));
      const b = readFileSync(newest), out = [];
      for (let at = 0; at + 4 <= b.length;) {
        const n = b.readUInt32LE(at);
        try { out.push(...decodePacket(b.subarray(at + 4, at + 4 + n), schema)); } catch (error) { out.push({ kind: "error", error: error.message }); }
        at += 4 + n;
      }
      return out;
    })() : readFileSync(newest, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const errors = lines.filter((l) => l.kind === "error").length;
    const records = lines.filter((l) => l.kind === "record");
    const leaked = records.filter((l) => l.className === "Script" && l.properties.Source).length;
    check("joindump", !errors && records.length > 2000 && !leaked, `${records.length} records decoded, ${errors} errors, ${leaked} server Scripts with Source`);
  } catch (error) {
    check("joindump", false, error.message);
  }

  const live = output("live");
  const removed = live.findIndex((l) => l.startsWith("removed "));
  const name = removed >= 0 ? live[removed].slice(8) : null;
  const back = name && live.slice(removed + 1).some((l) => l === `added Workspace.${name}`);
  check("regen", back, name ? `${name} removed${back ? " and cloned back" : ", not back yet"}` : "no building regenerated");
} catch (error) {
  if (error !== "done") check("harness", false, error.message);
} finally {
  stop();
}

for (const { name, ok, detail } of checks) console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(12)} ${detail}`);
const failed = checks.filter((c) => !c.ok).length;
console.log(failed ? `${failed} of ${checks.length} checks failed (logs in logs/regression/)` : `all ${checks.length} checks passed`);
process.exit(failed ? 1 : 0);
