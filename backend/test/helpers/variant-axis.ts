import type { EntityManager } from '@mikro-orm/postgresql';

/**
 * Issue #3579 — a variant's values are checked against the variant axes of its product's attribute
 * set, and the seeded `color` is no axis. A test that writes variants with it makes it one first.
 */
export async function makeColorAnAxis(em: EntityManager): Promise<void> {
  await em.getConnection().execute(
    `update product_attributes set is_variant_axis = true
      where custom_field_definition_id = (select id from custom_field_definitions where entity_type = 'product' and key = 'color')`,
  );
}
