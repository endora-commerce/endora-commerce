import type {
  CanonicalLandingFilter,
  CatalogAttributeView,
  CatalogProductRecord,
  CatalogSellableProductQuery,
  ChannelUrlFacts,
  StorefrontCategoryLandingIndex,
  StorefrontLandingResolution,
} from '@endora-commerce/contracts';
import { enterSystemScope, rethrowIfModuleDisabled, subscribeWhenReady, type HandshakeAwareSubscriber } from '@endora-commerce/platform/kernel';
import type { LandingChannel } from './landing-page-admin.service.js';
import { landingLogicalPath, landingStorefrontPath, parseLandingSegment, sameLanguage } from './landing-page-addresses.js';
import { landingFilterProblems } from './landing-page-validity.js';
import { landingProductFilter } from './landing-product-filter.js';

/**
 * The per-channel landing index behind both storefront reads
 * (`specs/218-filter-landing-pages/contracts/storefront-api.md` §2 – §3; research R-7, R-20).
 *
 * Per channel, the servable landing pages by category, each with the path of every servable
 * version on the category's effective key in its language (data-model §3: active, filters valid,
 * category reachable on the channel, language offered, a version in it, channel active). Loaded
 * once per channel and kept until a change drops it — this process's own writes and category
 * events through the module's subscribers, any other process's through the Redis channel
 * {@link FILTER_LANDING_PAGES_CHANGED_CHANNEL} — or until {@link LANDING_INDEX_TTL_MS} has passed,
 * the bound for what announces nothing (an attribute definition change).
 *
 * Beside it, the **emptiness record** (research R-20, FR-023): per (page, language), whether the
 * version's listing shows a product to an anonymous visitor, read with one `listSellable` of
 * `limit: 1` when missing or older than {@link LANDING_EMPTINESS_TTL_MS}, at most
 * {@link LANDING_EMPTINESS_CONCURRENCY} reads in flight. It outlives the 60 s reload — product
 * changes announce nothing to this module, so the 15 minutes are its bound — and a change drops the
 * records of the categories it names only: a category import would otherwise make every landing page
 * of the channel read its products again. A failed read leaves the previous answer; with none, the version counts
 * as non-empty, so a catalogue hiccup never withdraws an alternate. The category read carries it for
 * the pages a list of links needs (`hasProducts`, FR-016), and does not wait long for it.
 */

/**
 * Redis pub/sub channel: `{ salesChannelIds: uuid[] | null, categoryIds?: uuid[] }` — every API process
 * drops those channels' indexes, and their emptiness records of those categories (absent: all of them).
 */
export const FILTER_LANDING_PAGES_CHANGED_CHANNEL = 'b2b:filter_landing_pages:changed';
/** The fallback for what announces nothing: a channel's index is reloaded after this age. */
export const LANDING_INDEX_TTL_MS = 60_000;
/** An emptiness answer older than this is read again (research R-20). */
export const LANDING_EMPTINESS_TTL_MS = 15 * 60_000;
/** At most this many emptiness reads in flight per process. */
export const LANDING_EMPTINESS_CONCURRENCY = 8;

/**
 * How many pages of a category the category read finds to list a product before it stops asking: the
 * storefront's 24 links (FR-016) and one, as a landing page leaves itself out of them.
 */
export const LANDING_LINKS_CHECKED = 25;
/** How long the category read waits for emptiness reads; a page not answered by then goes without `hasProducts`. */
export const LANDING_LINKS_WAIT_MS = 300;

/** A stored version, without its Page Builder documents (read on a resolve hit only). */
export interface StoredLandingVersion {
  readonly id: string;
  readonly languageCode: string;
  readonly slug: string;
  readonly title: string;
  readonly metaDescription: string | null;
  readonly heading: string;
  /** When the version's content last changed: the sitemap's `lastmod`. */
  readonly contentChangedAt: string;
}

/** A stored landing page of one channel, with its versions. */
export interface StoredLandingPage {
  readonly id: string;
  readonly categoryId: string;
  readonly filters: readonly CanonicalLandingFilter[];
  readonly signature: string;
  readonly isActive: boolean;
  readonly position: number;
  readonly versions: readonly StoredLandingVersion[];
}

/** One emptiness question: does this page's listing show a product at (channel, L)? */
export interface LandingEmptinessQuery {
  readonly channelId: string;
  readonly categoryId: string;
  readonly filters: readonly CanonicalLandingFilter[];
  readonly languageCode: string;
}

/** A version's two Page Builder documents. */
export interface LandingVersionContent {
  readonly introContent: Record<string, unknown> | null;
  readonly footerContent: Record<string, unknown> | null;
}

/** What the index reads; each member bound to the module's tables or a published port per call. */
export interface LandingIndexSource {
  /** `salesChannelResolutionPort.getById`. */
  channel(id: string): Promise<LandingChannel | null>;
  /** The channel's landing pages with their versions (the module's own tables). */
  pages(channelId: string): Promise<StoredLandingPage[]>;
  /** `catalogAttributeReadPort.listAll`. */
  attributes(): Promise<readonly CatalogAttributeView[]>;
  /** `catalogCategoryReadPort.reachableStorefrontPaths`: category id → language → logical path. */
  reachablePaths(categoryIds: readonly string[], channelId: string): Promise<Map<string, Map<string, string>>>;
  /** The emptiness read — {@link createLandingEmptinessRead}. */
  hasProducts(query: LandingEmptinessQuery): Promise<boolean>;
  /** A version's two Page Builder documents, or `null` once it is gone. */
  content(versionId: string): Promise<LandingVersionContent | null>;
}

/** The part of a Redis client the index publishes with. */
export interface LandingIndexPublisher {
  publish(channel: string, message: string): Promise<unknown>;
}

/** The part of the shared subscriber connection the index listens on. */
export interface LandingIndexSubscriber extends HandshakeAwareSubscriber {
  on(event: 'message', listener: (channel: string, message: string) => void): unknown;
}

export interface LandingPageIndexDeps {
  readonly source: LandingIndexSource;
  /** Absent in a process with no Redis: the TTL is then the only bound across processes. */
  readonly publisher?: LandingIndexPublisher;
  readonly now?: () => number;
  readonly log?: { warn: (obj: object, msg: string) => void };
}

/** A version servable at (channel, L): its path on the category's effective key in L. */
export interface ServableVersion {
  readonly id: string;
  /** The channel's spelling of the language. */
  readonly languageCode: string;
  readonly slug: string;
  readonly title: string;
  readonly metaDescription: string | null;
  readonly heading: string;
  readonly contentChangedAt: string;
  readonly logicalPath: string;
  readonly path: string;
}

/** A page with at least one servable version on its channel. */
export interface ServablePage {
  readonly id: string;
  readonly categoryId: string;
  readonly filters: readonly CanonicalLandingFilter[];
  readonly signature: string;
  readonly position: number;
  /** In the channel's language order. */
  readonly versions: readonly ServableVersion[];
}

interface ChannelIndex {
  readonly channel: LandingChannel | null;
  readonly byCategory: Map<string, ServablePage[]>;
  readonly loadedAt: number;
}

interface EmptinessEntry {
  readonly nonEmpty: boolean;
  readonly checkedAt: number;
}

/**
 * The emptiness records of one (channel, category) and the reads that will fill them. A drop removes
 * the whole object, so a read begun before it writes into an object nothing reads any more.
 */
interface CategoryEmptiness {
  readonly records: Map<string, EmptinessEntry>;
  readonly reading: Map<string, Promise<boolean>>;
}

/** A counting semaphore: at most `limit` of the functions it runs are in flight. */
class Limiter {
  private running = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(private readonly limit: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.running >= this.limit) await new Promise<void>((resolve) => this.waiting.push(resolve));
    this.running += 1;
    try {
      return await fn();
    } finally {
      this.running -= 1;
      this.waiting.shift()?.();
    }
  }
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

function byPositionThenHeading(left: { position: number; heading: string; id: string }, right: { position: number; heading: string; id: string }): number {
  if (left.position !== right.position) return left.position - right.position;
  if (left.heading !== right.heading) return left.heading < right.heading ? -1 : 1;
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

/**
 * The page with its servable versions in the channel's language order (data-model §3), or `null` when none is servable:
 * active, filters valid against `attributes`, category reachable on the channel (present in `paths`), and
 * a version in a language of the channel. The one statement of the predicate: the storefront index, the
 * sitemap source and the URL redirects address source all answer by it (FR-032). Pure; whether the
 * channel itself is active is the caller's to ask.
 */
export function servablePage(
  page: StoredLandingPage,
  channel: ChannelUrlFacts,
  attributes: readonly CatalogAttributeView[],
  paths: ReadonlyMap<string, ReadonlyMap<string, string>>,
): ServablePage | null {
  const categoryPaths = paths.get(page.categoryId);
  if (!page.isActive || categoryPaths === undefined || landingFilterProblems(page.filters, attributes).length > 0) return null;
  const versions = channel.languages.flatMap((languageCode): ServableVersion[] => {
    const version = page.versions.find((entry) => sameLanguage(entry.languageCode, languageCode));
    const categoryPath = categoryPaths.get(languageCode);
    if (version === undefined || categoryPath === undefined) return [];
    return [
      {
        id: version.id,
        languageCode,
        slug: version.slug,
        title: version.title,
        metaDescription: version.metaDescription,
        heading: version.heading,
        contentChangedAt: version.contentChangedAt,
        logicalPath: landingLogicalPath(categoryPath, version.slug),
        path: landingStorefrontPath(categoryPath, version.slug, languageCode, channel),
      },
    ];
  });
  if (versions.length === 0) return null;
  return { id: page.id, categoryId: page.categoryId, filters: page.filters, signature: page.signature, position: page.position, versions };
}

/** The servable pages among `stored`, the channel's own ({@link servablePage}); none on an inactive channel. */
export function servableLandingPages(
  channel: LandingChannel,
  stored: readonly StoredLandingPage[],
  attributes: readonly CatalogAttributeView[],
  paths: ReadonlyMap<string, ReadonlyMap<string, string>>,
): ServablePage[] {
  if (!channel.active) return [];
  return stored.flatMap((page) => servablePage(page, channel, attributes, paths) ?? []);
}

export class LandingPageIndex {
  private readonly indexes = new Map<string, ChannelIndex>();
  /** The load in flight per channel. A drop removes it, and a load no longer named here is not kept. */
  private readonly loading = new Map<string, Promise<ChannelIndex>>();
  /** By `<channelId>|<categoryId>`. */
  private readonly emptiness = new Map<string, CategoryEmptiness>();
  private readonly limiter = new Limiter(LANDING_EMPTINESS_CONCURRENCY);
  private subscriber: LandingIndexSubscriber | null = null;
  private readonly now: () => number;

  constructor(private readonly deps: LandingPageIndexDeps) {
    this.now = deps.now ?? (() => Date.now());
  }

  // -------------------------------------------------------------------------
  // The two storefront reads
  // -------------------------------------------------------------------------

  /**
   * §2 — the category's servable pages in `languageCode` (the channel's spelling), by position then
   * heading, the first ones with what the emptiness record says of them ({@link knownProducts}).
   */
  async categoryLandingPages(channelId: string, categoryId: string, languageCode: string): Promise<StorefrontCategoryLandingIndex> {
    const index = await this.channelIndex(channelId);
    const entries = (index.byCategory.get(categoryId) ?? [])
      .flatMap((page) => {
        const version = page.versions.find((entry) => sameLanguage(entry.languageCode, languageCode));
        return version === undefined ? [] : [{ id: page.id, heading: version.heading, position: page.position, page, version }];
      })
      .sort(byPositionThenHeading);
    const known = await this.knownProducts(channelId, entries);
    const landingPages = entries.map(({ id, heading, position, page, version }) => {
      const hasProducts = known.get(id);
      return { id, signature: page.signature, path: version.path, heading, position, ...(hasProducts === undefined ? {} : { hasProducts }) };
    });
    return { categoryId, languageCode, landingPages };
  }

  /**
   * What the emptiness record says of the pages a list of links needs, in its order: until
   * {@link LANDING_LINKS_CHECKED} of them list a product, so a category with very many pages does not
   * read them all. Records are read when missing or stale, for at most {@link LANDING_LINKS_WAIT_MS}:
   * a slow catalogue never holds a category page. What was asked and not answered in time is
   * recorded for the next request.
   */
  private async knownProducts(channelId: string, entries: readonly { page: ServablePage; version: ServableVersion }[]): Promise<Map<string, boolean>> {
    const known = new Map<string, boolean>();
    if (entries.length === 0) return known;
    let late = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wait = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        late = true;
        resolve();
      }, LANDING_LINKS_WAIT_MS);
    });
    try {
      let listed = 0;
      for (let start = 0; start < entries.length && listed < LANDING_LINKS_CHECKED && !late; start += LANDING_EMPTINESS_CONCURRENCY) {
        const reads = entries.slice(start, start + LANDING_EMPTINESS_CONCURRENCY).map(async ({ page, version }) => {
          const nonEmpty = await this.nonEmpty(channelId, page, version.languageCode);
          known.set(page.id, nonEmpty);
          if (nonEmpty) listed += 1;
        });
        await Promise.race([Promise.all(reads), wait]);
      }
    } finally {
      clearTimeout(timer);
    }
    return known;
  }

  /**
   * §3 — what a `/c/<key>/<segment>` request at L is: the landing page, a redirect, or `null`
   * (`404 FILTER_LANDING_PAGE_NOT_FOUND`). `rawSegment` is decoded once here.
   */
  async resolve(channelId: string, categoryId: string, rawSegment: string, languageCode: string): Promise<StorefrontLandingResolution | null> {
    const segment = parseLandingSegment(rawSegment);
    if (segment === null) return null;
    const index = await this.channelIndex(channelId);
    if (index.channel === null) return null;
    const pages = index.byCategory.get(categoryId) ?? [];
    const atL = (page: ServablePage) => page.versions.find((version) => sameLanguage(version.languageCode, languageCode));

    // Steps 1 and 2: the slug at L, in its stored spelling or another one.
    for (const page of pages) {
      const version = atL(page);
      if (version === undefined || version.slug !== segment.normalised) continue;
      if (!segment.wasNormal) return { kind: 'redirect', path: version.path, permanent: true };
      return this.landing(index.channel, page, version);
    }
    // Step 3: the slug of another servable language of a page — temporarily to its version at L.
    for (const page of pages) {
      const other = page.versions.find((version) => !sameLanguage(version.languageCode, languageCode) && version.slug === segment.normalised);
      const version = atL(page);
      // Two pages may use one slug in different languages: go on to the one that has a version at L.
      if (other === undefined || version === undefined) continue;
      return { kind: 'redirect', path: version.path, permanent: false };
    }
    return null;
  }

  private async landing(channel: LandingChannel, page: ServablePage, version: ServableVersion): Promise<StorefrontLandingResolution | null> {
    const [content, listed] = await Promise.all([
      this.deps.source.content(version.id),
      // The version asked for is named whatever its record says: the page decides its own directive.
      Promise.all(page.versions.map(async (entry) => (entry === version ? true : this.nonEmpty(channel.id, page, entry.languageCode)))),
    ]);
    if (content === null) return null;
    const alternates = page.versions.filter((_, i) => listed[i]);
    const defaultVersion = alternates.find((entry) => sameLanguage(entry.languageCode, channel.defaultLanguage));
    return {
      kind: 'landing',
      id: page.id,
      categoryId: page.categoryId,
      languageCode: version.languageCode,
      filters: page.filters.map((filter) => ({ attributeKey: filter.attributeKey, values: [...filter.values] })),
      title: version.title,
      metaDescription: version.metaDescription,
      heading: version.heading,
      introContent: content.introContent ?? null,
      footerContent: content.footerContent ?? null,
      paths: {
        canonical: version.path,
        alternates: alternates.map((entry) => ({ languageCode: entry.languageCode, path: entry.path })),
        xDefault: defaultVersion?.logicalPath ?? null,
      },
    };
  }

  // -------------------------------------------------------------------------
  // Invalidation
  // -------------------------------------------------------------------------

  /**
   * Drop this process's indexes of the channels named (`null`: every channel), and their emptiness
   * records of the categories named (`null`: every category). A load or a read in flight for what is
   * dropped still answers its caller and is not kept; one for anything else is.
   */
  dropLocal(salesChannelIds: readonly string[] | null, categoryIds: readonly string[] | null = null): void {
    if (salesChannelIds === null) {
      this.indexes.clear();
      this.loading.clear();
      if (categoryIds === null) this.emptiness.clear();
      else for (const key of [...this.emptiness.keys()]) if (categoryIds.some((categoryId) => key.endsWith(`|${categoryId}`))) this.emptiness.delete(key);
      return;
    }
    for (const id of salesChannelIds) {
      this.indexes.delete(id);
      this.loading.delete(id);
      if (categoryIds !== null) {
        for (const categoryId of categoryIds) this.emptiness.delete(`${id}|${categoryId}`);
        continue;
      }
      for (const key of [...this.emptiness.keys()]) if (key.startsWith(`${id}|`)) this.emptiness.delete(key);
    }
  }

  /**
   * Drop locally and tell every other process. A failed publish is logged and left to the TTL:
   * the write that caused it has committed and must not fail on it.
   */
  async publishDrop(salesChannelIds: readonly string[] | null, categoryIds: readonly string[] | null = null): Promise<void> {
    this.dropLocal(salesChannelIds, categoryIds);
    if (this.deps.publisher === undefined) return;
    try {
      await this.deps.publisher.publish(FILTER_LANDING_PAGES_CHANGED_CHANNEL, JSON.stringify({ salesChannelIds, ...(categoryIds === null ? {} : { categoryIds }) }));
    } catch (err) {
      this.deps.log?.warn({ err }, 'filter_landing_pages: could not announce an index drop; other processes reload within 60 s');
    }
  }

  /** Arm the cross-process subscriber on the shared connection. Idempotent; after a failure the next call tries again. */
  async start(subscriber: LandingIndexSubscriber): Promise<void> {
    if (this.subscriber !== null) return;
    this.subscriber = subscriber;
    try {
      await subscribeWhenReady(subscriber, FILTER_LANDING_PAGES_CHANGED_CHANNEL);
    } catch (err) {
      this.subscriber = null;
      throw err;
    }
    // A pub/sub callback has no caller to inherit a scope from, so it opens its own around the drop;
    // nothing here reads a row.
    subscriber.on('message', (channel, message) => {
      if (channel !== FILTER_LANDING_PAGES_CHANGED_CHANNEL) return;
      void enterSystemScope('filter_landing_pages: landing index changed', () => this.handleMessage(message), { entryPoint: 'message' }).catch(() =>
        this.dropLocal(null),
      );
    });
  }

  /** Apply one message of the changed channel; one it cannot read drops everything. */
  handleMessage(message: string): void {
    try {
      const parsed = JSON.parse(message) as { salesChannelIds?: unknown; categoryIds?: unknown };
      if (parsed.salesChannelIds === null || isStringArray(parsed.salesChannelIds)) {
        this.dropLocal(parsed.salesChannelIds, isStringArray(parsed.categoryIds) ? parsed.categoryIds : null);
        return;
      }
    } catch {
      // fall through
    }
    this.dropLocal(null);
  }

  // -------------------------------------------------------------------------
  // Loading
  // -------------------------------------------------------------------------

  private async channelIndex(channelId: string): Promise<ChannelIndex> {
    const hit = this.indexes.get(channelId);
    if (hit !== undefined && this.now() - hit.loadedAt < LANDING_INDEX_TTL_MS) return hit;
    const pending = this.loading.get(channelId);
    if (pending !== undefined) return pending;
    const load = this.load(channelId).then(
      (index) => {
        if (this.loading.get(channelId) === load) {
          this.loading.delete(channelId);
          this.indexes.set(channelId, index);
        }
        return index;
      },
      (err: unknown) => {
        if (this.loading.get(channelId) === load) this.loading.delete(channelId);
        throw err;
      },
    );
    this.loading.set(channelId, load);
    return load;
  }

  private async load(channelId: string): Promise<ChannelIndex> {
    const loadedAt = this.now();
    const channel = await this.deps.source.channel(channelId);
    const byCategory = new Map<string, ServablePage[]>();
    if (channel === null || !channel.active) return { channel, byCategory, loadedAt };
    const stored = (await this.deps.source.pages(channelId)).filter((page) => page.isActive);
    if (stored.length === 0) return { channel, byCategory, loadedAt };
    const [attributes, paths] = await Promise.all([
      this.deps.source.attributes(),
      this.deps.source.reachablePaths([...new Set(stored.map((page) => page.categoryId))], channelId),
    ]);
    for (const page of servableLandingPages(channel, stored, attributes, paths)) {
      const list = byCategory.get(page.categoryId) ?? [];
      list.push(page);
      byCategory.set(page.categoryId, list);
    }
    return { channel, byCategory, loadedAt };
  }

  // -------------------------------------------------------------------------
  // The emptiness record
  // -------------------------------------------------------------------------

  /** Whether the record says the version at `languageCode` lists a product, read when missing or stale. */
  async nonEmpty(channelId: string, page: ServablePage, languageCode: string): Promise<boolean> {
    const bucketKey = `${channelId}|${page.categoryId}`;
    const bucket: CategoryEmptiness = this.emptiness.get(bucketKey) ?? { records: new Map(), reading: new Map() };
    this.emptiness.set(bucketKey, bucket);
    // The filters are part of the key: a process that has not yet heard of a change to them must not
    // answer the new filters with what the old ones listed.
    const key = `${page.id}|${languageCode.toLowerCase()}|${page.signature}`;
    const previous = bucket.records.get(key);
    if (previous !== undefined && this.now() - previous.checkedAt < LANDING_EMPTINESS_TTL_MS) return previous.nonEmpty;
    const pending = bucket.reading.get(key);
    if (pending !== undefined) return pending;
    const read = this.limiter
      .run(() => this.deps.source.hasProducts({ channelId, categoryId: page.categoryId, filters: page.filters, languageCode }))
      .then(
        (nonEmpty) => {
          bucket.records.set(key, { nonEmpty, checkedAt: this.now() });
          return nonEmpty;
        },
        (err: unknown) => {
          // `catalog` cannot be switched off, but a closed gate must still reach the caller.
          rethrowIfModuleDisabled(err);
          // A failed read is not an answer: the previous one stands, and with none the version is
          // named — withdrawing an alternate on a catalogue hiccup would cost more than a stale one.
          this.deps.log?.warn({ err, landingPageId: page.id, languageCode }, 'filter_landing_pages: could not read whether a landing page lists a product');
          return previous?.nonEmpty ?? true;
        },
      )
      .finally(() => bucket.reading.delete(key));
    bucket.reading.set(key, read);
    return read;
  }
}

/** What the emptiness read asks of the catalogue and the channel membership. */
export interface LandingEmptinessReadDeps {
  /** `catalogAttributeReadPort.listAll`. */
  attributes(): Promise<readonly CatalogAttributeView[]>;
  /** `catalogCategoryReadPort.listProductIdsInSubtree`. */
  productIdsInSubtree(categoryId: string): Promise<string[]>;
  /** `salesChannelMembershipPort.filterEntityIdsAvailableInChannel(channelId, 'product', ids)`. */
  productsInChannel(channelId: string, productIds: readonly string[]): Promise<string[]>;
  /** `catalogProductFilterPort.listSellable`. */
  listSellable(query: CatalogSellableProductQuery): Promise<CatalogProductRecord[]>;
}

/**
 * The emptiness read of research R-20: one `listSellable` of `limit: 1` over the category's subtree
 * ∩ the channel's membership, with the landing filter and the scope `{ channelId, languageTag: L }`
 * — effective availability at (channel, L) for the anonymous audience, the same floor the editor's
 * counts read (`LandingPageAdminService.validate`).
 */
export function createLandingEmptinessRead(deps: LandingEmptinessReadDeps): (query: LandingEmptinessQuery) => Promise<boolean> {
  return async (query) => {
    const subtree = await deps.productIdsInSubtree(query.categoryId);
    const productIds = subtree.length === 0 ? [] : await deps.productsInChannel(query.channelId, subtree);
    if (productIds.length === 0) return false;
    const attributes = await deps.attributes();
    const products = await deps.listSellable({
      productIds,
      filter: landingProductFilter(query.filters, attributes),
      scope: { channelId: query.channelId, languageTag: query.languageCode },
      limit: 1,
    });
    return products.length > 0;
  };
}
