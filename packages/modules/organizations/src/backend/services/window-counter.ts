import { DEFAULT_STORE_DEADLINE_MS, type PlatformLogger } from '@endora-commerce/platform/kernel';

/**
 * A count per key in a fixed window, kept in Redis so that every API process of
 * a deployment spends the **same** budget.
 *
 * One script increments the counter, sets its expiry when the increment created
 * it, and answers the count with the seconds left, so a counter never exists
 * without an expiry whatever happens to the caller in between. The window
 * starts at the key's first count.
 *
 * The host's Redis client waits for a lost connection to come back rather than
 * failing a command, so the wait is bounded by the platform's store deadline
 * (`DEFAULT_STORE_DEADLINE_MS`, the one its authentication throttle uses); a
 * command still outstanding then is abandoned. No answer is `null`, logged
 * here; what it means is the caller's to decide.
 */

/**
 * KEYS[1] the counter, ARGV[1] the window in seconds. Answers
 * `{ count, secondsLeft }`. A counter found without an expiry is given one.
 */
const TAKE_SCRIPT = `
local used = redis.call('INCR', KEYS[1])
if used == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
local left = redis.call('TTL', KEYS[1])
if left < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
  left = tonumber(ARGV[1])
end
return { used, left }
`;

/** The one Redis command the counter uses, as ioredis declares it. */
export interface WindowCounterStore {
  eval(script: string, numberOfKeys: number, ...keysAndArguments: string[]): Promise<unknown>;
}

export interface WindowCounterOptions {
  readonly redis: WindowCounterStore;
  readonly log: PlatformLogger;
  /** What a log line calls the limit: `<label>: the counter store failed`. */
  readonly label: string;
  /** How long the count may take before it is given up. */
  readonly storeDeadlineMs?: number;
}

export class WindowCounter {
  constructor(private readonly options: WindowCounterOptions) {}

  /** The count after this one, or `null` when Redis did not give one. `subject` is what a log line names. */
  async count(key: string, windowSeconds: number, subject: object): Promise<{ used: number; secondsLeft: number } | null> {
    const { redis, log, label } = this.options;
    const deadlineMs = this.options.storeDeadlineMs ?? DEFAULT_STORE_DEADLINE_MS;
    const command = redis.eval(TAKE_SCRIPT, 1, key, String(windowSeconds));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<'deadline'>((resolve) => {
      timer = setTimeout(() => resolve('deadline'), deadlineMs);
    });
    let outcome: unknown;
    try {
      outcome = await Promise.race([command, deadline]);
    } catch (error) {
      log.error({ err: error, ...subject }, `${label}: the counter store failed`);
      return null;
    } finally {
      clearTimeout(timer);
    }
    if (outcome === 'deadline') {
      // The abandoned command must not become an unhandled rejection later.
      command.catch(() => undefined);
      log.error({ deadlineMs, ...subject }, `${label}: the counter store did not answer in time`);
      return null;
    }
    const parsed = parseAnswer(outcome);
    if (parsed === null) log.error({ ...subject }, `${label}: the counter store answered something unreadable`);
    return parsed;
  }
}

function parseAnswer(raw: unknown): { used: number; secondsLeft: number } | null {
  if (!Array.isArray(raw) || raw.length !== 2) return null;
  const [used, secondsLeft] = raw.map(Number) as [number, number];
  if (!Number.isInteger(used) || used < 1 || !Number.isFinite(secondsLeft)) return null;
  return { used, secondsLeft };
}
