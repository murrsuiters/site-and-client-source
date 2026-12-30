// WebSocket client: see ws.h.
#ifdef _WIN32
#include <winsock2.h>  // before windows.h
#include <ws2tcpip.h>
#endif
#include "ws.h"
#include "host.h"
#include "net.h"
#include <curl/curl.h>
#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
#define poll WSAPoll
typedef WSAPOLLFD pollfd_t;
#else
#include <poll.h>
typedef struct pollfd pollfd_t;
#endif
#include <pthread.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <time.h>
#ifndef _WIN32
#include <unistd.h>
#endif

typedef struct Out { struct Out* next; size_t len; uint8_t data[]; } Out;

struct Ws {
  char* url;
  char* protocols;
  WsHandlers h;
  void* user;
  pthread_mutex_t lock;
  Out* out; Out** out_tail;
#ifdef _WIN32
  SOCKET wake_sock;           // a UDP socket connected to itself: the I/O thread wakes for queued messages
#else
  int wake[2];                // pipe: the I/O thread wakes for queued messages
#endif
  bool closing;               // a close frame is queued or sent
  bool released;
  atomic_int refs;            // the user's and the thread's
  uint64_t rng;
};

static void ws_unref(Ws* w) {
  if (atomic_fetch_sub(&w->refs, 1) != 1) return;
  for (Out* o = w->out; o;) { Out* n = o->next; free(o); o = n; }
#ifdef _WIN32
  closesocket(w->wake_sock);
#else
  close(w->wake[0]);
  close(w->wake[1]);
#endif
  pthread_mutex_destroy(&w->lock);
  free(w->url);
  free(w->protocols);
  free(w);
}

static bool live(Ws* w) {
  pthread_mutex_lock(&w->lock);
  bool r = !w->released;
  pthread_mutex_unlock(&w->lock);
  return r;
}

static uint32_t rnd(Ws* w) {
  w->rng ^= w->rng << 13; w->rng ^= w->rng >> 7; w->rng ^= w->rng << 17;
  return (uint32_t)(w->rng >> 16);
}

#ifdef _WIN32
static curl_socket_t wake_fd(Ws* w) { return w->wake_sock; }
static void wake(Ws* w) { send(w->wake_sock, "x", 1, 0); }
static void wake_drain(Ws* w) {
  char buf[64];
  u_long n = 0;
  while (ioctlsocket(w->wake_sock, FIONREAD, &n) == 0 && n > 0) recv(w->wake_sock, buf, sizeof buf, 0);
}
static bool wake_init(Ws* w) {
  WSADATA d;
  WSAStartup(MAKEWORD(2, 2), &d);  // counted; curl has started it too
  SOCKET s = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
  if (s == INVALID_SOCKET) return false;
  struct sockaddr_in a = {.sin_family = AF_INET, .sin_addr.s_addr = htonl(INADDR_LOOPBACK)};
  int alen = sizeof a;
  if (bind(s, (struct sockaddr*)&a, sizeof a) || getsockname(s, (struct sockaddr*)&a, &alen) ||
      connect(s, (struct sockaddr*)&a, sizeof a)) {
    closesocket(s);
    return false;
  }
  u_long nb = 1;
  ioctlsocket(s, FIONBIO, &nb);
  w->wake_sock = s;
  return true;
}
#else
static curl_socket_t wake_fd(Ws* w) { return w->wake[0]; }
static void wake(Ws* w) { (void)!write(w->wake[1], "x", 1); }
static void wake_drain(Ws* w) { char buf[64]; (void)!read(w->wake[0], buf, sizeof buf); }
static bool wake_init(Ws* w) { return pipe(w->wake) == 0; }
#endif

// A client frame (masked).
static bool enqueue(Ws* w, int opcode, const void* data, size_t len, bool closing) {
  Out* o = malloc(sizeof *o + len + 14);
  if (!o) return false;
  uint8_t* p = o->data;
  *p++ = 0x80 | (uint8_t)opcode;
  if (len < 126) *p++ = 0x80 | (uint8_t)len;
  else if (len < 65536) { *p++ = 0x80 | 126; *p++ = (uint8_t)(len >> 8); *p++ = (uint8_t)len; }
  else { *p++ = 0x80 | 127; for (int i = 7; i >= 0; i--) *p++ = (uint8_t)((uint64_t)len >> (8 * i)); }
  pthread_mutex_lock(&w->lock);
  if (w->closing) { pthread_mutex_unlock(&w->lock); free(o); return false; }
  uint32_t m = rnd(w);
  uint8_t mask[4] = {(uint8_t)m, (uint8_t)(m >> 8), (uint8_t)(m >> 16), (uint8_t)(m >> 24)};
  memcpy(p, mask, 4); p += 4;
  const uint8_t* src = data;
  for (size_t i = 0; i < len; i++) p[i] = src[i] ^ mask[i & 3];
  o->len = (size_t)(p - o->data) + len;
  o->next = NULL;
  *w->out_tail = o;
  w->out_tail = &o->next;
  if (closing) w->closing = true;
  pthread_mutex_unlock(&w->lock);
  wake(w);
  return true;
}

bool ws_send(Ws* w, int opcode, const void* data, size_t len) { return enqueue(w, opcode, data, len, false); }

void ws_close(Ws* w, int code, const char* reason) {
  uint8_t body[125];
  size_t n = 0;
  if (code) {
    body[0] = (uint8_t)(code >> 8);
    body[1] = (uint8_t)code;
    n = 2;
    size_t r = reason ? strlen(reason) : 0;
    if (r > 123) r = 123;
    memcpy(body + 2, reason, r);
    n += r;
  }
  enqueue(w, 8, body, n, true);
}

void ws_release(Ws* w) {
  pthread_mutex_lock(&w->lock);
  w->released = true;
  bool open = !w->closing;
  pthread_mutex_unlock(&w->lock);
  if (open) ws_close(w, 1000, "");
  ws_unref(w);
}

// ---- the I/O thread ----

typedef struct {
  CURL* e;
  curl_socket_t sock;
  uint8_t* in; size_t in_len, in_cap;
  uint8_t* msg; size_t msg_len, msg_cap; int msg_op;
} Conn;

static bool wait_sock(Conn* c, short ev, int ms) {
  pollfd_t p = {.fd = c->sock, .events = ev};
  return poll(&p, 1, ms) > 0;
}

static bool send_all(Conn* c, const uint8_t* p, size_t n) {
  while (n) {
    size_t sent = 0;
    CURLcode rc = curl_easy_send(c->e, p, n, &sent);
    if (rc == CURLE_AGAIN) { wait_sock(c, POLLOUT, 200); continue; }
    if (rc != CURLE_OK) return false;
    p += sent;
    n -= sent;
  }
  return true;
}

static bool grow(uint8_t** buf, size_t* cap, size_t need) {
  if (need <= *cap) return true;
  size_t nc = *cap ? *cap : 4096;
  while (nc < need) nc *= 2;
  uint8_t* nb = realloc(*buf, nc);
  if (!nb) return false;
  *buf = nb;
  *cap = nc;
  return true;
}

// Reads what is there. -1: the connection ended; else the bytes read.
static long read_some(Conn* c) {
  long total = 0;
  for (;;) {
    if (!grow(&c->in, &c->in_cap, c->in_len + 65536)) return -1;
    size_t got = 0;
    CURLcode rc = curl_easy_recv(c->e, c->in + c->in_len, c->in_cap - c->in_len, &got);
    if (rc == CURLE_AGAIN) return total;
    if (rc != CURLE_OK || got == 0) return total ? total : -1;
    c->in_len += got;
    total += (long)got;
  }
}

static void b64(const uint8_t* in, size_t n, char* out) {
  static const char* T = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  size_t o = 0;
  for (size_t i = 0; i < n; i += 3) {
    uint32_t v = (uint32_t)in[i] << 16 | (i + 1 < n ? (uint32_t)in[i + 1] << 8 : 0) | (i + 2 < n ? in[i + 2] : 0);
    out[o++] = T[v >> 18 & 63];
    out[o++] = T[v >> 12 & 63];
    out[o++] = i + 1 < n ? T[v >> 6 & 63] : '=';
    out[o++] = i + 2 < n ? T[v & 63] : '=';
  }
  out[o] = 0;
}

// Splits ws(s)://host[:port]/path into the URL curl connects to, the Host header and the request target.
static bool split_url(const char* url, char* connect, size_t cap, char* host, size_t hcap, char* target, size_t tcap) {
  const char* scheme = "https";
  const char* rest = url;
  if (!strncasecmp(url, "wss://", 6)) rest = url + 6;
  else if (!strncasecmp(url, "https://", 8)) rest = url + 8;
  else if (!strncasecmp(url, "ws://", 5)) { rest = url + 5; scheme = "http"; }
  else if (!strncasecmp(url, "http://", 7)) { rest = url + 7; scheme = "http"; }
  else return false;
  size_t hl = strcspn(rest, "/?#");
  if (!hl || hl >= hcap) return false;
  memcpy(host, rest, hl);
  host[hl] = 0;
  const char* path = rest + hl;
  if (*path == '/') snprintf(target, tcap, "%s", path);
  else snprintf(target, tcap, "/%s", path);
  char* hash = strchr(target, '#');
  if (hash) *hash = 0;
  snprintf(connect, cap, "%s://%s/", scheme, host);
  return true;
}

static bool handshake(Ws* w, Conn* c, const char* url) {
  char connect[2048], host[512], target[4096];
  if (!split_url(url, connect, sizeof connect, host, sizeof host, target, sizeof target)) {
    host_log("[ws] bad url %s", url);
    return false;
  }
  c->e = net_easy();
  curl_easy_setopt(c->e, CURLOPT_URL, connect);
  curl_easy_setopt(c->e, CURLOPT_CONNECT_ONLY, 1L);
  // HTTP/1.1 only: over TLS curl would otherwise offer HTTP/2 (ALPN), Cloudflare takes it, and our hand-written
  // upgrade request then goes into an HTTP/2 connection and never gets an answer.
  curl_easy_setopt(c->e, CURLOPT_HTTP_VERSION, (long)CURL_HTTP_VERSION_1_1);
  curl_easy_setopt(c->e, CURLOPT_HTTPPROXYTUNNEL, 1L);
  curl_easy_setopt(c->e, CURLOPT_CONNECTTIMEOUT_MS, 15000L);
  curl_easy_setopt(c->e, CURLOPT_NOSIGNAL, 1L);
  CURLcode rc = curl_easy_perform(c->e);
  if (rc != CURLE_OK) {
    host_log("[ws] connect %s: %s", host, curl_easy_strerror(rc));
    return false;
  }
  if (curl_easy_getinfo(c->e, CURLINFO_ACTIVESOCKET, &c->sock) != CURLE_OK || c->sock == CURL_SOCKET_BAD) return false;

  uint8_t key[16];
  for (int i = 0; i < 16; i += 4) { uint32_t v = rnd(w); memcpy(key + i, &v, 4); }
  char key64[32];
  b64(key, 16, key64);
  char req[8192];
  int n = snprintf(req, sizeof req,
                   "GET %s HTTP/1.1\r\nHost: %s\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: %s\r\n"
                   "Sec-WebSocket-Version: 13\r\nOrigin: %s\r\nUser-Agent: %s\r\nPragma: no-cache\r\nCache-Control: no-cache\r\n",
                   target, host, key64, net_origin(), net_user_agent());
  if (w->protocols && *w->protocols) n += snprintf(req + n, sizeof req - (size_t)n, "Sec-WebSocket-Protocol: %s\r\n", w->protocols);
  n += snprintf(req + n, sizeof req - (size_t)n, "\r\n");
  if (n >= (int)sizeof req || !send_all(c, (const uint8_t*)req, (size_t)n)) return false;

  // The response head; what follows it is the first frames.
  double deadline = now_ms() + 15000;
  for (;;) {
    for (size_t i = 3; i < c->in_len; i++) {
      if (memcmp(c->in + i - 3, "\r\n\r\n", 4)) continue;
      bool ok = c->in_len > 12 && !memcmp(c->in, "HTTP/1.1 101", 12);
      if (!ok) {
        size_t line = strcspn((const char*)c->in, "\r");
        host_log("[ws] %s refused the upgrade: %.*s", host, (int)(line < 200 ? line : 200), c->in);
        return false;
      }
      memmove(c->in, c->in + i + 1, c->in_len - i - 1);
      c->in_len -= i + 1;
      return true;
    }
    if (c->in_len > 65536 || now_ms() > deadline) return false;
    wait_sock(c, POLLIN, 200);
    if (read_some(c) < 0) return false;
  }
}

typedef struct { bool closed; bool clean; int code; char reason[128]; } CloseState;

// Handles the complete frames in c->in. false: the connection must end now.
static bool frames(Ws* w, Conn* c, CloseState* cs) {
  size_t at = 0;
  bool ok = true;
  while (ok) {
    uint8_t* p = c->in + at;
    size_t avail = c->in_len - at;
    if (avail < 2) break;
    bool fin = p[0] & 0x80;
    int op = p[0] & 15;
    bool masked = p[1] & 0x80;
    uint64_t len = p[1] & 127;
    size_t head = 2;
    if (len == 126) { if (avail < 4) break; len = (uint64_t)p[2] << 8 | p[3]; head = 4; }
    else if (len == 127) {
      if (avail < 10) break;
      len = 0;
      for (int i = 0; i < 8; i++) len = len << 8 | p[2 + i];
      head = 10;
    }
    if (masked) head += 4;
    if (len > (256u << 20)) { ok = false; break; }
    if (avail < head + len) break;
    uint8_t* body = p + head;
    if (masked) for (uint64_t i = 0; i < len; i++) body[i] ^= p[head - 4 + (i & 3)];
    at += head + (size_t)len;

    if (op == 8) {  // close
      cs->closed = cs->clean = true;
      cs->code = len >= 2 ? body[0] << 8 | body[1] : 1005;
      size_t r = len > 2 ? (size_t)len - 2 : 0;
      if (r >= sizeof cs->reason) r = sizeof cs->reason - 1;
      memcpy(cs->reason, body + 2, r);
      cs->reason[r] = 0;
      pthread_mutex_lock(&w->lock);
      bool replied = w->closing;
      pthread_mutex_unlock(&w->lock);
      if (!replied) {  // echo it back
        ws_close(w, len >= 2 ? cs->code : 0, "");
      }
      ok = false;
    } else if (op == 9) {  // ping
      enqueue(w, 10, body, (size_t)len, false);
    } else if (op == 10) {
    } else if (op == 0 || op == 1 || op == 2) {
      if (op != 0) { c->msg_len = 0; c->msg_op = op; }
      if (!grow(&c->msg, &c->msg_cap, c->msg_len + (size_t)len + 1)) { ok = false; break; }
      memcpy(c->msg + c->msg_len, body, (size_t)len);
      c->msg_len += (size_t)len;
      if (fin) {
        c->msg[c->msg_len] = 0;
        if (w->h.on_message && live(w)) w->h.on_message(w->user, c->msg, c->msg_len, c->msg_op == 1);
        c->msg_len = 0;
      }
    } else {
      ok = false;
    }
  }
  memmove(c->in, c->in + at, c->in_len - at);
  c->in_len -= at;
  return ok;
}

static bool flush(Ws* w, Conn* c, bool* sent_close) {
  pthread_mutex_lock(&w->lock);
  Out* list = w->out;
  w->out = NULL;
  w->out_tail = &w->out;
  bool closing = w->closing;
  pthread_mutex_unlock(&w->lock);
  bool ok = true;
  for (Out* o = list; o;) {
    Out* n = o->next;
    if (ok) {
      ok = send_all(c, o->data, o->len);
      if ((o->data[0] & 15) == 8) *sent_close = true;
    }
    free(o);
    o = n;
  }
  (void)closing;
  return ok;
}

static void* io_main(void* arg) {
  Ws* w = arg;
  Conn c = {.sock = CURL_SOCKET_BAD};
  CloseState cs = {.code = 1006};
  char* url = w->h.prepare ? w->h.prepare(w->user, w->url) : strdup(w->url);
  bool opened = url && live(w) && handshake(w, &c, url);
  free(url);
  if (!opened) {
    if (w->h.on_error && live(w)) w->h.on_error(w->user);
  } else {
    if (w->h.on_open && live(w)) w->h.on_open(w->user);
    bool sent_close = false;
    double close_deadline = 0;
    bool failed = false;
    for (;;) {
      if (!flush(w, &c, &sent_close)) { failed = true; break; }
      if (sent_close && !close_deadline) close_deadline = now_ms() + 3000;
      if (!frames(w, &c, &cs)) {
        if (!cs.closed) { failed = true; break; }
        flush(w, &c, &sent_close);  // our close reply
        break;
      }
      if (close_deadline && now_ms() > close_deadline) break;
      pollfd_t p[2] = {{.fd = c.sock, .events = POLLIN}, {.fd = wake_fd(w), .events = POLLIN}};
      poll(p, 2, close_deadline ? 100 : 1000);
      if (p[1].revents & POLLIN) wake_drain(w);
      if (p[0].revents & (POLLIN | POLLHUP | POLLERR)) {
        if (read_some(&c) < 0) {
          frames(w, &c, &cs);
          if (!cs.closed) failed = true;
          break;
        }
      }
    }
    if (failed && w->h.on_error && live(w)) w->h.on_error(w->user);
    if (!cs.closed) { cs.clean = false; cs.code = 1006; cs.reason[0] = 0; }
  }
  pthread_mutex_lock(&w->lock);
  w->closing = true;
  pthread_mutex_unlock(&w->lock);
  if (c.e) curl_easy_cleanup(c.e);
  free(c.in);
  free(c.msg);
  if (w->h.on_close && live(w)) w->h.on_close(w->user, cs.clean, cs.code, cs.reason);
  ws_unref(w);
  return NULL;
}

Ws* ws_open(const char* url, const char* protocols, const WsHandlers* h, void* user) {
  Ws* w = calloc(1, sizeof *w);
  w->url = strdup(url);
  w->protocols = protocols ? strdup(protocols) : NULL;
  w->h = *h;
  w->user = user;
  pthread_mutex_init(&w->lock, NULL);
  w->out_tail = &w->out;
  if (!wake_init(w)) host_fatal("ws: wake socket failed");
  atomic_init(&w->refs, 2);
  struct timespec ts;
  clock_gettime(CLOCK_REALTIME, &ts);
  w->rng = ((uint64_t)ts.tv_nsec << 20) ^ (uint64_t)ts.tv_sec ^ (uint64_t)(uintptr_t)w ^ 0x9E3779B97F4A7C15ull;
  pthread_t th;
  pthread_attr_t attr;
  pthread_attr_init(&attr);
  pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
  if (pthread_create(&th, &attr, io_main, w)) host_fatal("ws: thread failed");
  pthread_attr_destroy(&attr);
  return w;
}
