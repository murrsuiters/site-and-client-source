// Windows: memcpy, memmove and memset for the engine, in place of msvcrt.dll's (the engine's memory.copy and
// memory.fill and wasm2c's copies call these; msvcrt's took 8-10% of the main thread in GOATED). Defined here, the
// linker takes them before the msvcrt import library. Large copies use rep movsb / rep stosb (fast on CPUs with
// ERMS/FSRM, which is every x86-64-v2 CPU from Ivy Bridge and Zen on); small ones use overlapping 16-byte moves.
// No plain loops: the compiler could turn one back into a call to memcpy (itself).
#ifdef _WIN32
#include <emmintrin.h>
#include <stddef.h>
#include <stdint.h>

typedef uint64_t __attribute__((may_alias, aligned(1))) u64u;
typedef uint32_t __attribute__((may_alias, aligned(1))) u32u;
typedef uint16_t __attribute__((may_alias, aligned(1))) u16u;

static inline __m128i ld(const unsigned char* p) { return _mm_loadu_si128((const __m128i*)p); }
static inline void st(unsigned char* p, __m128i v) { _mm_storeu_si128((__m128i*)p, v); }

// Copies of up to 64 bytes: everything is loaded before anything is stored, so overlap is fine either way.
static inline void small_move(unsigned char* d, const unsigned char* s, size_t n) {
  if (n >= 32) {
    __m128i a = ld(s), b = ld(s + 16), c = ld(s + n - 32), e = ld(s + n - 16);
    st(d, a), st(d + 16, b), st(d + n - 32, c), st(d + n - 16, e);
  } else if (n >= 16) {
    __m128i a = ld(s), b = ld(s + n - 16);
    st(d, a), st(d + n - 16, b);
  } else if (n >= 8) {
    uint64_t a = *(const u64u*)s, b = *(const u64u*)(s + n - 8);
    *(u64u*)d = a, *(u64u*)(d + n - 8) = b;
  } else if (n >= 4) {
    uint32_t a = *(const u32u*)s, b = *(const u32u*)(s + n - 4);
    *(u32u*)d = a, *(u32u*)(d + n - 4) = b;
  } else if (n >= 2) {
    uint16_t a = *(const u16u*)s, b = *(const u16u*)(s + n - 2);
    *(u16u*)d = a, *(u16u*)(d + n - 2) = b;
  } else if (n == 1) {
    *d = *s;
  }
}

void* memmove(void* dst, const void* src, size_t n) {
  unsigned char* d = dst;
  const unsigned char* s = src;
  if (n <= 64) {
    small_move(d, s, n);
    return dst;
  }
  if ((uintptr_t)d - (uintptr_t)s >= n) {
    // forward is safe (d below s, or no overlap)
    __asm__ volatile("rep movsb" : "+D"(d), "+S"(s), "+c"(n) : : "memory");
    return dst;
  }
  // d inside [s, s + n): copy from the end down, 16 bytes at a time; the first 16 bytes are read up front and
  // written last, which also covers a length that isn't a multiple of 16.
  __m128i head = ld(s);
  size_t i = n;
  while (i > 16) {
    i -= 16;
    st(d + i, ld(s + i));
    __asm__ volatile("" ::: "memory");  // keep this a loop of moves, not a call to memmove
  }
  st(d, head);
  return dst;
}

void* memcpy(void* restrict dst, const void* restrict src, size_t n) {
  if (n <= 64) {
    small_move(dst, src, n);
    return dst;
  }
  void* d = dst;
  __asm__ volatile("rep movsb" : "+D"(d), "+S"(src), "+c"(n) : : "memory");
  return dst;
}

void* memset(void* dst, int c, size_t n) {
  unsigned char* d = dst;
  if (n <= 32) {
    if (n >= 16) {
      __m128i v = _mm_set1_epi8((char)c);
      st(d, v), st(d + n - 16, v);
    } else if (n >= 8) {
      uint64_t v = 0x0101010101010101ull * (unsigned char)c;
      *(u64u*)d = v, *(u64u*)(d + n - 8) = v;
    } else if (n >= 4) {
      uint32_t v = 0x01010101u * (unsigned char)c;
      *(u32u*)d = v, *(u32u*)(d + n - 4) = v;
    } else {
      for (size_t i = 0; i < n; i++) {
        d[i] = (unsigned char)c;
        __asm__ volatile("" ::: "memory");
      }
    }
    return dst;
  }
  __asm__ volatile("rep stosb" : "+D"(d), "+c"(n) : "a"(c) : "memory");
  return dst;
}
#endif
