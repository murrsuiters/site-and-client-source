// The installer's job: place the stock PlayerModule,
// PlayerScriptsLoader and RbxCharacterSounds in StarterPlayer.StarterPlayerScripts.
// The client copies StarterPlayerScripts into Players.<name>.PlayerScripts by
// itself (verified), so placing them is enough.
//
// Sources: vendor/playerscripts/<client version>/ (see its README.md).
// DEFAULT_PLAYER_SCRIPTS=0 turns it off; it is on in compiled script mode.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { newInstance } from "./place-source.mjs";
import { SCRIPT_SOURCE } from "./script-codec.mjs";

export const PLAYER_SCRIPTS_DIR = new URL("../vendor/playerscripts/0.748.0.7481526/", import.meta.url);
const LOCAL_SCRIPTS = new Set(["PlayerScriptsLoader", "RbxCharacterSounds"]);

export const DEFAULT_PLAYER_SCRIPTS = process.env.DEFAULT_PLAYER_SCRIPTS !== "0" &&
  SCRIPT_SOURCE === "compiled" && existsSync(PLAYER_SCRIPTS_DIR);

/** Builds the scripts in `dir` (a URL ending in /) as children of `parent`. */
function addTree(dir, parent) {
  const entries = readdirSync(dir).sort();
  for (const file of entries.filter((name) => name.endsWith(".lua"))) {
    const base = file.slice(0, -".lua".length);
    const name = base.replace(/\.module$/, "");
    const className = LOCAL_SCRIPTS.has(name) ? "LocalScript" : "ModuleScript";
    const props = { Name: name, Source: readFileSync(new URL(file, dir), "utf8") };
    if (className === "LocalScript") props.Disabled = false;
    const script = newInstance(className, props, parent);
    for (const childDir of [base, name]) {
      const url = new URL(`${childDir}/`, dir);
      if (existsSync(url) && statSync(url).isDirectory()) { addTree(url, script); break; }
    }
  }
  // A directory with no script of its own is a Folder (e.g. CommonUtils).
  const claimed = new Set(entries.filter((name) => name.endsWith(".lua")).flatMap((file) => {
    const base = file.slice(0, -".lua".length);
    return [base, base.replace(/\.module$/, "")];
  }));
  for (const name of entries.filter((entry) => !claimed.has(entry) && statSync(new URL(entry, dir)).isDirectory())) {
    addTree(new URL(`${name}/`, dir), newInstance("Folder", { Name: name }, parent));
  }
}

/** Adds PlayerModule, PlayerScriptsLoader and RbxCharacterSounds to StarterPlayerScripts. */
export function installDefaultPlayerScripts(starterPlayerScripts) {
  addTree(new URL("StarterPlayerScripts/", PLAYER_SCRIPTS_DIR), starterPlayerScripts);
  addTree(new URL("StarterPlayerScriptsCommon/", PLAYER_SCRIPTS_DIR), starterPlayerScripts);
  return starterPlayerScripts.Children.length;
}
