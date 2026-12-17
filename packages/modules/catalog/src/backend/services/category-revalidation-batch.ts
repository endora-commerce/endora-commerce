import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Feature 214 (research R-22) — a catalog-internal scope that collects the storefront revalidations
 * catalog's own category subscribers request and posts each tag once when the scope ends.
 *
 * The upgrade announcer emits one event per renamed category, up to 200 per chunk; each would make
 * catalog's subscriber post `catalog:categories` to the storefront. Inside
 * {@link withCategoryRevalidationBatch} the subscriber's {@link revalidateCategories} only records the
 * tag, and the scope posts it once. Outside a scope — every Command's commit — it posts at once, as
 * before. The scope travels with the async context, so the subscribers the chunk's `EventBus.run`
 * dispatches see it.
 */

/** What the scope needs of `StorefrontRevalidator`. */
export interface CategoryRevalidator {
  revalidate(tags: string[]): Promise<void>;
}

export const CATALOG_CATEGORIES_TAG = 'catalog:categories';

const batch = new AsyncLocalStorage<Set<string>>();

/** Flush the storefront's category reads — or, inside a batch, record the tag for the batch's one post. */
export function revalidateCategories(revalidator: CategoryRevalidator): Promise<void> {
  const pending = batch.getStore();
  if (pending) {
    pending.add(CATALOG_CATEGORIES_TAG);
    return Promise.resolve();
  }
  return revalidator.revalidate([CATALOG_CATEGORIES_TAG]);
}

/** Run `fn`, collecting the category revalidations it requests; post them once when it resolves. */
export async function withCategoryRevalidationBatch<T>(revalidator: CategoryRevalidator, fn: () => Promise<T>): Promise<T> {
  const pending = new Set<string>();
  const result = await batch.run(pending, fn);
  if (pending.size > 0) await revalidator.revalidate([...pending]);
  return result;
}
