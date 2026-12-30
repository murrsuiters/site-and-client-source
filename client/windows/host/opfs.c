// The engine's persistent storage (the browser's Origin Private File System, folder "rbx-storage"): here a
// folder in the player's data directory. The browser versions are async; plain file I/O is quick enough to
// do in place.
#include "host.h"
#include <errno.h>
#include <sys/stat.h>
#ifdef _WIN32
#include <direct.h>
#include <io.h>
#define mkdir(p, m) _mkdir(p)
#else
#include <dirent.h>
#include <unistd.h>
#endif

#define T (self->t)

static char g_dir[1024];

void opfs_init(const char* data_dir) {
  snprintf(g_dir, sizeof g_dir, "%s/rbx-storage", data_dir);
  mkdir(data_dir, 0755);
  mkdir(g_dir, 0755);
}

// file names are the engine's keys; escape what a file system can't hold
static void path_of(const char* name, char* out, size_t cap) {
  size_t o = (size_t)snprintf(out, cap, "%s/", g_dir);
  for (const char* p = name; *p && o + 4 < cap; p++) {
    unsigned char c = (unsigned char)*p;
    if (c == '/' || c == '\\' || c == ':' || c == '%' || c == '*' || c == '?' || c == '"' || c == '<' || c == '>' ||
        c == '|' || c < 32) {
      o += (size_t)snprintf(out + o, cap - o, "%%%02X", c);
    } else {
      out[o++] = (char)c;
    }
  }
  out[o] = 0;
}

static void name_of(const char* file, char* out, size_t cap) {
  size_t o = 0;
  for (const char* p = file; *p && o + 1 < cap; p++) {
    if (*p == '%' && p[1] && p[2]) {
      char hex[3] = {p[1], p[2], 0};
      out[o++] = (char)strtol(hex, NULL, 16);
      p += 2;
    } else {
      out[o++] = *p;
    }
  }
  out[o] = 0;
}

static long file_size(const char* path) {
  struct stat st;
  if (stat(path, &st) != 0) return -1;
  return (long)st.st_size;
}

static long read_range(const char* path, uint32_t dst, long off, long len) {
  FILE* f = fopen(path, "rb");
  if (!f) return -1;
  if (off) fseek(f, off, SEEK_SET);
  size_t n = len > 0 ? fread(MEM + dst, 1, (size_t)len, f) : 0;
  fclose(f);
  return (long)n;
}

void w2c_env_rbx_opfs_install_helpers(struct w2c_env* self, u32 max, u32 pct) { (void)self; (void)max; (void)pct; }
void w2c_env_0x5F_asyncjs_0x5Frbx_opfs_open(struct w2c_env* self, u32 name, u32 writable) { (void)self; (void)name; (void)writable; }
void w2c_env_rbx_opfs_close(struct w2c_env* self, u32 name) { (void)self; (void)name; }
void w2c_env_rbx_opfs_free(struct w2c_env* self, u32 p) { wasm_free(T, p); }

u32 w2c_env_0x5F_asyncjs_0x5Frbx_opfs_contains(struct w2c_env* self, u32 name) {
  (void)self;
  char p[2048];
  path_of(cstr(name), p, sizeof p);
  return file_size(p) > 0;
}

u32 w2c_env_0x5F_asyncjs_0x5Frbx_opfs_file_size(struct w2c_env* self, u32 name) {
  (void)self;
  char p[2048];
  path_of(cstr(name), p, sizeof p);
  long n = file_size(p);
  return n < 0 ? 0 : (u32)n;
}

static uint32_t read_new(HostThread* t, const char* path, long off, long len, uint32_t out_len) {
  wr32(out_len, 0);
  long size = file_size(path);
  if (size <= 0 || off >= size) return 0;
  long end = len >= 0 && off + len < size ? off + len : size;
  long n = end - off;
  if (n <= 0) return 0;
  uint32_t p = wasm_malloc(t, (uint32_t)n);
  if (!p) return 0;
  if (read_range(path, p, off, n) != n) {
    wasm_free(t, p);
    return 0;
  }
  wr32(out_len, (uint32_t)n);
  return p;
}

u32 w2c_env_0x5F_asyncjs_0x5Frbx_opfs_get(struct w2c_env* self, u32 name, u32 out_len) {
  char p[2048];
  path_of(cstr(name), p, sizeof p);
  return read_new(T, p, 0, -1, out_len);
}

u32 w2c_env_0x5F_asyncjs_0x5Frbx_opfs_get_offset(struct w2c_env* self, u32 name, u32 out_len, u32 off, u32 len) {
  char p[2048];
  path_of(cstr(name), p, sizeof p);
  return read_new(T, p, off, len, out_len);
}

u32 w2c_env_0x5F_asyncjs_0x5Frbx_opfs_get_buffer(struct w2c_env* self, u32 name, u32 dst, u32 cap) {
  (void)self;
  if ((int32_t)cap <= 0) return 0;
  char p[2048];
  path_of(cstr(name), p, sizeof p);
  long size = file_size(p);
  if (size < 0) return (u32)-1;
  long n = size < (long)cap ? size : (long)cap;
  return (u32)read_range(p, dst, 0, n);
}

u32 w2c_env_0x5F_asyncjs_0x5Frbx_opfs_get_buffer_offset(struct w2c_env* self, u32 name, u32 dst, u32 cap, u32 off, u32 len) {
  (void)self;
  long want = (long)(len < cap ? len : cap);
  if (want <= 0) return 0;
  char p[2048];
  path_of(cstr(name), p, sizeof p);
  long size = file_size(p);
  if (size < 0) return (u32)-1;
  if ((long)off >= size) return 0;
  long end = (long)off + want < size ? (long)off + want : size;
  return (u32)read_range(p, dst, off, end - (long)off);
}

u32 w2c_env_rbx_opfs_read_sync_if_cached(struct w2c_env* self, u32 name, u32 dst, u32 off, u32 len) {
  (void)self;
  char p[2048];
  path_of(cstr(name), p, sizeof p);
  long size = file_size(p);
  if (size < 0) return (u32)-1;
  if ((long)off >= size) return 0;
  long end = (long)off + (long)len < size ? (long)off + (long)len : size;
  return (u32)read_range(p, dst, off, end - (long)off);
}

u32 w2c_env_0x5F_asyncjs_0x5Frbx_opfs_set(struct w2c_env* self, u32 name, u32 data, u32 len) {
  (void)self;
  if ((int32_t)len <= 0 || !data) return 0;
  char p[2048], tmp[2100];
  path_of(cstr(name), p, sizeof p);
  snprintf(tmp, sizeof tmp, "%s.tmp", p);
  FILE* f = fopen(tmp, "wb");
  if (!f) return 0;
  bool ok = fwrite(MEM + data, 1, len, f) == len;
  ok = fclose(f) == 0 && ok;
  if (!ok) {
    remove(tmp);
    return 0;
  }
#ifdef _WIN32
  remove(p);
#endif
  return rename(tmp, p) == 0;
}

u32 w2c_env_0x5F_asyncjs_0x5Frbx_opfs_remove(struct w2c_env* self, u32 name) {
  (void)self;
  char p[2048];
  path_of(cstr(name), p, sizeof p);
  return remove(p) == 0;
}

u32 w2c_env_0x5F_asyncjs_0x5Frbx_opfs_remove_batch(struct w2c_env* self, u32 names) {
  (void)self;
  const char* s = cstr(names);
  u32 n = 0;
  while (*s) {
    size_t l = strcspn(s, "\n");
    if (l) {
      char name[1024], p[2048];
      snprintf(name, sizeof name, "%.*s", (int)l, s);
      path_of(name, p, sizeof p);
      if (remove(p) == 0) n++;
    }
    s += l;
    if (*s) s++;
  }
  return n;
}

typedef void (*EachFile)(const char* name, long size, void* ud);
static void each_file(EachFile fn, void* ud) {
#ifdef _WIN32
  char pat[1100];
  snprintf(pat, sizeof pat, "%s/*", g_dir);
  struct _finddata_t fd;
  intptr_t h = _findfirst(pat, &fd);
  if (h == -1) return;
  do {
    if (fd.attrib & _A_SUBDIR) continue;
    char name[1024];
    name_of(fd.name, name, sizeof name);
    fn(name, (long)fd.size, ud);
  } while (_findnext(h, &fd) == 0);
  _findclose(h);
#else
  DIR* d = opendir(g_dir);
  if (!d) return;
  struct dirent* e;
  while ((e = readdir(d))) {
    if (e->d_name[0] == '.') continue;
    size_t l = strlen(e->d_name);
    if (l > 4 && !strcmp(e->d_name + l - 4, ".tmp")) continue;
    char full[2048], name[1024];
    snprintf(full, sizeof full, "%s/%s", g_dir, e->d_name);
    long size = file_size(full);
    if (size < 0) continue;
    name_of(e->d_name, name, sizeof name);
    fn(name, size, ud);
  }
  closedir(d);
#endif
}

typedef struct { char* s; size_t len, cap; double total; uint32_t count; bool sized; } List;
static void list_add(const char* name, long size, void* ud) {
  List* l = ud;
  if (size <= 0) return;
  char line[1200];
  int n = l->sized ? snprintf(line, sizeof line, "%s%ld\t%s", l->count ? "\n" : "", size, name)
                   : snprintf(line, sizeof line, "%s%s", l->count ? "\n" : "", name);
  if (l->len + (size_t)n + 1 > l->cap) {
    l->cap = (l->len + (size_t)n + 1) * 2;
    l->s = realloc(l->s, l->cap);
  }
  memcpy(l->s + l->len, line, (size_t)n + 1);
  l->len += (size_t)n;
  l->total += (double)size;
  l->count++;
}

static uint32_t list(HostThread* t, u32 total, u32 count, bool sized) {
  wrf64(total, 0);
  wr32(count, 0);
  List l = {0};
  l.sized = sized;
  each_file(list_add, &l);
  if (!l.count) {
    free(l.s);
    return 0;
  }
  uint32_t p = new_str(t, l.s);
  free(l.s);
  if (!p) return 0;
  wrf64(total, l.total);
  wr32(count, l.count);
  return p;
}
u32 w2c_env_0x5F_asyncjs_0x5Frbx_opfs_list(struct w2c_env* self, u32 total, u32 count) { return list(T, total, count, false); }
u32 w2c_env_0x5F_asyncjs_0x5Frbx_opfs_list_sized(struct w2c_env* self, u32 total, u32 count) { return list(T, total, count, true); }

static void remove_one(const char* name, long size, void* ud) {
  (void)size;
  (void)ud;
  char p[2048];
  path_of(name, p, sizeof p);
  remove(p);
}
u32 w2c_env_0x5F_asyncjs_0x5Frbx_opfs_clear(struct w2c_env* self) {
  (void)self;
  each_file(remove_one, NULL);
  return 1;
}
