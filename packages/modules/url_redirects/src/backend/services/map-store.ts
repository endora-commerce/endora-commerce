import type { Redis } from 'ioredis';
import { enterSystemScope, subscribeWhenReady } from '@endora-commerce/platform/kernel';
import { matchRedirect, type CompiledRedirectMap, type SitemapCandidate, type UrlRedirectMapPort } from '@endora-commerce/contracts';

/**
 * The serving copy of both tiers (`specs/213-url-redirects/data-model.md` §6): Redis holds each
 * channel's public map and lazy set under their own keys; each process keeps an in-process copy,
 * dropped across processes on {@link URL_REDIRECT_MAP_CHANGED_CHANNEL} (the `custom_fields`
 * registry-cache pattern), with a TTL fallback when pub/sub is down.
 *
 * Only two readers ever see the lazy set: the resolve service and the compiler's own bookkeeping.
 * No route answers it and the map port is built over the public tier alone.
 */

export const URL_REDIRECT_MAP_CHANGED_CHANNEL = 'b2b:url_redirects:map-changed';
/** Degraded-mode fallback: drop an in-process copy after this age if pub/sub is unavailable. */
export const URL_REDIRECT_MAP_CACHE_TTL_MS = 5_000;

export type MapTier = 'public' | 'lazy';

export const publicMapKey = (channelId: string): string => `url_redirects:map:${channelId}`;
export const lazySetKey = (channelId: string): string => `url_redirects:lazy:${channelId}`;
/** Issue #3113 — the address-source owners the channel's copy was compiled with, sorted. */
export const ownersKey = (channelId: string): string => `url_redirects:owners:${channelId}`;
const keyOf = (tier: MapTier, channelId: string): string => (tier === 'public' ? publicMapKey(channelId) : lazySetKey(channelId));

interface Entry {
  readonly value: CompiledRedirectMap;
  readonly loadedAt: number;
}

export class RedirectMapStore {
  private readonly entries = new Map<string, Entry>();
  private subscriber: Redis | null = null;
  /** Bumped by every invalidation; a fill that began before one is answered, not kept. */
  private generation = 0;

  constructor(
    private readonly redis: Redis,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** The channel's tier, or `null` when it was never compiled or Redis lost it. */
  async read(tier: MapTier, channelId: string): Promise<CompiledRedirectMap | null> {
    const key = keyOf(tier, channelId);
    const hit = this.entries.get(key);
    if (hit !== undefined && this.now() - hit.loadedAt < URL_REDIRECT_MAP_CACHE_TTL_MS) return hit.value;
    const generation = this.generation;
    const raw = await this.redis.get(key);
    if (raw === null) return null;
    const value = JSON.parse(raw) as CompiledRedirectMap;
    if (generation === this.generation) this.entries.set(key, { value, loadedAt: this.now() });
    return value;
  }

  /**
   * Writes the tiers given and, when given, the owners they were compiled with (issue #3113), then
   * announces the channel to every process.
   */
  async write(
    channelId: string,
    tiers: { publicMap?: CompiledRedirectMap; lazySet?: CompiledRedirectMap },
    owners?: readonly string[],
  ): Promise<void> {
    if (tiers.publicMap !== undefined) await this.redis.set(publicMapKey(channelId), JSON.stringify(tiers.publicMap));
    if (tiers.lazySet !== undefined) await this.redis.set(lazySetKey(channelId), JSON.stringify(tiers.lazySet));
    if (owners !== undefined) await this.redis.set(ownersKey(channelId), JSON.stringify(owners));
    this.invalidateLocal(channelId);
    await this.announce(channelId, tiers.publicMap?.revision ?? null);
  }

  /** Deletes the channels' serving copies, so their next read compiles afresh. */
  async forget(channelIds: readonly string[]): Promise<void> {
    if (channelIds.length === 0) return;
    await this.redis.del(...channelIds.flatMap((id) => [publicMapKey(id), lazySetKey(id), ownersKey(id)]));
    for (const id of channelIds) {
      this.invalidateLocal(id);
      await this.announce(id, null);
    }
  }

  /**
   * Issue #3113 — per channel, the owners its copy was compiled with; `null` for a copy written
   * before they were recorded, or none. Read from Redis every time: it is asked once, at start.
   */
  async readOwners(channelIds: readonly string[]): Promise<Array<readonly string[] | null>> {
    if (channelIds.length === 0) return [];
    const raw = await this.redis.mget(...channelIds.map(ownersKey));
    return raw.map((value) => {
      if (value === null) return null;
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed) && parsed.every((id) => typeof id === 'string') ? (parsed as string[]) : null;
    });
  }

  /** Drops this process's copy of one channel (or of every channel). */
  invalidateLocal(channelId?: string): void {
    this.generation += 1;
    if (channelId === undefined) {
      this.entries.clear();
      return;
    }
    this.entries.delete(publicMapKey(channelId));
    this.entries.delete(lazySetKey(channelId));
  }

  /** Arms the cross-process subscriber. Idempotent. */
  async start(redisSubscriber: Redis): Promise<void> {
    if (this.subscriber !== null) return;
    this.subscriber = redisSubscriber;
    await subscribeWhenReady(redisSubscriber, URL_REDIRECT_MAP_CHANGED_CHANNEL);
    // A pub/sub callback has no caller to inherit a scope from, so it opens its own around the
    // drop; nothing here reads a tenant-scoped row.
    redisSubscriber.on('message', (channel: string, message: string) => {
      if (channel !== URL_REDIRECT_MAP_CHANGED_CHANNEL) return;
      void enterSystemScope('url_redirects: map changed', () => this.handleMessage(message), {
        entryPoint: 'message',
      }).catch(() => this.invalidateLocal());
    });
  }

  /** Applies an announcement; an unreadable one drops every copy. */
  handleMessage(message: string): void {
    let channelId: unknown;
    try {
      channelId = (JSON.parse(message) as { channelId?: unknown }).channelId;
    } catch {
      channelId = undefined;
    }
    this.invalidateLocal(typeof channelId === 'string' ? channelId : undefined);
  }

  private async announce(channelId: string, revision: number | null): Promise<void> {
    try {
      await this.redis.publish(URL_REDIRECT_MAP_CHANGED_CHANNEL, JSON.stringify({ channelId, revision }));
    } catch {
      // Degraded: other processes fall back to the TTL.
    }
  }
}

/** The request a sitemap candidate stands for: its language prefix is what the raw path adds to the logical one. */
function candidateRequest(item: SitemapCandidate) {
  if (item.languageCode === null) return { rawPath: item.rawPath, search: '', language: null };
  const logical = item.logicalPath === '/' ? '' : item.logicalPath;
  const prefix = item.rawPath.endsWith(logical) ? item.rawPath.slice(0, item.rawPath.length - logical.length) : '';
  return { rawPath: item.rawPath, search: '', language: { code: item.languageCode, logicalPath: item.logicalPath, prefix } };
}

/** `urlRedirectMapPort` over the public tier (`contracts/events-and-ports.md` §2). */
export function createUrlRedirectMapPort(deps: { publicMap(channelId: string): Promise<CompiledRedirectMap> }): UrlRedirectMapPort {
  return {
    compiledFor: (salesChannelId) => deps.publicMap(salesChannelId),
    redirectSources: async (salesChannelId, items) => {
      const map = await deps.publicMap(salesChannelId);
      return items.map((item) => matchRedirect(map, candidateRequest(item)) !== null);
    },
  };
}
