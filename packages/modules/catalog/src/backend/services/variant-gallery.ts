import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { ProductVariant } from '../entities/product-variant.entity.js';
import { VariantGalleryItem } from '../entities/variant-gallery-item.entity.js';

/** Issue #377 — the images chosen for each of `variantIds`; a variant without one is absent. */
export async function galleryItemsByVariant(em: EntityManager, variantIds: readonly string[]): Promise<Map<string, string[]>> {
  const byVariant = new Map<string, string[]>();
  if (variantIds.length === 0) return byVariant;
  const links = await em.find(VariantGalleryItem, { variantId: { $in: [...variantIds] } }, { orderBy: { galleryItemId: 'asc' } });
  for (const { variantId, galleryItemId } of links) byVariant.set(variantId, [...(byVariant.get(variantId) ?? []), galleryItemId]);
  return byVariant;
}

/** The variants `itemId` was chosen for, in a stable order. */
export async function variantsOfGalleryItem(em: EntityManager, itemId: string): Promise<string[]> {
  const links = await em.find(VariantGalleryItem, { galleryItemId: itemId }, { orderBy: { variantId: 'asc' } });
  return links.map(({ variantId }) => variantId);
}

/**
 * Chooses `itemId` for exactly `variantIds`. Answers the variants before and after, or `null` when
 * they are the same. The caller holds the product's row, so no two writes of one product meet here.
 *
 * `seen` holds the product's variants the caller may see: another one is refused like one of another
 * product, and one the image was chosen for already stays, since the caller did not know of it.
 */
export async function replaceGalleryItemVariants(
  em: EntityManager,
  productId: string,
  itemId: string,
  variantIds: readonly string[],
  seen: ReadonlySet<string>,
): Promise<{ before: string[]; after: string[] } | null> {
  const wanted = [...new Set(variantIds.map((id) => id.toLowerCase()))];
  const own = new Set((await em.find(ProductVariant, { parentProductId: productId, id: { $in: wanted } })).map(({ id }) => id));
  const foreign = wanted.filter((id) => !own.has(id) || !seen.has(id));
  if (foreign.length > 0) {
    throw new HttpError(
      400,
      ERROR_CODES.VALIDATION_FAILED,
      'Not a variant of this product.',
      foreign.map((id) => ({ path: 'variantIds', issue: id })),
    );
  }
  const before = await variantsOfGalleryItem(em, itemId);
  const after = [...wanted, ...before.filter((id) => !seen.has(id))].sort();
  if (before.length === after.length && before.every((id, index) => id === after[index])) return null;
  // command-coverage-ignore: a helper on the caller's `em`, run only inside the audited
  // `product.media.update` Command of `GalleryService.setVariants`.
  await em.nativeDelete(VariantGalleryItem, { galleryItemId: itemId });
  if (after.length > 0) await em.insertMany(VariantGalleryItem, after.map((variantId) => ({ variantId, galleryItemId: itemId })));
  return { before, after };
}
