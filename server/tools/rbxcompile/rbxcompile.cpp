// rbxcompile: compile Luau source to bytecode in the client's encoded form.
//
//   rbxcompile [--raw] [--no-mutable-globals] [-O<n>] [-g<n>] < source.luau > out.luauc
//
// The Roblox client expects replicated script bytecode with every opcode byte
// encoded as (op * 227) mod 256. --raw skips that encoding (for comparison).
// Requires the small Luau patch in tools/rbxcompile/luau-opcode-encoding.patch
// (current Luau no longer exposes BytecodeEncoder). Build with build.sh.
#include "Luau/Compiler.h"
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <iostream>
#include <iterator>
#include <string>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

extern bool gRbxEncodeOpcodes;

int main(int argc, char** argv)
{
#ifdef _WIN32
    // Bytecode is binary: in text mode Windows writes every 0x0A byte as
    // 0D 0A, which corrupts it (the client then crashes running it).
    _setmode(_fileno(stdin), _O_BINARY);
    _setmode(_fileno(stdout), _O_BINARY);
#endif
    bool raw = false, noMutableGlobals = false;
    int optimization = 1, debug = 1;
    for (int i = 1; i < argc; ++i)
    {
        if (std::strcmp(argv[i], "--raw") == 0)
            raw = true;
        else if (std::strcmp(argv[i], "--no-mutable-globals") == 0)
            noMutableGlobals = true;
        else if (std::strncmp(argv[i], "-O", 2) == 0)
            optimization = std::atoi(argv[i] + 2);
        else if (std::strncmp(argv[i], "-g", 2) == 0)
            debug = std::atoi(argv[i] + 2);
    }
    std::string source((std::istreambuf_iterator<char>(std::cin)), std::istreambuf_iterator<char>());
    Luau::CompileOptions options;
    options.optimizationLevel = optimization;
    options.debugLevel = debug;
    // Roblox's own list: globals a script may not assume constant. Without it
    // the compiler turns a chain like workspace.CurrentCamera.CFrame into an
    // import, which the VM resolves once when the script loads, so the script
    // reads the camera's CFrame from load time forever (GOATED(ECH)'s
    // SmartBone saw the camera at 0,8,5 and never moved a bone).
    // --no-mutable-globals restores the old output (comparisons only).
    static const char* const kMutableGlobals[] = {"Game", "Workspace", "SharedTable", "game", "plugin", "script", "shared", "workspace", "_G", nullptr};
    if (!noMutableGlobals)
        options.mutableGlobals = kMutableGlobals;
    gRbxEncodeOpcodes = !raw;
    std::string bytecode = Luau::compile(source, options);
    std::fwrite(bytecode.data(), 1, bytecode.size(), stdout);
    // A leading 0 byte means the compile failed; the rest is the error message.
    return bytecode.empty() || bytecode[0] == 0 ? 1 : 0;
}
