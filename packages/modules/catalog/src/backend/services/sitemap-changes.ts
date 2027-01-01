import type { SitemapChange } from '@endora-commerce/contracts';

/**
 * When catalog's pages change, as its sitemap sources report it
 * (`specs/217-sitemap-index/research.md` R-4): what this module's own subscribers in `index.ts` and
 * its bulk import call. `seo` renders the files that hold the named pages again and compares the
 * bytes, so a change that shows on no page costs one file's rendering and writes nothing — which is
 * why no event's `changedFields` is looked at.
 */
type Notify = { notify(change: SitemapChange): void };

const EVERYTHING: SitemapChange = { salesChannelIds: null, entityIds: null };

export interface CatalogSitemapChanges {
  /** `product.{created,updated,archived,deleted}.v1`. */
  productChanged(payload: unknown): void;
  /** `category.created.v1`: no other category's address can depend on it. */
  categoryCreated(payload: unknown): void;
  /** `category.updated.v1`, `category.url_keys.updated.v1`: descendants may move, and neither says so. */
  categoryMoved(): void;
  /** `category.deleted.v1`: its channel assignments go with it, which can change what else a channel shows. */
  categoryDeleted(): void;
  /** `sales_channels.membership_changed`. */
  membershipChanged(payload: unknown): void;
  /** A categories import committed: one report for the file, whatever it announced per category. */
  imported(): void;
}

export function createCatalogSitemapChanges(sources: () => { readonly products: Notify; readonly categories: Notify }): CatalogSitemapChanges {
  return {
    productChanged(payload) {
      const { productId } = payload as { productId?: unknown };
      if (typeof productId === 'string') sources().products.notify({ salesChannelIds: null, entityIds: [productId] });
    },
    categoryCreated(payload) {
      const { categoryId } = payload as { categoryId?: unknown };
      if (typeof categoryId === 'string') sources().categories.notify({ salesChannelIds: null, entityIds: [categoryId] });
    },
    categoryMoved() {
      sources().categories.notify(EVERYTHING);
    },
    categoryDeleted() {
      sources().categories.notify(EVERYTHING);
    },
    membershipChanged(payload) {
      const { entityType, entityId, channelId } = payload as { entityType?: unknown; entityId?: unknown; channelId?: unknown };
      if (typeof channelId !== 'string' || typeof entityId !== 'string') return;
      if (entityType === 'product') sources().products.notify({ salesChannelIds: [channelId], entityIds: [entityId] });
      // A category's place in the channel decides about the ones below it too.
      if (entityType === 'category') sources().categories.notify({ salesChannelIds: [channelId], entityIds: null });
    },
    imported() {
      const { products, categories } = sources();
      products.notify(EVERYTHING);
      categories.notify(EVERYTHING);
    },
  };
}
