/*
 * Shared shortcut matcher for the JAR Auris voice helper.
 *
 * The helper sees keyboard events so it can detect when a dictation shortcut is
 * held and released. It never writes other keys to stdout: the app only learns
 * "shortcut X went down / up" or "some other key interrupted the shortcut".
 * Key names are reported only in capture mode, while the user records a new
 * shortcut in Settings.
 *
 * Each platform file provides: key_is_down(code), core_lock(), core_unlock().
 */
#ifndef JAR_CHORD_H
#define JAR_CHORD_H

#include <stdio.h>
#include <string.h>

#define MAX_PRESSED 16
#define MAX_BINDS 12
#define MAX_KEYS 4
#define NAME_LEN 16

typedef struct { int code; char name[NAME_LEN]; char gen[NAME_LEN]; int is_mod; int swallow; } Pressed;
typedef struct { char id[24]; char keys[MAX_KEYS][NAME_LEN]; int n; int enabled; int active; } Bind;

static Pressed g_pressed[MAX_PRESSED];
static int g_npressed = 0;
static Bind g_binds[MAX_BINDS];
static int g_nbinds = 0;
static int g_capture = 0;
static int g_fired = 0; /* the latest key press completed a shortcut */
static char g_peak[MAX_KEYS][NAME_LEN];
static int g_npeak = 0;

static int key_is_down(int code);
static void core_lock(void);
static void core_unlock(void);

static void copy_name(char *dst, const char *src, size_t cap) {
  size_t i = 0;
  for (; src[i] && i + 1 < cap; i++) dst[i] = src[i];
  dst[i] = 0;
}

static void emit_id(const char *ev, const char *id) {
  printf("{\"ev\":\"%s\",\"id\":\"%s\"}\n", ev, id);
  fflush(stdout);
}

/* Prints a UTF-8 string as JSON string content. */
static void put_json(const char *s) {
  for (; *s; s++) {
    unsigned char c = (unsigned char)*s;
    if (c == '"' || c == '\\') { putchar('\\'); putchar(c); }
    else if (c < 0x20) putchar(' ');
    else putchar(c);
  }
}

static void emit_app(const char *id, const char *name) {
  fputs("{\"ev\":\"app\",\"id\":\"", stdout);
  put_json(id);
  fputs("\",\"name\":\"", stdout);
  put_json(name);
  fputs("\"}\n", stdout);
  fflush(stdout);
}

static void emit_capture(int done) {
  printf("{\"ev\":\"capture\",\"done\":%s,\"keys\":\"", done ? "true" : "false");
  for (int i = 0; i < g_npeak; i++) printf("%s%s", i ? "+" : "", g_peak[i]);
  printf("\"}\n");
  fflush(stdout);
}

static int key_matches(const Pressed *p, const char *want) {
  return strcmp(p->name, want) == 0 || strcmp(p->gen, want) == 0;
}

static int bind_matches(const Bind *b) {
  if (b->n != g_npressed) return 0;
  int used[MAX_PRESSED] = {0};
  for (int k = 0; k < b->n; k++) {
    int found = 0;
    for (int i = 0; i < g_npressed && !found; i++) {
      if (!used[i] && key_matches(&g_pressed[i], b->keys[k])) { used[i] = 1; found = 1; }
    }
    if (!found) return 0;
  }
  return 1;
}

static int bind_has(const Bind *b, const Pressed *p) {
  for (int k = 0; k < b->n; k++) if (key_matches(p, b->keys[k])) return 1;
  return 0;
}

static int core_release_at(int i) {
  Pressed p = g_pressed[i];
  for (int j = i; j + 1 < g_npressed; j++) g_pressed[j] = g_pressed[j + 1];
  g_npressed--;
  for (int b = 0; b < g_nbinds; b++) {
    if (g_binds[b].active && bind_has(&g_binds[b], &p)) {
      g_binds[b].active = 0;
      emit_id("up", g_binds[b].id);
    }
  }
  if (g_capture && g_npressed == 0 && g_npeak > 0) {
    emit_capture(1);
    g_capture = 0;
    g_npeak = 0;
  }
  return p.swallow;
}

static inline void core_release_all(void) {
  while (g_npressed > 0) core_release_at(g_npressed - 1);
}

/* Feeds one key transition. Returns 1 when the event should not reach other apps. */
static int core_key(int code, const char *name, const char *gen, int is_mod, int down) {
  int at = -1;
  g_fired = 0;
  for (int i = 0; i < g_npressed; i++) if (g_pressed[i].code == code) at = i;

  if (!down) return at < 0 ? 0 : core_release_at(at);
  if (at >= 0) return g_pressed[at].swallow; /* auto-repeat */

  /* Drop keys whose release was missed (secure input, lock screen, remote desktop). */
  for (int i = g_npressed - 1; i >= 0; i--) if (!key_is_down(g_pressed[i].code)) core_release_at(i);
  if (g_npressed >= MAX_PRESSED) return 0;

  Pressed *p = &g_pressed[g_npressed++];
  p->code = code;
  p->is_mod = is_mod;
  p->swallow = 0;
  copy_name(p->name, name, NAME_LEN);
  copy_name(p->gen, gen, NAME_LEN);

  if (g_capture) {
    if (g_npressed > g_npeak && g_npressed <= MAX_KEYS) {
      g_npeak = g_npressed;
      for (int i = 0; i < g_npressed; i++) copy_name(g_peak[i], g_pressed[i].name, NAME_LEN);
      emit_capture(0);
    }
    p->swallow = !is_mod;
    return p->swallow;
  }

  int matched = 0, active = 0;
  for (int b = 0; b < g_nbinds; b++) {
    if (g_binds[b].active) active = 1;
    if (g_binds[b].enabled && !g_binds[b].active && bind_matches(&g_binds[b])) {
      g_binds[b].active = 1;
      matched = g_fired = 1;
      if (!is_mod) p->swallow = 1;
      emit_id("down", g_binds[b].id);
    }
  }
  if (active && !matched) {
    printf("{\"ev\":\"other\"}\n");
    fflush(stdout);
  }
  return p->swallow;
}

/* Handles the platform-independent commands. Returns 1 when consumed. */
static int core_command(char *line) {
  char id[24] = "", keys[96] = "";
  int on = 0;
  core_lock();
  int handled = 1;
  if (strcmp(line, "clear") == 0) {
    g_nbinds = 0;
  } else if (sscanf(line, "bind %23s %95s", id, keys) == 2) {
    if (g_nbinds < MAX_BINDS) {
      Bind *b = &g_binds[g_nbinds];
      memset(b, 0, sizeof *b);
      copy_name(b->id, id, sizeof b->id);
      b->enabled = 1;
      char *s = keys;
      while (*s && b->n < MAX_KEYS) {
        char *e = strchr(s, '+');
        if (e) *e = 0;
        copy_name(b->keys[b->n++], s, NAME_LEN);
        if (!e) break;
        s = e + 1;
      }
      if (b->n) g_nbinds++;
    }
  } else if (sscanf(line, "enable %23s %d", id, &on) == 2) {
    for (int i = 0; i < g_nbinds; i++) if (strcmp(g_binds[i].id, id) == 0) g_binds[i].enabled = on;
  } else if (sscanf(line, "capture %d", &on) == 1) {
    g_capture = on;
    g_npeak = 0;
  } else if (sscanf(line, "sim %d %15s", &on, id) == 2) {
    /* Test hook: feeds the matcher directly, without touching the real keyboard. */
    int mod = !strcmp(id, "Fn") || !strcmp(id, "Ctrl") || !strcmp(id, "Meta") || !strcmp(id, "Alt") || !strcmp(id, "Shift");
    int code = 100000;
    for (char *c = id; *c; c++) code += (unsigned char)*c * 31;
    int sw = core_key(code, id, id, mod, on);
    printf("{\"ev\":\"sim\",\"swallow\":%d}\n", sw);
    fflush(stdout);
  } else {
    handled = 0;
  }
  core_unlock();
  return handled;
}

static void chomp(char *line) {
  size_t n = strlen(line);
  while (n && (line[n - 1] == '\n' || line[n - 1] == '\r')) line[--n] = 0;
}

#endif
