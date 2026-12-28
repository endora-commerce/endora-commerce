import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ANONYMOUS_PRODUCT_AUDIENCE,
  addressClassKey,
  isInsideWindow,
  isProductVisibleTo,
  permissionsNotHeld,
  pickLocalized,
  productDefaultPath,
  sameLanguage,
  toScopeChannel,
  type AddressClass,
  type AdminViewerContext,
  type ChangedAddresses,
  type CompiledEntityAddresses,
  type FormerAddress,
  type PermissionReadPort,
  type TrackedAddress,
  type UrlAddressSource,
} from '@endora-commerce/contracts';
import { effectiveState, type SalesChannelMembershipPort, type SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';
import { SYSTEM_PRODUCT_SCOPE, type CatalogAdminProductVisibility } from './admin-product-visibility.js';
import { categoriesShownInChannel } from './category-channel-scope.js';
import {
  classifyCategoryPaths,
  listCategoryStorefrontPaths,
  reachableCategories,
  storefrontPathsOfReachable,
  type CategoryPathsChannel,
} from './category-storefront-paths.js';
import type { ProductAvailabilityService } from './product-availability.service.js';
import { inIdChunks, uuidArrayLiteral } from './sql-id-arrays.js';
import { loadEffectiveKeys } from './url-key-resolution.service.js';

/**
 * `specs/213-url-redirects/` T041 — catalog's `product` address source for `url_redirects`
 * (`contracts/events-and-ports.md` §3, research R-19), a thin adapter over the existing reads: the
 * effective URL keys, product availability, the admin product visibility and the former keys in
 * `product_url_redirects`. Products keep their own former keys (research R-3), so `tracksMoves`
 * is `false`.
 *
 * An administrator sees a product here as on the product list (T159): with `catalog:read`, and
 * within the product visibility rules. `visibleToAdmin`, `resolveKeys` and `labels` apply that rule;
 * `labels` answers the product's Global name, the one name every admin language shows (feature 174).
 *
 * Addresses are **logical** paths (`/p/<key>`); `url_redirects` adds the language prefix.
 */

/** The permission the admin product list needs, and with it a product's name or key here (T159). */
export const PRODUCT_ADMIN_READ_PERMISSION = 'catalog:read';

/** Events after which a product's address or visibility may have changed. */
export const PRODUCT_ADDRESS_CHANGE_EVENTS = ['product.created.v1', 'product.updated.v1', 'product.archived.v1', 'product.deleted.v1'] as const;

/**
 * T144 — the `changedFields` of `product.updated.v1` known to change neither a product's address nor
 * who may see it: what the product source answers from is its URL keys, status, archiving,
 * publication window, audience and channels. A change naming only these compiles no redirects.
 *
 * **Add a name only after checking that.** A name missing here compiles, which is slower and never
 * wrong; `url-address-sources.test.ts` fails for a field nobody has classified. The categories and
 * attribute values stand here because a website rule that moves a product over them announces
 * `sales_channels.membership_changed`.
 */
export const PRODUCT_FIELDS_WITHOUT_ADDRESS: ReadonlySet<string> = new Set([
  'sku',
  'name',
  'description',
  'attributeSetId',
  'attributeValues',
  'categoryIds',
  'variants',
  'media',
  'gallery',
  'attachments',
  'packagingUnits',
  'stockMode',
  'manageStock',
  'backorderEnabled',
  'lowStockThreshold',
  'lowStockThresholdMode',
  'fulfilmentStrategy',
  'fulfilmentStrategyWarehouseOrder',
  'minOrderQuantity',
  'returnable',
  'orderRules',
  'downloadAssetId',
  'downloadUrl',
  'seo',
  'seo:title',
  'seo:description',
  'seo:ogTitle',
  'seo:ogDescription',
  'seo:ogImageUrl',
  'seo:robots',
  'seo:canonical',
]);

/** {@link UrlAddressSource.mayChangeCompiled} of a product: `false` only for a `product.updated.v1` naming nothing but {@link PRODUCT_FIELDS_WITHOUT_ADDRESS}. */
export function productChangeMayMoveAddress(event: string, payload: unknown): boolean {
  if (event !== 'product.updated.v1') return true;
  const fields = (payload as { changedFields?: unknown } | null | undefined)?.changedFields;
  if (!Array.isArray(fields) || fields.length === 0) return true;
  return !fields.every((field) => typeof field === 'string' && PRODUCT_FIELDS_WITHOUT_ADDRESS.has(field));
}

export interface ProductAddressSourceDeps {
  readonly emFactory: () => EntityManager;
  readonly availability: Pick<ProductAvailabilityService, 'describeChannelAvailability' | 'filterAvailable'>;
  readonly channels: Pick<SalesChannelResolutionPort, 'getById'>;
  readonly visibility: Pick<CatalogAdminProductVisibility, 'scopeFor' | 'filterVisible'>;
  /** `admin_roles`' `permissionService`, resolved per call. */
  readonly permissions: Pick<PermissionReadPort, 'listPermissions'>;
  readonly now?: () => Date;
  /** Whether `seo` is present: only then does the product page redirect former keys. Default: the effective state. */
  readonly seoPresent?: () => boolean;
}

/** The key a `/p/<encoded key>` logical path names, or `null` for any other path. */
export function productKeyOfLogicalPath(path: string): string | null {
  const match = /^\/p\/([^/]+)$/.exec(path);
  if (match === null) return null;
  try {
    return decodeURIComponent(match[1]!);
  } catch {
    return null;
  }
}

/** The product holding a (language, logical path) on a channel, and how. */
export interface ProductAtPath {
  readonly entityId: string;
  readonly class: AddressClass;
}

/**
 * The one product lookup behind `classifyPaths` here and feature 220's `entitiesAtPaths` of the
 * `products` sitemap source (`specs/220-page-robots-canonical/contracts/sitemap-indexability.md` §1):
 * which live product of the channel holds each (language, `/p/<key>`) — as its effective key at that
 * language (`live`) or as a former key kept in `product_url_redirects` (`former`). Keyed by
 * {@link addressClassKey} over the item as given; an item no product holds is absent. Where two
 * products have the key, the one the storefront opens answers. Applies no
 * availability and no audience; membership of the channel goes through the kernel's bridge table
 * (Principle XII). Three statements whatever the number of items, none when no item is a product path.
 */
export async function productsAtPaths(
  em: EntityManager,
  channel: { readonly id: string; readonly languages: readonly string[] },
  items: readonly { readonly languageCode: string; readonly logicalPath: string }[],
): Promise<Map<string, ProductAtPath>> {
  const out = new Map<string, ProductAtPath>();
  const wanted = items
    .map((item) => ({ ...item, key: productKeyOfLogicalPath(item.logicalPath) }))
    .filter((item): item is typeof item & { key: string } => item.key !== null);
  if (wanted.length === 0) return out;
  const lowered = [...new Set(wanted.map((item) => item.key.toLowerCase()))];
  // Candidates: a product with a key row of the channel holding the key, or one whose slug is the key.
  const candidates = await em.execute<Array<{ id: string; slug: string }>>(
    `select p.id::text as id, p.slug from products p
      where p.deleted_at is null
        and exists (select 1 from sales_channel_products m where m.product_id = p.id and m.sales_channel_id = ?)
        and (lower(p.slug) = any(array[?]::text[])
             or exists (select 1 from product_url_keys k
                         where k.product_id = p.id and k.sales_channel_id = ? and lower(k.key) = any(array[?]::text[])))
      order by p.id`,
    [channel.id, lowered, channel.id, lowered],
  );
  const keys = await loadEffectiveKeys(em, candidates, { id: channel.id, languages: [...channel.languages] });
  // The storefront's own order (`findCurrentKeyHolder`): a key set on the channel before a Global key (issue #3268).
  const live = new Map<string, string>();
  for (const setOnChannel of [false, true]) {
    for (const { id, slug } of candidates) {
      for (const [languageCode, key] of keys.get(id) ?? []) {
        if ((key !== slug) === setOnChannel) live.set(addressClassKey(languageCode.toLowerCase(), key.toLowerCase()), id);
      }
    }
  }
  const former = await em.execute<Array<{ product_id: string; language_code: string; key: string }>>(
    `select r.product_id::text as product_id, r.language_code, r.key from product_url_redirects r
       join products p on p.id = r.product_id and p.deleted_at is null
      where r.sales_channel_id = ? and lower(r.key) = any(array[?]::text[])`,
    [channel.id, lowered],
  );
  const kept = new Map(former.map((row) => [addressClassKey(row.language_code.toLowerCase(), row.key.toLowerCase()), row.product_id]));
  for (const item of wanted) {
    const probe = addressClassKey(item.languageCode.toLowerCase(), item.key.toLowerCase());
    const key = addressClassKey(item.languageCode, item.logicalPath);
    const holder = live.get(probe);
    const formerHolder = kept.get(probe);
    if (holder !== undefined) out.set(key, { entityId: holder, class: 'live' });
    else if (formerHolder !== undefined) out.set(key, { entityId: formerHolder, class: 'former' });
  }
  return out;
}

export function createProductAddressSource(deps: ProductAddressSourceDeps): UrlAddressSource {
  const now = deps.now ?? (() => new Date());

  const scopeChannel = async (channelId: string) => {
    const channel = await deps.channels.getById(channelId);
    return channel === null || channel === undefined ? null : toScopeChannel(channel);
  };

  const adminScope = (viewer: AdminViewerContext) =>
    viewer.adminUserId === null ? Promise.resolve(SYSTEM_PRODUCT_SCOPE) : deps.visibility.scopeFor(viewer.adminUserId);

  /** Whether the administrator may read the catalogue; the system caller may. */
  const mayRead = async (viewer: AdminViewerContext): Promise<boolean> =>
    viewer.adminUserId === null ||
    permissionsNotHeld([PRODUCT_ADMIN_READ_PERMISSION], await deps.permissions.listPermissions(viewer.adminUserId)).length === 0;

  /** The live products of `ids` the administrator may see (the product list's rule). */
  const visibleIds = async (ids: readonly string[], viewer: AdminViewerContext): Promise<Set<string>> => {
    if (ids.length === 0 || !(await mayRead(viewer))) return new Set();
    const existing = [...(await liveIds(ids))];
    if (existing.length === 0) return new Set();
    return new Set((await deps.visibility.filterVisible(await adminScope(viewer), { productIds: existing })).productIds);
  };

  const liveIds = async (ids: readonly string[]): Promise<Set<string>> => {
    if (ids.length === 0) return new Set();
    const rows = await deps
      .emFactory()
      .execute<Array<{ id: string }>>(`select id::text as id from products where id = any(?::uuid[]) and deleted_at is null`, [
        uuidArrayLiteral([...new Set(ids)]),
      ]);
    return new Set(rows.map((row) => row.id));
  };

  return {
    entityType: 'product',
    changeEvents: PRODUCT_ADDRESS_CHANGE_EVENTS,
    mayChangeCompiled: productChangeMayMoveAddress,
    tracksMoves: false,

    async compileAddresses(channelId, ids) {
      const out = new Map<string, CompiledEntityAddresses>();
      const channel = await scopeChannel(channelId);
      if (channel === null || ids.length === 0) return out;
      const described = await deps.availability.describeChannelAvailability(ids, channelId);
      const at = now();
      const shown = [...described].filter(([, d]) => d.liveLanguages.length > 0 && isInsideWindow(d.window, at)).map(([id]) => id);
      if (shown.length === 0) return out;
      const em = deps.emFactory();
      const products = await inIdChunks(shown, (chunk) =>
        em.execute<Array<{ id: string; slug: string }>>(`select id::text as id, slug from products where id = any(?::uuid[])`, [
          uuidArrayLiteral(chunk),
        ]),
      );
      const keys = await loadEffectiveKeys(em, products, channel);
      for (const product of products) {
        const description = described.get(product.id)!;
        const own = keys.get(product.id);
        const paths = new Map<string, string>();
        for (const languageCode of description.liveLanguages) {
          const key = own?.get(languageCode) ?? product.slug;
          paths.set(languageCode, productDefaultPath(key));
        }
        out.set(product.id, {
          visibility: isProductVisibleTo(description.audience, ANONYMOUS_PRODUCT_AUDIENCE) ? 'public' : 'restricted',
          paths,
        });
      }
      return out;
    },

    async visibleAddress(request, id, languageCode) {
      const channel = await scopeChannel(request.salesChannelId);
      if (channel === null) return null;
      const language = channel.languages.find((code) => sameLanguage(code, languageCode));
      if (language === undefined) return null;
      const available = await deps.availability.filterAvailable([id], {
        channelId: channel.id,
        languageCode: language,
        audience: {
          organizationId: request.organizationId,
          authenticated: request.customerAccountId !== null,
          customerAccountId: request.customerAccountId,
        },
      });
      if (!available.has(id)) return null;
      const em = deps.emFactory();
      const rows = await em.execute<Array<{ id: string; slug: string }>>(`select id::text as id, slug from products where id = ?`, [id]);
      const product = rows[0];
      if (product === undefined) return null;
      const key = (await loadEffectiveKeys(em, [product], { id: channel.id, languages: [language] })).get(id)?.get(language) ?? product.slug;
      return productDefaultPath(key);
    },

    async classifyPaths(channelId, items) {
      const out = new Map<string, AddressClass>();
      const channel = await scopeChannel(channelId);
      if (channel === null) return out;
      for (const [key, held] of await productsAtPaths(deps.emFactory(), channel, items)) out.set(key, held.class);
      return out;
    },

    redirectsFormerKeys: deps.seoPresent ?? (() => effectiveState.isPresent('seo')),

    async formerKeyTargets(channelId, items) {
      const out = new Map<string, string>();
      const channel = await scopeChannel(channelId);
      if (channel === null) return out;
      for (const [key, held] of await productsAtPaths(deps.emFactory(), channel, items)) if (held.class === 'former') out.set(key, held.entityId);
      return out;
    },

    async resolveKeys(keys, viewer) {
      const out = new Map<string, string>();
      if (keys.length === 0 || !(await mayRead(viewer))) return out;
      const rows = await deps
        .emFactory()
        .execute<Array<{ id: string; sku: string }>>(`select id::text as id, sku from products where sku = any(array[?]::text[]) and deleted_at is null`, [
          [...new Set(keys)],
        ]);
      if (rows.length === 0) return out;
      const visible = await deps.visibility.filterVisible(await adminScope(viewer), { productIds: rows.map((row) => row.id) });
      for (const row of rows) if (visible.productIds.has(row.id)) out.set(row.sku, row.id);
      return out;
    },

    visibleToAdmin: (ids, viewer) => visibleIds(ids, viewer),

    // One Global name per product: the language asked for does not change it.
    async labels(ids, viewer) {
      const out = new Map<string, string>();
      const visible = [...(await visibleIds(ids, viewer))];
      if (visible.length === 0) return out;
      const rows = await deps
        .emFactory()
        .execute<Array<{ id: string; name: string }>>(`select id::text as id, name from products where id = any(?::uuid[])`, [uuidArrayLiteral(visible)]);
      for (const row of rows) out.set(row.id, row.name);
      return out;
    },

    async missing(ids) {
      const live = await liveIds(ids);
      return new Set(ids.filter((id) => !live.has(id)));
    },

    async formerAddresses(channelId, cursor, limit) {
      const params: unknown[] = [];
      let where = 'p.deleted_at is null';
      if (channelId !== null) {
        where += ' and r.sales_channel_id = ?';
        params.push(channelId);
      }
      if (cursor !== null) {
        where += ' and r.id > ?';
        params.push(cursor);
      }
      params.push(limit + 1);
      const rows = await deps.emFactory().execute<
        Array<{ id: string; product_id: string; sales_channel_id: string; language_code: string; key: string; created_at: Date | string }>
      >(
        `select r.id::text as id, r.product_id::text as product_id, r.sales_channel_id::text as sales_channel_id, r.language_code, r.key,
                r.created_at
           from product_url_redirects r join products p on p.id = r.product_id
          where ${where} order by r.id asc limit ?`,
        params,
      );
      const page = rows.slice(0, limit);
      const items: FormerAddress[] = page.map((row) => ({
        entityType: 'product',
        entityId: row.product_id,
        salesChannelId: row.sales_channel_id,
        languageCode: row.language_code,
        logicalPath: productDefaultPath(row.key),
        createdAt: new Date(row.created_at).toISOString(),
      }));
      return { items, next: rows.length > limit ? (page[page.length - 1]?.id ?? null) : null };
    },
  };
}

/**
 * `specs/213-url-redirects/` T041b (with T090 and T159's category part) — catalog's `category`
 * address source for `url_redirects`, a thin adapter over spec 214's category address functions in
 * `category-storefront-paths.ts` (214 `contracts/ports-and-events.md` §4 and its adapter table):
 * `categoryStorefrontPaths`, `listCategoryStorefrontPaths`, `classifyCategoryPaths`.
 *
 * - An address on every sales channel that shows the category (T041c, issue #2680's rule,
 *   `categoriesShownInChannel`): on a channel with live category assignments, a category assigned
 *   there whose every ancestor is assigned there; on a channel with none, every category. Always
 *   `public` (categories have no audience); an unreachable category — inactive, under an inactive or
 *   deleted ancestor, deleted — has none.
 * - `classifyPaths`: `live` for every current key at (channel, language) — effective, Channel or
 *   Global — of a category the channel shows, and never `former`: categories keep no former keys, and `formerAddresses` is empty.
 * - Spec 214 chose spec 213's observed rules over reserved former keys (214 research R-5), so the
 *   source tracks moves (`tracksMoves: true`, 214 §7.6): `addressesOf` and `listAddresses` answer one
 *   `TrackedAddress` per (category, channel, language). `addressesOf` reads the **active** channels
 *   only, as the reconcile does, and walks the category tree once for all of them.
 * - `changeEvents`: a Global key change emits `category.updated.v1` and
 *   `category.url_keys.updated.v1`, a Channel or Channel × language key change only the second, and
 *   an activation or parent change the first (214 §5); creation and deletion complete the set, with a
 *   category's `sales_channels.membership_changed` (T041c). `changedIds`: see
 *   {@link changedCategoryIds}.
 * - An administrator sees a category here as on the admin category list (T159): every live
 *   category, with `catalog:read`. `visibleToAdmin`, `resolveKeys` and `labels` apply that rule;
 *   `labels` answers the category's name in the language asked for (`pickLocalized`), else its slug.
 * - `resolveKeys` takes the URL redirects file's category keys (`contracts/csv-format.md`): a slug
 *   path (`tools/drills`) or a bare Global key (`drills`, unique among live categories since 214). A
 *   key without `/` is looked up as a Global key only: a one-segment slug path is a root's slug, which
 *   that lookup already covers.
 *
 * Addresses are **logical** paths (`/c/<key>`); `url_redirects` adds the language prefix.
 */

/** The permission the admin category list needs, and with it a category's name or key here (T159). */
export const CATEGORY_ADMIN_READ_PERMISSION = 'catalog:read';

/** The kernel's membership event: a category joining or leaving a channel changes what the channel shows (T041c). */
const MEMBERSHIP_CHANGED_EVENT = 'sales_channels.membership_changed';

/** Events after which a category's address may have changed (214 §5; T041c). */
export const CATEGORY_ADDRESS_CHANGE_EVENTS = [
  'category.updated.v1',
  'category.url_keys.updated.v1',
  'category.created.v1',
  'category.deleted.v1',
  MEMBERSHIP_CHANGED_EVENT,
] as const;

/** The events whose payload names one category whose subtree may have moved. */
const CATEGORY_SUBTREE_EVENTS: ReadonlySet<string> = new Set(['category.updated.v1', 'category.url_keys.updated.v1', 'category.created.v1']);

/** How deep the walks of a category's ancestry or descendants go before they stop (a parent cycle). */
const MAX_CATEGORY_DEPTH = 1_000;

/**
 * The categories a change event may have moved (T089a, T041c).
 *
 * - `category.updated.v1`, `category.url_keys.updated.v1`, `category.created.v1`: the category the
 *   payload names; the url_redirects drain adds its descendants (`addressesOf` with
 *   `includeDependents`), whose reachability and shown state follow it. `'*'` for a payload that
 *   names none.
 * - A category's `sales_channels.membership_changed`: the channel it names, every category on it
 *   (issue #2966). Besides the category's subtree, the change can flip the channel's category scope —
 *   its first live assignment restricts it, removing its last one shows every category again — and a
 *   flip moves every category of the channel. Telling a flip apart needs the channel's previous scope
 *   and a database read; this answer is synchronous and reads only the payload. One drain takes a
 *   burst of these together. `'*'` for a payload that names no channel.
 * - `category.deleted.v1`: `'*'`. The category may have been a channel's last assigned one, and the
 *   payload names no channel.
 * - Another member type's `sales_channels.membership_changed`: `[]`, no category moved.
 */
export function changedCategoryIds(event: string, payload: unknown): ChangedAddresses {
  if (event === MEMBERSHIP_CHANGED_EVENT) {
    const { entityType, channelId } = (typeof payload === 'object' && payload !== null ? payload : {}) as { readonly entityType?: unknown; readonly channelId?: unknown };
    if (typeof entityType === 'string' && entityType !== 'category') return [];
    return typeof channelId === 'string' && channelId !== '' ? { channelId } : '*';
  }
  if (!CATEGORY_SUBTREE_EVENTS.has(event) || typeof payload !== 'object' || payload === null) return '*';
  const categoryId = (payload as { readonly categoryId?: unknown }).categoryId;
  return typeof categoryId === 'string' && categoryId !== '' ? [categoryId] : '*';
}

export interface CategoryAddressSourceDeps {
  readonly emFactory: () => EntityManager;
  readonly channels: Pick<SalesChannelResolutionPort, 'getById' | 'listAll'>;
  /** The kernel's channel-membership accessor, for the channel category rule (issue #2680). */
  readonly membership: Pick<SalesChannelMembershipPort, 'entityIdsInChannelSubquery'>;
  /** `admin_roles`' `permissionService`, resolved per call. */
  readonly permissions: Pick<PermissionReadPort, 'listPermissions'>;
}

/** Category id → language → path. */
type CategoryPaths = ReadonlyMap<string, ReadonlyMap<string, string>>;

/** Category id → language → path, flattened into tracked addresses in the map's order, each category's languages sorted. */
function trackedCategories(channelId: string, addresses: CategoryPaths | undefined): TrackedAddress[] {
  if (addresses === undefined) return [];
  const out: TrackedAddress[] = [];
  for (const [categoryId, paths] of addresses) {
    for (const languageCode of [...paths.keys()].sort()) {
      out.push({ entityType: 'category', entityId: categoryId, salesChannelId: channelId, languageCode, logicalPath: paths.get(languageCode)! });
    }
  }
  return out;
}

export function createCategoryAddressSource(deps: CategoryAddressSourceDeps): UrlAddressSource {
  const pathsChannel = async (channelId: string): Promise<CategoryPathsChannel | null> => {
    const channel = await deps.channels.getById(channelId);
    return channel === null || channel === undefined ? null : toScopeChannel(channel);
  };

  /**
   * The one read of category addresses: per channel, per category, its path per language — for the
   * named ids on the channels given, or for the next page of one channel's categories by id — among
   * the categories each channel shows (issue #2680, `categoriesShownInChannel`: on a channel with
   * category assignments, the assigned categories whose every ancestor is assigned). Every method
   * that answers an address goes through here, with `classifyPaths` beside it applying the same rule.
   * Reachability is the tree's rule and the same on every channel, so the named ids' walk runs once,
   * whatever the number of channels; each channel then keeps the reachable categories it shows and
   * reads their keys. Every channel given names an existing channel: an id that names none would read
   * as a channel with no assignment.
   */
  const addressesOn = async (
    em: EntityManager,
    scope:
      | { readonly channels: readonly CategoryPathsChannel[]; readonly ids: readonly string[] }
      | { readonly channel: CategoryPathsChannel; readonly cursor: string | null; readonly limit: number },
  ): Promise<{ readonly byChannel: ReadonlyMap<string, CategoryPaths>; readonly next: string | null }> => {
    const byChannel = new Map<string, CategoryPaths>();
    if ('ids' in scope) {
      if (scope.channels.length === 0 || scope.ids.length === 0) return { byChannel, next: null };
      const reachable = await reachableCategories(em, scope.ids);
      for (const channel of scope.channels) {
        const shown = await shownOn(em, channel.id, reachable.map((category) => category.id));
        byChannel.set(channel.id, await storefrontPathsOfReachable(em, reachable.filter((category) => shown.has(category.id)), channel));
      }
      return { byChannel, next: null };
    }
    const page = await listCategoryStorefrontPaths(em, scope.channel, scope.cursor, scope.limit, {
      scope: categoriesShownInChannel(deps.membership, scope.channel.id),
    });
    byChannel.set(scope.channel.id, new Map(page.items.map((item) => [item.categoryId, item.paths])));
    return { byChannel, next: page.next };
  };

  /** Which of `ids` the channel shows (issue #2680); reachability is the caller's. */
  const shownOn = async (em: EntityManager, channelId: string, ids: readonly string[]): Promise<Set<string>> => {
    if (ids.length === 0) return new Set();
    const shown = categoriesShownInChannel(deps.membership, channelId);
    const rows = await em.execute<Array<{ id: string }>>(
      `select c."id"::text as "id" from "categories" c where c."id" = any(?::uuid[]) and ${shown.sql('c')}`,
      [uuidArrayLiteral([...ids]), ...shown.params],
    );
    return new Set(rows.map((row) => row.id));
  };

  /** The named categories' paths on one channel. */
  const pathsOn = async (channel: CategoryPathsChannel, ids: readonly string[]): Promise<CategoryPaths> =>
    (await addressesOn(deps.emFactory(), { channels: [channel], ids })).byChannel.get(channel.id) ?? new Map();

  /** Whether the administrator may read the catalogue; the system caller may. */
  const mayRead = async (viewer: AdminViewerContext): Promise<boolean> =>
    viewer.adminUserId === null ||
    permissionsNotHeld([CATEGORY_ADMIN_READ_PERMISSION], await deps.permissions.listPermissions(viewer.adminUserId)).length === 0;

  const liveIds = async (ids: readonly string[]): Promise<Set<string>> => {
    if (ids.length === 0) return new Set();
    const rows = await inIdChunks([...new Set(ids)], (chunk) =>
      deps
        .emFactory()
        .execute<Array<{ id: string }>>(`select id::text as id from categories where id = any(?::uuid[]) and deleted_at is null`, [uuidArrayLiteral(chunk)]),
    );
    return new Set(rows.map((row) => row.id));
  };

  /** The live categories of `ids` the administrator may see (the admin category list's rule). */
  const visibleIds = async (ids: readonly string[], viewer: AdminViewerContext): Promise<Set<string>> =>
    ids.length === 0 || !(await mayRead(viewer)) ? new Set() : liveIds(ids);

  /** The named categories and, with `includeDependents`, every live descendant of one of them. */
  const withDescendants = async (em: EntityManager, ids: readonly string[], includeDependents: boolean): Promise<string[]> => {
    if (!includeDependents) return [...new Set(ids)];
    const rows = await em.execute<Array<{ id: string }>>(
      `with recursive "down" ("id", "depth") as (
           select c."id", 0 from "categories" c where c."id" = any(?::uuid[])
           union
           select c."id", d."depth" + 1 from "categories" c join "down" d on c."parent_category_id" = d."id"
            where c."deleted_at" is null and d."depth" < ${MAX_CATEGORY_DEPTH}
         )
         select distinct "id"::text as "id" from "down"`,
      [uuidArrayLiteral([...new Set(ids)])],
    );
    return [...new Set([...ids, ...rows.map((row) => row.id)])];
  };

  return {
    entityType: 'category',
    changeEvents: CATEGORY_ADDRESS_CHANGE_EVENTS,
    changedIds: changedCategoryIds,
    tracksMoves: true,

    async compileAddresses(channelId, ids) {
      const out = new Map<string, CompiledEntityAddresses>();
      const channel = await pathsChannel(channelId);
      if (channel === null || ids.length === 0) return out;
      for (const [id, own] of await pathsOn(channel, ids)) out.set(id, { visibility: 'public', paths: own });
      return out;
    },

    async visibleAddress(request, id, languageCode) {
      const channel = await pathsChannel(request.salesChannelId);
      if (channel === null) return null;
      const own = (await pathsOn(channel, [id])).get(id);
      if (own === undefined) return null;
      for (const [language, path] of own) if (sameLanguage(language, languageCode)) return path;
      return null;
    },

    async classifyPaths(channelId, items) {
      const out = new Map<string, AddressClass>();
      const channel = await pathsChannel(channelId);
      if (channel === null || items.length === 0) return out;
      const shown = categoriesShownInChannel(deps.membership, channel.id);
      for (const index of await classifyCategoryPaths(deps.emFactory(), channel, items, { scope: shown })) {
        const item = items[index]!;
        out.set(addressClassKey(item.languageCode, item.logicalPath), 'live');
      }
      return out;
    },

    async resolveKeys(keys, viewer) {
      const out = new Map<string, string>();
      if (keys.length === 0 || !(await mayRead(viewer))) return out;
      const segmentsOf = (key: string) => key.split('/').filter((segment) => segment !== '');
      const wanted = [...new Set(keys)].filter((key) => segmentsOf(key).length > 0);
      if (wanted.length === 0) return out;
      const em = deps.emFactory();
      // A key without `/`: a Global key (unique among live categories since 214). A one-segment slug
      // path names a root whose slug is that key, which this lookup finds too, so the slug-path read
      // below would add nothing for it.
      const bare = wanted.filter((key) => !key.includes('/'));
      if (bare.length > 0) {
        const rows = await em.execute<Array<{ id: string; slug: string }>>(
          `select id::text as id, slug from categories where slug = any(array[?]::text[]) and deleted_at is null`,
          [bare],
        );
        for (const row of rows) out.set(row.slug, row.id);
      }
      // A slug path: the live category whose ancestry, root first, spells it.
      const paths = wanted.filter((key) => key.includes('/'));
      if (paths.length === 0) return out;
      const lastSegments = [...new Set(paths.map((key) => segmentsOf(key).at(-1)!))];
      const rows = await em.execute<Array<{ id: string; path: string }>>(
        `with recursive "up" ("start", "parent", "path", "depth") as (
             select c."id", c."parent_category_id", c."slug"::text, 0 from "categories" c
              where c."slug" = any(array[?]::text[]) and c."deleted_at" is null
             union all
             select u."start", p."parent_category_id", p."slug" || '/' || u."path", u."depth" + 1 from "up" u
               join "categories" p on p."id" = u."parent" and p."deleted_at" is null
              where u."depth" < ${MAX_CATEGORY_DEPTH}
           )
           select "start"::text as "id", "path" from "up" where "parent" is null`,
        [lastSegments],
      );
      const byPath = new Map(rows.map((row) => [row.path, row.id]));
      for (const key of paths) {
        const id = byPath.get(segmentsOf(key).join('/'));
        if (id !== undefined) out.set(key, id);
      }
      return out;
    },

    visibleToAdmin: (ids, viewer) => visibleIds(ids, viewer),

    async labels(ids, viewer, languageCode) {
      const out = new Map<string, string>();
      const visible = [...(await visibleIds(ids, viewer))];
      if (visible.length === 0) return out;
      const rows = await inIdChunks(visible, (chunk) =>
        deps
          .emFactory()
          .execute<Array<{ id: string; name: Record<string, string> | null; slug: string }>>(
            `select id::text as id, name, slug from categories where id = any(?::uuid[])`,
            [uuidArrayLiteral(chunk)],
          ),
      );
      for (const row of rows) {
        const name = pickLocalized(row.name, languageCode);
        out.set(row.id, name.trim() === '' ? row.slug : name);
      }
      return out;
    },

    async missing(ids) {
      const live = await liveIds(ids);
      return new Set(ids.filter((id) => !live.has(id)));
    },

    formerAddresses: async () => ({ items: [], next: null }),

    async addressesOf(ids, options) {
      if (ids.length === 0) return [];
      const em = deps.emFactory();
      const wanted = await withDescendants(em, ids, options.includeDependents);
      // The active channels only: the reconcile reads no other (and would drop their addresses).
      const channels = (await deps.channels.listAll()).filter((channel) => channel.active).map((channel) => toScopeChannel(channel));
      const { byChannel } = await addressesOn(em, { channels, ids: wanted });
      return channels.flatMap((channel) => trackedCategories(channel.id, byChannel.get(channel.id)));
    },

    async listAddresses(channelId, cursor, limit) {
      const channel = await pathsChannel(channelId);
      if (channel === null) return { items: [], next: null };
      // Whole categories, in id order: a category's languages never split across two answers, and
      // at least one category per answer, so a limit below the channel's language count moves on.
      const categories = Math.max(1, Math.floor(limit / Math.max(1, channel.languages.length)));
      const page = await addressesOn(deps.emFactory(), { channel, cursor, limit: categories });
      return { items: trackedCategories(channel.id, page.byChannel.get(channel.id)), next: page.next };
    },
  };
}
