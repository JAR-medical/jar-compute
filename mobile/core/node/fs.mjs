/** Files on the phone, as far as app/voice/store.mjs needs them. Recordings are passed around as { path }. */
import host from '../host.mjs';

const missing = (path) => Object.assign(new Error(`No such file: ${path}`), { code: 'ENOENT' });
const done = (ok, path) => { if (!ok) throw new Error(`Can’t write ${path}. Is the storage full?`); };

export default {
  mkdirSync: (path) => host.makeFolder(path),
  readdirSync: (path) => JSON.parse(host.list(path)),
  readFileSync(path, encoding) {
    if (!host.exists(path)) throw missing(path);
    return encoding ? host.read(path) : { path };
  },
  writeFileSync(path, data) {
    if (typeof data === 'string') done(host.write(path, data), path);
    else if (data.path !== path) done(host.move(data.path, path), path);
  },
  renameSync: (from, to) => done(host.move(from, to), to),
  rmSync: (path) => host.remove(path),
};
