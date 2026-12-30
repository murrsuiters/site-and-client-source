// WebGPU: the emwgpu*/wgpu* imports and presentBrowserFrame, on wgpu-native (wgpu_native.dll / libwgpu_native.so).
//
// In the browser the page hands the engine a GPUDevice (Module.preinitializedWebGPUDevice; EM_ASM 9118661 asks) and
// emdawnwebgpu's JS glue turns each import into a call on a JS object: the wasm side allocates a handle for every
// object (emwgpuCreate*), and the glue keeps handle -> JS object. Here the same handles map to wgpu-native objects,
// and each wasm32 descriptor is copied into the native layout (same webgpu.h, same enum values; pointers and
// size_t differ). The offsets below are the ones the glue reads (client/engine/webclient/WebClient.js).
//
// The library is loaded at run time: without it, or without a usable adapter, the player reports no device and the
// engine draws with GL (gl.c) as before. --renderer gl forces GL; REGGIE_WGPU_BACKEND=vulkan|dx12|gl picks a backend.
//
// All of this runs on the main thread (the glue's objects only exist on the page's thread too). Map and
// compilation-info callbacks are delivered from the main loop, like the glue's promise callbacks.
#include "host.h"
#include "../third_party/wgpu/wgpu.h"
#ifdef _WIN32
#include <windows.h>
#else
#include <dlfcn.h>
#include <unistd.h>
#endif

#define T (self->t)
#define INST (&cur_thread()->inst)

// ---- the library ----
#define WGPU_FUNCS(X)                                                                                                   \
  X(CreateInstance) X(InstanceCreateSurface) X(InstanceRequestAdapter) X(InstanceProcessEvents)                      \
  X(AdapterRequestDevice) X(AdapterGetLimits) X(AdapterHasFeature) X(AdapterGetInfo) X(AdapterInfoFreeMembers)        \
  X(DeviceGetQueue) X(DeviceGetLimits) X(DeviceHasFeature) X(DeviceCreateBuffer) X(DeviceCreateShaderModule)          \
  X(DeviceDestroy) X(DeviceCreateBindGroup) X(DeviceCreateBindGroupLayout) X(DeviceCreateCommandEncoder)              \
  X(DeviceCreateComputePipeline) X(DeviceCreatePipelineLayout) X(DeviceCreateQuerySet) X(DeviceCreateRenderPipeline)  \
  X(DeviceCreateSampler) X(DeviceCreateTexture)                                                                       \
  X(BufferGetConstMappedRange) X(BufferMapAsync) X(BufferUnmap) X(BufferGetSize)                                      \
  X(CommandEncoderBeginComputePass) X(CommandEncoderBeginRenderPass) X(CommandEncoderCopyBufferToBuffer)              \
  X(CommandEncoderCopyTextureToBuffer) X(CommandEncoderCopyTextureToTexture) X(CommandEncoderFinish)                  \
  X(CommandEncoderPopDebugGroup) X(CommandEncoderPushDebugGroup) X(CommandEncoderResolveQuerySet)                     \
  X(ComputePassEncoderDispatchWorkgroups) X(ComputePassEncoderEnd) X(ComputePassEncoderPopDebugGroup)                 \
  X(ComputePassEncoderPushDebugGroup) X(ComputePassEncoderSetBindGroup) X(ComputePassEncoderSetPipeline)              \
  X(QueueSubmit) X(QueueWriteBuffer) X(QueueWriteTexture)                                                             \
  X(RenderPassEncoderDraw) X(RenderPassEncoderDrawIndexed) X(RenderPassEncoderEnd) X(RenderPassEncoderPopDebugGroup)  \
  X(RenderPassEncoderPushDebugGroup) X(RenderPassEncoderSetBindGroup) X(RenderPassEncoderSetIndexBuffer)              \
  X(RenderPassEncoderSetPipeline) X(RenderPassEncoderSetScissorRect) X(RenderPassEncoderSetStencilReference)          \
  X(RenderPassEncoderSetVertexBuffer) X(RenderPassEncoderSetViewport)                                                 \
  X(SurfaceConfigure) X(SurfaceGetCapabilities) X(SurfaceCapabilitiesFreeMembers) X(SurfaceGetCurrentTexture)         \
  X(SurfacePresent)                                                                                                   \
  X(TextureCreateView) X(TextureGetDepthOrArrayLayers) X(TextureGetDimension) X(TextureGetUsage) X(TextureGetWidth)  \
  X(TextureGetHeight) X(TextureGetFormat) X(RenderPipelineGetBindGroupLayout)                                          \
  X(AdapterRelease) X(BindGroupRelease) X(BindGroupLayoutRelease) X(BufferRelease) X(CommandBufferRelease)            \
  X(CommandEncoderRelease) X(ComputePassEncoderRelease) X(ComputePipelineRelease) X(DeviceRelease)                    \
  X(PipelineLayoutRelease) X(QuerySetRelease) X(QueueRelease) X(RenderPassEncoderRelease) X(RenderPipelineRelease)    \
  X(SamplerRelease) X(ShaderModuleRelease) X(SurfaceRelease) X(TextureRelease) X(TextureViewRelease)

static struct {
#define X(n) WGPUProc##n n;
  WGPU_FUNCS(X)
#undef X
  WGPUBool (*DevicePoll)(WGPUDevice, WGPUBool, WGPUSubmissionIndex const*);
  void (*SetLogCallback)(WGPULogCallback, void*);
  void (*SetLogLevel)(WGPULogLevel);
} W;

static bool load_library(void) {
#ifdef _WIN32
  HMODULE lib = LoadLibraryA("wgpu_native.dll");
#define SYM(name) (void*)GetProcAddress(lib, name)
#else
  void* lib = dlopen("libwgpu_native.so", RTLD_NOW | RTLD_LOCAL);
  if (!lib) {  // next to the executable
    char path[4096];
    ssize_t n = readlink("/proc/self/exe", path, sizeof path - 32);
    if (n > 0) {
      path[n] = 0;
      char* slash = strrchr(path, '/');
      if (slash) strcpy(slash + 1, "libwgpu_native.so"), lib = dlopen(path, RTLD_NOW | RTLD_LOCAL);
    }
  }
#define SYM(name) dlsym(lib, name)
#endif
  if (!lib) {
#ifdef _WIN32  // 126: the DLL, or the Visual C++ runtime it needs (vcruntime140.dll), is missing
    host_log("[webgpu] could not load wgpu_native.dll (error %lu); drawing with GL", GetLastError());
#else
    host_log("[webgpu] no wgpu_native library next to the player (%s); drawing with GL", dlerror());
#endif
    return false;
  }
#define X(n)                                                     \
  if (!(W.n = (WGPUProc##n)SYM("wgpu" #n))) {                    \
    host_log("[webgpu] wgpu_native has no wgpu" #n "; drawing with GL"); \
    return false;                                                \
  }
  WGPU_FUNCS(X)
#undef X
  W.DevicePoll = (WGPUBool(*)(WGPUDevice, WGPUBool, WGPUSubmissionIndex const*))SYM("wgpuDevicePoll");
  W.SetLogCallback = (void (*)(WGPULogCallback, void*))SYM("wgpuSetLogCallback");
  W.SetLogLevel = (void (*)(WGPULogLevel))SYM("wgpuSetLogLevel");
#undef SYM
  return true;
}

// ---- handles: wasm object pointer -> native object ----
enum { O_ADAPTER = 1, O_BINDGROUP, O_BGLAYOUT, O_BUFFER, O_CMDBUF, O_CMDENC, O_CPASS, O_CPIPE, O_DEVICE, O_PLAYOUT,
       O_QUERYSET, O_QUEUE, O_RPASS, O_RPIPE, O_SAMPLER, O_SHADER, O_SURFACE, O_TEXTURE, O_VIEW };

typedef struct {
  uint32_t key;  // 0: empty
  uint8_t type;
  bool borrowed;  // not ours to release (the device, its queue, the window's surface)
  bool mapped;    // a buffer with a pending or live mapping (the glue's bufferOnUnmaps)
  bool ready;     // ... and the mapping is live (mapAsync finished, or mapped at creation)
  void* obj;
  uint32_t* ranges;  // wasm copies of mapped ranges, freed at unmap
  uint32_t nranges, cranges;
  uint32_t unused_vb;  // a render pipeline's vertex buffer slots with no attributes (filled with a dummy buffer)
  uint32_t errs;       // a command encoder: the error count when it was created
  bool bad;            // a command buffer encoded while an error was reported (wgpu-native aborts on submitting it)
} Slot;

static Slot* g_slots;
static uint32_t g_cap, g_count;

static inline uint32_t slot_hash(uint32_t k) { return (k * 2654435761u) >> 3; }

static Slot* slot_find(uint32_t k) {
  if (!k || !g_cap) return NULL;
  for (uint32_t i = slot_hash(k) & (g_cap - 1);; i = (i + 1) & (g_cap - 1)) {
    if (g_slots[i].key == k) return &g_slots[i];
    if (!g_slots[i].key) return NULL;
  }
}

static inline void* OBJ(uint32_t k) {
  Slot* s = slot_find(k);
  return s ? s->obj : NULL;
}

static void slot_put(uint32_t k, void* obj, int type, bool borrowed);

static void slots_grow(void) {
  Slot* old = g_slots;
  uint32_t oc = g_cap;
  g_cap = oc ? oc * 2 : 4096;
  g_slots = calloc(g_cap, sizeof *g_slots);
  g_count = 0;
  for (uint32_t i = 0; i < oc; i++)
    if (old[i].key) {
      Slot s = old[i];
      slot_put(s.key, s.obj, s.type, s.borrowed);
      Slot* n = slot_find(s.key);
      n->mapped = s.mapped, n->ready = s.ready, n->ranges = s.ranges, n->nranges = s.nranges, n->cranges = s.cranges;
      n->unused_vb = s.unused_vb, n->errs = s.errs, n->bad = s.bad;
    }
  free(old);
}

static void slot_put(uint32_t k, void* obj, int type, bool borrowed) {
  if (!k) return;
  if ((g_count + 1) * 2 > g_cap) slots_grow();
  uint32_t i = slot_hash(k) & (g_cap - 1);
  while (g_slots[i].key && g_slots[i].key != k) i = (i + 1) & (g_cap - 1);
  if (!g_slots[i].key) g_count++;
  g_slots[i] = (Slot){.key = k, .type = (uint8_t)type, .borrowed = borrowed, .obj = obj};
}

static void slot_remove(Slot* s) {  // linear probing: shift the following run back
  uint32_t i = (uint32_t)(s - g_slots);
  g_slots[i].key = 0;
  g_count--;
  for (uint32_t j = (i + 1) & (g_cap - 1); g_slots[j].key; j = (j + 1) & (g_cap - 1)) {
    uint32_t h = slot_hash(g_slots[j].key) & (g_cap - 1);
    bool between = i <= j ? (i < h && h <= j) : (i < h || h <= j);
    if (between) continue;
    g_slots[i] = g_slots[j];
    g_slots[j].key = 0;
    i = j;
  }
}

static void release_obj(int type, void* o) {
  if (!o) return;
  switch (type) {
    case O_ADAPTER: W.AdapterRelease(o); break;
    case O_BINDGROUP: W.BindGroupRelease(o); break;
    case O_BGLAYOUT: W.BindGroupLayoutRelease(o); break;
    case O_BUFFER: W.BufferRelease(o); break;
    case O_CMDBUF: W.CommandBufferRelease(o); break;
    case O_CMDENC: W.CommandEncoderRelease(o); break;
    case O_CPASS: W.ComputePassEncoderRelease(o); break;
    case O_CPIPE: W.ComputePipelineRelease(o); break;
    case O_DEVICE: W.DeviceRelease(o); break;
    case O_PLAYOUT: W.PipelineLayoutRelease(o); break;
    case O_QUERYSET: W.QuerySetRelease(o); break;
    case O_QUEUE: W.QueueRelease(o); break;
    case O_RPASS: W.RenderPassEncoderRelease(o); break;
    case O_RPIPE: W.RenderPipelineRelease(o); break;
    case O_SAMPLER: W.SamplerRelease(o); break;
    case O_SHADER: W.ShaderModuleRelease(o); break;
    case O_SURFACE: W.SurfaceRelease(o); break;
    case O_TEXTURE: W.TextureRelease(o); break;
    case O_VIEW: W.TextureViewRelease(o); break;
  }
}

// ---- scratch memory for one call's native descriptors ----
static uint8_t g_arena[256 << 10];
static size_t g_arena_used;
static void* g_arena_extra[64];
static int g_arena_nextra;

static void* A(size_t n) {
  n = (n + 15) & ~(size_t)15;
  if (g_arena_used + n <= sizeof g_arena) {
    void* p = g_arena + g_arena_used;
    g_arena_used += n;
    memset(p, 0, n);
    return p;
  }
  void* p = calloc(1, n);
  if (g_arena_nextra < 64) g_arena_extra[g_arena_nextra++] = p;  // (a descriptor this large never happens)
  return p;
}

static void arena_reset(void) {
  g_arena_used = 0;
  while (g_arena_nextra) free(g_arena_extra[--g_arena_nextra]);
}

// ---- reading wasm32 descriptors ----
static inline WGPUStringView SV(uint32_t a) {
  uint32_t p = rd32(a), n = rd32(a + 4);
  return (WGPUStringView){p ? (const char*)MEM + p : NULL, n == 0xFFFFFFFFu ? WGPU_STRLEN : n};
}

static WGPUConstantEntry* consts(uint32_t n, uint32_t p) {
  if (!n) return NULL;
  WGPUConstantEntry* c = A(n * sizeof *c);
  for (uint32_t i = 0; i < n; i++) c[i].key = SV(p + 24 * i + 4), c[i].value = rdf64(p + 24 * i + 16);
  return c;
}

static WGPUExtent3D extent(uint32_t a) { return (WGPUExtent3D){rd32(a), rd32(a + 4), rd32(a + 8)}; }

static WGPUTexelCopyTextureInfo copy_texture(uint32_t a) {
  return (WGPUTexelCopyTextureInfo){.texture = OBJ(rd32(a)), .mipLevel = rd32(a + 4),
                                    .origin = {rd32(a + 8), rd32(a + 12), rd32(a + 16)}, .aspect = rd32(a + 20)};
}

static WGPUTexelCopyBufferLayout copy_layout(uint32_t a) {
  // wgpu-native aborts on a stride of 0 (the browser reports it as a validation error); treat it as undefined.
  uint32_t bpr = rd32(a + 8), rpi = rd32(a + 12);
  return (WGPUTexelCopyBufferLayout){.offset = rd64(a), .bytesPerRow = bpr ? bpr : WGPU_COPY_STRIDE_UNDEFINED,
                                     .rowsPerImage = rpi ? rpi : WGPU_COPY_STRIDE_UNDEFINED};
}

static WGPUPassTimestampWrites* timestamp_writes(uint32_t a) {
  if (!a) return NULL;
  WGPUPassTimestampWrites* w = A(sizeof *w);
  w->querySet = OBJ(rd32(a + 4)), w->beginningOfPassWriteIndex = rd32(a + 8), w->endOfPassWriteIndex = rd32(a + 12);
  return w;
}

// ---- state ----
static int g_state;  // 0 not tried, 1 ready, -1 unavailable
static WGPUInstance g_instance;
static WGPUAdapter g_adapter;
static WGPUDevice g_device;
static uint32_t g_pass_vb;     // vertex buffer slots the engine has set in the current render pass
static WGPUBuffer g_dummy_vb;  // bound to a pipeline's unused vertex buffer slots
static WGPUQueue g_queue;
static WGPUSurface g_surface;
static WGPUTextureFormat g_format;
static WGPUPresentMode g_present_mode;
static WGPUSurfaceConfiguration g_surf_cfg;
static bool g_configured;
static bool g_copy_present;  // the window's textures take copies
static uint32_t g_device_handle;
static bool g_lost;
static unsigned g_presented;
static int g_pending;  // map callbacks not delivered yet
static bool g_poll_scheduled;

bool webgpu_device_ready(void) { return g_state == 1; }
bool webgpu_device_lost(void) { return g_lost; }
unsigned webgpu_frames_presented(void) { return g_presented; }

#define SVPTR(v) ((v).data ? (v).data : "")
#define SVLEN(v) ((int)(!(v).data ? 0 : (v).length == WGPU_STRLEN ? strlen((v).data) : (v).length))

static void log_cb(WGPULogLevel level, WGPUStringView msg, void* ud) {
  (void)ud;
  static const char* names[] = {"", "error", "warn", "info", "debug", "trace"};
  host_log("[wgpu %s] %.*s", level < 6 ? names[level] : "?", SVLEN(msg), SVPTR(msg));
}

static void sv_print(const char* what, WGPUStringView m) {
  size_t n = m.data ? (m.length == WGPU_STRLEN ? strlen(m.data) : m.length) : 0;
  host_log("[webgpu] %s: %.*s", what, (int)(n > 4000 ? 4000 : n), m.data ? m.data : "");
}

static uint32_t g_errors;  // errors reported so far (command buffers encoded meanwhile are not submitted)

static void error_cb(WGPUDevice const* d, WGPUErrorType type, WGPUStringView msg, void* u1, void* u2) {
  (void)d, (void)u1, (void)u2;
  g_errors++;
  static int n;
  if (n++ < 200) sv_print(type == WGPUErrorType_Validation ? "validation error" : "GPU error", msg);
}

static void lost_cb(WGPUDevice const* d, WGPUDeviceLostReason reason, WGPUStringView msg, void* u1, void* u2) {
  (void)d, (void)u1, (void)u2;
  if (reason == WGPUDeviceLostReason_Destroyed || reason == WGPUDeviceLostReason_CallbackCancelled) return;
  g_lost = true;
  sv_print("device lost", msg);
}

static void adapter_cb(WGPURequestAdapterStatus st, WGPUAdapter a, WGPUStringView msg, void* u1, void* u2) {
  (void)u2;
  if (st == WGPURequestAdapterStatus_Success) *(WGPUAdapter*)u1 = a;
  else sv_print("no adapter", msg);
}

static void device_cb(WGPURequestDeviceStatus st, WGPUDevice d, WGPUStringView msg, void* u1, void* u2) {
  (void)u2;
  if (st == WGPURequestDeviceStatus_Success) *(WGPUDevice*)u1 = d;
  else sv_print("no device", msg);
}

void* host_native_display(void);
void* host_native_window(void);
bool host_window_size(int* w, int* h);
bool host_window_focused(void);
double host_pixel_ratio(void);

static void drawable_size(uint32_t* w, uint32_t* h) {
  int ww = 0, wh = 0;
  host_window_size(&ww, &wh);
  double r = host_pixel_ratio();
  *w = (uint32_t)(ww * r + 0.5), *h = (uint32_t)(wh * r + 0.5);
  if (!*w) *w = 1;
  if (!*h) *h = 1;
}

// Creates the instance, the window's surface, a high-performance adapter and the device, as the page does
// (WasmPlayer.js: requestAdapter({powerPreference: "high-performance"}) and its list of optional features).
bool webgpu_init(void) {
  if (g_state) return g_state == 1;
  g_state = -1;
  if (!host_native_window() || !load_library()) return false;
  if (W.SetLogCallback) {
    W.SetLogCallback(log_cb, NULL);
    W.SetLogLevel(WGPULogLevel_Warn);
  }
  WGPUInstanceExtras extras = {.chain = {.sType = (WGPUSType)WGPUSType_InstanceExtras}};
  const char* be = getenv("REGGIE_WGPU_BACKEND");
  if (be && !strcmp(be, "vulkan")) extras.backends = WGPUInstanceBackend_Vulkan;
  else if (be && !strcmp(be, "dx12")) extras.backends = WGPUInstanceBackend_DX12;
  else if (be && !strcmp(be, "gl")) extras.backends = WGPUInstanceBackend_GL;
  else extras.backends = WGPUInstanceBackend_Primary;
  WGPUInstanceDescriptor idesc = {.nextInChain = &extras.chain};
  g_instance = W.CreateInstance(&idesc);
  if (!g_instance) {
    host_log("[webgpu] wgpuCreateInstance failed");
    return false;
  }
#ifdef _WIN32
  WGPUSurfaceSourceWindowsHWND src = {.chain = {.sType = WGPUSType_SurfaceSourceWindowsHWND},
                                      .hinstance = GetModuleHandleA(NULL), .hwnd = host_native_window()};
#else
  WGPUSurfaceSourceXlibWindow src = {.chain = {.sType = WGPUSType_SurfaceSourceXlibWindow},
                                     .display = host_native_display(), .window = (uint64_t)(uintptr_t)host_native_window()};
#endif
  WGPUSurfaceDescriptor sdesc = {.nextInChain = &src.chain};
  g_surface = W.InstanceCreateSurface(g_instance, &sdesc);
  if (!g_surface) {
    host_log("[webgpu] no surface for the window");
    return false;
  }
  WGPURequestAdapterOptions ao = {.powerPreference = WGPUPowerPreference_HighPerformance, .compatibleSurface = g_surface};
  W.InstanceRequestAdapter(g_instance, &ao,
                           (WGPURequestAdapterCallbackInfo){.mode = WGPUCallbackMode_AllowProcessEvents,
                                                            .callback = adapter_cb, .userdata1 = &g_adapter});
  for (int i = 0; i < 100 && !g_adapter; i++) W.InstanceProcessEvents(g_instance);
  if (!g_adapter) return false;
  WGPUAdapterInfo info = {0};
  if (W.AdapterGetInfo(g_adapter, &info) == WGPUStatus_Success) {
    static const char* backends[] = {"?", "null", "WebGPU", "D3D11", "D3D12", "Metal", "Vulkan", "OpenGL", "OpenGLES"};
    host_log("[webgpu] adapter: %.*s (%.*s), %s", SVLEN(info.device), SVPTR(info.device), SVLEN(info.description),
             SVPTR(info.description), info.backendType < 9 ? backends[info.backendType] : "?");
    W.AdapterInfoFreeMembers(info);
  }
  // The engine needs BC or ETC2 compressed textures, as the page checks.
  if (!W.AdapterHasFeature(g_adapter, WGPUFeatureName_TextureCompressionBC) &&
      !W.AdapterHasFeature(g_adapter, WGPUFeatureName_TextureCompressionETC2)) {
    host_log("[webgpu] the adapter has no BC or ETC2 texture compression");
    return false;
  }
  static const WGPUFeatureName wanted[] = {
      WGPUFeatureName_TextureCompressionBC, WGPUFeatureName_TextureCompressionBCSliced3D,
      WGPUFeatureName_TextureCompressionETC2, WGPUFeatureName_TextureCompressionASTC,
      WGPUFeatureName_TextureFormatsTier1, WGPUFeatureName_RG11B10UfloatRenderable,
      WGPUFeatureName_Float32Filterable, WGPUFeatureName_TimestampQuery};
  WGPUFeatureName feats[8];
  size_t nf = 0;
  for (size_t i = 0; i < sizeof wanted / sizeof *wanted; i++)
    if (W.AdapterHasFeature(g_adapter, wanted[i])) feats[nf++] = wanted[i];
  WGPUDeviceDescriptor dd = {
      .label = {"reggie", WGPU_STRLEN},
      .requiredFeatureCount = nf,
      .requiredFeatures = feats,
      .deviceLostCallbackInfo = {.mode = WGPUCallbackMode_AllowProcessEvents, .callback = lost_cb},
      .uncapturedErrorCallbackInfo = {.callback = error_cb},
  };
  W.AdapterRequestDevice(g_adapter, &dd,
                         (WGPURequestDeviceCallbackInfo){.mode = WGPUCallbackMode_AllowProcessEvents,
                                                         .callback = device_cb, .userdata1 = &g_device});
  for (int i = 0; i < 100 && !g_device; i++) W.InstanceProcessEvents(g_instance);
  if (!g_device) return false;
  g_queue = W.DeviceGetQueue(g_device);
  WGPUSurfaceCapabilities caps = {0};
  if (W.SurfaceGetCapabilities(g_surface, g_adapter, &caps) != WGPUStatus_Success || !caps.formatCount) {
    host_log("[webgpu] the surface reports no formats");
    return false;
  }
  g_copy_present = (caps.usages & WGPUTextureUsage_CopyDst) != 0;  // else each frame is drawn onto the window
  g_format = caps.formats[0];
  for (size_t i = 0; i < caps.formatCount; i++)
    if (caps.formats[i] == WGPUTextureFormat_BGRA8Unorm) { g_format = caps.formats[i]; break; }
  if (g_format != WGPUTextureFormat_BGRA8Unorm)
    for (size_t i = 0; i < caps.formatCount; i++)
      if (caps.formats[i] == WGPUTextureFormat_RGBA8Unorm) { g_format = caps.formats[i]; break; }
  // The engine paces its own frames (as with GL's swap interval 0): mailbox, else immediate, else vsync.
  g_present_mode = WGPUPresentMode_Fifo;
  for (size_t i = 0; i < caps.presentModeCount; i++)
    if (caps.presentModes[i] == WGPUPresentMode_Mailbox) g_present_mode = WGPUPresentMode_Mailbox;
  if (g_present_mode == WGPUPresentMode_Fifo)
    for (size_t i = 0; i < caps.presentModeCount; i++)
      if (caps.presentModes[i] == WGPUPresentMode_Immediate) g_present_mode = WGPUPresentMode_Immediate;
  W.SurfaceCapabilitiesFreeMembers(caps);
  host_log("[webgpu] device ready: %zu optional features, surface format %d, present mode %d, frames %s", nf, g_format,
           g_present_mode, g_copy_present ? "copied" : "drawn");
  g_state = 1;
  return true;
}

// ---- callbacks into the engine, from the main loop ----
static void poll_task(HostThread* t, void* arg);
static WGPUCommandBuffer submittable(uint32_t h);

static void schedule_poll(void) {
  if (g_poll_scheduled) return;
  g_poll_scheduled = true;
  loop_timer(g_main, 1, poll_task, NULL);
}

static void poll_task(HostThread* t, void* arg) {
  (void)t, (void)arg;
  g_poll_scheduled = false;
  if (g_lost) return;  // polling a lost device aborts in wgpu-native
  if (W.DevicePoll) W.DevicePoll(g_device, false, NULL);
  W.InstanceProcessEvents(g_instance);
  if (g_pending > 0) schedule_poll();
}

typedef struct {
  uint64_t future;
  uint32_t buffer;
  WGPUMapAsyncStatus status;
  char* message;
  uint32_t msg;
} MapDone;

// Called directly, as the glue does from its promise callbacks; not as an async call, whose new fiber would
// share the wasm shadow stack with a suspended one. Lock waits in here block (threads.c).
static void map_call(HostThread* t, void* arg) {
  MapDone* r = arg;
  w2c_rbxclient_emwgpuOnMapAsyncCompleted(&t->inst, (double)r->future, r->status, r->msg);
}

static void map_done(HostThread* t, void* arg) {
  MapDone* r = arg;
  if (r->msg) wasm_free(t, r->msg);
  free(r->message);
  free(r);
}

static void map_deliver(HostThread* t, void* arg) {
  MapDone* r = arg;
  Slot* ms = slot_find(r->buffer);
  if (ms && r->status == WGPUMapAsyncStatus_Success && ms->mapped) ms->ready = true;
  if (r->status != WGPUMapAsyncStatus_Success) {
    Slot* s = slot_find(r->buffer);
    if (s) s->mapped = false;
    r->msg = new_str(t, r->message ? r->message : "");
  }
  map_call(t, r);
  map_done(t, r);
}

static void map_cb(WGPUMapAsyncStatus status, WGPUStringView m, void* u1, void* u2) {
  (void)u2;
  MapDone* r = u1;
  r->status = status;
  if (status != WGPUMapAsyncStatus_Success && m.data) {
    size_t n = m.length == WGPU_STRLEN ? strlen(m.data) : m.length;
    r->message = malloc(n + 1);
    memcpy(r->message, m.data, n);
    r->message[n] = 0;
  }
  g_pending--;
  loop_post(g_main, map_deliver, r);
}

typedef struct { uint64_t future; uint32_t info; } InfoDone;

static void info_call(HostThread* t, void* arg) {
  InfoDone* r = arg;
  w2c_rbxclient_emwgpuOnCompilationInfoCompleted(&t->inst, (double)r->future, 1, r->info);
}

static void info_free(HostThread* t, void* arg) { (void)t, free(arg); }

static void info_deliver(HostThread* t, void* arg) {
  info_call(t, arg);
  info_free(t, arg);
}

// ---- the imports ----
u32 w2c_env_emscripten_webgpu_get_device(struct w2c_env* self) {
  if (g_state != 1) return 0;
  w2c_rbxclient* in = &T->inst;
  if (!g_device_handle) {
    uint32_t q = w2c_rbxclient_emwgpuCreateQueue(in, 0);
    g_device_handle = w2c_rbxclient_emwgpuCreateDevice(in, 0, q);
    slot_put(q, g_queue, O_QUEUE, true);
    slot_put(g_device_handle, g_device, O_DEVICE, true);
    w2c_rbxclient_wgpuDeviceAddRef(in, g_device_handle);
  }
  w2c_rbxclient_wgpuDeviceAddRef(in, g_device_handle);
  return g_device_handle;
}

u32 w2c_env_emwgpuBufferGetConstMappedRange(struct w2c_env* self, u32 buf, u32 offset, u32 size) {
  Slot* s = slot_find(buf);
  // wgpu-native aborts on reading a buffer that isn't mapped, or past its mapping (the browser throws, caught as 0).
  // (wgpuBufferGetMapState is not implemented in wgpu-native and aborts too, so the host keeps track.)
  if (!s || !s->ready) return 0;
  uint64_t bsize = W.BufferGetSize(s->obj);
  if (offset > bsize || (size != 0xFFFFFFFFu && (uint64_t)offset + size > bsize)) return 0;
  size_t n = size == 0xFFFFFFFFu ? (size_t)(bsize - offset) : size;
  const void* src = W.BufferGetConstMappedRange(s->obj, offset, n);
  if (!src) return 0;
  HostThread* t = T;
  if (t->is_main) w2c_rbxclient_rbxJspiJsAllocatorEnter(&t->inst);
  uint32_t p = w2c_rbxclient_memalign(&t->inst, 16, (uint32_t)n);
  if (t->is_main) w2c_rbxclient_rbxJspiJsAllocatorLeave(&t->inst);
  if (!p) return 0;
  memcpy(MEM + p, src, n);
  s = slot_find(buf);  // (the engine's allocator does not call back into us, but stay safe)
  if (s->nranges == s->cranges) {
    s->cranges = s->cranges ? s->cranges * 2 : 4;
    s->ranges = realloc(s->ranges, s->cranges * sizeof *s->ranges);
  }
  s->ranges[s->nranges++] = p;
  return p;
}

void w2c_env_emwgpuBufferMapAsync(struct w2c_env* self, u32 buf, u64 future, u64 mode, u32 offset, u32 size) {
  (void)self;
  Slot* s = slot_find(buf);
  MapDone* r = calloc(1, sizeof *r);
  r->future = future, r->buffer = buf;
  if (!s) {
    r->status = WGPUMapAsyncStatus_Error;
    loop_post(g_main, map_deliver, r);
    return;
  }
  s->mapped = true, s->ready = false;
  g_pending++;
  W.BufferMapAsync(s->obj, mode, offset, size == 0xFFFFFFFFu ? WGPU_WHOLE_MAP_SIZE : size,
                   (WGPUBufferMapCallbackInfo){.mode = WGPUCallbackMode_AllowProcessEvents, .callback = map_cb, .userdata1 = r});
  schedule_poll();
}

void w2c_env_emwgpuBufferUnmap(struct w2c_env* self, u32 buf) {
  Slot* s = slot_find(buf);
  if (!s || !s->mapped) return;
  for (uint32_t i = 0; i < s->nranges; i++) wasm_free(T, s->ranges[i]);
  s->nranges = 0;
  s->mapped = s->ready = false;
  W.BufferUnmap(s->obj);
}

void w2c_env_emwgpuDelete(struct w2c_env* self, u32 h) {
  Slot* s = slot_find(h);
  if (!s) return;
  for (uint32_t i = 0; i < s->nranges; i++) wasm_free(T, s->ranges[i]);
  free(s->ranges);
  if (!s->borrowed) release_obj(s->type, s->obj);
  slot_remove(s);
}

u32 w2c_env_emwgpuDeviceCreateBuffer(struct w2c_env* self, u32 dev, u32 d, u32 h) {
  (void)self;
  bool mapped = rd32(d + 32) != 0;
  WGPUBufferDescriptor bd = {.label = SV(d + 4), .usage = rd64(d + 16), .size = rd64(d + 24), .mappedAtCreation = mapped};
  WGPUBuffer b = W.DeviceCreateBuffer(OBJ(dev), &bd);
  if (!b) return 0;
  slot_put(h, b, O_BUFFER, false);
  if (mapped) slot_find(h)->mapped = slot_find(h)->ready = true;
  return 1;
}

void w2c_env_emwgpuDeviceCreateShaderModule(struct w2c_env* self, u32 dev, u32 d, u32 h) {
  (void)self;
  uint32_t chain = rd32(d);
  WGPUShaderSourceWGSL wgsl = {.chain = {.sType = WGPUSType_ShaderSourceWGSL}, .code = {"", 0}};
  if (chain && rd32(chain + 4) == 2) wgsl.code = SV(chain + 8);
  else host_log("[webgpu] shader module without WGSL (chain type %u)", chain ? rd32(chain + 4) : 0);
  WGPUShaderModuleDescriptor sd = {.nextInChain = &wgsl.chain, .label = SV(d + 4)};
  slot_put(h, W.DeviceCreateShaderModule(OBJ(dev), &sd), O_SHADER, false);
}

void w2c_env_emwgpuDeviceDestroy(struct w2c_env* self, u32 dev) {
  (void)self;
  W.DeviceDestroy(OBJ(dev));
}

u32 w2c_env_emwgpuGetPreferredFormat(struct w2c_env* self) {
  (void)self;
  return g_format ? g_format : WGPUTextureFormat_BGRA8Unorm;
}

// wgpu reports shader problems as validation errors (logged by error_cb); the engine gets an empty message list.
void w2c_env_emwgpuShaderModuleGetCompilationInfo(struct w2c_env* self, u32 mod, u64 future, u32 info) {
  (void)self, (void)mod;
  wr32(info + 4, 0);
  InfoDone* r = malloc(sizeof *r);
  r->future = future, r->info = info;
  loop_post(g_main, info_deliver, r);
}

static void configure_surface(uint32_t w, uint32_t h) {
  g_surf_cfg.width = w, g_surf_cfg.height = h;
  W.SurfaceConfigure(g_surface, &g_surf_cfg);
  g_configured = true;
}

// Drawing a frame onto the window when its textures can't be copied into (Vulkan swapchains often can't): a
// full-window triangle that reads the engine's texture texel for texel (black outside it), as the copy would.
static const char kBlitWGSL[] =
    "@group(0) @binding(0) var src : texture_2d<f32>;\n"
    "@vertex fn vs(@builtin(vertex_index) i : u32) -> @builtin(position) vec4<f32> {\n"
    "  let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));\n"
    "  return vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);\n"
    "}\n"
    "@fragment fn fs(@builtin(position) pos : vec4<f32>) -> @location(0) vec4<f32> {\n"
    "  let size = vec2<i32>(textureDimensions(src));\n"
    "  let c = vec2<i32>(pos.xy);\n"
    "  if (c.x >= size.x || c.y >= size.y) { return vec4<f32>(0.0, 0.0, 0.0, 1.0); }\n"
    "  return vec4<f32>(textureLoad(src, c, 0).rgb, 1.0);\n"
    "}\n";
static WGPURenderPipeline g_blit;
static WGPUBindGroupLayout g_blit_layout;
static WGPUTexture g_mid;  // a sampleable copy of the engine's texture, when the engine's own can't be sampled
static uint32_t g_mid_w, g_mid_h;
static WGPUTextureFormat g_mid_fmt;

static bool make_blit(void) {
  if (g_blit) return true;
  WGPUShaderSourceWGSL wgsl = {.chain = {.sType = WGPUSType_ShaderSourceWGSL}, .code = {kBlitWGSL, WGPU_STRLEN}};
  WGPUShaderModuleDescriptor sd = {.nextInChain = &wgsl.chain, .label = {"present", WGPU_STRLEN}};
  WGPUShaderModule m = W.DeviceCreateShaderModule(g_device, &sd);
  WGPUColorTargetState target = {.format = g_format, .writeMask = WGPUColorWriteMask_All};
  WGPUFragmentState fs = {.module = m, .entryPoint = {"fs", WGPU_STRLEN}, .targetCount = 1, .targets = &target};
  WGPURenderPipelineDescriptor rp = {
      .label = {"present", WGPU_STRLEN},
      .vertex = {.module = m, .entryPoint = {"vs", WGPU_STRLEN}},
      .primitive = {.topology = WGPUPrimitiveTopology_TriangleList},
      .multisample = {.count = 1, .mask = 0xFFFFFFFFu},
      .fragment = &fs};
  g_blit = W.DeviceCreateRenderPipeline(g_device, &rp);
  W.ShaderModuleRelease(m);
  if (g_blit) g_blit_layout = W.RenderPipelineGetBindGroupLayout(g_blit, 0);
  return g_blit && g_blit_layout;
}

// The engine draws each frame into its own texture; the page copies it to the canvas. Here: to the window,
// by a copy when the window's textures allow it, else by drawing.
void w2c_env_presentBrowserFrame(struct w2c_env* self, u32 dev, u32 tex, u32 cmd) {
  (void)self, (void)dev;
  double p0 = now_ms();
  if (g_lost) return;
  WGPUCommandBuffer cb = submittable(cmd);
  if (cb) W.QueueSubmit(g_queue, 1, &cb);
  WGPUTexture src = OBJ(tex);
  // A minimized window has no area, and wgpu-native aborts on configuring a surface that size: skip the frame.
  uint32_t mw, mh;
  drawable_size(&mw, &mh);
  if (!mw || !mh) {
    if (W.DevicePoll) W.DevicePoll(g_device, false, NULL);
    return;
  }
  uint32_t errs0 = g_errors;
  if (!g_configured) {
    g_surf_cfg = (WGPUSurfaceConfiguration){.device = g_device, .format = g_format,
                                            .usage = WGPUTextureUsage_RenderAttachment | (g_copy_present ? WGPUTextureUsage_CopyDst : 0),
                                            .alphaMode = WGPUCompositeAlphaMode_Auto, .presentMode = g_present_mode};
    uint32_t w, h;
    drawable_size(&w, &h);
    configure_surface(w, h);
  }
  uint32_t w, h;
  drawable_size(&w, &h);
  if (w != g_surf_cfg.width || h != g_surf_cfg.height) configure_surface(w, h);
  WGPUSurfaceTexture st = {0};
  W.SurfaceGetCurrentTexture(g_surface, &st);
  // Outdated: Windows or the driver wants a new swapchain (another size, display or full-screen state). Once is
  // normal. A player's PC asked for one on every frame while the window was in the background (~145 a second, half the
  // frame time) until the player died, so when the frames keep asking, only some of them get one.
  static uint32_t rebuilds;  // in a row
  static double rebuilt_at;
  if (st.status == WGPUSurfaceGetCurrentTextureStatus_Outdated || st.status == WGPUSurfaceGetCurrentTextureStatus_Lost) {
    if (st.texture) W.TextureRelease(st.texture);
    double now = now_ms();
    bool focused = host_window_focused();
    if (rebuilds >= 3 && now - rebuilt_at < (focused ? 1000.0 / 60 : 1000.0 / 15)) {
      if (W.DevicePoll) W.DevicePoll(g_device, false, NULL);
      return;
    }
    rebuilds++, rebuilt_at = now;
    if (rebuilds == 3 || rebuilds % 300 == 0)
      host_log("[webgpu] the window's surface is outdated on every frame (status %d, %ux%u, %s): rebuilt %u times in a row", st.status,
               w, h, focused ? "focused" : "in the background", rebuilds);
    configure_surface(w, h);
    W.SurfaceGetCurrentTexture(g_surface, &st);
  } else {
    rebuilds = 0;
  }
  if ((st.status == WGPUSurfaceGetCurrentTextureStatus_SuccessOptimal ||
       st.status == WGPUSurfaceGetCurrentTextureStatus_SuccessSuboptimal) && st.texture && src) {
    WGPUCommandEncoder enc = W.DeviceCreateCommandEncoder(g_device, NULL);
    uint32_t cw = W.TextureGetWidth(src), ch = W.TextureGetHeight(src);
    if (g_copy_present) {
      WGPUTexelCopyTextureInfo from = {.texture = src}, to = {.texture = st.texture};
      uint32_t dw = W.TextureGetWidth(st.texture), dh = W.TextureGetHeight(st.texture);
      WGPUExtent3D size = {cw < dw ? cw : dw, ch < dh ? ch : dh, 1};
      W.CommandEncoderCopyTextureToTexture(enc, &from, &to, &size);
    } else if (make_blit()) {
      WGPUTexture read = src;
      if (!(W.TextureGetUsage(src) & WGPUTextureUsage_TextureBinding)) {
        WGPUTextureFormat f = W.TextureGetFormat(src);
        if (!g_mid || g_mid_w != cw || g_mid_h != ch || g_mid_fmt != f) {
          if (g_mid) W.TextureRelease(g_mid);
          WGPUTextureDescriptor td = {.label = {"present copy", WGPU_STRLEN},
                                      .usage = WGPUTextureUsage_CopyDst | WGPUTextureUsage_TextureBinding,
                                      .dimension = WGPUTextureDimension_2D, .size = {cw, ch, 1}, .format = f,
                                      .mipLevelCount = 1, .sampleCount = 1};
          g_mid = W.DeviceCreateTexture(g_device, &td);
          g_mid_w = cw, g_mid_h = ch, g_mid_fmt = f;
        }
        WGPUTexelCopyTextureInfo from = {.texture = src}, to = {.texture = g_mid};
        WGPUExtent3D size = {cw, ch, 1};
        W.CommandEncoderCopyTextureToTexture(enc, &from, &to, &size);
        read = g_mid;
      }
      WGPUTextureViewDescriptor vd = {.dimension = WGPUTextureViewDimension_2D, .mipLevelCount = 1, .arrayLayerCount = 1,
                                      .usage = WGPUTextureUsage_TextureBinding};
      WGPUTextureView sv = W.TextureCreateView(read, &vd);
      WGPUBindGroupEntry be = {.binding = 0, .textureView = sv};
      WGPUBindGroupDescriptor bd = {.layout = g_blit_layout, .entryCount = 1, .entries = &be};
      WGPUBindGroup bg = W.DeviceCreateBindGroup(g_device, &bd);
      WGPUTextureView dv = W.TextureCreateView(st.texture, NULL);
      WGPURenderPassColorAttachment ca = {.view = dv, .depthSlice = WGPU_DEPTH_SLICE_UNDEFINED,
                                          .loadOp = WGPULoadOp_Clear, .storeOp = WGPUStoreOp_Store,
                                          .clearValue = {0, 0, 0, 1}};
      WGPURenderPassDescriptor rd = {.colorAttachmentCount = 1, .colorAttachments = &ca};
      WGPURenderPassEncoder pass = W.CommandEncoderBeginRenderPass(enc, &rd);
      W.RenderPassEncoderSetPipeline(pass, g_blit);
      W.RenderPassEncoderSetBindGroup(pass, 0, bg, 0, NULL);
      W.RenderPassEncoderDraw(pass, 3, 1, 0, 0);
      W.RenderPassEncoderEnd(pass);
      W.RenderPassEncoderRelease(pass);
      W.BindGroupRelease(bg);
      W.TextureViewRelease(sv);
      W.TextureViewRelease(dv);
    }
    WGPUCommandBuffer done = W.CommandEncoderFinish(enc, NULL);
    if (g_errors == errs0) W.QueueSubmit(g_queue, 1, &done);
    W.CommandBufferRelease(done);
    W.CommandEncoderRelease(enc);
    W.SurfacePresent(g_surface);
    g_presented++;
  } else {
    static int n;
    if (n++ < 20) host_log("[webgpu] no surface texture this frame (status %d)", st.status);
  }
  if (st.texture) W.TextureRelease(st.texture);
  if (W.DevicePoll) W.DevicePoll(g_device, false, NULL);
  g_ms_present += now_ms() - p0;
}

u64 w2c_env_wgpuBufferGetSize(struct w2c_env* self, u32 b) {
  (void)self;
  return W.BufferGetSize(OBJ(b));
}

u32 w2c_env_wgpuCommandEncoderBeginComputePass(struct w2c_env* self, u32 enc, u32 d) {
  WGPUComputePassDescriptor* cd = NULL;
  if (d) {
    cd = A(sizeof *cd);
    cd->label = SV(d + 4);
    cd->timestampWrites = timestamp_writes(rd32(d + 12));
  }
  uint32_t h = w2c_rbxclient_emwgpuCreateComputePassEncoder(&T->inst, 0);
  slot_put(h, W.CommandEncoderBeginComputePass(OBJ(enc), cd), O_CPASS, false);
  arena_reset();
  return h;
}

u32 w2c_env_wgpuCommandEncoderBeginRenderPass(struct w2c_env* self, u32 enc, u32 d) {
  WGPURenderPassDescriptor rd = {.label = SV(d + 4)};
  uint32_t n = rd32(d + 12), ca = rd32(d + 16);
  WGPURenderPassColorAttachment* c = n ? A(n * sizeof *c) : NULL;
  for (uint32_t i = 0; i < n; i++) {
    uint32_t a = ca + 56 * i;
    c[i].view = OBJ(rd32(a + 4));
    c[i].depthSlice = rd32(a + 8);
    c[i].resolveTarget = OBJ(rd32(a + 12));
    c[i].loadOp = rd32(a + 16);
    c[i].storeOp = rd32(a + 20);
    c[i].clearValue = (WGPUColor){rdf64(a + 24), rdf64(a + 32), rdf64(a + 40), rdf64(a + 48)};
  }
  rd.colorAttachmentCount = n, rd.colorAttachments = c;
  uint32_t ds = rd32(d + 20);
  if (ds) {
    WGPURenderPassDepthStencilAttachment* z = A(sizeof *z);
    z->view = OBJ(rd32(ds + 4));
    z->depthLoadOp = rd32(ds + 8), z->depthStoreOp = rd32(ds + 12), z->depthClearValue = rdf32(ds + 16);
    z->depthReadOnly = rd32(ds + 20) != 0;
    z->stencilLoadOp = rd32(ds + 24), z->stencilStoreOp = rd32(ds + 28), z->stencilClearValue = rd32(ds + 32);
    z->stencilReadOnly = rd32(ds + 36) != 0;
    rd.depthStencilAttachment = z;
  }
  rd.occlusionQuerySet = OBJ(rd32(d + 24));
  rd.timestampWrites = timestamp_writes(rd32(d + 28));
  uint32_t h = w2c_rbxclient_emwgpuCreateRenderPassEncoder(&T->inst, 0);
  slot_put(h, W.CommandEncoderBeginRenderPass(OBJ(enc), &rd), O_RPASS, false);
  g_pass_vb = 0;
  arena_reset();
  return h;
}

void w2c_env_wgpuCommandEncoderCopyBufferToBuffer(struct w2c_env* self, u32 enc, u32 src, u64 so, u32 dst, u64 dof, u64 size) {
  (void)self;
  W.CommandEncoderCopyBufferToBuffer(OBJ(enc), OBJ(src), so, OBJ(dst), dof, size);
}

void w2c_env_wgpuCommandEncoderCopyTextureToBuffer(struct w2c_env* self, u32 enc, u32 src, u32 dst, u32 size) {
  (void)self;
  WGPUTexelCopyTextureInfo s = copy_texture(src);
  WGPUTexelCopyBufferInfo b = {.layout = copy_layout(dst), .buffer = OBJ(rd32(dst + 16))};
  WGPUExtent3D e = extent(size);
  W.CommandEncoderCopyTextureToBuffer(OBJ(enc), &s, &b, &e);
}

void w2c_env_wgpuCommandEncoderCopyTextureToTexture(struct w2c_env* self, u32 enc, u32 src, u32 dst, u32 size) {
  (void)self;
  WGPUTexelCopyTextureInfo s = copy_texture(src), t = copy_texture(dst);
  WGPUExtent3D e = extent(size);
  W.CommandEncoderCopyTextureToTexture(OBJ(enc), &s, &t, &e);
}

u32 w2c_env_wgpuCommandEncoderFinish(struct w2c_env* self, u32 enc, u32 d) {
  WGPUCommandBufferDescriptor cd = {0};
  if (d) cd.label = SV(d + 4);
  uint32_t h = w2c_rbxclient_emwgpuCreateCommandBuffer(&T->inst, 0);
  Slot* es = slot_find(enc);
  uint32_t errs = es ? es->errs : g_errors;
  slot_put(h, W.CommandEncoderFinish(OBJ(enc), d ? &cd : NULL), O_CMDBUF, false);
  Slot* cs = slot_find(h);
  if (cs) cs->bad = g_errors != errs;
  return h;
}

void w2c_env_wgpuCommandEncoderPopDebugGroup(struct w2c_env* self, u32 enc) {
  (void)self;
  W.CommandEncoderPopDebugGroup(OBJ(enc));
}

void w2c_env_wgpuCommandEncoderPushDebugGroup(struct w2c_env* self, u32 enc, u32 label) {
  (void)self;
  W.CommandEncoderPushDebugGroup(OBJ(enc), SV(label));
}

void w2c_env_wgpuCommandEncoderResolveQuerySet(struct w2c_env* self, u32 enc, u32 qs, u32 first, u32 count, u32 dst, u64 off) {
  (void)self;
  W.CommandEncoderResolveQuerySet(OBJ(enc), OBJ(qs), first, count, OBJ(dst), off);
}

void w2c_env_wgpuComputePassEncoderDispatchWorkgroups(struct w2c_env* self, u32 p, u32 x, u32 y, u32 z) {
  (void)self;
  W.ComputePassEncoderDispatchWorkgroups(OBJ(p), x, y, z);
}

void w2c_env_wgpuComputePassEncoderEnd(struct w2c_env* self, u32 p) {
  (void)self;
  W.ComputePassEncoderEnd(OBJ(p));
}

void w2c_env_wgpuComputePassEncoderPopDebugGroup(struct w2c_env* self, u32 p) {
  (void)self;
  W.ComputePassEncoderPopDebugGroup(OBJ(p));
}

void w2c_env_wgpuComputePassEncoderPushDebugGroup(struct w2c_env* self, u32 p, u32 label) {
  (void)self;
  W.ComputePassEncoderPushDebugGroup(OBJ(p), SV(label));
}

void w2c_env_wgpuComputePassEncoderSetBindGroup(struct w2c_env* self, u32 p, u32 i, u32 g, u32 n, u32 offs) {
  (void)self;
  W.ComputePassEncoderSetBindGroup(OBJ(p), i, OBJ(g), n, n ? (const uint32_t*)(MEM + offs) : NULL);
}

void w2c_env_wgpuComputePassEncoderSetPipeline(struct w2c_env* self, u32 p, u32 pipe) {
  (void)self;
  W.ComputePassEncoderSetPipeline(OBJ(p), OBJ(pipe));
}

u32 w2c_env_wgpuDeviceCreateBindGroup(struct w2c_env* self, u32 dev, u32 d) {
  WGPUBindGroupDescriptor bd = {.label = SV(d + 4), .layout = OBJ(rd32(d + 12))};
  uint32_t n = rd32(d + 16), ea = rd32(d + 20);
  WGPUBindGroupEntry* e = n ? A(n * sizeof *e) : NULL;
  for (uint32_t i = 0; i < n; i++) {
    uint32_t a = ea + 40 * i;
    e[i].binding = rd32(a + 4);
    e[i].buffer = OBJ(rd32(a + 8));
    e[i].offset = rd64(a + 16);
    e[i].size = rd64(a + 24);
    if (e[i].size == 0) e[i].size = WGPU_WHOLE_SIZE;  // wgpu-native aborts on 0
    e[i].sampler = OBJ(rd32(a + 32));
    e[i].textureView = OBJ(rd32(a + 36));
  }
  bd.entryCount = n, bd.entries = e;
  uint32_t h = w2c_rbxclient_emwgpuCreateBindGroup(&T->inst, 0);
  slot_put(h, W.DeviceCreateBindGroup(OBJ(dev), &bd), O_BINDGROUP, false);
  arena_reset();
  return h;
}

u32 w2c_env_wgpuDeviceCreateBindGroupLayout(struct w2c_env* self, u32 dev, u32 d) {
  WGPUBindGroupLayoutDescriptor ld = {.label = SV(d + 4)};
  uint32_t n = rd32(d + 12), ea = rd32(d + 16);
  WGPUBindGroupLayoutEntry* e = n ? A(n * sizeof *e) : NULL;
  for (uint32_t i = 0; i < n; i++) {
    uint32_t a = ea + 88 * i;
    e[i].binding = rd32(a + 4);
    e[i].visibility = rd64(a + 8);
    e[i].bindingArraySize = rd32(a + 16);
    e[i].buffer = (WGPUBufferBindingLayout){.type = rd32(a + 28), .hasDynamicOffset = rd32(a + 32) != 0,
                                            .minBindingSize = rd64(a + 40)};
    e[i].sampler = (WGPUSamplerBindingLayout){.type = rd32(a + 52)};
    e[i].texture = (WGPUTextureBindingLayout){.sampleType = rd32(a + 60), .viewDimension = rd32(a + 64),
                                              .multisampled = rd32(a + 68) != 0};
    e[i].storageTexture = (WGPUStorageTextureBindingLayout){.access = rd32(a + 76), .format = rd32(a + 80),
                                                            .viewDimension = rd32(a + 84)};
  }
  ld.entryCount = n, ld.entries = e;
  uint32_t h = w2c_rbxclient_emwgpuCreateBindGroupLayout(&T->inst, 0);
  slot_put(h, W.DeviceCreateBindGroupLayout(OBJ(dev), &ld), O_BGLAYOUT, false);
  arena_reset();
  return h;
}

u32 w2c_env_wgpuDeviceCreateCommandEncoder(struct w2c_env* self, u32 dev, u32 d) {
  WGPUCommandEncoderDescriptor cd = {0};
  if (d) cd.label = SV(d + 4);
  uint32_t h = w2c_rbxclient_emwgpuCreateCommandEncoder(&T->inst, 0);
  slot_put(h, W.DeviceCreateCommandEncoder(OBJ(dev), d ? &cd : NULL), O_CMDENC, false);
  Slot* es = slot_find(h);
  if (es) es->errs = g_errors;
  return h;
}

static WGPUComputeState compute_state(uint32_t a) {
  return (WGPUComputeState){.module = OBJ(rd32(a + 4)), .entryPoint = SV(a + 8), .constantCount = rd32(a + 16),
                            .constants = consts(rd32(a + 16), rd32(a + 20))};
}

u32 w2c_env_wgpuDeviceCreateComputePipeline(struct w2c_env* self, u32 dev, u32 d) {
  WGPUComputePipelineDescriptor cd = {.label = SV(d + 4), .layout = OBJ(rd32(d + 12)), .compute = compute_state(d + 16)};
  uint32_t h = w2c_rbxclient_emwgpuCreateComputePipeline(&T->inst, 0);
  slot_put(h, W.DeviceCreateComputePipeline(OBJ(dev), &cd), O_CPIPE, false);
  arena_reset();
  return h;
}

u32 w2c_env_wgpuDeviceCreatePipelineLayout(struct w2c_env* self, u32 dev, u32 d) {
  uint32_t n = rd32(d + 12), la = rd32(d + 16);
  WGPUBindGroupLayout* l = n ? A(n * sizeof *l) : NULL;
  for (uint32_t i = 0; i < n; i++) l[i] = OBJ(rd32(la + 4 * i));
  WGPUPipelineLayoutDescriptor pd = {.label = SV(d + 4), .bindGroupLayoutCount = n, .bindGroupLayouts = l,
                                     .immediateSize = rd32(d + 20)};
  uint32_t h = w2c_rbxclient_emwgpuCreatePipelineLayout(&T->inst, 0);
  slot_put(h, W.DeviceCreatePipelineLayout(OBJ(dev), &pd), O_PLAYOUT, false);
  arena_reset();
  return h;
}

u32 w2c_env_wgpuDeviceCreateQuerySet(struct w2c_env* self, u32 dev, u32 d) {
  WGPUQuerySetDescriptor qd = {.label = SV(d + 4), .type = rd32(d + 12), .count = rd32(d + 16)};
  uint32_t h = w2c_rbxclient_emwgpuCreateQuerySet(&T->inst, 0);
  slot_put(h, W.DeviceCreateQuerySet(OBJ(dev), &qd), O_QUERYSET, false);
  return h;
}

u32 w2c_env_wgpuDeviceCreateRenderPipeline(struct w2c_env* self, u32 dev, u32 d) {
  WGPURenderPipelineDescriptor rp = {.label = SV(d + 4), .layout = OBJ(rd32(d + 12))};
  // vertex
  uint32_t v = d + 16;
  rp.vertex.module = OBJ(rd32(v + 4));
  rp.vertex.entryPoint = SV(v + 8);
  rp.vertex.constantCount = rd32(v + 16);
  rp.vertex.constants = consts(rd32(v + 16), rd32(v + 20));
  uint32_t nb = rd32(v + 24), ba = rd32(v + 28);
  WGPUVertexBufferLayout* bl = nb ? A(nb * sizeof *bl) : NULL;
  for (uint32_t i = 0; i < nb; i++) {
    uint32_t b = ba + 24 * i, na = rd32(b + 16), aa = rd32(b + 20);
    bl[i].stepMode = rd32(b + 4);
    bl[i].arrayStride = rd64(b + 8);
    bl[i].attributeCount = na;
    WGPUVertexAttribute* at = na ? A(na * sizeof *at) : NULL;
    for (uint32_t j = 0; j < na; j++) {
      uint32_t x = aa + 24 * j;
      at[j].format = rd32(x + 4), at[j].offset = rd64(x + 8), at[j].shaderLocation = rd32(x + 16);
    }
    bl[i].attributes = at;
  }
  // An empty slot (no attributes, step mode Undefined) means "not used" in WebGPU, but wgpu-native aborts on it.
  // Trailing ones are dropped; one in the middle becomes a per-vertex slot with stride 0, and SetPipeline binds a
  // small dummy buffer there unless the pass already has one in that slot.
  while (nb && bl[nb - 1].attributeCount == 0 && bl[nb - 1].stepMode == WGPUVertexStepMode_Undefined) nb--;
  uint32_t unused = 0;
  for (uint32_t i = 0; i < nb; i++)
    if (bl[i].attributeCount == 0 && bl[i].stepMode == WGPUVertexStepMode_Undefined) {
      bl[i].stepMode = WGPUVertexStepMode_Vertex;
      bl[i].arrayStride = 0;
      if (i < 32) unused |= 1u << i;
    }
  rp.vertex.bufferCount = nb, rp.vertex.buffers = bl;
  // primitive
  uint32_t p = d + 48;
  rp.primitive = (WGPUPrimitiveState){.topology = rd32(p + 4), .stripIndexFormat = rd32(p + 8), .frontFace = rd32(p + 12),
                                      .cullMode = rd32(p + 16), .unclippedDepth = rd32(p + 20) != 0};
  // depth/stencil
  uint32_t z = rd32(d + 72);
  if (z) {
    WGPUDepthStencilState* ds = A(sizeof *ds);
    ds->format = rd32(z + 4);
    ds->depthWriteEnabled = rd32(z + 8);
    // wgpu-native aborts on an unspecified depth write for a depth format, or depth write on stencil-only.
    if (ds->depthWriteEnabled == WGPUOptionalBool_Undefined || ds->format == WGPUTextureFormat_Stencil8)
      if (ds->depthWriteEnabled != WGPUOptionalBool_False) ds->depthWriteEnabled = WGPUOptionalBool_False;
    ds->depthCompare = rd32(z + 12);
    ds->stencilFront = (WGPUStencilFaceState){rd32(z + 16), rd32(z + 20), rd32(z + 24), rd32(z + 28)};
    ds->stencilBack = (WGPUStencilFaceState){rd32(z + 32), rd32(z + 36), rd32(z + 40), rd32(z + 44)};
    ds->stencilReadMask = rd32(z + 48), ds->stencilWriteMask = rd32(z + 52);
    ds->depthBias = rdi32(z + 56), ds->depthBiasSlopeScale = rdf32(z + 60), ds->depthBiasClamp = rdf32(z + 64);
    rp.depthStencil = ds;
  }
  // multisample
  uint32_t m = d + 76;
  rp.multisample = (WGPUMultisampleState){.count = rd32(m + 4), .mask = rd32(m + 8), .alphaToCoverageEnabled = rd32(m + 12) != 0};
  // fragment
  uint32_t f = rd32(d + 92);
  if (f) {
    WGPUFragmentState* fs = A(sizeof *fs);
    fs->module = OBJ(rd32(f + 4));
    fs->entryPoint = SV(f + 8);
    fs->constantCount = rd32(f + 16);
    fs->constants = consts(rd32(f + 16), rd32(f + 20));
    uint32_t nt = rd32(f + 24), ta = rd32(f + 28);
    WGPUColorTargetState* ct = nt ? A(nt * sizeof *ct) : NULL;
    for (uint32_t i = 0; i < nt; i++) {
      uint32_t t = ta + 24 * i, bp = rd32(t + 8);
      ct[i].format = rd32(t + 4);
      ct[i].writeMask = rd64(t + 16);
      if (bp) {
        WGPUBlendState* b = A(sizeof *b);
        b->color = (WGPUBlendComponent){rd32(bp), rd32(bp + 4), rd32(bp + 8)};
        b->alpha = (WGPUBlendComponent){rd32(bp + 12), rd32(bp + 16), rd32(bp + 20)};
        ct[i].blend = b;
      }
    }
    fs->targetCount = nt, fs->targets = ct;
    rp.fragment = fs;
  }
  uint32_t h = w2c_rbxclient_emwgpuCreateRenderPipeline(&T->inst, 0);
  slot_put(h, W.DeviceCreateRenderPipeline(OBJ(dev), &rp), O_RPIPE, false);
  Slot* ps = slot_find(h);
  if (ps) ps->unused_vb = unused;
  arena_reset();
  return h;
}

u32 w2c_env_wgpuDeviceCreateSampler(struct w2c_env* self, u32 dev, u32 d) {
  WGPUSamplerDescriptor sd = {0};
  if (d) {
    sd.label = SV(d + 4);
    sd.addressModeU = rd32(d + 12), sd.addressModeV = rd32(d + 16), sd.addressModeW = rd32(d + 20);
    sd.magFilter = rd32(d + 24), sd.minFilter = rd32(d + 28), sd.mipmapFilter = rd32(d + 32);
    sd.lodMinClamp = rdf32(d + 36), sd.lodMaxClamp = rdf32(d + 40);
    sd.compare = rd32(d + 44);
    uint16_t an;
    memcpy(&an, MEM + d + 48, 2);
    sd.maxAnisotropy = an ? an : 1;
  }
  uint32_t h = w2c_rbxclient_emwgpuCreateSampler(&T->inst, 0);
  slot_put(h, W.DeviceCreateSampler(OBJ(dev), d ? &sd : NULL), O_SAMPLER, false);
  return h;
}

u32 w2c_env_wgpuDeviceCreateTexture(struct w2c_env* self, u32 dev, u32 d) {
  uint32_t nvf = rd32(d + 52);
  WGPUTextureDescriptor td = {.label = SV(d + 4), .usage = rd64(d + 16), .dimension = rd32(d + 24), .size = extent(d + 28),
                              .format = rd32(d + 40), .mipLevelCount = rd32(d + 44), .sampleCount = rd32(d + 48),
                              .viewFormatCount = nvf,
                              .viewFormats = nvf ? (const WGPUTextureFormat*)(MEM + rd32(d + 56)) : NULL};
  uint32_t h = w2c_rbxclient_emwgpuCreateTexture(&T->inst, 0);
  slot_put(h, W.DeviceCreateTexture(OBJ(dev), &td), O_TEXTURE, false);
  return h;
}

u32 w2c_env_wgpuDeviceGetLimits(struct w2c_env* self, u32 dev, u32 r) {
  (void)self;
  WGPULimits L = {0};
  if (W.DeviceGetLimits(OBJ(dev), &L) != WGPUStatus_Success) return 0;
  uint32_t u32s[][2] = {
      {4, L.maxTextureDimension1D}, {8, L.maxTextureDimension2D}, {12, L.maxTextureDimension3D},
      {16, L.maxTextureArrayLayers}, {20, L.maxBindGroups}, {24, L.maxBindGroupsPlusVertexBuffers},
      {28, L.maxBindingsPerBindGroup}, {32, L.maxDynamicUniformBuffersPerPipelineLayout},
      {36, L.maxDynamicStorageBuffersPerPipelineLayout}, {40, L.maxSampledTexturesPerShaderStage},
      {44, L.maxSamplersPerShaderStage}, {48, L.maxStorageBuffersPerShaderStage},
      {52, L.maxStorageTexturesPerShaderStage}, {56, L.maxUniformBuffersPerShaderStage},
      {80, L.minUniformBufferOffsetAlignment}, {84, L.minStorageBufferOffsetAlignment}, {88, L.maxVertexBuffers},
      {104, L.maxVertexAttributes}, {108, L.maxVertexBufferArrayStride}, {112, L.maxInterStageShaderVariables},
      {116, L.maxColorAttachments}, {120, L.maxColorAttachmentBytesPerSample},
      {124, L.maxComputeWorkgroupStorageSize}, {128, L.maxComputeInvocationsPerWorkgroup},
      {132, L.maxComputeWorkgroupSizeX}, {136, L.maxComputeWorkgroupSizeY}, {140, L.maxComputeWorkgroupSizeZ},
      {144, L.maxComputeWorkgroupsPerDimension}, {148, L.maxImmediateSize}};
  for (size_t i = 0; i < sizeof u32s / sizeof *u32s; i++) wr32(r + u32s[i][0], u32s[i][1]);
  wr64(r + 64, L.maxUniformBufferBindingSize);
  wr64(r + 72, L.maxStorageBufferBindingSize);
  wr64(r + 96, L.maxBufferSize);
  uint32_t c = rd32(r);  // the compatibility-mode limits: the same as the per-stage ones in core WebGPU
  if (c) {
    wr32(c + 8, L.maxStorageBuffersPerShaderStage), wr32(c + 16, L.maxStorageBuffersPerShaderStage);
    wr32(c + 12, L.maxStorageTexturesPerShaderStage), wr32(c + 20, L.maxStorageTexturesPerShaderStage);
  }
  return 1;
}

u32 w2c_env_wgpuDeviceHasFeature(struct w2c_env* self, u32 dev, u32 feature) {
  (void)self;
  return W.DeviceHasFeature(OBJ(dev), feature) ? 1 : 0;
}

// The engine asks for a surface on its canvas; there is one window, and its surface is set up in webgpu_init.
u32 w2c_env_wgpuInstanceCreateSurface(struct w2c_env* self, u32 inst, u32 d) {
  (void)inst, (void)d;
  if (g_state != 1) return 0;
  uint32_t h = w2c_rbxclient_emwgpuCreateSurface(&T->inst, 0);
  slot_put(h, g_surface, O_SURFACE, true);
  return h;
}

// wgpu-native aborts the program when a submitted command buffer is invalid (the browser reports a validation
// error and skips it), so command buffers encoded while an error was reported are left out.
static WGPUCommandBuffer submittable(uint32_t h) {
  Slot* s = slot_find(h);
  if (!s || !s->obj) return NULL;
  if (s->bad) {
    static int n;
    if (n++ < 20) host_log("[webgpu] skipped a command buffer encoded during a validation error");
    return NULL;
  }
  return s->obj;
}

void w2c_env_wgpuQueueSubmit(struct w2c_env* self, u32 q, u32 n, u32 p) {
  (void)self;
  if (g_lost) return;
  WGPUCommandBuffer b[64];
  uint32_t k = 0;
  for (uint32_t i = 0; i < n; i++) {
    WGPUCommandBuffer cb = submittable(rd32(p + 4 * i));
    if (cb) b[k++] = cb;
    if (k == 64) W.QueueSubmit(OBJ(q), k, b), k = 0;
  }
  if (k) W.QueueSubmit(OBJ(q), k, b);
}

void w2c_env_wgpuQueueWriteBuffer(struct w2c_env* self, u32 q, u32 b, u64 off, u32 data, u32 size) {
  (void)self;
  W.QueueWriteBuffer(OBJ(q), OBJ(b), off, MEM + data, size);
}

void w2c_env_wgpuQueueWriteTexture(struct w2c_env* self, u32 q, u32 dst, u32 data, u32 size, u32 layout, u32 ext) {
  (void)self;
  WGPUTexelCopyTextureInfo d = copy_texture(dst);
  WGPUTexelCopyBufferLayout l = copy_layout(layout);
  WGPUExtent3D e = extent(ext);
  W.QueueWriteTexture(OBJ(q), &d, MEM + data, size, &l, &e);
}

void w2c_env_wgpuRenderPassEncoderDraw(struct w2c_env* self, u32 p, u32 vc, u32 ic, u32 fv, u32 fi) {
  (void)self;
  W.RenderPassEncoderDraw(OBJ(p), vc, ic, fv, fi);
}

void w2c_env_wgpuRenderPassEncoderDrawIndexed(struct w2c_env* self, u32 p, u32 ic, u32 inst, u32 fi, u32 bv, u32 finst) {
  (void)self;
  W.RenderPassEncoderDrawIndexed(OBJ(p), ic, inst, fi, (int32_t)bv, finst);
}

void w2c_env_wgpuRenderPassEncoderEnd(struct w2c_env* self, u32 p) {
  (void)self;
  W.RenderPassEncoderEnd(OBJ(p));
}

void w2c_env_wgpuRenderPassEncoderPopDebugGroup(struct w2c_env* self, u32 p) {
  (void)self;
  W.RenderPassEncoderPopDebugGroup(OBJ(p));
}

void w2c_env_wgpuRenderPassEncoderPushDebugGroup(struct w2c_env* self, u32 p, u32 label) {
  (void)self;
  W.RenderPassEncoderPushDebugGroup(OBJ(p), SV(label));
}

void w2c_env_wgpuRenderPassEncoderSetBindGroup(struct w2c_env* self, u32 p, u32 i, u32 g, u32 n, u32 offs) {
  (void)self;
  W.RenderPassEncoderSetBindGroup(OBJ(p), i, OBJ(g), n, n ? (const uint32_t*)(MEM + offs) : NULL);
}

void w2c_env_wgpuRenderPassEncoderSetIndexBuffer(struct w2c_env* self, u32 p, u32 b, u32 fmt, u64 off, u64 size) {
  (void)self;
  W.RenderPassEncoderSetIndexBuffer(OBJ(p), OBJ(b), fmt, off, size);
}

void w2c_env_wgpuRenderPassEncoderSetPipeline(struct w2c_env* self, u32 p, u32 pipe) {
  (void)self;
  WGPURenderPassEncoder pass = OBJ(p);
  W.RenderPassEncoderSetPipeline(pass, OBJ(pipe));
  Slot* ps = slot_find(pipe);
  uint32_t need = ps ? ps->unused_vb & ~g_pass_vb : 0;
  if (!need) return;
  if (!g_dummy_vb) {
    WGPUBufferDescriptor bd = {.usage = WGPUBufferUsage_Vertex, .size = 256};
    g_dummy_vb = W.DeviceCreateBuffer(g_device, &bd);
  }
  for (uint32_t i = 0; i < 32; i++)
    if (need & (1u << i)) W.RenderPassEncoderSetVertexBuffer(pass, i, g_dummy_vb, 0, 256);
}

void w2c_env_wgpuRenderPassEncoderSetScissorRect(struct w2c_env* self, u32 p, u32 x, u32 y, u32 w, u32 h) {
  (void)self;
  W.RenderPassEncoderSetScissorRect(OBJ(p), x, y, w, h);
}

void w2c_env_wgpuRenderPassEncoderSetStencilReference(struct w2c_env* self, u32 p, u32 ref) {
  (void)self;
  W.RenderPassEncoderSetStencilReference(OBJ(p), ref);
}

void w2c_env_wgpuRenderPassEncoderSetVertexBuffer(struct w2c_env* self, u32 p, u32 slot, u32 b, u64 off, u64 size) {
  (void)self;
  W.RenderPassEncoderSetVertexBuffer(OBJ(p), slot, OBJ(b), off, size);
  if (slot < 32) g_pass_vb |= 1u << slot;
}

void w2c_env_wgpuRenderPassEncoderSetViewport(struct w2c_env* self, u32 p, f32 x, f32 y, f32 w, f32 h, f32 mn, f32 mx) {
  (void)self;
  W.RenderPassEncoderSetViewport(OBJ(p), x, y, w, h, mn, mx);
}

// The engine configures its canvas; the window's surface is configured at the first frame (presentBrowserFrame)
// and again whenever the window's size changes, so only the device and format are taken from here.
void w2c_env_wgpuSurfaceConfigure(struct w2c_env* self, u32 s, u32 c) {
  (void)self, (void)s;
  uint32_t fmt = rd32(c + 8);
  if (fmt && fmt != (uint32_t)g_format) host_log("[webgpu] the engine configures its canvas as format %u (window: %d)", fmt, g_format);
}

u32 w2c_env_wgpuTextureCreateView(struct w2c_env* self, u32 tex, u32 d) {
  WGPUTextureViewDescriptor vd = {0};
  if (d) {
    vd.label = SV(d + 4);
    vd.format = rd32(d + 12), vd.dimension = rd32(d + 16);
    vd.baseMipLevel = rd32(d + 20), vd.mipLevelCount = rd32(d + 24);
    vd.baseArrayLayer = rd32(d + 28), vd.arrayLayerCount = rd32(d + 32);
    vd.aspect = rd32(d + 36), vd.usage = rd64(d + 40);
  }
  uint32_t h = w2c_rbxclient_emwgpuCreateTextureView(&T->inst, 0);
  slot_put(h, W.TextureCreateView(OBJ(tex), d ? &vd : NULL), O_VIEW, false);
  return h;
}

u32 w2c_env_wgpuTextureGetDepthOrArrayLayers(struct w2c_env* self, u32 t) {
  (void)self;
  return W.TextureGetDepthOrArrayLayers(OBJ(t));
}

u32 w2c_env_wgpuTextureGetDimension(struct w2c_env* self, u32 t) {
  (void)self;
  return W.TextureGetDimension(OBJ(t));
}

u64 w2c_env_wgpuTextureGetUsage(struct w2c_env* self, u32 t) {
  (void)self;
  return W.TextureGetUsage(OBJ(t));
}
