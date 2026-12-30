// Small client scripts kept as source files under tools/client-scripts/<name>/.
//
// The client rejects script bytecode over 256 bytes (see script-codec.mjs), so
// client behaviour is written as one LocalScript plus ModuleScript children,
// each compiling to 256 bytes or less:
//   <Name>.client.luau  the LocalScript (exactly one per directory)
//   <Part>.module.luau  a ModuleScript child named <Part>
// tools/client-script-sizes.mjs reports their compiled sizes.
import { readdirSync, readFileSync } from "node:fs";
import { newInstance } from "./place-source.mjs";

export const CLIENT_SCRIPT_DIR = new URL("../tools/client-scripts/", import.meta.url);

/** Builds the LocalScript with its ModuleScript children from tools/client-scripts/<dir>. */
export function loadClientScript(dir, parent = null) {
  const base = new URL(`${dir}/`, CLIENT_SCRIPT_DIR);
  const files = readdirSync(base).sort();
  const main = files.filter((file) => file.endsWith(".client.luau"));
  if (main.length !== 1) throw new Error(`${dir}: expected one .client.luau file, found ${main.length}`);
  const read = (file) => readFileSync(new URL(file, base), "utf8");
  const script = newInstance("LocalScript", { Name: main[0].slice(0, -".client.luau".length), Source: read(main[0]), Disabled: false }, parent);
  for (const file of files.filter((name) => name.endsWith(".module.luau"))) {
    newInstance("ModuleScript", { Name: file.slice(0, -".module.luau".length), Source: read(file) }, script);
  }
  // <Name>.remote (empty): a RemoteEvent the script and the server share.
  for (const file of files.filter((name) => name.endsWith(".remote"))) newInstance("RemoteEvent", { Name: file.slice(0, -".remote".length) }, script);
  return script;
}
