import { cache } from 'react';
import { headers } from 'next/headers';
import { unstable_rethrow } from 'next/navigation';

/**
 * How long the storefront waits for the backend before a page stops waiting (issue #2916).
 *
 * Both numbers are here and nowhere else, and neither is configurable: they say when a visitor is
 * better served by "try again" than by more waiting, which does not depend on the deployment.
 */

/**
 * One read, its body included.
 *
 * The slowest healthy read known is 2.2 s, the last page of a 240,000-product listing
 * (`specs/221-numbered-pagination/plan.md`), whose statements the backend itself stops at 5 s. Ten
 * seconds is twice that stop, so a read cut off here was not going to be a normal answer.
 */
export const READ_TIMEOUT_MS = 10_000;

/**
 * All reads of one page render together.
 *
 * A page makes some reads one after another; the product page has several optional ones. Each could
 * spend its own ten seconds, and the visitor would wait for the sum. From here on a read is refused
 * at once: an optional part is left out, as on any failed read, and a main read fails the page.
 */
export const PAGE_READS_TIMEOUT_MS = 20_000;

/**
 * A read that was given up on. Its name is the one `AbortSignal.timeout` rejects with, which
 * `errorSignals` (`backend-reachability.ts`) reads as a slow backend. It is deliberately no
 * `StorefrontApiError`: the backend answered nothing, so no caller may take it for a `404`.
 */
export class BackendReadTimeoutError extends Error {
  override readonly name = 'TimeoutError';

  constructor(path: string) {
    super(`[storefront] the backend did not answer ${path} in time`);
  }
}

interface PageReads {
  readonly startedAt: number;
  /** What this page has given up on already: not waited for a second time. */
  readonly givenUp: Set<string>;
}

const pages = new WeakMap<object, PageReads>();
const render = cache((): object => ({}));

/**
 * The reads of the page being rendered, or `null` outside a page render: a route handler such as
 * the sitemap makes many reads on purpose, and only the limit of one read applies to it.
 *
 * `cache` remembers only within a server render, which is what tells the two apart. The state itself
 * hangs on the request, because Next renders a failed page a second time, for its error document,
 * and that render reads the page's metadata again: without this the visitor would wait twice.
 */
async function pageReads(): Promise<PageReads | null> {
  const thisRender = render();
  if (render() !== thisRender) return null;
  let request = thisRender;
  try {
    request = await headers();
  } catch (err) {
    unstable_rethrow(err);
  }
  let reads = pages.get(request);
  if (reads === undefined) pages.set(request, (reads = { startedAt: Date.now(), givenUp: new Set() }));
  return reads;
}

/**
 * What `read` answers, or {@link BackendReadTimeoutError} once the limit is reached.
 *
 * The request is **not** aborted. Next shares identical requests within one render only while they
 * carry no `signal`, so passing one would send more requests to a backend that is already slow; and
 * a request left to finish still fills the Data Cache, which the visitor's next try then finds.
 * `Promise.race` listens to both promises, so the late failure of an abandoned read is handled.
 */
export async function withReadTimeout<T>(path: string, read: () => Promise<T>): Promise<T> {
  const page = await pageReads();
  const pageLeft = page === null ? Infinity : page.startedAt + PAGE_READS_TIMEOUT_MS - Date.now();
  if (pageLeft <= 0 || page?.givenUp.has(path)) throw new BackendReadTimeoutError(path);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      page?.givenUp.add(path);
      reject(new BackendReadTimeoutError(path));
    }, Math.min(READ_TIMEOUT_MS, pageLeft));
  });
  try {
    return await Promise.race([read(), limit]);
  } finally {
    clearTimeout(timer);
  }
}
