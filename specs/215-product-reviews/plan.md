# Implementation Plan: Product reviews

**Branch**: `feat/215-product-reviews` (design); implementation branches per PR below | **Date**: 2026-12-17 | **Spec**: [spec.md](./spec.md)
**Input**: Feature specification from `specs/215-product-reviews/spec.md` (issue #2671; build approved
by the owner on 2026-12-17). Revision 2 (2026-12-17): OQ-1 … OQ-6 ruled (OQ-2 and OQ-3 by the owner),
the Omnibus transparency requirement added (US9, FR-090 – FR-095). Revision 3: OQ-7 and OQ-8 ruled on
the owner's behalf (owner informed, no override); no question is open.

## Summary

A new detachable module `product_reviews` (`packages/modules/product_reviews/`,
`@endora-commerce/mod-product-reviews`) owns reviews, abuse reports, per-product × channel × language
rating summaries, review requests and review-request consents. Signed-in customers write one review
per product. A verified-purchase badge is computed at writing from a new `orderReadPort` read (orders
the author may read, not cancelled, not refunded as a whole) minus the returned quantities `returns`
already publishes, stored with the verifying order, and re-evaluated when that order is cancelled,
refunded or returned. Every review shows a verification marker and every reviews section a
per-channel, per-language verification statement (Omnibus). Operators moderate in an admin queue
(approve / reject on a required reason, never on rating / reply / redact / delete, bulk), from product
and customer record tabs, and through ⌘K; redaction keeps no copy of the original anywhere. Every write is a Command with a names-only audit state. Storefront reads
are confined to the resolved channel's review pool and the page language rule; the reference
storefront server-renders a summary and a paginated list on the product page, stars on listing tiles,
and merges `aggregateRating` / `review` into the catalogue's existing `Product` JSON-LD only when
reviews are rendered. Historical reviews arrive through a sixth entity of the import/export centre
backed by `productReviewImportPort` (dry run, idempotent by `source` + `external_id`, Magento 2
mapping documented, `verified_at_source` marks a previous shop's verification). Optional
review-request e-mails go only to customers with a recorded consent (unticked checkout checkbox,
account toggle), are scheduled from `order.status_changed.v1` into database rows swept by a BullMQ job
scheduler, and carry a withdrawal link. Customer anonymisation detaches the author and keeps the
review. The module is off by default and, when off, absent on all four surfaces, the checkout
checkbox included.

Delivery: five pull requests **A → B → (C ∥ D ∥ E)** (research R-26).

## Technical Context

**Language/Version**: TypeScript 5.x strict; Node.js ≥ 22.22.2 (backend); React 19 (admin, storefront)
**Primary Dependencies**: existing stack only — no new runtime, dev or workspace dependency. One new
workspace **module package** (`@endora-commerce/mod-product-reviews`, rendered by `manifests:generate`),
which is a module of the platform, not a library dependency.
**Storage**: PostgreSQL — five `product_reviews`-owned tables (reviews, reports, summaries, requests,
consents) in two module migrations (`init`,
`requests`); no Redis cache; storefront Next Data Cache tags `product_reviews:product:<id>` and
`product_reviews:summaries`; BullMQ (existing Redis) for two job schedulers
**Testing**: Vitest — co-located package tests (`packages/modules/product_reviews/src/**/*.test.ts(x)`),
`backend/test/{contract,integration}/product_reviews/`, `storefront/test/reviews/`, admin tests in the
package (`tsconfig.ui.test.json`), `pnpm --filter '!backend' run test` for packages
**Target Platform**: Linux server (API + worker process), browsers (admin SPA, storefront SSR)
**Project Type**: web application monorepo (backend + admin + storefront + workspace packages)
**Performance Goals**: PDP adds two indexed reads (summary rows of the pool, one page of reviews);
listing adds one batched summary read per page (≤ 60 ids); per-product summary recompute O(reviews of
that product) inside the write
**Constraints**: SSR without JavaScript for list, summary and form (Principle VII); counts, list and
JSON-LD agree (FR-033); module off ⇒ absent (XVII); no personal data in audit state or public reads
**Scale/Scope**: catalogue up to hundreds of thousands of products; reviews per product hundreds to low
thousands; moderation tens to hundreds per day; imports up to tens of thousands of rows

## Constitution Check

*GATE: passed before Phase 0, re-checked after Phase 1 (below). Constitution 4.9.0.*

| # | Principle | Verdict | How this plan complies |
| --- | --- | --- | --- |
| I | Modular architecture (NN) | PASS | A new module owns every table, entity, Command, route, migration, bundle, doc page and test. Cross-module access only through ports (`catalogProductReadPort`, `catalogProductAvailabilityPort`, `customerAccountReadPort`, `orderReadPort`, `returnRefundReadPort`, `templateEmailPort`, `adminNotificationRecordPort`, `salesChannelResolutionPort`) and events (`order.status_changed.v1`, `order.cancelled.v1`, `payment.refunded.v1`, `return.refund.settled.v1`, `customer_account.anonymized.v1`). The returns condition of verified purchase is composed in this module from two owners' published reads (research R-5) — neither `orders` nor `returns` learns about reviews. Consent is this module's own table, not `newsletter`'s (R-28). No cross-module FK; ids held by value. Foreign-module changes are limited and listed below: `orders` (one port method), `returns` (one additive event field), `import_export` (one adapter + one non-binding edge), `contracts` (schemas, cache tags, icons, the returns event type), `storefront`. `catalog` is not changed. Removable: the merge declarations, the import adapter and the storefront surfaces all key on presence. |
| II | API-first | PASS | Every shape is in `contracts/*.md` and lands in `packages/contracts/src/product-reviews.ts` (and `orders.ts`, `storefront-cache-tags.ts`, `errors.ts`) before a route or consumer uses it; all additive. |
| III | TDD (NN) | PASS | `tasks.md` puts a failing test before every implementation task; FR → test traceability table at its end. |
| IV | YAGNI & minimal dependencies | PASS | No new dependency. Deferred with reasons: photos, guests, votes, Q&A, rating search, feeds, webhooks, undo, Redis cache (research R-11, R-16, R-17, R-19). Reply as columns, rate limit as a count query, consent text as versioned code copy (not operator-managed), no generic checkout slot (R-29). The verification statement is a setting because the operator is legally answerable for it (R-27), with built-in defaults. |
| V | TypeScript everywhere | PASS | Zod at every boundary (HTTP, CSV row, event payload read defensively, queue jobs data-less). |
| VI | Naming (NN) | PASS | Module `product_reviews`; tables `product_reviews`, `product_review_reports`, `product_review_rating_summaries`, `product_review_requests`, `product_review_request_consents`; FK `product_review_id`; paths `/api/v1/product-reviews`, `/api/v1/admin/product-reviews`, `/api/v1/me/product-reviews`; migrations scaffolded (`Migration…ProductReviews…`); Commands `product_review.*`. |
| VII | SEO, performance & discoverability | PASS | Summary, first page and form server-rendered; further pages as server-rendered links with the product canonical; `aggregateRating`/`review` merged into the existing `Product` JSON-LD only when shown; no rating on `Organization`; section below the fold with reserved inline-summary height (CLS). |
| VIII | English-only (NN) | PASS | Comments, docs and specs in English; Polish only in bundles, storefront catalogue values, e-mail template defaults and the docs' Polish translation. |
| IX | UI reuse | PASS | Admin: `admin-kit` list page, data table with selection, drawer, confirm dialog, `defineEnumLabels`, record-tab zones. Storefront: existing `ProductCard`, `JsonLd`, server-action form pattern, `url-typed-values`. **New primitive (UX justification)**: `RatingStars` (read-only fractional stars with one accessible label) in `storefront/components/reviews/` and, if `admin-kit` has none, a module-local admin variant — no existing primitive renders a fractional rating, and composing five icons per call site would duplicate the accessible-label logic at every site. |
| X | Scalable queue consumers | PASS | Two BullMQ job schedulers (`product-reviews-maintenance` daily; `product-reviews-requests` every 15 min), data-less, stable scheduler ids, attached through `ctx.worker` (separable entrypoint); rows claimed with `for update skip locked`; handlers idempotent (request row status, summary recompute, erasure under advisory lock). The `order.status_changed.v1` subscriber only inserts a row (producer). Co-location: both are low-volume and run in the existing worker-capable process — stated here per the posture clause. |
| XI | Multi-tenant isolation (NN) | PASS | Classification per research R-3 (`@CustomerScoped` with `organizationId` for reviews, reports, requests; `@CustomerScoped` consents (the person's, no organisation); `@GlobalEntity` summaries). Attribution stamped server-side, equivalence enforced by CHECK. Public read through one named `withSystemScope` reason with an id-free projection. Workers via `enterSystemScope`. No submission path without a customer and organisation; authorless rows only from system Commands (import, erasure). Cross-tenant tests: scoped admin, customer own list, out-of-reach 404 indistinguishable. Organisation merge participation declared. |
| XII | Sales-channel scoping (NN) | PASS | Every storefront read resolves the request channel and fails closed on none; pool = `{request channel}` or the `shared` set, never "all"; product availability asked of `catalogProductAvailabilityPort.filterAvailable` with the request audience. No `sales_channel_*` bridge is involved (a review's channel is a creation fact, not a curated membership — R-7). Cross-channel tests in PR B and C. |
| XIII | Command Bus auditing (NN) | PASS | Every write a Command (contracts/ports-and-events.md §3), including redaction, re-verification and consent grant/withdrawal; audit state names/codes/counts only, `PRODUCT_REVIEW_AUDIT_KEYS`, sentinel tests per Command; the redaction entry holds neither the original nor the new text and no value store keeps the original (research R-15, `audit-state.md` list 2 and §3); events emitted by the Command; erasure carries the kernel grant. No hand-written audit call. |
| XIV | Entity-agnostic extensibility | PASS (n/a) | No field added to another module's entity; reviews are not a custom-field host in v1. |
| XV | Untouched core & overlay | PASS | Delivered in core; an overlay can react to the three events or replace the storefront rendering; additive contract changes only. |
| XVI | Command palette | PASS | Two actions (`open-product-reviews`, `open-reported-product-reviews`), permission-gated, labels and Polish keywords in the module bundles, routes live; palette-coverage test covers both static routes. |
| XVII | Operator-toggleable (NN) | PASS | Activation `product_reviews.enabled`, default off (ruled); routes/workers/subscribers/port through `ctx.*`; storefront and admin resolve presence from the server, the checkout consent checkbox and account toggle included; import entity filtered by owners; `returns` absent degrades verification without failing (R-5); non-destructive off; off-state tests in every PR and a consolidated one (FR-080). |

**Gate result: PASS. No violation; Complexity Tracking is empty.**

## Design overview

### Module package (`packages/modules/product_reviews/`)

| Concern | Where | PR |
| --- | --- | --- |
| Manifest | `src/manifest.ts` — research R-2, contracts/admin-surfaces.md §1, data-model §6 | A (B, C, E add settings, permissions, actions, codes) |
| Entities | `src/backend/entities/{product-review,product-review-report,product-review-rating-summary,product-review-request,product-review-request-consent}.entity.ts` | A (requests, consents: E) |
| Migrations | `src/migrations/<stamp>_product_reviews_init.ts`, `<stamp>_product_reviews_requests.ts` (scaffolded) | A, E |
| Composition | `src/backend/index.ts` — one delimited section per area (own services, routes, subscribers, workers, ports, merge, erasure, revalidation), the `forms` layout | A… |
| Audit state | `src/backend/commands/product-review-audit-state.ts` (`PRODUCT_REVIEW_AUDIT_KEYS`) | A |
| Commands | `src/backend/commands/*.command.ts` (one file per family: submission, moderation, reply, reports, import, erasure, merge, requests) | A–E |
| Summaries | `src/backend/services/rating-summary.service.ts` (recompute one product on a given EM under the advisory lock; pool read) | A (service), B (callers) |
| Pools / settings | `src/backend/services/review-scope.ts` (channel → pool ids, language rule, page size, policy, mode) | B |
| Moderation rules | `src/backend/services/moderation-rules.ts` (blocked terms, URL detection, auto-approve decision) — pure | B |
| Public read | `src/backend/services/public-review-read.service.ts` (`withSystemScope` reason constant, projection) | B |
| Author service | `src/backend/services/author-review.service.ts` (eligibility, rate limit) | B |
| Verification | `src/backend/services/purchase-verification.service.ts` (R-5 composition of `orderReadPort` + `returnRefundReadPort`), `src/backend/commands/review-reverify.command.ts`, the three re-verification subscribers | B |
| Redaction | `src/backend/commands/review-redaction.command.ts` | B |
| Consent | `src/backend/entities/product-review-request-consent.entity.ts`, `src/backend/commands/review-request-consent.command.ts`, consent routes | E |
| Admin service | `src/backend/services/admin-review.service.ts` | B |
| Routes | `src/backend/routes.public.ts`, `routes.customer.ts`, `routes.admin.ts` | B (reports: C; requests: E) |
| Notifications | `src/backend/services/pending-notifier.ts` | B |
| Revalidation | `productReviewsStorefrontRevalidator` (`StorefrontRevalidator`) + own-event subscriptions | B |
| Erasure | `src/backend/services/review-erasure.service.ts` + subscription + `erasureActions` | A |
| Maintenance | `src/backend/workers/product-reviews-maintenance.ts` (erasure reconcile, summary drift repair; verification re-check added in B) | A, B |
| Merge | `src/backend/merge/organization-merge-participant.ts` + `product_review.merge_reassign` | A |
| Import port | `src/backend/services/review-import.service.ts`, `providePort('productReviewImportPort', …)` | D |
| Requests | `src/backend/services/review-request.service.ts`, `src/backend/workers/product-reviews-requests.ts`, e-mail defaults contribution hook | E |
| Admin UI | `src/admin/index.ts`, `src/admin/pages/{ProductReviewsPage,ReportedReviewsPage}.tsx`, `src/admin/components/{ReviewDrawer,RatingStars,ProductReviewsTab,CustomerReviewsTab}.tsx`, `src/admin/api/product-reviews-client.ts`, `src/admin/lib/labels.ts` | B |
| Bundles | `i18n/en.json`, `i18n/pl.json` | A… |
| Docs | `docs/product-reviews.md`, `docs/product-reviews/import.md` (Magento mapping) + Polish under `docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/` with translation-cache pins | A (overview), B–E extend |

### Foreign-module changes (the complete list)

| Package | Change | PR |
| --- | --- | --- |
| `@endora-commerce/contracts` | `product-reviews.ts` (schemas, events, port types), `errors.ts`, `storefront-cache-tags.ts`, `orders.ts` (one method, `OrderProductPurchase`), `returns.ts` (`RETURN_REFUND_SETTLED_EVENT`, `ReturnRefundSettledEventV1`), `admin-actions.ts` (`Star`, `Flag` if absent) | A–E |
| `@endora-commerce/mod-orders` | `listPurchasesOfProductForCustomer` implementation + tests | B |
| `@endora-commerce/mod-returns` | `return.refund.settled.v1` payload gains `orderId` (additive) + test | B |
| `@endora-commerce/mod-import-export` | `product-reviews.adapter.ts`, service wiring, manifest non-binding edge, bundle label | D |
| `admin` | `src/lib/admin-actions/icon-map.ts` (icons) | B |
| `storefront` | `lib/api/product-reviews.ts`, `components/reviews/*`, `lib/seo/product-reviews-json-ld.ts`, PDP page, listing pages, `ProductCard`, account pages and layout entry, consent withdrawal page, the presence-gated `ReviewRequestConsentField` mounted in `app/(commerce)/checkout/page.tsx` and its post-placement consent call (research R-29, OQ-8), `lib/i18n/messages/reviews.ts` | C, E |
| `backend` | generated registries; `backend/test/{contract,integration}/product_reviews/`; `test/helpers/package-entities.ts`; error-code routing ledgers | A… |

### Generated artefacts (every PR that changes their inputs)

`pnpm --filter backend run composer:generate` (entities / migrations registries, manifest index,
composition, `admin/src/modules.generated.ts`, docs sidebar + module map), `pnpm --filter backend run
manifests:generate` + `pnpm install --lockfile-only` (package manifest, README, peers), the OpenAPI
baseline if the repository's contract test asks for it, and the `check:*` ledgers the checks name.
Never edited by hand.

### Changesets (lockstep `fixed` group; `minor` in `0.x`)

| PR | Packages |
| --- | --- |
| A | `@endora-commerce/mod-product-reviews` (new), `@endora-commerce/contracts` |
| B | `mod-product-reviews`, `contracts`, `mod-orders`, `mod-returns` |
| C | `mod-product-reviews`, `contracts` (if schemas change); storefront is an application (no changeset) |
| D | `mod-product-reviews`, `contracts`, `mod-import-export` |
| E | `mod-product-reviews`, `contracts` |

Each written for the consumer (`release-intent.md`). PR A's changeset carries the upgrade-note text:
the module is new, installed off, and appears on the platform modules screen; instances that compose
modules as packages add `@endora-commerce/mod-product-reviews` and run `module:install
product_reviews`. The release pull request moves it into `docs/docs/upgrading-an-instance/<version>.md`
(EN + PL). PR C's adds the note for owners of a custom storefront (the public API and the JSON-LD
merge they must do themselves to get rich results).

## Project Structure

### Documentation (this feature)

```text
specs/215-product-reviews/
├── spec.md
├── plan.md                    # this file
├── research.md                # R-1 … R-29 (R-5a)
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── storefront-api.md
│   ├── admin-api.md
│   ├── ports-and-events.md
│   ├── admin-surfaces.md
│   ├── storefront-rendering.md
│   └── import-csv.md
├── checklists/requirements.md
└── tasks.md
```

### Source Code (repository root)

```text
packages/modules/product_reviews/
├── src/
│   ├── manifest.ts
│   ├── backend/{index.ts, entities/, commands/, services/, workers/, merge/, routes.*.ts}
│   ├── admin/{index.ts, pages/, components/, api/, lib/}
│   └── migrations/
├── i18n/{en,pl}.json
└── docs/{product-reviews.md, product-reviews/import.md}
packages/contracts/src/product-reviews.ts (+ errors.ts, orders.ts, storefront-cache-tags.ts, admin-actions.ts)
packages/modules/orders/src/backend/… (one read)
packages/modules/returns/src/backend/services/return-settlement-service.ts (one payload field)
packages/modules/import_export/src/backend/services/adapters/product-reviews.adapter.ts
storefront/{lib/api/product-reviews.ts, lib/seo/product-reviews-json-ld.ts, components/reviews/,
            app/(catalog)/p/[slug]/page.tsx, app/(account)/reviews/, app/reviews/consent/withdraw/,
            app/(commerce)/checkout/page.tsx (one presence-gated section + one call)}
backend/test/{contract,integration}/product_reviews/
```

**Structure Decision**: one new module package beside the others under `packages/modules/`, tests
co-located (`specs/106-module-owned-tests/`), harness-dependent tests under `backend/test/`.

## Post-design Constitution re-check

Re-read after data-model and contracts (revision 2 included): no table without an owner, no FK across
modules, no module reading another's tables (verification composes two published reads; consent is
own), no route without a permission or a customer guard, no audit state with a list-2 field (the
redaction entry included), no storefront surface without a presence condition (the checkout checkbox
included), no new dependency. The one storefront change outside reviews' own files — a presence-gated
section in the checkout page — follows the checkout's existing pattern for optional modules and is
ruled under OQ-8, and the generic checkout slot that will host it is #2681. **PASS.**

## Complexity Tracking

Empty — no principle is violated and no new dependency is introduced.

## Handoff to `endora-commerce-dev`

Start with `tasks.md` PR A. Read the routed documents named in the tasks' standing rules before each
kind of task. Every question is ruled and no task carries an `[OQ-n]` tag. Do not start PR C, D or E before PR B
is merged. Things easy to get wrong: never resolve `returnRefundReadPort` without asking presence
first and never catch its refusal; re-verification never touches the moderation status; the redaction
Command must not write the old text anywhere, including a log line; the checkout consent call runs
after the placement, and its failure is logged and swallowed; the default verification statement is
composed from `PRODUCT_REVIEW_VERIFICATION_RULE`, never written as free prose.
