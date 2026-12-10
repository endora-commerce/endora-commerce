# Tasks: Quote line editing for the sales representative's offer

**Input**: `specs/208-quote-line-editing/`:
- `spec.md` (FR-001 – FR-035, US1–US6);
- `plan.md` (sequencing, spec holes H-1 … H-6);
- `research.md` (R-1 – R-14);
- `data-model.md`;
- `contracts/{quote-line-api,catalog,document,admin-ui}.md`;
- `quickstart.md`.

**Measured against**: `origin/master` `6f182daa57`. Before Block A, run:

`git fetch origin fork && git log 6f182daa57..origin/master --oneline -- packages/modules/quote_requests packages/modules/catalog/src/backend/services/product-link.service.ts packages/modules/catalog/src/backend/routes.admin.ts packages/modules/document_templates/src/backend packages/admin-kit/src/components/product-browser packages/admin-kit/src/components/line-groups packages/contracts/src/quote-requests.ts packages/contracts/src/catalog.ts packages/contracts/src/line-groups.ts packages/contracts/src/document-templates.ts storefront/components/line-groups storefront/app/\(account\)/quote-requests`

If it prints anything, rebase and re-read the cited lines before editing. Blocks **C1 (phases 9 and 11), G, H** start only
after PR #2388 (`feat/202-product-visibility-rules`) has merged into `origin/master` and this branch is
rebased onto it (plan § *Sequencing*).

**Tests are required** (Constitution III, NN). Each phase opens with its failing tests. Write them, see
them fail for the right reason, then implement. `[PG]` marks a test that needs Postgres (and Redis/Meili
when the harness asks): it runs locally against `pnpm run dev:infra:test`. CI does not run these on a PR
(D-198), so the builder reports each one it ran.

**Shorthands**
- `QR/` = `packages/modules/quote_requests/`, `CAT/` = `packages/modules/catalog/`,
  `DT/` = `packages/modules/document_templates/`, `AK/` = `packages/admin-kit/src/components/`,
  `CT/` = `packages/contracts/src/`, `IT/` = `backend/test/integration/`, `CTT/` = `backend/test/contract/`,
  `AT/` = `admin/test/`, `ST/` = `storefront/test/`.
- Package test runs: `pnpm --filter @endora-commerce/<pkg> exec vitest run <path>` with
  `<pkg>` ∈ `contracts`, `admin-kit`, `mod-quote-requests`, `mod-catalog`, `mod-document-templates`.
- Backend: `pnpm --filter backend exec vitest run <path>`. Admin: `pnpm --filter admin exec vitest run <path>`.
  Storefront: `pnpm --filter storefront exec vitest run <path>`.

**Test budget**
- Run only the files named in each **Verification** line, after `pnpm run build:packages` whenever a
  package changed.
- **Forbidden**: `pnpm --filter backend run test`, `pnpm -r run test`.

**Migrations**: scaffold with `pnpm --filter backend run migration:new -- --module <id> --name <slug>`,
add the class to the module's `src/migrations/index.ts`, run `pnpm --filter backend run composer:generate`,
and commit the generated registries in the same commit.

**Never edit** to make them pass: `IT/orders/place-order-quote-groups.test.ts`,
`IT/quote_requests/same-product-lines.test.ts`, `IT/quote_requests/conversion.test.ts`,
`AT/modules/orders/OrderCreatePage.product-browser.test.tsx`. A red one is a finding: stop and report.

## Format: `[ID] [P?] [Story] Description`

- **[P]** — parallel with the other [P] tasks of the same phase (different files, no unfinished dependency).
- **[Story]** — US1 description · US2 identification · US3 picker · US4 accessories · US5 separators ·
  US6 kind summary · X cross-cutting.
- **[PG]** — a Postgres-backed test task.

## Blocks, streams and file ownership

One block = one builder session, ending green on its Verification lines.

| Block | Phases | Stream | Depends on | Owns (no other stream edits these during the block) |
| --- | --- | --- | --- | --- |
| A Contracts + quote schema | 1–4 | Q | — | `CT/quote-requests.ts`, `CT/line-groups.ts`, `QR/src/migrations/*`, `QR/src/backend/entities/*`, `QR/src/backend/services/separator-placement.ts` |
| B Quote backend | 5–8 | Q | A | `QR/src/backend/commands/quote-request-admin-commands.ts`, `QR/src/backend/services/{rfq-service,rfq-admin-service,rfq-revision-service,line-carry-over,customer-projection,quote-request-audit-state}.ts`, `QR/src/backend/services/history/*` |
| C1 Catalog backend | 9–11 | C | phases 9 and 11: #2388 merged; phase 10: none | `CT/catalog.ts`, `CAT/src/migrations/*`, `CAT/src/backend/**` |
| D Quote catalogue reads, settings, suggestions | 12–15 | Q | A; C1 phase 10 for phase 13; C1 phase 9 for phase 14 | `QR/src/manifest.ts`, `QR/src/backend/{index.ts,plugin.ts,routes.admin.ts}`, `QR/src/backend/services/{line-catalog,line-attribute-values,accessory-suggestions}.ts`, `QR/src/admin/zones/AttributeSettingPreview.tsx`, `QR/src/admin/index.ts` |
| E PDF | 16–18 | P | phase 18: A and T031 | `CT/document-templates.ts`, `DT/src/**`, `QR/src/backend/document/*` (except T031's extraction from `data-builder.ts`, which stream Q does first) |
| F Storefront | 19 | S | B | `storefront/**` listed in phase 19 |
| G Kit picker + editor | 20–22 | K | #2388 merged | `AK/product-browser/*`, `AK/line-groups/LineGroupsEditor.tsx`, `packages/modules/_i18n/i18n/{en,pl}.json` (kit keys only) |
| H Admin quote UI | 23–26 | Q | B, D, G | `QR/src/admin/lines/*`, `QR/src/admin/pages/{RfqDetail,RfqCreatePage,RfqHistory}.tsx`, `QR/i18n/{en,pl}.json` |
| C2 Product editor | 27 | C | C1 | `CAT/src/admin/pages/ProductEditor.tsx`, `CAT/i18n/{en,pl}.json` |
| I Docs, release, checks | 28–29 | any | all | `QR/docs/*`, `CAT/docs/*`, `docs/**`, `.changeset/208-*` |

Streams Q, C, P, K and S may run in parallel in separate worktrees on the owned files above.
`QR/i18n/{en,pl}.json` is touched by D (setting labels) and H (UI copy). D lands first; H rebases.

**Review checkpoints**
- **R1, after the backend blocks** A, B, C1, D, E: `qa-engineer`, `code-reviewer` and `security-engineer`
  in parallel. Security focus: the line-catalogue and suggestions routes (enumeration, tenancy), the
  customer projection, and the public link reads.
- **R2, after the UI blocks** F, G, H, C2: the same three plus `designer` (UX laws, en/pl copy, WCAG 2.2 AA).

---

## Block A — Contracts and quote schema (stream Q)

### Phase 1 — Setup

- [ ] T001 [X] Run the drift check above. Run `bash scripts/setup-worktree.sh` if `node_modules` is missing,
  then `pnpm run build:packages`. Record the baseline of the never-edit files:
  `pnpm --filter backend exec vitest run test/integration/orders/place-order-quote-groups.test.ts test/integration/quote_requests/same-product-lines.test.ts test/integration/quote_requests/conversion.test.ts` [PG].

**Verification**: the three files pass on the untouched branch; write the counts under this line.

### Phase 2 — Contracts

- [ ] T002 [P] [US1] [US5] Failing tests in `CT/quote-requests.test.ts`. Cover:
  - `lineDescription` (≤ 2000, nullable, optional) on `adminCreateQuoteRequestLineSchema` and `adminPatchQuoteRequestLineSchema`;
  - `separators` on both admin wrappers: strict entry, title trimmed 1–120, `lineIndex` ≥ 0, max 100,
    a `groupKey` naming no body group refused at `['separators', i, 'groupKey']`;
  - `patchQuoteRequestSchema` (customer, strict) refuses `separators`; `createQuoteRequestLineSchema` strips `lineDescription`;
  - reply `quoteRequestSchema`: item `lineDescription`, top-level `separators`;
  - the five new `quoteRequestHistoryChangeSchema` arms;
  - `quoteLineCatalogSchema` and the suggestion schemas (`contracts/quote-line-api.md` §3–4);
  - `quoteRequestDocumentDataSchema`: line `lineDescription`, document `separators` defaulting to `[]`.
- [ ] T003 [P] [US5] Failing tests in `CT/line-groups.test.ts` for `QUOTE_SEPARATORS_MAX`,
  `separatorInputSchema` and `interleaveSeparators(sections, separators)`. Cover:
  - before line 0, between lines, after the last, several at one slot by `ordinal`;
  - ungrouped section; an unknown group read as ungrouped;
  - `lineIndex > k` clamps to the end;
  - an option `omitEmptyGroups` drops the separators of a group with no line (H-3).
- [ ] T004 [US1] [US5] Implement T002–T003 in `CT/quote-requests.ts` and `CT/line-groups.ts` exactly as
  `contracts/quote-line-api.md` §1–4 and `contracts/document.md` §1. Export from `CT/index.ts` if the
  file barrels exports.

**Verification**: `pnpm --filter @endora-commerce/contracts exec vitest run src/quote-requests.test.ts src/line-groups.test.ts`;
`pnpm --filter @endora-commerce/contracts run typecheck`.

### Phase 3 — Quote schema

- [ ] T005 [PG] [US1] [US5] Failing test `IT/quote_requests/line-description-separators-migration.test.ts`.
  Follow the shape of `IT/quote_requests/quote-request-sharing-migration.test.ts`. After `up()`:
  - the column, table, indexes and the four checks exist;
  - a 2001-character description is refused by the database;
  - a blank title is refused;
  - deleting a group sets `group_id` null;
  - deleting a quote cascades.

  After `down()` every object is gone.
- [ ] T006 [US1] [US5] Scaffold `migration:new -- --module quote_requests --name quote_line_description_and_separators`
  with the SQL of `data-model.md` §1.4. Then:
  - add `QR/src/backend/entities/quote-request-separator.entity.ts` (§1.2) and register it where the
    module lists its entities;
  - add `lineDescription` to `QR/src/backend/entities/quote-request-item.entity.ts`;
  - add `separatorsSnapshot` and the optional `lineDescription` on `QuoteRequestRevisionLine` to
    `QR/src/backend/entities/quote-request-revision.entity.ts`;
  - register the migration in `QR/src/migrations/index.ts`, run `composer:generate`, and commit the
    registries.

**Verification**: T005; `pnpm --filter backend exec vitest run test/unit/db/migrations-registry.test.ts`;
`pnpm --filter @endora-commerce/mod-quote-requests run typecheck`.

### Phase 4 — Separator placement planner (pure)

- [ ] T007 [US5] Failing table tests in `QR/src/backend/services/separator-placement.test.ts` for
  `planSeparators`. Cover:
  - (a) explicit body: ids kept, new created, omitted deleted, `lineIndex` validated against the body's
    section sizes (error path names `['separators', i, 'lineIndex']`), ordinals renumbered per slot in
    body order;
  - (b) body without `separators`: re-anchor to the paired following line; anchor removed → next
    surviving line; none → end of section; group deleted → ungrouped end; new lines appended after
    every anchor;
  - (c) idempotence: the same body twice gives the same plan;
  - (d) I-S4: no line position changes.
- [ ] T008 [US5] Implement `QR/src/backend/services/separator-placement.ts`. Input: stored separators,
  stored arranged lines, the `pairLines` result, the `planLineGrouping` result, and the optional body
  separators. Output: `{ keep: [...], create: [...], remove: ids }`, each entry with its final
  `groupId`, `lineIndex` and `ordinal`. No I/O.

**Verification**: `pnpm --filter @endora-commerce/mod-quote-requests exec vitest run src/backend/services/separator-placement.test.ts src/backend/services/line-grouping.test.ts`.

---

## Block B — Quote backend behaviour (stream Q)

### Phase 5 — Description writes (US1)

- [ ] T009 [PG] [US1] Failing tests `IT/quote_requests/line-description.test.ts`:
  - `create_on_behalf` and `modify` store a trimmed description; `''` stores `null`; a missing key on a
    paired line keeps the stored value;
  - `splitFromId` copies it;
  - 2001 characters → 400 with path `['items', i, 'lineDescription']`, nothing stored;
  - the customer's `lineNote` is unchanged by every admin write that omits `lineNote`;
  - customer `patchDraft` keeps each paired line's description, and a body carrying `lineDescription`
    has it stripped;
  - `resubmit` copies no description;
  - `prepareCustomerBasket` and `convertToOrder` produce basket lines with no description field
    (FR-004).
- [ ] T010 [US1] Implement in `QR/src/backend/commands/quote-request-admin-commands.ts` (`modify` ~L478–577
  incl. the split branch ~L539, `create_on_behalf`) and in `QR/src/backend/services/rfq-service.ts`
  (`patchDraft` ~L877: carry from the paired row). `resubmit` is unchanged; T009 proves it.

**Verification**: T009; `pnpm --filter @endora-commerce/mod-quote-requests exec vitest run src/backend/services/line-carry-over.test.ts`.

### Phase 6 — Separator writes (US5)

- [ ] T011 [PG] [US5] Failing tests `IT/quote_requests/separators.test.ts`:
  - insert, rename, move within and between groups, and remove through `modify`; insert through
    `create_on_behalf`; the reply's `separators` are in order;
  - the validation errors of `contracts/quote-line-api.md` §1.2 and the max of 100;
  - a body with separators and zero items → 400 as today;
  - share of a fully priced draft with separators succeeds (FR-021);
  - `prepareCustomerBasket` / `convertToOrder` create no separator line, with quantities as quoted
    (FR-024);
  - the admin list amount, the customer list `lineCount`, `quoteRequestAmount` and the read port
    `listItems` are byte-identical with and without separators (FR-021, FR-025);
  - the operator notification `lineCount` excludes them.
- [ ] T012 [US5] Implement the separator writes inside the `modify` and `create_on_behalf` row lock,
  calling `planSeparators` after `planLineGrouping` and writing `QuoteRequestSeparator` rows. Use the
  unit of work (`em.persist`), never `nativeUpdate`.
- [ ] T013 [PG] [US5] Failing tests `IT/quote_requests/separators-customer-edit.test.ts`. The customer
  edits a *Pending* request with separators:
  - removes the line after a separator → the separator now precedes the next line;
  - adds a line → it lands after the last separator of its section;
  - changes quantities only → separators unchanged;
  - an API `modify` body without `separators` keeps them all.
- [ ] T014 [US5] Implement re-anchoring in `RfqService.patchDraft` (`rfq-service.ts` ~L739–957) and in the
  `modify` "key absent" path through `planSeparators`.

**Verification**: T011, T013; and the never-edit files of T001 [PG].

### Phase 7 — Replies, revisions, history (US1, US5)

- [ ] T015 [P] [US1] [US5] Failing unit tests:
  - `QR/src/backend/services/customer-projection.test.ts`: `lineDescription` reaches the customer item;
    `separators` are kept on the customer reply, with those of line-less groups dropped (H-3);
  - `QR/src/backend/services/history/history-diff.test.ts` (create it if absent, beside `history-diff.ts`):
    `line_description` old → new, distinct from `line_note`; `separator_added`, `separator_removed`,
    `separator_renamed`, `separator_group`; an in-section separator move yields `line_order` once;
    a snapshot with `separatorsSnapshot = null` yields no separator change.
- [ ] T016 [US1] [US5] Implement:
  - `serializeFull` (`rfq-service.ts` ~L1582–1689): item `lineDescription`, top-level `separators`
    from `QuoteRequestSeparator` ordered by `(groupId, lineIndex, ordinal)`;
  - `CUSTOMER_ITEM_KEYS` + the separator projection in `customer-projection.ts`;
  - `RfqRevisionService.record`/`toSnapshotLine` (`rfq-revision-service.ts` L70, L262): write
    `lineDescription` and `separators_snapshot`;
  - the five kinds in `history/history-diff.ts`.
- [ ] T017 [PG] [US1] [US5] Extend `IT/quote_requests/history.test.ts`:
  - a description-only `modify` on a shared quote creates a revision, records the customer *revised*
    notification as any revision, and its history lists `line_description` old → new (FR-003);
  - the same on an unshared draft records no customer notification;
  - separator insert, rename and move appear.

**Verification**: T015, T017 [PG]; `pnpm --filter @endora-commerce/mod-quote-requests exec vitest run src/backend/services/revision-diff.test.ts`.

### Phase 8 — Audit state (X)

- [ ] T018 [X] Failing sentinel cases in `QR/src/backend/services/quote-request-audit-sentinels.test.ts`:
  - `modify` and `create_on_behalf` with a description `'S470-DESC'` and a separator title `'S470-TITLE'`
    → `expectNoAuditValues` passes, and `separatorCount` / `lineDescriptionCount` are present;
  - the `QUOTE_REQUEST_AUDIT_KEYS` subset assertion covers the new keys.
- [ ] T019 [X] Add `separatorCount` and `lineDescriptionCount` to `QR/src/backend/services/quote-request-audit-state.ts`
  and to the two commands' `before`/`after` (`data-model.md` §1.6).

**Verification**: T018; `pnpm --filter @endora-commerce/mod-quote-requests exec vitest run src/backend/services/quote-request-audit-sentinels.test.ts`.

---

## Block C1 — Catalogue backend (stream C; phases 9 and 11 after #2388, phase 10 any time)

### Phase 9 — Accessory link kind (US4, FR-033–035)

- [ ] T020 [P] [US4] Failing tests in `CT/catalog.test.ts`: `productLinkKindSchema` still has exactly three
  members and refuses `accessory`; `adminProductLinkKindSchema` accepts four; `bulkCreateLinksRequestSchema`
  accepts `accessory`.
- [ ] T021 [P] [PG] [US4] Failing tests in `CTT/catalog/product-links.test.ts`:
  - admin create, list, reorder and delete an `accessory` link (`catalog:write`);
  - the same target may be both `cross_sell` and `accessory`;
  - public `GET /api/v1/catalog/products/:id/links` without `kind` returns no accessory;
    `?kind=accessory` → 400;
  - public product detail `links` and the external API-key detail carry no accessory;
  - `catalogProductReadPort.listLinksBySourceIds(ids)` and `productLinkService.listForAdmin(id)` return no
    accessory; `listAccessoryLinksBySourceIds` returns them by position;
  - `GET /api/v1/cart/upsells` is unchanged;
  - product duplication copies accessory links.
- [ ] T022 [US4] Implement:
  - scaffold `migration:new -- --module catalog --name product_link_accessory_kind` (`data-model.md` §2.1);
  - `StoredProductLinkKind` in `CAT/src/backend/entities/product-link.entity.ts`;
  - in `product-link.service.ts`: `listForStorefront` and `listForAdmin` exclude accessories when no kind
    is named, and add an internal `listForAdminEditor` including them;
  - `catalog-product-read.service.ts`: `listLinksBySourceIds` exclusion and the new
    `listAccessoryLinksBySourceIds`;
  - the `productLinkService` port binding (`CAT/src/backend/index.ts` ~L1284) becomes a narrowing adapter
    over the internal service implementing the unchanged `CatalogProductLinkPort`. The admin routes keep
    the internal instance (research R-5 *Writes*). Add a case to T021: the port's `listForAdmin` never
    returns `accessory`.
  - `routes.admin.ts` link routes switch to the admin schemas;
  - contracts per `contracts/catalog.md` §1. Then `composer:generate`.

**Verification**: T020, T021 [PG]; `pnpm --filter @endora-commerce/mod-catalog exec vitest run src/backend/services` (link-related files only).

### Phase 10 — Primary image port (US2). No #2388 gate; needed by phase 13.

- [ ] T023 [PG] [US2] Failing test `IT/catalog/gallery-primary-image-urls.test.ts`: the thumbnail label wins,
  then base_image, then first by position, then legacy `product_assets`; a product without images is
  absent from the map; unknown ids contribute nothing.
- [ ] T024 [US2] Add `primaryImageUrls` to `CatalogGalleryPort` (`CT/catalog.ts` ~L3873) and its
  implementation (the `galleryService` registration), delegating to
  `CAT/src/backend/services/primary-asset-url.ts` `resolvePrimaryAssetUrls`.

**Verification**: T023 [PG].

### Phase 11 — Admin list attribute filter (US3, FR-011)

- [ ] T025 [PG] [US3] Failing tests in `CTT/catalog/products-admin-list-filters.test.ts`:
  - one key, one value; one key, two values (OR); two keys (AND);
  - combined with `status`, `type`, `q`, `archived=only` and paging totals;
  - a multiselect product matches a value in its array;
  - a number attribute matches whether stored as JSON number or as string; the same for booleans;
  - a non-filterable or variant-axis key → 400 with path; more than 10 keys → 400;
  - no filter → identical reply to today.
- [ ] T026 [US3] Scaffold `migration:new -- --module catalog --name products_attribute_values_gin`
  (`data-model.md` §2.2; plain `create index`, no `concurrently`). Seed 50k products in
  the test database and record `explain analyze` of a two-key filtered page in the PR description. The
  plan must use `products_attribute_values_gin`.
- [ ] T027 [US3] Implement `filter[attr.<key>]` in `CAT/src/backend/routes.admin.ts` (L657–740), in
  `adminProductListFiltersSchema` (`CT/catalog.ts`) and in `CatalogAdminService.#adminListFilters`
  (`catalog-admin.service.ts` L2032), shared by `resolveProductIds`.

**Verification**: T025 [PG]; `pnpm --filter backend exec vitest run test/contract/catalog/products-list-filtered-paging.test.ts test/contract/catalog/products-admin-list-archived.test.ts` [PG].

---

## Block D — Quote catalogue reads, settings, suggestions (stream Q)

### Phase 12 — Settings (US2, US6; FR-006, FR-026)

- [ ] T028 [US2] [US6] Failing unit test `QR/src/backend/line-settings.test.ts` (precedent
  `consolidation-setting.test.ts`). The two manifest entries have the codes, types and defaults of
  `data-model.md` §1.5, and both bundles carry `settingLabels.<code>.name` and `.description` (≤ 120 characters).
- [ ] T029 [US2] [US6] Add both entries and `QUOTE_REQUESTS_SETTING_CODES.{LINE_ATTRIBUTE_COLUMNS,KIND_ATTRIBUTE}`
  to `QR/src/manifest.ts`, the labels to `QR/i18n/{en,pl}.json`, and global readers
  `resolveLineAttributeColumns()` / `resolveKindAttribute()` in `QR/src/backend/index.ts` (the
  `default_validity_days` pattern, ~L626).
- [ ] T030 [US2] [US6] Test-first `AT/modules/quote_requests/AttributeSettingPreview.test.tsx`, then
  `QR/src/admin/zones/AttributeSettingPreview.tsx`, registered on `settings.setting.after` in
  `QR/src/admin/index.ts` for the two codes only. It is read-only. It lists each key's label and type,
  flags unknown keys, and for the kind setting flags a type other than single-select. It renders nothing
  for other settings.

**Verification**: T028, T030; `pnpm --filter @endora-commerce/mod-quote-requests run typecheck`.

### Phase 13 — Line catalogue (US2, US6; FR-005, FR-007, FR-009, FR-010, FR-027)

- [ ] T031 [US2] Extract the product+variant attribute merge and the option-label resolution from
  `QR/src/backend/document/data-builder.ts` (L234–245) into `QR/src/backend/services/line-attribute-values.ts`,
  with its own unit test. `data-builder.test.ts` passes unmodified.
- [ ] T032 [US2] [US6] Failing unit tests `QR/src/backend/services/line-catalog.test.ts` with port fakes:
  - sku is the variant's, else the product's; the variant's own value wins;
  - labels in the admin language with default fallback; multiselect values joined; boolean yes/no;
  - unknown column keys dropped, order kept;
  - a kind attribute that is missing or not `select` → `kind: null`; a deleted option → `kindValue: null`;
  - a deleted or archived product → `exists: false`;
  - the thumbnail map is used; one call per port per request (no per-line calls).
- [ ] T033 [US2] [US6] Implement `QR/src/backend/services/line-catalog.ts` (R-7).
- [ ] T034 [PG] [US2] Failing contract tests `CTT/quote_requests/line-catalog.test.ts`:
  - `GET :id/line-catalog` with `rfqs:handle` and **without** `catalog:read` → 200;
  - another organization's quote outside the admin's reach → 404, as `GET :id`;
  - `POST line-catalog` without `catalog:read` → 403;
  - more than 200 lines → 400; unknown key in body → 400;
  - module off → absent, as the module's other routes.
- [ ] T035 [US2] Add both routes in `QR/src/backend/routes.admin.ts` inside the module's route
  registration, with the compositions in `QR/src/backend/index.ts` / `plugin.ts`.

**Verification**: T031–T034; `pnpm --filter @endora-commerce/mod-quote-requests exec vitest run src/backend/document/data-builder.test.ts`.

### Phase 14 — Accessory suggestions (US4; FR-017–019). Needs Block C1.

- [ ] T036 [PG] [US4] Failing tests `CTT/quote_requests/accessory-suggestions.test.ts`:
  - two products sharing an accessory → listed once with both in `suggestedBy`, ordered by first
    suggester then link position;
  - inactive, archived or deleted accessories are left out;
  - a product with no accessories → empty list;
  - one level only: an accessory's own accessories are not listed;
  - `catalog:read` required; module off → absent.
- [ ] T037 [US4] Implement `QR/src/backend/services/accessory-suggestions.ts` and the route
  `POST /api/v1/admin/quote-requests/accessory-suggestions`.
- [ ] T038 [US4] If #2388 has merged, filter suggestions through 202's
  `QR/src/backend/services/admin-product-visibility.ts` and add a T036 case with a restricted admin.
  If it has not merged, leave a `// TODO(208 T038)` naming this task, and record the gap in the PR.

**Verification**: T036 [PG].

### Phase 15 — Module off-state (X; FR-031)

- [ ] T039 [PG] [X] Extend `IT/quote_requests/off-state.test.ts`:
  - with the module off, both line-catalogue routes and the suggestions route are absent;
  - the two settings are not editable and keep their values;
  - the separator and description data stay in the tables;
  - after switching it on, everything is restored;
  - the catalogue's accessory links stay editable throughout (FR-031 edge case).

  Add `AT/modules/quote_requests/AttributeSettingPreview.off-state.test.tsx`: the panel is absent while
  the module is off.

**Verification**: T039 [PG] and its admin test.

**Review checkpoint R1** follows Blocks A, B, C1, D and E.

---

## Block E — PDF (stream P)

### Phase 16 — Generic dividers (`document_templates`, FR-023)

- [ ] T040 [P] [US5] Failing tests in `CT/document-templates.test.ts` for `documentItemDividerSchema`.
- [ ] T041 [P] [US5] Failing tests in `DT/src/backend/rendering/items-table.test.ts`:
  - sections mode: a divider before an item, at a section's end (before the section totals), and in the
    ungrouped section;
  - flat mode: global order, trailing;
  - field grouping (by `attributes.x` and by `sku`): no divider row;
  - row numbers, `showItemCount`, subtotals and totals are unchanged by dividers;
  - a registration without `dividers` renders exactly as today.
- [ ] T042 [US5] Implement:
  - the optional `dividers` / `sampleDividers` on the collection registration
    (`DT/src/backend/registry/document-type-registry.ts`);
  - the rows in `DT/src/backend/rendering/items-table.ts`;
  - the canvas in `DT/src/admin/blocks/items-table/canvas.tsx`, test-first in
    `AT/modules/document_templates/items-table-editor.test.tsx`: a sample divider is shown in sections
    and flat modes and hidden in field mode.

**Verification**: T040, T041; `pnpm --filter admin exec vitest run test/modules/document_templates/items-table-editor.test.tsx`.

### Phase 17 — Existing templates (FR-002, Q-8, R-12)

- [ ] T043 [PG] [US1] Failing test `IT/document_templates/quote-line-description-detail-migration.test.ts`
  covering every case in `contracts/document.md` §3.
- [ ] T044 [US1] Scaffold `migration:new -- --module document_templates --name quote_line_description_detail`
  modelled on `DT/src/migrations/20261107T110328_document_templates_invoice_seeded_labels.ts`. The header
  states ownership, the frozen literals and the no-op `down()`. Register it and run `composer:generate`.

**Verification**: T043 [PG]; `pnpm --filter backend exec vitest run test/integration/document_templates/invoice-seeded-labels-migration.test.ts` [PG].

### Phase 18 — Quote PDF (US1, US5). Needs Block A.

- [ ] T045 [US1] [US5] Failing tests:
  - `QR/src/backend/document/quote-lines.test.ts`: the field list (L246–252) gains `lineDescription`
    after `lineNote`; the item value; blank → `null`;
  - `QR/src/backend/document/data-builder.test.ts`: `lineDescription` and `separators` in the data;
  - `QR/src/backend/document/quote-request-document-type.test.ts`: the built-in layout's detail row has
    the note then the labelled description in both trees; the collection's `dividers` maps
    `lineIndex` to `beforeItemIndex`, including section end, and drops separators of line-less groups;
    sample dividers exist.
- [ ] T046 [US1] [US5] Implement in `QR/src/backend/document/{quote-lines,data-builder,built-in-layout,texts,sample}.ts`
  and `quote-request-document-type.ts` (register `dividers`). `document-service.ts` loads separators
  beside `loadArrangedQuoteLines`.
- [ ] T047 [PG] [US1] [US5] Extend `CTT/quote_requests/pdf-export.test.ts`: a quote with a description and
  two separators renders (200, PDF bytes). The document data the renderer received holds both;
  assert through the module's data-capture seam if the test already has one. Otherwise add a
  data-builder integration case to `IT/quote_requests/document-template-column.test.ts`.

**Verification**: T045, T047 [PG]; `pnpm --filter @endora-commerce/mod-quote-requests exec vitest run src/backend/document`.

Phase 18 starts after T031 (Block D) has landed, because both edit `data-builder.ts`.

---

## Block F — Storefront (stream S; after Block B)

### Phase 19 — Offer and draft view (US1, US5, FR-002, FR-023; US2-8, US6-6)

- [ ] T048 [US1] [US5] Failing tests `ST/account/quote-offer-lines.test.tsx`:
  - the description shows under its line with its label, after the customer note;
  - separators render at their positions in grouped and flat offers;
  - no thumbnail and no per-kind summary appear;
  - section totals are unchanged;
  - the separator row uses no raw colour class (assert the class list).
- [ ] T049 [US1] [US5] Implement:
  - `storefront/lib/api/rfq.ts` types;
  - `storefront/components/line-groups/GroupedLineRows.tsx` (optional `separators`, `interleaveSeparators`);
  - `storefront/app/(account)/quote-requests/[id]/page.tsx` (L258–280);
  - `storefront/lib/i18n/messages/account.ts` (en + pl `lineDescriptionLabel`).
- [ ] T050 [US1] [US5] Test-first `ST/account/quote-draft-view-lines.test.tsx`, then
  `storefront/components/rfq/RfqDraftView.tsx`: separators and the description are shown read-only, and
  the patch body sent on save carries neither.

**Verification**: T048, T050; `pnpm --filter storefront exec vitest run test/account/order-groups.test.tsx`;
`pnpm --filter backend run i18n:hardcoded`.

**Review checkpoint R2** follows Blocks F, G, H and C2.

---

## Block G — Kit picker and editor (stream K; after #2388)

### Phase 20 — Quantities and selection view (US3; FR-012–014, FR-016)

- [ ] T051 [US3] Failing tests:
  - `AT/kit/kit-product-browser.test.tsx`: with `quantities`, each selected row has a quantity input
    defaulting to 1, kept across pages and filter changes; the selection view lists all picks with
    quantity edit and remove; confirm passes `{...item, quantity}` in pick order; quantity `0`, `1.5`
    or empty refuses confirm, naming those products, and keeps the selection; without `quantities` the
    dialog behaves exactly as today;
  - `AT/kit/kit-product-browser-selectability.test.ts`: `alreadyAddedSelectable` keeps the marker and
    allows selection.
- [ ] T052 [US3] Implement in `AK/product-browser/{ProductBrowserDialog.tsx,types.ts,selectability.ts}`. Copy
  goes in the `core` bundle, appended at the end of the `productBrowser.*` family.

**Verification**: T051; `pnpm --filter admin exec vitest run test/modules/orders/OrderCreatePage.product-browser.test.tsx test/modules/quote_requests/RfqCreatePage.product-browser.test.tsx` (unmodified, green).

### Phase 21 — Attribute filter bar (US3; FR-011)

- [ ] T053 [US3] Failing tests:
  - `AT/kit/kit-product-browser-filters.test.tsx`: filterable attributes from `/attributes/by-flag`;
    option pickers for select/multiselect, yes/no for boolean, a typed value otherwise; the query
    serialises to `filter[attr.<key>]`; AND across keys; "no matches" with the selection kept; chips
    removable;
  - `AT/kit/kit-product-browser-api.test.ts`: serialisation of `attributeFilters`.
- [ ] T054 [US3] Implement `AK/product-browser/AttributeFilterBar.tsx` (new), wire it behind `attributeFilters`,
  and extend `product-browser-api.ts`.

**Verification**: T053.

### Phase 22 — Spanning rows in `LineGroupsEditor` (US5; FR-022)

- [ ] T055 [US5] Failing tests in the kit's `LineGroupsEditor` test file (find it with
  `grep -rl LineGroupsEditor admin/test/kit`; create `AT/kit/kit-line-groups-spanning.test.tsx` if none).
  A line with `isSpanning` renders as one row in table layout, drags, keyboard-moves and *Move to group*s
  like a line, and is announced with the caller's label.
- [ ] T056 [US5] Implement the optional `isSpanning` in `AK/line-groups/LineGroupsEditor.tsx`.

**Verification**: T055; `pnpm --filter admin exec vitest run test/modules/quote_requests/RfqDetail.groups.test.tsx test/modules/quote_requests/RfqCreatePage.groups.test.tsx` (unmodified, green).

---

## Block H — Admin quote UI (stream Q; after B, D, G and #2388)

### Phase 23 — Pure helpers and components

- [ ] T057 [P] [US5] [US6] Failing tests:
  - `AT/modules/quote_requests/lines-separators.test.ts` for `QR/src/admin/lines/separators.ts`: editor
    list ↔ body mapping, `lineIndex` counts product lines only, insert/rename/move/remove;
  - `AT/modules/quote_requests/kind-summary.test.ts` for `kind-summary.ts`: per-kind sums equal
    `quoteNet` to the cent across 200 random lines; unpriced lines count quantity only; *Unclassified*;
    an unknown option is *Unclassified*.
- [ ] T058 [US5] [US6] Implement `QR/src/admin/lines/{separators,kind-summary}.ts`.
- [ ] T059 [US1] [US2] [US5] [US6] Implement the components and hook in `QR/src/admin/lines/`
  (`contracts/admin-ui.md` §1), test-first in `AT/modules/quote_requests/lines-components.test.tsx`:
  - placeholder when no image;
  - product link only with `catalog:read` and only when `exists`, opening in a new tab
    (`target="_blank"`, `rel="noopener"`);
  - empty attribute cells;
  - description counter and error slot;
  - separator title validation 1–120;
  - `KindSummary` hidden when `kind` is null.

**Verification**: T057, T059.

### Phase 24 — Read view (US1, US2, US5, US6)

- [ ] T060 [US1] [US2] [US5] [US6] Failing tests `AT/modules/quote_requests/RfqDetail.lines.test.tsx`:
  - columns as configured;
  - thumbnail/placeholder, product code and link (with and without `catalog:read`); deleted product;
  - description labelled beside the unchanged note;
  - separators at positions;
  - summary present with a kind and absent without.
- [ ] T061 [US1] [US2] [US5] [US6] Move the read table body (RfqDetail L1076–1200) into `QR/src/admin/lines/QuoteLinesReadTable.tsx`,
  and render it from `RfqDetail.tsx` (wiring only).

**Verification**: T060; `pnpm --filter admin exec vitest run test/modules/quote_requests/RfqDetail.reference.test.tsx test/modules/quote_requests/RfqDetail.minimum-warning.test.tsx test/modules/quote_requests/RfqDetail.groups.test.tsx`.

### Phase 25 — Modify tab and history (US1, US3, US4, US5, US6)

- [ ] T062 [US1] [US3] [US4] [US5] [US6] Failing tests `AT/modules/quote_requests/RfqDetail.modify-lines.test.tsx`:
  - US1: write, change and clear a description; the payload carries `lineDescription`; a 400 at
    `items[i].lineDescription` shows on that line; no field edits the customer note.
  - US5: insert a separator in a group and ungrouped, rename it, drag it, move it to a group, remove it;
    the payload `separators` matches; *Split line* is not offered on a separator.
  - US3: *Add products* in a section opens the dialog with quantities and filters; confirmed picks
    arrive in that group in pick order with their quantities.
  - US4: after an add, the suggestions panel lists the accessories once with "suggested by", marks
    those already on the quote, and adds a chosen one with its quantity after the first suggester's
    line; dismissing adds nothing; adding an accessory triggers no further suggestions.
  - US6: the summary follows unsaved quantity and price edits.
- [ ] T063 [US1] [US3] [US4] [US5] [US6] Wire `ModifyCard` (`RfqDetail.tsx` ~L1487–2140): `renderLine` pieces, separator lines with
  `isSpanning`, section footers, dialog, `AccessorySuggestions` (`useAccessorySuggestions.ts`),
  `KindSummary`, and the body mapping via `separators.ts`.
- [ ] T064 [US1] [US5] Test-first in `AT/modules/quote_requests/RfqDetail.history.test.tsx` (extend), then
  add the five sentences to `QR/src/admin/pages/RfqHistory.tsx` `changeSentence` and the keys in
  `QR/i18n/{en,pl}.json`.

**Verification**: T062, T064; `pnpm --filter admin exec vitest run test/modules/quote_requests/RfqDetail.modify-payload.test.tsx test/modules/quote_requests/RfqDetail.modify-draft.test.tsx test/modules/quote_requests/RfqDetail.modify-save-bar.test.tsx`.

### Phase 26 — Create screen (US1–US6)

- [ ] T065 [US1] [US2] [US3] [US4] [US5] [US6] Failing tests `AT/modules/quote_requests/RfqCreatePage.lines.test.tsx`: the same behaviours as
  T062 on the create screen, plus SC-001: 20 picked products with distinct quantities are created in one
  confirm and one save, and the `POST` body carries those quantities.
- [ ] T066 [US1] [US2] [US3] [US4] [US5] [US6] Wire `RfqCreatePage.tsx` (`productLine` ~L190, `appendLines` ~L610, the dialog ~L1009 and
  `renderLine` ~L1087) to the same components.

**Verification**: T065; `pnpm --filter admin exec vitest run test/modules/quote_requests/RfqCreatePage.product-browser.test.tsx test/modules/quote_requests/RfqCreatePage.groups.test.tsx test/modules/quote_requests/RfqCreatePage.share.test.tsx`;
`pnpm --filter backend run i18n:hardcoded`.

---

## Block C2 — Product editor (stream C; after C1)

### Phase 27 — Accessory links in the product editor (US4; FR-033)

- [ ] T067 [US4] Failing test `AT/modules/catalog/ProductEditor.accessory-links.test.tsx`: an *Accessories*
  sub-table with the same add and remove as the other kinds; the kind select offers *Accessory*; a
  cross-sell link to the same product is independent.
- [ ] T068 [US4] Add `'accessory'` to `LINK_KINDS` (`CAT/src/admin/pages/ProductEditor.tsx` L1922), extend
  `byKind`, and add `productEditor.links.kind.accessory` to `CAT/i18n/{en,pl}.json`.

**Verification**: T067; `pnpm --filter admin exec vitest run test/modules/catalog/ProductEditor.record-tabs.test.tsx`.

---

## Block I — Docs, release, checks

### Phase 28 — Documentation and changesets

- [ ] T069 [X] Docs:
  - `QR/docs/quote_requests.md`: description, separators, line columns, picker, accessory suggestions,
    kind summary, two settings rows;
  - `CAT/docs/catalog.md`: the accessory link kind, admin-only;
  - the Polish materialisations per `docs/docs/contributing/documentation-i18n.md`;
  - run `composer:generate` for the module-reference pages.
- [ ] T070 [X] Changesets, one file per meaning (`specs/conventions/release-intent.md`):
  - `.changeset/208-contracts-quote-lines.md` (minor: new keys, schemas, history kinds);
  - `.changeset/208-contracts-catalog-accessory.md` (minor: `adminProductLinkKindSchema`,
    `CatalogAccessoryLinkRow`, `listAccessoryLinksBySourceIds`, `primaryImageUrls`, the list filter);
  - `.changeset/208-contracts-document-dividers.md` (minor);
  - `.changeset/208-admin-kit-product-browser.md` (minor: opt-in props; `LineGroupsEditor.isSpanning`);
  - `.changeset/208-catalog-accessory-links.md`;
  - `.changeset/208-document-templates-dividers.md` (with the template rewrite note);
  - `.changeset/208-quote-requests-line-editing.md`.

  Bodies name the exported symbols and carry no commercial data (`commercial-data.md`).

### Phase 29 — Static checks and final targeted runs

- [ ] T071 [X] Run and report:
  - `pnpm run build:packages`;
  - `pnpm -r --filter @endora-commerce/contracts --filter @endora-commerce/admin-kit --filter @endora-commerce/mod-quote-requests --filter @endora-commerce/mod-catalog --filter @endora-commerce/mod-document-templates --filter admin --filter storefront --filter backend run typecheck`;
  - the same filters with `lint`;
  - `pnpm run check:naming && pnpm run check:language`;
  - `pnpm --filter backend run i18n:hardcoded`;
  - `pnpm --filter backend run check:text-budget`;
  - `pnpm --filter backend run check:release-intent -- --since origin/master`;
  - `pnpm --filter backend exec vitest run test/unit/db/migrations-registry.test.ts test/unit/db/fk-dependency-drift.test.ts test/unit/kernel/module-removal.test.ts`;
  - `pnpm --filter backend run manifests:check` if any package manifest moved.

  Do not re-record a read size the band accepts (AGENTS.md traps).

**Verification**: every command above exits 0; list each one in the PR.

---

## FR → test map

| FR | Test(s) |
| --- | --- |
| FR-001 | T009, T062, T065 |
| FR-002 | T045, T043, T048, T060 |
| FR-003 | T017 |
| FR-004 | T009, T015 |
| FR-005 | T032, T060, T065 |
| FR-006 | T028, T030 |
| FR-007 | T032, T060 |
| FR-008 | T048 (storefront), T045 (PDF columns unchanged) |
| FR-009 | T059, T060 |
| FR-010 | T023, T032, T059, T048 |
| FR-011 | T025, T053 |
| FR-012 | T051 |
| FR-013 | T051 |
| FR-014 | T051, T062, T065 |
| FR-015 | T025 (route used by the picker, 202 rules inside it), T038 |
| FR-016 | T051 |
| FR-017 | T036, T062 |
| FR-018 | T062, T065 |
| FR-019 | T036, T062 |
| FR-020 | T011, T062, T065 |
| FR-021 | T011, T057 |
| FR-022 | T011, T017, T055, T062 |
| FR-023 | T041, T045, T048 |
| FR-024 | T011 |
| FR-025 | T011 (read port `listItems`, amounts, notification count); no hook data, event or webhook carries lines (research R-2) |
| FR-026 | T028, T030, T032 |
| FR-027 | T057, T060 |
| FR-028 | T057, T062 |
| FR-029 | T018, T021, T034 |
| FR-030 | T028, T071 (`i18n:hardcoded`, both bundles) |
| FR-031 | T039 |
| FR-032 | T028 (defaults empty) |
| FR-033 | T021, T067 |
| FR-034 | T021 (cart upsells, existing kinds) |
| FR-035 | T020, T021 |

## Dependencies and order

```text
A ──► B ──► F
│     └──► H ◄── G ◄── #2388
├──► D ──► H
│    └─ phase 14 ◄── C1 ◄── #2388
└──► E (phase 18; phases 16–17 need nothing)
C1 ──► C2
all ──► I
```

MVP slice (no #2388 needed): A + B + E + F. That gives the description and separators on the read side,
in the storefront offer and in the PDF, written through the API. Admin editing of them is H, which
waits for #2388.
