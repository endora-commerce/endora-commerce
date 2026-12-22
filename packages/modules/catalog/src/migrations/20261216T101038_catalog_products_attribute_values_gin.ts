import { Migration } from '@mikro-orm/migrations';

/**
 * `specs/208-quote-line-editing/` R-8 (`data-model.md` §2.2) — a GIN index on
 * `products.attribute_values` (`jsonb_path_ops`), which serves the admin product list's product-level
 * `filter[attr.<key>]` containment predicates (`@>`).
 *
 * The build runs inside the single `allOrNothing` migrate transaction, so `CONCURRENTLY` is impossible
 * and the plain build holds a SHARE lock on its table — writes wait — for the whole migrate run. On a
 * large catalogue ops may pre-create the index `CONCURRENTLY` out of band, under the exact name below,
 * before deploying; `if not exists` then makes this migration a no-op (the precedent is
 * `packages/modules/analytics/src/migrations/20260912T125655_analytics_events_tenant_scope_indexes.ts`).
 *
 *     create index concurrently if not exists "products_attribute_values_gin"
 *       on "products" using gin ("attribute_values" jsonb_path_ops);
 */
export class Migration20261216T101038CatalogProductsAttributeValuesGin extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      'create index if not exists "products_attribute_values_gin" on "products" using gin ("attribute_values" jsonb_path_ops);',
    );
  }

  override async down(): Promise<void> {
    this.addSql('drop index if exists "products_attribute_values_gin";');
  }
}
