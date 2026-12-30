// In-memory patches to WebClient.wasm, shared by server.mjs (what it serves)
// and website/tools/build.mjs (the public site's copy). See server.mjs
// (TRUST_DOMAIN_PATCH, PATCH_BYTECODE_TABLE) for why each exists.

// Trusted domains: Roblox's Vietnam partner entry, the tail of
// "www.robloxapp.vnggames.com", becomes localclient.test.
const TRUST_REPLACED = Buffer.from("\0www.robloxapp.vnggames.com\0", "latin1");
const TRUST_LOCAL = "localclient.test";
const BYTECODE_TABLE = Buffer.from([0x09, 0x09, 0x01, 0x00, 0x02, 0x05, 0x02, 0x00, 0x05, 0x02, 0x00, 0x00]);

/**
 * The bytes patchEngineWasm() changes in a file, found without reading the
 * whole file into memory (the server streams the engine with these put in):
 * { size, changes: [{ at, bytes }] }, or null when nothing would change.
 * Each pattern is looked for across the file (it must occur exactly once,
 * as for patchEngineWasm), then patched in a small window around it.
 */
export async function patchRanges(file, options = {}) {
  const { createReadStream } = await import("node:fs");
  const { open } = await import("node:fs/promises");
  const patterns = [TRUST_REPLACED, BYTECODE_TABLE];
  const found = patterns.map(() => []);
  const keep = Math.max(...patterns.map((p) => p.length)) - 1;
  let tail = Buffer.alloc(0), offset = 0; // offset of tail[0] in the file
  for await (const chunk of createReadStream(file, { highWaterMark: 1 << 20 })) {
    const window = tail.length ? Buffer.concat([tail, chunk]) : chunk;
    patterns.forEach((pattern, k) => {
      for (let at = window.indexOf(pattern); at >= 0; at = window.indexOf(pattern, at + 1)) {
        if (at + pattern.length > tail.length) found[k].push(offset + at); // not already found in the previous window
      }
    });
    const cut = Math.max(0, window.length - keep);
    tail = Buffer.from(window.subarray(cut));
    offset += cut;
  }
  const size = offset + tail.length;
  const handle = await open(file, "r");
  const changes = [];
  try {
    for (let k = 0; k < patterns.length; k++) {
      // A window holding the pattern once: patchEngineWasm finds and patches it there.
      const at = found[k].length === 1 ? found[k][0] : -1;
      const window = Buffer.alloc(at >= 0 ? patterns[k].length : 0);
      if (at >= 0) await handle.read(window, 0, window.length, at);
      const before = Buffer.from(window);
      const only = { trustDomain: false, bytecodeTable: false, log: options.log ?? console.log };
      if (k === 0) only.trustDomain = options.trustDomain ?? true; else only.bytecodeTable = options.bytecodeTable ?? false;
      if (!only.trustDomain && !only.bytecodeTable) continue;
      if (at < 0) { patchEngineWasm(Buffer.alloc(0), only); continue; } // logs "not found exactly once"
      if (!patchEngineWasm(window, only)) continue;
      for (let i = 0; i < window.length; i++) {
        if (window[i] === before[i]) continue;
        let end = i;
        while (end < window.length && window[end] !== before[end]) end++;
        changes.push({ at: at + i, bytes: Buffer.from(window.subarray(i, end)) });
        i = end;
      }
    }
  } finally { await handle.close(); }
  return changes.length ? { size, changes } : null;
}

/** Patches `data` (a Buffer, changed in place); returns whether anything changed. */
export function patchEngineWasm(data, { trustDomain = true, bytecodeTable = false, log = console.log } = {}) {
  let patched = false;
  if (trustDomain) {
    const at = data.indexOf(TRUST_REPLACED);
    if (at < 0 || data.indexOf(TRUST_REPLACED, at + 1) >= 0) {
      log("[engine] trusted-domain entry not found exactly once; *.localclient.test is not trusted");
    } else {
      const entry = at + 1 + "www.".length; // where the trusted-domain entry points
      data.fill(0, entry, at + TRUST_REPLACED.length - 1);
      data.write(TRUST_LOCAL, entry, "latin1");
      patched = true;
    }
  }
  if (bytecodeTable) {
    const at = data.indexOf(BYTECODE_TABLE);
    if (at < 0 || data.indexOf(BYTECODE_TABLE, at + 1) >= 0) {
      log("[engine] bytecode table not found exactly once; not patched");
    } else {
      data[at + 9] = 0x09;
      log(`[engine] patched bytecode table byte at offset 0x${(at + 9).toString(16)} (02 -> 09)`);
      patched = true;
    }
  }
  return patched;
}
