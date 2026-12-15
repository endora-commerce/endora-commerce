# Implementation Plan: Quote line editing for the sales representative's offer

**Branch**: `feat/208-quote-line-editing` | **Date**: 2026-12-10 | **Spec**: [spec.md](./spec.md)
**Input**: `specs/208-quote-line-editing/spec.md`, clarified (session 2026-12-10, Q-1 … Q-12).
**Revision 2026-12-10 (b)**: Q-10/Q-12 (variant-level picker filters, one variant for all), Q-11
(attribute picker settings; realised without a new value type by Q-17), analyze findings A-01 … A-20.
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
   the SQL admin product list:
   - product-level attributes match the Global values;
   - variant-level (axis) attributes must all hold on one and the same variant, through a single
     `EXISTS` (Q-10, Q-12);
   - two GIN indexes serve it.
5. **Accessories.** A new catalogue link kind `accessory` is kept outside the published three-member
   `ProductLinkKind`, so no storefront read can return it. It has a dedicated port method and a quote
   suggestion route and panel.
6. **Per-kind summary.** Computed client-side from per-line kind values, with exact money helpers.

Two store-wide settings live on the generic Settings screen. The operator picks attributes there from
a searchable list, never by typing keys (Q-11):
- no new value type (Q-17): the settings stay `string` and `string_list`, and the manifest entry gains
  optional `referenceSource` / `referenceFilter`;
- `settings` renders a value-editing zone `settings.setting.input` for them;
- `catalog` contributes the attribute picker to that zone;
- `quote_requests` validates the writes through the existing `SettingWriteValidator` seam (R-6).

No new dependency.

## Technical Context

**Language/Version**: TypeScript 5.x strict, Node ≥ 22.22.2 (repo baseline)
**Primary Dependencies**: existing only. Zod, MikroORM, Fastify, React 19, `@dnd-kit` (already behind
`LineGroupsEditor`), pdfmake (behind `document_templates`), the platform settings reader, catalogue
ports (`catalogProductReadPort`, `catalogAttributeReadPort`, `galleryService`). **No new dependency.**
**Storage**: PostgreSQL. `quote_requests`: one migration (column + table + revision column).
`catalog`: three (link-kind check, two GIN indexes). `document_templates`: one data migration. `core`
(platform settings): one (two nullable columns). Settings: two manifest entries.
**Testing**: Vitest.
- Module co-located `*.test.ts`, run with `pnpm --filter <pkg> exec vitest run <path>`.
- `backend/test/{contract,integration}/…` [PG], run with
  `pnpm --filter backend exec vitest run <path>` against `pnpm run dev:infra:test`.
- Admin: `admin/test/modules/…`, `admin/test/kit/…`.
- Storefront: `storefront/test/…`.
- Targeted runs only (`specs/conventions/backend-test-suite.md`). D-198: CI does not run [PG] suites on
  a PR, so the builder runs them locally and reports which ran.

**Target Platform**: backend API, admin SPA, storefront (Next.js SSR).
**Project Type**: modular monorepo. Owning modules: `quote_requests`, `catalog`, `document_templates`,
`settings`; the platform's settings kernel; shared packages `@endora-commerce/contracts`,
`@endora-commerce/admin-kit` and `@endora-commerce/mod-i18n` (kit copy).
**Performance Goals**:
- Line catalogue: one batched read per screen (≤ 200 lines → 4 port calls + 1 gallery call).
- Summary: O(n) client pass.
- Picker filter: index-served containment on `products.attribute_values` and, inside one `EXISTS`, on
  `product_variants.variant_attribute_values` (both GIN `jsonb_path_ops`). The target is < 200 ms p95
  at 10^5 products. T034 records `explain (analyze, buffers)` on a seeded dataset of 50k products and
  150k variants for four request shapes. Its bar is no sequential scan of `product_variants`.

**Constraints**:
- FR-024/025: no published port, hook data, webhook or event shape changes (R-2).
- D-302: `ProductLinkKind` is unchanged (R-5). `SettingValueType` is **unchanged** (Q-17). A new member
  would widen the return of the published port `settingsManifestCollectionPort.collect()`
  (`CT/modules.ts` L2741), which `check:release-intent` refuses.
  - The settings change is optional fields only (`referenceSource`, `referenceFilter`). Measured:
    `changed=0 violations=0`.
  - If `check:release-intent` ever reports otherwise, T078 stops for a ruling (N-02).
- Audit state carries counts only (audit-state list 2).
- Orders, price lists and the picker's other callers stay unchanged (R-9).
- Module off ⇒ every new quote route, setting row and admin surface is absent (XVII).

**Scale/Scope**:
- ≤ 200 lines and ≤ 100 separators per quote;
- 2 settings (`string`, `string_list`) with an optional reference source, no new value type (Q-17);
- 6 migrations;
- ~12 new admin files;
- 4 contracts files;
- en + pl copy;
- docs for `quote_requests`, `catalog`, `document_templates` and `settings`.

## Constitution Check

*Gate before Phase 0; re-checked after Phase 1.*

| Principle | Verdict | How |
| --- | --- | --- |
| I. Modular architecture (NN) | Pass | `settings` learns only "a reference to source X". The catalogue picker is `catalog`'s contribution, and the legality rule is `quote_requests`' validator (R-6). Each module writes its own tables. `quote_requests` reads the catalogue through published ports only: `catalogProductReadPort` (+ new `listAccessoryLinksBySourceIds`), `catalogAttributeReadPort`, `galleryService` (+ new `primaryImageUrls`). `document_templates` rewrites only its own rows (R-12, precedent `20261107T110328`). No new FK across modules, so no `dependencies` change. |
| II. API-first | Pass | Every shape is in `CT/quote-requests.ts`, `CT/line-groups.ts`, `CT/catalog.ts`, `CT/document-templates.ts`, `CT/settings.ts` and `CT/admin-contributions.ts` first (Blocks A, S, C1 and E start with the contract). All additive; see `contracts/*.md`. |
| III. TDD (NN) | Pass | Every task block starts with a failing test, and tasks.md § *FR → test map* names a test per FR. |
| IV. YAGNI / dependencies | Pass | No dependency. One new generic concept (`DocumentItemDivider`) because the alternative leaks quote meaning into `document_templates` (XIV). Two new indexes, justified by the scale target. Two optional manifest fields and one zone for the Q-11 picker; no new value type (Q-17). |
| V/VI. TypeScript, naming (NN) | Pass | Setting codes follow `settingCodeRe`. Tables and columns are snake_case; identifiers camelCase; migration class tails start with the module segment (scaffolder). `check:naming` is in Block I. |
| VII. SEO / storefront | Pass | The offer page stays a Server Component; separators and the description are server-rendered rows. |
| VIII. English (NN) | Pass | Code, docs and commits in English; Polish only in `pl` bundles and Polish docs. |
| IX. UI reuse | Pass | Extends `ProductBrowserDialog` and `LineGroupsEditor` with opt-in props. Reuses `Table`, `RowActionMenu`, `FormField`, `toAbsoluteAssetUrl`, `defineEnumLabels`. No forked picker. |
| X. Queue consumers | N/A | No background work. The template rewrite is a migration (bounded rows). |
| XI. Multi-tenant isolation (NN) | Pass | `QuoteRequestSeparator` is `@TransitivelyScoped('QuoteRequest', …)` like groups, read only after the scoped quote load. The quote-scoped line catalogue reads after `findVisibleForAdmin`. The free-id POST routes need `catalog:read` (global catalogue data, no tenant data). |
| XII. Sales-channel scoping (NN) | Pass | Settings are store-wide by owner answer Q-9 and read through the module's global `setting()`. Thumbnails use the quote's own channel. The picker's Global-value filter is admin-side, where there is no request channel (R-8). |
| XIII. Command Bus auditing (NN) | Pass | Settings writes of the new types go through the generic settings Command and are audited once (T022). Descriptions and separators go through `quote_request.modify` / `create_on_behalf` (existing Commands), with `separatorCount` / `lineDescriptionCount` in state and sentinel tests. Accessory links use the existing `product_link.*` Commands. Settings use the generic settings Command. The template rewrite is a migration, as its precedent. `patchDraft` stays hand-audited as today, with no new values. |
| XIV. Extensibility | Pass | The description is a first-class column (R-1). The PDF divider is entity-agnostic. Kinds and columns are operator data (FR-032). |
| XV. Untouched core / overlay | Pass | Core changes by owners; no deployment-specific attribute in code or defaults. |
| XVI. Command palette | Pass | No new admin page. The quote and product screens are already reachable. |
| XVII. Operator-toggleable modules (NN) | Pass | New routes register inside `quote_requests`' `defineModuleRoutes`. Settings rows and the validator vanish with the module. The off-state test is extended (T046), and the catalogue accessory kind stays editable with quotes off. The attribute picker vanishes with `catalog`, and the settings rows then fall back to a read-only count (T024). |

**Performance flag (constitution § Performance & Scale Targets)**: the picker filter at 10^5 products
depends on the two GIN indexes. The variant `EXISTS` is the new risk (R-8). T034 records the evidence
and stops the block if the bar is missed. No other target is at risk.

**Gate verdict (pre-research)**: pass. **Post-design re-check**: pass. Complexity Tracking has two entries.

## Project Structure

### Documentation (this feature)

```text
specs/208-quote-line-editing/
├── spec.md                 # product-owner; clarified
├── plan.md                 # this file
├── research.md             # R-1 … R-14
├── data-model.md           # 6 migrations, settings, platform settings schema, audit keys
├── contracts/
│   ├── quote-line-api.md   # admin/customer HTTP, history kinds, line catalogue, suggestions
│   ├── catalog.md          # accessory kind, gallery port, admin list attribute filter, attribute picker zone
│   ├── document.md         # PDF value, dividers, template rewrite
│   └── admin-ui.md         # files, settings input zone, screens, storefront, copy keys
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
├── document-templates.ts      # documentItemDividerSchema
├── settings.ts                # optional referenceSource / referenceFilter (no new value type, Q-17)
└── admin-contributions.ts     # zone 'settings.setting.input' + SettingsSettingInputZoneProps

packages/platform/src/
├── migrations/<stamp>_core_settings_reference_source.ts
└── kernel/settings/{setting.entity,manifest-reconciler}.ts

packages/modules/settings/
├── src/admin/components/SettingRowEditor.tsx                  # zone mount + read-only fallback; parseValue
├── src/backend/services/settings-admin.service.ts · i18n/{en,pl}.json · docs/settings/index.md

packages/modules/quote_requests/
├── src/migrations/<stamp>_quote_requests_quote_line_description_and_separators.ts
├── src/backend/entities/{quote-request-item,quote-request-separator (new),quote-request-revision}.entity.ts
├── src/backend/services/separator-placement.ts (new) · line-catalog.ts (new) · line-attribute-values.ts (new, extracted)
├── src/backend/services/{line-order,customer-projection,rfq-service,rfq-admin-service,rfq-revision-service,quote-request-audit-state}.ts
├── src/backend/services/history/history-diff.ts
├── src/backend/commands/quote-request-admin-commands.ts      # modify, create_on_behalf
├── src/backend/routes.admin.ts                                # line-catalog ×2, accessory-suggestions
├── src/backend/document/{quote-lines,data-builder,built-in-layout,texts,sample}.ts
├── src/manifest.ts                                            # 2 settings (string_list, string; referenceSource)
├── src/backend/services/line-settings-validator.ts (new)      # SettingWriteValidator for both codes
├── src/admin/lines/* (new)
├── src/admin/pages/{RfqDetail,RfqCreatePage,RfqHistory}.tsx   # wiring only
├── i18n/{en,pl}.json · docs/quote_requests.md

packages/modules/catalog/
├── src/migrations/<stamp>_catalog_product_link_accessory_kind.ts · <stamp>_catalog_products_attribute_values_gin.ts · <stamp>_catalog_product_variants_attribute_values_gin.ts
├── src/admin/zones/AttributeReferenceInput.tsx (new) · src/admin/index.ts   # settings.setting.input contribution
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
├── components/line-groups/GroupedLineRows.tsx
└── app/(account)/quote-requests/[id]/page.tsx

backend/src/db/migrations-registry.generated.ts (+ entity registry)   # composer:generate
.changeset/208-*.md                                                    # contracts, platform, settings, admin-kit, mod-i18n, catalog, quote_requests, document_templates
```

**Structure Decision**: extend the three owning modules and the two shared packages. No new module.
A new module (e.g. `quote_line_extras`) would split one aggregate's writes across two owners, and
the line rewrite happens inside one row lock.

## Sequencing against in-flight work

Full table in research R-14. Operational summary:

| Block | Touches 202 files? | Rule |
| --- | --- | --- |
| A contracts + quote schema (+ T009 extraction) | `CT/quote-requests.ts` (different regions) | land any time |
| B quote backend | `quote-request-admin-commands.ts`, `rfq-service.ts`, `rfq-admin-service.ts` (different functions) | land any time; rebase textually |
| R platform reference settings + attribute picker | `CT/admin-contributions.ts` (different members) | **no #2388 gate**; land any time. 203 edits the same `CT/settings.ts` manifest object and `CT/admin-contributions.ts` (R-14): the second to land rebases |
| C1 catalog backend | phases 13 and 15: `product-link.service.ts`, `routes.admin.ts`, `CT/catalog.ts`, `catalog-admin.service.ts` | phases 13 and 15 **after #2388 merges**; phase 14 (gallery port; no 202 file) any time |
| D1 quote settings | none | after A and R phase 10 |
| D2 line catalogue, suggestions, off-state | `QR/backend/index.ts`, `routes.admin.ts` | phase 17 after D1 and C1 phase 14; phase 18 after C1 phase 13 **and #2388** (T045 is unconditional) |
| E PDF | none | phases 20–21 any time; phase 22 after A (T009 is in A now) |
| F storefront | none | after B |
| G kit picker | `ProductBrowserDialog.tsx`, `product-browser-api.ts`, `types.ts` | **after #2388 merges** |
| H1 / H2 / H3 admin quote UI | `RfqDetail.tsx`, `RfqCreatePage.tsx` | **after #2388 merges**; H1 after B, D2 phase 17 and G; H2 and H3 after H1 and D2 phase 18, in parallel |
| C2 product editor | `ProductEditor.tsx` (not in 202) | after C1 phase 13 and R phase 12 |
| I docs, changesets, checks | — | last |

**#2388 dependency of the new pieces:** none for the settings picker (Block R, D1). It reads
`/attributes` and writes settings, and 202 changes neither. The variant-level list filter (C1 phase 15)
stays behind #2388, because it edits `catalog-admin.service.ts` and `routes.admin.ts`, which 202
rewrites, and because FR-015 needs 202's rules inside the same query.

203 and 207 impose no order. 206: new quote copy goes in the module bundle, and kit copy is appended
to the end of its key family in `core`.

## Delivery — branches and pull requests

Precedent: spec 206 shipped as one PR per work package. Each PR below is green on its own, carries its
own changesets and docs (the T076/T077 slice for what it ships), runs T078 on its own filters, and
keeps the module off-state green for what it adds.

| # | Branch | Base | Blocks (tasks) | Merge order |
| --- | --- | --- | --- | --- |
| 0 | `feat/208-quote-line-editing` (this spec branch) | `master` | spec docs only: `specs/208-quote-line-editing/**`, `AGENTS.md` appendix, `.specify/feature.json` | 1st |
| 1 | `feat/208-a-quote-lines-backend` | `master` (after PR 0) | A + B + E + F (T001–T020, T047–T057) — the MVP | 2nd, either order with PR 2 |
| 2 | `feat/208-r-reference-settings` | `master` (after PR 0) | R + D1 (T021–T027, T036–T038) | 2nd, either order with PR 1 |
| 3 | `feat/208-c-line-catalogue` | `master` (after PRs 1 and 2) | C1 phase 14 + D2 phase 17 (T031–T032, T039–T042), plus T046's line-catalogue route cases | 3rd |
| 4 | `feat/208-c-accessories-filter` | `master` (after #2388 and PRs 2 and 3) | C1 phases 13 and 15 + D2 phases 18–19 + C2 (T028–T030, T033–T035, T043–T046, T074–T075) | 4th, either order with PR 5 |
| 5 | `feat/208-g-picker-kit` | `master` (after #2388) | G (T058–T063) | 4th, either order with PR 4 |
| 6 | `feat/208-h1-quote-lines-ui` | `master` (after PRs 1, 3, 4 and 5) | H1 (T064–T068) | 5th |
| 7 | `feat/208-h2-modify-tab` | `master` (after PR 6) | H2 (T069–T071) | 6th, either order with PR 8 |
| 8 | `feat/208-h3-create-screen` | `master` (after PR 6) | H3 (T072–T073) | 6th, either order with PR 7 |

**Decisions.**
- **The spec rides alone, first (PR 0).** It is reviewable in minutes, and every builder PR then cites
  merged documents. PR 2 does not depend on PR 1, so neither of them is the natural carrier of the
  spec. [Rejected: spec docs in PR 1, which would make PR 2 either wait for PR 1 or carry a second copy
  of the docs.]
- **Builders branch off `origin/master` once PR 0 has merged, never off each other.** Stacked branches
  were rejected: each dependency above is a merge-order rule, not a code stack, and stacking would put
  one PR's review state into another's diff. A builder that must start before PR 0 merges branches off
  this spec branch's tip and rebases onto `master` before opening its PR; the spec files are
  identical, so the rebase is empty for them.
- **Block R ships with D1 (PR 2), not alone.** R adds a platform type that nothing in the platform uses
  until D1 declares the two settings, so the PR shows the type working end to end. If R overruns, its
  R1/R2 split (tasks.md, N-01) stays on that one branch.
- **D1 needs nothing from PR 1.** The "A" dependency in the tasks table is file order inside stream Q.
  PRs 1 and 2 both touch `QR/i18n/*` and `QR/backend/index.ts` textually; whichever merges second
  rebases.
- **#2388 splits the delivery.** PRs 0–3 can all land before it. PRs 4–8 start only after it merges.
- **H is three PRs.** H1 holds every shared component and all `quoteLines.*` keys. H2 and H3 then wire
  two different pages in parallel. [Rejected: one H PR, which would serialise the two page builders and
  produce the largest diff of the feature on the two files 202 also rewrites.]
- **H1 follow-up (PR review):** a revision that changes only line descriptions shows an empty
  comparison on the storefront offer. Left as a follow-up, taken up with H1.
- **Changesets are split by PR.** T077's files are distributed so that each PR carries its own. The
  `quote_requests` changeset is one file per PR, named by what that PR adds (for example
  `208-quote-requests-descriptions-separators.md` in PR 1 and `208-quote-requests-line-settings.md` in
  PR 2).

## Review findings folded in (2026-12-10: schema, threat model, UI; owner answers Q-13 … Q-16)

- **Q-13, hidden products.**
  - A line whose product is hidden from the admin's role gets the deleted-product treatment:
    placeholder, empty attribute cells, no link, the stored name.
  - Its line-catalogue entry is identical to an unknown id's, from both GET and POST (S2).
  - **Per-kind summary:** the hidden line arrives with `kindValue: null`, so it counts under
    *Unclassified*, with its quantity and, if priced, its value. This is a reading of Q-13, not a spec
    change (T064, T066).
  - Hidden sources yield no suggestions (T045).
  - All of this needs 202's visibility service, so it lands in phase 18 (T045) after #2388. Before 202
    nothing can be hidden, so PR 3 is correct without it.
- **Q-14.** The columns setting's description warns that every quote handler sees the values (T036).
- **Q-15.** References are stored by key, and a re-created key re-binds. The former hole S-2 is closed as
  an owner decision.
- **Q-16.** There is no column cap beyond the 50-entry schema limit. The tables keep identity and line
  total sticky, and the setting hints above 4 entries (contracts/admin-ui.md §2a; T027, T067, T069).
- **S11, customer revision comparison.** `RfqService` `diffRevisions` (`rfq-service.ts` ~L939, ~L1619)
  is unchanged. The customer's revision comparison does **not** show separator or description diffs:
  they appear in the admin history only (R-4).
- **Rejected: none.**
  - Partly not applicable: U3's "mobile card variant of `GroupedLineRows`". Measured, there is none; the
    component renders table rows only. T055 instead asserts that the separator row wraps at 360 px.
  - Partly not applicable: F14. Settings manifest entries are hand-written `src/manifest.ts`, not
    generated. Only a new workspace import would need `manifests:generate` (T078).

## Complexity Tracking

| Addition | Why needed | Simpler alternative rejected because |
| --- | --- | --- |
| `DocumentItemDivider` hook in `document_templates` | FR-023 needs heading rows at positions in a generic renderer | Separators as items would be numbered, counted and summed; a quote branch in the core violates XIV (R-11) |
| GIN indexes on `products.attribute_values` and `product_variants.variant_attribute_values` | Picker attribute filter at 10^5 products, product- and variant-level (constitution performance target) | The storefront predicate scans; Meilisearch lacks drafts, archived products and admin visibility (R-8) |
| Optional `referenceSource` / `referenceFilter` on settings plus a value-editing zone | Q-11: a picker, not typed keys; Q-17: no new value type | Two new value types widen the return of the published `settingsManifestCollectionPort.collect()` (refused by `check:release-intent`); an `attribute_ref` type inside `settings` breaks Principle I (R-6) |

## Spec holes found (for product-owner; none blocks planning, each has a stated default)

All six holes of the first plan, H-1 … H-6, are closed by the spec amendments:
- FR-010: the product image;
- FR-002: the skip rule;
- FR-023: hidden line-less groups;
- FR-027 / SC-003: priced lines;
- FR-001: the admin API input is unchanged;
- Q-10 / Q-12: variant-level filters.

New holes:
- **S-1 (FR-006, FR-026, Q-11).** The spec does not say what the Settings screen shows to an admin who
  has `settings:write` but not `catalog:read`, so the attribute picker cannot render. `catalog` being
  off is not a case: `quote_requests` depends on it.
  - Default: a read-only count ("2 attributes chosen") with a reason, and no editable field.
  - Values are kept.
  - The admin cannot change these two settings without `catalog:read`.
- **S-2.** Closed by Q-15: references are by key, and a re-created key re-binds.
- **S-3 (FR-011, Q-10).** Variant-level is read from the attribute's `isVariantAxis` flag. The spec
  does not say whether a simple product (no variants) that holds a value of an axis attribute in its own
  product-level values should match.
  - Default: per the spec's edge case, "a product with no variants … does not match"; the
    product-level value is not consulted for an axis attribute.

## Risks

- **202 merge timing** gates C1 phases 13 and 15, D2 phase 18, G and H1–H3 (most of the UI). If #2388
  slips, two slices still ship value:
  - A, B, E and F: description, separators and PDF on the read side;
  - R, D1, C1 phase 14 and D2 phase 17: the attribute picker settings and the line-catalogue API.
- **Template rewrite** touches every operator's stored quote template. The precedent and an
  idempotence test reduce the risk; `version` bump guards concurrent editors.
- **Customer re-anchoring** is the subtle rule. It is pure and table-tested (T007), and integration
  tests cover the customer edit (T014).
- **`LineGroupsEditor` spanning rows** change a kit primitive used by orders. The prop is opt-in, and
  the orders tests stay unmodified.
- **Platform settings change.** Q-11 adds two optional manifest fields, two nullable columns and a
  zone branch in the settings row editor. Q-17 removed the enum change, so there is no enum-recreate
  risk and no enum-cast rollback caveat. The remaining cross-cutting risks are these:
  - The reconciler must carry the columns on all three paths (T022 tests each one).
  - 203 (`specs/209-quote-led-crm/`) edits the same manifest object (`surfaceFlag`) and
    `CT/admin-contributions.ts`, so a textual rebase is expected.
- **Variant `EXISTS` cost** (new). The bar for the variant-level filter on 150k variants is not yet
  measured. T034 stops the block if it fails; the fallback is a design change, not a silent sequential
  scan.
- **Reference by key** (Q-15, accepted). A reused key re-binds a stored setting; this is documented in
  the setting docs (T076).
- **Upgrade lock** (F5). Each GIN build holds a SHARE lock for the whole migrate run. The changeset gives
  ops the `CONCURRENTLY` statements to pre-create the indexes.
- **New zone semantics** (new). `settings.setting.input` is the first zone whose contribution edits a
  host-owned value. It follows the `product.content.editor` contract (`onChange`, the host saves), but
  reviewers should check that a contribution cannot bypass `readOnly`.

## Handoff

Next: `product-owner` re-runs `speckit.analyze` against spec.md, plan.md and tasks.md, and resolves or
accepts S-1 … S-3 before implementation. Builders follow the tasks.md blocks in the order above.

Review checkpoints:
- after the backend blocks A, B, R, C1, D1, D2 and E;
- after the UI blocks F, G, H1, H2, H3 and C2.

`tasks.md` ends with an old → new task id map, so that analyze findings can be traced across the
renumbering.
