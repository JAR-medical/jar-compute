/*
 * Offers the dictated text on the X11 clipboard and notices when another app reads it. That tells when the paste has
 * really happened: a busy app can take seconds, and must never get the user's old clipboard instead.
 * GNOME on Wayland shares this clipboard with all of its apps, so both halves of the Linux helper use it.
 */
#ifndef JAR_OFFER_H
#define JAR_OFFER_H

#include <X11/Xatom.h>
#include <X11/Xlib.h>
#include <glib.h>
#include <stdio.h>
#include <string.h>

enum { CLIPBOARD, TARGETS, UTF8, PLAIN, HINT, N_ATOMS };

static Display *offer_dpy;
static Window offer_win;
static Atom offer_atoms[N_ATOMS];
static char *offer_text;
static int offer_private; /* keep it out of clipboard histories */
static int offer_pasted;  /* the paste keys were pressed, so the next one to read the text is the app in focus */

static int ignore_x_error(Display *d, XErrorEvent *e) { (void)d; (void)e; return 0; }

static void offer_init(Display *d) {
  static char *names[N_ATOMS] = {"CLIPBOARD", "TARGETS", "UTF8_STRING", "text/plain;charset=utf-8", "x-kde-passwordManagerHint"};
  XSetErrorHandler(ignore_x_error); /* the other program may be gone already, or own a key we want */
  XInternAtoms(d, names, N_ATOMS, False, offer_atoms);
  offer_win = XCreateSimpleWindow(d, DefaultRootWindow(d), 0, 0, 1, 1, 0, 0, 0);
  offer_dpy = d;
}

/* "FLAGS BASE64". Flag 1 offers it as selected text too, flag 2 keeps it out of clipboard histories. */
static void offer_start(const char *args) {
  int ok = 0;
  if (offer_dpy && args[0] && args[1] == ' ') {
    int flags = args[0] - '0';
    gsize n = 0;
    guchar *raw = g_base64_decode(args + 2, &n);
    g_free(offer_text);
    offer_text = g_strndup((const char *)raw, n);
    g_free(raw);
    offer_private = flags & 2;
    offer_pasted = 0;
    XSetSelectionOwner(offer_dpy, offer_atoms[CLIPBOARD], offer_win, CurrentTime);
    if (flags & 1) XSetSelectionOwner(offer_dpy, XA_PRIMARY, offer_win, CurrentTime);
    ok = XGetSelectionOwner(offer_dpy, offer_atoms[CLIPBOARD]) == offer_win;
  }
  printf("{\"ev\":\"offer\",\"ok\":%s}\n", ok ? "true" : "false");
  fflush(stdout);
}

static void offer_answer(const XSelectionRequestEvent *q) {
  XEvent a;
  memset(&a, 0, sizeof a);
  a.xselection.type = SelectionNotify;
  a.xselection.requestor = q->requestor;
  a.xselection.selection = q->selection;
  a.xselection.target = q->target;
  a.xselection.time = q->time;
  Atom to = q->property ? q->property : q->target;
  int is_text = q->target == offer_atoms[UTF8] || q->target == offer_atoms[PLAIN];
  if (offer_text && q->target == offer_atoms[TARGETS]) {
    XChangeProperty(offer_dpy, q->requestor, to, XA_ATOM, 32, PropModeReplace, (unsigned char *)&offer_atoms[TARGETS],
                    N_ATOMS - TARGETS - !offer_private);
    a.xselection.property = to;
  } else if (offer_text && (is_text || (offer_private && q->target == offer_atoms[HINT]))) {
    const char *data = is_text ? offer_text : "secret";
    XChangeProperty(offer_dpy, q->requestor, to, q->target, 8, PropModeReplace, (const unsigned char *)data, (int)strlen(data));
    a.xselection.property = to;
  }
  XSendEvent(offer_dpy, q->requestor, False, 0, &a);
  XFlush(offer_dpy);
  if (offer_text && is_text) { /* a clipboard manager keeps a copy at once, long before the paste keys */
    printf("{\"ev\":\"%s\"}\n", offer_pasted ? "read" : "kept");
    fflush(stdout);
    offer_pasted = 0;
  }
}

static void offer_event(const XEvent *e) {
  if (e->type == SelectionRequest) {
    offer_answer(&e->xselectionrequest);
  } else if (e->type == SelectionClear && XGetSelectionOwner(offer_dpy, offer_atoms[CLIPBOARD]) != offer_win) {
    g_clear_pointer(&offer_text, g_free); /* something else was copied */
  }
}

#endif
