// luau-host: runs server Scripts in a Luau VM for the Node game server.
//
// Protocol: newline-delimited text over stdin/stdout.
//   Node -> host:  any line is handed to the prelude's __dispatch(line).
//   host -> Node:  the prelude calls __host_send(line) for notifications and
//                  __host_call(line) for synchronous requests; __host_call
//                  blocks until a line starting with "R" arrives and returns it
//                  (other lines that arrive meanwhile are queued for dispatch).
//   Scripts are compiled with __host_compile(source, chunkname) -> function.
// The scheduler lives in the prelude: the host calls __step(now) about 60
// times per second and whenever input arrives.
//
// Build: tools/luau-host/build.sh (links the Luau VM and compiler).
#include "lua.h"
#include "lualib.h"
#include "Luau/Compiler.h"

#include <chrono>
#include <cstdio>
#include <cstring>
#include <deque>
#include <iostream>
#include <string>
#if defined(_WIN32) || defined(LUAU_HOST_THREAD_INPUT)
// Windows: select() doesn't work on pipes, so a thread reads stdin lines
// into a queue and readAvailable() waits on it with a timeout.
// (LUAU_HOST_THREAD_INPUT selects it elsewhere, to test it.)
#define LUAU_HOST_THREADED 1
#include <condition_variable>
#include <mutex>
#include <thread>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif
#else
#include <sys/select.h>
#include <unistd.h>
#endif

static std::deque<std::string> queued;
static std::string inputBuffer;
static bool inputClosed = false;

#ifdef LUAU_HOST_THREADED
static std::mutex inputMutex;
static std::condition_variable inputReady;
static std::deque<std::string> incoming;
static bool incomingClosed = false;

static void startInputThread()
{
#ifdef _WIN32
    _setmode(_fileno(stdin), _O_BINARY);
    _setmode(_fileno(stdout), _O_BINARY);
#endif
    std::thread([] {
        std::string line;
        char buffer[65536];
        for (;;)
        {
            size_t n = fread(buffer, 1, 1, stdin);
            if (n == 0)
                break;
            if (buffer[0] == '\n')
            {
                std::lock_guard<std::mutex> lock(inputMutex);
                incoming.push_back(line);
                line.clear();
                inputReady.notify_one();
            }
            else if (buffer[0] != '\r')
                line.push_back(buffer[0]);
        }
        std::lock_guard<std::mutex> lock(inputMutex);
        incomingClosed = true;
        inputReady.notify_one();
    }).detach();
}

static bool readAvailable(int timeoutMs)
{
    std::unique_lock<std::mutex> lock(inputMutex);
    auto ready = [] { return !incoming.empty() || incomingClosed; };
    if (timeoutMs < 0)
        inputReady.wait(lock, ready);
    else if (!inputReady.wait_for(lock, std::chrono::milliseconds(timeoutMs), ready))
        return false;
    if (incoming.empty())
    {
        inputClosed = true;
        return false;
    }
    while (!incoming.empty())
    {
        queued.push_back(std::move(incoming.front()));
        incoming.pop_front();
    }
    return true;
}
#else
static void startInputThread() {}

static bool readAvailable(int timeoutMs)
{
    fd_set fds;
    FD_ZERO(&fds);
    FD_SET(0, &fds);
    timeval tv{timeoutMs / 1000, (timeoutMs % 1000) * 1000};
    if (select(1, &fds, nullptr, nullptr, timeoutMs < 0 ? nullptr : &tv) <= 0)
        return false;
    char buffer[65536];
    ssize_t n = read(0, buffer, sizeof(buffer));
    if (n <= 0)
    {
        inputClosed = true;
        return false;
    }
    inputBuffer.append(buffer, size_t(n));
    size_t newline;
    while ((newline = inputBuffer.find('\n')) != std::string::npos)
    {
        queued.push_back(inputBuffer.substr(0, newline));
        inputBuffer.erase(0, newline + 1);
    }
    return true;
}
#endif

static void writeLine(const char* data, size_t size)
{
    fwrite(data, 1, size, stdout);
    fputc('\n', stdout);
    fflush(stdout);
}

static int hostSend(lua_State* L)
{
    size_t size;
    const char* line = luaL_checklstring(L, 1, &size);
    writeLine(line, size);
    return 0;
}

static int hostCall(lua_State* L)
{
    size_t size;
    const char* line = luaL_checklstring(L, 1, &size);
    writeLine(line, size);
    for (;;)
    {
        for (auto it = queued.begin(); it != queued.end(); ++it)
        {
            if (!it->empty() && (*it)[0] == 'R')
            {
                std::string reply = it->substr(1);
                queued.erase(it);
                lua_pushlstring(L, reply.data(), reply.size());
                return 1;
            }
        }
        if (inputClosed)
            luaL_error(L, "game server closed the connection");
        readAvailable(-1);
    }
}

static int hostCompile(lua_State* L)
{
    size_t size;
    const char* source = luaL_checklstring(L, 1, &size);
    const char* chunkname = luaL_optstring(L, 2, "=script");
    Luau::CompileOptions options;
    options.optimizationLevel = 1;
    options.debugLevel = 1;
    std::string bytecode = Luau::compile(std::string(source, size), options);
    if (luau_load(L, chunkname, bytecode.data(), bytecode.size(), 0) != 0)
    {
        lua_pushnil(L);
        lua_insert(L, -2); // nil, message
        return 2;
    }
    return 1;
}

static double nowSeconds()
{
    using namespace std::chrono;
    return duration<double>(steady_clock::now().time_since_epoch()).count();
}

static bool callGlobal(lua_State* L, const char* name, int nargs)
{
    lua_getglobal(L, name);
    lua_insert(L, -(nargs + 1));
    if (lua_pcall(L, nargs, 0, 0) != 0)
    {
        std::string message = std::string("E") + lua_tostring(L, -1);
        writeLine(message.data(), message.size());
        lua_pop(L, 1);
        return false;
    }
    return true;
}

int main(int argc, char** argv)
{
    if (argc < 2)
    {
        fprintf(stderr, "usage: luau-host prelude.luau\n");
        return 2;
    }
    startInputThread();
    lua_State* L = luaL_newstate();
    luaL_openlibs(L);
    lua_pushcfunction(L, hostSend, "__host_send");
    lua_setglobal(L, "__host_send");
    lua_pushcfunction(L, hostCall, "__host_call");
    lua_setglobal(L, "__host_call");
    lua_pushcfunction(L, hostCompile, "__host_compile");
    lua_setglobal(L, "__host_compile");

    FILE* file = fopen(argv[1], "rb");
    if (!file)
    {
        fprintf(stderr, "cannot open %s\n", argv[1]);
        return 2;
    }
    std::string prelude;
    char chunk[4096];
    size_t n;
    while ((n = fread(chunk, 1, sizeof(chunk), file)) > 0)
        prelude.append(chunk, n);
    fclose(file);

    Luau::CompileOptions options;
    options.debugLevel = 1;
    std::string bytecode = Luau::compile(prelude, options);
    if (luau_load(L, "=prelude", bytecode.data(), bytecode.size(), 0) != 0 || lua_pcall(L, 0, 0, 0) != 0)
    {
        fprintf(stderr, "prelude failed: %s\n", lua_tostring(L, -1));
        return 1;
    }
    writeLine("Iready", 6);

    double nextStep = nowSeconds();
    while (!inputClosed || !queued.empty())
    {
        int waitMs = int((nextStep - nowSeconds()) * 1000);
        readAvailable(waitMs > 0 ? waitMs : 0);
        while (!queued.empty())
        {
            std::string line = queued.front();
            queued.pop_front();
            lua_pushlstring(L, line.data(), line.size());
            callGlobal(L, "__dispatch", 1);
        }
        if (nowSeconds() >= nextStep)
        {
            lua_pushnumber(L, nowSeconds());
            callGlobal(L, "__step", 1);
            lua_gc(L, LUA_GCSTEP, 0);
            nextStep = nowSeconds() + 1.0 / 60.0;
        }
    }
    lua_close(L);
    return 0;
}
