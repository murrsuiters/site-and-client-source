// memory.atomic.wait / notify for the wasm2c code (wasm_rt_atomic_wait32/64, wasm_rt_atomic_notify) and
// Atomics.waitAsync for the host, on one table so a notify wakes both kinds of waiter, as in the browser.
#include "host.h"
#include <pthread.h>
#include <time.h>

#define BUCKETS 256

typedef struct Waiter {
  struct Waiter* next;
  uint32_t addr;
  bool async;
  int state;               // 0 waiting, 1 woken, 2 timed out
  // sync waiter
  void* cond;              // the waiting thread's own (t_cond)
  // async waiter
  HostThread* t;
  WakeFn fn;
  void* arg;
  _Atomic int refs;
} Waiter;

static struct { pthread_mutex_t m; Waiter* list; } g_b[BUCKETS];
static _Thread_local void* t_cond;  // each thread waits on one address at a time
static pthread_once_t g_once = PTHREAD_ONCE_INIT;

static void init_buckets(void) {
  for (int i = 0; i < BUCKETS; i++) pthread_mutex_init(&g_b[i].m, NULL);
}

static unsigned bucket(uint64_t addr) { return (unsigned)((addr >> 2) * 2654435761u) % BUCKETS; }

static void unlink_waiter(unsigned b, Waiter* w) {
  for (Waiter** p = &g_b[b].list; *p; p = &(*p)->next)
    if (*p == w) {
      *p = w->next;
      return;
    }
}

static uint32_t wait_sync(uint64_t addr, uint64_t expected, bool is64, int64_t timeout_ns) {
  // Emscripten passes an infinite wait as the saturated INT64_MAX (INFINITY * 1e6); anything past ~11 days
  // is treated as forever, as Atomics.wait would in practice, and so the deadline maths can't overflow.
  if (timeout_ns > 1000000000000000LL) timeout_ns = -1;
  pthread_once(&g_once, init_buckets);
  unsigned b = bucket(addr);
  pthread_mutex_lock(&g_b[b].m);
  uint64_t cur = is64 ? atomic_load((_Atomic uint64_t*)(MEM + addr)) : atomic_load((_Atomic uint32_t*)(MEM + addr));
  if (cur != expected) {
    pthread_mutex_unlock(&g_b[b].m);
    return 1;
  }
  Waiter w = {0};
  w.addr = (uint32_t)addr;
  if (!t_cond) t_cond = host_cond_new();
  w.cond = t_cond;
  w.next = g_b[b].list;
  g_b[b].list = &w;
  double t0 = now_ms();
  double deadline = timeout_ns >= 0 ? t0 + timeout_ns / 1e6 : 0;
  while (w.state == 0) {
    if (timeout_ns < 0) {
      host_cond_wait(w.cond, &g_b[b].m);
      continue;
    }
    double left = deadline - now_ms();
    if (left > 0) host_cond_wait_ms(w.cond, &g_b[b].m, left);
    if (w.state == 0 && now_ms() >= deadline) {
      w.state = 2;
      unlink_waiter(b, &w);
    }
  }
  pthread_mutex_unlock(&g_b[b].m);
  if (t_on_main_loop) g_ms_futex += now_ms() - t0;
  return w.state == 1 ? 0 : 2;
}

uint32_t wasm_rt_atomic_wait32(wasm_rt_shared_memory_t* mem, uint64_t addr, uint32_t expected, int64_t timeout_ns) {
  (void)mem;
  return wait_sync(addr, expected, false, timeout_ns);
}

uint32_t wasm_rt_atomic_wait64(wasm_rt_shared_memory_t* mem, uint64_t addr, uint64_t expected, int64_t timeout_ns) {
  (void)mem;
  return wait_sync(addr, expected, true, timeout_ns);
}

static void release(Waiter* w) {
  if (atomic_fetch_sub(&w->refs, 1) == 1) free(w);
}

static void async_wake_task(HostThread* t, void* arg) {
  Waiter* w = arg;
  w->fn(t, w->arg, 0);
  release(w);
}

static void async_timeout_task(HostThread* t, void* arg) {
  Waiter* w = arg;
  unsigned b = bucket(w->addr);
  pthread_mutex_lock(&g_b[b].m);
  bool fire = w->state == 0;
  if (fire) {
    w->state = 2;
    unlink_waiter(b, w);
  }
  pthread_mutex_unlock(&g_b[b].m);
  if (fire) {
    w->fn(t, w->arg, 2);
    release(w);  // the wake path's reference
  }
  release(w);
}

uint32_t wasm_rt_atomic_notify(wasm_rt_shared_memory_t* mem, uint64_t addr, uint32_t count) {
  (void)mem;
  pthread_once(&g_once, init_buckets);
  unsigned b = bucket(addr);
  uint32_t woken = 0;
  pthread_mutex_lock(&g_b[b].m);
  // wake the oldest waiters first: the list is newest-first, so collect matches then wake from the end
  Waiter* found[64];
  int n = 0;
  for (Waiter* w = g_b[b].list; w; w = w->next)
    if (w->addr == addr && w->state == 0) {
      if (n == 64) memmove(found, found + 1, 63 * sizeof *found), n = 63;
      found[n++] = w;
    }
  for (int i = n - 1; i >= 0 && woken < count; i--) {
    Waiter* w = found[i];
    w->state = 1;
    unlink_waiter(b, w);
    if (w->async) loop_post(w->t, async_wake_task, w);
    else host_cond_signal(w->cond);
    woken++;
  }
  pthread_mutex_unlock(&g_b[b].m);
  return woken;
}

int futex_wait_async(HostThread* t, uint32_t addr, uint32_t expected, double timeout_ms, WakeFn fn, void* arg) {
  pthread_once(&g_once, init_buckets);
  unsigned b = bucket(addr);
  pthread_mutex_lock(&g_b[b].m);
  if (atomic_load((_Atomic uint32_t*)(MEM + addr)) != expected) {
    pthread_mutex_unlock(&g_b[b].m);
    return 1;
  }
  Waiter* w = calloc(1, sizeof *w);
  w->addr = addr;
  w->async = true;
  w->t = t;
  w->fn = fn;
  w->arg = arg;
  bool timed = timeout_ms >= 0 && timeout_ms < 1e15;
  atomic_store(&w->refs, timed ? 2 : 1);
  w->next = g_b[b].list;
  g_b[b].list = w;
  pthread_mutex_unlock(&g_b[b].m);
  if (timed) loop_timer(t, timeout_ms, async_timeout_task, w);
  return 0;
}
