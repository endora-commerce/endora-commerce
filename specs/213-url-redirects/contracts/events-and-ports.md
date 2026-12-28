# Contract: events, ports, the address-source registry and manifest edges

## 1. Events (Zod schemas in `packages/contracts/src/url-redirects.ts`)

| Event | Emitted by | Payload | Consumers |
| --- | --- | --- | --- |
| `url_redirects.rules.changed.v1` | every rule Command, after commit | `{ salesChannelIds: uuid[] \| null }` (`null` = an all-channels rule changed) | `url_redirects` compile trigger; `seo` (`markAllStale`) |
| `url_redirects.map.compiled.v1` | compile worker, when either tier changed | `{ salesChannelId: uuid }` — **no revision**: the public revision is not bumped by a lazy-only change (storefront-map.md §2), and the event must not say which tier moved | `seo` (`markAllStale`) |

Neither is offered to webhooks in this feature (`webhook-offered-events.test.ts` lists them as
internal).

**No address-move event.** The first draft had owners emit `storefront_address.moved.v1` from inside
their Commands. The in-process `EventBus` is not durable (`packages/platform/src/events/bus.ts`), so
a crash between commit and dispatch would lose a move for good. Address moves are now **observed** by
`url_redirects` itself (research R-8):

- a periodic reconcile compares each tracked entity's current addresses, read through the
  address-source registry, with the last addresses it recorded;
- the owners' existing change events — the `changeEvents` each source names — only make that
  reconcile happen sooner for the entities they name.

The owners emit nothing new, and a new entity type gets automatic redirects by registering a source
(FR-026).

## 2. Ports published by `url_redirects` (`ctx.di.providePort`, gated on presence)

All three are declared in `packages/contracts/src/url-redirects.ts` with the `Container name:` marker.

### `urlRedirectMapPort` (capability read port)

```ts
interface UrlRedirectMapPort {
  /** The channel's public map, as the storefront receives it, or an empty map. */
  compiledFor(salesChannelId: string): Promise<CompiledRedirectMap>;
  /**
   * For the backend sitemap only (research R-11): whether a (language, logical path, raw path)
   * would be redirected by a **public** rule in force on the channel. Lazy rules are not
   * considered (ruling R2, 2026-12-17): a sitemap lists live public pages only, and a lazy rule never
   * fires on a live page, so omitting one would reveal where a hidden rule sits and de-index a page
   * that works. Answers booleans; never a rule, a target or a tier.
   */
  redirectSources(salesChannelId: string, items: readonly SitemapCandidate[]): Promise<boolean[]>;
}
```
Module off: the gate answers `MODULE_DISABLED`; `seo` resolves it per use only after
`effectiveState.isPresent('url_redirects')` (degrades-without), never in a `catch`.

### `urlRedirectRuleReadPort`

```ts
interface UrlRedirectRuleReadPort {
  /** Rows the **caller** may see (research R-16): a rule whose entity target is hidden from the caller is omitted and counted. */
  exportRows(filter: UrlRedirectExportFilter, cursor: string | null, limit: number): Promise<{ rows: UrlRedirectCsvRow[]; omittedNotVisible: number; next: string | null }>;
  /** Issue #2682 (T161): per item, in order, the rules already at that address. Rule ids and `applies` only. */
  rulesAtSources(
    salesChannelId: string,
    items: readonly { languageCode: string | null; logicalPath: string }[],
    exceptTarget?: { entityType: string; entityId: string },
  ): Promise<{ ruleId: string; applies: 'always' | 'if_not_found' }[][]>;
}
```

`rulesAtSources` (amendment, issue #2682) is the `LAZY_RULE_OVER_LIVE_PAGE` matching read the other
way round, for spec 214's redirect-shadow warning on category URL keys (214
`contracts/ports-and-events.md` §8, ruling OQ-4a). A rule answers an item when it is enabled, matches
**exactly**, is not bound to a query (`queryHandling` `match` fires only with its query), is on the
channel or on all channels, and is in the item's language or language-neutral; an item with no
language is answered by language-neutral rules only. Each rule is compared with the path the
storefront matches it against (`contracts/storefront-map.md` §3.2): a language rule with the item's
logical path (`/c/akku`), a language-neutral rule with the item's page path in the browser —
`storefrontPagePath` of the logical path in the item's language, so `/en/c/akku` where English sits
under `/en` and `/c/akku` for an unprefixed default language — or with the logical path as given
when the item has no language. An item in a language the channel does not serve has no page path
there and is answered by language rules only. Paths compare as the channel's compiled map
compares them — normalised, case-folded unless `url_redirects.case_sensitive` is on for the channel.
Another channel's rule is never answered: rules are platform-global (research R-14), so the channel
is the boundary. Rules targeting `exceptTarget` are left out. Each list is ordered by rule id; an address no rule sits
at, or one that does not normalise, answers `[]`. It is not narrowed to what the caller may see: it
answers no source, target or tier. Consumers declare the port `degrades-without` and resolve it per
use after `effectiveState.isPresent('url_redirects')`; with the module off it answers
`MODULE_DISABLED`.

### `urlRedirectRuleCommandPort` (aggregate write port, composition item 2a)

```ts
interface UrlRedirectRuleCommandPort {
  /** One `url_redirect.import` Command (dryRun: none). Refusals per row are in the report, not thrown. Business keys resolve within the caller's visibility. */
  importRules(rows: readonly UrlRedirectCsvRow[], options: AggregateCommandOptions & { dryRun: boolean; flattenChains: boolean; fileName: string }): Promise<UrlRedirectImportReport>;
}
```
Doc block per item 2a: one audited Command per call, ambient actor, no permission checked (the
import/export centre's route gate is `url_redirects:write`), called after the caller's own commit;
module off ⇒ `MODULE_DISABLED` (the centre withdraws the entity first, so the call is not reached).

## 3. Registry owned by `url_redirects`: `urlAddressSourceRegistry`

Interface `UrlAddressSource` in `packages/contracts/src/url-redirects.ts` (research R-19). The
reconcile's fast path (research R-8) adds the ids a source's optional `changedIds(event, payload)` answers for a
`changeEvents` event — `'*'`, the whole type, when the source has no `changedIds` (T089a) — to the Redis
set `url_redirects:reconcile-pending:<entityType>` (`SADD`). An answer `{ channelId }`, every entity of the
type on that channel, goes to `url_redirects:reconcile-pending-channels:<entityType>` instead, and the drain
reads that channel alone, unless the whole type is asked for too (issue #2966). The job — one per entity type,
de-duplicated, 2 s delay — drains the set (`SPOP` in batches) and reconciles those ids on every
active channel, so an event arriving while a job is queued or running adds ids instead of being
dropped, and ids left after a crash are drained by the next job or the 15-minute pass (re-review S4). The events of one commit
are collected and ask once, for the reconcile and for the compile, on the module's private signal
`url_redirects.changes_collected.v1`, which nothing outside the module subscribes to (issue #3196). The
registry enumerates only sources whose contributing module is effectively present, and records the
contributing module id on each entry; an absent source's entity type is **unknown**, never
**missing** (research R-8: nothing is purged or re-baselined while its owner is off). A contributing
module's switch, either way, drops every channel's serving maps in each process that sees it, and
the next read compiles (issue #3068): a rule with a target of that module is out of force while it is
off and in force again when it is back.

A `changeEvents` event asks for a compile of every channel unless every present source naming it answers
`false` to the optional `mayChangeCompiled(event, payload)` (T144). A source answers `false` only for a
change it knows to be harmless and `true` for one it does not know. The `product` source reads
`changedFields` of `product.updated.v1` against a list of harmless fields, held by a test that fails for a
field nobody has classified. A publication window that opens or closes needs no trigger of its own (T145):
catalog's five-minute sweep announces it as `product.updated.v1` `['publicationWindow']`, which compiles.

The optional `labels(ids, viewer, languageCode)` (T159) answers entity **names** — never addresses —
for the ids the administrator may see under the owner's own admin read rule, the rule
`visibleToAdmin` and `resolveKeys` apply too. `url_redirects` asks it once per entity type present on
a rule list page (chunks of at most 100 ids) and once for `GET /rules/:id`, for `targetLabel`
(`admin-api.md` §1); a type whose owner is off is not listed and is not asked. Each owner reads the
administrator's permissions through `admin_roles`' `permissionService` (`listPermissions`); the
system caller (`adminUserId: null`) sees everything.

Contributions:

| Contributor | Entity types | `tracksMoves` | Built over |
| --- | --- | --- | --- |
| `catalog` | `product` | no — former keys are its own (R-3) | `ProductUrlKeyReadService.effectiveKeys`, product availability (anonymous audience ⇒ `public`, other audiences ⇒ `restricted`, window, status, membership; `visibleAddress` through the product page's own reachability check, `UrlKeyResolutionService`'s `assertReachable`); former keys from `product_url_redirects`; `resolveKeys` by SKU, `visibleToAdmin` and `labels` (the product's Global name) for an administrator with `catalog:read`, within the admin caller's product visibility (T159) |
| `catalog` | `category` | yes | thin adapter over spec 214's catalog-internal functions in `packages/modules/catalog/src/backend/services/category-storefront-paths.ts` (`specs/214-category-url-keys/contracts/ports-and-events.md` §4): `categoryStorefrontPaths(em, categoryIds, channel)`, `listCategoryStorefrontPaths(em, channel, cursor, limit)`, `classifyCategoryPaths(em, channel, items)`. **Every sales channel where `categoryStorefrontPaths` answers the category** — not filtered by `sales_channel_categories` membership, because the storefront serves categories on every channel. `changeEvents`: `category.updated.v1`, `category.url_keys.updated.v1` (both required: a Channel or Channel × language key change emits only the second), `category.created.v1`, `category.deleted.v1`. `compileAddresses` always `visibility: 'public'` (categories have no audience); an unreachable category is absent (⇒ `missing` target ⇒ lazy set). `classifyPaths` answers `live` for **every current key** at (channel, language) — effective, Channel or Global — and never `former`. `resolveKeys`: slug path, or a bare Global key. `formerAddresses`: empty. |
| `cms` | `cms_page` | yes; `addressesOf(ids, { includeDependents: true })` adds every descendant whose path includes a named page | `page-paths.ts` public paths, published + member of channel; slug lookup; `resolveKeys`, `visibleToAdmin` and `labels` (`cmsLocalizedPage` name) for an administrator with `cms.read` (T159) |
| `blog` | `blog_post`, `blog_category` | no — former keys are its own | blog key service, presence of the channel's blog routing; former keys from `blog_url_redirects`; `resolveKeys`, `visibleToAdmin` and `labels` (the name in the language, else a name it has, else the slug) for an administrator with `blog.read` (T159) |

Each is pushed from a **contribution-only** boot hook (no presence probe;
`specs/conventions/module-activation.md` boot-hook rule) and declared in the contributor's manifest
as `nonBindingDependencies: [{ moduleId: 'url_redirects', name: 'urlAddressSourceRegistry', kind:
'contributes-to', reason: … }]`.

## 4. Manifest edges of `url_redirects`

- `dependencies`: `['auth', 'settings']` — `auth` owns the `requireAdmin` port; `settings` owns
  `settingWriteValidatorRegistry`, into which the host-list validators (research R-17) are pushed at
  boot, and cannot be switched off, so the edge binds nothing an operator could flip (the
  `analytics` manifest precedent). `settingsReadPort` is the host's contribution
  (`packages/platform/src/composition/compose-app.ts`), not a module port, so it adds no edge.
  **No** dependency on `catalog`, `cms` or `blog`: that is why automatic redirects are observed
  through the registry rather than through command hooks, which would require one (research R-8).
- The deployment's reserved storefront segments are read from the setting
  `cms.reserved_slug_segments` through that same `settingsReadPort` (the `seo` →
  `sales_channels.storefront_url` precedent). With `cms` off or uninstalled the value reads as its
  last stored value or empty, and only the fixed `PROTECTED_PATHS` and
  `PROTECTED_STOREFRONT_SEGMENTS` (the cart, the checkout, the sign-in, the account, …) apply. The
  setting is empty on a fresh installation, so those areas cannot depend on it (issue #3094).
- `nonBindingDependencies`:
  - `{ moduleId: 'admin_search', name: 'adminSearchProviderRegistry', kind: 'contributes-to' }` — a
    "URL redirects" provider (rules by source) for the global search. Optional, P3.
- `activation: { settingCode: 'url_redirects.enabled', default: true }` (OQ-3).

## 5. Edges added to other modules

| Module | Edge | Kind | `whenAbsent` |
| --- | --- | --- | --- |
| `seo` | `urlRedirectMapPort` | `degrades-without` | "Sitemaps list every address as before; nothing redirects while URL redirects is off." |
| `import_export` | `urlRedirectRuleReadPort`, `urlRedirectRuleCommandPort` | `degrades-without` | "The import/export centre stops offering the URL redirects entity; every other entity is unaffected." |
| `catalog`, `cms`, `blog` | `urlAddressSourceRegistry` | `contributes-to` | (none — a push) |
| `cms` | `permissionService` (`admin_roles`, T159) | `dependencies` | (none — `admin_roles` cannot be switched off; `catalog` and `blog` already declare it) |
