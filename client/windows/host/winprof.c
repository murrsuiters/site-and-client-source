// Windows: a sampling profiler for the engine's main thread, written to player.log every 10 seconds.
// About 1000 times a second the thread is paused for a moment and its instruction address recorded. The report
// lists the share of samples per module (reggie-player.exe = engine and host code, libGLESv2 = ANGLE, nvwgf2umx /
// d3d11 = the GPU driver, ntdll/KERNELBASE = waiting) and the busiest addresses inside reggie-player.exe as offsets
// from its base, which the debug copy of the exe turns into function names (llvm-symbolizer).
#ifdef _WIN32
#include "host.h"
#include <windows.h>
#include <psapi.h>
#include <stdio.h>
#include <stdlib.h>
#include <stdbool.h>
#include <string.h>

#define MAX_MODS 256
#define NBUCKET 65536

typedef struct { uint32_t rva; const char* name; } Export;
typedef struct { uintptr_t base, end; char name[48]; unsigned n; Export* ex; int nex; bool ex_loaded; } Mod;
static Mod g_mods[MAX_MODS];
static int g_nmods;
static unsigned g_other, g_total;
static uintptr_t g_exe_base, g_exe_end;
static struct { uint32_t key; unsigned n; } g_buckets[NBUCKET];  // key: exe offset / 64, plus 1
static HANDLE g_target;
// samples outside the exe by (module, nearest exported function below the address)
#define NFN 4096
static struct { uint32_t key; unsigned n; } g_fns[NFN];  // key: module index << 20 | export index, plus 1

static int by_rva(const void* a, const void* b) {
  uint32_t x = ((const Export*)a)->rva, y = ((const Export*)b)->rva;
  return x < y ? -1 : x > y;
}

// The module's exported functions sorted by address (read from its export directory, in memory).
static void load_exports(Mod* m) {
  m->ex_loaded = true;
  const uint8_t* base = (const uint8_t*)m->base;
  const IMAGE_DOS_HEADER* dos = (const IMAGE_DOS_HEADER*)base;
  if (dos->e_magic != IMAGE_DOS_SIGNATURE) return;
  const IMAGE_NT_HEADERS64* nt = (const IMAGE_NT_HEADERS64*)(base + dos->e_lfanew);
  const IMAGE_DATA_DIRECTORY* dd = &nt->OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_EXPORT];
  if (!dd->VirtualAddress || !dd->Size) return;
  const IMAGE_EXPORT_DIRECTORY* ed = (const IMAGE_EXPORT_DIRECTORY*)(base + dd->VirtualAddress);
  const uint32_t* fns = (const uint32_t*)(base + ed->AddressOfFunctions);
  const uint32_t* names = (const uint32_t*)(base + ed->AddressOfNames);
  const uint16_t* ords = (const uint16_t*)(base + ed->AddressOfNameOrdinals);
  m->ex = calloc(ed->NumberOfNames ? ed->NumberOfNames : 1, sizeof(Export));
  if (!m->ex) return;
  for (DWORD i = 0; i < ed->NumberOfNames; i++) {
    uint32_t rva = fns[ords[i]];
    if (rva >= dd->VirtualAddress && rva < dd->VirtualAddress + dd->Size) continue;  // forwarded
    m->ex[m->nex].rva = rva;
    m->ex[m->nex].name = (const char*)(base + names[i]);
    m->nex++;
  }
  qsort(m->ex, m->nex, sizeof(Export), by_rva);
}

static int find_export(Mod* m, uint32_t rva) {
  if (!m->ex_loaded) load_exports(m);
  int lo = 0, hi = m->nex - 1, best = -1;
  while (lo <= hi) {
    int mid = (lo + hi) / 2;
    if (m->ex[mid].rva <= rva) best = mid, lo = mid + 1;
    else hi = mid - 1;
  }
  return best;
}

static void load_modules(void) {
  HMODULE mods[MAX_MODS];
  DWORD need = 0;
  if (!EnumProcessModules(GetCurrentProcess(), mods, sizeof mods, &need)) return;
  int n = (int)(need / sizeof(HMODULE));
  if (n > MAX_MODS) n = MAX_MODS;
  for (int i = 0; i < n; i++) {
    MODULEINFO mi;
    if (!GetModuleInformation(GetCurrentProcess(), mods[i], &mi, sizeof mi)) continue;
    uintptr_t b = (uintptr_t)mi.lpBaseOfDll;
    int j;
    for (j = 0; j < g_nmods; j++)
      if (g_mods[j].base == b) break;
    if (j < g_nmods || g_nmods == MAX_MODS) continue;
    Mod* m = &g_mods[g_nmods++];
    m->base = b;
    m->end = b + mi.SizeOfImage;
    m->n = 0;
    char path[MAX_PATH];
    if (!GetModuleFileNameA(mods[i], path, sizeof path)) strcpy(path, "?");
    const char* s = strrchr(path, '\\');
    s = s ? s + 1 : path;
    strncpy(m->name, s, sizeof m->name - 1);
    if (mods[i] == GetModuleHandleA(NULL)) g_exe_base = m->base, g_exe_end = m->end;
  }
}

static Mod* find_mod(uintptr_t pc) {
  for (int i = 0; i < g_nmods; i++)
    if (pc >= g_mods[i].base && pc < g_mods[i].end) return &g_mods[i];
  return NULL;
}

static void count(uintptr_t pc) {
  g_total++;
  Mod* m = find_mod(pc);
  if (!m) {
    load_modules();  // a DLL loaded since the last look
    m = find_mod(pc);
  }
  if (!m) { g_other++; return; }
  m->n++;
  if (pc < g_exe_base || pc >= g_exe_end) {
    int e = find_export(m, (uint32_t)(pc - m->base));
    uint32_t key = ((uint32_t)(m - g_mods) << 20 | (uint32_t)(e + 1)) + 1;
    uint32_t h = (key * 2654435761u) & (NFN - 1);
    for (int probe = 0; probe < NFN; probe++, h = (h + 1) & (NFN - 1)) {
      if (g_fns[h].key == key) { g_fns[h].n++; return; }
      if (!g_fns[h].key) { g_fns[h].key = key; g_fns[h].n = 1; return; }
    }
    return;
  }
  uint32_t key = (uint32_t)((pc - g_exe_base) >> 6) + 1;
  uint32_t h = (key * 2654435761u) & (NBUCKET - 1);
  for (int probe = 0; probe < NBUCKET; probe++, h = (h + 1) & (NBUCKET - 1)) {
    if (g_buckets[h].key == key) { g_buckets[h].n++; return; }
    if (!g_buckets[h].key) { g_buckets[h].key = key; g_buckets[h].n = 1; return; }
  }
}

static int by_count_desc(const void* a, const void* b) {
  unsigned x = *(const unsigned*)a, y = *(const unsigned*)b;
  return x < y ? 1 : x > y ? -1 : 0;
}

static void report(void) {
  if (!g_total) return;
  char line[1024];
  int len = snprintf(line, sizeof line, "[prof] %u samples:", g_total);
  // modules, busiest first (a selection sort over the few that have samples)
  for (int k = 0; k < 10; k++) {
    int best = -1;
    for (int i = 0; i < g_nmods; i++)
      if (g_mods[i].n && (best < 0 || g_mods[i].n > g_mods[best].n)) best = i;
    if (best < 0) break;
    len += snprintf(line + len, sizeof line - len, " %s %.1f%%", g_mods[best].name, 100.0 * g_mods[best].n / g_total);
    g_mods[best].n = 0;
    if (len >= (int)sizeof line - 80) break;
  }
  if (g_other) snprintf(line + len, sizeof line - len, " other %.1f%%", 100.0 * g_other / g_total);
  host_log("%s", line);
  for (int i = 0; i < g_nmods; i++) g_mods[i].n = 0;
  // the busiest 64-byte spans of reggie-player.exe
  static struct { unsigned n; uint32_t key; } top[NBUCKET];
  int nt = 0;
  for (int i = 0; i < NBUCKET; i++)
    if (g_buckets[i].key) top[nt].n = g_buckets[i].n, top[nt].key = g_buckets[i].key, nt++;
  qsort(top, nt, sizeof top[0], by_count_desc);
  len = snprintf(line, sizeof line, "[prof] exe:");
  for (int i = 0; i < nt && i < 40; i++) {
    len += snprintf(line + len, sizeof line - len, " %x=%.1f", (top[i].key - 1) << 6, 100.0 * top[i].n / g_total);
    if (len >= (int)sizeof line - 40) break;
  }
  host_log("%s", line);
  memset(g_buckets, 0, sizeof g_buckets);
  // the busiest functions in the DLLs (named by the nearest export at or below the address)
  nt = 0;
  for (int i = 0; i < NFN; i++)
    if (g_fns[i].key) top[nt].n = g_fns[i].n, top[nt].key = g_fns[i].key, nt++;
  qsort(top, nt, sizeof top[0], by_count_desc);
  len = snprintf(line, sizeof line, "[prof] dll:");
  for (int i = 0; i < nt && i < 25; i++) {
    uint32_t k = top[i].key - 1;
    Mod* m = &g_mods[k >> 20];
    int e = (int)(k & 0xFFFFF) - 1;
    len += snprintf(line + len, sizeof line - len, " %s!%s=%.1f", m->name, e >= 0 && e < m->nex ? m->ex[e].name : "?",
                    100.0 * top[i].n / g_total);
    if (len >= (int)sizeof line - 80) break;
  }
  host_log("%s", line);
  memset(g_fns, 0, sizeof g_fns);
  g_total = g_other = 0;
}

static DWORD WINAPI prof_main(LPVOID arg) {
  (void)arg;
  load_modules();
  DWORD last = GetTickCount();
  for (;;) {
    Sleep(1);
    // Nothing that can take a lock (no allocation, no logging) while the thread is paused.
    if (SuspendThread(g_target) == (DWORD)-1) return 0;
    CONTEXT ctx;
    memset(&ctx, 0, sizeof ctx);
    ctx.ContextFlags = CONTEXT_CONTROL;
    BOOL ok = GetThreadContext(g_target, &ctx);
    ResumeThread(g_target);
    if (ok) count((uintptr_t)ctx.Rip);
    if (GetTickCount() - last >= 10000) {
      report();
      last = GetTickCount();
    }
  }
}

// Called on the engine's main thread once its frame loop starts.
void host_profile_start(void) {
  if (g_target) return;
  if (!DuplicateHandle(GetCurrentProcess(), GetCurrentThread(), GetCurrentProcess(), &g_target,
                       THREAD_SUSPEND_RESUME | THREAD_GET_CONTEXT | THREAD_QUERY_INFORMATION, FALSE, 0))
    return;
  HANDLE th = CreateThread(NULL, 0, prof_main, NULL, 0, NULL);
  if (th) CloseHandle(th);
}
#endif
