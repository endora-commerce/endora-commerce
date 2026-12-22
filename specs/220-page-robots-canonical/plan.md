# Implementation Plan: Per-page robots and canonical overrides for products, categories and CMS pages

**Branch**: `feat/220-page-robots-canonical` | **Date**: 2026-12-22 | **Spec**: `specs/220-page-robots-canonical/spec.md`
**Input**: issue #2689; `spec.md` (open questions OQ-1 – OQ-4, OQ-7, OQ-8, written against their
recommendations; OQ-5, OQ-6, OQ-9 closed as constraints C-1 – C-3). Revised 2026-12-22 after the
product-owner review.

## Summary

Two values join the SEO overrides an operator already edits — a robots directive and a canonical
override — on the same `seo_meta_overrides` row, at the same scopes, through the same Commands, the
same audit projection and the same editors (the SEO screen for categories and CMS pages, the product
editor's SEO tab for products). `seo` computes, per page, channel and language, the effective
directive, whether the canonical override is active (one hop, verified against the target's owner),
and which language versions are excluded. One pure function in `@endora-commerce/contracts`,
`resolvePageHead`, combines that with the route's own state (search, landing emptiness, spec 218's
listing threshold, spec 221's page number) into the page's robots, canonical and alternates, by one
decision table; the sitemap's per-page indexability step of spec 217 drops the same excluded versions.
With no override stored, nothing changes anywhere.

## Technical Context

**Language/Version**: TypeScript 5.x strict, Node ≥ 22.22.2 (backend), React 19 (admin), Next.js 15 (storefront).
**Primary Dependencies**: existing only — Fastify, MikroORM, Zod; no new runtime dependency.
**Storage**: PostgreSQL, five nullable columns on `seo_meta_overrides` (`data-model.md`).
**Testing**: Vitest — contracts vectors, `seo` co-located unit tests, `backend/test/contract` and
`backend/test/integration` for the routes, storefront head tests.
**Target Platform**: the platform's backend, admin and reference storefront.
**Project Type**: web (monorepo modules + storefront).
**Performance Goals**: SC-005 — ≤ 15 ms p95 added to a head render with an active override (cached);
the sitemap step costs one indexed query per part when no entity of the part has a directive.
**Constraints**: additive contracts only (D-302: no closed set widened); byte-identical heads and
sitemaps with no override (SC-002); `seo` off ⇒ nothing applied, nothing deleted.
**Scale/Scope**: thousands of overridden pages per channel (the migration case); target checks batched
per request (one page) and per sitemap part.

## Constitution Check

| Principle | Verdict | How |
| --- | --- | --- |
| I Modular (NN) | Pass | All storage and logic in `seo`; targets resolved through owners' published ports (`catalogProductUrlKeyReadPort`, `catalogProductAvailabilityPort`, `catalogCategoryReadPort.reachableStorefrontPaths`, `cmsPageReadPort`, `urlRedirectMapPort`, `settingsReadPort` for `homepage_cms_page_slug`); the 213 guard reused from `@endora-commerce/contracts`, not from `url_redirects`. `catalog` changes only to accept two more scoped SEO paths it already forwards to `seo` |
| II API-first | Pass | Schemas first: `seo-page-directives.ts`, `seo-page-head.ts` (+ vectors), additive members (`contracts/`); closed sets decided against the instrument (`check:release-intent --since`), none widened |
| III TDD (NN) | Pass | Every FR traced to a test in `tasks.md`; vectors and failing tests precede code |
| IV YAGNI | Pass | No new dependency, table, setting, permission, screen, worker or Redis key; landing pages, other directives and cross-channel canonicals excluded |
| V / VI / VIII | Pass | TypeScript; names follow the module's (`seo_meta_override.*`, `seo.page_directives.changed`); English artefacts |
| VII SEO | Pass | Server-rendered heads; one table guarantees no `noindex` beside a canonical; sitemap and heads agree (SC-001, SC-003) |
| IX UI reuse | Pass | Existing editors; pickers already in `@endora-commerce/admin-kit` (`ProductPicker`, `CategorySelect`, `CmsPagePicker`); `ScopedField` for the product tab |
| X Queues | Pass | No long-running work; sitemap freshness rides spec 217's marks |
| XI Tenancy (NN) | Pass | `seo_meta_overrides` stays `@GlobalEntity()` (public-page data, unchanged classification); no organization-less path introduced |
| XII Channel scoping (NN) | Pass | Every target and every storefront answer resolved on the request's resolved channel; a page the channel does not serve answers `404` |
| XIII Command Bus (NN) | Pass | Category/CMS: `seo_meta_override.upsert`/`.delete`; products: `catalog`'s scoped save Command; imports: spec 216's import Commands (the SEO sheet undoable as a whole, the products file not — 216 FR-033) |
| XIV Extensibility | Pass | Not "add a field" to entity data: the values drive `seo` behaviour (R-1) |
| XV Overlay | Pass | Nothing core-only; a deployment can override heads in its storefront by calling the same pure resolver |
| XVI Palette | Pass | Existing `open-seo` action, keywords extended; no new screen |
| XVII Toggleable (NN) | Pass | Route registration seam ⇒ `503`; storefront reader ⇒ `null` ⇒ today's head; no sitemap at all when `seo` is off (217 ruling OQ-3); data kept; `cms_page` paths gated on `cms` once 217 T025b makes it non-binding |

**Verdict: PASS** — no violation to justify; Complexity Tracking is empty.

## Decisions (summary of research.md)

| # | Decision |
| --- | --- |
| R-1 | Five nullable columns on `seo_meta_overrides`; walk, Commands, audit and delete-when-empty widened |
| R-2 | Robots values = the four *Default robots* tokens; `NULL` inherit; one interpreter |
| R-3 | Canonical = `self` \| identity \| storefront path kept with its language prefix, active only in that language; path half of 213's guard; no absolute input (OQ-1) |
| R-4 | One hop; inactive target ⇒ *this page*, reported (OQ-3) |
| R-5 | One pure resolver `resolvePageHead` + vectors; `seo` supplies P, C, excluded versions |
| R-6 | Channel *Default robots* stays a middleware layer (OQ-2); page-level only restricts (C-2) |
| R-7 | Excluded versions (P and C only) leave alternates, `x-default` and the sitemap (C-1) |
| R-8 | `SitemapSource.seoEntityType?` — amends 217 R-6 step 4; one query per part on the existing index (OQ-7) |
| R-9 | Product directives through the product save and `seoProductMetaWritePort`; refusals as `invalid`, warning in the editor (C-3) |
| R-10 | New storefront route and event; no closed set widened |
| R-11 | Category directives apply to every listing state; page N per spec 221 otherwise |
| R-11a | Home page `/` out; home CMS page has no effect while home; as a target, the home address |
| R-12 | Landing pages out (OQ-8) |
| R-13 | Import/export columns defined here, shipped after spec 216 (OQ-4) |

## Project Structure

### Documentation (this feature)

```text
specs/220-page-robots-canonical/
├── spec.md, plan.md, research.md, data-model.md, quickstart.md, tasks.md
├── checklists/requirements.md
└── contracts/
    ├── page-head-resolution.md   # the decision table and the pure resolver
    ├── directives-api.md         # values, admin API, product save, storefront read, event, manifest
    ├── sitemap-indexability.md   # spec 217 step 4
    ├── storefront-head.md        # reference storefront wiring
    └── import-export-columns.md  # after spec 216
```

### Source code (by pull request)

```text
packages/contracts/src/
├── seo-page-directives.ts (new)        PR-1  values, cell codec + guard, schemas, event
├── errors.ts                           PR-1  SEO_CANONICAL_INVALID
├── seo-page-head.ts (new)              PR-1  resolvePageHead
├── seo-page-head.vectors.ts (new)      PR-1
├── seo.ts                              PR-1  upsert request / override schema members
├── storefront-cache-tags.ts            PR-1  SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS
├── index.ts                            PR-1
├── product-scope-model.ts              PR-2  SEO_PRODUCT_DIRECTIVE_FIELDS, scope sets, FieldPath
├── product-scoped-values.ts            PR-2  changes.seo accepts robots / canonical
└── seo-sitemap.ts                      PR-5  SitemapSource.seoEntityType? (spec 217's file)

packages/modules/seo/
├── src/migrations/<scaffolded>_seo_page_directives.ts      PR-1 (migration:new; composer:generate)
├── src/backend/entities/seo-meta-override.entity.ts         PR-1
├── src/backend/commands/seo-meta-override.commands.ts       PR-1  fields, audit state, event
├── src/backend/services/robots-policy.ts                    PR-1  page token interpretation
├── src/backend/services/page-directive-resolver.service.ts  PR-1  (new) walk, C state, exclusions (products, CMS, paths); PR-1c category targets
├── src/backend/services/meta-tag-resolver.service.ts        PR-1  upsert/delete members; PR-2 readDirectivesScoped
├── src/backend/services/storefront-revalidation.ts          PR-1  drop directive tags
├── src/backend/services/product-meta-write.ts               PR-2
├── src/backend/services/sitemap-indexability.ts             PR-5  (new)
├── src/backend/routes.ts, index.ts, manifest.ts             PR-1 (PR-2 product GET, PR-5 subscriber)
├── src/admin/components/{RobotsSelect,CanonicalTargetField,DirectiveStatusList}.tsx  PR-1 (new, with tests)
├── src/admin/pages/SeoMetaScopeEditor.tsx                   PR-3
├── src/admin/zones/ProductSeoSection.tsx                    PR-2
├── i18n/{en,pl}.json                                        SHARED by PR-1, PR-2, PR-3 (disjoint key subtrees: `directives.*`, `directives.productTab.*`, `directives.screen.*`)
└── docs/seo.md (+ docs/i18n/pl …)                           PR-7 (core); PR-5 and PR-6 add their own sections, EN + PL

packages/modules/catalog/src/backend/commands/scoped-values.commands.ts   PR-2 (seoChangesOf)
packages/modules/catalog/src/backend/services/scope-overview.service.ts   PR-2 (lists the two fields)
packages/modules/catalog/src/admin/lib/scope-overview.ts                  PR-2
packages/modules/catalog/src/backend/… sitemap source (spec 217's file)   PR-5 (seoEntityType)
packages/modules/cms/src/backend/…     sitemap source (spec 217's file)   PR-5 (seoEntityType)
packages/modules/import_export/…/adapters/seo-meta.adapter.ts (216)       PR-6

storefront/lib/api/seo-directives.ts (new), lib/seo/page-head.ts (new)    PR-4
storefront/app/(catalog)/p/[slug]/page.tsx, (content)/[...slug]/page.tsx  PR-4
storefront/app/(catalog)/c/[slug]/page.tsx                                 PR-1c

docs/docs/upgrading-an-instance/<release>.md (+ pl)                       PR-7
.changeset/*.md                                                           every PR that changes a package
```

## Delivery — pull requests

**Every pull request targets `integration/220-page-robots-canonical`**, created from `origin/master`
(T000) and rebased on `master` as its dependencies land; one merge request takes it to `master` for
0.117.0 after the backend suite (`backend-suite.yml`, `workflow_dispatch`) has run on it (D-198). The
first draft sent PR-5 and PR-6 to `master` while PR-1 existed only on the integration branch — they
could not have built there. PR-1 is not sent to `master` alone either: it ships writable API members
whose values nothing renders yet. A PR whose external dependency has not reached `master` when 0.117.0
is cut stays out of that merge and follows in the next release; nothing else waits for it.

| PR | Scope | Depends on | Parallel with |
| --- | --- | --- | --- |
| **PR-1** store, resolver, APIs (products, CMS, paths) | contracts values/codec/head resolver + vectors, `ERROR_CODES`; migration; entity; Commands + audit; `PageDirectiveResolver` for product and CMS identity targets and path targets; admin `PUT`/`GET` members (categories' own robots and path/self canonicals included — they need no category address); storefront `/directives`; event, cache tag, revalidation; shared admin field components; manifest error code, description, keywords; `seo` i18n | — (no 214) | — |
| **PR-1c** category targets and category head | `PageDirectiveResolver` category identity targets over `catalogCategoryReadPort.reachableStorefrontPaths` (from 218 PR-1, or added here per 218 `contracts/sources-and-events.md` §6 if this lands first); `storefront/app/(catalog)/c/[slug]/page.tsx` head | PR-1; **spec 214 on `master`** (effective keys, `categoryPath`, `resolution.paths`) | PR-2 – PR-6 |
| **PR-2** product editor | product scope fields, scoped save, write port, product SEO `GET` views, SEO tab | PR-1 | PR-1c, PR-3, PR-4, PR-5 |
| **PR-3** SEO screen | category / CMS editor section with status list | PR-1 | PR-1c, PR-2, PR-4 – PR-6 |
| **PR-4** storefront (products, CMS) | reader, head helper, product and CMS routes | PR-1 | PR-1c, PR-2, PR-3, PR-5, PR-6 |
| **PR-5** sitemap step | `seoEntityType` member; the step; marks; built-in sources set the member; its `seo` docs section EN + PL | PR-1; spec 217 PR-1 + PR-2 on `master` | PR-1c – PR-4, PR-6 |
| **PR-6** import/export columns | sheet and products-file columns; its docs EN + PL | PR-1, PR-2; spec 216 on `master` | PR-1c, PR-3 – PR-5 |
| **PR-7** docs (core) | module page EN + PL, upgrade-note section EN + PL, changeset review | PR-1 – PR-4 (PR-1c when present) | — |

**Shared files**: `packages/modules/seo/i18n/{en,pl}.json` (PR-1, PR-2, PR-3 — disjoint key subtrees,
the later PR rebases); `storefront/app/(catalog)/c/[slug]/page.tsx` (PR-1c, spec 218 PR-9, spec 221);
`seo`'s manifest description (PR-1, 217 T057a, 218 PR-9). Until PR-5 lands, an excluded version stays
in the sitemap; until PR-1c, category identity targets are reported `target_unavailable` and the
category head is today's; the upgrade note states what the release carries.

## Cross-spec findings

1. **Spec 217** — its step 4 is filled by `contracts/sitemap-indexability.md`; the only edit to 217's
   contract is the optional `SitemapSource.seoEntityType` member (additive, its tier) — a deliberate
   amendment of its research R-6 step 4 ("No contract change is needed then"). 217 T025a/T025b make
   `cms` a `degrades-without` edge of `seo`; on `master` it is binding, so PR-1's `cms_page` paths need
   no gate until then, and whichever lands second gates the other's `cms_page` paths
   (`contracts/directives-api.md` §4). If 217's PR-2 has
   not merged when PR-5 is ready, the member can instead be folded into 217's own PR (one line in
   `seo-sitemap.ts`, one per built-in source). **Offered to 217**: drop `xDefaultPath` when its step 3
   omits the default-language entry, the same rule as constraint C-1. 217 deletes `marksSitemapStale` and the
   product field filter in `seo`'s `product.updated.v1` subscriber; PR-1 keeps a `seo` subscriber on
   that event for the directives cache (`directives-api.md` §5) — whichever lands second merges the two
   handlers.
2. **Spec 218** — PR-9's `listingIsNoindex` is input F; its `listingMetadata` and this feature's
   `pageHeadMetadata` must become one call on the category and catalogue routes: whichever lands second
   folds `listingMetadata` into `resolvePageHead` (F is a member of its input), so the two never compose
   separately. Both edit `seo`'s manifest description: keep every clause. 218's `reachableStorefrontPaths`
   is reused for category targets.
3. **Spec 221** (#2698, in progress) — supplies `own` for page N; the category's directives decide
   first (FR-015). One sentence to carry into 221: *"a category's own `noindex` or active canonical
   override decides for every page number (`specs/220-page-robots-canonical/` FR-015)."*
4. **Spec 214** — identity targets follow key changes; path targets to a former key become redirect
   sources (inactive) when URL redirects is on.
5. **Spec 216** — not edited until it merges; PR-6 adds the columns its ruling OQ-3 deferred.
6. **#2680 decision** — category reachability for targets is whatever `reachableStorefrontPaths`
   answers with `memberOnly`, so the channel-assignment rule reaches canonical targets with no change
   here.

## Risks

- **Contract surface**: decided, not deferred — `FieldPath` and `ProductFieldFamily` are not closed sets
  by `check:release-intent --since`'s definition; nothing closed is widened (`directives-api.md`
  header). Each PR runs the instrument.
- **Staleness of target-dependent answers**: a target's reachability or address change reaches pages
  naming it within the storefront cache window (300 s) and the sitemap reconcile (6 h); documented.
- **Shared files with 217 / 218 / 221** (`c/[slug]/page.tsx`, `seo` manifest description, the product
  subscriber): sequenced above.

## Complexity Tracking

No new runtime dependency, table, module, setting or permission. Nothing to justify.

## Handoff to `endora-commerce-dev`

Wait for the rulings on OQ-1 – OQ-4, OQ-7, OQ-8 (a ruling that differs from its recommendation names the
FRs to revise). Then T000 and PR-1 (tasks Phase 2); after PR-1, in parallel: PR-2, PR-3, PR-4, and PR-1c
as soon as spec 214 is on `master`, PR-5 as soon as spec 217's pipeline is, PR-6 as soon as spec 216 is;
PR-7 last. All on the integration branch. Read first: this plan,
`contracts/page-head-resolution.md` (the table is the specification of `resolvePageHead`),
`contracts/directives-api.md`, `research.md` R-3, R-4, R-7, and `specs/conventions/` —
`module-migrations.md`, `audit-state.md`, `module-activation.md`, `contract-surface.md`,
`module-i18n.md`, `module-admin-surfaces.md` (*Zone-panel editors save once*: the SEO tab stays in the
host's atomic write), `module-documentation.md`, `release-intent.md`.
