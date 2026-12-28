/**
 * Triggers on-demand revalidation of the storefront's tagged fetch caches
 * (feature 049; promoted to shared HTTP infrastructure in feature 066). It has
 * no module-specific content — it POSTs cache tags to the storefront's
 * revalidate endpoint — and four modules need it, so it lives here rather than
 * inside one of them (Principle I).
 *
 * Best-effort: a failed call is logged and swallowed so a config/custom-event
 * write never fails because the storefront is unreachable. Disabled (no-op)
 * when the base URL or secret is not configured.
 *
 * A call is bounded by a timeout (`timeoutMs`, default {@link DEFAULT_TIMEOUT_MS}), and
 * a non-2xx answer is a failure like a transport error (feature 163, security review M2;
 * R19C T271): a `401` from a `REVALIDATE_SECRET` the two sides do not share used to pass
 * in silence, leaving every tagged entry stale. The log names the status and the tags,
 * never the secret.
 *
 * Issue #112 — every content write revalidates, so a storefront that refuses them all
 * would put one warning per write into the log. A warning identical to one logged in
 * the last {@link WARNING_WINDOW_MS} — same storefront, same status, or a transport
 * failure again — is held and counted, and the next one logged after the window says
 * how many were held (`suppressed`). The record is shared by every instance, because
 * two compositions build a revalidator per call; a success clears it for that
 * storefront, so the next failure after a recovery is logged at once. Without a logger
 * of its own, the revalidator reports to the platform logger rather than to nothing.
 *
 * Issue #3014 — a storefront that accepts the connection but never answers used to make
 * every call wait out its own timeout, one after another, so a write sending a thousand
 * calls took minutes. A timeout now pauses that storefront for `pauseMs` (default
 * {@link DEFAULT_PAUSE_MS}): its calls return at once, unsent, until the pause ends, and
 * the first call after it tries again. The pause is kept per storefront base URL and
 * shared by every instance, like the warning record. The tags skipped during a pause are
 * not sent again: every tagged storefront fetch carries its own `revalidate` time, so
 * those pages refresh when it runs out. One warning per pause, written when it ends,
 * says so with the counts and a few example tags. A log line carries
 * {@link LOGGED_TAG_EXAMPLES} tags and the count, never a whole thousand-tag call.
 */
import { platformLogger } from '../kernel/logging.js';

/** How long one revalidation call may take before it is abandoned, unless `timeoutMs` says otherwise. */
const DEFAULT_TIMEOUT_MS = 5_000;

/** How long a storefront's calls are skipped after one of them timed out, unless `pauseMs` says otherwise. */
const DEFAULT_PAUSE_MS = 30_000;

/** How long a warning holds back its identical repeats. */
const WARNING_WINDOW_MS = 60_000;

/** How many tags a log line names; the rest is a count. */
const LOGGED_TAG_EXAMPLES = 5;

/** Per storefront and outcome: when it was last logged, and how many repeats were held since. */
const recentWarnings = new Map<string, { loggedAt: number; suppressed: number }>();

/** A storefront whose calls are skipped: the call that timed out, and what was skipped since. */
interface Pause {
  timer: ReturnType<typeof setTimeout>;
  tags: string[];
  skippedCalls: number;
  skippedTagCount: number;
  skippedTags: string[];
}

/** Per storefront base URL: the pause in force, if any. Process-wide, like {@link recentWarnings}. */
const pauses = new Map<string, Pause>();

/** Forget every held warning and every pause. Tests only: the records are process-wide by design. */
export function resetRevalidationWarnings(): void {
  recentWarnings.clear();
  for (const pause of pauses.values()) clearTimeout(pause.timer);
  pauses.clear();
}

/** The count and the first few tags, for a log line. */
function tagSummary(tags: readonly string[]): { tagCount: number; tags: string[] } {
  return { tagCount: tags.length, tags: tags.slice(0, LOGGED_TAG_EXAMPLES) };
}

export interface StorefrontRevalidatorOptions {
  baseUrl: string | undefined;
  secret: string | undefined;
  fetchFn?: typeof fetch;
  logger?: { warn: (obj: unknown, msg: string) => void };
  /** How long to wait for the storefront's answer; a caller may await the call. Default {@link DEFAULT_TIMEOUT_MS}. */
  timeoutMs?: number;
  /** How long a storefront's calls are skipped after one timed out. Default {@link DEFAULT_PAUSE_MS}. */
  pauseMs?: number;
  /** The clock the warning window is measured on. Default `Date.now`. */
  now?: () => number;
}

export class StorefrontRevalidator {
  private logger: StorefrontRevalidatorOptions['logger'];

  constructor(private readonly options: StorefrontRevalidatorOptions) {
    this.logger = options.logger;
  }

  /** Attach a logger once the Fastify app (and its `log`) exists. */
  setLogger(logger: NonNullable<StorefrontRevalidatorOptions['logger']>): void {
    this.logger = logger;
  }

  get enabled(): boolean {
    return !!this.options.baseUrl && !!this.options.secret;
  }

  async revalidate(tags: string[]): Promise<void> {
    if (!this.enabled || tags.length === 0) return;
    const pause = pauses.get(this.pauseKey);
    if (pause !== undefined) {
      pause.skippedCalls += 1;
      pause.skippedTagCount += tags.length;
      for (const tag of tags) {
        if (pause.skippedTags.length >= LOGGED_TAG_EXAMPLES) break;
        pause.skippedTags.push(tag);
      }
      return;
    }
    const fetchFn = this.options.fetchFn ?? globalThis.fetch;
    // A timer of our own rather than `AbortSignal.timeout`, so a timeout is told apart
    // from any other abort or transport failure — only a timeout pauses the storefront.
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new DOMException('The storefront did not answer in time', 'TimeoutError'));
    }, this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    try {
      const response = await fetchFn(`${this.options.baseUrl}/api/revalidate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-revalidate-secret': this.options.secret as string,
        },
        body: JSON.stringify({ tags }),
        signal: controller.signal,
      });
      if (response.ok) {
        this.recovered();
        return;
      }
      this.warn(
        String(response.status),
        { status: response.status, ...tagSummary(tags) },
        response.status === 401
          ? '[storefront-revalidate] refused: REVALIDATE_SECRET differs between the backend and the storefront'
          : '[storefront-revalidate] refused',
      );
    } catch (err) {
      if (timedOut) this.pause(tags);
      else this.warn('transport', { err, ...tagSummary(tags) }, '[storefront-revalidate] failed');
    } finally {
      clearTimeout(timer);
    }
  }

  private get pauseKey(): string {
    return this.options.baseUrl ?? '';
  }

  /**
   * Skip this storefront's calls for the pause, then write its one warning. A timeout that
   * lands while a pause is already in force (a call sent before it began) joins that pause.
   */
  private pause(tags: string[]): void {
    const key = this.pauseKey;
    if (pauses.has(key)) return;
    const pausedMs = this.options.pauseMs ?? DEFAULT_PAUSE_MS;
    const logger = this.logger;
    const timer = setTimeout(() => {
      const ended = pauses.get(key);
      pauses.delete(key);
      if (ended === undefined) return;
      (logger ?? platformLogger()).warn(
        {
          pausedMs,
          ...tagSummary(ended.tags),
          skippedCalls: ended.skippedCalls,
          skippedTagCount: ended.skippedTagCount,
          skippedTags: ended.skippedTags,
        },
        '[storefront-revalidate] timed out; calls to this storefront were skipped for the pause, and the pages they name refresh at their own cache time',
      );
    }, pausedMs);
    // A pause must not keep a process that is shutting down alive.
    timer.unref?.();
    pauses.set(key, { timer, tags, skippedCalls: 0, skippedTagCount: 0, skippedTags: [] });
  }

  private warn(outcome: string, obj: Record<string, unknown>, msg: string): void {
    const key = `${this.options.baseUrl ?? ''} ${outcome}`;
    const now = (this.options.now ?? Date.now)();
    const last = recentWarnings.get(key);
    if (last !== undefined && now - last.loggedAt < WARNING_WINDOW_MS) {
      last.suppressed += 1;
      return;
    }
    recentWarnings.set(key, { loggedAt: now, suppressed: 0 });
    const suppressed = last?.suppressed ?? 0;
    (this.logger ?? platformLogger()).warn(suppressed > 0 ? { ...obj, suppressed } : obj, msg);
  }

  private recovered(): void {
    const prefix = `${this.options.baseUrl ?? ''} `;
    for (const key of recentWarnings.keys()) {
      if (key.startsWith(prefix)) recentWarnings.delete(key);
    }
  }
}
