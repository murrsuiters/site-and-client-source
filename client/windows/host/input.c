// Input: the html5.h event callbacks (keyboard, mouse, wheel, touch, focus, gamepad, pointer lock) and the text
// box the page overlays on the canvas while a TextBox has focus.
//
// The engine registers its callbacks as it would in the browser; window.c turns window events into the same
// event structs library_html5.js fills and calls them on the main thread, or hands them to the thread they
// were registered for with _emscripten_run_callback_on_thread, as the browser does. Headless runs never send any.
#include "host.h"
#include <pthread.h>
#include "input.h"

#define T (self->t)

// ---- callbacks ----
typedef struct {
  uint32_t fn, user, thread, target;  // thread: 0 = main thread, else the engine pthread to run on
} Handler;
static Handler g_handlers[EV_COUNT];
static uint32_t g_buf[EV_COUNT];  // each event type's wasm buffer, as library_html5.js keeps one per type
static const uint32_t g_size[EV_COUNT] = {
    [EV_KEYDOWN] = 160, [EV_KEYUP] = 160, [EV_MOUSEDOWN] = 64, [EV_MOUSEUP] = 64, [EV_MOUSEMOVE] = 64,
    [EV_MOUSEENTER] = 64, [EV_MOUSELEAVE] = 64, [EV_WHEEL] = 96, [EV_FOCUS] = 256, [EV_BLUR] = 256,
    [EV_TOUCHSTART] = 1552, [EV_TOUCHEND] = 1552, [EV_TOUCHMOVE] = 1552, [EV_TOUCHCANCEL] = 1552,
    [EV_GAMEPADCONNECTED] = 1240, [EV_GAMEPADDISCONNECTED] = 1240, [EV_POINTERLOCKERROR] = 0};
static const uint32_t g_type_id[EV_COUNT] = {
    [EV_KEYDOWN] = 2, [EV_KEYUP] = 3, [EV_MOUSEDOWN] = 5, [EV_MOUSEUP] = 6, [EV_MOUSEMOVE] = 8,
    [EV_MOUSEENTER] = 33, [EV_MOUSELEAVE] = 34, [EV_WHEEL] = 9, [EV_FOCUS] = 13, [EV_BLUR] = 12,
    [EV_TOUCHSTART] = 22, [EV_TOUCHEND] = 23, [EV_TOUCHMOVE] = 24, [EV_TOUCHCANCEL] = 25,
    [EV_GAMEPADCONNECTED] = 26, [EV_GAMEPADDISCONNECTED] = 27, [EV_POINTERLOCKERROR] = 38};
static uint32_t g_key_prealloc;
static HostThread* g_main_thread;

// EM_CALLBACK_THREAD_CONTEXT: 1 = the main runtime thread, 2 = the calling thread, else a pthread
static u32 reg(struct w2c_env* self, int ev, u32 target, u32 user, u32 fn, u32 thread) {
  if (!g_main_thread && T->is_main) g_main_thread = T;
  Handler* h = &g_handlers[ev];
  h->fn = fn;
  h->user = user;
  h->target = target;
  h->thread = thread == 1 ? 0 : thread == 2 ? (T->is_main ? 0 : T->pthread_ptr) : thread;
  if (g_verbose) host_log("[input] %s callback %u on %s", ev == EV_KEYDOWN ? "keydown" : "event", fn,
                          h->thread ? "a worker" : "the main thread");
  return 0;
}

#define REG(name, ev)                                                                                        \
  u32 name(struct w2c_env* self, u32 target, u32 user, u32 capture, u32 fn, u32 thread) {                  \
    (void)capture;                                                                                           \
    return reg(self, ev, target, user, fn, thread);                                                         \
  }
REG(w2c_env_emscripten_set_keydown_callback_on_thread, EV_KEYDOWN)
REG(w2c_env_emscripten_set_keyup_callback_on_thread, EV_KEYUP)
REG(w2c_env_emscripten_set_mousedown_callback_on_thread, EV_MOUSEDOWN)
REG(w2c_env_emscripten_set_mouseup_callback_on_thread, EV_MOUSEUP)
REG(w2c_env_emscripten_set_mousemove_callback_on_thread, EV_MOUSEMOVE)
REG(w2c_env_emscripten_set_mouseenter_callback_on_thread, EV_MOUSEENTER)
REG(w2c_env_emscripten_set_mouseleave_callback_on_thread, EV_MOUSELEAVE)
REG(w2c_env_emscripten_set_wheel_callback_on_thread, EV_WHEEL)
REG(w2c_env_emscripten_set_focus_callback_on_thread, EV_FOCUS)
REG(w2c_env_emscripten_set_blur_callback_on_thread, EV_BLUR)
REG(w2c_env_emscripten_set_touchstart_callback_on_thread, EV_TOUCHSTART)
REG(w2c_env_emscripten_set_touchend_callback_on_thread, EV_TOUCHEND)
REG(w2c_env_emscripten_set_touchmove_callback_on_thread, EV_TOUCHMOVE)
REG(w2c_env_emscripten_set_touchcancel_callback_on_thread, EV_TOUCHCANCEL)
REG(w2c_env_emscripten_set_pointerlockerror_callback_on_thread, EV_POINTERLOCKERROR)

u32 w2c_env_emscripten_set_gamepadconnected_callback_on_thread(struct w2c_env* self, u32 user, u32 capture, u32 fn,
                                                               u32 thread) {
  (void)capture;
  return reg(self, EV_GAMEPADCONNECTED, 2, user, fn, thread);
}
u32 w2c_env_emscripten_set_gamepaddisconnected_callback_on_thread(struct w2c_env* self, u32 user, u32 capture,
                                                                  u32 fn, u32 thread) {
  (void)capture;
  return reg(self, EV_GAMEPADDISCONNECTED, 2, user, fn, thread);
}

void w2c_env_preallocate_emscripten_key_event_buffer(struct w2c_env* self, u32 buf) {
  (void)self;
  if (!g_key_prealloc) g_key_prealloc = buf;
}

bool input_wants(int ev) { return g_handlers[ev].fn != 0; }

// The event's wasm buffer, zeroed, for window.c to fill; NULL when nothing listens.
uint32_t input_buffer(int ev) {
  if (!g_handlers[ev].fn || !g_main_thread) return 0;
  if ((ev == EV_KEYDOWN || ev == EV_KEYUP) && g_key_prealloc) g_buf[ev] = g_key_prealloc;
  if (!g_buf[ev] && g_size[ev]) {
    // key events share one buffer, as do the mouse ones (library_html5.js's keyEvent / mouseEvent)
    int share = ev == EV_KEYUP ? EV_KEYDOWN : (ev == EV_MOUSEUP || ev == EV_MOUSEMOVE || ev == EV_MOUSEENTER ||
                                               ev == EV_MOUSELEAVE) ? EV_MOUSEDOWN : -1;
    if (share >= 0 && g_buf[share]) g_buf[ev] = g_buf[share];
    else g_buf[ev] = wasm_malloc(g_main_thread, g_size[ev]);
  }
  if (g_buf[ev]) memset(MEM + g_buf[ev], 0, g_size[ev]);
  return g_buf[ev];
}

typedef struct { int ev; uint32_t buf; } Dispatch;
static void dispatch_call(HostThread* t, void* arg) {
  Dispatch* d = arg;
  Handler* h = &g_handlers[d->ev];
  if (h->thread)
    w2c_rbxclient_0x5Femscripten_run_callback_on_thread(&t->inst, h->thread, h->fn, g_type_id[d->ev], d->buf,
                                                        g_size[d->ev], h->user);
  else
    call_iiii(t, h->fn, g_type_id[d->ev], d->buf, h->user);
  free(d);
}

// Runs the callback for an event whose buffer input_buffer gave out (main thread only).
void input_dispatch(int ev) {
  if (!g_handlers[ev].fn || !g_main_thread) return;
  Dispatch* d = malloc(sizeof *d);
  d->ev = ev;
  d->buf = g_buf[ev];
  async_call(g_main_thread, dispatch_call, d);
}

void input_fill_key(uint32_t p, double ts, const KeyInfo* k) {
  wrf64(p, ts);
  wr32(p + 8, k->location);
  wr8(p + 12, k->ctrl), wr8(p + 13, k->shift), wr8(p + 14, k->alt), wr8(p + 15, k->meta), wr8(p + 16, k->repeat);
  wr32(p + 20, k->char_code);
  wr32(p + 24, k->key_code);
  wr32(p + 28, k->char_code ? k->char_code : k->key_code);  // which
  snprintf((char*)MEM + p + 32, 32, "%s", k->key);
  snprintf((char*)MEM + p + 64, 32, "%s", k->code);
}

void input_fill_mouse(uint32_t p, double ts, const MouseInfo* m) {
  wrf64(p, ts);
  wr32(p + 8, (uint32_t)m->screen_x), wr32(p + 12, (uint32_t)m->screen_y);
  wr32(p + 16, (uint32_t)m->x), wr32(p + 20, (uint32_t)m->y);
  wr8(p + 24, m->ctrl), wr8(p + 25, m->shift), wr8(p + 26, m->alt), wr8(p + 27, m->meta);
  wr16(p + 28, (uint16_t)m->button), wr16(p + 30, (uint16_t)m->buttons);
  wr32(p + 32, (uint32_t)m->dx), wr32(p + 36, (uint32_t)m->dy);
  wr32(p + 40, (uint32_t)m->x), wr32(p + 44, (uint32_t)m->y);  // targetX/Y: the canvas fills the window
}

// ---- gamepads ----
__attribute__((weak)) int host_gamepad_sample(GamepadInfo* pads, int max) { (void)pads; (void)max; return 0; }
static GamepadInfo g_pads[4];
static int g_npads;

u32 w2c_env_emscripten_sample_gamepad_data(struct w2c_env* self) {
  (void)self;
  g_npads = host_gamepad_sample(g_pads, 4);
  return 0;
}
u32 w2c_env_emscripten_get_num_gamepads(struct w2c_env* self) { (void)self; return (u32)g_npads; }

void input_fill_gamepad(uint32_t p, const GamepadInfo* g) {
  wrf64(p, g->timestamp);
  wr32(p + 8, (uint32_t)g->naxes);
  wr32(p + 12, (uint32_t)g->nbuttons);
  for (int i = 0; i < g->naxes && i < 64; i++) wrf64(p + 16 + i * 8, g->axes[i]);
  for (int i = 0; i < g->nbuttons && i < 64; i++) {
    wrf64(p + 528 + i * 8, g->buttons[i]);
    wr8(p + 1040 + i, g->buttons[i] > 0.5);
  }
  wr8(p + 1104, g->connected);
  wr32(p + 1108, (uint32_t)g->index);
  snprintf((char*)MEM + p + 1112, 64, "%s", g->id);
  snprintf((char*)MEM + p + 1176, 64, "%s", g->mapping);
}

u32 w2c_env_emscripten_get_gamepad_status(struct w2c_env* self, u32 index, u32 p) {
  (void)self;
  if ((int)index < 0 || (int)index >= g_npads) return (u32)-5;
  if (!g_pads[index].connected) return (u32)-7;
  input_fill_gamepad(p, &g_pads[index]);
  return 0;
}

// ---- pointer lock ----
__attribute__((weak)) bool host_pointer_lock(bool on) { (void)on; return false; }
u32 w2c_env_emscripten_request_pointerlock(struct w2c_env* self, u32 target, u32 defer) {
  (void)self, (void)target, (void)defer;
  return host_pointer_lock(true) ? 0 : (u32)-1;
}
u32 w2c_env_emscripten_exit_pointerlock(struct w2c_env* self) {
  (void)self;
  host_pointer_lock(false);
  return 0;
}

// ---- the text box (WasmPlayer.js's input-input / input-textarea overlay) ----
static struct {
  bool active, focused, multiline;
  char type[32];
  char* text;  // UTF-8
  size_t len, cap;
  size_t sel_start, sel_end;  // byte offsets
  float x, y, w, h;
} g_tb;
static uint8_t* g_pending;  // the bytes copy_pending_text hands the engine
static size_t g_pending_len;
static pthread_mutex_t g_tb_lock = PTHREAD_MUTEX_INITIALIZER;

__attribute__((weak)) void host_text_input(bool on, float x, float y, float w, float h) { (void)on, (void)x, (void)y, (void)w, (void)h; }

bool input_text_focused(void) { return g_tb.active && g_tb.focused; }

// The engine tells the page when its text box takes focus and lets it go, but not every time: after Enter sends a
// chat message it often keeps the box as its current one without saying so, and the next "/" opens the chat
// again without a new focus call. So the player also follows what the browser's field would do:
//   - Enter in a one-line box (the message is sent), Escape, or a click outside the box: the keys go back to the game;
//   - "/" (the chat key) or a click inside the box while the engine still has it as its current box: typing again.
static void tb_set_focus(bool on, const char* why) {
  if (!g_tb.active || g_tb.focused == on) return;
  g_tb.focused = on;
  host_log("[input] text box %s (%s)", on ? "focused" : "released", why);
  if (on) host_text_input(true, g_tb.x, g_tb.y, g_tb.w, g_tb.h);
  else host_text_input(false, 0, 0, 0, 0);
}
void input_text_key_after(const char* key, bool ctrl) {
  if (!g_tb.active) return;
  if (g_tb.focused && !strcmp(key, "Escape")) tb_set_focus(false, "Escape");
  else if (!g_tb.focused && !ctrl && !strcmp(key, "/")) tb_set_focus(true, "/");
}
void input_text_mouse_down(int x, int y) {
  if (!g_tb.active) return;
  bool inside = g_tb.w > 0 && x >= g_tb.x && x < g_tb.x + g_tb.w && y >= g_tb.y && y < g_tb.y + g_tb.h;
  tb_set_focus(inside, inside ? "click on it" : "click outside");
}

void w2c_env_choose_current_text_input(struct w2c_env* self, u32 type, u32 multiline, u32 x) {
  (void)self, (void)x;
  pthread_mutex_lock(&g_tb_lock);
  g_tb.active = true;
  g_tb.multiline = multiline != 0;
  snprintf(g_tb.type, sizeof g_tb.type, "%s", cstr(type));
  pthread_mutex_unlock(&g_tb_lock);
}
void w2c_env_reset_current_text_input(struct w2c_env* self) {
  (void)self;
  g_tb.active = g_tb.focused = false;
  host_text_input(false, 0, 0, 0, 0);
}
void w2c_env_focus_text_input(struct w2c_env* self) {
  (void)self;
  if (!g_tb.active) return;
  g_tb.focused = true;
  host_log("[input] text box focused%s", g_tb.multiline ? " (multi-line)" : "");
  host_text_input(true, g_tb.x, g_tb.y, g_tb.w, g_tb.h);
}
void w2c_env_blur_text_input(struct w2c_env* self) {
  (void)self;
  if (!g_tb.active) return;
  g_tb.focused = false;
  host_log("[input] text box released");
  host_text_input(false, 0, 0, 0, 0);
}
void w2c_env_update_text_box_rect(struct w2c_env* self, f32 x, f32 y, f32 w, f32 h) {
  (void)self;
  g_tb.x = x, g_tb.y = y, g_tb.w = w, g_tb.h = h;
  if (g_tb.focused) host_text_input(true, x, y, w, h);
}
// How the page styles its overlay field. There is no overlay here: patch-c.sh keeps the engine drawing a focused
// TextBox's text itself, so only the IME position matters.
void w2c_env_set_text_box_horiz_alignment(struct w2c_env* self, u32 a) { (void)self, (void)a; }
void w2c_env_set_text_box_vert_alignment(struct w2c_env* self, u32 a) { (void)self, (void)a; }
void w2c_env_set_text_box_overlay(struct w2c_env* self, u32 on) { (void)self, (void)on; }
void w2c_env_set_text_color(struct w2c_env* self, f32 r, f32 g, f32 b, f32 a) { (void)self, (void)r, (void)g, (void)b, (void)a; }
void w2c_env_setup_font(struct w2c_env* self, u32 name, u32 path, u32 weight, f32 size, u32 italic, u32 fetch) {
  (void)self, (void)name, (void)path, (void)weight, (void)size, (void)italic, (void)fetch;
}

static void tb_set(const char* s, size_t n) {
  if (n + 1 > g_tb.cap) {
    g_tb.cap = n + 64;
    g_tb.text = realloc(g_tb.text, g_tb.cap);
  }
  memcpy(g_tb.text, s, n);
  g_tb.text[n] = 0;
  g_tb.len = n;
}

void w2c_env_sync_text_and_pos(struct w2c_env* self, u32 text, u32 start, u32 end) {
  (void)self;
  pthread_mutex_lock(&g_tb_lock);
  const char* s = cstr(text);
  tb_set(s, strlen(s));
  g_tb.sel_start = start <= g_tb.len ? start : g_tb.len;
  g_tb.sel_end = end <= g_tb.len ? end : g_tb.len;
  pthread_mutex_unlock(&g_tb_lock);
}

void w2c_env_copy_pending_text(struct w2c_env* self, u32 dst) {
  (void)self;
  pthread_mutex_lock(&g_tb_lock);
  if (g_pending) memcpy(MEM + dst, g_pending, g_pending_len);
  pthread_mutex_unlock(&g_tb_lock);
}

typedef struct { uint32_t len, start, end; } Changed;
static void changed_call(HostThread* t, void* arg) {
  Changed* c = arg;
  w2c_rbxclient_on_virtual_text_changed(&t->inst, c->len, c->start, c->end);
  free(c);
}
static void return_call(HostThread* t, void* arg) {
  (void)arg;
  w2c_rbxclient_on_return_pressed(&t->inst);
}

// After an edit: what the page's "input" listener does.
static void tb_changed(void) {
  pthread_mutex_lock(&g_tb_lock);
  free(g_pending);
  g_pending = malloc(g_tb.len + 1);
  memcpy(g_pending, g_tb.text ? g_tb.text : "", g_tb.len);
  g_pending_len = g_tb.len;
  Changed* c = malloc(sizeof *c);
  *c = (Changed){(uint32_t)g_tb.len, (uint32_t)g_tb.sel_start, (uint32_t)g_tb.sel_end};
  pthread_mutex_unlock(&g_tb_lock);
  if (g_main_thread) async_call(g_main_thread, changed_call, c);
  else free(c);
}

static void tb_replace_selection(const char* s, size_t n) {
  size_t a = g_tb.sel_start < g_tb.sel_end ? g_tb.sel_start : g_tb.sel_end;
  size_t b = g_tb.sel_start < g_tb.sel_end ? g_tb.sel_end : g_tb.sel_start;
  if (b > g_tb.len) b = g_tb.len;
  if (a > b) a = b;
  size_t nl = g_tb.len - (b - a) + n;
  char* out = malloc(nl + 1);
  memcpy(out, g_tb.text ? g_tb.text : "", a);
  memcpy(out + a, s, n);
  memcpy(out + a + n, (g_tb.text ? g_tb.text : "") + b, g_tb.len - b);
  tb_set(out, nl);
  free(out);
  g_tb.sel_start = g_tb.sel_end = a + n;
}

static size_t utf8_prev(size_t i) {
  if (i == 0) return 0;
  i--;
  while (i > 0 && ((unsigned char)g_tb.text[i] & 0xC0) == 0x80) i--;
  return i;
}
static size_t utf8_next(size_t i) {
  if (i >= g_tb.len) return g_tb.len;
  i++;
  while (i < g_tb.len && ((unsigned char)g_tb.text[i] & 0xC0) == 0x80) i++;
  return i;
}

__attribute__((weak)) char* host_get_clipboard(void) { return NULL; }
void host_set_clipboard(const char* s);

void input_text_typed(const char* utf8) {
  if (!input_text_focused()) return;
  tb_replace_selection(utf8, strlen(utf8));
  tb_changed();
}

// Editing keys while the text box has focus. Returns true when the key was the text box's.
bool input_text_key(const char* key, bool ctrl, bool shift) {
  if (!input_text_focused()) return false;
  size_t a = g_tb.sel_start, b = g_tb.sel_end, lo = a < b ? a : b, hi = a < b ? b : a;
  if (!strcmp(key, "Enter")) {
    if (g_tb.multiline && !ctrl) {
      tb_replace_selection("\n", 1);
      tb_changed();
    } else {
      if (g_main_thread) async_call(g_main_thread, return_call, NULL);
      tb_set_focus(false, "Enter");
    }
    return true;
  }
  if (!strcmp(key, "Backspace") || !strcmp(key, "Delete")) {
    if (lo == hi) {
      if (key[0] == 'B') lo = utf8_prev(lo);
      else hi = utf8_next(hi);
    }
    g_tb.sel_start = lo, g_tb.sel_end = hi;
    tb_replace_selection("", 0);
    tb_changed();
    return true;
  }
  if (!strcmp(key, "ArrowLeft") || !strcmp(key, "ArrowRight") || !strcmp(key, "Home") || !strcmp(key, "End")) {
    size_t c = g_tb.sel_end;
    if (!strcmp(key, "ArrowLeft")) c = (!shift && lo != hi) ? lo : utf8_prev(c);
    else if (!strcmp(key, "ArrowRight")) c = (!shift && lo != hi) ? hi : utf8_next(c);
    else if (!strcmp(key, "Home")) c = 0;
    else c = g_tb.len;
    g_tb.sel_end = c;
    if (!shift) g_tb.sel_start = c;
    tb_changed();
    return true;
  }
  if (ctrl && (!strcmp(key, "a") || !strcmp(key, "A"))) {
    g_tb.sel_start = 0, g_tb.sel_end = g_tb.len;
    tb_changed();
    return true;
  }
  if (ctrl && (!strcmp(key, "c") || !strcmp(key, "x"))) {
    if (hi > lo) {
      char* s = malloc(hi - lo + 1);
      memcpy(s, g_tb.text + lo, hi - lo);
      s[hi - lo] = 0;
      host_set_clipboard(s);
      free(s);
      if (key[0] == 'x') {
        tb_replace_selection("", 0);
        tb_changed();
      }
    }
    return true;
  }
  if (ctrl && !strcmp(key, "v")) {
    char* s = host_get_clipboard();
    if (s) {
      if (!g_tb.multiline)
        for (char* p = s; *p; p++)
          if (*p == '\n' || *p == '\r') *p = ' ';
      tb_replace_selection(s, strlen(s));
      free(s);
      tb_changed();
    }
    return true;
  }
  return false;
}
