# Data model: per-page robots and canonical overrides

One table changes, owned by `seo`: `seo_meta_overrides`
(`packages/modules/seo/src/backend/entities/seo-meta-override.entity.ts`). No new table, no
cross-module foreign key, no change to another module's data. Migration planning follows
`specs/conventions/module-migrations.md`: one `seo` migration, scaffolded with
`pnpm --filter backend run migration:new -- --module seo --name page_directives`, registered with
`composer:generate` and committed with the regenerated artefact in PR-1. It depends on the existing
`seo` migrations only (`seo_meta_override_channel_scope`, `seo_product_meta_three_levels`).

## `seo_meta_overrides` — new columns

| Column | Type | Null | Meaning |
| --- | --- | --- | --- |
| `robots` | varchar(20) | yes | One of the four tokens of `SEO_PAGE_ROBOTS_TOKENS`; `NULL` = inherit |
| `canonical_kind` | varchar(8) | yes | `self` \| `entity` \| `path`; `NULL` = inherit |
| `canonical_entity_type` | varchar(32) | yes | `product` \| `category` \| `cms_page` when `canonical_kind = 'entity'` |
| `canonical_entity_id` | uuid | yes | the target's id when `canonical_kind = 'entity'` (no foreign key: the target is another module's row, and a deleted target is a reported state, not a cascade) |
| `canonical_path` | varchar(2048) | yes | the storefront path **as written, language prefix included**, when `canonical_kind = 'path'`; the language it denotes is derived per channel at render (`contracts/page-head-resolution.md` §4.3) — no language column, because the same prefix can denote the default language on one channel and nothing on another. Never rewritten to an identity: which page it is the address of, if any, is also looked up per channel at evaluation (ruling OQ-1), so no column caches it |

Constraints (in the migration; no decorator expresses them):

- `seo_meta_overrides_robots_chk`: `robots IS NULL OR robots IN (<the four tokens>)`.
- `seo_meta_overrides_canonical_chk`: exactly one shape —
  `canonical_kind IS NULL` ⇒ the three target columns `NULL`;
  `'self'` ⇒ the three `NULL`; `'entity'` ⇒ type and id set, path `NULL`;
  `'path'` ⇒ path set, starting with `/` and not `//`, type and id `NULL`.
- Partial index `seo_meta_overrides_canonical_target_idx` on `(canonical_entity_id) WHERE
  canonical_kind = 'entity'` — the reverse lookup "which pages name this one" (`directives-api.md` §5),
  which no existing index serves. The sitemap step's per-part query (`entity_type` + `entity_id =
  ANY(…)`) is served by the existing `entity_id` index; no second index.

The existing scope rules are unchanged: the three partial unique indexes per address, the scope check
of `seo_product_meta_three_levels` (product rows at Global, Channel, Channel × language; category and
CMS rows at a language). Existing rows get `NULL` in every new column, which is *inherit*: no backfill,
and no behaviour change (SC-002).

`down()` drops the two indexes, the two checks and the five columns — reversible while no other
module reads them (none does).

## Entity (`SeoMetaOverride`)

Gains `robots?: SeoPageRobotsToken | null`, `canonicalKind?`, `canonicalEntityType?`,
`canonicalEntityId?`, `canonicalPath?` (all in `OptionalProps`). `@GlobalEntity()` stays: SEO overrides
are platform data about public pages, not organization-owned data (Principle XI's tenant filter does
not apply to them today, and nothing here makes them tenant-owned).

## Row lifecycle

- *Field-by-field fallback*: the scope walk of `meta-tag-resolver.service.ts` (`scopeChain`) is reused;
  a row contributes `robots` when the column is not `NULL` and the canonical when `canonical_kind` is
  not `NULL`, exactly as it contributes a title.
- *Empty rows*: `product-meta-write.ts` deletes a product row whose every column is `NULL`; that rule
  widens to the new columns, so a row holding only a directive is kept. The admin `PUT` for categories
  and CMS pages has no such rule today and keeps none: a row whose fields are all `NULL` stays (it
  inherits everything), and `DELETE` removes a row.
- *Audit projection* (`seoMetaOverrideAuditState`): gains `robots` and `canonical` (the §1 cell form of
  `directives-api.md`, or `null`). `seo_meta_overrides` is a platform-global table
  (`@GlobalEntity()`), so `specs/conventions/audit-state.md` §5 places it outside the tenant rule, and
  the values — operator-entered public page settings, nothing secret or personal — are recordable state
  under §1 in any case.

## Derived, never stored

- **Effective directives** at (page, channel, language): the walk above.
- **Canonical state** (`none` / `active` / `inactive` + reason) and the target's address: computed per
  request from the owners' ports (`contracts/page-head-resolution.md` §4).
- **Excluded language versions**: derived from both.

## Caches

| What | Where | Key / tag | Dropped by |
| --- | --- | --- | --- |
| Storefront directives read | Next Data Cache, 300 s | `seo:directives:<type>:<id>` | `SEO_PAGE_DIRECTIVES_CHANGED_EVENT` handler (written page and pages naming it) |
| Sitemap parts | spec 217's tables | 217 marks | the same event, through the sources' `notify` (`sitemap-indexability.md` §3) |

No Redis key of this feature's own; nothing to invalidate across processes beyond what the storefront
revalidation and spec 217's marks already carry.
