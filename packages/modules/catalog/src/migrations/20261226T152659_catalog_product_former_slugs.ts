import { Migration } from '@mikro-orm/migrations';

/** One Global key of a product or a category that went from `was` to `is`, as an audit entry holds it. */
interface AuditedKeys {
  readonly actions: string;
  readonly was: string;
  readonly is: string;
}

/**
 * The former keys the audit log holds, into `target`. Per key, the last record that gave it up counts,
 * as the services record it from now on. A key is left out while a live record has it, and when a
 * record that has since been deleted took it after that; a row the services wrote already is newer
 * than any entry and stays. Only keys of the grammar are taken: the reads look no other key up here.
 *
 * Only entries of the named actions are read, through the index on `action` where that is the
 * cheaper way. Measured on 5 million entries, 1.8 million of them of these actions: 9 seconds. The
 * owner is compared as a uuid, so that the join can use the primary key whatever the planner expects.
 */
const fillFrom = (target: { table: string; owner: string; records: string }, sources: readonly AuditedKeys[]): string => `
  with "changes" as materialized (
    ${sources
      .map(
        ({ actions, was, is }) => `select a."id", a."object_id", a."acted_at", ${was} as "was", ${is} as "is"
      from "audit_log_entries" a where a."action" in (${actions})`,
      )
      .join(' union all ')}
  ), "last" as (
    select distinct on (c."was") c."was", c."acted_at",
           case when c."object_id" ~ '^[0-9a-f-]{36}$' then c."object_id"::uuid end as "owner" from "changes" c
     where c."was" <> c."is" and length(c."was") <= 160 and c."was" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
     order by c."was", c."acted_at" desc, c."id" desc
  )
  insert into "${target.table}" ("slug", "${target.owner}", "replaced_at")
  select l."was", r."id", l."acted_at" from "last" l
    join "${target.records}" r on r."id" = l."owner" and r."deleted_at" is null
   where not exists (
     select 1 from "${target.records}" h
      where h."slug" = l."was" and (h."deleted_at" is null or h."deleted_at" > l."acted_at"))
  on conflict ("slug") do nothing
  returning 1;`;

const at = (path: string): Pick<AuditedKeys, 'was' | 'is'> => ({ was: `a."state_before" #>> '${path}'`, is: `a."state_after" #>> '${path}'` });

const PRODUCTS = fillFrom({ table: 'product_former_slugs', owner: 'product_id', records: 'products' }, [
  { actions: `'product.url_keys.update'`, ...at('{slug}') },
  { actions: `'product.scoped_values.save', 'product.scoped_values.import'`, ...at('{urlKey,slug}') },
]);

const CATEGORIES = fillFrom({ table: 'category_former_slugs', owner: 'category_id', records: 'categories' }, [
  { actions: `'category.update', 'category.url_keys.set'`, ...at('{slug}') },
]);

/**
 * Issue #3088 — the Global keys a product had before, so that what stored it by its slug (a Page
 * Builder block, an e-mail template) still finds it; the product twin of `category_former_slugs`.
 *
 * Both tables are then filled once from the audit log, which holds the Global key before and after
 * every change made in the editors, through the API, by a products import or an integration. A
 * categories file leaves only a count there, so keys changed by one are not covered. An empty log
 * fills nothing.
 *
 * `down()` drops the products' record. The categories' rows stay: they are true, and nothing tells
 * them from the ones the service wrote.
 */
export class Migration20261226T152659CatalogProductFormerSlugs extends Migration {
  override async up(): Promise<void> {
    await this.execute(`create table if not exists "product_former_slugs" (
      "slug" varchar(160) not null,
      "product_id" uuid not null,
      "replaced_at" timestamptz not null default now(),
      constraint "product_former_slugs_pkey" primary key ("slug"),
      constraint "product_former_slugs_product_id_foreign"
        foreign key ("product_id") references "products" ("id") on delete cascade
    );`);
    await this.execute(`create index if not exists "product_former_slugs_product_idx" on "product_former_slugs" ("product_id");`);

    const products = (await this.execute(PRODUCTS)) as unknown[];
    const categories = (await this.execute(CATEGORIES)) as unknown[];
    console.warn(
      `[catalog] Former Global keys taken from the audit log: ${products.length} of products, ${categories.length} of categories.`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "product_former_slugs";`);
  }
}
