import {
  addressClassKey,
  FILTER_LANDING_PAGES_CHANGED_EVENT,
  filterLandingPagesChangedEventSchema,
  type AddressClass,
  type AdminViewerContext,
  type CatalogAttributeView,
  type ChangedAddresses,
  type CompiledEntityAddresses,
  type TrackedAddress,
  type UrlAddressSource,
} from '@endora-commerce/contracts';
import type { LandingChannel } from './landing-page-admin.service.js';
import { parseLandingSegment, sameLanguage } from './landing-page-addresses.js';
import { servableLandingPages, type ServablePage, type StoredLandingPage } from './landing-page-index.js';

/**
 * `specs/218-filter-landing-pages/` T071 — the `filter_landing_page` address source contributed to
 * `url_redirects`' `urlAddressSourceRegistry` (research R-9, `contracts/sources-and-events.md` §4,
 * FR-030, FR-032), against the `UrlAddressSource` contract of `packages/contracts/src/url-redirects.ts`.
 *
 * - **Addresses** are logical paths, `/c/<category key at L>/<slug>`; `url_redirects` adds the
 *   language prefix. A version has one only while it is servable at (channel, L) —
 *   {@link servableLandingPages}, the predicate the storefront index serves by: the page active, its
 *   filters valid, its category reachable on the channel (`catalogCategoryReadPort
 *   .reachableStorefrontPaths`, so which categories a channel shows is catalog's answer), a version
 *   in L, L a language of the channel, the channel active. Always `public`: landing pages have no
 *   audience.
 * - **`classifyPaths`** answers `live` for exactly those addresses and nothing else, never `former`:
 *   an inactive, needs-attention or category-unreachable page's address answers "not found", so a
 *   rule whose source it is must not be compiled away on its account (review S3, FR-032).
 * - **Moves are tracked** (`tracksMoves`): a slug change, or a key change of the category, leaves
 *   `url_redirects`' automatic rule from the former address. `addressesOf` and `listAddresses`
 *   answer one {@link TrackedAddress} per servable (page, language); landing pages have no
 *   dependents, and keep no former address of their own (`formerAddresses` is empty).
 * - **`changedIds`** reads the module's own `filter_landing_pages.changed.v1`, which every landing
 *   Command emits and the module's category subscribers re-emit in landing ids, and the kernel's
 *   `sales_channels.membership_changed` for a category: see {@link changedLandingPageIds}.
 * - **Administrators**: `visibleToAdmin`, `resolveKeys` and `labels` answer only for an administrator
 *   who may read landing pages (`filter_landing_pages:read`, the permission of the module's own
 *   list) or for the system (`adminUserId` `null`); to anyone else no page is visible, resolvable
 *   or named (research R-9), as the CMS and catalog sources apply their own read permissions.
 */

export const LANDING_ADDRESS_ENTITY_TYPE = 'filter_landing_page';

/**
 * A category joining or leaving a channel: it can change which categories the channel shows (issue
 * #2680), and with them the address of every landing page there. The rule itself is the catalog
 * read's (`reachableStorefrontPaths`), not this module's.
 */
const MEMBERSHIP_CHANGED_EVENT = 'sales_channels.membership_changed';

/** A stored landing page with what the address source names it by. */
export interface LandingAddressPage extends StoredLandingPage {
  readonly salesChannelId: string;
  readonly code: string;
}

/** The module's own tables, as the address source reads them; every list in page id order. */
export interface LandingAddressStore {
  /** The pages of `ids`, on any channel. */
  pagesByIds(ids: readonly string[]): Promise<LandingAddressPage[]>;
  /** The channel's next `limit` pages after `after` (a page id, or `null` for the first). */
  pagesOfChannel(channelId: string, after: string | null, limit: number): Promise<LandingAddressPage[]>;
  /** The channel's pages with a version at one of `slugs`, in any language. */
  pagesWithSlugs(channelId: string, slugs: readonly string[]): Promise<LandingAddressPage[]>;
  /** The pages with one of these (channel, code) pairs. */
  pagesByCodes(keys: readonly { readonly salesChannelId: string; readonly code: string }[]): Promise<LandingAddressPage[]>;
  /** Which of `ids` name a page. */
  existing(ids: readonly string[]): Promise<ReadonlySet<string>>;
}

export interface LandingAddressSourceDeps {
  readonly store: LandingAddressStore;
  /** `salesChannelResolutionPort.getById`. */
  channel(id: string): Promise<LandingChannel | null>;
  /** `salesChannelResolutionPort.listAll`. */
  channels(): Promise<readonly LandingChannel[]>;
  /** `catalogAttributeReadPort.listAll`. */
  attributes(): Promise<readonly CatalogAttributeView[]>;
  /** `catalogCategoryReadPort.reachableStorefrontPaths`: category id → language → logical path. */
  reachablePaths(categoryIds: readonly string[], channelId: string): Promise<ReadonlyMap<string, ReadonlyMap<string, string>>>;
  /** Whether the administrator may read landing pages (`filter_landing_pages:read`); the system (`null`) may. */
  mayRead(viewer: AdminViewerContext): Promise<boolean>;
}

/**
 * The landing pages a change event may have moved (`UrlAddressSource.changedIds`):
 *
 * - `filter_landing_pages.changed.v1` — its `landingPageIds`, whether a landing Command or a
 *   category change caused it (`[]` when it names none);
 * - the same event with a payload that does not parse — `'*'`, every landing page: which pages it
 *   meant cannot be told, and the whole type is reconciled rather than waiting for the periodic pass;
 * - `sales_channels.membership_changed` of a category, or one that names no entity type — the channel
 *   it names, every landing page on it (`'*'` when it names none); of any other entity type — `[]`.
 *   As in catalog's category source: the change can decide which categories the channel shows;
 * - any other event — `[]`: no landing address moves on it.
 */
export function changedLandingPageIds(event: string, payload: unknown): ChangedAddresses {
  if (event === MEMBERSHIP_CHANGED_EVENT) {
    const { entityType, channelId } = (typeof payload === 'object' && payload !== null ? payload : {}) as { readonly entityType?: unknown; readonly channelId?: unknown };
    if (typeof entityType === 'string' && entityType !== 'category') return [];
    return typeof channelId === 'string' && channelId !== '' ? { channelId } : '*';
  }
  if (event !== FILTER_LANDING_PAGES_CHANGED_EVENT) return [];
  const parsed = filterLandingPagesChangedEventSchema.safeParse(payload);
  return parsed.success ? parsed.data.landingPageIds : '*';
}

/** A page's tracked addresses, its languages sorted. */
function trackedOf(channelId: string, page: ServablePage): TrackedAddress[] {
  return [...page.versions]
    .sort((left, right) => (left.languageCode < right.languageCode ? -1 : left.languageCode > right.languageCode ? 1 : 0))
    .map((version) => ({
      entityType: LANDING_ADDRESS_ENTITY_TYPE,
      entityId: page.id,
      salesChannelId: channelId,
      languageCode: version.languageCode,
      logicalPath: version.logicalPath,
    }));
}

/** The decoded, normalised slug of a logical path's last segment, or `null` when it holds none. */
function slugOf(logicalPath: string): string | null {
  const segments = logicalPath.split('/');
  if (segments.length !== 4 || segments[0] !== '' || segments[1]?.toLowerCase() !== 'c' || segments[2] === '') return null;
  return parseLandingSegment(segments[3] ?? '')?.normalised ?? null;
}

export function createLandingAddressSource(deps: LandingAddressSourceDeps): UrlAddressSource {
  /**
   * The catalogue reads of one call: the attributes once, and each category's paths once per
   * channel, however many batches of pages the call reads.
   */
  const readsOfOneCall = () => {
    let attributes: Promise<readonly CatalogAttributeView[]> | undefined;
    const paths = new Map<string, ReadonlyMap<string, string> | null>();
    return {
      attributes: () => (attributes ??= deps.attributes()),
      async paths(categoryIds: readonly string[], channelId: string): Promise<Map<string, ReadonlyMap<string, string>>> {
        const key = (id: string) => `${channelId}\u0000${id}`;
        const unread = [...new Set(categoryIds)].filter((id) => !paths.has(key(id)));
        if (unread.length > 0) {
          const read = await deps.reachablePaths(unread, channelId);
          for (const id of unread) paths.set(key(id), read.get(id) ?? null);
        }
        const out = new Map<string, ReadonlyMap<string, string>>();
        for (const id of categoryIds) {
          const known = paths.get(key(id));
          if (known !== undefined && known !== null) out.set(id, known);
        }
        return out;
      },
    };
  };
  type CallReads = ReturnType<typeof readsOfOneCall>;

  /** The servable pages among `stored` on the channel; nothing on an unknown or inactive channel. */
  const servableOn = async (channel: LandingChannel | null, stored: readonly LandingAddressPage[], reads: CallReads = readsOfOneCall()): Promise<ServablePage[]> => {
    if (channel === null || !channel.active) return [];
    const own = stored.filter((page) => page.salesChannelId === channel.id && page.isActive);
    if (own.length === 0) return [];
    const [attributes, paths] = await Promise.all([reads.attributes(), reads.paths(own.map((page) => page.categoryId), channel.id)]);
    return servableLandingPages(channel, own, attributes, paths);
  };

  const compileOn = async (channelId: string, ids: readonly string[]): Promise<Map<string, CompiledEntityAddresses>> => {
    const out = new Map<string, CompiledEntityAddresses>();
    if (ids.length === 0) return out;
    const channel = await deps.channel(channelId);
    if (channel === null || !channel.active) return out;
    for (const page of await servableOn(channel, await deps.store.pagesByIds(ids))) {
      out.set(page.id, { visibility: 'public', paths: new Map(page.versions.map((version) => [version.languageCode, version.logicalPath])) });
    }
    return out;
  };

  return {
    entityType: LANDING_ADDRESS_ENTITY_TYPE,
    changeEvents: [FILTER_LANDING_PAGES_CHANGED_EVENT, MEMBERSHIP_CHANGED_EVENT],
    changedIds: changedLandingPageIds,
    tracksMoves: true,

    compileAddresses: compileOn,

    async visibleAddress(request, id, languageCode) {
      const paths = (await compileOn(request.salesChannelId, [id])).get(id)?.paths;
      if (paths === undefined) return null;
      for (const [language, path] of paths) if (sameLanguage(language, languageCode)) return path;
      return null;
    },

    async classifyPaths(channelId, items) {
      const out = new Map<string, AddressClass>();
      const slugs = [...new Set(items.map((item) => slugOf(item.logicalPath)).filter((slug): slug is string => slug !== null))];
      if (slugs.length === 0) return out;
      const channel = await deps.channel(channelId);
      if (channel === null || !channel.active) return out;
      const live = new Set<string>();
      for (const page of await servableOn(channel, await deps.store.pagesWithSlugs(channelId, slugs))) {
        for (const version of page.versions) live.add(addressClassKey(version.languageCode.toLowerCase(), version.logicalPath.toLowerCase()));
      }
      for (const item of items) {
        if (live.has(addressClassKey(item.languageCode.toLowerCase(), item.logicalPath.toLowerCase()))) {
          out.set(addressClassKey(item.languageCode, item.logicalPath), 'live');
        }
      }
      return out;
    },

    async resolveKeys(keys, viewer) {
      const out = new Map<string, string>();
      const wanted = [...new Set(keys)];
      if (wanted.length === 0 || !(await deps.mayRead(viewer))) return out;
      // `<channel code>/<page code>`, the channel code in any case.
      const channels = await deps.channels();
      const byCode = new Map(channels.map((channel) => [channel.code.toLowerCase(), channel.id]));
      const pairs: Array<{ key: string; salesChannelId: string; code: string }> = [];
      for (const key of wanted) {
        const [channelCode, code, ...rest] = key.split('/');
        const salesChannelId = byCode.get((channelCode ?? '').toLowerCase());
        if (rest.length === 0 && code !== undefined && code !== '' && salesChannelId !== undefined) pairs.push({ key, salesChannelId, code });
      }
      const held = await deps.store.pagesByCodes(pairs.map(({ salesChannelId, code }) => ({ salesChannelId, code })));
      for (const pair of pairs) {
        const page = held.find((entry) => entry.salesChannelId === pair.salesChannelId && entry.code === pair.code);
        if (page !== undefined) out.set(pair.key, page.id);
      }
      // A bare id.
      for (const id of await deps.store.existing(wanted.filter((key) => !key.includes('/')))) out.set(id, id);
      return out;
    },

    visibleToAdmin: async (ids, viewer) => ((await deps.mayRead(viewer)) ? deps.store.existing(ids) : new Set<string>()),

    async labels(ids, viewer, languageCode) {
      const out = new Map<string, string>();
      if (ids.length === 0 || !(await deps.mayRead(viewer))) return out;
      for (const page of await deps.store.pagesByIds(ids)) {
        const heading = page.versions.find((version) => sameLanguage(version.languageCode, languageCode))?.heading;
        out.set(page.id, heading === undefined || heading.trim() === '' ? page.code : heading);
      }
      return out;
    },

    async missing(ids) {
      const found = await deps.store.existing(ids);
      return new Set(ids.filter((id) => !found.has(id)));
    },

    formerAddresses: async () => ({ items: [], next: null }),

    async addressesOf(ids) {
      if (ids.length === 0) return [];
      const stored = await deps.store.pagesByIds(ids);
      const out: TrackedAddress[] = [];
      for (const channelId of [...new Set(stored.map((page) => page.salesChannelId))].sort()) {
        const channel = await deps.channel(channelId);
        for (const page of await servableOn(channel, stored)) out.push(...trackedOf(channelId, page));
      }
      return out;
    },

    async listAddresses(channelId, cursor, limit) {
      // Whole pages, in id order: a page's languages never split across two answers. At least one
      // page per answer, so a page in more languages than `limit` still moves the cursor on.
      const channel = await deps.channel(channelId);
      if (channel === null || !channel.active) return { items: [], next: null };
      const batch = Math.max(1, limit) + 1;
      const reads = readsOfOneCall();
      const items: TrackedAddress[] = [];
      let after = cursor;
      for (;;) {
        const stored = await deps.store.pagesOfChannel(channelId, after, batch);
        if (stored.length === 0) return { items, next: null };
        const servable = new Map((await servableOn(channel, stored, reads)).map((page) => [page.id, page]));
        for (const page of stored) {
          const own = servable.has(page.id) ? trackedOf(channelId, servable.get(page.id)!) : [];
          if (items.length > 0 && items.length + own.length > limit) return { items, next: after };
          items.push(...own);
          after = page.id;
        }
        if (stored.length < batch) return { items, next: null };
      }
    },
  };
}
