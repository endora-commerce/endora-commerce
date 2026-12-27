import type { EntityManager } from '@mikro-orm/postgresql';
import { Product } from '../entities/product.entity.js';
import { ProductFormerSlug } from '../entities/product-former-slug.entity.js';
import { ProductUrlKey } from '../entities/product-url-key.entity.js';
import { ProductUrlRedirect } from '../entities/product-url-redirect.entity.js';

/**
 * Every key the storefront may have read these products by, for dropping its cached reads: their
 * keys, their redirects, and the Global keys they had before — a page block keeps the slug it was
 * saved with (issue #3088).
 */
export async function productPageKeys(em: EntityManager, productIds: readonly string[]): Promise<string[]> {
  const ids = [...productIds];
  const [products, former, keys, redirects] = await Promise.all([
    em.find(Product, { id: { $in: ids } }, { fields: ['slug'] }),
    em.find(ProductFormerSlug, { productId: { $in: ids } }, { fields: ['slug'] }),
    em.find(ProductUrlKey, { productId: { $in: ids } }, { fields: ['key'] }),
    em.find(ProductUrlRedirect, { productId: { $in: ids } }, { fields: ['key'] }),
  ]);
  return [...[...products, ...former].map((row) => row.slug), ...[...keys, ...redirects].map((row) => row.key)];
}
