/* Loaded into the app itself. Electron asks for a panel that doesn't activate its app, but the window server never
   hears of it, so a click on the dictation bar brought JAR Auris to the front. This tells the window server. */
#import <Cocoa/Cocoa.h>

/* The few parts of Node-API that are needed, so that building takes no headers. */
typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_callback_info__ *napi_callback_info;
typedef napi_value (*napi_callback)(napi_env, napi_callback_info);
extern int napi_get_cb_info(napi_env, napi_callback_info, size_t *, napi_value *, napi_value *, void **);
extern int napi_get_buffer_info(napi_env, napi_value, void **, size_t *);
extern int napi_get_boolean(napi_env, bool, napi_value *);
extern int napi_create_function(napi_env, const char *, size_t, napi_callback, void *, napi_value *);

@interface NSWindow (JARPanel)
- (void)_setPreventsActivation:(BOOL)on;
@end

/* keepInBackground(window.getNativeWindowHandle()) returns false if this macOS can't do it. */
static napi_value keep_in_background(napi_env env, napi_callback_info info) {
  size_t count = 1, size = 0;
  napi_value arg = NULL, result = NULL;
  void *data = NULL;
  bool ok = false;
  if (napi_get_cb_info(env, info, &count, &arg, NULL, NULL) == 0 && count >= 1 &&
      napi_get_buffer_info(env, arg, &data, &size) == 0 && size == sizeof(void *)) {
    NSWindow *window = [(__bridge NSView *)*(void **)data window];
    if ([window respondsToSelector:@selector(_setPreventsActivation:)]) {
      [window _setPreventsActivation:YES];
      ok = true;
    }
  }
  napi_get_boolean(env, ok, &result);
  return result;
}

__attribute__((visibility("default"))) napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  (void)exports;
  napi_value fn = NULL;
  napi_create_function(env, "keepInBackground", 16, keep_in_background, NULL, &fn);
  return fn;
}
