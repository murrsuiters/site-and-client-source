// emscripten_websocket_* (library_websocket.js in this build). In the browser these run on the main thread (workers proxy to it)
// and the callbacks are called there as fn(0, event, userData); the event is one shared 520-byte buffer with the socket id at +0.
#include "host.h"
#include "net.h"
#include "ws.h"
#include <pthread.h>

#define MAX_SOCKETS 256
enum { CB_OPEN, CB_ERROR, CB_CLOSE, CB_MESSAGE, CB_COUNT };
typedef struct { uint32_t fn, user; } Cb;
typedef struct {
  Ws* ws;
  uint32_t gen;  // bumped per socket: events from an earlier socket with this id are dropped
  Cb cb[CB_COUNT];
} Sock;

static pthread_mutex_t g_lock = PTHREAD_MUTEX_INITIALIZER;
static Sock g_socks[MAX_SOCKETS];  // id = index (0 unused)
static uint32_t g_event;           // the shared event buffer (main thread's malloc)

typedef struct {
  int id, kind;
  uint32_t gen;
  bool text, clean;
  int code;
  size_t len;
  char reason[128];
  uint8_t data[];
} Ev;

static uint32_t event_for(HostThread* t, int id) {
  if (!g_event) g_event = wasm_malloc(t, 520);
  wr32(g_event, (uint32_t)id);
  return g_event;
}

static void deliver_call(HostThread* t, void* arg) {
  Ev* e = arg;
  pthread_mutex_lock(&g_lock);
  Cb cb = g_socks[e->id].ws && g_socks[e->id].gen == e->gen ? g_socks[e->id].cb[e->kind] : (Cb){0};
  pthread_mutex_unlock(&g_lock);
  if (cb.fn) {
    uint32_t ev = event_for(t, e->id);
    if (e->kind == CB_MESSAGE) {
      uint32_t p = wasm_malloc(t, (uint32_t)e->len + 1);
      memcpy(MEM + p, e->data, e->len);
      MEM[p + e->len] = 0;
      wr32(ev + 4, p);
      wr32(ev + 8, (uint32_t)(e->text ? e->len + 1 : e->len));
      wr8(ev + 12, e->text);
      call_iiii(t, cb.fn, 0, ev, cb.user);
      wasm_free(t, p);
    } else {
      if (e->kind == CB_CLOSE) {
        wr8(ev + 4, e->clean);
        wr16(ev + 6, (uint16_t)e->code);
        put_str(e->reason, ev + 8, 512);
      }
      call_iiii(t, cb.fn, 0, ev, cb.user);
    }
  }
  free(e);
}

static void deliver_task(HostThread* t, void* arg) { async_call(t, deliver_call, arg); }

static void post(void* user, int kind, Ev* e) {
  if (!e) e = calloc(1, sizeof *e);
  e->id = (int)((uintptr_t)user & 0xffff);
  e->gen = (uint32_t)((uintptr_t)user >> 16);
  e->kind = kind;
  loop_post(g_main, deliver_task, e);
}

static void on_open(void* user) { post(user, CB_OPEN, NULL); }
static void on_error(void* user) { post(user, CB_ERROR, NULL); }
static void on_message(void* user, const uint8_t* data, size_t len, bool text) {
  Ev* e = calloc(1, sizeof *e + len);
  memcpy(e->data, data, len);
  e->len = len;
  e->text = text;
  post(user, CB_MESSAGE, e);
}
static void on_close(void* user, bool clean, int code, const char* reason) {
  Ev* e = calloc(1, sizeof *e);
  e->clean = clean;
  e->code = code;
  snprintf(e->reason, sizeof e->reason, "%s", reason ? reason : "");
  post(user, CB_CLOSE, e);
}

static Sock* get(u32 id) { return id && id < MAX_SOCKETS && g_socks[id].ws ? &g_socks[id] : NULL; }

// attributes: url @0, protocols @4, createOnMainThread @8
u32 w2c_env_emscripten_websocket_new(struct w2c_env* self, u32 attrs) {
  (void)self;
  if (!attrs) return (u32)-5;
  const char* url = cstr(rd32(attrs));
  const char* protocols = rd32(attrs + 4) ? cstr(rd32(attrs + 4)) : NULL;
  pthread_mutex_lock(&g_lock);
  u32 id = 1;
  while (id < MAX_SOCKETS && g_socks[id].ws) id++;
  if (id == MAX_SOCKETS) {
    pthread_mutex_unlock(&g_lock);
    return (u32)-1;
  }
  static const WsHandlers h = {.on_open = on_open, .on_message = on_message, .on_error = on_error, .on_close = on_close};
  static uint32_t next_gen;
  uint32_t gen = ++next_gen & 0xffff;
  memset(&g_socks[id], 0, sizeof g_socks[id]);
  g_socks[id].gen = gen;
  // The callbacks come later through the main loop, so they find the handlers set right after this returns.
  g_socks[id].ws = ws_open(url, protocols, &h, (void*)(uintptr_t)(id | gen << 16));
  pthread_mutex_unlock(&g_lock);
  host_log("[ws] socket %u: %s", id, url);
  return id;
}

static u32 set_cb(u32 id, int kind, u32 user, u32 fn) {
  pthread_mutex_lock(&g_lock);
  Sock* s = get(id);
  if (s) s->cb[kind] = (Cb){fn, user};
  pthread_mutex_unlock(&g_lock);
  return s ? 0 : (u32)-3;
}

u32 w2c_env_emscripten_websocket_set_onopen_callback_on_thread(struct w2c_env* self, u32 id, u32 user, u32 fn, u32 thread) {
  (void)self, (void)thread;
  return set_cb(id, CB_OPEN, user, fn);
}
u32 w2c_env_emscripten_websocket_set_onerror_callback_on_thread(struct w2c_env* self, u32 id, u32 user, u32 fn, u32 thread) {
  (void)self, (void)thread;
  return set_cb(id, CB_ERROR, user, fn);
}
u32 w2c_env_emscripten_websocket_set_onclose_callback_on_thread(struct w2c_env* self, u32 id, u32 user, u32 fn, u32 thread) {
  (void)self, (void)thread;
  return set_cb(id, CB_CLOSE, user, fn);
}
u32 w2c_env_emscripten_websocket_set_onmessage_callback_on_thread(struct w2c_env* self, u32 id, u32 user, u32 fn, u32 thread) {
  (void)self, (void)thread;
  return set_cb(id, CB_MESSAGE, user, fn);
}

u32 w2c_env_emscripten_websocket_send_binary(struct w2c_env* self, u32 id, u32 data, u32 len) {
  (void)self;
  pthread_mutex_lock(&g_lock);
  Sock* s = get(id);
  if (s) ws_send(s->ws, 2, MEM + data, len);
  pthread_mutex_unlock(&g_lock);
  return s ? 0 : (u32)-3;
}

u32 w2c_env_emscripten_websocket_send_utf8_text(struct w2c_env* self, u32 id, u32 text) {
  (void)self;
  pthread_mutex_lock(&g_lock);
  Sock* s = get(id);
  if (s) ws_send(s->ws, 1, cstr(text), strlen(cstr(text)));
  pthread_mutex_unlock(&g_lock);
  return s ? 0 : (u32)-3;
}

u32 w2c_env_emscripten_websocket_close(struct w2c_env* self, u32 id, u32 code, u32 reason) {
  (void)self;
  pthread_mutex_lock(&g_lock);
  Sock* s = get(id);
  if (s) ws_close(s->ws, code ? (int)code : 1000, reason ? cstr(reason) : "");
  pthread_mutex_unlock(&g_lock);
  return s ? 0 : (u32)-3;
}

// Drops the handlers and the id. (The browser keeps the socket open; nothing could use it again, so it is closed here.)
u32 w2c_env_emscripten_websocket_delete(struct w2c_env* self, u32 id) {
  (void)self;
  pthread_mutex_lock(&g_lock);
  Sock* s = get(id);
  Ws* ws = s ? s->ws : NULL;
  if (s) memset(s, 0, sizeof *s);
  pthread_mutex_unlock(&g_lock);
  if (ws) ws_release(ws);
  return ws ? 0 : (u32)-3;
}
