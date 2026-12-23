---
'@endora-commerce/contracts': minor
---

Per-page robots directives and canonical overrides: the values, their schemas and the one resolver of a page's head. Two new files, reached through the package's subpath exports; nothing existing changes.

- `@endora-commerce/contracts/seo-page-head`: `resolvePageHead(input: PageHeadInput): PageHead`, with `PageHeadInput`, `PageHeadDirectives`, `PageHeadRobots` and `PageHead`. It combines a page's own canonical and alternates with a route's `noindex`, an empty landing page, the listing threshold and the page's directives into its robots, canonical and alternates: a page-level `noindex` carries no canonical and no alternates; otherwise an active override carries the target's address and no alternates; otherwise the page's own canonical with its alternates minus the excluded language versions, and without `x-default` when the channel's default language is excluded. With `directives: null` the answer is the page's own head, unchanged. It imports nothing, so a storefront middleware or a server component can call it.
- `@endora-commerce/contracts/seo-page-head.vectors`: `PAGE_HEAD_VECTORS` and its parts (`PAGE_HEAD_TABLE_VECTORS`, `PAGE_HEAD_LISTING_STATE_VECTORS`, `PAGE_HEAD_SURFACE_VECTORS`, `PAGE_HEAD_ALTERNATES_VECTORS`, `PAGE_HEAD_IDENTITY_VECTORS`), each `{ name, input, expected }`, for a custom storefront's own head tests.
- `@endora-commerce/contracts/seo-page-directives`:
  - `SEO_PAGE_ROBOTS_TOKENS`, `seoPageRobotsTokenSchema`, `SeoPageRobotsToken` — the four *Default robots* spellings.
  - `parseSeoCanonicalOverride(cell)` and `formatSeoCanonicalOverride(value)` over `SeoCanonicalOverride` (`self`, `<entityType>:<uuid>` for `product`, `category` or `cms_page`, or a storefront path kept as written), refusing with a `SeoCanonicalProblem`: `malformed` (an absolute address among them), `unsafe_path`, `has_query`, `protected_path`, `too_long` (over `SEO_CANONICAL_OVERRIDE_MAX_LENGTH`, 2 048). `SeoCanonicalProblem` is marked `@extensible unknown values: show the cell as refused, without a reason.`: a later release may add a problem, so keep a default branch that shows the cell as refused, without a reason.
  - `seoCanonicalInactiveReasonSchema` and `SeoCanonicalInactiveReason`, marked `@extensible unknown values: show the override as not active, without a reason.`: a later release may add a reason, so keep a default branch.
  - `seoDirectiveStatusSchema` / `SeoDirectiveStatus` — an override's state on one channel in one language.
  - `storefrontPageDirectivesSchema`, `storefrontPageDirectivesResponseSchema` and their types — the storefront read of a page's directives, whose members map one to one onto `PageHeadDirectives`.
  - `SEO_PAGE_DIRECTIVES_CHANGED_EVENT` (`seo.page_directives.changed`), `SEO_PAGE_DIRECTIVES_CHANGED_MAX_TARGETS` (1 000) and `seoPageDirectivesChangedEventSchema` — the internal change event.
