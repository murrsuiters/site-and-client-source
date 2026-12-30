// Lists every client script the host would replicate for Crossroads (plus the
// character's Animate) with its compiled bytecode size against the client limit.
//   node tools/client-script-sizes.mjs [place.rbxl] [--json out.json]
// Prints one short line per script; never prints bytecode.
import { writeFileSync } from "node:fs";
import { loadPlaceSource } from "../gameserver/place-source.mjs";
import { makeLocalCharacter } from "../gameserver/local-character.mjs";
import { isClientScript, sourceText, measureClientScript, CLIENT_BYTECODE_LIMIT } from "../gameserver/script-codec.mjs";

const args = process.argv.slice(2);
const place = args.find((a) => a.endsWith(".rbxl")) ?? new URL("../vendor/places/Crossroads.rbxl", import.meta.url).pathname;
const jsonOut = args.includes("--json") ? args[args.indexOf("--json") + 1] : null;

const source = await loadPlaceSource(place);
const fullName = (i) => { const p = []; for (let n = i; n; n = n.Parent) p.unshift(n.Properties?.Name?.value ?? n.ClassName); return p.join("."); };
const scripts = source.services.flatMap((s) => s.instances.map((e) => e.instance)).filter(isClientScript);
const local = makeLocalCharacter(source.services[0].instances);
scripts.push(...local.entries.map((e) => e.instance).filter(isClientScript));

const rows = scripts.map((instance) => {
  const text = sourceText(instance);
  const m = measureClientScript(text);
  const status = m.error ? "compile-error" : m.size > CLIENT_BYTECODE_LIMIT ? "too-large" : "ok";
  return { name: fullName(instance), className: instance.ClassName, disabled: !!instance.Properties?.Disabled?.value,
    sourceBytes: Buffer.byteLength(text), bytecode: m.size ?? null, status, error: m.error?.slice(0, 120) };
});
for (const r of rows) console.log(`${r.status.padEnd(13)} ${String(r.bytecode ?? "-").padStart(6)}  ${r.className.padEnd(12)} ${r.disabled ? "(disabled) " : ""}${r.name}`);
const count = (s) => rows.filter((r) => r.status === s).length;
console.log(`limit ${CLIENT_BYTECODE_LIMIT}: ${rows.length} client scripts, ${count("ok")} fit, ${count("too-large")} too large, ${count("compile-error")} fail to compile`);
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
