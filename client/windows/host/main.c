// The native player's start: memory, the main thread's engine instance, then what the browser's
// WebClient.js and the site's WasmPlayer.js do (global constructors, the file index, settings and flags,
// main), then the main thread's event loop.
//
//   reggie-player [--base https://reggies-client.com] [--content client/engine/webclient] [--data DIR] [--place ID]
//                 [--pages N] [--max-fps N (240)] [--size WxH] [--fps] [--renderer webgpu|gl] [--flag Name=Value]... [-v]
#include "host.h"
#include "net.h"
#include <curl/curl.h>
#include <sys/stat.h>
#ifdef _WIN32
#include <windows.h>
#include <timeapi.h>
// Laptops with two GPUs: NVIDIA and AMD drivers run a program on the fast GPU only when it exports these
// (browsers ask for it themselves; without them a game exe lands on the integrated GPU).
__declspec(dllexport) DWORD NvOptimusEnablement = 1;
__declspec(dllexport) int AmdPowerXpressRequestHighPerformance = 1;
#else
#include <unistd.h>
#endif

wasm_rt_shared_memory_t g_memory;

#ifdef _WIN32
// wasm2c's guard pages: a load or store past the engine memory faults inside its 8 GB reservation (4 GB of
// address space plus the guard). Only those faults become wasm traps; any other access violation goes on to
// the next handler (a GPU driver may handle its own).
static LONG CALLBACK wasm_fault_handler(PEXCEPTION_POINTERS info) {
  EXCEPTION_RECORD* r = info->ExceptionRecord;
  if (r->ExceptionCode != EXCEPTION_ACCESS_VIOLATION || r->NumberParameters < 2 || !g_memory.data)
    return EXCEPTION_CONTINUE_SEARCH;
  uintptr_t a = (uintptr_t)r->ExceptionInformation[1], base = (uintptr_t)g_memory.data;
  if (a < base || a - base >= (8ull << 30)) return EXCEPTION_CONTINUE_SEARCH;
  wasm_rt_trap(WASM_RT_TRAP_OOB);
  return EXCEPTION_CONTINUE_SEARCH;
}

// A crash nobody handled (the engine, a library or the GPU driver): what and where, straight into the log. The first
// line needs little stack and no locks, so it is there even when the rest can't be written.
static void crash_write(const char* s, int n) {
  DWORD wrote;
  WriteFile(GetStdHandle(STD_ERROR_HANDLE), s, (DWORD)n, &wrote, NULL);
}

static int crash_place(char* out, size_t size, uintptr_t pc) {
  HMODULE mod = NULL;
  char path[MAX_PATH];
  if (!GetModuleHandleExA(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, (LPCSTR)pc, &mod) ||
      !GetModuleFileNameA(mod, path, sizeof path))
    return snprintf(out, size, " ?");
  const char* name = strrchr(path, '\\');
  return snprintf(out, size, " %.40s+%llx", name ? name + 1 : path, (unsigned long long)(pc - (uintptr_t)mod));
}

static LONG WINAPI crash_filter(PEXCEPTION_POINTERS info) {
  static LONG once;
  if (InterlockedExchange(&once, 1)) return EXCEPTION_CONTINUE_SEARCH;
  EXCEPTION_RECORD* r = info->ExceptionRecord;
  static char line[4096];
  int n = snprintf(line, sizeof line, "\n[crash] exception 0x%08lx on thread %lu at", (unsigned long)r->ExceptionCode,
                   (unsigned long)GetCurrentThreadId());
  n += crash_place(line + n, sizeof line - (size_t)n, (uintptr_t)r->ExceptionAddress);
  if (r->ExceptionCode == EXCEPTION_ACCESS_VIOLATION && r->NumberParameters >= 2)
    n += snprintf(line + n, sizeof line - (size_t)n, " (%s %llx)", r->ExceptionInformation[0] == 1 ? "writing" : "reading",
                  (unsigned long long)r->ExceptionInformation[1]);
  line[n++] = '\n';
  crash_write(line, n);
  if (r->ExceptionCode == EXCEPTION_STACK_OVERFLOW) return EXCEPTION_CONTINUE_SEARCH;
  void* frames[48];
  USHORT count = CaptureStackBackTrace(0, 48, frames, NULL);
  n = snprintf(line, sizeof line, "[crash] stack:");
  for (USHORT i = 0; i < count && n < (int)sizeof line - 80; i++)
    n += crash_place(line + n, sizeof line - (size_t)n, (uintptr_t)frames[i]);
  line[n++] = '\n';
  crash_write(line, n);
  return EXCEPTION_CONTINUE_SEARCH;
}
#endif
wasm_rt_shared_memory_t* w2c_env_memory(struct w2c_env* e) { (void)e; return &g_memory; }
HostConfig g_cfg;
HostThread* host_new_main_thread(void);
void opfs_init(const char* data_dir);
void host_info_set(const char* key, const char* value);
bool window_open(const char* title, int w, int h);
void window_start_pump(HostThread* t);

static uint64_t host_total_memory_mb(void) {
#ifdef _WIN32
  MEMORYSTATUSEX ms = {.dwLength = sizeof ms};
  return GlobalMemoryStatusEx(&ms) ? ms.ullTotalPhys >> 20 : 8192;
#else
  long pages = sysconf(_SC_PHYS_PAGES), size = sysconf(_SC_PAGE_SIZE);
  return pages > 0 && size > 0 ? ((uint64_t)pages * (uint64_t)size) >> 20 : 8192;
#endif
}

static const char* g_site_host = "www.localclient.test";  // the engine's Roblox base (boot.js __wasmDevSettings.baseUrl)
static uint32_t g_pages = 32768;                           // FIntWasmMemoryPages default: 2 GB
static char* g_extra_flags[64];
static int g_max_fps = 240;  // --max-fps
static const char* g_renderer = "webgpu";  // --renderer webgpu|gl: WebGPU when wgpu-native and the GPU allow it
static int g_nextra;

static char* read_file(const char* path, size_t* len) {
  FILE* f = fopen(path, "rb");
  if (!f) return NULL;
  fseek(f, 0, SEEK_END);
  long n = ftell(f);
  fseek(f, 0, SEEK_SET);
  char* s = malloc((size_t)n + 1);
  size_t got = fread(s, 1, (size_t)n, f);
  fclose(f);
  s[got] = 0;
  if (len) *len = got;
  return s;
}

// ---- the trusted-domain patch (server/gameserver/engine-patch.mjs), applied to memory after the data segments ----
static void patch_trusted_domain(void) {
  static const char from[] = "\0www.robloxapp.vnggames.com\0";
  const size_t flen = sizeof from - 1;
  uint8_t* hit = NULL;
  size_t limit = g_memory.size < (256u << 20) ? g_memory.size : (256u << 20);
  for (uint8_t* p = MEM; (p = memchr(p, 'w', limit - (size_t)(p - MEM)));) {
    if (p > MEM && (size_t)(p - 1 - MEM) + flen <= limit && !memcmp(p - 1, from, flen)) {
      if (hit) {
        host_log("trusted-domain entry found twice; not patched");
        return;
      }
      hit = p - 1;
    }
    p++;
    if ((size_t)(p - MEM) >= limit) break;
  }
  if (!hit) {
    host_log("trusted-domain entry not found; *.localclient.test is not trusted");
    return;
  }
  uint8_t* entry = hit + 1 + 4;  // after "www."
  memset(entry, 0, flen - 2 - 4);
  memcpy(entry, "localclient.test", 16);
}

// ---- flags: the site's settings snapshot plus the player's overrides ----
typedef struct { char* key; char* raw; } Pair;  // raw: the JSON value as written

static const char* skip_ws(const char* p) {
  while (*p == ' ' || *p == '\n' || *p == '\r' || *p == '\t') p++;
  return p;
}
static const char* skip_value(const char* p) {
  p = skip_ws(p);
  if (*p == '"') {
    for (p++; *p && *p != '"'; p++)
      if (*p == '\\' && p[1]) p++;
    return *p ? p + 1 : p;
  }
  if (*p == '{' || *p == '[') {
    int depth = 0;
    for (; *p; p++) {
      if (*p == '"') {
        p = skip_value(p) - 1;
        continue;
      }
      if (*p == '{' || *p == '[') depth++;
      else if ((*p == '}' || *p == ']') && --depth == 0) return p + 1;
    }
    return p;
  }
  while (*p && *p != ',' && *p != '}' && *p != ']') p++;
  return p;
}
static char* dup_n(const char* s, size_t n) {
  char* d = malloc(n + 1);
  memcpy(d, s, n);
  d[n] = 0;
  return d;
}

// Rebuilds {"applicationSettings":{...},...} with overrides (key -> string value) applied.
static char* apply_flags(const char* json, const char* const* keys, const char* const* values, int n) {
  const char* at = strstr(json, "\"applicationSettings\"");
  if (!at) at = "";
  const char* obj = *at ? strchr(at, '{') : NULL;
  Pair* pairs = NULL;
  int np = 0, cap = 0;
  const char* end = NULL;
  if (obj) {
    const char* p = skip_ws(obj + 1);
    while (*p == '"') {
      const char* ke = skip_value(p);
      char* key = dup_n(p + 1, (size_t)(ke - p - 2));
      p = skip_ws(ke);
      if (*p != ':') break;
      const char* vs = skip_ws(p + 1);
      const char* ve = skip_value(vs);
      if (np == cap) pairs = realloc(pairs, (cap = cap ? cap * 2 : 4096) * sizeof *pairs);
      pairs[np++] = (Pair){key, dup_n(vs, (size_t)(ve - vs))};
      p = skip_ws(ve);
      if (*p == ',') p = skip_ws(p + 1);
    }
    end = skip_value(obj);
  }
  for (int i = 0; i < n; i++) {
    char* raw = malloc(strlen(values[i]) * 2 + 3);
    char* o = raw;
    *o++ = '"';
    for (const char* s = values[i]; *s; s++) {
      if (*s == '"' || *s == '\\') *o++ = '\\';
      *o++ = *s;
    }
    *o++ = '"';
    *o = 0;
    int j = 0;
    for (; j < np; j++)
      if (!strcmp(pairs[j].key, keys[i])) break;
    if (j < np) {
      free(pairs[j].raw);
      pairs[j].raw = raw;
    } else {
      if (np == cap) pairs = realloc(pairs, (cap = cap ? cap * 2 : 64) * sizeof *pairs);
      pairs[np++] = (Pair){strdup(keys[i]), raw};
    }
  }
  size_t total = strlen(json) + 64;
  for (int i = 0; i < np; i++) total += strlen(pairs[i].key) + strlen(pairs[i].raw) + 4;
  char* out = malloc(total);
  size_t o = 0;
  if (obj) {
    o += (size_t)snprintf(out, total, "%.*s{", (int)(obj - json), json);
  } else {
    o += (size_t)snprintf(out, total, "{\"applicationSettings\":{");
  }
  for (int i = 0; i < np; i++) {
    o += (size_t)snprintf(out + o, total - o, "%s\"%s\":%s", i ? "," : "", pairs[i].key, pairs[i].raw);
    free(pairs[i].key);
    free(pairs[i].raw);
  }
  free(pairs);
  if (obj) o += (size_t)snprintf(out + o, total - o, "}%s", end);
  else o += (size_t)snprintf(out + o, total - o, "}}");
  return out;
}

typedef struct { char* s; size_t n; } Buf;
static size_t buf_write(char* p, size_t sz, size_t n, void* ud) {
  Buf* b = ud;
  b->s = realloc(b->s, b->n + sz * n + 1);
  memcpy(b->s + b->n, p, sz * n);
  b->n += sz * n;
  b->s[b->n] = 0;
  return sz * n;
}
static char* http_get(const char* url) {
  CURL* e = net_easy();
  Buf b = {0};
  char* u = net_rewrite_url(url);
  curl_easy_setopt(e, CURLOPT_URL, u);
  curl_easy_setopt(e, CURLOPT_WRITEFUNCTION, buf_write);
  curl_easy_setopt(e, CURLOPT_WRITEDATA, &b);
  curl_easy_setopt(e, CURLOPT_FOLLOWLOCATION, 1L);
  curl_easy_setopt(e, CURLOPT_ACCEPT_ENCODING, "");
  curl_easy_setopt(e, CURLOPT_USERAGENT, net_user_agent());
  curl_easy_setopt(e, CURLOPT_TIMEOUT, 30L);
  long status = 0;
  CURLcode rc = curl_easy_perform(e);
  curl_easy_getinfo(e, CURLINFO_RESPONSE_CODE, &status);
  curl_easy_cleanup(e);
  if (rc != CURLE_OK || status != 200) {
    host_log("GET %s: %s (HTTP %ld)", u, rc != CURLE_OK ? curl_easy_strerror(rc) : "failed", status);
    free(u);
    free(b.s);
    return NULL;
  }
  free(u);
  return b.s;
}

static char* load_flags(void) {
  char* json = http_get("https://clientsettingscdn.roblox.com/v2/settings/application/WebClientApp");
  if (!json) json = strdup("{\"applicationSettings\":{}}");
  char base[256], pages[32];
  snprintf(base, sizeof base, "https://%s", g_site_host);
  snprintf(pages, sizeof pages, "%u", g_pages);
  // The engine caps itself at 60 frames a second (its task scheduler's target); a native window can go higher (--max-fps).
  char fps[16];
  snprintf(fps, sizeof fps, "%d", g_max_fps);
  const char* keys[80] = {"BaseUrl", "FFlagWasmPreferWebGPU", "FFlagWasmPrefetchAllAssets", "FFlagHideCursorForNonMouseUsers",
                          "FIntWasmMemoryPages", "DFIntTaskSchedulerTargetFps", "FIntTaskSchedulerTargetFps",
                          // the engine's frame pacing decisions (user cap, display cap) in player.log
                          "FLogApplicationFrameRate", "DFLogPerformanceControlDisplayRefreshRate"};
  // The engine renders with WebGPU when it prefers it and the page has a device for it (webgpu.c), else WebGL.
  const char* renderer = getenv("REGGIE_RENDERER") ? getenv("REGGIE_RENDERER") : g_renderer;
  bool webgpu = !g_cfg.headless && strcmp(renderer, "gl") != 0 && webgpu_init();
  host_log("[start] renderer: %s", webgpu ? "WebGPU" : "GL");
  const char* values[80] = {base, webgpu ? "True" : "False", "False", "False", pages, fps, fps, "6", "6"};
  int n = 9;
  for (int i = 0; i < g_nextra && n < 80; i++) {
    char* eq = strchr(g_extra_flags[i], '=');
    if (!eq) continue;
    *eq = 0;
    keys[n] = g_extra_flags[i];
    values[n++] = eq + 1;
  }
  char* out = apply_flags(json, keys, values, n);
  free(json);
  return out;
}

// ---- start-up on the main thread ----
static uint32_t stack_cstr(w2c_rbxclient* in, const char* s) {
  size_t n = strlen(s) + 1;
  uint32_t p = w2c_rbxclient_0x5Femscripten_stack_alloc(in, (uint32_t)n);
  memcpy(MEM + p, s, n);
  return p;
}

static void add_file(HostThread* t, const char* path, const char* data) {
  w2c_rbxclient* in = &t->inst;
  uint32_t sp = w2c_rbxclient_emscripten_stack_get_current(in);
  uint32_t p = stack_cstr(in, path);
  size_t n = strlen(data);
  uint32_t d = w2c_rbxclient_0x5Femscripten_stack_alloc(in, (uint32_t)n + 1);
  memcpy(MEM + d, data, n);
  w2c_rbxclient_rbx_fs_add_file(in, p, d, (uint32_t)n);
  w2c_rbxclient_0x5Femscripten_stack_restore(in, sp);
}

static void startup(HostThread* t, void* arg) {
  (void)arg;
  w2c_rbxclient* in = &t->inst;
  double t0 = now_ms();
  w2c_rbxclient_0x5F_wasm_call_ctors(in);
  host_log("[start] global constructors: %.0f ms", now_ms() - t0);

  // onRuntimeInitialized (WasmPlayer.js)
  char engine_base[1024];
  snprintf(engine_base, sizeof engine_base, "%s/webclient", g_cfg.base_url);
  net_set_engine_base(engine_base);
  {
    uint32_t sp = w2c_rbxclient_emscripten_stack_get_current(in);
    w2c_rbxclient_rbx_fs_set_base_url(in, stack_cstr(in, engine_base));
    w2c_rbxclient_0x5Femscripten_stack_restore(in, sp);
  }
  char path[2048];
  snprintf(path, sizeof path, "%s/WebClient.fsindex.txt", g_cfg.content_dir);
  size_t ilen = 0;
  char* index = read_file(path, &ilen);
  if (!index) host_fatal("can't read %s", path);
  uint32_t ip = wasm_malloc(t, (uint32_t)ilen);
  memcpy(MEM + ip, index, ilen);
  int32_t count = (int32_t)w2c_rbxclient_rbx_fs_load_index(in, ip, (uint32_t)ilen);
  wasm_free(t, ip);
  free(index);
  if (count < 0) host_fatal("WebClient.fsindex.txt is malformed");
  host_log("[start] indexed %d assets", count);

  const char* storage = "{\"WebLogin\":\"2\",\"RobloxLocaleId\":\"en_us\",\"GameLocaleId\":\"en_us\"}";
  add_file(t, "/appData/LocalStorage/appStorage.json", storage);
  add_file(t, "/appData/LocalStorage/sitetest1.robloxlabs.com_appStorage.json", storage);
  add_file(t, "/appData/LocalStorage/sitetest2.robloxlabs.com_appStorage.json", storage);
  add_file(t, "/appData/LocalStorage/sitetest3.robloxlabs.com_appStorage.json", storage);

  char roblox_base[256];
  snprintf(roblox_base, sizeof roblox_base, "https://%s/", g_site_host);
  embind_callv(t, "set_roblox_base_url", 1, (EmArg[]){EM_S(roblox_base)}, NULL);
  embind_callv(t, "set_pretend_platform", 1, (EmArg[]){EM_S("desktop")}, NULL);
  char* flags = load_flags();
  embind_callv(t, "set_preloaded_flags", 1, (EmArg[]){EM_S(flags)}, NULL);
  free(flags);
  snprintf(path, sizeof path, "%s/ixp.json", g_cfg.data_dir);
  char* ixp = read_file(path, NULL);
  if (ixp) {
    embind_callv(t, "set_cached_ixp_settings", 1, (EmArg[]){EM_S(ixp)}, NULL);
    free(ixp);
  }
  embind_callv(t, "set_account_locales", 2, (EmArg[]){EM_S("en_us"), EM_S("en_us")}, NULL);
  if (g_cfg.place_id) embind_callv(t, "set_place_id", 1, (EmArg[]){EM_D((double)g_cfg.place_id)}, NULL);
  embind_callv(t, "set_browser_tracker_id", 1, (EmArg[]){EM_S("")}, NULL);

  // callMain(["./this.program"])
  uint32_t sp = w2c_rbxclient_emscripten_stack_get_current(in);
  uint32_t argv = w2c_rbxclient_0x5Femscripten_stack_alloc(in, 8);
  wr32(argv, stack_cstr(in, "./this.program"));
  wr32(argv + 4, 0);
  host_log("[start] main");
  uint32_t rc = w2c_rbxclient_0x5F_main_argc_argv(in, 1, argv);
  w2c_rbxclient_0x5Femscripten_stack_restore(in, sp);
  host_log("[start] main returned %u (keepalive %d)", rc, t->keepalive);
  if (t->keepalive <= 0) {
    fflush(stdout);
    _Exit((int)rc);
  }
}

// The engine is done with the game: Leave in its menu, or the exit after a failed join or teleport (the browser
// goes back to the site's pages then). The player is one game: it ends, and the Windows app shows the site again.
void host_game_exit(const char* reason, int code) {
  host_log("game exit: %s (%d)", reason, code);
  host_pgo_save();
  fflush(stdout);
  fflush(stderr);
  _Exit(0);
}

void host_save_ixp(const char* json, size_t n) {
  char path[2048];
  snprintf(path, sizeof path, "%s/ixp.json", g_cfg.data_dir);
  FILE* f = fopen(path, "wb");
  if (!f) return;
  fwrite(json, 1, strnlen(json, n), f);
  fclose(f);
}

static void usage(void) {
  fputs("reggie-player [--base URL] [--content DIR] [--data DIR] [--place ID] [--pages N] [--max-fps N] [--size WxH] [--fps]\n"
        "              [--renderer webgpu|gl]\n"
        "              [--window | --headless] [--flag Name=Value]... [-v]\n", stderr);
  exit(2);
}

int main(int argc, char** argv) {
  g_cfg.base_url = "https://reggies-client.com";
  g_cfg.content_dir = "client/engine/webclient";
  static char data_dir[1024];
  const char* home = getenv("HOME");
#ifdef _WIN32
  if (getenv("LOCALAPPDATA")) home = getenv("LOCALAPPDATA");
#endif
  snprintf(data_dir, sizeof data_dir, "%s/.reggies-client", home ? home : ".");
  g_cfg.data_dir = data_dir;
  g_cfg.headless = 1;
#ifdef _WIN32
  // The Windows package: reggie-player.exe with the engine's content in webclient\ beside it, opened with a
  // double-click, so it opens a window unless told otherwise.
  static char content_dir[MAX_PATH + 16];
  char exe[MAX_PATH];
  DWORD n = GetModuleFileNameA(NULL, exe, sizeof exe);
  if (n > 0 && n < sizeof exe) {
    char* slash = strrchr(exe, '\\');
    if (slash) *slash = 0;
    snprintf(content_dir, sizeof content_dir, "%s/webclient", exe);
    g_cfg.content_dir = content_dir;
  }
  g_cfg.headless = 0;
#endif
  g_cfg.width = 1280;
  g_cfg.height = 720;
  for (int i = 1; i < argc; i++) {
    const char* a = argv[i];
    if (!strcmp(a, "-v")) g_verbose = 1;
    else if (!strcmp(a, "--base") && i + 1 < argc) g_cfg.base_url = argv[++i];
    else if (!strcmp(a, "--content") && i + 1 < argc) g_cfg.content_dir = argv[++i];
    else if (!strcmp(a, "--data") && i + 1 < argc) g_cfg.data_dir = argv[++i];
    else if (!strcmp(a, "--place") && i + 1 < argc) g_cfg.place_id = strtoull(argv[++i], NULL, 10);
    else if (!strcmp(a, "--fps")) { extern bool g_show_fps; g_show_fps = true; }
    else if (!strcmp(a, "--max-fps") && i + 1 < argc) {
      g_max_fps = atoi(argv[++i]);
      if (g_max_fps < 30) g_max_fps = 60;
    }
    else if (!strcmp(a, "--size") && i + 1 < argc) sscanf(argv[++i], "%dx%d", &g_cfg.width, &g_cfg.height);
    else if (!strcmp(a, "--pages") && i + 1 < argc) g_pages = (uint32_t)strtoul(argv[++i], NULL, 10);
    else if (!strcmp(a, "--flag") && i + 1 < argc && g_nextra < 64) g_extra_flags[g_nextra++] = argv[++i];
    else if (!strcmp(a, "--renderer") && i + 1 < argc) g_renderer = argv[++i];
    else if (!strcmp(a, "--window")) g_cfg.headless = 0;
    else if (!strcmp(a, "--headless")) g_cfg.headless = 1;
    else usage();
  }
  if (g_pages < wasm2c_rbxclient_min_env_memory) g_pages = (uint32_t)wasm2c_rbxclient_min_env_memory;
  if (g_pages > wasm2c_rbxclient_max_env_memory) g_pages = (uint32_t)wasm2c_rbxclient_max_env_memory;

  opfs_init(g_cfg.data_dir);
  net_init(g_cfg.base_url, g_cfg.data_dir);
  char cores[16];
  snprintf(cores, sizeof cores, "%u", w2c_env_get_hardware_concurrency(NULL));
  host_info_set("cpuLogicalCount", cores);
#ifdef _WIN32
  host_info_set("hostOS", "1");
  host_info_set("osName", "Windows");
#else
  host_info_set("hostOS", "5");
  host_info_set("osName", "Linux");
#endif
  host_info_set("browserName", "Chrome");
  host_info_set("browserVersion", "140.0.0.0");
  // navigator.deviceMemory: a power of two in GB, at most 8
  char mem[16];
  uint64_t gb = host_total_memory_mb() / 1024, dm = 1;
  while (dm * 2 <= gb && dm < 8) dm *= 2;
  snprintf(mem, sizeof mem, "%llu", (unsigned long long)(dm * 1024));
  host_info_set("memoryMB", mem);
  char w[16], h[16];
  snprintf(w, sizeof w, "%d", g_cfg.width);
  snprintf(h, sizeof h, "%d", g_cfg.height);
  host_info_set("screenWidthDip", w);
  host_info_set("screenHeightDip", h);
  host_info_set("screenWidthPx", w);
  host_info_set("screenHeightPx", h);

#ifdef _WIN32
  // Windows 11 may ignore timeBeginPeriod for power saving (on battery, power saver, a background-looking process) and
  // put the process on "EcoQoS" (efficiency cores, low clocks). A player's log showed it: exactly 64.0 frames a second
  // (the 15.6 ms tick) with the main thread ~70% idle, dropping to 32 when a frame missed a tick. Opting out of both
  // kinds of throttling (documented: SetProcessInformation, ProcessPowerThrottling) keeps full speed. It did not fix the
  // 64 on that PC: the waits themselves no longer depend on the tick (host_cond_wait_ms, loop.c).
  {
    struct { ULONG Version, ControlMask, StateMask; } throttling = {1, 0x1 | 0x4, 0};  // EXECUTION_SPEED | IGNORE_TIMER_RESOLUTION, both off
    typedef BOOL(WINAPI * SetInfo)(HANDLE, int, LPVOID, DWORD);
    SetInfo set = (SetInfo)(void*)GetProcAddress(GetModuleHandleA("kernel32.dll"), "SetProcessInformation");
    BOOL ok = set && set(GetCurrentProcess(), 4 /* ProcessPowerThrottling */, &throttling, sizeof throttling);
    host_log("[start] power throttling opt-out: %s", ok ? "on" : "not available");
  }
  timeBeginPeriod(1);  // for the libraries' own waits, where Windows honours it
  host_wait_check();
#endif
  wasm_rt_init();
  // The engine starts with 8192 pages (512 MB) as the site's growable build does, and grows up to the cap.
  uint64_t start = 8192 < g_pages ? 8192 : g_pages;
  wasm_rt_allocate_memory_shared(&g_memory, start, g_pages, false, 65536);
#ifdef _WIN32
  AddVectoredExceptionHandler(1, wasm_fault_handler);
  SetUnhandledExceptionFilter(crash_filter);
#endif
  HostThread* t = host_new_main_thread();
  wasm2c_rbxclient_instantiate(&t->inst, &t->env, &t->wasi);
  patch_trusted_domain();
  {
    const char* exe = argv[0];
    for (const char* q = argv[0]; *q; q++)
      if (*q == '/' || *q == '\\') exe = q + 1;
    host_log("[start] %s", exe);  // reggie-player-avx2.exe: the engine compiled for AVX2 processors
  }
  host_pgo_start(g_cfg.data_dir);
  host_log("[start] engine instance ready: %llu MB of %u MB", (unsigned long long)(g_memory.size >> 20), g_pages / 16);
  if (!g_cfg.headless) {
    if (!window_open("Reggie's Client", g_cfg.width, g_cfg.height)) host_fatal("could not open a window");
    window_start_pump(t);
  }
  async_call(t, startup, NULL);
  loop_run(t);
  return 0;
}
