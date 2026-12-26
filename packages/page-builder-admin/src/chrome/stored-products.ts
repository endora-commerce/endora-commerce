import { ADMIN_PRODUCT_SLUGS_MAX, productHasSlug } from '@endora-commerce/contracts';
import { apiClient } from '@endora-commerce/admin-kit/lib';

/** What a products row carries when it is read by stored slugs; match it with `productHasSlug`. */
export interface StoredProduct {
  id: string;
  slug: string;
  /** The Global keys it had before: a document may still name one (issue #3088). */
  formerSlugs?: string[];
  /** Feature 174 (FR-031) — the Global name; the admin list answers no per-language map. */
  name: string;
  sku: string;
  /** The Global description. */
  description?: string | null;
}

/**
 * The products a document names by slug, by the key they have or one they had before (issue #3088).
 * A slug that names no product is left out, and so is a product no slug names: a backend that does
 * not know `slugs` yet answers its newest products instead.
 */
export async function fetchStoredProducts(slugs: readonly string[]): Promise<StoredProduct[]> {
  const distinct = [...new Set(slugs.filter((slug) => slug !== ''))];
  const chunks: string[][] = [];
  for (let i = 0; i < distinct.length; i += ADMIN_PRODUCT_SLUGS_MAX) chunks.push(distinct.slice(i, i + ADMIN_PRODUCT_SLUGS_MAX));
  const answers = await Promise.all(
    chunks.map((chunk) => {
      const params = new URLSearchParams({ slugs: chunk.join(','), pageSize: String(ADMIN_PRODUCT_SLUGS_MAX) });
      return apiClient.get<{ data: StoredProduct[] }>(`/api/v1/admin/catalog/products?${params.toString()}`);
    }),
  );
  return answers.flatMap((answer) => answer.data).filter((product) => distinct.some((slug) => productHasSlug(product, slug)));
}
