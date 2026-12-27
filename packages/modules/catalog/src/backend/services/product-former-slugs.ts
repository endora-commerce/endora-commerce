import type { EntityManager } from '@mikro-orm/postgresql';
import { uuidArrayLiteral } from './sql-id-arrays.js';

/**
 * The Global keys a product had before (issue #3088), read for what stored it by its slug: Page
 * Builder documents and e-mail templates. The product twin of `category-former-slugs.ts`, by the
 * same rules: one row per key, the last product that had it; a key that a product takes loses its
 * row; a deleted product's rows go with it. The reads check for a live holder all the same, because
 * fixtures and seeds write products past the service. It says which product a stored slug means,
 * and nothing about what an address answers: that is `product_url_redirects`.
 */
const HAS_NO_HOLDER = `not exists (select 1 from "products" h where h."slug" = f."slug" and h."deleted_at" is null)`;

/** The former slugs of these products, by product id; a product without one has no entry. */
export async function formerProductSlugs(em: EntityManager, productIds: readonly string[]): Promise<Map<string, string[]>> {
  const byProduct = new Map<string, string[]>();
  if (productIds.length === 0) return byProduct;
  const rows = await em.execute<Array<{ product_id: string; slug: string }>>(
    `select f."product_id", f."slug" from "product_former_slugs" f
      where f."product_id" = any(?::uuid[]) and ${HAS_NO_HOLDER}
      order by f."slug"`,
    [uuidArrayLiteral(productIds)],
  );
  for (const row of rows) {
    const slugs = byProduct.get(row.product_id);
    if (slugs) slugs.push(row.slug);
    else byProduct.set(row.product_id, [row.slug]);
  }
  return byProduct;
}

/** The product that had this Global key last, when no product has it now. */
export async function productIdByFormerSlug(em: EntityManager, slug: string): Promise<string | null> {
  const [row] = await em.execute<Array<{ product_id: string }>>(
    `select f."product_id" from "product_former_slugs" f where f."slug" = ? and ${HAS_NO_HOLDER}`,
    [slug],
  );
  return row?.product_id ?? null;
}

/** The products these stored slugs mean, as a condition on `products`: by the Global key, or by a former one. */
export function productsByStoredSlugs(slugs: readonly string[]): { sql: string; params: string[] } {
  const list = uuidArrayLiteral(slugs);
  return {
    sql: `("products"."slug" = any(?::text[]) or "products"."id" in (
            select f."product_id" from "product_former_slugs" f where f."slug" = any(?::text[]) and ${HAS_NO_HOLDER}))`,
    params: [list, list],
  };
}

/**
 * The three writes below run in the transaction of the change and under its key locks: the first
 * two for the URL-key writer alone (`url-key.service.ts`), the third for `product.delete`.
 */

/** A product's Global key went from `from` to `to`. */
export async function moveFormerProductSlug(em: EntityManager, productId: string, from: string, to: string): Promise<void> {
  await claimFormerProductSlug(em, to);
  await em.execute(
    `insert into "product_former_slugs" ("slug", "product_id") values (?, ?)
     on conflict ("slug") do update set "product_id" = excluded."product_id", "replaced_at" = now()`,
    [from, productId],
  );
}

/** A product takes this Global key: it means that product now, and is nobody's former key. */
export async function claimFormerProductSlug(em: EntityManager, slug: string): Promise<void> {
  await em.execute(`delete from "product_former_slugs" where "slug" = ?`, [slug]);
}

/** A deleted product's former keys go with it; answers the keys removed. */
export async function dropFormerProductSlugs(em: EntityManager, productId: string): Promise<string[]> {
  const rows = await em.execute<Array<{ slug: string }>>(
    `delete from "product_former_slugs" where "product_id" = ? returning "slug"`,
    [productId],
  );
  return rows.map((row) => row.slug);
}
