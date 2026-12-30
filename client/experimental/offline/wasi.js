// The few system calls wasi-libc makes.
export const wasi = (memory) => {
  const view = () => new DataView(memory().buffer);
  const calls = {
    // Clock 0 is the time of day; the others count from the start of the page, as vm_step does (child.js).
    clock_time_get: (id, _precision, out) => { view().setBigUint64(out, BigInt(Math.round(((id ? 0 : performance.timeOrigin) + performance.now()) * 1e6)), true); return 0; },
    clock_res_get: (_id, out) => { view().setBigUint64(out, 1000n, true); return 0; },
    proc_exit: (code) => { throw new Error(`Luau stopped (${code})`); }
  };
  return new Proxy(calls, { get: (all, name) => all[name] ?? (() => 52) }); // 52: not supported
};
