// Dresses a test rig in the active avatar and prints what happened per item
// (the same [avatar] lines the server prints at start). Text only.
//   node tools/avatar/check.mjs
import { makeLocalCharacter } from "../../gameserver/local-character.mjs";
makeLocalCharacter([], {});
