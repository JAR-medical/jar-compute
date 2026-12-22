/* Windows voice helper: hold-to-talk shortcuts, clipboard-preserving paste, foreground app, output mute. */
#define COBJMACROS
#define WIN32_LEAN_AND_MEAN
#define _CRT_SECURE_NO_WARNINGS
#include <windows.h>
#include <objbase.h>
#include <mmdeviceapi.h>
#include <endpointvolume.h>
#include <stdlib.h>
#include "chord.h"

#define JAR_TAG ((ULONG_PTR)0x4A4152)
#define VK_UNASSIGNED 0xE8

static CRITICAL_SECTION g_cs;
static void core_lock(void) { EnterCriticalSection(&g_cs); }
static void core_unlock(void) { LeaveCriticalSection(&g_cs); }

static int key_is_down(int code) {
  if (code >= 100000) return 1; /* simulated */
  return (GetAsyncKeyState(code) & 0x8000) != 0;
}

static const char *key_name(int vk, const char **gen, int *mod) {
  static char buf[8];
  *mod = 1;
  switch (vk) {
    case VK_LCONTROL: *gen = "Ctrl"; return "LCtrl";
    case VK_RCONTROL: *gen = "Ctrl"; return "RCtrl";
    case VK_LMENU: *gen = "Alt"; return "LAlt";
    case VK_RMENU: *gen = "Alt"; return "RAlt";
    case VK_LSHIFT: *gen = "Shift"; return "LShift";
    case VK_RSHIFT: *gen = "Shift"; return "RShift";
    case VK_LWIN: *gen = "Meta"; return "LMeta";
    case VK_RWIN: *gen = "Meta"; return "RMeta";
  }
  *mod = 0;
  const char *n = "Other";
  if ((vk >= 'A' && vk <= 'Z') || (vk >= '0' && vk <= '9')) { buf[0] = (char)vk; buf[1] = 0; n = buf; }
  else if (vk >= VK_F1 && vk <= VK_F24) { sprintf(buf, "F%d", vk - VK_F1 + 1); n = buf; }
  else switch (vk) {
    case VK_SPACE: n = "Space"; break;
    case VK_ESCAPE: n = "Escape"; break;
    case VK_TAB: n = "Tab"; break;
    case VK_RETURN: n = "Enter"; break;
    case VK_BACK: n = "Backspace"; break;
    case VK_DELETE: n = "Delete"; break;
    case VK_CAPITAL: n = "CapsLock"; break;
    case VK_LEFT: n = "Left"; break;
    case VK_RIGHT: n = "Right"; break;
    case VK_UP: n = "Up"; break;
    case VK_DOWN: n = "Down"; break;
    case VK_HOME: n = "Home"; break;
    case VK_END: n = "End"; break;
    case VK_PRIOR: n = "PageUp"; break;
    case VK_NEXT: n = "PageDown"; break;
  }
  *gen = n;
  return n;
}

static void send_key(WORD vk, int down) {
  INPUT in;
  memset(&in, 0, sizeof in);
  in.type = INPUT_KEYBOARD;
  in.ki.wVk = vk;
  in.ki.dwFlags = down ? 0 : KEYEVENTF_KEYUP;
  in.ki.dwExtraInfo = JAR_TAG;
  SendInput(1, &in, sizeof in);
}

static LRESULT CALLBACK on_key(int n, WPARAM wp, LPARAM lp) {
  if (n != HC_ACTION) return CallNextHookEx(NULL, n, wp, lp);
  KBDLLHOOKSTRUCT *k = (KBDLLHOOKSTRUCT *)lp;
  if (k->dwExtraInfo == JAR_TAG) return CallNextHookEx(NULL, n, wp, lp);
  int down = wp == WM_KEYDOWN || wp == WM_SYSKEYDOWN, mod = 0, swallow, menus;
  const char *gen, *name = key_name((int)k->vkCode, &gen, &mod);
  core_lock();
  swallow = core_key((int)k->vkCode, name, gen, mod, down);
  menus = g_fired && (mod || g_npressed > 1);
  core_unlock();
  /* An app that sees only Alt opens its menu on release, and Win opens the Start menu. Another key prevents both. */
  if (menus) { send_key(VK_UNASSIGNED, 1); send_key(VK_UNASSIGNED, 0); }
  return swallow ? 1 : CallNextHookEx(NULL, n, wp, lp);
}

static void wait_for_modifiers(void) {
  for (int i = 0; i < 60; i++) {
    if (!((GetAsyncKeyState(VK_CONTROL) | GetAsyncKeyState(VK_MENU) | GetAsyncKeyState(VK_SHIFT) |
           GetAsyncKeyState(VK_LWIN) | GetAsyncKeyState(VK_RWIN)) & 0x8000)) return;
    Sleep(15);
  }
}

/* ---- Clipboard-preserving insert ----
   Has a thread of its own, because other programs can keep the clipboard waiting, but the keyboard must never wait. */

#define WM_JAR_INSERT (WM_APP + 1)
#define WM_JAR_KEYS (WM_APP + 2)
#define RESTORE_MS 700  /* after the app has read the text, because some read it in several steps */
#define GIVE_UP_MS 2500 /* after the paste keys, if none has */
#define MAX_CLIPS 48
#define MAX_CLIP_BYTES ((SIZE_T)64 * 1024 * 1024)

typedef struct { UINT format; HGLOBAL mem; } Clip;
typedef struct { const wchar_t *text; int restore; } Insert;
static HWND g_wnd;
static Clip g_clips[MAX_CLIPS]; /* the user's clipboard */
static int g_nclips = 0;
static wchar_t *g_text = NULL; /* the dictated text while it is on the clipboard and will be replaced by g_clips */
static int g_pasted, g_read, g_answered;

static void emit_sent(int ok, int focus) {
  printf("{\"ev\":\"sent\",\"ok\":%s,\"focus\":%s}\n", ok ? "true" : "false", focus ? "true" : "false");
  fflush(stdout);
}

static int open_clipboard(void) {
  for (int i = 0; i < 12; i++) {
    if (OpenClipboard(g_wnd)) return 1;
    Sleep(10);
  }
  return 0;
}

static HGLOBAL copy_mem(HGLOBAL src, SIZE_T bytes) {
  HGLOBAL dst = GlobalAlloc(GMEM_MOVEABLE, bytes);
  void *from = GlobalLock(src), *to = dst ? GlobalLock(dst) : NULL;
  if (from && to) memcpy(to, from, bytes);
  if (from) GlobalUnlock(src);
  if (to) GlobalUnlock(dst);
  if (!from || !to) { if (dst) GlobalFree(dst); return NULL; }
  return dst;
}

static void drop_saved(void) {
  for (int i = 0; i < g_nclips; i++) if (g_clips[i].mem) GlobalFree(g_clips[i].mem);
  g_nclips = 0;
}

/* Copies every memory-backed format. Bitmaps are kept through their CF_DIB form. */
static void save_clipboard(void) {
  SIZE_T total = 0;
  drop_saved();
  for (UINT f = EnumClipboardFormats(0); f && g_nclips < MAX_CLIPS; f = EnumClipboardFormats(f)) {
    if (f == CF_BITMAP || f == CF_METAFILEPICT || f == CF_PALETTE || f == CF_ENHMETAFILE ||
        (f >= 0x80 && f <= 0x8F) || (f >= CF_PRIVATEFIRST && f <= CF_GDIOBJLAST)) continue;
    HGLOBAL h = GetClipboardData(f);
    SIZE_T n = h ? GlobalSize(h) : 0;
    if (!n || total + n > MAX_CLIP_BYTES) continue;
    HGLOBAL copy = copy_mem(h, n);
    if (!copy) continue;
    total += n;
    g_clips[g_nclips].format = f;
    g_clips[g_nclips++].mem = copy;
  }
}

static void put_flag(const wchar_t *name) {
  HGLOBAL h = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, sizeof(DWORD));
  if (h && !SetClipboardData(RegisterClipboardFormatW(name), h)) GlobalFree(h);
}

static int put_unicode(const wchar_t *text) {
  SIZE_T bytes = (wcslen(text) + 1) * sizeof(wchar_t);
  HGLOBAL h = GlobalAlloc(GMEM_MOVEABLE, bytes);
  void *to = h ? GlobalLock(h) : NULL;
  if (to) {
    memcpy(to, text, bytes);
    GlobalUnlock(h);
    if (SetClipboardData(CF_UNICODETEXT, h)) return 1;
  }
  if (h) GlobalFree(h);
  return 0;
}

/* Returns 0 when it failed, 1 when the text is there to stay, 2 when the user's clipboard comes back after the paste. */
static int put_text(const Insert *in) {
  int pending = g_text && GetClipboardOwner() == g_wnd; /* still the previous dictation, not the user's clipboard */
  if (!open_clipboard()) return 0;
  KillTimer(g_wnd, 1);
  if (!in->restore) drop_saved();
  else if (!pending) save_clipboard();
  free(g_text);
  g_text = in->restore ? _wcsdup(in->text) : NULL;
  g_pasted = g_read = g_answered = 0;
  EmptyClipboard();
  int done = g_text ? 2 : put_unicode(in->text);
  if (g_text) {
    /* Only promise the text. Windows asks for it when an app reads it, which tells when the paste has really happened:
       a busy app can take seconds, and must never get the user's old clipboard instead. */
    SetClipboardData(CF_UNICODETEXT, NULL);
    put_flag(L"ExcludeClipboardContentFromMonitorProcessing"); /* keep it out of clipboard history and cloud sync */
    put_flag(L"CanIncludeInClipboardHistory");
    put_flag(L"CanUploadToCloudClipboard");
    put_flag(L"Clipboard Viewer Ignore");
  }
  CloseClipboard();
  return done;
}

static void answer(int focus) {
  if (!g_answered) emit_sent(1, focus);
  g_answered = 1;
}

static void hand_over(void) {
  DWORD reader = 0, front = 0;
  HWND open = GetOpenClipboardWindow();
  if (open) GetWindowThreadProcessId(open, &reader);
  GetWindowThreadProcessId(GetForegroundWindow(), &front);
  put_unicode(g_text);
  g_read = 1;
  if (!g_pasted) return; /* a clipboard manager was faster than the keys */
  answer(1);
  SetTimer(g_wnd, 1, reader && reader != front ? GIVE_UP_MS : RESTORE_MS, NULL); /* another program may just be faster */
}

static void keys_follow(void) {
  g_pasted = 1;
  if (g_read) answer(1);
  SetTimer(g_wnd, 1, GIVE_UP_MS, NULL);
}

static void end_insert(void) {
  KillTimer(g_wnd, 1);
  if (!g_text) return;
  int ours = GetClipboardOwner() == g_wnd;
  answer(g_read || !ours);
  if (ours) {
    if (!open_clipboard()) { SetTimer(g_wnd, 1, 300, NULL); return; } /* another program is using it right now */
    EmptyClipboard();
    if (!g_read) put_unicode(g_text); /* nothing took it, so leave it to the user */
    else for (int i = 0; i < g_nclips; i++) if (SetClipboardData(g_clips[i].format, g_clips[i].mem)) g_clips[i].mem = NULL;
    CloseClipboard();
  }
  drop_saved();
  free(g_text);
  g_text = NULL;
}

static LRESULT CALLBACK on_message(HWND w, UINT m, WPARAM wp, LPARAM lp) {
  switch (m) {
    case WM_JAR_INSERT: return put_text((const Insert *)lp);
    case WM_JAR_KEYS: keys_follow(); return 0;
    case WM_RENDERFORMAT: if (g_text && wp == CF_UNICODETEXT) hand_over(); return 0;
    case WM_TIMER: end_insert(); return 0;
  }
  return DefWindowProcW(w, m, wp, lp);
}

static DWORD WINAPI run_clipboard(LPVOID ready) {
  MSG msg;
  WNDCLASSW wc;
  memset(&wc, 0, sizeof wc);
  wc.lpfnWndProc = on_message;
  wc.hInstance = GetModuleHandleW(NULL);
  wc.lpszClassName = L"JarVoiceHelper";
  RegisterClassW(&wc);
  g_wnd = CreateWindowExW(0, wc.lpszClassName, L"", 0, 0, 0, 0, 0, HWND_MESSAGE, NULL, wc.hInstance, NULL);
  SetEvent((HANDLE)ready);
  while (GetMessageW(&msg, NULL, 0, 0) > 0) DispatchMessageW(&msg);
  return 0;
}

static int from_base64(const char *in, char *out) {
  int bits = 0, n = 0;
  unsigned acc = 0;
  for (; *in && *in != '='; in++) {
    int v = *in >= 'A' && *in <= 'Z' ? *in - 'A' : *in >= 'a' && *in <= 'z' ? *in - 'a' + 26
          : *in >= '0' && *in <= '9' ? *in - '0' + 52 : *in == '+' ? 62 : *in == '/' ? 63 : -1;
    if (v < 0) continue;
    acc = (acc << 6) | (unsigned)v;
    bits += 6;
    if (bits >= 8) { bits -= 8; out[n++] = (char)((acc >> bits) & 0xFF); }
  }
  out[n] = 0;
  return n;
}

static void insert_text(const char *b64, int restore) {
  size_t cap = strlen(b64) + 4;
  char *utf8 = malloc(cap);
  wchar_t *wide = malloc(cap * sizeof(wchar_t));
  int done = 0;
  if (utf8 && wide && from_base64(b64, utf8) > 0 && MultiByteToWideChar(CP_UTF8, 0, utf8, -1, wide, (int)cap) > 0) {
    Insert in = {wide, restore};
    done = (int)SendMessageW(g_wnd, WM_JAR_INSERT, 0, (LPARAM)&in);
  }
  free(utf8);
  free(wide);
  if (done) {
    wait_for_modifiers();
    if (done == 2) SendMessageW(g_wnd, WM_JAR_KEYS, 0, 0);
    send_key(VK_CONTROL, 1);
    send_key('V', 1);
    send_key('V', 0);
    send_key(VK_CONTROL, 0);
  }
  if (done != 2) emit_sent(done, 1);
}

static void foreground_app(void) {
  char id[512] = "", name[512] = "";
  HWND w = GetForegroundWindow();
  DWORD pid = 0;
  if (w) GetWindowThreadProcessId(w, &pid);
  HANDLE p = pid ? OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid) : NULL;
  if (p) {
    wchar_t path[MAX_PATH * 2];
    DWORD len = MAX_PATH * 2;
    if (QueryFullProcessImageNameW(p, 0, path, &len)) {
      wchar_t *base = wcsrchr(path, L'\\');
      base = base ? base + 1 : path;
      WideCharToMultiByte(CP_UTF8, 0, base, -1, id, sizeof id, NULL, NULL);
      strcpy(name, id);
      char *dot = strrchr(name, '.');
      if (dot) *dot = 0;
    }
    CloseHandle(p);
  }
  emit_app(id, name);
}

/* The Windows SDK declares these for C but defines them nowhere. */
static const CLSID ENUMERATOR_CLASS = {0xBCDE0395, 0xE52F, 0x467C, {0x8E, 0x3D, 0xC4, 0x57, 0x92, 0x91, 0x69, 0x2E}};
static const IID ENUMERATOR_IID = {0xA95664D2, 0x9614, 0x4F35, {0xA7, 0x46, 0xDE, 0x8D, 0xB6, 0x36, 0x17, 0xE6}};
static const IID VOLUME_IID = {0x5CDF2C82, 0x841E, 0x4546, {0x97, 0x22, 0x0C, 0xF7, 0x40, 0x78, 0x22, 0x9A}};

/* Mutes or unmutes the default output. Reports the previous state so the app can restore it. */
static void set_mute(int on) {
  IMMDeviceEnumerator *en = NULL;
  IMMDevice *dev = NULL;
  IAudioEndpointVolume *vol = NULL;
  BOOL was = FALSE;
  int ok = 0;
  if (SUCCEEDED(CoCreateInstance(&ENUMERATOR_CLASS, NULL, CLSCTX_ALL, &ENUMERATOR_IID, (void **)&en)) &&
      SUCCEEDED(IMMDeviceEnumerator_GetDefaultAudioEndpoint(en, eRender, eConsole, &dev)) &&
      SUCCEEDED(IMMDevice_Activate(dev, &VOLUME_IID, CLSCTX_ALL, NULL, (void **)&vol))) {
    IAudioEndpointVolume_GetMute(vol, &was);
    ok = SUCCEEDED(IAudioEndpointVolume_SetMute(vol, on, NULL));
  }
  if (vol) IAudioEndpointVolume_Release(vol);
  if (dev) IMMDevice_Release(dev);
  if (en) IMMDeviceEnumerator_Release(en);
  printf("{\"ev\":\"mute\",\"ok\":%s,\"was\":%s}\n", ok ? "true" : "false", was ? "true" : "false");
  fflush(stdout);
}

static DWORD WINAPI read_commands(LPVOID arg) {
  static char line[512 * 1024];
  (void)arg;
  CoInitializeEx(NULL, COINIT_MULTITHREADED);
  while (fgets(line, sizeof line, stdin)) {
    int on = 0;
    chomp(line);
    if (strncmp(line, "insert ", 7) == 0) {
      if (strlen(line) > 9) insert_text(line + 9, line[7] == '1');
      else emit_sent(0, 1);
      continue;
    }
    if (core_command(line)) continue;
    if (strcmp(line, "enter") == 0) {
      wait_for_modifiers();
      send_key(VK_RETURN, 1);
      send_key(VK_RETURN, 0);
      emit_sent(1, 1);
    } else if (strcmp(line, "app") == 0) {
      foreground_app();
    } else if (sscanf(line, "mute %d", &on) == 1) {
      set_mute(on);
    } else if (strcmp(line, "quit") == 0) {
      break;
    }
  }
  SendMessageW(g_wnd, WM_TIMER, 1, 0); /* put the user's clipboard back before leaving */
  ExitProcess(0);
}

int main(void) {
  MSG msg;
  HANDLE ready = CreateEventW(NULL, FALSE, FALSE, NULL);
  InitializeCriticalSection(&g_cs);
  CreateThread(NULL, 0, run_clipboard, ready, 0, NULL);
  WaitForSingleObject(ready, INFINITE);
  HHOOK hook = SetWindowsHookExW(WH_KEYBOARD_LL, on_key, GetModuleHandleW(NULL), 0);
  printf("{\"ev\":\"ready\",\"access\":%s,\"keys\":%s,\"clipboard\":true}\n", hook ? "true" : "false", hook ? "true" : "false");
  fflush(stdout);
  CreateThread(NULL, 0, read_commands, NULL, 0, NULL);
  while (GetMessageW(&msg, NULL, 0, 0) > 0) DispatchMessageW(&msg);
  return 0;
}
