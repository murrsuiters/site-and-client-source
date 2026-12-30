// Shared declarations for the native player's host: the C side of every import WebClient.wasm expects from
// the browser (WebClient.js). One HostThread per engine thread; each has its own wasm2c instance on the one
// shared memory, its own event loop (like a browser thread's), and runs async engine calls on fibers
// (like Chrome's JSPI stacks).
#pragma once
#include <stdatomic.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdnoreturn.h>
#include <setjmp.h>
#include <pthread.h>
#include "rbxclient.h"

typedef struct HostThread HostThread;
typedef struct Fiber Fiber;

struct w2c_env { HostThread* t; };
struct w2c_wasi__snapshot__preview1 { HostThread* t; };

noreturn void host_missing_import(const char* name);
noreturn void host_fatal(const char* fmt, ...);
void host_log(const char* fmt, ...);
// pgo.c: the profiling build (REGGIE_PGO_GEN) writes its counts; both do nothing in other builds
void host_pgo_start(const char* data_dir);
void host_pgo_save(void);
extern int g_verbose;

// ---- memory ----
extern wasm_rt_shared_memory_t g_memory;
#define MEM ((uint8_t*)g_memory.data)
static inline uint8_t rd8(uint32_t a) { return MEM[a]; }
static inline uint32_t rd32(uint32_t a) { uint32_t v; memcpy(&v, MEM + a, 4); return v; }
static inline int32_t rdi32(uint32_t a) { int32_t v; memcpy(&v, MEM + a, 4); return v; }
static inline uint64_t rd64(uint32_t a) { uint64_t v; memcpy(&v, MEM + a, 8); return v; }
static inline double rdf64(uint32_t a) { double v; memcpy(&v, MEM + a, 8); return v; }
static inline void wr8(uint32_t a, uint8_t v) { MEM[a] = v; }
static inline void wr16(uint32_t a, uint16_t v) { memcpy(MEM + a, &v, 2); }
static inline void wr32(uint32_t a, uint32_t v) { memcpy(MEM + a, &v, 4); }
static inline void wr64(uint32_t a, uint64_t v) { memcpy(MEM + a, &v, 8); }
static inline void wrf64(uint32_t a, double v) { memcpy(MEM + a, &v, 8); }
static inline void wrf32(uint32_t a, float v) { memcpy(MEM + a, &v, 4); }
static inline float rdf32(uint32_t a) { float v; memcpy(&v, MEM + a, 4); return v; }
static inline const char* cstr(uint32_t a) { return a ? (const char*)(MEM + a) : ""; }
// Copies a C string into wasm memory at dst (at most cap bytes with the NUL), like stringToUTF8. Returns bytes written without NUL.
uint32_t put_str(const char* s, uint32_t dst, uint32_t cap);
// malloc's a copy of s in wasm memory (stringToNewUTF8).
uint32_t new_str(HostThread* t, const char* s);

// ---- threads ----
typedef void (*TaskFn)(HostThread* t, void* arg);
typedef struct Task { struct Task* next; TaskFn fn; void* arg; double due; uint64_t seq; } Task;

struct HostThread {
  w2c_rbxclient inst;
  struct w2c_env env;
  struct w2c_wasi__snapshot__preview1 wasi;
  bool is_main;
  uint32_t pthread_ptr;       // the engine's pthread struct for this thread
  uint32_t start_routine, start_arg;
  int keepalive;              // emscripten runtimeKeepalive counter (Ne)
  bool exiting;
  // event loop: tasks come from any thread; microtasks and timers only from this one
  void* lock; void* cond;     // platform mutex / condition (loop.c)
  Task* tasks; Task** tasks_tail;
  Task* micro; Task** micro_tail;
  Task* timers;               // sorted by due, then seq
  uint64_t timer_seq;
  Fiber* fiber;               // fiber running now (NULL: the loop itself)
  Fiber* loop_fiber;          // the loop's own context
  int pending_fiber_destroys;
  void* native;               // native thread handle
  HostThread* next_thread;
};

extern HostThread* g_main;
HostThread* cur_thread(void);
void threads_init_main(HostThread* t);

// event loop (loop.c)
void loop_post(HostThread* t, TaskFn fn, void* arg);           // a task (any thread)
void loop_micro(HostThread* t, TaskFn fn, void* arg);          // a microtask (own thread)
void loop_timer(HostThread* t, double delay_ms, TaskFn fn, void* arg);
void loop_run(HostThread* t);                                   // runs until t->exiting
void loop_init(HostThread* t);
// Main-thread time accounting for the [fps] line (mainloop.c): ms spent in engine futex waits, idle between
// tasks, and presenting frames.
extern _Thread_local bool t_on_main_loop;
extern double g_ms_futex, g_ms_idle, g_ms_present;
// What a thread sleeps on, with a pthread mutex (loop.c). wait_ms: true when it used a precise timer.
void* host_cond_new(void);
void host_cond_signal(void* cond);
void host_cond_wait(void* cond, void* mutex);
bool host_cond_wait_ms(void* cond, void* mutex, double ms);
void host_wait_check(void);
double now_ms(void);           // performance.now(): ms since start
double date_now_ms(void);      // Date.now()

// fibers: JSPI-style suspendable stacks (fiber.c)
typedef void (*FiberFn)(HostThread* t, void* arg);
// Runs fn on a new fiber now; returns when it finishes or suspends (like calling a WebAssembly.promising export).
Fiber* async_call(HostThread* t, FiberFn fn, void* arg);
// The same, and posts done(t, done_arg) to the loop when the call has ended, however it ends.
Fiber* async_call_then(HostThread* t, FiberFn fn, void* arg, TaskFn done, void* done_arg);
// Suspends the current fiber until fiber_resolve(f, value) (like awaiting a promise in a Suspending import).
uint64_t fiber_await(HostThread* t);
// Resolves the promise a fiber awaits: it continues from the event loop with this value.
void fiber_resolve(HostThread* t, Fiber* f, uint64_t value);
Fiber* fiber_current(HostThread* t);
// Throws the JS "unwind" exception: ends the current async call quietly.
noreturn void throw_unwind(HostThread* t);
HostThread* host_thread_current(void);
bool fiber_trap_unwind(void);

// futex table shared by wasm atomics and the async waits (futex.c)
typedef void (*WakeFn)(HostThread* t, void* arg, int result);  // result 0 ok, 2 timed out
// Atomics.waitAsync: returns 1 (not-equal) at once, or 0 and calls fn on t's loop when woken or timed out.
int futex_wait_async(HostThread* t, uint32_t addr, uint32_t expected, double timeout_ms, WakeFn fn, void* arg);

// engine calls
void call_vi(HostThread* t, uint32_t fnptr, uint32_t a);       // table[fnptr](a)
void call_vii(HostThread* t, uint32_t fnptr, uint32_t a, uint32_t b);
void call_viii(HostThread* t, uint32_t fnptr, uint32_t a, uint32_t b, uint32_t c);
uint32_t call_ii(HostThread* t, uint32_t fnptr, uint32_t a);
uint32_t call_iiii(HostThread* t, uint32_t fnptr, uint32_t a, uint32_t b, uint32_t c);
const wasm_rt_funcref_t* table_entry(HostThread* t, uint32_t fnptr);
uint32_t wasm_malloc(HostThread* t, uint32_t n);
void wasm_free(HostThread* t, uint32_t p);

// EM_ASM (emasm.c)
double emasm_run(HostThread* t, uint32_t code, uint32_t sig, uint32_t args);
double emasm_run_values(HostThread* t, uint32_t code, const double* v, int n);

// WebGPU on wgpu-native (webgpu.c): webgpu_init makes the device once the window is open; false: draw with GL.
bool webgpu_init(void);
bool webgpu_device_ready(void);
bool webgpu_device_lost(void);
unsigned webgpu_frames_presented(void);

// embind (embind.c)
#include "embind.h"
uint32_t embind_std_string(HostThread* t, const char* s, size_t n);

// settings for this run (main.c)
typedef struct {
  const char* base_url;      // https://reggies-client.com/
  const char* content_dir;   // client/engine/webclient (content, ExtraContent, shaders, WebClient.fsindex.txt)
  const char* data_dir;      // our OPFS folder and cookies
  uint64_t place_id;
  int headless;
  int width, height;
} HostConfig;
extern HostConfig g_cfg;
