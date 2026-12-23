import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ANONYMOUS_PRODUCT_AUDIENCE,
  addressClassKey,
  isInsideWindow,
  isProductVisibleTo,
  permissionsNotHeld,
  productDefaultPath,
  sameLanguage,
  toScopeChannel,
  type AddressClass,
  type AdminViewerContext,
  type CompiledEntityAddresses,
  type FormerAddress,
  type PermissionReadPort,
  type UrlAddressSource,
} from '@endora-commerce/contracts';
import type { SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';
import { SYSTEM_PRODUCT_SCOPE, type CatalogAdminProductVisibility } from './admin-product-visibility.js';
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

export interface ProductAddressSourceDeps {
  readonly emFactory: () => EntityManager;
  readonly availability: Pick<ProductAvailabilityService, 'describeChannelAvailability' | 'filterAvailable'>;
  readonly channels: Pick<SalesChannelResolutionPort, 'getById'>;
  readonly visibility: Pick<CatalogAdminProductVisibility, 'scopeFor' | 'filterVisible'>;
  /** `admin_roles`' `permissionService`, resolved per call. */
  readonly permissions: Pick<PermissionReadPort, 'listPermissions'>;
  readonly now?: () => Date;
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
 * {@link addressClassKey} over the item as given; an item no product holds is absent. Applies no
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
  // Candidates: a channel key row with the key, or a live product whose slug is the key.
  const candidates = await em.execute<Array<{ id: string; slug: string }>>(
    `select p.id::text as id, p.slug from products p
      where p.deleted_at is null
        and exists (select 1 from sales_channel_products m where m.product_id = p.id and m.sales_channel_id = ?)
        and (lower(p.slug) = any(array[?]::text[])
             or exists (select 1 from product_url_keys k
                         where k.product_id = p.id and k.sales_channel_id = ? and lower(k.key) = any(array[?]::text[])))`,
    [channel.id, lowered, channel.id, lowered],
  );
  const keys = await loadEffectiveKeys(em, candidates, { id: channel.id, languages: [...channel.languages] });
  const live = new Map<string, string>();
  for (const [productId, productKeys] of keys) {
    for (const [languageCode, key] of productKeys) live.set(addressClassKey(languageCode.toLowerCase(), key.toLowerCase()), productId);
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
