// The window (--window): SDL2 for the window, keyboard, mouse, gamepads, clipboard and sound. GL goes through
// EGL on the window's native handle (gl.c). Events become the browser's DOM events (input.c).
//
// Sound: the page's ScriptProcessor asks the engine to mix a block (FMOD_JS_MixFunction) and copies it out
// (audio_script_output). Here the main loop tops SDL's queue up the same way.
#include "host.h"
#include "input.h"
#include <SDL2/SDL.h>
#include <SDL2/SDL_syswm.h>
#include <pthread.h>

static SDL_Window* g_win;
static bool g_window_mode;
static void* g_native_window;
static void* g_native_display;
static bool g_locked;
static int g_buttons;  // DOM buttons mask
static SDL_GameController* g_pads[4];

void gl_window_resized(int w, int h);

// ---- window ----
bool window_open(const char* title, int w, int h) {
#ifndef _WIN32
  SDL_SetHint(SDL_HINT_VIDEODRIVER, "x11");  // EGL on an X11 window (XWayland on Wayland desktops)
#endif
  SDL_SetHint(SDL_HINT_MOUSE_RELATIVE_MODE_WARP, "0");
  if (SDL_Init(SDL_INIT_VIDEO | SDL_INIT_GAMECONTROLLER | SDL_INIT_AUDIO) != 0) {
    host_log("[window] SDL_Init: %s", SDL_GetError());
    return false;
  }
  g_win = SDL_CreateWindow(title, SDL_WINDOWPOS_CENTERED, SDL_WINDOWPOS_CENTERED, w, h,
                           SDL_WINDOW_RESIZABLE | SDL_WINDOW_ALLOW_HIGHDPI);
  if (!g_win) {
    host_log("[window] SDL_CreateWindow: %s", SDL_GetError());
    return false;
  }
  SDL_SysWMinfo info;
  SDL_VERSION(&info.version);
  if (!SDL_GetWindowWMInfo(g_win, &info)) {
    host_log("[window] no native window: %s", SDL_GetError());
    return false;
  }
#if defined(_WIN32)
  g_native_window = info.info.win.window;
#else
  if (info.subsystem == SDL_SYSWM_X11) {
    g_native_display = info.info.x11.display;
    g_native_window = (void*)(uintptr_t)info.info.x11.window;
  }
#endif
  if (!g_native_window) {
    host_log("[window] unsupported window system");
    return false;
  }
  g_window_mode = true;
  SDL_StartTextInput();
  SDL_StopTextInput();
  return true;
}

void* host_native_display(void) { return g_native_display; }
void* host_native_window(void) { return g_native_window; }
bool host_window_size(int* w, int* h) {
  if (!g_win) return false;
  SDL_GetWindowSize(g_win, w, h);
  return true;
}
double host_pixel_ratio(void) {
  if (!g_win) return 1.0;
  int w, h, pw, ph;
  SDL_GetWindowSize(g_win, &w, &h);
  SDL_GL_GetDrawableSize(g_win, &pw, &ph);
  return w > 0 && pw > 0 ? (double)pw / w : 1.0;
}

bool host_pointer_lock(bool on) {
  if (!g_win) return false;
  g_locked = on;
  return SDL_SetRelativeMouseMode(on ? SDL_TRUE : SDL_FALSE) == 0;
}

bool host_window_focused(void) { return g_win && (SDL_GetWindowFlags(g_win) & SDL_WINDOW_INPUT_FOCUS); }

void host_toggle_fullscreen(void) {
  if (!g_win) return;
  bool fs = SDL_GetWindowFlags(g_win) & SDL_WINDOW_FULLSCREEN_DESKTOP;
  SDL_SetWindowFullscreen(g_win, fs ? 0 : SDL_WINDOW_FULLSCREEN_DESKTOP);
}

// The engine turns the text box on and off from its own threads; SDL's text input (the IME) belongs to the
// window's thread, so pump() applies the latest request there.
static struct {
  pthread_mutex_t lock;
  bool pending, on, applied_on;
  SDL_Rect rect;
} g_ti = {PTHREAD_MUTEX_INITIALIZER};

void host_text_input(bool on, float x, float y, float w, float h) {
  if (!g_win) return;
  pthread_mutex_lock(&g_ti.lock);
  g_ti.pending = true, g_ti.on = on;
  if (on) g_ti.rect = (SDL_Rect){(int)x, (int)y, (int)w, (int)h};
  pthread_mutex_unlock(&g_ti.lock);
}

static void focus_event(int ev);

static void apply_text_input(void) {
  pthread_mutex_lock(&g_ti.lock);
  bool pending = g_ti.pending, on = g_ti.on, was = g_ti.applied_on;
  SDL_Rect r = g_ti.rect;
  g_ti.pending = false, g_ti.applied_on = on;
  pthread_mutex_unlock(&g_ti.lock);
  if (!pending) return;
  if (on) {
    SDL_SetTextInputRect(&r);
    SDL_StartTextInput();
  } else {
    SDL_StopTextInput();
    // In the browser the page's text field gives focus back to the game when it closes (after Enter sends a
    // chat message). Without this the engine stops taking keys, "/" included, until the next click.
    if (was && (SDL_GetWindowFlags(g_win) & SDL_WINDOW_INPUT_FOCUS)) focus_event(EV_FOCUS);
  }
}

void host_set_clipboard(const char* s) {
  if (g_win) SDL_SetClipboardText(s);
}
char* host_get_clipboard(void) {
  if (!g_win || !SDL_HasClipboardText()) return NULL;
  char* s = SDL_GetClipboardText();
  char* r = strdup(s ? s : "");
  SDL_free(s);
  return r;
}

void host_open_url(const char* url) {
  host_log("open url: %s", url);
  if (g_win) SDL_OpenURL(url);
}

// ---- keys: SDL scancode -> DOM code, keyCode ----
typedef struct { SDL_Scancode sc; const char* code; uint32_t key_code; const char* key; } KeyMap;
static const KeyMap g_keys[] = {
    {SDL_SCANCODE_A, "KeyA", 65, 0}, {SDL_SCANCODE_B, "KeyB", 66, 0}, {SDL_SCANCODE_C, "KeyC", 67, 0},
    {SDL_SCANCODE_D, "KeyD", 68, 0}, {SDL_SCANCODE_E, "KeyE", 69, 0}, {SDL_SCANCODE_F, "KeyF", 70, 0},
    {SDL_SCANCODE_G, "KeyG", 71, 0}, {SDL_SCANCODE_H, "KeyH", 72, 0}, {SDL_SCANCODE_I, "KeyI", 73, 0},
    {SDL_SCANCODE_J, "KeyJ", 74, 0}, {SDL_SCANCODE_K, "KeyK", 75, 0}, {SDL_SCANCODE_L, "KeyL", 76, 0},
    {SDL_SCANCODE_M, "KeyM", 77, 0}, {SDL_SCANCODE_N, "KeyN", 78, 0}, {SDL_SCANCODE_O, "KeyO", 79, 0},
    {SDL_SCANCODE_P, "KeyP", 80, 0}, {SDL_SCANCODE_Q, "KeyQ", 81, 0}, {SDL_SCANCODE_R, "KeyR", 82, 0},
    {SDL_SCANCODE_S, "KeyS", 83, 0}, {SDL_SCANCODE_T, "KeyT", 84, 0}, {SDL_SCANCODE_U, "KeyU", 85, 0},
    {SDL_SCANCODE_V, "KeyV", 86, 0}, {SDL_SCANCODE_W, "KeyW", 87, 0}, {SDL_SCANCODE_X, "KeyX", 88, 0},
    {SDL_SCANCODE_Y, "KeyY", 89, 0}, {SDL_SCANCODE_Z, "KeyZ", 90, 0},
    {SDL_SCANCODE_1, "Digit1", 49, 0}, {SDL_SCANCODE_2, "Digit2", 50, 0}, {SDL_SCANCODE_3, "Digit3", 51, 0},
    {SDL_SCANCODE_4, "Digit4", 52, 0}, {SDL_SCANCODE_5, "Digit5", 53, 0}, {SDL_SCANCODE_6, "Digit6", 54, 0},
    {SDL_SCANCODE_7, "Digit7", 55, 0}, {SDL_SCANCODE_8, "Digit8", 56, 0}, {SDL_SCANCODE_9, "Digit9", 57, 0},
    {SDL_SCANCODE_0, "Digit0", 48, 0},
    {SDL_SCANCODE_RETURN, "Enter", 13, "Enter"}, {SDL_SCANCODE_ESCAPE, "Escape", 27, "Escape"},
    {SDL_SCANCODE_BACKSPACE, "Backspace", 8, "Backspace"}, {SDL_SCANCODE_TAB, "Tab", 9, "Tab"},
    {SDL_SCANCODE_SPACE, "Space", 32, " "}, {SDL_SCANCODE_MINUS, "Minus", 189, 0},
    {SDL_SCANCODE_EQUALS, "Equal", 187, 0}, {SDL_SCANCODE_LEFTBRACKET, "BracketLeft", 219, 0},
    {SDL_SCANCODE_RIGHTBRACKET, "BracketRight", 221, 0}, {SDL_SCANCODE_BACKSLASH, "Backslash", 220, 0},
    {SDL_SCANCODE_SEMICOLON, "Semicolon", 186, 0}, {SDL_SCANCODE_APOSTROPHE, "Quote", 222, 0},
    {SDL_SCANCODE_GRAVE, "Backquote", 192, 0}, {SDL_SCANCODE_COMMA, "Comma", 188, 0},
    {SDL_SCANCODE_PERIOD, "Period", 190, 0}, {SDL_SCANCODE_SLASH, "Slash", 191, 0},
    {SDL_SCANCODE_CAPSLOCK, "CapsLock", 20, "CapsLock"},
    {SDL_SCANCODE_F1, "F1", 112, "F1"}, {SDL_SCANCODE_F2, "F2", 113, "F2"}, {SDL_SCANCODE_F3, "F3", 114, "F3"},
    {SDL_SCANCODE_F4, "F4", 115, "F4"}, {SDL_SCANCODE_F5, "F5", 116, "F5"}, {SDL_SCANCODE_F6, "F6", 117, "F6"},
    {SDL_SCANCODE_F7, "F7", 118, "F7"}, {SDL_SCANCODE_F8, "F8", 119, "F8"}, {SDL_SCANCODE_F9, "F9", 120, "F9"},
    {SDL_SCANCODE_F10, "F10", 121, "F10"}, {SDL_SCANCODE_F11, "F11", 122, "F11"}, {SDL_SCANCODE_F12, "F12", 123, "F12"},
    {SDL_SCANCODE_PRINTSCREEN, "PrintScreen", 44, "PrintScreen"}, {SDL_SCANCODE_SCROLLLOCK, "ScrollLock", 145, "ScrollLock"},
    {SDL_SCANCODE_PAUSE, "Pause", 19, "Pause"}, {SDL_SCANCODE_INSERT, "Insert", 45, "Insert"},
    {SDL_SCANCODE_HOME, "Home", 36, "Home"}, {SDL_SCANCODE_PAGEUP, "PageUp", 33, "PageUp"},
    {SDL_SCANCODE_DELETE, "Delete", 46, "Delete"}, {SDL_SCANCODE_END, "End", 35, "End"},
    {SDL_SCANCODE_PAGEDOWN, "PageDown", 34, "PageDown"}, {SDL_SCANCODE_RIGHT, "ArrowRight", 39, "ArrowRight"},
    {SDL_SCANCODE_LEFT, "ArrowLeft", 37, "ArrowLeft"}, {SDL_SCANCODE_DOWN, "ArrowDown", 40, "ArrowDown"},
    {SDL_SCANCODE_UP, "ArrowUp", 38, "ArrowUp"}, {SDL_SCANCODE_NUMLOCKCLEAR, "NumLock", 144, "NumLock"},
    {SDL_SCANCODE_KP_DIVIDE, "NumpadDivide", 111, "/"}, {SDL_SCANCODE_KP_MULTIPLY, "NumpadMultiply", 106, "*"},
    {SDL_SCANCODE_KP_MINUS, "NumpadSubtract", 109, "-"}, {SDL_SCANCODE_KP_PLUS, "NumpadAdd", 107, "+"},
    {SDL_SCANCODE_KP_ENTER, "NumpadEnter", 13, "Enter"}, {SDL_SCANCODE_KP_1, "Numpad1", 97, "1"},
    {SDL_SCANCODE_KP_2, "Numpad2", 98, "2"}, {SDL_SCANCODE_KP_3, "Numpad3", 99, "3"}, {SDL_SCANCODE_KP_4, "Numpad4", 100, "4"},
    {SDL_SCANCODE_KP_5, "Numpad5", 101, "5"}, {SDL_SCANCODE_KP_6, "Numpad6", 102, "6"}, {SDL_SCANCODE_KP_7, "Numpad7", 103, "7"},
    {SDL_SCANCODE_KP_8, "Numpad8", 104, "8"}, {SDL_SCANCODE_KP_9, "Numpad9", 105, "9"}, {SDL_SCANCODE_KP_0, "Numpad0", 96, "0"},
    {SDL_SCANCODE_KP_PERIOD, "NumpadDecimal", 110, "."}, {SDL_SCANCODE_APPLICATION, "ContextMenu", 93, "ContextMenu"},
    {SDL_SCANCODE_LCTRL, "ControlLeft", 17, "Control"}, {SDL_SCANCODE_LSHIFT, "ShiftLeft", 16, "Shift"},
    {SDL_SCANCODE_LALT, "AltLeft", 18, "Alt"}, {SDL_SCANCODE_LGUI, "MetaLeft", 91, "Meta"},
    {SDL_SCANCODE_RCTRL, "ControlRight", 17, "Control"}, {SDL_SCANCODE_RSHIFT, "ShiftRight", 16, "Shift"},
    {SDL_SCANCODE_RALT, "AltRight", 18, "Alt"}, {SDL_SCANCODE_RGUI, "MetaRight", 92, "Meta"},
};

// What a US layout prints with Shift (KeyboardEvent.key)
static char shifted(char c) {
  static const char a[] = "1234567890-=[]\\;',./`", b[] = "!@#$%^&*()_+{}|:\"<>?~";
  const char* p = strchr(a, c);
  if (p && c) return b[p - a];
  if (c >= 'a' && c <= 'z') return (char)(c - 32);
  return c;
}

static void key_event(const SDL_KeyboardEvent* e, bool down) {
  const KeyMap* m = NULL;
  for (size_t i = 0; i < sizeof g_keys / sizeof *g_keys; i++)
    if (g_keys[i].sc == e->keysym.scancode) m = &g_keys[i];
  if (!m) return;
  SDL_Keymod mod = e->keysym.mod;
  KeyInfo k = {0};
  k.code = m->code;
  k.key_code = m->key_code;
  k.ctrl = mod & KMOD_CTRL, k.shift = mod & KMOD_SHIFT, k.alt = mod & KMOD_ALT, k.meta = mod & KMOD_GUI;
  k.repeat = e->repeat;
  k.location = strstr(m->code, "Left") && m->key && strlen(m->key) > 1 ? 1
               : strstr(m->code, "Right") && m->key && strlen(m->key) > 1 ? 2
               : !strncmp(m->code, "Numpad", 6) ? 3 : 0;
  char ch[2] = {0};
  if (m->key) {
    k.key = m->key;
  } else {
    SDL_Keycode kc = e->keysym.sym;  // the layout's character for this key
    ch[0] = kc > 0 && kc < 128 ? (char)kc : '?';
    bool caps = (mod & KMOD_CAPS) && ch[0] >= 'a' && ch[0] <= 'z';
    if (k.shift != caps) ch[0] = shifted(ch[0]);
    k.key = ch;
  }
  // While a text box has focus the keys are the text box's: the engine does not see them, or typing "test" in the
  // chat would also walk the character (the "s"). Escape still goes to the engine (it closes the box). A key that
  // was already down when the box took focus still sends its keyup, so nothing stays held.
  static bool held_by_text[SDL_NUM_SCANCODES];
  SDL_Scancode sc = e->keysym.scancode;
  if (down) {
    bool text = input_text_focused() && sc != SDL_SCANCODE_ESCAPE;
    input_text_key(k.key, k.ctrl || k.meta, k.shift);
    if (text) {
      held_by_text[sc] = true;
      return;
    }
    held_by_text[sc] = false;
  } else if (held_by_text[sc]) {
    held_by_text[sc] = false;
    return;
  }
  int ev = down ? EV_KEYDOWN : EV_KEYUP;
  uint32_t p = input_buffer(ev);
  if (!p) return;
  input_fill_key(p, now_ms(), &k);
  input_dispatch(ev);
  if (down) input_text_key_after(k.key, k.ctrl || k.meta);
}

static void mouse_fill(MouseInfo* m, int x, int y) {
  SDL_Keymod mod = SDL_GetModState();
  m->x = x, m->y = y;
  int wx = 0, wy = 0;
  if (g_win) SDL_GetWindowPosition(g_win, &wx, &wy);
  m->screen_x = wx + x, m->screen_y = wy + y;
  m->buttons = g_buttons;
  m->ctrl = mod & KMOD_CTRL, m->shift = mod & KMOD_SHIFT, m->alt = mod & KMOD_ALT, m->meta = mod & KMOD_GUI;
}

static void send_mouse_event(int ev, const MouseInfo* m) {
  uint32_t p = input_buffer(ev);
  if (!p) return;
  input_fill_mouse(p, now_ms(), m);
  input_dispatch(ev);
}

static int dom_button(int sdl) { return sdl == SDL_BUTTON_LEFT ? 0 : sdl == SDL_BUTTON_MIDDLE ? 1 : sdl == SDL_BUTTON_RIGHT ? 2 : sdl - 1; }
static int dom_mask(int dom) { return dom == 0 ? 1 : dom == 1 ? 4 : dom == 2 ? 2 : 1 << dom; }

static void focus_event(int ev) {
  uint32_t p = input_buffer(ev);
  if (!p) return;
  snprintf((char*)MEM + p, 128, "#window");
  input_dispatch(ev);
}

static void gamepad_event(int ev, int index);

static void pump(void) {
  apply_text_input();
  SDL_Event e;
  while (SDL_PollEvent(&e)) {
    switch (e.type) {
      case SDL_QUIT:
        host_log("[window] closed");
        host_pgo_save();
        fflush(stdout);
        _Exit(0);
      case SDL_WINDOWEVENT:
        if (e.window.event == SDL_WINDOWEVENT_SIZE_CHANGED) {
          int pw, ph;
          SDL_GL_GetDrawableSize(g_win, &pw, &ph);
          gl_window_resized(pw, ph);
        } else if (e.window.event == SDL_WINDOWEVENT_FOCUS_GAINED) {
          host_log("[window] focus gained");
          focus_event(EV_FOCUS);
        } else if (e.window.event == SDL_WINDOWEVENT_FOCUS_LOST) {
          host_log("[window] focus lost");
          g_buttons = 0;
          focus_event(EV_BLUR);
        } else if (e.window.event == SDL_WINDOWEVENT_ENTER || e.window.event == SDL_WINDOWEVENT_LEAVE) {
          int x, y;
          SDL_GetMouseState(&x, &y);
          MouseInfo m = {0};
          mouse_fill(&m, x, y);
          send_mouse_event(e.window.event == SDL_WINDOWEVENT_ENTER ? EV_MOUSEENTER : EV_MOUSELEAVE, &m);
        }
        break;
      case SDL_KEYDOWN:
      case SDL_KEYUP:
        key_event(&e.key, e.type == SDL_KEYDOWN);
        break;
      case SDL_TEXTINPUT:
        input_text_typed(e.text.text);
        break;
      case SDL_MOUSEMOTION: {
        MouseInfo m = {0};
        mouse_fill(&m, e.motion.x, e.motion.y);
        m.dx = e.motion.xrel, m.dy = e.motion.yrel;
        send_mouse_event(EV_MOUSEMOVE, &m);
        break;
      }
      case SDL_MOUSEBUTTONDOWN:
      case SDL_MOUSEBUTTONUP: {
        int b = dom_button(e.button.button);
        if (e.type == SDL_MOUSEBUTTONDOWN) {
          g_buttons |= dom_mask(b);
          if (b == 0) input_text_mouse_down(e.button.x, e.button.y);
        }
        else g_buttons &= ~dom_mask(b);
        MouseInfo m = {0};
        mouse_fill(&m, e.button.x, e.button.y);
        m.button = b;
        send_mouse_event(e.type == SDL_MOUSEBUTTONDOWN ? EV_MOUSEDOWN : EV_MOUSEUP, &m);
        break;
      }
      case SDL_MOUSEWHEEL: {
        uint32_t p = input_buffer(EV_WHEEL);
        if (!p) break;
        int x, y;
        SDL_GetMouseState(&x, &y);
        MouseInfo m = {0};
        mouse_fill(&m, x, y);
        input_fill_mouse(p, now_ms(), &m);
        // DOM_DELTA_PIXEL, about 100 px per notch as browsers report; DOM y grows downwards
        float dx = e.wheel.preciseX, dy = e.wheel.preciseY;
        if (e.wheel.direction == SDL_MOUSEWHEEL_FLIPPED) dx = -dx, dy = -dy;
        wrf64(p + 64, dx * 100.0);
        wrf64(p + 72, -dy * 100.0);
        wrf64(p + 80, 0);
        wr32(p + 88, 0);
        input_dispatch(EV_WHEEL);
        break;
      }
      case SDL_CONTROLLERDEVICEADDED:
        for (int i = 0; i < 4; i++)
          if (!g_pads[i]) {
            g_pads[i] = SDL_GameControllerOpen(e.cdevice.which);
            if (g_pads[i]) gamepad_event(EV_GAMEPADCONNECTED, i);
            break;
          }
        break;
      case SDL_CONTROLLERDEVICEREMOVED:
        for (int i = 0; i < 4; i++)
          if (g_pads[i] && SDL_JoystickInstanceID(SDL_GameControllerGetJoystick(g_pads[i])) == e.cdevice.which) {
            SDL_GameControllerClose(g_pads[i]);
            g_pads[i] = NULL;
            gamepad_event(EV_GAMEPADDISCONNECTED, i);
          }
        break;
    }
  }
}

// ---- gamepads, in the browser's "standard" mapping ----
static void pad_info(int i, GamepadInfo* g) {
  memset(g, 0, sizeof *g);
  SDL_GameController* c = g_pads[i];
  g->index = i;
  g->timestamp = now_ms();
  g->connected = c != NULL;
  snprintf(g->mapping, sizeof g->mapping, "standard");
  if (!c) return;
  snprintf(g->id, sizeof g->id, "%s", SDL_GameControllerName(c) ? SDL_GameControllerName(c) : "Gamepad");
  static const SDL_GameControllerButton b[] = {
      SDL_CONTROLLER_BUTTON_A, SDL_CONTROLLER_BUTTON_B, SDL_CONTROLLER_BUTTON_X, SDL_CONTROLLER_BUTTON_Y,
      SDL_CONTROLLER_BUTTON_LEFTSHOULDER, SDL_CONTROLLER_BUTTON_RIGHTSHOULDER, SDL_CONTROLLER_BUTTON_INVALID,
      SDL_CONTROLLER_BUTTON_INVALID, SDL_CONTROLLER_BUTTON_BACK, SDL_CONTROLLER_BUTTON_START,
      SDL_CONTROLLER_BUTTON_LEFTSTICK, SDL_CONTROLLER_BUTTON_RIGHTSTICK, SDL_CONTROLLER_BUTTON_DPAD_UP,
      SDL_CONTROLLER_BUTTON_DPAD_DOWN, SDL_CONTROLLER_BUTTON_DPAD_LEFT, SDL_CONTROLLER_BUTTON_DPAD_RIGHT,
      SDL_CONTROLLER_BUTTON_GUIDE};
  g->nbuttons = 17;
  for (int k = 0; k < 17; k++) g->buttons[k] = b[k] == SDL_CONTROLLER_BUTTON_INVALID ? 0 : SDL_GameControllerGetButton(c, b[k]);
  g->buttons[6] = SDL_GameControllerGetAxis(c, SDL_CONTROLLER_AXIS_TRIGGERLEFT) / 32767.0;
  g->buttons[7] = SDL_GameControllerGetAxis(c, SDL_CONTROLLER_AXIS_TRIGGERRIGHT) / 32767.0;
  g->naxes = 4;
  g->axes[0] = SDL_GameControllerGetAxis(c, SDL_CONTROLLER_AXIS_LEFTX) / 32767.0;
  g->axes[1] = SDL_GameControllerGetAxis(c, SDL_CONTROLLER_AXIS_LEFTY) / 32767.0;
  g->axes[2] = SDL_GameControllerGetAxis(c, SDL_CONTROLLER_AXIS_RIGHTX) / 32767.0;
  g->axes[3] = SDL_GameControllerGetAxis(c, SDL_CONTROLLER_AXIS_RIGHTY) / 32767.0;
}

int host_gamepad_sample(GamepadInfo* pads, int max) {
  if (!g_win) return 0;
  SDL_GameControllerUpdate();
  int n = 0;
  for (int i = 0; i < 4 && i < max; i++) {
    pad_info(i, &pads[i]);
    if (g_pads[i]) n = i + 1;
  }
  return n;
}

static void gamepad_event(int ev, int index) {
  uint32_t p = input_buffer(ev);
  if (!p) return;
  GamepadInfo g;
  pad_info(index, &g);
  input_fill_gamepad(p, &g);
  input_dispatch(ev);
}

// ---- sound ----
static SDL_AudioDeviceID g_audio;
static int g_channels = 2, g_block = 1024;
static bool g_audio_running, g_audio_connected, g_mixing;
static float* g_mix;  // one block, interleaved
static HostThread* g_audio_thread;

double audio_sample_rate(void) { return 48000; }

double audio_script_create(void) {
  if (!g_window_mode) return 48000;  // headless: no device; the engine still mixes nothing
  SDL_AudioSpec want = {0}, have;
  want.freq = 48000;
  want.format = AUDIO_F32SYS;
  want.channels = 2;
  want.samples = 1024;
  g_audio = SDL_OpenAudioDevice(NULL, 0, &want, &have, 0);
  if (!g_audio) {
    host_log("[audio] no device: %s", SDL_GetError());
    return 0;
  }
  return have.freq;
}

void audio_script_node(int channels, int frames) {
  g_channels = channels > 0 ? channels : 2;
  g_block = frames > 0 ? frames : 1024;
  free(g_mix);
  g_mix = calloc((size_t)g_channels * g_block, sizeof(float));
}

void audio_script_output(uint32_t src, int offset, int frames, int channels) {
  if (!g_mix || channels != g_channels || offset + frames > g_block) return;
  memcpy(g_mix + (size_t)offset * channels, MEM + src, (size_t)frames * channels * sizeof(float));
}

static void mix_call(HostThread* t, void* arg) {
  (void)arg;
  memset(g_mix, 0, (size_t)g_channels * g_block * sizeof(float));
  w2c_rbxclient_FMOD_JS_MixFunction(&t->inst, (u32)g_block);
}

static void mix_done(HostThread* t, void* arg) {
  (void)t, (void)arg;
  g_mixing = false;
  if (g_audio && g_mix) {
    if (g_channels == 2) {
      SDL_QueueAudio(g_audio, g_mix, (Uint32)(g_block * 2 * sizeof(float)));
    } else {  // fold to the device's stereo
      float* st = malloc((size_t)g_block * 2 * sizeof(float));
      for (int i = 0; i < g_block; i++) st[2 * i] = st[2 * i + 1] = g_mix[(size_t)i * g_channels];
      SDL_QueueAudio(g_audio, st, (Uint32)(g_block * 2 * sizeof(float)));
      free(st);
    }
  }
}

static void audio_tick(HostThread* t, void* arg) {
  (void)arg;
  if (!g_audio_connected) return;
  if (g_audio_running && !g_mixing && g_mix && SDL_GetQueuedAudioSize(g_audio) < (Uint32)(g_block * 2 * sizeof(float) * 3)) {
    g_mixing = true;
    async_call_then(t, mix_call, NULL, mix_done, NULL);
  }
  loop_timer(t, 5, audio_tick, NULL);
}

void audio_script_connect(void) {
  if (!g_audio || g_audio_connected) return;
  g_audio_connected = true;
  g_audio_thread = g_main;
  loop_timer(g_audio_thread, 5, audio_tick, NULL);
}
void audio_script_disconnect(void) { g_audio_connected = false; }
void audio_set_running(int on) {
  g_audio_running = on != 0;
  if (g_audio) SDL_PauseAudioDevice(g_audio, on ? 0 : 1);
}

// ---- each frame ----
void host_frame_begin(HostThread* t) {
  (void)t;
  if (g_win) pump();
}

// Events also arrive between frames (before the engine starts its loop).
static void idle_pump(HostThread* t, void* arg) {
  (void)arg;
  if (g_win) pump();
  loop_timer(t, 16, idle_pump, NULL);
}
void window_start_pump(HostThread* t) {
  if (g_win) loop_timer(t, 16, idle_pump, NULL);
}
