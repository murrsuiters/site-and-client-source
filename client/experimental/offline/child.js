// server/tools/luau-host as the server's child process, in the same worker: the
// lines it would write to its pipes are calls (luau/server.cpp).
import { readFileSync } from "./shims/fs.js";
import { compile } from "./compiler.js";
import { wasi } from "./wasi.js";
let module = null;
export function setHost(compiled) { module = compiled; }
const encoder = new TextEncoder(), decoder = new TextDecoder();
export function spawn(_file, [prelude]) {
  const out = { line: null }, lines = [];
  let x, reply = null, inside = false, ended = false, exited = () => {};
  const text = (p, n) => decoder.decode(new Uint8Array(x.memory.buffer, p, n));
  const give = (bytes, size) => { const p = x.vm_alloc(bytes.length); new Uint8Array(x.memory.buffer, p, bytes.length).set(bytes); if (size) new DataView(x.memory.buffer).setUint32(size, bytes.length, true); return p; };
  const tell = (line) => { try { out.line?.(line); } catch (error) { console.error(error); } };
  const host = {
    send: (p, n) => tell(text(p, n)),
    call: (p, n, size) => { reply = null; tell(text(p, n)); const r = reply; reply = null; return r === null ? 0 : give(encoder.encode(r), size); },
    compile: (p, n, size) => { let code; try { code = compile(new Uint8Array(x.memory.buffer, p, n).slice(), { client: false }); } catch (error) { code = error.stdout; } return give(code, size); }
  };
  const run = (work) => {
    if (ended || inside) return;
    inside = true;
    try { work(); } catch (error) { ended = true; clearInterval(timer); console.error(error); tell(`E the scripts stopped: ${error.message}`); exited(1); } finally { inside = false; }
  };
  const dispatch = () => run(() => { while (lines.length) { const b = encoder.encode(lines.shift()), p = give(b); x.vm_dispatch(p, b.length); x.vm_free(p); } });
  let timer = 0;
  setImmediate(() => run(() => {
    x = new WebAssembly.Instance(module, { host, wasi_snapshot_preview1: wasi(() => x.memory) }).exports;
    x._initialize?.();
    const code = compile(readFileSync(prelude), { client: false }), p = give(code);
    if (x.vm_start(p, code.length)) { ended = true; return; }
    x.vm_free(p);
    timer = setInterval(() => { dispatch(); run(() => x.vm_step(performance.now() / 1000)); }, 1000 / 60);
    tell("Iready");
  }));
  return {
    stdout: out,
    stdin: { write(line) { line = line.endsWith("\n") ? line.slice(0, -1) : line; if (line[0] === "R") { reply = line.slice(1); return; } if (lines.push(line) === 1) setImmediate(() => x && dispatch()); } },
    on(event, f) { if (event === "exit") exited = f; },
    kill() { ended = true; clearInterval(timer); exited(0); }
  };
}
