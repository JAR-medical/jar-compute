import { build } from 'esbuild';
import { releasePublicKey, updateKey } from '../shared/update-feed.mjs';

const key = process.env.UPDATE_PUBLIC_KEY || '';
if (key) updateKey(key);
if (key && key !== releasePublicKey) throw new Error('Unexpected release key. Check key continuity before shipping.');
if (process.env.GITHUB_REF_TYPE === 'tag' && !key) throw new Error('Missing UPDATE_PUBLIC_KEY');
await build({
  entryPoints: ['app/updates.mjs'],
  outfile: 'app/updates.bundle.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
  define: { JAR_UPDATE_KEY: JSON.stringify(key) },
});
