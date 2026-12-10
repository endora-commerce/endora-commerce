# Implementation Plan: Quote line editing for the sales representative's offer

**Branch**: `feat/208-quote-line-editing` | **Date**: 2026-12-10 | **Spec**: [spec.md](./spec.md)
**Input**: `specs/208-quote-line-editing/spec.md`, clarified (session 2026-12-10, Q-1 … Q-9).
**Measured against**: `origin/master` `6f182daa57`. Every cited file was read there. In-flight
branches were measured the same day (research R-14).

## Summary

Six capabilities on the admin quote screens, delivered by three owning modules plus the admin kit:

1. **Representative description.** A new column `quote_request_items.line_description` (≤ 2000)
   carries a rep's description. It is separate from the customer's `lineNote`, written only by the
   two admin commands, and carried by pairing like the note. It appears in the admin read view, the
   customer reply (allow-list) and the storefront offer. In the PDF it is a new line value: in the
   built-in layout's detail row, and added to every stored quote template by a `document_templates`
   data migration.
2. **Separators.** A new table `quote_request_separators` holds `(group, lineIndex, ordinal, title)`.
   Because separators are not lines, conversion, totals, share refusal, ports, webhooks and events stay
   correct by construction. A pure placement planner keeps them in place when an unaware writer (the
   customer's draft edit) rewrites lines. Separators appear in revisions (new snapshot column) and in
   history (new change kinds). The admin, storefront and PDF show them; in the PDF they are generic
   "dividers" that field-grouped templates drop.
3. **Line identification.** Thumbnail, product code, operator-chosen attribute columns and a link
   come from a quote-scoped "line catalogue" read assembled from catalogue ports at display time
   (no snapshot), plus a new gallery port method for the primary image.
4. **Picker.** The kit's product browser gains opt-in quantities, a selection view, attribute filters
   and "already on the quote but selectable". The filter is served by a new `filter[attr.<key>]` on
   the SQL admin product list and a GIN index.
5. **Accessories.** A new catalogue link kind `accessory` is kept outside the published three-member
   `ProductLinkKind`, so no storefront read can return it. It has a dedicated port method and a quote
   suggestion route and panel.
6. **Per-kind summary.** Computed client-side from per-line kind values, with exact money helpers.

Two store-wide settings live on the generic Settings screen, with a read-only resolver panel. No new
dependency.

## Technical Context

**Language/Version**: TypeScript 5.x strict, Node ≥ 22.22.2 (repo baseline)
**Primary Dependencies**: existing only. Zod, MikroORM, Fastify, React 19, `@dnd-kit` (already behind
`LineGroupsEditor`), pdfmake (behind `document_templates`), the platform settings reader, catalogue
ports (`catalogProductReadPort`, `catalogAttributeReadPort`, `galleryService`). **No new dependency.**
**Storage**: PostgreSQL. `quote_requests`: one migration (column + table + revision column).
`catalog`: two (link-kind check, GIN index). `document_templates`: one data migration. Settings: two
manifest entries, no table.
**Testing**: Vitest.
- Module co-located `*.test.ts`, run with `pnpm --filter <pkg> exec vitest run <path>`.
- `backend/test/{contract,integration}/…` [PG], run with
  `pnpm --filter backend exec vitest run <path>` against `pnpm run dev:infra:test`.
- Admin: `admin/test/modules/…`, `admin/test/kit/…`.
- Storefront: `storefront/test/…`.
- Targeted runs only (`specs/conventions/backend-test-suite.md`). D-198: CI does not run [PG] suites on
  a PR, so the builder runs them locally and reports which ran.

**Target Platform**: backend API, admin SPA, storefront (Next.js SSR).
**Project Type**: modular monorepo. Owning modules: `quote_requests`, `catalog`, `document_templates`;
shared packages `@endora-commerce/contracts` and `@endora-commerce/admin-kit`.
**Performance Goals**:
- Line catalogue: one batched read per screen (≤ 200 lines → 4 port calls + 1 gallery call).
- Summary: O(n) client pass.
- Picker filter: index-served containment on `products.attribute_values` (GIN `jsonb_path_ops`), within
  the < 200 ms p95 search target at 10^5 products. T026 measures with `explain analyze` on a seeded
  50k-product dataset and records the plan in the PR.

**Constraints**:
- FR-024/025: no published port, hook data, webhook or event shape changes (R-2).
- D-302: `ProductLinkKind` unchanged (R-5).
- Audit state carries counts only (audit-state list 2).
- Orders, price lists and the picker's other callers stay unchanged (R-9).
- Module off ⇒ every new quote route, setting row and admin surface is absent (XVII).

**Scale/Scope**: ≤ 200 lines and ≤ 100 separators per quote; 2 settings; 4 migrations; ~10 new admin
files; 4 contracts files; en + pl copy; docs for `quote_requests` and `catalog`.

## Constitution Check

*Gate before Phase 0; re-checked after Phase 1.*

| Principle | Verdict | How |
| --- | --- | --- |
| I. Modular architecture (NN) | Pass | Each module writes its own tables. `quote_requests` reads the catalogue through published ports only: `catalogProductReadPort` (+ new `listAccessoryLinksBySourceIds`), `catalogAttributeReadPort`, `galleryService` (+ new `primaryImageUrls`). `document_templates` rewrites only its own rows (R-12, precedent `20261107T110328`). No new FK across modules, so no `dependencies` change. |
| II. API-first | Pass | Every shape is in `CT/quote-requests.ts`, `CT/line-groups.ts`, `CT/catalog.ts` and `CT/document-templates.ts` first (Block A, C1, E1 start with the contract). All additive; see `contracts/*.md`. |
| III. TDD (NN) | Pass | Every task block starts with a failing test, and tasks.md § *FR → test map* names a test per FR. |
| IV. YAGNI / dependencies | Pass | No dependency. One new generic concept (`DocumentItemDivider`) because the alternative leaks quote meaning into `document_templates` (XIV). One new index, justified by the scale target. |
| V/VI. TypeScript, naming (NN) | Pass | Setting codes follow `settingCodeRe`. Tables and columns are snake_case; identifiers camelCase; migration class tails start with the module segment (scaffolder). `check:naming` is in Block I. |
| VII. SEO / storefront | Pass | The offer page stays a Server Component; separators and the description are server-rendered rows. |
| VIII. English (NN) | Pass | Code, docs and commits in English; Polish only in `pl` bundles and Polish docs. |
| IX. UI reuse | Pass | Extends `ProductBrowserDialog` and `LineGroupsEditor` with opt-in props. Reuses `Table`, `RowActionMenu`, `FormField`, `toAbsoluteAssetUrl`, `defineEnumLabels`. No forked picker. |
| X. Queue consumers | N/A | No background work. The template rewrite is a migration (bounded rows). |
| XI. Multi-tenant isolation (NN) | Pass | `QuoteRequestSeparator` is `@TransitivelyScoped('QuoteRequest', …)` like groups, read only after the scoped quote load. The quote-scoped line catalogue reads after `findVisibleForAdmin`. The free-id POST routes need `catalog:read` (global catalogue data, no tenant data). |
| XII. Sales-channel scoping (NN) | Pass | Settings are store-wide by owner answer Q-9 and read through the module's global `setting()`. Thumbnails use the quote's own channel. The picker's Global-value filter is admin-side, where there is no request channel (R-8). |
| XIII. Command Bus auditing (NN) | Pass | Descriptions and separators go through `quote_request.modify` / `create_on_behalf` (existing Commands), with `separatorCount` / `lineDescriptionCount` in state and sentinel tests. Accessory links use the existing `product_link.*` Commands. Settings use the generic settings Command. The template rewrite is a migration, as its precedent. `patchDraft` stays hand-audited as today, with no new values. |
| XIV. Extensibility | Pass | The description is a first-class column (R-1). The PDF divider is entity-agnostic. Kinds and columns are operator data (FR-032). |
| XV. Untouched core / overlay | Pass | Core changes by owners; no deployment-specific attribute in code or defaults. |
| XVI. Command palette | Pass | No new admin page. The quote and product screens are already reachable. |
| XVII. Operator-toggleable modules (NN) | Pass | New routes register inside `quote_requests`' `defineModuleRoutes`. Settings rows and the `settings.setting.after` contribution vanish with the module. The off-state test is extended (T039), and the catalogue accessory kind stays editable with quotes off. |

**Performance flag (constitution § Performance & Scale Targets)**: the picker filter at 10^5 products
depends on the new GIN index. Without it, the measured storefront-style predicate is a sequential scan.
T026 records `explain analyze` evidence. No other target is at risk.

**Gate verdict (pre-research)**: pass. **Post-design re-check**: pass. Complexity Tracking has two entries.

## Project Structure

### Documentation (this feature)

```text
specs/208-quote-line-editing/
├── spec.md                 # product-owner; clarified
├── plan.md                 # this file
├── research.md             # R-1 … R-14
├── data-model.md           # 4 migrations, settings, audit keys
├── contracts/
│   ├── quote-line-api.md   # admin/customer HTTP, history kinds, line catalogue, suggestions
│   ├── catalog.md          # accessory kind, gallery port, admin list attribute filter
│   ├── document.md         # PDF value, dividers, template rewrite
│   └── admin-ui.md         # files, screens, storefront, copy keys
├── quickstart.md
├── checklists/requirements.md
└── tasks.md
```

### Source Code (repository root)

```text
packages/contracts/src/
├── quote-requests.ts          # lineDescription, separators, history kinds, line-catalog + suggestions schemas, document data
├── line-groups.ts             # QUOTE_SEPARATORS_MAX, separatorInputSchema, interleaveSeparators
├── catalog.ts                 # adminProductLinkKindSchema, CatalogAccessoryLinkRow, port methods, list filter
└── document-templates.ts      # documentItemDividerSchema

packages/modules/quote_requests/
├── src/migrations/<stamp>_quote_requests_quote_line_description_and_separators.ts
├── src/backend/entities/{quote-request-item,quote-request-separator (new),quote-request-revision}.entity.ts
├── src/backend/services/separator-placement.ts (new) · line-catalog.ts (new) · line-attribute-values.ts (new, extracted)
├── src/backend/services/{line-order,customer-projection,rfq-service,rfq-admin-service,rfq-revision-service,quote-request-audit-state}.ts
├── src/backend/services/history/history-diff.ts
├── src/backend/commands/quote-request-admin-commands.ts      # modify, create_on_behalf
├── src/backend/routes.admin.ts                                # line-catalog ×2, accessory-suggestions
├── src/backend/document/{quote-lines,data-builder,built-in-layout,texts,sample}.ts
├── src/manifest.ts                                            # 2 settings
├── src/admin/lines/* (new) · src/admin/zones/AttributeSettingPreview.tsx (new) · src/admin/index.ts
├── src/admin/pages/{RfqDetail,RfqCreatePage,RfqHistory}.tsx   # wiring only
├── i18n/{en,pl}.json · docs/quote_requests.md

packages/modules/catalog/
├── src/migrations/<stamp>_catalog_product_link_accessory_kind.ts · <stamp>_catalog_products_attribute_values_gin.ts
├── src/backend/entities/product-link.entity.ts
├── src/backend/services/{product-link.service,catalog-product-read.service,catalog-admin.service,gallery*}.ts
├── src/backend/routes.admin.ts                                # list filter; links accept accessory
├── src/admin/pages/ProductEditor.tsx · i18n/{en,pl}.json · docs/catalog.md

packages/modules/document_templates/
├── src/migrations/<stamp>_document_templates_quote_line_description_detail.ts
├── src/backend/registry/document-type-registry.ts · src/backend/rendering/items-table.ts
└── src/admin/blocks/items-table/canvas.tsx

packages/admin-kit/src/components/
├── product-browser/{ProductBrowserDialog.tsx,product-browser-api.ts,types.ts,selectability.ts,AttributeFilterBar.tsx (new)}
└── line-groups/LineGroupsEditor.tsx                           # isSpanning

storefront/
├── lib/api/rfq.ts · lib/i18n/messages/account.ts
├── components/line-groups/GroupedLineRows.tsx · components/rfq/RfqDraftView.tsx
└── app/(account)/quote-requests/[id]/page.tsx

backend/src/db/migrations-registry.generated.ts (+ entity registry)   # composer:generate
.changeset/208-*.md                                                    # contracts, admin-kit, catalog, quote_requests, document_templates
```

**Structure Decision**: extend the three owning modules and the two shared packages. No new module.
A new module (e.g. `quote_line_extras`) would split one aggregate's writes across two owners, and
the line rewrite happens inside one row lock.

## Sequencing against in-flight work

Full table in research R-14. Operational summary:

| Block | Touches 202 files? | Rule |
| --- | --- | --- |
| A contracts + quote schema | `CT/quote-requests.ts` (different regions) | land any time |
| B quote backend | `quote-request-admin-commands.ts`, `rfq-service.ts`, `rfq-admin-service.ts` (different functions) | land any time; rebase textually |
| C1 catalog backend | phases 9 and 11: `product-link.service.ts`, `routes.admin.ts`, `CT/catalog.ts` | phases 9 and 11 **after #2388 merges**; phase 10 (gallery port; no 202 file) any time |
| D quote catalogue reads, settings, suggestions | `QR/backend/index.ts`, `routes.admin.ts` | after A and C1 phase 10 (phase 13 needs `primaryImageUrls`); phase 14 after C1 phase 9; T038 after #2388 |
| E PDF | none | phases 16–17 any time; phase 18 after A and T031 (which edits `data-builder.ts` first) |
| F storefront | none | after B |
| G kit picker | `ProductBrowserDialog.tsx`, `product-browser-api.ts`, `types.ts` | **after #2388 merges** |
| H admin quote UI | `RfqDetail.tsx`, `RfqCreatePage.tsx` | **after #2388 merges**, after B, D, G |
| C2 product editor | `ProductEditor.tsx` (not in 202) | after C1 |
| I docs, changesets, checks | — | last |

203 and 207 impose no order. 206: new quote copy goes in the module bundle, and kit copy is appended
to the end of its key family in `core`.

## Complexity Tracking

| Addition | Why needed | Simpler alternative rejected because |
| --- | --- | --- |
| `DocumentItemDivider` hook in `document_templates` | FR-023 needs heading rows at positions in a generic renderer | Separators as items would be numbered, counted and summed; a quote branch in the core violates XIV (R-11) |
| GIN index on `products.attribute_values` | Picker attribute filter at 10^5 products (constitution performance target) | The storefront predicate scans; Meilisearch lacks drafts, archived products and admin visibility (R-8) |

## Spec holes found (for product-owner; none blocks planning, each has a stated default)

- **H-1 (FR-010).** The catalogue has no variant images (no `variant_id` on any gallery entity). The
  thumbnail is always the product's. Default: product image, which the spec already names as the fallback.
- **H-2 (FR-002, Q-8).** A stored template whose detail row already holds the maximum 8 entries cannot
  receive the description. Default: leave it unchanged and log its id in the migration output.
- **H-3 (FR-023 vs D2 of 159).** A group with only separators is hidden from the customer and the PDF
  (a group shows only when it holds a product line). Default: its separators are hidden there too, so
  the positions differ from the admin, which shows the empty group.
- **H-4 (FR-027 / SC-003).** When any line is unpriced the admin shows no quote net total
  (`quoteTotals` returns `null`). Default: per-kind values sum the priced lines, which equals the
  priced-lines net the read view already shows per section.
- **H-5 (FR-001).** "No admin surface changes the customer's note" is met in the UI. The admin API
  still accepts `lineNote`; narrowing a published input is out of scope.
- **H-6 (FR-011).** Attribute filters use Global values and exclude variant-axis attributes (their
  values live on variants). Default as stated; PO to confirm.

## Risks

- **202 merge timing** gates C1 phases 9 and 11, G and H (most of the UI). If #2388 slips, A, B, C1
  phase 10, D (minus phase 14), E and F still ship value: description, separators and PDF on the read
  side, and the line catalogue API.
- **Template rewrite** touches every operator's stored quote template. The precedent and an
  idempotence test reduce the risk; `version` bump guards concurrent editors.
- **Customer re-anchoring** is the subtle rule. It is pure and table-tested (T007), and integration
  tests cover the customer edit (T013).
- **`LineGroupsEditor` spanning rows** change a kit primitive used by orders. The prop is opt-in, and
  the orders tests stay unmodified.
- **Settings UX**: attribute keys are typed into a `string_list` row. The resolver panel mitigates
  this; the designer may ask for a picker later (a new setting value type is out of scope).

## Handoff

Next: `product-owner` runs `speckit.analyze` against spec.md, plan.md and tasks.md. The PO resolves
or accepts H-1 … H-6 before implementation. Builders follow tasks.md blocks in the order above; review
checkpoints are after the backend blocks (A, B, C1, D, E) and after the UI blocks (C2, F, G, H).
