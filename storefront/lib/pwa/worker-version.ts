/**
 * The service worker's address and the build version it carries (issue #4017).
 *
 * `public/service-worker.js` keys its caches by the `v` of its own address, and a browser installs a
 * new worker only when that address (or the file) changes, so each build registers it under its own
 * version. `takeover=1` tells a later worker that the pages this one controls let a newer worker take
 * them over without a reload: they offer a reload instead (`reload-on-update.ts`). Workers registered
 * before the fix have neither; their pages reload on a takeover.
 */
export const WORKER_PATH = '/service-worker.js';

/** The address `PwaRegister` registers the worker at, for the build `version`. */
export function workerRegistrationUrl(version: string): string {
  return `${WORKER_PATH}?v=${encodeURIComponent(version)}&takeover=1`;
}

/** The build version of a worker, from its script address; `v1` where the address names none. */
export function workerVersionOf(scriptUrl: string): string {
  return new URL(scriptUrl, 'http://localhost').searchParams.get('v') || 'v1';
}
