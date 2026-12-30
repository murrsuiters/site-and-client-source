#pragma once
#include "host.h"
// An argument or result of an embind call: a string (s, n), a number (d) or an integer or bool (i).
typedef struct { const char* s; size_t n; double d; int64_t i; } EmArg;
// Calls the engine function registered under this name. Returns 0, or -1 when there is none or the count is wrong.
// A string result is malloc'd in ret->s (free it).
int embind_callv(HostThread* t, const char* name, int argc, const EmArg* args, EmArg* ret);
#define EM_S(str) ((EmArg){.s = (str)})
#define EM_I(v) ((EmArg){.i = (v), .d = (double)(v)})
#define EM_D(v) ((EmArg){.d = (v), .i = (int64_t)(v)})
