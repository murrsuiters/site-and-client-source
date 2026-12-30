#pragma once
// A WebSocket client (RFC 6455) for the native player: the engine's emscripten_websocket_* and the RNA game transport, which the
// site carries over a WebSocket (client/web/wt-polyfill.js). libcurl (CONNECT_ONLY) makes the TCP/TLS connection, through a proxy too;
// the upgrade and the framing are here. Each socket has an I/O thread; its callbacks run there, so they only queue work.
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef struct Ws Ws;
typedef struct {
  // On the I/O thread before connecting: returns the URL to connect to (malloc'd), or NULL to fail. Optional.
  char* (*prepare)(void* user, const char* url);
  void (*on_open)(void* user);
  void (*on_message)(void* user, const uint8_t* data, size_t len, bool text);
  void (*on_error)(void* user);
  void (*on_close)(void* user, bool clean, int code, const char* reason);  // always the last callback
} WsHandlers;

// ws:// or wss:// (http(s):// too). protocols: comma-separated or NULL. Never NULL; failures come as on_error + on_close.
Ws* ws_open(const char* url, const char* protocols, const WsHandlers* h, void* user);
// Queues a message (opcode 1 text, 2 binary); sent once the socket is open. false once closing.
bool ws_send(Ws* w, int opcode, const void* data, size_t len);
// Starts the closing handshake (code 0: none).
void ws_close(Ws* w, int code, const char* reason);
// No more callbacks; closes the socket if it is still open and frees it when its thread ends.
void ws_release(Ws* w);
