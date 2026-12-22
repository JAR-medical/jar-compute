/*
 * J.A.R. Compute — Linux Native Unprivileged Sandbox Launcher
 *
 * Uses Linux Landlock LSM (kernel >= 5.13, works unprivileged even on Ubuntu 24.04
 * where AppArmor restricts unprivileged user namespaces) + seccomp-bpf network
 * blocker + rlimit caps + nice(19).
 *
 * Usage:
 *   jar-sandbox-linux <job_dir> <job_out_dir> <worker_script> <node_bin> [args...]
 *
 * Build:
 *   gcc -O2 -Wall -Wextra -o sandbox/bin/jar-sandbox-linux-x64 sandbox/linux/jar-sandbox-linux.c
 */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <linux/filter.h>
#include <linux/landlock.h>
#include <linux/seccomp.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>

#ifndef __NR_landlock_create_ruleset
#define __NR_landlock_create_ruleset 444
#endif
#ifndef __NR_landlock_add_rule
#define __NR_landlock_add_rule 445
#endif
#ifndef __NR_landlock_restrict_self
#define __NR_landlock_restrict_self 446
#endif
#ifndef LANDLOCK_ACCESS_FS_TRUNCATE
#define LANDLOCK_ACCESS_FS_TRUNCATE (1ULL << 14)
#endif

static inline int ll_create_ruleset(const struct landlock_ruleset_attr *attr,
                                    size_t size, uint32_t flags) {
  return (int)syscall(__NR_landlock_create_ruleset, attr, size, flags);
}

static inline int ll_add_rule(int ruleset_fd, enum landlock_rule_type type,
                              const void *rule_attr, uint32_t flags) {
  return (int)syscall(__NR_landlock_add_rule, ruleset_fd, type, rule_attr, flags);
}

static inline int ll_restrict_self(int ruleset_fd, uint32_t flags) {
  return (int)syscall(__NR_landlock_restrict_self, ruleset_fd, flags);
}

static int add_path_rule(int ruleset_fd, const char *path, uint64_t dir_access, uint64_t file_access) {
  int fd = open(path, O_PATH | O_CLOEXEC);
  if (fd < 0) {
    if (errno == ENOENT) return 0; // Optional system path missing on this distro
    perror(path);
    return -1;
  }
  struct stat st;
  if (fstat(fd, &st) < 0) {
    perror(path);
    close(fd);
    return -1;
  }
  struct landlock_path_beneath_attr attr = {
      .allowed_access = S_ISDIR(st.st_mode) ? dir_access : file_access,
      .parent_fd = fd,
  };
  int ret = ll_add_rule(ruleset_fd, LANDLOCK_RULE_PATH_BENEATH, &attr, 0);
  if (ret < 0) {
    fprintf(stderr, "landlock_add_rule(%s) failed: %s\n", path, strerror(errno));
  }
  close(fd);
  return ret;
}

static int apply_landlock(const char *job_dir, const char *job_out_dir,
                          const char *worker_script, const char *node_dir) {
  int abi = ll_create_ruleset(NULL, 0, LANDLOCK_CREATE_RULESET_VERSION);
  if (abi < 0) {
    fprintf(stderr, "Landlock unavailable (kernel < 5.13 or disabled): %s\n", strerror(errno));
    return -1;
  }

  uint64_t file_ro = LANDLOCK_ACCESS_FS_EXECUTE | LANDLOCK_ACCESS_FS_READ_FILE;
  uint64_t dir_ro = file_ro | LANDLOCK_ACCESS_FS_READ_DIR;
  uint64_t file_rw = file_ro | LANDLOCK_ACCESS_FS_WRITE_FILE;
  uint64_t dir_rw = dir_ro | LANDLOCK_ACCESS_FS_WRITE_FILE |
                    LANDLOCK_ACCESS_FS_REMOVE_FILE | LANDLOCK_ACCESS_FS_MAKE_REG |
                    LANDLOCK_ACCESS_FS_MAKE_DIR;

  uint64_t handled = dir_rw | LANDLOCK_ACCESS_FS_REMOVE_DIR |
                     LANDLOCK_ACCESS_FS_MAKE_CHAR | LANDLOCK_ACCESS_FS_MAKE_SOCK |
                     LANDLOCK_ACCESS_FS_MAKE_FIFO | LANDLOCK_ACCESS_FS_MAKE_BLOCK |
                     LANDLOCK_ACCESS_FS_MAKE_SYM;
  if (abi >= 3) {
    handled |= LANDLOCK_ACCESS_FS_TRUNCATE;
    dir_rw |= LANDLOCK_ACCESS_FS_TRUNCATE;
    file_rw |= LANDLOCK_ACCESS_FS_TRUNCATE;
  }

  struct landlock_ruleset_attr attr = { .handled_access_fs = handled };
  int ruleset_fd = ll_create_ruleset(&attr, sizeof(attr), 0);
  if (ruleset_fd < 0) {
    perror("landlock_create_ruleset");
    return -1;
  }

  // Minimal read-only OS runtime paths + single worker script + read-only job_dir
  const char *ro_paths[] = {
      "/usr", "/lib", "/lib64", "/etc/ld.so.cache", "/etc/ld.so.conf",
      "/etc/ld.so.conf.d", "/etc/ssl/openssl.cnf", "/proc/self",
      "/sys/devices/system/cpu", "/dev/null", "/dev/urandom", "/dev/random",
      node_dir, worker_script, job_dir, NULL
  };
  for (int i = 0; ro_paths[i] != NULL; i++) {
    if (add_path_rule(ruleset_fd, ro_paths[i], dir_ro, file_ro) < 0) {
      close(ruleset_fd);
      return -1;
    }
  }

  // Write access ONLY to the single job output directory and /dev/null
  if (add_path_rule(ruleset_fd, job_out_dir, dir_rw, file_rw) < 0) {
    close(ruleset_fd);
    return -1;
  }
  add_path_rule(ruleset_fd, "/dev/null", dir_rw, file_rw);

  if (ll_restrict_self(ruleset_fd, 0) < 0) {
    perror("landlock_restrict_self");
    close(ruleset_fd);
    return -1;
  }
  close(ruleset_fd);
  return 0;
}

static int block_network_seccomp(void) {
  // Deny socket/connect/bind/listen with EPERM so worker has zero network access
  struct sock_filter filter[] = {
      BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr)),
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, __NR_socket, 0, 1),
      BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | (EPERM & SECCOMP_RET_DATA)),
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, __NR_connect, 0, 1),
      BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | (EPERM & SECCOMP_RET_DATA)),
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, __NR_bind, 0, 1),
      BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | (EPERM & SECCOMP_RET_DATA)),
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, __NR_listen, 0, 1),
      BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | (EPERM & SECCOMP_RET_DATA)),
      BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
  };
  struct sock_fprog prog = {
      .len = (unsigned short)(sizeof(filter) / sizeof(filter[0])),
      .filter = filter,
  };
  return prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &prog);
}

int main(int argc, char **argv) {
  if (argc < 5) {
    fprintf(stderr, "Usage: %s <job_dir> <job_out_dir> <worker_script> <node_bin> [args...]\n", argv[0]);
    return 64;
  }
  const char *job_dir = argv[1];
  const char *job_out_dir = argv[2];
  const char *worker_script = argv[3];
  const char *node_bin = argv[4];

  // Extract parent directory of node_bin for Landlock RO rule
  char node_dir[4096];
  strncpy(node_dir, node_bin, sizeof(node_dir) - 1);
  node_dir[sizeof(node_dir) - 1] = '\0';
  char *slash = strrchr(node_dir, '/');
  if (slash && slash != node_dir) *slash = '\0';

  // Low CPU priority so volunteer PC stays responsive
  setpriority(PRIO_PROCESS, 0, 19);

  // Cap output file writes to 64 MiB and open file descriptors to 256
  // (V8 WebAssembly reserves a large virtual guard region, so heap is capped via NODE_OPTIONS)
  struct rlimit fsize = { 64ULL * 1024ULL * 1024ULL, 64ULL * 1024ULL * 1024ULL };
  setrlimit(RLIMIT_FSIZE, &fsize);
  struct rlimit nofile = { 256, 256 };
  setrlimit(RLIMIT_NOFILE, &nofile);

  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) < 0) {
    perror("PR_SET_NO_NEW_PRIVS");
    return 70;
  }

  if (apply_landlock(job_dir, job_out_dir, worker_script, node_dir) < 0) {
    return 71;
  }

  if (block_network_seccomp() < 0) {
    perror("PR_SET_SECCOMP");
    return 72;
  }

  execv(node_bin, &argv[4]);
  perror("execv");
  return 73;
}
