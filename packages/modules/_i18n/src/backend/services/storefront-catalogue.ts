import type { EntityManager } from '@mikro-orm/postgresql';
import {
  StorefrontCatalogueResponseSchema,
  translationLanguageOf,
  type TranslationBundleEntries,
} from '@endora-commerce/contracts';

/**
 * Spec 206 WP-7 (FR-003, research R7.2) — the storefront's key catalogue.
 *
 * The storefront is a separately built app whose catalogue a deployment may
 * extend, so the running storefront is the only source that is always right
 * for the instance. `_i18n` pulls `GET <STOREFRONT_BASE_URL>/api/i18n/catalogue`
 * (WP-8's route handler) with `If-None-Match: "<hash>"` and a timeout, and
 * keeps the result in `translation_catalogue_snapshots`, so the editor, the
 * stale report and validation keep working while the storefront is down.
 *
 * Storefront locale tags (`en-US`, `pl-PL`) are mapped to translation
 * languages by primary subtag; the first locale of a language wins.
 *
 * Not a Command (owner ruling on WP-7): the copy is derived, cached data — a
 * pull refreshes it, nothing an operator authors is written.
 */

export const STOREFRONT_CATALOGUE_PATH = '/api/i18n/catalogue';
/** How old the stored copy may be before the editor pulls again. */
export const STOREFRONT_CATALOGUE_MAX_AGE_MS = 5 * 60_000;
/** How long one pull may take — the revalidator's bound. */
export const STOREFRONT_CATALOGUE_TIMEOUT_MS = 5_000;
/** How long a process trusts its in-memory copy before re-reading the table (another process may have pulled). */
export const STOREFRONT_CATALOGUE_MEMORY_MS = 30_000;

export interface StoredCatalogue {
  /** The storefront's content hash, sent back as `If-None-Match`. */
  readonly hash: string;
  readonly fetchedAt: Date;
  /** Translation language → flat `key → text`, plural groups as suffixed keys. */
  readonly languages: ReadonlyMap<string, TranslationBundleEntries>;
}

/** Where the copy is kept; the table in production, a map in a unit test. */
export interface CatalogueSnapshotStorage {
  read(): Promise<StoredCatalogue | null>;
  replace(catalogue: StoredCatalogue): Promise<void>;
  touch(fetchedAt: Date): Promise<void>;
}

/** The storefront could not be read; the stored copy stays. */
export class StorefrontCatalogueUnavailable extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'StorefrontCatalogueUnavailable';
  }
}

export interface StorefrontCatalogueOptions {
  readonly storage: CatalogueSnapshotStorage;
  /** `STOREFRONT_BASE_URL`, read per pull; none → unavailable. */
  readonly baseUrl: () => string | undefined;
  readonly fetchFn?: typeof fetch;
  readonly timeoutMs?: number;
  readonly maxAgeMs?: number;
  readonly now?: () => number;
  /** After a pull stored a different catalogue: re-derive statuses, drop caches. */
  readonly onChanged?: () => Promise<void>;
}

/** Locale tag → translation language; the first locale of a language wins. */
export function catalogueLanguagesOf(
  locales: Readonly<Record<string, Readonly<Record<string, string>>>>,
): Map<string, TranslationBundleEntries> {
  const languages = new Map<string, TranslationBundleEntries>();
  for (const [tag, entries] of Object.entries(locales)) {
    const language = translationLanguageOf(tag);
    if (language === null || languages.has(language)) continue;
    languages.set(language, entries);
  }
  return languages;
}

export class StorefrontCatalogue {
  private cached: StoredCatalogue | null | undefined;
  private readAt = 0;
  private pulling: Promise<StoredCatalogue> | null = null;
  /** Whether the last pull this process made failed. */
  private lastPullFailed = false;
  private readonly now: () => number;

  constructor(private readonly options: StorefrontCatalogueOptions) {
    this.now = options.now ?? (() => Date.now());
  }

  /** The stored copy, or `null` when the storefront was never read. */
  async current(): Promise<StoredCatalogue | null> {
    if (this.cached === undefined || (this.pulling === null && this.now() - this.readAt >= STOREFRONT_CATALOGUE_MEMORY_MS)) {
      this.cached = await this.options.storage.read();
      this.readAt = this.now();
    }
    return this.cached;
  }

  /** The flat entries of one translation language, from the stored copy. */
  async entriesFor(language: string): Promise<TranslationBundleEntries | undefined> {
    return (await this.current())?.languages.get(language);
  }

  /**
   * What the editor calls: pull when nothing is stored or the copy is older
   * than the maximum age; a failed pull answers the stored copy, unreachable.
   */
  async ensureFresh(): Promise<{ catalogue: StoredCatalogue | null; reachable: boolean }> {
    const stored = await this.current();
    const maxAge = this.options.maxAgeMs ?? STOREFRONT_CATALOGUE_MAX_AGE_MS;
    if (stored !== null && this.now() - stored.fetchedAt.getTime() < maxAge) {
      return { catalogue: stored, reachable: !this.lastPullFailed };
    }
    try {
      return { catalogue: await this.refresh(), reachable: true };
    } catch (err) {
      if (!(err instanceof StorefrontCatalogueUnavailable)) throw err;
      return { catalogue: await this.current(), reachable: false };
    }
  }

  /** Pull now. Concurrent callers share one pull. */
  refresh(): Promise<StoredCatalogue> {
    this.pulling ??= this.pull().finally(() => {
      this.pulling = null;
    });
    return this.pulling;
  }

  private async pull(): Promise<StoredCatalogue> {
    const stored = await this.current();
    const baseUrl = this.options.baseUrl();
    if (!baseUrl) {
      this.lastPullFailed = true;
      throw new StorefrontCatalogueUnavailable('STOREFRONT_BASE_URL is not configured.');
    }
    const fetchFn = this.options.fetchFn ?? globalThis.fetch;
    let response: Response;
    try {
      response = await fetchFn(`${baseUrl.replace(/\/+$/, '')}${STOREFRONT_CATALOGUE_PATH}`, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          ...(stored === null ? {} : { 'If-None-Match': `"${stored.hash}"` }),
        },
        signal: AbortSignal.timeout(this.options.timeoutMs ?? STOREFRONT_CATALOGUE_TIMEOUT_MS),
      });
    } catch (err) {
      this.lastPullFailed = true;
      throw new StorefrontCatalogueUnavailable('The storefront catalogue could not be read.', { cause: err });
    }

    const fetchedAt = new Date(this.now());
    if (response.status === 304 && stored !== null) {
      await this.options.storage.touch(fetchedAt);
      this.cached = { ...stored, fetchedAt };
      this.readAt = this.now();
      this.lastPullFailed = false;
      return this.cached;
    }
    if (!response.ok) {
      this.lastPullFailed = true;
      throw new StorefrontCatalogueUnavailable(`The storefront answered ${response.status} for its catalogue.`);
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch (err) {
      this.lastPullFailed = true;
      throw new StorefrontCatalogueUnavailable('The storefront catalogue is not JSON.', { cause: err });
    }
    const parsed = StorefrontCatalogueResponseSchema.safeParse(body);
    if (!parsed.success) {
      this.lastPullFailed = true;
      throw new StorefrontCatalogueUnavailable('The storefront catalogue has an unexpected shape.');
    }
    const next: StoredCatalogue = {
      hash: parsed.data.hash,
      fetchedAt,
      languages: catalogueLanguagesOf(parsed.data.locales),
    };
    await this.options.storage.replace(next);
    this.cached = next;
    this.readAt = this.now();
    this.lastPullFailed = false;
    if (stored?.hash !== next.hash) await this.options.onChanged?.();
    return next;
  }
}

/** The surface the table holds rows for today. */
const SURFACE = 'storefront';

/** `translation_catalogue_snapshots`, one row per translation language. */
export function catalogueSnapshotTable(em: () => EntityManager): CatalogueSnapshotStorage {
  return {
    async read() {
      const rows = (await em().execute(
        `select "language", "entries", "hash", "fetched_at" from "translation_catalogue_snapshots" where "surface" = ?`,
        [SURFACE],
      )) as Array<{ language: string; entries: TranslationBundleEntries; hash: string; fetched_at: Date | string }>;
      if (rows.length === 0) return null;
      const languages = new Map<string, TranslationBundleEntries>();
      let fetchedAt = new Date(rows[0]!.fetched_at);
      for (const row of rows) {
        languages.set(row.language, row.entries);
        const at = new Date(row.fetched_at);
        if (at < fetchedAt) fetchedAt = at;
      }
      return { hash: rows[0]!.hash.trim(), fetchedAt, languages };
    },
    async replace(catalogue) {
      // Not a Command: a cached copy of the storefront's own catalogue
      // (owner ruling on WP-7), replaced whole in one transaction.
      await em().transactional(async (tx) => {
        await tx.execute(`delete from "translation_catalogue_snapshots" where "surface" = ?`, [SURFACE]);
        for (const [language, entries] of catalogue.languages) {
          await tx.execute(
            `insert into "translation_catalogue_snapshots" ("surface", "language", "entries", "hash", "fetched_at") ` +
              `values (?, ?, ?::jsonb, ?, ?)`,
            [SURFACE, language, JSON.stringify(entries), catalogue.hash, catalogue.fetchedAt],
          );
        }
      });
    },
    async touch(fetchedAt) {
      await em().execute(`update "translation_catalogue_snapshots" set "fetched_at" = ? where "surface" = ?`, [
        fetchedAt,
        SURFACE,
      ]);
    },
  };
}
