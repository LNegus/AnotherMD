// A write limiter for the save tests (src/save_fixtures.rs: S12 and S13),
// loaded into a test's own process with LD_PRELOAD. Linux only: it names a
// file descriptor's file through /proc/self/fd.
//
// Writes to the file ANOTHERMD_LIMIT_PATH names stop at byte offset
// ANOTHERMD_LIMIT_AT: the bytes before it are written, and then, as
// ANOTHERMD_LIMIT_THEN says,
// - `enospc`: that write returns short, and the next one fails with ENOSPC,
//   as on a full disk;
// - `kill`: the process kills itself with SIGKILL, as if the app crashed or
//   was killed part-way through the write. Nothing in it runs after that.
// Writes before the offset, such as a failed save putting the file's old
// text back, and writes to other files, such as the recovery copy, go
// through unchanged.
//
// Two pauses, each of which makes a file the test names, then waits until
// the test removes it: the test does what it needs to while the save is
// paused there, then lets it go on.
// - ANOTHERMD_LIMIT_PAUSE: at the first write to the file, before any of
//   its bytes are written.
// - ANOTHERMD_LIMIT_LOCK_PAUSE: at the first file lock (flock) taken on a
//   file in the folder ANOTHERMD_LIMIT_LOCK_DIR, before it is taken.

#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/types.h>
#include <unistd.h>

typedef ssize_t (*write_fn)(int, const void *, size_t);
typedef int (*flock_fn)(int, int);

// The path of the file `fd` is open on, into `target`; 0 if it has none.
static int named(int fd, char *target, size_t size) {
  char link[64];
  snprintf(link, sizeof link, "/proc/self/fd/%d", fd);
  ssize_t len = readlink(link, target, size - 1);
  if (len < 0) return 0;
  target[len] = '\0';
  return 1;
}

// Make the file `pause`, then wait until it is removed.
static void pause_until_removed(const char *pause) {
  int made = open(pause, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
  if (made >= 0) close(made);
  while (access(pause, F_OK) == 0) usleep(1000);
}

int flock(int fd, int operation) {
  static flock_fn real_flock;
  if (!real_flock) real_flock = (flock_fn)dlsym(RTLD_NEXT, "flock");
  static int paused;
  const char *pause = getenv("ANOTHERMD_LIMIT_LOCK_PAUSE");
  const char *dir = getenv("ANOTHERMD_LIMIT_LOCK_DIR");
  char target[PATH_MAX];
  if (pause && dir && !paused && named(fd, target, sizeof target)) {
    size_t len = strlen(dir);
    if (strncmp(target, dir, len) == 0 && target[len] == '/') {
      paused = 1;
      pause_until_removed(pause);
    }
  }
  return real_flock(fd, operation);
}

ssize_t write(int fd, const void *buf, size_t count) {
  static write_fn real_write;
  if (!real_write) real_write = (write_fn)dlsym(RTLD_NEXT, "write");
  const char *path = getenv("ANOTHERMD_LIMIT_PATH");
  const char *at_text = getenv("ANOTHERMD_LIMIT_AT");
  const char *then = getenv("ANOTHERMD_LIMIT_THEN");
  if (!path || !at_text || !then) return real_write(fd, buf, count);

  char target[PATH_MAX];
  if (!named(fd, target, sizeof target)) return real_write(fd, buf, count);
  if (strcmp(target, path) != 0) return real_write(fd, buf, count);

  static int paused;
  const char *pause = getenv("ANOTHERMD_LIMIT_PAUSE");
  if (pause && !paused) {
    paused = 1;
    pause_until_removed(pause);
  }

  off_t at = (off_t)strtoll(at_text, NULL, 10);
  off_t offset = lseek(fd, 0, SEEK_CUR);
  if (offset < 0 || offset + (off_t)count <= at) return real_write(fd, buf, count);

  int kill_it = strcmp(then, "kill") == 0;
  if (offset < at) {
    ssize_t written = real_write(fd, buf, (size_t)(at - offset));
    if (!kill_it) return written;
  }
  if (kill_it) kill(getpid(), SIGKILL);
  errno = ENOSPC;
  return -1;
}
