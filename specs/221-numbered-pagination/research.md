# Research: Stable numbered pagination with self-canonical pages

**Feature**: `specs/221-numbered-pagination/` · **Date**: 2026-12-22
**Measured against**: `origin/master` `370d2c84a3`; `origin/integration/214-category-url-keys`
`8a71e7ad82` (spec 214's storefront and catalog changes; `origin/integration/218-filter-landing-pages`
held no commit beyond it on 2026-12-22, so spec 218's design is read from its spec on `master`);
`specs/220-page-robots-canonical/` as drafted in parallel (issue #2689). Every file cited was read
at those commits.

Each decision is stated as decision → rationale → alternatives rejected. `OQ-n` refers to spec.md
§ *Open questions*; where a ruling is pending, the decision below is the recommendation.
**Revised** after the product-owner review (2026-12-22): numbered pages for the default order only,
fixed page sizes, the map's concurrency, correction and memory rules, the head expressed through
spec 220's resolver, redirect statuses, the delivery bases, and corrected hop counts (R-7).

---

## R-1 — `?page=N`, not a path segment

**Decision**: page N ≥ 2 is `<listing address>?page=N`; page 1 has no `page`.

**Rationale**:

- **Spec 218 owns the second path segment.** Landing pages live at `/c/<key>/<slug>`
  (`storefront/app/(catalog)/c/[slug]/[landing]/page.tsx`, spec 218 ruling OQ-1). `/c/<key>/2` or
  `/c/<key>/page/2` would collide with a landing slug `2` or `page`, and a landing page's own pages would
  need a third segment (`/c/<key>/<slug>/page/2`) — two grammars, a reserved-slug list in
  `filter_landing_pages`, and a second route file.
- **Spec 214's key redirect already carries the query** (`categoryForKey` → `withQuery` in
  `storefront/app/(catalog)/c/[slug]/resolution.ts` on the 214 branch), and its path guard
  `isCategoryPagePath` admits exactly one segment after `/c/`. A query parameter passes through both
  unchanged; a path segment would need both edited.
- **The blog already uses it** (`storefront/app/blog/[[...slug]]/page.tsx` `readPage`, `logicalPathOf`;
  `specs/171-blog-i18n-authors/` OR-5), so one storefront speaks one pagination grammar.
- **Search engines treat both the same.** Google's guidance accepts query-parameter pagination as long
  as each page has a unique, stable URL.

**Alternatives rejected**: path segment `/c/<key>/page/N` (collisions above, two route shapes, edits to
214's guard and 218's slug rules); `?p=N` (the blog's `page` is already the storefront's word);
fragment `#page=N` (never sent to the server, never crawled).

---

## R-2 — Which states are self-canonical, and what their head carries

**Decision** (the full table is `contracts/listing-pages.md` §3):

1. **Canonical state** = no filter beyond a landing page's own, default ordering (no `sort`,
   `relevance` or `-createdAt` — one order, `contracts/listing-pages.md` §1), default page size, any
   view. Its page N ≥ 2: canonical `<address>?page=N`; robots as page 1; **no** hreflang and no
   `x-default`; title and description suffixed " – page N" / " – strona N".
2. **Any other state**: unchanged from spec 218 — canonical to the bare listing (FR-017), or the
   listing `noindex` without canonical or alternates (FR-070, FR-071).
3. **Spec 220's resolver** produces every page's robots, canonical and alternates, with page N's own
   head as its input S: a category's `noindex` or active override decides every page number (ruling
   OQ-6), its `nofollow` reaches every page, and landing pages have no P or C (220 §3c).
4. **Introductions** (category content, landing introduction and footer) on page 1 only.

**Rationale**:

- *View is not a state.* `view=list` renders the same products in another layout
  (`parseChromeQuery` in `c/[slug]/page.tsx` reads it beside `sort` and `limit`); dropping it from the
  canonical consolidates two layouts of one page.
- *Sort and page size are.* `?limit=48&page=4` holds other products than `?page=4`; making them
  self-canonical would publish one series per page size (and name orders have no numbers at all,
  R-5) — the facet multiplication spec
  218 was written to contain. They keep today's canonical, which is a hint search engines may ignore
  for a non-duplicate, and spec 218's threshold `noindex` still applies at two filter values (OQ-9).
- *No hreflang on page N (OQ-5).* Availability is per channel × language
  (`specs/163-product-data-scopes/`, `product_channel_language_scopes`, read by `availabilityCondition` in
  `packages/modules/catalog/src/backend/services/product-availability.sql.ts`), so the English series
  of a category can be shorter than the Polish one and its page 7 can hold other products. Naming
  `/en/c/drills?page=7` from `/c/wiertarki?page=7` could name a "not found" or a non-equivalent page;
  computing every language's series to check would multiply the page-map work by the channel's
  languages. Page 1 keeps its alternates, which is where language targeting matters. The blog's current
  behaviour — page N listing the other languages' *bare* entries — names non-equivalent pages and is
  not copied (it is out of scope to change it).
- *Suffix (OQ-8).* Without it, every page of a series repeats one title and description, which search
  engines report as duplicate titles. It is applied after any SEO override
  (`withSeoMetaOverrides`, `storefront/lib/seo/seo-meta-overrides.ts`) so the operator's title keeps
  its wording.
- *Spec 220 (OQ-6, ruled by the coordinator for "every page").* The first proposal was "a canonical
  override replaces the self-canonical only for page 1". "Every page" was chosen: an override is the operator saying "this listing
  duplicates that one"; leaving pages 2 … N self-canonical would keep an indexable series whose head
  page has been declared a duplicate — the split of signals the override exists to prevent. Crawl paths
  are unaffected (`follow` stays; the target's own pages are self-canonical). This is the rule spec
  220's FR-015 and `contracts/page-head-resolution.md` §3 already state ("a category's own `noindex`
  or active canonical decides for every page number; otherwise page N follows spec 221").
- *Introductions.* The category page already skips `getCategoryPageContent` when a cursor is present
  ("a request carrying a cursor does not read it at all", `c/[slug]/page.tsx`); the same text above
  every numbered page would be duplicate content on every page of the series.

**Alternatives rejected**: page N canonical to page 1 (today; spec 218 ruling OQ-3 — the problem the
issue states); `noindex, follow` on page N (long-standing `noindex` pages are eventually treated as
`nofollow`, cutting discovery — spec 218 OQ-3 (b)); every sort and page size self-canonical; hreflang
to page N or page 1 of other languages (above); "Page N of M" (changes every title when the count
changes).

---

## R-3 — What a deep page costs today, and with each alternative (the measurement)

### Method

- **Where**: the shared development container — PostgreSQL 16.16 (Docker, `shared_buffers` 128 MB,
  `work_mem` 4 MB, JIT on) and Meilisearch 1.11.3, 4 vCPU shared with other work, 15 GB RAM. A
  separate database (`spec220_bench`) was created for the run and dropped after it; no other database
  was touched.
- **Data**: 300 000 synthetic products with the real tables' relevant columns, constraints and
  indexes (DDL copied from `packages/platform/src/migrations/20260424T165847_core_foundation_init.ts`
  and the catalog migrations that add `sales_channel_products`, `product_channel_scopes`,
  `product_channel_language_scopes`, `product_value_overrides` and the text `name`; the price surface
  from `price_lists`). One parent category with ten leaves holds two thirds of the products; 168 260 of
  them are visible to an anonymous visitor on the channel (3 % off the channel, 2 % inactive, 5 %
  organisation-restricted, 3 % signed-in only, 10 % with a channel scope row half of which switch the
  product off, 0.1 % archived, 0.1 % deleted). A "landing" state adds one attribute filter
  (`brand = brand-7`, 4 483 visible products).
- **Statements**: the real statement shapes, rendered from the code rather than paraphrased — the
  availability condition of `availabilityCondition`, the category `exists` of `#listingNarrowing`, the
  attribute condition of `#attributeCondition` over `effectiveAttributeSql`, the name expression of
  `effectiveTextSql`, and the keyset predicate of `afterKeysetCursor` / `#keysetFor`
  (`packages/modules/catalog/src/backend/services/catalog-query.service.ts`), with `limit 25` (the
  storefront's 24 + 1).
- **Timing**: `EXPLAIN (ANALYZE, BUFFERS, TIMING OFF)` execution time, database only (no ORM, no
  hydration, no HTTP). Each row was run three times in a row; the table shows run 1 and the median,
  minimum and maximum of runs 2 – 3. **All runs are warm**: the 288 MB database fits in memory and every
  plan reported shared hits only; a cold read (empty OS cache) was not measured — the container cannot
  drop the host's page cache.
- **Scripts**: `bench.py` (driver), `01-schema-data.sql` (below), `meili.py`, `hops.py`; each part ran
  in 15 – 95 s.
- **Reproduced**: a second, independent run of the same scripts on a rebuilt database matched every
  block count (one capped-count row differed slightly) and fell within the spread above: reads between
  boundaries 1.1 – 2.3 ms, map build medians 1.8 – 2.0 s, keyset page 1 2.4 – 2.6 s, count 1.6 – 2.0 s
  (the forced index-walk variant was not re-run). Ranges quoted elsewhere in this feature cover both
  runs.

**Limits of the evidence**: synthetic data with uniform distributions and one channel; a shared,
noisy host (the spread between repeats is up to ±25 % on the 2-second rows); the planner's choice
depends on statistics a real catalogue may skew, which is why both the planner's plan and a forced
index plan are reported; database time only — the request also pays hydration and pricing of 24 cards,
which are the same for every page and every design.

### Reproducible SQL

Schema and data (`01-schema-data.sql`, run in a fresh database):

```sql
create extension if not exists pgcrypto;
create table categories (id uuid primary key, parent_category_id uuid null, slug text not null);
create table products (
  id uuid not null primary key, sku varchar(64) not null unique, slug varchar(160) not null unique,
  type varchar(16) not null default 'simple', status varchar(16) not null default 'active',
  name text not null, description text null, visibility varchar(32) not null default 'public',
  attribute_values jsonb not null default '{}'::jsonb, allowed_organization_ids jsonb not null default '[]'::jsonb,
  created_at timestamptz not null, updated_at timestamptz not null, archived_at timestamptz null,
  deleted_at timestamptz null, publish_from timestamptz null, publish_until timestamptz null);
create index products_status_index on products (status);
create index products_created_at_index on products (created_at);
create index products_updated_at_index on products (updated_at);
create index products_archived_at_index on products (archived_at);
create index products_attribute_values_gin on products using gin (attribute_values jsonb_path_ops);
create table product_categories (product_id uuid not null, category_id uuid not null, primary key (product_id, category_id));
create index product_categories_category_id_index on product_categories (category_id);
create table sales_channel_products (sales_channel_id uuid not null, product_id uuid not null, primary key (sales_channel_id, product_id));
create index sales_channel_products_product_id_index on sales_channel_products (product_id);
create table product_channel_scopes (product_id uuid not null, sales_channel_id uuid not null, status varchar(16) null,
  window_overridden boolean not null default false, publish_from timestamptz null, publish_until timestamptz null,
  visibility varchar(32) null, allowed_organization_ids jsonb null, primary key (product_id, sales_channel_id));
create index product_channel_scopes_channel_status_idx on product_channel_scopes (sales_channel_id, status);
create table product_channel_language_scopes (product_id uuid not null, sales_channel_id uuid not null,
  language_code varchar(16) not null, status varchar(16) not null, primary key (product_id, sales_channel_id, language_code));
create table product_value_overrides (id uuid primary key default gen_random_uuid(), product_id uuid not null,
  attribute_key varchar(64) not null, channel_id uuid not null, language_code varchar(16) null, value jsonb not null);
create unique index pvo_channel_only_uniq on product_value_overrides (product_id, attribute_key, channel_id) where language_code is null;
create unique index pvo_channel_lang_uniq on product_value_overrides (product_id, attribute_key, channel_id, language_code) where language_code is not null;
create index pvo_product_attr_idx on product_value_overrides (product_id, attribute_key);
create table price_profile_prices (profile_id uuid not null, generation int not null, product_id uuid not null,
  amount numeric(18,4) not null, source_tier text not null default 'base', primary key (profile_id, generation, product_id));
create index price_profile_prices_order_idx on price_profile_prices (profile_id, amount, product_id);

insert into categories values ('00000000-0000-0000-0000-0000000000b1', null, 'big');
insert into categories select ('00000000-0000-0000-0000-0000000001' || lpad(g::text,2,'0'))::uuid, '00000000-0000-0000-0000-0000000000b1', 'big-leaf-'||g from generate_series(0,9) g;
insert into categories select ('00000000-0000-0000-0000-0000000002' || lpad(g::text,2,'0'))::uuid, null, 'other-'||g from generate_series(0,39) g;
insert into products (id, sku, slug, status, name, visibility, attribute_values, allowed_organization_ids, created_at, updated_at)
select gen_random_uuid(), 'SKU-'||g, 'p-'||g,
  case when g % 50 = 0 then 'inactive' else 'active' end,
  'Product ' || md5(g::text),
  case when g % 20 = 0 then 'organization_restricted' when g % 33 = 0 then 'logged_in_only' else 'public' end,
  jsonb_build_object('brand', 'brand-' || (g % 40), 'color', 'c' || (g % 7)),
  case when g % 20 = 0 then '["11111111-1111-1111-1111-111111111111"]'::jsonb else '[]'::jsonb end,
  timestamptz '2024-01-01' + ((g / 2) * interval '5 minutes') + (case when g % 100 = 0 then interval '0' else (g % 2) * interval '1 second' end),
  now()
from generate_series(1,300000) g;
update products set archived_at = now() where (hashtext(sku) & 1023) = 7;
update products set deleted_at = now() where (hashtext(sku) & 1023) = 9;
insert into sales_channel_products select 'aaaaaaaa-0000-0000-0000-000000000001', id from products where (hashtext(slug) & 31) <> 0;
insert into sales_channel_products select 'aaaaaaaa-0000-0000-0000-000000000002', id from products where (hashtext(slug) & 3) = 0;
insert into product_channel_scopes (product_id, sales_channel_id, status)
select id, 'aaaaaaaa-0000-0000-0000-000000000001', case when (hashtext(sku) & 1) = 0 then 'inactive' else 'active' end
from products where (abs(hashtext(sku||'s')) % 10) = 0;
insert into product_channel_language_scopes select id, 'aaaaaaaa-0000-0000-0000-000000000001', 'pl', 'active'
from products where (abs(hashtext(sku||'l')) % 25) = 0;
insert into product_value_overrides (product_id, attribute_key, channel_id, language_code, value)
select id, 'name', 'aaaaaaaa-0000-0000-0000-000000000001', 'pl', jsonb_build_object('v', 'Nazwa ' || sku)
from products where (abs(hashtext(sku||'o')) % 20) = 0;
insert into product_categories
select id, case when (abs(hashtext(sku||'c')) % 3) <> 0
  then ('00000000-0000-0000-0000-0000000001' || lpad((abs(hashtext(sku)) % 10)::text,2,'0'))::uuid
  else ('00000000-0000-0000-0000-0000000002' || lpad((abs(hashtext(sku)) % 40)::text,2,'0'))::uuid end
from products;
insert into price_profile_prices select 'cccccccc-0000-0000-0000-000000000001', 1, id, round((10 + (hashtext(sku||'p') & 65535) / 7.0)::numeric, 2)
from products where (abs(hashtext(sku||'q')) % 10) <> 0;
vacuum analyze;
```

The narrowing `W` every statement below uses (anonymous visitor, channel `aaaaaaaa-…-001`, language
`pl`; `<BIG>` = the parent category and its ten leaves, as `#categoryTreeIds` resolves them):

```sql
p.deleted_at is null
and (p.deleted_at is null and p.archived_at is null
  and p.id in (select "product_id" from "sales_channel_products" where "sales_channel_id" = :ch)
  and exists (select 1 from products ap
    left join product_channel_scopes c on c.product_id = ap.id and c.sales_channel_id = :ch
    left join product_channel_language_scopes cl
      on cl.product_id = ap.id and cl.sales_channel_id = :ch and cl.language_code = 'pl'
    where ap.id = p.id and coalesce(cl.status, c.status, ap.status) = 'active'
      and ((case when c.window_overridden then c.publish_from else ap.publish_from end) is null
           or (case when c.window_overridden then c.publish_from else ap.publish_from end) <= now())
      and ((case when c.window_overridden then c.publish_until else ap.publish_until end) is null
           or now() <= (case when c.window_overridden then c.publish_until else ap.publish_until end))
      and (case when (case when jsonb_typeof(<allowed>) = 'array' then jsonb_array_length(<allowed>) else 0 end) > 0 then false
                when <visibility> = 'organization_restricted' then false
                when <visibility> = 'logged_in_only' then false else true end)))
and exists (select 1 from product_categories pc where pc.product_id = p.id and pc.category_id in (<BIG>))
-- landing state only (#attributeCondition over effectiveAttributeSql at scope G):
and exists (select 1 from (select (p.attribute_values -> 'brand'::text) as v) val
  cross join lateral jsonb_array_elements(case when val.v is null then '[]'::jsonb
    when jsonb_typeof(val.v) = 'array' then val.v else jsonb_build_array(val.v) end) as el(value)
  where (case jsonb_typeof(el.value) when 'null' then 'null' when 'object' then '[object Object]'
         else el.value #>> '{}' end) in ('brand-7'))
```

(`<allowed>` and `<visibility>` are the channel-or-global `case` expressions of `audienceCaseSql`.)

The variants (page N, page size L = 24; `:a` / `:b` = the sort key of the last row of page N − 1 / N,
read beforehand and not timed):

```sql
-- keyset (today's cursor path, #keysetFor + afterKeysetCursor)
select p.* from products p where W
  and (p.created_at < :a_at or (p.created_at = :a_at and p.id < :a_id))
order by p.created_at desc, p.id desc limit 25;
-- offset
select p.* from products p where W order by p.created_at desc, p.id desc limit 25 offset (N-1)*24;
-- deferred join (id-only offset, then the rows)
select p2.* from products p2 join (select p.id, p.created_at from products p where W
  order by p.created_at desc, p.id desc limit 25 offset (N-1)*24) s on s.id = p2.id
order by s.created_at desc, s.id desc;
-- count (for "last page")
select count(*) from products p where W;
-- capped count (is there more than 100 pages?)
select count(*) from (select 1 from products p where W limit 2401) t;
-- page-map build: every page boundary in one pass
select created_at, id from (select p.created_at, p.id,
  row_number() over (order by p.created_at desc, p.id desc) rn from products p where W) t
where rn % 24 = 0;
-- page read between two stored boundaries (the chosen design); the plain range bounds beside the
-- row predicates are what lets the planner use products_created_at_index
select p.* from products p where W
  and (p.created_at < :a_at or (p.created_at = :a_at and p.id < :a_id)) and p.created_at <= :a_at
  and (p.created_at > :b_at or (p.created_at = :b_at and p.id >= :b_id)) and p.created_at >= :b_at
order by p.created_at desc, p.id desc limit 48;
-- forced index plan ("index walk"): the same statements after
set enable_sort = off; set enable_hashagg = off; set enable_hashjoin = off;
-- name ordering: order by <effectiveTextSql('name', {channel, 'pl'})> asc, p.id asc
-- price surface: select product_id, amount from price_profile_prices
--   where profile_id = :profile and generation = 1 order by amount, product_id limit 25 offset (N-1)*24;
```

### Results — default ordering, category with 168 260 visible products (7 011 pages of 24)

Times in ms (database execution). "Blocks" = shared buffers touched by the last run.

| Statement | Run 1 | Median 2–3 | Min | Max | Blocks |
| --- | ---: | ---: | ---: | ---: | ---: |
| keyset page 1 *(today's first page)* | 1 687.7 | 1 778.0 | 1 648.1 | 1 907.9 | 2 354 285 |
| offset page 1 | 1 894.2 | 2 059.0 | 2 019.4 | 2 098.6 | 2 354 285 |
| deferred-join offset page 1 | 1 996.1 | 1 774.2 | 1 770.3 | 1 778.1 | 2 354 385 |
| keyset page 10 | 1 700.6 | 1 784.4 | 1 705.6 | 1 863.2 | 2 352 551 |
| offset page 10 | 1 905.5 | 1 850.6 | 1 751.8 | 1 949.4 | 2 354 285 |
| deferred-join offset page 10 | 1 942.6 | 1 742.3 | 1 684.4 | 1 800.2 | 2 354 385 |
| keyset page 100 | 2 154.2 | 1 900.2 | 1 756.3 | 2 044.0 | 2 335 946 |
| offset page 100 | 2 321.0 | 1 847.5 | 1 653.0 | 2 042.0 | 2 354 285 |
| deferred-join offset page 100 | 1 955.1 | 2 050.8 | 2 040.5 | 2 061.1 | 2 354 385 |
| keyset page 1 000 | 1 643.0 | 1 813.6 | 1 739.2 | 1 887.9 | 2 168 903 |
| offset page 1 000 | 2 334.9 | 2 026.9 | 1 850.3 | 2 203.6 | 2 354 285 |
| deferred-join offset page 1 000 | 2 350.8 | 1 865.2 | 1 780.5 | 1 949.9 | 2 354 385 |
| keyset page 7 011 (last) | 1.0 | 1.3 | 1.0 | 1.5 | 348 |
| offset page 7 011 (last) | 2 575.8 | 2 321.0 | 1 911.9 | 2 730.1 | 2 354 285 |
| deferred-join offset page 7 011 | 2 344.4 | 1 998.9 | 1 945.9 | 2 051.9 | 2 354 365 |
| `count(*)` | 1 992.0 | 2 342.2 | 1 973.4 | 2 711.1 | 2 354 279 |
| capped count (≤ 2 401 rows) | 132.2 | 131.7 | 130.0 | 133.4 | 42 202 |
| **page-map build (every boundary + implicit count)** | 2 846.8 | 2 565.5 | 2 339.1 | 2 791.9 | 2 354 285 |
| **read between boundaries, page 1** | 1.9 | 2.1 | 1.9 | 2.3 | 597 |
| **read between boundaries, page 100** | 1.4 | 1.4 | 1.4 | 1.5 | 707 |
| **read between boundaries, page 1 000** | 1.7 | 1.3 | 1.1 | 1.4 | 486 |
| **read between boundaries, page 7 011** | 1.2 | 1.4 | 1.2 | 1.7 | 423 |
| read between boundaries, page 1 000, row predicates only (no plain range bound) | 902.9 | 719.6 | 658.2 | 781.1 | 1 052 081 |
| read between boundaries, page 1 000, `(created_at, id)` row comparison | 768.2 | 656.1 | 649.4 | 662.9 | 1 052 081 |

Forced index plan (`enable_sort`, `enable_hashagg`, `enable_hashjoin` off) — what keyset and offset
cost when the planner walks `products_created_at_index`:

| Statement | Run 1 | Median 2–3 | Min | Max | Blocks |
| --- | ---: | ---: | ---: | ---: | ---: |
| keyset page 1 | 11.7 | 11.0 | 10.2 | 11.7 | 7 647 |
| offset page 1 | 11.1 | 10.8 | 10.6 | 10.9 | 6 493 |
| keyset page 10 | 11.3 | 12.9 | 12.8 | 13.0 | 6 853 |
| offset page 10 | 89.5 | 85.2 | 83.0 | 87.3 | 14 727 |
| keyset page 100 | 9.8 | 9.5 | 9.2 | 9.8 | 6 878 |
| offset page 100 | 99.6 | 113.9 | 102.9 | 124.9 | 62 762 |
| keyset page 1 000 | 17.2 | 13.7 | 13.2 | 14.3 | 5 662 |
| offset page 1 000 | 301.4 | 289.9 | 280.1 | 299.6 | 539 169 |
| keyset page 7 011 | 30.6 | 27.7 | 26.4 | 28.9 | 11 249 |
| offset page 7 011 | 1 543.1 | 1 514.5 | 1 434.2 | 1 594.9 | 3 750 514 |

### Results — landing state (category + one attribute value, 4 483 visible products, 187 pages)

| Statement | Run 1 | Median 2–3 | Min | Max | Blocks |
| --- | ---: | ---: | ---: | ---: | ---: |
| keyset page 1 | 1 322.3 | 1 329.0 | 1 318.9 | 1 339.1 | 1 086 518 |
| offset page 1 | 1 228.9 | 1 375.0 | 1 303.3 | 1 446.6 | 1 086 518 |
| keyset page 10 | 1 214.0 | 1 201.4 | 1 139.7 | 1 263.1 | 1 084 805 |
| offset page 10 | 1 076.8 | 1 146.7 | 1 089.4 | 1 204.0 | 1 086 518 |
| keyset page 100 | 970.8 | 1 308.4 | 1 094.5 | 1 522.4 | 1 068 017 |
| offset page 100 | 1 504.3 | 1 132.4 | 1 112.4 | 1 152.3 | 1 086 518 |
| keyset page 187 (last) | 3.1 | 3.9 | 2.9 | 4.8 | 354 |
| offset page 187 (last) | 1 277.1 | 1 227.7 | 1 223.8 | 1 231.6 | 1 086 518 |
| `count(*)` | 1 152.4 | 1 224.8 | 1 211.1 | 1 238.6 | 1 086 512 |
| page-map build | 1 415.8 | 1 182.8 | 1 156.7 | 1 208.9 | 1 086 518 |
| **read between boundaries, page 1 / 100 / 187** | 4.4 / 3.4 / 3.4 | 4.3 / 3.4 / 3.3 | | | 1 486 / 459 / 1 133 |

(The deferred-join rows of the landing state matched the offset rows within noise and are omitted.)

### Results — name ordering (168 260 visible products)

The effective name is two correlated reads of `product_value_overrides` per row, so no index serves
the order; every page sorts the whole set.

| Statement | Run 1 | Median 2–3 | Min | Max |
| --- | ---: | ---: | ---: | ---: |
| offset page 1 | 3 375.4 | 3 165.3 | 3 140.3 | 3 190.3 |
| offset page 100 | 2 236.8 | 2 715.1 | 2 380.4 | 3 049.8 |
| offset page 1 000 | 3 306.9 | 2 826.9 | 2 455.7 | 3 198.1 |
| keyset page 100 *(today's cursor)* | 3 618.2 | 3 390.7 | 3 353.2 | 3 428.3 |

### Results — price surface (270 000 priced rows, one profile)

| Statement | Run 1 | Median 2–3 |
| --- | ---: | ---: |
| surface `offset` page 1 (unfiltered stream) | 0.6 | 0.1 |
| surface `offset` page 100 | 9.9 | 3.0 |
| surface `offset` page 1 000 | 21.2 | 14.9 |
| surface `offset` page 10 000 | 112.9 | 130.8 |
| surface joined to `W` with `offset`, page 1 / 100 / 1 000 *(hypothetical single statement)* | 2 839 / 2 221 / 2 780 | 2 471 / 2 323 / 2 476 |

### What the numbers say

1. **Today's first page already costs a full evaluation of the category.** On this corpus the planner
   turns the membership `in (…)` and the availability `exists` into semi-joins, materialises all
   260 771 candidate products (a `HashAggregate` spilling to disk at 4 MB `work_mem`), probes the
   category and channel per row, and top-N-sorts 168 260 rows to return 25 — 1.6 – 2.6 s for page 1,
   page 10, page 1 000 alike. Keyset only escapes it at the very end of the listing, where the range
   becomes selective. **OFFSET adds nothing measurable on that plan, and a deferred join saves nothing**,
   because the per-row cost is the availability predicate, not the row width.
2. **On an index plan, keyset is flat and OFFSET is linear**: 10 – 28 ms keyset at any depth against
   85 ms (page 10), 114 ms (page 100), 290 ms (page 1 000) and 1.5 s (last page) for OFFSET. The planner
   does not choose this plan by itself here, and nothing in this feature can force it.
3. **A count for "last page" costs the full evaluation** (1.6 – 2.7 s over both runs), whatever the plan; a capped
   count is cheap only while the cap is small.
4. **Bounding a page on both sides by stored boundary keys is 1 – 4 ms at any depth**, on the plan the
   planner chooses itself, **provided** the statement also carries a plain range predicate on
   `created_at` (the row predicates alone, `$or` or row-comparison, stay at 650 – 780 ms because the
   single-column `products_created_at_index` cannot serve them). No new index is needed.
5. **Recording every page boundary costs about the same as the count** (1.8 – 2.8 s against 1.6 – 2.7 s
   over both runs):
   the window function rides the pass the count needs anyway.
6. **Name ordering is about 3 s per page under every design**, today's cursor and a read between
   boundaries included: a map would make name pages exact but not cheaper, so name orders keep the
   cursor (R-5).
7. **A price page cannot be addressed by position**: the surface's offset is cheap (15 ms at page 1 000)
   but positions on it are not positions in the listing (availability, channel and filters are applied
   by `catalog` after each chunk, research R-5), and the single statement that would make them so
   reads another module's table and costs 2.3 – 2.5 s per page.

---

## R-4 — Finding page N: a page map of stored boundaries (OQ-7)

**Decision**: `catalog` answers `page=N` from a **page map** of the listing state — the sort key of the
last product of every page, the number of products and the time it was computed — kept in Redis for
the state, channel, language and audience; the page is read between the boundary of page N − 1
(exclusive) and that of page N (inclusive). `contracts/page-map.md` is the algorithm.

- **Built** by one statement: the narrowing and filters the listing already uses, ordered as the
  listing is, `row_number()` and `count(*) over ()` over it, keeping each row whose number is a
  multiple of the page size. Measured 1.8 – 2.8 s at 168 260 products over two runs, 1.2 – 1.4 s at
  4 483 (R-3).
- **Read** between two boundaries, with plain range predicates on `created_at` beside the keyset
  predicates, `limit 2 × L + 1`. Measured 1 – 4 ms at any depth. Default order only (R-5).
- **Fresh enough**: a map older than ten minutes is rebuilt on the next request for its state, in the
  background, while that request is served from the old map (FR-051); a page that would exceed twice
  the page size is served from a map rebuilt inline (FR-052). Content is always read live, so a stale
  map changes **where** pages start, never **what** a page may show: every product is on exactly one
  page of the series a map describes, and a product added since lands on the page whose range holds
  its sort key. A page that overflows, comes back empty (a bulk unpublish) or is overshot is answered
  from a map rebuilt for it, at most once per key per minute, so far-page requests cannot force
  rebuilds (FR-052).
- **Bounded under concurrency, loss and memory** (`contracts/page-map.md` §5): builds are always
  coalesced in the process; across processes a lock holder is waited for at most 3 s; at most 2 builds
  run at once per process, and a request that waits more than 5 s for a slot gets today's first page
  (page 1, no page information) or is told to retry (page N ≥ 2, `429 RATE_LIMITED`); with Redis unavailable a 16 MB per-process fallback serves maps this process
  built (FR-053); all maps together stay within 64 MB of Redis (FR-054).

**Rationale**: on the plan the planner actually chooses, any design that finds page N by position
pays the full evaluation on every request (R-3 point 1), and "last page" requires that evaluation once
anyway (point 3). Storing the boundaries that evaluation yields (point 5) turns every later request
into the cheapest read measured (point 4) — and, as a by-product, the reference storefront's category
pages, which move from cursor to numbered pages, stop paying ~2 s per view. A category page viewed
more than once per ten minutes per audience gets faster than today.

**Memory**: one boundary is packed as 24 bytes (millisecond timestamp, uuid): 7 011 pages ≈ 168 KB,
the 25 000-page cap ≈ 600 KB. The cap and the fixed page sizes (24, 48, 96) bound one listing state to
three maps per audience of at most 600 KB each; without them a public `limit=1` asked one boundary per
product (168 260, ~10 MB as JSON) and every `limit` value a new series. The Redis that holds the maps
is the one BullMQ uses and must run `noeviction`, so a full Redis would refuse job writes, not evict
maps: hence a byte budget (64 MB) enforced at store time rather than left to Redis. Keys expire 30
minutes after their last rebuild; an unvisited state costs nothing.

**Is the map worth it?** OFFSET over today's statement plus a cached count is **parity with today**:
every page ~2 s, as every cursor page costs today (R-3 point 1), with the count cached beside it. The
map costs the same pass as that count (point 5) and turns every later read of the default order into
1 – 4 ms. For name orders it buys nothing (point 6), which is why they keep the cursor.

**Alternatives rejected**:

- *OFFSET over today's statement plus a cached count* — no regression (parity with today's ~2 s cursor
  pages) but no gain: 2 s per page on the chosen plan, up to 1.5 s on the best forced plan (R-3); the
  count is the same pass the map takes.
- *Any `limit` with `page`* — unbounded series per listing and a 168 260-boundary map at `limit=1`
  (above).
- *Deferred join (id-only OFFSET)* — saves nothing measurable (R-3 point 1).
- *A page cap* (numbers only up to page 100, "Next" beyond) — deep products stay unreachable through
  listings, which is the issue; and the cap still needs a count to draw the last page.
- *Sparse boundaries* (one every K pages, OFFSET within) — smaller maps, but OFFSET within a block costs
  what R-3's forced plan shows per skipped row, and exact-once membership is lost between blocks.
- *Totals from the category tree's `productCount`* (`getCategoryTree`) — not filter-aware (landing
  pages), not per ordering, and itself an O(catalogue) read of every `product_categories` row.
- *A Postgres table of page boundaries* — a migration, writes on every product change or a refresh
  job, and data of record for something that is a cache; Principle IV.
- *Fix the planner's choice instead* (rewrite `in (…)` as `exists`, a composite `(created_at, id)`
  index) — worth a separate issue for cursor pages (OQ-12), but it would make OFFSET linear rather than
  flat (R-3 point 2) and still leave the count; not needed once pages are read between boundaries.

---

## R-5 — Numbered pages for the default order only; name and price keep the cursor (OQ-3)

**Decision**: `page` is refused with a name or price ordering or a price bound; the storefront keeps
"Next" by cursor there.

**Rationale (name)**: a name-ordered page costs ~3 s under every design, a read between stored
boundaries included (R-3 point 6): the order is the `effectiveTextSql('name', …)` expression over
override rows, which no index serves. A map would make name pages exact and cost one more 3-second
pass, and would double the cached series per listing; name states are never canonical. So the map
buys nothing there, and the cursor stays.

**Rationale (price)**: `#listByViewerPrice` and `#listWithPriceRange`
(`catalog-query.service.ts`) read `price_lists`' surface through `ListingPriceOrderPort.orderByUnitPrice`
in chunks of `limit + 1`, narrow each chunk by availability, channel and filters in `catalog`, merge a
buyer stream with an "everyone" stream, append the unpriced tail, and stop at
`PRICE_PAGE_SCAN_BUDGET_MULTIPLE × limit` source rows with a short page and `hasMore: true`. Page N
therefore needs every chunk of pages 1 … N − 1 (N round trips to another module), and a page map would
be per buyer and per price-book revision (`price_profiles`). The single statement that would make
positions cheap reads `price_profile_prices` from `catalog`, which Principle I forbids
(`specs/conventions/pricing.md`: "Price sort and price range read … through `ListingPriceOrderPort`"),
and still costs 2.3 – 2.5 s (R-3). Price states are personal (`markPersonalisedPricing`) and never
canonical, so they have no SEO reason to be numbered.

**Alternatives rejected**: walk N chunks (linear in N, unbounded at depth); a per-viewer price page map
(cardinality of buyers × books × states); OFFSET on the surface (positions are not listing positions);
a name-order map (exact but not cheaper, above).

---

## R-6 — The search index is not used for numbered pages

**Decision**: a request with `page` is answered from the database (FR-044), joining `ids`,
`changedSince` and the price controls in `useMeili`'s exclusions
(`packages/modules/catalog/src/backend/routes.public.ts`).

**Rationale and finding**: the index pages by `offset` / `limit`
(`packages/modules/search/src/backend/services/search-query.service.ts`, `decodeOffsetCursor`), and
nothing in the repository sets the index's `pagination.maxTotalHits`, so Meilisearch's default of
1 000 applies — a ceiling the repository already documents (`SEARCH_MATCHING_IDS_MAX`,
`packages/contracts/src/search.ts`: "so a listing cannot page further than this either"). Measured on a 200 000-document bench index
(`meili.py`, index `spec221_bench`, deleted after the run; 133 333 documents in the filtered category,
sorted by `createdAt:desc`):

| `maxTotalHits` | Page (24) | Offset | Hits returned | `estimatedTotalHits` | Engine ms (median of 5) | Round trip ms (median) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| default | 1 | 0 | 25 | 1 000 | 0 | 1.7 |
| default | 41 | 960 | 25 | 1 000 | 5 | 7.2 |
| default | 42 | 984 | **16** | 1 000 | 5 | 7.1 |
| default | 100 | 2 376 | **0** | 1 000 | 0 | 1.1 |
| default | 5 555 | 133 296 | **0** | 1 000 | 0 | 0.9 |
| 200 000 | 100 | 2 376 | 25 | 133 333 | 9 | 11.1 |
| 200 000 | 1 000 | 23 976 | 25 | 133 333 | 23 | 25.4 |
| 200 000 | 5 555 | 133 296 | 25 | 133 333 | 139 | 141.2 |

So with `CATALOG_SEARCH_BACKEND=meilisearch`, a browsing listing served by the index ends after 1 000
products today, and `estimatedTotalHits` cannot tell the last page. Raising the ceiling makes deep
offsets linear (139 ms at the last page) and is `search`'s setting to own. Numbered pages need neither:
they are read from the database. The ceiling for cursor listings is a documented limit, not a finding
of this feature, and is left to `search`.

**Alternatives rejected**: answer `page` from the index (the ceiling, no exact total, and the visible
set would come from the index's copy of availability rather than the statement the listing is cut
from); raise `maxTotalHits` in this feature (another module's index settings and a reindex concern).

---

## R-7 — Which pages the control links (OQ-4)

**Decision**: previous, next, first, last, current ± 1, ± 2, and current ± 10ᵏ for every k ≥ 1 that
lands inside the series.

**Measurement** (`hops.py`: breadth-first walk from page 1 over each candidate link set):

| Link set | Pages | Max hops from page 1 | Mean hops | Most links on one page |
| --- | ---: | ---: | ---: | ---: |
| ± 1, first, last | 187 | 93 | 46.7 | 4 |
| ± 1, ± 2, first, last | 187 | 47 | 23.9 | 6 |
| **± 1, ± 2, ± 10ᵏ, first, last** | 187 | **7** | 4.3 | **9** |
| ± 1, ± 2, 1-2-5 ladder, first, last | 187 | 4 | 2.9 | 15 |
| ± 1, first, last | 7 011 | 3 505 | 1 752.7 | 4 |
| ± 1, ± 2, first, last | 7 011 | 1 753 | 876.9 | 6 |
| **± 1, ± 2, ± 10ᵏ, first, last** | 7 011 | **15** | 8.5 | **12** |
| ± 1, ± 2, 1-2-5 ladder, first, last | 7 011 | 8 | 4.8 | 25 |
| ± 1, first, last | 20 834 | 10 417 | 5 208.5 | 4 |
| ± 1, ± 2, first, last | 20 834 | 5 209 | 2 604.7 | 6 |
| **± 1, ± 2, ± 10ᵏ, first, last** | 20 834 | **15** | 8.9 | **14** |
| ± 1, ± 2, 1-2-5 ladder, first, last | 20 834 | 8 | 5.1 | 28 |

(20 834 pages = 500 000 products at 24 per page.)

**Correction** (revision): the three lengths above happen to sit low; a sweep (`sweep.py`: every
length 1 – 2 000, every 53rd length to 25 000, every length within 10 of 10 000 and 20 000) finds the
chosen link set needs **at most 17 hops** (13 up to 2 000 pages; 16 – 17 between 10 000 and 20 000,
worst at 11 011), at most 14 links on a page. The earlier "15 hops up to 20 000" was wrong. SC-004
states the swept bound, and the vectors run the same sweep.

**Rationale**: the decimal ladder keeps the control readable (at most 14 numbers) and every page within
17 hops up to the 25 000-page cap; a window alone leaves the middle thousands of
hops away. Every link is a plain `<a href>` rendered on the server (`LocalizedLink`), as the blog's
control already does (`storefront/app/blog/_components/Pagination.tsx`).

**Alternatives rejected**: window only (above); the 1-2-5 ladder (twice the links for half the hops);
links rendered only on interaction (not crawlable).

---

## R-8 — Normalising `page`, and answering past the end (OQ-2)

**Decision**: one redirect — 308 for `page=1`, an empty `page`, leading zeros and `page` with `cursor`
(cursor dropped); **307** for `page` in a state without numbers (name or price ordering, price bound;
page dropped) — decided from the query **before** the key is resolved and combined into one hop with
spec 214's and spec 218's redirects, which then carry the normalised query; the combined redirect is
temporary when any part is (214's other-language key is 307; 218 FR-013's other-language slug is
temporary). "Not found" past the last page or for an empty page N ≥ 2 — decided by the page body
from the listing's answer for the requesting visitor — and for a value that is not a positive
integer, above 25 000, or repeated. `contracts/listing-pages.md` §2 is the table.

**Rationale**: a redirect for spellings that name a real page consolidates links others made; a
"not found" for values the shop never emits keeps junk addresses out of the index without laundering
them into page 1. Past the end, "not found" is the blog's answer (`pastLastPage` in
`storefront/app/blog/[[...slug]]/page.tsx`) and the only one that does not point many former addresses
at one moving target. One hop: `categoryForKey` already appends the request's query to its redirect
(214 branch, `resolution.ts`), so the page hands it the **normalised** query; spec 218's FR-014
redirect carries non-filter parameters, `page` among them.

*Why 307 for the state rows*: they follow FR-012, which pending rulings (OQ-3, OQ-13) or a later
feature may change; a cached 308 would keep sending browsers away from a page that has come to
exist. The spelling rows are right whatever is ruled. *Why the body decides "not found"*: a
signed-in buyer of an organisation with restricted products can have a longer series than the
anonymous one; the head is computed in `generateMetadata`, which must not be the place a status is
decided from a figure that is not the viewer's.

**Alternatives rejected**: ignore malformed values and serve page 1 (duplicates at junk addresses, as
the blog's `readPage` does today); redirect past-the-end to the last page (soft "not found", a moving
target); 410 (the page may exist again when products are added).

---

## R-9 — Personalisation, caching and invalidation

**Decision**: page maps are keyed by audience — `anon`, `auth` (signed in, no organisation),
`org:<id>` — beside channel, language, resolved category subtree, canonicalised filters, ordering and
page size. No event invalidates a map; its lifetime is ten minutes plus the overflow rule. The
storefront's Data Cache keeps its current split (`apiGetForViewer`, 60 s, tag
`catalog:products`).

**Rationale**:

- The visible set depends on the audience (`audienceCaseSql`: allow-lists, `logged_in_only`,
  `organization_restricted`), so a boundary computed for one organisation must never place another's
  pages — Principle XI; the key makes that structural. The map holds product ids and sort keys only, is
  server-side, and is never sent.
- Event-driven invalidation (the pub/sub pattern of `megamenu`'s `MegamenuInvalidator` and of spec 218's landing-page index)
  was considered and rejected **here**: a map only places boundaries and every page is read live, so a
  stale map can only shift page sizes, which FR-052 bounds; an import of 100 000 products would
  otherwise trigger a 2-second rebuild per touched state per product batch. A category tree change is
  covered without an event, because the resolved subtree is part of the key.
- **Principle X — why in process, not a BullMQ job.** A rebuild is one read statement (≤ 3 s
  measured), idempotent, whose loss costs nothing (the next request rebuilds) and whose result the
  next request needs now; it is triggered by reads, not scheduled. Its risks are bounded in process:
  coalesced per key, at most 2 per process, a 5 s wait cap, detached rebuilds skipped rather than
  queued, abandoned after 5 s at shutdown with the lock expiring by itself (`contracts/page-map.md`
  §5). It runs on a fresh `EntityManager` fork from the cradle's `emFactory`, with its inputs captured
  as plain values, never on the request's `em`. A job would add a queue round trip, serialise the
  audience and filters, and put the refill on the same Redis it is meant to spare.

**Alternatives rejected**: one map for all audiences (discloses positions of restricted products and
gives wrong pages); invalidate on `catalog.product.*` events (rebuild storms during imports); a BullMQ
job per rebuild (above); no limit on concurrent builds (a crawler entering many cold filter states
would run one 2-second pass per state at once).

---

## R-10 — The contract shape

**Decision**: in `packages/contracts/src/catalog.ts`, an optional `page` on `productListQuerySchema`
(integer 1 – `PRODUCT_LIST_MAX_PAGE` = 25 000, also the boundary cap) with its exclusions and the page
sizes it allows (`PRODUCT_LIST_PAGE_SIZES` = 24, 48, 96; `limit` refused otherwise) in the schema's
refinement, and a new
optional answer member `pageInfo` (`productListPageInfoSchema`: `page`, `pageSize`, `totalPages`,
`totalItems`) beside the existing `pagination` and `capabilities`. Pure helpers for the storefront
grammar — parsing and normalising `page`, the canonical-state test and the link set — in a new
`packages/contracts/src/listing-pages.ts` with shared vectors, so a custom storefront implements the same
rules from the same code. `contracts/storefront-api.md` and `contracts/listing-pages.md` are the shapes.

**Rationale**: `paginationSchema` (`packages/contracts/src/pagination.ts`) is shared by every cursor
endpoint; adding page fields there would advertise them on endpoints that never fill them. A separate
optional member is additive in the `read` direction (`specs/conventions/contract-surface.md`
§ Directions). Refusals reuse `400 VALIDATION_FAILED` with a detail naming `page`, as `ids` does — no new
error code. `totalItems` is the map's count at build time (documented as up to ten minutes old).

**Alternatives rejected**: extend `paginationSchema`; a second endpoint for numbered pages (two
listings to keep equal); new error codes per refused combination (the caller is a program; the detail
names the parameter).

---

## R-11 — `/catalog` stays on the cursor (OQ-1, closed)

**Decision**: out of scope by the issue's own scope (category and landing listings); `/catalog` keeps
its cursor control and its canonical to `/catalog`.

**Rationale**: `/catalog` lists every product of the channel, so self-canonical pages there would add
one indexable page per 24 products of the whole catalogue, each a re-ordering of products the category
pages already list; its `q` states are `noindex`. In code terms the `Pagination` component keeps its cursor mode for
`/catalog` (`storefront/app/(catalog)/catalog/page.tsx`) and `account/notifications` as the default
`mode`, so excluding them costs
nothing; adding them later is a call to the same helpers.

---

## R-12 — Cross-cutting concerns

| Concern | Outcome |
| --- | --- |
| Admin permissions, palette, nav | None: no admin surface (Principle XVI applies to modules with one). |
| Settings | None: page sizes, map lifetime, memory budget and link pattern are constants (Principle IV; spec.md *Out of scope*). |
| Audit (Command Bus) | None: no write; the page map is derived cache state, not a domain write (XIII). |
| Tenancy | The audience key (R-9); the listing statement's existing audience condition is reused unchanged. |
| Channel scoping | The map is keyed by channel and built by the listing's own statement, which reaches membership through `entityIdsInChannelSubquery` (XII). |
| Redis invalidation | TTL only, by decision (R-9); memory budget 64 MB, stated in `docs/docs/operations/queue-consumers.md` (EN + PL), the page that already explains that the queues live in this Redis. |
| Module activation | `catalog` is non-deactivatable; `search` off changes nothing (FR-044); `seo` off and `filter_landing_pages` off as FR-070, FR-071. No new gate. |
| i18n | Storefront keys (EN + PL): `commerce.listing.pageSuffix` and `commerce.listing.pageLink` in `storefront/lib/i18n/messages/commerce.ts`, `pagination.previous` in `core.ts` beside the existing `pagination.next`; the control's `nav` reuses `commerce.listing.pagination`. Backend: none (no new user-facing string; refusals are `VALIDATION_FAILED` details). |
| Docs | `packages/modules/catalog/docs/catalog.md` + Polish under `docs/i18n/pl/…/modules/catalog.md` (`page`, `pageInfo`, and one operator-facing paragraph on what page N tells search engines); operations memory note; upgrade note EN + PL. |
| Release intent | Changesets: `@endora-commerce/contracts` minor, `@endora-commerce/mod-catalog` minor. The storefront is an application (no changeset). |
| Contract surface | No port, hook or manifest field changes; the REST contract change is additive. |
| Commercial data | Nothing commercial; measurements are N2 (`specs/conventions/commercial-data.md` §3). |

---

## R-13 — Cross-spec findings

1. **Spec 218** — FR-012 and FR-018 ("bare address whatever parameters") are amended for page N ≥ 2 of
   a canonical state (FR-026), and ruling OQ-3 is superseded for canonical states, as is the rule it
   inherited from `specs/098-storefront-ssr-seo-a11y-suite/` FR-010/FR-012 (provenance). FR-013's and
   FR-014's redirects carry the normalised query, with FR-013's temporary status winning when combined
   (FR-004); FR-023 (empty landing page) keeps page 1's head and makes page 2 "not found". A pointer
   to the amendment is added to spec 218's spec (task T049). Category pages do **not** need spec 218:
   until it ships, F and E are absent. Spec 218's PR-4 (`CategoryListing` extraction) and PR-9
   (`listing-metadata.ts`) move code this feature adds to `c/[slug]/page.tsx`; whichever reaches the
   shared base second carries the other's lines (`plan.md` § Delivery).
2. **Spec 220** — aligned and simplified by its revision: its resolver takes the state's own head as
   input S (`contracts/page-head-resolution.md` §1, §6); page N's S is the self-canonical **without**
   alternates for a canonical state (FR-022), and its `own − X` is then empty. P's `nofollow` reaches
   every page; P and C never apply to landing pages (§3c). Ruling OQ-6 matches 220 FR-015. One note
   for spec 220: its §3c landing row "bare landing address" holds for page 1 and non-canonical states;
   page N ≥ 2 of a canonical landing state has S = `…/<slug>?page=N`. Spec 220 reaches `master` after
   this feature's category pages (`plan.md` § Delivery), so spec 220 wires S.
3. **Spec 214** — no change requested: the key redirect carries the query it is handed, so the page
   hands it the normalised one (FR-004); its other-language redirect is 307 and stays 307 when
   combined. Its `resolution.paths.canonical` is the base the page-N canonical appends `?page=N` to.
4. **Spec 217** — no change requested: sitemap entries are bare (its FR-018); this spec adds the
   assertion that no `page` address is listed (FR-027) to the storefront's sitemap tests.
5. **Spec 213** — no change requested: a former-key redirect follows the rule's query handling
   (FR-011 there; "ignore" by default drops `page`, landing on page 1 in one hop). Worth knowing when an
   operator writes manual rules for paginated addresses ("pass" keeps `page`).
6. **Spec 171 (blog)** — unchanged; the blog's page N names other languages' bare entries as alternates
   and serves malformed `page` as page 1. Aligning the blog with FR-003 and FR-022 is a possible
   follow-up, not part of this feature.
