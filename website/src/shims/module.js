// node:module for the Worker bundle: createRequire() answers the few
// modules the game server's code loads through require (server/gameserver/
// rbx-reader-patch.mjs takes rbx-reader's BinaryParser that way, after
// putting a stand-in for its attribute decoder in place) from imports
// bundled here. Anything else throws when asked for.
import BinaryParser from "rbx-reader/dist/BinaryParser.js";

const MODULES = { "rbx-reader/dist/BinaryParser.js": BinaryParser };
function Module(id) { this.id = id; this.exports = {}; }

export function createRequire() {
  const require = (id) => {
    if (id in MODULES) return MODULES[id];
    if (id === "node:module" || id === "module") return { Module, createRequire };
    throw new Error(`require("${id}") is not available on the site`);
  };
  require.resolve = (id) => id;
  require.cache = {};
  return require;
}
export default { createRequire, Module };
