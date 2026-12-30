// server/tools/luau-host/luau-host.cpp for the page: the server's Luau VM, with the
// pipes to Node replaced by calls into the worker (../child.mjs).
#include "lua.h"
#include "lualib.h"
#include <cstdlib>
#include <cstring>
#include <string>
#define IMPORT(name) __attribute__((import_module("host"), import_name(name)))
#define EXPORT(name) extern "C" __attribute__((export_name(name)))
extern "C" {
IMPORT("send") void host_send(const char* p, size_t n);
IMPORT("call") char* host_call(const char* p, size_t n, size_t* size);       // the reply, in memory from vm_alloc
IMPORT("compile") char* host_compile(const char* p, size_t n, size_t* size); // bytecode (a leading 0: an error's text), likewise
}
static lua_State* L;
static int hostSend(lua_State* L) { size_t n; const char* p = luaL_checklstring(L, 1, &n); host_send(p, n); return 0; }
static int hostCall(lua_State* L)
{
    size_t n, size = 0;
    const char* p = luaL_checklstring(L, 1, &n);
    char* reply = host_call(p, n, &size);
    if (!reply) luaL_error(L, "game server closed the connection");
    lua_pushlstring(L, reply, size);
    free(reply);
    return 1;
}
static int hostCompile(lua_State* L)
{
    size_t n, size = 0;
    const char* p = luaL_checklstring(L, 1, &n);
    const char* name = luaL_optstring(L, 2, "=script");
    char* code = host_compile(p, n, &size);
    int failed = luau_load(L, name, code, size, 0);
    free(code);
    if (failed) { lua_pushnil(L); lua_insert(L, -2); return 2; }
    return 1;
}
static void callGlobal(const char* name, int nargs)
{
    lua_getglobal(L, name);
    lua_insert(L, -(nargs + 1));
    if (lua_pcall(L, nargs, 0, 0) == 0) return;
    const char* text = lua_tostring(L, -1);
    std::string message = std::string("E") + (text ? text : "?");
    host_send(message.data(), message.size());
    lua_pop(L, 1);
}
EXPORT("vm_alloc") void* vm_alloc(size_t n) { return malloc(n ? n : 1); }
EXPORT("vm_free") void vm_free(void* p) { free(p); }
/** Starts the VM with the compiled prelude; 0 when it ran. */
EXPORT("vm_start") int vm_start(const char* code, size_t size)
{
    L = luaL_newstate();
    luaL_openlibs(L);
    lua_pushcfunction(L, hostSend, "__host_send"); lua_setglobal(L, "__host_send");
    lua_pushcfunction(L, hostCall, "__host_call"); lua_setglobal(L, "__host_call");
    lua_pushcfunction(L, hostCompile, "__host_compile"); lua_setglobal(L, "__host_compile");
    if (luau_load(L, "=prelude", code, size, 0) == 0 && lua_pcall(L, 0, 0, 0) == 0) return 0;
    const char* text = lua_tostring(L, -1);
    std::string message = std::string("Eprelude failed: ") + (text ? text : "?");
    host_send(message.data(), message.size());
    return 1;
}
EXPORT("vm_dispatch") void vm_dispatch(const char* p, size_t n) { lua_pushlstring(L, p, n); callGlobal("__dispatch", 1); }
EXPORT("vm_step") void vm_step(double now) { lua_pushnumber(L, now); callGlobal("__step", 1); lua_gc(L, LUA_GCSTEP, 0); }
