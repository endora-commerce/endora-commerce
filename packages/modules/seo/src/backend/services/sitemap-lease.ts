import type { Redis } from 'ioredis';

/**
 * One builder per channel: a Redis lease, extended by a heartbeat and trusted for the TTL less one
 * beat after the last confirmed extend (`search`'s index sync lease, per channel).
 */
export const SITEMAP_LEASE_TTL_MS = 60_000;
export const SITEMAP_LEASE_HEARTBEAT_MS = 15_000;
export const SITEMAP_LEASE_TRUST_MS = SITEMAP_LEASE_TTL_MS - SITEMAP_LEASE_HEARTBEAT_MS;
export const SITEMAP_LEASE_KEY_PREFIX = 'seo:sitemap:lease:';

export interface SitemapLeaseStore {
  acquire(channelId: string, token: string): Promise<boolean>;
  /** Whether the token still holds the lease. */
  extend(channelId: string, token: string): Promise<boolean>;
  release(channelId: string, token: string): Promise<void>;
}

const EXTEND_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('PEXPIRE', KEYS[1], ARGV[2])
end
return 0
`;

const RELEASE_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

export function createRedisSitemapLeaseStore(redis: Redis, keyPrefix = SITEMAP_LEASE_KEY_PREFIX): SitemapLeaseStore {
  return {
    async acquire(channelId, token) {
      return (await redis.set(`${keyPrefix}${channelId}`, token, 'PX', SITEMAP_LEASE_TTL_MS, 'NX')) === 'OK';
    },
    async extend(channelId, token) {
      return Number(await redis.eval(EXTEND_SCRIPT, 1, `${keyPrefix}${channelId}`, token, String(SITEMAP_LEASE_TTL_MS))) === 1;
    },
    async release(channelId, token) {
      await redis.eval(RELEASE_SCRIPT, 1, `${keyPrefix}${channelId}`, token);
    },
  };
}
