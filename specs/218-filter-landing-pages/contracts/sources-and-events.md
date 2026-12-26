# Contract: event, ports, the two contributed sources, and manifest edges

Contract-surface rules: `specs/conventions/contract-surface.md`. Everything here is an addition.
Owner rulings OQ-1 – OQ-10 recorded 2026-12-17 (`spec.md` § *Owner rulings*). The filtered-listing
and search-results robots rules are `seo`'s, not this module's: `seo-listing-robots.md`.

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
`category.deleted.v1`, which look up the landing pages affected and emit with `cause: 'category'`
(nothing when there are none, at most 1 000 ids per event). Affected (research R-9, review S2):
`category.updated.v1` — every landing page of the category **and of its descendants** (one
`catalogCategoryReadPort.listAll()` read, made only when a landing page exists, parent links), since the payload cannot say whether
activation or the parent changed; `category.url_keys.updated.v1` — the category's own pages;
`category.deleted.v1` — its own pages only: `category.delete` refuses a category with live children
(`409 CATEGORY_HAS_CHILDREN`), so no descendant is left to announce. Internal: not offered to webhooks; added to the internal
list in `webhook-offered-events.test.ts`.

The category events are **collected**, not answered one by one (follow-up of PR-2). Each subscriber
adds the category to a batch and emits the module's private signal
`filter_landing_pages.category_changes_collected.v1`; the bus queues that signal behind the remaining
events of the same commit, so the first one announces the whole commit — one tree read, one
landing-page read, one `changed` event (more only past 1 000 ids) — and the rest find nothing. Events
emitted outside a commit are collected per tick, and while a pass runs. The signal is not a contract:
nothing outside this module subscribes to it, and webhooks never offer it.

Subscribers: this module only — in-process index drop, `b2b:filter_landing_pages:changed` publish,
storefront revalidation, and the sitemap relay's `notify` (§3). `url_redirects` names it in the address
source's `changeEvents` and reads its ids through `changedIds` (§4). `seo` subscribes to nothing of
this module's.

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
    dryRun: boolean; fileName: string; language?: TranslationLanguage;
  }): Promise<FilterLandingPageImportReport>;
}
```

## 3. Contribution to spec 217: `seoSitemapSourceRegistry`

Interface: `specs/217-sitemap-index/contracts/sitemap-sources.md` §1 (types `SitemapSource`,
`SitemapSourceChannel`, `SitemapEntity`, `SitemapEntry`, `SitemapChange`, and
`createSitemapChangeRelay()` in `packages/contracts/src/seo-sitemap.ts`; tier *additive-only*, 217
research R-20). Designed against branch `origin/feat/217-sitemap-index` `0da348f93c`; 217 may still
move, so `plan.md` § *Cross-spec findings* lists what this section takes from it.

```ts
// packages/modules/filter_landing_pages/src/backend/services/sitemap-source.ts
const relay = createSitemapChangeRelay();

export const landingSitemapSource: SitemapSource = {
  contributorModuleId: 'filter_landing_pages',
  type: 'landing',
  list: (channel, range, limit) => /* research R-8 */,
  connect: relay.connect,
};
export const notifyLandingSitemap = relay.notify; // called by this module's own subscribers only
```

Pushed from a contribution-only boot hook, **unconditionally** (no presence probe;
`specs/conventions/module-activation.md` boot-hook rule; dropped silently when `seo` is not in the
composition). It must succeed whenever this module is effectively present: 217's build classifies each
type by its contributor's presence, and a present contributor with no registered source fails the
channel's build (217 contract §1, *Unknown is not missing*). Off and absent need nothing from this
module: `seo` stores `contributor_module_id` on every file, copies an installed-but-off contributor's
files forward and withholds them, and drops an absent contributor's. Retiring the type would take one
release of a source answering nothing before the registration is dropped.

| Member | Value |
| --- | --- |
| `contributorModuleId` | `'filter_landing_pages'` — while it is not effectively present the registry withholds the type |
| `type` | `'landing'` |
| `list(channel, { after, before }, limit)` | keyset over page ids of `channel.id` (key = id text, `after < key < before`), active, filters valid; per page the entries of every servable version whose language is in `channel.languages` and whose category `catalogCategoryReadPort.reachableStorefrontPaths(ids, channel.id)` answers there and whose emptiness record (research R-20) says it lists a product; `path` (prefixed), `logicalPath` (unprefixed), `lastModified: contentChangedAt`, no `images`; `xDefaultPath` = the `channel.defaultLanguage` entry's path or `null`; `next` = the last key when more remain. No crawler policy (217 §2a applies it) |
| `connect(notify)` | the relay's `connect` |

Change reporting (this module's `ctx.subscribe`, after commit, presence-gated):

| Event | `notify(...)` |
| --- | --- |
| `filter_landing_pages.changed.v1` | `{ salesChannelIds, entityIds: landingPageIds }` |
| `sales_channels.membership_changed`, `entityType: 'category'` | `{ salesChannelIds: [channelId], entityIds: null }` |
| `category.deleted.v1` | `{ salesChannelIds: null, entityIds: null }` |

The last two are channel-wide because issue #2680's rule is: the first category assigned to a channel,
or the last one removed or deleted, changes every other category there. The channels are collected and
handled once per commit, on the module's own collected signal (§1). The same handler drops the
landing index of those channels and revalidates the storefront's `filter-landing-pages` tag, as the
addresses themselves appear and disappear. Emptiness records stay: no product changed.

Not reported, by design: channel languages / URL / robots and this module's activation (`seo`'s own
channel-wide triggers; the activation set is derived from the registry), attribute-definition changes
(no event; 217's 6-hour reconcile). Switching this module on makes `seo` mark only `landing`.

No edit to `seo`, to `packages/contracts/src/seo-sitemap.ts` or to the storefront's sitemap files.

## 4. Contribution to spec 213: `urlAddressSourceRegistry`

One `UrlAddressSource` (`packages/contracts/src/url-redirects.ts` types), contribution-only boot hook,
`entityType: 'filter_landing_page'`, `tracksMoves: true`; members as research R-9's table.
`classifyPaths` answers `live` **only** for the current address of a version servable at (channel, L)
— the data-model §3 predicate `compileAddresses` applies — and nothing else; an inactive,
needs-attention or category-unreachable page's address is not `live`, so 213 keeps the rules whose
source it is (review S3, spec FR-032).
`resolveKeys` accepts `<channel code>/<page code>` (case-insensitive channel code) and a bare id; a
redirect rule file may therefore target a landing page as `target_type` `filter_landing_page`, `target` `<channel>/<code>` in
213's target grammar. `resolveKeys`, `visibleToAdmin` and `labels` answer only for an administrator
who holds `filter_landing_pages:read`, or the system; for anyone else nothing is resolved, visible or
named (research R-9).

`changeEvents: ['filter_landing_pages.changed.v1', 'sales_channels.membership_changed']`, and the contract's optional `changedIds`
(spec 213 T089a; it replaced the `entityIdsFrom` proposed in issue #2682's amendment):

```ts
changedIds?(event: string, payload: unknown): readonly string[] | { channelId: string } | '*'
// 'filter_landing_pages.changed.v1' ⇒ filterLandingPagesChangedEventSchema.safeParse(payload)
//   success ⇒ data.landingPageIds; failure ⇒ '*' (every landing page)
// 'sales_channels.membership_changed' ⇒ [] when payload.entityType names anything but 'category', else
//   { channelId: payload.channelId }, every landing page on that channel ('*' without one, issue #2966)
//   (a channel's category assignments decide which categories it shows, issue #2680)
// another name ⇒ []
```

## 5. Manifest edges

`filter_landing_pages`:

| Edge | Kind | `whenAbsent` / reason |
| --- | --- | --- |
| `assets_library`, `auth`, `catalog`, `settings` | `dependencies` | `assets_library` (non-deactivatable) answers which files a document may embed (`assetReadPort`) and takes this module's reference descriptor (`assetReferenceRegistry`), so a file in use is not deleted; `auth` owns `requireAdmin`; `catalog` (non-deactivatable) owns categories, attributes and the product filter port; `settings` (non-deactivatable) stores the activation setting |
| `seo` → `seoSitemapSourceRegistry` | `contributes-to` | "Lists filter landing pages in each channel's sitemap." |
| `url_redirects` → `urlAddressSourceRegistry` | `contributes-to` | (a `reason`, no `whenAbsent`: `defineModuleManifest` refuses one on a `contributes-to` edge) gives filter landing pages automatic redirects when their address changes |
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
 * that the channel shows (issue #2680: on a channel with category assignments, the category and every
 * ancestor are assigned; with none, every category), its effective logical path (`/c/<key>`) per
 * language of the channel. Other ids are absent. There is no option to ask regardless of the channel.
 * A thin wrapper over spec 214's `categoryStorefrontPaths`
 * (`packages/modules/catalog/src/backend/services/category-storefront-paths.ts`).
 */
reachableStorefrontPaths(
  categoryIds: readonly string[],
  channelId: string,
): Promise<Map<string, Map<string, string>>>;
```

Until spec 214 lands, the wrapper answers `/c/<slug>` for every language (214's own interim rule).
