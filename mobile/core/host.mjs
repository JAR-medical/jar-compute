/**
 * The contract between the shared code and the phone. iOS (app and keyboard) and Android each provide a global
 * `JarHost` with these functions. Paths are relative to the app's private folder.
 *
 *   read(path) -> text or null     write(path, text) -> bool     move(from, to) -> bool     remove(path)
 *   list(folder) -> JSON array     makeFolder(path)              exists(path) -> bool
 *   uuid() -> text                 getKey() -> text              setKey(text), the API key in the system's key store
 *   timer(id, ms)                  runs JarCore.timer(id) later
 *   ask(id, name, json)            starts something that takes time. The phone replies with JarCore.answer(id, error, json)
 *   emit(name, json)               tells the pages, the keyboard or the bubble that something changed
 */
const host = globalThis.JarHost;
export default host;

export const emit = (name, value = null) => host.emit(name, JSON.stringify(value));

let lastId = 0;
const waiting = new Map();

export function ask(name, arg = {}) {
  const id = ++lastId;
  const reply = new Promise((resolve, reject) => waiting.set(id, { resolve, reject }));
  host.ask(id, name, JSON.stringify(arg));
  return Object.assign(reply, { id });
}

export function answer(id, error, json) {
  const { resolve, reject } = waiting.get(id) || {};
  if (!waiting.delete(id)) return;
  if (error) reject(new Error(error));
  else resolve(json ? JSON.parse(json) : null);
}
