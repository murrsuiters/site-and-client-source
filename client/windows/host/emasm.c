// The engine's EM_ASM snippets: inline JavaScript in WebClient.js (the ASM_CONSTS table), keyed by the
// address of their source in the engine's memory. Each is redone here in C. The addresses are those of
// engine 0.748.0.7481526 (WebClient.wasm version-1ef59424f70d4932); any other build moves them.
#include "host.h"
#include <time.h>

// Arguments are packed by signature: 'i' and 'p' take 4 bytes, 'j' (i64) and 'd' 8 bytes aligned to 8.
int emasm_decode(uint32_t sig, uint32_t args, double* out, int64_t* outi, bool* is_i64) {
  int n = 0;
  for (uint8_t c; (c = MEM[sig++]) && n < 16; n++) {
    bool wide = c != 'i' && c != 'p';
    if (wide && (args & 7)) args += 4;
    is_i64[n] = c == 'j';
    if (c == 'p') out[n] = rd32(args), outi[n] = rd32(args);
    else if (c == 'i') out[n] = rdi32(args), outi[n] = rdi32(args);
    else if (c == 'j') outi[n] = (int64_t)rd64(args), out[n] = (double)outi[n];
    else out[n] = rdf64(args), outi[n] = (int64_t)out[n];
    args += wide ? 8 : 4;
  }
  return n;
}

double emasm_run(HostThread* t, uint32_t code, uint32_t sig, uint32_t args) {
  double v[16];
  int64_t vi[16];
  bool isi[16];
  int n = emasm_decode(sig, args, v, vi, isi);
  return emasm_run_values(t, code, v, n);
}

// hooks other parts of the host fill in (weak defaults here)
__attribute__((weak)) void host_game_exit(const char* reason, int code) { host_log("game exit: %s (%d)", reason, code); }
__attribute__((weak)) void host_toggle_fullscreen(void) {}
__attribute__((weak)) void host_open_url(const char* url) { host_log("open url: %s", url); }
__attribute__((weak)) void host_save_ixp(const char* json, size_t n) { (void)json; (void)n; }
__attribute__((weak)) double audio_script_create(void) { return 48000; }
__attribute__((weak)) void audio_script_node(int channels, int frames) { (void)channels; (void)frames; }
__attribute__((weak)) void audio_script_connect(void) {}
__attribute__((weak)) void audio_script_disconnect(void) {}
__attribute__((weak)) void audio_script_output(uint32_t src, int offset, int frames, int channels) {
  (void)src; (void)offset; (void)frames; (void)channels;
}
__attribute__((weak)) void audio_set_running(int on) { (void)on; }
__attribute__((weak)) double audio_sample_rate(void) { return 48000; }
__attribute__((weak)) uint32_t host_random_u32(void) { return (uint32_t)rand(); }

static const char* exit_reason(uint32_t code) {
  switch (code) {
    case 9099404: case 9099461: return "native_exit";
    case 9099518: return "teleport_failed";
    case 9099717: return "join_failed";
    case 9099902: return "leave";
    default: return "?";
  }
}

double emasm_run_values(HostThread* t, uint32_t code, const double* v, int n) {
  (void)t;
  (void)n;
  switch (code) {
    case 9098847: return 0;  // navigator.webdriver
    case 9098887: host_log("main() entered"); return 0;
    case 9099052: host_log("experience left (%g)", v[0]); return 0;
    case 9099118:  // loading status: (failure, source, message, errorCode, statusCode)
      host_log("[loading] %s %s: %s (error %g, status %g)", v[0] ? "failure" : "status",
               v[1] == 1 ? "join" : v[1] == 2 ? "teleport" : "gui-service", cstr((uint32_t)v[2]), v[3], v[4]);
      return 0;
    case 9099404: case 9099461: case 9099902: host_game_exit(exit_reason(code), 0); return 0;
    case 9099518: case 9099717: host_game_exit(exit_reason(code), (int)v[0]); return 0;
    case 9099595: host_log("default loading screen removed (%g)", v[0]); return 0;
    case 9099687: return now_ms();
    case 9099790: return 0;  // __wasmPreInitTime
    case 9099832: host_log("experience joined (%g)", v[0]); return 0;
    case 9099953: return 0;  // installs the browser's "open in new tab" prompt
    case 9102932: case 9103046: case 9106623: return 0;  // web view tab state, close
    case 9103637: return 0;                              // web view mutate
    case 9104828: host_open_url(cstr((uint32_t)v[0])); return 0;  // web view in a new tab: (url, title, ...)
    case 9107053: host_open_url(cstr((uint32_t)v[0])); return 0;  // create web view: (url, title, ...)
    case 9111537: host_toggle_fullscreen(); return 0;
    case 9111863: host_log("engine crash: %s: %s", cstr((uint32_t)v[0]), cstr((uint32_t)v[1])); return 0;
    case 9111979: return 0;  // FMOD DSP buffer override: Android only
    // FMOD output. We say AudioWorklet is missing so FMOD uses the ScriptProcessor path (mixing on this thread).
    case 9112441: return 0;
    case 9112730: case 9113734: case 9113952: case 9115094: case 9115715: case 9115926: case 9116344:
    case 9117251: case 9117293: return 0;
    case 9114224: return 0;
    case 9114286: return 2;    // speaker channels
    case 9114701: return -1;   // no AudioWorkletNode
    case 9115514: case 9117655: return audio_sample_rate();
    case 9116868: return -1;   // no shared buffers for the worklet
    case 9117579: audio_script_disconnect(); return 0;
    case 9117632: audio_set_running(0); return 0;
    case 9117856: audio_script_node((int)v[0], (int)v[1]); return 0;
    case 9117920: audio_script_output((uint32_t)v[0], (int)v[1], (int)v[2], (int)v[3]); return 0;
    case 9118195: audio_set_running(1); return 0;
    case 9118217: return audio_script_create();
    case 9118423: audio_script_connect(); return 0;
    // WebGPU (webgpu.c): is there a device (Module.preinitializedWebGPUDevice), watch it, was it lost
    case 9118661: return webgpu_device_ready() ? 1 : 0;
    case 9118718: return 0;
    case 9118945: return webgpu_device_lost() ? 1 : 0;
    case 9119019: host_save_ixp(cstr((uint32_t)v[0]), (size_t)v[1]); return 0;
    case 9119097: host_log("[wasm-cors] engine sent non-allowlisted request header: %s", cstr((uint32_t)v[0])); return 0;
    case 9119194: {  // microprofile dump: (name, data, size, binary)
      const char* name = strrchr(cstr((uint32_t)v[0]), '/');
      name = name ? name + 1 : cstr((uint32_t)v[0]);
      FILE* f = fopen(*name ? name : "MicroProfilerDump.html", "wb");
      if (f) fwrite(MEM + (uint32_t)v[1], 1, (size_t)v[2], f), fclose(f);
      return 0;
    }
    case 9119603: return 0;  // wasmOffsetConverter
    case 9119660: return 0;  // random source init
    case 9120436: return host_random_u32();
  }
  host_fatal("unknown EM_ASM snippet at %u", code);
}
