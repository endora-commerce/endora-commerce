import {
  CATALOG_PRODUCT_STOREFRONT_CACHE_TAGS as TAGS,
  SearchIndexProductsSyncedEventSchema,
  type ProductRuleGovernancePort,
} from '@endora-commerce/contracts';
import { boundedLogValue } from './bounded-log-value.js';

/** At most this many tags in one call to the storefront's revalidate endpoint. */
const TAGS_PER_CALL = 200;

/** The quiet period after the last announcement before a batch is sent. */
export const REVALIDATION_DEBOUNCE_MS = 150;

/** The longest an announcement waits while announcements keep arriving. */
const REVALIDATION_MAX_WAIT_MS = 1_000;

/**
 * How often product address changes may drop the listing and search reads (issue #3212): at once,
 * then at most once in this time, the last one always. An import that renames thousands of products
 * announces them for minutes, and each drop has every listing read again.
 */
export const LISTINGS_DROP_INTERVAL_MS = 30_000;

/**
 * The most products one batch names. Past it the batch drops the shared tag once —
 * every product-page read — rather than reading and posting thousands of keys.
 */
export const REVALIDATION_MAX_PENDING = 500;

/**
 * The most channel ids one batch keeps to ask about. Past it the batch counts as naming every
 * channel: the listing reads are dropped when any channel is governed (spec 202, R-22 item 8 —
 * `search.index.products_synced` is a hint, and over-invalidating is harmless).
 */
export const REVALIDATION_MAX_CHANNELS = 200;

export interface ProductPageRevalidationDeps {
  /** The storefront revalidator (`StorefrontRevalidator`): a no-op while it is not configured. */
  revalidator: { readonly enabled: boolean; revalidate(tags: string[]): Promise<void> };
  /** Every key a product page may have been asked by besides the id: slug, URL keys, former keys. */
  keysOf: (productIds: readonly string[]) => Promise<string[]>;
  /**
   * Spec 202 (FR-059, FR-061) — the sales channels a website rule governs, read once per batch
   * that carries a membership change or a search index catch-up (`indexSynced`). Absent ⇒ none
   * is governed. See {@link governedChannelIdsSource}.
   */
  governedChannelIds?: () => Promise<ReadonlySet<string>>;
  log?: { warn: (obj: unknown, msg: string) => void };
}

/**
 * Feature 163 (T155 finding CACHE-1) — drops the storefront's cached product-page
 * reads of a product after a committed write that can change whether or where it is
 * available: status at any scope, publication window, audience, archive and restore,
 * URL keys, channel membership, and every bulk path that does one of those. Every
 * `product.updated.v1` counts, so a gallery, attachment or name change drops the
 * product's page too — the event does not say which writes are availability writes.
 *
 * The storefront tags each product-page read with the key it was asked by
 * (`CATALOG_PRODUCT_STOREFRONT_CACHE_TAGS.productKey`): the URL key or slug of the
 * resolve, the product id of the detail. So a product's tags are its id, its slug, its
 * URL keys and its former keys (a changed key's old spelling stays as a redirect row;
 * a deleted product's former keys arrive with its announcement, the rows being gone).
 *
 * Bounded (security review M2): a trailing debounce gathers a bulk operation into one
 * batch; past {@link REVALIDATION_MAX_PENDING} products the batch drops the shared tag
 * once; and one batch is in flight at a time — announcements made meanwhile wait in the
 * capped pending set, so a hung storefront grows nothing. Best-effort: a failed key
 * read or call is logged, and never reaches the write that announced it; a pending batch
 * is lost if the process exits within the debounce window (the reads then go stale for at
 * most their 60 s window).
 */
/**
 * The events after which one product's cached storefront pages are dropped
 * (`productChanged`): the availability-changing writes of feature 163 (T155
 * finding CACHE-1), and a saved content attribute value (feature 172, FR-035) —
 * which has an event of its own precisely so it re-indexes nothing. A new product counts too: it may
 * take a key by which a page block still reads the product that had it before (issue #3088).
 */
export const PRODUCT_PAGE_CHANGE_EVENTS = [
  'product.created.v1',
  'product.updated.v1',
  'product.archived.v1',
  'product.content.updated.v1',
] as const;

/**
 * The subscriber for {@link PRODUCT_PAGE_CHANGE_EVENTS}: the payload's `productId`, if it names one,
 * and whether the product's URL keys are among its `changedFields`.
 */
export function productPageChangeHandler(
  revalidation: () => Pick<ProductPageRevalidation, 'productChanged' | 'addressChanged'>,
): (payload: unknown) => void {
  return (payload) => {
    const { productId, changedFields } = (payload ?? {}) as { productId?: unknown; changedFields?: unknown };
    if (typeof productId !== 'string') return;
    if (Array.isArray(changedFields) && changedFields.includes('urlKeys')) revalidation().addressChanged(productId);
    else revalidation().productChanged(productId);
  };
}

/**
 * Spec 202 (FR-073) — the governed channel ids behind `catalog`'s presence probe of
 * `product_visibility_rules` (`productRuleGovernancePort`, `degrades-without`): off or absent,
 * nothing is governed and the port is not asked.
 */
export function governedChannelIdsSource(deps: {
  isPresent: () => boolean;
  port: () => Pick<ProductRuleGovernancePort, 'governedChannels'>;
}): () => Promise<ReadonlySet<string>> {
  return async () => {
    if (!deps.isPresent()) return new Set();
    return new Set((await deps.port().governedChannels()).map((g) => g.salesChannelId));
  };
}

/**
 * Spec 202 (research R-21 as amended, R-22 item 8) — the subscriber for
 * `search.index.products_synced`. The event is a hint: only its channel ids are read. A payload
 * that does not parse is logged (the payload and every issue, bounded and redacted by
 * {@link boundedLogValue}) and counts as naming every channel, so a governed channel's listings
 * are dropped rather than left on a pre-catch-up answer.
 */
export function indexSyncedHandler(
  revalidation: () => Pick<ProductPageRevalidation, 'indexSynced' | 'configured'>,
  log: { warn: (obj: unknown, msg: string) => void },
): (payload: unknown) => void {
  // One handler per module registration, so one warn per process.
  let warnedUnconfigured = false;
  return (payload) => {
    if (!revalidation().configured) {
      // The draining process (a worker) dispatches this event: without the storefront settings
      // there, a governed channel's listings keep their pre-catch-up answer for up to 60 s.
      if (!warnedUnconfigured) {
        warnedUnconfigured = true;
        log.warn(
          { storefrontRevalidationConfigured: false, requires: ['STOREFRONT_BASE_URL', 'REVALIDATE_SECRET'] },
          '[catalog] search.index.products_synced received but storefront revalidation is not configured in this process; set STOREFRONT_BASE_URL and REVALIDATE_SECRET for the worker too',
        );
      }
      return;
    }
    const parsed = SearchIndexProductsSyncedEventSchema.safeParse(payload);
    if (parsed.success) {
      revalidation().indexSynced(parsed.data.channelIds);
      return;
    }
    log.warn(
      // Kept whole where small; bounded and redacted where not (`boundedLogValue`).
      { payload: boundedLogValue(payload), issues: boundedLogValue(parsed.error.issues) },
      '[catalog] product page revalidation: search.index.products_synced did not parse; every channel counts as caught up',
    );
    revalidation().indexSynced('every');
  };
}

export class ProductPageRevalidation {
  readonly #pending = new Set<string>();
  /** Channels whose membership changed in this batch — asked once whether a rule governs one. */
  readonly #channels = new Set<string>();
  /** The batch names every channel: an unparsable announcement, or more than {@link REVALIDATION_MAX_CHANNELS}. */
  #everyChannel = false;
  /** Keys that cannot be read from the database any more (a deleted product's former keys). */
  readonly #extraKeys = new Set<string>();
  /** Deleted products: their batch falls back to the shared tag when the keys cannot be read. */
  #removed = false;
  #overflow = false;
  /** A product's address changed since the listing reads were last dropped for one. */
  #addressChanged = false;
  #listingsDroppedAt: number | null = null;
  #listingsTimer: ReturnType<typeof setTimeout> | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #firstPendingAt: number | null = null;
  #inFlight: Promise<void> | null = null;

  constructor(private readonly deps: ProductPageRevalidationDeps) {}

  /** Whether the storefront revalidator has its settings in this process; without them every call is a no-op. */
  get configured(): boolean {
    return this.deps.revalidator.enabled;
  }

  /** A committed write changed what the product's page may answer. */
  productChanged(productId: string): void {
    if (!this.deps.revalidator.enabled) return;
    this.#add(productId);
    this.#schedule();
  }

  /**
   * A product's URL keys changed: its pages are dropped as for {@link productChanged}, and the
   * listing and search reads too, which link the old address (issue #3212). Their 60 s window is not
   * enough: Next answers the first visitor after it from the old copy, however old. At most once per
   * {@link LISTINGS_DROP_INTERVAL_MS}. Listings read the keys from the database, not from the search
   * index, so there is no catch-up to wait for.
   */
  addressChanged(productId: string): void {
    if (!this.deps.revalidator.enabled) return;
    this.#addressChanged = true;
    this.productChanged(productId);
  }

  /**
   * A product joined or left `channelId` (`sales_channels.membership_changed`). Its pages are
   * dropped as for {@link productChanged}; when a website rule governs the channel, the batch also
   * drops every listing and search read once (spec 202, owner ruling 2026-11-30): the storefront
   * then shows the rule's set from the next request, not after an idle key's stale first answer.
   * A channel no rule governs keeps the listings' 60 s window (spec 163).
   */
  membershipChanged(productId: string, channelId: string): void {
    if (!this.deps.revalidator.enabled) return;
    this.#add(productId);
    this.#addChannels([channelId]);
    this.#schedule();
  }

  /**
   * `search`'s index caught up on the membership changes of `channelIds`
   * (`search.index.products_synced`; spec 202, R-21 as amended, R-22 item 8). With the index
   * updates queued, the drop at the membership commit lands before the index holds the admitted
   * products, so a Meilisearch-backed listing or search read re-cached in between would keep the
   * pre-catch-up answer: when a named channel is governed, the batch drops the listing and search
   * reads once more. No product page is dropped — the membership change already did that.
   * `'every'`: the announcement could not be read, so any governed channel counts.
   */
  indexSynced(channelIds: readonly string[] | 'every'): void {
    if (!this.deps.revalidator.enabled || !this.deps.governedChannelIds) return;
    if (channelIds !== 'every' && channelIds.length === 0) return;
    if (channelIds === 'every') this.#everyChannel = true;
    else this.#addChannels(channelIds);
    this.#schedule();
  }

  /** A product was deleted; `formerKeys` are the keys its write removed. */
  productRemoved(productId: string, formerKeys: readonly string[]): void {
    if (!this.deps.revalidator.enabled) return;
    this.#add(productId);
    if (!this.#overflow) for (const key of formerKeys) this.#extraKeys.add(key);
    this.#removed = true;
    this.#schedule();
  }

  /** Resolves once nothing is in flight. */
  async idle(): Promise<void> {
    while (this.#inFlight) await this.#inFlight;
  }

  #addChannels(channelIds: readonly string[]): void {
    if (!this.deps.governedChannelIds || this.#everyChannel) return;
    // Governed ids are stored lower-case; a UUID in another spelling names the same channel.
    for (const id of channelIds) this.#channels.add(id.toLowerCase());
    if (this.#channels.size > REVALIDATION_MAX_CHANNELS) {
      this.#everyChannel = true;
      this.#channels.clear();
    }
  }

  #add(productId: string): void {
    if (this.#overflow) return;
    this.#pending.add(productId);
    if (this.#pending.size > REVALIDATION_MAX_PENDING) {
      this.#overflow = true;
      this.#pending.clear();
      this.#extraKeys.clear();
    }
  }

  #schedule(): void {
    const now = Date.now();
    this.#firstPendingAt ??= now;
    if (this.#timer) clearTimeout(this.#timer);
    const wait = Math.min(REVALIDATION_DEBOUNCE_MS, this.#firstPendingAt + REVALIDATION_MAX_WAIT_MS - now);
    this.#timer = setTimeout(() => this.#flush(), Math.max(0, wait));
    // Best-effort: a pending batch never keeps the process alive on shutdown.
    this.#timer.unref?.();
  }

  /** How long the listing reads still wait for the next drop an address change asks for. */
  #listingsWait(): number {
    return this.#listingsDroppedAt === null ? 0 : Math.max(0, this.#listingsDroppedAt + LISTINGS_DROP_INTERVAL_MS - Date.now());
  }

  /** An address change that came too soon after a drop: one batch once the interval is over. */
  #scheduleListings(): void {
    if (!this.#addressChanged || this.#listingsTimer) return;
    this.#listingsTimer = setTimeout(() => {
      this.#listingsTimer = null;
      this.#schedule();
    }, this.#listingsWait());
    this.#listingsTimer.unref?.();
  }

  #flush(): void {
    this.#timer = null;
    // One batch at a time: what arrives meanwhile is sent once this one settles.
    if (this.#inFlight) return;
    const dropListings = this.#addressChanged && this.#listingsWait() === 0;
    if (dropListings) {
      this.#addressChanged = false;
      this.#listingsDroppedAt = Date.now();
    }
    this.#scheduleListings();
    const ids = [...this.#pending];
    const extraKeys = [...this.#extraKeys];
    const removed = this.#removed;
    const overflow = this.#overflow;
    const channels: string[] | 'every' = this.#everyChannel ? 'every' : [...this.#channels];
    this.#channels.clear();
    this.#everyChannel = false;
    this.#pending.clear();
    this.#extraKeys.clear();
    this.#removed = false;
    this.#overflow = false;
    this.#firstPendingAt = null;
    if (ids.length === 0 && !overflow && !dropListings && channels !== 'every' && channels.length === 0) return;
    this.#inFlight = this.#send(ids, extraKeys, removed, overflow, channels, dropListings).finally(() => {
      this.#inFlight = null;
      if (this.#pending.size > 0 || this.#overflow || this.#channels.size > 0 || this.#everyChannel) this.#schedule();
      // A waiting listing drop whose time came while this batch was in flight.
      this.#scheduleListings();
    });
  }

  async #send(
    ids: string[],
    extraKeys: string[],
    removed: boolean,
    overflow: boolean,
    channels: string[] | 'every',
    dropListings: boolean,
  ): Promise<void> {
    const listings = dropListings || (await this.#touchesGoverned(channels)) ? [TAGS.listings] : [];
    if (overflow) {
      await this.#post([TAGS.product, ...listings]);
      return;
    }
    // Only an index catch-up or a listing drop that waited: no product page to drop.
    if (ids.length === 0) {
      if (listings.length > 0) await this.#post(listings);
      return;
    }
    const keys = new Set<string>([...ids, ...extraKeys]);
    let keysRead = true;
    try {
      for (const key of await this.deps.keysOf(ids)) keys.add(key);
    } catch (err) {
      keysRead = false;
      this.deps.log?.warn({ err, products: ids.length }, '[catalog] product page revalidation: the keys could not be read');
    }
    const tags = [...keys].map(TAGS.productKey).filter((tag) => tag.length <= TAGS.maxLength);
    // A deleted product whose remaining keys are unknown: only the shared tag reaches them.
    if (removed && !keysRead) tags.push(TAGS.product);
    tags.push(...listings);
    for (let i = 0; i < tags.length; i += TAGS_PER_CALL) {
      await this.#post(tags.slice(i, i + TAGS_PER_CALL));
    }
  }

  /**
   * Whether a changed channel is governed. A failed read counts as governed: dropping the listing
   * reads once more than needed is harmless, keeping a governed channel's old set is not.
   */
  async #touchesGoverned(channels: string[] | 'every'): Promise<boolean> {
    if ((channels !== 'every' && channels.length === 0) || !this.deps.governedChannelIds) return false;
    try {
      const governed = await this.deps.governedChannelIds();
      return channels === 'every' ? governed.size > 0 : channels.some((id) => governed.has(id));
    } catch (err) {
      this.deps.log?.warn(
        { err, channels: channels === 'every' ? 'every' : channels.length },
        '[catalog] product page revalidation: the governed channels could not be read',
      );
      return true;
    }
  }

  async #post(tags: string[]): Promise<void> {
    try {
      await this.deps.revalidator.revalidate(tags);
    } catch (err) {
      // `StorefrontRevalidator` logs and swallows its own failures; this guards a
      // revalidator that does not, so nothing ever reaches the announcing write.
      this.deps.log?.warn({ err }, '[catalog] product page revalidation failed');
    }
  }
}
