# Research: per-page robots and canonical overrides

Measured against `origin/master` `370d2c84a3` (2026-12-22). Specs 216, 217 and 218 are on `master` as
documents with their implementations not yet merged; spec 214 is on
`origin/integration/214-category-url-keys` (`8a71e7ad82`); `origin/integration/218-filter-landing-pages`
has no commit of its own beyond 214 at this point, so nothing of spec 218's PR-9 exists in code yet.
`origin/integration/217-sitemap-index` — this feature's base — carries spec 214 and none of spec 217's
own code yet; its copies of spec 217's documents are identical to `master`'s.
Every decision below is stated as decision → rationale → alternatives rejected.

## What exists today (verified in code)

| Fact | Where |
| --- | --- |
| SEO overrides are one row per (entity, channel?, language?), five nullable text fields, `@GlobalEntity()` | `packages/modules/seo/src/backend/entities/seo-meta-override.entity.ts` |
| Field-by-field scope walk (product C×L → C → G; category/CMS: language row) | `scopeChain`, `walkSeoScopes` in `.../services/meta-tag-resolver.service.ts` |
| Category/CMS writes are Commands `seo_meta_override.upsert` / `.delete`, one audit entry with full row before/after | `.../commands/seo-meta-override.commands.ts` |
| Product SEO is written inside `catalog`'s product save through `seoProductMetaWritePort`; the SEO tab stages into the host and has no save session on purpose | `.../services/product-meta-write.ts`; `packages/contracts/src/admin-contributions.save-session.test.ts` ("stays in the host's own atomic write") |
| The storefront gets category/CMS overrides from `GET /api/v1/storefront/seo/meta/...`, products' through `catalog`'s product read | `storefront/lib/api/seo-meta.ts`; `packages/contracts/src/seo.ts` (`storefrontSeoMetaEntityTypeSchema` = category, cms_page) |
| Channel *Default robots* only adds restrictions, reaches responses as `X-Robots-Tag` + layout meta via the middleware | `.../services/robots-policy.ts`; `storefront/lib/seo/robots-directive.ts`; `storefront/middleware.ts` |
| Product canonical/alternates are backend-built (`product.paths`); category's are spec 214's `resolution.paths` on the 214 branch, `localizedAlternates` on master; CMS's are `page.url` / `page.alternates` | the three `generateMetadata` functions |
| Alternates are a `Record<languageCode | 'x-default', path>` | `storefront/lib/i18n/locale-path.ts` `pageAlternates`; `p/[slug]/resolution.ts` `alternateLanguages` |
| Spec 213's target guard is pure and in `@endora-commerce/contracts` | `packages/contracts/src/url-redirect-matcher.ts` (`httpsTargetHost`, `pathHasDotSegment`, `normalizeRequestPath`, `isProtectedPath`, `PROTECTED_PATHS`) |
| The sitemap's redirect filter is a port call | `urlRedirectMapPort.redirectSources` (`packages/modules/url_redirects/src/backend/services/map-store.ts`), already a `degrades-without` edge of `seo` |

## R-1 — Store beside the existing overrides

**Decision**: five nullable columns on `seo_meta_overrides` (`data-model.md`). **Rationale**: the issue
asks for "the same scope model"; the row already is the scope; the walk, the Commands, the audit
projection, the product write port and its delete-when-empty rule all apply by widening, not copying.
**Rejected**: a second table keyed the same way (two walks that can disagree on scope, two Commands per
save); a JSON column (no check constraint, no partial index for the reverse lookup); custom fields
(Principle XIV is for "add a field" to an entity's data, while these values drive `seo`'s own
behaviour and need validation, the reverse index and the resolver).

## R-2 — Robots values reuse the *Default robots* tokens

**Decision**: the four directive pairs, `NULL` = inherit, interpreted only in `robots-policy.ts`.
**Rationale**: one vocabulary for operators and one interpreter; an explicit *Index, follow* is needed
to cancel an inherited page-level `noindex` at a narrower product scope. **Rejected**: two booleans
(cannot express "inherit" per axis without four states each); a free-text directive (no validation,
`noarchive` and friends are out of scope).

## R-3 — Canonical target kinds (OQ-1)

**Decision (ruled 2026-12-22)**: `self`, identity (`product` / `category` / `cms_page` + id), or a storefront
path **kept as written, language prefix included**, active only for pages in the language that prefix
denotes on the request's channel (unprefixed = the channel's default language); elsewhere inactive with
`target_language`. **Rationale**: identity follows URL-key changes (spec 214) and every language, and
lets `seo` verify the target; a path is the explicit same-site URL the issue asks for, covers what has
no SEO identity (landing pages, blog) and is what a spreadsheet carries. Keys are per language —
category keys per channel × language (`specs/214-category-url-keys/` FR-007), product keys per language
(`specs/167-storefront-locale-path/`) — so `/c/<Polish key>` served under `/en` is a platform key
redirect (307 to the English key), which the public-redirect check (`target_redirected`) cannot see;
keeping the prefix and the language with the path is the only way a path canonical never lands on a
redirect. The path is checked with the path half of spec 213's guard, imported from
`@endora-commerce/contracts` (`httpsTargetHost(path, [])`, `pathHasDotSegment`, `normalizeRequestPath`,
`isProtectedPath`) — a legal cross-module reuse (Principle I: the guard is published contract code, not
`url_redirects` internals). **Rejected**: a language-neutral path re-prefixed per language (the first
draft — the defect above); absolute `https://` input (needs the allowed-host list and a stripping step,
and gives nothing a path does not: the rendered canonical is on the request's host by construction —
cut under Principle IV); a stored language column beside the path (a prefix's language is per channel,
so the column would be wrong on a channel whose default language differs).

## R-3a — A path that is a page address: checked at evaluation, not stored (ruling OQ-1 refinement)

**Decision (ruled 2026-12-22)**: the path stays stored as written. Wherever it is evaluated — one
channel, one language — `seo` asks the address owners which product, category or CMS page holds
(language, path without its prefix) there: a current address is evaluated exactly as an identity target
to that page (`contracts/page-head-resolution.md` §4 step 3); a former key the owner still redirects is
`target_redirected`; no answer leaves the path unverified, as before. The question is answered by a new
optional member `entitiesAtPaths` of spec 217's `SitemapSource` (`contracts/sitemap-indexability.md`
§1), implemented by the `catalog` products and categories sources and the `cms` source over the
lookups they already run for spec 213's `UrlAddressSource.classifyPaths`.

**Rationale — check rather than store.**
- *Per channel and language*: a key is per channel × language (214 for categories, product keys
  alike), so one path names different pages, or none, on different channels; a product row at Global
  and a category or CMS language row serve every channel. One stored identity would be right on one
  channel and wrong on the others.
- *Key changes* (214): a stored identity would silently follow the page the operator happened to reach
  at save; the operator wrote an address, and identity is already on offer when following the page is
  what is wanted. Checked, a path that stops being the page's address becomes its former key and is
  reported as redirecting — the honest answer, with the editor recommending identity.
- *Resolvable later*: a path saved or imported ahead of its target (a page created afterwards, a
  migration loading overrides before keys) becomes verified at the first evaluation after the target
  takes it, with no second save.
- *Imports and audit*: the stored value is what the operator or the file wrote, so the audit, the export
  and the round trip of spec 216 stay exact, and the import needs no resolution step of its own.
- *Cost*: one batched owner call per source per evaluation — the storefront read (cached 300 s), the
  admin status, one call per sitemap part that holds a path override — and only for rows holding a path.

**Why `SitemapSource` carries the lookup.** No legal reverse lookup exists today:
`UrlAddressSource.classifyPaths` (`packages/contracts/src/url-redirects.ts`) answers only `live` /
`former`, without the entity, and is registered with `url_redirects`, which `seo` only degrades without;
the catalogue's key resolutions (`/api/v1/catalog/products/resolve/:key`, 214's category resolve) are
public routes over services internal to `catalog`, not ports; `cmsPageReadPort.findByPath` answers one
CMS page by its page path, not by a channel's localized address. `SitemapSource` is the contribution
`seo` already consumes from exactly the owners of the three types, keyed by `seoEntityType` (ruling
OQ-7), so one optional member reaches all three without a list of types in `seo` (217 FR-081), a new
port per owner or a new edge.

**Rejected**: rewriting a resolvable path to an identity at save or import (the four points above);
a reverse-lookup port per owner (three contract changes and a type list in `seo` to call them);
reading `url_redirects`' address registry from `seo` (owned by another module, no entity in the answer,
absent when that module is off); resolving through the storefront's routes (an HTTP round trip from
the backend to itself, and the storefront applies the visitor's audience).

## R-4 — Inactive targets and chains (OQ-3)

**Decision (ruled 2026-12-22)**: one hop, evaluated per (channel, language); an override whose target is
missing, unreachable, itself, `noindex`, carries a canonical override of its own, or is a public
redirect source is *inactive* and behaves as *this page*; the editor reports where and why.
**Rationale**: never emit a canonical to a page that will not be indexed or that points elsewhere
(mixed signals — the same reasoning as spec 218 ruling OQ-2 (a)); never remove a page from search
because of another page's state; one hop keeps the answer computable in one batched read and makes
loops harmless (both sides are inactive). Checking the target's *raw* override rather than its
*active* one avoids recursion; the cost is that A → B → (missing) leaves A inactive even though B is in
practice self-canonical — reported, and fixed by pointing A at B's intended target or removing B's
override. **Rejected**: (b) make the page `noindex` (an operator's typo on B would de-index A);
(c) follow chains (unbounded reads, loop detection, and a canonical the operator never wrote);
refusing on save (B's state changes after A is saved; the render check is needed anyway).

## R-5 — Precedence: one resolver, a pure function in contracts

**Decision**: `resolvePageHead` (`contracts/page-head-resolution.md` §6, its only export besides the types) with the table of §3; `seo`
computes P, C and the excluded versions; the storefront passes R, E, F and S. **Rationale**: spec 218
already put its pure listing helpers in `packages/contracts/src/seo.ts` so a custom storefront applies
the same rule; the decision has to be identical in the storefront head and the sitemap, and a pure
function with shared vectors is the instrument that holds two consumers to one table (SC-001).
**Rejected**: the backend computing the final head (it does not know the route's own state: filters,
cursor, page number, landing emptiness); each route combining inputs itself (the defect class SC-008 of
spec 218 measures).

## R-6 — The channel layer stays a layer (OQ-2; constraint C-2)

**Decision (ruled 2026-12-22)**: *Default robots* is applied by the middleware to every response exactly as
today and never changes canonical or alternates. That a page-level *Index* cannot loosen it is not a
choice here: `specs/144-seo-search-engine-robots/` FR-012, FR-013 and assumption A3 already rule it
(constraint C-2). **Rationale**: a channel at `NOINDEX` serves no sitemap (217 FR-025) and has nothing
indexed for a canonical to mislead about; the page-level invariant "no `noindex` beside a canonical" is
about pages that are otherwise indexable. Making every route read the middleware's request header to drop
its canonical would couple every route to `x-robots-default` and change every page of every `NOINDEX`
channel. **Rejected**: (b) of OQ-2.

## R-7 — Hreflang

**Decision**: a language version is *excluded* when it is page-level `noindex` (P) or carries an active
canonical override (C); excluded versions are dropped from every sibling's alternates and from the
sitemap; a page that is `noindex` or canonicalised carries no alternates; `x-default` goes when the
default language is excluded (constraint C-1: 218 FR-012, 217's `xDefaultPath`). Only P and C define exclusion — F, R and E are states of a request,
not of a language version. **Rationale**: an hreflang alternate must be the canonical, indexable page in
that language, or search engines discard the cluster; a page that defers to another has no cluster of
its own (spec 218 ruling A applied the same reasoning to the listing `noindex`). The target never gains
the page as an alternate: alternates are versions of one entity. **Rejected**: keeping alternates on a
canonicalised page (contradicts its own canonical); pointing the excluded language's alternate at the
canonical target (cross-entity hreflang, which the head of the target would not reciprocate).

## R-8 — Sitemap: the step and its freshness (OQ-7)

**Decision (ruled 2026-12-22)**: an optional `seoEntityType` member on 217's `SitemapSource` — a deliberate
amendment of 217 `research.md` R-6 step 4 ("No contract change is needed then"); the step queries rows
for the part's ids through the existing `entity_id` index and computes exclusions with the same service as
the storefront; directive writes mark the sources whose `seoEntityType` matches, for the written page
and for pages naming it. **Rationale**: 217 forbids a list of types inside `seo` (FR-081); the member is
the additive change the interface's tier permits, and it moves the mapping to the contributor that
knows it. **Rejected**: lookup by entity id across all types (works on v4 UUIDs but is an implicit
contract; a contributor without directives would pay a query per part); a mapping table in `seo`
(the forbidden list); per-source filtering (FR-028). **Delivery**: the member, and the omission of
`xDefaultPath` when the default-language entry is dropped (constraint C-1), are added by spec 217's
PR-1; this feature consumes them, and 217's `research.md` R-6 step 4 points to ruling OQ-7 here.

## R-9 — Product directives in the product save (constraint C-3)

**Decision**: two new scoped SEO fields `seo:robots` / `seo:canonical`, staged by the SEO tab, written by
`catalog`'s save through `seoProductMetaWritePort`, in a field set of their own
(`SEO_PRODUCT_DIRECTIVE_FIELDS`) so that `SeoProductMetaField` and every `Record` over it stay
unchanged. Not an open question: spec 174 FR-094 makes the product editor the one place a product's SEO
is edited, `specs/180-one-save-zone-editors/` FR-023 keeps the SEO tab inside the host's atomic write,
and the generic SEO route already refuses product writes (`refuseProductWrite`). Refusals ride the
existing `422 SCOPED_VALUE_INVALID` reason `invalid` and the `noindex` warning is the editor's, because
the save's reason and warning sets are closed (`contracts/directives-api.md` header). `FieldPath` and
`ProductFieldFamily` are **not** closed sets by the instrument's definition (`backend/scripts/lib/
contract-surface.ts`, `closedSets`), so the additions are compatible. **Rejected**: a save participant
writing through `seo`'s own route; editing products on the SEO screen; adding the fields to
`SEO_PRODUCT_META_FIELDS` (every consumer of `Record<SeoProductMetaField, …>` would have to invent a
value for them).

## R-10 — Storefront read: a new endpoint and a new event, not widened ones

**Decision**: `GET /api/v1/storefront/seo/directives/:entityType/:entityId` and
`seo.page_directives.changed`, both over the three SEO entity types. **Rationale**: the existing
`storefrontSeoMetaEntityTypeSchema` and `SeoMetaChangedTarget` are closed sets in read positions without
the D-302 marker; adding `product` would be a break. The product's directives cannot ride `catalog`'s
product read without `catalog` learning about them. **Rejected**: widening the meta endpoint (break);
adding the directives to `catalog`'s product response (a `catalog` change for a `seo` concern, and a
second shape for categories and CMS pages).

## R-11 — Category and filtered/paginated states (spec 221)

**Decision**: the category's P and C apply to every listing state (FR-015). **Rationale**: a category
declared a duplicate or kept out of search is so in every state; this is the shortest rule that stays
correct whatever spec 221 rules for page N, because 221 only changes `own`. **Rejected**: per-state
overrides (no such address exists to store them against); letting page N stay self-canonical under an
active override (page N of a duplicate category would compete with the target).

## R-11a — The home page (FR-018)

**Decision**: no directive applies to `/`; a CMS page chosen as home keeps its stored directives, which
have no effect while it is home; as an identity target it resolves to the home address in the page's
language, and `/` (or `/en`) is always a valid path target. **Verified**: the CMS route answers a
permanent redirect to `/` for the home page's own address (`storefront/app/(content)/[...slug]/page.tsx`,
`localePermanentRedirect('/')`), spec 217's CMS source excludes it (setting `homepage_cms_page_slug`) and
`/` is in the storefront `pages` part with no entity. **Rationale**: smallest — the home page is never a
thin or duplicate page in the migration case; the one read needed for the target case is the
`homepage_cms_page_slug` setting through `settingsReadPort`, which `seo` already resolves.
**Rejected**: applying the home CMS page's directives at `/` (the sitemap's `pages` part has no entity to
filter, so the head and the sitemap would disagree); an identity target to the home page left at its own
address (a canonical to a redirect).

## R-12 — Landing pages out (OQ-8)

**Decision (ruled 2026-12-22)**: no directive override on landing pages; their rule stays 218 FR-019/FR-023;
a category's directives do not reach its landing pages. **Rationale**: a landing page is created to be
indexed; its own module owns its SEO fields; adding it would put a fourth entity type, owned by another
module, into `seo`'s store and its storefront read. A landing page can still be a canonical *target* by
path. **Rejected**: inheriting the category's `noindex` (a landing page is a different page with its own
content; spec 218 FR-019 says it is indexable "subject only to the channel's default robots").

## R-13 — Import/export (OQ-4)

**Decision (ruled 2026-12-22)**: define the columns now (`contracts/import-export-columns.md`), ship them in
PR-6 after spec 216 merges. Undo follows 216: the SEO sheet is undoable as a whole, the products file is
not (216 FR-033); a product's Global directive is reset with the neutral values, since 174 refuses
`inherit` at Global. **Rationale**: the issue names bulk; spec 216 ruled the columns out "until
#2689" and said "the sheet can gain the columns additively then". **Rejected**: editing 216's documents
or code before it merges (216 is in progress; a second writer on its adapter would conflict).

## R-14 — Off-state

**Decision**: `seo` off ⇒ the storefront read is `503` at the registration seam and the storefront's
reader answers `null` (today's head); the sitemap is not `seo`'s to serve then (217); the product save's
SEO cells are refused `503` as today; nothing is deleted. **Rationale**: Principle XVII, the same shape
`getSeoMetaOverrides` already has. No new presence check is written by hand.

## R-14a — Cuts after review (Principle IV)

Absolute-address input (R-3); a public alternates-filter export with no consumer; a second partial index
the existing `entity_id` index already serves; a separate admin status route (folded into the existing
`GET`); delete-when-empty in the admin upsert (not today's rule there — left unchanged).

## R-15 — Spike not needed

No assumption needed a throwaway spike: every port and helper named above was read at the measured
commit; the two items not yet in code (217's step, 218's `reachableStorefrontPaths`) are named as PR
dependencies in `plan.md`.
