/*
 * Wayland half of the Linux voice helper. Wayland lets no program watch the keyboard or type into
 * other programs, so the desktop does both for us once the user has agreed:
 *
 *   GlobalShortcuts portal  press and release of the dictation shortcuts
 *   RemoteDesktop portal    the paste keys
 *   accessibility bus       the app in focus, as far as apps tell
 *
 * It speaks the same line protocol as the X11 half, plus "token", "trust", "configure" and "copy".
 */
#ifndef JAR_PORTAL_H
#define JAR_PORTAL_H

#include <gio/gio.h>
#include <glib-unix.h>
#include <linux/input-event-codes.h>
#include <stdlib.h>
#include "chord.h"
#include "offer.h"

#define PORTAL "org.freedesktop.portal.Desktop"
#define PORTAL_PATH "/org/freedesktop/portal/desktop"
#define SHORTCUTS "org.freedesktop.portal.GlobalShortcuts"
#define REMOTE "org.freedesktop.portal.RemoteDesktop"
#define KEYSYM_V 0x76

typedef void (*Answer)(GVariant *results); /* results is NULL when the user or the desktop said no */
typedef struct { guint sub; Answer done; } Request;

static GDBusConnection *bus;
static const char *app_id = "";
static char *keys_session, *paste_session; /* portal session handles */
static char *restore_token;                /* lets the desktop skip its question next time */
static char *todo;                         /* keys to press as soon as the paste session is open */
static GString *bound;                     /* the shortcuts we asked for last */
static guint bind_timer, close_timer;
static int may_paste = 0, opening = 0;

static void emit_ok(const char *ev, int ok) {
  printf("{\"ev\":\"%s\",\"ok\":%s}\n", ev, ok ? "true" : "false");
  fflush(stdout);
}

/* ---- Portal calls ---- */

static void send_call(const char *path, const char *iface, const char *method, GVariant *args) {
  g_dbus_connection_call(bus, PORTAL, path, iface, method, args, NULL, G_DBUS_CALL_FLAGS_NONE, -1, NULL, NULL, NULL);
}

static void on_answer(GDBusConnection *c, const char *from, const char *path, const char *iface, const char *name,
                      GVariant *args, gpointer data) {
  Request *r = data;
  Answer done = r->done;
  guint32 code;
  GVariant *results;
  (void)from; (void)path; (void)iface; (void)name;
  g_variant_get(args, "(u@a{sv})", &code, &results);
  g_dbus_connection_signal_unsubscribe(c, r->sub); /* frees r */
  done(code == 0 ? results : NULL);
  g_variant_unref(results);
}

static void on_called(GObject *source, GAsyncResult *res, gpointer data) {
  GVariant *reply = g_dbus_connection_call_finish(G_DBUS_CONNECTION(source), res, NULL);
  if (reply) { g_variant_unref(reply); return; } /* the answer follows as a signal and may already have freed data */
  Request *r = data;
  Answer done = r->done;
  g_dbus_connection_signal_unsubscribe(bus, r->sub);
  done(NULL);
}

/* Portal methods answer later, on a Request object whose path follows from our own token. */
static void ask(const char *iface, const char *method, GVariant *lead, GVariantBuilder *options, Answer done) {
  static unsigned count = 0;
  char token[24];
  g_snprintf(token, sizeof token, "jar%u", ++count);
  g_variant_builder_add(options, "{sv}", "handle_token", g_variant_new_string(token));
  if (!strcmp(method, "CreateSession")) g_variant_builder_add(options, "{sv}", "session_handle_token", g_variant_new_string(token));

  GVariantBuilder args;
  g_variant_builder_init(&args, G_VARIANT_TYPE_TUPLE);
  if (lead) {
    g_variant_ref_sink(lead);
    for (gsize i = 0; i < g_variant_n_children(lead); i++) {
      GVariant *child = g_variant_get_child_value(lead, i);
      g_variant_builder_add_value(&args, child);
      g_variant_unref(child);
    }
    g_variant_unref(lead);
  }
  g_variant_builder_add_value(&args, g_variant_builder_end(options));

  char *sender = g_strdelimit(g_strdup(g_dbus_connection_get_unique_name(bus) + 1), ".", '_');
  char *path = g_strdup_printf(PORTAL_PATH "/request/%s/%s", sender, token);
  Request *r = g_new0(Request, 1);
  r->done = done;
  r->sub = g_dbus_connection_signal_subscribe(bus, PORTAL, "org.freedesktop.portal.Request", "Response", path, NULL,
                                              G_DBUS_SIGNAL_FLAGS_NONE, on_answer, r, g_free);
  g_dbus_connection_call(bus, PORTAL, PORTAL_PATH, iface, method, g_variant_builder_end(&args), NULL,
                         G_DBUS_CALL_FLAGS_NONE, -1, NULL, on_called, r);
  g_free(path);
  g_free(sender);
}

static void close_session(char **session) {
  if (*session) send_call(*session, "org.freedesktop.portal.Session", "Close", NULL);
  g_clear_pointer(session, g_free);
}

static void register_app(void) {
  GVariant *r = g_dbus_connection_call_sync(bus, PORTAL, PORTAL_PATH, "org.freedesktop.host.portal.Registry", "Register",
    g_variant_new("(sa{sv})", app_id, NULL), NULL, G_DBUS_CALL_FLAGS_NONE, 10000, NULL, NULL);
  if (r) g_variant_unref(r); /* older portals don't have it and find out who we are themselves */
}

static guint32 portal_version(const char *iface) {
  guint32 version = 0;
  GVariant *v = NULL, *r = g_dbus_connection_call_sync(bus, PORTAL, PORTAL_PATH, "org.freedesktop.DBus.Properties", "Get",
    g_variant_new("(ss)", iface, "version"), G_VARIANT_TYPE("(v)"), G_DBUS_CALL_FLAGS_NONE, 10000, NULL, NULL);
  if (!r) return 0;
  g_variant_get(r, "(v)", &v);
  if (g_variant_is_of_type(v, G_VARIANT_TYPE_UINT32)) version = g_variant_get_uint32(v);
  g_variant_unref(v);
  g_variant_unref(r);
  return version;
}

/* ---- Shortcuts ---- */

static const char *describe(const char *id) {
  return !strcmp(id, "ptt") ? "Hold to dictate" : !strcmp(id, "hands") ? "Dictate hands-free"
       : !strcmp(id, "paste") ? "Paste the last dictation" : "Open the Scratchpad";
}

/* "Ctrl+Alt+Space" -> "CTRL+ALT+space", as in the XDG shortcuts specification. */
static void add_trigger(GString *out, const Bind *b) {
  static const char *names[][2] = {
    {"Ctrl", "CTRL"}, {"Alt", "ALT"}, {"Shift", "SHIFT"}, {"Meta", "LOGO"}, {"Space", "space"}, {"Enter", "Return"},
    {"Backspace", "BackSpace"}, {"CapsLock", "Caps_Lock"}, {"PageUp", "Prior"}, {"PageDown", "Next"},
  };
  for (int k = 0; k < b->n; k++) {
    const char *key = b->keys[k], *name = key;
    if (k) g_string_append_c(out, '+');
    for (size_t i = 0; i < G_N_ELEMENTS(names); i++) if (!strcmp(key, names[i][0])) name = names[i][1];
    if (key[1]) g_string_append(out, name);
    else g_string_append_c(out, g_ascii_tolower(key[0]));
  }
}

static void emit_bound(GVariant *list) {
  GVariantIter it;
  const char *id;
  GVariant *props;
  if (!list) return;
  g_variant_iter_init(&it, list);
  while (g_variant_iter_loop(&it, "(&s@a{sv})", &id, &props)) {
    const char *trigger = "";
    g_variant_lookup(props, "trigger_description", "&s", &trigger);
    fputs("{\"ev\":\"bound\",\"id\":\"", stdout);
    put_json(id);
    fputs("\",\"trigger\":\"", stdout);
    put_json(trigger);
    fputs("\"}\n", stdout);
  }
  fflush(stdout);
  g_variant_unref(list);
}

static void keys_refused(void) {
  close_session(&keys_session);
  if (bound) { g_string_free(bound, TRUE); bound = NULL; } /* so that the user can try again */
  emit_ok("shortcuts", 0);
}

static void on_bound(GVariant *results) {
  if (!results) { keys_refused(); return; }
  emit_bound(g_variant_lookup_value(results, "shortcuts", G_VARIANT_TYPE("a(sa{sv})")));
  emit_ok("shortcuts", 1);
}

static void on_keys_session(GVariant *results) {
  if (!results || !g_variant_lookup(results, "session_handle", "s", &keys_session)) { keys_refused(); return; }
  GVariantBuilder list, options;
  g_variant_builder_init(&list, G_VARIANT_TYPE("a(sa{sv})"));
  for (int i = 0; i < g_nbinds; i++) {
    GString *trigger = g_string_new(NULL);
    add_trigger(trigger, &g_binds[i]);
    g_variant_builder_open(&list, G_VARIANT_TYPE("(sa{sv})"));
    g_variant_builder_add(&list, "s", g_binds[i].id);
    g_variant_builder_open(&list, G_VARIANT_TYPE_VARDICT);
    g_variant_builder_add(&list, "{sv}", "description", g_variant_new_string(describe(g_binds[i].id)));
    g_variant_builder_add(&list, "{sv}", "preferred_trigger", g_variant_new_string(trigger->str));
    g_variant_builder_close(&list);
    g_variant_builder_close(&list);
    g_string_free(trigger, TRUE);
  }
  g_variant_builder_init(&options, G_VARIANT_TYPE_VARDICT);
  ask(SHORTCUTS, "BindShortcuts", g_variant_new("(oa(sa{sv})s)", keys_session, &list, ""), &options, on_bound);
}

/* A session can bind only once, so every change needs a new one. The desktop may show a question for it. */
static gboolean bind_keys(gpointer unused) {
  (void)unused;
  bind_timer = 0;
  GString *next = g_string_new(NULL);
  for (int i = 0; i < g_nbinds; i++) {
    g_string_append_printf(next, "%s=", g_binds[i].id);
    add_trigger(next, &g_binds[i]);
    g_string_append_c(next, ' ');
  }
  int same = bound && g_string_equal(bound, next);
  if (bound) g_string_free(bound, TRUE);
  bound = next;
  if (same) return G_SOURCE_REMOVE;
  close_session(&keys_session);
  if (g_nbinds) {
    GVariantBuilder options;
    g_variant_builder_init(&options, G_VARIANT_TYPE_VARDICT);
    ask(SHORTCUTS, "CreateSession", NULL, &options, on_keys_session);
  }
  return G_SOURCE_REMOVE;
}

static void on_shortcut(GDBusConnection *c, const char *from, const char *path, const char *iface, const char *name,
                        GVariant *args, gpointer data) {
  (void)c; (void)from; (void)path; (void)iface; (void)data;
  char *session = NULL;
  g_variant_get_child(args, 0, "o", &session);
  if (session && keys_session && !strcmp(session, keys_session)) {
    if (!strcmp(name, "ShortcutsChanged")) {
      emit_bound(g_variant_get_child_value(args, 1));
    } else {
      char *id = NULL;
      g_variant_get_child(args, 1, "s", &id);
      if (!strcmp(name, "Activated")) emit_id("down", id);
      else if (!strcmp(name, "Deactivated")) emit_id("up", id);
      g_free(id);
    }
  }
  g_free(session);
}

/* ---- Paste ---- */

static gboolean close_paste(gpointer unused) {
  (void)unused;
  close_timer = 0;
  close_session(&paste_session);
  return G_SOURCE_REMOVE;
}

static struct { const char *method; int key, down; } strokes[8]; /* the keys being sent */
static int n_strokes, next_stroke, stroke_failed;

static void press(const char *method, int key, int down) {
  strokes[n_strokes].method = method;
  strokes[n_strokes].key = key;
  strokes[n_strokes++].down = down;
}

static gboolean run_todo(gpointer unused);
static void on_stroke(GObject *source, GAsyncResult *res, gpointer unused);

/* The portal handles calls in parallel, so each key waits until the previous one has been accepted. */
static void send_stroke(void) {
  while (next_stroke < n_strokes && stroke_failed && strokes[next_stroke].down) next_stroke++; /* only let go of keys */
  if (paste_session && next_stroke < n_strokes) {
    int i = next_stroke++;
    g_dbus_connection_call(bus, PORTAL, PORTAL_PATH, REMOTE, strokes[i].method,
                           g_variant_new("(oa{sv}iu)", paste_session, NULL, strokes[i].key, (guint32)strokes[i].down),
                           NULL, G_DBUS_CALL_FLAGS_NONE, 2000, NULL, on_stroke, NULL);
    return;
  }
  emit_ok("sent", paste_session && !stroke_failed);
  n_strokes = 0;
  run_todo(NULL);
}

static void on_stroke(GObject *source, GAsyncResult *res, gpointer unused) {
  (void)unused;
  GVariant *reply = g_dbus_connection_call_finish(G_DBUS_CONNECTION(source), res, NULL);
  if (reply) g_variant_unref(reply);
  else stroke_failed = 1;
  send_stroke();
}

static gboolean run_todo(gpointer unused) {
  (void)unused;
  if (n_strokes) return G_SOURCE_REMOVE; /* comes back here when the current keys are done */
  if (todo) {
    int shift = strstr(todo, "shift") != NULL;
    if (todo[0] == 'p') {
      offer_pasted = 1;
      press("NotifyKeyboardKeycode", KEY_LEFTCTRL, 1);
      if (shift) press("NotifyKeyboardKeycode", KEY_LEFTSHIFT, 1);
      press("NotifyKeyboardKeysym", KEYSYM_V, 1); /* by name: V is somewhere else on some layouts */
      press("NotifyKeyboardKeysym", KEYSYM_V, 0);
      if (shift) press("NotifyKeyboardKeycode", KEY_LEFTSHIFT, 0);
      press("NotifyKeyboardKeycode", KEY_LEFTCTRL, 0);
    } else {
      press("NotifyKeyboardKeycode", KEY_ENTER, 1);
      press("NotifyKeyboardKeycode", KEY_ENTER, 0);
    }
    g_clear_pointer(&todo, g_free);
    next_stroke = stroke_failed = 0;
    send_stroke();
    return G_SOURCE_REMOVE;
  }
  /* Hold keyboard access only while it is needed, unless getting it back would mean another question. */
  if (close_timer) g_source_remove(close_timer);
  close_timer = restore_token ? g_timeout_add_seconds(4, close_paste, NULL) : 0;
  return G_SOURCE_REMOVE;
}

static void paste_refused(void) {
  opening = 0;
  may_paste = 0;
  close_session(&paste_session);
  if (todo) emit_ok("sent", 0);
  g_clear_pointer(&todo, g_free);
  emit_ok("access", 0);
}

static void on_started(GVariant *results) {
  guint32 devices = 0;
  int asked = restore_token == NULL;
  if (!results || !g_variant_lookup(results, "devices", "u", &devices) || !(devices & 1)) { paste_refused(); return; }
  opening = 0;
  may_paste = 1;
  g_clear_pointer(&restore_token, g_free); /* a token works once, the answer brings the next one */
  g_variant_lookup(results, "restore_token", "s", &restore_token);
  fputs("{\"ev\":\"token\",\"value\":\"", stdout);
  put_json(restore_token ? restore_token : "");
  fputs("\"}\n", stdout);
  emit_ok("access", 1);
  g_timeout_add(asked ? 400 : 40, run_todo, NULL); /* after a question, focus has to return to the user's app */
}

static void on_devices(GVariant *results) {
  if (!results) { paste_refused(); return; }
  GVariantBuilder options;
  g_variant_builder_init(&options, G_VARIANT_TYPE_VARDICT);
  ask(REMOTE, "Start", g_variant_new("(os)", paste_session, ""), &options, on_started);
}

static void on_paste_session(GVariant *results) {
  if (!results || !g_variant_lookup(results, "session_handle", "s", &paste_session)) { paste_refused(); return; }
  GVariantBuilder options;
  g_variant_builder_init(&options, G_VARIANT_TYPE_VARDICT);
  g_variant_builder_add(&options, "{sv}", "types", g_variant_new_uint32(1)); /* keyboard only */
  g_variant_builder_add(&options, "{sv}", "persist_mode", g_variant_new_uint32(2)); /* until revoked */
  if (restore_token) g_variant_builder_add(&options, "{sv}", "restore_token", g_variant_new_string(restore_token));
  ask(REMOTE, "SelectDevices", g_variant_new("(o)", paste_session), &options, on_devices);
}

static void open_paste(void) {
  if (close_timer) { g_source_remove(close_timer); close_timer = 0; }
  if (opening) return;
  if (paste_session) { run_todo(NULL); return; }
  opening = 1;
  GVariantBuilder options;
  g_variant_builder_init(&options, G_VARIANT_TYPE_VARDICT);
  ask(REMOTE, "CreateSession", NULL, &options, on_paste_session);
}

/* ---- Clipboard, for desktops that share theirs with X11 programs ---- */

static void offer_poll(void) {
  while (offer_dpy && XPending(offer_dpy)) {
    XEvent e;
    XNextEvent(offer_dpy, &e);
    offer_event(&e);
  }
}

static gboolean on_x11(gint fd, GIOCondition cond, gpointer unused) {
  (void)fd; (void)cond; (void)unused;
  offer_poll();
  return G_SOURCE_CONTINUE;
}

/* ---- KDE clipboard: Plasma ignores what an X11 program copies in the background, its clipboard service doesn't. ---- */

static void on_copied(GObject *source, GAsyncResult *res, gpointer data) {
  (void)data;
  GVariant *r = g_dbus_connection_call_finish(G_DBUS_CONNECTION(source), res, NULL);
  emit_ok("copied", r != NULL);
  if (r) g_variant_unref(r);
}

static void copy_text(const char *b64) {
  gsize n = 0;
  guchar *raw = g_base64_decode(b64, &n);
  char *text = g_strndup((const char *)raw, n);
  if (g_utf8_validate(text, -1, NULL)) {
    g_dbus_connection_call(bus, "org.kde.klipper", "/klipper", "org.kde.klipper.klipper", "setClipboardContents",
                           g_variant_new("(s)", text), NULL, G_DBUS_CALL_FLAGS_NONE, 1000, NULL, on_copied, NULL);
  } else {
    emit_ok("copied", 0);
  }
  g_free(text);
  g_free(raw);
}

/* ---- The app in focus. Wayland keeps that to itself, but many apps tell assistive technology. ---- */

#define ACCESSIBLE "org.a11y.atspi.Accessible"
#define A11Y_ROOT "/org/a11y/atspi/accessible/root"

static gint64 give_up_at; /* the app in front of the pipe waits 800 ms for an answer */

static GVariant *ask_app(GDBusConnection *c, const char *app, const char *path, const char *iface, const char *method,
                         GVariant *args, const char *type) {
  int left = (int)((give_up_at - g_get_monotonic_time()) / 1000);
  return g_dbus_connection_call_sync(c, app, path, iface, method, args, G_VARIANT_TYPE(type), G_DBUS_CALL_FLAGS_NO_AUTO_START,
                                     CLAMP(left, 1, 100), NULL, NULL);
}

static int has_active_window(GDBusConnection *c, const char *app, const char *path) {
  GVariantIter *windows, *states;
  const char *owner, *window;
  int active = 0;
  GVariant *list = ask_app(c, app, path, ACCESSIBLE, "GetChildren", NULL, "(a(so))");
  if (!list) return 0;
  g_variant_get(list, "(a(so))", &windows);
  while (!active && g_get_monotonic_time() < give_up_at && g_variant_iter_next(windows, "(&s&o)", &owner, &window)) {
    guint32 bits = 0;
    GVariant *state = ask_app(c, owner, window, ACCESSIBLE, "GetState", NULL, "(au)");
    if (!state) continue;
    g_variant_get(state, "(au)", &states);
    if (g_variant_iter_next(states, "u", &bits)) active = bits >> 1 & 1; /* ATSPI_STATE_ACTIVE */
    g_variant_iter_free(states);
    g_variant_unref(state);
  }
  g_variant_iter_free(windows);
  g_variant_unref(list);
  return active;
}

/* Runs in a thread of its own, because an app that hangs answers late or never. */
static void find_app(GTask *task, gpointer source, gpointer data, GCancellable *cancel) {
  (void)source; (void)data; (void)cancel;
  char *address = NULL, *found = NULL;
  GVariantIter *apps;
  const char *app, *path;
  give_up_at = g_get_monotonic_time() + 600 * 1000;
  GVariant *r = ask_app(bus, "org.a11y.Bus", "/org/a11y/bus", "org.a11y.Bus", "GetAddress", NULL, "(s)");
  if (r) { g_variant_get(r, "(s)", &address); g_variant_unref(r); }
  GDBusConnection *c = address && *address ? g_dbus_connection_new_for_address_sync(address,
    G_DBUS_CONNECTION_FLAGS_AUTHENTICATION_CLIENT | G_DBUS_CONNECTION_FLAGS_MESSAGE_BUS_CONNECTION, NULL, NULL, NULL) : NULL;
  g_free(address);
  GVariant *list = c ? ask_app(c, "org.a11y.atspi.Registry", A11Y_ROOT, ACCESSIBLE, "GetChildren", NULL, "(a(so))") : NULL;
  if (list) {
    g_variant_get(list, "(a(so))", &apps);
    while (!found && g_get_monotonic_time() < give_up_at && g_variant_iter_next(apps, "(&s&o)", &app, &path)) {
      GVariant *name = NULL, *reply = ask_app(c, app, path, "org.freedesktop.DBus.Properties", "Get",
                                              g_variant_new("(ss)", ACCESSIBLE, "Name"), "(v)");
      if (!reply) continue;
      g_variant_get(reply, "(v)", &name);
      const char *n = g_variant_is_of_type(name, G_VARIANT_TYPE_STRING) ? g_variant_get_string(name, NULL) : "";
      /* The desktop itself, and the title bars it draws for X11 programs, are not what the user types into. */
      if (*n && strcmp(n, "gnome-shell") && strcmp(n, "mutter-x11-frames") && has_active_window(c, app, path)) found = g_strdup(n);
      g_variant_unref(name);
      g_variant_unref(reply);
    }
    g_variant_iter_free(apps);
    g_variant_unref(list);
  }
  if (c) { g_dbus_connection_close_sync(c, NULL, NULL); g_object_unref(c); }
  g_task_return_pointer(task, found, g_free);
}

static void on_found_app(GObject *source, GAsyncResult *res, gpointer data) {
  (void)source; (void)data;
  char *id = g_task_propagate_pointer(G_TASK(res), NULL);
  const char *dot = id && !strchr(id, ' ') ? strrchr(id, '.') : NULL; /* "org.gnome.TextEditor" -> "TextEditor" */
  emit_app(id ? id : "", dot && dot[1] ? dot + 1 : id ? id : "");
  g_free(id);
}

/* ---- Main loop ---- */

static void on_closed(GDBusConnection *c, const char *from, const char *path, const char *iface, const char *name,
                      GVariant *args, gpointer data) {
  (void)c; (void)from; (void)iface; (void)name; (void)args; (void)data;
  if (paste_session && !strcmp(path, paste_session)) g_clear_pointer(&paste_session, g_free);
  if (keys_session && !strcmp(path, keys_session)) g_clear_pointer(&keys_session, g_free);
}

/* The portal service restarted: its sessions are gone. */
static void on_owner(GDBusConnection *c, const char *from, const char *path, const char *iface, const char *name,
                     GVariant *args, gpointer data) {
  (void)c; (void)from; (void)path; (void)iface; (void)name; (void)data;
  const char *who, *before, *now;
  g_variant_get(args, "(&s&s&s)", &who, &before, &now);
  if (!*before) return;
  g_clear_pointer(&keys_session, g_free);
  g_clear_pointer(&paste_session, g_free);
  if (!*now) return;
  register_app();
  if (bound) { g_string_free(bound, TRUE); bound = NULL; }
  bind_keys(NULL);
}

static void on_command(char *line) {
  if (core_command(line)) {
    if (!strcmp(line, "clear") || !strncmp(line, "bind ", 5)) {
      if (bind_timer) g_source_remove(bind_timer);
      bind_timer = g_timeout_add(80, bind_keys, NULL); /* the list arrives line by line */
    }
  } else if (!strncmp(line, "paste", 5) || !strcmp(line, "enter")) {
    if (!may_paste) { emit_ok("sent", 0); return; }
    g_free(todo);
    todo = g_strdup(line);
    open_paste();
  } else if (!strcmp(line, "trust")) {
    open_paste();
  } else if (!strncmp(line, "token ", 6)) { /* allowed in an earlier run; "-" when the desktop gave us nothing to remember */
    g_free(restore_token);
    restore_token = line[6] && strcmp(line + 6, "-") ? g_strdup(line + 6) : NULL;
    may_paste = 1;
    emit_ok("access", 1);
  } else if (!strcmp(line, "configure")) {
    if (keys_session) send_call(PORTAL_PATH, SHORTCUTS, "ConfigureShortcuts", g_variant_new("(osa{sv})", keys_session, "", NULL));
  } else if (!strncmp(line, "copy ", 5)) {
    copy_text(line + 5);
  } else if (!strncmp(line, "offer ", 6)) {
    offer_start(line + 6);
    offer_poll();
  } else if (!strcmp(line, "app")) {
    GTask *task = g_task_new(NULL, NULL, on_found_app, NULL);
    g_task_run_in_thread(task, find_app);
    g_object_unref(task);
  } else if (!strcmp(line, "quit")) {
    exit(0);
  }
}

static gboolean on_input(GIOChannel *in, GIOCondition cond, gpointer unused) {
  (void)cond; (void)unused;
  char *line = NULL;
  GIOStatus status;
  while ((status = g_io_channel_read_line(in, &line, NULL, NULL, NULL)) == G_IO_STATUS_NORMAL) {
    chomp(line);
    on_command(line);
    g_free(line);
  }
  if (status != G_IO_STATUS_AGAIN) exit(0); /* the app closed the pipe */
  return G_SOURCE_CONTINUE;
}

static int portal_main(const char *id) {
  guint32 keys = 0, paste = 0;
  Display *xwayland = XOpenDisplay(NULL);
  app_id = id;
  bus = g_bus_get_sync(G_BUS_TYPE_SESSION, NULL, NULL);
  if (bus) {
    register_app(); /* has to come before any other portal call */
    keys = portal_version(SHORTCUTS);
    paste = portal_version(REMOTE);
    g_dbus_connection_signal_subscribe(bus, PORTAL, SHORTCUTS, NULL, PORTAL_PATH, NULL, G_DBUS_SIGNAL_FLAGS_NONE, on_shortcut, NULL, NULL);
    g_dbus_connection_signal_subscribe(bus, PORTAL, "org.freedesktop.portal.Session", "Closed", NULL, NULL, G_DBUS_SIGNAL_FLAGS_NONE, on_closed, NULL, NULL);
    g_dbus_connection_signal_subscribe(bus, "org.freedesktop.DBus", "org.freedesktop.DBus", "NameOwnerChanged", NULL, PORTAL,
                                       G_DBUS_SIGNAL_FLAGS_NONE, on_owner, NULL, NULL);
  }
  printf("{\"ev\":\"ready\",\"access\":false,\"keys\":%s,\"clipboard\":true,\"paste\":%s,\"configure\":%s}\n",
         keys ? "true" : "false", paste ? "true" : "false", keys > 1 ? "true" : "false");
  fflush(stdout);
  if (!bus) return 2;
  if (xwayland) {
    offer_init(xwayland);
    g_unix_fd_add(ConnectionNumber(xwayland), G_IO_IN, on_x11, NULL);
  }
  GIOChannel *in = g_io_channel_unix_new(0);
  g_io_channel_set_flags(in, G_IO_FLAG_NONBLOCK, NULL);
  g_io_add_watch(in, G_IO_IN | G_IO_HUP | G_IO_ERR, on_input, NULL);
  g_main_loop_run(g_main_loop_new(NULL, FALSE));
  return 0;
}

#endif
