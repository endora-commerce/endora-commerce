import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #3532 — deleting a product deletes its URL keys on sales channels with it from now on. This
 * removes the ones products deleted earlier left behind: the constraint that gives a key to one
 * product per channel counted them, so no other product could have them. An archived product is not
 * deleted and keeps its keys.
 *
 * `down()` does nothing: nothing reads the keys of a deleted product, and a deleted product has no
 * way back.
 */
export class Migration20261227T122100CatalogDeletedProductUrlKeys extends Migration {
  override async up(): Promise<void> {
    const deleted = (await this.execute(`delete from "product_url_keys" k using "products" p
      where p."id" = k."product_id" and p."deleted_at" is not null returning 1;`)) as unknown[];
    console.warn(`[catalog] Issue #3532: deleted ${deleted.length} URL key(s) of deleted products.`);
  }

  override async down(): Promise<void> {
    // Nothing to restore, see above.
  }
}
