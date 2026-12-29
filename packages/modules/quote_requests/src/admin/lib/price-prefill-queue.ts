/**
 * The agreed-price prefill queue of **Create quote request** (feature 145,
 * research R-11).
 *
 * Each line asks one question — "what does this customer pay for this product at
 * this quantity?" — and the answer is applied only while it is still the line's
 * question. Questions are keyed by the line (`key`), not by its product: one
 * product may be on several lines (feature 159, research N-31), each asking at
 * its own quantity. Asking again for a line supersedes its earlier question, and
 * `forget` (the line was removed) drops it; a superseded or dropped answer is
 * discarded whenever it arrives, so the order in which answers come back does
 * not matter. Staleness is decided by the identity of the request, not by its
 * key: a line removed and added back with the same quantity and customer is a
 * new question, and the answer to the old one must not land on it.
 *
 * At most `maxInFlight` questions are asked at once, so a 200-product add does
 * not fire 200 simultaneous requests. A question superseded while still waiting
 * is never sent.
 *
 * **A failed question is not "no price"** (issue #3742). A rate-limit refusal
 * (`429`), a server fault (`5xx`) or a network failure is asked again, as the
 * same question — so a retry is superseded, forgotten and disposed of exactly as
 * the first attempt was. A `429` names its pause in `Retry-After` (seconds or an
 * HTTP date); the limiter's budget is shared by every request the page makes, so
 * that pause holds the whole queue, not only the refused line. Without a readable
 * `Retry-After` the pause doubles from {@link PRICE_PREFILL_RATE_LIMIT_FALLBACK_MS};
 * a server fault or a network failure waits a doubling
 * {@link PRICE_PREFILL_RETRY_BASE_MS} and holds only its own line. After
 * {@link PRICE_PREFILL_MAX_RETRIES} retries, or at once on any other refusal (a
 * `4xx` asks the same question no better the second time), `onFailure` reports
 * the line, which the page says and offers to try again.
 *
 * Pure on purpose: the page injects `fetch` (over
 * `POST /api/v1/admin/price-books/resolve`) and `onResult` (which must
 * itself refuse to overwrite a hand-typed price — the operator may type one
 * while its question is in flight).
 */

export const PRICE_PREFILL_MAX_IN_FLIGHT = 4;

/**
 * Retries of one question before its line is reported failed. The backend's limit is a
 * fixed one-minute window, so one retry after `Retry-After` normally lands in a fresh one;
 * the further retries cover a window the page's other requests (a second large add) refill.
 * Four is also the count at which the fallback pauses (5 + 10 + 20 + 40 s) outlast a whole
 * window when no `Retry-After` can be read.
 */
export const PRICE_PREFILL_MAX_RETRIES = 4;
/** A server fault's or a network failure's first pause; doubled on every further retry. */
export const PRICE_PREFILL_RETRY_BASE_MS = 1_000;
/** A `429`'s first pause when it carries no readable `Retry-After`; doubled on every further retry. */
export const PRICE_PREFILL_RATE_LIMIT_FALLBACK_MS = 5_000;
/** A `Retry-After` is taken within these bounds: never at once, never longer than two windows. */
const RETRY_AFTER_MIN_MS = 1_000;
const RETRY_AFTER_MAX_MS = 120_000;

export interface PricePrefillRequest {
  /** The line asking — the handle `onResult` and `forget` use. */
  key: string;
  productId: string;
  quantity: number;
  customerId: string;
  organizationId: string;
  /** Feature 163 — the channel the request is raised on; absent, the resolver's default. */
  salesChannelId?: string | undefined;
}

/** How a failed question is treated: given up, or asked again after a pause. */
export type PricePrefillFailure =
  | { retry: false }
  | {
      retry: true;
      /** A `429`: the pause holds every question, the server's budget being shared. */
      rateLimited: boolean;
      /** The pause the answer asked for (`Retry-After`), or `null` for the backoff. */
      retryAfterMs: number | null;
    };

export interface PricePrefillQueueOptions {
  /** The resolved amount, or `null` when no price resolves. A rejection is a failure, see `classify`. */
  fetch: (request: PricePrefillRequest) => Promise<string | null>;
  /** Called with the answer to a line's current question only, by the line's `key`. */
  onResult: (key: string, amount: string | null) => void;
  /** Called when a line's current question failed for good: retries spent, or not retryable. */
  onFailure?: ((key: string) => void) | undefined;
  /** How a rejection of `fetch` is treated; {@link classifyPricePrefillError} by default. */
  classify?: ((error: unknown) => PricePrefillFailure) | undefined;
  maxInFlight?: number | undefined;
}

export interface PricePrefillQueue {
  /** Ask (again) for a line's price; supersedes any earlier question of that line. */
  request: (request: PricePrefillRequest) => void;
  /** The line is gone: its question, waiting, in flight or waiting to be retried, is dropped. */
  forget: (key: string) => void;
  /** Stop: nothing waiting is sent, no retry is made and no answer is applied. */
  dispose: () => void;
}

/**
 * `Retry-After` as milliseconds from now — delta-seconds or an HTTP date — or `null` when
 * absent or unreadable. Clamped to [1 s, 120 s].
 */
export function parseRetryAfter(value: string | null | undefined, now: number = Date.now()): number | null {
  if (value === null || value === undefined) return null;
  const text = value.trim();
  if (text === '') return null;
  let ms: number;
  if (/^\d+$/.test(text)) {
    ms = Number(text) * 1_000;
  } else {
    const at = Date.parse(text);
    if (Number.isNaN(at)) return null;
    ms = at - now;
  }
  return Math.min(RETRY_AFTER_MAX_MS, Math.max(RETRY_AFTER_MIN_MS, ms));
}

/**
 * The default reading of a failed `fetch`: an error with an HTTP `status` (the admin kit's
 * `ApiError`) is retried on `429` — after its `Retry-After`, read from its `headers` — and on
 * `5xx`, and given up on any other status; an error with no status is a network failure and
 * is retried.
 */
export function classifyPricePrefillError(error: unknown): PricePrefillFailure {
  const status = typeof error === 'object' && error !== null ? (error as { status?: unknown }).status : undefined;
  if (typeof status !== 'number' || status === 0) return { retry: true, rateLimited: false, retryAfterMs: null };
  if (status === 429) {
    const headers = (error as { headers?: unknown }).headers;
    const value = headers instanceof Headers ? headers.get('retry-after') : null;
    return { retry: true, rateLimited: true, retryAfterMs: parseRetryAfter(value) };
  }
  if (status >= 500) return { retry: true, rateLimited: false, retryAfterMs: null };
  return { retry: false };
}

interface Ticket {
  request: PricePrefillRequest;
  /** Retries made so far. */
  retries: number;
}

export function createPricePrefillQueue(options: PricePrefillQueueOptions): PricePrefillQueue {
  const maxInFlight = options.maxInFlight ?? PRICE_PREFILL_MAX_IN_FLIGHT;
  const classify = options.classify ?? classifyPricePrefillError;
  /** The current question per line — the only one whose answer is applied. */
  const latest = new Map<string, Ticket>();
  const waiting: Ticket[] = [];
  /** Timers of retries waiting out their pause, and of the queue's own pause. */
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let inFlight = 0;
  let disposed = false;
  /** Until when nothing is sent: a `429` paused the whole queue. */
  let pausedUntil = 0;
  let pauseTimer: ReturnType<typeof setTimeout> | null = null;

  const isCurrent = (ticket: Ticket): boolean => latest.get(ticket.request.key) === ticket;

  const later = (ms: number, run: () => void): ReturnType<typeof setTimeout> => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      run();
    }, ms);
    timers.add(timer);
    return timer;
  };

  const settle = (ticket: Ticket, amount: string | null): void => {
    inFlight -= 1;
    if (!disposed && isCurrent(ticket)) {
      latest.delete(ticket.request.key);
      options.onResult(ticket.request.key, amount);
    }
    pump();
  };

  const fail = (ticket: Ticket, error: unknown): void => {
    inFlight -= 1;
    if (disposed) return;
    if (isCurrent(ticket)) {
      const failure = classify(error);
      if (failure.retry && ticket.retries < PRICE_PREFILL_MAX_RETRIES) {
        ticket.retries += 1;
        const backoff = (failure.rateLimited ? PRICE_PREFILL_RATE_LIMIT_FALLBACK_MS : PRICE_PREFILL_RETRY_BASE_MS) * 2 ** (ticket.retries - 1);
        const delay = failure.retryAfterMs ?? backoff;
        if (failure.rateLimited) pausedUntil = Math.max(pausedUntil, Date.now() + delay);
        later(delay, () => {
          // Asked again, removed or disposed while it waited: the retry is never sent.
          if (disposed || !isCurrent(ticket)) return;
          waiting.unshift(ticket);
          pump();
        });
      } else {
        latest.delete(ticket.request.key);
        options.onFailure?.(ticket.request.key);
      }
    }
    pump();
  };

  function pump(): void {
    if (disposed) return;
    const pause = pausedUntil - Date.now();
    if (pause > 0) {
      if (pauseTimer === null) {
        pauseTimer = later(pause, () => {
          pauseTimer = null;
          pump();
        });
      }
      return;
    }
    while (inFlight < maxInFlight && waiting.length > 0) {
      const ticket = waiting.shift()!;
      if (!isCurrent(ticket)) continue;
      inFlight += 1;
      options.fetch(ticket.request).then(
        (amount) => settle(ticket, amount),
        (error: unknown) => fail(ticket, error),
      );
    }
  }

  return {
    request(request) {
      if (disposed) return;
      const ticket: Ticket = { request: { ...request }, retries: 0 };
      latest.set(request.key, ticket);
      waiting.push(ticket);
      pump();
    },
    forget(key) {
      latest.delete(key);
    },
    dispose() {
      disposed = true;
      latest.clear();
      waiting.length = 0;
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      pauseTimer = null;
    },
  };
}
