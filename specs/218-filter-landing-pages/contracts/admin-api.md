# Contract: admin API, permissions, palette, navigation and the content-editor zone

Schemas in `packages/contracts/src/filter-landing-pages.ts`. Every route is registered through
`defineModuleRoutes('filter_landing_pages', …)`, gated by `requireAdmin(...)` as its `preHandler`
(`specs/conventions/module-admin-surfaces.md`), and every write runs one Command through
`CommandBus.run`.

## 1. Shapes

```ts
export const landingFilterSchema = z.object({
  attributeKey: z.string().min(1).max(128),
  values: z.array(z.string().min(1).max(255)).min(1).max(8),
});
export const landingFiltersSchema = z.array(landingFilterSchema).min(1).max(4)
  .refine((fs) => fs.reduce((n, f) => n + f.values.length, 0) <= 8, { message: 'At most 8 values.' });

export const filterLandingPageLanguageInputSchema = z.object({
  languageCode: z.string().min(2).max(16),
  slug: z.string().min(1).max(160),          // normalised and checked against the grammar server-side
  title: z.string().min(1).max(160),
  metaDescription: z.string().max(400).nullable(),
  heading: z.string().min(1).max(255),
  introContent: z.unknown().nullable(),       // Page Builder document, size-checked like category content
  footerContent: z.unknown().nullable(),
});

export const createFilterLandingPageRequestSchema = z.object({
  salesChannelId: uuidSchema,
  categoryId: uuidSchema,
  code: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  filters: landingFiltersSchema,
  isActive: z.boolean().default(true),
  position: z.number().int().min(0).max(100_000).default(0),
  languages: z.array(filterLandingPageLanguageInputSchema).min(1),
  /** Ruling-OQ-4a-style confirmation: the redirect-rule ids the operator saw and accepted. */
  acceptedRedirectWarnings: z.array(uuidSchema).default([]),
});

export const updateFilterLandingPageRequestSchema = createFilterLandingPageRequestSchema
  .omit({ salesChannelId: true, categoryId: true })
  .extend({ expectedVersion: z.number().int().min(1) });
// `languages` is the complete set: a language absent from it is deleted with this save.

export const adminFilterLandingPageSchema = z.object({
  id: uuidSchema, salesChannelId: uuidSchema, categoryId: uuidSchema, code: z.string(),
  filters: z.array(landingFilterSchema), signature: z.string(), isActive: z.boolean(),
  position: z.number().int(), version: z.number().int(),
  state: z.enum(['ok', 'inactive', 'needs_attention', 'category_unavailable', 'channel_unavailable']),
  stateReasons: z.array(z.string()),
  languages: z.array(filterLandingPageLanguageInputSchema.extend({
    path: z.string().nullable(),              // null when not servable at that language
    servable: z.boolean(),
    contentChangedAt: z.string().datetime(),
  })),
  createdAt: z.string().datetime(), updatedAt: z.string().datetime(),
});
```

## 2. Routes

| Method & path | Gate | Body / query | Answer |
| --- | --- | --- | --- |
| `GET /api/v1/admin/filter-landing-pages` | `filter_landing_pages:read` | `salesChannelId?`, `categoryId?`, `state?`, `isActive?`, `languageMissing?`, `q?` (code, heading, slug), `cursor?`, `limit ≤ 100` | `{ data: AdminFilterLandingPageListItem[], pagination }` (list item = page without documents) |
| `GET /api/v1/admin/filter-landing-pages/:id` | `filter_landing_pages:read` | — | `{ data: AdminFilterLandingPage }` |
| `POST /api/v1/admin/filter-landing-pages` | `filter_landing_pages:write` | create schema | `201 { data }`; `409 FILTER_LANDING_PAGE_DUPLICATE_FILTERS` / `…_SLUG_TAKEN` / `…_CODE_TAKEN` (details name the holder); `422 …_SLUG_INVALID` / `…_FILTER_INVALID` / `…_LANGUAGE_NOT_OFFERED` / `…_CATEGORY_UNKNOWN`; `409 …_LIMIT_REACHED`; `428 FILTER_LANDING_PAGE_REDIRECT_CONFIRMATION_REQUIRED` with the rules when a warning was not accepted |
| `PUT /api/v1/admin/filter-landing-pages/:id` | `filter_landing_pages:write` | update schema | `{ data }`; as above, plus `409 …_VERSION_CONFLICT` |
| `DELETE /api/v1/admin/filter-landing-pages/:id` | `filter_landing_pages:write` | — | `204` |
| `POST /api/v1/admin/filter-landing-pages/validate` | `filter_landing_pages:read` | create-or-update shape + `id?` | `{ data: { paths: {languageCode, path}[], refusals: {code, field, details}[], warnings: ({code: 'LANDING_ADDRESS_SHADOWS_REDIRECT', languageCode, ruleId, applies} \| {code: 'LANDING_NO_MATCHING_PRODUCTS' \| 'LANDING_DUPLICATES_CATEGORY', languageCode})[], matchingProducts: {languageCode, count: number, categoryCount: number, approximate: true}[] \| null } }` — no write; counts per language through `countSellable` with `scope: { channelId, languageTag }` (research R-11), labelled approximate; `matchingProducts` null when the category is unavailable |
| `GET /api/v1/admin/filter-landing-pages/filterable-attributes` | `filter_landing_pages:read` | `language?` | `{ data: { attributeKey, label, valueType, options: { value, label }[] }[] }` — through `catalogAttributeReadPort`, value-based types only |
| `GET /api/v1/admin/filter-landing-pages/sales-channels` | `filter_landing_pages:read` | — | `{ data: { id, code, name, languages, defaultLanguage, storefrontOrigin }[] }` — every channel, inactive ones included, through `salesChannelResolutionPort`; `storefrontOrigin` from `sales_channels.storefront_url`, else `STOREFRONT_BASE_URL`, `null` when neither is configured |
| `GET /api/v1/admin/filter-landing-pages/categories` | `filter_landing_pages:read` | — | `{ data: { id, parentCategoryId, name, slug }[] }` — the whole tree, flat, inactive ones included and deleted ones not, through `catalogCategoryReadPort` |

A create or update body holds at most 2 × `PAGE_BUILDER_CONTENT_MAX_BYTES` + 64 KiB, aligned with the
other content routes. `validate` keeps the server's default limit: the editor leaves the Page Builder
documents out of that call.

The two Page Builder documents hold what every other Page Builder content holds, on create, on update
and in `validate` when it is sent one:

- a block's `customCss` the render would drop, or that leaves its block, is refused with
  `422 PAGE_BUILDER_BLOCK_CSS_INVALID` (spec 195 FR-005);
- a library file the save newly embeds and the caller may not see — hidden or missing — is refused with
  `404 ASSET_NOT_FOUND`; a file the page already stores is kept (spec 166 FR-006, issue #544);
- the files a stored document embeds are references (`assetReferenceRegistry`, kind
  `filter_landing_page_content`), so `assets_library` refuses to delete them. The descriptor answers
  while the module is off: its pages still exist.

The channel, category and attribute pickers use this module's own reads, so an operator with its two
permissions alone can work with landing pages; choosing where a page sits is part of configuring it.

## 3. Commands

| Action | Run by | Emits after commit |
| --- | --- | --- |
| `filter_landing_page.create` | POST | `filter_landing_pages.changed.v1` (`cause: 'write'`) |
| `filter_landing_page.update` | PUT | same |
| `filter_landing_page.delete` | DELETE | same |
| `filter_landing_page.import` | `filterLandingPageCommandPort.importRows` (not dry run) | same, ids touched |

Audit state: `data-model.md` §8.

## 4. Manifest (`packages/modules/filter_landing_pages/src/manifest.ts`)

- `id: 'filter_landing_pages'`, `dependencies: ['assets_library', 'auth', 'catalog', 'settings']`
  (`assets_library`: §2, the documents).
- `description` (shown beside the switch on the platform modules screen; `module.description` in
  `i18n/{en,pl}.json` carries the same sentence) — ruling OQ-9, FR-052. English, e.g.: "Filter landing
  pages: chosen filter combinations of a category, each with its own address, content and sitemap
  entry. Switching it off makes every landing page address answer "not found"; to retire landing pages,
  import redirect rules for their addresses into URL redirects first." Polish: the same sentence,
  naming *strony docelowe* and *nie znaleziono*.
- `permissions`: `filter_landing_pages:read` (label "View filter landing pages"),
  `filter_landing_pages:write` ("Manage filter landing pages"), neither with a `requires`: the screens
  read only through this module's routes;
  labels `adminRoles.permission.<code>` in `i18n/{en,pl}.json`.
- `actions`:
  - `open-filter-landing-pages` → `/filter-landing-pages`, `filter_landing_pages:read`, icon `Search`
    (already in `KnownIconNameSchema`), keywords `['landing pages', 'filter', 'facet', 'seo']`,
    `keywordsKey` with Polish words (`strony docelowe, filtry, fasety`);
  - `new-filter-landing-page` → `/filter-landing-pages/new`, `filter_landing_pages:write`.
- `settings`: the activation setting only (research R-18). The filtered-listing robots setting is
  `seo`'s (ruling OQ-2 (b); `seo-listing-robots.md`).
- `activation: { settingCode: 'filter_landing_pages.enabled', default: true }` `[OQ-10]`.
- `errorCodes`: `contracts/storefront-api.md` §6 + `FILTER_LANDING_PAGE_REDIRECT_CONFIRMATION_REQUIRED`.
- `i18n: { bundlesDir: 'i18n' }`, `docs: { dir: 'docs' }`.
- `nonBindingDependencies`: `contracts/sources-and-events.md` §5.

## 5. Admin layer (`src/admin/index.ts`)

- Routes: `/filter-landing-pages` (`index: true`), `/filter-landing-pages/new`,
  `/filter-landing-pages/:id`; `/new` is covered by the second palette action.
- Nav entry in the catalogue group, `requiredPermission: 'filter_landing_pages:read'`.
- Breadcrumbs: list › page code (`specs/conventions/module-admin-surfaces.md` § Breadcrumbs).

## 6. New admin zone `filter_landing_page.content.editor`

`AdminZoneNameSchema` gains the name; `AdminZonePropsMap` gains:

```ts
export interface FilterLandingPageContentEditorZoneProps {
  readonly landingPageId: string | null;   // null while creating
  readonly slot: 'intro' | 'footer';
  readonly language: string;
  readonly data: unknown;
  readonly onChange: (data: unknown) => void;  // the host saves; the contributor never does
}
```

`cms` contributes the canvas: `zoneComponent('filter_landing_page.content.editor', () =>
import('./zones/FilterLandingPageContentEditor.js'), { weight: 100, requiredPermission:
READ_PERMISSION })` in `packages/modules/cms/src/admin/index.ts` — the same canvas as
`CategoryContentEditor`. `check:admin-zones` holds the two-way rule (rendered by this module, filled by
`cms`).
