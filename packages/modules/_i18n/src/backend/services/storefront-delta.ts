import { createHash } from 'node:crypto';
import {
  PLURAL_CATEGORIES,
  storefrontTranslationCacheTags,
  type TranslationBundleEntries,
  type TranslationOverrideStatus,
  type TranslationShape,
} from '@endora-commerce/contracts';
import { isOverrideApplied } from './translation-resolver.js';

/**
 * Spec 206 WP-7 (FR-008 a, FR-052, FR-054, research R8.4) — the storefront
 * delta: what `GET /api/v1/i18n/storefront-overrides` serves for one language
 * and one resolved channel.
 *
 * Layers 3–5 only — the overlay files' `storefront` namespace, the instance
 * overrides, the channel's overrides — in that order, each over the one
 * beneath. No shipped default and no English fallback: the storefront has its
 * catalogue and asks for English itself. A plural group is replaced as a unit
 * and expanded to `key.<category>`. An override that is not applied
 * (`incompatible`, `orphaned`) is skipped. A reader without a channel, or on
 * another channel, never reads a channel's rows (Principle XII).
 */

/** One storefront override row of one language. */
export interface StorefrontOverrideRow {
  readonly key: string;
  readonly shape: TranslationShape;
  readonly forms: Readonly<Record<string, string>>;
  readonly status: TranslationOverrideStatus;
  readonly salesChannelId: string | null;
}

export function storefrontEntriesOf(
  overlay: TranslationBundleEntries | undefined,
  rows: readonly StorefrontOverrideRow[],
  salesChannelId: string | null,
): Record<string, string> {
  const entries: Record<string, string> = { ...(overlay ?? {}) };
  const lay = (row: StorefrontOverrideRow): void => {
    if (!isOverrideApplied(row.status)) return;
    if (row.shape === 'message') {
      const text = row.forms['other'];
      if (text !== undefined) entries[row.key] = text;
      return;
    }
    for (const category of PLURAL_CATEGORIES) delete entries[`${row.key}.${category}`];
    for (const [category, text] of Object.entries(row.forms)) entries[`${row.key}.${category}`] = text;
  };
  for (const row of rows) if (row.salesChannelId === null) lay(row);
  if (salesChannelId !== null) {
    for (const row of rows) if (row.salesChannelId === salesChannelId) lay(row);
  }
  return entries;
}

/**
 * The tags to post after a storefront change, spelled by WP-8's
 * `storefrontTranslationCacheTags`: an instance change the language's tag
 * (every channel), a channel change only that channel's.
 */
export function storefrontRevalidationTags(language: string, salesChannelCode: string | null): string[] {
  const tags = storefrontTranslationCacheTags(language, salesChannelCode);
  return salesChannelCode === null ? tags.slice(0, 1) : tags.slice(1);
}

export interface StorefrontDelta {
  readonly revision: number;
  readonly entries: Readonly<Record<string, string>>;
  /** A strong tag over the answer; the route compares it weakly. */
  readonly etag: string;
}

export interface StorefrontDeltaCacheOptions {
  /** The override revision and the storefront rows of a language (instance, and the channel's), in one read. */
  load(language: string, salesChannelId: string | null): Promise<{ revision: number; rows: readonly StorefrontOverrideRow[] }>;
  /** The overlay files' `storefront` entries of a language, for the overlays that are on. */
  overlay(language: string): TranslationBundleEntries | undefined;
  isLanguageEnabled(language: string): boolean;
  /** A maximum entry age in ms, asked per read; `null` keeps an entry until invalidated. */
  maxAgeMs?: () => number | null;
  now?: () => number;
}

const EMPTY: StorefrontDelta = { revision: 0, entries: {}, etag: etagOf(0, {}) };

/** The per-process storefront deltas, keyed `(language, salesChannelId | null)` (`data-model.md`). */
export class StorefrontDeltaCache {
  private readonly entries = new Map<string, { delta: StorefrontDelta; loadedAt: number }>();
  private readonly inflight = new Map<string, { generation: number; promise: Promise<StorefrontDelta> }>();
  private generation = 0;
  private readonly now: () => number;

  constructor(private readonly options: StorefrontDeltaCacheOptions) {
    this.now = options.now ?? (() => Date.now());
  }

  async get(language: string, salesChannelId: string | null): Promise<StorefrontDelta> {
    // FR-010 — a language that is not enabled keeps its overrides and serves none.
    if (!this.options.isLanguageEnabled(language)) return EMPTY;
    const cacheKey = `${language}\u0000${salesChannelId ?? ''}`;
    const cached = this.entries.get(cacheKey);
    const maxAge = this.options.maxAgeMs?.() ?? null;
    if (cached && (maxAge === null || this.now() - cached.loadedAt < maxAge)) return cached.delta;
    const running = this.inflight.get(cacheKey);
    if (running && running.generation === this.generation) return running.promise;
    const generation = this.generation;
    const promise = this.options
      .load(language, salesChannelId)
      .then(({ revision, rows }) => {
        const entries = storefrontEntriesOf(this.options.overlay(language), rows, salesChannelId);
        const delta: StorefrontDelta = { revision, entries, etag: etagOf(revision, entries) };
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
   * Without a scope, drop everything. An instance change (`salesChannelId:
   * null`) drops every entry of the language; a channel change only that
   * channel's entries of the language.
   */
  invalidate(scope?: { language: string; salesChannelId: string | null }): void {
    this.generation += 1;
    if (scope === undefined) {
      this.entries.clear();
      return;
    }
    for (const cacheKey of [...this.entries.keys()]) {
      const [language, channel] = cacheKey.split('\u0000') as [string, string];
      if (language !== scope.language) continue;
      if (scope.salesChannelId !== null && channel !== scope.salesChannelId) continue;
      this.entries.delete(cacheKey);
    }
  }
}

function etagOf(revision: number, entries: Readonly<Record<string, string>>): string {
  const sorted = Object.fromEntries(Object.entries(entries).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const digest = createHash('sha256').update(JSON.stringify([revision, sorted]), 'utf8').digest('hex');
  return `"sf-${digest.slice(0, 32)}"`;
}
