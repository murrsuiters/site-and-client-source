// Local asset store. tools/assets/extract.mjs downloads the
// assets a place needs into assets/ (gitignored):
//   assets/index.json   { ids: { "<assetId>": { hash, assetTypeId, size } }, failed: { "<assetId>": reason } }
//   assets/blobs/<hash> the asset's bytes (hash = Roblox's CDN content hash)
// The server answers the client's asset requests from it, so a game doesn't
// contact Roblox:
//   POST /v1|v2|v3/assets/batch   locations on this server (v3 shape from assetdelivery.roblox.com)
//   GET  /local-asset/<hash>      the bytes
//   GET  /v1/asset?id=N | ?hash=H the bytes (direct requests)
import { appendFileSync, existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// ASSET_OVERLAY=<folder with reps.json and blobs/>: more representations beside the store, for a local test (texture packs it lacks).
const OVERLAY = process.env.ASSET_OVERLAY || "";

export function createAssetStore(root) {
  const dir = join(root, "assets");
  const indexFile = join(dir, "index.json");
  let index = { ids: {}, failed: {} };
  let loadedAt = 0;
  const stats = { served: 0, missing: 0, missingIds: new Set() };
  function load() {
    try {
      const mtime = statSync(indexFile).mtimeMs;
      if (mtime !== loadedAt) {
        index = JSON.parse(readFileSync(indexFile, "utf8")); loadedAt = mtime;
        if (OVERLAY) for (const [id, reps] of Object.entries(JSON.parse(readFileSync(join(OVERLAY, "reps.json"), "utf8")))) { (index.reps ??= {})[id] = { ...index.reps?.[id], ...reps }; index.ids[id] ??= { hash: Object.values(reps)[0].hash, assetTypeId: 63 }; }
      }
    } catch { /* no store yet */ }
    return index;
  }
  const blobPath = (hash) => {
    if (!/^[0-9a-f]{16,64}$/i.test(hash)) return null;
    const file = join(dir, "blobs", hash), beside = OVERLAY && join(OVERLAY, "blobs", hash);
    return beside && !existsSync(file) && existsSync(beside) ? beside : file;
  };
  const location = (hash) => `https://assetdelivery.localclient.test/local-asset/${hash}`;
  const missing = (id) => { stats.missing++; if (stats.missingIds.size < 5000) stats.missingIds.add(String(id)); };

  return {
    stats,
    /** The file of a stored blob, or null (the server streams it: K.1b). */
    blobFile(hash) {
      // A by-hash asset's original hash points at its stored blob.
      const mapped = load().hashes?.[hash]?.hash;
      if (mapped) hash = mapped;
      const file = blobPath(hash);
      if (!file || !existsSync(file)) return null;
      stats.served++;
      return file;
    },
    /** The file of an asset id, or null. */
    fileById(id) {
      const entry = load().ids[String(id)];
      if (!entry) { missing(id); return null; }
      return this.blobFile(entry.hash);
    },
    /** Bytes of a stored blob, or null. */
    blob(hash) {
      const file = this.blobFile(hash);
      return file ? readFileSync(file) : null;
    },
    /** Bytes of an asset id, or null. */
    byId(id) {
      const file = this.fileById(id);
      return file ? readFileSync(file) : null;
    },
    /**
     * Answer to an assets/batch request. v3 body: { assets: [{ requestId,
     * asset: { assetId }, ... }] } -> { assets: [...] }; v1/v2 body: an array
     * of { requestId, assetId } -> an array.
     */
    batch(body, version) {
      load();
      const v3 = version === "v3";
      const requests = v3 ? body?.assets ?? [] : Array.isArray(body) ? body : [];
      const answers = requests.map((request) => {
        // The CoreGui's DataModel patch (a RuntimePropertySet by content hash,
        // "Residual" format): refused, so the client keeps the patch it ships
        // with (content/configs/InExperiencePatchConfig); the CoreGui (top bar,
        // chat, player list) is the same.
        if (v3 && request.asset?.hash && (request.assetType === "RuntimePropertySet" || index.hashes?.[request.asset.hash]?.assetTypeId === 84)) {
          return { requestId: request.requestId, assetId: 0, assetTypeId: 0, errors: [{ code: "ASSET_VERSION_NOT_FOUND", message: "Request asset was not found", details: { reason: "ASSET_NOT_FOUND", additionalProperties: {} } }] };
        }
        // By content hash (other assets the client asks for that way).
        const byHash = v3 && request.asset?.hash ? index.hashes?.[request.asset.hash] : null;
        if (byHash) {
          return { requestId: request.requestId, assetId: 0, assetTypeId: byHash.assetTypeId, location: location(byHash.hash),
            ...(byHash.specifier ? { contentRepresentationSpecifier: byHash.specifier } : {}) };
        }
        const assetId = Number(v3 ? request.asset?.assetId : request.assetId);
        const entry = index.ids[String(assetId)];
        if (!entry) {
          missing(assetId);
          return v3
            ? { requestId: request.requestId, assetId, assetTypeId: 0, errors: [{ code: "ASSET_VERSION_NOT_FOUND", message: "Request asset was not found", details: { reason: "ASSET_NOT_FOUND", additionalProperties: {} } }] }
            : { requestId: request.requestId, errors: [{ code: 404, message: "Request asset was not found" }] };
        }
        // ASSET_REP_LOG=<file>: one JSON line per v3 request that names representations (what the client asks for, what we hold), to see
        // what a GPU without BC asks for (client/tools/mobile-demo with NO_BC=1).
        if (v3 && process.env.ASSET_REP_LOG && request.representation?.priorityList?.length) {
          const held = Object.keys(index.reps?.[String(assetId)] ?? {});
          try { appendFileSync(process.env.ASSET_REP_LOG, JSON.stringify({ assetId, type: entry.assetTypeId ?? 0, want: request.representation.priorityList, held }) + "\n"); } catch { /* log only */ }
        }
        // A specific representation (texture packs and images: ktx2 at a fidelity), when stored.
        // KTX2_IMAGES=0: images as their PNG/JPEG (to compare); texture packs keep theirs.
        if (v3 && !(process.env.KTX2_IMAGES === "0" && entry.assetTypeId === 1)) {
          for (const want of request.representation?.priorityList ?? []) {
            const rep = index.reps?.[String(assetId)]?.[`${want.format}/${want.majorVersion ?? ""}/${want.fidelity ?? ""}`];
            if (rep) return { requestId: request.requestId, assetId, assetTypeId: entry.assetTypeId ?? 0, versionNumber: 1, location: location(rep.hash), contentRepresentationSpecifier: rep.specifier };
          }
        }
        return v3
          ? { requestId: request.requestId, assetId, assetTypeId: entry.assetTypeId ?? 0, versionNumber: 1, location: location(entry.hash) }
          : { requestId: request.requestId, location: location(entry.hash), isArchived: false, assetTypeId: entry.assetTypeId ?? 0, isRecordable: true };
      });
      return v3 ? { assets: answers } : answers;
    }
  };
}
