// WebGL 2 for the engine on native OpenGL ES 3 (EGL): ANGLE on Windows, Mesa or the GPU driver on Linux.
//
// The engine was built against Emscripten's library_webgl.js, which turns GLES calls into WebGL calls. Here
// they go to real GLES 3.0, which WebGL 2 is a subset of. What differs is handled the way library_webgl.js does
// it: pointers are wasm addresses (MEM + ptr) unless a pixel or element buffer is bound, glGetString returns
// strings in wasm memory with WebGL extension names, sync objects get 32-bit ids, glMapBufferRange is a wasm
// buffer copied in on unmap, and a context handle is an 8-byte wasm block whose second word is its thread.
//
// The window (window.c) supplies the native display and window; with neither, the context draws to an
// off-screen surface (headless runs and tests).
#include "host.h"
#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <GLES3/gl3.h>
#include <GLES2/gl2ext.h>

#define T (self->t)
#define P(a) ((void*)(MEM + (a)))
#define PN(a) ((a) ? (void*)(MEM + (a)) : NULL)

__attribute__((weak)) void* host_native_display(void) { return NULL; }
__attribute__((weak)) void* host_native_window(void) { return NULL; }
__attribute__((weak)) bool host_window_size(int* w, int* h) { (void)w; (void)h; return false; }

typedef struct {
  uint32_t handle;  // wasm address of the 8-byte handle
  EGLContext ctx;
  EGLSurface surf;
  int alpha, depth, stencil, antialias, premultiplied, preserve, power, fail_caveat, version, desync;
  int ext_by_default;
} GLContext;

static EGLDisplay g_dpy = EGL_NO_DISPLAY;
static EGLConfig g_cfg_egl;
static GLContext* g_ctx[16];
static int g_nctx;
static _Thread_local GLContext* t_cur;
static int g_canvas_w, g_canvas_h;   // the canvas's drawing-buffer size
static int g_pending_w, g_pending_h;  // a window resize the engine hasn't picked up yet
static bool g_frame_drawn;

static GLContext* ctx_by_handle(uint32_t h) {
  for (int i = 0; i < g_nctx; i++)
    if (g_ctx[i] && g_ctx[i]->handle == h) return g_ctx[i];
  return NULL;
}

// ---- strings in wasm memory (glGetString) ----
static uint32_t g_str_cache[8];
static const GLenum g_str_names[8] = {GL_VENDOR, GL_RENDERER, GL_VERSION, GL_SHADING_LANGUAGE_VERSION, GL_EXTENSIONS,
                                      0x9245 /* UNMASKED_VENDOR */, 0x9246 /* UNMASKED_RENDERER */, 0};

static bool has_ext(const char* exts, const char* name) {
  size_t n = strlen(name);
  for (const char* p = exts; (p = strstr(p, name)); p += n)
    if ((p == exts || p[-1] == ' ') && (p[n] == ' ' || p[n] == 0)) return true;
  return false;
}

// The WebGL extension names a browser would offer on this GL, with the "GL_" copies library_webgl.js adds.
static void webgl_extensions(char* out, size_t cap) {
  const char* e = (const char*)glGetString(GL_EXTENSIONS);
  if (!e) e = "";
  const char* list[32];
  int n = 0;
  if (has_ext(e, "GL_EXT_color_buffer_float")) list[n++] = "EXT_color_buffer_float";
  if (has_ext(e, "GL_EXT_color_buffer_half_float")) list[n++] = "EXT_color_buffer_half_float";
  if (has_ext(e, "GL_EXT_float_blend")) list[n++] = "EXT_float_blend";
  if (has_ext(e, "GL_EXT_texture_filter_anisotropic")) list[n++] = "EXT_texture_filter_anisotropic";
  if (has_ext(e, "GL_EXT_texture_norm16")) list[n++] = "EXT_texture_norm16";
  if (has_ext(e, "GL_EXT_clip_control")) list[n++] = "EXT_clip_control";
  if (has_ext(e, "GL_OES_texture_float_linear")) list[n++] = "OES_texture_float_linear";
  if (has_ext(e, "GL_EXT_texture_compression_s3tc") ||
      (has_ext(e, "GL_EXT_texture_compression_dxt1") && has_ext(e, "GL_ANGLE_texture_compression_dxt3") &&
       has_ext(e, "GL_ANGLE_texture_compression_dxt5")))
    list[n++] = "WEBGL_compressed_texture_s3tc";
  if (has_ext(e, "GL_EXT_texture_compression_s3tc_srgb")) list[n++] = "WEBGL_compressed_texture_s3tc_srgb";
  if (has_ext(e, "GL_EXT_texture_compression_rgtc")) list[n++] = "EXT_texture_compression_rgtc";
  if (has_ext(e, "GL_EXT_texture_compression_bptc")) list[n++] = "EXT_texture_compression_bptc";
  if (has_ext(e, "GL_KHR_texture_compression_astc_ldr")) list[n++] = "WEBGL_compressed_texture_astc";
  list[n++] = "WEBGL_compressed_texture_etc";  // ETC2/EAC are core in GLES 3.0
  if (has_ext(e, "GL_OES_compressed_ETC1_RGB8_texture")) list[n++] = "WEBGL_compressed_texture_etc1";
  list[n++] = "WEBGL_debug_renderer_info";
  size_t at = 0;
  out[0] = 0;
  for (int pass = 0; pass < 2; pass++)
    for (int i = 0; i < n; i++)
      at += (size_t)snprintf(out + at, at < cap ? cap - at : 0, "%s%s%s", at ? " " : "", pass ? "GL_" : "", list[i]);
}

u32 w2c_env_glGetString(struct w2c_env* self, u32 name) {
  int slot = -1;
  for (int i = 0; i < 7; i++)
    if (g_str_names[i] == name) slot = i;
  if (slot < 0) return 0;
  if (g_str_cache[slot]) return g_str_cache[slot];
  char buf[4096];
  const char* s = NULL;
  switch (name) {
    case GL_EXTENSIONS: webgl_extensions(buf, sizeof buf); s = buf; break;
    case GL_VERSION: snprintf(buf, sizeof buf, "OpenGL ES 3.0 (WebGL 2.0 (%s))", (const char*)glGetString(GL_VERSION)); s = buf; break;
    case GL_SHADING_LANGUAGE_VERSION: s = "OpenGL ES GLSL ES 3.00 (WebGL GLSL ES 3.00)"; break;
    case 0x9245: s = (const char*)glGetString(GL_VENDOR); break;
    case 0x9246: s = (const char*)glGetString(GL_RENDERER); break;
    case GL_VENDOR: s = "WebKit"; break;
    case GL_RENDERER: s = "WebKit WebGL"; break;
  }
  if (!s) return 0;
  return g_str_cache[slot] = new_str(T, s);
}

// ---- contexts ----
static bool egl_init(void) {
  if (g_dpy != EGL_NO_DISPLAY) return true;
  void* nd = host_native_display();
  if (nd || host_native_window()) {
    g_dpy = eglGetDisplay((EGLNativeDisplayType)nd);
  } else {
    PFNEGLGETPLATFORMDISPLAYEXTPROC gpd = (PFNEGLGETPLATFORMDISPLAYEXTPROC)eglGetProcAddress("eglGetPlatformDisplayEXT");
#ifdef EGL_PLATFORM_SURFACELESS_MESA
    if (gpd) g_dpy = gpd(EGL_PLATFORM_SURFACELESS_MESA, EGL_DEFAULT_DISPLAY, NULL);
#endif
    if (g_dpy == EGL_NO_DISPLAY) g_dpy = eglGetDisplay(EGL_DEFAULT_DISPLAY);
  }
  if (g_dpy == EGL_NO_DISPLAY || !eglInitialize(g_dpy, NULL, NULL)) {
    host_log("[gl] no EGL display");
    g_dpy = EGL_NO_DISPLAY;
    return false;
  }
  eglBindAPI(EGL_OPENGL_ES_API);
  host_log("[gl] EGL %s (%s)", eglQueryString(g_dpy, EGL_VERSION), eglQueryString(g_dpy, EGL_VENDOR));
  return true;
}

static EGLSurface make_surface(EGLConfig cfg) {
  void* win = webgpu_device_ready() ? NULL : host_native_window();  // the window belongs to WebGPU's surface then
  if (win) return eglCreateWindowSurface(g_dpy, cfg, (EGLNativeWindowType)(uintptr_t)win, NULL);
  EGLint pb[] = {EGL_WIDTH, g_canvas_w, EGL_HEIGHT, g_canvas_h, EGL_NONE};
  return eglCreatePbufferSurface(g_dpy, cfg, pb);
}

u32 w2c_env_emscripten_webgl_create_context(struct w2c_env* self, u32 target, u32 a) {
  (void)target;
  if (!egl_init()) return 0;
  if (rd8(a + 25)) return 0;  // explicitSwapControl: not supported by library_webgl.js either
  GLContext* c = calloc(1, sizeof *c);
  c->alpha = rd8(a + 0), c->depth = rd8(a + 1), c->stencil = rd8(a + 2), c->antialias = rd8(a + 3);
  c->premultiplied = rd8(a + 4), c->preserve = rd8(a + 5), c->power = rd32(a + 8), c->fail_caveat = rd8(a + 12);
  c->version = rd32(a + 16), c->ext_by_default = rd8(a + 24), c->desync = rd8(a + 33);
  if (c->version < 2) {  // the engine only uses WebGL 2
    free(c);
    return 0;
  }
  if (!g_canvas_w) {
    g_canvas_w = g_cfg.width;
    g_canvas_h = g_cfg.height;
  }
  bool window = host_native_window() != NULL && !webgpu_device_ready();
  EGLint attrs[] = {EGL_RENDERABLE_TYPE, EGL_OPENGL_ES3_BIT,
                    EGL_SURFACE_TYPE, window ? EGL_WINDOW_BIT : EGL_PBUFFER_BIT,
                    EGL_RED_SIZE, 8, EGL_GREEN_SIZE, 8, EGL_BLUE_SIZE, 8,
                    EGL_ALPHA_SIZE, c->alpha ? 8 : 0,
                    EGL_DEPTH_SIZE, c->depth ? 24 : 0,
                    EGL_STENCIL_SIZE, c->stencil ? 8 : 0,
                    EGL_SAMPLE_BUFFERS, c->antialias ? 1 : 0, EGL_SAMPLES, c->antialias ? 4 : 0,
                    EGL_NONE};
  EGLint n = 0;
  if (!eglChooseConfig(g_dpy, attrs, &g_cfg_egl, 1, &n) || n < 1) {
    attrs[17] = attrs[19] = 0;  // no multisampling
    if (!eglChooseConfig(g_dpy, attrs, &g_cfg_egl, 1, &n) || n < 1) {
      host_log("[gl] no EGL config for GLES 3");
      free(c);
      return 0;
    }
  }
  EGLint cattrs[] = {EGL_CONTEXT_MAJOR_VERSION, 3, EGL_CONTEXT_MINOR_VERSION, 0, EGL_NONE};
  c->ctx = eglCreateContext(g_dpy, g_cfg_egl, EGL_NO_CONTEXT, cattrs);
  if (c->ctx == EGL_NO_CONTEXT) {
    host_log("[gl] eglCreateContext failed: %#x", eglGetError());
    free(c);
    return 0;
  }
  c->surf = make_surface(g_cfg_egl);
  if (c->surf == EGL_NO_SURFACE) {
    host_log("[gl] surface failed: %#x", eglGetError());
    eglDestroyContext(g_dpy, c->ctx);
    free(c);
    return 0;
  }
  c->handle = wasm_malloc(T, 8);
  wr32(c->handle, 0);
  wr32(c->handle + 4, T->pthread_ptr);
  if (g_nctx < 16) g_ctx[g_nctx++] = c;
  host_log("[gl] context %u: %dx%d, alpha %d depth %d stencil %d msaa %d", c->handle, g_canvas_w, g_canvas_h,
           c->alpha, c->depth, c->stencil, c->antialias);
  return c->handle;
}

u32 w2c_env_emscripten_webgl_make_context_current(struct w2c_env* self, u32 h) {
  (void)self;
  if (!h) {
    eglMakeCurrent(g_dpy, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT);
    t_cur = NULL;
    return 0;
  }
  GLContext* c = ctx_by_handle(h);
  if (!c) return (u32)-5;  // EMSCRIPTEN_RESULT_INVALID_PARAM
  if (!eglMakeCurrent(g_dpy, c->surf, c->surf, c->ctx)) return (u32)-3;
  t_cur = c;
  eglSwapInterval(g_dpy, 0);  // the engine paces its own frames
  static bool logged;
  if (!logged) {
    logged = true;
    host_log("[gl] %s / %s / %s", glGetString(GL_VENDOR), glGetString(GL_RENDERER), glGetString(GL_VERSION));
  }
  return 0;
}

u32 w2c_env_emscripten_webgl_destroy_context(struct w2c_env* self, u32 h) {
  GLContext* c = ctx_by_handle(h);
  if (!c) return (u32)-5;
  if (t_cur == c) {
    eglMakeCurrent(g_dpy, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT);
    t_cur = NULL;
  }
  eglDestroySurface(g_dpy, c->surf);
  eglDestroyContext(g_dpy, c->ctx);
  for (int i = 0; i < g_nctx; i++)
    if (g_ctx[i] == c) g_ctx[i] = NULL;
  wasm_free(T, c->handle);
  free(c);
  return 0;
}

u32 w2c_env_emscripten_webgl_get_context_attributes(struct w2c_env* self, u32 h, u32 a) {
  (void)self;
  if (!a) return (u32)-5;
  GLContext* c = ctx_by_handle(h);
  if (!c) return (u32)-3;
  EGLint v;
  eglGetConfigAttrib(g_dpy, g_cfg_egl, EGL_ALPHA_SIZE, &v);
  wr8(a + 0, v > 0);
  eglGetConfigAttrib(g_dpy, g_cfg_egl, EGL_DEPTH_SIZE, &v);
  wr8(a + 1, v > 0);
  eglGetConfigAttrib(g_dpy, g_cfg_egl, EGL_STENCIL_SIZE, &v);
  wr8(a + 2, v > 0);
  eglGetConfigAttrib(g_dpy, g_cfg_egl, EGL_SAMPLES, &v);
  wr8(a + 3, v > 0);
  wr8(a + 4, c->premultiplied);
  wr8(a + 5, c->preserve);
  wr32(a + 8, c->power);
  wr8(a + 12, c->fail_caveat);
  wr8(a + 33, c->desync);
  wr32(a + 16, (uint32_t)c->version);
  wr32(a + 20, 0);
  wr8(a + 24, c->ext_by_default);
  return 0;
}

// ---- canvas size ----
static void resize_surface(int w, int h) {
  g_canvas_w = w;
  g_canvas_h = h;
  if (host_native_window()) return;  // a window surface follows the window
  for (int i = 0; i < g_nctx; i++) {
    GLContext* c = g_ctx[i];
    if (!c) continue;
    EGLSurface old = c->surf;
    c->surf = make_surface(g_cfg_egl);
    if (t_cur == c) eglMakeCurrent(g_dpy, c->surf, c->surf, c->ctx);
    eglDestroySurface(g_dpy, old);
  }
}

void gl_window_resized(int w, int h) {  // window.c, on the main thread
  if (w == g_canvas_w && h == g_canvas_h) return;
  g_pending_w = w;
  g_pending_h = h;
}

u32 w2c_env_emscripten_get_canvas_element_size(struct w2c_env* self, u32 target, u32 w, u32 h) {
  (void)self, (void)target;
  if (!g_canvas_w) g_canvas_w = g_cfg.width, g_canvas_h = g_cfg.height;
  wr32(w, (uint32_t)g_canvas_w);
  wr32(h, (uint32_t)g_canvas_h);
  return 0;
}

u32 w2c_env_emscripten_set_canvas_element_size(struct w2c_env* self, u32 target, u32 w, u32 h) {
  (void)self, (void)target;
  if ((int)w != g_canvas_w || (int)h != g_canvas_h) resize_surface((int)w, (int)h);
  return 0;
}

u32 w2c_env_emscripten_get_element_css_size(struct w2c_env* self, u32 target, u32 w, u32 h) {
  (void)self, (void)target;
  int ww = g_canvas_w ? g_canvas_w : g_cfg.width, hh = g_canvas_h ? g_canvas_h : g_cfg.height;
  host_window_size(&ww, &hh);
  wrf64(w, ww);
  wrf64(h, hh);
  return 0;
}

static bool apply_pending(void) {
  if (!g_pending_w) return false;
  resize_surface(g_pending_w, g_pending_h);
  g_pending_w = g_pending_h = 0;
  return true;
}

u32 w2c_env_applyPendingCanvasResize(struct w2c_env* self, u32 w, u32 h) {
  (void)self;
  if (!apply_pending()) return 0;
  wr32(w, (uint32_t)g_canvas_w);
  wr32(h, (uint32_t)g_canvas_h);
  return 1;
}

void w2c_env_applyPendingBrowserCanvasResize(struct w2c_env* self) {
  (void)self;
  apply_pending();
}

void w2c_env_shift_canvas(struct w2c_env* self, f32 dy) { (void)self, (void)dy; }  // on-screen keyboard only

// A finished frame: the browser composites the canvas after each animation frame; here the swap does it.
static unsigned g_presented;
unsigned gl_frames_presented(void) { return g_presented; }

void gl_present(void) {
  if (!t_cur || !g_frame_drawn) return;
  g_frame_drawn = false;
  eglSwapBuffers(g_dpy, t_cur->surf);
  g_presented++;
}

// ---- buffer bindings library_webgl.js tracks (for client pointers and buffer offsets) ----
static _Thread_local uint32_t t_array_buf, t_pack_buf, t_unpack_buf;

static uint32_t bound(GLenum q) {
  GLint v = 0;
  glGetIntegerv(q, &v);
  return (uint32_t)v;
}

// ---- mapped buffers (glMapBufferRange is a wasm copy written back on unmap, as in library_webgl.js) ----
typedef struct { uint32_t buf, mem, offset, length, access; } Mapped;
static _Thread_local Mapped t_mapped[16];

static GLenum binding_query(GLenum target) {
  switch (target) {
    case GL_ARRAY_BUFFER: return GL_ARRAY_BUFFER_BINDING;
    case GL_ELEMENT_ARRAY_BUFFER: return GL_ELEMENT_ARRAY_BUFFER_BINDING;
    case GL_COPY_READ_BUFFER: return GL_COPY_READ_BUFFER_BINDING;
    case GL_COPY_WRITE_BUFFER: return GL_COPY_WRITE_BUFFER_BINDING;
    case GL_PIXEL_PACK_BUFFER: return GL_PIXEL_PACK_BUFFER_BINDING;
    case GL_PIXEL_UNPACK_BUFFER: return GL_PIXEL_UNPACK_BUFFER_BINDING;
    case GL_TRANSFORM_FEEDBACK_BUFFER: return GL_TRANSFORM_FEEDBACK_BUFFER_BINDING;
    case GL_UNIFORM_BUFFER: return GL_UNIFORM_BUFFER_BINDING;
  }
  return 0;
}

u32 w2c_env_glMapBufferRange(struct w2c_env* self, u32 target, u32 offset, u32 length, u32 access) {
  if (access & (GL_MAP_READ_BIT | GL_MAP_UNSYNCHRONIZED_BIT) || !(access & GL_MAP_WRITE_BIT)) {
    host_log("[gl] glMapBufferRange: unsupported access %#x", access);
    return 0;
  }
  uint32_t buf = bound(binding_query(target));
  if (!buf) return 0;
  uint32_t mem = wasm_malloc(T, length);
  if (!mem) return 0;
  for (int i = 0; i < 16; i++)
    if (!t_mapped[i].buf) {
      t_mapped[i] = (Mapped){buf, mem, offset, length, access};
      return mem;
    }
  wasm_free(T, mem);
  return 0;
}

u32 w2c_env_glUnmapBuffer(struct w2c_env* self, u32 target) {
  uint32_t buf = bound(binding_query(target));
  for (int i = 0; i < 16; i++)
    if (t_mapped[i].buf == buf && buf) {
      Mapped m = t_mapped[i];
      t_mapped[i].buf = 0;
      if (!(m.access & GL_MAP_FLUSH_EXPLICIT_BIT)) glBufferSubData(target, m.offset, m.length, P(m.mem));
      wasm_free(T, m.mem);
      return 1;
    }
  return 0;
}

// ---- sync objects: 32-bit ids for 64-bit GLsync pointers ----
static GLsync g_syncs[1024];
static pthread_mutex_t g_sync_lock = PTHREAD_MUTEX_INITIALIZER;

u32 w2c_env_glFenceSync(struct w2c_env* self, u32 cond, u32 flags) {
  (void)self;
  GLsync s = glFenceSync(cond, flags);
  if (!s) return 0;
  pthread_mutex_lock(&g_sync_lock);
  for (uint32_t i = 1; i < 1024; i++)
    if (!g_syncs[i]) {
      g_syncs[i] = s;
      pthread_mutex_unlock(&g_sync_lock);
      return i;
    }
  pthread_mutex_unlock(&g_sync_lock);
  glDeleteSync(s);
  return 0;
}
static GLsync sync_of(u32 id) { return id < 1024 ? g_syncs[id] : NULL; }
u32 w2c_env_glClientWaitSync(struct w2c_env* self, u32 id, u32 flags, u64 timeout) {
  (void)self;
  GLsync s = sync_of(id);
  return s ? glClientWaitSync(s, flags, timeout) : GL_WAIT_FAILED;
}
void w2c_env_glDeleteSync(struct w2c_env* self, u32 id) {
  (void)self;
  GLsync s = sync_of(id);
  if (!s) return;
  pthread_mutex_lock(&g_sync_lock);
  g_syncs[id] = NULL;
  pthread_mutex_unlock(&g_sync_lock);
  glDeleteSync(s);
}

// ---- the calls ----
#define S struct w2c_env* self
#define DRAWN() (g_frame_drawn = true)

void w2c_env_glActiveTexture(S, u32 a) { glActiveTexture(a); }
void w2c_env_glAttachShader(S, u32 p, u32 s) { glAttachShader(p, s); }
void w2c_env_glBindAttribLocation(S, u32 p, u32 i, u32 name) { glBindAttribLocation(p, i, P(name)); }
void w2c_env_glBindBuffer(S, u32 target, u32 b) {
  if (target == GL_ARRAY_BUFFER) t_array_buf = b;
  else if (target == GL_PIXEL_PACK_BUFFER) t_pack_buf = b;
  else if (target == GL_PIXEL_UNPACK_BUFFER) t_unpack_buf = b;
  glBindBuffer(target, b);
}
void w2c_env_glBindBufferBase(S, u32 t, u32 i, u32 b) { glBindBufferBase(t, i, b); }
void w2c_env_glBindBufferRange(S, u32 t, u32 i, u32 b, u32 off, u32 size) { glBindBufferRange(t, i, b, off, size); }
void w2c_env_glBindFramebuffer(S, u32 t, u32 f) { glBindFramebuffer(t, f); }
void w2c_env_glBindRenderbuffer(S, u32 t, u32 r) { glBindRenderbuffer(t, r); }
void w2c_env_glBindTexture(S, u32 t, u32 tex) { glBindTexture(t, tex); }
void w2c_env_glBindVertexArray(S, u32 v) { glBindVertexArray(v); }
void w2c_env_glBlendFunc(S, u32 s, u32 d) { glBlendFunc(s, d); }
void w2c_env_glBlendFuncSeparate(S, u32 a, u32 b, u32 c, u32 d) { glBlendFuncSeparate(a, b, c, d); }
void w2c_env_glBlitFramebuffer(S, u32 a, u32 b, u32 c, u32 d, u32 e, u32 f, u32 g, u32 h, u32 m, u32 fl) {
  glBlitFramebuffer((GLint)a, (GLint)b, (GLint)c, (GLint)d, (GLint)e, (GLint)f, (GLint)g, (GLint)h, m, fl);
  DRAWN();
}
void w2c_env_glBufferData(S, u32 t, u32 size, u32 data, u32 usage) { glBufferData(t, size, PN(data), usage); }
void w2c_env_glBufferSubData(S, u32 t, u32 off, u32 size, u32 data) { glBufferSubData(t, off, size, P(data)); }
u32 w2c_env_glCheckFramebufferStatus(S, u32 t) { return glCheckFramebufferStatus(t); }
void w2c_env_glClear(S, u32 m) { glClear(m); DRAWN(); }
void w2c_env_glClearBufferfi(S, u32 b, u32 i, f32 d, u32 s) { glClearBufferfi(b, (GLint)i, d, (GLint)s); DRAWN(); }
void w2c_env_glClearBufferfv(S, u32 b, u32 i, u32 v) { glClearBufferfv(b, (GLint)i, P(v)); DRAWN(); }
void w2c_env_glClearBufferiv(S, u32 b, u32 i, u32 v) { glClearBufferiv(b, (GLint)i, P(v)); DRAWN(); }
void w2c_env_glClearColor(S, f32 r, f32 g, f32 b, f32 a) { glClearColor(r, g, b, a); }
void w2c_env_glClearDepthf(S, f32 d) { glClearDepthf(d); }
void w2c_env_glClearStencil(S, u32 s) { glClearStencil((GLint)s); }
void w2c_env_glClipControlEXT(S, u32 origin, u32 depth) {
  static void (*fn)(GLenum, GLenum);
  static bool looked;
  if (!looked) looked = true, fn = (void (*)(GLenum, GLenum))eglGetProcAddress("glClipControlEXT");
  if (fn) fn(origin, depth);
}
void w2c_env_glColorMask(S, u32 r, u32 g, u32 b, u32 a) { glColorMask(r != 0, g != 0, b != 0, a != 0); }
void w2c_env_glCompileShader(S, u32 s) { glCompileShader(s); }
#define UNPACK(p) (t_unpack_buf ? (void*)(uintptr_t)(p) : PN(p))
void w2c_env_glCompressedTexImage2D(S, u32 t, u32 l, u32 f, u32 w, u32 h, u32 b, u32 size, u32 data) {
  glCompressedTexImage2D(t, (GLint)l, f, (GLsizei)w, (GLsizei)h, (GLint)b, (GLsizei)size, UNPACK(data));
}
void w2c_env_glCompressedTexImage3D(S, u32 t, u32 l, u32 f, u32 w, u32 h, u32 d, u32 b, u32 size, u32 data) {
  glCompressedTexImage3D(t, (GLint)l, f, (GLsizei)w, (GLsizei)h, (GLsizei)d, (GLint)b, (GLsizei)size, UNPACK(data));
}
void w2c_env_glCompressedTexSubImage2D(S, u32 t, u32 l, u32 x, u32 y, u32 w, u32 h, u32 f, u32 size, u32 data) {
  glCompressedTexSubImage2D(t, (GLint)l, (GLint)x, (GLint)y, (GLsizei)w, (GLsizei)h, f, (GLsizei)size, UNPACK(data));
}
void w2c_env_glCompressedTexSubImage3D(S, u32 t, u32 l, u32 x, u32 y, u32 z, u32 w, u32 h, u32 d, u32 f, u32 size,
                                       u32 data) {
  glCompressedTexSubImage3D(t, (GLint)l, (GLint)x, (GLint)y, (GLint)z, (GLsizei)w, (GLsizei)h, (GLsizei)d, f,
                            (GLsizei)size, UNPACK(data));
}
void w2c_env_glCopyTexSubImage2D(S, u32 t, u32 l, u32 xo, u32 yo, u32 x, u32 y, u32 w, u32 h) {
  glCopyTexSubImage2D(t, (GLint)l, (GLint)xo, (GLint)yo, (GLint)x, (GLint)y, (GLsizei)w, (GLsizei)h);
}
u32 w2c_env_glCreateProgram(S) { return glCreateProgram(); }
u32 w2c_env_glCreateShader(S, u32 t) { return glCreateShader(t); }
void w2c_env_glCullFace(S, u32 m) { glCullFace(m); }
void w2c_env_glDeleteBuffers(S, u32 n, u32 ids) {
  for (u32 i = 0; i < n; i++) {
    uint32_t b = rd32(ids + i * 4);
    if (b == t_array_buf) t_array_buf = 0;
    if (b == t_pack_buf) t_pack_buf = 0;
    if (b == t_unpack_buf) t_unpack_buf = 0;
  }
  glDeleteBuffers((GLsizei)n, P(ids));
}
void w2c_env_glDeleteFramebuffers(S, u32 n, u32 ids) { glDeleteFramebuffers((GLsizei)n, P(ids)); }
void w2c_env_glDeleteProgram(S, u32 p) { glDeleteProgram(p); }
void w2c_env_glDeleteRenderbuffers(S, u32 n, u32 ids) { glDeleteRenderbuffers((GLsizei)n, P(ids)); }
void w2c_env_glDeleteShader(S, u32 s) { glDeleteShader(s); }
void w2c_env_glDeleteTextures(S, u32 n, u32 ids) { glDeleteTextures((GLsizei)n, P(ids)); }
void w2c_env_glDeleteVertexArrays(S, u32 n, u32 ids) { glDeleteVertexArrays((GLsizei)n, P(ids)); }
void w2c_env_glDepthFunc(S, u32 f) { glDepthFunc(f); }
void w2c_env_glDepthMask(S, u32 f) { glDepthMask(f != 0); }
void w2c_env_glDisable(S, u32 c) { glDisable(c); }
void w2c_env_glDisableVertexAttribArray(S, u32 i) { glDisableVertexAttribArray(i); }
void w2c_env_glDrawArrays(S, u32 m, u32 f, u32 c) { glDrawArrays(m, (GLint)f, (GLsizei)c); DRAWN(); }
void w2c_env_glDrawArraysInstanced(S, u32 m, u32 f, u32 c, u32 n) {
  glDrawArraysInstanced(m, (GLint)f, (GLsizei)c, (GLsizei)n);
  DRAWN();
}
void w2c_env_glDrawBuffers(S, u32 n, u32 bufs) { glDrawBuffers((GLsizei)n, P(bufs)); }
static const void* indices(u32 p) { return bound(GL_ELEMENT_ARRAY_BUFFER_BINDING) ? (void*)(uintptr_t)p : P(p); }
void w2c_env_glDrawElements(S, u32 m, u32 c, u32 t, u32 idx) { glDrawElements(m, (GLsizei)c, t, indices(idx)); DRAWN(); }
void w2c_env_glDrawElementsInstanced(S, u32 m, u32 c, u32 t, u32 idx, u32 n) {
  glDrawElementsInstanced(m, (GLsizei)c, t, indices(idx), (GLsizei)n);
  DRAWN();
}
void w2c_env_glEnable(S, u32 c) { glEnable(c); }
void w2c_env_glEnableVertexAttribArray(S, u32 i) { glEnableVertexAttribArray(i); }
void w2c_env_glFramebufferRenderbuffer(S, u32 t, u32 a, u32 rt, u32 r) { glFramebufferRenderbuffer(t, a, rt, r); }
void w2c_env_glFramebufferTexture2D(S, u32 t, u32 a, u32 tt, u32 tex, u32 l) {
  glFramebufferTexture2D(t, a, tt, tex, (GLint)l);
}
void w2c_env_glFramebufferTextureLayer(S, u32 t, u32 a, u32 tex, u32 l, u32 layer) {
  glFramebufferTextureLayer(t, a, tex, (GLint)l, (GLint)layer);
}
void w2c_env_glGenBuffers(S, u32 n, u32 ids) { glGenBuffers((GLsizei)n, P(ids)); }
void w2c_env_glGenFramebuffers(S, u32 n, u32 ids) { glGenFramebuffers((GLsizei)n, P(ids)); }
void w2c_env_glGenRenderbuffers(S, u32 n, u32 ids) { glGenRenderbuffers((GLsizei)n, P(ids)); }
void w2c_env_glGenTextures(S, u32 n, u32 ids) { glGenTextures((GLsizei)n, P(ids)); }
void w2c_env_glGenVertexArrays(S, u32 n, u32 ids) { glGenVertexArrays((GLsizei)n, P(ids)); }
void w2c_env_glGenerateMipmap(S, u32 t) { glGenerateMipmap(t); }
void w2c_env_glGetActiveUniform(S, u32 p, u32 i, u32 bufsize, u32 len, u32 size, u32 type, u32 name) {
  glGetActiveUniform(p, i, (GLsizei)bufsize, PN(len), P(size), P(type), P(name));
}
void w2c_env_glGetActiveUniformBlockiv(S, u32 p, u32 i, u32 pname, u32 v) { glGetActiveUniformBlockiv(p, i, pname, P(v)); }
u32 w2c_env_glGetError(S) { return glGetError(); }
void w2c_env_glGetIntegerv(S, u32 pname, u32 v) {
  if (!v) return;
  switch (pname) {
    case GL_NUM_SHADER_BINARY_FORMATS: case GL_NUM_PROGRAM_BINARY_FORMATS: wr32(v, 0); return;  // WebGL has none
    case GL_SHADER_COMPILER: wr32(v, 1); return;
    case GL_MAJOR_VERSION: wr32(v, 3); return;
    case GL_MINOR_VERSION: wr32(v, 0); return;
  }
  glGetIntegerv(pname, P(v));
}
void w2c_env_glGetProgramInfoLog(S, u32 p, u32 max, u32 len, u32 log) { glGetProgramInfoLog(p, (GLsizei)max, PN(len), P(log)); }
void w2c_env_glGetProgramiv(S, u32 p, u32 pname, u32 v) { glGetProgramiv(p, pname, P(v)); }
void w2c_env_glGetShaderInfoLog(S, u32 s, u32 max, u32 len, u32 log) { glGetShaderInfoLog(s, (GLsizei)max, PN(len), P(log)); }
void w2c_env_glGetShaderiv(S, u32 s, u32 pname, u32 v) { glGetShaderiv(s, pname, P(v)); }
u32 w2c_env_glGetUniformBlockIndex(S, u32 p, u32 name) { return glGetUniformBlockIndex(p, P(name)); }
u32 w2c_env_glGetUniformLocation(S, u32 p, u32 name) { return (u32)glGetUniformLocation(p, P(name)); }
void w2c_env_glInvalidateFramebuffer(S, u32 t, u32 n, u32 att) { glInvalidateFramebuffer(t, (GLsizei)n, P(att)); }
void w2c_env_glLinkProgram(S, u32 p) { glLinkProgram(p); }
void w2c_env_glPixelStorei(S, u32 pname, u32 v) { glPixelStorei(pname, (GLint)v); }
void w2c_env_glPolygonOffset(S, f32 f, f32 u) { glPolygonOffset(f, u); }
void w2c_env_glReadPixels(S, u32 x, u32 y, u32 w, u32 h, u32 f, u32 t, u32 px) {
  glReadPixels((GLint)x, (GLint)y, (GLsizei)w, (GLsizei)h, f, t, t_pack_buf ? (void*)(uintptr_t)px : P(px));
}
void w2c_env_glRenderbufferStorage(S, u32 t, u32 f, u32 w, u32 h) { glRenderbufferStorage(t, f, (GLsizei)w, (GLsizei)h); }
void w2c_env_glRenderbufferStorageMultisample(S, u32 t, u32 s, u32 f, u32 w, u32 h) {
  glRenderbufferStorageMultisample(t, (GLsizei)s, f, (GLsizei)w, (GLsizei)h);
}
void w2c_env_glScissor(S, u32 x, u32 y, u32 w, u32 h) { glScissor((GLint)x, (GLint)y, (GLsizei)w, (GLsizei)h); }
void w2c_env_glShaderSource(S, u32 s, u32 count, u32 strings, u32 lengths) {
  const char* src[64];
  GLint len[64];
  if (count > 64) count = 64;
  for (u32 i = 0; i < count; i++) {
    src[i] = (const char*)P(rd32(strings + i * 4));
    len[i] = lengths ? rdi32(lengths + i * 4) : -1;
  }
  glShaderSource(s, (GLsizei)count, src, len);
}
void w2c_env_glStencilFunc(S, u32 f, u32 r, u32 m) { glStencilFunc(f, (GLint)r, m); }
void w2c_env_glStencilMask(S, u32 m) { glStencilMask(m); }
void w2c_env_glStencilOp(S, u32 a, u32 b, u32 c) { glStencilOp(a, b, c); }
void w2c_env_glTexImage2D(S, u32 t, u32 l, u32 inf, u32 w, u32 h, u32 b, u32 f, u32 ty, u32 px) {
  glTexImage2D(t, (GLint)l, (GLint)inf, (GLsizei)w, (GLsizei)h, (GLint)b, f, ty, UNPACK(px));
}
void w2c_env_glTexImage3D(S, u32 t, u32 l, u32 inf, u32 w, u32 h, u32 d, u32 b, u32 f, u32 ty, u32 px) {
  glTexImage3D(t, (GLint)l, (GLint)inf, (GLsizei)w, (GLsizei)h, (GLsizei)d, (GLint)b, f, ty, UNPACK(px));
}
void w2c_env_glTexParameterf(S, u32 t, u32 p, f32 v) { glTexParameterf(t, p, v); }
void w2c_env_glTexParameterfv(S, u32 t, u32 p, u32 v) { glTexParameterfv(t, p, P(v)); }
void w2c_env_glTexParameteri(S, u32 t, u32 p, u32 v) { glTexParameteri(t, p, (GLint)v); }
void w2c_env_glTexStorage2D(S, u32 t, u32 l, u32 f, u32 w, u32 h) { glTexStorage2D(t, (GLsizei)l, f, (GLsizei)w, (GLsizei)h); }
void w2c_env_glTexStorage3D(S, u32 t, u32 l, u32 f, u32 w, u32 h, u32 d) {
  glTexStorage3D(t, (GLsizei)l, f, (GLsizei)w, (GLsizei)h, (GLsizei)d);
}
void w2c_env_glTexSubImage2D(S, u32 t, u32 l, u32 x, u32 y, u32 w, u32 h, u32 f, u32 ty, u32 px) {
  glTexSubImage2D(t, (GLint)l, (GLint)x, (GLint)y, (GLsizei)w, (GLsizei)h, f, ty, UNPACK(px));
}
void w2c_env_glTexSubImage3D(S, u32 t, u32 l, u32 x, u32 y, u32 z, u32 w, u32 h, u32 d, u32 f, u32 ty, u32 px) {
  glTexSubImage3D(t, (GLint)l, (GLint)x, (GLint)y, (GLint)z, (GLsizei)w, (GLsizei)h, (GLsizei)d, f, ty, UNPACK(px));
}
void w2c_env_glUniform1i(S, u32 loc, u32 v) { glUniform1i((GLint)loc, (GLint)v); }
void w2c_env_glUniformBlockBinding(S, u32 p, u32 i, u32 b) { glUniformBlockBinding(p, i, b); }
void w2c_env_glUseProgram(S, u32 p) { glUseProgram(p); }
void w2c_env_glVertexAttribPointer(S, u32 i, u32 size, u32 t, u32 norm, u32 stride, u32 ptr) {
  // without a bound array buffer the pointer is client memory (library_webgl.js's client-side arrays)
  glVertexAttribPointer(i, (GLint)size, t, norm != 0, (GLsizei)stride, t_array_buf ? (void*)(uintptr_t)ptr : P(ptr));
}
void w2c_env_glViewport(S, u32 x, u32 y, u32 w, u32 h) { glViewport((GLint)x, (GLint)y, (GLsizei)w, (GLsizei)h); }
