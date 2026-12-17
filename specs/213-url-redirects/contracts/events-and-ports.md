# Contract: events, ports, the address-source registry and manifest edges

## 1. Events (Zod schemas in `packages/contracts`)

| Event | Schema file | Emitted by | Payload | Consumers |
| --- | --- | --- | --- | --- |
| `storefront_address.moved.v1` | `storefront-address.ts` | `catalog` (category slug change), `cms` (page address change, page and descendants); later landing pages (#2668) — from inside the owner's Command | `{ entityType: string, entityId: uuid, moves: [{ salesChannelId: uuid, languageCode: string, formerPath: string, currentPath: string }] (1..500) }` — logical paths, no prefix | `url_redirects` (automatic rules, R-8) |
| `url_redirects.rules.changed.v1` | `url-redirects.ts` | every rule Command, after commit | `{ salesChannelIds: uuid[] \| null }` (`null` = an all-channels rule changed) | `url_redirects` compile trigger; `seo` (`markAllStale`) |
| `url_redirects.map.compiled.v1` | `url-redirects.ts` | compile worker, only when the revision changed | `{ salesChannelId: uuid, revision: number }` | `seo` (`markAllStale`) |

None of the three is offered to webhooks in this feature (`webhook-offered-events.test.ts` lists
them as internal).

Emitter detail:
- `catalog`: `category.commands.ts`' update Command computes `/c/<old slug>` → `/c/<new slug>` for
  every channel that carries the category (membership accessor) and every language of each channel;
  the category Command port's update uses the same factory, so both paths emit.
- `cms`: the `cms_page.update` Command (`cms-page-service.ts`) and the parent-change path compute the
  page's public paths per channel and language before and after (`page-paths.ts`), for the page and
  every descendant whose path includes it; a change in `translations[lang].slug`, `slug`,
  `parentPageId` or `parentPathInUrl` triggers it. Chunked at 500 moves per event.

## 2. Ports published by `url_redirects` (`ctx.di.providePort`, gated on presence)

All three are declared in `packages/contracts/src/url-redirects.ts` with the `Container name:` marker.

### `urlRedirectMapPort` (capability read port)

```ts
interface UrlRedirectMapPort {
  /** The channel's compiled map as the storefront receives it, or an empty map. Never compiles synchronously more than once per revision. */
  compiledFor(salesChannelId: string): Promise<CompiledRedirectMap>;
}
```
Module off: the gate answers `MODULE_DISABLED`; `seo` resolves it per use only after
`effectiveState.isPresent('url_redirects')` (degrades-without), never in a `catch`.

### `urlRedirectRuleReadPort`

```ts
interface UrlRedirectRuleReadPort {
  exportRows(filter: UrlRedirectExportFilter, cursor: string | null, limit: number): Promise<{ rows: UrlRedirectCsvRow[]; next: string | null }>;
}
```

### `urlRedirectRuleCommandPort` (aggregate write port, composition item 2a)

```ts
interface UrlRedirectRuleCommandPort {
  /** One `url_redirect.import` Command (dryRun: none). Refusals per row are in the report, not thrown. */
  importRules(rows: readonly UrlRedirectCsvRow[], options: AggregateCommandOptions & { dryRun: boolean; flattenChains: boolean; fileName: string }): Promise<UrlRedirectImportReport>;
}
```
Doc block per item 2a: one audited Command per call, ambient actor, no permission checked (the
import/export centre's route gate is `url_redirects:write`), called after the caller's own commit;
module off ⇒ `MODULE_DISABLED` (the centre withdraws the entity first, so the call is not reached).

## 3. Registry owned by `url_redirects`: `urlAddressSourceRegistry`

Interface `UrlAddressSource` in `packages/contracts/src/url-redirects.ts` (research R-19, with
`compileAddresses` answering `public` addresses or `restricted`, and `visibleAddress` evaluated in
the visitor's request context for the resolve endpoint, research R-20). The
registry enumerates only sources whose contributing module is effectively present. Contributions:

| Contributor | Entity types | Built over |
| --- | --- | --- |
| `catalog` | `product`, `category` | `ProductUrlKeyReadService.effectiveKeys`, product availability (anonymous audience ⇒ `public`, other audiences ⇒ `restricted`, window, status, membership; `visibleAddress` through the product page's own reachability check, `UrlKeyResolutionService`'s `assertReachable`), category membership and slug; former keys from `product_url_redirects` |
| `cms` | `cms_page` | `page-paths.ts` public paths, published + member of channel; slug lookup |
| `blog` | `blog_post`, `blog_category` | blog key service, presence of the channel's blog routing; former keys from `blog_url_redirects` |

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
- The deployment's reserved storefront segments are read from the setting
  `cms.reserved_slug_segments` through that same `settingsReadPort` (the `seo` →
  `sales_channels.storefront_url` precedent). With `cms` off or uninstalled the value reads as its
  last stored value or empty, and only the fixed `PROTECTED_PATHS` apply — the operator then
  carries the risk of a rule over `/cart`, which the form still warns about through the storefront's
  published list in the module documentation.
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

`catalog` and `cms` emit `storefront_address.moved.v1` without any edge (an event is not a
dependency).
