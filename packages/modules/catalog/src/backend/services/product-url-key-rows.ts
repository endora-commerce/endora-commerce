import type { EntityManager, FilterQuery } from '@mikro-orm/postgresql';
import { ProductUrlKey } from '../entities/product-url-key.entity.js';

/** A stored URL key as every reader sees it: `languageCode` is `null` for the key of a whole channel. */
export interface ProductUrlKeyRow {
  readonly productId: string;
  readonly salesChannelId: string;
  readonly languageCode: string | null;
  readonly key: string;
}

/**
 * The one way a product's stored URL keys reach a reader.
 *
 * The ORM loads a NULL column as `undefined` (`forceUndefined` in the platform's configuration)
 * while the entity declares `string | null`, so `row.languageCode === null` never holds on a loaded
 * row and the compiler does not object. A reader that compared so took a channel's key for no key at
 * all. Here the absent language becomes `null`, and the entity itself goes no further.
 */
export async function findProductUrlKeys(em: EntityManager, where: FilterQuery<ProductUrlKey>): Promise<ProductUrlKeyRow[]> {
  const rows = await em.find(ProductUrlKey, where, { fields: ['productId', 'salesChannelId', 'languageCode', 'key'] });
  return rows.map(toProductUrlKeyRow);
}

export function toProductUrlKeyRow(row: Pick<ProductUrlKey, 'productId' | 'salesChannelId' | 'languageCode' | 'key'>): ProductUrlKeyRow {
  return { productId: row.productId, salesChannelId: row.salesChannelId, languageCode: row.languageCode ?? null, key: row.key };
}
