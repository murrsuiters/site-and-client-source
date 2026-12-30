// Loads the Blood module (Node; the page does the same with its own bytes).
export async function loadEngine(bytes) {
  let e, pieces = [], why = "";
  const view = (p, n) => new Uint8Array(e.memory.buffer, p >>> 0, n >>> 0);
  const { instance } = await WebAssembly.instantiate(bytes, { env: {
    host_write: (p, n) => { pieces.push(view(p, n).slice()); },
    host_fail: (p, n) => { why = new TextDecoder().decode(view(p, n)); },
  } });
  e = instance.exports;
  e.__wasm_call_ctors?.();
  const give = (bytes, use) => {
    const p = e.blood_alloc(Math.max(bytes.length, 1), 16) >>> 0;
    if (!p) throw new Error("out of memory");
    view(p, bytes.length).set(bytes);
    try { return use(p); } finally { e.blood_free(p, Math.max(bytes.length, 1)); }
  };
  const answer = (call) => { pieces = []; call(); return pieces; };
  return {
    exports: e,
    memory: () => e.memory.buffer.byteLength,
    openPlace(file, schema) {
      const handle = give(file, (a) => give(schema, (b) => e.place_open(a, file.length, b, schema.length)));
      if (!handle) throw new Error(why);
      return handle;
    },
    dumpPlace: (handle) => answer(() => e.place_dump(handle)),
    countPlace: (handle) => e.place_count(handle) >>> 0,
    closePlace: (handle) => e.place_close(handle),
  };
}
