/* macOS voice helper: hold-to-talk shortcuts (including Fn) and clipboard-preserving paste. */
#import <Cocoa/Cocoa.h>
#import <ApplicationServices/ApplicationServices.h>
#import <Carbon/Carbon.h>
#include <pthread.h>
#include <unistd.h>
#include "chord.h"

#define JAR_TAG 0x4A4152

static pthread_mutex_t g_mutex = PTHREAD_MUTEX_INITIALIZER;
static CFMachPortRef g_tap = NULL;
static CFRunLoopSourceRef g_tap_src = NULL;
static int g_last_access = 0;
static void core_lock(void) { pthread_mutex_lock(&g_mutex); }
static void core_unlock(void) { pthread_mutex_unlock(&g_mutex); }

typedef struct { int code; const char *name; const char *gen; CGEventFlags general; CGEventFlags device; } ModKey;
static const ModKey MODS[] = {
  {63, "Fn", "Fn", kCGEventFlagMaskSecondaryFn, 0},
  {179, "Fn", "Fn", kCGEventFlagMaskSecondaryFn, 0},
  {55, "LMeta", "Meta", kCGEventFlagMaskCommand, 0x08},
  {54, "RMeta", "Meta", kCGEventFlagMaskCommand, 0x10},
  {56, "LShift", "Shift", kCGEventFlagMaskShift, 0x02},
  {60, "RShift", "Shift", kCGEventFlagMaskShift, 0x04},
  {58, "LAlt", "Alt", kCGEventFlagMaskAlternate, 0x20},
  {61, "RAlt", "Alt", kCGEventFlagMaskAlternate, 0x40},
  {59, "LCtrl", "Ctrl", kCGEventFlagMaskControl, 0x01},
  {62, "RCtrl", "Ctrl", kCGEventFlagMaskControl, 0x2000},
};

static const ModKey *find_mod(int code) {
  for (size_t i = 0; i < sizeof MODS / sizeof *MODS; i++) if (MODS[i].code == code) return &MODS[i];
  return NULL;
}

static int mod_down(const ModKey *m, CGEventFlags flags) {
  if (!(flags & m->general)) return 0;
  CGEventFlags pair = 0;
  for (size_t i = 0; i < sizeof MODS / sizeof *MODS; i++) if (MODS[i].general == m->general) pair |= MODS[i].device;
  if (!m->device || !(flags & pair)) return 1; /* synthetic events carry no left/right bits */
  return (flags & m->device) != 0;
}

static int key_is_down(int code) {
  if (code >= 100000) return 1; /* simulated */
  /* Our own paste changes the state of the session, and keys from a remote desktop may only be in that one. */
  static const CGEventSourceStateID states[] = {kCGEventSourceStateHIDSystemState, kCGEventSourceStateCombinedSessionState};
  const ModKey *m = find_mod(code);
  for (int i = 0; i < 2; i++) {
    if (m ? mod_down(m, CGEventSourceFlagsState(states[i])) : CGEventSourceKeyState(states[i], (CGKeyCode)code)) return 1;
  }
  return 0;
}

#define MAIN_KEYS 51 /* letters, digits and signs */
static char g_letters[MAIN_KEYS][2]; /* what these keys type together with Command, empty unless it is a letter or digit */

/* Letters are in other places on other keyboards: the German Z is where the American Y is. */
static void read_layout(CFNotificationCenterRef c, void *me, CFNotificationName name, const void *from, CFDictionaryRef info) {
  (void)c; (void)me; (void)name; (void)from; (void)info;
  TISInputSourceRef source = TISCopyCurrentKeyboardLayoutInputSource();
  CFDataRef data = source ? TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData) : NULL;
  for (int code = 0; code < MAIN_KEYS; code++) {
    UniChar c4[4] = {0};
    UniCharCount n = 0;
    UInt32 dead = 0;
    if (data) UCKeyTranslate((const UCKeyboardLayout *)CFDataGetBytePtr(data), (UInt16)code, kUCKeyActionDown, cmdKey >> 8,
                             LMGetKbdType(), kUCKeyTranslateNoDeadKeysMask, &dead, 4, &n, c4);
    int letter = n == 1 && c4[0] < 128 && isalnum(c4[0]);
    g_letters[code][0] = letter ? (char)toupper(c4[0]) : 0;
  }
  if (source) CFRelease(source);
}

static CGKeyCode key_for(char letter, CGKeyCode otherwise) {
  for (int code = 0; code < MAIN_KEYS; code++) if (g_letters[code][0] == letter) return (CGKeyCode)code;
  return otherwise;
}

static const char *key_name(int code) {
  static const struct { int c; const char *n; } K[] = {
    {0,"A"},{11,"B"},{8,"C"},{2,"D"},{14,"E"},{3,"F"},{5,"G"},{4,"H"},{34,"I"},{38,"J"},{40,"K"},{37,"L"},{46,"M"},
    {45,"N"},{31,"O"},{35,"P"},{12,"Q"},{15,"R"},{1,"S"},{17,"T"},{32,"U"},{9,"V"},{13,"W"},{7,"X"},{16,"Y"},{6,"Z"},
    {29,"0"},{18,"1"},{19,"2"},{20,"3"},{21,"4"},{23,"5"},{22,"6"},{26,"7"},{28,"8"},{25,"9"},
    {49,"Space"},{53,"Escape"},{48,"Tab"},{36,"Enter"},{51,"Backspace"},{117,"Delete"},
    {123,"Left"},{124,"Right"},{125,"Down"},{126,"Up"},{115,"Home"},{119,"End"},{116,"PageUp"},{121,"PageDown"},
    {122,"F1"},{120,"F2"},{99,"F3"},{118,"F4"},{96,"F5"},{97,"F6"},{98,"F7"},{100,"F8"},{101,"F9"},{109,"F10"},
    {103,"F11"},{111,"F12"},{105,"F13"},{107,"F14"},{113,"F15"},{106,"F16"},{64,"F17"},{79,"F18"},{80,"F19"},
  };
  if (code >= 0 && code < MAIN_KEYS && g_letters[code][0]) return g_letters[code];
  for (size_t i = 0; i < sizeof K / sizeof *K; i++) {
    if (K[i].c != code) continue;
    int moved = !K[i].n[1] && key_for(K[i].n[0], (CGKeyCode)code) != code; /* another key types this letter */
    return moved ? "Other" : K[i].n;
  }
  return "Other";
}

static void drop_tap(void);
static void sync_tap(int force_emit);

/* ---- Shortcuts without Accessibility ----
 * The event tap needs the Accessibility switch, and macOS forgets that switch with every new build. Until it is on,
 * shortcuts work with what macOS offers to every app: system-wide hot keys for shortcuts with a normal key, and the
 * state of the modifier keys for the others. Neither tells which other keys are pressed. */

typedef struct { EventHotKeyRef ref; int code; UInt32 mods; } HotKey;
static HotKey g_hot[MAX_BINDS]; /* main thread only, like everything below */
static int g_nhot = 0;
static NSTimer *g_poll = nil;
static int g_fn_flag = 0, g_fn_ignored = 0;
static uint32_t g_keydowns = 0;

static int is_pressed(int code) {
  for (int i = 0; i < g_npressed; i++) if (g_pressed[i].code == code) return 1;
  return 0;
}

static int code_named(const char *name) {
  for (int code = 0; code < 128; code++) if (!find_mod(code) && strcmp(key_name(code), name) == 0) return code;
  return -1;
}

/* Registers the hot keys that can be pressed now. One with Fn is only taken while Fn is held, because
   the system does not tell the two apart. Unchanged ones stay, so a held key does not fire twice. */
static void sync_hotkeys(void) {
  HotKey want[MAX_BINDS];
  int n = 0;
  core_lock();
  int fn = is_pressed(63);
  for (int b = 0; b < g_nbinds && g_poll && !g_capture; b++) {
    const Bind *bind = &g_binds[b];
    int code = -1, needs_fn = 0, plain = 0;
    UInt32 mods = 0;
    for (int k = 0; k < bind->n; k++) {
      const char *key = bind->keys[k];
      const char *gen = (key[0] == 'L' || key[0] == 'R') && isupper(key[1]) ? key + 1 : key;
      if (!strcmp(gen, "Fn")) needs_fn = 1;
      else if (!strcmp(gen, "Meta")) mods |= cmdKey;
      else if (!strcmp(gen, "Ctrl")) mods |= controlKey;
      else if (!strcmp(gen, "Alt")) mods |= optionKey;
      else if (!strcmp(gen, "Shift")) mods |= shiftKey;
      else { code = code_named(key); plain++; }
    }
    if (!bind->enabled || plain != 1 || code < 0 || (needs_fn && !fn)) continue;
    want[n++] = (HotKey){NULL, code, mods};
  }
  core_unlock();
  int kept = 0;
  for (int i = 0; i < g_nhot; i++) {
    int keep = 0;
    for (int w = 0; w < n; w++) if (want[w].code == g_hot[i].code && want[w].mods == g_hot[i].mods) { want[w].ref = g_hot[i].ref; keep = 1; }
    if (keep) continue;
    UnregisterEventHotKey(g_hot[i].ref);
    core_lock();
    core_key(g_hot[i].code, "", "", 0, 0); /* its release would not be reported any more */
    core_unlock();
  }
  for (int w = 0; w < n; w++) {
    EventHotKeyID id = {'JARA', (UInt32)want[w].code};
    if (!want[w].ref && RegisterEventHotKey((UInt32)want[w].code, want[w].mods, id, GetEventDispatcherTarget(), 0, &want[w].ref) != noErr) continue;
    g_hot[kept++] = want[w];
  }
  g_nhot = kept;
}

static void poll_modifiers(void) {
  CGEventFlags flags = CGEventSourceFlagsState(kCGEventSourceStateCombinedSessionState);
  uint32_t keydowns = CGEventSourceCounterForEventType(kCGEventSourceStateCombinedSessionState, kCGEventKeyDown);
  int typed = keydowns != g_keydowns, fn_changed = 0;
  g_keydowns = keydowns;
  /* Arrow and F keys carry the Fn flag themselves. Then it appears together with a key press. */
  int fn = (flags & kCGEventFlagMaskSecondaryFn) != 0;
  if (fn && !g_fn_flag) g_fn_ignored = typed;
  g_fn_flag = fn;
  core_lock();
  int before = g_npressed;
  for (int pass = 0; pass < 2; pass++) { /* releases first, so a changed combination is never seen as a longer one */
    for (size_t i = 0; i < sizeof MODS / sizeof *MODS; i++) {
      const ModKey *m = &MODS[i];
      if (m->code == 179) continue; /* the same key as 63 */
      int down = m->code == 63 ? fn && !g_fn_ignored : mod_down(m, flags);
      if (m->name[0] == 'R' && !(flags & 0x207F)) down = 0; /* the side is unknown, so count the key once */
      if (down != pass || down == is_pressed(m->code)) continue;
      core_key(m->code, m->name, m->gen, 1, down);
      if (m->code == 63) fn_changed = 1;
    }
  }
  if (typed && before && before == g_npressed) {
    int active = 0, plain = 0;
    for (int b = 0; b < g_nbinds; b++) active |= g_binds[b].active;
    for (int i = 0; i < g_npressed; i++) plain |= !g_pressed[i].is_mod;
    if (active && !plain) { printf("{\"ev\":\"other\"}\n"); fflush(stdout); }
  }
  core_unlock();
  if (fn_changed) sync_hotkeys();
}

static OSStatus on_hotkey(EventHandlerCallRef next, EventRef event, void *info) {
  (void)next; (void)info;
  EventHotKeyID id;
  if (GetEventParameter(event, kEventParamDirectObject, typeEventHotKeyID, NULL, sizeof id, NULL, &id) != noErr) return eventNotHandledErr;
  int down = GetEventKind(event) == kEventHotKeyPressed;
  if (down) poll_modifiers();
  core_lock();
  const char *name = key_name((int)id.id);
  core_key((int)id.id, name, name, 0, down);
  core_unlock();
  return noErr;
}

static void use_hotkeys(int on) {
  if (on == (g_poll != nil)) return;
  static int installed = 0;
  if (on && !installed) {
    static const EventTypeSpec types[] = {{kEventClassKeyboard, kEventHotKeyPressed}, {kEventClassKeyboard, kEventHotKeyReleased}};
    installed = InstallEventHandler(GetEventDispatcherTarget(), on_hotkey, 2, types, NULL, NULL) == noErr;
  }
  if (on) {
    g_keydowns = CGEventSourceCounterForEventType(kCGEventSourceStateCombinedSessionState, kCGEventKeyDown);
    g_poll = [NSTimer timerWithTimeInterval:0.015 repeats:YES block:^(NSTimer *t) { (void)t; poll_modifiers(); }];
    [[NSRunLoop mainRunLoop] addTimer:g_poll forMode:NSRunLoopCommonModes];
  } else {
    [g_poll invalidate];
    g_poll = nil;
  }
  core_lock();
  core_release_all();
  core_unlock();
  sync_hotkeys();
}

static CGEventRef on_event(CGEventTapProxy proxy, CGEventType type, CGEventRef event, void *info) {
  (void)proxy; (void)info;
  if (type == kCGEventTapDisabledByTimeout || type == kCGEventTapDisabledByUserInput) {
    core_lock();
    core_release_all();
    core_unlock();
    if (g_tap && CFMachPortIsValid(g_tap)) {
      CGEventTapEnable(g_tap, true);
      if (CGEventTapIsEnabled(g_tap)) return event;
    }
    dispatch_async(dispatch_get_main_queue(), ^{
      drop_tap();
      sync_tap(0);
    });
    return event;
  }
  if (CGEventGetIntegerValueField(event, kCGEventSourceUserData) == JAR_TAG) return event;
  int code = (int)CGEventGetIntegerValueField(event, kCGKeyboardEventKeycode);
  int swallow = 0;
  core_lock();
  if (type == kCGEventFlagsChanged) {
    const ModKey *m = find_mod(code);
    if (m) core_key(code, m->name, m->gen, 1, mod_down(m, CGEventGetFlags(event)));
  } else {
    const char *n = key_name(code);
    swallow = core_key(code, n, n, 0, type == kCGEventKeyDown);
  }
  core_unlock();
  return swallow ? NULL : event;
}

static void emit_access(int ok) {
  printf("{\"ev\":\"access\",\"ok\":%s}\n", ok ? "true" : "false");
  fflush(stdout);
}

static void drop_tap(void) {
  if (!g_tap && !g_tap_src) return; /* keys held without the tap stay held */
  if (g_tap) {
    CGEventTapEnable(g_tap, false);
    CFMachPortInvalidate(g_tap);
    CFRelease(g_tap);
    g_tap = NULL;
  }
  if (g_tap_src) {
    CFRunLoopRemoveSource(CFRunLoopGetMain(), g_tap_src, kCFRunLoopCommonModes);
    CFRelease(g_tap_src);
    g_tap_src = NULL;
  }
  core_lock();
  core_release_all();
  core_unlock();
}

static int try_tap(void) {
  if (!AXIsProcessTrusted()) {
    drop_tap();
    return 0;
  }
  if (g_tap) {
    if (CFMachPortIsValid(g_tap)) {
      if (!CGEventTapIsEnabled(g_tap)) CGEventTapEnable(g_tap, true);
      if (CGEventTapIsEnabled(g_tap)) return 1;
    }
    drop_tap();
  }
  CGEventMask mask = CGEventMaskBit(kCGEventKeyDown) | CGEventMaskBit(kCGEventKeyUp) | CGEventMaskBit(kCGEventFlagsChanged);
  g_tap = CGEventTapCreate(kCGSessionEventTap, kCGHeadInsertEventTap, kCGEventTapOptionDefault, mask, on_event, NULL);
  if (!g_tap) return 0;
  g_tap_src = CFMachPortCreateRunLoopSource(NULL, g_tap, 0);
  if (!g_tap_src) { drop_tap(); return 0; }
  CFRunLoopAddSource(CFRunLoopGetMain(), g_tap_src, kCFRunLoopCommonModes);
  CGEventTapEnable(g_tap, true);
  if (!CFMachPortIsValid(g_tap) || !CGEventTapIsEnabled(g_tap)) { drop_tap(); return 0; }
  return 1;
}

static void sync_tap(int force_emit) {
  int now = try_tap();
  use_hotkeys(!now);
  if (force_emit || now != g_last_access) {
    g_last_access = now;
    emit_access(now);
  }
}

/* Asks the keyboard itself. In the state of the session, the Command of our last paste may still be down. */
static void wait_for_modifiers(void) {
  const CGEventFlags mods = kCGEventFlagMaskCommand | kCGEventFlagMaskControl | kCGEventFlagMaskAlternate | kCGEventFlagMaskShift;
  for (int i = 0; i < 60 && (CGEventSourceFlagsState(kCGEventSourceStateHIDSystemState) & mods); i++) usleep(15000);
}

static void tap_key(CGKeyCode code, CGEventFlags flags) {
  CGEventSourceRef src = CGEventSourceCreate(kCGEventSourceStatePrivate);
  for (int down = 1; down >= 0; down--) {
    CGEventRef e = CGEventCreateKeyboardEvent(src, code, down);
    CGEventSetFlags(e, flags);
    CGEventSetIntegerValueField(e, kCGEventSourceUserData, JAR_TAG);
    CGEventPost(kCGSessionEventTap, e);
    CFRelease(e);
    usleep(8000);
  }
  if (src) CFRelease(src);
}

/* ---- Clipboard-preserving insert ---- */

#define RESTORE_SECONDS 0.7 /* after an app has read the text, because some read it in several steps */
#define GIVE_UP_SECONDS 2.5 /* after the paste keys, if none has */

/* macOS asks the user before an app reads the clipboard on its own. Only read it when already allowed. */
static int may_read_clipboard(void) {
  if (@available(macOS 15.4, *)) {
    return [NSPasteboard generalPasteboard].accessBehavior == NSPasteboardAccessBehaviorAlwaysAllow;
  }
  return 1;
}

static NSArray<NSPasteboardItem *> *copy_clipboard(NSPasteboard *pb) {
  NSMutableArray *out = [NSMutableArray array];
  for (NSPasteboardItem *item in pb.pasteboardItems) {
    NSPasteboardItem *copy = [NSPasteboardItem new];
    for (NSPasteboardType type in item.types) {
      NSData *data = [item dataForType:type];
      if (data) [copy setData:data forType:type];
    }
    [out addObject:copy];
  }
  return out;
}

/* True when keyboard focus is clearly on something that does not take text. Many apps, such as those
   built with Electron, don't tell what has focus. Those get the text without a check. */
static int focus_rejects_text(void) {
  AXUIElementRef sys = AXUIElementCreateSystemWide();
  AXUIElementSetMessagingTimeout(sys, 0.25f); /* for all questions: a busy app must not hold up the dictation */
  CFTypeRef el = NULL, role = NULL, range = NULL;
  int rejects = 0;
  AXError err = AXUIElementCopyAttributeValue(sys, kAXFocusedUIElementAttribute, &el);
  if (err == kAXErrorSuccess && el) {
    AXUIElementCopyAttributeValue((AXUIElementRef)el, kAXRoleAttribute, &role);
    AXUIElementCopyAttributeValue((AXUIElementRef)el, kAXSelectedTextRangeAttribute, &range);
    NSSet *no = [NSSet setWithObjects:@"AXButton", @"AXList", @"AXOutline", @"AXTable", @"AXImage", @"AXMenuItem",
                 @"AXMenuBar", @"AXCheckBox", @"AXRadioButton", @"AXSlider", nil];
    rejects = !range && role && [no containsObject:(__bridge NSString *)role];
  }
  if (range) CFRelease(range);
  if (role) CFRelease(role);
  if (el) CFRelease(el);
  CFRelease(sys);
  return rejects;
}

static void emit_sent(BOOL focus) {
  printf("{\"ev\":\"sent\",\"ok\":true,\"focus\":%s}\n", focus ? "true" : "false");
  fflush(stdout);
}

/* The dictated text while it is on the clipboard. It is handed out only when an app asks for it, which tells when the
   paste has really happened: a busy app can take seconds, and must never get the user's old clipboard instead. */
@interface Offer : NSObject <NSPasteboardItemDataProvider>
@property(nonatomic, copy) NSString *text;
@property(nonatomic, copy) NSArray<NSPasteboardItem *> *saved; /* the user's clipboard */
@property(nonatomic) NSInteger count;                          /* the clipboard's change count with the text on it */
@property(nonatomic) BOOL pasted, read, answered;
@property(nonatomic, strong) NSTimer *timer;
@end

static Offer *g_offer = nil; /* used on the main thread only */

@implementation Offer
- (BOOL)onClipboard {
  return [NSPasteboard generalPasteboard].changeCount == self.count;
}

- (void)answer:(BOOL)focus {
  if (!self.answered) emit_sent(focus);
  self.answered = YES;
}

- (void)endAfter:(NSTimeInterval)seconds {
  [self.timer invalidate];
  self.timer = [NSTimer scheduledTimerWithTimeInterval:seconds repeats:NO block:^(NSTimer *t) { (void)t; [self end]; }];
}

- (void)pasteboard:(NSPasteboard *)pb item:(NSPasteboardItem *)item provideDataForType:(NSPasteboardType)type {
  (void)pb;
  [item setString:self.text forType:type];
  self.read = YES;
  if (!self.pasted) return; /* a clipboard manager was faster than the keys */
  [self answer:YES];
  [self endAfter:RESTORE_SECONDS];
}

- (void)keysFollow {
  self.pasted = YES;
  if (self.read) [self answer:YES];
  [self endAfter:GIVE_UP_SECONDS];
}

- (void)end {
  [self.timer invalidate];
  if (g_offer != self) return;
  g_offer = nil;
  BOOL ours = self.onClipboard;
  if (ours) {
    NSPasteboard *pb = [NSPasteboard generalPasteboard];
    [pb clearContents];
    if (!self.read) [pb setString:self.text forType:NSPasteboardTypeString]; /* nothing took it, so leave it to the user */
    else if (self.saved.count) [pb writeObjects:self.saved];
  }
  [self answer:self.read || !ours];
}
@end

static void insert_text(NSString *text, int restore) {
  __block Offer *offer = nil;
  int rejects = focus_rejects_text();
  if (rejects) restore = 0; /* leave the text on the clipboard, the paste goes nowhere */
  dispatch_sync(dispatch_get_main_queue(), ^{
    NSPasteboard *pb = [NSPasteboard generalPasteboard];
    BOOL pending = g_offer && g_offer.onClipboard; /* still the previous dictation, not the user's clipboard */
    NSArray *saved = !restore ? nil : pending ? g_offer.saved : may_read_clipboard() ? copy_clipboard(pb) : nil;
    [g_offer.timer invalidate];
    g_offer = nil;
    [pb clearContents];
    if (!saved) { [pb setString:text forType:NSPasteboardTypeString]; return; }
    offer = [Offer new];
    offer.text = text;
    offer.saved = saved;
    NSPasteboardItem *item = [NSPasteboardItem new];
    [item setDataProvider:offer forTypes:@[NSPasteboardTypeString]];
    [item setData:[NSData data] forType:@"org.nspasteboard.TransientType"];
    [pb writeObjects:@[item]];
    offer.count = pb.changeCount;
    g_offer = offer;
  });
  wait_for_modifiers();
  if (offer) dispatch_sync(dispatch_get_main_queue(), ^{ [offer keysFollow]; });
  tap_key(key_for('V', 9), kCGEventFlagMaskCommand);
  if (!offer) emit_sent(!rejects);
}

static void *read_commands(void *arg) {
  (void)arg;
  char *line = NULL;
  size_t cap = 0;
  while (getline(&line, &cap, stdin) > 0) {
    chomp(line);
    if (strncmp(line, "insert ", 7) == 0) {
      @autoreleasepool {
        NSData *data = strlen(line) > 9
          ? [[NSData alloc] initWithBase64EncodedString:[NSString stringWithUTF8String:line + 9] options:0] : nil;
        NSString *text = data ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : nil;
        if (text.length && AXIsProcessTrusted()) insert_text(text, line[7] == '1');
        else { printf("{\"ev\":\"sent\",\"ok\":false}\n"); fflush(stdout); }
      }
      continue;
    }
    if (core_command(line)) {
      if (strncmp(line, "sim", 3)) dispatch_async(dispatch_get_main_queue(), ^{ sync_hotkeys(); });
      continue;
    }
    if (strcmp(line, "enter") == 0) {
      int ok = AXIsProcessTrusted();
      if (ok) { wait_for_modifiers(); tap_key(36, 0); }
      printf("{\"ev\":\"sent\",\"ok\":%s}\n", ok ? "true" : "false");
      fflush(stdout);
    } else if (strcmp(line, "clipboard") == 0) {
      /* Triggers the one-time macOS clipboard prompt after the user asked for it in Settings. */
      dispatch_async(dispatch_get_main_queue(), ^{
        (void)[[NSPasteboard generalPasteboard] stringForType:NSPasteboardTypeString];
        printf("{\"ev\":\"clipboard\",\"ok\":%s}\n", may_read_clipboard() ? "true" : "false");
        fflush(stdout);
      });
    } else if (strcmp(line, "app") == 0) {
      dispatch_async(dispatch_get_main_queue(), ^{
        NSRunningApplication *a = [[NSWorkspace sharedWorkspace] frontmostApplication];
        emit_app(a.bundleIdentifier.UTF8String ?: "", a.localizedName.UTF8String ?: "");
      });
    } else if (strcmp(line, "trust") == 0) {
      dispatch_async(dispatch_get_main_queue(), ^{
        NSDictionary *o = @{(__bridge NSString *)kAXTrustedCheckOptionPrompt: @YES};
        (void)AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)o);
        sync_tap(1);
      });
    } else if (strcmp(line, "quit") == 0) {
      break;
    }
  }
  dispatch_sync(dispatch_get_main_queue(), ^{ [g_offer end]; });
  exit(0);
}

int main(void) {
  @autoreleasepool {
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
    read_layout(NULL, NULL, NULL, NULL, NULL);
    CFNotificationCenterAddObserver(CFNotificationCenterGetDistributedCenter(), NULL, read_layout,
                                    kTISNotifySelectedKeyboardInputSourceChanged, NULL, CFNotificationSuspensionBehaviorDeliverImmediately);
    g_last_access = try_tap();
    use_hotkeys(!g_last_access);
    printf("{\"ev\":\"ready\",\"access\":%s,\"keys\":true,\"clipboard\":%s}\n", g_last_access ? "true" : "false",
           may_read_clipboard() ? "true" : "false");
    fflush(stdout);
    NSNotificationCenter *ws = [[NSWorkspace sharedWorkspace] notificationCenter];
    void (^resetTap)(NSNotification *) = ^(NSNotification *n) {
      (void)n;
      drop_tap();
      sync_tap(0);
    };
    [ws addObserverForName:NSWorkspaceDidWakeNotification object:nil queue:[NSOperationQueue mainQueue] usingBlock:resetTap];
    [ws addObserverForName:NSWorkspaceSessionDidBecomeActiveNotification object:nil queue:[NSOperationQueue mainQueue] usingBlock:resetTap];
    [NSTimer scheduledTimerWithTimeInterval:1.5 repeats:YES block:^(NSTimer *t) {
      (void)t;
      sync_tap(0);
    }];
    pthread_t th;
    pthread_create(&th, NULL, read_commands, NULL);
    [NSApp run];
  }
  return 0;
}
