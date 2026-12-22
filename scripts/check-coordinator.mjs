import { PRODUCTION_COORDINATOR } from '../app/access.mjs';
import { PINNED_PUBLIC_KEY_PEM } from '../shared/trusted-public-key.mjs';
import { createPublicKey } from 'node:crypto';

const get = async (path) => fetch(PRODUCTION_COORDINATOR + path, {
  redirect: 'error', signal: AbortSignal.timeout(15000), cache: 'no-store',
});
const health = await get('/health');
if (!health.ok || (await health.json()).workerLogin !== 1) {
  throw new Error('Production coordinator does not advertise JAR Medical worker login v1');
}
const key = await get('/v1/public-key');
if (!key.ok || !createPublicKey((await key.json()).publicKeyPem).equals(createPublicKey(PINNED_PUBLIC_KEY_PEM))) {
  throw new Error('Production coordinator public key does not match the client');
}
for (const path of ['/v1/compute/module', '/v1/compute/access', '/v1/stats', '/v1/capacity']) {
  if ((await get(path)).status !== 401) throw new Error('Expected authenticated route ' + path);
}
console.log('Production worker login protocol, key and authenticated routes verified.');
