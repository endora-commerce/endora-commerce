/**
 * One read, its body included.
 *
 * The slowest healthy read known is 2.2 s, the last page of a 240,000-product listing
 * (`specs/221-numbered-pagination/plan.md`), whose statements the backend itself stops at 5 s. Ten
 * seconds is twice that stop, so a read cut off here was not going to be a normal answer.
 */
export const READ_TIMEOUT_MS = 10_000;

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

/**
 * What `read` answers, or {@link BackendReadTimeoutError} once `limitMs` have passed, when its request
 * is aborted as well.
 *
 * For a read whose late answer nobody could use: one made in the browser, and the opening of a file.
 * A read made while a page renders takes `withReadTimeout` (`read-timeout.ts`), which this module
 * must not import: it needs the server's request. **Reads only**: a write that was given up on might
 * still succeed.
 */
export async function withAbortAfter<T>(
  path: string,
  read: (signal: AbortSignal) => Promise<T>,
  limitMs: number = READ_TIMEOUT_MS,
): Promise<T> {
  const giveUp = new AbortController();
  const timer = setTimeout(() => giveUp.abort(new BackendReadTimeoutError(path)), limitMs);
  try {
    return await read(giveUp.signal);
  } catch (err) {
    throw giveUp.signal.aborted ? giveUp.signal.reason : err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Opens a file the caller streams. The limit covers the wait for the answer to begin, not the
 * download; a file that does not open in time is a `504`.
 */
export async function openFile(path: string, open: (signal: AbortSignal) => Promise<Response>): Promise<Response> {
  try {
    return await withAbortAfter(path, open);
  } catch (err) {
    if (err instanceof BackendReadTimeoutError) return new Response(null, { status: 504 });
    throw err;
  }
}
