export const PRODUCTION_COORDINATOR = 'https://jar-compute.34.185.152.115.sslip.io';
/** The public API. JAR Hypo and JAR Hyper run only there. */
export const PUBLIC_API = 'https://api.jar-medical.tech';

// Plain HTTP is only supported for a local development coordinator.
export function parseCoordinatorUrl(value) {
  const url = new URL(value);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash ||
      (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) {
    throw new Error('Use an HTTPS coordinator URL or a local development address.');
  }
  return url.href.replace(/\/+$/, '');
}
