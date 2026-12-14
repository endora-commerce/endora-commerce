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
/**
 * After a failed pull, how long the editor serves the stored copy without
 * trying again — so a storefront that is down does not hold every list
 * request for the full timeout. The explicit refresh never backs off.
 */
export const STOREFRONT_CATALOGUE_RETRY_AFTER_MS = 60_000;
/** The largest catalogue answer read; the reference storefront's is well under 1 MB. */
export const STOREFRONT_CATALOGUE_MAX_BYTES = 5 * 1024 * 1024;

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
  readonly maxBytes?: number;
  /** After a pull stored a different catalogue: re-derive statuses, drop caches. */
  readonly onChanged?: () => Promise<void>;
  /**
   * The pulled copy could not be stored — typically another process stored the
   * same pull first. The copy read is still answered; the table keeps the other.
   */
  readonly onStoreFailed?: (err: unknown) => void;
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
  /** When the last pull this process made failed, or `null` when it succeeded. */
  private lastFailedAt: number | null = null;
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
      return { catalogue: stored, reachable: this.lastFailedAt === null };
    }
    if (this.lastFailedAt !== null && this.now() - this.lastFailedAt < STOREFRONT_CATALOGUE_RETRY_AFTER_MS) {
      return { catalogue: stored, reachable: false };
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
    if (!baseUrl) throw this.failed('STOREFRONT_BASE_URL is not configured.');
    const fetchFn = this.options.fetchFn ?? globalThis.fetch;
    let response: Response;
    try {
      response = await fetchFn(`${baseUrl.replace(/\/+$/, '')}${STOREFRONT_CATALOGUE_PATH}`, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          ...(stored === null ? {} : { 'If-None-Match': `"${stored.hash}"` }),
        },
        // The URL is the deployment's own setting; an answer that sends the
        // request elsewhere is refused rather than followed.
        redirect: 'error',
        signal: AbortSignal.timeout(this.options.timeoutMs ?? STOREFRONT_CATALOGUE_TIMEOUT_MS),
      });
    } catch (err) {
      throw this.failed('The storefront catalogue could not be read.', err);
    }

    const fetchedAt = new Date(this.now());
    if (response.status === 304 && stored !== null) {
      try {
        await this.options.storage.touch(fetchedAt);
      } catch (err) {
        this.options.onStoreFailed?.(err);
      }
      this.cached = { ...stored, fetchedAt };
      this.readAt = this.now();
      this.lastFailedAt = null;
      return this.cached;
    }
    if (!response.ok) throw this.failed(`The storefront answered ${response.status} for its catalogue.`);
    let body: unknown;
    try {
      body = JSON.parse(await readCapped(response, this.options.maxBytes ?? STOREFRONT_CATALOGUE_MAX_BYTES));
    } catch (err) {
      throw this.failed('The storefront catalogue is too large or not JSON.', err);
    }
    const parsed = StorefrontCatalogueResponseSchema.safeParse(body);
    if (!parsed.success) throw this.failed('The storefront catalogue has an unexpected shape.');
    const next: StoredCatalogue = {
      hash: parsed.data.hash,
      fetchedAt,
      languages: catalogueLanguagesOf(parsed.data.locales),
    };
    try {
      await this.options.storage.replace(next);
    } catch (err) {
      // Another process stored a pull first (the primary key); what was read
      // is still the storefront's catalogue, so it is answered.
      this.options.onStoreFailed?.(err);
    }
    this.cached = next;
    this.readAt = this.now();
    this.lastFailedAt = null;
    if (stored?.hash !== next.hash) await this.options.onChanged?.();
    return next;
  }

  private failed(message: string, cause?: unknown): StorefrontCatalogueUnavailable {
    this.lastFailedAt = this.now();
    return new StorefrontCatalogueUnavailable(message, cause === undefined ? undefined : { cause });
  }
}

/** The body as text, refused past `maxBytes` — by its declared length, or as it arrives. */
async function readCapped(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error(`The answer declares ${declared} bytes.`);
  if (response.body === null) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new Error(`The answer is larger than ${maxBytes} bytes.`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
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
