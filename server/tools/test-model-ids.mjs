// The asset ids inside a downloaded model (gameserver/roblox-fetch.mjs idsInModel): an accessory keeps its mesh and texture on a
// SpecialMesh two levels down (Accessory > Handle > SpecialMesh). Only the top instance used to be read, so a hat's mesh and image
// were never downloaded. Offline: the model is a fixture (a UGC accessory).
import { readFileSync } from "node:fs";
import { idsInModel } from "../gameserver/roblox-fetch.mjs";
const ids = idsInModel(readFileSync(new URL("../gameserver/fixtures/accessory-mesh-and-texture.rbxm", import.meta.url)));
const ok = ids.includes("114571914095470") && ids.includes("129161624100031");
console.log(ok ? "ok   an accessory's nested mesh and texture are found" : `FAIL found ${JSON.stringify(ids)}`);
process.exit(ok ? 0 : 1);
