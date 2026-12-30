// Each engine thread's event loop, the native stand-in for a browser thread's: tasks posted from any thread
// (postMessage, network callbacks), timers (setTimeout) and microtasks (promise reactions), run in that order
// of urgency. The loop sleeps on a condition variable when there is nothing to do.
#include "host.h"
#include <pthread.h>
#include <time.h>
#ifdef _WIN32
#include <windows.h>
#else
#include <errno.h>
#endif

static struct timespec g_start;

static double ts_ms(const struct timespec* ts) { return ts->tv_sec * 1000.0 + ts->tv_nsec / 1e6; }

double now_ms(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  if (g_start.tv_sec == 0 && g_start.tv_nsec == 0) g_start = ts;
  return ts_ms(&ts) - ts_ms(&g_start);
}

double date_now_ms(void) {
  struct timespec ts;
  clock_gettime(CLOCK_REALTIME, &ts);
  return (double)ts.tv_sec * 1000.0 + (double)(ts.tv_nsec / 1000000);
}

// What a thread sleeps on, with a mutex (one waiting thread at a time; waking early is the caller's to handle).
// Linux: a condition variable. Windows: an event and a high-resolution timer. Ordinary Windows timeouts last until
// the next system tick, 15.6 ms apart unless the PC honours timeBeginPeriod(1), and some don't: every 1 ms wait of
// the frame loop then ended on a tick, and the game stood at exactly 64 FPS. High-resolution timers (Windows 10
// 1803 and later) don't depend on the tick.
#ifdef _WIN32
#ifndef CREATE_WAITABLE_TIMER_HIGH_RESOLUTION
#define CREATE_WAITABLE_TIMER_HIGH_RESOLUTION 0x2
#endif
static _Thread_local HANDLE t_timer;
static _Thread_local bool t_timer_tried;

void* host_cond_new(void) {
  HANDLE e = CreateEventW(NULL, FALSE, FALSE, NULL);  // auto-reset: a wake-up before the wait isn't lost
  if (!e) host_fatal("CreateEvent failed");
  return e;
}
void host_cond_signal(void* cond) { SetEvent(cond); }
void host_cond_wait(void* cond, void* mutex) {
  pthread_mutex_unlock(mutex);
  WaitForSingleObject(cond, INFINITE);
  pthread_mutex_lock(mutex);
}
bool host_cond_wait_ms(void* cond, void* mutex, double ms) {
  if (!t_timer_tried) {
    t_timer_tried = true;
    t_timer = CreateWaitableTimerExW(NULL, NULL, CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, TIMER_ALL_ACCESS);
  }
  if (ms < 0) ms = 0;
  if (ms > 1e9) ms = 1e9;
  LARGE_INTEGER due = {.QuadPart = -(LONGLONG)(ms * 1e4) - 1};  // relative, in 100 ns steps
  bool precise = t_timer && SetWaitableTimer(t_timer, &due, 0, NULL, NULL, FALSE);
  pthread_mutex_unlock(mutex);
  if (precise) {
    HANDLE h[2] = {cond, t_timer};
    WaitForMultipleObjects(2, h, FALSE, INFINITE);
  } else {
    WaitForSingleObject(cond, (DWORD)ms + 1);
  }
  pthread_mutex_lock(mutex);
  return precise;
}
#else
void* host_cond_new(void) {
  pthread_cond_t* c = malloc(sizeof *c);
  pthread_condattr_t ca;
  pthread_condattr_init(&ca);
  pthread_condattr_setclock(&ca, CLOCK_MONOTONIC);
  pthread_cond_init(c, &ca);
  return c;
}
void host_cond_signal(void* cond) { pthread_cond_signal(cond); }
void host_cond_wait(void* cond, void* mutex) { pthread_cond_wait(cond, mutex); }
bool host_cond_wait_ms(void* cond, void* mutex, double ms) {
  if (ms < 0) ms = 0;
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  long long ns = ts.tv_nsec + (long long)(ms * 1e6) + 1;
  ts.tv_sec += ns / 1000000000LL;
  ts.tv_nsec = ns % 1000000000LL;
  pthread_cond_timedwait(cond, mutex, &ts);
  return true;
}
#endif

// How long this PC's 1 ms waits really last, into the log (the frame rate depends on them).
void host_wait_check(void) {
  pthread_mutex_t m = PTHREAD_MUTEX_INITIALIZER;
  void* c = host_cond_new();
  bool precise = false;
  pthread_mutex_lock(&m);
  double t0 = now_ms();
  for (int i = 0; i < 20; i++) precise = host_cond_wait_ms(c, &m, 1);
  double ms = (now_ms() - t0) / 20;
  pthread_mutex_unlock(&m);
  host_log("[start] 1 ms waits last %.2f ms (%s timers)", ms, precise ? "high-resolution" : "ordinary");
}

void loop_init(HostThread* t) {
  pthread_mutex_t* m = malloc(sizeof *m);
  pthread_mutex_init(m, NULL);
  t->lock = m;
  t->cond = host_cond_new();
  t->tasks = NULL;
  t->tasks_tail = &t->tasks;
  t->micro = NULL;
  t->micro_tail = &t->micro;
  t->timers = NULL;
  now_ms();
}

static Task* task_new(TaskFn fn, void* arg) {
  Task* k = malloc(sizeof *k);
  k->next = NULL;
  k->fn = fn;
  k->arg = arg;
  k->due = 0;
  k->seq = 0;
  return k;
}

void loop_post(HostThread* t, TaskFn fn, void* arg) {
  Task* k = task_new(fn, arg);
  pthread_mutex_lock(t->lock);
  *t->tasks_tail = k;
  t->tasks_tail = &k->next;
  host_cond_signal(t->cond);
  pthread_mutex_unlock(t->lock);
}

void loop_micro(HostThread* t, TaskFn fn, void* arg) {
  Task* k = task_new(fn, arg);
  *t->micro_tail = k;
  t->micro_tail = &k->next;
}

void loop_timer(HostThread* t, double delay_ms, TaskFn fn, void* arg) {
  Task* k = task_new(fn, arg);
  if (delay_ms < 0) delay_ms = 0;
  k->due = now_ms() + delay_ms;
  pthread_mutex_lock(t->lock);
  k->seq = ++t->timer_seq;
  Task** p = &t->timers;
  while (*p && (*p)->due <= k->due) p = &(*p)->next;
  k->next = *p;
  *p = k;
  host_cond_signal(t->cond);
  pthread_mutex_unlock(t->lock);
}

static void run_micro(HostThread* t) {
  while (t->micro) {
    Task* k = t->micro;
    t->micro = k->next;
    if (!t->micro) t->micro_tail = &t->micro;
    k->fn(t, k->arg);
    free(k);
  }
}

void loop_run(HostThread* t) {
  while (!t->exiting) {
    run_micro(t);
    pthread_mutex_lock(t->lock);
    Task* k = NULL;
    for (;;) {
      double now = now_ms();
      if (t->timers && t->timers->due <= now) {
        k = t->timers;
        t->timers = k->next;
        break;
      }
      if (t->tasks) {
        k = t->tasks;
        t->tasks = k->next;
        if (!t->tasks) t->tasks_tail = &t->tasks;
        break;
      }
      if (t->exiting) break;
      if (t->timers) {
        double wait = t->timers->due - now;
        double w0 = now_ms();
        host_cond_wait_ms(t->cond, t->lock, wait);
        if (t_on_main_loop) g_ms_idle += now_ms() - w0;
      } else {
        double w0 = now_ms();
        host_cond_wait(t->cond, t->lock);
        if (t_on_main_loop) g_ms_idle += now_ms() - w0;
      }
    }
    pthread_mutex_unlock(t->lock);
    if (!k) continue;
    k->fn(t, k->arg);
    free(k);
  }
}
