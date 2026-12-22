import type { Redis } from 'ioredis';
import type { SitemapChange } from '@endora-commerce/contracts';
import type { PlatformLogger } from '@endora-commerce/platform/kernel';

/**
 * What changed and is not in the sitemap yet (`specs/217-sitemap-index/research.md` R-4): **marks**,
 * written by a source's `notify` and taken by the holder of the channel's lease, on the shape of
 * `search`'s index sync.
 *
 * A mark is an entity id, or `*` for the whole type, in the sorted set of its channel and type. The
 * holder **claims** the set before it reads the database, so a change that commits after the claim
 * is a new mark for the next pass; a claim leaves Redis only when what it named is rendered. Claims
 * are keyed by the holder's token: a holder that lost the channel cannot touch the next one's.
 *
 * Redis is not durable. A lost mark is repaired by the 6-hour refresh.
 */

export const SITEMAP_MARKS_KEY_PREFIX = 'seo:sitemap:';
/** The mark for a whole type. */
export const SITEMAP_WHOLE_TYPE = '*';
/** Ids per command, both ways, so no call holds Redis or this process for a bulk change. */
const PAGE = 1_000;
/**
 * Ids held in memory for one type and one set of channels while Redis is slow. Above it the whole
 * type is marked instead: one part render each is cheaper than an unbounded set.
 */
export const SITEMAP_COLLECTED_IDS_LIMIT = 10_000;

export interface SitemapMarkStore {
  mark(channelIds: readonly string[], type: string, members: readonly string[], at: number): Promise<void>;
  dirtyChannels(): Promise<string[]>;
  dirtyTypes(channelId: string): Promise<string[]>;
  /** Move every pending mark of the type into this holder's claim, scores kept. One step. */
  claim(channelId: string, type: string, token: string): Promise<void>;
  /** What the claim holds, page by page. */
  claimed(channelId: string, type: string, token: string): AsyncIterable<string[]>;
  /** The claim is rendered. */
  complete(channelId: string, type: string, token: string): Promise<void>;
  /** The claim is pending again, each mark with its older score. */
  putBack(channelId: string, type: string, token: string): Promise<void>;
  /** Put back the claims of every other holder of the channel: each died or lost it. */
  recover(channelId: string, token: string): Promise<void>;
  /** Forget the types with nothing pending, then the channel when none is left. Whether it is still dirty. */
  settle(channelId: string): Promise<boolean>;
}

/** `KEYS`: pending, claim, claims of the channel; `ARGV`: the claim's name. */
const CLAIM_SCRIPT = `
if redis.call('EXISTS', KEYS[1]) == 0 then return 0 end
redis.call('SADD', KEYS[3], ARGV[1])
redis.call('ZUNIONSTORE', KEYS[2], 2, KEYS[1], KEYS[2], 'AGGREGATE', 'MIN')
redis.call('DEL', KEYS[1])
return 1
`;

/** `KEYS`: pending, claim, claims, dirty types, dirty channels; `ARGV`: the claim's name, type, channel. */
const PUT_BACK_SCRIPT = `
if redis.call('EXISTS', KEYS[2]) == 1 then
  redis.call('ZUNIONSTORE', KEYS[1], 2, KEYS[1], KEYS[2], 'AGGREGATE', 'MIN')
  redis.call('DEL', KEYS[2])
  redis.call('SADD', KEYS[4], ARGV[2])
  redis.call('SADD', KEYS[5], ARGV[3])
end
return redis.call('SREM', KEYS[3], ARGV[1])
`;

/**
 * The only way out of the dirty sets, and one script: a mark's `ZADD` comes before its `SADD`s, so it
 * is either seen here (nothing is removed) or re-adds the type and the channel after. A claim left by
 * a holder that died keeps the channel dirty until the next one puts it back.
 * `KEYS`: dirty types, dirty channels, claims; `ARGV`: channel, prefix of the pending keys.
 */
const SETTLE_SCRIPT = `
for _, type in ipairs(redis.call('SMEMBERS', KEYS[1])) do
  if redis.call('ZCARD', ARGV[2] .. type) == 0 then redis.call('SREM', KEYS[1], type) end
end
if redis.call('SCARD', KEYS[1]) == 0 and redis.call('SCARD', KEYS[3]) == 0 then
  redis.call('SREM', KEYS[2], ARGV[1])
  return 0
end
return 1
`;

export function createRedisSitemapMarkStore(redis: Redis, prefix = SITEMAP_MARKS_KEY_PREFIX): SitemapMarkStore {
  const channelsKey = `${prefix}dirty-channels`;
  const typesKey = (channelId: string) => `${prefix}dirty-types:${channelId}`;
  const pendingKey = (channelId: string, type: string) => `${prefix}pending:${channelId}:${type}`;
  const claimsKey = (channelId: string) => `${prefix}inflight-keys:${channelId}`;
  const claimName = (type: string, token: string) => `${type}:${token}`;
  const claimKey = (channelId: string, name: string) => `${prefix}inflight:${channelId}:${name}`;

  const putBack = async (channelId: string, type: string, token: string): Promise<void> => {
    const name = claimName(type, token);
    await redis.eval(
      PUT_BACK_SCRIPT, 5,
      pendingKey(channelId, type), claimKey(channelId, name), claimsKey(channelId), typesKey(channelId), channelsKey,
      name, type, channelId,
    );
  };

  return {
    async mark(channelIds, type, members, at) {
      for (const channelId of channelIds) {
        for (let from = 0; from < members.length; from += PAGE) {
          const scored = members.slice(from, from + PAGE).flatMap((member) => [at, member]);
          await redis.zadd(pendingKey(channelId, type), 'LT', ...scored);
        }
        // In this order, so a pass that sees the channel sees its marks.
        await redis.sadd(typesKey(channelId), type);
        await redis.sadd(channelsKey, channelId);
      }
    },
    dirtyChannels: () => redis.smembers(channelsKey),
    dirtyTypes: async (channelId) => (await redis.smembers(typesKey(channelId))).sort(),
    async claim(channelId, type, token) {
      const name = claimName(type, token);
      await redis.eval(CLAIM_SCRIPT, 3, pendingKey(channelId, type), claimKey(channelId, name), claimsKey(channelId), name);
    },
    async *claimed(channelId, type, token) {
      const key = claimKey(channelId, claimName(type, token));
      for (let from = 0; ; from += PAGE) {
        const page = await redis.zrange(key, from, from + PAGE - 1);
        if (page.length > 0) yield page;
        if (page.length < PAGE) return;
      }
    },
    async complete(channelId, type, token) {
      const name = claimName(type, token);
      await redis.multi().del(claimKey(channelId, name)).srem(claimsKey(channelId), name).exec();
    },
    putBack,
    async recover(channelId, token) {
      for (const name of await redis.smembers(claimsKey(channelId))) {
        const at = name.lastIndexOf(':');
        const owner = name.slice(at + 1);
        if (owner !== token) await putBack(channelId, name.slice(0, at), owner);
      }
    },
    async settle(channelId) {
      const dirty = await redis.eval(
        SETTLE_SCRIPT, 3, typesKey(channelId), channelsKey, claimsKey(channelId), channelId, pendingKey(channelId, ''),
      );
      return Number(dirty) === 1;
    },
  };
}

export interface SitemapChangeNotifierDeps {
  /** Whether `seo` is present now: a module that is off marks nothing. */
  readonly isPresent: () => boolean;
  /** `null`: no queue, so nothing drains marks and the channels only go stale. */
  readonly marks: Pick<SitemapMarkStore, 'mark'> | null;
  readonly activeChannelIds: () => Promise<string[]>;
  readonly markStale: (salesChannelIds: readonly string[] | null) => void;
  readonly wake: () => void;
  readonly log: Pick<PlatformLogger, 'error'>;
  readonly now?: () => number;
}

/** Marks of one type on one set of channels, collected while the previous write runs. */
interface Collected {
  readonly type: string;
  readonly salesChannelIds: readonly string[] | null;
  readonly members: Set<string>;
}

/**
 * What the registry binds to a source's `notify`. It never throws and never waits: the contributor
 * calls it from its own subscriber. One write runs at a time and takes everything reported
 * meanwhile, so a bulk change of a thousand products is a few round trips and not a thousand.
 */
export function createSitemapChangeNotifier(deps: SitemapChangeNotifierDeps): (type: string, change: SitemapChange) => void {
  let collected = new Map<string, Collected>();
  let writing = false;

  const write = async (marks: Pick<SitemapMarkStore, 'mark'>): Promise<void> => {
    writing = true;
    try {
      while (collected.size > 0) {
        const batch = [...collected.values()];
        collected = new Map();
        try {
          const everywhere = batch.some((change) => change.salesChannelIds === null) ? await deps.activeChannelIds() : [];
          const at = (deps.now ?? Date.now)();
          for (const { type, salesChannelIds, members } of batch) {
            const named = members.has(SITEMAP_WHOLE_TYPE) ? [SITEMAP_WHOLE_TYPE] : [...members];
            await marks.mark(salesChannelIds ?? everywhere, type, named, at);
          }
          deps.wake();
        } catch (err) {
          deps.log.error(
            { module: 'seo', event: 'seo.sitemap.mark_failed', types: [...new Set(batch.map((change) => change.type))], err },
            'seo: a change could not be marked for the sitemap; the 6-hour refresh covers it',
          );
        }
      }
    } finally {
      writing = false;
    }
  };

  return (type, change) => {
    if (!deps.isPresent()) return;
    if (change.salesChannelIds?.length === 0 || change.entityIds?.length === 0) return;
    if (deps.marks === null) return deps.markStale(change.salesChannelIds);
    const key = JSON.stringify([type, change.salesChannelIds]);
    let into = collected.get(key) ?? { type, salesChannelIds: change.salesChannelIds, members: new Set<string>() };
    if (!into.members.has(SITEMAP_WHOLE_TYPE)) {
      for (const member of change.entityIds ?? [SITEMAP_WHOLE_TYPE]) into.members.add(member);
      if (into.members.has(SITEMAP_WHOLE_TYPE) || into.members.size > SITEMAP_COLLECTED_IDS_LIMIT) {
        into = { ...into, members: new Set([SITEMAP_WHOLE_TYPE]) };
      }
    }
    collected.set(key, into);
    if (!writing) void write(deps.marks);
  };
}
