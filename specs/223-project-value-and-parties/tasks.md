# Tasks: Project value from quotes and orders, Organization roles, close reasons

**Input**: `spec.md`, `plan.md`, `research.md` (R-n), `data-model.md` (DM-n), `contracts/`.
**Measured against**: `origin/master` `ecac54ebae`.

**Tests are required** (Constitution III). In each task the failing test comes first. Each behaviour is
proved once, at the layer named.

**Test runs** (`specs/conventions/backend-test-suite.md`): only the files named. `pnpm run build:packages`
once after a package edit. Contract, integration and performance files run locally against
`pnpm run dev:infra:test`; pull requests do not run them in CI, so the builder reports which ran.

**Ledgers**: a task that adds a Command, a writer of `projects` or hook data also updates
`P/forms/project-writer-completeness.test.ts`, `P/services/project-hookable-actions.test.ts` and
`BT/integration/projects/audit-coverage.test.ts` where they list it, and runs them. This applies to T013,
T022, T041, T042, T063, T067, T079 and T081. A new backend test file also runs `chk test-ownership`.

Tasks marked *(release)* or *(review)* carry no requirement of their own.

**Gate**: `speckit.analyze` is clean before T001.

## Format: `[ID] [P?] [Stream] Description (FR)`

**[P]**: different files, no dependency on an unfinished task of the phase.

| Shorthand | Path |
| --- | --- |
| `P/`, `PA/` | `packages/modules/projects/src/backend/`, `packages/modules/projects/src/admin/` |
| `PI` | `packages/modules/projects/i18n/{en,pl}.json` |
| `CF/`, `CFA/` | `packages/modules/custom_fields/src/backend/`, `…/src/admin/` |
| `CT/`, `KIT/` | `packages/contracts/src/`, `packages/admin-kit/src/` |
| `BT/`, `AT/` | `backend/test/`, `admin/test/` |
| `PLDOC/` | `docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/` |

| Command | Meaning |
| --- | --- |
| `be <path>` | `pnpm --filter backend exec vitest run <path>` |
| `ad <path>` | `pnpm --filter admin exec vitest run <path>` |
| `prj <path>` | `pnpm --filter @endora-commerce/mod-projects exec vitest run <path>` |
| `ct <path>` | `pnpm --filter @endora-commerce/contracts exec vitest run <path>` |
| `chk <name>` | `pnpm --filter backend run check:<name>` |

## Streams

| Stream | Pull requests | Owns |
| --- | --- | --- |
| **S1** | PR-1 | `CT/custom-fields.ts`, `packages/modules/custom_fields/`, `KIT/…/CustomFieldValuesPanel.tsx`, `packages/modules/_i18n/i18n/`, `PA/components/ProjectCustomFields.tsx` |
| **S2** | PR-2 → PR-4 → PR-6 | `P/domain/`, `P/workers/`, value, link and merge-finalize files, analytics amounts, `LinkedRecords.tsx`, `ProjectsList.tsx`, `ProjectValueFact.tsx` |
| **S3** | PR-3 → PR-5 | dictionaries, organizations, `move-service.ts`, merge structure and Organization reassign, analytics `byReason`, `CloseProjectDialog.tsx`, `StageBar.tsx`, `ProjectOrganizations.tsx` |

Files both S2 and S3 touch, and the rule for each, are in plan.md § *Files two streams touch*.

---

## PR-1 — Web address field (Part D) · stream S1

### Phase 1: backend

- [ ] T001 [S1] `webAddressHref` (sharing the expression of `CT/product-scoped-values.ts:81`), `WEB_ADDRESS_MAX`, and
  `webAddress` on the definition, create and update schemas in `CT/custom-fields.ts`. Table in
  `CT/custom-fields.test.ts`: accepted addresses, one with a non-ASCII host among them; refused `javascript:`,
  `data:`, relative, user name, backslash, whitespace, too long, a bidirectional override, a zero-width and a
  control character; an update without the key leaves it absent (FR-044, FR-046)
- [ ] T002 [S1] Migration `custom_fields_definition_web_address` (DM-1) and the column on
  `CF/entities/custom-field-definition.entity.ts`; regenerate the registry (FR-044)
- [ ] T003 [S1] Carry the mark through `CF/services/custom-field-definition-apply.ts`,
  `custom-field-definition.service.ts`, `custom-field-definitions-cache.ts`, `custom-field-read-port.ts`,
  `CF/commands/definition-commands.ts` and the serializer in `CF/routes.admin.ts`; refused on another type.
  Test: new `BT/contract/custom_fields/definition-web-address.contract.test.ts`: create, mark later, unmark,
  refusal, stored values unchanged (FR-044)
- [ ] T004 [S1] Check changed values in `validateAndMerge` and both buyer paths of
  `CF/services/custom-field-value.service.ts`; skip a carried non-address in `custom-field-carry.service.ts`.
  Cases in `BT/integration/custom_fields/value-matrix.test.ts`: changed non-address refused by name; old
  non-address kept while another field is saved; empty allowed; buyer path; one carry case in
  `carry-port.test.ts` (FR-046)
- [ ] T005 [S1] Update the OpenAPI baseline (`BT/fixtures/openapi-baseline.json`) (FR-050)

**Verification**: `ct src/custom-fields.test.ts` · `be test/contract/custom_fields/definition-web-address.contract.test.ts`
· `be test/integration/custom_fields/value-matrix.test.ts` · `be test/integration/custom_fields/carry-port.test.ts`
· `be test/contract/kernel/openapi-baseline.test.ts` · `chk custom-field-writes` · `chk entity-decorators`

**Review checkpoint 1**: code and security (address rule, all write paths).

### Phase 2: admin, texts, release

- [ ] T006 [P] [S1] The checkbox in `CFA/components/DefinitionForm.tsx`, `DefinitionEditor.tsx` and
  `CFA/lib/definition-draft.ts`; texts in `packages/modules/custom_fields/i18n/`. Test in
  `AT/modules/custom_fields/CustomFieldsPage.editor.test.tsx`: shown for text only, sent on save (FR-044)
- [ ] T007 [P] [S1] `KIT/components/custom-field-values/WebAddressLink.tsx`, the one renderer, used by
  `CustomFieldValuesPanel.tsx` in read and edit, with the localized refusal and accessible name in
  `packages/modules/_i18n/i18n/{en,pl}.json`. Test in `AT/kit/kit-custom-field-values.test.tsx`: link attributes; a
  stored `javascript:` value and an unmarked field stay text; a look-alike host shows its `xn--` form; refusal at
  the field (FR-045, FR-046)
- [ ] T008 [S1] `WebAddressLink` in the reader's list of `PA/components/ProjectCustomFields.tsx`; one case in
  `AT/modules/projects/custom-fields.test.tsx` (FR-045)
- [ ] T009 [P] [S1] Docs: `packages/modules/custom_fields/docs/custom_fields.md`, `PLDOC/custom_fields.md`
  and its translation cache (FR-049)
- [ ] T010 [S1] (release) Changesets `.changeset/223-web-address-<package>.md`: contracts, mod-custom-fields,
  admin-kit, mod-i18n, mod-projects
- [ ] T011 [S1] (review) Designer pass: focus, contrast and a 200-character address on a narrow screen
- [ ] T012 [S1] (review) Fix the findings of both checkpoints

**Verification**: `ad` on the three test files of T006 – T008 · `chk bundle-pairing` · `chk module-docs` · `chk docs-translations`
· `chk release-intent` · `pnpm run check:language`

**Review checkpoint 2**: code and design.

---

## PR-2 — An order from a linked quote joins the project (FR-018) · stream S2

### Phase 3: backend

- [x] T013 [S2] Migration `projects_order_joins` (DM-1a) and `P/entities/project-order-join.entity.ts`, up and
  down in `BT/integration/projects/migration.test.ts`;
  `P/services/order-project-link-service.ts` with the outcomes and pauses of ports-and-events.md §4, using
  `LinkService.holderOf` and `link`; `link_add` and `link_remove` settle the order's row in their transaction (R-3);
  `joinedFrom` through `link-service.ts` and `PROJECTS_AUDIT_KEYS`. New
  `BT/integration/projects/order-from-quote-request.test.ts`: joins once on a repeated event; closed project; the
  quote moved but the order's Organization is on the project; other Organization; already linked elsewhere; a
  frozen project is tried again and joins; **an order linked and unlinked by hand while its row is unsettled stays out**,
  also when the worker had already read the row (FR-018)
- [x] T014 [S2] The insert on `order.created.v1` in `P/index.ts` (one statement, failure caught and logged) and the
  scheduled `P/workers/order-join-worker.ts` with `ctx.worker` and `onClose`. In the T013 file: a failing insert
  leaves the order placed; an order of an Organization without a linked quote writes no row; a subscriber
  registered after this one runs while Redis does not answer; an idle tick opens no system scope; of two workers on
  one row the slower one changes neither outcome nor next attempt; a row that still fails after 7 days (moved clock)
  is given up and logged once. Register the
  probe in `BT/unit/tenancy/scheduled-work-probes.test.ts`, reusing `anyRowExists` of
  `P/services/scheduled-work-probe.ts` unchanged (FR-018)
- [x] T015 [S2] Case in `BT/integration/projects/off-state.test.ts`: Projects off, the order is placed and
  nothing is linked (FR-047)
- [x] T016 [P] [S2] The history's wording in `PA/components/ProjectHistory.tsx` and `PI`; one case in
  `ProjectHistory.test.tsx` (FR-018, FR-049)
- [x] T017 [P] [S2] `packages/modules/projects/docs/projects.md`, `PLDOC/projects.md`, cache: which orders join
  and which do not (R-3)
- [x] T018 [S2] (release) Changeset for mod-projects with *Upgrade note* (behaviour is on for everybody)

**Verification**: `be test/integration/projects/order-from-quote-request.test.ts` ·
`be test/integration/projects/off-state.test.ts` · `be test/integration/projects/migration.test.ts` ·
`be test/integration/projects/audit-coverage.test.ts` · `be test/unit/tenancy/scheduled-work-probes.test.ts` · `ad test/modules/projects/ProjectHistory.test.tsx` ·
`chk off-state-coverage` · `chk module-docs` · `chk queue-names` · `chk subscribe-seam` · `chk entry-scope` · `chk entry-presence` ·
`chk entity-decorators` · `chk command-coverage` · `chk docs-translations` · `chk release-intent`

**Review checkpoint 3**: code and security (system scope, no effect on placement).

---

## PR-3 — Organization roles (Part B) · stream S3

### Phase 4: backend, the list

- [ ] T019 [S3] Contracts of admin-api.md §2 in `CT/projects.ts` with the error code
  (FR-026, FR-029, FR-033)
- [ ] T020 [S3] Migration `projects_organization_roles` (DM-2), `P/entities/project-organization-role.entity.ts`,
  `roleId` on `P/entities/project-organization.entity.ts`. In `BT/integration/projects/migration.test.ts`: up, down
  and up keep Organizations and links; the list is empty (FR-027)
- [ ] T021 [S3] `P/services/organization-role-service.ts`, the widened unions of `dictionary-service.ts`, the
  routes and the `projects:read` list; a foreign-key refusal becomes "in use". Test: new
  `BT/contract/projects/organization-roles.contract.test.ts` on `dictionary-contract.ts`; a table entry in
  `dictionary-concurrency.test.ts` (FR-026, FR-048)

**Verification**: `be` on `migration`, `dictionary-concurrency` (integration) and `organization-roles.contract`
· `chk entity-decorators` · `chk action-route-permissions`

### Phase 5: backend, the project

- [ ] T022 [S3] `roles` in `applyOrganizations` and `createProject` of `P/services/project-service.ts`, child action
  `organization_role_set`, names in `project_value_changes`. **A change of roles alone opens the same locked Command**
  (today it is skipped when the set is unchanged, `project-service.ts:927`): version checked and raised,
  `assertMergeWritable` for the project and the Organization. New `BT/integration/projects/organization-roles.test.ts`:
  kept when unnamed, on the route and on the port; cleared by `null`; archived only where held; a role-only
  change with a stale version, during a merge, and by a caller without `projects:write` is refused; a refused
  request writes nothing (FR-028, FR-029, FR-033, FR-048)
- [ ] T023 [S3] `role` in `#summaries` of `project-read-service.ts`; one statement for a page of projects,
  asserted in the T022 file (FR-030)
- [ ] T024 [S3] History keeps the role's old name after a rename. For an Organization out of reach, `withinReach` in
  `P/services/history-service.ts` drops the id **and the role name stored beside it**; cases in `history.test.ts` for
  a single change and for a create with two Organizations, and an entry in `audit-sentinels.test.ts` (FR-034)
- [ ] T025 [P] [S3] Project merge: `P/commands/project-merge-structure.command.ts` fills missing roles; case in
  `project-merge-participants.test.ts`: both have a role, only the duplicate has one, run in batches of
  one (FR-035)
- [ ] T026 [P] [S3] Organization merge: `P/commands/project-merge-reassign-organization.command.ts`; the same
  three cases in `organization-merge-participant.test.ts` (FR-035)
- [ ] T027 [S3] One case in `roles-grant-nothing.test.ts`: a role changes neither visibility nor rights
  (FR-031, FR-032)
- [ ] T028 [S3] Off-state: roles refused while off and unchanged after, in `off-state.test.ts` (FR-047)
- [ ] T029 [S3] OpenAPI baseline (FR-050)

**Verification**: `be` on the integration files named and `audit-coverage` · `chk off-state-coverage` · `be test/contract/kernel/openapi-baseline.test.ts`
· `chk merge-participation` · `chk command-coverage` · `chk error-translations`

**Review checkpoint 4**: code and security.

### Phase 6: admin, texts, release

- [ ] T030 [P] [S3] `PA/pages/OrganizationRolesPage.tsx`, the tab, the path and the palette action in
  `packages/modules/projects/src/manifest.ts`. A case in `configuration.test.tsx`; the screen and the action
  absent in `AT/modules/projects/off-state.test.tsx`; the entry in
  `BT/contract/projects/palette-actions.test.ts` (FR-026, FR-047, FR-049)
- [ ] T031 [S3] `PA/components/ProjectOrganizations.tsx` on `OverviewTab.tsx`, outside the declared form. New
  `AT/modules/projects/ProjectOrganizations.test.tsx`: add, set a role, remove, notice, refusal keeps the
  draft, stale version, reader sees no controls (FR-028, FR-030, FR-032)
- [ ] T032 [S3] Role choice and notice in `PA/pages/ProjectCreate.tsx`; case in `ProjectCreate.test.tsx`: no
  choice while no role is active, body sent (FR-028, FR-032)
- [ ] T033 [P] [S3] The role in `PA/zones/OrganizationProjects.tsx`; case in its test (FR-030, SC-004)
- [ ] T034 [P] [S3] History wording in `ProjectHistory.tsx`; `PI` (FR-034, FR-049)
- [ ] T035 [P] [S3] `projects.md`, `PLDOC/projects.md`, cache (FR-049)
- [ ] T036 [S3] (release) Changesets for contracts and mod-projects

**Verification**: `ad` on the six test files · `chk module-docs` · `be test/contract/projects/palette-actions.test.ts` ·
`chk admin-surface` · `chk admin-forms` · `chk bundle-pairing` · `chk docs-translations` · `chk release-intent`

**Review checkpoint 5**: code and design.

---

## PR-4 — Computed value (Part A) · stream S2 · after PR-2

### Phase 7: the rules, pure

- [ ] T037 [S2] `P/domain/computed-value.ts` with `computed-value.test.ts`, one table over FR-001 – FR-009: both tiers,
  cancelled, no counting order, all quotes ended, quote without a price, currency left out, equal moments with
  numbers 9 and 10, opportunity ignored, exact cents, **an order and a quote whose Organization is not the
  link's**, also when it is another one of the project, but still counted while one of the two is being merged
  (FR-001, FR-002, FR-005 – FR-009, FR-007a, SC-001)
- [ ] T038 [S2] Contracts of admin-api.md §3 in `CT/projects.ts`; the optional basis on `ProjectRecord`
  (FR-010, FR-015, FR-017, FR-050)
- [ ] T039 [S2] The setting in `packages/modules/projects/src/manifest.ts`, **`hidden: true`** until T082, its texts in `PI`,
  and a cached reader in `P/index.ts`. One case in `BT/contract/projects/projects.contract.test.ts`: the generic
  settings routes answer `404` for it on read and write (FR-003)
- [ ] T040 [S2] Migration `projects_computed_value` and entity columns (DM-3); in `migration.test.ts`: existing
  projects are due, their manual values are unchanged, down and up (FR-004)

**Verification**: `prj src/backend/domain/computed-value.test.ts` ·
`be test/integration/projects/migration.test.ts` · `chk entity-decorators`

### Phase 8: keeping the figure fresh

- [ ] T041 [S2] `P/services/project-value-service.ts`: compute a batch from the ports, store it with the statement of research
  R-2; entries in `PROJECT_ACCESS_READERS` and the writer ledger. New `BT/integration/projects/computed-value.test.ts`,
  on **two connections with the steps interleaved**: a change between read and write leaves the project due; of two
  passes at one revision the one that began earlier does not win; a project locked by an editor is skipped and
  stays due. Also: `version` and `updated_at` do not move; no history entry; the second run changes nothing; a
  merged project is skipped (FR-004, FR-013, FR-016)
- [ ] T042 [S2] Raise the counter in plain SQL in `link_add`, `link_remove`, `P/commands/project-merge-reassign.command.ts`, which
  first locks both projects in the order of their ids, and
  `P/commands/project-merge-reassign-organization.command.ts`. Cases in the T041 file: for a link, an unlink and both
  merges the counter rises, and `updated_at` and `version` are what they were without this feature. In
  `organization-merge-participant.test.ts`: a sweep between the steps of `orders` and `projects`, in either order,
  keeps the value, and after the merge the order counts (FR-007a, FR-011)
- [ ] T043 [S2] `P/services/project-value-events.ts`: subscribers for the order status, the five quote events of research R-2,
  `rfq.parties_changed.v1` among them, and `organization.merged.v1`; each raises the counter in one statement, whatever
  the setting. Cases: a change made while the setting is off is taken by the first tick after it is turned on;
  a record without a link touches no project and opens no system scope (FR-007a, FR-011, FR-013)
- [ ] T044 [S2] `P/workers/value-sweep-worker.ts` (R-4). Cases in the T041 file: existing projects are filled without opening
  them; an unannounced quote edit is found after an hour (moved clock); a failing batch is tried project by
  project, the failing one is logged once and not taken again in that pass, the others are stored; **a batch of one
  failing project** is put off and the awaiting and hourly steps still run; with an owner down the batch is put off
  for a minute with one log line and the other steps run; **100 link, unlink and status changes during a backfill are all stored after one tick**
  (SC-002). Register its `hasWork` in `BT/unit/tenancy/scheduled-work-probes.test.ts` (FR-012, FR-013)
- [ ] T045 [S2] Quote Requests off, then on: orders still count; a quote-based project becomes awaiting and is recomputed on
  the first tick. Projects off and on: caught up by the hourly check. Cases in
  `BT/integration/projects/off-state.test.ts` (FR-013, FR-047)

**Verification**: `be test/integration/projects/computed-value.test.ts` ·
`be test/integration/projects/off-state.test.ts` · `be test/unit/tenancy/scheduled-work-probes.test.ts` ·
`be test/integration/projects/audit-coverage.test.ts` · `chk off-state-coverage` · `chk queue-names` · `chk command-coverage` · `chk entry-scope`
· `chk entry-presence` · `chk subscribe-seam` · `chk transaction-context`

### Phase 9: reading it

- [ ] T046 [S2] `P/domain/value-in-effect.ts`: the rule and its SQL twin as a lateral that yields amount, currency and state;
  the reach check for limited readers in `project-value-service.ts` (research R-1). New
  `BT/integration/projects/value-in-effect.test.ts`: one table that runs both, amount **and currency** `NULL` when
  unavailable; then, with a reader of narrowed reach and **no event delivered and no sweep run**: a quote moved out
  of reach, a quote moved while Projects was off, and an unlinked order whose Organization left the project are
  unavailable at once, while a permitted quote is shown (FR-003, FR-007a, FR-010, FR-014)
- [ ] T047 [S2] List, sort and cursor, summaries in `project-read-service.ts`, over the lateral. Cases in `list-sort.test.ts`: by
  computed value; a reader without `rfqs:handle`, and one who cannot reach a just moved quote, get the same order
  whatever the hidden amounts are; paging across the empties (FR-010, FR-014)
- [ ] T048 [S2] Every amount and the grouping by currency in `analytics-service.ts`, and `valueUnavailable`. Cases in
  `analytics.test.ts`: totals, currencies and ranking of a permitted reader, of one without the permission and of one
  who cannot reach a moved quote; the two counts apart; on the seeded set of SC-001 (50 projects) the project,
  the list and analytics give the same figures (FR-010, FR-014, FR-015, SC-001)
- [ ] T049 [S2] The live detail: `valueDetail` in `#detail`; a difference marks the project due, once. Cases in the T041 file: live
  before the sweep ran; after a quote is moved out of reach the reader gets the value without it, never the
  stored one; a reader without `rfqs:handle` gets neither amount, currency, agreement nor left-out orders;
  **while two Organizations are being merged**, before and after the projects step, a limited reader from whom a linked
  record is withheld gets *unavailable*, not a lower value, and nothing is marked due (FR-007a, FR-011, FR-012, FR-014, FR-020)
- [ ] T050 [S2] `counted` and `leftOut` in `P/services/linked-records.ts`; cases in `links.test.ts`: other currency; Organization
  changed, for a reader who sees the record and for one who does not; no new statement per link in
  `links-batched-reads.test.ts` (FR-017)
- [ ] T051 [S2] `P/services/project-read-port.ts` answers the value in effect of the caller; its documentation in `CT/projects.ts`
  says what a system caller gets. Case in `project-read-port.contract.test.ts`: a permitted, a restricted and a
  system caller; the column-name assertion in `P/project-access-seam.test.ts` (FR-010, FR-014, SC-003)
- [ ] T052 [S2] `BT/perf/projects/list.perf.test.ts`: 1 000 projects by computed value under 2 s; a detail with 200 links; a
  limited reader sorting by value over **50 000** quote-based projects under 5 s. If only that fails, stop and propose a
  port method that answers just id and Organization; it would touch `quote_requests` and is not part of this plan. New
  `BT/perf/projects/value-sweep.perf.test.ts`, **50 000 projects and 500 000 links**: a backfill, a full hourly check, one tick with 100 changes during the backfill, and the dead rows and index size of `projects` after
  three full checks. Accepted when the hourly check ends in 10 minutes, the 100 changes in one minute, and, with
  autovacuum on, the table and its indexes stay under twice their first size. If only the last fails, move the
  computed columns to a table of their own, one row per project. Run
  against `pnpm run dev:infra:test`, as CI does not run it for a pull request; the pull request states the machine
  and the measured numbers. Not met: stop and report before merging (SC-002, SC-007)
- [ ] T053 [S2] OpenAPI baseline; the manifest's degradation text; answers with the setting off are equal to
  today's, one case in `projects.contract.test.ts` (FR-050, SC-006)

**Verification**: `be` on `value-in-effect`, `list-sort`, `analytics`, `computed-value`, `links`,
`links-batched-reads` (integration) and `project-read-port.contract`, `projects.contract`,
`openapi-baseline` (contract) · `prj src/backend/project-access-seam.test.ts` ·
`PERF_RUN=true` with `be test/perf/projects/list.perf.test.ts` and `be test/perf/projects/value-sweep.perf.test.ts` · `chk port-shape` · `chk port-dependencies`

**Review checkpoint 6**: code, **security** (SC-003 and the reach check of R-1 on every path) and database (indexes, sweep statements).

### Phase 10: admin, texts, release

- [ ] T054 [S2] `PA/components/ProjectValueFact.tsx` in the header of `ProjectDetail.tsx`. New
  `AT/modules/projects/ProjectValue.test.tsx`: origin, agreement, left-out orders, unavailable differs from no
  value, nothing new while the setting is off (FR-010, FR-014)
- [ ] T055 [P] [S2] `PA/pages/ProjectsList.tsx`; case in `ProjectsList.test.tsx` (FR-010, FR-014)
- [ ] T056 [P] [S2] `PA/components/LinkedRecords.tsx`; case in `LinkedRecords.test.tsx` (FR-017)
- [ ] T057 [P] [S2] `PA/pages/analytics/cards.tsx`; case in `AnalyticsPage.test.tsx` (FR-015)
- [ ] T058 [P] [S2] `PI` for T054 – T057. The module page says nothing yet: the setting is hidden (FR-049)
- [ ] T059 [S2] (release) Changesets for contracts and mod-projects. They say that the setting is not offered yet; the
  *Upgrade note* comes with PR-6

**Verification**: `ad` on the four test files · `chk bundle-pairing` · `chk module-docs` · `chk docs-translations` ·
`chk release-intent`

**Review checkpoint 7**: code and design.

---

## PR-5 — Close reasons and reminder (Part C) · stream S3 · after PR-3

### Phase 11: backend

- [ ] T060 [S3] Contracts of admin-api.md §5 in `CT/projects.ts`: bodies, detail, event, hook data, two error codes, and
  `ProjectCloseInput`, **which is written by hand** (`CT/projects.ts:1388`) and widened separately. The `lossReasonId`
  cases of `CT/projects.test.ts` and `BT/contract/projects/projects.contract.test.ts`: the old body and the route's `400`
  for a missing reason answer as today (FR-037, FR-038, FR-040)
- [ ] T061 [S3] Migration `projects_close_reasons` with its trigger and three entities (DM-5), with their merge declarations; in
  `migration.test.ts`: down keeps the single reason and leaves no trigger or function (FR-036, FR-041)
- [ ] T062 [S3] `P/services/win-reason-service.ts` and routes; loss reasons "in use" also through the join table.
  New `BT/contract/projects/win-reasons.contract.test.ts` on `dictionary-contract.ts`; the join-table case in
  `loss-reasons.contract.test.ts` (FR-036)
- [ ] T063 [S3] `close` in `P/services/move-service.ts`, replacing whatever rows are there; the shared "at least one" check in the
  route. New `BT/integration/projects/close-reasons.test.ts`: two reasons; old single body; both keys united;
  archived refused; win reason required only while one is active; a refusal leaves the project open; a caller
  without `projects:write` is refused (FR-037, FR-038, FR-040, FR-048)
- [ ] T064 [S3] Reopening clears both sets; history keeps them. In the T063 file, also **the deployed version's statement**: a raw
  update that reopens and clears only `loss_reason_id`, then a close with another reason, shows, counts and
  stores that one only; the same for a won project. An entry in `audit-sentinels.test.ts` (FR-039)
- [ ] T065 [S3] `lossReasons` and `winReasons` in `#detail`, as a union with the column and only in the matching state; a row
  written by raw SQL still shows its reason (FR-039 – FR-041)
- [ ] T066 [S3] `byReason` in `analytics-service.ts`; case in `analytics.test.ts`: two reasons on one project, old
  row counted, shares of all lost (FR-042)
- [ ] T067 [S3] Event, hook data and command port. Cases in `project-command-port.test.ts`: a lost close without a reason is
  **still `422`** there; closing as completed is refused when a reason is needed (FR-038, FR-050)
- [ ] T068 [S3] Merge keeps the survivor's reasons, one case in `project-merge.e2e.test.ts`; off-state case in
  `off-state.test.ts` (FR-047)
- [ ] T069 [S3] OpenAPI baseline (FR-050)

**Verification**: `be` on `migration`, `close-reasons`, `audit-sentinels`, `analytics`, `project-merge.e2e`,
`off-state` (integration) and `win-reasons.contract`, `loss-reasons.contract`, `project-command-port`,
`projects.contract`, `openapi-baseline` (contract) · `ct src/projects.test.ts` · `be test/integration/projects/audit-coverage.test.ts`
· `prj src/backend/services/project-hookable-actions.test.ts` · `chk error-translations` · `chk off-state-coverage`
· `chk merge-participation` · `chk command-coverage` · `chk entity-decorators`

**Review checkpoint 8**: code and database.

### Phase 12: admin, texts, release

- [ ] T070 [P] [S3] `PA/pages/WinReasonsPage.tsx`, tab, path, palette action; cases in `configuration.test.tsx`,
  `AT/modules/projects/off-state.test.tsx` and `palette-actions.test.ts` (FR-036, FR-047, FR-049)
- [ ] T071 [S3] `CloseProjectDialog.tsx` for both outcomes with the reminder, opened from `StageBar.tsx`. Cases in
  `ProjectDetail.stage-bar.test.tsx`: several reasons sent; completing without a window when there is
  nothing to ask; reminder lists roles and never blocks; reasons that fail to load (FR-037, FR-038, FR-043)
- [ ] T072 [S3] All reasons on the project's screen and in `ProjectHistory.tsx`; case in `ProjectHistory.test.tsx`
  (FR-039)
- [ ] T073 [P] [S3] The note on shares in the losses card of `PA/pages/analytics/cards.tsx`; `PI` (FR-042, FR-049)
- [ ] T074 [P] [S3] `projects.md`, `PLDOC/projects.md`, cache (FR-049)
- [ ] T075 [S3] (release) Changesets for contracts and mod-projects with *Upgrade note*: a win reason, once created, is required
  from integrations too
- [ ] T076 [S3] (review) Designer pass: keyboard order, focus on the first error, 20 reasons on a narrow screen (SC-005)

**Verification**: `ad` on the four test files · `chk module-docs` · `be test/contract/projects/palette-actions.test.ts` ·
`chk admin-surface` · `chk bundle-pairing` · `chk docs-translations` · `chk release-intent`

**Review checkpoint 9**: code and design.

---

## PR-6 — Override by hand (FR-019 – FR-025) · stream S2 · after PR-4

### Phase 13: backend

- [ ] T077 [S2] `valueOverride` in the create and update bodies and two error codes in `CT/projects.ts` (FR-023)
- [ ] T078 [S2] Migration `projects_value_override` with its check and trigger, and the entity column (DM-4); down keeps the amount
  and leaves no function, in `migration.test.ts`; the override rows of the table in `value-in-effect.test.ts`. **The
  deployed version's statements**, raw: clearing the value of an overridden project, and a merge that does so,
  succeed and leave it automatic; an amount written after that does not override (FR-021, FR-023 – FR-025)
- [ ] T079 [S2] `createProject` and `updateProject` in `P/services/project-service.ts`. New
  `BT/integration/projects/value-override.test.ts`: the table of admin-api.md §4, on the route and for create on the
  port; a closed project; a stale version; a caller without `projects:write`; off then on again
  (FR-019, FR-023, FR-024, FR-048)
- [ ] T080 [S2] History for an override set (also with an unchanged amount), changed and ended, without the computed amount. **Ended**
  covers the explicit choice, `value: null` and a merge, the last two **also while the setting is off**; cases in
  `history.test.ts`, key in `PROJECTS_AUDIT_KEYS`. The service sets the flag to false itself and never relies on the
  trigger, which records nothing (FR-022)
- [ ] T081 [S2] `P/commands/project-merge-finalize.command.ts` and the preview in `P/merge/project-merge-rules.ts`: manual values only,
  survivor's mode kept, an empty choice sets the flag to false in the Command itself, and `value_overridden` joins the audited snapshot
  there; cases in `project-merge.e2e.test.ts` (FR-022, FR-025)
- [ ] T082 [S2] **Reveal the setting**: remove `hidden` from the manifest. Cases in `value-override.test.ts`: it is listed and saved with
  `settings:write`, refused without it, and not editable while Projects is off. OpenAPI baseline
  (FR-003, FR-047, FR-048, FR-050)

**Verification**: `be` on `migration`, `value-in-effect`, `value-override`, `history`, `project-merge.e2e`
`audit-coverage` (integration) and `openapi-baseline` (contract) ·
`prj src/backend/forms/project-writer-completeness.test.ts` · `chk command-coverage` · `chk error-translations`

**Review checkpoint 10**: code and security (the answer to a writer who may not read the source).

### Phase 14: admin, texts, release

- [ ] T083 [S2] Editing in `ProjectValueFact.tsx`; cases in `ProjectValue.test.tsx`: set, change, return to
  automatic, computed value beside it, unavailable beside it, reader has no control (FR-019, FR-020)
- [ ] T084 [P] [S2] The choice in `PA/pages/ProjectCreate.tsx`; case in `ProjectCreate.test.tsx`: automatic by
  default, body sent (FR-019)
- [ ] T085 [P] [S2] The mark in `ProjectsList.tsx` and the note in `ProjectMergePage.tsx`; cases in
  `ProjectsList.test.tsx` and `project-merge.test.tsx` (FR-020, FR-025)
- [ ] T086 [P] [S2] History wording in `ProjectHistory.tsx`; `PI` (FR-022, FR-049)
- [ ] T087 [P] [S2] `projects.md`, `PLDOC/projects.md`, cache: the setting, how a value is computed, what counts and what is left
  out, *unavailable*, and the override (FR-049)
- [ ] T088 [S2] (release) Changesets for contracts and mod-projects with *Upgrade note*: the setting, off by default, and that values
  entered by hand stop being shown while it is on, unless chosen on the project

**Verification**: `ad` on the four test files · `chk bundle-pairing` · `chk module-docs` · `chk docs-translations` ·
`chk release-intent`

**Review checkpoint 11**: code and design, then acceptance against `spec.md`.

---

## Order

- PR-1, PR-2 and PR-3 start together. PR-4 follows PR-2; PR-5 follows PR-3; PR-6 follows PR-4.
- Within a phase, tasks run in order unless marked [P].
- After a rebase: regenerate the migration registry and the OpenAPI baseline; never merge them by hand.
- No seed is needed: every new list starts empty, and the demo's raw rows read correctly (R-8).

## Requirement coverage

| Requirements | Tasks |
| --- | --- |
| FR-001 – FR-009, FR-007a, each of FR-006, FR-007 and FR-008 a table row | T037, T039, T040, T041, T043, T046, T049, T082 |
| FR-010 – FR-017 | T041 – T057; FR-016: T041 (the sweep writes no history) |
| FR-018 | T013 – T018 |
| FR-019 – FR-025 | T077 – T088, T049, T054 |
| FR-026 – FR-035 | T019 – T036 |
| FR-036 – FR-043 | T060 – T076 |
| FR-044 – FR-046 | T001 – T009 |
| FR-047 | T015, T028, T030, T045, T068, T070, T082 |
| FR-048 | T003, T021, T022, T062, T063, T070, T079, T082 |
| FR-049 | T006, T007, T009, T016, T030, T034, T035, T058, T070, T073, T074, T086, T087 |
| FR-050 | T005, T029, T038, T053, T067, T069, T082 |
