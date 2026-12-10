import type { TranslationOverrideStatus, TranslationShape } from '@endora-commerce/contracts';
import type { OverrideLayer, StoredOverride } from './translation-resolver.js';

/**
 * Spec 206 (FR-008, FR-052, Principle XII) — the per-process cache of
 * **channel** overrides, keyed `(language, salesChannelId)` (`plan.md`
 * § Cache design). A `null` channel reads nothing: a reader can only ever widen
 * to the instance text, never see a sibling channel's wording.
 */

/** One channel override row as the loader answers it. */
export interface ChannelOverrideRow {
  readonly namespace: string;
  readonly key: string;
  readonly shape: TranslationShape;
  readonly forms: Readonly<Record<string, string>>;
  readonly status: TranslationOverrideStatus;
}

/** Channel overrides of one `(language, channel)`, by namespace, then base key. */
export type ChannelDelta = ReadonlyMap<string, OverrideLayer>;

export interface ChannelDeltaCacheOptions {
  load(language: string, salesChannelId: string): Promise<readonly ChannelOverrideRow[]>;
  /** A maximum entry age in ms, asked per read; `null` keeps an entry until invalidated. */
  maxAgeMs?: () => number | null;
  now?: () => number;
}

const EMPTY: ChannelDelta = new Map();

export function groupOverrideRows(
  rows: readonly ChannelOverrideRow[],
): Map<string, Map<string, StoredOverride>> {
  const byNamespace = new Map<string, Map<string, StoredOverride>>();
  for (const row of rows) {
    let keys = byNamespace.get(row.namespace);
    if (!keys) {
      keys = new Map();
      byNamespace.set(row.namespace, keys);
    }
    keys.set(row.key, { shape: row.shape, forms: row.forms, status: row.status });
  }
  return byNamespace;
}

export class ChannelDeltaCache {
  private readonly entries = new Map<string, { delta: ChannelDelta; loadedAt: number }>();
  /** The fill under way per key, and the generation it started under. */
  private readonly inflight = new Map<string, { generation: number; promise: Promise<ChannelDelta> }>();
  private generation = 0;
  private readonly now: () => number;

  constructor(private readonly options: ChannelDeltaCacheOptions) {
    this.now = options.now ?? (() => Date.now());
  }

  async get(language: string, salesChannelId: string | null): Promise<ChannelDelta> {
    if (salesChannelId === null) return EMPTY;
    const cacheKey = `${language}\u0000${salesChannelId}`;
    const cached = this.entries.get(cacheKey);
    const maxAge = this.options.maxAgeMs?.() ?? null;
    if (cached && (maxAge === null || this.now() - cached.loadedAt < maxAge)) return cached.delta;
    // One fill per key: concurrent lookups share it. An invalidation that
    // overtook a fill makes it stale: it is served to the callers that joined
    // it, but not kept, and no later caller joins it.
    const running = this.inflight.get(cacheKey);
    if (running && running.generation === this.generation) return running.promise;
    const generation = this.generation;
    const promise = this.options
      .load(language, salesChannelId)
      .then((rows) => {
        const delta: ChannelDelta = groupOverrideRows(rows);
        if (generation === this.generation) this.entries.set(cacheKey, { delta, loadedAt: this.now() });
        return delta;
      })
      .finally(() => {
        if (this.inflight.get(cacheKey)?.promise === promise) this.inflight.delete(cacheKey);
      });
    this.inflight.set(cacheKey, { generation, promise });
    return promise;
  }

  /**
   * Without a scope, drop everything. With one, drop the matching channel
   * entries; an instance-scoped change (`salesChannelId: null`) drops nothing.
   */
  invalidate(scope?: { language?: string; salesChannelId?: string | null }): void {
    if (scope === undefined) {
      this.generation += 1;
      this.entries.clear();
      return;
    }
    if (scope.salesChannelId === null) return;
    this.generation += 1;
    for (const cacheKey of [...this.entries.keys()]) {
      const [language, channel] = cacheKey.split('\u0000');
      if (scope.language !== undefined && language !== scope.language) continue;
      if (scope.salesChannelId !== undefined && channel !== scope.salesChannelId) continue;
      this.entries.delete(cacheKey);
    }
  }
}

/** Who is reading, as the request scope knows it. */
export interface AmbientTranslationReader {
  readonly path: string | null;
  readonly actorKind: 'customer' | 'admin' | 'system' | 'api_key' | 'anonymous' | null;
  readonly channelId: string | null;
}

function isAdminPath(path: string): boolean {
  const pathname = path.split('?')[0] ?? path;
  return pathname === '/api/v1/admin' || pathname.startsWith('/api/v1/admin/');
}

/**
 * Research R16: an explicit channel wins (`null` forces instance scope);
 * otherwise the in-request resolved channel, unless the request is on the
 * admin API or its actor is an administrator; otherwise instance scope.
 */
export function translationChannelFor(
  explicit: string | null | undefined,
  ambient: AmbientTranslationReader | null,
): string | null {
  if (explicit !== undefined) return explicit;
  if (!ambient || ambient.channelId === null) return null;
  if (ambient.actorKind === 'admin') return null;
  if (ambient.path !== null && isAdminPath(ambient.path)) return null;
  return ambient.channelId;
}
