// The pool's engine choice per place (RUST_PLACES) and its fallback: a place
// whose Rust process fails runs on the Node.js game server from then on.
//   node tools/test-rust-fallback.mjs      (needs places/ with 9000002 and 9000003)
import { mkdtempSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let failures = 0;
const check = (ok, what, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${what}${!ok && extra ? ` -- ${extra}` : ""}`); if (!ok) failures++; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const within = (promise, ms) => Promise.race([promise, wait(ms).then(() => "timeout")]);

// A "Rust game server" that can't run: it ends at once (as a missing DLL on Windows would).
const dir = mkdtempSync(join(tmpdir(), "rust-fallback-"));
const broken = join(dir, process.platform === "win32" ? "broken.cmd" : "broken.sh");
writeFileSync(broken, process.platform === "win32" ? "@exit /b 3\r\n" : "#!/bin/sh\nexit 3\n");
chmodSync(broken, 0o755);

delete process.env.GAME_ENGINE;
process.env.RUST_PLACES = "9000002";
process.env.RUST_GAME_BIN = broken;
process.env.SERVER_SCRIPTS = "0";
process.env.SERVER_IDLE_MS = "600000";
const { createServerPool, rustGameServer } = await import("../gameserver/server-pool.mjs");
check(rustGameServer("9000002") === broken, "RUST_PLACES picks Rust for its place");
check(rustGameServer("9000002:2") === broken, "... and for that place's other servers");
check(rustGameServer("9000003") === null, "other places stay on Node.js");

const lines = [];
const pool = createServerPool({ entry: "gameserver/game-worker.mjs", log: (line) => { lines.push(line); console.log(`  | ${line}`); } });
const first = await within(pool.ready("9000002"), 15000);
check(first === false, "the broken Rust process ends before it's ready", String(first));
check(lines.some((l) => /Rust game server failed to start: place 9000002 runs on the Node\.js game server/.test(l)), "the log says the place falls back");
await wait(2500); // the pool starts a place's first server again after 2 s
const again = await within(pool.ready("9000002"), 60000);
const worker = pool.workerOfRoute(pool.routeOf("9000002"));
check(again === true && worker?.engine === "node", "it is started again on the Node.js game server, and gets ready", `${again} ${worker?.engine}`);
check(rustGameServer("9000002") === null, "the place stays on Node.js");
const other = await within(pool.ready("9000003"), 60000);
check(other === true && pool.workerOfRoute(pool.routeOf("9000003"))?.engine === "node", "a place not listed runs on Node.js");
await pool.shutdown(20000);

// With the real program: a listed place runs on Rust.
delete process.env.RUST_GAME_BIN;
const { createServerPool: createPool2, rustGameServer: rust2 } = await import("../gameserver/server-pool.mjs?real");
if (!rust2("9000002")) { check(false, "the Rust game server is built (native/build.sh)"); }
else {
  const pool2 = createPool2({ entry: "gameserver/game-worker.mjs", log: () => {} });
  const ok = await within(pool2.ready("9000002"), 60000);
  check(ok === true && pool2.workerOfRoute(pool2.routeOf("9000002"))?.engine === "rust", "with the real program, the listed place runs on Rust");
  await pool2.shutdown(20000);
}
console.log(failures ? `${failures} FAILED` : "all passed");
process.exit(failures ? 1 : 0);
