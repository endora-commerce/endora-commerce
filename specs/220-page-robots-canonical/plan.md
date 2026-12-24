# Implementation Plan: Per-page robots and canonical overrides for products, categories and CMS pages

**Branch**: `feat/220-page-robots-canonical` | **Date**: 2026-12-22 | **Spec**: `specs/220-page-robots-canonical/spec.md`
**Input**: issue #2689; `spec.md` (every open question ruled on 2026-12-22 — OQ-1 with a refinement,
the rest as recommended; OQ-5, OQ-6, OQ-9 closed as constraints C-1 – C-3). Revised 2026-12-22 after the
product-owner review and the review of the pull request.
**Base**: `origin/integration/217-sitemap-index` (which carries spec 214), not `master` — § Delivery.

## Summary

Two values join the SEO overrides an operator already edits — a robots directive and a canonical
override — on the same `seo_meta_overrides` row, at the same scopes, through the same Commands, the
same audit projection and the same editors (the SEO screen for categories and CMS pages, the product
editor's SEO tab for products). `seo` computes, per page, channel and language, the effective
directive, whether the canonical override is active (one hop, verified against the target's owner;
a path is checked as the page it is the address of, where it is one),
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
| I Modular (NN) | Pass | All storage and logic in `seo`; targets resolved through owners' published ports (`catalogProductUrlKeyReadPort`, `catalogProductAvailabilityPort`, `catalogCategoryReadPort.reachableStorefrontPaths`, `cmsPageReadPort`, `urlRedirectMapPort`, `settingsReadPort` for `homepage_cms_page_slug`) and, for a path, spec 217's `SitemapSource` contributions (`entitiesAtPaths`, ruling OQ-1); the 213 guard reused from `@endora-commerce/contracts`, not from `url_redirects`. `catalog` changes only to accept two more scoped SEO paths it already forwards to `seo` |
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
| XVII Toggleable (NN) | Pass | Route registration seam ⇒ `503`; storefront reader ⇒ `null` ⇒ today's head; no sitemap at all when `seo` is off (217 ruling OQ-3); data kept; `cms_page` paths gated on `cms`, which 217 T025b (on the base) makes non-binding |

**Verdict: PASS** — no violation to justify; Complexity Tracking is empty.

## Decisions (summary of research.md)

| # | Decision |
| --- | --- |
| R-1 | Five nullable columns on `seo_meta_overrides`; walk, Commands, audit and delete-when-empty widened |
| R-2 | Robots values = the four *Default robots* tokens; `NULL` inherit; one interpreter |
| R-3 | Canonical = `self` \| identity \| storefront path kept with its language prefix, active only in that language; path half of 213's guard; no absolute input (OQ-1) |
| R-3a | A path that is a page address is checked as that page at evaluation, per channel and language; never rewritten at save; answered by `SitemapSource.entitiesAtPaths?` (OQ-1 refinement) |
| R-4 | One hop; inactive target ⇒ *this page*, reported (OQ-3) |
| R-5 | One pure resolver `resolvePageHead` + vectors; `seo` supplies P, C, excluded versions |
| R-6 | Channel *Default robots* stays a middleware layer (OQ-2); page-level only restricts (C-2) |
| R-7 | Excluded versions (P and C only) leave alternates, `x-default` and the sitemap (C-1) |
| R-8 | `SitemapSource.seoEntityType?` — amends 217 R-6 step 4, added by 217's PR-1 and consumed here; one query per part on the existing index (OQ-7) |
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
├── seo-page-directives.ts (new)        PR-0  values, cell codec + guard, schemas, event
├── seo-page-head.ts (new)              PR-0  resolvePageHead
├── seo-page-head.vectors.ts (new)      PR-0
├── errors.ts                           PR-1  SEO_CANONICAL_INVALID
├── seo.ts                              PR-1  upsert request / override schema members
├── storefront-cache-tags.ts            PR-1  SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS
├── index.ts                            PR-1  barrel lines for PR-0's two files
├── seo-sitemap.ts                      PR-1p SitemapSource.entitiesAtPaths? (spec 217's file; seoEntityType? is 217's own)
├── product-scope-model.ts              PR-2  SEO_PRODUCT_DIRECTIVE_FIELDS, scope sets, FieldPath
└── product-scoped-values.ts            PR-2  changes.seo accepts robots / canonical

packages/modules/seo/
├── src/migrations/<scaffolded>_seo_page_directives.ts      PR-1 (migration:new; composer:generate)
├── src/backend/entities/seo-meta-override.entity.ts         PR-1
├── src/backend/commands/seo-meta-override.commands.ts       PR-1  fields, audit state, event
├── src/backend/services/robots-policy.ts                    PR-1  page token interpretation
├── src/backend/services/page-directive-resolver.service.ts  PR-1  (new) walk, C state, exclusions (products, categories, CMS, paths); PR-1p page-address lookup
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
packages/modules/catalog/src/backend/… products + categories sitemap sources (spec 217's files)   PR-1p (entitiesAtPaths)
packages/modules/cms/src/backend/…     sitemap source (spec 217's file)   PR-1p (entitiesAtPaths)
packages/modules/import_export/…/adapters/seo-meta.adapter.ts (216)       PR-6

storefront/lib/api/seo-directives.ts (new), lib/seo/page-head.ts (new)    PR-4
storefront/app/(catalog)/p/[slug]/page.tsx, (content)/[...slug]/page.tsx  PR-4
storefront/app/(catalog)/c/[slug]/page.tsx                                 PR-4

docs/docs/upgrading-an-instance/<release>.md (+ pl)                       PR-7
.changeset/*.md                                                           every PR that changes a package
```

## Delivery — pull requests

**Base: spec 217's integration branch, not `master`.** `integration/220-page-robots-canonical` is
created from `origin/integration/217-sitemap-index` (T000), which already carries spec 214. On `master`
this feature would collide with 217's PR-1 — which rewrites `seo`'s `product.updated.v1` subscriber,
its manifest, the resolver's `cms` gate and its routes — and with 214 in
`packages/modules/seo/src/backend/index.ts` and `packages/contracts/src/{errors,index}.ts`. Every
pull request below targets `integration/220-page-robots-canonical`; `integration/217-sitemap-index` is
**merged** into it (never rebased: pull requests are open against it) each time a 217 pull request this
feature waits for lands there. **This feature reaches `master` after spec 217**: one merge request
takes the branch to `master` once 217's own merge request is on `master`, after the backend suite
(`backend-suite.yml`, `workflow_dispatch`) has run on it (D-198). Spec 216 reaches the branch from
`master` (through 217's branch or merged in directly) before PR-6.

| PR | Scope | Waits for | Parallel with |
| --- | --- | --- | --- |
| **PR-0** contracts | **new files only**: `seo-page-directives.ts` (values, codec over the path half of `url-redirect-matcher.ts`, status / storefront / event schemas, the reason set), `seo-page-head.ts` (`resolvePageHead`), `seo-page-head.vectors.ts`, their tests, a changeset | nothing — starts at once | everything |
| **PR-1** store, resolver, APIs | edits to existing contract files (`index.ts` barrel lines for PR-0's files, `ERROR_CODES` in `errors.ts`, the upsert members in `seo.ts`, `storefront-cache-tags.ts`); migration; entity; Commands + audit; `PageDirectiveResolver` for product, category and CMS identity targets and for paths (unverified until PR-1p); admin `PUT`/`GET` members; storefront `/directives`; event, cache tag, revalidation; shared admin field components; manifest error code, description, keywords; `seo` i18n | PR-0; **spec 217's PR-1 on `integration/217-sitemap-index` and merged into this branch** | — |
| **PR-1p** path page-address lookup | `SitemapSource.entitiesAtPaths?`; the products, categories and CMS sources implement it; the resolver's step 3.2 (`contracts/page-head-resolution.md` §4) | PR-1 | PR-2 – PR-5 |
| **PR-2** product editor | product scope fields, scoped save, write port, product SEO `GET` views, SEO tab | PR-1 | PR-1p, PR-3 – PR-5 |
| **PR-3** SEO screen | category / CMS editor section with status list | PR-1 | PR-1p, PR-2, PR-4 – PR-6 |
| **PR-4** storefront | reader, head helper, product, category and CMS routes | PR-1 | PR-1p, PR-2, PR-3, PR-5, PR-6 |
| **PR-5** sitemap step | the step over 217's `seoEntityType` (from its PR-1); marks; its `seo` docs section EN + PL | PR-1; **spec 217's PR-2 on `integration/217-sitemap-index` and merged into this branch** | PR-1p – PR-4, PR-6 |
| **PR-6** import/export columns | sheet and products-file columns; its docs EN + PL | PR-1, PR-2; spec 216 on `master` and merged into this branch | PR-1p, PR-3 – PR-5 |
| **PR-7** docs (core) | module page EN + PL, upgrade-note section EN + PL, changeset review | PR-1 – PR-4, PR-1p | — |

**Why PR-0 is separate.** The pure half — the codec and the decision table with its vectors — depends on
nothing of 214, 217 or `seo` and is the specification every later pull request tests against, so it
starts while 217's PR-1 is still in review. It touches no existing file: consumers import it through the
package's `./*` subpath export (`@endora-commerce/contracts/seo-page-head`,
`@endora-commerce/contracts/seo-page-directives`, as `@endora-commerce/contracts/url-redirect-matcher`
is imported today); the barrel lines in `index.ts` and the `ERROR_CODES` entry wait for PR-1, which
edits those files anyway on top of 214's and 217's edits to them.

**Why the first draft's PR-1c is gone.** It existed only to wait for spec 214 on `master`. The base
carries 214, so category identity targets join PR-1's resolver and the category head joins PR-4's other
routes. `catalogCategoryReadPort.reachableStorefrontPaths` still comes from spec 218's PR-1, which is
on its own branch: if it is not on this branch when PR-1 is written, PR-1 adds it per 218
`contracts/sources-and-events.md` §6, and whichever of 218 and this feature reaches `master` second
keeps one copy.

**Why PR-1p is separate.** It edits the `catalog` and `cms` sources (other owners' code, other
reviewers) and adds a contract member, while nothing else needs it: until it lands, every path override
is evaluated as unverified — the first draft's behaviour.

**Shared files**: `packages/modules/seo/i18n/{en,pl}.json` (PR-1, PR-2, PR-3 — disjoint key subtrees,
the later PR rebases); `storefront/app/(catalog)/c/[slug]/page.tsx` (PR-4, spec 218 PR-9, spec 221
(#2698)); `seo`'s manifest description (PR-1 on top of 217's clause; 218 PR-9). Until PR-5 lands, an
excluded version stays in the sitemap; the upgrade note states what the release carries.

## Cross-spec findings

1. **Spec 217** — the base. Its step 4 is filled by `contracts/sitemap-indexability.md`. The optional
   `SitemapSource.seoEntityType` member and the omission of `xDefaultPath` when the default-language
   entry is dropped (constraint C-1) are added by 217's own PR-1 (ruling OQ-7) and consumed here;
   217's `research.md` R-6 step 4 is amended in this feature's specification pull request to point to
   that ruling. This feature adds one further optional member, `entitiesAtPaths` (PR-1p, ruling OQ-1),
   to the same file after 217's PR-1 is on the base. 217's T025a/T025b make `cms` a `degrades-without`
   edge of `seo`; PR-1 gates its `cms_page` paths the same way (`contracts/directives-api.md` §4). 217's
   PR-1 deletes `marksSitemapStale` and the product field filter in `seo`'s `product.updated.v1`
   subscriber; PR-1 adds its directives-cache handler to the subscriber as 217 leaves it.
2. **Spec 218** — PR-9's `listingIsNoindex` is input F; its `listingMetadata` and this feature's
   `pageHeadMetadata` must become one call on the category and catalogue routes: whichever lands second
   folds `listingMetadata` into `resolvePageHead` (F is a member of its input), so the two never compose
   separately. Both edit `seo`'s manifest description: keep every clause. 218's `reachableStorefrontPaths`
   is reused for category targets (above).
3. **Spec 221** (#2698, in progress) — supplies `own` for page N; the category's directives decide
   first (FR-015). One sentence to carry into 221: *"a category's own `noindex` or active canonical
   override decides for every page number (`specs/220-page-robots-canonical/` FR-015)."*
4. **Spec 214** (on the base) — identity targets follow key changes; a path to a page's former key is
   `target_redirected` through the page-address lookup (PR-1p), whether or not URL redirects is on.
5. **Spec 216** — not edited until it merges; PR-6 adds the columns its ruling OQ-3 deferred.
6. **#2680 decision** — category reachability for targets is whatever `reachableStorefrontPaths`
   answers, and a typed path is a category's page only where the channel shows it, so the channel-assignment rule reaches canonical targets with no change
   here.

## Risks

- **Contract surface**: decided, not deferred — `FieldPath` and `ProductFieldFamily` are not closed sets
  by `check:release-intent --since`'s definition; nothing closed is widened (`directives-api.md`
  header). Each PR runs the instrument.
- **Staleness of target-dependent answers**: a target's reachability or address change reaches pages
  naming it within the storefront cache window (300 s) and the sitemap reconcile (6 h); documented.
- **Shared files with 218 / 221** (`c/[slug]/page.tsx`, `seo` manifest description): sequenced above.
  Spec 217's edits to the same files are on the base, so they are not a merge risk.
- **Spec 217 late**: this feature waits for it — PR-1 cannot start before 217's PR-1 is on its branch,
  and the merge request into `master` follows 217's. PR-0 is the work that does not wait.
- **Path lookups**: one batched owner call per source per evaluation, only for rows holding a path;
  a target that takes or leaves an address reaches pages naming it by path within the same bounds as
  above.

## Complexity Tracking

No new runtime dependency, table, module, setting or permission. Nothing to justify.

## Handoff to `endora-commerce-dev`

Every open question is ruled. Start with PR-0 (tasks Phase 2) at once, on a branch from the
integration branch (T000). When spec 217's PR-1 is on `integration/217-sitemap-index`, merge it into
`integration/220-page-robots-canonical` and do PR-1 (Phase 3); after PR-1, in parallel: PR-1p, PR-2,
PR-3, PR-4, PR-5 as soon as 217's PR-2 is merged in, PR-6 as soon as spec 216 is; PR-7 last. Read
first: this plan, `contracts/page-head-resolution.md` (the table is the specification of
`resolvePageHead`; §4 for the path lookup), `contracts/directives-api.md`, `research.md` R-3, R-3a, R-4,
R-7, and `specs/conventions/` — `module-migrations.md`, `audit-state.md`, `module-activation.md`,
`contract-surface.md`, `module-i18n.md`, `module-admin-surfaces.md` (*Zone-panel editors save once*:
the SEO tab stays in the host's atomic write), `module-documentation.md`, `release-intent.md`.
