// What the compiler's setjmp / longjmp code calls: which setjmp calls of the
// running function are open (a table on the heap), and the throw itself.
#include <stdint.h>
#include <stdlib.h>

typedef struct { uintptr_t id; uint32_t label; } Entry;
static uintptr_t last;
static uint32_t second;
void setTempRet0(uint32_t v) { second = v; }
uint32_t getTempRet0(void) { return second; }

Entry* saveSetjmp(uintptr_t* env, uint32_t label, Entry* table, uint32_t size) {
  *env = ++last;
  uint32_t i = 0;
  while (i < size && table[i].id) i++;
  if (i >= size) { size *= 2; table = (Entry*)realloc(table, sizeof(Entry) * (size + 1)); if (!table) __builtin_trap(); }
  table[i].id = last; table[i].label = label;
  table[i + 1].id = 0;
  second = size;
  return table;
}
uint32_t testSetjmp(uintptr_t id, Entry* table, uint32_t size) {
  for (uint32_t i = 0; i < size && table[i].id; i++) if (table[i].id == id) return table[i].label;
  return 0;
}
static struct { void* env; int val; } thrown;
void __wasm_longjmp(void* env, int val) {
  thrown.env = env; thrown.val = val ? val : 1;
  __builtin_wasm_throw(1, &thrown); // 1: the C longjmp tag
}

// Only `new` running out of memory throws a C++ exception here: stop instead.
void* __cxa_allocate_exception(size_t n) { (void)n; __builtin_trap(); }
void __cxa_throw(void* a, void* b, void* c) { (void)a; (void)b; (void)c; __builtin_trap(); }
// Luau seeds its random numbers with it.
#include <time.h>
clock_t clock(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return (clock_t)(t.tv_sec * 1000000000LL + t.tv_nsec); }
