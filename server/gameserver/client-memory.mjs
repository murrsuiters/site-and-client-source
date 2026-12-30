// The cap of the web client's WASM memory per game, for the play page
// (client/web/boot.js sets FIntWasmMemoryPages, 64 KB pages, from the answer to
// /api/age/place/<id>). With the growable glue (gameserver/webclient-patch.mjs)
// the memory starts at 512 MB and grows as the game needs, so the cap is only
// a ceiling: a game that outgrows it fails. Measured high-water marks of the
// heap: GOATED(ECH) 816-899 MB, NepGame 1,347 MB; both keep the
// client's 2 GB. Without the growable glue the cap is the whole block (and
// Windows counts it as used). On the site, state "place-memory-mb"
// ({ placeId: MB }) adds to or overrides these.
export const PLACE_MEMORY_MB = {};

/**
 * The engine's texture budget (MB) per game on every device (client/web/boot.js: RenderTextureTotalBudgetMB, and textures and meshes
 * nothing uses are let go at once), for big maps whose textures filled the browser's memory: OHIO about 5 GB in a two-player session
 * on a desktop, where the engine otherwise keeps as many as it likes. iPhone and iPad keep their own 24 MB; ?texMB=N overrides both.
 */
export const PLACE_TEXTURE_MB = { "9000021": 256 };
export const textureBudgetFor = (placeId) => Number(PLACE_TEXTURE_MB[String(placeId)]) || null;

/** Pages for this game, or null for the client's own default. */
export function memoryPagesFor(placeId, overrides = {}) {
  const mb = Number({ ...PLACE_MEMORY_MB, ...overrides }[String(placeId)]);
  return mb >= 512 && mb < 4096 ? Math.floor(mb * 16) : null;
}
