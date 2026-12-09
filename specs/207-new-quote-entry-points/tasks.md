---
description: "Tasks for 207 — New Quote Request from a Project and from an Organization"
---

# Tasks: New Quote Request from a Project and from an Organization

**Input**: `specs/207-new-quote-entry-points/` — spec.md (clarified), plan.md, research.md
(R-01 – R-11), data-model.md, contracts/entry-points.md, quickstart.md.

**Tests**: mandatory (Principle III). Every FR has a test written **first** that fails for the
right reason. The test's task comes before its implementation task. **[PG]** marks a test that
needs Postgres, Redis and Meilisearch (`pnpm run dev:infra:test`, `TEST_DATABASE_URL`). A pull
request does not run those (D-198), so the builder runs them locally and names them in the
report.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel with the other [P] tasks of its phase (different files, no
  dependency).
- **[US1] / [US2] / [US3]**: the user story of spec.md.
- One builder, one stream (plan § Streams). If it is split: **PA** = Phases 2–3,
  **PB** = Phases 4–5.

## Commands used below

```bash
pnpm run build:packages                                             # after editing a package
pnpm --filter @endora-commerce/mod-projects exec vitest run <path>  # module unit test (co-located)
pnpm --filter backend exec vitest run <path>                        # [PG] integration, services up
pnpm --filter admin exec vitest run <path>                          # admin tests
```

---

## Phase 1 — Setup and gates

- [x] T001 Confirm the starting point:
  - re-run the drift command of research R-11;
  - check that `specs/207-*` is still free on `origin/master` (`git ls-tree origin/master specs/ | grep 207-`);
  - check whether the concurrent quote-led CRM work has landed a `PROJECTS_EVENTS.RECORD_LINKED`
    subscriber, and if so, read it against FR-009.

  Record the result under R-11. Rebase if the drift command prints anything that touches the
  files of plan § Project Structure.
- [x] T002 Run `pnpm run build:packages`, then run the existing tests this feature leans on, as a
  green baseline:
  - `admin/test/modules/projects/LinkedRecords.test.tsx`
  - `admin/test/modules/quote_requests/RfqCreatePage.origin.test.tsx`
  - `admin/test/modules/tasks/TasksPanel.test.tsx`
  - [PG] `backend/test/integration/projects/links.test.ts`
  - [PG] `backend/test/integration/crm/create-from-opportunity.test.ts`

**Verification**: `build:packages` exit 0; the five files are green; the R-11 note is written.

---

## Phase 2 — Backend: the Project origin link (US1; FR-006, FR-007, FR-009, FR-010)

- [x] T003 [US1] **Failing unit test**
  `packages/modules/projects/src/backend/services/quote-request-origin-link-service.test.ts`.
  Use fakes for:
  - `access.canSeeAs`;
  - `permissions.listPermissions`;
  - `owners.isPresent`;
  - `links.holderOf` / `links.link`;
  - an injected `actingFor(adminUserId, reason, fn)`;
  - a logger.

  One case per row of contracts/entry-points.md §2:
  - `not-ours`, for a null origin and for `crm_opportunity`; no log, nothing asked;
  - `refused` when `adminUserId` is null;
  - `owner-absent`, with no `link` call and nothing caught;
  - `refused` when `canSeeAs` is false;
  - `refused` without `projects:write`, and without `rfqs:handle`. The wildcard `*` passes.
  - `already-linked` when held by the same Project — asked before the rights (fix round) — an `info` line (`PlatformLogger` has no `debug` level), no `link` call;
  - `refused` when held by another Project;
  - `linked`. Assert that `link` was called inside `actingFor` with the creating admin, with
    `{ kind: 'quote_request', recordId }` and `{ source: 'quote_request_origin' }`;
  - `refused` when `link` throws an `HttpError`. The `warn` line carries `code`, `statusCode` and
    `details` in full;
  - a non-`HttpError` throw: logged at `error`, not rethrown;
  - `ModuleDisabledError` thrown by `link`: **rethrown**, never swallowed. It extends
    `HttpError`, so this case proves the catch tests it first (research R-02 step 7).

  Every refusal writes exactly one `warn`, with `projectId`, `quoteRequestId`, `organizationId`,
  `adminUserId` and `reason`.
- [x] T004 [US1] Add `holderOf(kind, recordId): Promise<string | null>` to
  `packages/modules/projects/src/backend/services/link-service.ts`. It is a public wrapper of the
  existing `#holder`, with no other change (research R-05).
- [x] T005 [US1] Implement
  `packages/modules/projects/src/backend/services/quote-request-origin-link-service.ts`:
  - export `PROJECT_ORIGIN_TYPE = 'projects_project'` and
    `QUOTE_REQUEST_ORIGIN_SOURCE = 'quote_request_origin'`;
  - the class `QuoteRequestOriginLinkService`, with `onCreated(payload)` following research R-02
    steps 1–7;
  - read the payload defensively: `rfqId`, `organizationId` and `adminUserId` as strings, and
    `origin` through `OriginReferenceSchema.safeParse`, as crm's `readEventOrigin` does.

  Make T003 green.
- [x] T006 [US1] **Failing [PG] integration test**
  `backend/test/integration/projects/quote-request-origin.test.ts`. Every create goes through
  the real `POST /api/v1/admin/quote-requests` with `origin: { type: 'projects_project', id }`,
  and every assertion reads back through the Projects API and `AuditLogEntry`.
  - **Single Organization**:
    - the create replies 201;
    - `GET /projects/:id/links` lists the Quote Request, with `linkedBy` = the creating admin;
    - exactly one `projects.project.link_add` audit entry, with
      `actorAdminUserId` = the admin and `stateAfter.source = 'quote_request_origin'`;
    - exactly one `PROJECTS_EVENTS.RECORD_LINKED`;
    - one history entry (FR-006, FR-009, SC-005).
  - **Two Organizations**, created for the second: linked.
  - **The create reply is the same as without an origin** (FR-007, SC-003). Compare the parsed
    bodies of a create with and without origin, ignoring ids, numbers and timestamps. Cover:
    - Organization not on the Project;
    - nonexistent Project id;
    - id of another kind (an Order's id);
    - internal Project;
    - merged-away Project;
    - Project not visible to a sales representative under *members only*, created by that
      representative;
    - Project whose Organization is outside that representative's reach;
    - an admin without `projects:write`.

    For each: no link and no `link_add` entry. The log lines are asserted in T003, not here.
  - **Redelivery** (FR-010): emit `rfq.created_by_admin.v1` again by hand, with the same payload,
    **inside** `eventBus.run(async () => { eventBus.emit(…) })` on the container's `eventBus`.
    A bare `emit` outside a scope is dispatched with `void` and is not awaited. Still one link
    and one audit entry.
  - **Origin of another type** (`crm_opportunity`): `projects` does nothing.
  - **No administrator**: `quoteRequestCommandPort.create` under `withSystemScope`, carrying a
    Project origin. No link.
  - **Create and share, share refused**: the link is still made (spec edge case).

  Use the seeding helpers of `backend/test/integration/projects/helpers.ts`. Release the server
  in `afterAll` (`check:harness-teardown`).
- [x] T007 [US1] Wire the subscriber in `packages/modules/projects/src/backend/index.ts`:
  - register `projectsQuoteRequestOriginLinkService` as a singleton with these deps:
    - `access: projectsAccess`;
    - `permissions: lazyPort<PermissionReadPort>(ctx, 'permissionService')`;
    - `owners: projectsLinkedRecordOwners`;
    - `links: projectsLinkService`;
    - `actingFor: withSystemScopeActingFor`, imported from `@endora-commerce/platform/tenancy`;
    - a logger over `ctx.log`;
  - add `ctx.subscribe(RFQ_CREATED_BY_ADMIN_EVENT, (payload) => …)`. The handler:
    1. parses `origin` (`OriginReferenceSchema.safeParse`);
    2. returns at once unless `type === PROJECT_ORIGIN_TYPE`;
    3. only then calls `enterSystemScope('projects: a quote request named a project as its origin', () => …onCreated(payload))`.

    Add a section comment in the style of crm's *Created from an Opportunity* block.

  Make T006 green.
- [x] T008 [P] [US1] **[PG] off and other modules** (FR-016, FR-017, FR-019 backend half):
  - In `backend/test/integration/projects/off-state.test.ts`, add: with `projects` off
    (`withModuleOff('projects', …)`, both axes the file already covers), a create with a Project
    origin replies 201. No link exists, during the off period or after `projects` is back on.
  - In `quote-request-origin.test.ts`, add: with `crm` off, the link is made as with crm on.

  These are guards, not red-first tests. The `projects`-off case is already green before T007,
  because nothing subscribes yet. The `crm`-off case is red until T007. Confirm both are green
  after T007.

**Verification**:
- `pnpm --filter @endora-commerce/mod-projects exec vitest run src/backend/services/quote-request-origin-link-service.test.ts`
- [PG] `pnpm --filter backend exec vitest run test/integration/projects/quote-request-origin.test.ts test/integration/projects/off-state.test.ts test/integration/projects/links.test.ts test/integration/crm/create-from-opportunity.test.ts`

---

## Phase 3 — Backend gates

- [x] T009 Run the backend check estate for what Phase 2 touched:
  - `pnpm --filter backend run check:port-catches`
  - `check:subscribe-seam`, `check:module-boundary`, `check:platform-surface`
  - `check:command-coverage`, `check:entry-scope`, `check:entry-presence`
  - `check:test-ownership`, `check:harness-teardown`, `check:fixture-substitution`
  - `check:transaction-context`
  - `pnpm --filter @endora-commerce/mod-projects run typecheck` and `lint`
  - `pnpm --filter backend run typecheck`
  - `pnpm --filter backend run test:unit:fast`

  If a read size moves inside its band, leave it (AGENTS.md trap 4).
- [x] T010 **Review checkpoint A — backend.** Hand the Phase 2 diff to `code-reviewer` and
  `security-engineer` in parallel, on a model other than the author's. Security's brief:
  - the claim check of R-02 against XI;
  - the `withSystemScopeActingFor` widening and its two restoring checks;
  - no existence oracle in the reply or in the timing class of the reply;
  - the log fields.

  Fix the findings before Phase 4.

  *Done 2026-12-09:* code, security and QA reviews ran in parallel on a model other than the
  author's; no blocker; every must and should item closed in the review fix round (`030a713d5f`).

**Verification**: every check above exits 0; both reviews are recorded with no open blocker.

---

## Phase 4 — Admin: the Project action and notice (US1; FR-001 – FR-005, FR-008, FR-015, FR-021)

- [x] T011 [P] [US1] **Failing admin test**
  `admin/test/modules/projects/LinkedRecords.new-quote-request.test.tsx`, with the fixtures of
  `admin/test/modules/projects/projects-fixtures.tsx`.
  - **Href** (FR-001):
    - `originType=projects_project` and `originId`;
    - `organizationId` present for one Organization and absent for two;
    - `returnTo` = `/projects/<id>?tab=links&created=quote_request`.
  - **Shown only when the picker is** (FR-003, FR-004). Absent for:
    - `canWrite: false`;
    - no `rfqs:handle`;
    - `quote_requests` absent (FR-015);
    - an internal Project.
  - **Placement** (FR-005): inside the Quote Requests group, not in the Orders or Opportunities
    group.
  - **Notice** (FR-008): with `?created=quote_request` and `state.createdDocument.id`:
    - the link present on the first read → "Linked as Q-…";
    - absent and then present after a fake-timer pause → "Linking…" then "Linked as …";
    - never present → "Created, but not linked to this project." with *Open* pointing to
      `/quote-requests/<id>?returnTo=…`;
    - no marker, or a marker without state → silent.
  - `onLinksChanged` is called once when the link is found.
  - axe clean (`expectNoAxeViolations`).
  - Both languages render the five keys, and the Polish ones differ from the English.
  - **FR-020 / FR-022**: `projects`' manifest `permissions` codes and `actions` ids equal the
    lists at `origin/master`, written literally in the test.
- [x] T012 [US1] Create `packages/modules/projects/src/admin/lib/quote-request-origin.ts`:
  - `PROJECT_ORIGIN_TYPE`, the marker `CREATED_QUOTE_REQUEST`;
  - `newQuoteRequestHref(project)`.

  Pure TS, no React. Add an equality assertion to
  `quote-request-origin-link-service.test.ts` that imports this file and checks the backend's
  `PROJECT_ORIGIN_TYPE` equals the admin's (research R-03). A backend test that imports an admin
  file has a precedent: `packages/modules/custom_fields/src/backend/services/definition-reserved-key.test.ts`.

  If `check:module-boundary` or `check:test-ownership` refuses the import anyway, drop the
  assertion. The literal `projects_project` in T006 and in T011 already pins both sides.
- [x] T013 [US1] Create `packages/modules/projects/src/admin/components/NewQuoteRequestFromProject.tsx`
  with `NewQuoteRequestButton` and `CreatedQuoteRequestNotice`. Copy the pattern of crm's
  `CreateFromOpportunity.tsx` (copy, do not import):
  - `InlineStatus` mounted empty;
  - pauses `[300, 700, 1500, 3000]`;
  - `withReturnTo` from `@endora-commerce/admin-kit/lib`;
  - every key written out in full.
- [x] T014 [US1] Edit `packages/modules/projects/src/admin/components/LinkedRecords.tsx`:
  - in the `quote_request` group, when `canLink`, render the button beside the picker and the
    notice;
  - pass the notice the group's links, `load`, and `onLinksChanged`.

  Do not change the other groups.
- [x] T015 [P] [US1] Add `links.quote.{create,linking,linked,notLinked,open}` to
  `packages/modules/projects/i18n/en.json` and `pl.json` (contracts §5).

  Make T011 green.

**Verification**:
- `pnpm --filter admin exec vitest run test/modules/projects/LinkedRecords.new-quote-request.test.tsx test/modules/projects/LinkedRecords.test.tsx test/modules/projects/off-state.test.tsx`
- `pnpm --filter @endora-commerce/mod-projects exec vitest run src/backend/services/quote-request-origin-link-service.test.ts`

---

## Phase 5 — Admin: the Organization action (US2; FR-011 – FR-013, FR-015, FR-016, FR-019, FR-021)

- [x] T016 [P] [US2] **Failing admin test**
  `admin/test/modules/quote_requests/organization-new-quote-request.test.tsx`. Render the real
  `OrganizationDetail` with `quote_requests`' contributions registered, modelled on
  `negotiation-zones.test.tsx`.
  - The contribution is declared on `organization.detail.sales` at weight 500, with
    `rfqs:handle`, behind a dynamic import.
  - **Href** (FR-011): `organizationId` and
    `returnTo=/organizations/<id>?tab=sales&quoteRequestCreated=1`; no `originType`.
  - **Shown** to a holder of `rfqs:handle`; **absent** without it (FR-012).
  - **The Sales tab is offered when this is its only contribution** (FR-012, US2 sc.4): `crm` and
    `projects` absent, and a reader without `organizations:assign-sales-rep`.
  - **Notice** (FR-013), with the marker and `createdDocument`:
    - the number read via `quote_requests`' API → "Quote request Q-… created." plus *Open*;
    - the read fails → "Quote request created." plus *Open*;
    - no marker → silent.
  - **Off** (FR-015, FR-019): `quote_requests` absent → no panel and nothing fetched, and with no
    other contribution, no Sales tab. **Restored** when it is back.
  - axe clean; both languages, with Polish translated.
  - **FR-018**: `organizations`' manifest declares `activation.nonDeactivatable: true`, so the
    host cannot be absent while the platform runs. Use the `manifest.activation` assertion style
    of `negotiation-zones.test.tsx:403`.
  - **FR-020**: `quote_requests`' manifest `permissions` codes equal `['rfqs:handle']`, written
    literally as at `origin/master`.
  - **FR-022**: its manifest `actions` (palette) ids equal the list at `origin/master`, written
    literally. The contribution's `requiredPermission` is a declared code.
- [x] T017 [US2] Create
  `packages/modules/quote_requests/src/admin/zones/OrganizationNewQuoteRequest.tsx`:
  - an `EditorSection` with the action link and an `InlineStatus` notice (research R-07);
  - read the number through the module's existing admin API client for one Quote Request;
  - the type is `AdminZoneProps<'organization.detail.sales'>`.
- [x] T018 [US2] Register it in `packages/modules/quote_requests/src/admin/index.ts`:
  `zoneComponent('organization.detail.sales', () => import('./zones/OrganizationNewQuoteRequest.js'), { weight: 500, requiredPermission: <the module's rfqs:handle constant> })`,
  with a comment naming the weights of crm (600) and projects (650).
- [x] T019 [P] [US2] Add `organizationSales.{title,description,create,created,createdNoNumber,open}`
  to `packages/modules/quote_requests/i18n/en.json` and `pl.json`.

  Make T016 green.
- [x] T020 Run the UI gates:
  - `pnpm --filter backend run check:admin-zones`
  - `check:admin-surface`, `check:off-state-coverage`, `check:default-language-prose`
  - `pnpm --filter backend run i18n:hardcoded`
  - `pnpm --filter admin run typecheck` and `lint`
  - `pnpm --filter @endora-commerce/mod-quote-requests run typecheck` and `lint`
- [x] T021 **Review checkpoint B — UI.** Hand the Phase 4–5 diff to `designer` (UX laws,
  placement, the weight-500 choice of R-07, the copy) and `code-reviewer`, in parallel, on a
  model other than the author's. `qa-engineer` runs quickstart.md §§ 1–2 against a dev stack.

  *Done 2026-12-09:* design and code reviews ran on another model; no blocker; the fix round
  (`030a713d5f`) moved the notice outside the link gate, tightened the copy and the Sales panel,
  and hardened the return address in the shared kit helper.

**Verification**:
- `pnpm --filter admin exec vitest run test/modules/quote_requests/organization-new-quote-request.test.tsx test/modules/quote_requests/negotiation-zones.test.tsx test/modules/quote_requests/RfqCreatePage.origin.test.tsx`
- every gate of T020 exits 0;
- the reviews are recorded with no open blocker.

---

## Phase 6 — US3 hold, docs, release (FR-014, FR-018, FR-020, FR-022)

- [x] T022 [US3] Run the tests that hold FR-014 (research R-09), and name them in the report:
  - `admin/test/modules/tasks/TasksPanel.test.tsx`
  - `admin/test/modules/tasks/off-state.test.tsx`
  - `admin/test/modules/quote_requests/RfqDetail.sidebar-zone.test.tsx`
  - `packages/modules/tasks/src/admin/index.test.ts`

  No code.
- [x] T023 [P] Docs for `projects`. In `packages/modules/projects/docs/projects.md`, § linked
  records, add:
  - *New quote request*, and who sees it;
  - the origin type `projects_project`;
  - the link rule of FR-006;
  - the operator log line on refusal;
  - the audit `source`.

  Update the Polish artefacts:
  - `docs/translation-cache/pl/packages--modules--projects--docs--projects.md.json`;
  - `docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/projects.md`.
- [x] T024 [P] Docs for `quote_requests`. In `packages/modules/quote_requests/docs/quote_requests.md`,
  § create request (around `:1775`), add:
  - the openers from a Project and from an Organization's Sales tab;
  - the Sales-tab panel and its notice.

  Do not describe the Project link rule here; link to the projects page instead. Update the
  Polish artefacts the same way as T023.
- [x] T025 Changesets, one per meaning, written for the package consumer, with no tracker id and
  no client name (commercial-data C2):
  - `.changeset/207-project-quote-origin.md` — `@endora-commerce/mod-projects`: minor;
  - `.changeset/207-organization-new-quote-request.md` — `@endora-commerce/mod-quote-requests`:
    minor.
- [x] T026 Final gates:
  - `pnpm --filter backend run check:docs-translations`, `check:doc-snippets`, `check:module-docs`;
  - `check:release-intent -- --since origin/master`;
  - `pnpm run check:naming && pnpm run check:language`;
  - `pnpm --filter backend run composer:check`;
  - `pnpm run build:packages`;
  - `pnpm -r run typecheck`;
  - `pnpm -r run lint`;
  - the targeted tests of every phase once more.

  Confirm, with no diff, that:
  - no permission code was added (FR-020);
  - no palette action was added (FR-022);
  - no file under `packages/modules/{crm,organizations,tasks}` or `packages/contracts` changed.
- [x] T027 **Product-owner acceptance.** The product-owner walks `quickstart.md` §§ 1–3 and accepts
  FR-001 – FR-022 against the FR table below.

  *Accepted 2026-12-09* against `030a713d5f` on the diff and the tests: FR-001 – FR-022, US1 – US3,
  SC-001 – SC-005 and the owner's three acceptance criteria. Re-run by the product-owner (non-PG):
  the origin-link unit test (20) and eight admin files (112). The [PG] files are the builder's
  run. The manual walk of quickstart.md §§ 1–3 on a dev stack is left to the owner.

**Verification**: every gate exits 0; the FR table's tests are all green and named in the
report; the acceptance is recorded.

---

## FR → task → test

| FR | Task(s) | Test(s) |
| --- | --- | --- |
| FR-001 | T012–T014 | `LinkedRecords.new-quote-request.test.tsx` (href) |
| FR-002 | — (no change) | `RfqCreatePage.origin.test.tsx` (existing, T002/T020), T026 "no diff" |
| FR-003 | T014 | `LinkedRecords.new-quote-request.test.tsx` (visibility matrix) |
| FR-004 | T014 | same (internal Project) |
| FR-005 | T014 | same (placement) |
| FR-006 | T003–T007 | `quote-request-origin-link-service.test.ts`; [PG] `quote-request-origin.test.ts` |
| FR-007 | T005, T007 | same, reply-equality and log cases |
| FR-008 | T013–T014 | `LinkedRecords.new-quote-request.test.tsx` (notice phases) |
| FR-009 | T005, T007 | [PG] `quote-request-origin.test.ts` (audit actor, `source`, one `RECORD_LINKED`, history) |
| FR-010 | T004, T005 | unit (`already-linked`); [PG] redelivery case |
| FR-011 | T017–T018 | `organization-new-quote-request.test.tsx` (href, no origin) |
| FR-012 | T018 | same (permission; Sales tab offered alone) |
| FR-013 | T017 | same (notice, with and without number) |
| FR-014 | T022 | `TasksPanel.test.tsx`, `tasks/off-state.test.tsx`, `RfqDetail.sidebar-zone.test.tsx`, `tasks/src/admin/index.test.ts` |
| FR-015 | T014, T018 | both admin tests (`quote_requests` absent) |
| FR-016 | T008 | [PG] `projects/off-state.test.ts` (new case); `organization-new-quote-request.test.tsx` (panel with projects absent) |
| FR-017 | T008 | [PG] `quote-request-origin.test.ts` (crm off) |
| FR-018 | T016 | `organization-new-quote-request.test.tsx` (`organizations` manifest `nonDeactivatable`); the `tasks` half = FR-014 |
| FR-019 | T008, T011, T016 | the off cases above; `check:off-state-coverage` (T020) |
| FR-020 | T011, T016, T026 | both admin tests (manifest permission codes unchanged); T026 diff check |
| FR-021 | T015, T019 | both admin tests (pl ≠ en); `i18n:hardcoded`, `check:default-language-prose` |
| FR-022 | T011, T016, T026 | both admin tests (manifest palette `actions` unchanged); T026 diff check |

## Dependencies

- T001 → T002 → Phase 2.
- In Phase 2: T003 → T004 → T005; T006 → T007; T008's tests are written alongside T006.
- Phase 3 needs Phase 2.
- Phase 4 can start after T005, since T012's equality test needs the backend constant.
  Phase 5 depends on nothing in Phases 2–4.
- Phase 6 needs every earlier phase.

**Parallel**:
- T008 ∥ T006 (both test files);
- T011 ∥ T016 (different packages and test folders);
- T015 ∥ T019 (different bundles);
- T023 ∥ T024.

## Task count per phase

| Phase | Tasks |
| --- | --- |
| 1 Setup | 2 |
| 2 Backend link (US1) | 6 |
| 3 Backend gates + checkpoint A | 2 |
| 4 Project UI (US1) | 5 |
| 5 Organization UI (US2) + checkpoint B | 6 |
| 6 US3 hold, docs, release | 6 |
| **Total** | **27** |

## Commits

- One commit per green phase, signed off.
- No AI trailer, no tracker id in the subject or body (commercial-data C2).
- Subjects in the repository's style, e.g. `feat(projects): link a quote request to the project
  it was created from`.
