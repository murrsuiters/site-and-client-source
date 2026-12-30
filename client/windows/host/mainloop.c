// schedule_main_loop: the engine's frame loop. In the browser a MessageChannel runs main_loop_iteration
// (an async export) again as soon as the previous one has finished, at most once per millisecond.
#include "host.h"

#define T (self->t)

static double g_last;
static bool g_scheduled;

__attribute__((weak)) void host_frame_begin(HostThread* t) { (void)t; }  // window events (window.c)
void gl_present(void);
unsigned gl_frames_presented(void);
static double g_stat_at;
_Thread_local bool t_on_main_loop;
double g_ms_futex, g_ms_idle, g_ms_present;
static unsigned g_iters, g_frames_at;

// --fps: frames drawn and loop iterations per second, every 5 seconds (on Windows always, into player.log).
#ifdef _WIN32
bool g_show_fps = true;
#else
bool g_show_fps;
#endif
static void fps_stat(void) {
  g_iters++;
  double now = now_ms();
  if (!g_stat_at) { g_stat_at = now; g_frames_at = gl_frames_presented() + webgpu_frames_presented(); return; }
  if (now - g_stat_at < 5000) return;
  double s = (now - g_stat_at) / 1000;
  unsigned f = gl_frames_presented() + webgpu_frames_presented();
  if (g_show_fps)
    host_log("[fps] %.1f frames/s (%.0f loop iterations/s); main thread per second: %.0f ms waiting on engine threads, "
             "%.0f ms idle, %.0f ms presenting", (f - g_frames_at) / s, g_iters / s, g_ms_futex / s, g_ms_idle / s,
             g_ms_present / s);
  g_stat_at = now, g_frames_at = f, g_iters = 0;
  g_ms_futex = g_ms_idle = g_ms_present = 0;
}

static void iteration_task(HostThread* t, void* arg);

static void iteration_call(HostThread* t, void* arg) {
  (void)arg;
  w2c_rbxclient_main_loop_iteration(&t->inst);
}

static void iteration_done(HostThread* t, void* arg) {
  (void)arg;
  double p0 = now_ms();
  gl_present();
  g_ms_present += now_ms() - p0;
  fps_stat();
  double wait = 1 - (now_ms() - g_last);
  if (wait > 0) loop_timer(t, wait, iteration_task, NULL);
  else loop_post(t, iteration_task, NULL);
}

#ifdef _WIN32
void host_profile_start(void);  // winprof.c
#endif

static void iteration_task(HostThread* t, void* arg) {
  (void)arg;
  t_on_main_loop = true;
#ifdef _WIN32
  host_profile_start();
#endif
  g_last = now_ms();
  host_frame_begin(t);
  async_call_then(t, iteration_call, NULL, iteration_done, NULL);
}

void w2c_env_schedule_main_loop(struct w2c_env* self) {
  if (g_scheduled) return;
  g_scheduled = true;
  loop_post(T, iteration_task, NULL);
}
