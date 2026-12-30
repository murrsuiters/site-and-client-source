// Engine threads (pthreads in the browser are Web Workers; here they are native threads, each with its own
// wasm2c instance on the shared memory), the thread mailbox, calls proxied to the main thread, the engine's
// fibers (JSPI in the browser) and the futex wait the main thread does with JSPI.
#include "host.h"
#include <pthread.h>

HostThread* g_main;
static _Thread_local HostThread* t_self;
HostThread* cur_thread(void) { return t_self; }
static pthread_mutex_t g_threads_lock = PTHREAD_MUTEX_INITIALIZER;
static HostThread* g_threads;

#define INST (&self->t->inst)
#define T (self->t)

// ---- calling into the engine ----
const wasm_rt_funcref_t* table_entry(HostThread* t, uint32_t fnptr) {
  wasm_rt_funcref_table_t* tab = w2c_rbxclient_0x5F_indirect_function_table(&t->inst);
  if (fnptr >= tab->size || !tab->data[fnptr].func) host_fatal("call to a bad function pointer %u", fnptr);
  return &tab->data[fnptr];
}
void call_vi(HostThread* t, uint32_t f, uint32_t a) {
  const wasm_rt_funcref_t* e = table_entry(t, f);
  ((void (*)(void*, uint32_t))e->func)(e->module_instance, a);
}
void call_vii(HostThread* t, uint32_t f, uint32_t a, uint32_t b) {
  const wasm_rt_funcref_t* e = table_entry(t, f);
  ((void (*)(void*, uint32_t, uint32_t))e->func)(e->module_instance, a, b);
}
void call_viii(HostThread* t, uint32_t f, uint32_t a, uint32_t b, uint32_t c) {
  const wasm_rt_funcref_t* e = table_entry(t, f);
  ((void (*)(void*, uint32_t, uint32_t, uint32_t))e->func)(e->module_instance, a, b, c);
}
uint32_t call_ii(HostThread* t, uint32_t f, uint32_t a) {
  const wasm_rt_funcref_t* e = table_entry(t, f);
  return ((uint32_t (*)(void*, uint32_t))e->func)(e->module_instance, a);
}
uint32_t call_iiii(HostThread* t, uint32_t f, uint32_t a, uint32_t b, uint32_t c) {
  const wasm_rt_funcref_t* e = table_entry(t, f);
  return ((uint32_t (*)(void*, uint32_t, uint32_t, uint32_t))e->func)(e->module_instance, a, b, c);
}

// The browser's main thread wraps malloc/free from JS in rbxJspiJsAllocatorEnter/Leave.
uint32_t wasm_malloc(HostThread* t, uint32_t n) {
  if (t->is_main) w2c_rbxclient_rbxJspiJsAllocatorEnter(&t->inst);
  uint32_t p = w2c_rbxclient_malloc(&t->inst, n);
  if (t->is_main) w2c_rbxclient_rbxJspiJsAllocatorLeave(&t->inst);
  return p;
}
void wasm_free(HostThread* t, uint32_t p) {
  if (t->is_main) w2c_rbxclient_rbxJspiJsAllocatorEnter(&t->inst);
  w2c_rbxclient_free(&t->inst, p);
  if (t->is_main) w2c_rbxclient_rbxJspiJsAllocatorLeave(&t->inst);
}

uint32_t put_str(const char* s, uint32_t dst, uint32_t cap) {
  if (!cap) return 0;
  size_t n = strlen(s);
  if (n > cap - 1) n = cap - 1;
  memcpy(MEM + dst, s, n);
  MEM[dst + n] = 0;
  return (uint32_t)n;
}
uint32_t new_str(HostThread* t, const char* s) {
  size_t n = strlen(s) + 1;
  uint32_t p = wasm_malloc(t, (uint32_t)n);
  if (p) memcpy(MEM + p, s, n);
  return p;
}

// ---- thread setup ----
static HostThread* thread_new(bool is_main) {
  HostThread* t = calloc(1, sizeof *t);
  t->is_main = is_main;
  t->env.t = t;
  t->wasi.t = t;
  loop_init(t);
  return t;
}

void threads_init_main(HostThread* t) {
  g_main = t;
  t_self = t;
}

HostThread* host_new_main_thread(void) {
  HostThread* t = thread_new(true);
  threads_init_main(t);
  pthread_mutex_lock(&g_threads_lock);
  t->next_thread = g_threads;
  g_threads = t;
  pthread_mutex_unlock(&g_threads_lock);
  return t;
}

// emscripten's establishStackSpace + _emscripten_thread_init + TLS init, as a worker's "run" message does.
static void run_thread_entry(HostThread* t, void* arg) {
  (void)arg;
  w2c_rbxclient* in = &t->inst;
  uint32_t p = t->pthread_ptr;
  uint32_t high = rd32(p + 48), size = rd32(p + 52);
  w2c_rbxclient_emscripten_stack_set_limits(in, high, high - size);
  w2c_rbxclient_0x5Femscripten_stack_restore(in, high);
  w2c_rbxclient_0x5Femscripten_thread_init(in, p, 0, 0, 1, 0, 0);
  w2c_rbxclient_0x5Femscripten_tls_init(in);
  extern void mailbox_arm(HostThread * t);
  mailbox_arm(t);
  w2c_rbxclient_0x5Fembind_initialize_bindings(in);
  t->keepalive = 0;
  uint32_t result = call_ii(t, t->start_routine, t->start_arg);
  if (t->keepalive > 0) return;  // the thread stays alive for its loop (Fe = result)
  w2c_rbxclient_0x5Femscripten_thread_exit(in, result);
}

static void* thread_main(void* arg) {
  HostThread* t = arg;
  t_self = t;
  wasm_rt_init_thread();
  wasm2c_rbxclient_instantiate(&t->inst, &t->env, &t->wasi);
  async_call(t, run_thread_entry, NULL);
  // A thread whose start routine returned (and called _emscripten_thread_exit) is done; one that keeps
  // itself alive (an event loop of its own) runs its loop until it exits.
  if (t->keepalive > 0 && !t->exiting) loop_run(t);
  wasm2c_rbxclient_free(&t->inst);
  wasm_rt_free_thread();
  return NULL;
}

u32 w2c_env_0x5F_pthread_create_js(struct w2c_env* self, u32 pthread_ptr, u32 attr, u32 start_routine, u32 arg) {
  (void)self;
  (void)attr;
  HostThread* t = thread_new(false);
  t->pthread_ptr = pthread_ptr;
  t->start_routine = start_routine;
  t->start_arg = arg;
  pthread_mutex_lock(&g_threads_lock);
  t->next_thread = g_threads;
  g_threads = t;
  pthread_mutex_unlock(&g_threads_lock);
  pthread_attr_t a;
  pthread_attr_init(&a);
  pthread_attr_setstacksize(&a, 8u << 20);
  pthread_t th;
  int rc = pthread_create(&th, &a, thread_main, t);
  pthread_attr_destroy(&a);
  if (rc) return 6;  // EAGAIN
  pthread_detach(th);
  return 0;
}

static HostThread* thread_by_ptr(uint32_t ptr) {
  pthread_mutex_lock(&g_threads_lock);
  HostThread* t = g_threads;
  while (t && t->pthread_ptr != ptr) t = t->next_thread;
  pthread_mutex_unlock(&g_threads_lock);
  return t;
}

void w2c_env_0x5Femscripten_init_main_thread_js(struct w2c_env* self, u32 tb) {
  T->pthread_ptr = tb;
  // isMainBrowserThread=1, isMainRuntimeThread=1, canBlock=0 (as in a browser tab), default stack 256 KB
  w2c_rbxclient_0x5Femscripten_thread_init(INST, tb, 1, 1, 0, 262144, 0);
  w2c_rbxclient_0x5Femscripten_tls_init(INST);
}

// ---- mailbox ----
static void check_mailbox_call(HostThread* t, void* arg) {
  (void)arg;
  extern void mailbox_arm(HostThread * t);
  mailbox_arm(t);
  w2c_rbxclient_0x5Femscripten_check_mailbox(&t->inst);
}
static void check_mailbox_task(HostThread* t, void* arg) {
  (void)arg;
  if (!t->pthread_ptr) return;
  async_call(t, check_mailbox_call, NULL);
}
static void mailbox_woken(HostThread* t, void* arg, int result) {
  (void)arg;
  (void)result;
  check_mailbox_task(t, NULL);
}
// Er(): wait asynchronously on the mailbox word and flag that this thread waits that way (+112).
void mailbox_arm(HostThread* t) {
  uint32_t p = t->pthread_ptr;
  if (!p) return;
  futex_wait_async(t, p, p, -1, mailbox_woken, NULL);
  atomic_store((_Atomic uint32_t*)(MEM + p + 112), 1);
}

void w2c_env_0x5Femscripten_thread_mailbox_await(struct w2c_env* self, u32 p) {
  if (p == T->pthread_ptr) mailbox_arm(T);
}

void w2c_env_0x5Femscripten_notify_mailbox_postmessage(struct w2c_env* self, u32 target, u32 curr) {
  (void)curr;
  HostThread* t = target == T->pthread_ptr ? T : thread_by_ptr(target);
  if (!t) return;
  loop_post(t, check_mailbox_task, NULL);
}

void w2c_env_0x5Femscripten_thread_set_strongref(struct w2c_env* self, u32 p) { (void)self; (void)p; }

static void free_data_call(HostThread* t, void* arg) {
  w2c_rbxclient_0x5Femscripten_thread_free_data(&t->inst, (uint32_t)(uintptr_t)arg);
}
static void free_data_task(HostThread* t, void* arg) { async_call(t, free_data_call, arg); }

void w2c_env_0x5Femscripten_thread_cleanup(struct w2c_env* self, u32 p) {
  (void)self;
  HostThread* t = thread_by_ptr(p);
  if (t && t != g_main) {
    pthread_mutex_lock(&g_threads_lock);
    for (HostThread** q = &g_threads; *q; q = &(*q)->next_thread)
      if (*q == t) { *q = t->next_thread; break; }
    pthread_mutex_unlock(&g_threads_lock);
    t->exiting = true;
    loop_post(t, (TaskFn)(void*)0 ? NULL : check_mailbox_task, NULL);  // wake its loop so it sees exiting
  }
  loop_post(g_main, free_data_task, (void*)(uintptr_t)p);
}

// ---- keepalive and unwinding ----
void w2c_env_emscripten_runtime_keepalive_push(struct w2c_env* self) { T->keepalive++; }
void w2c_env_0x5Femscripten_runtime_keepalive_clear(struct w2c_env* self) { T->keepalive = 0; }
void w2c_env_emscripten_exit_with_live_runtime(struct w2c_env* self) {
  T->keepalive++;
  throw_unwind(T);
}
void w2c_env_emscripten_unwind_to_js_event_loop(struct w2c_env* self) { throw_unwind(T); }
void w2c_env_emscripten_check_blocking_allowed(struct w2c_env* self) { (void)self; }

// ---- calls proxied to the main thread ----
// JS on a worker sends EM_ASM to the main thread with _emscripten_run_js_on_main_thread; the main thread
// gets it back through _emscripten_receive_on_main_thread_js. Arguments are 16 bytes each: a flag (1 for a
// 64-bit integer) and the value.
double proxy_em_asm(HostThread* t, uint32_t code, uint32_t sig, uint32_t args, int sync) {
  extern int emasm_decode(uint32_t sig, uint32_t args, double* out, int64_t* outi, bool* is_i64);
  double v[16];
  int64_t vi[16];
  bool isi[16];
  int n = emasm_decode(sig, args, v, vi, isi);
  w2c_rbxclient* in = &t->inst;
  uint32_t sp = w2c_rbxclient_emscripten_stack_get_current(in);
  uint32_t bytes = (uint32_t)(16 * n);
  uint32_t buf = w2c_rbxclient_0x5Femscripten_stack_alloc(in, bytes ? bytes : 16);
  for (int i = 0; i < n; i++) {
    wr64(buf + 16 * i, isi[i] ? 1 : 0);
    if (isi[i]) wr64(buf + 16 * i + 8, (uint64_t)vi[i]);
    else wrf64(buf + 16 * i + 8, v[i]);
  }
  double r = w2c_rbxclient_0x5Femscripten_run_js_on_main_thread(in, 0, code, bytes, buf, (uint32_t)sync);
  w2c_rbxclient_0x5Femscripten_stack_restore(in, sp);
  return r;
}

f64 w2c_env_0x5Femscripten_receive_on_main_thread_js(struct w2c_env* self, u32 func_index, u32 em_asm, u32 caller,
                                                      u32 nbytes, u32 args, u32 ctx, u32 ctx_args) {
  (void)caller;
  double v[16];
  int n = 0;
  for (uint32_t off = 0; off < nbytes && n < 16; off += 16) {
    if (rd64(args + off)) v[n++] = (double)(int64_t)rd64(args + off + 8);
    else v[n++] = rdf64(args + off + 8);
  }
  if (!em_asm) host_fatal("proxied library call %u reached the main thread", func_index);
  double r = emasm_run_values(T, em_asm, v, n);
  if (ctx) w2c_rbxclient_0x5Femscripten_run_js_on_main_thread_done(INST, ctx, ctx_args, r);
  return r;
}

u32 w2c_env_emscripten_asm_const_int(struct w2c_env* self, u32 code, u32 sig, u32 args) {
  return (u32)(int64_t)emasm_run(T, code, sig, args);
}
f64 w2c_env_emscripten_asm_const_double(struct w2c_env* self, u32 code, u32 sig, u32 args) {
  return emasm_run(T, code, sig, args);
}
u32 w2c_env_emscripten_asm_const_int_sync_on_main_thread(struct w2c_env* self, u32 code, u32 sig, u32 args) {
  if (T->is_main) return (u32)(int64_t)emasm_run(T, code, sig, args);
  return (u32)(int64_t)proxy_em_asm(T, code, sig, args, 1);
}
void w2c_env_emscripten_asm_const_async_on_main_thread(struct w2c_env* self, u32 code, u32 sig, u32 args) {
  if (T->is_main) emasm_run(T, code, sig, args);
  else proxy_em_asm(T, code, sig, args, 0);
}

// ---- emscripten_async_call: setTimeout (or the next tick) on this thread ----
typedef struct { uint32_t fn, arg; } AsyncCall;
static void async_call_run(HostThread* t, void* p) {
  AsyncCall* c = p;
  call_vi(t, c->fn, c->arg);
}
static void async_call_task(HostThread* t, void* p) {
  t->keepalive--;
  async_call(t, async_call_run, p);
  free(p);
}
void w2c_env_emscripten_async_call(struct w2c_env* self, u32 fn, u32 arg, u32 millis) {
  AsyncCall* c = malloc(sizeof *c);
  c->fn = fn;
  c->arg = arg;
  T->keepalive++;
  loop_timer(T, (int32_t)millis >= 0 ? (double)(int32_t)millis : 0, async_call_task, c);
}

// ---- the engine's fibers (JSPI in the browser) ----
typedef struct { uint32_t id; Fiber* f; uint32_t sp, base, end; } Resumption;
typedef struct { Resumption* v; int n, cap; } ResTable;
static _Thread_local ResTable t_res;

static Resumption* res_find(uint32_t id) {
  for (int i = 0; i < t_res.n; i++)
    if (t_res.v[i].id == id) return &t_res.v[i];
  return NULL;
}
static void res_put(uint32_t id, Fiber* f, uint32_t sp, uint32_t base, uint32_t end) {
  Resumption* r = res_find(id);
  if (!r) {
    if (t_res.n == t_res.cap) {
      t_res.cap = t_res.cap ? t_res.cap * 2 : 16;
      t_res.v = realloc(t_res.v, t_res.cap * sizeof *t_res.v);
    }
    r = &t_res.v[t_res.n++];
  }
  *r = (Resumption){id, f, sp, base, end};
}
static Resumption res_take(uint32_t id) {
  Resumption* r = res_find(id);
  if (!r) host_fatal("no fiber resumption for %u", id);
  Resumption out = *r;
  *r = t_res.v[--t_res.n];
  return out;
}

static void update_stack_limits(HostThread* t, uint32_t base, uint32_t end) {
  w2c_rbxclient_set_stack_limits(&t->inst, base, end);
}

typedef struct { uint32_t id, fn, arg; } FiberStart;
static void fiber_entry_call(HostThread* t, void* p) {
  FiberStart s = *(FiberStart*)p;
  free(p);
  w2c_rbxclient_fiber_entry(&t->inst, s.id, s.fn, s.arg);
}

u32 w2c_env_0x5F_asyncjs_0x5Fcreate_suspended_fiber_js(struct w2c_env* self, u32 id, u32 stack_top, u32 stack_end,
                                                       u32 fn, u32 arg) {
  HostThread* t = T;
  w2c_rbxclient* in = &t->inst;
  t->keepalive++;
  res_put(id, fiber_current(t), w2c_rbxclient_get_stack_ptr(in), w2c_rbxclient_get_stack_base(in),
          w2c_rbxclient_get_stack_end(in));
  update_stack_limits(t, stack_top, stack_end);
  w2c_rbxclient_set_stack_ptr(in, stack_top);
  FiberStart* s = malloc(sizeof *s);
  *s = (FiberStart){id, fn, arg};
  async_call(t, fiber_entry_call, s);
  uint32_t v = (uint32_t)fiber_await(t);
  t->keepalive--;
  return v;
}

u32 w2c_env_0x5F_asyncjs_0x5Ffiber_transfer_js(struct w2c_env* self, u32 from, u32 to) {
  HostThread* t = T;
  if (from == to) return 0;
  w2c_rbxclient* in = &t->inst;
  if (from != 0)
    res_put(from, fiber_current(t), w2c_rbxclient_get_stack_ptr(in), w2c_rbxclient_get_stack_base(in),
            w2c_rbxclient_get_stack_end(in));
  Resumption r = res_take(to);
  update_stack_limits(t, r.base, r.end);
  w2c_rbxclient_set_stack_ptr(in, r.sp);
  fiber_resolve(t, r.f, from);
  return (u32)fiber_await(t);
}

void w2c_env_fiber_destroy_js(struct w2c_env* self, u32 id) {
  Resumption r = res_take(id);
  T->pending_fiber_destroys++;
  fiber_resolve(T, r.f, 0);
}

// ---- futex wait on the main thread (Atomics.waitAsync under JSPI) ----
static void futex_main_woken(HostThread* t, void* arg, int result) { fiber_resolve(t, arg, (uint64_t)result); }

u32 w2c_env_0x5F_asyncjs_0x5FrbxFutexWaitMainJspi(struct w2c_env* self, u32 addr, u32 val, f64 timeout) {
  HostThread* t = T;
  Fiber* f = fiber_current(t);
  double ms = timeout == __builtin_inf() ? -1 : timeout;
  // Outside an async call (a WebGPU callback run from the loop) the browser could not suspend either; the lock
  // holder here is a real thread, so a plain blocking wait is safe.
  if (!f) return wasm_rt_atomic_wait32(NULL, addr, val, ms < 0 ? -1 : (int64_t)(ms * 1e6));
  if (futex_wait_async(t, addr, val, ms, futex_main_woken, f) == 1) return 1;
  t->keepalive++;
  uint32_t r = (uint32_t)fiber_await(t);
  t->keepalive--;
  return r;
}
