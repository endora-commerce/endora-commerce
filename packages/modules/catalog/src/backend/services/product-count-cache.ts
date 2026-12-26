import { createHash } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { ProductAudience } from '@endora-commerce/contracts';

/**
 * `specs/221-numbered-pagination/` (`contracts/storefront-api.md` §2, research R-9) — the cache of
 * `GET /api/v1/catalog/product-count`: how many products a listing holds for one audience, kept five
 * minutes in Redis, so a storefront's pagination control costs one count per listing, channel,
 * language and audience per five minutes rather than one per page view.
 *
 * - **Five minutes, no invalidation.** A count only places the last-page link; pages are read live,
 *   so a stale count costs a misplaced link and nothing else (FR-051).
 * - **An unfinished count is remembered as unknown for a minute**, so a listing whose count cannot
 *   finish inside the time limit costs one attempt per minute per key, not one per request.
 * - **One computation per process per key**: concurrent misses share the promise in flight. No
 *   cross-process lock — each computation is bounded by the statement's own time limit.
 * - **Redis is optional.** Unavailable, or failing, the count is computed per request (in-process
 *   sharing still applies) and nothing is stored.
 *
 * **The audience** (FR-013) is `anon`, `auth`, or `org:<id>` — the last **only** for an organisation
 * named on an allow-list of the channel. The audience rule (`audienceCaseSql`) lets an organisation
 * see more than any signed-in buyer only through an allow-list naming it, so every other
 * organisation's count is the `auth` count. The set of named organisations is itself cached per
 * channel for the same five minutes; it over-approximates, which costs an extra key, never a wrong
 * count.
 */

export const PRODUCT_COUNT_KEY_PREFIX = 'b2b:catalog:product-count:v1:';
export const ALLOW_LISTED_ORGANIZATIONS_KEY_PREFIX = 'b2b:catalog:allow-listed-orgs:v1:';
/** How long a count, and a channel's allow-listed set, is kept (FR-051). */
export const PRODUCT_COUNT_TTL_SECONDS = 300;
/** How long a count that reached its time limit is remembered as unknown (FR-051). */
export const PRODUCT_COUNT_UNKNOWN_TTL_SECONDS = 60;

/** The value a remembered "could not be counted in time" is stored as. */
const UNKNOWN = 'unknown';

/** What a listing's count is keyed by, beside the audience. */
export interface ProductCountListing {
  /** The request's resolved sales channel. */
  readonly channelId: string;
  /** The scope language the listing is read in. */
  readonly languageCode: string;
  /** The category and its active subtree; `null` without a category, empty for one naming nothing. */
  readonly categoryIds: readonly string[] | null;
  /** `filter[attr.<key>]`: OR within a key, AND across keys. */
  readonly attributeFilters: Readonly<Record<string, readonly string[]>>;
}

/**
 * A count's outcome: the number, `'timeout'` when the statement reached its time limit, or
 * `'unknown'` under a price range while the caller's prices are not stored yet (issue #3437).
 */
export type ProductCountOutcome = number | 'timeout' | 'unknown';

/** The part of an ioredis client this cache uses. */
export interface ProductCountRedis {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: 'EX', seconds: number): Promise<unknown>;
}

export interface ProductCountCacheDeps {
  /** Absent: every count is computed per request and nothing is stored. */
  readonly redis: ProductCountRedis | undefined;
  /** The organisations named on any allow-list of the channel (product rows and the channel's scope rows). */
  readonly allowListedOrganizationIds: (channelId: string) => Promise<readonly string[]>;
  readonly log?: { warn(obj: object, msg: string): void } | undefined;
}

export class ProductCountCache {
  readonly #inFlight = new Map<string, Promise<unknown>>();

  constructor(private readonly deps: ProductCountCacheDeps) {}

  /**
   * The cache key: a sha-256 over channel, language, audience, the sorted category ids and the
   * sorted attribute filters (each key's values sorted and de-duplicated: they are a set).
   */
  static keyFor(listing: ProductCountListing, audience: string): string {
    const categories = listing.categoryIds === null ? null : [...new Set(listing.categoryIds)].sort();
    const filters = Object.keys(listing.attributeFilters)
      .sort()
      .map((key) => [key, [...new Set(listing.attributeFilters[key] ?? [])].sort()]);
    const digest = createHash('sha256')
      .update(JSON.stringify([listing.channelId, listing.languageCode, audience, categories, filters]))
      .digest('hex');
    return `${PRODUCT_COUNT_KEY_PREFIX}${digest}`;
  }

  /** The audience a count is kept under (FR-013); reads the channel's allow-listed set when needed. */
  async audienceOf(channelId: string, audience: ProductAudience): Promise<string> {
    return audienceKey(audience, audience.organizationId === null ? [] : await this.#allowListed(channelId));
  }

  /**
   * The listing's count for this audience: the cached one, or `count`'s, stored for five minutes.
   * `count` is handed the audience the **key** stands for, not the caller's own, so what is stored
   * under a key is right for everyone who reads it, however old the allow-listed set is.
   * `null` when the count reached its time limit, now or within the last minute. A count that fails
   * otherwise fails the request and stores nothing.
   */
  async totalItems(
    listing: ProductCountListing,
    audience: ProductAudience,
    count: (audience: ProductAudience) => Promise<ProductCountOutcome>,
  ): Promise<number | null> {
    const keyed = await this.audienceOf(listing.channelId, audience);
    const key = ProductCountCache.keyFor(listing, keyed);
    return this.#shared(key, async () => {
      const cached = await this.#read(key);
      if (cached.status === 'hit') return cached.value;
      const outcome = await count(countedAudience(keyed, audience));
      if (cached.status === 'miss') {
        await this.#write(
          key,
          typeof outcome !== 'number' ? UNKNOWN : String(outcome),
          typeof outcome !== 'number' ? PRODUCT_COUNT_UNKNOWN_TTL_SECONDS : PRODUCT_COUNT_TTL_SECONDS,
        );
      }
      return typeof outcome === 'number' ? outcome : null;
    });
  }

  /**
   * FR-043 — the listing's count for this audience **as the cache holds it**, never computed:
   * `undefined` when no count is cached, when the one cached is the remembered "unknown", when Redis
   * is absent or failing, and for an organisation's buyer while the channel's allow-listed set is not
   * cached (the audience is then not known without a read).
   */
  async knownTotalItems(listing: ProductCountListing, audience: ProductAudience): Promise<number | undefined> {
    let named: readonly string[] | null = [];
    if (audience.organizationId !== null) {
      const raw = await this.#readRaw(`${ALLOW_LISTED_ORGANIZATIONS_KEY_PREFIX}${listing.channelId}`);
      named = raw.status === 'hit' ? parseOrganizationIds(raw.value) : null;
    }
    if (named === null) return undefined;
    const cached = await this.#read(ProductCountCache.keyFor(listing, audienceKey(audience, named)));
    return cached.status === 'hit' && cached.value !== null ? cached.value : undefined;
  }

  async #allowListed(channelId: string): Promise<readonly string[]> {
    const key = `${ALLOW_LISTED_ORGANIZATIONS_KEY_PREFIX}${channelId}`;
    return this.#shared(key, async () => {
      const cached = await this.#readRaw(key);
      if (cached.status === 'hit') {
        const parsed = parseOrganizationIds(cached.value);
        if (parsed !== null) return parsed;
      }
      const named = await this.deps.allowListedOrganizationIds(channelId);
      if (cached.status !== 'unavailable') {
        await this.#write(key, JSON.stringify(named), PRODUCT_COUNT_TTL_SECONDS);
      }
      return named;
    });
  }

  /** One computation per key while it is in flight; dropped once it settles. */
  #shared<T>(key: string, compute: () => Promise<T>): Promise<T> {
    const running = this.#inFlight.get(key);
    if (running !== undefined) return running as Promise<T>;
    const started = compute().finally(() => this.#inFlight.delete(key));
    this.#inFlight.set(key, started);
    return started;
  }

  async #read(
    key: string,
  ): Promise<{ status: 'hit'; value: number | null } | { status: 'miss' } | { status: 'unavailable' }> {
    const raw = await this.#readRaw(key);
    if (raw.status !== 'hit') return raw;
    if (raw.value === UNKNOWN) return { status: 'hit', value: null };
    const value = Number(raw.value);
    return Number.isSafeInteger(value) && value >= 0 ? { status: 'hit', value } : { status: 'miss' };
  }

  async #readRaw(
    key: string,
  ): Promise<{ status: 'hit'; value: string } | { status: 'miss' } | { status: 'unavailable' }> {
    if (this.deps.redis === undefined) return { status: 'unavailable' };
    try {
      const value = await this.deps.redis.get(key);
      return value === null ? { status: 'miss' } : { status: 'hit', value };
    } catch (err) {
      this.deps.log?.warn({ err }, 'catalog: product count cache unreadable; counting without it');
      return { status: 'unavailable' };
    }
  }

  async #write(key: string, value: string, seconds: number): Promise<void> {
    if (this.deps.redis === undefined) return;
    try {
      await this.deps.redis.set(key, value, 'EX', seconds);
    } catch (err) {
      this.deps.log?.warn({ err }, 'catalog: product count cache unwritable; answering without storing');
    }
  }
}

/**
 * The organisations named on any allow-list that can apply on `channelId`: a product's own
 * `allowed_organization_ids`, and those of the channel's `product_channel_scopes` rows. An
 * over-approximation by design — a product row a channel scope overrides still contributes — which
 * costs an extra cache key, never a wrong count. Measured at 38 ms over 300 000 products
 * (`specs/221-numbered-pagination/` research R-3).
 */
export async function readAllowListedOrganizationIds(em: EntityManager, channelId: string): Promise<string[]> {
  const nonEmpty = (column: string): string =>
    `(case when jsonb_typeof(${column}) = 'array' then jsonb_array_length(${column}) else 0 end) > 0`;
  const rows = await em.execute<Array<{ organization_id: string }>>(
    `select distinct t.organization_id from (` +
      `select jsonb_array_elements_text(p.allowed_organization_ids) as organization_id from products p ` +
      `where ${nonEmpty('p.allowed_organization_ids')} ` +
      `union all ` +
      `select jsonb_array_elements_text(c.allowed_organization_ids) from product_channel_scopes c ` +
      `where c.sales_channel_id = ? and ${nonEmpty('c.allowed_organization_ids')}` +
      `) t`,
    [channelId],
  );
  return rows.map((r) => r.organization_id);
}

/** `org:<id>` for an organisation `named` holds, else `auth` for a signed-in caller, else `anon`. */
function audienceKey(audience: ProductAudience, named: readonly string[]): string {
  if (audience.organizationId !== null && named.includes(audience.organizationId)) return `org:${audience.organizationId}`;
  return audience.authenticated ? 'auth' : 'anon';
}

/** The audience a key of {@link audienceKey} stands for; only `org:<id>` counts with the organisation. */
function countedAudience(keyed: string, audience: ProductAudience): ProductAudience {
  if (keyed === 'anon') return { organizationId: null, authenticated: false };
  if (keyed === 'auth') return { organizationId: null, authenticated: true };
  return audience;
}

function parseOrganizationIds(raw: string): string[] | null {
  try {
    const stored: unknown = JSON.parse(raw);
    return Array.isArray(stored) && stored.every((v) => typeof v === 'string') ? stored : null;
  } catch {
    return null;
  }
}
