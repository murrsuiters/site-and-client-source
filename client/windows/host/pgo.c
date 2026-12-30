// Profile-guided build: the player whose engine was compiled with -fprofile-generate (build-host.sh PGO_GEN=1)
// counts how often each branch and function of the engine runs, and writes the counts to
// <data dir>/pgo/reggie-<pid>.profraw every 30 seconds and when the game ends. llvm-profdata merges those files and
// build-c.sh compiles the engine with -fprofile-use, which lays out the busy code for speed.
#include "host.h"
#ifdef REGGIE_PGO_GEN
#include <pthread.h>
#include <stdio.h>
#include <unistd.h>
#ifdef _WIN32
#include <direct.h>
#else
#include <sys/stat.h>
#endif

int __llvm_profile_write_file(void);
void __llvm_profile_set_filename(const char* name);

static void* pgo_loop(void* arg) {
  (void)arg;
  for (;;) {
    sleep(30);
    host_pgo_save();
  }
  return NULL;
}

void host_pgo_save(void) {
  static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
  pthread_mutex_lock(&lock);
  if (__llvm_profile_write_file() == 0) host_log("[pgo] profile saved");
  pthread_mutex_unlock(&lock);
}

void host_pgo_start(const char* data_dir) {
  static char path[1100];
  snprintf(path, sizeof path, "%s/pgo", data_dir);
#ifdef _WIN32
  _mkdir(path);
#else
  mkdir(path, 0755);
#endif
  snprintf(path, sizeof path, "%s/pgo/reggie-%%p.profraw", data_dir);
  __llvm_profile_set_filename(path);
  host_log("[pgo] profiling build: counts go to %s/pgo", data_dir);
  pthread_t th;
  pthread_create(&th, NULL, pgo_loop, NULL);
  pthread_detach(th);
}
#else
void host_pgo_start(const char* data_dir) { (void)data_dir; }
void host_pgo_save(void) {}
#endif
