/*
 * Linux voice helper. On X11: hold-to-talk shortcuts through XInput2 raw events and
 * paste through XTest. With --wayland APP-ID it uses the desktop's portals instead (portal.h).
 */
#include "portal.h"
#include <X11/XKBlib.h>
#include <X11/Xutil.h>
#include <X11/extensions/XInput2.h>
#include <X11/extensions/XTest.h>
#include <X11/keysym.h>
#include <poll.h>
#include <unistd.h>

static Display *g_dpy;
static Window g_root;
static int g_xtest_dev = -1; /* device id of the virtual XTEST keyboard */
static int g_own_events = 0; /* raw events still to come from our own paste */
static void core_lock(void) {}
static void core_unlock(void) {}

static int key_is_down(int code) {
  if (code >= 100000) return 1; /* simulated */
  char map[32];
  XQueryKeymap(g_dpy, map);
  return (map[code / 8] >> (code % 8)) & 1;
}

static const char *key_name(int code, const char **gen, int *mod) {
  static char buf[NAME_LEN];
  KeySym s = XkbKeycodeToKeysym(g_dpy, (KeyCode)code, 0, 0);
  *mod = 1;
  switch (s) {
    case XK_Control_L: *gen = "Ctrl"; return "LCtrl";
    case XK_Control_R: *gen = "Ctrl"; return "RCtrl";
    case XK_Alt_L: case XK_Meta_L: *gen = "Alt"; return "LAlt";
    case XK_Alt_R: case XK_Meta_R: case XK_ISO_Level3_Shift: *gen = "Alt"; return "RAlt";
    case XK_Shift_L: *gen = "Shift"; return "LShift";
    case XK_Shift_R: *gen = "Shift"; return "RShift";
    case XK_Super_L: *gen = "Meta"; return "LMeta";
    case XK_Super_R: *gen = "Meta"; return "RMeta";
  }
  *mod = 0;
  const char *n = "Other";
  if (s >= XK_a && s <= XK_z) { buf[0] = (char)('A' + (s - XK_a)); buf[1] = 0; n = buf; }
  else if (s >= XK_0 && s <= XK_9) { buf[0] = (char)('0' + (s - XK_0)); buf[1] = 0; n = buf; }
  else if (s >= XK_F1 && s <= XK_F24) { snprintf(buf, sizeof buf, "F%d", (int)(s - XK_F1 + 1)); n = buf; }
  else switch (s) {
    case XK_space: n = "Space"; break;
    case XK_Escape: n = "Escape"; break;
    case XK_Tab: n = "Tab"; break;
    case XK_Return: n = "Enter"; break;
    case XK_BackSpace: n = "Backspace"; break;
    case XK_Delete: n = "Delete"; break;
    case XK_Caps_Lock: n = "CapsLock"; break;
    case XK_Left: n = "Left"; break;
    case XK_Right: n = "Right"; break;
    case XK_Up: n = "Up"; break;
    case XK_Down: n = "Down"; break;
    case XK_Home: n = "Home"; break;
    case XK_End: n = "End"; break;
    case XK_Prior: n = "PageUp"; break;
    case XK_Next: n = "PageDown"; break;
  }
  *gen = n;
  return n;
}

static KeySym keysym_for(const char *n) {
  static const struct { const char *n; KeySym s; } K[] = {
    {"Space", XK_space}, {"Escape", XK_Escape}, {"Tab", XK_Tab}, {"Enter", XK_Return}, {"Backspace", XK_BackSpace},
    {"Delete", XK_Delete}, {"CapsLock", XK_Caps_Lock}, {"Left", XK_Left}, {"Right", XK_Right}, {"Up", XK_Up},
    {"Down", XK_Down}, {"Home", XK_Home}, {"End", XK_End}, {"PageUp", XK_Prior}, {"PageDown", XK_Next},
  };
  for (size_t i = 0; i < sizeof K / sizeof *K; i++) if (!strcmp(K[i].n, n)) return K[i].s;
  if (n[0] == 'F' && n[1]) return XK_F1 + (KeySym)atoi(n + 1) - 1;
  if (n[0] >= 'A' && n[0] <= 'Z' && !n[1]) return XK_a + (KeySym)(n[0] - 'A');
  if (n[0] >= '0' && n[0] <= '9' && !n[1]) return XK_0 + (KeySym)(n[0] - '0');
  return NoSymbol;
}

/* Grabs shortcuts that end in a normal key, so that key does not reach the focused app. */
static void refresh_grabs(void) {
  static const unsigned locks[] = {0, LockMask, Mod2Mask, LockMask | Mod2Mask};
  XUngrabKey(g_dpy, AnyKey, AnyModifier, g_root);
  for (int b = 0; b < g_nbinds; b++) {
    if (!g_binds[b].enabled) continue;
    unsigned mods = 0;
    KeySym sym = NoSymbol;
    for (int k = 0; k < g_binds[b].n; k++) {
      const char *n = g_binds[b].keys[k];
      if (strstr(n, "Ctrl")) mods |= ControlMask;
      else if (strstr(n, "Shift")) mods |= ShiftMask;
      else if (strstr(n, "Alt")) mods |= Mod1Mask;
      else if (strstr(n, "Meta")) mods |= Mod4Mask;
      else sym = keysym_for(n);
    }
    KeyCode kc = sym == NoSymbol ? 0 : XKeysymToKeycode(g_dpy, sym);
    if (!kc) continue;
    for (int i = 0; i < 4; i++) XGrabKey(g_dpy, kc, mods | locks[i], g_root, False, GrabModeAsync, GrabModeAsync);
  }
  XFlush(g_dpy);
}

static void send_key(KeySym s, int down) {
  KeyCode kc = XKeysymToKeycode(g_dpy, s);
  if (!kc) return;
  g_own_events++;
  XTestFakeKeyEvent(g_dpy, kc, down, CurrentTime);
}

/* The grab keeps the last key of a shortcut from the focused app. If Alt is the last key that app saw, it opens its
   menu when Alt is released, so press Ctrl in between, which does nothing by itself. */
static void keep_menu_closed(void) {
  if (!g_npressed || strcmp(g_pressed[g_npressed - 1].gen, "Alt")) return;
  send_key(XK_Control_L, 1);
  send_key(XK_Control_L, 0);
  XFlush(g_dpy);
}

static void on_key(int code, int down) {
  const char *gen;
  int mod;
  const char *name = key_name(code, &gen, &mod);
  if (core_key(code, name, gen, mod, down) && !down) keep_menu_closed();
}

/* Keys to send once the shortcut is let go: Enter, or paste with Ctrl+V, with Ctrl+Shift+V, or with Shift+Insert. */
static char g_todo = 0; /* 'e', 'p', 's' or 'i' */
static int g_todo_waits = 0;

/* Sends the waiting keys, unless a modifier is still held. Gives up waiting after about a second. */
static void send_todo(void) {
  Window r, c;
  int x, y, wx, wy;
  unsigned mask = 0;
  XQueryPointer(g_dpy, g_root, &r, &c, &x, &y, &wx, &wy, &mask);
  if ((mask & (ControlMask | ShiftMask | Mod1Mask | Mod4Mask)) && g_todo_waits++ < 60) return;
  if (g_todo == 'e') {
    send_key(XK_Return, 1);
    send_key(XK_Return, 0);
  } else {
    KeySym mod = g_todo == 'i' ? XK_Shift_L : XK_Control_L, key = g_todo == 'i' ? XK_Insert : XK_v;
    offer_pasted = 1;
    send_key(mod, 1);
    if (g_todo == 's') send_key(XK_Shift_L, 1);
    send_key(key, 1);
    send_key(key, 0);
    if (g_todo == 's') send_key(XK_Shift_L, 0);
    send_key(mod, 0);
  }
  XFlush(g_dpy);
  g_todo = 0;
  printf("{\"ev\":\"sent\",\"ok\":true}\n");
  fflush(stdout);
}

static void active_app(void) {
  Atom prop = XInternAtom(g_dpy, "_NET_ACTIVE_WINDOW", True), type;
  int fmt;
  unsigned long n = 0, left;
  unsigned char *data = NULL;
  XClassHint h = {0};
  if (prop != None &&
      XGetWindowProperty(g_dpy, g_root, prop, 0, 1, False, XA_WINDOW, &type, &fmt, &n, &left, &data) == Success && n) {
    Window w = *(Window *)(void *)data;
    if (w) XGetClassHint(g_dpy, w, &h);
  }
  emit_app(h.res_name ? h.res_name : "", h.res_class ? h.res_class : "");
  if (h.res_name) XFree(h.res_name);
  if (h.res_class) XFree(h.res_class);
  if (data) XFree(data);
}

static void run_command(char *line) {
  if (core_command(line)) {
    if (!strncmp(line, "bind", 4) || !strncmp(line, "enable", 6) || !strcmp(line, "clear")) refresh_grabs();
    return;
  }
  if (!strncmp(line, "paste", 5) || !strcmp(line, "enter")) {
    g_todo = line[0] == 'e' ? 'e' : strstr(line, "shift") ? 's' : strstr(line, "insert") ? 'i' : 'p';
    g_todo_waits = 0;
  } else if (!strncmp(line, "offer ", 6)) {
    offer_start(line + 6);
  } else if (!strcmp(line, "app")) {
    active_app();
  } else if (!strcmp(line, "quit")) {
    exit(0);
  }
}

static void find_xtest_device(void) {
  int n = 0;
  XIDeviceInfo *d = XIQueryDevice(g_dpy, XIAllDevices, &n);
  for (int i = 0; i < n; i++) if (strstr(d[i].name, "XTEST keyboard")) g_xtest_dev = d[i].deviceid;
  if (d) XIFreeDeviceInfo(d);
}

int main(int argc, char **argv) {
  if (argc > 2 && !strcmp(argv[1], "--wayland")) return portal_main(argv[2]);
  g_dpy = XOpenDisplay(NULL);
  int op, ev, er, major = 2, minor = 2;
  int keys = g_dpy && XQueryExtension(g_dpy, "XInputExtension", &op, &ev, &er) && XIQueryVersion(g_dpy, &major, &minor) == Success;
  printf("{\"ev\":\"ready\",\"access\":%s,\"keys\":%s,\"clipboard\":true}\n", keys ? "true" : "false", keys ? "true" : "false");
  fflush(stdout);
  if (!keys) return 2;

  g_root = DefaultRootWindow(g_dpy);
  offer_init(g_dpy);
  XkbSetDetectableAutoRepeat(g_dpy, True, NULL);
  find_xtest_device();
  unsigned char bits[XIMaskLen(XI_LASTEVENT)] = {0};
  XIEventMask mask = {XIAllMasterDevices, sizeof bits, bits};
  XISetMask(bits, XI_RawKeyPress);
  XISetMask(bits, XI_RawKeyRelease);
  XISelectEvents(g_dpy, g_root, &mask, 1);
  XFlush(g_dpy);

  GString *in = g_string_new(NULL);
  struct pollfd fds[2] = {{ConnectionNumber(g_dpy), POLLIN, 0}, {0, POLLIN, 0}};
  for (;;) {
    while (XPending(g_dpy)) {
      XEvent e;
      XNextEvent(g_dpy, &e);
      if (e.type == KeyPress || e.type == KeyRelease) {
        on_key((int)e.xkey.keycode, e.type == KeyPress); /* while a grabbed key is held, there are no raw events for us */
      } else if (e.type == MappingNotify) { /* another keyboard layout */
        XRefreshKeyboardMapping(&e.xmapping);
        refresh_grabs();
      } else if (e.type == GenericEvent && e.xcookie.extension == op && XGetEventData(g_dpy, &e.xcookie)) {
        XIRawEvent *r = e.xcookie.data;
        if (g_own_events > 0 && r->sourceid == g_xtest_dev) g_own_events--;
        else on_key(r->detail, e.xcookie.evtype == XI_RawKeyPress);
        XFreeEventData(g_dpy, &e.xcookie);
      } else {
        offer_event(&e);
      }
    }
    if (g_todo) send_todo();
    if (XPending(g_dpy)) continue;
    if (poll(fds, 2, g_todo ? 15 : -1) < 0) continue;
    if (fds[1].revents) {
      char buf[4096], *nl;
      ssize_t n = read(0, buf, sizeof buf);
      if (n <= 0) return 0; /* the app closed the pipe */
      g_string_append_len(in, buf, n);
      while ((nl = strchr(in->str, '\n'))) {
        gssize used = nl - in->str + 1;
        *nl = 0;
        chomp(in->str);
        run_command(in->str);
        g_string_erase(in, 0, used);
      }
    }
  }
}
