// HTTP for the engine: emscripten_fetch (XMLHttpRequest in the browser) and js_fetch_file (fetch() of the
// engine's content files), on one libcurl network thread. Engine URLs are rewritten as the site's
// local-urls.js does in the browser, so the native player talks to the same server paths.
#include "host.h"
#include "net.h"
#include <ctype.h>
#include <pthread.h>
#include <curl/curl.h>

enum { FETCH_LOAD_TO_MEMORY = 1, FETCH_STREAM_DATA = 2, FETCH_SYNCHRONOUS = 64 };
enum { KIND_FETCH, KIND_FILE };

typedef struct Req {
  struct Req* next;
  int kind;
  HostThread* t;
  CURL* easy;
  struct curl_slist* headers;
  char* url;
  uint8_t* body;
  size_t body_len;
  // response
  uint8_t* data;
  size_t len, cap;
  char* hdr;
  size_t hlen, hcap;
  long status;
  char status_text[64];
  char* final_url;
  bool headers_done, failed, timed_out;
  _Atomic bool aborted;
  // emscripten_fetch
  uint32_t fetch, id;
  uint32_t flags, on_success, on_error, on_progress, on_state;
  // js_fetch_file
  Fiber* fiber;
  uint32_t dst, size;
} Req;

static pthread_mutex_t g_lock = PTHREAD_MUTEX_INITIALIZER;
static Req* g_pending;
static CURLM* g_multi;
static CURLSH* g_share;
static pthread_t g_thread;
static bool g_started;
static char g_origin[256];       // https://reggies-client.com
static char g_cookie_file[1024];

// fetch ids (ae.xhrs): handle -> request
#define MAX_IDS 4096
static Req* g_ids[MAX_IDS];
static uint32_t id_alloc(Req* r) {
  pthread_mutex_lock(&g_lock);
  for (uint32_t i = 1; i < MAX_IDS; i++)
    if (!g_ids[i]) {
      g_ids[i] = r;
      pthread_mutex_unlock(&g_lock);
      return i;
    }
  pthread_mutex_unlock(&g_lock);
  host_fatal("too many fetches in flight");
}
static Req* id_get(uint32_t id) {
  pthread_mutex_lock(&g_lock);
  Req* r = id < MAX_IDS ? g_ids[id] : NULL;
  pthread_mutex_unlock(&g_lock);
  return r;
}
static void id_free(uint32_t id) {
  pthread_mutex_lock(&g_lock);
  if (id < MAX_IDS) g_ids[id] = NULL;
  pthread_mutex_unlock(&g_lock);
}

// ---- URL rewriting (client/web/local-urls.js) ----
static bool starts(const char* s, const char* p) { return !strncasecmp(s, p, strlen(p)); }

char* net_rewrite_url(const char* in) {
  char buf[8192];
  const char* settings = "https://clientsettingscdn.roblox.com/v2/settings/application/";
  if (starts(in, settings)) {
    const char* rest = in + strlen(settings);
    const char* plats[] = {"WebClientApp", "WindowsWebClientApp", "MacWebClientApp", "iOSWebClientApp", "AndroidWebClientApp"};
    for (size_t i = 0; i < 5; i++)
      if (starts(rest, plats[i]) && (rest[strlen(plats[i])] == 0 || rest[strlen(plats[i])] == '/')) {
        snprintf(buf, sizeof buf, "%s/api/settings/WebClientApp", g_origin);
        return strdup(buf);
      }
  }
  // https://*.localclient.test/path -> this site's origin + path
  const char* p = in;
  if (starts(p, "https://")) p += 8;
  else if (starts(p, "http://")) p += 7;
  else p = NULL;
  if (p) {
    const char* host_end = p + strcspn(p, ":/?#");
    size_t hl = (size_t)(host_end - p);
    const char* suf = "localclient.test";
    size_t sl = strlen(suf);
    if (hl >= sl && !strncasecmp(host_end - sl, suf, sl) && (hl == sl || host_end[-(long)sl - 1] == '.')) {
      const char* path = host_end;
      if (*path == ':') path += strcspn(path, "/?#");
      snprintf(buf, sizeof buf, "%s%s", g_origin, path);
      goto at;
    }
  }
  if (starts(in, "https://tr.rbxcdn.com/")) {
    snprintf(buf, sizeof buf, "%s/tr/%s", g_origin, in + strlen("https://tr.rbxcdn.com/"));
    return strdup(buf);
  }
  if (starts(in, "https://localhost") || starts(in, "https://127.0.0.1")) {
    snprintf(buf, sizeof buf, "http://%s", in + 8);
    goto at;
  }
  snprintf(buf, sizeof buf, "%s", in);
at:
  // "@" in this site's paths: ask for "%40" at once (Cloudflare redirects otherwise)
  if (starts(buf, g_origin) && strchr(buf + strlen(g_origin), '@')) {
    char out[8192];
    size_t o = 0;
    const char* q = buf;
    size_t path_end = strcspn(buf + strlen(g_origin), "?#") + strlen(g_origin);
    for (size_t i = 0; q[i] && o < sizeof out - 4; i++) {
      if (q[i] == '@' && i >= strlen(g_origin) && i < path_end) out[o++] = '%', out[o++] = '4', out[o++] = '0';
      else out[o++] = q[i];
    }
    out[o] = 0;
    return strdup(out);
  }
  return strdup(buf);
}

// Telemetry the client sends (events, counters, traces) is answered here, as the browser page does.
static int telemetry_status(const char* url) {
  if (!starts(url, g_origin)) return 0;
  const char* path = url + strlen(g_origin);
  while (path[0] == '/' && path[1] == '/') path++;
  size_t n = strcspn(path, "?#");
  char p[512];
  if (n >= sizeof p) return 0;
  memcpy(p, path, n);
  p[n] = 0;
  if (!strcmp(p, "/pe")) return 202;
  if (!strcmp(p, "/client/pbe") || !strcmp(p, "/timespent/pbe") || !strcmp(p, "/v1/traces")) return 200;
  if (starts(p, "/experience-signals-ingest/")) return 200;
  if (!strncmp(p, "/v1.", 4)) {
    const char* q = p + 4;
    while (isdigit((unsigned char)*q)) q++;
    if (starts(q, "/Counters/") || starts(q, "/SequenceStatistics/")) return 200;
  }
  return 0;
}

// ---- the network thread ----
static size_t on_data(char* ptr, size_t size, size_t n, void* ud) {
  Req* r = ud;
  size_t len = size * n;
  if (atomic_load(&r->aborted)) return 0;
  if (r->len + len > r->cap) {
    size_t cap = r->cap ? r->cap * 2 : 65536;
    while (cap < r->len + len) cap *= 2;
    r->data = realloc(r->data, cap);
    r->cap = cap;
  }
  memcpy(r->data + r->len, ptr, len);
  r->len += len;
  return len;
}

static void hdr_append(Req* r, const char* s, size_t n) {
  if (r->hlen + n + 1 > r->hcap) {
    r->hcap = (r->hlen + n + 1) * 2;
    r->hdr = realloc(r->hdr, r->hcap);
  }
  memcpy(r->hdr + r->hlen, s, n);
  r->hlen += n;
  r->hdr[r->hlen] = 0;
}

static size_t on_header(char* ptr, size_t size, size_t n, void* ud) {
  Req* r = ud;
  size_t len = size * n;
  if (len >= 5 && !strncmp(ptr, "HTTP/", 5)) {  // a new response (after a redirect): start over
    r->hlen = 0;
    if (r->hdr) r->hdr[0] = 0;
    const char* sp = memchr(ptr, ' ', len);
    if (sp) {
      r->status = strtol(sp + 1, NULL, 10);
      const char* sp2 = memchr(sp + 1, ' ', len - (size_t)(sp + 1 - ptr));
      size_t tl = sp2 ? len - (size_t)(sp2 + 1 - ptr) : 0;
      while (tl && (sp2[1 + tl - 1] == '\r' || sp2[1 + tl - 1] == '\n')) tl--;
      if (tl >= sizeof r->status_text) tl = sizeof r->status_text - 1;
      if (sp2) memcpy(r->status_text, sp2 + 1, tl);
      r->status_text[tl] = 0;
    }
    return len;
  }
  const char* colon = memchr(ptr, ':', len);
  if (!colon) return len;
  // "name: value\r\n" with the name lowercased, as Chrome's getAllResponseHeaders gives them
  char line[4096];
  size_t nl = (size_t)(colon - ptr);
  const char* v = colon + 1;
  while (v < ptr + len && *v == ' ') v++;
  size_t vl = len - (size_t)(v - ptr);
  while (vl && (v[vl - 1] == '\r' || v[vl - 1] == '\n')) vl--;
  if (nl + vl + 4 >= sizeof line) return len;
  for (size_t i = 0; i < nl; i++) line[i] = (char)tolower((unsigned char)ptr[i]);
  memcpy(line + nl, ": ", 2);
  memcpy(line + nl + 2, v, vl);
  memcpy(line + nl + 2 + vl, "\r\n", 2);
  hdr_append(r, line, nl + vl + 4);
  return len;
}

static void finish_on_thread(HostThread* t, void* arg);

static void* net_main(void* arg) {
  (void)arg;
  for (;;) {
    pthread_mutex_lock(&g_lock);
    Req* list = g_pending;
    g_pending = NULL;
    pthread_mutex_unlock(&g_lock);
    for (Req* r = list; r;) {
      Req* next = r->next;
      curl_multi_add_handle(g_multi, r->easy);
      r = next;
    }
    int running = 0;
    curl_multi_perform(g_multi, &running);
    CURLMsg* m;
    int left;
    while ((m = curl_multi_info_read(g_multi, &left))) {
      if (m->msg != CURLMSG_DONE) continue;
      Req* r;
      curl_easy_getinfo(m->easy_handle, CURLINFO_PRIVATE, (char**)&r);
      if (m->data.result != CURLE_OK) {
        r->failed = true;
        r->timed_out = m->data.result == CURLE_OPERATION_TIMEDOUT;
        if (g_verbose) host_log("[net] %s: %s", r->url, curl_easy_strerror(m->data.result));
      }
      char* eff = NULL;
      curl_easy_getinfo(m->easy_handle, CURLINFO_EFFECTIVE_URL, &eff);
      if (eff) r->final_url = strdup(eff);
      curl_multi_remove_handle(g_multi, m->easy_handle);
      loop_post(r->t, finish_on_thread, r);
    }
    curl_multi_poll(g_multi, NULL, 0, 1000, NULL);
  }
  return NULL;
}

void net_init(const char* origin, const char* data_dir) {
  snprintf(g_origin, sizeof g_origin, "%s", origin);
  size_t n = strlen(g_origin);
  while (n && g_origin[n - 1] == '/') g_origin[--n] = 0;
  snprintf(g_cookie_file, sizeof g_cookie_file, "%s/cookies.txt", data_dir);
  curl_global_init(CURL_GLOBAL_ALL);
  g_share = curl_share_init();
  curl_share_setopt(g_share, CURLSHOPT_SHARE, CURL_LOCK_DATA_DNS);
  curl_share_setopt(g_share, CURLSHOPT_SHARE, CURL_LOCK_DATA_SSL_SESSION);
  g_multi = curl_multi_init();
  curl_multi_setopt(g_multi, CURLMOPT_MAX_HOST_CONNECTIONS, 6L);
}

static void ensure_thread(void) {
  pthread_mutex_lock(&g_lock);
  bool start = !g_started;
  g_started = true;
  pthread_mutex_unlock(&g_lock);
  if (start) pthread_create(&g_thread, NULL, net_main, NULL);
}

void* net_easy(void) {
  CURL* e = curl_easy_init();
#ifdef _WIN32
  // MSYS2's curl uses OpenSSL, which has no CA bundle on a Windows machine: use the system's store.
  if (e) curl_easy_setopt(e, CURLOPT_SSL_OPTIONS, (long)CURLSSLOPT_NATIVE_CA);
#endif
  return e;
}

const char* net_user_agent(void) {
  return "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 "
         "Safari/537.36 ReggiesClientNative/1";
}

static CURL* make_easy(Req* r, const char* method, long timeout_ms) {
  CURL* e = net_easy();
  curl_easy_setopt(e, CURLOPT_URL, r->url);
  curl_easy_setopt(e, CURLOPT_PRIVATE, r);
  curl_easy_setopt(e, CURLOPT_WRITEFUNCTION, on_data);
  curl_easy_setopt(e, CURLOPT_WRITEDATA, r);
  curl_easy_setopt(e, CURLOPT_HEADERFUNCTION, on_header);
  curl_easy_setopt(e, CURLOPT_HEADERDATA, r);
  curl_easy_setopt(e, CURLOPT_FOLLOWLOCATION, 1L);
  curl_easy_setopt(e, CURLOPT_ACCEPT_ENCODING, "");
  curl_easy_setopt(e, CURLOPT_SHARE, g_share);
  curl_easy_setopt(e, CURLOPT_COOKIEFILE, g_cookie_file);
  curl_easy_setopt(e, CURLOPT_COOKIEJAR, g_cookie_file);
  curl_easy_setopt(e, CURLOPT_USERAGENT, net_user_agent());
  curl_easy_setopt(e, CURLOPT_NOSIGNAL, 1L);
  if (timeout_ms > 0) curl_easy_setopt(e, CURLOPT_TIMEOUT_MS, timeout_ms);
  if (method && strcasecmp(method, "GET")) {
    if (!strcasecmp(method, "POST")) curl_easy_setopt(e, CURLOPT_POST, 1L);
    else if (!strcasecmp(method, "HEAD")) curl_easy_setopt(e, CURLOPT_NOBODY, 1L);
    else curl_easy_setopt(e, CURLOPT_CUSTOMREQUEST, method);
    if (strcasecmp(method, "HEAD")) {
      curl_easy_setopt(e, CURLOPT_POSTFIELDS, r->body ? (char*)r->body : "");
      curl_easy_setopt(e, CURLOPT_POSTFIELDSIZE_LARGE, (curl_off_t)r->body_len);
    }
  }
  return e;
}

static void submit(Req* r) {
  ensure_thread();
  pthread_mutex_lock(&g_lock);
  r->next = g_pending;
  g_pending = r;
  pthread_mutex_unlock(&g_lock);
  curl_multi_wakeup(g_multi);
}

static void req_free(Req* r) {
  if (r->easy) curl_easy_cleanup(r->easy);
  curl_slist_free_all(r->headers);
  free(r->url);
  free(r->body);
  free(r->data);
  free(r->hdr);
  free(r->final_url);
  free(r);
}

// ---- emscripten_fetch ----
static bool forbidden_header(const char* name) {
  static const char* const bad[] = {"accept-charset", "accept-encoding", "access-control-request-headers",
                                    "access-control-request-method", "connection", "content-length", "cookie",
                                    "cookie2", "date", "dnt", "expect", "host", "keep-alive", "origin", "referer",
                                    "te", "trailer", "transfer-encoding", "upgrade", "user-agent", "via"};
  for (size_t i = 0; i < sizeof bad / sizeof *bad; i++)
    if (!strcasecmp(name, bad[i])) return true;
  return !strncasecmp(name, "proxy-", 6) || !strncasecmp(name, "sec-", 4);
}

static uint32_t engine_realloc(HostThread* t, uint32_t p, uint32_t n) {
  if (t->is_main) w2c_rbxclient_rbxJspiJsAllocatorEnter(&t->inst);
  uint32_t q = w2c_rbxclient_realloc(&t->inst, p, n);
  if (t->is_main) w2c_rbxclient_rbxJspiJsAllocatorLeave(&t->inst);
  return q;
}

static void fill_fetch(HostThread* t, Req* r, bool final) {
  uint32_t f = r->fetch;
  if (final && (r->flags & FETCH_LOAD_TO_MEMORY) && !(r->flags & FETCH_STREAM_DATA)) {
    uint32_t p = 0;
    if (r->len) {
      p = engine_realloc(t, rd32(f + 12), (uint32_t)r->len);
      if (p) memcpy(MEM + p, r->data, r->len);
    }
    wr32(f + 12, p);
    wr64(f + 16, r->len);
    wr64(f + 24, 0);
    if (r->len) wr64(f + 32, r->len);
  } else if (final) {
    wr32(f + 12, 0);
    wr64(f + 16, 0);
    wr64(f + 24, 0);
    if (r->len) wr64(f + 32, r->len);
  }
  wr16(f + 40, final ? 4 : 2);
  wr16(f + 42, r->failed ? 0 : (uint16_t)r->status);
  put_str(r->status_text, f + 44, 64);
  if (r->final_url && !rd32(f + 200)) wr32(f + 200, new_str(t, r->final_url));
}

typedef struct { Req* r; uint32_t fn; } FetchCb;
static void fetch_cb_run(HostThread* t, void* arg) {
  FetchCb* c = arg;
  call_vi(t, c->fn, c->r->fetch);
}
static void fetch_cb(HostThread* t, Req* r, uint32_t fn, bool sync) {
  if (!fn) return;
  FetchCb c = {r, fn};
  if (sync && t->fiber) fetch_cb_run(t, &c);
  else async_call(t, fetch_cb_run, &c);
}

static void finish_fetch(HostThread* t, Req* r, bool sync) {
  if (atomic_load(&r->aborted) || !id_get(r->id)) {
    t->keepalive--;
    return;
  }
  if (r->timed_out) {
    t->keepalive--;
    fetch_cb(t, r, r->on_error, sync);
    return;
  }
  fill_fetch(t, r, true);
  if (r->on_state) fetch_cb(t, r, r->on_state, sync);
  t->keepalive--;
  bool ok = !r->failed && r->status >= 200 && r->status < 300;
  fetch_cb(t, r, ok ? r->on_success : r->on_error, sync);
}

static void finish_on_thread(HostThread* t, void* arg) {
  Req* r = arg;
  if (r->kind == KIND_FILE) {
    int result = -1;
    if (!r->failed && r->status >= 200 && r->status < 300) {
      if (r->len == r->size) {
        memcpy(MEM + r->dst, r->data, r->len);
        result = 0;
      } else {
        host_log("[FS] size mismatch for %s expected=%u got=%zu", r->url, r->size, r->len);
      }
    } else {
      host_log("[FS] fetch failed: %s (status %ld)", r->url, r->status);
    }
    fiber_resolve(t, r->fiber, (uint64_t)(uint32_t)result);
    req_free(r);
    return;
  }
  if (atomic_load(&r->aborted)) {  // freed by emscripten_fetch_free while in flight
    t->keepalive--;
    req_free(r);
    return;
  }
  finish_fetch(t, r, false);
  // the request stays reachable by id until emscripten_fetch_free; the curl handle can go now
  if (r->easy) {
    curl_easy_cleanup(r->easy);
    r->easy = NULL;
  }
}

void w2c_env_emscripten_start_fetch(struct w2c_env* self, u32 f) {
  HostThread* t = self->t;
  uint32_t a = f + 108;
  Req* r = calloc(1, sizeof *r);
  r->kind = KIND_FETCH;
  r->t = t;
  r->fetch = f;
  r->on_success = rd32(a + 36);
  r->on_error = rd32(a + 40);
  r->on_progress = rd32(a + 44);
  r->on_state = rd32(a + 48);
  r->flags = rd32(a + 52);
  t->keepalive++;
  uint32_t url = rd32(f + 8);
  if (!url) {
    t->keepalive--;
    if (r->on_error) call_vi(t, r->on_error, f);
    free(r);
    return;
  }
  char method[33];
  memcpy(method, MEM + a, 32);
  method[32] = 0;
  if (!method[0]) strcpy(method, "GET");
  r->url = net_rewrite_url(cstr(url));
  r->id = id_alloc(r);
  wr32(f, r->id);
  uint32_t data = rd32(a + 84), size = rd32(a + 88);
  if (data && size) {
    r->body = malloc(size);
    memcpy(r->body, MEM + data, size);
    r->body_len = size;
  }
  int tel = telemetry_status(r->url);
  if (tel) {  // answered at once with an empty body
    r->status = tel;
    strcpy(r->status_text, tel == 202 ? "Accepted" : "OK");
    hdr_append(r, "content-length: 0\r\n", 19);
    r->final_url = strdup(r->url);
    loop_micro(t, finish_on_thread, r);
    return;
  }
  bool sync = r->flags & FETCH_SYNCHRONOUS;
  r->easy = make_easy(r, method, sync ? 0 : (long)rd32(a + 56));
  for (uint32_t h = rd32(a + 76); h; h += 8) {
    uint32_t k = rd32(h), v = rd32(h + 4);
    if (!k || !v) break;
    if (forbidden_header(cstr(k))) continue;
    char line[4096];
    snprintf(line, sizeof line, "%s: %s", cstr(k), cstr(v));
    r->headers = curl_slist_append(r->headers, line);
  }
  // As a browser does for a same-origin POST (or PUT, PATCH, DELETE): the site's join hands out the game transport only to
  // requests from its own pages (server.mjs localBrowserOrigin).
  if (strcasecmp(method, "GET") && strcasecmp(method, "HEAD") && starts(r->url, g_origin)) {
    char line[300];
    snprintf(line, sizeof line, "Origin: %s", g_origin);
    r->headers = curl_slist_append(r->headers, line);
  }
  if (r->headers) curl_easy_setopt(r->easy, CURLOPT_HTTPHEADER, r->headers);
  if (g_verbose) host_log("[net] %s %s", method, r->url);
  if (sync) {
    CURLcode rc = curl_easy_perform(r->easy);
    if (rc != CURLE_OK) r->failed = true, r->timed_out = rc == CURLE_OPERATION_TIMEDOUT;
    char* eff = NULL;
    curl_easy_getinfo(r->easy, CURLINFO_EFFECTIVE_URL, &eff);
    if (eff) r->final_url = strdup(eff);
    finish_fetch(t, r, true);
    return;
  }
  submit(r);
}

void w2c_env_emscripten_fetch_free(struct w2c_env* self, u32 id) {
  (void)self;
  Req* r = id_get(id);
  if (!r) return;
  id_free(id);
  atomic_store(&r->aborted, true);
  // a request still on the network thread is freed when it finishes (finish_fetch sees it aborted)
  if (!r->easy) req_free(r);
}

u32 w2c_env_0x5Femscripten_fetch_get_response_headers_length(struct w2c_env* self, u32 id) {
  (void)self;
  Req* r = id_get(id);
  return r ? (u32)r->hlen : 0;
}
u32 w2c_env_0x5Femscripten_fetch_get_response_headers(struct w2c_env* self, u32 id, u32 dst, u32 cap) {
  (void)self;
  Req* r = id_get(id);
  return put_str(r && r->hdr ? r->hdr : "", dst, cap) + 1;
}

// ---- js_fetch_file: the engine's content files, from the local copy when there is one ----
static char g_engine_base[1024];
void net_set_engine_base(const char* base) { snprintf(g_engine_base, sizeof g_engine_base, "%s", base); }

u32 w2c_env_js_fetch_file(struct w2c_env* self, u32 url, u32 dst, u32 size) {
  HostThread* t = self->t;
  const char* u = cstr(url);
  if (g_engine_base[0] && !strncmp(u, g_engine_base, strlen(g_engine_base)) && g_cfg.content_dir) {
    char path[4096];
    snprintf(path, sizeof path, "%s/%s", g_cfg.content_dir, u + strlen(g_engine_base));
    char* q = strchr(path + strlen(g_cfg.content_dir), '?');
    if (q) *q = 0;
    FILE* fp = fopen(path, "rb");
    if (fp) {
      size_t n = fread(MEM + dst, 1, size, fp);
      int extra = fgetc(fp);
      fclose(fp);
      if (n == size && extra == EOF) return 0;
      host_log("[FS] size mismatch for %s expected=%u", path, size);
      return (u32)-1;
    }
  }
  Req* r = calloc(1, sizeof *r);
  r->kind = KIND_FILE;
  r->t = t;
  r->url = net_rewrite_url(u);
  r->dst = dst;
  r->size = size;
  r->fiber = fiber_current(t);
  if (!r->fiber) host_fatal("js_fetch_file outside an async call");
  r->easy = make_easy(r, "GET", 120000);
  submit(r);
  t->keepalive++;
  u32 result = (u32)fiber_await(t);
  t->keepalive--;
  return result;
}

const char* net_origin(void) { return g_origin; }

static size_t sync_body(char* ptr, size_t size, size_t n, void* ud) {
  char** buf = ud;
  size_t have = *buf ? strlen(*buf) : 0, add = size * n;
  if (have + add > (1u << 20)) return 0;
  char* grown = realloc(*buf, have + add + 1);
  if (!grown) return 0;
  memcpy(grown + have, ptr, add);
  grown[have + add] = 0;
  *buf = grown;
  return add;
}

// A blocking request from the site's origin with the session cookies (for helper threads: the RNA token).
char* net_request_sync(const char* method, const char* url, long* status) {
  CURL* e = net_easy();
  char* body = NULL;
  char origin[300];
  snprintf(origin, sizeof origin, "Origin: %s", g_origin);
  struct curl_slist* hdrs = curl_slist_append(NULL, origin);
  curl_easy_setopt(e, CURLOPT_URL, url);
  curl_easy_setopt(e, CURLOPT_HTTPHEADER, hdrs);
  curl_easy_setopt(e, CURLOPT_WRITEFUNCTION, sync_body);
  curl_easy_setopt(e, CURLOPT_WRITEDATA, &body);
  curl_easy_setopt(e, CURLOPT_ACCEPT_ENCODING, "");
  curl_easy_setopt(e, CURLOPT_SHARE, g_share);
  curl_easy_setopt(e, CURLOPT_COOKIEFILE, g_cookie_file);
  curl_easy_setopt(e, CURLOPT_USERAGENT, net_user_agent());
  curl_easy_setopt(e, CURLOPT_NOSIGNAL, 1L);
  curl_easy_setopt(e, CURLOPT_TIMEOUT_MS, 20000L);
  if (!strcasecmp(method, "POST")) {
    curl_easy_setopt(e, CURLOPT_POST, 1L);
    curl_easy_setopt(e, CURLOPT_POSTFIELDS, "");
  }
  CURLcode rc = curl_easy_perform(e);
  *status = 0;
  if (rc == CURLE_OK) curl_easy_getinfo(e, CURLINFO_RESPONSE_CODE, status);
  else host_log("[net] %s %s: %s", method, url, curl_easy_strerror(rc));
  curl_slist_free_all(hdrs);
  curl_easy_cleanup(e);
  if (rc != CURLE_OK) { free(body); return NULL; }
  return body ? body : strdup("");
}
