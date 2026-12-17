# Contract: event, ports, the two contributed sources, and manifest edges

Contract-surface rules: `specs/conventions/contract-surface.md`. Everything here is an addition.

## 1. Event `filter_landing_pages.changed.v1` (owner: `filter_landing_pages`)

```ts
// packages/contracts/src/filter-landing-pages.ts
export const filterLandingPagesChangedEventSchema = z.object({
  eventId: uuidSchema,
  occurredAt: z.string().datetime(),
  landingPageIds: z.array(uuidSchema),
  salesChannelIds: z.array(uuidSchema),
  categoryIds: z.array(uuidSchema),
  cause: z.enum(['write', 'category']),
});
```

Emitted after commit by every landing Command, and by the module's own subscribers (all
`ctx.subscribe` in `backend.ts`) to `category.updated.v1`, `category.url_keys.updated.v1` and
`category.deleted.v1`, which look up the landing pages of the named category and emit with
`cause: 'category'` (nothing when it has none). Internal: not offered to webhooks; added to the internal
list in `webhook-offered-events.test.ts`.

Subscribers: this module (in-process index drop + `b2b:filter_landing_pages:changed` publish +
storefront revalidation); `seo` through the `landing` sitemap source (§3); `url_redirects` through the
address source (§4).

## 2. Ports published by `filter_landing_pages` (`ctx.di.providePort`, gated on presence)

```ts
/** Container name: `filterLandingPageReadPort`. Owner: `filter_landing_pages`.
 *  Owner off: resolving throws `ModuleDisabledError` (503 `MODULE_DISABLED`). */
export interface FilterLandingPageReadPort {
  /** Rows of the file (`csv-format.md`), one per page × language, keyset by (channel code, code, language). */
  exportRows(filter: FilterLandingPageExportFilter, cursor: string | null, limit: number):
    Promise<{ rows: FilterLandingPageCsvRow[]; next: string | null }>;
}

/** Container name: `filterLandingPageCommandPort`. Owner: `filter_landing_pages`.
 *  One `filter_landing_page.import` Command per call (none on a dry run); ambient actor; no
 *  permission checked — the centre's route gate is `filter_landing_pages:write`; called after the
 *  caller's own commit. Refusals per row are in the report, never thrown. Owner off ⇒
 *  `MODULE_DISABLED` (the centre withdraws the entity first). */
export interface FilterLandingPageCommandPort {
  importRows(rows: readonly FilterLandingPageCsvRow[], options: AggregateCommandOptions & {
    dryRun: boolean; fileName: string;
  }): Promise<FilterLandingPageImportReport>;
}
```

## 3. Contribution to spec 217: `seoSitemapSourceRegistry`

One `SitemapSource` (`packages/contracts/src/seo-sitemap.ts` types), pushed from a contribution-only
boot hook (no presence probe; `specs/conventions/module-activation.md` boot-hook rule):

| Member | Value |
| --- | --- |
| `contributorModuleId` | `'filter_landing_pages'` |
| `type` | `'landing'` (reserved by 217) |
| `changeEvents` | `['filter_landing_pages.changed.v1', 'sales_channels.membership_changed']` |
| `list(channel, range, limit)` | keyset over page ids of the channel, active, filters valid; entries per servable language whose category `catalogCategoryReadPort.reachableStorefrontPaths(ids, channel.id, { memberOnly: true })` answers; `path`, `logicalPath`, `lastModified: contentChangedAt`, `xDefaultPath` |
| `dirtyFrom` | our event ⇒ `{ salesChannelIds, entityIds: landingPageIds }`; `sales_channels.membership_changed` with `entityType` of a category ⇒ `{ salesChannelIds: [that channel], entityIds: null }`; anything else ⇒ `null` |

Required additive edit in a file spec 217 creates (217 plan: "218 … appends its events to
`SITEMAP_SOURCE_CHANGE_EVENTS`"):

```ts
export const SITEMAP_SOURCE_CHANGE_EVENTS = [
  // …217's list unchanged…
  'filter_landing_pages.changed.v1',      // spec 218
] as const;
```

It lands in the same pull request as the source (the registry refuses a source naming an event outside
the constant). It changes no `seo` file **provided** `seo` subscribes by iterating the constant — the
request recorded in research R-17.

## 4. Contribution to spec 213: `urlAddressSourceRegistry`

One `UrlAddressSource` (`packages/contracts/src/url-redirects.ts` types), contribution-only boot hook,
`entityType: 'filter_landing_page'`, `tracksMoves: true`; members as research R-9's table.
`resolveKeys` accepts `<channel code>/<page code>` (case-insensitive channel code) and a bare id; a
redirect rule file may therefore target a landing page as `target_type` `filter_landing_page`, `target` `<channel>/<code>` in
213's target grammar.

Open point for 213 (research R-17): how the fast path reads entity ids from a `changeEvents` payload.
This design's payload carries `landingPageIds`; the suggested 213 addition is
`entityIdsFrom?(eventName: string, payload: unknown): string[] | null` on `UrlAddressSource`.

## 5. Manifest edges

`filter_landing_pages`:

| Edge | Kind | `whenAbsent` / reason |
| --- | --- | --- |
| `auth`, `catalog`, `settings` | `dependencies` | `auth` owns `requireAdmin`; `catalog` (non-deactivatable) owns categories, attributes and the product filter port; `settings` (non-deactivatable) stores the two settings |
| `seo` → `seoSitemapSourceRegistry` | `contributes-to` | "Lists filter landing pages in each channel's sitemap." |
| `url_redirects` → `urlAddressSourceRegistry` | `contributes-to` | "Gives filter landing pages automatic redirects when their address changes." |
| `url_redirects` → `urlRedirectRuleReadPort` | `degrades-without` | "No warning is given when a landing page address is a URL redirect rule source." |

Ports resolved from `catalog` (no edge cost — non-deactivatable): `catalogCategoryReadPort`
(`findByIds`, `listProductIdsInSubtree`, new `reachableStorefrontPaths`), `catalogAttributeReadPort`,
`catalogProductFilterPort`. Kernel: `SalesChannelResolutionPort`, `SalesChannelMembershipPort`,
`settingsReadPort` (host contributions, no edge).

Added to other modules:

| Module | Edge | Kind | `whenAbsent` |
| --- | --- | --- | --- |
| `import_export` | `filterLandingPageReadPort`, `filterLandingPageCommandPort` | `degrades-without` | "The import/export centre stops offering the filter landing pages entity; every other entity is unaffected." |
| `cms` | zone contribution `filter_landing_page.content.editor` | admin zone (no manifest edge) | — |

## 6. `catalogCategoryReadPort` — one additive method (owner `catalog`)

```ts
/**
 * Feature 218 — for each **reachable** category among the ids (live, active, every ancestor active),
 * its effective logical path (`/c/<key>`) per language of the channel; with `memberOnly`, only
 * categories that are members of the channel (spec 217 ruling OQ-6). Unreachable ids are absent.
 * A thin wrapper over spec 214's `categoryStorefrontPaths`
 * (`packages/modules/catalog/src/backend/services/category-storefront-paths.ts`).
 */
reachableStorefrontPaths(
  categoryIds: readonly string[],
  channelId: string,
  options?: { memberOnly?: boolean },
): Promise<Map<string, Map<string, string>>>;
```

Until spec 214 lands, the wrapper answers `/c/<slug>` for every language (214's own interim rule).
