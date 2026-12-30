// Time, console, WASI, environment, host info and the small browser queries (is there a mouse, a touch
// screen, which tab is visible, ...).
#include <math.h>
#include "host.h"
#include <stdarg.h>
#include <time.h>
#ifdef _WIN32
#include <windows.h>
#include <bcrypt.h>
#else
#include <sys/random.h>
#include <unistd.h>
#endif

#define T (self->t)
#define INST (&self->t->inst)

int g_verbose;

// One write per line, flushed at once: Windows keeps up to 4 KB of a redirected stderr in the process, and a crash
// loses it (a player's log ended in the middle of a word, without the lines that would have said why).
void host_log(const char* fmt, ...) {
  char small[2048], *line = small;
  va_list ap, again;
  va_start(ap, fmt);
  va_copy(again, ap);
  int n = vsnprintf(small, sizeof small - 1, fmt, ap);
  if (n >= (int)sizeof small - 1) {
    line = malloc((size_t)n + 2);
    if (line) vsnprintf(line, (size_t)n + 1, fmt, again);
    else line = small, n = (int)sizeof small - 2;
  }
  va_end(again);
  va_end(ap);
  if (n < 0) return;
  line[n] = '\n';
  fwrite(line, 1, (size_t)n + 1, stderr);
  fflush(stderr);
  if (line != small) free(line);
}

noreturn void host_fatal(const char* fmt, ...) {
  va_list ap;
  va_start(ap, fmt);
  fputs("fatal: ", stderr);
  vfprintf(stderr, fmt, ap);
  va_end(ap);
  fputc('\n', stderr);
  fflush(stderr);
  abort();
}

noreturn void host_missing_import(const char* name) { host_fatal("missing import: %s", name); }

// wasm2c traps (WASM_RT_TRAP_HANDLER=host_trap): in the browser a RuntimeError, which the engine treats as a crash.
void host_trap(wasm_rt_trap_t code) {
  if (fiber_trap_unwind()) return;
#ifdef _WIN32
  // Where it happened: the return addresses on this thread's stack as offsets in the exe (the engine's functions are
  // w2c_..._f<index>), which the copy of the exe with symbols turns into names (llvm-symbolizer --obj=... 0x<offset>).
  void* frames[48];
  USHORT n = CaptureStackBackTrace(0, 48, frames, NULL);
  uintptr_t base = (uintptr_t)GetModuleHandleA(NULL);
  char line[48 * 20 + 64];
  int len = snprintf(line, sizeof line, "[crash] engine trap stack:");
  for (USHORT i = 0; i < n && len < (int)sizeof line - 24; i++) {
    uintptr_t pc = (uintptr_t)frames[i];
    HMODULE mod = NULL;
    if (GetModuleHandleExA(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, (LPCSTR)pc, &mod) &&
        (uintptr_t)mod == base)
      len += snprintf(line + len, sizeof line - len, " %llx", (unsigned long long)(pc - base));
    else
      len += snprintf(line + len, sizeof line - len, " ?");
  }
  host_log("%s", line);
#endif
  host_fatal("engine trap: %s", wasm_rt_strerror(code)); }

// ---- host info (WasmPlayer.js: navigator, screen and GPU facts) ----
typedef struct { const char* key; char value[128]; } HostInfo;
static HostInfo g_info[] = {
    {"hostOS", ""}, {"osName", ""}, {"osVersion", ""}, {"deviceModel", ""}, {"browserName", ""},
    {"browserVersion", ""}, {"mobile", "0"}, {"screenWidthDip", "0"}, {"screenHeightDip", "0"},
    {"screenWidthPx", "0"}, {"screenHeightPx", "0"}, {"dpi", "96"}, {"gpuVendor", ""}, {"gpuRenderer", ""},
    {"memoryMB", "0"}, {"cpuLogicalCount", "0"},
};
void host_info_set(const char* key, const char* value) {
  for (size_t i = 0; i < sizeof g_info / sizeof *g_info; i++)
    if (!strcmp(g_info[i].key, key)) snprintf(g_info[i].value, sizeof g_info[i].value, "%s", value);
}
static const char* host_info_get(const char* key) {
  for (size_t i = 0; i < sizeof g_info / sizeof *g_info; i++)
    if (!strcmp(g_info[i].key, key)) return g_info[i].value;
  return "";
}
u32 w2c_env_read_host_info_int(struct w2c_env* self, u32 key) {
  (void)self;
  const char* v = host_info_get(cstr(key));
  if (!strcmp(v, "true")) return 1;
  return (u32)atoi(v);
}
void w2c_env_read_host_info_string(struct w2c_env* self, u32 key, u32 out, u32 cap) {
  (void)self;
  put_str(host_info_get(cstr(key)), out, cap);
}

// ---- stack traces: the browser reads them from JS errors; nothing here ----
u32 w2c_env_HaveOffsetConverter(struct w2c_env* self) { (void)self; return 0; }
void w2c_env_RBX_restoreWasmStackTraceLimit(struct w2c_env* self, f64 v) { (void)self; (void)v; }
f64 w2c_env_RBX_setFullWasmStackTrace(struct w2c_env* self) { (void)self; return -1; }
u32 w2c_env_emscripten_pc_get_function(struct w2c_env* self, u32 pc) { (void)self; (void)pc; return 0; }
u32 w2c_env_emscripten_stack_snapshot(struct w2c_env* self) { (void)self; return 0; }
u32 w2c_env_emscripten_stack_unwind_buffer(struct w2c_env* self, u32 a, u32 b, u32 c) {
  (void)self; (void)a; (void)b; (void)c;
  return 0;
}

// ---- aborts, exits, signals ----
void w2c_env_0x5F_assert_fail(struct w2c_env* self, u32 cond, u32 file, u32 line, u32 fn) {
  (void)self;
  host_fatal("Assertion failed: %s, at: %s:%u %s", cstr(cond), file ? cstr(file) : "unknown filename", line,
             fn ? cstr(fn) : "unknown function");
}
void w2c_env_0x5Fabort_js(struct w2c_env* self) { (void)self; host_fatal("abort()"); }
void w2c_env_0x5F_call_sighandler(struct w2c_env* self, u32 fp, u32 sig) { call_vi(T, fp, sig); }

static void do_exit(HostThread* t, u32 code) {
  // In the browser exit() only ends the program when nothing keeps the runtime alive; otherwise it unwinds.
  if (g_main->keepalive > 0 || t != g_main) {
    host_log("exit(%u) with the runtime kept alive", code);
    throw_unwind(t);
  }
  fflush(stdout);
  fflush(stderr);
  _Exit((int)code);
}
void w2c_wasi__snapshot__preview1_proc_exit(struct w2c_wasi__snapshot__preview1* self, u32 code) { do_exit(self->t, code); }
void w2c_env_exit(struct w2c_env* self, u32 code) { do_exit(T, code); }

u32 w2c_env_0x5F_syscall_getuid32(struct w2c_env* self) { (void)self; return 0; }
u32 w2c_env_0x5F_syscall_geteuid32(struct w2c_env* self) { (void)self; return 0; }
u32 w2c_env_0x5F_syscall_getgid32(struct w2c_env* self) { (void)self; return 0; }
u32 w2c_env_0x5F_syscall_getegid32(struct w2c_env* self) { (void)self; return 0; }
u32 w2c_env_0x5Fmsync_js(struct w2c_env* self, u32 a, u32 len, u32 prot, u32 flags, u32 fd, u64 off) {
  (void)self; (void)a; (void)len; (void)prot; (void)flags; (void)fd; (void)off;
  return 0;
}

// ---- console ----
static void out(FILE* f, const char* s, size_t n) {
  fwrite(s, 1, n, f);
  if (!n || s[n - 1] != '\n') fputc('\n', f);
  fflush(f);
}
void w2c_env_emscripten_console_log(struct w2c_env* self, u32 s) { (void)self; out(stdout, cstr(s), strlen(cstr(s))); }
void w2c_env_emscripten_console_warn(struct w2c_env* self, u32 s) { (void)self; out(stderr, cstr(s), strlen(cstr(s))); }
void w2c_env_emscripten_console_error(struct w2c_env* self, u32 s) { (void)self; out(stderr, cstr(s), strlen(cstr(s))); }
void w2c_env_emscripten_outn(struct w2c_env* self, u32 s, u32 n) { (void)self; out(stdout, cstr(s), strnlen(cstr(s), n)); }
void w2c_env_emscripten_errn(struct w2c_env* self, u32 s, u32 n) { (void)self; out(stderr, cstr(s), strnlen(cstr(s), n)); }
void w2c_env_0x5Femscripten_log_formatted(struct w2c_env* self, u32 flags, u32 s) {
  (void)self;
  const char* m = cstr(s);
  size_t n = strlen(m);
  while (n && (m[n - 1] == ' ' || m[n - 1] == '\n')) n--;
  out((flags & 1) && (flags & 6) ? stderr : stdout, m, n);
}

// ---- time ----
static double g_time_origin;  // performance.timeOrigin (ms since the epoch)
static double time_origin(void) {
  if (!g_time_origin) g_time_origin = date_now_ms() - now_ms();
  return g_time_origin;
}
f64 w2c_env_emscripten_date_now(struct w2c_env* self) { (void)self; return date_now_ms(); }
f64 w2c_env_emscripten_get_now(struct w2c_env* self) { (void)self; return time_origin() + now_ms(); }
f64 w2c_env_js_web_client_ms_since_navigation(struct w2c_env* self) { (void)self; return now_ms(); }

u32 w2c_wasi__snapshot__preview1_clock_time_get(struct w2c_wasi__snapshot__preview1* self, u32 clk, u64 precision, u32 out_ns) {
  (void)self;
  (void)precision;
  double ms;
  if (clk == 0) ms = date_now_ms();
  else if (clk == 1 || clk == 2 || clk == 3) ms = time_origin() + now_ms();
  else return 28;  // EINVAL
  wr64(out_ns, (uint64_t)llround(ms * 1e6));
  return 0;
}

static void put_tm(uint32_t p, const struct tm* t, int gmtoff, bool local) {
  wr32(p, t->tm_sec);
  wr32(p + 4, t->tm_min);
  wr32(p + 8, t->tm_hour);
  wr32(p + 12, t->tm_mday);
  wr32(p + 16, t->tm_mon);
  wr32(p + 20, t->tm_year);
  wr32(p + 24, t->tm_wday);
  wr32(p + 28, t->tm_yday);
  if (local) {
    wr32(p + 32, t->tm_isdst > 0);
    wr32(p + 36, gmtoff);
  }
}

u32 w2c_env_0x5Fgmtime_js(struct w2c_env* self, u64 secs, u32 p) {
  (void)self;
  time_t s = (time_t)(int64_t)secs;
  struct tm t;
#ifdef _WIN32
  if (gmtime_s(&t, &s)) return 1;
#else
  if (!gmtime_r(&s, &t)) return 1;
#endif
  put_tm(p, &t, 0, false);
  return 0;
}

// seconds east of UTC for a local time
static long tz_offset_at(time_t s, struct tm* local) {
  (void)s;
#ifdef _WIN32
  TIME_ZONE_INFORMATION tz;  // UTC = local time + Bias (minutes); the old msvcrt has no _get_timezone
  GetTimeZoneInformation(&tz);
  return -60L * (tz.Bias + (local->tm_isdst > 0 ? tz.DaylightBias : tz.StandardBias));
#else
  return local->tm_gmtoff;
#endif
}

u32 w2c_env_0x5Flocaltime_js(struct w2c_env* self, u64 secs, u32 p) {
  (void)self;
  time_t s = (time_t)(int64_t)secs;
  struct tm t;
#ifdef _WIN32
  if (localtime_s(&t, &s)) return 1;
#else
  if (!localtime_r(&s, &t)) return 1;
#endif
  put_tm(p, &t, (int)tz_offset_at(s, &t), true);
  return 0;
}

u64 w2c_env_0x5Fmktime_js(struct w2c_env* self, u32 p) {
  (void)self;
  struct tm t = {0};
  t.tm_sec = rdi32(p);
  t.tm_min = rdi32(p + 4);
  t.tm_hour = rdi32(p + 8);
  t.tm_mday = rdi32(p + 12);
  t.tm_mon = rdi32(p + 16);
  t.tm_year = rdi32(p + 20);
  t.tm_isdst = rdi32(p + 32);
  time_t s = mktime(&t);
  if (s == (time_t)-1) return (u64)(int64_t)-1;
  put_tm(p, &t, (int)tz_offset_at(s, &t), true);
  return (u64)(int64_t)s;
}

void w2c_env_0x5Ftzset_js(struct w2c_env* self, u32 timezone, u32 daylight, u32 std_name, u32 dst_name) {
  (void)self;
  time_t now = time(NULL);
  struct tm jan = {0}, jul = {0}, lt;
#ifdef _WIN32
  localtime_s(&lt, &now);
#else
  localtime_r(&now, &lt);
#endif
  jan.tm_year = jul.tm_year = lt.tm_year;
  jan.tm_mday = jul.tm_mday = 1;
  jul.tm_mon = 6;
  jan.tm_isdst = jul.tm_isdst = -1;
  time_t tj = mktime(&jan), tu = mktime(&jul);
  long oj = -tz_offset_at(tj, &jan) / 60, ou = -tz_offset_at(tu, &jul) / 60;  // getTimezoneOffset(): minutes west
  long mx = oj > ou ? oj : ou;
  wr32(timezone, (uint32_t)(mx * 60));
  wr32(daylight, oj != ou);
  char a[17], b[17];
  long m1 = oj, m2 = ou;
  snprintf(a, sizeof a, "UTC%c%02ld%02ld", m1 >= 0 ? '-' : '+', labs(m1) / 60, labs(m1) % 60);
  snprintf(b, sizeof b, "UTC%c%02ld%02ld", m2 >= 0 ? '-' : '+', labs(m2) / 60, labs(m2) % 60);
  if (ou < oj) {
    put_str(a, std_name, 17);
    put_str(b, dst_name, 17);
  } else {
    put_str(a, dst_name, 17);
    put_str(b, std_name, 17);
  }
}

// ---- WASI environment, randomness, files ----
static const char* const g_env[] = {"USER=web_user", "LOGNAME=web_user", "PATH=/", "PWD=/",
                                    "HOME=/home/web_user", "LANG=en_US.UTF-8", "_=./this.program"};
#define NENV (sizeof g_env / sizeof *g_env)
u32 w2c_wasi__snapshot__preview1_environ_sizes_get(struct w2c_wasi__snapshot__preview1* self, u32 count, u32 size) {
  (void)self;
  uint32_t total = 0;
  for (size_t i = 0; i < NENV; i++) total += (uint32_t)strlen(g_env[i]) + 1;
  wr32(count, NENV);
  wr32(size, total);
  return 0;
}
u32 w2c_wasi__snapshot__preview1_environ_get(struct w2c_wasi__snapshot__preview1* self, u32 ptrs, u32 buf) {
  (void)self;
  for (size_t i = 0; i < NENV; i++) {
    wr32(ptrs + 4 * (uint32_t)i, buf);
    size_t n = strlen(g_env[i]) + 1;
    memcpy(MEM + buf, g_env[i], n);
    buf += (uint32_t)n;
  }
  return 0;
}
u32 w2c_wasi__snapshot__preview1_fd_pread(struct w2c_wasi__snapshot__preview1* self, u32 fd, u32 iov, u32 n, u64 off, u32 nread) {
  (void)self; (void)fd; (void)iov; (void)n; (void)off; (void)nread;
  return 52;  // ENOSYS, as in the browser build
}
static void fill_random(uint8_t* p, size_t n) {
#ifdef _WIN32
  BCryptGenRandom(NULL, p, (ULONG)n, BCRYPT_USE_SYSTEM_PREFERRED_RNG);
#else
  while (n) {
    ssize_t r = getrandom(p, n > 256 ? 256 : n, 0);
    if (r <= 0) continue;
    p += r;
    n -= (size_t)r;
  }
#endif
}
u32 w2c_wasi__snapshot__preview1_random_get(struct w2c_wasi__snapshot__preview1* self, u32 buf, u32 n) {
  (void)self;
  fill_random(MEM + buf, n);
  return 0;
}
uint32_t host_random_u32(void) {
  uint32_t v;
  fill_random((uint8_t*)&v, 4);
  return v;
}

// ---- heap ----
u32 w2c_env_emscripten_get_heap_max(struct w2c_env* self) {
  (void)self;
  uint64_t max = g_memory.max_pages * 65536ull;
  return max > 4294901760ull ? 4294901760u : (u32)max;
}
u32 w2c_env_emscripten_resize_heap(struct w2c_env* self, u32 requested) {
  (void)self;
  uint64_t have = g_memory.size;
  if (requested <= have) return 1;
  uint64_t max = g_memory.max_pages * 65536ull;
  if (requested > max) {
    host_log("[heap] refused growth to %u MB (max %llu MB)", requested >> 20, (unsigned long long)(max >> 20));
    return 0;
  }
  // grow by 20% or to the request plus 96 MB, whichever is smaller, as the site's growable glue does
  uint64_t want = (uint64_t)(have * 1.2);
  if (want > (uint64_t)requested + 100663296ull) want = (uint64_t)requested + 100663296ull;
  if (want < requested) want = requested;
  if (want > max) want = max;
  uint64_t pages = (want + 65535) / 65536 - g_memory.pages;
  if (wasm_rt_grow_memory_shared(&g_memory, pages) == (uint64_t)-1) {
    host_log("[heap] growth by %llu pages failed", (unsigned long long)pages);
    return 0;
  }
  if (g_verbose) host_log("[heap] grown to %llu MB", (unsigned long long)(g_memory.size >> 20));
  return 1;
}

// ---- processors, pixel ratio, devices ----
static int cores(void) {
#ifdef _WIN32
  SYSTEM_INFO si;
  GetSystemInfo(&si);
  return (int)si.dwNumberOfProcessors;
#else
  long n = sysconf(_SC_NPROCESSORS_ONLN);
  return n > 0 ? (int)n : 1;
#endif
}
u32 w2c_env_emscripten_num_logical_cores(struct w2c_env* self) { (void)self; return (u32)cores(); }
u32 w2c_env_get_hardware_concurrency(struct w2c_env* self) { (void)self; return (u32)cores(); }

__attribute__((weak)) double host_pixel_ratio(void) { return 1.0; }
f64 w2c_env_emscripten_get_device_pixel_ratio(struct w2c_env* self) { (void)self; return host_pixel_ratio(); }
f64 w2c_env_get_effective_device_pixel_ratio(struct w2c_env* self) { (void)self; return host_pixel_ratio(); }

u32 w2c_env_has_keyboard(struct w2c_env* self) { (void)self; return 1; }
u32 w2c_env_has_mouse(struct w2c_env* self) { (void)self; return 1; }
void w2c_env_install_pointer_source_tracking(struct w2c_env* self) { (void)self; }
u32 w2c_env_is_mobile_browser(struct w2c_env* self) { (void)self; return 0; }
u32 w2c_env_is_mouse_sourced_event(struct w2c_env* self) { (void)self; return 1; }
u32 w2c_env_is_touch_mobile(struct w2c_env* self) { (void)self; return 0; }
u32 w2c_env_is_touch_screen_device(struct w2c_env* self) { (void)self; return 0; }
u32 w2c_env_js_web_client_page_visible(struct w2c_env* self) { (void)self; return 1; }
u32 w2c_env_js_web_client_wasm_cache_state(struct w2c_env* self) { (void)self; return 0; }
u32 w2c_env_getWebGpuTimestampInterval(struct w2c_env* self) { (void)self; return 4; }

// keyboard layout map (navigator.keyboard): not offered; the engine falls back to US names
void w2c_env_js_request_keyboard_layout(struct w2c_env* self) { (void)self; }
u32 w2c_env_js_keyboard_layout_status(struct w2c_env* self) { (void)self; return (u32)-1; }
void w2c_env_js_copy_keyboard_layout_key(struct w2c_env* self, u32 key, u32 out, u32 cap) {
  (void)self; (void)key;
  put_str("", out, cap);
}

// ---- crash reports ----
void w2c_env_report_crash(struct w2c_env* self, u32 a, u32 b, u32 c, u32 d, u32 e) {
  (void)self;
  host_log("[crash] %s: %s\n%s\n%s\n%s", cstr(a), cstr(b), cstr(c), cstr(d), cstr(e));
}
void w2c_env_set_crash_attribute(struct w2c_env* self, u32 k, u32 v) {
  (void)self;
  if (g_verbose) host_log("[crash attribute] %s = %s", cstr(k), cstr(v));
}

// ---- links and sharing ----
__attribute__((weak)) void host_open_url(const char* url);
__attribute__((weak)) void host_set_clipboard(const char* text) { host_log("[clipboard] %s", text); }
u32 w2c_env_js_linking_open_url(struct w2c_env* self, u32 url, u32 id) {
  (void)self;
  (void)id;
  const char* u = cstr(url);
  if (strncmp(u, "https://", 8) && strncmp(u, "http://", 7)) return 0;
  host_open_url(u);
  return 1;
}
void w2c_env_js_external_content_sharing_deliver(struct w2c_env* self, u32 text, u32 can_share) {
  (void)self;
  (void)can_share;
  host_set_clipboard(cstr(text));
}
