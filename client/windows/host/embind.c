// embind: the engine registers its JS-callable functions (set_roblox_base_url, set_place_id, ...) and the
// types of their arguments at startup. The host keeps the table and calls them by name.
#include "host.h"
#include <pthread.h>
#include "embind.h"

#define T (self->t)

enum { K_VOID = 1, K_BOOL, K_INT, K_BIGINT, K_FLOAT, K_STRING, K_WSTRING, K_EMVAL, K_VIEW };
typedef struct { uint32_t raw; int kind; uint32_t size; bool is_signed; char name[48]; } EmType;
typedef struct {
  char name[96];
  uint32_t argc;   // with the return type first
  uint32_t types[24];
  char sig[32];
  uint32_t invoker, fn;
} EmFunc;

static EmType g_types[64];
static int g_ntypes;
static EmFunc g_funcs[256];
static int g_nfuncs;

static pthread_mutex_t g_lock = PTHREAD_MUTEX_INITIALIZER;

// Every thread's instance registers the same types and functions (_embind_initialize_bindings); the first wins.
static void add_type(uint32_t raw, int kind, uint32_t size, bool is_signed, const char* name) {
  pthread_mutex_lock(&g_lock);
  for (int i = 0; i < g_ntypes; i++)
    if (g_types[i].raw == raw) {
      pthread_mutex_unlock(&g_lock);
      return;
    }
  if (g_ntypes == 64) {
    pthread_mutex_unlock(&g_lock);
    return;
  }
  EmType* t = &g_types[g_ntypes++];
  t->raw = raw;
  t->kind = kind;
  t->size = size;
  t->is_signed = is_signed;
  snprintf(t->name, sizeof t->name, "%s", name);
  pthread_mutex_unlock(&g_lock);
}
static const EmType* find_type(uint32_t raw) {
  for (int i = 0; i < g_ntypes; i++)
    if (g_types[i].raw == raw) return &g_types[i];
  return NULL;
}

void w2c_env_0x5Fembind_register_void(struct w2c_env* self, u32 raw, u32 name) { (void)self; add_type(raw, K_VOID, 0, false, cstr(name)); }
void w2c_env_0x5Fembind_register_bool(struct w2c_env* self, u32 raw, u32 name, u32 t, u32 f) {
  (void)self; (void)t; (void)f;
  add_type(raw, K_BOOL, 1, false, cstr(name));
}
void w2c_env_0x5Fembind_register_integer(struct w2c_env* self, u32 raw, u32 name, u32 size, u32 min, u32 max) {
  (void)self; (void)max;
  add_type(raw, K_INT, size, min != 0, cstr(name));
}
void w2c_env_0x5Fembind_register_bigint(struct w2c_env* self, u32 raw, u32 name, u32 size, u64 min, u64 max) {
  (void)self; (void)max;
  add_type(raw, K_BIGINT, size, min != 0, cstr(name));
}
void w2c_env_0x5Fembind_register_float(struct w2c_env* self, u32 raw, u32 name, u32 size) { (void)self; add_type(raw, K_FLOAT, size, true, cstr(name)); }
void w2c_env_0x5Fembind_register_std_string(struct w2c_env* self, u32 raw, u32 name) { (void)self; add_type(raw, K_STRING, 0, false, cstr(name)); }
void w2c_env_0x5Fembind_register_std_wstring(struct w2c_env* self, u32 raw, u32 size, u32 name) { (void)self; add_type(raw, K_WSTRING, size, false, cstr(name)); }
void w2c_env_0x5Fembind_register_emval(struct w2c_env* self, u32 raw) { (void)self; add_type(raw, K_EMVAL, 0, false, "emscripten::val"); }
void w2c_env_0x5Fembind_register_memory_view(struct w2c_env* self, u32 raw, u32 index, u32 name) { (void)self; add_type(raw, K_VIEW, index, false, cstr(name)); }

void w2c_env_0x5Fembind_register_function(struct w2c_env* self, u32 name, u32 argc, u32 types, u32 sig, u32 invoker,
                                          u32 fn, u32 is_async, u32 nonnull) {
  (void)self; (void)is_async; (void)nonnull;
  pthread_mutex_lock(&g_lock);
  for (int i = 0; i < g_nfuncs; i++)
    if (!strcmp(g_funcs[i].name, cstr(name))) {
      pthread_mutex_unlock(&g_lock);
      return;
    }
  if (g_nfuncs == 256) {
    pthread_mutex_unlock(&g_lock);
    return;
  }
  EmFunc* f = &g_funcs[g_nfuncs];
  snprintf(f->name, sizeof f->name, "%s", cstr(name));
  f->argc = argc > 24 ? 24 : argc;
  for (uint32_t i = 0; i < f->argc; i++) f->types[i] = rd32(types + 4 * i);
  snprintf(f->sig, sizeof f->sig, "%s", cstr(sig));
  f->invoker = invoker;
  f->fn = fn;
  g_nfuncs++;
  pthread_mutex_unlock(&g_lock);
  if (g_verbose) host_log("[embind] %s %s", f->name, f->sig);
}

uint32_t embind_std_string(HostThread* t, const char* s, size_t n) {
  uint32_t p = wasm_malloc(t, (uint32_t)(4 + n + 1));
  wr32(p, (uint32_t)n);
  memcpy(MEM + p + 4, s, n);
  MEM[p + 4 + n] = 0;
  return p;
}

// Calls the invoker by its wasm signature: 'v' void, 'i'/'p' i32, 'j' i64, 'f' f32, 'd' f64. The first
// parameter is always the function pointer.
typedef union { uint32_t i; uint64_t j; float f; double d; } Wire;
static Wire invoke(HostThread* t, const EmFunc* f, const Wire* a, int n) {
  const wasm_rt_funcref_t* e = table_entry(t, f->invoker);
  void* in = e->module_instance;
  Wire r = {0};
  const char* s = f->sig;
  // common shapes: all-i32 parameters
  bool all32 = true;
  for (int i = 1; s[i]; i++)
    if (s[i] != 'i' && s[i] != 'p') all32 = false;
  if (all32 && (s[0] == 'v' || s[0] == 'i' || s[0] == 'p')) {
    uint32_t x[8] = {0};
    for (int i = 0; i < n && i < 7; i++) x[i + 1] = a[i].i;
    x[0] = f->fn;
    int np = (int)strlen(s) - 1;
    switch (np) {
      case 1: if (s[0] == 'v') ((void (*)(void*, u32))e->func)(in, x[0]); else r.i = ((u32 (*)(void*, u32))e->func)(in, x[0]); break;
      case 2: if (s[0] == 'v') ((void (*)(void*, u32, u32))e->func)(in, x[0], x[1]); else r.i = ((u32 (*)(void*, u32, u32))e->func)(in, x[0], x[1]); break;
      case 3: if (s[0] == 'v') ((void (*)(void*, u32, u32, u32))e->func)(in, x[0], x[1], x[2]); else r.i = ((u32 (*)(void*, u32, u32, u32))e->func)(in, x[0], x[1], x[2]); break;
      case 4: if (s[0] == 'v') ((void (*)(void*, u32, u32, u32, u32))e->func)(in, x[0], x[1], x[2], x[3]); else r.i = ((u32 (*)(void*, u32, u32, u32, u32))e->func)(in, x[0], x[1], x[2], x[3]); break;
      case 5: if (s[0] == 'v') ((void (*)(void*, u32, u32, u32, u32, u32))e->func)(in, x[0], x[1], x[2], x[3], x[4]); else r.i = ((u32 (*)(void*, u32, u32, u32, u32, u32))e->func)(in, x[0], x[1], x[2], x[3], x[4]); break;
      case 6: if (s[0] == 'v') ((void (*)(void*, u32, u32, u32, u32, u32, u32))e->func)(in, x[0], x[1], x[2], x[3], x[4], x[5]); else r.i = ((u32 (*)(void*, u32, u32, u32, u32, u32, u32))e->func)(in, x[0], x[1], x[2], x[3], x[4], x[5]); break;
      case 7: if (s[0] == 'v') ((void (*)(void*, u32, u32, u32, u32, u32, u32, u32))e->func)(in, x[0], x[1], x[2], x[3], x[4], x[5], x[6]); else r.i = ((u32 (*)(void*, u32, u32, u32, u32, u32, u32, u32))e->func)(in, x[0], x[1], x[2], x[3], x[4], x[5], x[6]); break;
      default: host_fatal("embind: %s has signature %s", f->name, s);
    }
    return r;
  }
  // void, i32 parameters then f64 parameters (the RNA callbacks: vpiiippdd and vpidddddddddddddddd)
  int ni = 0, nd = 0;
  bool shape = s[0] == 'v';
  for (int i = 1; s[i] && shape; i++) {
    if ((s[i] == 'i' || s[i] == 'p') && nd == 0) ni++;
    else if (s[i] == 'd') nd++;
    else shape = false;
  }
  if (shape && ni == 6 && nd == 2) {
    ((void (*)(void*, u32, u32, u32, u32, u32, u32, f64, f64))e->func)(in, f->fn, a[0].i, a[1].i, a[2].i, a[3].i,
                                                                      a[4].i, a[5].d, a[6].d);
    return r;
  }
  if (shape && ni == 2 && nd == 16) {
    const Wire* d = a + 1;
    ((void (*)(void*, u32, u32, f64, f64, f64, f64, f64, f64, f64, f64, f64, f64, f64, f64, f64, f64, f64, f64))e->func)(
        in, f->fn, a[0].i, d[0].d, d[1].d, d[2].d, d[3].d, d[4].d, d[5].d, d[6].d, d[7].d, d[8].d, d[9].d, d[10].d,
        d[11].d, d[12].d, d[13].d, d[14].d, d[15].d);
    return r;
  }
  // one non-i32 parameter after the function pointer
  if (!strcmp(s, "vid") || !strcmp(s, "vpd")) { ((void (*)(void*, u32, f64))e->func)(in, f->fn, a[0].d); return r; }
  if (!strcmp(s, "vif") || !strcmp(s, "vpf")) { ((void (*)(void*, u32, f32))e->func)(in, f->fn, a[0].f); return r; }
  if (!strcmp(s, "vij") || !strcmp(s, "vpj")) { ((void (*)(void*, u32, u64))e->func)(in, f->fn, a[0].j); return r; }
  if (!strcmp(s, "di") || !strcmp(s, "dp")) { r.d = ((f64 (*)(void*, u32))e->func)(in, f->fn); return r; }
  if (!strcmp(s, "ji") || !strcmp(s, "jp")) { r.j = ((u64 (*)(void*, u32))e->func)(in, f->fn); return r; }
  host_fatal("embind: %s has signature %s", f->name, s);
}

int embind_callv(HostThread* t, const char* name, int argc, const EmArg* args, EmArg* ret) {
  const EmFunc* f = NULL;
  for (int i = 0; i < g_nfuncs; i++)
    if (!strcmp(g_funcs[i].name, name)) f = &g_funcs[i];
  if (!f) {
    host_log("[embind] no function %s", name);
    return -1;
  }
  if ((int)f->argc - 1 != argc) {
    host_log("[embind] %s takes %u arguments, not %d", name, f->argc - 1, argc);
    return -1;
  }
  Wire w[20] = {0};
  uint32_t strings[20];
  int nstr = 0;
  if (argc > 20) return -1;
  for (int i = 0; i < argc; i++) {
    const EmType* ty = find_type(f->types[i + 1]);
    int kind = ty ? ty->kind : K_INT;
    switch (kind) {
      case K_STRING: {
        const char* s = args[i].s ? args[i].s : "";
        w[i].i = strings[nstr++] = embind_std_string(t, s, args[i].n ? args[i].n : strlen(s));
        break;
      }
      case K_BOOL: w[i].i = args[i].i != 0; break;
      case K_FLOAT: if (ty->size == 4) w[i].f = (float)args[i].d; else w[i].d = args[i].d; break;
      case K_BIGINT: w[i].j = (uint64_t)args[i].i; break;
      default: w[i].i = (uint32_t)args[i].i; break;
    }
  }
  Wire r = invoke(t, f, w, argc);
  for (int i = 0; i < nstr; i++) wasm_free(t, strings[i]);  // as embind's JS side frees them after the call
  if (ret) {
    const EmType* ty = find_type(f->types[0]);
    int kind = ty ? ty->kind : K_VOID;
    memset(ret, 0, sizeof *ret);
    if (kind == K_STRING) {
      uint32_t len = rd32(r.i);
      char* s = malloc(len + 1);
      memcpy(s, MEM + r.i + 4, len);
      s[len] = 0;
      ret->s = s;
      ret->n = len;
      wasm_free(t, r.i);
    } else if (kind == K_FLOAT) ret->d = ty->size == 4 ? r.f : r.d;
    else if (kind == K_BIGINT) ret->i = (int64_t)r.j;
    else ret->i = r.i;
  }
  return 0;
}
