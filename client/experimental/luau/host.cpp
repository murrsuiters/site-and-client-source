// Luau's virtual machine for the light client, and the bridge between the
// games' scripts and the page. The server sends scripts already compiled
// (server/gameserver/script-codec.mjs), so there is no compiler here.
//
// An Instance is a userdata holding its number; what it is lives in JavaScript
// (client/experimental/src/api.js). Vector3 is Luau's own vector, CFrame a userdata; the other
// types are tables with a marked metatable (prelude.luau), which type() and
// typeof() name as Roblox does (build.sh patches them for that).
// Values cross in `io`: a byte for the type, then the value (put / take here,
// Out / In in client/experimental/src/vm.js).
#include "lua.h"
#include "lualib.h"
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <string>

#define EXPORT(name) extern "C" __attribute__((export_name(#name)))
#define IMPORT(name) extern "C" __attribute__((import_module("host"), import_name(#name)))
IMPORT(print) void host_print(const char* text, size_t length);
IMPORT(get) int host_get(unsigned id, const char* key, size_t length, int atom); // -1: error text in io, 0: value in io, 1: an event, 2: a method
IMPORT(set) int host_set(unsigned id, const char* key, size_t length, int atom); // the value is in io; -1: error text, 1: a callback property
IMPORT(call) int host_call(int op, int count); // count values in io; returns how many came back, -1: error text
IMPORT(held) void host_held(unsigned id, int by); // a script has (1) or no longer has (-1) an instance: the page forgets destroyed ones nobody has
IMPORT(source) const char* host_source(unsigned id, size_t* length); // a script's code, in memory from vm_alloc

static size_t used = 0, limit = 256u << 20;
static void* allocate(void*, void* p, size_t before, size_t after) {
  if (after == 0) { used -= before; std::free(p); return nullptr; }
  if (after > before && used - before + after > limit) return nullptr;
  void* q = std::realloc(p, after);
  if (q) used += after - before;
  return q;
}
static void say(const std::string& text) { host_print(text.data(), text.size()); }

// ---- time limit: a script that never yields is stopped once its time is up ----
static double deadline = 0;
static unsigned ticks = 0; // reading the clock is a call into JavaScript: once in 1024 is enough
static void watch(lua_State* L, int gc) {
  if (gc < 0 && (++ticks & 1023) == 0 && deadline > 0 && lua_clock() > deadline) { deadline = lua_clock() + 0.5; luaL_error(L, "Script timeout: exhausted allowed execution time"); }
}

// ---- values ----
enum Tag { NIL, NO, YES, NUMBER, STRING, INSTANCE, VECTOR, CFRAME, COLOR, UDIM2, UDIM, VECTOR2, ENUMITEM, ARRAY, DICT, RANGE, BRICK, NUMBERS, COLORS, RECT, BUFFER, FONT, TAGS };
static const int INST = 1, CF = 2;
static lua_State *mainState = nullptr, *cur = nullptr;
static int metatables[TAGS], enumItem = LUA_NOREF, methodsRef = LUA_NOREF, signalRef = LUA_NOREF, callbackRef = LUA_NOREF, instances = LUA_NOREF, fireRef = LUA_NOREF;
static unsigned char* io = nullptr;
static size_t cap = 0, at = 0;

static void room(size_t n) { if (at + n > cap) { cap = (at + n) * 2; io = static_cast<unsigned char*>(std::realloc(io, cap)); } }
template <class T> static void w(T v) { room(sizeof v); std::memcpy(io + at, &v, sizeof v); at += sizeof v; }
template <class T> static T r() { T v; std::memcpy(&v, io + at, sizeof v); at += sizeof v; return v; }
static void tag(int t) { w<unsigned char>(t); }
static float field(lua_State* L, int i, const char* k) { lua_rawgetfield(L, i, k); float v = float(lua_tonumber(L, -1)); lua_pop(L, 1); return v; }
static void put(lua_State* L, int i, int depth);
static void inner(lua_State* L, int i, const char* k, const char* a, const char* b, const char* c = nullptr) {
  lua_rawgetfield(L, i, k); int t = lua_gettop(L);
  if (lua_istable(L, t)) { w(field(L, t, a)); w(field(L, t, b)); if (c) w(field(L, t, c)); } else { w(0.f); w(0.f); if (c) w(0.f); }
  lua_pop(L, 1);
}
static void putTable(lua_State* L, int i, int depth) {
  int kind = 0;
  if (lua_getmetatable(L, i)) { lua_rawgetfield(L, -1, "__wire"); kind = lua_tointeger(L, -1); lua_pop(L, 2); }
  switch (kind) {
    case COLOR: tag(COLOR); w(field(L, i, "r")); w(field(L, i, "g")); w(field(L, i, "b")); return;
    case UDIM2: tag(UDIM2); inner(L, i, "X", "Scale", "Offset"); inner(L, i, "Y", "Scale", "Offset"); return;
    case UDIM: tag(UDIM); w(field(L, i, "Scale")); w(field(L, i, "Offset")); return;
    case VECTOR2: tag(VECTOR2); w(field(L, i, "X")); w(field(L, i, "Y")); return;
    case RANGE: tag(RANGE); w(field(L, i, "Min")); w(field(L, i, "Max")); return;
    case BRICK: tag(BRICK); w<unsigned>(field(L, i, "Number")); return;
    case RECT: tag(RECT); inner(L, i, "Min", "X", "Y"); inner(L, i, "Max", "X", "Y"); return;
    case ENUMITEM: tag(ENUMITEM); w<unsigned short>(field(L, i, "__index")); w<int>(field(L, i, "Value")); return;
    case FONT: {
      tag(FONT); lua_rawgetfield(L, i, "Family"); size_t n; const char* s = lua_tolstring(L, -1, &n); if (!s) { s = ""; n = 0; }
      w<unsigned>(n); room(n); std::memcpy(io + at, s, n); at += n; lua_pop(L, 1);
      for (const char* k : { "Weight", "Style" }) { lua_rawgetfield(L, i, k); w<unsigned short>(lua_istable(L, -1) ? field(L, lua_gettop(L), "Value") : 0); lua_pop(L, 1); }
      return;
    }
    case NUMBERS: case COLORS: {
      tag(kind); lua_rawgetfield(L, i, "Keypoints"); int t = lua_gettop(L), n = lua_objlen(L, t); w<unsigned>(n);
      for (int k = 1; k <= n; k++) {
        lua_rawgeti(L, t, k); int p = lua_gettop(L); w(field(L, p, "Time"));
        if (kind == NUMBERS) { w(field(L, p, "Value")); w(field(L, p, "Envelope")); } else inner(L, p, "Value", "r", "g", "b");
        lua_pop(L, 1);
      }
      lua_pop(L, 1); return;
    }
  }
  if (depth > 24) luaL_error(L, "tables cannot be cyclic");
  luaL_checkstack(L, 6, "value");
  int n = lua_objlen(L, i);
  if (n > 0) { tag(ARRAY); w<unsigned>(n); for (int k = 1; k <= n; k++) { lua_rawgeti(L, i, k); put(L, lua_gettop(L), depth + 1); lua_pop(L, 1); } return; }
  tag(DICT); size_t head = at; w<unsigned>(0); unsigned count = 0;
  for (lua_pushnil(L); lua_next(L, i); lua_pop(L, 1)) { int top = lua_gettop(L); lua_pushvalue(L, top - 1); put(L, top + 1, depth + 1); lua_pop(L, 1); put(L, top, depth + 1); count++; }
  std::memcpy(io + head, &count, 4);
}
static void put(lua_State* L, int i, int depth = 0) {
  switch (lua_type(L, i)) {
    case LUA_TBOOLEAN: tag(lua_toboolean(L, i) ? YES : NO); return;
    case LUA_TNUMBER: tag(NUMBER); w(lua_tonumber(L, i)); return;
    case LUA_TSTRING: { size_t n; const char* s = lua_tolstring(L, i, &n); tag(STRING); w<unsigned>(n); room(n); std::memcpy(io + at, s, n); at += n; return; }
    case LUA_TVECTOR: { const float* v = lua_tovector(L, i); tag(VECTOR); w(v[0]); w(v[1]); w(v[2]); return; }
    case LUA_TBUFFER: { size_t n; void* b = lua_tobuffer(L, i, &n); tag(BUFFER); w<unsigned>(n); room(n); std::memcpy(io + at, b, n); at += n; return; }
    case LUA_TUSERDATA:
      if (void* u = lua_touserdatatagged(L, i, INST)) { tag(INSTANCE); w(*static_cast<unsigned*>(u)); return; }
      if (void* u = lua_touserdatatagged(L, i, CF)) { tag(CFRAME); room(48); std::memcpy(io + at, u, 48); at += 48; return; }
      break;
    case LUA_TTABLE: putTable(L, i, depth); return;
  }
  tag(NIL);
}

static void pushInstance(lua_State* L, unsigned id) {
  if (!id) { lua_pushnil(L); return; }
  lua_getref(L, instances);
  lua_rawgeti(L, -1, int(id));
  if (lua_isnil(L, -1)) {
    lua_pop(L, 1);
    *static_cast<unsigned*>(lua_newuserdatataggedwithmetatable(L, 4, INST)) = id;
    host_held(id, 1);
    lua_pushvalue(L, -1); lua_rawseti(L, -3, int(id));
  }
  lua_remove(L, -2);
}
static float* pushCFrame(lua_State* L) { return static_cast<float*>(lua_newuserdatataggedwithmetatable(L, 48, CF)); }
static void numbers(lua_State* L, int kind, std::initializer_list<const char*> names) {
  lua_createtable(L, 0, int(names.size()));
  for (const char* k : names) { lua_pushnumber(L, r<float>()); lua_rawsetfield(L, -2, k); }
  if (kind) { lua_getref(L, metatables[kind]); lua_setmetatable(L, -2); }
}
static void take(lua_State* L) {
  luaL_checkstack(L, 8, "value");
  int kind = r<unsigned char>();
  switch (kind) {
    case NO: lua_pushboolean(L, 0); return;
    case YES: lua_pushboolean(L, 1); return;
    case NUMBER: lua_pushnumber(L, r<double>()); return;
    case STRING: { unsigned n = r<unsigned>(); lua_pushlstring(L, reinterpret_cast<char*>(io + at), n); at += n; return; }
    case BUFFER: { unsigned n = r<unsigned>(); std::memcpy(lua_newbuffer(L, n), io + at, n); at += n; return; }
    case INSTANCE: pushInstance(L, r<unsigned>()); return;
    case VECTOR: { float x = r<float>(), y = r<float>(), z = r<float>(); lua_pushvector(L, x, y, z); return; }
    case CFRAME: { float* m = pushCFrame(L); std::memcpy(m, io + at, 48); at += 48; return; }
    case COLOR: numbers(L, COLOR, { "r", "g", "b" }); return;
    case UDIM: numbers(L, UDIM, { "Scale", "Offset" }); return;
    case VECTOR2: numbers(L, VECTOR2, { "X", "Y" }); return;
    case RANGE: numbers(L, RANGE, { "Min", "Max" }); return;
    case UDIM2: lua_createtable(L, 0, 2); numbers(L, UDIM, { "Scale", "Offset" }); lua_rawsetfield(L, -2, "X"); numbers(L, UDIM, { "Scale", "Offset" }); lua_rawsetfield(L, -2, "Y"); break;
    case RECT: lua_createtable(L, 0, 2); numbers(L, VECTOR2, { "X", "Y" }); lua_rawsetfield(L, -2, "Min"); numbers(L, VECTOR2, { "X", "Y" }); lua_rawsetfield(L, -2, "Max"); break;
    case BRICK: lua_createtable(L, 0, 1); lua_pushnumber(L, r<unsigned>()); lua_rawsetfield(L, -2, "Number"); break;
    case ENUMITEM: { int type = r<unsigned short>(), value = r<int>(); lua_getref(L, enumItem); lua_pushinteger(L, type); lua_pushinteger(L, value); lua_call(L, 2, 1); return; }
    case FONT: {
      lua_createtable(L, 0, 3); unsigned n = r<unsigned>(); lua_pushlstring(L, reinterpret_cast<char*>(io + at), n); at += n; lua_rawsetfield(L, -2, "Family");
      for (const char* k : { "Weight", "Style" }) { int value = r<unsigned short>(); size_t here = at; lua_getref(L, enumItem); lua_pushstring(L, k[0] == 'W' ? "FontWeight" : "FontStyle"); lua_pushinteger(L, value); lua_call(L, 2, 1); at = here; lua_rawsetfield(L, -2, k); }
      break;
    }
    case NUMBERS: case COLORS: {
      unsigned n = r<unsigned>(); lua_createtable(L, 0, 1); lua_createtable(L, n, 0);
      for (unsigned i = 1; i <= n; i++) {
        if (kind == NUMBERS) numbers(L, 0, { "Time", "Value", "Envelope" });
        else { lua_createtable(L, 0, 2); lua_pushnumber(L, r<float>()); lua_rawsetfield(L, -2, "Time"); numbers(L, COLOR, { "r", "g", "b" }); lua_rawsetfield(L, -2, "Value"); }
        lua_rawseti(L, -2, i);
      }
      lua_rawsetfield(L, -2, "Keypoints"); break;
    }
    case ARRAY: { unsigned n = r<unsigned>(); lua_createtable(L, n, 0); for (unsigned i = 1; i <= n; i++) { take(L); lua_rawseti(L, -2, i); } return; }
    case DICT: { unsigned n = r<unsigned>(); lua_createtable(L, 0, n); for (unsigned i = 0; i < n; i++) { take(L); take(L); if (lua_isnil(L, -2)) lua_pop(L, 2); else lua_rawset(L, -3); } return; }
    default: lua_pushnil(L); return;
  }
  lua_getref(L, metatables[kind]); lua_setmetatable(L, -2);
}
[[noreturn]] static void fail(lua_State* L) { at = 0; unsigned n = r<unsigned>(); lua_pushlstring(L, reinterpret_cast<char*>(io + at), n); std::string text(lua_tostring(L, -1), n); lua_pop(L, 1); luaL_error(L, "%s", text.c_str()); }
/** Runs f with L as the thread the page may call back into. */
template <class F> static int from(lua_State* L, F f) { lua_State* was = cur; cur = L; int n = f(); cur = was; return n; }

// ---- instances ----
static int instIndex(lua_State* L) {
  unsigned* id = static_cast<unsigned*>(lua_touserdatatagged(L, 1, INST));
  if (!id) luaL_error(L, "attempt to index a userdata value");
  int atom; size_t n; const char* key = lua_tolstringatom(L, 2, &n, &atom);
  if (!key) luaL_error(L, "invalid argument #2 (string expected, got %s)", luaL_typename(L, 2));
  int kind = from(L, [&] { return host_get(*id, key, n, atom); });
  if (kind < 0) fail(L);
  if (kind == 0) { at = 0; take(L); return 1; }
  if (kind == 2) { lua_pushvalue(L, 2); lua_rawget(L, lua_upvalueindex(1)); return 1; } // the same function for every instance
  lua_getref(L, signalRef); lua_pushvalue(L, 1); lua_pushvalue(L, 2); lua_call(L, 2, 1);
  return 1;
}
static int instNewindex(lua_State* L) {
  unsigned* id = static_cast<unsigned*>(lua_touserdatatagged(L, 1, INST));
  int atom; size_t n; const char* key = lua_tolstringatom(L, 2, &n, &atom);
  if (!id || !key) luaL_error(L, "attempt to index a userdata value");
  if (lua_isfunction(L, 3)) { lua_getref(L, callbackRef); lua_pushvalue(L, 1); lua_pushvalue(L, 2); lua_pushvalue(L, 3); lua_call(L, 3, 0); return 0; }
  at = 0; put(L, 3);
  int kind = from(L, [&] { return host_set(*id, key, n, atom); });
  if (kind < 0) fail(L);
  if (kind == 1) { lua_getref(L, callbackRef); lua_pushvalue(L, 1); lua_pushvalue(L, 2); lua_pushvalue(L, 3); lua_call(L, 3, 0); }
  return 0;
}
/** instance:Method(...): straight to the prelude's function; the page says when the class has no such method. */
static int instCall(lua_State* L) {
  const char* name = lua_namecallatom(L, nullptr);
  if (!name) luaL_error(L, "attempt to call a userdata value");
  lua_getref(L, methodsRef); lua_rawgetfield(L, -1, name); lua_remove(L, -2);
  if (!lua_isfunction(L, -1)) {
    unsigned* id = static_cast<unsigned*>(lua_touserdatatagged(L, 1, INST));
    int kind = id ? from(L, [&] { return host_get(*id, name, std::strlen(name), -1); }) : -1;
    if (id && kind < 0) fail(L);
    luaL_error(L, "%s is not a function", name);
  }
  lua_insert(L, 1);
  return luaL_callyieldable(L, lua_gettop(L) - 1, LUA_MULTRET);
}
static int instCalled(lua_State* L, int) { return lua_gettop(L); }
static void instGone(lua_State*, void* p) { unsigned id = *static_cast<unsigned*>(p); host_held(id, -1); }
static int instName(lua_State* L) {
  unsigned* id = static_cast<unsigned*>(lua_touserdatatagged(L, 1, INST));
  if (from(L, [&] { return host_get(*id, "Name", 4, -1); }) != 0) lua_pushstring(L, "Instance"); else { at = 0; take(L); }
  return 1;
}
/** host(op, ...): a request to the page (api.js OPS). */
static int request(lua_State* L) {
  int op = luaL_checkinteger(L, 1), n = lua_gettop(L);
  at = 0; for (int i = 2; i <= n; i++) put(L, i);
  int count = from(L, [&] { return host_call(op, n - 1); });
  if (count < 0) fail(L);
  luaL_checkstack(L, count + 4, "results");
  at = 0; for (int i = 0; i < count; i++) take(L);
  return count;
}
static int idOf(lua_State* L) { void* u = lua_touserdatatagged(L, 1, INST); if (!u) return 0; lua_pushnumber(L, *static_cast<unsigned*>(u)); return 1; }
/** loadscript(script): its code as a function whose globals are the shared ones and `script`; or nil and why not. */
static int loadscript(lua_State* L) {
  unsigned id = *static_cast<unsigned*>(luaL_checkudata(L, 1, "Instance"));
  size_t n = 0; const char* code = nullptr;
  from(L, [&] { code = host_source(id, &n); return 0; });
  if (!code) { lua_pushnil(L); lua_pushstring(L, "no code"); return 2; }
  std::string name = std::string("=") + luaL_optstring(L, 2, "script");
  lua_createtable(L, 0, 4); int env = lua_gettop(L);
  lua_pushvalue(L, 1); lua_rawsetfield(L, env, "script");
  lua_createtable(L, 0, 1); lua_pushvalue(L, LUA_GLOBALSINDEX); lua_rawsetfield(L, -2, "__index"); lua_setreadonly(L, -1, true); lua_setmetatable(L, env);
  lua_setsafeenv(L, env, true);
  int bad = luau_load(L, name.c_str(), code, n, env);
  std::free(const_cast<char*>(code));
  if (bad) { lua_pushnil(L); lua_insert(L, -2); return 2; }
  return 1;
}

// ---- Vector3 ----
static const float* vec(lua_State* L, int i) { return luaL_checkvector(L, i); }
static int push3(lua_State* L, float x, float y, float z) { lua_pushvector(L, x, y, z); return 1; }
static float dot(const float* a, const float* b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
static int v3new(lua_State* L) { return push3(L, luaL_optnumber(L, 1, 0), luaL_optnumber(L, 2, 0), luaL_optnumber(L, 3, 0)); }
static int v3dot(lua_State* L) { lua_pushnumber(L, dot(vec(L, 1), vec(L, 2))); return 1; }
static int v3cross(lua_State* L) { const float *a = vec(L, 1), *b = vec(L, 2); return push3(L, a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]); }
static int v3lerp(lua_State* L) { const float *a = vec(L, 1), *b = vec(L, 2); float t = luaL_checknumber(L, 3); return push3(L, a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t); }
template <int less> static int v3pick(lua_State* L) {
  float o[3]; std::memcpy(o, vec(L, 1), 12);
  for (int i = 2, n = lua_gettop(L); i <= n; i++) { const float* b = vec(L, i); for (int k = 0; k < 3; k++) o[k] = less ? std::fmin(o[k], b[k]) : std::fmax(o[k], b[k]); }
  return push3(L, o[0], o[1], o[2]);
}
template <float (*F)(float)> static int v3each(lua_State* L) { const float* a = vec(L, 1); return push3(L, F(a[0]), F(a[1]), F(a[2])); }
static float sign(float v) { return v > 0 ? 1 : v < 0 ? -1 : 0; }
static float absf(float v) { return std::fabs(v); }
static float floorF(float v) { return std::floor(v); }
static float ceilF(float v) { return std::ceil(v); }
static int v3fuzzy(lua_State* L) { const float *a = vec(L, 1), *b = vec(L, 2); float e = luaL_optnumber(L, 3, 1e-5); bool same = true; for (int k = 0; k < 3; k++) same &= std::fabs(a[k] - b[k]) <= e * (1 + std::fabs(a[k])); lua_pushboolean(L, same); return 1; }
static int v3angle(lua_State* L) {
  const float *a = vec(L, 1), *b = vec(L, 2); float c[3] = { a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0] };
  float angle = std::atan2(std::sqrt(dot(c, c)), dot(a, b));
  if (!lua_isnoneornil(L, 3) && dot(c, vec(L, 3)) < 0) angle = -angle;
  lua_pushnumber(L, angle); return 1;
}
static int v3index(lua_State* L) {
  const float* v = vec(L, 1); const char* k = luaL_checkstring(L, 2);
  switch (k[0]) {
    case 'X': case 'x': if (!k[1]) { lua_pushnumber(L, v[0]); return 1; } break;
    case 'Y': case 'y': if (!k[1]) { lua_pushnumber(L, v[1]); return 1; } break;
    case 'Z': case 'z': if (!k[1]) { lua_pushnumber(L, v[2]); return 1; } break;
    case 'M': case 'm': if (!std::strcmp(k + 1, "agnitude")) { lua_pushnumber(L, std::sqrt(dot(v, v))); return 1; } break;
    case 'U': case 'u': if (!std::strcmp(k + 1, "nit")) { float n = std::sqrt(dot(v, v)); return push3(L, v[0] / n, v[1] / n, v[2] / n); } break;
  }
  lua_pushvalue(L, 2); lua_rawget(L, lua_upvalueindex(1));
  if (lua_isnil(L, -1)) luaL_error(L, "%s is not a valid member of Vector3", k);
  return 1;
}
static int v3string(lua_State* L) { const float* v = vec(L, 1); lua_pushfstring(L, "%g, %g, %g", v[0], v[1], v[2]); return 1; }

// ---- CFrame: x, y, z, then the rotation by rows ----
static float* cf(lua_State* L, int i) { void* u = lua_touserdatatagged(L, i, CF); if (!u) luaL_typeerror(L, i, "CFrame"); return static_cast<float*>(u); }
static const float SAME[12] = { 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1 };
static void mul(const float* a, const float* b, float* o) {
  for (int i = 0; i < 3; i++) {
    const float* m = a + 3 + i * 3;
    o[i] = a[i] + m[0] * b[0] + m[1] * b[1] + m[2] * b[2];
    for (int j = 0; j < 3; j++) o[3 + i * 3 + j] = m[0] * b[3 + j] + m[1] * b[6 + j] + m[2] * b[9 + j];
  }
}
static void inverse(const float* a, float* o) {
  for (int i = 0; i < 3; i++) { for (int j = 0; j < 3; j++) o[3 + i * 3 + j] = a[3 + j * 3 + i]; o[i] = -(a[3 + i] * a[0] + a[6 + i] * a[1] + a[9 + i] * a[2]); }
}
static void fromQuat(float* o, double x, double y, double z, double q) {
  double n = std::sqrt(x * x + y * y + z * z + q * q); if (n > 0) { x /= n; y /= n; z /= n; q /= n; }
  o[3] = 1 - 2 * (y * y + z * z); o[4] = 2 * (x * y - z * q); o[5] = 2 * (x * z + y * q);
  o[6] = 2 * (x * y + z * q); o[7] = 1 - 2 * (x * x + z * z); o[8] = 2 * (y * z - x * q);
  o[9] = 2 * (x * z - y * q); o[10] = 2 * (y * z + x * q); o[11] = 1 - 2 * (x * x + y * y);
}
static void quatOf(const float* m, double* q) {
  double a = m[3], b = m[4], c = m[5], d = m[6], e = m[7], f = m[8], g = m[9], h = m[10], i = m[11], t = a + e + i, s;
  if (t > 0) { s = std::sqrt(1 + t) * 2; q[3] = s / 4; q[0] = (h - f) / s; q[1] = (c - g) / s; q[2] = (d - b) / s; }
  else if (a > e && a > i) { s = std::sqrt(1 + a - e - i) * 2; q[3] = (h - f) / s; q[0] = s / 4; q[1] = (b + d) / s; q[2] = (c + g) / s; }
  else if (e > i) { s = std::sqrt(1 + e - a - i) * 2; q[3] = (c - g) / s; q[0] = (b + d) / s; q[1] = s / 4; q[2] = (f + h) / s; }
  else { s = std::sqrt(1 + i - a - e) * 2; q[3] = (d - b) / s; q[0] = (c + g) / s; q[1] = (f + h) / s; q[2] = s / 4; }
}
static bool unit(float* v) { float n = std::sqrt(dot(v, v)); if (!(n > 1e-9f)) return false; v[0] /= n; v[1] /= n; v[2] /= n; return true; }
static void look(float* o, const float* p, const float* ahead, const float* up) {
  float b[3] = { -ahead[0], -ahead[1], -ahead[2] }, rr[3];
  std::memcpy(o, SAME, 48); std::memcpy(o, p, 12);
  if (!unit(b)) return;
  rr[0] = up[1] * b[2] - up[2] * b[1]; rr[1] = up[2] * b[0] - up[0] * b[2]; rr[2] = up[0] * b[1] - up[1] * b[0];
  if (std::sqrt(dot(rr, rr)) < 1e-5f || !unit(rr)) { float s = b[1] > 0 ? 1 : -1; rr[0] = 1; rr[1] = rr[2] = 0; if (std::fabs(b[1]) < 0.5f) { rr[0] = b[2]; rr[2] = -b[0]; unit(rr); } (void)s; }
  float u[3] = { b[1] * rr[2] - b[2] * rr[1], b[2] * rr[0] - b[0] * rr[2], b[0] * rr[1] - b[1] * rr[0] };
  for (int i = 0; i < 3; i++) { o[3 + i * 3] = rr[i]; o[4 + i * 3] = u[i]; o[5 + i * 3] = b[i]; }
}
static const float UP[3] = { 0, 1, 0 };
static int cfNew(lua_State* L) {
  int n = lua_gettop(L); float* o = pushCFrame(L); std::memcpy(o, SAME, 48);
  if (n == 0) return 1;
  if (lua_isvector(L, 1)) {
    const float* p = vec(L, 1);
    if (n >= 2 && lua_isvector(L, 2)) { const float* t = vec(L, 2); float d[3] = { t[0] - p[0], t[1] - p[1], t[2] - p[2] }; look(o, p, d, UP); } else std::memcpy(o, p, 12);
    return 1;
  }
  for (int i = 0; i < 3; i++) o[i] = luaL_optnumber(L, i + 1, 0);
  if (n >= 12) for (int i = 3; i < 12; i++) o[i] = luaL_checknumber(L, i + 1);
  else if (n >= 7) fromQuat(o, luaL_checknumber(L, 4), luaL_checknumber(L, 5), luaL_checknumber(L, 6), luaL_checknumber(L, 7));
  return 1;
}
static void turn(float* o, int axis, double angle) { std::memcpy(o, SAME, 48); float c = std::cos(angle), s = std::sin(angle); int a = (axis + 1) % 3, b = (axis + 2) % 3; o[3 + a * 3 + a] = c; o[3 + a * 3 + b] = -s; o[3 + b * 3 + a] = s; o[3 + b * 3 + b] = c; }
static int euler(lua_State* L, const int* order) {
  float a[12], b[12], c[12], ab[12]; turn(a, order[0], luaL_optnumber(L, order[0] + 1, 0)); turn(b, order[1], luaL_optnumber(L, order[1] + 1, 0)); turn(c, order[2], luaL_optnumber(L, order[2] + 1, 0));
  mul(a, b, ab); mul(ab, c, pushCFrame(L)); return 1;
}
static const int ORDERS[6][3] = { { 0, 1, 2 }, { 0, 2, 1 }, { 1, 2, 0 }, { 1, 0, 2 }, { 2, 0, 1 }, { 2, 1, 0 } }; // Enum.RotationOrder
static int cfAngles(lua_State* L) { return euler(L, ORDERS[0]); }
static int cfOrientation(lua_State* L) { return euler(L, ORDERS[3]); }
static int cfEuler(lua_State* L) { int k = 0; if (lua_istable(L, 4)) k = int(field(L, 4, "Value")); return euler(L, ORDERS[k >= 0 && k < 6 ? k : 0]); }
static int cfAxis(lua_State* L) { float a[3]; std::memcpy(a, vec(L, 1), 12); double t = luaL_checknumber(L, 2) / 2; float* o = pushCFrame(L); std::memcpy(o, SAME, 48); if (unit(a)) fromQuat(o, a[0] * std::sin(t), a[1] * std::sin(t), a[2] * std::sin(t), std::cos(t)); return 1; }
static int cfMatrix(lua_State* L) {
  const float *p = vec(L, 1), *x = vec(L, 2), *y = vec(L, 3); float z[3] = { x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0] };
  if (lua_isvector(L, 4)) std::memcpy(z, vec(L, 4), 12); else unit(z);
  float* o = pushCFrame(L); std::memcpy(o, p, 12); for (int i = 0; i < 3; i++) { o[3 + i * 3] = x[i]; o[4 + i * 3] = y[i]; o[5 + i * 3] = z[i]; } return 1;
}
static int cfLookAt(lua_State* L) { const float *p = vec(L, 1), *t = vec(L, 2), *u = lua_isvector(L, 3) ? vec(L, 3) : UP; float d[3] = { t[0] - p[0], t[1] - p[1], t[2] - p[2] }; look(pushCFrame(L), p, d, u); return 1; }
static int cfLookAlong(lua_State* L) { const float *p = vec(L, 1), *d = vec(L, 2), *u = lua_isvector(L, 3) ? vec(L, 3) : UP; look(pushCFrame(L), p, d, u); return 1; }
static int cfRotationTo(lua_State* L) {
  float a[3], b[3]; std::memcpy(a, vec(L, 1), 12); std::memcpy(b, vec(L, 2), 12); unit(a); unit(b);
  float d = dot(a, b); float* o = pushCFrame(L); std::memcpy(o, SAME, 48);
  if (d < -0.99999f) { float x[3] = { 0, -a[2], a[1] }; if (!unit(x)) { x[0] = -a[2]; x[1] = 0; x[2] = a[0]; unit(x); } fromQuat(o, x[0], x[1], x[2], 0); }
  else fromQuat(o, a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0], 1 + d);
  return 1;
}
static int cfMul(lua_State* L) {
  const float* a = cf(L, 1);
  if (lua_isvector(L, 2)) { const float* v = vec(L, 2); return push3(L, a[0] + a[3] * v[0] + a[4] * v[1] + a[5] * v[2], a[1] + a[6] * v[0] + a[7] * v[1] + a[8] * v[2], a[2] + a[9] * v[0] + a[10] * v[1] + a[11] * v[2]); }
  const float* b = cf(L, 2); mul(a, b, pushCFrame(L)); return 1;
}
template <int s> static int cfShift(lua_State* L) { const float *a = cf(L, 1), *v = vec(L, 2); float* o = pushCFrame(L); std::memcpy(o, a, 48); for (int i = 0; i < 3; i++) o[i] += s * v[i]; return 1; }
static int cfEq(lua_State* L) { lua_pushboolean(L, !std::memcmp(cf(L, 1), cf(L, 2), 48)); return 1; }
static int cfString(lua_State* L) { const float* m = cf(L, 1); std::string s; char b[32]; for (int i = 0; i < 12; i++) { std::snprintf(b, sizeof b, i ? ", %g" : "%g", m[i]); s += b; } lua_pushlstring(L, s.data(), s.size()); return 1; }
static int cfInverse(lua_State* L) { const float* a = cf(L, 1); inverse(a, pushCFrame(L)); return 1; }
static int cfToObject(lua_State* L) { const float* a = cf(L, 1); int n = lua_gettop(L); float v[12]; inverse(a, v); luaL_checkstack(L, n, 0); for (int i = 2; i <= n; i++) { const float* b = cf(L, i); mul(v, b, pushCFrame(L)); } return n - 1; }
static int cfToWorld(lua_State* L) { const float* a = cf(L, 1); int n = lua_gettop(L); luaL_checkstack(L, n, 0); for (int i = 2; i <= n; i++) { const float* b = cf(L, i); mul(a, b, pushCFrame(L)); } return n - 1; }
template <int back, int point> static int cfApply(lua_State* L) {
  const float* a = cf(L, 1); float m[12]; if (back) inverse(a, m); else std::memcpy(m, a, 48);
  if (!point) m[0] = m[1] = m[2] = 0;
  int n = lua_gettop(L); luaL_checkstack(L, n, 0);
  for (int i = 2; i <= n; i++) { const float* v = vec(L, i); push3(L, m[0] + m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[1] + m[6] * v[0] + m[7] * v[1] + m[8] * v[2], m[2] + m[9] * v[0] + m[10] * v[1] + m[11] * v[2]); }
  return n - 1;
}
static int cfParts(lua_State* L) { const float* m = cf(L, 1); luaL_checkstack(L, 12, 0); for (int i = 0; i < 12; i++) lua_pushnumber(L, m[i]); return 12; }
static void lerpQuat(const float* a, const float* b, double t, float* o) {
  double p[4], q[4]; quatOf(a, p); quatOf(b, q); double d = p[0] * q[0] + p[1] * q[1] + p[2] * q[2] + p[3] * q[3], k0 = 1 - t, k1 = t;
  if (d < 0) { d = -d; for (double& v : q) v = -v; }
  if (d < 0.9995) { double w = std::acos(d), s = std::sin(w); k0 = std::sin((1 - t) * w) / s; k1 = std::sin(t * w) / s; }
  for (int i = 0; i < 3; i++) o[i] = a[i] + (b[i] - a[i]) * t;
  fromQuat(o, p[0] * k0 + q[0] * k1, p[1] * k0 + q[1] * k1, p[2] * k0 + q[2] * k1, p[3] * k0 + q[3] * k1);
}
static int cfLerp(lua_State* L) { const float *a = cf(L, 1), *b = cf(L, 2); double t = luaL_checknumber(L, 3); lerpQuat(a, b, t, pushCFrame(L)); return 1; }
static double inside(double v) { return v < -1 ? -1 : v > 1 ? 1 : v; }
static int cfToXYZ(lua_State* L) { const float* m = cf(L, 1); bool flat = std::fabs(m[5]) > 0.9999999f; lua_pushnumber(L, flat ? std::atan2(m[10], m[7]) : std::atan2(-m[8], m[11])); lua_pushnumber(L, std::asin(inside(m[5]))); lua_pushnumber(L, flat ? 0 : std::atan2(-m[4], m[3])); return 3; }
static int cfToYXZ(lua_State* L) { const float* m = cf(L, 1); bool flat = std::fabs(m[8]) > 0.9999999f; lua_pushnumber(L, std::asin(inside(-m[8]))); lua_pushnumber(L, flat ? std::atan2(-m[9], m[3]) : std::atan2(m[5], m[11])); lua_pushnumber(L, flat ? 0 : std::atan2(m[6], m[7])); return 3; }
static int cfToAxis(lua_State* L) { double q[4]; quatOf(cf(L, 1), q); if (q[3] < 0) for (double& v : q) v = -v; double s = std::sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2]); if (s < 1e-7) push3(L, 1, 0, 0); else push3(L, q[0] / s, q[1] / s, q[2] / s); lua_pushnumber(L, 2 * std::atan2(s, q[3])); return 2; }
static int cfAngle(lua_State* L) { float v[12], o[12]; inverse(cf(L, 1), v); mul(v, cf(L, 2), o); double q[4]; quatOf(o, q); lua_pushnumber(L, 2 * std::atan2(std::sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2]), std::fabs(q[3]))); return 1; }
static int cfOrtho(lua_State* L) { const float* a = cf(L, 1); double q[4]; float x[3] = { a[3], a[6], a[9] }, y[3] = { a[4], a[7], a[10] }; unit(x); float d = dot(x, y); for (int i = 0; i < 3; i++) y[i] -= d * x[i]; unit(y); float* o = pushCFrame(L); std::memcpy(o, a, 12); float z[3] = { x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0] }; for (int i = 0; i < 3; i++) { o[3 + i * 3] = x[i]; o[4 + i * 3] = y[i]; o[5 + i * 3] = z[i]; } (void)q; return 1; }
static int cfFuzzy(lua_State* L) { const float *a = cf(L, 1), *b = cf(L, 2); float e = luaL_optnumber(L, 3, 1e-5); bool same = true; for (int i = 0; i < 12; i++) same &= std::fabs(a[i] - b[i]) <= e * (1 + std::fabs(a[i])); lua_pushboolean(L, same); return 1; }
static int cfIndex(lua_State* L) {
  const float* m = cf(L, 1); const char* k = luaL_checkstring(L, 2);
  if (!k[1]) switch (k[0] | 32) { case 'x': lua_pushnumber(L, m[0]); return 1; case 'y': lua_pushnumber(L, m[1]); return 1; case 'z': lua_pushnumber(L, m[2]); return 1; case 'p': return push3(L, m[0], m[1], m[2]); }
  char c = k[0] | 32; const char* rest = k + 1;
  if (c == 'p' && !std::strcmp(rest, "osition")) return push3(L, m[0], m[1], m[2]);
  if (c == 'l' && !std::strcmp(rest, "ookVector")) return push3(L, -m[5], -m[8], -m[11]);
  if ((c == 'r' && !std::strcmp(rest, "ightVector")) || !std::strcmp(k, "XVector")) return push3(L, m[3], m[6], m[9]);
  if ((c == 'u' && !std::strcmp(rest, "pVector")) || !std::strcmp(k, "YVector")) return push3(L, m[4], m[7], m[10]);
  if (!std::strcmp(k, "ZVector")) return push3(L, m[5], m[8], m[11]);
  if (!std::strcmp(k, "Rotation")) { float* o = pushCFrame(L); std::memcpy(o, m, 48); o[0] = o[1] = o[2] = 0; return 1; }
  lua_pushvalue(L, 2); lua_rawget(L, lua_upvalueindex(1));
  if (lua_isnil(L, -1)) luaL_error(L, "%s is not a valid member of CFrame", k);
  return 1;
}
static int identity(lua_State* L) { std::memcpy(pushCFrame(L), SAME, 48); return 1; }

// ---- setting up ----
static int print(lua_State* L) {
  std::string line;
  for (int i = 1, n = lua_gettop(L); i <= n; i++) { size_t length; const char* s = luaL_tolstring(L, i, &length); if (i > 1) line += ' '; line.append(s, length); lua_pop(L, 1); }
  say(line); return 0;
}
/** __wire(kind, metatable): the metatable tables of this kind get (named by its __type). */
static int wire(lua_State* L) {
  int kind = luaL_checkinteger(L, 1); luaL_checktype(L, 2, LUA_TTABLE);
  lua_setsafeenv(L, 2, true); // (marks it as one of ours for type() and typeof())
  if (kind > 0) { lua_pushinteger(L, kind); lua_rawsetfield(L, 2, "__wire"); if (kind < TAGS) metatables[kind] = lua_ref(L, 2); }
  return 0;
}
static int hooks(lua_State* L) { signalRef = lua_ref(L, 1); callbackRef = lua_ref(L, 2); enumItem = lua_ref(L, 3); fireRef = lua_ref(L, 4); return 0; }
static int instanceOf(lua_State* L) { pushInstance(L, unsigned(luaL_checknumber(L, 1))); return 1; }
/** limit(seconds): how long what runs now may take from here. */
static int setLimit(lua_State* L) { deadline = lua_clock() + luaL_checknumber(L, 1); return 0; }
static void fns(lua_State* L, std::initializer_list<luaL_Reg> list) { for (const luaL_Reg& f : list) { lua_pushcfunction(L, f.func, f.name); lua_rawsetfield(L, -2, f.name); } }
/** Leaves a metatable whose __index is `index` with `methods` as its upvalue. */
static void meta(lua_State* L, const char* type, lua_CFunction index, std::initializer_list<luaL_Reg> methods, std::initializer_list<luaL_Reg> events) {
  lua_newtable(L); fns(L, events); lua_pushstring(L, type); lua_rawsetfield(L, -2, "__type");
  lua_newtable(L); fns(L, methods); lua_pushcclosure(L, index, "__index", 1); lua_rawsetfield(L, -2, "__index");
  lua_pushstring(L, "The metatable is locked"); lua_rawsetfield(L, -2, "__metatable");
}
static int16_t nextAtom = 0;
static int16_t atomOf(lua_State*, const char*, size_t) { return nextAtom < 32000 ? nextAtom++ : -1; }

EXPORT(vm_alloc) void* vm_alloc(size_t n) { return std::malloc(n); }
EXPORT(vm_free) void vm_free(void* p) { std::free(p); }
EXPORT(vm_memory) size_t vm_memory() { return used; }
EXPORT(vm_io) unsigned char* vm_io(size_t need) { if (need > cap) { cap = need * 2; io = static_cast<unsigned char*>(std::realloc(io, cap)); } return io; }
EXPORT(vm_new) lua_State* vm_new() {
  lua_State* L = mainState = lua_newstate(allocate, nullptr);
  if (!L) return nullptr;
  vm_io(1 << 16);
  luaL_openlibs(L);
  lua_callbacks(L)->interrupt = watch;
  lua_callbacks(L)->useratom = atomOf;
  lua_newtable(L); lua_newtable(L); lua_pushstring(L, "vs"); lua_rawsetfield(L, -2, "__mode"); lua_setmetatable(L, -2); instances = lua_ref(L, -1); lua_pop(L, 1);
  // Instances: their methods are the prelude's `methods` table.
  lua_newtable(L); fns(L, { { "__tostring", instName }, { "__newindex", instNewindex } });
  lua_pushstring(L, "Instance"); lua_rawsetfield(L, -2, "__type"); lua_pushstring(L, "The metatable is locked"); lua_rawsetfield(L, -2, "__metatable");
  lua_newtable(L); methodsRef = lua_ref(L, -1); lua_pushvalue(L, -1); lua_setglobal(L, "__methods"); lua_pushcclosure(L, instIndex, "__index", 1); lua_rawsetfield(L, -2, "__index");
  lua_pushvalue(L, -1); lua_setfield(L, LUA_REGISTRYINDEX, "Instance"); lua_pushcclosurek(L, instCall, "__namecall", 0, instCalled); lua_rawsetfield(L, -2, "__namecall"); lua_setuserdatametatable(L, INST);
  lua_setuserdatadtor(L, INST, instGone);
  // Vector3
  meta(L, "Vector3", v3index, { { "Dot", v3dot }, { "Cross", v3cross }, { "Lerp", v3lerp }, { "lerp", v3lerp }, { "Min", v3pick<1> }, { "Max", v3pick<0> }, { "Abs", v3each<absf> }, { "Floor", v3each<floorF> },
    { "Ceil", v3each<ceilF> }, { "Sign", v3each<sign> }, { "FuzzyEq", v3fuzzy }, { "Angle", v3angle } }, { { "__tostring", v3string } });
  lua_pushvector(L, 0, 0, 0); lua_insert(L, -2); lua_setmetatable(L, -2); lua_pop(L, 1);
  lua_newtable(L); lua_pushcfunction(L, v3new, "new"); lua_rawsetfield(L, -2, "new");
  auto constant = [&](const char* name, float x, float y, float z) { lua_pushvector(L, x, y, z); lua_rawsetfield(L, -2, name); };
  constant("zero", 0, 0, 0); constant("one", 1, 1, 1); constant("xAxis", 1, 0, 0); constant("yAxis", 0, 1, 0); constant("zAxis", 0, 0, 1);
  lua_setglobal(L, "Vector3");
  // CFrame
  meta(L, "CFrame", cfIndex, { { "Inverse", cfInverse }, { "inverse", cfInverse }, { "ToWorldSpace", cfToWorld }, { "toWorldSpace", cfToWorld }, { "ToObjectSpace", cfToObject }, { "toObjectSpace", cfToObject },
    { "PointToWorldSpace", cfApply<0, 1> }, { "pointToWorldSpace", cfApply<0, 1> }, { "PointToObjectSpace", cfApply<1, 1> }, { "pointToObjectSpace", cfApply<1, 1> },
    { "VectorToWorldSpace", cfApply<0, 0> }, { "vectorToWorldSpace", cfApply<0, 0> }, { "VectorToObjectSpace", cfApply<1, 0> }, { "vectorToObjectSpace", cfApply<1, 0> },
    { "GetComponents", cfParts }, { "components", cfParts }, { "Lerp", cfLerp }, { "lerp", cfLerp }, { "ToEulerAnglesXYZ", cfToXYZ }, { "toEulerAnglesXYZ", cfToXYZ }, { "ToEulerAngles", cfToXYZ },
    { "ToEulerAnglesYXZ", cfToYXZ }, { "toEulerAnglesYXZ", cfToYXZ }, { "ToOrientation", cfToYXZ }, { "toOrientation", cfToYXZ }, { "ToAxisAngle", cfToAxis }, { "toAxisAngle", cfToAxis }, { "AngleBetween", cfAngle },
    { "Orthonormalize", cfOrtho }, { "FuzzyEq", cfFuzzy } }, { { "__mul", cfMul }, { "__add", cfShift<1> }, { "__sub", cfShift<-1> }, { "__eq", cfEq }, { "__tostring", cfString } });
  lua_setuserdatametatable(L, CF);
  lua_newtable(L); fns(L, { { "new", cfNew }, { "Angles", cfAngles }, { "fromEulerAnglesXYZ", cfAngles }, { "fromEulerAnglesYXZ", cfOrientation }, { "fromOrientation", cfOrientation }, { "fromEulerAngles", cfEuler },
    { "fromAxisAngle", cfAxis }, { "fromMatrix", cfMatrix }, { "lookAt", cfLookAt }, { "lookAlong", cfLookAlong }, { "fromRotationBetweenVectors", cfRotationTo } });
  identity(L); lua_rawsetfield(L, -2, "identity"); lua_setglobal(L, "CFrame");
  for (const luaL_Reg& f : std::initializer_list<luaL_Reg>{ { "print", print }, { "__host", request }, { "__id", idOf }, { "__instance", instanceOf }, { "__load", loadscript }, { "__wire", wire }, { "__hooks", hooks }, { "__limit", setLimit } }) { lua_pushcfunction(L, f.func, f.name); lua_setglobal(L, f.name); }
  return L;
}
static int failed(lua_State* L) { const char* why = lua_tostring(L, -1); say(std::string("[prelude] ") + (why ? why : "error")); lua_pop(L, 1); return -1; }
/** The prelude: once, before anything else. After it the shared globals can't be changed. */
EXPORT(vm_prelude) int vm_prelude(const char* code, size_t size) {
  lua_State* L = mainState;
  if (luau_load(L, "=prelude", code, size, 0) || lua_pcall(L, 0, 0, 0)) return failed(L);
  luaL_sandbox(L);
  for (const char* name : {"_G", "shared"}) { lua_getglobal(L, name); if (lua_istable(L, -1)) lua_setreadonly(L, -1, false); lua_pop(L, 1); } // (the scripts' own)
  return 0;
}
/** An event for the scripts (or, for id 0, a call of the prelude's own): count values are in io. */
EXPORT(vm_fire) int vm_fire(unsigned id, const char* event, size_t length, int count) {
  lua_State* L = cur ? cur : mainState;
  int top = lua_gettop(L);
  if (!lua_checkstack(L, count + 8)) return -1;
  double was = deadline; if (!cur) deadline = lua_clock() + 10;
  lua_getref(L, fireRef); if (id) pushInstance(L, id); else lua_pushnil(L); lua_pushlstring(L, event, length);
  at = 0; for (int i = 0; i < count; i++) take(L);
  int bad = lua_pcall(L, count + 2, 0, 0);
  deadline = was;
  if (bad) failed(L);
  lua_settop(L, top);
  return bad ? -1 : 0;
}
EXPORT(vm_gc) void vm_gc() { lua_gc(mainState, LUA_GCCOLLECT, 0); }
