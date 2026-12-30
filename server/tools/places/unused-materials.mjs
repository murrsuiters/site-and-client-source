// Names of MaterialVariants nothing uses: no part names them, no MaterialService
// <Material>Name matches them, no script names them. A name any variant
// shares with something used is kept. Writes <out>.
//   node tools/places/unused-materials.mjs <place.rbxl> <out.json>
// Then: node tools/places/strip-materials.mjs <place.rbxl> <new.rbxl> <out.json>
import { readFileSync, writeFileSync } from "node:fs";
import { parse } from "../../gameserver/rbx-binary.mjs";
const [file, out] = process.argv.slice(2);
const { result } = parse(readFileSync(file));
const variants = [], uses = new Set(), overrideNames = new Set();
let code = "";
const walk = (e) => {
  const p = e.Properties ?? {};
  if (e.ClassName === "MaterialVariant") variants.push(p.Name?.value ?? "");
  if (e.ClassName === "MaterialService") for (const [k, v] of Object.entries(p)) if (/Name$/.test(k) && k !== "Name" && typeof v.value === "string") overrideNames.add(v.value);
  const mv = p.MaterialVariantSerialized?.value ?? p.MaterialVariant?.value;
  if (typeof mv === "string" && mv) uses.add(mv);
  if (/Script$/.test(e.ClassName) && typeof p.Source?.value === "string") code += p.Source.value + "\n";
  for (const c of e.Children ?? []) walk(c);
};
result.filter((r) => !r.Parent).forEach(walk);
const keep = (name) => uses.has(name) || overrideNames.has(name) || code.includes(`"${name}"`) || code.includes(`'${name}'`);
const remove = [...new Set(variants)].filter((n) => !keep(n));
writeFileSync(out, JSON.stringify(remove));
console.log(`${variants.length} MaterialVariants; removing every one named one of ${remove.length} names (${variants.filter((n) => remove.includes(n)).length} instances); keeping ${variants.filter((n) => !remove.includes(n)).length}`);
