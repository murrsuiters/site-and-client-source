// setjmp for wasm: the compiler turns setjmp / longjmp into WebAssembly
// exceptions (-wasm-enable-sjlj); wasi-libc has no header for it.
#pragma once
#ifdef __cplusplus
extern "C" {
#endif
typedef unsigned long jmp_buf[8];
int setjmp(jmp_buf) __attribute__((returns_twice));
__attribute__((noreturn)) void longjmp(jmp_buf, int);
#define setjmp setjmp
#ifdef __cplusplus
}
#endif
