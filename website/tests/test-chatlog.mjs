// Test of website/src/chatlog.js against SQLite (node:sqlite) standing in for D1.
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { SCHEMA } from "../src/db.js";
import * as chatLog from "../src/chatlog.js";
import { open } from "../src/crypto.js";
const sqlite = new DatabaseSync(":memory:");
for (const sql of SCHEMA) sqlite.exec(sql);
const bound = (sql, args) => ({
  run: () => { const r = sqlite.prepare(sql).run(...args); return { success: true, meta: { changes: r.changes } }; },
  all: () => ({ results: sqlite.prepare(sql).all(...args) }),
  first: () => sqlite.prepare(sql).get(...args) ?? null
});
const env = { DATA_KEY: randomBytes(32).toString("base64"), DB: {
  prepare: (sql) => ({ bind: (...args) => bound(sql, args) }),
  batch: async (statements) => statements.map((s) => s.run())
} };
const ok = (c, m) => { if (!c) { console.log("FAIL", m); process.exitCode = 1; } else console.log("ok  ", m); };
const stored = await chatLog.store(env, [
  { at: Date.now(), place: 1, server: "1", uid: 5, name: "bob", dn: "Bob", kind: "all", scope: "public", text: "hello" },
  { at: Date.now(), place: 1, server: "1", uid: 6, name: "amy", dn: "Amy", kind: "private", to: "Bob (bob)", scope: "room:3", room: "Secret", text: "psst" },
  { at: Date.now(), place: 1, server: "1", uid: 6, name: "amy", kind: "weird", text: "x".repeat(900) },
  { name: "nobody", text: "" },
  "junk"
]);
ok(stored === 3, `three valid messages stored (${stored})`);
const raw = sqlite.prepare("SELECT data FROM chat_log").all();
ok(raw.every((r) => r.data.startsWith("v1:") && !r.data.includes("psst")), "rows hold only ciphertext");
const rows = await chatLog.list(env);
ok(rows.length === 3 && rows[0].text === "hello" && rows[1].kind === "private" && rows[1].to === "Bob (bob)" && rows[1].room === "Secret", "list returns them decrypted, oldest first");
ok(rows[2].kind === "all" && rows[2].text.length === 500, "a bad kind becomes all and long text is cut to 500");
const after = await chatLog.list(env, { after: rows[0].id });
ok(after.length === 2 && after[0].id === rows[1].id, "after=<id> gives only newer ones");
const before = await chatLog.list(env, { before: rows[2].id });
ok(before.length === 2 && before[0].text === "hello", "before=<id> gives the page before, oldest first");
ok((await chatLog.list(env, { after: rows[2].id })).length === 0, "nothing newer: empty");
try { await open(env, "accounts:1", raw[0].data); ok(false, "a row can't be opened as another place"); } catch { ok(true, "a row can't be opened as another place"); }
// retention
sqlite.prepare("UPDATE chat_log SET at = ? WHERE id = ?").run(Date.now() - 20 * 86400000, rows[0].id);
const real = Math.random; Math.random = () => 0;
await chatLog.store(env, [{ at: Date.now(), text: "later" }]);
Math.random = real;
ok((await chatLog.list(env)).every((r) => r.text !== "hello"), "a message older than 14 days is deleted");
