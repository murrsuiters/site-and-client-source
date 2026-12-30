// Declarations the wasm2c output needs beyond wasm-rt.h: the runtime functions for memory.atomic.wait/notify
// added by wabt-wasm2c.patch (defined in host/threads.c).
//
// On Windows (this header is included first in every engine and host file, so the settings must match):
//  - no per-thread call depth counter: engine calls suspend and resume on fibers, so one thread's count would
//    mix several stacks. The fibers' 16 MB stacks stand in for the browser's stack limit.
//  - wasm2c's own exception handler is off; host/main.c installs one that turns only faults inside the wasm
//    memory's reservation into traps, so the GPU driver's own access-violation handling is left alone.
//  - setjmp without SEH unwinding: a trap or engine exception longjmps from a handler or across engine frames;
//    a plain register restore is what the Linux build does too.
#ifdef _WIN32
#define WASM_RT_NONCONFORMING_UNCHECKED_STACK_EXHAUSTION 1
#define WASM_RT_SKIP_SIGNAL_RECOVERY 1
#include <winsock2.h>  // wasm-rt.h brings in windows.h, which must come after winsock2.h
#endif
#include <stdint.h>
#include "wasm-rt.h"
#ifdef _WIN32
#undef setjmp
#define setjmp(buf) _setjmp((buf), NULL)
#endif
uint32_t wasm_rt_atomic_wait32(wasm_rt_shared_memory_t* mem, uint64_t addr, uint32_t expected, int64_t timeout_ns);
uint32_t wasm_rt_atomic_wait64(wasm_rt_shared_memory_t* mem, uint64_t addr, uint64_t expected, int64_t timeout_ns);
uint32_t wasm_rt_atomic_notify(wasm_rt_shared_memory_t* mem, uint64_t addr, uint32_t count);
