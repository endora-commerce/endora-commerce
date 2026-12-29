import { PRICE_BOOK_MAX_RESOLVE_LINES } from '@endora-commerce/contracts';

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
 * **Questions travel in batches** (issue #3742, part 2). The questions asked within
 * {@link PRICE_PREFILL_BATCH_WINDOW_MS} of each other — one *Add 200* confirm, a
 * customer change re-asking every line — go out as one call of the many-line price
 * explanation, at most {@link PRICE_PREFILL_MAX_LINES} lines per call and only lines of
 * one buyer (customer, Organization and channel) in a call. At most `maxInFlight` calls
 * are in flight at once; questions asked meanwhile wait, and go out together once a
 * call settles. A 1,000-line quote is five calls where it was a thousand. A question
 * superseded or forgotten while still waiting is never sent. The answers of a call are
 * matched to its lines **by key, never by position**; a line the reply leaves out has
 * no price — it is answered, not failed.
 *
 * **A failed question is not "no price"** (issue #3742). A rate-limit refusal
 * (`429`), a server fault (`5xx`) or a network failure is asked again — **as a batch**:
 * the failed call is sent again with those of its lines whose question it still is, so
 * a retry is superseded, forgotten and disposed of exactly as the first attempt was,
 * and only those lines get its answer or its failure. A `429` names its pause in
 * `Retry-After` (seconds or an HTTP date); the limiter's budget is shared by every
 * request the page makes, so that pause holds the whole queue, not only the refused
 * call. Without a readable `Retry-After` the pause doubles from
 * {@link PRICE_PREFILL_RATE_LIMIT_FALLBACK_MS}; a server fault or a network failure
 * waits a doubling {@link PRICE_PREFILL_RETRY_BASE_MS} and holds only its own call.
 * After {@link PRICE_PREFILL_MAX_RETRIES} retries of a call, or at once on any other
 * refusal (a `4xx` asks the same question no better the second time), `onFailure`
 * reports each of its lines, which the page says and offers to try again.
 *
 * Pure on purpose: the page injects `fetch` (over
 * `POST /api/v1/admin/price-books/resolve`) and `onResult` (which must
 * itself refuse to overwrite a hand-typed price — the operator may type one
 * while its question is in flight).
 */

/** Calls in flight at once — as the quote detail page's `CUSTOMER_PRICE_CHUNKS_IN_FLIGHT` (issue #943). */
export const PRICE_PREFILL_MAX_IN_FLIGHT = 2;

/** Lines per call: as many as the price explanation takes. */
export const PRICE_PREFILL_MAX_LINES = PRICE_BOOK_MAX_RESOLVE_LINES;

/**
 * How long questions are gathered before a call goes out, so the lines of one add (asked in
 * one synchronous loop) and of adds landing a moment apart travel together.
 */
export const PRICE_PREFILL_BATCH_WINDOW_MS = 10;

/**
 * Retries of one call before its lines are reported failed. The backend's limit is a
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

/** Whose prices one call asks for: every line of a call shares its buyer. */
export interface PricePrefillBuyer {
  customerId: string;
  organizationId: string;
  salesChannelId?: string | undefined;
}

/** One call: a buyer and the lines asked for them, each under its line's key. */
export interface PricePrefillBatch {
  buyer: PricePrefillBuyer;
  lines: ReadonlyArray<{ key: string; productId: string; quantity: number }>;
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
  /**
   * The resolved amount of each line of the call, by line key; `null` or absent when no price
   * resolves. A rejection is a failure of every line of the call, see `classify`.
   */
  fetch: (batch: PricePrefillBatch) => Promise<ReadonlyMap<string, string | null>>;
  /** Called with the answer to a line's current question only, by the line's `key`. */
  onResult: (key: string, amount: string | null) => void;
  /** Called when a line's current question failed for good: retries spent, or not retryable. */
  onFailure?: ((key: string) => void) | undefined;
  /** How a rejection of `fetch` is treated; {@link classifyPricePrefillError} by default. */
  classify?: ((error: unknown) => PricePrefillFailure) | undefined;
  /** Calls in flight at once; {@link PRICE_PREFILL_MAX_IN_FLIGHT} by default. */
  maxInFlight?: number | undefined;
  /** Lines per call; {@link PRICE_PREFILL_MAX_LINES} by default. */
  maxLines?: number | undefined;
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
}

/** One call's lines; asked again as a whole on a retryable failure. */
interface Batch {
  buyer: PricePrefillBuyer;
  tickets: Ticket[];
  /** Retries made so far. */
  retries: number;
}

const buyerKeyOf = (request: PricePrefillRequest): string =>
  JSON.stringify([request.customerId, request.organizationId, request.salesChannelId ?? null]);

export function createPricePrefillQueue(options: PricePrefillQueueOptions): PricePrefillQueue {
  const maxInFlight = options.maxInFlight ?? PRICE_PREFILL_MAX_IN_FLIGHT;
  const maxLines = Math.max(1, options.maxLines ?? PRICE_PREFILL_MAX_LINES);
  const classify = options.classify ?? classifyPricePrefillError;
  /** The current question per line — the only one whose answer is applied. */
  const latest = new Map<string, Ticket>();
  /** Questions not yet sent, in the order asked. */
  let waiting: Ticket[] = [];
  /** Failed calls whose pause is over, sent before any new question. */
  const retries: Batch[] = [];
  /** Timers of the gathering window, of retries waiting out their pause, and of the queue's own pause. */
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let inFlight = 0;
  let disposed = false;
  /** Until when nothing is sent: a `429` paused the whole queue. */
  let pausedUntil = 0;
  let pauseTimer: ReturnType<typeof setTimeout> | null = null;
  let gatherTimer: ReturnType<typeof setTimeout> | null = null;

  const isCurrent = (ticket: Ticket): boolean => latest.get(ticket.request.key) === ticket;

  const later = (ms: number, run: () => void): ReturnType<typeof setTimeout> => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      run();
    }, ms);
    timers.add(timer);
    return timer;
  };

  const settle = (batch: Batch, answers: ReadonlyMap<string, string | null>): void => {
    inFlight -= 1;
    if (disposed) return;
    for (const ticket of batch.tickets) {
      if (!isCurrent(ticket)) continue;
      latest.delete(ticket.request.key);
      // By key only: a line the reply leaves out has no price.
      options.onResult(ticket.request.key, answers.get(ticket.request.key) ?? null);
    }
    pump();
  };

  const fail = (batch: Batch, error: unknown): void => {
    inFlight -= 1;
    if (disposed) return;
    const current = batch.tickets.filter(isCurrent);
    if (current.length > 0) {
      const failure = classify(error);
      if (failure.retry && batch.retries < PRICE_PREFILL_MAX_RETRIES) {
        batch.retries += 1;
        batch.tickets = current;
        const backoff = (failure.rateLimited ? PRICE_PREFILL_RATE_LIMIT_FALLBACK_MS : PRICE_PREFILL_RETRY_BASE_MS) * 2 ** (batch.retries - 1);
        const delay = failure.retryAfterMs ?? backoff;
        if (failure.rateLimited) pausedUntil = Math.max(pausedUntil, Date.now() + delay);
        later(delay, () => {
          if (disposed) return;
          retries.push(batch);
          pump();
        });
      } else {
        for (const ticket of current) {
          latest.delete(ticket.request.key);
          options.onFailure?.(ticket.request.key);
        }
      }
    }
    pump();
  };

  const send = (batch: Batch): void => {
    inFlight += 1;
    options
      .fetch({
        buyer: { ...batch.buyer },
        lines: batch.tickets.map((ticket) => ({
          key: ticket.request.key,
          productId: ticket.request.productId,
          quantity: ticket.request.quantity,
        })),
      })
      .then(
        (answers) => settle(batch, answers),
        (error: unknown) => fail(batch, error),
      );
  };

  /** The next call of new questions: the first waiting buyer's, up to `maxLines` lines. */
  const nextBatch = (): Batch | null => {
    waiting = waiting.filter(isCurrent);
    const first = waiting[0];
    if (first === undefined) return null;
    const buyerKey = buyerKeyOf(first.request);
    const taken: Ticket[] = [];
    const left: Ticket[] = [];
    for (const ticket of waiting) {
      if (taken.length < maxLines && buyerKeyOf(ticket.request) === buyerKey) taken.push(ticket);
      else left.push(ticket);
    }
    waiting = left;
    const { customerId, organizationId, salesChannelId } = first.request;
    return {
      buyer: { customerId, organizationId, ...(salesChannelId === undefined ? {} : { salesChannelId }) },
      tickets: taken,
      retries: 0,
    };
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
    while (inFlight < maxInFlight) {
      const retry = retries.shift();
      if (retry !== undefined) {
        // Asked again, removed or disposed while it waited: such lines are not sent again.
        retry.tickets = retry.tickets.filter(isCurrent);
        if (retry.tickets.length > 0) send(retry);
        continue;
      }
      const batch = nextBatch();
      if (batch === null) return;
      send(batch);
    }
  }

  return {
    request(request) {
      if (disposed) return;
      const ticket: Ticket = { request: { ...request } };
      latest.set(request.key, ticket);
      waiting.push(ticket);
      if (gatherTimer === null) {
        gatherTimer = later(PRICE_PREFILL_BATCH_WINDOW_MS, () => {
          gatherTimer = null;
          pump();
        });
      }
    },
    forget(key) {
      latest.delete(key);
    },
    dispose() {
      disposed = true;
      latest.clear();
      waiting = [];
      retries.length = 0;
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      pauseTimer = null;
      gatherTimer = null;
    },
  };
}
