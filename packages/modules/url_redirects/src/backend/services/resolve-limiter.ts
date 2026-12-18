import { createHash } from 'node:crypto';
import { DEFAULT_STORE_DEADLINE_MS } from '@endora-commerce/platform/kernel';

/**
 * `specs/213-url-redirects/` T040a — the lazy resolve's limiter (`contracts/storefront-map.md`
 * §7.4; ruling OQ-6, re-review S1): token buckets in Redis, so every API process of a deployment
 * spends the same budget, keyed on the **visitor** — always the session bucket, and the visitor
 * address bucket when the address came from a trusted proxy's forwarded hop. A call proceeds only
 * when every bucket it names has room, and then spends one token from each.
 */

/** 60 requests a minute with a burst of 10 (OQ-6, confirmed 2026-12-17). */
export const URL_REDIRECT_RESOLVE_LIMIT = { burst: 10, perMinute: 60 } as const;

const KEY_PREFIX = 'url_redirects:rl:resolve:';
/** A bucket left alone this long is full again, so its key may go. */
const BUCKET_TTL_MS = 60_000;

export function resolveSessionBucket(sessionKey: string): string {
  return `${KEY_PREFIX}session:${createHash('sha256').update(sessionKey).digest('hex')}`;
}

export function resolveAddressBucket(address: string): string {
  return `${KEY_PREFIX}ip:${address}`;
}

/**
 * KEYS — the buckets; ARGV[1] capacity, ARGV[2] tokens per millisecond, ARGV[3] key TTL in ms.
 * Answers 1 when every bucket had room (one token taken from each), 0 when any was empty (nothing
 * taken). The clock is Redis's, so API processes need not agree on theirs.
 */
const TAKE_SCRIPT = `
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local capacity = tonumber(ARGV[1])
local rate = tonumber(ARGV[2])
local ttl = tonumber(ARGV[3])
local levels = {}
for i, key in ipairs(KEYS) do
  local state = redis.call('HMGET', key, 'tokens', 'ts')
  local tokens = tonumber(state[1])
  local ts = tonumber(state[2])
  if tokens == nil or ts == nil then
    tokens = capacity
    ts = now
  end
  tokens = math.min(capacity, tokens + math.max(0, now - ts) * rate)
  if tokens < 1 then
    return 0
  end
  levels[i] = tokens
end
for i, key in ipairs(KEYS) do
  redis.call('HSET', key, 'tokens', tostring(levels[i] - 1), 'ts', tostring(now))
  redis.call('PEXPIRE', key, ttl)
end
return 1
`;

/** The one Redis command the limiter uses, as ioredis declares it. */
export interface ResolveLimiterStore {
  eval(script: string, numberOfKeys: number, ...keysAndArguments: string[]): Promise<unknown>;
}

export interface ResolveLimiterOptions {
  readonly redis: ResolveLimiterStore;
  readonly log: { error(obj: object, msg: string): void };
  readonly storeDeadlineMs?: number;
}

export class ResolveLimiter {
  constructor(private readonly options: ResolveLimiterOptions) {}

  /**
   * Whether this call may proceed: one token from the session bucket and, when `forwardedAddress`
   * is given, from that address's bucket. `false` too when Redis did not answer in time — the
   * caller answers `none`, never an uncounted resolve.
   */
  async take(sessionKey: string, forwardedAddress: string | null): Promise<boolean> {
    const keys = [resolveSessionBucket(sessionKey), ...(forwardedAddress === null ? [] : [resolveAddressBucket(forwardedAddress)])];
    const command = this.options.redis.eval(
      TAKE_SCRIPT,
      keys.length,
      ...keys,
      String(URL_REDIRECT_RESOLVE_LIMIT.burst),
      String(URL_REDIRECT_RESOLVE_LIMIT.perMinute / 60_000),
      String(BUCKET_TTL_MS),
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<'deadline'>((resolve) => {
      timer = setTimeout(() => resolve('deadline'), this.options.storeDeadlineMs ?? DEFAULT_STORE_DEADLINE_MS);
    });
    try {
      const outcome = await Promise.race([command, deadline]);
      if (outcome === 'deadline') {
        command.catch(() => undefined);
        this.options.log.error({}, 'url_redirects: the resolve limiter store did not answer in time');
        return false;
      }
      // The script answers the integer 1 or 0; anything else is unreadable and refuses.
      return outcome === 1;
    } catch (err) {
      this.options.log.error({ err }, 'url_redirects: the resolve limiter store failed');
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
}
