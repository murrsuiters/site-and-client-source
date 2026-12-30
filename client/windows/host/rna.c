// The engine's game transport (RbxTransport "RNA", rbx_wasm_rna_*_js). In the browser it is WebTransport, which the site replaces
// with client/web/wt-polyfill.js: the same streams and datagrams framed over a WebSocket to <site>/rna (server/gameserver/rna.mjs, the Rust
// server's bridge). This is that polyfill and the engine's JS glue in one: incoming data goes into the engine's receive ring
// (data/head/tail in wasm memory), and every event reaches the engine through its embind callbacks (rbx_wasm_rna_on_*), called
// one after another on the thread that connected, as the glue's deferred-callback drain does.
#include "host.h"
#include "net.h"
#include "ws.h"
#include <pthread.h>

// wire frames (client/web/wt-polyfill.js)
enum { W_OPEN = 1, W_DATA = 2, W_FIN = 3, W_RESET = 4, W_DATAGRAM = 5, W_CLOSE = 6 };
enum { KIND_STREAM = 0, KIND_DATAGRAM = 1 };
#define MAX_DATAGRAM 1200

typedef struct Chunk { struct Chunk* next; size_t len; uint8_t data[]; } Chunk;

typedef struct Stream {
  struct Stream* next;
  uint32_t sid;              // the engine's stream id
  bool incoming;
  uint32_t wire;             // the id on the wire (incoming: the server's; outgoing: ours, 0, 4, 8...)
  Chunk* q; Chunk** qtail;   // received, not yet in the ring
  Chunk* pending; size_t off;
  bool paused, cancelled, awaiting, fin, fin_reported;
  bool write_closed;
} Stream;

typedef struct Conn {
  struct Conn* next;
  uint32_t id;
  HostThread* t;
  Ws* ws;
  int refs;
  bool in_table;
  bool open;                 // the bridge socket is open (the polyfill's ready)
  bool pclosed;              // the polyfill's _closed
  bool closed;               // the glue's A.closed
  bool fix, err_codes, report_handshake;
  uint32_t data, head, tail, slot_size, slot_count;
  uint32_t next_incoming, next_out;
  uint32_t stats_ms;
  Stream* streams;
  double dropped, pk_sent, b_sent, pk_recv, b_recv;
  char* url;
} Conn;

typedef struct Cbk {
  struct Cbk* next;
  const char* name;
  int argc;
  EmArg a[17];
  char s1[65], s2[65];
  bool ring_stream; uint32_t id, sid;  // a stream's ring slot: a failed callback reports a stream error
} Cbk;

typedef struct ThreadQ { struct ThreadQ* next; HostThread* t; Cbk* head; Cbk** tail; bool scheduled; } ThreadQ;

static pthread_mutex_t g_lock = PTHREAD_MUTEX_INITIALIZER;
static Conn* g_conns;        // every live Conn (in_table: the current one for its id)
static ThreadQ* g_queues;

// ---- deferred callbacks ----

static void drain_call(HostThread* t, void* arg) {
  ThreadQ* q = arg;
  for (;;) {
    pthread_mutex_lock(&g_lock);
    Cbk* c = q->head;
    if (!c) {
      q->scheduled = false;
      pthread_mutex_unlock(&g_lock);
      return;
    }
    q->head = c->next;
    if (!q->head) q->tail = &q->head;
    pthread_mutex_unlock(&g_lock);
    if (embind_callv(t, c->name, c->argc, c->a, NULL) < 0) {
      host_log("[rna] deferred callback %s failed", c->name);
      if (c->ring_stream)
        embind_callv(t, "rbx_wasm_rna_on_stream_error", 3, (EmArg[]){EM_I(c->id), EM_I(c->sid), EM_I(0)}, NULL);
    }
    free(c);
  }
}

static void drain_task(HostThread* t, void* arg) { async_call(t, drain_call, arg); }

// g_lock held.
static void queue_cb(HostThread* t, Cbk* c) {
  ThreadQ* q = g_queues;
  while (q && q->t != t) q = q->next;
  if (!q) {
    q = calloc(1, sizeof *q);
    q->t = t;
    q->tail = &q->head;
    q->next = g_queues;
    g_queues = q;
  }
  c->next = NULL;
  *q->tail = c;
  q->tail = &c->next;
  if (!q->scheduled) {
    q->scheduled = true;
    loop_post(t, drain_task, q);
  }
}

static Cbk* cb_new(const char* name, int argc) {
  Cbk* c = calloc(1, sizeof *c);
  c->name = name;
  c->argc = argc;
  return c;
}

static void cb_ids(HostThread* t, const char* name, int n, uint32_t a0, uint32_t a1, uint32_t a2, uint32_t a3, uint32_t a4) {
  Cbk* c = cb_new(name, n);
  uint32_t v[5] = {a0, a1, a2, a3, a4};
  for (int i = 0; i < n; i++) c->a[i] = EM_I(v[i]);
  queue_cb(t, c);
}

// ---- connections (g_lock held) ----

static void conn_unref(Conn* c) {
  if (--c->refs) return;
  for (Conn** p = &g_conns; *p; p = &(*p)->next)
    if (*p == c) { *p = c->next; break; }
  for (Stream* s = c->streams; s;) {
    Stream* n = s->next;
    for (Chunk* ch = s->q; ch;) { Chunk* nx = ch->next; free(ch); ch = nx; }
    free(s->pending);
    free(s);
    s = n;
  }
  free(c->url);
  free(c);
}

static Conn* find(uint32_t id) {
  for (Conn* c = g_conns; c; c = c->next)
    if (c->in_table && c->id == id) return c;
  return NULL;
}

static void table_remove(Conn* c) {
  if (!c->in_table) return;
  c->in_table = false;
  conn_unref(c);
}

static bool current(Conn* c) { return c->in_table; }
static bool active(Conn* c) { return !c->closed && (!c->fix || current(c)); }

static Stream* stream_of(Conn* c, uint32_t sid) {
  for (Stream* s = c->streams; s; s = s->next)
    if (s->sid == sid) return s;
  return NULL;
}

static Stream* incoming_of_wire(Conn* c, uint32_t wire) {
  for (Stream* s = c->streams; s; s = s->next)
    if (s->incoming && s->wire == wire) return s;
  return NULL;
}

static void handshake(Conn* c, bool completed, bool error, const char* name, int64_t stream_error, int64_t close_code) {
  if (!c->report_handshake) return;
  c->report_handshake = false;
  Cbk* k = cb_new("rbx_wasm_rna_on_handshake", 7);
  snprintf(k->s1, sizeof k->s1, "%s", name ? name : "");
  k->a[0] = EM_I(c->id);
  k->a[1] = EM_I(completed);
  k->a[2] = EM_I(error);
  k->a[3] = EM_S(k->s1);
  k->a[4] = EM_S(k->s2);
  k->a[5] = EM_D((double)stream_error);
  k->a[6] = EM_D((double)close_code);
  queue_cb(c->t, k);
}

// The glue's _r: a close reason that carries the server's serialized reason class. -1: none.
static int64_t reason_class(const char* r) {
  if (!r) return -1;
  size_t n = strlen(r);
  if (!strncmp(r, "RBX1:", 5)) {
    if (n != 13) return 0;
    for (int i = 5; i < 13; i++)
      if (!strchr("0123456789abcdef", r[i])) return 0;
    return (int64_t)strtoul(r + 5, NULL, 16);
  }
  if (n < 8) return -1;
  const uint8_t* b = (const uint8_t*)r;
  for (int i = 0; i < 4; i++)
    if (b[i] > 127) return 0;
  return (int64_t)((uint32_t)b[0] << 24 | (uint32_t)b[1] << 16 | (uint32_t)b[2] << 8 | b[3]);
}

// The transport's closed promise resolved.
static void js_closed(Conn* c, uint32_t code, const char* reason) {
  if (c->fix && !current(c)) return;
  if (!c->closed) {
    c->closed = true;
    handshake(c, false, true, "", -1, code);
    int64_t cls = reason_class(reason);
    Cbk* k = cb_new("rbx_wasm_rna_on_connection_closed", 4);
    k->a[0] = EM_I(c->id);
    k->a[1] = EM_I(code);
    k->a[2] = EM_I(cls < 0 ? 0 : (uint32_t)cls);
    k->a[3] = EM_I(cls >= 0);
    queue_cb(c->t, k);
  }
  table_remove(c);
}

// The transport's ready promise rejected.
static void js_ready_rejected(Conn* c) {
  if (!active(c)) return;
  handshake(c, false, true, "Error", -1, -1);
  host_log("[rna] connection %u failed", c->id);
  c->closed = true;
  cb_ids(c->t, "rbx_wasm_rna_on_connect_error", 1, c->id, 0, 0, 0, 0);
}

static void wire_send(Conn* c, int type, int64_t wire, const uint8_t* data, size_t len) {
  if (!c->ws || !c->open || c->pclosed) return;
  uint8_t stackbuf[2048];
  size_t n = 1 + (wire >= 0 ? 4 : 0) + len;
  uint8_t* f = n <= sizeof stackbuf ? stackbuf : malloc(n);
  f[0] = (uint8_t)type;
  size_t o = 1;
  if (wire >= 0) { uint32_t w = (uint32_t)wire; memcpy(f + 1, &w, 4); o = 5; }
  if (len) memcpy(f + o, data, len);
  ws_send(c->ws, 2, f, n);
  c->pk_sent++;
  c->b_sent += (double)n;
  if (f != stackbuf) free(f);
}

static void transport_close(Conn* c) {
  if (c->pclosed) return;
  uint8_t body[2] = {0, 0};
  wire_send(c, W_CLOSE, -1, body, 2);
  c->pclosed = true;
  if (!c->open) js_ready_rejected(c);
  if (c->ws) ws_close(c->ws, 1000, "");
  js_closed(c, 0, "");
}

static uint32_t ring_write(Conn* c, int kind, uint32_t sid, const uint8_t* p, size_t len) {
  if (c->fix && !active(c)) return 0;
  uint32_t head = __atomic_load_n((uint32_t*)(MEM + c->head), __ATOMIC_SEQ_CST);
  uint32_t tail = __atomic_load_n((uint32_t*)(MEM + c->tail), __ATOMIC_SEQ_CST);
  if (head - tail >= c->slot_count) return 0;
  uint32_t n = len < c->slot_size ? (uint32_t)len : c->slot_size;
  uint32_t slot = head % c->slot_count;
  memcpy(MEM + c->data + slot * c->slot_size, p, n);
  __atomic_store_n((uint32_t*)(MEM + c->head), head + 1, __ATOMIC_SEQ_CST);
  Cbk* k = cb_new("rbx_wasm_rna_on_receive_ring_slot", 5);
  k->a[0] = EM_I(c->id);
  k->a[1] = EM_I(kind);
  k->a[2] = EM_I(sid);
  k->a[3] = EM_I(slot);
  k->a[4] = EM_I(n);
  k->ring_stream = kind == KIND_STREAM;
  k->id = c->id;
  k->sid = sid;
  queue_cb(c->t, k);
  return n;
}

// Moves a stream's data into the ring, one slot at a time: the next waits for the engine to consume it.
static void pump(Conn* c, Stream* s) {
  if (!s->incoming || !active(c) || s->cancelled || s->paused || s->awaiting) return;
  for (;;) {
    if (s->pending) {
      uint32_t n = ring_write(c, KIND_STREAM, s->sid, s->pending->data + s->off, s->pending->len - s->off);
      if (!n) return;
      s->off += n;
      s->awaiting = true;
      return;
    }
    Chunk* ch = s->q;
    if (!ch) {
      if (s->fin && !s->fin_reported) {
        s->fin_reported = true;
        cb_ids(c->t, "rbx_wasm_rna_on_stream_fin", 2, c->id, s->sid, 0, 0, 0);
      }
      return;
    }
    s->q = ch->next;
    if (!s->q) s->qtail = &s->q;
    if (!ch->len) { free(ch); continue; }
    s->pending = ch;
    s->off = 0;
  }
}

static void drop_incoming(Stream* s) {
  for (Chunk* ch = s->q; ch;) { Chunk* n = ch->next; free(ch); ch = n; }
  s->q = NULL;
  s->qtail = &s->q;
  free(s->pending);
  s->pending = NULL;
  s->off = 0;
}

// ---- the bridge socket (its I/O thread) ----

static char* prepare(void* user, const char* url) {
  Conn* c = user;
  (void)url;
  char tok_url[512];
  snprintf(tok_url, sizeof tok_url, "%s/api/rna/token", net_origin());
  long status = 0;
  char* body = net_request_sync("POST", tok_url, &status);
  if (!body || status != 200) {
    host_log("[rna] bridge token request failed (%ld)", status);
    free(body);
    return NULL;
  }
  const char* k = strstr(body, "\"token\"");
  const char* q1 = k ? strchr(k + 7, '"') : NULL;
  const char* q2 = q1 ? strchr(q1 + 1, '"') : NULL;
  if (!q2 || q2 - q1 < 2 || q2 - q1 > 200) {
    host_log("[rna] no bridge token in the answer");
    free(body);
    return NULL;
  }
  char token[256];
  snprintf(token, sizeof token, "%.*s", (int)(q2 - q1 - 1), q1 + 1);
  free(body);
  // The port the engine was told to connect to says which game server this is for.
  char port[16] = "";
  pthread_mutex_lock(&g_lock);
  const char* hostpart = strstr(c->url, "://");
  hostpart = hostpart ? hostpart + 3 : c->url;
  size_t hl = strcspn(hostpart, "/?#");
  const char* colon = NULL;
  for (const char* p = hostpart; p < hostpart + hl; p++)
    if (*p == ':') colon = p;
  if (colon && hostpart[hl - 1] != ']') snprintf(port, sizeof port, "%.*s", (int)(hostpart + hl - colon - 1), colon + 1);
  pthread_mutex_unlock(&g_lock);
  const char* origin = net_origin();
  size_t n = strlen(origin) + strlen(token) + 64;
  char* out = malloc(n);
  bool tls = !strncasecmp(origin, "https://", 8);
  snprintf(out, n, "%s%s/rna?token=%s%s%s", tls ? "wss://" : "ws://", origin + (tls ? 8 : 7), token, *port ? "&port=" : "",
           port);
  return out;
}

static void stats_tick(HostThread* t, void* arg) {
  Conn* c = arg;
  pthread_mutex_lock(&g_lock);
  if (!active(c)) {
    conn_unref(c);
    pthread_mutex_unlock(&g_lock);
    return;
  }
  // The polyfill's getStats: no congestion controller, so fixed RTT and send rate, and the real counters.
  double v[16] = {20, 10, 5, 20000000, c->pk_sent, c->b_sent, 0, c->pk_recv, c->b_recv, 0, 0, c->dropped, 0, 0, 0, 0};
  Cbk* k = cb_new("rbx_wasm_rna_on_connection_stats", 17);
  k->a[0] = EM_I(c->id);
  for (int i = 0; i < 16; i++) k->a[i + 1] = EM_D(v[i]);
  queue_cb(c->t, k);
  uint32_t ms = c->stats_ms;
  pthread_mutex_unlock(&g_lock);
  loop_timer(t, ms, stats_tick, c);
}

static void on_open(void* user) {
  Conn* c = user;
  pthread_mutex_lock(&g_lock);
  c->open = true;
  if (active(c) && !c->pclosed) {
    host_log("[rna] connection %u: bridge open", c->id);
    handshake(c, true, false, "", -1, -1);
    cb_ids(c->t, "rbx_wasm_rna_on_connect_success", 2, c->id, MAX_DATAGRAM, 0, 0, 0);
    if (c->stats_ms) {
      c->refs++;
      loop_post(c->t, stats_tick, c);
    }
  }
  pthread_mutex_unlock(&g_lock);
}

static void on_message(void* user, const uint8_t* b, size_t len, bool text) {
  Conn* c = user;
  if (text || !len) return;
  pthread_mutex_lock(&g_lock);
  c->pk_recv++;
  c->b_recv += (double)len;
  int type = b[0];
  if (c->pclosed) {
  } else if ((type == W_OPEN || type == W_DATA || type == W_FIN || type == W_RESET) && len >= 5) {
    uint32_t wire;
    memcpy(&wire, b + 1, 4);
    if (type == W_OPEN) {
      if (active(c)) {
        Stream* s = calloc(1, sizeof *s);
        s->incoming = true;
        s->wire = wire;
        s->sid = c->next_incoming;
        c->next_incoming += 4;
        s->paused = true;
        s->qtail = &s->q;
        s->next = c->streams;
        c->streams = s;
        cb_ids(c->t, "rbx_wasm_rna_on_stream_accepted", 2, c->id, s->sid, 0, 0, 0);
      }
    } else {
      Stream* s = incoming_of_wire(c, wire);
      if (s && !s->fin && !s->cancelled) {
        if (type == W_DATA) {
          Chunk* ch = malloc(sizeof *ch + len - 5);
          ch->next = NULL;
          ch->len = len - 5;
          memcpy(ch->data, b + 5, len - 5);
          *s->qtail = ch;
          s->qtail = &ch->next;
        } else {
          s->fin = true;  // FIN, and RESET, which the polyfill also ends the stream with
        }
        pump(c, s);
      }
    }
  } else if (type == W_DATAGRAM) {
    if (active(c) && (len - 1 > c->slot_size || !ring_write(c, KIND_DATAGRAM, 0, b + 1, len - 1))) c->dropped++;
  } else if (type == W_CLOSE) {
    uint32_t code = len >= 3 ? (uint32_t)(b[1] | b[2] << 8) : 0;
    char reason[256];
    size_t r = len > 3 ? len - 3 : 0;
    if (r >= sizeof reason) r = sizeof reason - 1;
    memcpy(reason, b + 3, r);
    reason[r] = 0;
    host_log("[rna] connection %u: server closed %u %s", c->id, code, reason);
    c->pclosed = true;
    if (c->ws) ws_close(c->ws, 1000, "");
    js_closed(c, code, reason);
  }
  pthread_mutex_unlock(&g_lock);
}

static void on_error(void* user) {
  Conn* c = user;
  pthread_mutex_lock(&g_lock);
  if (!c->open) js_ready_rejected(c);
  if (!c->pclosed) {
    c->pclosed = true;
    js_closed(c, 0, "bridge socket error");
  }
  pthread_mutex_unlock(&g_lock);
}

static void on_close(void* user, bool clean, int code, const char* reason) {
  Conn* c = user;
  (void)clean;
  pthread_mutex_lock(&g_lock);
  if (!c->open) js_ready_rejected(c);
  if (!c->pclosed) {
    c->pclosed = true;
    host_log("[rna] connection %u: bridge closed %d %s", c->id, code, reason);
    js_closed(c, code == 1005 || code == 1006 ? (uint32_t)code : (uint32_t)code, reason);
  }
  Ws* ws = c->ws;
  c->ws = NULL;
  conn_unref(c);
  pthread_mutex_unlock(&g_lock);
  if (ws) ws_release(ws);
}

// ---- imports ----

u32 w2c_env_rbx_wasm_rna_is_supported_js(struct w2c_env* self) {
  (void)self;
  return 1;
}

void w2c_env_rbx_wasm_rna_connect_js(struct w2c_env* self, u32 id, u32 url, u32 hashes, u32 nhashes, u32 data, u32 head,
                                     u32 tail, u32 slot_size, u32 slot_count, u32 err_codes, u32 fix, u32 dgram_compat,
                                     u32 report_handshake, u32 stats_ms) {
  (void)hashes, (void)nhashes, (void)dgram_compat;
  Conn* c = calloc(1, sizeof *c);
  c->id = id;
  c->t = self->t;
  c->url = strdup(cstr(url));
  c->data = data, c->head = head, c->tail = tail, c->slot_size = slot_size, c->slot_count = slot_count;
  c->err_codes = err_codes, c->fix = fix, c->report_handshake = report_handshake;
  c->stats_ms = stats_ms;
  c->next_incoming = 3;
  c->refs = 2;  // the table's and the socket's
  c->in_table = true;
  host_log("[rna] connection %u: %s", id, c->url);
  static const WsHandlers h = {.prepare = prepare, .on_open = on_open, .on_message = on_message, .on_error = on_error,
                               .on_close = on_close};
  pthread_mutex_lock(&g_lock);
  Conn* old = find(id);
  if (old) table_remove(old);
  c->next = g_conns;
  g_conns = c;
  c->ws = ws_open("wss://bridge/", NULL, &h, c);  // prepare() gives the real address
  pthread_mutex_unlock(&g_lock);
}

void w2c_env_rbx_wasm_rna_open_stream_js(struct w2c_env* self, u32 id, u32 sid) {
  (void)self;
  pthread_mutex_lock(&g_lock);
  Conn* c = find(id);
  if (c && c->ws && active(c)) {
    Stream* s = stream_of(c, sid);
    if (!s) {
      s = calloc(1, sizeof *s);
      s->sid = sid;
      s->qtail = &s->q;
      s->next = c->streams;
      c->streams = s;
    }
    if (c->pclosed) {
      if (c->fix) { s->write_closed = true; cb_ids(c->t, "rbx_wasm_rna_on_stream_write_error", 2, id, sid, 0, 0, 0); }
    } else {
      s->wire = c->next_out;
      c->next_out += 4;
      wire_send(c, W_OPEN, s->wire, NULL, 0);
    }
  }
  pthread_mutex_unlock(&g_lock);
}

void w2c_env_rbx_wasm_rna_write_stream_js(struct w2c_env* self, u32 id, u32 sid, u32 ptr, u32 len) {
  pthread_mutex_lock(&g_lock);
  Conn* c = find(id);
  Stream* s = c ? stream_of(c, sid) : NULL;
  HostThread* t = c ? c->t : self->t;
  if (!c || !s || s->incoming || !active(c) || (c->fix && s->write_closed)) {
    cb_ids(t, "rbx_wasm_rna_on_stream_write_error", 2, id, sid, 0, 0, 0);
  } else if (c->pclosed) {
    if (c->fix) s->write_closed = true;
    cb_ids(t, "rbx_wasm_rna_on_stream_write_error", 2, id, sid, 0, 0, 0);
  } else {
    wire_send(c, W_DATA, s->wire, MEM + ptr, len);
    cb_ids(t, "rbx_wasm_rna_on_stream_write_success", 3, id, sid, len, 0, 0);
  }
  pthread_mutex_unlock(&g_lock);
}

void w2c_env_rbx_wasm_rna_shutdown_stream_write_js(struct w2c_env* self, u32 id, u32 sid) {
  (void)self;
  pthread_mutex_lock(&g_lock);
  Conn* c = find(id);
  Stream* s = c ? stream_of(c, sid) : NULL;
  if (s && !s->incoming) {
    if (!s->write_closed && (!c->fix || active(c))) wire_send(c, W_FIN, s->wire, NULL, 0);
    s->write_closed = true;
  }
  pthread_mutex_unlock(&g_lock);
}

void w2c_env_rbx_wasm_rna_shutdown_stream_read_js(struct w2c_env* self, u32 id, u32 sid) {
  (void)self;
  pthread_mutex_lock(&g_lock);
  Conn* c = find(id);
  Stream* s = c ? stream_of(c, sid) : NULL;
  if (s && s->incoming) {
    s->cancelled = s->paused = true;
    drop_incoming(s);
  }
  pthread_mutex_unlock(&g_lock);
}

void w2c_env_rbx_wasm_rna_pause_stream_read_js(struct w2c_env* self, u32 id, u32 sid) {
  (void)self;
  pthread_mutex_lock(&g_lock);
  Conn* c = find(id);
  Stream* s = c ? stream_of(c, sid) : NULL;
  if (s) s->paused = true;
  pthread_mutex_unlock(&g_lock);
}

void w2c_env_rbx_wasm_rna_resume_stream_read_js(struct w2c_env* self, u32 id, u32 sid) {
  (void)self;
  pthread_mutex_lock(&g_lock);
  Conn* c = find(id);
  Stream* s = c ? stream_of(c, sid) : NULL;
  if (s && s->incoming && active(c) && !s->cancelled) {
    s->paused = false;
    pump(c, s);
  }
  pthread_mutex_unlock(&g_lock);
}

void w2c_env_rbx_wasm_rna_receive_ring_consumed_js(struct w2c_env* self, u32 id, u32 kind, u32 sid) {
  (void)self;
  pthread_mutex_lock(&g_lock);
  Conn* c = find(id);
  if (c && !c->closed) {
    if (kind == KIND_STREAM) {
      Stream* s = stream_of(c, sid);
      if (s && s->incoming) {
        s->awaiting = false;
        if (s->pending && s->off >= s->pending->len) {
          free(s->pending);
          s->pending = NULL;
          s->off = 0;
        }
        pump(c, s);
      }
    }
    for (Stream* s = c->streams; s; s = s->next)
      if (s->incoming && !s->awaiting && (s->pending || s->q || (s->fin && !s->fin_reported))) pump(c, s);
  }
  pthread_mutex_unlock(&g_lock);
}

void w2c_env_rbx_wasm_rna_send_datagram_js(struct w2c_env* self, u32 id, u32 ptr, u32 len, u32 hi, u32 lo) {
  pthread_mutex_lock(&g_lock);
  Conn* c = find(id);
  HostThread* t = c ? c->t : self->t;
  bool report = !c || !c->fix || active(c);
  bool sent = c && c->ws && c->open && !c->pclosed && !c->closed;
  if (sent) wire_send(c, W_DATAGRAM, -1, MEM + ptr, len);
  if (report)
    cb_ids(t, sent ? "rbx_wasm_rna_on_datagram_acked" : "rbx_wasm_rna_on_datagram_lost", 3, id, hi, lo, 0, 0);
  pthread_mutex_unlock(&g_lock);
}

void w2c_env_rbx_wasm_rna_send_connection_close_js(struct w2c_env* self, u32 id) {
  (void)self;
  pthread_mutex_lock(&g_lock);
  Conn* c = find(id);
  if (c) {
    handshake(c, false, false, "", -1, -1);
    c->closed = true;
    transport_close(c);
  }
  pthread_mutex_unlock(&g_lock);
}

void w2c_env_rbx_wasm_rna_close_js(struct w2c_env* self, u32 id) {
  pthread_mutex_lock(&g_lock);
  Conn* c = find(id);
  HostThread* t = c ? c->t : self->t;
  if (c) {
    handshake(c, false, false, "", -1, -1);
    c->closed = true;
    c->refs++;
    transport_close(c);
    table_remove(c);
    conn_unref(c);
  }
  cb_ids(t, "rbx_wasm_rna_on_close_complete", 1, id, 0, 0, 0, 0);
  pthread_mutex_unlock(&g_lock);
}
