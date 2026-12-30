// Two processes ("servers") share one DataStore file.
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { rmSync, writeFileSync, readFileSync } from "node:fs";
const ROOT = fileURLToPath(new URL("../..", import.meta.url)).replace(/[\/]$/, "");
const FILE = `${process.env.TMPDIR || "/tmp"}/datastore-two-servers.json`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
if (process.argv[2] === "server") {
  const { DataStoreFile } = await import(`${ROOT}/gameserver/datastore-file.mjs`);
  const name = process.argv[3];
  const ds = new DataStoreFile(FILE, { log: () => {} });
  const id = "DataStore/PlayerData/global";
  process.on("message", async (m) => {
    if (m.do === "write") { for (let i = 0; i < 200; i++) { ds.set(id, `${name}_${i}`, { coins: i }); if (i % 20 === 0) await wait(5); } ds.save(); process.send({ done: true }); }
    if (m.do === "set") { ds.set(id, m.key, m.value); ds.save(); process.send({ done: true }); }
    if (m.do === "get") process.send({ value: ds.get(id, m.key) ?? null, count: ds.entries(id).length });
    if (m.do === "exit") process.exit(0);
  });
  process.send({ ready: true });
} else {
  rmSync(FILE, { force: true });
  // A file in the old format: it must still load.
  writeFileSync(FILE, JSON.stringify({ "DataStore/PlayerData/global": { veteran: { coins: 99 } } }));
  const start = (name) => new Promise((resolve) => { const c = fork(fileURLToPath(import.meta.url), ["server", name]); c.once("message", () => resolve(c)); });
  const ask = (c, m) => new Promise((resolve) => { c.once("message", resolve); c.send(m); });
  const a = await start("A"), b = await start("B");
  const checks = [];
  checks.push(["old file read", (await ask(a, { do: "get", key: "veteran" })).value?.coins === 99]);
  await Promise.all([ask(a, { do: "write" }), ask(b, { do: "write" })]);
  const onDisk = JSON.parse(readFileSync(FILE, "utf8")).stores["DataStore/PlayerData/global"];
  const keys = Object.keys(onDisk);
  checks.push(["both servers' 200 keys saved", keys.filter((k) => k.startsWith("A_")).length === 200 && keys.filter((k) => k.startsWith("B_")).length === 200 && "veteran" in onDisk]);
  checks.push(["A reads B's save", (await ask(a, { do: "get", key: "B_150" })).value?.coins === 150]);
  checks.push(["B reads A's save", (await ask(b, { do: "get", key: "A_7" })).value?.coins === 7]);
  // A player leaves server A and joins server B: B sees the newest save.
  await ask(a, { do: "set", key: "mover", value: { coins: 1 } });
  await ask(b, { do: "set", key: "mover", value: { coins: 2 } });
  await ask(a, { do: "set", key: "mover", value: { coins: 3 } });
  checks.push(["newest value wins, seen by both", (await ask(b, { do: "get", key: "mover" })).value?.coins === 3 && (await ask(a, { do: "get", key: "mover" })).value?.coins === 3]);
  await ask(b, { do: "set", key: "A_0", value: null });
  checks.push(["a removal is kept", (await ask(a, { do: "get", key: "A_0" })).value === null]);
  const total = (await ask(a, { do: "get", key: "none" })).count;
  checks.push([`count ${total} (want 401)`, total === 401]);
  a.send({ do: "exit" }); b.send({ do: "exit" });
  for (const [name, ok] of checks) console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
  console.log(checks.every(([, ok]) => ok) ? "all passed" : "FAILED");
}
