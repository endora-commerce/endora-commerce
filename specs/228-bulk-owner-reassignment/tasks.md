---
description: "Task list for feature 228: bulk change of the responsible person"
---

# Tasks: Bulk change of the responsible person

**Input**: `spec.md`, `plan.md`, `research.md` (R-n), `data-model.md`, `contracts/admin-api.md` (API),
`contracts/ports-and-events.md` (PORTS), all in `specs/228-bulk-owner-reassignment/`.

- **[P]**: can run beside its neighbours (other files, nothing unfinished needed). **[USn]**: user story of the spec.
- **(Q-n)**: rests on a working assumption the owner has not confirmed. Do not start it before the answer.
- Paths: `PM/` = `packages/modules/`, `CON/` = `packages/contracts/src/`, `KIT/` = `packages/admin-kit/src/`,
  `TK/` = `packages/test-kit/src/`, `BT/` = `backend/test/`, `QR/`, `CRM/`, `ORG/`, `PRJ/`, `TSK/`, `RH/` =
  `packages/modules/{quote_requests,crm,organizations,projects,tasks,record_handovers}/`.
- One slice is one pull request that ships alone. The two **Review** marks in a slice are where backend and UI work
  stop for review.

**Tests first.** Each test task is seen failing for the right reason before the code it proves. A behaviour is proven at
one layer; a **Verification** line names what a phase proved and in which files' layer; the commands are below.
Integration and contract suites do not run on a pull request (D-198): run the named files locally on `pnpm run
dev:infra:test` and say so in the pull request.

**Closing task of every slice** ("Close"):

1. One changeset per package named in the task, `.changeset/228-<slice>-<package>.md`, level `minor`, written for the
   package's consumer. What an operator must know is a paragraph starting "After upgrading:". The release pull request
   writes `docs/docs/upgrading-an-instance/<version>.md` from these; do not create that page here.
2. Bundles: `<module>/i18n/{en,pl}.json`; the kit's words in `PM/_i18n/i18n/{en,pl}.json` (`core`).
3. Documentation: `CRM/docs/crm.md`, `ORG/docs/organizations.md`, `PRJ/docs/projects.md`, `TSK/docs/tasks.md`,
   `QR/docs/quote_requests.md`, `RH/docs/record-handovers.md`, for the modules named in the task; the Polish translation
   under `docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/`, then
   `pnpm --filter backend run docs:translations:pin <page>`.
4. `pnpm --filter backend run composer:generate`, `manifests:generate`, `pnpm install --lockfile-only`; commit the
   result.
5. `check:naming`, `check:language`, `pnpm --filter backend run check:release-intent -- --since origin/master`,
   typecheck, lint, `test:unit:fast`.

**Commands.** Backend files: `pnpm --filter backend exec vitest run <file>` with
`TEST_DATABASE_URL=postgresql://b2b:b2b@localhost:5441/b2b_test`. A package's own tests: `pnpm --filter <package> run
test`.

| Slice | Tasks | Branch | Waits for |
| --- | --- | --- | --- |
| 1 | T001 – T006 | `feat/228-1-row-selection` | – |
| 2a | T010 – T026 | `feat/228-2a-bulk-quotes` | – |
| 2b | T030 – T039 | `feat/228-2b-bulk-opportunities` | 2a |
| 3 | T040 – T054 | `feat/228-3-bulk-organizations` | 2a |
| 4a | T060 – T068 | `feat/228-4a-bulk-tasks` | 2a |
| 4b | T070 – T078 | `feat/228-4b-bulk-projects` | 2a, Q-12 |
| 5 | T100 – T132 | `feat/228-5-hand-over-run` | 2b |
| 6a | T140 – T150 | `feat/228-6a-run-organizations-tasks` | 3, 4a, 5 |
| 6b | T155 – T161 | `feat/228-6b-run-projects` | 4b, 6a, Q-12 |
| 7 | T165 – T170 | `feat/228-7-extension-point` | 5 |
| 8 | T180 – T194 | `feat/228-8-hand-over-screen` | 5 |
| 9 | T200 – T206 | `feat/228-9-select-quotes-opportunities` | 1, 2b, other branches |
| 10 | T210 – T217 | `feat/228-10-select-other-lists` | 1, 3, 4a, other branches; T214 also 4b, Q-12 |
| 11a | T220 – T251 | `feat/228-11a-substitution` | 6a, 8, Q-17 to Q-21 |
| 11b | T255 – T260 | `feat/228-11b-substitution-projects` | 6b, 11a, Q-12 |
| 12 | T265 – T270 | `feat/228-12-return-extensions` | 7, 11a |
| 13 | T275 – T284 | `feat/228-13-substitution-screen` | 8, 12 |

---

## Slice 1: Row selection in the admin kit

**Needs**: nothing. **Conflicts**: `feat/227-list-layouts` (specification only so far) calls selection a *structural
column*; keep it out of any column list a layout can edit (its FR-008). `feat/208-h-quote-screens` edits other kit
files.

- [ ] T001 [US1] Failing `KIT/components/row-selection/row-selection.test.tsx`: tick one, tick all of the page, untick;
  a row that leaves the page, a changed filter, sort or page clears the selection; more than `max` cannot be ticked and
  the bar says why; the row checkbox is named after its row; "all" is mixed when some are ticked.
- [ ] T002 [US1] `KIT/components/row-selection/use-row-selection.ts`: `useRowSelection({ rowIds, resetKey, max })`.
- [ ] T003 [US1] `KIT/components/row-selection/selection-column.tsx`: a `ResponsiveColumn` with `headerHidden`, also on
  the phone cards; clicking it does not open the row.
- [ ] T004 [US1] `KIT/components/row-selection/SelectionBar.tsx`: count, actions as children, clear; announced politely.
- [ ] T005 [US1] Export from `KIT/components/index.ts`; texts in the core admin bundle, `en` and `pl`.
- [ ] T006 Close (admin-kit changeset). Name the follow-up in the pull request: orders, products, returns, reviews and
  redirects keep their own selection (R-18).

**Verification**: selection behaviour, UI layer, `row-selection.test.tsx`. FR-001, FR-035.

**Review**: UI.

---

## Slice 2a: Quotes in bulk

**Needs**: nothing. **Conflicts**: the 225 branches change `CON/quote-requests.ts`,
`quote-request-admin-commands.ts`, `QR/src/manifest.ts` and `QR/src/backend/index.ts`; 208 changes the first two. Put
the new Command in a file of its own. No migration in this slice.

### Phase A: shared shapes

- [ ] T010 [P] [US5] Failing `CON/record-handovers.test.ts`: the digest gives one entry for B and one per replaced
  person; none for the actor, for an inactive or removed person, or for zero; B's count leaves out what B cannot see;
  a replaced person's count includes what they cannot see; the selection request refuses 0 and 201 records and a
  repeated id.
- [ ] T011 [US5] `CON/record-handovers.ts`: `HandoverReason` and the outcomes with their `@extensible` marks,
  `ReassignmentResult`, `HandoverMoveResult`, `HandoverJournal<EM = unknown>` with its entry (PORTS §2), the request
  schemas, `planReassignmentDigest`. Export from the barrel.
- [ ] T012 [P] [US1] Failing cases in `QR/src/backend/commands/reassign-quote-request-command.test.ts`: the same person
  is `unchanged` with no version, entry or event; another holder than expected is `no_longer_held`; a B without reach
  is `recipient_no_customer_access`; a move raises the version once and sends `rfq.assigned.v1`; the journal is called
  only on a move; an unassigned quote gets B.

**Verification**: digest and request rules, unit layer, `record-handovers.test.ts`. SC-003, FR-030, FR-035.

### Phase B: Command, port, endpoint

- [ ] T013 [US1] `QR/src/backend/commands/reassign-quote-request-command.ts`: `makeReassignQuoteRequestCommand` (R-10),
  action `quote_request.assign`, `operationId` in the after-state. Move `findVisible` and `lockUnchangedRow` to a shared
  file only if they are not exported yet. `makeAssignQuoteRequestCommand` stays unchanged.
- [ ] T014 [US1] `QuoteRequestCommandPort.reassign` in `CON/quote-requests.ts` and
  `QR/src/backend/services/quote-request-command-port.ts` (PORTS §4).
- [ ] T015 [US1] Failing `BT/contract/quote_requests/bulk-assign.contract.test.ts`: 40 quotes move with one operation
  id and their creators are unchanged; hidden, deleted and unknown ids get equal answers and the others move; `403`
  without `rfqs:handle`; `422` for an inactive B and nothing written; a record the actor loses sight of by moving it is
  counted as moved.
- [ ] T016 [US1] `QR/src/backend/services/quote-bulk-assign-service.ts` and the route `POST
  …/quote-requests/bulk/assign` in `QR/src/backend/routes.admin.ts`, registered before `/:id`.
- [ ] T017 [US5] Failing case in `BT/integration/quote_requests/bulk-assign.test.ts`: 60 quotes give B one unread entry
  and A one, neither names a quote, and none is written when `admin_notifications` is off while the quotes still move.
- [ ] T018 [US5] The digest entries, written after the last record: `titleMessage` and `bodyMessage` with their English
  beside them (R-13), `sourceModuleId`, a link to `/quote-requests?scope=mine`.
- [ ] T019 [US1] Concurrency case in the same file: two bulk requests over the same quotes to B and to C leave each
  quote with one of them, and the loser reports `no_longer_held`.

**Verification**: the route's answers and permissions, contract layer; bell entries and the race, integration layer.
FR-019, FR-024, FR-027, FR-028, SC-003.

### Phase C: history

- [ ] T020 [US1] Failing cases in `QR/src/backend/services/history/history-projection.test.ts`: an assignment entry
  shows both people and the actor; one with `operationId` says it was part of a bulk change; entries older than the
  oldest event of a cut page are left out.
- [ ] T021 [US1] `RfqAdminService.history` merges `quote_request.assign` entries from the audit port (R-12); a new entry
  kind in `CON/quote-requests.ts`; `QR/src/admin/pages/RfqHistory.tsx` draws it. No new `quote_request_events` type.
- [ ] T022 [US1] Failing case in `BT/integration/quote_requests/bulk-assign.test.ts`: an assignment does not move the
  quote's expiry, and the customer's history does not show it.
- [ ] T023 [P] Add `operationId` to the key list in `QR/src/backend/services/quote-request-audit-state.ts` and its test.
  `BT/integration/quote_requests/audit-state-sentinels.test.ts:317` stays green unchanged.
- [ ] T024 [P] Off-state: extend the module's off-state test with the new route (`503 MODULE_DISABLED`).
- [ ] T025 Perf case `BT/perf/quote_requests/bulk-assign.bench.ts`: 200 quotes under 10 s.
- [ ] T026 Close (contracts, quote_requests). "After upgrading:" assignments now appear in a quote's history, earlier
  ones included (finding F-2).

**Verification**: the history page, unit layer for the projection, integration for expiry and the customer's view.
FR-006, FR-010, FR-029, FR-033.

**Review**: backend; UI for the history entry.

---

## Slice 2b: Opportunities in bulk

**Needs**: 2a. **Conflicts**: `rel/225-pr7` changes `CON/crm.ts` and `CRM/src/backend/index.ts`.

- [ ] T030 [US1] Failing cases in `CRM/src/backend/services/opportunity-assignment-service.test.ts` (create it if there
  is none): `reassign` answers `no_longer_held`, `unchanged`, `recipient_no_customer_access`; it writes no bell entry;
  `assign` still writes one.
- [ ] T031 [US1] `reassign` in `CRM/src/backend/services/opportunity-assignment-service.ts` (R-10).
- [ ] T032 [US1] Failing `BT/contract/crm/opportunity-bulk-assign.contract.test.ts`: unpaired ones move; a paired one
  whose quote the actor may assign answers `moved` with `follows`, and only the quote is written; without `rfqs:handle`,
  with a hidden quote and with `quote_requests` off the answers are equal and hold no quote id or number; a hidden,
  a deleted and an unknown opportunity are equally `not_available`; two
  opportunities of one quote write it once; a quote reassigned after the confirmation, before its opportunity
  followed, is `no_longer_held` and not overwritten.
- [ ] T033 [US1] `CRM/src/backend/services/opportunity-bulk-assign-service.ts`, route
  `POST …/crm/opportunities/bulk/assign` in `CRM/src/backend/routes/routes.assignment.ts`; `quoteRequestCommandPort` as
  `refuses-without` in `CRM/src/manifest.ts`.
- [ ] T034 [US5] Failing case first in `BT/integration/crm/assignment-notification.test.ts`: a bulk move gives one entry
  per person and none per record. Then the digest entries.
- [ ] T035 [US1] Failing case in `BT/integration/crm/quote-led-follow.test.ts`: after a bulk move of the quote its
  opportunity has B, and its own entry has no operation id.
- [ ] T036 [US1] Failing cases first in `opportunity-history-service.test.ts` and `opportunity-history-labels.test.ts`:
  both people by name, the bulk mark. Then `opportunity-history-service.ts` and
  `CRM/src/admin/components/OpportunityHistory.tsx`.
- [ ] T037 [P] Audit keys and `CRM/src/backend/forms/opportunity-writer-completeness.test.ts`.
- [ ] T038 [P] Off-state: `BT/integration/crm/off-state.test.ts` and `quote-requests-off.test.ts` (unpaired ones still
  move with quotes off).
- [ ] T039 Close (contracts, crm).

**Verification**: answers for paired and unpaired ones, contract layer; the follow and the bell, integration layer.
FR-011, FR-012, FR-013, FR-029, FR-033.

**Review**: backend.

---

## Slice 3: Organisations

**Needs**: 2a (shared result). **Conflicts**: none known; `feat/223-pr3-organization-roles` is merged or empty.

### Phase A: place and replacement

- [ ] T040 [US4] Failing `BT/integration/organizations/sales-rep-ordered-at.test.ts`: the backfill keeps today's order;
  a new row goes last; `down()` works.
- [ ] T041 [US4] Migration `organizations_sales_rep_ordered_at` (data-model §2), entity property, `orderedAt` on
  `SalesRepAssignmentRow` and on the port's rows.
- [ ] T042 [P] [US4] Failing case in `CRM/src/backend/domain/default-assignee.test.ts`: sorts by `orderedAt`, then
  administrator id.
- [ ] T043 [US4] `CRM/src/backend/domain/default-assignee.ts` reads `orderedAt`.
- [ ] T044 [US4] Failing `BT/integration/organizations/sales-rep-replace.test.ts`: A to B in one entry; B gets A's
  place, the earliest of several, and appears once; other representatives keep theirs; at no moment inside the
  transaction is the organisation without one, and its governor row stays; one already as asked writes nothing; a
  personal organisation, one being merged and an unknown one are refused; a branch is not touched; a fault leaves the
  old state.
- [ ] T045 [US4] `makeReplaceSalesRepsCommand` in
  `ORG/src/backend/commands/sales-rep-assignment.commands.ts` (R-9). B is inserted before the others are deleted.

**Verification**: place, atomicity and refusals, integration layer; the sort, unit layer. FR-018, FR-003.

### Phase B: endpoints and history

- [ ] T046 [US4] Failing `BT/contract/organizations/sales-reps-bulk.contract.test.ts`: `403` for a narrowed actor, also
  for `holders`; ticked A and D are replaced and others stay; none of the ticked is `no_longer_held`; nobody gets B; an
  inactive, a removed and an unknown B are `422 ORGANIZATION_SALES_REP_NOT_ELIGIBLE` and nothing is written; an unknown,
  a deleted and a merged-away organisation are equally `not_available`; the holders' counts cover visible records only.
- [ ] T047 [US4] The two routes in `ORG/src/backend/routes.sales-reps.ts` and
  `ORG/src/backend/services/sales-rep-bulk-service.ts`. The new code `ORGANIZATION_SALES_REP_NOT_ELIGIBLE` in
  `CON/errors.ts`, in `errorCodes` of `ORG/src/manifest.ts` and in both bundles (`check:error-translations`).
- [ ] T048 [US5] Failing case first in `sales-rep-replace.test.ts`: one entry per person. Then the digest entries.
- [ ] T049 [US4] Failing case in `BT/contract/organizations/organization-history.contract.test.ts`: replacement,
  assignment and removal show the people by name; other keys of an entry are still not served.
- [ ] T050 [US4] Serve the ids of these three actions in `ORG/src/backend/services/organization-history.ts`, resolve the
  names, add the action to `ORG/src/admin/lib/organization-history-labels.ts`.
- [ ] T051 [P] Audit keys, sentinel test and `ORG/src/backend/forms/organization-writer-completeness.test.ts`.
- [ ] T052 [P] Failing case in `BT/integration/organizations/organization-merge.test.ts`: the loser's representatives go
  last, by `ordered_at`.
- [ ] T053 [P] `GET …/organizations/:organizationId/sales-reps` answers in the order of `orderedAt`, then administrator
  id, which the tab `OrganizationSalesRepsTab.tsx` shows as it is; "Assigned at" keeps the true date. Failing case first
  in the contract test of the route.
- [ ] T054 Close (contracts, organizations, crm).

**Verification**: permissions, answers and history, contract layer. FR-002, FR-004, FR-005, FR-008, FR-028, FR-029.

**Review**: backend; UI for the history.

---

## Slice 4a: Tasks

**Needs**: 2a. **Conflicts**: `feat/226-department-tasks` (specification only) ends an open offer when somebody is
assigned directly; keep sending `tasks.task.assignees_changed.v1` and use the same action, so its rule applies.

- [ ] T060 [US4] Failing `BT/integration/tasks/reassign.test.ts`: A becomes B and C stays, also when C is inactive; B
  appears once; a task with no assignee gets B; a task already as asked writes nothing; a task with 20 assignees works;
  a lost holder is `no_longer_held`; the event is sent and no bell entry per task is written.
- [ ] T061 [US4] `reassignTaskCommand` in `TSK/src/backend/services/task-commands.ts`; checks for B only (R-11).
- [ ] T062 [US4] Failing `BT/contract/tasks/tasks-bulk.contract.test.ts`: a visible private task or draft of somebody
  else is `private_or_draft`; hidden, deleted and unknown ones are equally `not_available`; a B who cannot see the
  record of the task is `recipient_no_record_access`; permissions; holders' counts.
- [ ] T063 [US4] `TSK/src/backend/services/task-bulk-service.ts` and the two routes; list the file in
  `TASK_ACCESS_READERS`.
- [ ] T064 [US5] Failing case first in `reassign.test.ts`: one entry per person. Then the digest entries, linking to
  `/tasks/mine`.
- [ ] T065 [US4] Failing cases first in `task-history-service.test.ts`: added and removed people by name, the bulk mark.
  Then `task-history-service.ts` and `TaskHistory` in `TaskDetail.tsx`.
- [ ] T066 [P] Audit keys and `task-audit-sentinels.test.ts`.
- [ ] T067 [P] Off-state case.
- [ ] T068 Close (contracts, tasks).

**Verification**: the swap and its effects, integration layer; answers, contract layer. FR-002 to FR-006, FR-009,
FR-010, FR-024, FR-029.

**Review**: backend; UI for the history.

---

## Slice 4b: Projects

**Needs**: 2a and **Q-12 answered**. **Conflicts**: `feat/223-pr4-computed-value` changes `PRJ/src/backend/index.ts`.

- [ ] T070 [US4] Failing `BT/integration/projects/replace-members.test.ts`: B gets B's and A's roles, an archived one
  included; an inactive C stays and does not block; the ids of members who stay are kept; a project without members
  gets B without a role; one already as asked writes nothing; the project is locked against a role being deleted
  meanwhile.
- [ ] T071 [US4] `replaceMembers` in `PRJ/src/backend/services/project-service.ts` (R-11), and in
  `project-writer-completeness.test.ts`.
- [ ] T072 [US4] **(Q-12)** Failing cases in the same file: a B without `projects:read`, or limited and without reach of
  one of the organisations, or of a project that has none, is `recipient_no_record_access`; saving members by hand is as
  before.
- [ ] T073 [US4] **(Q-12)** The check "B can open the project", composed from
  `PRJ/src/backend/domain/visibility-rule.ts`, asked with B as a member.
- [ ] T074 [US4] Failing `BT/contract/projects/projects-bulk.contract.test.ts`: permissions, equal answers for hidden,
  deleted and unknown, holders' counts.
- [ ] T075 [US4] `PRJ/src/backend/services/project-bulk-service.ts`, the two routes, `PROJECT_ACCESS_READERS`.
- [ ] T076 [US5] Failing case first in `replace-members.test.ts`: one entry per person. Then the digest entries, linking
  to `/projects?memberId=me`.
- [ ] T077 [P] Failing cases first: the bulk mark in the history, the sentinel, the off-state. Then `ProjectHistory.tsx`
  and the audit keys.
- [ ] T078 Close (contracts, projects).

**Verification**: roles, B's check and locks, integration layer; answers, contract layer. FR-003, FR-008, FR-009,
FR-025, FR-029.

**Review**: backend.

---

## Slice 5: The hand-over run, for quotes and opportunities

**Needs**: 2b. **Conflicts**: `CON/quote-requests.ts`,
`CRM/src/backend/index.ts` with 225. The new module conflicts with nothing. **Streams** for two builders after phase A:
*module* owns `RH/`; *participants* owns `QR/`, `CRM/` and `ORG/src/backend/services/sales-rep-assignment-service.ts`.

### Phase A: module and contracts

- [ ] T100 The package `RH/` (`@endora-commerce/mod-record-handovers`), copied in shape from `PM/staff_announcements/`:
  `package.json` with the same `exports` layers and `endora.id: "record_handovers"`, `tsconfig*.json`,
  `vitest.config.ts`, `tailwind.css`, `README.md`, `LICENSE`, `i18n/`, `docs/`,
  `src/{backend,admin,migrations,test-support}/`. `src/manifest.ts`: `dependencies: ['_i18n', 'admin_roles',
  'admin_users', 'auth', 'settings']`; `nonBindingDependencies`: `admin_notifications` / `adminNotificationRecordPort` /
  `degrades-without`; `record_handovers.enabled`, default `true`, as the activation setting; the permission
  `record_handovers:manage`; the error codes of API §4. Then `composer:generate`, `manifests:generate`, `pnpm install
  --lockfile-only`, `check:port-dependencies`, and `test/unit/kernel/module-removal.test.ts`.
- [ ] T101 [US2] `CON/record-handovers.ts`: the full participant, companion and registry interfaces, return members
  included and optional (PORTS §1 to §3), API schemas (API §2) and error codes in `CON/errors.ts`.
- [ ] T102 [US2] Failing `RH/src/backend/services/registry.test.ts`: the built-in order, others after it by name; an
  absent owner is not enumerated; a duplicate, a foreign owner and a built-in type of another module are refused.
- [ ] T103 [US2] `RH/src/backend/services/registry.ts`, registered ungated in `RH/src/backend/index.ts`.
- [ ] T104 [US2] Migration `record_handovers_init` (data-model §1), three entities, volatile tables in
  `RH/src/test-support/index.ts`, the merge reference as `kept`.

**Verification**: enumeration and refusals, unit layer. FR-017, FR-031, FR-032.

### Phase B: participants

- [ ] T105 [US2] Failing `BT/integration/organizations/reachable-under-assumption.test.ts`: for every B and every set of
  assumed organisations in a small tree, with and without roll-up, the answer equals the real reach after the
  replacement.
- [ ] T106 [US2] `reachableOrganizationIds` in the port and in `sales-rep-assignment-service.ts` (R-4).
- [ ] T107 [US2] `TK/record-handover/expect-handover-participant.ts` with its own test over an in-memory participant
  (PORTS §6, without the return cases).
- [ ] T108 [US2] Failing `BT/integration/quote_requests/handover-participant.test.ts`: the conformance helper; `access`
  per R-8, for `everyone` and `own`, never `complete` without the permission that opens the list; closed quotes
  enumerated and marked `closed`; `requireOpen` under the lock.
- [ ] T109 [US2] `QR/src/backend/handover/participant.ts`, pushed from a boot hook; `contributes-to` in the manifest.
- [ ] T110 [US2] Failing `BT/integration/crm/handover-participant.test.ts`: the conformance helper; `access` needs
  `crm:read` beside `crm:write`; paired ones are listed as following only when quotes are not chosen; with quote-led
  mode off every one is its own, pairs from earlier included, and the companion lists nothing; each candidate names its
  opportunity in `because`; `seesAll` needs `crm:read` and a full reach while the mode is on, and nothing while it is
  off (FR-014).
- [ ] T111 [US2] `CRM/src/backend/handover/participant.ts` and `companion.ts`.

**Verification**: each participant, integration layer through the shared helper. FR-013 to FR-016, FR-037.

### Phase C: run

- [ ] T112 [US2] Failing `RH/src/backend/services/preview-service.test.ts` and `type-access.test.ts` with fake
  participants: assumptions grow in the order of the types; obstacles are what `judge` says; a companion whose `seesAll`
  is `false` or throws makes its type `needs_all_records`, one that is absent changes nothing, and `not_permitted`
  stays; a type that is not `complete` is refused in the preview.
- [ ] T113 [US2] `type-access.ts` (R-5), the only caller of `access` and `seesAll`, and `preview-service.ts`.
- [ ] T114 [US2] Failing `BT/integration/record_handovers/run.test.ts`: the actor's permission, reach or activity taken
  away after ten records stops the type; quote-led mode switched on after ten quotes, for an actor without `crm:read`,
  stops the quotes with `actor_lost_access`; B made inactive likewise; a type that throws does not stop the next; a
  record of another holder is `no_longer_held`; what A still holds is listed at the end; closed ones are counted.
- [ ] T115 [US2] Failing cases in the same file for crash and repetition: killed between two records, killed inside a
  Command, an expired lease, the same job twice, a second run after a partial one. Each record has one entry.
- [ ] T116 [US2] Failing case: two runs from A to B and to C at once; no record has both, and each run reports the
  other's as `no_longer_held`.
- [ ] T117 [US2] `RH/src/backend/services/run-service.ts` and `RH/src/backend/commands/`: order (with `requestId`),
  claim, lease, journal, finish (R-6, R-7). The item stores `because` of its record, moved or skipped.
- [ ] T118 [US2] `RH/src/backend/workers/record-handover-worker.ts`: queue, concurrency 2, the 5-minute tick, presence
  first, through `ctx.worker`. Unit test for the tick's probe.

**Verification**: the run's promises, integration layer; order, access and assumptions, unit layer. FR-014, FR-015,
FR-017, FR-019 to FR-021, FR-037, FR-038, SC-001.

### Phase D: what people are told, report and routes

- [ ] T119 [US3] Failing `BT/integration/record_handovers/leading-opportunity.test.ts`: a quote without an assignee
  moved because A owned its opportunity, and another one skipped. A reader who may see the quotes but not the
  opportunities has neither in rows, totals or pages, and the reply is byte-equal to that of a run without them; a
  reader who sees both has them. B's count follows the same rule. With `crm` off, or the opportunity deleted, the rows
  are left out.
- [ ] T120 [US3] `RH/src/backend/services/item-visibility.ts`: the one function that says which items a person may see
  (R-5), used by the report, the digest and the preview.
- [ ] T121 [US5] Failing `BT/integration/record_handovers/bells.test.ts`: one entry each for B and A, linking to their
  own lists and not to a report; none when nothing moved; a repeated finish writes no second; B's counts leave out what
  B cannot see.
- [ ] T122 [US5] `RH/src/backend/services/digest-service.ts` (R-13): the two templates, with and without `{other}`, in
  both bundles and their English beside them.
- [ ] T123 [US3] Failing `BT/integration/record_handovers/report.test.ts`: two data sets that differ only in records the
  reader cannot see give byte-equal previews and reports; a reader who loses access loses rows and totals; the fixed
  sentence is always there; a type whose module is off is left out.
- [ ] T124 [US3] `RH/src/backend/services/report-service.ts` (R-19).
- [ ] T125 [US3] Failing `BT/contract/record_handovers/record-handovers.contract.test.ts`: every route of API §2 except
  the substitution ones; `404` for somebody who is neither the orderer nor a holder; the orderer reads the report after
  losing the permission; `types` is the same whether or not A holds anything; the same `requestId` answers one run;
  inactive and removed people can be A and not B; quotes are `needs_all_records` for an actor without `crm:read` in
  quote-led mode, in `types`, preview and order; `state` takes run states only.
- [ ] T126 [US3] `RH/src/backend/routes.admin.ts` through `ctx.routes`; name lookups through `adminUserReadPort`.

**Verification**: disclosure and bells, integration layer; authorisation, contract layer. FR-014, FR-015, FR-023,
FR-026, FR-028, FR-030, SC-002, SC-003.

### Phase E: obligations

- [ ] T127 [P] Off-state `BT/integration/record_handovers/off-state.test.ts`: routes answer `503`, no worker takes a
  job, the bulk actions still work, contributors boot without the module; the reverse with `crm` off and with
  `quote_requests` off; with `crm` off, or quote-led mode off, quotes need no sight of opportunities.
- [ ] T128 [P] Audit keys and the sentinel test for the new Commands.
- [ ] T129 [P] The permission in both bundles; `BT/contract/admin_users/permission-inventory.test.ts`; a case that no
  shipped role holds it.
- [ ] T130 [P] Perf cases `BT/perf/record_handovers/{preview,report}.bench.ts`: 5 000 held records under 5 s, 10 000
  items under 2 s.
- [ ] T131 `RH/docs/record-handovers.md`: who may run it, that quotes in quote-led mode also need the permission to view
  opportunities, what moves, the table "What A and B see afterwards" of the spec,
  with the Polish translation.
- [ ] T132 Close (contracts, test-kit, organizations, quote_requests, crm, record_handovers). "After upgrading:" names
  the permission, says that a full view of the records is also needed, and that nothing changes until it is granted
  (FR-036).

**Verification**: off-state and permission, integration and contract layer. FR-033, FR-035, FR-036.

**Review**: backend and security (threat model T-1 to T-9, T-12).

---

## Slice 6a: Organisations and tasks join the run

**Needs**: 3, 4a, 5. **Conflicts**: 226 as in slice 4a.

- [ ] T140 [US2] Failing `BT/integration/organizations/handover-participant.test.ts`: the conformance helper; no closed
  state; `access` needs the permission to view customers; personal and merged organisations are not enumerated; one
  being merged is `temporarily_locked`.
- [ ] T141 [US2] `ORG/src/backend/handover/participant.ts`.
- [ ] T142 [US2] Failing cases in `PRJ/src/backend/services/task-context-descriptor.test.ts`: `seesAll` needs
  `projects:read`, `projects:see_all` and a full reach; `canSeeAs` under an assumption.
- [ ] T143 [US2] `TaskContextDescriptor.seesAll?` and `canSeeAs(…, assumed?)` in `CON/tasks.ts`; the `project`
  descriptor implements both.
- [ ] T144 [US2] Failing `BT/integration/tasks/handover-participant.test.ts`: the conformance helper; `access` needs
  `tasks:read`; a present
  descriptor without `seesAll` makes tasks `needs_all_records`; private tasks and drafts are never enumerated, not even
  when A is the actor; one whose module is off is absent.
- [ ] T145 [US2] `TSK/src/backend/handover/participant.ts`; `TASK_ACCESS_READERS`.
- [ ] T146 [US2] Failing cases in `BT/integration/record_handovers/run.test.ts`: a B with `sales_representative` and no
  reach gets A's organisations and then their quotes; without organisations chosen, the preview names those quotes; the
  statement about private tasks is there with and without any.
- [ ] T147 [US2] Whatever T146 needs in `preview-service.ts` and `report-service.ts`.
- [ ] T148 [P] Off-state cases for the two types.
- [ ] T149 [P] Documentation: the two types; for module authors, what `seesAll` means.
- [ ] T150 Close (contracts, organizations, projects, tasks, record_handovers).

**Verification**: participants and the order's effect, integration layer. FR-015, FR-017, FR-018, FR-023, FR-037.

**Review**: backend.

---

## Slice 6b: Projects join the run

**Needs**: 4b, 6a, **Q-12**. **Conflicts**: as slice 4b.

- [ ] T155 [US2] **(Q-12)** Failing `BT/integration/projects/handover-participant.test.ts`: the conformance helper;
  `access`, with `projects:read` and `projects:see_all`; a project B cannot open is named before confirming, and not
  when the same run gives B its organisations.
- [ ] T156 [US2] **(Q-12)** `PRJ/src/backend/handover/participant.ts`; `PROJECT_ACCESS_READERS`.
- [ ] T157 [US2] Failing case in `run.test.ts`: a project moves before its tasks, so B may take them.
- [ ] T158 [US2] Failing case in `run.test.ts`, all five types: afterwards A holds nothing but private tasks, drafts and
  what the report lists.
- [ ] T159 [P] Off-state case.
- [ ] T160 [P] Documentation.
- [ ] T161 Close (projects, record_handovers).

**Verification**: the complete hand-over, integration layer. FR-008, FR-017, SC-001.

**Review**: backend.

---

## Slice 7: The extension point for other modules

**Needs**: 5. **Conflicts**: none.

- [ ] T165 [US6] Failing `BT/integration/record_handovers/extension-point.test.ts` with a sample module composed as an
  overlay: its type is listed with a count, moves after the built-in ones and is in the report; off, it is nowhere,
  also not in an old report; when it throws, it is reported and the others are complete.
- [ ] T166 [US6] The sample under `BT/fixtures/` and whatever T165 needs. No sample type in shipped code.
- [ ] T167 [US6] Failing cases in `registry.test.ts` and `run-service.test.ts`: an unknown reason becomes
  `could_not_change`; an id that was not asked for is dropped from `visibleTo` and `describe`.
- [ ] T168 [US6] Validate a participant's answers in `run-service.ts` and `report-service.ts`.
- [ ] T169 [P] [US6] Guide in `docs/docs/architecture/record-handover-participants.md` with its Polish translation: the
  interface, the rules, the helper, `seesAll` for task contexts. Link from `overlay-pattern.md`.
- [ ] T170 Close (contracts, record_handovers, test-kit).

**Verification**: a foreign type through the whole run, integration layer. FR-031, FR-032.

**Review**: backend and security (T-10).

---

## Slice 8: The hand-over screen

**Needs**: 5; shows more types as 6a, 6b and 7 land. **Conflicts**: the generated admin registry is regenerated, not
merged.

### Phase A: form and preview

- [ ] T180 [US2] Failing `RH/src/admin/pages/HandoverPage.test.tsx`: A may be inactive or removed and is marked so; B
  may not be A; offered types are ticked, others say why not, without a number; the preview runs again after every
  change; obstacles are listed with links; confirming works with obstacles left and sends one `requestId` for a double
  click.
- [ ] T181 [US2] `RH/src/admin/{index,api}.ts`: routes, nav entry in section `access`, both gated by the permission.
- [ ] T182 [US2] `RH/src/admin/pages/HandoverPage.tsx`, `components/{TypeChoice,PreviewTable,ObstacleList}.tsx`.
- [ ] T183 [US2] The person picker reads `GET /record-handovers/people`; reuse `AdminUserPicker` with its own source if
  it takes one, otherwise a thin wrapper.
- [ ] T184 [US3] The private-tasks sentence beside the preview whenever tasks are among the types.

**Verification**: what the actor can do and sees, UI layer. FR-001, FR-009, FR-015, FR-016, FR-037.

### Phase B: report, list, entry

- [ ] T185 [US3] Failing `RH/src/admin/pages/HandoverReportPage.test.tsx`: state per type while it runs, without a
  percentage; counts and skipped records with reasons; the fixed sentence with an empty and a full report; "will follow
  its quote"; "run again" opens the form filled in; `404` is "page not found".
- [ ] T186 [US3] `HandoverReportPage.tsx`: open to any signed-in administrator, polls while running, breadcrumbs.
- [ ] T187 [US2] Failing `HandoverListPage.test.tsx` first (newest first, paging), then `HandoverListPage.tsx`.
- [ ] T188 [US5] Failing case in `bells.test.ts`, then the code in `digest-service.ts`: when a run ends, the actor gets
  one entry that links to the report page of T186, also when nothing moved; a repeated finish writes no second.
- [ ] T189 [US2] Palette action `open-record-handovers` in the manifest; bundles; `palette-coverage.test.ts`.
- [ ] T190 [P] Both bundles complete; the English and Polish wording of every reason and statement.
- [ ] T191 [P] Off-state: neither nav, palette nor route with the module off.
- [ ] T192 [P] Keyboard and screen-reader pass over the form and the report; findings fixed here.
- [ ] T193 Documentation with the steps of a hand-over and what each reason means.
- [ ] T194 Close (record_handovers).

**Verification**: report and list, UI layer. FR-021 to FR-023, FR-026, FR-034.

**Review**: UI, by the designer as well.

---

## Slice 9: Selection on the quote and opportunity lists

**Needs**: 1, 2b. **Comes after**, because they change the same screens: `specs/223-project-value-and-parties/`, the
225 branches (`RfqList.tsx`), `specs/227-list-layouts/` and the fix to the quote list's status filter. Start from
`origin/master` once they are merged. If 227 slips, the second to merge rebases.

- [ ] T200 [US1] Failing `KIT/components/reassign-dialog/ReassignDialog.test.tsx`: the variant without a choice shows
  the present holders with numbers and asks only for B; the variant with a choice ticks a single holder, ticks nobody
  among several, and cannot tick B; no second warning; the result lists reasons by the names of the rows on screen.
- [ ] T201 [US1] `KIT/components/reassign-dialog/` and its core texts.
- [ ] T202 [US1] Failing cases in the tests of `QR/src/admin/pages/RfqList.tsx`: the action needs `rfqs:handle`; the
  request carries the holder each row showed; a skipped record that is not on screen is named by nothing.
- [ ] T203 [US1] Selection and action in `RfqList.tsx`; the list is read again afterwards.
- [ ] T204 [US1] The same for `CRM/src/admin/pages/OpportunitiesList.tsx`, with "will follow its quote"; the list view
  only, not the board.
- [ ] T205 [P] [US1] A case on both lists that the selection column is not in the column picker.
- [ ] T206 Close (admin-kit, quote_requests, crm).

**Verification**: the dialog, UI layer in the kit; the request and the permission, UI layer per list. FR-001, FR-004,
FR-022, FR-024, FR-035.

**Review**: UI.

---

## Slice 10: Selection on the organisation, project and task lists

**Needs**: 1, 3, 4a, and 4b for T214; T200 and T201 from slice 9 (take them along if this one is first). **Comes after**
223 and 227, as the spec says; no 223 branch changes `ProjectsList.tsx` yet. If **Q-12** is still open, ship without
T214.

- [ ] T210 [US4] Failing cases in the kit dialog's test: holders come from the module's `holders` endpoint; an inactive
  one is marked; records without a holder are said.
- [ ] T211 [US4] Failing cases in the tests of the three list pages: who sees the action (on organisations also only an
  unscoped actor, as on the tab), the request sent, the list read again afterwards.
- [ ] T212 [US4] `ORG/src/admin/pages/OrganizationsList.tsx`.
- [ ] T213 [US4] `TSK/src/admin/pages/TasksPage.tsx`: list view only. `MyTasksPage.tsx` has no action: everything on it
  is one's own.
- [ ] T214 [US4] **(Q-12)** `PRJ/src/admin/pages/ProjectsList.tsx` and its cases of T211: list view only.
- [ ] T215 [P] [US4] A case that the selection column is not in the column picker.
- [ ] T216 [P] Documentation of the three modules.
- [ ] T217 Close (admin-kit, organizations, projects, tasks).

**Verification**: UI layer per list. FR-001, FR-004, FR-005, FR-035.

**Review**: UI.

---

## Slice 11a: Substitution, backend

**Needs**: 6a, 8 and **Q-17 to Q-21 answered**; if Q-21 is confirmed, the return report also lists opportunities whose quote returned without them (test first, with T237). Projects are not needed: without
`giveBack` they are refused for a substitution (API §2.3) until 11b. **Conflicts**: migrations of `quote_requests` and
`crm` with 225: timestamps order them, only the generated registry is regenerated. **Streams** after phase A: *holders*
owns `QR/`, `CRM/`, `ORG/` and `TSK/`; *return* owns `RH/`.

### Phase A: schema

- [ ] T220 [US7] Failing `BT/integration/quote_requests/handover-ref.test.ts` and the same for `crm`: any other change
  of the assignee clears the marker, also approving by another operator; approving one's own quote keeps it; a run's own
  write keeps the one it sets.
- [ ] T221 [US7] Migrations `quote_requests_handover_ref` and `crm_handover_ref` with their triggers (data-model §3).
- [ ] T222 [P] [US7] Migrations `organizations_handover_ref` and `tasks_handover_ref`.
- [ ] T223 [US7] Migration `record_handovers_substitution` (data-model §1, *slice 11a*), entity properties.
- [ ] T224 [US7] **(Q-19)** Setting `record_handovers.time_zone` with a validator after `time-zone-validator.ts` of
  `tasks`.

**Verification**: the triggers, integration layer. FR-040, FR-044.

### Phase B: giving back

- [ ] T225 [US7] **(Q-18)** Extend `expect-handover-participant.ts` with the return cases: holders equal the first
  state; a record that went to C, or to C and back, stays; one closed since stays, one already closed when it moved
  returns; B keeps what B had; A inactive or without reach gives a reason.
- [ ] T226 [US7] `move` sets the marker and writes `restore` in the participants of the four types.
- [ ] T227 [US7] **(Q-18)** `giveBack` for quotes and opportunities, FR-014's quote included: it goes to A.
- [ ] T228 [US7] **(Q-18)** `giveBack` for organisations: A's place again, B's own place back, one entry.
- [ ] T229 [US7] **(Q-18)** `giveBack` for tasks, with A's `assigned_at`.
- [ ] T230 [US7] Failing `BT/integration/record_handovers/overlap.test.ts`: two substitutions onto the same B over one
  organisation and task, ended in either order; a hand-over from B meanwhile; a permanent one onto B meanwhile.
- [ ] T231 [US7] `rebaseLater` in `RH/` and its use in the two participants (R-14).

**Verification**: each type through the shared helper, overlaps on their own, both integration layer. FR-042, FR-044,
SC-004.

### Phase C: the clock and the return run

- [ ] T232 [US7] **(Q-19)** Failing `RH/src/backend/domain/return-due.test.ts`: due at the start of the day after the
  last day, in the zone, over both clock changes and a changed zone.
- [ ] T233 [US7] **(Q-19)** `return-due.ts`, and due substitutions in the tick's probe.
- [ ] T234 [US7] Failing `BT/integration/record_handovers/return.test.ts`: 30 records return with nobody signed in, each
  with one entry by the system that names the substitution; a killed return goes on and writes nothing twice; two ticks
  start one return.
- [ ] T235 [US7] **(Q-20)** Failing cases: the orderer is inactive, or lost the permission; the return still happens and
  touches nothing but the run's items.
- [ ] T236 [US7] Failing cases: A inactive blocks everything and tells B and the orderer once; a type whose module is
  off waits, the others return, and it returns when the module is on; with `record_handovers` off nothing runs, and the
  due return follows once it is on.
- [ ] T237 [US7] Failing cases in `leading-opportunity.test.ts` (T119) for a return: the report, B's entry and
  `endsSubstitutions` leave out a quote whose leading opportunity the person may not see, returned or not.
- [ ] T238 [US7] `RH/src/backend/services/return-service.ts` (R-16) and the Command `record_handover.start_return`; the
  return's item copies `because`; the description of the activation setting `record_handovers.enabled` says that due
  returns wait while it is off (FR-045).
- [ ] T239 [US7] Failing cases first in `bells.test.ts`: one entry each for A and B, and still one unread after a
  waiting type finishes. Then the entries; the one about a blocked return links the orderer to the report page of slice
  8.

**Verification**: due date, unit layer; the return run, integration layer. FR-041, FR-043, FR-045, SC-002, SC-003.

### Phase D: started by hand, and found

- [ ] T240 [US7] Failing contract cases for `POST …/substitution/return`: it ends an active one early; it starts a
  blocked one once A is active; while A is inactive it is `409 RECORD_HANDOVER_PERSON_INACTIVE` and nothing changes;
  twice, or after the return, it is `409 RECORD_HANDOVER_SUBSTITUTION_STATE`; without the permission `403`.
- [ ] T241 [US7] The route, on the Command of T238.
- [ ] T242 [US7] Failing race in `return.test.ts`, then whatever it needs: ended by hand while the tick starts it gives
  one return.
- [ ] T243 [US7] Failing contract cases, then the filter `GET /record-handovers?substitution=open` (API §2.5): `active`,
  `returning` and `blocked`, blocked ones first; not `returned`, not a permanent hand-over; `state=active` is `400`.
- [ ] T244 [P] Audit keys of `record_handover.start_return` and the off-state case of the route.

**Verification**: the route and the filter, contract layer; the race, integration layer. FR-039, FR-041.

### Phase E: what arrived, preview, order

- [ ] T245 [US7] **(Q-17)** Failing case in `return.test.ts`: a quote and an opportunity that reached B in a moved
  organisation are listed as arrived and stay; those B held before are not listed.
- [ ] T246 [US7] **(Q-17)** The baseline at the organisation step and the comparison at the return (R-14).
- [ ] T247 [US7] Failing contract cases: `lastDay` in the past is `400`; a type without `giveBack`, projects included,
  is refused; the preview's `endsSubstitutions`; a baseline is never served.
- [ ] T248 [US7] `lastDay` in order, preview and report, to pass T247. Then a failing case per history test ("returned
  after a substitution"), `substitutionId` in the audit keys, and the histories of the four types.
- [ ] T249 [P] Audit sentinels: `restore`, `because` and the baseline are in no audit entry, reply or log line.
- [ ] T250 [P] Documentation: when it returns, what does not, how to start a blocked one, what a module that is off
  means.
- [ ] T251 Close (contracts, test-kit, record_handovers, organizations, quote_requests, crm, tasks).

**Verification**: arrivals, integration layer; requests, contract layer. FR-040, FR-043, FR-044.

**Review**: backend and security (T-6, T-7, T-9, T-11).

---

## Slice 11b: Projects return as well

**Needs**: 6b, 11a, **Q-12**. **Conflicts**: the migration with 223, as in slice 11a.

- [ ] T255 [US7] **(Q-12, Q-18)** Failing return cases in `BT/integration/projects/handover-participant.test.ts`: the
  helper of T225; A has exactly A's roles again; from B only the roles that were added go; a role given meanwhile stays,
  and with it B; a project A cannot open stays with B, with the reason.
- [ ] T256 [US7] **(Q-12, Q-18)** Migration `projects_handover_ref`; marker and `restore` in `move`, `giveBack`, and
  `rebaseLater` for projects.
- [ ] T257 [US7] Failing case in `overlap.test.ts`: two substitutions onto the same B over one project, ended in either
  order.
- [ ] T258 [US7] Failing case in `return.test.ts`: a project returns before its tasks, so A may take them.
- [ ] T259 [US7] Failing case first, then "returned after a substitution" in the project history and `substitutionId` in
  its audit keys.
- [ ] T260 Close (projects, record_handovers), with the documentation of both.

**Verification**: the project type through the shared helper, overlap and order, integration layer. FR-017, FR-042,
FR-044, SC-004.

**Review**: backend.

---

## Slice 12: Return for other modules' types, change of the last day

**Needs**: 7, 11a. **Conflicts**: none.

- [ ] T265 [US7] Failing cases in `extension-point.test.ts`: the sample type with `giveBack` returns; without it, a
  substitution refuses it and a permanent hand-over takes it; one that throws on return leaves the others complete.
- [ ] T266 [US7] Whatever T265 needs in `return-service.ts`; the guide of T169 gets the part on returning.
- [ ] T267 [US7] Failing contract cases for `PATCH …/substitution`: a stale `version`, after the return began, a day in
  the past, without the permission; a later and an earlier day are taken.
- [ ] T268 [US7] The route and the Command `record_handover.change_last_day`.
- [ ] T269 [P] Audit keys and the off-state case for the route.
- [ ] T270 Close (contracts, record_handovers, test-kit).

**Verification**: the route, contract layer; the foreign type, integration layer. FR-031, FR-039, FR-042.

**Review**: backend.

---

## Slice 13: Substitution on the screen

**Needs**: 8, 12; projects can be chosen once 11b is in. **Conflicts**: the generated admin registry is regenerated, not
merged.

- [ ] T275 [US7] Failing cases in `HandoverPage.test.tsx`: a last day is optional; types that cannot return are not
  selectable with one and say why; the zone and the moment of return are written out; the preview says how many records
  will not return to somebody any more.
- [ ] T276 [US7] The last day in the form.
- [ ] T277 [US7] Failing `RH/src/admin/components/SubstitutionPanel.test.tsx`: change the last day, end now after one
  confirmation, start a blocked one, a conflict reloads.
- [ ] T278 [US7] `SubstitutionPanel.tsx` on the report, and the list of open substitutions (`substitution=open`) on the
  hand-over screen.
- [ ] T279 [US7] Failing cases first in `HandoverReportPage.test.tsx`: returned, not returned with reasons, arrived
  meanwhile, links both ways between hand-over and return. Then the page.
- [ ] T280 [US7] The wording of the entries written in T239 for A, B and, when blocked, the orderer, reviewed in both
  bundles; a case in `bells.test.ts` holds the English beside each equal to its bundle.
- [ ] T281 [P] Off-state and permission cases for the panel.
- [ ] T282 [P] Keyboard and screen-reader pass over the new parts.
- [ ] T283 Documentation with the steps of a substitution.
- [ ] T284 Close (record_handovers).

**Verification**: UI layer. FR-039, FR-043, FR-044.

**Review**: UI, by the designer as well.

---

## Dependencies and parallel work

The table at the top says what each slice waits for. In short:

```text
1 ── 9, 10 (both also after other branches)
2a ─┬─ 2b ── 5 ─┬─ 7 ─────────────┐
    │           ├─ 8 ─────┐       │
    ├─ 3, 4a ───┴─ 6a ────┴─ 11a ─┴─ 12 ── 13
    └─ 4b (Q-12) ── 6b (also 6a) ── 11b (also 11a)
```

- Side by side from the start: 1 and 2a. After 2a: 2b, 3, 4a, 4b. After 5: 7 and 8. Only `CON/record-handovers.ts` is
  shared, and 2a creates it.
- Q-12 holds up 4b, 6b, 11b and T214, nothing else.
- Useful alone: 1 + 2a + 2b + 9 give US1. Adding 5 + 8 gives the first hand-over.

## Traceability

| Requirement | Tasks |
| --- | --- |
| FR-001 | T001 – T005, T180 – T182, T203, T204, T211 – T214 |
| FR-002 | T013, T031, T045, T061, T071 |
| FR-003 | T044, T060, T070 |
| FR-004 | T046, T047, T200, T201, T210 |
| FR-005 | T012, T046, T060, T070, T110, T210 |
| FR-006 | T012, T030, T044, T060, T070 |
| FR-007 | T015, T108 (the creator is no key of any write) |
| FR-008 | T046, T047, T072, T073, T155 |
| FR-009 | T060, T070, T125, T180 |
| FR-010 | T012, T035, T060 |
| FR-011 | T032, T033, T110 |
| FR-012 | T032, T035, T185, T204 |
| FR-013 | T032, T033 |
| FR-014 | T110 – T113, T119, T120, T227 |
| FR-015 | T108, T110 – T114, T125, T140, T142 – T144, T155, T180 |
| FR-016 | T108, T114, T180 |
| FR-017 | T102, T146, T157, T258 |
| FR-018 | T040 – T045, T140 |
| FR-019 | T012, T019, T114, T116 |
| FR-020 | T115, T235 |
| FR-021 | T114, T117, T118, T185 |
| FR-022 | T011, T185, T190, T200 |
| FR-023 | T123, T124, T146, T184, T185 |
| FR-024 | T015, T032, T046, T062, T074, T202 |
| FR-025 | T011, T074, T190 |
| FR-026 | T123 – T126, T186 |
| FR-027 | T015, T016 |
| FR-028 | T015, T046, T062, T074, T125, T129 |
| FR-029 | T013, T020 – T023, T036, T049, T050, T065, T077, T248, T259 |
| FR-030 | T010, T011, T017, T018, T034, T048, T064, T076, T121, T122, T188 |
| FR-031 | T101 – T103, T165 – T169, T265, T266 |
| FR-032 | T102, T165, T168 |
| FR-033 | T024, T038, T067, T077, T127, T148, T159, T191, T244, T269 |
| FR-034 | T129, T181, T189, T190 |
| FR-035 | T001, T010, T025, T118 |
| FR-036 | T131, T132 |
| FR-037 | T105, T106, T112, T113, T146, T155, T180 |
| FR-038 | T114, T124, T185 |
| FR-039 | T224, T232, T233, T235, T240 – T243, T267, T268, T275 – T278 |
| FR-040 | T220 – T222, T225, T245, T246 |
| FR-041 | T225, T236, T238, T240, T241, T277 |
| FR-042 | T225 – T231, T255 – T257, T265 |
| FR-043 | T234, T238, T239, T279, T280 |
| FR-044 | T230, T231, T247, T257, T275 |
| FR-045 | T236, T238, T239 |
| SC-001 | T158 |
| SC-002 | T119, T120, T123, T237 |
| SC-003 | T010, T121, T239 |
| SC-004 | T225, T230, T255, T257 |

**Tasks on working assumptions**: Q-12: T072, T073, T155, T156, T214, T255, T256 (and slices 4b, 6b and 11b as a whole).
Q-17: T245, T246. Q-18: T225, T227 – T229, T255, T256. Q-19: T224, T232, T233. Q-20: T235.
