#pragma once
// input.c's side for window.c: event types, the facts of an event, and the text box.
#include <stdbool.h>
#include <stdint.h>

enum {
  EV_KEYDOWN, EV_KEYUP, EV_MOUSEDOWN, EV_MOUSEUP, EV_MOUSEMOVE, EV_MOUSEENTER, EV_MOUSELEAVE, EV_WHEEL,
  EV_FOCUS, EV_BLUR, EV_TOUCHSTART, EV_TOUCHEND, EV_TOUCHMOVE, EV_TOUCHCANCEL, EV_GAMEPADCONNECTED,
  EV_GAMEPADDISCONNECTED, EV_POINTERLOCKERROR, EV_COUNT
};

typedef struct {
  const char* key;   // KeyboardEvent.key ("a", "Shift", "ArrowLeft", ...)
  const char* code;  // KeyboardEvent.code ("KeyA", "ShiftLeft", ...)
  uint32_t key_code, char_code, location;
  bool ctrl, shift, alt, meta, repeat;
} KeyInfo;

typedef struct {
  int x, y, screen_x, screen_y, dx, dy;
  int button, buttons;  // DOM numbering: 0 left, 1 middle, 2 right; buttons: 1 left, 2 right, 4 middle
  bool ctrl, shift, alt, meta;
} MouseInfo;

typedef struct {
  double timestamp;
  int naxes, nbuttons, index;
  double axes[8], buttons[20];
  bool connected;
  char id[64], mapping[16];
} GamepadInfo;

bool input_wants(int ev);
uint32_t input_buffer(int ev);
void input_dispatch(int ev);
void input_fill_key(uint32_t p, double ts, const KeyInfo* k);
void input_fill_mouse(uint32_t p, double ts, const MouseInfo* m);
void input_fill_gamepad(uint32_t p, const GamepadInfo* g);
bool input_text_focused(void);
void input_text_typed(const char* utf8);
bool input_text_key(const char* key, bool ctrl, bool shift);
void input_text_key_after(const char* key, bool ctrl);
void input_text_mouse_down(int x, int y);
