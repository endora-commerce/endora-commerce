# Data model: Filter landing pages

Module `filter_landing_pages` (`packages/modules/filter_landing_pages/`). All entities are
`@GlobalEntity()` from `@endora-commerce/platform/tenancy` — platform configuration bound to sales
channels, matched before any session exists (research R-15). Tables are created by this module's own
migrations, scaffolded with `pnpm --filter backend run migration:new` and registered through
`composer:generate` (`specs/conventions/module-migrations.md`); no migration number is assigned here.
No foreign key leaves the module: `sales_channel_id` and `category_id` reference records of the
kernel and of `catalog` by id only, so the module stays detachable (Principle I).

## 1. `filter_landing_pages` — entity `FilterLandingPage`

| Column | Type | Null | Notes |
| --- | --- | --- | --- |
| `id` | uuid | no | PK, `randomUUID()` |
| `sales_channel_id` | uuid | no | fixed after create |
| `category_id` | uuid | no | fixed after create |
| `code` | varchar(64) | no | `^[a-z0-9][a-z0-9_-]{0,63}$`; the file's business key |
| `filters` | jsonb | no | `[{ "attributeKey": string, "values": string[] }]`, canonical order (keys and values sorted by code point, values unique) |
| `filter_signature` | text | no | `landingFilterSignature(filters)` (contracts, research R-3); at most 1 867 characters for a filter set that passes validation, which the unique index holds |
| `is_active` | boolean | no | default `true` |
| `position` | integer | no | default `0`; order within its category in "popular selections" |
| `version` | integer | no | optimistic concurrency (`expectedVersion` on update) |
| `created_at` / `updated_at` | timestamptz | no | |

Indexes and constraints:
- unique `(sales_channel_id, code)`;
- unique `(sales_channel_id, category_id, filter_signature)` — FR-003;
- index `(sales_channel_id, category_id, is_active)` — the per-category storefront read;
- check `jsonb_array_length(filters) between 1 and 4`; the 8-value cap is the service's (a JSON
  aggregate is not a check constraint the team wants to maintain).

## 2. `filter_landing_page_languages` — entity `FilterLandingPageLanguage` (a "version")

| Column | Type | Null | Notes |
| --- | --- | --- | --- |
| `id` | uuid | no | PK |
| `filter_landing_page_id` | uuid | no | FK → `filter_landing_pages.id` `on delete cascade` (same module) |
| `sales_channel_id` | uuid | no | copied from the page (immutable there), for the slug index |
| `category_id` | uuid | no | copied from the page (immutable there), for the slug index |
| `language_code` | varchar(16) | no | stored in the channel's spelling; compared case-insensitively |
| `slug` | varchar(160) | no | normalised (NFC, lower case); grammar `^[a-z0-9]+(-[a-z0-9]+)*$` — spec 214's key grammar, so a Polish heading's slug is transliterated by the editor's suggestion (`wiertarki-bosch`), never stored with diacritics |
| `title` | varchar(160) | no | `<title>` |
| `meta_description` | varchar(400) | yes | |
| `heading` | varchar(255) | no | `<h1>` |
| `intro_content` | jsonb | yes | Page Builder document, ≤ `PAGE_BUILDER_CONTENT_MAX_BYTES` |
| `footer_content` | jsonb | yes | Page Builder document, ≤ `PAGE_BUILDER_CONTENT_MAX_BYTES` |
| `content_changed_at` | timestamptz | no | moved by a change of slug, title, description, heading, either document, or the parent's filters/active flag; the sitemap entry's `lastModified` (spec 217 `SitemapEntry`) |
| `created_at` / `updated_at` | timestamptz | no | |

Indexes and constraints:
- unique `(filter_landing_page_id, lower(language_code))`;
- unique `(sales_channel_id, category_id, lower(language_code), slug)` — FR-004 `[OQ-1]`
  (under OQ-1 alternative (a) this would become `(sales_channel_id, lower(language_code), slug)` plus a
  cross-module check against CMS paths);
- index `(sales_channel_id, lower(language_code), slug)` — the resolve read.

## 3. Derived, never stored

- **Address** of a version: `storefrontPagePath({ path: '/c/' + encode(categoryKeyAt(L)) + '/' +
  encode(slug), languageCode: L, channel })`, `categoryKeyAt` from
  `catalogCategoryReadPort.reachableStorefrontPaths` (research R-16). Stored nowhere, so a category key
  change needs no write here; spec 213 observes the move.
- **Servable** (page, L): `is_active` ∧ filters valid against `catalogAttributeReadPort` ∧ the
  category reachable on the channel ∧ L a language the channel offers ∧ a version at L ∧ the channel
  active.
- **Empty** (page, L): the version's listing shows no product to an anonymous visitor on the channel
  in L. The page decides it from its render; elsewhere it is read from an in-process record per
  (page, L), refreshed when missing or older than 15 minutes (research R-20). Not stored in a table.
- **Listable** (sitemap): servable ∧ not empty ∧ the category a member of the channel (217 ruling
  OQ-6). The
  sitemap source's keyset key is the page id as text (`SitemapEntity.key`).
- **Admin state** of a page: `ok`, `inactive`, `needs_attention` (with reasons:
  `attribute_not_filterable`, `attribute_missing`, `value_missing`), `category_unavailable`
  (`deleted`, `inactive`, `unreachable` — a parent is off or deleted, `not_assigned` — the channel's
  category assignments hide it, issue #2680), `channel_unavailable`, `language_not_offered` (per version).

## 4. State transitions

```
          create (active)                  update(isActive=false)
  (none) ───────────────▶ active ◀────────────────────────────▶ inactive
                            │   update(isActive=true)               │
                            └──────────────┬────────────────────────┘
                                           │ delete
                                           ▼
                                        (deleted — hard delete; the audit row keeps the state)
```

`needs_attention` and `category_unavailable` are derived at read time and do not change `is_active`:
fixing the attribute or the category brings the page back without an operator write.

## 5. Settings (Settings module; values per research R-18)

| Code | Value type | Default |
| --- | --- | --- |
| `filter_landing_pages.enabled` | boolean | `true` (ruling OQ-10) |

The listing robots setting is **not** this module's (rulings OQ-2 (b), B): it is `seo`'s —
`seo.noindex_filtered_listings` (string, `enumOptions: ['never', 'two_or_more_filters']`, default
`two_or_more_filters`), with all-channels and per-channel values — with no table of its own (the
Settings module stores it). There is no search-results setting (ruling C). See research R-5 and
`contracts/seo-listing-robots.md`.

## 6. Redis

| Key / channel | Purpose |
| --- | --- |
| `b2b:filter_landing_pages:changed` (pub/sub) | `{ salesChannelIds: uuid[] \| null, categoryIds?: uuid[] }` — every API process drops its in-process per-channel index, and the emptiness records of the categories named, or of all when absent (research R-7, R-20) |

## 7. Limits

| Limit | Value | Enforced by |
| --- | --- | --- |
| Landing pages per channel | 20 000 | create / import Command (`FILTER_LANDING_PAGE_LIMIT_REACHED`) |
| Filter values per page | 1 – 8, over ≤ 4 attributes | Zod schema + Command |
| Slug length | 160 | Zod + column |
| Rows per import file | 50 000 | `import_export` adapter |

## 8. Audit state (research R-12)

`filter_landing_page.create` / `.update` / `.delete`: `before` / `after` hold the page columns and its
versions, with `introContent` / `footerContent` replaced by `{ bytes, sha256 }`. `.import`: counts
(created, updated, unchanged, refused, warnings), the file name, and the ids touched.
