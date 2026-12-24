/** Gives the shared pages the same `jarVoice` as on computers. The calls are answered by pageCalls in ../core/core.mjs. */
const CALLS = ['state', 'history', 'status', 'models', 'settings', 'signIn', 'useKey', 'signOut', 'save', 'remove', 'entry', 'clearHistory', 'export', 'dashboard', 'addWords', 'copy', 'exportNote', 'exportNotes', 'backup', 'restore', 'permission', 'refresh', 'dictate', 'openPortal', 'answer'];
const listeners = {};
const waiting = new Map();
let lastId = 0;

function call(name, arg = {}) {
  return new Promise((resolve) => {
    waiting.set(++lastId, resolve);
    const json = JSON.stringify(arg);
    const ios = window.webkit?.messageHandlers?.jar;
    if (ios) ios.postMessage({ id: lastId, name, json });
    else window.JarPhone.call(lastId, name, json);
  });
}

window.jarVoice = {
  ...Object.fromEntries(CALLS.map((name) => [name, (arg) => call(name, arg)])),
  on(event, fn) {
    (listeners[event] ??= new Set()).add(fn);
    return () => listeners[event].delete(fn);
  },
};
window.jarCompute = { openPortal: (section) => call('openPortal', { section }) };

/** The phone calls these. */
window.JarPage = {
  reply({ id, value }) {
    waiting.get(id)?.(value);
    waiting.delete(id);
  },
  event({ event, value }) {
    for (const fn of listeners[event] || []) fn(value);
  },
};
