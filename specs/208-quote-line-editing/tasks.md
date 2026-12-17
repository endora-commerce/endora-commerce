# Tasks: Quote line editing for the sales representative's offer

**Input**: `specs/208-quote-line-editing/`:
- `spec.md` (FR-001 – FR-035, US1–US6);
- `plan.md` (sequencing, spec holes);
- `research.md` (R-1 – R-14);
- `data-model.md`;
- `contracts/{quote-line-api,catalog,document,admin-ui}.md`;
- `quickstart.md`.

**Measured against**: `origin/master` `d2cf3f0860`, for the open tasks. The merged tasks (T001–T027,
T036–T038, T047–T057) were measured on `6f182daa57` and keep that citation base. Before each open block, run:

`git fetch origin fork && git log d2cf3f0860..origin/master --oneline -- packages/modules/quote_requests packages/modules/catalog/src/backend/services/product-link.service.ts packages/modules/catalog/src/backend/routes.admin.ts packages/modules/document_templates/src/backend packages/admin-kit/src/components/product-browser packages/admin-kit/src/components/line-groups packages/contracts/src/quote-requests.ts packages/contracts/src/catalog.ts packages/contracts/src/line-groups.ts packages/contracts/src/document-templates.ts storefront/components/line-groups storefront/app/\(account\)/quote-requests packages/contracts/src/settings.ts packages/contracts/src/admin-contributions.ts packages/modules/settings/src/admin/components/SettingRowEditor.tsx packages/platform/src/kernel/settings packages/modules/catalog/src/backend/services/catalog-admin.service.ts packages/contracts/src/product-visibility.ts packages/modules/product_visibility_rules/src/backend/services/admin-visibility-scope.ts`

If it prints anything, rebase and re-read the cited lines before editing. PR #2388 (product visibility
rules) merged into `origin/master` as `578dcd47b4`, so no block waits for it any more, and **every open
block must treat a product as possibly hidden from the requesting admin**.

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
  `<pkg>` ∈ `contracts`, `platform`, `admin-kit`, `mod-settings`, `mod-quote-requests`, `mod-catalog`,
  `mod-document-templates`.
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
| A Contracts + quote schema | 1–5 | Q | — | `CT/quote-requests.ts`, `CT/line-groups.ts`, `QR/src/migrations/*`, `QR/src/backend/entities/*`, `QR/src/backend/services/{separator-placement,line-attribute-values}.ts`, `QR/src/backend/document/data-builder.ts` (T009 only) |
| B Quote backend | 6–9 | Q | A | `QR/src/backend/commands/quote-request-admin-commands.ts`, `QR/src/backend/services/{rfq-service,rfq-admin-service,rfq-revision-service,line-carry-over,customer-projection,quote-request-audit-state}.ts`, `QR/src/backend/services/history/*` |
| R Platform reference settings + attribute picker | 10–12 | R | — (no #2388) | `CT/settings.ts`, `CT/admin-contributions.ts`, `packages/platform/src/migrations/*` (one new file), `packages/platform/src/kernel/settings/{setting.entity,manifest-reconciler}.ts`, `packages/modules/settings/src/**`, `packages/modules/settings/i18n/*`, `CAT/src/admin/zones/AttributeReferenceInput.tsx`, `CAT/src/admin/index.ts`, `CAT/i18n/*` (`settingsAttributeInput.*` only) |
| C1 Catalog backend | 13–15 | C | phases 13 and 15: D2 phase 17 (same branch, plan § Delivery); phase 14: none | `CT/catalog.ts`, `CAT/src/migrations/*`, `CAT/src/backend/**` |
| D1 Quote settings | 16 | Q | R phase 10 (A only as file order within one stream; separate branches rebase, plan § Delivery) | `QR/src/manifest.ts`, `QR/src/backend/services/line-settings-validator.ts`, `QR/src/backend/index.ts` (readers, validator registration), `QR/i18n/*` (`settingLabels.*` only) |
| D2 Quote catalogue reads, suggestions, off-state | 17–19 | Q | A (T009); D1; C1 phase 14 for phase 17; phase 17 and C1 phase 13 for phase 18 | `QR/src/backend/{index.ts,plugin.ts,routes.admin.ts}`, `QR/src/manifest.ts` (the `adminProductVisibilityPort` edge only), `QR/src/backend/services/{admin-product-visibility,line-catalog,accessory-suggestions}.ts`, `IT/quote_requests/off-state.test.ts`, `IT/product_visibility_rules/off-state.lines.test.ts` |
| E PDF | 20–22 | P | phase 22: A (with T009) | `CT/document-templates.ts`, `DT/src/**`, `QR/src/backend/document/*` |
| F Storefront | 23 | S | B | `storefront/**` listed in phase 23 |
| G Kit picker + editor | 24–26 | K | — | `AK/product-browser/*`, `AK/line-groups/LineGroupsEditor.tsx`, `packages/modules/_i18n/i18n/{en,pl}.json` (kit keys only) |
| H1 Admin quote UI: helpers, components, read view | 27–28 | Q | B, D2 phase 17, G | `QR/src/admin/lines/*`, `RfqDetail.tsx` read view only, `QR/i18n/*` (`quoteLines.*`), `QR/src/manifest.ts` (un-hides the two settings only) |
| H2 Admin quote UI: Modify tab, history | 29 | Q | H1, D2 phase 18 | `RfqDetail.tsx` `ModifyCard`, `QR/src/admin/pages/RfqHistory.tsx`, `QR/i18n/*` (append) |
| H3 Admin quote UI: create screen | 30 | Q2 | H1, D2 phase 18 | `QR/src/admin/pages/RfqCreatePage.tsx` |
| C2 Product editor | 31 | C | C1 phase 13; R phase 12 (shares `CAT/i18n`) | `CAT/src/admin/pages/ProductEditor.tsx`, `CAT/i18n/{en,pl}.json` |
| I Docs, release, checks | 32–33 | any | all | `QR/docs/*`, `CAT/docs/*`, `DT/../docs/*`, `packages/modules/settings/docs/*`, `docs/**`, `.changeset/208-*` |

Streams Q, Q2 (a second quote worktree for H3), R, C, P, K and S may run in parallel, each in a separate worktree, on the owned files above.

Three files are touched by more than one block, and each is sequenced:
- `QR/i18n/{en,pl}.json` is touched by D1 (setting labels) and by H1–H3 (UI copy). D1 lands first; the
  others rebase.
- `CAT/i18n/{en,pl}.json` is touched by R phase 12 and by C2. R lands first.
- `QR/src/backend/index.ts` is touched by D1 and by D2. D1 lands first.

**Review checkpoints**
- **R1, after the backend blocks** A, B, R, C1, D1, D2, E: `qa-engineer`, `code-reviewer` and
  `security-engineer` in parallel. Security focus:
  - the line-catalogue and suggestions routes (enumeration, tenancy);
  - the customer projection and the public link reads;
  - the new list-filter SQL (bound parameters only);
  - the settings-write validator and permission.
- **R2, after the UI blocks** F, G, H1, H2, H3, C2 (and R phase 11–12's settings UI): the same three plus `designer` (UX laws, en/pl copy, WCAG 2.2 AA).

---

## Block A — Contracts and quote schema (stream Q)

### Phase 1 — Setup

- [x] T001 [X] Run the drift check above. Run `bash scripts/setup-worktree.sh` if `node_modules` is missing,
  then `pnpm run build:packages`. Record the baseline of the never-edit files:
  `pnpm --filter backend exec vitest run test/integration/orders/place-order-quote-groups.test.ts test/integration/quote_requests/same-product-lines.test.ts test/integration/quote_requests/conversion.test.ts` [PG].

**Verification**: the three files pass on the untouched branch; write the counts under this line.

### Phase 2 — Contracts

- [x] T002 [P] [US1] [US5] Failing tests in `CT/quote-requests.test.ts`. Cover:
  - `lineDescription` (≤ 2000, nullable, optional) on `adminCreateQuoteRequestLineSchema` and `adminPatchQuoteRequestLineSchema`;
  - `separators` on both admin wrappers: strict entry, title trimmed 1–120, `lineIndex` ≥ 0, max 100,
    a `groupKey` naming no body group refused at `['separators', i, 'groupKey']`;
  - `patchQuoteRequestSchema` (customer, strict) refuses `separators`; `createQuoteRequestLineSchema` strips `lineDescription`;
  - reply `quoteRequestSchema`: item `lineDescription`, top-level `separators`;
  - the five new `quoteRequestHistoryChangeSchema` arms;
  - `quoteRequestDocumentDataSchema`: line `lineDescription`, document `separators` defaulting to `[]`.
- [x] T003 [P] [US5] Failing tests in `CT/line-groups.test.ts` for `QUOTE_SEPARATORS_MAX`,
  `separatorInputSchema` and `interleaveSeparators(sections, separators)`. Cover:
  - before line 0, between lines, after the last, several at one slot by `ordinal`;
  - ungrouped section; an unknown group read as ungrouped;
  - `lineIndex > k` clamps to the end;
  - an option `omitEmptyGroups` drops the separators of a group with no line (FR-023 as amended).
- [x] T004 [US1] [US5] Implement T002–T003 in `CT/quote-requests.ts` and `CT/line-groups.ts` exactly as
  `contracts/quote-line-api.md` §1–2 and `contracts/document.md` §1. The line-catalogue and suggestion
  schemas (§3–4) are **not** part of PR 1; they move to T039 and T043.
  `interleaveSeparators({ omitEmptyGroups })` owns the empty-section separator rule for every surface. Export from `CT/index.ts` if the
  file barrels exports.

**Verification**: `pnpm --filter @endora-commerce/contracts exec vitest run src/quote-requests.test.ts src/line-groups.test.ts`;
`pnpm --filter @endora-commerce/contracts run typecheck`.

### Phase 3 — Quote schema

- [x] T005 [PG] [US1] [US5] Failing test `IT/quote_requests/line-description-separators-migration.test.ts`.
  Follow the shape of `IT/quote_requests/quote-request-sharing-migration.test.ts`. After `up()`:
  - the column, table, indexes and the four checks exist;
  - a 2001-character description is refused by the database;
  - a blank title is refused;
  - deleting a group sets `group_id` null;
  - deleting a quote cascades.

  After `down()` every object is gone.
- [x] T006 [US1] [US5] Scaffold `migration:new -- --module quote_requests --name quote_line_description_and_separators`
  with the SQL of `data-model.md` §1.4. Then:
  - add `QR/src/backend/entities/quote-request-separator.entity.ts` (§1.2) and register it where the
    module lists its entities;
  - add `lineDescription` to `QR/src/backend/entities/quote-request-item.entity.ts`;
  - add `separatorsSnapshot` and the optional `lineDescription` on `QuoteRequestRevisionLine` to
    `QR/src/backend/entities/quote-request-revision.entity.ts`;
  - register the migration in `QR/src/migrations/index.ts`, run `composer:generate`, and commit the
    registries.
  - extend `backend/test/unit/tenancy/transitive-parent-chains.test.ts` (L121–130): add
    `'QuoteRequestSeparator'` to the exact `toEqual` class list and the tuple
    `['QuoteRequestSeparator', 'QuoteRequest', 'quoteRequestId']` to the parent loop (F1).

**Verification**: T005; `pnpm --filter backend exec vitest run test/unit/db/migrations-registry.test.ts test/unit/tenancy/transitive-parent-chains.test.ts test/unit/tenancy/transitive-parent-module-ownership.test.ts`;
`pnpm --filter @endora-commerce/mod-quote-requests run typecheck`.

### Phase 4 — Separator placement planner (pure)

- [x] T007 [US5] Failing table tests in `QR/src/backend/services/separator-placement.test.ts` for
  `planSeparators`. Cover:
  - (a) explicit body: ids kept, new created, omitted deleted, `lineIndex` validated against the body's
    section sizes (error path names `['separators', i, 'lineIndex']`), ordinals renumbered per slot in
    body order;
  - (b) body without `separators`: re-anchor to the paired following line; anchor removed → next
    surviving line; none → end of section; **group deleted → appended at the end of the ungrouped
    section, in their old order** (F2; same result as the `on delete set null` FK plus the read clamp);
    new lines appended after every anchor;
  - (a′) explicit body that deletes a group: that group's separators are not in the body, so they are
    deleted, like any omitted separator (F2);
  - (c) idempotence: the same body twice gives the same plan;
  - (d) I-S4: no line position changes.
- [x] T008 [US5] Implement `QR/src/backend/services/separator-placement.ts`. Input: stored separators,
  stored arranged lines, the `pairLines` result, the `planLineGrouping` result, and the optional body
  separators. Output: `{ keep: [...], create: [...], remove: ids }`, each entry with its final
  `groupId`, `lineIndex` and `ordinal`. No I/O.

**Verification**: `pnpm --filter @endora-commerce/mod-quote-requests exec vitest run src/backend/services/separator-placement.test.ts src/backend/services/line-grouping.test.ts`.

### Phase 5 — Line attribute values, extracted (US2; moved from Block D, A-12)

- [x] T009 [US2] Extract the product+variant attribute merge and the option-label resolution from
  `QR/src/backend/document/data-builder.ts` (L234–245) into `QR/src/backend/services/line-attribute-values.ts`,
  with its own unit test `line-attribute-values.test.ts`. `data-builder.test.ts` passes unmodified. Phase
  17 (line catalogue) and phase 22 (PDF) both build on it; it lands here so that the MVP slice does not
  wait for Block D.

**Verification**: `pnpm --filter @endora-commerce/mod-quote-requests exec vitest run src/backend/services/line-attribute-values.test.ts src/backend/document/data-builder.test.ts`.

---

## Block B — Quote backend behaviour (stream Q)

### Phase 6 — Description writes (US1)

- [x] T010 [PG] [US1] Failing tests `IT/quote_requests/line-description.test.ts`:
  - `create_on_behalf` and `modify` store a trimmed description; `''` stores `null`; a missing key on a
    paired line keeps the stored value;
  - `splitFromId` copies it;
  - 2001 characters → 400 with path `['items', i, 'lineDescription']`, nothing stored;
  - the customer's `lineNote` is unchanged by every admin write that omits `lineNote`;
  - customer `patchDraft` keeps each paired line's description, and a body carrying `lineDescription`
    has it stripped; a customer **create** with `lineDescription` in a line persists nothing of it (S4);
  - `resubmit` copies no description;
  - `prepareCustomerBasket` and `convertToOrder` produce basket lines with no description field
    (FR-004).
  - extend `IT/quote_requests/conversion-consolidation.test.ts` (A-13): two lines of the same product and
    variant that differ only in `lineDescription` still merge into one basket line (FR-004 merge key).
    Their descriptions do not reach the basket.
  - basket seed lines are built by **explicit pick** of fields, not by spreading the stored line: assert
    the seed line's key set equals today's exact list (S4; watch the spreads at
    `conversion-consolidation.ts` L73 and `quote-request-buyer-commands.ts` L267).
- [x] T011 [US1] Implement in `QR/src/backend/commands/quote-request-admin-commands.ts` (`modify` ~L478–577
  incl. the split branch ~L539, `create_on_behalf`) and in `QR/src/backend/services/rfq-service.ts`
  (`patchDraft` ~L877: carry from the paired row). `resubmit` is unchanged; T010 proves it.

**Verification**: T010; `pnpm --filter @endora-commerce/mod-quote-requests exec vitest run src/backend/services/line-carry-over.test.ts`.

### Phase 7 — Separator writes (US5)

- [x] T012 [PG] [US5] Failing tests `IT/quote_requests/separators.test.ts`:
  - insert, rename, move within and between groups, and remove through `modify`; insert through
    `create_on_behalf`; the reply's `separators` are in order;
  - the validation errors of `contracts/quote-line-api.md` §1.2 and the max of 100;
  - a body with separators and zero items → 400 as today;
  - share of a fully priced draft with separators succeeds (FR-021);
  - `prepareCustomerBasket` / `convertToOrder` create no separator line, with quantities as quoted
    (FR-024);
  - the admin list amount, the customer list `lineCount`, `quoteRequestAmount` and the read port
    `listItems` are byte-identical with and without separators (FR-021, FR-025);
  - the operator notification `lineCount` excludes them;
  - `separators[i].id` naming a separator of **another** quote → 400 at `['separators', i, 'id']`,
    nothing stored (S4);
  - **FR-025 canary** (S4): one quote with separators and descriptions, one identical without. Assert
    byte-identical: read-port `listItems`, amounts, `lineCount`, basket seed lines, and the key sets of
    every `rfq.*` event payload recorded during create, modify and share;
  - a group deleted by a `modify` body without `separators` moves its separators to the ungrouped end,
    inside the same row lock (F2);
  - a revision recorded with no separators stores `separators_snapshot = []`, not `null` (F12).
- [x] T013 [US5] Implement the separator writes inside the `modify` and `create_on_behalf` row lock,
  calling `planSeparators` after `planLineGrouping` and writing `QuoteRequestSeparator` rows. Use the
  unit of work (`em.persist`), never `nativeUpdate`.
- [x] T014 [PG] [US5] Failing tests `IT/quote_requests/separators-customer-edit.test.ts`. The customer
  edits a *Pending* request with separators:
  - removes the line after a separator → the separator now precedes the next line;
  - adds a line → it lands after the last separator of its section;
  - changes quantities only → separators unchanged;
  - an API `modify` body without `separators` keeps them all;
  - a customer `patchDraft` body carrying `separators` → 400 (strict schema), nothing stored (S4).
- [x] T015 [US5] Implement re-anchoring in `RfqService.patchDraft` (`rfq-service.ts` ~L739–957) and in the
  `modify` "key absent" path through `planSeparators`.

**Verification**: T012, T014; and the never-edit files of T001 [PG].

### Phase 8 — Replies, revisions, history (US1, US5)

- [x] T016 [P] [US1] [US5] Failing unit tests:
  - `QR/src/backend/services/customer-projection.test.ts`: `lineDescription` reaches the customer item;
    `separators` are kept on the customer reply, with those of line-less groups dropped (FR-023 as amended);
  - `QR/src/backend/services/history/history-diff.test.ts` (create it if absent, beside `history-diff.ts`):
    `line_description` old → new, distinct from `line_note`; `separator_added`, `separator_removed`,
    `separator_renamed`, `separator_group`; an in-section separator move yields `line_order` once;
    a snapshot with `separatorsSnapshot = null` reads as no separators: against a revision that has
    one, the separator is listed as `separator_added` (amended in review: it used to list no change,
    which hid the first separator change on a quote revised before the upgrade).
- [x] T017 [US1] [US5] Implement:
  - `serializeFull` (`rfq-service.ts` ~L1582–1689): item `lineDescription`, top-level `separators`
    from `QuoteRequestSeparator` ordered by `(groupId, lineIndex, ordinal)`;
  - `CUSTOMER_ITEM_KEYS` + the separator projection in `customer-projection.ts`;
  - `RfqRevisionService.record`/`toSnapshotLine` (`rfq-revision-service.ts` L70, L262): write
    `lineDescription` and `separators_snapshot`;
  - the five kinds in `history/history-diff.ts`.
- [x] T018 [PG] [US1] [US5] Extend `IT/quote_requests/history.test.ts`:
  - a description-only `modify` on a shared quote creates a revision, records the customer *revised*
    notification as any revision, and its history lists `line_description` old → new (FR-003);
  - the same on an unshared draft records no customer notification;
  - separator insert, rename and move appear.

**Verification**: T016, T018 [PG]; `pnpm --filter @endora-commerce/mod-quote-requests exec vitest run src/backend/services/revision-diff.test.ts`.

### Phase 9 — Audit state (X)

- [x] T019 [X] Failing sentinel cases in `QR/src/backend/services/quote-request-audit-sentinels.test.ts`:
  - `modify` and `create_on_behalf` with a description `'S470-DESC'` and a separator title `'S470-TITLE'`
    → `expectNoAuditValues` passes, and `separatorCount` / `lineDescriptionCount` are present;
  - the `QUOTE_REQUEST_AUDIT_KEYS` subset assertion covers the new keys.
- [x] T020 [X] Add `separatorCount` and `lineDescriptionCount` to `QR/src/backend/services/quote-request-audit-state.ts`
  and to the two commands' `before`/`after` (`data-model.md` §1.6).

**Verification**: T019; `pnpm --filter @endora-commerce/mod-quote-requests exec vitest run src/backend/services/quote-request-audit-sentinels.test.ts`.

---

## Block R — Platform reference settings and the attribute picker (stream R; Q-11)

No #2388 gate. Phases 10–11 own platform and `settings` files that no other 208 stream edits. Phase 12
owns two `catalog` admin files and appends to `CAT/i18n` before C2 does.

If a session overruns, Block R may split into **R1** (phases 10–11, platform and `settings`) and **R2**
(phase 12, the `catalog` contribution). R1 ends green on its own, with the read-only fallback of T024
standing in for the picker. R2 follows on the same branch (N-01).

### Phase 10 — Reference source on platform settings, no new value type (US2, US6; FR-006, FR-026, FR-029; Q-17)

- [x] T021 [P] [US2] [US6] Failing tests in `CT/settings.test.ts` (extend):
  - `SettingValueTypeSchema.options` is unchanged: exactly the seven members of today (Q-17);
  - `SettingManifestEntrySchema`:
    - `referenceSource` is optional; it is accepted on `string` and `string_list` and refused on every
      other type;
    - `referenceFilter` is refused without `referenceSource`;
    - a malformed `referenceSource` is refused;
    - an entry without either field parses exactly as today;
  - `SettingDtoSchema` carries `referenceSource` and `referenceFilter` (nullish).
- [x] T022 [PG] [US2] [US6] [X] Failing backend tests:
  - `backend/test/integration/settings/boot-time-sync.test.ts` (extend): the reconciler writes
    `reference_source` and `reference_filter` on all three paths:
    - a new entry through the raw INSERT;
    - a new entry through `em.create`;
    - an existing row whose manifest gains, changes or drops the fields (sync);
  - `backend/test/integration/settings/reference-source-migration.test.ts` (new; shape of
    `migration.test.ts` in that folder): after `up()` both nullable columns exist and the
    `setting_value_type` enum is unchanged; `down()` drops them;
  - `backend/test/contract/settings/admin-set-value.contract.test.ts` (extend), with a fixture
    `string_list` setting that declares `referenceSource`:
    - a duplicate → 400 `SETTING_VALUE_SHAPE_MISMATCH` naming it; 51 entries → 400; an empty entry, a
      whitespace-only entry, a padded key (`' colour'`) or one over 200 characters → 400
      `SETTING_VALUE_SHAPE_MISMATCH` (S7: the server refuses whatever a zone contribution sends);
    - the same duplicate on a plain `string_list` without `referenceSource` is accepted as today;
    - without `settings:write` → 403, nothing stored (FR-029, A-14);
    - a valid write is audited once, with the value in `stateAfter`, as for every other type (A-14);
    - `GET` returns `referenceSource` and `referenceFilter`.
- [x] T023 [US2] [US6] Implement:
  - `CT/settings.ts`: optional `referenceSource` / `referenceFilter` on `SettingManifestEntrySchema`, with
    refines beside `configurationType`'s (L170), and nullish on `SettingDtoSchema`.
    **`SettingValueTypeSchema` is not touched** (Q-17);
  - the scaffold `migration:new -- --module core --name settings_reference_source` (`data-model.md`
    §1.7: two nullable columns, no enum change), registered in the platform migrations barrel, then
    `composer:generate`;
  - `packages/platform/src/kernel/settings/setting.entity.ts`: two nullable properties;
  - `manifest-reconciler.ts`: both columns on the existing-row sync beside `configurationType`
    (L422–426), in `em.create` (~L477), and in the raw INSERT column list and values (L596–620) (F9).
    No database check ties `reference_source` to `value_type`; the manifest refine is the only guard (F10);
  - `packages/modules/settings/src/backend/services/settings-admin.service.ts`: the DTO fields, and the
    shape check for a `string_list` with `referenceSource` (at most 50 distinct, trimmed, non-empty entries of at
    most 200 characters) refused with `SETTING_VALUE_SHAPE_MISMATCH`, beside the existing refusals
    (L380/L409);
  - `SettingRowEditor.tsx`: in the reference branch, a `string_list` draft is JSON array text parsed
    with `JSON.parse`. `parseValue`'s comma split is unchanged for plain `string_list` rows.

**Verification**: T021, T022 [PG]; `pnpm --filter @endora-commerce/contracts exec vitest run src/settings.test.ts`;
`pnpm --filter backend exec vitest run test/unit/db/migrations-registry.test.ts`;
`pnpm --filter @endora-commerce/platform exec vitest run src/db/platform-schema.test.ts` (required whenever
`packages/platform/src/migrations/**` changes);
`pnpm --filter @endora-commerce/platform run typecheck && pnpm --filter @endora-commerce/mod-settings run typecheck`.

### Phase 11 — The `settings.setting.input` zone (US2, US6; FR-006, FR-026)

- [x] T024 [US2] [US6] Failing tests:
  - `CT/admin-contributions.test.ts` (extend): `settings.setting.input` is an `AdminZoneName`, and
    `match: { referenceSource: 'x.y' }` validates;
  - `AT/modules/settings/setting-row-reference-input.test.tsx` (new; harness of `setting-row-zone.test.tsx`):
    - a `string_list` row with `referenceSource` mounts the zone with `multiple: true`, the parsed array,
      `referenceSource` and `referenceFilter`; a `string` row with `referenceSource` mounts it with
      `multiple: false` and the string;
    - a row without `referenceSource` renders today's input, unchanged (Q-17);
    - the contributor's `onChange` makes the row dirty, and Save sends the array (or string) body;
    - without `settings:write` the zone gets `readOnly: true`;
    - a stored key containing markup (`<b>x</b>`) is never rendered as HTML by the fallback (S7);
    - **channel context** (N-03): with a sales channel selected, a row with `referenceSource`
      gets `readOnly: true` and shows one line, "Applies to all sales channels; edit it in the
      all-channels view". No per-channel Save or Reset is offered;
    - with no contribution registered for the source (the `useAdminZone` probe is empty, as for an admin
      without `catalog:read`), the row shows the count through the single key `settingReference.count`
      ("Chosen: 2" / "Wybrano: 2"; `settingReference.none` when empty) and the reason, with no text
      input and no Reset;
    - the zone props carry no `invalid`; a server refusal shows at the page's Save.
- [x] T025 [US2] [US6] Implement:
  - the zone name and `SettingsSettingInputZoneProps` in `CT/admin-contributions.ts` (documented like
    `settings.setting.after`, L783–800; `contracts/admin-ui.md` §1);
  - the branch in `packages/modules/settings/src/admin/components/SettingRowEditor.tsx` (L270–300): a
    `useAdminZone` probe, then `<AdminZone>` or the fallback. No admin-kit change;
  - the zone branch, selected by `referenceSource` being set (`multiple` = `valueType === 'string_list'`);
  - the channel-context rule (N-03): rows with `referenceSource` are edited at the all-channels level only,
    and in a channel context the host passes `readOnly: true` and renders the reason line;
  - copy `settingReference.{count,none,unavailableReason,allChannelsOnly}` in
    `packages/modules/settings/i18n/{en,pl}.json`, both languages.

**Verification**: T024; `pnpm --filter admin exec vitest run test/modules/settings/setting-row-zone.test.tsx test/modules/settings/setting-row-labels.test.tsx test/modules/settings/SettingsPage.write-permission.test.tsx` (unmodified, green).

### Phase 12 — Catalogue attribute picker contribution (US2, US6; FR-006, FR-026)

- [x] T026 [US2] [US6] Failing test `AT/modules/catalog/AttributeReferenceInput.test.tsx` (new), mounted
  with zone props and a fetch fake of `/api/v1/admin/catalog/attributes`:
  - labels are in the admin's language, and the search matches label and key;
  - multiple: attributes of every type are offered, including a `multiselect` and a text (`string`)
    attribute (FR-006, N-04). Add three, reorder with *Move up* and *Move down* (keyboard), remove one.
    `onChange` receives the ordered array, and an attribute already chosen is not offered;
  - single + `single_select`: only single-select attributes are offered (stored `enum` and `select`;
    not `multiselect`), and *Clear* sends `''`;
  - a stored unknown key, and (single) a stored key that is not single-select, show as *Unavailable
    attribute* with remove. The list keeps its order, and the raw key is never rendered as text;
  - `readOnly` renders a plain ordered list of labels, not disabled inputs (U5);
  - *Move up* / *Move down* carry `aria-label`s with the position ("Move Colour up, 2 of 4") (U5);
  - the picker renders no quote-specific copy: the more-than-4 hint and the no-kind hint live in the
    `quote_requests` setting descriptions (T036);
  - a label containing markup is rendered as text (S7).
- [x] T027 [US2] [US6] Implement `CAT/src/admin/zones/AttributeReferenceInput.tsx` and register it in
  `CAT/src/admin/index.ts` (`contracts/catalog.md` §4: `match: { referenceSource: 'catalog.attribute' }`,
  `requiredPermission: 'catalog:read'`). Reuse kit primitives: `AK/reorder/{useReorderList,ReorderControls,ReorderAnnouncer}`
  for ordering, and the existing search-input-plus-list pattern of the kit pickers (e.g.
  `AK/dictionary-picker/`). `/api/v1/admin/catalog/attributes` is unpaginated, so it is filtered
  client-side. Copy `settingsAttributeInput.*` goes in
  `CAT/i18n/{en,pl}.json`, both languages.

**Verification**: T026; `pnpm --filter admin exec vitest run test/modules/settings/setting-row-reference-input.test.tsx`;
`pnpm --filter @endora-commerce/mod-catalog run typecheck`.

---

## Block C1 — Catalogue backend (stream C; phase 14 first, with phase 17; then phases 13 and 15)

**Re-measure at block start (phases 13 and 15).** Product visibility moved these, so the line numbers in
T030, T035 and `contracts/catalog.md` are stale. On `d2cf3f0860`:
- Links: `product-link.service.ts` `listForAdmin` L213 (now takes a `hidden: HiddenProducts` argument),
  `listForStorefront` L371; `listLinksBySourceIds` `catalog-product-read.service.ts` L274; link routes
  `routes.admin.ts` L1890–1950. The `productLinkService` port binding (`index.ts` L1361) is **already** an
  adapter over the internal service: narrow it, do not add a second one.
- A new admin link reader (`listForAdminEditor`) must leave out hidden targets as `listForAdmin` does. An
  admin read that takes a scope takes it as a **required first** parameter and joins `SCOPED_METHODS` in
  `CAT/src/backend/services/admin-scope-required.test.ts`; run that file and
  `CTT/catalog/visibility-route-inventory.test.ts` [PG].
- List: `#adminListFilters` L2219, called with `visible` from `listProducts` (L2089) and
  `resolveProductIds` (L2342). `listProducts` has two predicates the new filter must join: `narrowed`
  (else the filter is skipped) and `visibilityOnly` (else the total is summed from the badges, which
  ignore it). The badges (`#productListCounts`) take only the visibility clause
  today and ignore every other filter, so settle what T033 means by "`counts` equal the rows" before
  writing it.
- Variant qualification: `variantPredicate` is used at L2716; T035's `EXISTS` follows that use.

### Phase 13 — Accessory link kind (US4, FR-033–035)

- [x] T028 [P] [US4] Failing tests in `CT/catalog-product-link-kinds.test.ts` (new file, following the
  `catalog-*.test.ts` naming):
  - `productLinkKindSchema` still has exactly three members and refuses `accessory`;
  - `adminProductLinkKindSchema` accepts four;
  - `bulkCreateLinksRequestSchema` accepts `accessory`.
- [x] T029 [P] [PG] [US4] Failing tests in `CTT/catalog/product-links.test.ts` (extend):
  - admin create, list, reorder and delete an `accessory` link (`catalog:write`);
  - creating an `accessory` link writes one audit entry through the existing `product_link.*` Command,
    with the kind in its state (FR-029, A-14). Without `catalog:write` → 403;
  - the same target may be both `cross_sell` and `accessory`;
  - public `GET /api/v1/catalog/products/:id/links` without `kind` returns no accessory;
    `?kind=accessory` → 400;
  - the public product detail `links` and the external API-key detail carry no accessory;
  - `catalogProductReadPort.listLinksBySourceIds(ids)` and the `productLinkService` port's
    `listForAdmin(id)` return no accessory; `listAccessoryLinksBySourceIds` returns them by position;
  - `GET /api/v1/cart/upsells` is unchanged;
  - product duplication copies accessory links;
  - **FR-035 canary group** (S3, `describe('FR-035 accessory never leaves admin')`): with one accessory
    link seeded, every non-admin reader omits it — public `/links`, PDP detail `links`, the API-key
    detail, `listLinksBySourceIds`, the port `listForAdmin`, and any search document or feed that
    carries links (grep `listForStorefront` / `listLinksBySourceIds` callers at build time and list
    them in the test); `?kind=accessory` → 400; `productLinkKindSchema.options` has exactly three
    members;
  - the check migration's `down()` deletes accessory rows before restoring the old check (S3).

  *Built:* the migration case runs in its own rolled-back transaction, in
  `IT/catalog/product-link-accessory-kind-migration.test.ts`, with the statements taken off the shipped
  class (precedent `IT/catalog/product-status-drop-draft-migration.test.ts`). The `product_link.bulk_create`
  Command's state gains `kinds`; it is the request's only entry since #2474
  (the route's per-link `product_link.create` entry is gone).
- [x] T030 [US4] Implement:
  - the scaffold `migration:new -- --module catalog --name product_link_accessory_kind` (`data-model.md` §2.1);
  - `StoredProductLinkKind` in `CAT/src/backend/entities/product-link.entity.ts`;
  - one shared helper `PUBLIC_LINK_KINDS` with a **positive allow-list**
    `kind in ('related','up_sell','cross_sell')`, never `kind <> 'accessory'` (S3), used by every
    non-admin reader: `listForStorefront` (`product-link.service.ts` L362–369), the port's
    `listForAdmin`, `CatalogProductReadService.listLinksBySourceIds` (L243–254) and the API-key detail;
  - an internal `listForAdminEditor` that includes accessories, and the new
    `listAccessoryLinksBySourceIds`;
  - the `productLinkService` port binding (`CAT/src/backend/index.ts` ~L1284) becomes a narrowing
    adapter over the internal service, implementing the unchanged `CatalogProductLinkPort`. The admin
    routes keep the internal instance (research R-5 *Writes*);
  - the `routes.admin.ts` link routes switch to the admin schemas;
  - contracts per `contracts/catalog.md` §1;
  - then `composer:generate`.

**Verification**: T028, T029 [PG]; `pnpm --filter @endora-commerce/mod-catalog exec vitest run src/backend/services` (link-related files only).

### Phase 14 — Primary image port (US2). Needed by phase 17.

- [x] T031 [PG] [US2] Failing test `IT/catalog/gallery-primary-image-urls.test.ts`:
  - precedence: the thumbnail label wins, then base_image, then the first by position, then legacy
    `product_assets`;
  - the map holds one entry per requested id, as `baseImageUrls`: `null` for a product without images and
    for an unknown id;
  - a `null` channel answers the global gallery.
- [x] T032 [US2] Add `primaryImageUrls` to `CatalogGalleryPort` (`CT/catalog.ts` L3914, beside
  `baseImageUrls`) and to its implementation `CAT/src/backend/services/gallery.service.ts` (the
  `galleryService` registration, `CAT/src/backend/index.ts` L1331), delegating to
  `CAT/src/backend/services/primary-asset-url.ts` `resolvePrimaryAssetUrls`.
  - The doc comment says it has **no policy**: it answers for any id, so callers pass vetted ids only.
  - The method is required, never optional (`check:port-shape` refuses optional methods). Callers need no
    change, but code that **implements** the port does. The contracts changeset carries the upgrade note:
    "an implementation or a test fake of `CatalogGalleryPort` outside this repository must add
    `primaryImageUrls`". In-repo fakes are cast (`as unknown as CatalogGalleryPort`,
    `backend/test/unit/comparisons/*`), so the compiler will not point at them; none needs the method.

**Verification**: T031 [PG]; `pnpm --filter backend run check:port-shape`;
`pnpm --filter backend run check:release-intent -- --since origin/master`.

### Phase 15 — Admin list attribute filter, product- and variant-level (US3; FR-011, FR-015; Q-10, Q-12)

- [x] T033 [PG] [US3] Failing tests: extend `CTT/catalog/products-admin-list-filters.test.ts`.
  - **Product-level:**
    - one key with one value; one key with two values (OR); two keys (AND);
    - a multiselect product matches a value in its array;
    - a number attribute matches whether it is stored as a JSON number or as a string; the same for
      booleans.
  - **Variant-level** (`isVariantAxis = true`), with fixtures P1 (variants L-blue and M-red),
    P2 (L-red) and P3 (no variants):
    - `size=L` → P1, P2;
    - `size=L&colour=red` → **P2 only** (Q-12: one and the same variant);
    - `size=L&size=M&colour=red` → P1, P2;
    - P3 never matches a variant-level filter;
    - a soft-deleted variant does not count;
    - P1 is listed once when both its variants match.
  - **Mixed:**
    - a product-level key plus two variant-level keys AND together;
    - combined with `status`, `type`, `q`, `archived=only`;
    - `pagination.total` equals the rows. `counts` ignore the attribute filter, as they ignore every
      other filter of the list (the search included): they stay narrowed by visibility only (corrected at
      build, stage 4; `contracts/catalog.md` §3).
  - **Refusals:**
    - a non-filterable key → 400 `FILTER_NOT_ALLOWED` with path `filter[attr.<key>]`;
    - more than 10 keys or more than 20 values → 400;
    - a bad number or boolean → 400.
  - No filter → a reply identical to today's.
  - **Restricted admin** (FR-015, A-10): an admin whose 202 visibility rules hide P2 gets P1 only for
    `size=L`, and the totals agree.
  - **Hidden variant** (S1, 202 FR-040): P4 is visible but its only L variant is hidden from the admin
    → P4 is **not** listed for `size=L`. The same filter through `resolveProductIds` ("select all
    matching") with the restricted admin returns the same set, and `counts` equal the unfiltered ones.
  - **Narrowed** (stage 4): a restricted admin's request with an attribute filter and nothing else counts
    as narrowed and never takes the `visibilityOnly` path (total = the filtered rows, not the badge sum).
  - **Key edge cases** (S8): an attribute key containing a dot, and the key `__proto__`, are looked up
    exactly (400 when not filterable, never a prototype hit); more than 50 value terms in total → 400.
- [x] T034 [PG] [US3] Scaffold the two migrations of `data-model.md` §2.2 (plain `create index if not
  exists`, no `concurrently`; each header copies the note of
  `packages/modules/analytics/src/migrations/20260912T125655_analytics_events_tenant_scope_indexes.ts`:
  the build runs inside the one `allOrNothing` migrate transaction and holds its SHARE lock for the
  whole run, and ops may pre-create the index `CONCURRENTLY` under the exact name, F5).
  - Seed 50k products and 150k variants in the test database, then record `explain (analyze, buffers)`
    for the four requests of research R-8 in the PR description.
  - The bar: no sequential scan of `product_variants` for the variant-level requests, and p95 over five
    runs under 200 ms.
  - The plans show that archived products are intended in the result when `archived` asks for them, and
    that 202's visibility predicate is applied as a filter on top of the GIN bitmap without turning it
    into a sequential scan (F7).
  - If the bar is missed, stop and report before changing the query shape.

  *Measured (stage 4, 2026-12-16)* on a clone of the migrated test template: 50 000 products (30 000
  configurable with five variants each, 150 000 variants, 2 % soft-deleted, 2 % of products archived), both
  GIN indexes, the statements exactly as the service builds them (literals inlined), planning + execution
  over five runs after one warm-up. Worst run: (a) page 2.2 ms, count 7.4 ms; (b) page 4.8 ms, count 58 ms;
  (c) page 51 ms; (d) count 72 ms; (c) and (d) for a restricted admin (202 predicates on products and the
  variant `EXISTS`) 57 ms and 49 ms. **No sequential scan of `product_variants`** in any plan: (b)'s count
  builds a BitmapOr over `product_variants_variant_attribute_values_gin` into a hash semi join; the pages and
  (c)/(d) probe `product_variants_parent_product_id_index` per candidate product. (a) uses the products GIN
  BitmapAnd for the count and `products_created_at_index` for the page. (c)/(d) scan `products`
  sequentially for the `q` `LIKE '%…%'`, which has no index today, with 202's predicates applied as index
  probes on `product_catalogue_prices_pkey` / `variant_catalogue_prices_pkey`. `archived` only drops or
  flips the `archived_at` clause. The seed script is not committed.
- [x] T035 [US3] Implement `filter[attr.<key>]`:
  - in `CAT/src/backend/routes.admin.ts` (L657–740);
  - in `adminProductListFiltersSchema` (`CT/catalog.ts`);
  - in `CatalogAdminService.#adminListFilters` (`catalog-admin.service.ts` L2032), shared by
    `resolveProductIds`.

  Attribute lookup is a `Map` built from `listAll()` (S8). The total of value terms is capped at 50 per
  request (S8). The list and counts queries run under `set local statement_timeout` (5 s) (S8). The
  variant `EXISTS` ANDs 202's variant-qualification predicate, so a hidden variant cannot qualify its
  product (S1). Product-level keys become containment disjuncts on `p.attribute_values`. **All** variant-level keys
  go into **one** `exists (… product_variants v where v.parent_product_id = p.id and v.deleted_at is null and …)`
  (`contracts/catalog.md` §3). Parameters are bound and never interpolated.

**Verification**: T033 [PG]; `pnpm --filter backend exec vitest run test/contract/catalog/products-list-filtered-paging.test.ts test/contract/catalog/products-admin-list-archived.test.ts` [PG].

---

## Block D1 — Quote settings (stream Q; after Block R phase 10)

### Phase 16 — The two settings and their write validator (US2, US6; FR-006, FR-026, FR-029, FR-032)

- [x] T036 [US2] [US6] Failing unit test `QR/src/backend/line-settings.test.ts` (precedent
  `consolidation-setting.test.ts`):
  - the two manifest entries have the codes, value types, `referenceSource`, `referenceFilter` and
    defaults of `data-model.md` §1.5;
  - both bundles carry `settingLabels.<code>.name` and `.description`, each at most 120 characters; the
    columns description says every admin who handles quotes sees these values, including admins
    without catalogue access (Q-14);
  - the columns description also says the quote table scrolls horizontally beyond 4 columns (Q-16, U1),
    and the kind description says the per-kind summary stays hidden while none is chosen (U5). The
    picker owns no quote copy;
  - `resolveLineAttributeColumns()` returns the stored order and reads the **global** value only (a
    per-channel row, if one existed, is ignored);
  - `resolveKindAttribute()` returns `''` by default and reads the global value only.

  *Note (PR review):* both settings ship with `hidden: true` — nothing reads them until the quote line
  table lands, so they are off the Settings page and the generic settings routes answer `404` for them.
  The H1/D2 PR that adds their consumer un-hides them. Until then T037 drives the write rule through
  the settings admin service rather than `PUT` on the generic route, and asserts the `404`.
- [x] T037 [PG] [US2] [US6] Failing contract test `CTT/quote_requests/line-settings-validator.test.ts`
  (new), through `PUT` on the generic settings route (as `CTT/settings/admin-set-value.contract.test.ts` L71):
  - columns:
    - an unknown key newly added → 400 at `value[i]`;
    - two known keys → 200, and the order is kept on read;
  - kind:
    - a `multiselect` attribute → 400;
    - a `select` attribute → 200, and a stored-`enum` attribute → 200 (both single-select);
    - `''` → 200;
  - after the stored column attribute is deleted, re-saving the same list (with the now-unknown key)
    → 200, so the entry stays until it is removed;
  - removing it → 200;
  - a channel-targeted write (`scope` naming sales channels) to either code → 400, nothing stored (N-03:
    the settings are store-wide and a per-channel value would be silently ignored);
  - module off → the validator is absent and the settings are not editable (as T046).
- [x] T038 [US2] [US6] Implement:
  - the two entries and `QUOTE_REQUESTS_SETTING_CODES.{LINE_ATTRIBUTE_COLUMNS,KIND_ATTRIBUTE}` in
    `QR/src/manifest.ts`;
  - the labels in `QR/i18n/{en,pl}.json`, both languages;
  - the global readers in `QR/src/backend/index.ts` (the `default_validity_days` pattern, ~L626);
  - `QR/src/backend/services/line-settings-validator.ts`, registered on the `SettingWriteValidator`
    registry from the module's boot hook (precedent: `settings`' `shop-logo-validator.ts`), reading
    attributes through `catalogAttributeReadPort.listAll()`. It refuses any write with a non-empty
    `targetedChannelIds` (N-03).

**Verification**: T036, T037 [PG]; `pnpm --filter @endora-commerce/mod-quote-requests run typecheck`.

---

## Block D2 — Quote catalogue reads and suggestions (stream Q)

### Phase 17 — Line catalogue (US2, US6; FR-005, FR-007, FR-009, FR-010, FR-026, FR-027). Needs T009, D1, C1 phase 14.

- [x] T039 [US2] [US6] First, failing contract tests and then the schemas `quoteLineCatalog*` and
  `QUOTE_LINE_CATALOG_LINES_MAX` in `CT/quote-requests.ts` (`contracts/quote-line-api.md` §3; moved
  out of PR 1). Then failing unit tests `QR/src/backend/services/line-catalog.test.ts`, with port fakes:
  - the sku is the variant's, else the product's; the variant's own value wins;
  - labels are in the admin language with the default as fallback; multiselect values are joined;
    booleans read yes/no;
  - unknown column keys are dropped and the order is kept;
  - a kind attribute that is missing or no longer single-select (`enum`/`select`) → `kind: null`; a deleted option →
    `kindValue: null`;
  - a deleted or archived product → the neutral entry (`contracts/quote-line-api.md` §3);
  - **visibility** (FR-007, FR-009, FR-010; Q-13, S2), with a fake of the seam's `visibleLines`:
    - a line it answers `false` gets the neutral entry, equal to an unknown id's;
    - a **hidden variant of a visible product** gets the neutral entry too, with no product thumbnail, sku or
      product-level value; a sibling line on a visible variant of that product keeps its full entry;
    - the product, variant and gallery fakes never receive an id that no visible line names;
    - every line hidden (`no_category`) → none of those three ports is called, every entry is neutral, and
      `columns` / `kind` are unchanged;
    - `visibleLines` is called once per request, with the operator the caller passed;
    - a rejection of `visibleLines` rejects the read.
  - the thumbnail is the product's, from the `primaryImageUrls` map;
  - one call per port per request (no per-line calls).

  Extend `QR/src/backend/services/admin-product-visibility.test.ts` for `visibleLines`: module absent → all
  `true`, port never resolved; unrestricted → all `true`, `checkLines` never asked; restricted → the
  port's `visible` per line, in order; ids reach the port in lower case; an `admin` operator with an empty
  id throws; a port failure while present rejects.
- [x] T040 [US2] [US6] Implement `QR/src/backend/services/line-catalog.ts` (R-7) over
  `line-attribute-values.ts` (T009).
  - Add `visibleLines(operator, lines): Promise<ReadonlyArray<boolean>>` to `QuoteLineVisibility`
    (`QR/src/backend/services/admin-product-visibility.ts`), over `lineCheckScope` and the shell's
    `checkLines` (R-7 *Visibility*). This is the line-catalogue half of the former T045.
  - The service takes `operator: AdminLineCheckOperator` as its required first argument, calls `visibleLines`
    before any product, variant or gallery read, and passes on only the ids that visible lines name.
  - One shared constant is the neutral entry for hidden, unknown, deleted and archived.

  *Built (recorded at stage 4):* attributes are read with **one** `catalogAttributeReadPort.listAll()` per
  request and looked up through a `Map`; research R-7 named `getByIdOrKey` / `optionLabelIndex`, but
  `getByIdOrKey` calls `listAll()` itself, so one call serves every column, the kind attribute and their option
  labels.
- [x] T041 [PG] [US2] Failing contract tests `CTT/quote_requests/line-catalog.test.ts`.

  **Setting the two settings.** They are `hidden`, so the generic settings routes answer 404. Create the
  attributes first (the write validator checks them), then write through the settings admin service, as
  `CTT/quote_requests/line-settings-validator.test.ts` does:
  `h.settings.adminService.setValueForAllChannels(code, value, null, { actorAdminUserId: null })`. Reset
  through the same service (`[]`, `''`), never by a raw `em` write: the routes read the settings through the
  cached reader, and only the service invalidates that cache.

  Cases:
  - `GET :id/line-catalog` with `rfqs:handle` and **without** `catalog:read` → 200;
  - another organization's quote outside the admin's reach → 404, as `GET :id`;
  - `POST line-catalog` without `catalog:read` → 403;
  - more than 200 lines → 400; an unknown key in the body → 400;
  - an invalid body **and** no `catalog:read` → 403, not 400: the permission array runs first (S10);
  - `GET :id/line-catalog` loads the quote through `findVisibleForAdmin` before any catalogue read (S10);
  - **restricted admin** (Q-13, S2; moved here from T043), on `backend/test/helpers/visibility-lines-fixture.ts`.
    From both the GET and the POST:
    - a hidden product (`102`) and a hidden variant of a visible product (`cfg.blue`) answer the neutral
      entry, equal to that of a random id (POST); the visible `101` and `cfg.red` answer full entries;
    - the same lines the write side refuses (`422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY` on create) are exactly
      the neutral ones;
    - a role with `rfqs:handle` (and `catalog:read` for the POST) and no mapping (`no_category`) gets only
      neutral entries;
    - a platform administrator gets full entries for all of them;
  - POST ids in upper case answer under the lower-case key.

  Extend `IT/product_visibility_rules/off-state.lines.test.ts` with both routes:
  - `product_visibility_rules` off, on each axis: the restricted admin's reply equals the platform
    administrator's, and no port method is called;
  - present but `resolveScope` throws → 5xx from both routes, never an unfiltered reply.
- [x] T042 [US2] Add both routes in `QR/src/backend/routes.admin.ts` (guards as a `preHandler` array, as
  `packages/modules/settings/src/backend/routes.admin.ts` L321/L341, S10), inside the module's route
  registration, with the compositions in `QR/src/backend/index.ts` / `plugin.ts`.
  - **Operator.** Both routes resolve it as `GET :id` does:
    `RfqAdminService.operatorOf(await resolveAdminContext(request))`. The resolver answers 401 without an
    admin actor, and `lineCheckScope` throws on an empty id. There is no system path: `commandPortOperator`
    is for the command port only.
  - The static `line-catalog` segment is declared before `/:id`.
  - Extend the manifest's `adminProductVisibilityPort` edge (`QR/src/manifest.ts` ~L484): `whenAbsent` and
    `reason` also name the line catalogue, which is then not narrowed.

**Verification**: T039, T041 [PG] (`line-catalog.test.ts`, `off-state.lines.test.ts`); T046's line-catalogue
route cases [PG]; `pnpm --filter @endora-commerce/mod-quote-requests run typecheck`.

### Phase 18 — Accessory suggestions (US4; FR-017–019). Needs phase 17 and C1 phase 13.

- [x] T043 [PG] [US4] First, failing contract tests and then the schemas `quoteAccessorySuggestions*` in
  `CT/quote-requests.ts` (`contracts/quote-line-api.md` §4; moved out of PR 1). Then failing tests
  `CTT/quote_requests/accessory-suggestions.test.ts`:
  - two products sharing an accessory → it is listed once, with both in `suggestedBy`, ordered by the
    first suggester and then by link position;
  - inactive, archived or deleted accessories are left out;
  - a product with no accessories → an empty list;
  - one level only: an accessory's own accessories are not listed;
  - `catalog:read` is required;
  - **restricted admin** (FR-015, FR-019, A-10): an accessory hidden from the admin by 202's rules is
    left out, and a visible one remains;
  - a **hidden source** id in `productIds` yields no suggestions and does not appear in `suggestedBy`
    (Q-13, S2);
  - an invalid body and no `catalog:read` → 403 (S10).

  (The restricted-admin line-catalogue cases moved to T041.)
- [x] T044 [US4] Implement `QR/src/backend/services/accessory-suggestions.ts` and the route
  `POST /api/v1/admin/quote-requests/accessory-suggestions`.
- [x] T045 [US4] Apply `QR/src/backend/services/admin-product-visibility.ts` in two places:
  - suggestion targets are filtered;
  - hidden **source** ids are dropped from the request before links are read (S2).

  The line-catalogue half of this task moved to T040 (phase 17): products can already be hidden, so the
  line-catalogue routes must not ship without it.

**Verification**: T043 [PG].

### Phase 19 — Module off-state (X; FR-031)

- [ ] T046 [PG] [X] Extend `IT/quote_requests/off-state.test.ts`. With the module off:
  - both line-catalogue routes (row 3, phase 17) and the suggestions route (row 4) are absent;
  - the two settings are not editable and keep their values;
  - the line-settings validator is not consulted;
  - the separator and description data stay in the tables;
  - the catalogue's accessory links stay editable throughout (FR-031 edge case).

  After switching the module back on, everything is restored.

  Also add `AT/modules/quote_requests/line-settings.off-state.test.tsx`: with the module off, the two
  setting rows are absent from the Settings screen. (`catalog` off while quotes are on cannot happen:
  `quote_requests` depends on `catalog`.) While the two settings are `hidden` this admin test would pass
  for the wrong reason, so it is written with the un-hide, in H1 (T067/T068). The line-catalogue route
  cases of this task land with phase 17.

  *Status (stage 4):* the row 4 cases are done — `208 — the accessory suggestions route is absent while off,
  and restored after` (both axes) and `208 — accessory links stay editable in the catalogue while
  quote_requests is off` (both axes), in `IT/quote_requests/off-state.test.ts`. The settings and validator and
  the stored-data cases remain open with H1, so the box stays unticked.

  *Status:* the row 3 (line-catalogue) cases are done — `208 — both line-catalogue routes are absent while
  off, and restored after` in `IT/quote_requests/off-state.test.ts`, both axes, with phase 17. The
  suggestions route (row 4), the settings and validator, the stored data and the accessory-link cases
  remain open, so the box stays unticked.

**Verification**: T046 [PG]. Its admin test runs in H1.

**Review checkpoint R1** follows Blocks A, B, R, C1, D1, D2 and E.

---

## Block E — PDF (stream P)

### Phase 20 — Generic dividers (`document_templates`, FR-023)

- [x] T047 [P] [US5] Failing tests in `CT/document-templates.test.ts` for `documentItemDividerSchema`.
- [x] T048 [P] [US5] Failing tests in `DT/src/backend/rendering/items-table.test.ts`:
  - sections mode: a divider before an item, one at a section's end (before the section totals), and
    one in the ungrouped section;
  - flat mode: global order, including a trailing divider;
  - field grouping (by `attributes.x` and by `sku`): no divider row;
  - row numbers, `showItemCount`, subtotals and totals are unchanged by dividers;
  - a registration without `dividers` renders exactly as today;
  - a divider label `'{{customerName}} <script>x</script>'` is printed literally: it never passes
    through merge-field `interpolate` (S9).
- [x] T049 [US5] Implement:
  - the optional `dividers` / `sampleDividers` on the collection registration
    (`DT/src/backend/registry/document-type-registry.ts`);
  - the rows in `DT/src/backend/rendering/items-table.ts`;
  - the canvas in `DT/src/admin/blocks/items-table/canvas.tsx`, test-first in
    `AT/modules/document_templates/items-table-editor.test.tsx`: a sample divider is shown in sections
    and flat modes, and hidden in field mode.

**Verification**: T047, T048; `pnpm --filter admin exec vitest run test/modules/document_templates/items-table-editor.test.tsx`.

### Phase 21 — Existing templates (FR-002 as amended, Q-8, R-12)

- [x] T050 [PG] [US1] Failing test `IT/document_templates/quote-line-description-detail-migration.test.ts`
  covering every case in `contracts/document.md` §3. Two of those cases are the amended FR-002 rule:
  - a template with `detailRow.enabled = false` is left unchanged;
  - a template with no `detailRow` is left unchanged and gets no row.

  The test also asserts that the migration logs the ids of the rows it skipped, and (F13):
  - it walks `content` **and** every `zones` entry of each language tree;
  - it inserts after `lineNote`, else at the end;
  - a re-run changes nothing and keeps `version` and `updated_at`;
  - every rewritten template still validates. That requires `lineDescription` in the quote field
    registry, which T053 adds. Phases 21 and 22 ship in the same PR (plan § Delivery, PR 1), and the
    validation assertion is switched on once T053 has landed, so no merge carries the migration without
    the field.
- [x] T051 [US1] Scaffold `migration:new -- --module document_templates --name quote_line_description_detail`,
  modelled on `DT/src/migrations/20261107T110328_document_templates_invoice_seeded_labels.ts`. The header
  states ownership, the frozen literals and the no-op `down()`. Register it and run `composer:generate`.
  The release note (A-04) is written in T076 and T077. The header explains the label choice: the
  built-in layout's own label per language tree ('Opis' for `pl*`, else 'Description'), frozen as
  literals so later copy edits do not change what the migration wrote (F13).

**Verification**: T050 [PG]; `pnpm --filter backend exec vitest run test/integration/document_templates/invoice-seeded-labels-migration.test.ts` [PG].

### Phase 22 — Quote PDF (US1, US5). Needs Block A (T009 included).

- [x] T052 [US1] [US5] Failing tests:
  - `QR/src/backend/document/quote-lines.test.ts`: the field list (L246–252) gains `lineDescription`
    after `lineNote`; the item value; blank → `null`;
  - `QR/src/backend/document/data-builder.test.ts`: `lineDescription` and `separators` in the data;
  - `QR/src/backend/document/quote-request-document-type.test.ts`:
    - the built-in layout's detail row has the note, then the labelled description, in both trees;
    - the collection's `dividers` maps `lineIndex` to `beforeItemIndex`, including the section end;
    - separators of line-less groups are dropped (FR-023 as amended);
    - sample dividers exist;
    - a description and a separator title holding `<script>` and `{{customerName}}` reach the PDF as
      literal text (S9).
- [x] T053 [US1] [US5] Implement in `QR/src/backend/document/{quote-lines,data-builder,built-in-layout,texts,sample}.ts`
  and `quote-request-document-type.ts` (register `dividers`). `document-service.ts` loads separators
  beside `loadArrangedQuoteLines`.
- [x] T054 [PG] [US1] [US5] Extend `CTT/quote_requests/pdf-export.test.ts`: a quote with a description and
  two separators renders (200, PDF bytes). The document data the renderer received holds both. Assert
  through the module's data-capture seam if the test already has one; otherwise add a data-builder
  integration case to `IT/quote_requests/document-template-column.test.ts`.

**Verification**: T052, T054 [PG]; `pnpm --filter @endora-commerce/mod-quote-requests exec vitest run src/backend/document`.

---

## Block F — Storefront (stream S; after Block B)

### Phase 23 — Offer, and the draft view's submit body (US1, US5; FR-001, FR-002, FR-023; US2-8, US6-6)

- [x] T055 [US1] [US5] Failing tests `ST/account/quote-offer-lines.test.tsx`:
  - the description shows under its line, after the customer note, with the label "Seller's note:" /
    "Opis od sprzedawcy:" (owner decision; the PDF keeps "Description" / "Opis");
  - separators render at their positions in grouped and flat offers;
  - a separator in a group with no product line is hidden with that group (FR-023 as amended);
  - **parity** (A-18, N-05): on a 10-line quote with three groups and four separators, the rendered row
    order equals a **fixed literal** of expected row keys written in the test (for example
    `['g1:head','sep:A','line:1','line:2','sep:B','line:3', …]`), not the output of
    `interleaveSeparators`. The same literal is reused by T052's PDF case;
  - no thumbnail and no per-kind summary appear;
  - section totals are unchanged;
  - the separator row and the description label use no raw colour class (assert the class lists, A-16);
  - the separator band uses the storefront tokens of `contracts/admin-ui.md` §4
    (`bg-surface-alt text-fg … border-line`) and `break-words`, so a 120-character title wraps at 360 px (U3);
  - a description and a separator title holding `<script>` and `{{customerName}}` render as text (S9).
- [x] T056 [US1] [US5] Implement:
  - `storefront/lib/api/rfq.ts` types;
  - `storefront/components/line-groups/GroupedLineRows.tsx` (optional `separators`, `interleaveSeparators`);
  - `storefront/app/(account)/quote-requests/[id]/page.tsx` (L258–280);
  - `storefront/lib/i18n/messages/account.ts` (`lineDescriptionLabel`: en "Seller's note:", pl "Opis od
    sprzedawcy:");
  - the empty-group rule through `interleaveSeparators({ omitEmptyGroups: true })` from contracts; no
    local re-implementation.
- [x] T057 [US1] [US5] Test `ST/account/quote-draft-view-lines.test.tsx`: the body `RfqDraftView` submits
  carries neither `lineDescription` nor `separators`. That is a regression pin; no production change is
  expected.

  `RfqDraftView` shows nothing new (measured on `origin/master`). It is the browser-held basket of a
  request not yet sent, read from `lib/rfqDraft`, so it holds no server lines and therefore no separators
  or descriptions. `patchRfqDraft` has no storefront caller. The one storefront surface that shows a
  quote's server lines is `app/(account)/quote-requests/[id]/page.tsx`, covered by T055/T056.

**Verification**: T055, T057; `pnpm --filter storefront exec vitest run test/account/order-groups.test.tsx`;
`pnpm --filter backend run i18n:hardcoded`.

**Review checkpoint R2** follows Blocks F, G, H1, H2, H3 and C2.

---

## Block G — Kit picker and editor (stream K)

### Phase 24 — Quantities and selection view (US3; FR-012–014, FR-016)

- [x] T058 [US3] Failing tests:
  - `AT/kit/kit-product-browser.test.tsx`:
    - with `quantities`, each selected row has a quantity input defaulting to 1, kept across pages and
      filter changes;
    - the selection view lists all picks, with quantity edit and remove;
    - confirm passes `{...item, quantity}` in pick order;
    - quantity `0`, `1.5` or empty refuses confirm, naming those products ("enter a whole number of 1
      or more"), and keeps the selection;
    - a "Selected (n)" toggle shows the selection view; the confirm button is sticky and reads
      "Add n products"; below `sm` the dialog is full-screen (U5);
    - **no-fixed-price marker** (`specs/202-product-visibility-rules/` FR-043): a pick answered with
      `noFixedPrice: true` keeps it in the confirm payload (`{...item, quantity}`), also when it was picked on
      another page. The selection view shows `NoFixedPriceMarker` on it when `showNoFixedPriceMarker` is
      set, and nothing when it is not;
    - without `quantities` the dialog behaves exactly as today;
  - `AT/kit/kit-product-browser-selectability.test.ts`: `alreadyAddedSelectable` keeps the marker and
    allows selection.
- [x] T059 [US3] Implement in `AK/product-browser/{ProductBrowserDialog.tsx,types.ts,selectability.ts}`.
  The selection stores the whole `ProductBrowserItem`, never a field-by-field copy, and the selection
  view reuses the product cell that already renders the marker.
  Create `productBrowser.{quantity,quantityInvalid,selectionView,alreadyAddedMarker}` in **both**
  `packages/modules/_i18n/i18n/en.json` and `pl.json` (A-15), appended at the end of the
  `productBrowser.*` family.

**Verification**: T058; `pnpm --filter admin exec vitest run test/modules/orders/OrderCreatePage.product-browser.test.tsx test/modules/quote_requests/RfqCreatePage.product-browser.test.tsx` (unmodified, green).

### Phase 25 — Attribute filter bar, product and variant attributes (US3; FR-011; Q-10)

- [x] T060 [US3] Failing tests:
  - `AT/kit/kit-product-browser-filters.test.tsx`:
    - filterable attributes come from `/attributes/by-flag` and are shown in two groups, *Product* and
      *Variant* (by `isVariantAxis`);
    - option pickers for select/multiselect, yes/no for boolean, a typed value otherwise;
    - the query serialises to `filter[attr.<key>]` whatever the level;
    - AND across keys;
    - a 400 `FILTER_NOT_ALLOWED` shows a non-blocking error and keeps the selection;
    - "no matches" keeps the selection;
    - chips are removable;
    - filters are collapsed behind "Filters (n)"; the *Variant* group carries the help line "All variant
      filters must match the same variant" (U5);
  - `AT/kit/kit-product-browser-api.test.ts`: serialisation of `attributeFilters`.
- [x] T061 [US3] Implement `AK/product-browser/AttributeFilterBar.tsx` (new), wire it behind
  `attributeFilters`, and extend `product-browser-api.ts`. Create
  `productBrowser.filters.{title,productGroup,variantGroup,yes,no,valuePlaceholder,clearAll,remove,noMatches}`
  in **both** `packages/modules/_i18n/i18n/en.json` and `pl.json` (A-15).

**Verification**: T060.

### Phase 26 — Spanning rows in `LineGroupsEditor` (US5; FR-022)

- [x] T062 [US5] Failing tests in the kit's `LineGroupsEditor` test file (find it with
  `grep -rl LineGroupsEditor admin/test/kit`; create `AT/kit/kit-line-groups-spanning.test.tsx` if none).
  A line with `isSpanning`:
  - renders as one row in table layout;
  - drags, keyboard-moves and *Move to group*s like a line;
  - is announced with the caller's label.
- [x] T063 [US5] Implement the optional `isSpanning` in `AK/line-groups/LineGroupsEditor.tsx`.

**Verification**: T062; `pnpm --filter admin exec vitest run test/modules/quote_requests/RfqDetail.groups.test.tsx test/modules/quote_requests/RfqCreatePage.groups.test.tsx` (unmodified, green).

---

## Block H1 — Admin quote UI: helpers, components, read view (stream Q; after B, D2 phase 17, G)

**Re-measure at block start (H1–H3).** The page line numbers below are stale. On `d2cf3f0860`:
- `RfqDetail.tsx`: read table L1118–1248, hard-coded `colSpan` L1134, L1197, L1220, L1228, L1238;
  `ModifyCard` L1541; its `renderLine` L2088.
- `RfqCreatePage.tsx`: `productLine` L203, `appendLines` L646, dialog L1075, `renderLine` L1154.
- Both pages now render the no-fixed-price marker on quote lines, and both show the "outside your
  category" refusal on a line. Moving or re-wiring a row keeps them: `QuoteLinesReadTable` renders
  `NoFixedPriceMarker` by the rule at L1155 (`showsNoFixedPrice`), and H2/H3 pass `showNoFixedPriceMarker` to
  the dialog and carry `noFixedPrice` from the pick to the new line.
- A line hidden from the admin arrives as the neutral entry of T040; the UI adds no visibility rule.

### Phase 27 — Pure helpers and components

- [ ] T064 [P] [US5] [US6] Failing tests:
  - `AT/modules/quote_requests/lines-separators.test.ts` for `QR/src/admin/lines/separators.ts`:
    - editor list ↔ body mapping;
    - `lineIndex` counts product lines only;
    - insert, rename, move and remove;
  - `AT/modules/quote_requests/kind-summary.test.ts` for `kind-summary.ts`:
    - per-kind values sum, to the cent, to the net of the **priced** lines across 200 random lines;
    - when every line is priced, that sum equals `quoteNet`;
    - **an unpriced line** (A-06) counts in quantity, adds nothing to value, and leaves the per-kind value
      sum equal to the priced-lines net, not to a quote total;
    - *Unclassified* collects lines without a kind value, and an unknown option counts as *Unclassified*;
    - a line whose product is hidden from the admin (Q-13) arrives with `kindValue: null` and counts
      under *Unclassified*, with its quantity and (if priced) its value — a reading of Q-13, not a spec
      change.
- [ ] T065 [US5] [US6] Implement `QR/src/admin/lines/{separators,kind-summary}.ts`.
- [ ] T066 [US1] [US2] [US5] [US6] Implement the components and hook in `QR/src/admin/lines/`
  (`contracts/admin-ui.md` §1), test-first in `AT/modules/quote_requests/lines-components.test.tsx`:
  - a placeholder when there is no image;
  - the product link only with `catalog:read` and only when `exists`, opening in a new tab
    (`target="_blank"`, `rel="noopener"`);
  - empty attribute cells;
  - the description counter and error slot;
  - separator title validation, 1–120 characters;
  - `KindSummary` hidden when `kind` is null, and its total row labelled as the priced-lines total;
  - `KindSummary` is a `<table>` with a `<caption>`, `tabular-nums` cells, *Unclassified* last, and the
    total row "Priced lines total" (U5);
  - a line whose product is hidden from the admin (`exists: false`, Q-13) shows the placeholder, no
    attribute values, no link, keeps its stored name, and counts under *Unclassified* (Q-13, S2);
  - thumbnails are 40 px, `alt=""`, `loading="lazy"`; the product link's `aria-label` ends with
    "(opens in a new tab)" (U5);
  - `LineDescriptionField`: its label differs from the customer note's and carries the hint "Visible to
    the customer"; the counter appears only from 1800 characters (U4);
  - `SeparatorRow` edit mode: `aria-label` on the title input, counter and error linked through
    `aria-describedby` / `aria-invalid`, validation on blur and on save, a 44 px drag handle, and moves
    announced through the editor's existing live region (U4);
  - `AccessorySuggestions` renders inline below the section footer, never moves focus, announces through
    `role="status"`, uses `outline` Add buttons and "already on the quote" as text, and has loading,
    error (with *Retry*) and empty states (U5).

  Create **every** `quoteLines.*` key of `contracts/admin-ui.md` §5 in **both** `QR/i18n/en.json` and
  `pl.json` here (A-15), including `accessories.*` and `picker.*`. H2 and H3 may then land in either
  order and add only the history keys (T071).

**Verification**: T064, T066.

### Phase 28 — Read view (US1, US2, US5, US6)

- [ ] T067 [US1] [US2] [US5] [US6] Failing tests `AT/modules/quote_requests/RfqDetail.lines.test.tsx`:
  - columns as configured;
  - thumbnail or placeholder; product code; link with and without `catalog:read`; a deleted product;
  - the description labelled beside the unchanged note;
  - separators at their positions;
  - the summary present with a kind and absent without one;
  - with 0, 2 and 4 attribute columns, every spanning row (group heading, separator, section totals,
    grand total) has `colSpan` equal to the rendered column count (U2);
  - the identity column is sticky-left and the line total sticky-right (`sticky … bg-background`), each
    attribute column has a `min-w`, and the scroll container shows a scroll affordance (Q-16, U1);
  - a separator in a group with no product line carries the cue "Hidden from the customer: empty
    group" (U5);
  - a line answered with `noFixedPrice: true` and no agreed price above 0 still shows the marker;
  - **the two settings are un-hidden**: in `CTT/quote_requests/line-settings-validator.test.ts` [PG], replace the
    404 case with a `PUT` / `GET` through the generic route; write T046's
    `AT/modules/quote_requests/line-settings.off-state.test.tsx`.
- [ ] T068 [US1] [US2] [US5] [US6] Remove `hidden: true` from `quote_requests.line_attribute_columns` and
  `quote_requests.kind_attribute` (`QR/src/manifest.ts` L137, L152): H1 is the first block whose screen
  shows what they set (it settles "H1/D2" in T036's note). Document the two rows (T076). Then move the read
  table body (RfqDetail L1076–1200) into
  `QR/src/admin/lines/QuoteLinesReadTable.tsx`, and render it from `RfqDetail.tsx` (wiring only). Replace
  the hard-coded `colSpan` values at RfqDetail L1091, L1149, L1172, L1180 and L1190 with
  `columnCount = base + attributeColumns.length` passed to every spanning row (U2). Price columns stay
  separate in this spec (U1).
  **Restore the operator wording then** (review fix round 2 wrote what was true before a screen read the
  settings): the two settings rows in `QR/docs/quote_requests.md` and its Polish page (*Hidden for now*,
  "the line catalogue answers these values", "no admin screen shows a per-kind summary yet") and the
  `208-quote-requests-line-settings` changeset go back to what the operator sees on the quote lines and in
  the per-kind summary; re-pin the Polish page.

**Verification**: T067; `pnpm --filter admin exec vitest run test/modules/quote_requests/RfqDetail.reference.test.tsx test/modules/quote_requests/RfqDetail.minimum-warning.test.tsx test/modules/quote_requests/RfqDetail.groups.test.tsx`.

---

## Block H2 — Admin quote UI: Modify tab and history (stream Q; after H1, D2 phase 18)

### Phase 29 — Modify tab and history (US1, US3, US4, US5, US6)

- [ ] T069 [US1] [US3] [US4] [US5] [US6] Failing tests `AT/modules/quote_requests/RfqDetail.modify-lines.test.tsx`:
  - **US1:**
    - write, change and clear a description; the payload carries `lineDescription`;
    - a 400 at `items[i].lineDescription` shows on that line;
    - no field edits the customer note.
  - **US5:**
    - insert a separator in a group and ungrouped, rename it, drag it, move it to a group, remove it;
    - the payload `separators` matches;
    - *Split line* is not offered on a separator.
  - **US3:**
    - *Add products* in a section opens the dialog with quantities and filters;
    - confirmed picks arrive in that group in pick order, with their quantities;
    - a picked product below its minimum order shows the same minimum-order warning as a line added
      with *Add line*, and the save is not refused (A-19).
  - **US4:**
    - after an add, the suggestions panel lists the accessories once, with "suggested by", and marks
      those already on the quote;
    - a chosen accessory is added with its quantity after the first suggester's line;
    - dismissing adds nothing;
    - adding an accessory triggers no further suggestions.
  - **US6:** the summary follows unsaved quantity and price edits.
  - **Restore the operator wording when this screen ships the suggestions** (review fix round 2 wrote what
    was true while no screen suggested accessories): `productEditor.links.emptyAccessory` in
    `CAT/i18n/{en,pl}.json` (and `AT/modules/catalog/ProductEditor.accessory-links.test.tsx`, which now
    refuses "quote"/"suggest"), `CAT/docs/catalog/product-links.md` (the opening and the *Accessory* item),
    the *Accessory suggestions* opening in `QR/docs/quote_requests.md`, their Polish pages under
    `docs/i18n/pl/` (re-pinned), and the `208-catalog-accessory-links` changeset: accessories are suggested
    to the representative on admin quotes.
  - **Layout** (U1, U2): with 4 attribute columns the editor keeps identity sticky-left and line total
    sticky-right, and every spanning editor row spans the rendered column count; an empty group's
    separator shows the "Hidden from the customer" cue.
- [ ] T070 [US1] [US3] [US4] [US5] [US6] Wire `ModifyCard` (`RfqDetail.tsx` ~L1487–2140):
  - the `renderLine` pieces;
  - separator lines with `isSpanning`;
  - section footers;
  - the dialog;
  - `AccessorySuggestions` (`useAccessorySuggestions.ts`);
  - `KindSummary`;
  - the body mapping via `separators.ts`.

  Uses only keys T066 created.
  **Restore the operator wording of the attribute filter then** — this is the first task that passes
  `attributeFilters` to the dialog (no H1 task does; H3 does it on the create screen): `CAT/docs/catalog.md`
  *By attribute value* ("for integrations through the admin API; no admin screen offers this filter yet"),
  its Polish page (re-pinned) and the `208-catalog-accessory-links` changeset ("No admin screen offers the
  filter yet") go back to naming the quote product picker.
- [ ] T071 [US1] [US5] Test-first in `AT/modules/quote_requests/RfqDetail.history.test.tsx` (extend), then:
  - add the five sentences to `QR/src/admin/pages/RfqHistory.tsx` `changeSentence`; the test feeds a
    title and a description holding `<script>` and `{{customerName}}` and asserts literal text (S9);
  - add the keys to `QR/i18n/{en,pl}.json`, both languages.

**Verification**: T069, T071; `pnpm --filter admin exec vitest run test/modules/quote_requests/RfqDetail.modify-payload.test.tsx test/modules/quote_requests/RfqDetail.modify-draft.test.tsx test/modules/quote_requests/RfqDetail.modify-save-bar.test.tsx`.

---

## Block H3 — Admin quote UI: create screen (stream Q2; after H1, D2 phase 18)

### Phase 30 — Create screen (US1–US6)

- [ ] T072 [US1] [US2] [US3] [US4] [US5] [US6] Failing tests `AT/modules/quote_requests/RfqCreatePage.lines.test.tsx`:
  - the same behaviours as T069, on the create screen, including the minimum-order warning case;
  - SC-001: 20 picked products with distinct quantities are created in one confirm and one save, and
    the `POST` body carries those quantities.
- [ ] T073 [US1] [US2] [US3] [US4] [US5] [US6] Wire `RfqCreatePage.tsx` (`productLine` ~L190,
  `appendLines` ~L610, the dialog ~L1009 and `renderLine` ~L1087) to the same components.

**Verification**: T072; `pnpm --filter admin exec vitest run test/modules/quote_requests/RfqCreatePage.product-browser.test.tsx test/modules/quote_requests/RfqCreatePage.groups.test.tsx test/modules/quote_requests/RfqCreatePage.share.test.tsx`;
`pnpm --filter backend run i18n:hardcoded`.

H2 and H3 both wire the components built in H1 into different pages, so they may run in parallel in
two worktrees. Only H2 (T071, history) adds keys to `QR/i18n/{en,pl}.json`; H3 adds none.

---

## Block C2 — Product editor (stream C; after C1 phase 13 and Block R phase 12)

### Phase 31 — Accessory links in the product editor (US4; FR-033)

- [x] T074 [US4] Failing test `AT/modules/catalog/ProductEditor.accessory-links.test.tsx`:
  - an *Accessories* sub-table, with the same add and remove as the other kinds;
  - the kind select offers *Accessory*;
  - a cross-sell link to the same product is independent;
  - the sub-table reuses the related-products sub-table component and shows an empty-state line
    explaining that accessories are suggested on admin quotes and never shown to customers (U5).
- [x] T075 [US4] Add `'accessory'` to `LINK_KINDS` (`CAT/src/admin/pages/ProductEditor.tsx` L1922) and
  extend `byKind`. Add `productEditor.links.kind.accessory` to `CAT/i18n/{en,pl}.json`, both languages.

  *Built (stage 4):* the per-kind sub-table is one component, `ProductLinkSubTable`, drawn for every kind
  (accessories last); `byKind` gains `accessory` and skips a kind the screen does not know instead of failing.
  The empty accessory list reads `productEditor.links.emptyAccessory`.

**Verification**: T074; `pnpm --filter admin exec vitest run test/modules/catalog/ProductEditor.record-tabs.test.tsx`.

---

## Block I — Docs, release, checks

### Phase 32 — Documentation and changesets

Delivery is several build blocks in two remaining upstream PRs (plan § *Delivery*). Each build block
carries the T076 docs and the T077 changesets for what it ships, and runs T078 on its own package
filters. Each upstream PR then runs T078 once more on its integration branch.

- [ ] T076 [X] Docs:
  - `QR/docs/quote_requests.md`: the description, separators, line columns, picker (including variant
    filters and the one-variant rule), accessory suggestions, the kind summary (priced lines), and the
    two settings rows (attribute picker, unavailable entries);
  - `CAT/docs/catalog.md`: the accessory link kind (admin-only), the admin list attribute filter, and the
    Settings attribute picker the module contributes;
  - `packages/modules/document_templates/docs/document-templates.md` (A-04, A-17): the generic
    dividers, and the upgrade note that a quote template whose line detail row is switched off, absent
    or full did not get the description automatically;
  - `packages/modules/settings/docs/settings/index.md`: the optional `referenceSource` /
    `referenceFilter` manifest fields on `string` / `string_list` settings (no new value type, Q-17), the
    `settings.setting.input` zone, the duplicate check, the read-only fallback, and that such settings
    are edited for all sales channels only (read-only with a reason in a channel view, N-03);
  - `QR/docs/quote_requests.md` also says that the two settings are store-wide and cannot be set per
    channel (N-03);
  - the Polish materialisations of all four, per `docs/docs/contributing/documentation-i18n.md`
    (`docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/{quote_requests.md,catalog.md,document-templates.md,settings/index.md}`);
  - run `composer:generate` for the module-reference pages.
- [ ] T077 [X] Changesets, one file per meaning (`specs/conventions/release-intent.md`):
  - `.changeset/208-contracts-quote-lines.md` (minor: new keys, schemas, history kinds);
  - `.changeset/208-contracts-catalog-accessory.md` (minor: `adminProductLinkKindSchema`,
    `CatalogAccessoryLinkRow`, `listAccessoryLinksBySourceIds`, the list filter). It carries the
    implementer note for `CatalogProductReadPort.listAccessoryLinksBySourceIds`: an implementation or a
    test fake of the port outside this repository must add the method;
  - `.changeset/208-contracts-primary-image-port.md` (minor, with phase 14:
    `CatalogGalleryPort.primaryImageUrls`; "an implementation or a test fake of the port outside this
    repository must add the method", T032) and `.changeset/208-catalog-primary-image-port.md`
    (`@endora-commerce/mod-catalog` implements it);
  - `.changeset/208-contracts-document-dividers.md` (minor);
  - `.changeset/208-contracts-settings-reference.md` (minor: optional `referenceSource` /
    `referenceFilter` on `SettingManifestEntrySchema` and nullish on `SettingDtoSchema`; zone
    `settings.setting.input` and `SettingsSettingInputZoneProps`). `SettingValueType` is unchanged
    (Q-17), so the `SettingDto.valueType` reply is unchanged; the OpenAPI change is the two new nullish
    reply fields (N-02);
  - `.changeset/208-platform-settings-reference.md` (minor: migration adding two nullable columns, entity,
    reconciler);
  - `.changeset/208-settings-reference-input.md` (`@endora-commerce/mod-settings`);
  - `.changeset/208-admin-kit-product-browser.md` (minor: opt-in props; `LineGroupsEditor.isSpanning`);
  - `.changeset/208-i18n-product-browser.md` (`@endora-commerce/mod-i18n`: the `productBrowser.*` keys, A-11);
  - `.changeset/208-catalog-accessory-links.md` (also the attribute picker contribution, and the two GIN
    indexes with their upgrade note, F5: the build locks writes on `products` / `product_variants` for
    the whole migrate run; to avoid it, ops may run beforehand, under the exact names,
    `create index concurrently if not exists "products_attribute_values_gin" on "products" using gin ("attribute_values" jsonb_path_ops);`
    and
    `create index concurrently if not exists "product_variants_variant_attribute_values_gin" on "product_variants" using gin ("variant_attribute_values" jsonb_path_ops);`
    after which the migration is a no-op);
  - `.changeset/208-document-templates-dividers.md`, with the template rewrite note: templates whose
    detail row is off, absent or full are not changed (A-04);
  - one `quote_requests` changeset per remaining row (plan § Delivery):
    `.changeset/208-quote-requests-line-catalogue.md` for row 3 (the two line-catalogue routes, narrowed to
    the requesting admin's product visibility), and one named by what it adds for each later row.

  Bodies name the exported symbols and carry no commercial data (`commercial-data.md`).

### Phase 33 — Static checks and final targeted runs

- [ ] T078 [X] Run and report:
  - `pnpm run build:packages`;
  - `pnpm -r --filter @endora-commerce/contracts --filter @endora-commerce/platform --filter @endora-commerce/admin-kit --filter @endora-commerce/mod-settings --filter @endora-commerce/mod-quote-requests --filter @endora-commerce/mod-catalog --filter @endora-commerce/mod-document-templates --filter admin --filter storefront --filter backend run typecheck`;
  - the same filters with `lint`;
  - `pnpm run check:naming && pnpm run check:language`;
  - `pnpm --filter backend run i18n:hardcoded`;
  - `pnpm --filter backend run check:text-budget`;
  - `pnpm --filter backend run check:release-intent -- --since origin/master`. If it flags
    anything under `CT/settings.ts` or `settingsManifestCollectionPort`, **stop and ask for a ruling**.
    The expected result is `changed=0 violations=0` for the settings change (Q-17, measured). Do not add
    an `@extensible` marker or a ledger row to silence it (N-02, plan § Constraints);
  - `pnpm --filter backend exec vitest run test/unit/db/migrations-registry.test.ts test/unit/db/fk-dependency-drift.test.ts test/unit/kernel/module-removal.test.ts test/unit/kernel/published-surface.test.ts`;
  - when the PR touches `packages/platform/src/migrations/**`:
    `pnpm --filter @endora-commerce/platform exec vitest run src/db/platform-schema.test.ts`;
  - `pnpm --filter backend run manifests:check` if any package manifest moved. Settings manifest entries
    live in `src/manifest.ts` and are not generated; `package.json` is. If a package gains a workspace
    import (for example `settings` or `catalog` importing a new `admin-kit` subpath), run
    `manifests:generate` and `pnpm install --lockfile-only` and commit both (F14).

  Do not re-record a read size the band accepts (AGENTS.md traps).

**Verification**: every command above exits 0; list each one in the PR.

---

## FR → test map

| FR | Test(s) |
| --- | --- |
| FR-001 | T010, T057 (storefront submit carries no description), T069, T072 |
| FR-002 | T052, T050, T055, T067 |
| FR-003 | T018 |
| FR-004 | T010 (incl. the consolidation merge-key case), T016 |
| FR-005 | T039, T067, T072 |
| FR-006 | T021, T024, T026, T036, T037 |
| FR-007 | T039, T041 (restricted admin), T067 |
| FR-008 | T055 (storefront), T052 (PDF columns unchanged) |
| FR-009 | T041 (restricted admin), T066, T067 |
| FR-010 | T031, T039, T041 (restricted admin), T066, T055 |
| FR-011 | T033, T060 |
| FR-012 | T058 |
| FR-013 | T058 |
| FR-014 | T058, T069, T072 |
| FR-015 | T033 (restricted admin), T043 (restricted admin) |
| FR-016 | T058 |
| FR-017 | T043, T069 |
| FR-018 | T069, T072 |
| FR-019 | T043, T069 |
| FR-020 | T012, T069, T072 |
| FR-021 | T012, T064 |
| FR-022 | T012, T018, T062, T069 |
| FR-023 | T048, T052, T055 |
| FR-024 | T012 |
| FR-025 | T012 (read port `listItems`, amounts, notification count); no hook data, event or webhook carries lines (research R-2) |
| FR-026 | T021, T026, T036, T037, T039 |
| FR-027 | T064, T067 |
| FR-028 | T064, T069 |
| FR-029 | T019, T022, T029, T037, T041 |
| FR-030 | T036, T078 (`i18n:hardcoded`, both bundles) |
| FR-031 | T046 |
| FR-032 | T036 (defaults empty) |
| FR-033 | T029, T074 |
| FR-034 | T029 (cart upsells, existing kinds) |
| FR-035 | T028, T029 |

## Dependencies and order

```text
A ──► B ──► F
│     └──► H1 ──► H2
│           └───► H3
├──► E (phase 22; phases 20–21 need nothing)
└──► D2 phase 17 ◄── D1 ◄── R phase 10
                 ◄── C1 phase 14
     D2 phase 18 ◄── C1 phase 13, D2 phase 17
R ──► R phase 12 ──► C2 ◄── C1 phase 13
G needs nothing;  H1 ◄── G, D2 phase 17;  H2, H3 ◄── D2 phase 18
all ──► I
```

**MVP slice (merged): A + B + E + F.** It includes T009 (the extraction, now in Block A, A-12),
which phase 22 needs. It delivers:
- the description and separators on the read side;
- the storefront offer and the PDF, written through the API;
- the template upgrade.

**Second slice:** R + D1 (merged) + C1 phase 14 + D2 phase 17. It delivers the attribute picker settings
and the line-catalogue API, narrowed to what the requesting admin may see.

Accessories (C1 phase 13, D2 phase 18, C2) and the list filter (C1 phase 15) follow on the same branch. The
picker (G) is built beside them. Admin editing (H1–H3) comes last (plan § *Delivery*).

## Old → new task ids (revision of 2026-12-10)

| Old | New |
| --- | --- |
| T001–T008 | T001–T008 |
| T031 | T009 (moved into Block A) |
| T009–T019 | T010–T020 |
| T028–T030 (settings, preview panel) | T021–T027 (Block R) + T036–T038 (Block D1); the preview panel is removed |
| T020–T027 | T028–T035 |
| T032–T039 | T039–T046 |
| T040–T047 | T047–T054 |
| T048–T050 | T055–T057 |
| T051–T056 | T058–T063 |
| T057–T066 | T064–T073 |
| T067–T068 | T074–T075 |
| T069–T071 | T076–T078 |
