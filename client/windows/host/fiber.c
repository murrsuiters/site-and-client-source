// Fibers: native stacks that stand in for Chrome's JSPI stacks.
//
// In the browser every call into an async export (main, main_loop_iteration, fiber_entry, a thread's start
// routine, ...) gets its own stack that can suspend when an import awaits a promise; control goes back to
// whoever made the call, and the stack continues later from the event loop once the promise resolves.
// Here each such call runs on a Fiber. A suspended fiber returns to its parent (the fiber that started it,
// or the loop); fiber_resolve queues a microtask on the loop that switches back into it.
//
// wasm2c keeps the current exception handler (the try/catch unwind target) in thread-local storage, so a
// switch saves the leaving fiber's target and restores the entering one's.
#include "host.h"
#include "wasm-rt-exceptions-impl.c"  // g_unwind_target is static there

#ifdef _WIN32
#include <windows.h>
#else
#include <sys/mman.h>
#include <ucontext.h>
#endif

#define FIBER_STACK (16u << 20)  // reserved per fiber; pages are only used as the stack grows
#define POOL_MAX 32

struct Fiber {
#ifdef _WIN32
  void* handle;
#else
  ucontext_t ctx;
  void* stack;
#endif
  HostThread* t;
  Fiber* parent;
  FiberFn fn;
  void* arg;
  TaskFn done_fn;  // posted to the loop when the call ends (returns, unwinds or throws)
  void* done_arg;
  uint64_t value;
  bool done, awaiting, is_loop;
  WASM_RT_UNWIND_TARGET* unwind_target;
  jmp_buf unwind_js;
  Fiber* pool_next;
};

static _Thread_local Fiber* t_pool;
static _Thread_local int t_pool_n;
static _Thread_local HostThread* t_self;

HostThread* host_thread_current(void) { return t_self; }

// A trap inside a destroyed engine fiber: in the browser the RuntimeError is caught by fiber_entry's
// .catch and counted against _pendingFiberDestroys, so the fiber just ends.
bool fiber_trap_unwind(void) {
  HostThread* t = t_self;
  if (!t || !t->fiber || t->pending_fiber_destroys <= 0) return false;
  t->pending_fiber_destroys--;
  longjmp(t->fiber->unwind_js, 1);
}

Fiber* fiber_current(HostThread* t) { return t->fiber; }

static Fiber* loop_fiber(HostThread* t) {
  t_self = t;
  if (!t->loop_fiber) {
    Fiber* f = calloc(1, sizeof *f);
    f->t = t;
    f->is_loop = true;
#ifdef _WIN32
    f->handle = ConvertThreadToFiber(NULL);
#endif
    t->loop_fiber = f;
  }
  return t->loop_fiber;
}

static void switch_to(HostThread* t, Fiber* from, Fiber* to) {
  from->unwind_target = g_unwind_target;
  g_unwind_target = to->unwind_target;
  t->fiber = to->is_loop ? NULL : to;
#ifdef _WIN32
  SwitchToFiber(to->handle);
#else
  if (swapcontext(&from->ctx, &to->ctx) != 0) host_fatal("swapcontext failed");
#endif
}

// Runs the call on the fiber's stack. On Linux each call gets a fresh context on a pooled stack; on Windows a
// pooled fiber loops: when a call ends it switches back, and the next call on it starts at the top of the loop.
static void fiber_main(Fiber* f) {
  HostThread* t = f->t;
  WASM_RT_UNWIND_TARGET top;
  if (!wasm_rt_try(top)) {
    g_unwind_target = &top;
    if (!setjmp(f->unwind_js)) f->fn(t, f->arg);
  } else if (t->pending_fiber_destroys > 0) {
    t->pending_fiber_destroys--;  // a destroyed engine fiber unwinding with an exception, as in the browser
  } else {
    host_log("uncaught engine exception in an async call (tag %p, fn +%#lx)", (void*)wasm_rt_exception_tag(),
             (unsigned long)((uintptr_t)f->fn - (uintptr_t)fiber_main));
  }
  g_unwind_target = NULL;
  if (f->done_fn) loop_post(t, f->done_fn, f->done_arg);
  f->done = true;
}

#ifdef _WIN32
static void WINAPI fiber_start(void* p) {
  Fiber* f = p;
  for (;;) {
    fiber_main(f);
    switch_to(f->t, f, f->parent);  // back here only when fiber_new reuses this fiber for another call
  }
}
#else
static void fiber_start(unsigned hi, unsigned lo) {
  Fiber* f = (Fiber*)(((uintptr_t)hi << 32) | lo);
  fiber_main(f);
  switch_to(f->t, f, f->parent);
  host_fatal("finished fiber resumed");
}
#endif

static Fiber* fiber_new(HostThread* t, FiberFn fn, void* arg) {
  Fiber* f = t_pool;
  if (f) {
    t_pool = f->pool_next;
    t_pool_n--;
  } else {
    f = calloc(1, sizeof *f);
#ifndef _WIN32
    f->stack = mmap(NULL, FIBER_STACK, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE, -1, 0);
    if (f->stack == MAP_FAILED) host_fatal("fiber stack mmap failed");
    mprotect(f->stack, 65536, PROT_NONE);  // guard
#endif
  }
  f->t = t;
  f->fn = fn;
  f->arg = arg;
  f->done = f->awaiting = false;
  f->done_fn = NULL;
  f->done_arg = NULL;
  f->value = 0;
  f->unwind_target = NULL;
#ifdef _WIN32
  if (!f->handle) f->handle = CreateFiberEx(64 << 10, FIBER_STACK, FIBER_FLAG_FLOAT_SWITCH, fiber_start, f);
  if (!f->handle) host_fatal("CreateFiberEx failed");
#else
  getcontext(&f->ctx);
  f->ctx.uc_stack.ss_sp = f->stack;
  f->ctx.uc_stack.ss_size = FIBER_STACK;
  f->ctx.uc_link = NULL;
  uintptr_t p = (uintptr_t)f;
  makecontext(&f->ctx, (void (*)(void))fiber_start, 2, (unsigned)(p >> 32), (unsigned)(p & 0xffffffffu));
#endif
  return f;
}

static void fiber_free(Fiber* f) {
#ifdef _WIN32
  if (t_pool_n >= POOL_MAX) {
    DeleteFiber(f->handle);
    free(f);
    return;
  }
#else
  if (t_pool_n >= POOL_MAX) {
    munmap(f->stack, FIBER_STACK);
    free(f);
    return;
  }
  madvise((char*)f->stack + 65536, FIBER_STACK - 65536 - (256u << 10), MADV_DONTNEED);  // give back deep pages
#endif
  f->pool_next = t_pool;
  t_pool = f;
  t_pool_n++;
}

Fiber* async_call(HostThread* t, FiberFn fn, void* arg) { return async_call_then(t, fn, arg, NULL, NULL); }

Fiber* async_call_then(HostThread* t, FiberFn fn, void* arg, TaskFn done, void* done_arg) {
  Fiber* self = t->fiber ? t->fiber : loop_fiber(t);
  Fiber* f = fiber_new(t, fn, arg);
  f->done_fn = done;
  f->done_arg = done_arg;
  f->parent = self;
  switch_to(t, self, f);
  if (f->done) {
    fiber_free(f);
    return NULL;
  }
  return f;
}

uint64_t fiber_await(HostThread* t) {
  Fiber* f = t->fiber;
  if (!f) host_fatal("an engine call awaited outside an async call");
  f->awaiting = true;
  switch_to(t, f, f->parent);
  return f->value;
}

static void resume_task(HostThread* t, void* arg) {
  Fiber* f = arg;
  Fiber* lf = loop_fiber(t);
  if (t->fiber) host_fatal("resume outside the loop");
  if (!f->awaiting) host_fatal("resumed a fiber that is not awaiting");
  f->awaiting = false;
  f->parent = lf;
  switch_to(t, lf, f);
  if (f->done) fiber_free(f);
}

typedef struct { Fiber* f; uint64_t v; } Resume;
static void resume_value_task(HostThread* t, void* arg) {
  Resume* r = arg;
  Fiber* f = r->f;
  f->value = r->v;
  free(r);
  resume_task(t, f);
}

void fiber_resolve(HostThread* t, Fiber* f, uint64_t value) {
  Resume* r = malloc(sizeof *r);
  r->f = f;
  r->v = value;
  loop_micro(t, resume_value_task, r);
}

noreturn void throw_unwind(HostThread* t) {
  if (!t->fiber) host_fatal("unwind thrown outside an async call");
  longjmp(t->fiber->unwind_js, 1);
}
