/** Bundles the shared code and the pages for the phone apps into mobile/www. `--check` only compares. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const at = (...parts) => path.join(here, ...parts);
const common = { bundle: true, write: false, format: 'iife', charset: 'utf8', legalComments: 'none', target: ['safari17', 'chrome109'], outdir: at('www') };

export async function bundle() {
  const results = await Promise.all([
    build({
      ...common, entryPoints: [at('core', 'core.mjs')], platform: 'neutral', inject: [at('core', 'web.mjs')],
      alias: Object.fromEntries(['fs', 'path', 'crypto', 'events'].map((m) => [`node:${m}`, at('core', 'node', `${m}.mjs`)])),
    }),
    build({ ...common, entryPoints: [at('ui', 'phone.js'), at('ui', 'phone.css')], loader: { '.png': 'dataurl', '.woff2': 'dataurl' } }),
  ]);
  const files = Object.fromEntries(results.flatMap((r) => r.outputFiles).map((f) => [path.basename(f.path), f.text]));
  return { ...files, 'index.html': fs.readFileSync(at('ui', 'index.html'), 'utf8') };
}

/** Names of the files in mobile/www that don't fit the source any more. Git on Windows may have changed the line ends. */
export async function outdated() {
  const plain = (text) => text.replaceAll('\r\n', '\n');
  return Object.entries(await bundle()).filter(([name, text]) => !fs.existsSync(at('www', name)) || plain(fs.readFileSync(at('www', name), 'utf8')) !== plain(text)).map(([name]) => name);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const old = await outdated();
    if (old.length) throw new Error(`Run "npm run build:mobile". Out of date: ${old.join(', ')}`);
  } else {
    fs.mkdirSync(at('www'), { recursive: true });
    for (const [name, text] of Object.entries(await bundle())) fs.writeFileSync(at('www', name), text);
  }
}
