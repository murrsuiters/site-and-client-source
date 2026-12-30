// server/tools/rbxcompile and the compiler half of luau-host for the page. There are
// no C++ exceptions here: an error leaves through host.fail, which throws in
// JavaScript, and the worker starts a fresh instance (../compiler.mjs).
#include "Luau/Compiler.h"
#include "Luau/ParseResult.h"
#include <cstdlib>
#include <cstring>
#include <string>
#include <typeinfo>
#define EXPORT(name) extern "C" __attribute__((export_name(name)))
extern "C" __attribute__((import_module("host"), import_name("fail"), noreturn)) void host_fail(const char* p, size_t n);
extern bool gRbxEncodeOpcodes;
extern "C" void* __cxa_allocate_exception(size_t n) { return malloc(n); }
extern "C" void __cxa_free_exception(void* p) { free(p); }
extern "C" __attribute__((noreturn)) void __cxa_throw(void* object, void* type, void (*)(void*))
{
    const char* name = static_cast<std::type_info*>(type)->name();
    std::string text;
    auto at = [&](const Luau::Location& where, const char* what) { text = ":" + std::to_string(where.begin.line + 1) + ": " + what; };
    if (strstr(name, "ParseErrors")) { auto& e = static_cast<Luau::ParseErrors*>(object)->getErrors().front(); at(e.getLocation(), e.what()); }
    else if (strstr(name, "ParseError")) { auto* e = static_cast<Luau::ParseError*>(object); at(e->getLocation(), e->what()); }
    else if (strstr(name, "CompileError")) { auto* e = static_cast<Luau::CompileError*>(object); at(e->getLocation(), e->what()); }
    else text = std::string(":1: ") + name;
    host_fail(text.data(), text.size());
}
EXPORT("c_alloc") void* c_alloc(size_t n) { return malloc(n ? n : 1); }
EXPORT("c_free") void c_free(void* p) { free(p); }
/** client: opcodes encoded for the client, with Roblox's list of globals that may change (rbxcompile.cpp has the reason). */
EXPORT("c_compile") char* c_compile(const char* p, size_t n, int client, int debug, size_t* size)
{
    static const char* const mutableGlobals[] = {"Game", "Workspace", "SharedTable", "game", "plugin", "script", "shared", "workspace", "_G", nullptr};
    Luau::CompileOptions options;
    options.optimizationLevel = 1;
    options.debugLevel = debug;
    if (client) options.mutableGlobals = mutableGlobals;
    gRbxEncodeOpcodes = client != 0;
    std::string code = Luau::compile(std::string(p, n), options);
    char* out = static_cast<char*>(malloc(code.size() + 1));
    memcpy(out, code.data(), code.size());
    *size = code.size();
    return out;
}
