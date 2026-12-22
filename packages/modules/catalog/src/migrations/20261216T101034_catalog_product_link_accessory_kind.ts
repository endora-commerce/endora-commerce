import { Migration } from '@mikro-orm/migrations';

/**
 * `specs/208-quote-line-editing/` R-5 (`data-model.md` §2.1) — `product_links.kind` accepts the
 * admin-only `accessory` kind beside `related`, `up_sell` and `cross_sell`.
 *
 * The unique `(source_product_id, target_product_id, kind)` is unchanged, so a product may be both a
 * cross-sell and an accessory of the same source (FR-033).
 *
 * **`down()` loses accessory links by design**: the three-value check cannot be restored while an
 * `accessory` row exists, so they are deleted first.
 */
export class Migration20261216T101034CatalogProductLinkAccessoryKind extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "product_links" drop constraint if exists "chk_product_links_kind";`);
    this.addSql(
      `alter table "product_links" add constraint "chk_product_links_kind" check ("kind" in ('related', 'up_sell', 'cross_sell', 'accessory'));`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`delete from "product_links" where "kind" = 'accessory';`);
    this.addSql(`alter table "product_links" drop constraint if exists "chk_product_links_kind";`);
    this.addSql(
      `alter table "product_links" add constraint "chk_product_links_kind" check ("kind" in ('related', 'up_sell', 'cross_sell'));`,
    );
  }
}
