# Tasks: Quote-led CRM — one opportunity per quote

**Input**: `specs/209-quote-led-crm/` — `spec.md`, `plan.md`, `research.md` (R-n),
`data-model.md`, `contracts/events-and-ports.md`, `contracts/admin-api.md`,
`contracts/admin-surfaces.md`.

**Measured against**: `origin/master` `6b6ca49826`.

**Tests are required** (Constitution III, NN). Each task writes its failing tests first; each phase
ends with a **Verification** line naming them.

**Test budget** (`specs/conventions/backend-test-suite.md`): run only the files named;
`pnpm run build:packages` once after a package edit; contract and integration files locally
against `pnpm run dev:infra:test`, one path at a time (D-198: PRs do not run them); the builder
reports which ran.

**Gate**: none left. Analyze is done (A-1 … A-12, `636863edbb`) and the owner answered AQ-1 = A,
AQ-2 = A, SEC-1 = A (2026-12-08); both recorded in research R-14.

## Format: `[ID] [P?] [Stream] Description`

- **[P]**: can run in parallel (different files, no dependency on an unfinished task).
- **Stream**: `A` backend, `B` platform/kit surfaces, `C` CRM admin UI.

## Path conventions

| Shorthand | Path |
|---|---|
| `CRM/` | `packages/modules/crm/src/` |
| `CRMI` | `packages/modules/crm/i18n/{en,pl}.json` |
| `QR/` | `packages/modules/quote_requests/src/` |
| `PRJ/` | `packages/modules/projects/src/` |
| `SET/` | `packages/modules/settings/src/` |
| `CT/` | `packages/contracts/src/` |
| `KIT/` | `packages/admin-kit/src/` |
| `SHELL/` | `packages/admin-shell/src/` |
| `BT/` | `backend/test/` |

## Streams and file ownership

| Stream | Owns | Starts |
|---|---|---|
| **A** backend | `CT/{crm,quote-requests,projects,errors}.ts` (+ tests), `CRM/manifest.ts`, `CRM/backend/**`, `CRM/migrations/**`, `QR/backend/**`, `PRJ/backend/**`, `BT/**`, CRMI error/history/seed keys, `backend/src/db/migrations-registry.generated.ts`, `.changeset/**` (A's packages) | now |
| **B** surfaces | `CT/{settings,admin-contributions,admin-actions}.ts` (+ tests), `SET/**`, `KIT/**`, `SHELL/**`, `admin/test/kit/**`, `admin/test/components/AppShell.*`, the effective-state payload's server file (T052 locates it), `specs/197-universal-record-tabs/contracts/record-tab-hosts.md` (one dated line), `.changeset/**` (B's packages) | when Phase 2 is committed |
| **C** CRM admin UI | `CRM/admin/**`, `admin/test/modules/crm/**`, CRMI UI keys | when checkpoint A and Phase 9 are both done |

**Shared files**: `CRMI` — A adds `errors.*`, `history.*`, `seed.*`, `quoteLed.trigger.*`; C adds
UI keys only, in its own commits, rebased onto A before checkpoint B. `CRM/manifest.ts` — A writes
the setting, codes, edges and merge entries; C writes only the `actions` `whenSetting` fields and
the new palette action (T066), after checkpoint A. `CT/crm.ts` is A's; B never edits it.

---

## Phase 1 — Setup and gates (A)

- [x] T001 [A] Worktree is `~/dev/endora/wt-209-quote-led-crm` on `feat/209-quote-led-crm`. Run
  `bash scripts/setup-worktree.sh` if `node_modules` is absent, then `pnpm run build:packages`.
  Re-run research R-16's drift command; record the result in R-16; rebase if it prints anything
  in the listed paths. Confirm `specs/203*` is still free on `origin/master`.
- [x] T002a [A] Analyze rulings A-1 … A-12 recorded in research R-14 (done 2026-12-08, this
  revision): resubmit → T024a; one-minute follow → T039a; stage delete refused (T033); delete of
  a quote's opportunity refused for everyone (T037, T038); origin claim ignored and logged (T037);
  plain-text quote number (T069a).
- [x] T002 [A] Owner answers recorded in research R-14 (2026-12-08): **AQ-1 = A** (`.v2` beside v1,
  v1 keeps three kinds, `closed` reads as `lost` on v1); **AQ-2 = A** (operator cancels an
  unanswered customer request → `canceled` → lost); **SEC-1 = A** (v1 and v2 `reason: null`, v2 +
  `reasonKind` for customer-caused moves).
- [x] T003 [A] Confirm no spike file is left (research R-01 spike, reverted 2026-12-08):
  `git status --short` is clean.

**Verification**: `pnpm run build:packages` exit 0; research R-14/R-16 updated; `git status` clean.

---

## Phase 2 — Contracts (A): Zod first

- [x] T004 [A] Tests first in `CT/crm.test.ts`: `opportunityStageKindSchema`,
  `opportunityStageTransitionCauseSchema`, `legacyStatusKind` (`closed`→`lost`),
  `legacyTransitionCause` (`quote_trigger`→`system`), the `@extensible` markers parse, v1 schemas
  unchanged (old fixtures still parse). Then implement per contracts/events-and-ports.md §3, with
  the `@deprecated since <next>` markers on the three legacy sets.
- [x] T005 [A] `CT/crm.ts`: `OpportunityStatusChangedEventV2Schema`, `OpportunityClosedEventV2Schema`,
  `CRM_EVENTS.*_V2`, both added to `CRM_WEBHOOK_EVENT_TYPES`/`_SCHEMAS` (§5); guard event fields
  (§4). Tests in `CT/crm.test.ts` (v2 accepts `closed`/`quote_trigger`, rejects unknown keys).
  v1 schemas unchanged (AQ-1 = A). v2 status_changed gains optional `reasonKind`
  (`customer_rejection | operator_cancellation | trigger`) and carries `reason: null` for
  customer-caused trigger moves (SEC-1 = A); tests for both.
- [x] T006 [A] `CT/crm.ts`: `OpportunityRecord.stageKind?`, `.quoteRequestId?`,
  `.payerOrganizationId?` (§6); `OpportunityCommandPort.applyQuoteTrigger` + `QuoteTriggerOutcome`
  (§7); `QuoteTriggerRegistryPort`, `BUILT_IN_QUOTE_TRIGGERS`, trigger-code schema (§8). Admin
  schemas: pairing response, trigger-mapping GET/PUT, additive `payerOrganization?`,
  `quoteRequest?`, `quoteLed?` on detail/summary/board card (admin-api.md §2–3). Strict schemas;
  old replies still parse.
- [x] T007 [P] [A] `CT/quote-requests.ts`: `RFQ_SHARED_EVENT`, `RfqSharedEventV1Schema` (§1);
  `RfqPartiesChangedEventV1Schema`, `RfqAssignedEventV1Schema`, `RfqResubmittedEventV1Schema` and
  their constants (§1a), none in `QUOTE_REQUEST_WEBHOOK_EVENT_TYPES`;
  `QuoteRequestRecord.sharedAt?`, `.canceledBy?` (§2). Tests in `CT/quote-requests.test.ts`.
- [x] T008 [P] [A] `CT/projects.ts`: `ProjectReadPort.findLinkByRecord` (§9); test of the type in
  `CT/projects.test.ts` (if the file holds port type tests; else a `.test-d.ts` beside it per
  house practice).
- [x] T009 [A] `CT/errors.ts`: `CRM_QUOTE_LED_MANAGED`, `CRM_QUOTE_LED_OFF`,
  `CRM_STATUS_IN_TRIGGER_MAPPING`; declare them with tokens in `CRM/manifest.ts` `errorCodes`, the
  four new `CRM_WORKFLOW_INVALID` tokens; sentences in CRMI (en, pl).
  *Built (2026-12-08):* the four `CRM_WORKFLOW_INVALID` tokens with sentences; `closed_kind_not_offered`
  is raised now, unconditionally (the mode has no setting yet; T045 makes it mode-aware).
  **Deferred:** the three new codes — `check:error-translations` P7 refuses a declared code nothing
  raises and forbids ledgering it, so each joins `CT/errors.ts`, the manifest and CRMI (sentences of
  admin-api.md §4) in the task that adds its first raise site: `CRM_QUOTE_LED_OFF` (T033 routes),
  `CRM_QUOTE_LED_MANAGED` (refusals, T037, R-10), `CRM_STATUS_IN_TRIGGER_MAPPING` (T033).
- [x] T010 [A] Changesets for `@endora-commerce/contracts` naming each new type, the deprecations
  and the v2 events (`specs/conventions/release-intent.md`).

**Verification**: `pnpm --filter @endora-commerce/contracts exec vitest run src/crm.test.ts src/quote-requests.test.ts`;
`pnpm --filter backend exec vitest run --config vitest.unit.config.ts test/unit/_i18n` (error-code sentences);
`pnpm -r run typecheck`.

---

## Phase 3 — Schema (A)

- [x] T011 [A] Scaffold one migration (`--name quote_led_mode`) with
  `pnpm --filter backend run migration:new -- --module crm --name <slug>`, per data-model.md §4:
  `set local lock_timeout = '3s'`; each widened check dropped and re-added validated; the trigger
  check validated; new tables valid; `down()` counts rows using a new value through
  `await this.execute(...)` and throws **before** any `addSql`. Single migration (ruling of
  2026-12-08): the migrator runs all pending migrations in one `allOrNothing` transaction, so a
  separate `VALIDATE` step gains nothing. `composer:generate`; commit the registry.
- [x] T012 [A] Entities: `CrmOpportunity.payerOrganizationId`, widened `closedKind`;
  `CrmOpportunityStatus.kind: OpportunityStageKind`; status history `causeQuoteRequestId`,
  `causeTrigger`, widened `cause`.
- [x] T013 [P] [A] New entities `CRM/backend/entities/{crm-quote-opportunity,crm-quote-trigger-mapping,crm-quote-trigger-outcome,crm-seed-mark}.entity.ts`
  with their scope decorators, checks, plain `unique(opportunity_id)`, the partial indexes
  (`next_attempt_at`, `reconciled_at nulls first`), `(organization_id)`, and the trigger mapping's
  FK to `crm_opportunity_statuses(code) on delete restrict` (data-model.md §2); add to the `entities` array of `CRM/backend/index.ts`
  and its doc comment's count.
- [x] T014 [A] Merge: `CRM/manifest.ts` `merge.participates` gains `CrmOpportunity.payerOrganizationId`
  and `CrmQuoteOpportunity.organizationId` (`re_point`); extend
  `CRM/backend/merge/organization-merge-participant.ts` and `crm-opportunity-merge-reassign.command.ts`.
- [x] T015 [A] Migration test: extend `BT/integration/crm/migration.test.ts` — up on a populated
  schema keeps rows, the checks accept the new values and are validated after the one migration
  (none `not valid`, added under the 3 s `lock_timeout`), and a violating row is refused; `down()` refuses (with counts,
  nothing changed) while a `closed` row or a pairing row exists; every new check refuses a bad row
  (state/next_attempt_at, state/skip_reason, outcome/detail).
  *Ruling (T011/T015, 2026-12-08):* collapsed to one migration — the separate `_validate`
  migration is removed. T014 also seeds the payer and a pairing in `organization-merge.e2e.test.ts`
  (it refuses a declared reference with no seeded row).

**Verification**: `pnpm --filter backend exec vitest run test/integration/crm/migration.test.ts test/integration/crm/organization-merge-participant.test.ts test/unit/db/migrations-registry.test.ts test/unit/db/fk-dependency-drift.test.ts test/unit/db/module-graph.test.ts`;
`pnpm --filter backend run check:merge-participation`.

---

## Phase 4 — Owner-module changes: quote requests and projects (A)

- [x] T016 [A] `QR/backend/commands/share-command.ts`: `event:` emitting `rfq.shared.v1` (§1).
  Tests first in `BT/integration/quote_requests/share-event.test.ts`: share and *create then share*
  emit once after commit with the schema; a built-in refusal and a `beforeCommit` veto emit nothing;
  emitted with CRM switched off.
- [x] T017 [A] `QR/backend/services/quote-request-read-port.ts`: `sharedAt`, `canceledBy` (from the
  `canceled` history row). Tests in `BT/integration/quote_requests/read-port-share-cancel.test.ts`
  (customer reject → `customer`; operator cancel of shared and of unshared → `admin`; not cancelled
  → `null`).
- [x] T018 [P] [A] `PRJ/backend/…read-port`: `findLinkByRecord`. Test in
  `BT/contract/projects/project-read-port.contract.test.ts` (visible, hidden, none).
  *Built with Phase 2* (T008 makes the method required, so `projects` would not compile without it).
- [x] T019 [P] [A] `PRJ/backend/services/link-service.ts` + `linked-records.ts`: drop an
  `opportunity` row whose `OpportunityRecord.quoteRequestId` is non-null (FR-032a). Test in
  `BT/integration/projects/linked-records-quote-led.test.ts` with a stubbed read port: mode-on pair
  hidden, classic shown, CRM absent shown nothing new.
- [x] T020 [A] Changesets for `quote_requests` and `projects`.
  *Notes:* T019 drops the row in the list only; the answer to `POST /projects/:id/links` still
  renders the row it wrote. T017's `toQuoteRequestRecord` leaves `canceledBy` out when a caller
  did not resolve it (the command port's records), rather than answering a wrong `null`.

**Verification**: `pnpm --filter backend exec vitest run test/integration/quote_requests/share-event.test.ts test/integration/quote_requests/read-port-share-cancel.test.ts test/contract/projects/project-read-port.contract.test.ts test/integration/projects/linked-records-quote-led.test.ts`.

---

## Phase 5 — Setting, pairing, creation, retry (A) — US1, FR-001 – FR-018

- [x] T021 [A] `CRM/manifest.ts` setting `crm.quote_led_mode` (admin-api.md §1); `CRM/backend/domain/quote-led-mode.ts`
  reader; the settings notice on `crm.auto_create_from_quote_requests` registered in
  `CRM/backend/index.ts`. Tests: `CRM/backend/domain/quote-led-mode.test.ts`,
  `CRM/manifest.test.ts` (setting declared, `surfaceFlag: true` once Phase 9 lands — until then
  the field is added by B and asserted here after rebase).
  *Done; `surfaceFlag` still to add with Phase 9.*
- [x] T022 [A] `CRM/backend/services/quote-led-pairing-service.ts`: claim, create, record failure,
  skip (research R-03). Unit tests beside it with a fake Command bus: idempotent claim, failure
  recorded with full error, backoff schedule, 10 attempts / 24 h → abandoned, mode off → abandoned.
- [x] T023 [A] Extend `AutomaticOpportunityInput` and `createForDocument`
  (`CRM/backend/services/opportunity-service.ts`) with contact, payer, explicit owner and pairing,
  written in the create Command (research R-04). Unit test of owner resolution in
  `CRM/backend/domain/quote-led-owner.test.ts` (assigned → creator → default rule; unreachable
  assignee → default rule, logged).
- [x] T024 [A] `opportunity-auto-create-service.ts`: mode branch first; origin not taken in the
  mode; already linked → `skipped: already_linked`; mode off unchanged. Tests in
  `BT/integration/crm/quote-led-create.test.ts`: every creation path (customer submit, admin save,
  admin create and share, command port, clone-to-quote from an order already in another
  opportunity) → exactly one pair with inherited organization, contact, payer (incl. empty),
  currency, channel, owner, custom fields (US1 1–4, 6, 7, 10); no currency → skipped; pre-mode
  quotes never paired (US1 9).
  *Built: every path integration-tested. No route makes a line-less quote, so the no-currency case
  deletes a fresh quote's lines and redelivers its creation to the service.*
- [x] T024a [A] Resubmit (A-1, FR-010): `QR/backend/commands/quote-request-buyer-commands.ts` emits
  `rfq.resubmitted.v1` from the resubmit Command (`rfq.created.v1` still not emitted for it); CRM
  subscribes and, mode on only, runs the creation path of T024 for the new quote. Tests:
  `BT/integration/quote_requests/resubmit-event.test.ts` (emitted once after commit, not on a
  refused resubmit, not a webhook event) and a *Submit again* case in
  `BT/integration/crm/quote-led-create.test.ts` (paired, inheritance as US1 2; mode off → nothing,
  and the classic `auto_create_from_quote_requests` still ignores resubmits, as today).
- [x] T025 [A] Project at creation: `projectReadPort.findByRecord` → `projectCommandPort.link`
  after commit; new `degrades-without` edge on `projectCommandPort` in `CRM/manifest.ts`. Tests in
  `BT/integration/crm/quote-led-create.test.ts` (US1 5 first half; projects off → no link).
- [x] T026 [A] Worker `CRM/backend/workers/quote-led-sweep-worker.ts` (job scheduler
  `crm.quote_led.sweep`, 60 s) wired through `ctx.worker` in `CRM/backend/index.ts`; retry branch
  only here (reconcile and catch-up branches in T040). Tests in `CRM/backend/workers/quote-led-sweep-worker.test.ts`
  and `BT/integration/crm/quote-led-retry.test.ts`: one row per claim with
  `for update skip locked limit 1`, ≤ 50 rows per tick, 30 s timeout per row, each in a system
  scope pinned to the row's Organization; a create that throws once is created by the next tick;
  stale `pending` picked up and counted as an attempt; mode switched off between the failure and
  the next tick → `abandoned` (`mode_off`); 10 attempts / 24 h → `abandoned`; `last_error` capped
  at 4 000 and nulled on success; CRM off → no tick (FR-004).
  *Done. Deviation (open, needs an owner ruling): each row runs in the tick's system scope, not
  in a tenant context pinned to its Organization — ruling D-285 keeps `withOrgScope` host-only
  (`specs/conventions/module-composition.md` 10a). Constrained instead: the row's Organization is
  passed to the create, the quote read again must belong to it (else nothing is written and a
  failed attempt is recorded), and the create names it. Tests: row created in its pinned
  Organization; Organization mismatch writes nothing; a row held by another transaction is
  skipped (`skip locked`) and taken later; batch limit; stale `pending` counted. Ambient-filter
  calls on the path that take no Organization id: `quoteRequests.load` (checked after),
  `links.opportunityIdOf`, `projectLinks.projectOfQuote`. An idle tick (`hasWork` false) writes
  nothing.*
- [x] T027 [A] Value: confirm the computed value counts quote + joined order once (US1 8) — test
  only, in `BT/integration/crm/quote-led-create.test.ts`.

**Verification**: `pnpm --filter backend exec vitest run test/integration/crm/quote-led-create.test.ts test/integration/crm/quote-led-retry.test.ts test/integration/crm/auto-create.test.ts test/integration/quote_requests/resubmit-event.test.ts`;
`pnpm --filter @endora-commerce/mod-crm exec vitest run src/backend/domain src/backend/services/quote-led-pairing-service.test.ts src/backend/workers/quote-led-sweep-worker.test.ts`.

---

## Phase 6 — Triggers, mapping, seeding (A) — US3, US5 5, FR-040 – FR-049

- [x] T028 [A] Pure `CRM/backend/domain/quote-triggers.ts` (research R-06 table, first-response
  rule, lost-reason rule). Exhaustive unit test `quote-triggers.test.ts`, one case per row plus
  H-8 (unanswered customer request cancelled → `canceled`) and an operator draft's
  `rfq.modified.v1` that must **not** fire `shared`.
  The H-8 case is `canceled` (AQ-2 = A).
- [x] T029 [A] `CRM/backend/services/quote-trigger-registry.ts` (built-ins + `register`, absent
  owners skipped) registered ungated as `quoteTriggerRegistry` in `CRM/backend/index.ts`. Unit test.
  *Built with Phase 2* (`check:port-shape` refuses the published `Container name:` of T006 while
  nothing registers it).
- [x] T030 [A] `CRM/backend/services/quote-trigger-service.ts`: apply rules (mode, pair `created`,
  closed → `ignored_closed`, unmapped, graph/guard refusal → `skipped`), transition with cause
  `quote_trigger` + trigger columns + lost reason, `shared_trigger_at` claim, outcome rows.
  Transition service accepts the new cause and records the two columns.
  *Done. Outcomes other than `applied` are written by `crm.quote_trigger.outcome` (not audited:
  the row is the history); `applied` is written inside the transition Command. The reason
  sentence is `quoteLed.trigger.<code>.reason`, resolved in the platform default language
  (`languages` added to `dependencies`).*
- [x] T031 [A] Subscribers in `CRM/backend/index.ts`: `rfq.shared.v1`; extend the
  `QUOTE_REQUEST_VALUE_EVENTS` handler (value first, then reconcile hook (no-op until T039), then
  trigger, from a `finally`, as the order-status handler); `converted` from the `joined` branch of
  `opportunity-auto-create-service.ts`.
- [x] T032 [A] `OpportunityCommandPort.applyQuoteTrigger` in `opportunity-command-port.ts`: only a
  trigger code registered in `quoteTriggerRegistry` (else 422), the opportunity resolved only
  through that quote's pairing, never a stage in the input.
  Tests in `BT/contract/crm/opportunity-command-port.test.ts` (each outcome).
  *Done. The port outcomes are tested in `BT/contract/crm/quote-trigger-mappings.contract.test.ts`
  (with the mapping routes) and unit-tested in `CRM/backend/services/opportunity-command-port.test.ts`.*
- [x] T033 [A] Trigger mapping: `workflow-config-service.ts` `setQuoteTriggerMappings` (Command
  `crm.quote_trigger_mapping.set`, validation tokens), routes in new `CRM/backend/routes/routes.quote-led.ts`
  (GET/PUT, 409 off, quote_requests absent; the GET seeds nothing); `deleteStatus` refuses a stage
  used by the trigger mapping (`CRM_STATUS_IN_TRIGGER_MAPPING`, A-2) **before** its cascade of
  transitions and order-status mappings, the FK `restrict` as backstop; order-status mapping rows
  still cascade (FR-003); `closed` kind refused while off. Tests in
  `BT/contract/crm/quote-trigger-mappings.contract.test.ts` and `BT/contract/crm/workflow.contract.test.ts`.
  *Done. The delete refusal is tested in `quote-trigger-mappings.contract.test.ts`, not
  `workflow.contract.test.ts`. Labels are resolved through `_i18n` (`?language=`, default `en`);
  `_i18n` added to `dependencies`.*
- [x] T034 [A] Seeding: pure `CRM/backend/domain/quote-led-seed.ts` (recognition, kind mismatch,
  mappings, edges) + `quote-led-seed-service.ts` (Command, advisory lock, `crm_seed_marks`),
  `settings.value_changed` subscriber and `ensureSeeded()` in the sweep — never in a migration
  or a read route; every insert `on conflict do nothing` under `pg_advisory_xact_lock`. Tests:
  `quote-led-seed.test.ts` (pure) and `BT/integration/crm/quote-led-seed.test.ts` (stock workflow →
  six stages, seven mappings, edges; existing `won`/`lost` untouched; kind mismatch unmapped; off →
  on → nothing re-seeded after a seeded stage was deleted; start stage unchanged; en + pl names).
  *Done. The sweep seeds as one more branch, and its `hasWork` asks `needsSeed()`.*
- [x] T035 [A] Trigger integration test `BT/integration/crm/quote-led-triggers.test.ts`: US3
  scenarios 1–12 (share, approve by customer and operator, conversion, reject with/without reason,
  cancel shared, discard draft, expiry, unmapped, not permitted → recorded, closed not reopened,
  order-status after closed (Q2), an `order_status` move **into** a closing stage of an open
  quote's opportunity applied (US3 10, not refused as `closing_stage`), first response once);
  FR-048 classic opportunity linked pre-mode not moved; mode off → nothing moves; a dropped
  handler's trigger applied by the next sweep's catch-up.
  *Built: US3 10 and Q2 in one case (acceptance and conversion unmapped, so the opportunity is
  open when its order arrives); the catch-up case is in `quote-led-follow.test.ts` (T040). Scenario 3 (operator approve as first response) prices the quote with the
  mode off, as an approve needs agreed prices.*

**Verification**: `pnpm --filter backend exec vitest run test/integration/crm/quote-led-triggers.test.ts test/integration/crm/quote-led-seed.test.ts test/contract/crm/quote-trigger-mappings.contract.test.ts test/contract/crm/workflow.contract.test.ts test/contract/crm/opportunity-command-port.test.ts test/integration/crm/reverse-mapping.test.ts`;
module unit: `src/backend/domain/quote-triggers.test.ts src/backend/domain/quote-led-seed.test.ts src/backend/services/quote-trigger-registry.test.ts`.

---

## Phase 7 — Refusals, follow-the-quote, links (A) — US4, US1 11–12, FR-017, FR-019, FR-031 – FR-036

- [x] T036 [A] Internal `quoteLedSystem` capability (branded `unique symbol`, in
  `CRM/backend/services/quote-led-system.ts`, exported from no package subpath) threaded through
  the pairing, reconcile, trigger and join paths as a separate internal parameter (research
  R-10). Test `CRM/backend/services/quote-led-system.test.ts`: no contracts type, port input or
  route schema can carry it (type-level assertion + a scan of the route schemas).
  *Done (block 2b):* carried as a trailing parameter by `createForDocument` (both document kinds),
  `linkAutomatically` / `linkOrderPlacedFromQuoteRequest` (the join), and
  `OpportunityTransitionService.apply` (trigger and order-status moves); a `quote_trigger` move
  without it throws, an `order_status` move without it is an operator's. The reconcile (T039)
  takes it as a required parameter.
- [x] T037 [A] Refusals in `opportunity-service.ts` (create, PATCH fields), `opportunity-link-service.ts`
  (add, remove, sync flag), `opportunity-assignment-service.ts`, `opportunity-transition-service.ts`
  (`closing_stage` for non-trigger moves of a quote's opportunity), delete; origin-link branch
  ignored and logged in the mode. All raise `CRM_QUOTE_LED_MANAGED` with the token before the first write. The mode and the
  pairing are re-read **inside** each Command's transaction (pairing row `for share`). Delete of a
  quote's opportunity is refused for every role in the mode (A-5); with the mode off it sets the
  pairing `detached` before deleting. Enumerate every `commandBus.run` call site and Command
  factory under `CRM/backend/` into research R-10's table or its exempt list.
  *Partial (block 2):* refusals built in `services/quote-led-guard.ts` and wired into the five
  services, delete and the origin branch; the pairing is re-read `for share` inside the Command,
  the mode through the settings port inside the Command (not in its DB transaction).
  *Done (block 2b):* the enumeration is in research R-10 (table + exempt list).
- [x] T038 [A] Refusal tests, sent directly (FR-035), in `BT/contract/crm/quote-led-refusals.contract.test.ts`:
  every row of research R-10 through the route **and** through `OpportunityCommandPort` (also
  under `withSystemScope`), asserting no row, audit entry or event — including the board move
  (transition route), `link_sync_set`, port `transition`, delete by a `crm:configure` holder, and a
  mode switch between the route's check and the write (the in-transaction re-check); classic opportunity in the
  mode: workable (move, close, edit, owner) but `create`/`link` refused (US4 7, Q13); system
  create and the order join still succeed (FR-011, US4 4–5); with `auto_create_from_orders` on, an
  order not placed from a quote still creates a classic opportunity (FR-033); a paired
  opportunity deleted with the mode off leaves its pairing `detached` and the quote never paired again.
  *Partial (block 2):* 6 tests cover create, link (add/remove, paired and classic), owner/value/
  managed fields and `closing_stage` through route and port, tags allowed, classic workable, delete
  refused in the mode and `detached` with it off.
  *Done (block 2b):* one case sends every refused route act (incl. the board's transition route,
  `link_sync_set`, delete by a `crm:configure` holder) and every port act under `withSystemScope`,
  asserting no row, link, audit entry or event; the mode switch between check and write is
  driven by a settings seam (first read off, later reads on) and refused by the in-Command
  re-check — the passive `.before` events of the refused move are still sent (as for any move
  refused under the lock), nothing after; FR-033 (order not from a quote → classic Opportunity).
- [x] T039 [A] `CRM/backend/services/quote-led-reconcile-service.ts` + Command
  `crm.opportunity.follow_quote` (org, contact, payer, owner; cleared assignee keeps owner;
  history entry per field; pairing `organization_id`, `reconciled_at`).
  *Done (block 2b):* one audited entry per follow naming every changed field (`changedFields`,
  values in the Opportunity's value store; the payer included); takes `quoteLedSystem`. Ledgered
  as an unregistered writer of the field set (`opportunity-writer-completeness.test.ts`), marked
  system-only so `writePermission` on `customerAccountId` is exempt — **for checkpoint review**
  (D-300.62 confirmed three writers; this is a fourth).
- [x] T039a [A] One-minute follow (A-1, FR-019, FR-017): `QR/backend/commands/party-commands.ts`
  emits `rfq.parties_changed.v1` (change and fill), `quote-request-admin-commands.ts` emits
  `rfq.assigned.v1` (no event for a no-op); CRM subscribes (mode on only) and reconciles at once.
  Tests: `BT/integration/quote_requests/party-assign-events.test.ts` (emitted once after commit;
  none on refusal or no-op; not webhook events) and in `BT/integration/crm/quote-led-follow.test.ts`
  the opportunity follows **in the event's own dispatch**, without a sweep tick.
  *QR side done (block 2b):* events emitted and tested (`party-assign-events.test.ts`); the
  `fill_parties` emission is covered by type and code review only (it runs from the CLI pass).
- [x] T040 [A] Reconcile wake-ups: the quote-event handler (T031 hook) and the sweep's reconcile
  branch (200 pairs, one `findByIds`); project links compared there too; the trigger catch-up
  from the quote record (research R-07). Tests in `BT/integration/crm/quote-led-follow.test.ts`
  and `quote-led-triggers.test.ts`.
  *Done (block 2b):* the catch-up applies only owed triggers after the last settled one (a late
  `shared` never moves back behind `accepted`); its test is in `quote-led-follow.test.ts`.
- [x] T041 [A] Project follow: subscribers on `projects.record.linked.v1` / `.unlinked.v1`
  (`findLinkByRecord` → `unlink`).
- [x] T042 [A] Follow tests `BT/integration/crm/quote-led-follow.test.ts`: contact change, branch
  change on a draft, payer re-pick and one-time fill, assignment and clearing, Organization merge
  (payer and buyer), project link added/removed (US1 5, 11, 12) — each followed and in history.
  *Done (block 2b), with deviations:* the branch change and the cleared assignee are set on the
  quote row directly and followed by the sweep (the quote desk's own branch rules are its tests');
  the one-time payer fill runs from a CLI pass and is not driven here; the Organization merge is
  `organization-merge-participant.test.ts`'s (payer and pairing re-pointed by the participant).
- [x] T043 [A] FR-026 / A-11 test `BT/contract/crm/quote-led-reach.contract.test.ts`: pairing
  route 404 for an unseen quote and for a caller without `rfqs:handle`; operator in scope reads
  and writes the tabs (`crm:write`: notes, messages, events, attachments, tags, custom fields) and
  is refused the R-10 acts; out of scope 404 on quote and opportunity routes; `crm:read` without
  `rfqs:handle` keeps today's answers on CRM's own routes; after a branch change both follow. The
  Organization (plus `rfqs:handle`) is the quote's only read boundary (research R-09).
  *Done (block 2b):* the pairing route (`GET …/crm/quote-requests/:quoteRequestId/pairing`,
  admin-api.md §1) had no task line and was built here, with its off-state probe; the branch
  change is set on the quote row and followed by the sweep.
- [x] T044 [A] Links helper: backend `opportunityLinkPath` (notifier, mentions, reminder e-mail,
  admin search provider, reference service) → quote page for an active quote's opportunity;
  summaries/board/calendar/documents payloads gain `quoteRequest?`, `payerOrganization?`,
  `quoteLed?`. Tests in `BT/integration/crm/quote-led-links.test.ts` and the existing
  `BT/contract/crm/{board,document-opportunity}.contract.test.ts` (fields omitted when empty).

**Verification**: `pnpm --filter backend exec vitest run test/contract/crm/quote-led-refusals.contract.test.ts test/integration/quote_requests/party-assign-events.test.ts test/integration/crm/quote-led-follow.test.ts test/contract/crm/quote-led-reach.contract.test.ts test/integration/crm/quote-led-links.test.ts test/contract/crm/board.contract.test.ts test/contract/crm/document-opportunity.contract.test.ts test/contract/crm/links-and-transition.contract.test.ts test/integration/crm/create-from-opportunity.test.ts`; `pnpm --filter @endora-commerce/mod-crm exec vitest run src/backend/services/quote-led-system.test.ts`.

---

## Phase 8 — The `closed` kind, v2 events, analytics (A) — US6, FR-053 – FR-056

- [x] T045 [A] `opportunity-status-graph.ts` and the transition service: `closed` closes
  (`closedAt`, `closedKind='closed'`); `closed_kind_not_offered` rule.
  *Built (block 2):* `WorkflowConfigService` asks `QuoteLedGuard.modeOn()`; the refusal holds only
  with the mode off, an existing `closed` stage keeps working. Test: last case of
  `workflow.contract.test.ts`.
- [x] T046 [A] `CRM/backend/events/opportunity-status-events.ts`: v1 with legacy projection, v2
  with true kind/cause/trigger, `reason: null` + `reasonKind` for customer-caused moves (SEC-1 = A;
  v1 `status_changed` of the same transition also sends `reason: null` (FR-044); test: the
  customer's rejection text appears in **no** v1 or v2 payload, while an operator-typed reason
  still does); register v2 in the webhook offer; guard event fields. Tests: the
  existing emitted-payload schema test plus `BT/integration/crm/quote-led-events.test.ts` (move to
  `closed` → v1 `toKind:'lost'`, `closed.v1 outcome:'lost'`, v2 `closed`; trigger move → v1 cause
  `system`, v2 `quote_trigger` + trigger).
  *Built (block 2):* v2 `status_changed` and `closed` emitted beside v1 (own `eventId`); v2 carries
  `reasonKind` on every `quote_trigger` move (all three codes), none otherwise. The v2 offer was
  registered in Phase 2. `quote-led-events.test.ts` spies the bus's dispatch, so SEC-1 is held for
  every event the process dispatched, not only the offered ones; `webhooks.test.ts` asserts v2/v1
  parity.
- [x] T047 [A] `analytics-service.ts`: `closed` out of won/lost splits and rep effectiveness,
  counted as closed (FR-054). Test in `BT/integration/crm/analytics.test.ts` (new cases).
- [x] T048 [A] Read port: `stageKind`, legacy `statusKind`, `quoteRequestId` (mode-aware),
  `payerOrganizationId`. Test in `BT/contract/crm/opportunity-read-port-extensions.test.ts`.
  Built: the quote-led cases live in `BT/contract/crm/opportunity-read-port-quote-led.test.ts`
  (the extensions file stays about extensions).
- [x] T049 [A] US6 3: a test-only module registers a trigger, it is listed by the mapping GET and
  applied via `applyQuoteTrigger` — `BT/integration/crm/quote-led-registered-trigger.test.ts`.
  Built: the contributor is `blog` registering through the `quoteTriggerRegistry` container
  seam from the test (as `transition-hooks.test.ts` does for guards), not a separate test module.
- [x] T050 [A] Changesets for `crm` (setting, events v2, deprecations, refusals).
  *Built (block 2):* `.changeset/209-crm-quote-led-mode.md`, `.changeset/209-contracts-crm-error-codes.md`;
  `209-crm-stage-kind-groundwork.md` corrected (closed kind now mode-aware, `applyQuoteTrigger` no
  longer a stub). Deprecations are in `209-contracts-crm-stage-kind.md`.

**Verification**: `pnpm --filter backend exec vitest run test/integration/crm/quote-led-events.test.ts test/integration/crm/analytics.test.ts test/contract/crm/opportunity-read-port-extensions.test.ts test/integration/crm/quote-led-registered-trigger.test.ts test/contract/crm/workflow.contract.test.ts`;
`pnpm --filter backend run check:release-intent` (changesets present).

---

## Checkpoint A — backend review (after Phase 8)

- [x] T051 Parallel review on a different model than the author: `qa-engineer`, `code-reviewer`,
  `security-engineer` (plan § *Threat-model surface* items 1–3, 5, 7), `database-engineer` (the
  migration, data-model.md §4). Findings fixed before stream C starts.
  Checkpoint A (qa, code-reviewer, security on `6b6ca49826..15710c80e9`): review findings fixed
  in bf5a7e813e, 5a041d8fc0, 13425c735c, de53d5cb18, 3141629967, 59a0cd71b2.

**Verification**: review reports attached to the PR; every Phase 2–8 Verification command re-run
green by the reviewer, not the author.

---

## Phase 9 — Surfaces in the kit and shell (B) — R-11; starts after Phase 2

- [x] T052 [B] Locate the server file that builds the effective-state payload the shell reads for
  presence (`useModulePresence` in `KIT/lib/module-presence/`); record it in research R-11.
- [x] T053 [B] `CT/settings.ts` `surfaceFlag`; payload `surfaceFlags` (declared booleans, global
  value); composer refusal `whenSetting-undeclared`. Tests beside the payload builder and in
  `CT/settings.test.ts`.
- [x] T054 [B] `CT/admin-contributions.ts` / `CT/admin-actions.ts`: `SurfaceSettingConditionSchema`,
  optional `whenSetting` on nav, actions, zone and record-tab contributions; `available`;
  `recordTabForward` declaration type. Tests in `CT/admin-contributions.test.ts`.
- [x] T055 [B] `KIT/lib/surface-visibility.ts` evaluates `whenSetting` (fail closed); module
  presence context carries `surfaceFlags`. Tests `admin/test/kit/kit-surface-visibility.test.tsx` (new).
- [x] T056 [B] `KIT/zones/use-record-tab-zone.tsx` + `KIT/contributions/zone-component.ts`:
  `available` and `forward` (admin-surfaces.md §2–3). Tests `admin/test/kit/kit-record-tab-zone-available.test.tsx` and `admin/test/kit/kit-record-tab-zone-forward.test.tsx` (new; admin-surfaces.md §4 list), existing `admin/test/kit/kit-record-tab-zone.test.tsx` unchanged and green.
- [x] T057 [B] `SHELL/components/AppShell.tsx`: sidebar, palette and quick actions pass through
  the updated predicate; re-read flags after a settings write. Tests in
  `admin/test/components/AppShell.surface-flags.test.tsx` (new) beside `AppShell.palette.test.tsx`.
  *Built 2026-12-09: sidebar entries, the palette's Navigate rows and the dashboard quick actions
  go through the predicate with `whenSetting`; the Settings screen re-reads the presence payload
  after a write. **Open — plan gap:** a manifest palette action's `whenSetting` reaches nothing:
  actions are stored in `module_actions` and filtered server-side by `admin_actions`
  (`listVisibleForOperator`), whose row and `AdminActionView` carry no condition. Closing it needs
  `admin_actions` (column + migration, or a read of the manifests, the filter, and a cache drop on
  a flag change) — outside stream B's files. Until then T066 must not rely on it.*
  *Closed 2026-12-09 (stream C): `module_actions.when_setting` (migration `20261209T120000`), written
  by the reconciler, judged per read in `AdminActionsService` against `_lifecycle`'s new
  `surfaceFlagsReadPort` (the presence payload's reader); missing/failed flags hide conditioned
  actions only. The palette provider re-reads on a flags change (`useSurfaceFlagsKey`). Tests
  `admin_actions/src/backend/services/surface-conditions.unit.test.ts`,
  `admin/test/components/AdminActionsProvider.surface-flags.test.tsx`.*
- [x] T058 [B] `check:admin-zones` lists forwards; `check:release-intent` derivation of the new
  declaration fields if the comparison needs it (`backend/scripts/lib/contract-surface.ts`). Tests
  beside the scripts.
  *Built 2026-12-09: `check:admin-zones` lists every `recordTabForward` as
  `record-tab-forward <zone> <- <from> (module=…)`, refuses an unreadable or wrong-zone forward,
  and runs the `whenSetting-undeclared` refusal over inline `whenSetting`s in admin sources and
  manifest palette actions against the manifests' `surfaceFlag` declarations.
  `check:release-intent` needs no new derivation: the new fields are nested optional additions the
  comparison does not derive (no row moves).*
- [x] T059 [B] Dated amendment RT16/RT17 in `specs/197-universal-record-tabs/contracts/record-tab-hosts.md`;
  changesets for contracts (B's types), admin-kit, admin-shell, settings.

**Verification**: `pnpm --filter admin exec vitest run test/kit/kit-surface-visibility.test.tsx test/kit/kit-record-tab-zone-available.test.tsx test/kit/kit-record-tab-zone-forward.test.tsx test/kit/kit-record-tab-zone.test.tsx test/components/AppShell.surface-flags.test.tsx test/components/AppShell.palette.test.tsx test/modules/crm/OpportunityDetail.tabs-zone.test.tsx`;
`pnpm --filter @endora-commerce/contracts exec vitest run src/admin-contributions.test.ts src/settings.test.ts`;
`pnpm --filter admin exec vitest run test/unit/palette-coverage.test.ts`; `pnpm --filter backend run check:admin-zones`.

---

## Phase 10 — The quote page (C) — US2, FR-020 – FR-026

- [x] T060 [C] `CRM/admin/zones/quote-pairing.ts` (one request per quote id) + api client for
  `GET quote-requests/:id/pairing`. Test `CRM/admin/zones/quote-pairing.test.ts` (co-located, like `CRM/admin/lib/*.test.ts`).
- [x] T061 [C] `CRM/admin/zones/QuoteRequestCrmTab.tsx`: loads the opportunity detail, renders the
  existing tab component by id; the messages tab is labelled *Internal messages*; five `recordTabComponent` declarations + `recordTabForward` in
  `CRM/admin/index.ts` (admin-surfaces.md §5). Tests `admin/test/modules/crm/quote-page-tabs.test.tsx` (new): tabs drawn
  with a pair; none without; none with mode off; none without `crm:read`; read-only without
  `crm:write`; tasks tab forwarded (US2 1, 2, 4–6).
- [x] T062 [C] `HistoryTab`: trigger outcomes (skipped/ignored) and the trigger as cause. Test in `admin/test/modules/crm/history.test.tsx`.
- [x] T063 [C] `QuoteRequestOpportunity.tsx` / `LinkedOpportunityPanel.tsx`: mode-aware panel —
  stage, owner, value, payer, editable tags and custom fields with `crm:write`; no link/create/open;
  "no sales record" (US2 5, 7, 8). Tests in `admin/test/modules/crm/linked-opportunity-panel.test.tsx`.
- [x] T064 [C] Payer shown where Organization and contact are shown (overview, panels), only
  when set (FR-016). Tests in the touched components' tests.
- [x] T065 [C] Privacy check from the UI side: the quote page's own customer preview/PDF
  buttons are QR's and untouched — assert in `admin/test/modules/crm/quote-page-tabs.test.tsx` that the CRM panels
  are mounted only inside the zone (no portal into QR's document preview).

**Verification**: `pnpm --filter admin exec vitest run test/modules/crm/quote-page-tabs.test.tsx test/modules/crm/history.test.tsx test/modules/crm/linked-opportunity-panel.test.tsx test/modules/crm/OpportunityDetail.test.tsx`;
`pnpm --filter @endora-commerce/mod-crm exec vitest run src/admin/zones/quote-pairing.test.ts`;
`pnpm --filter admin run typecheck`.

---

## Phase 11 — Navigation, board, configuration (C) — US3 11/13, US4, US6 1, FR-030, FR-032, FR-040, FR-056

- [x] T066 [C] Nav and palette per admin-surfaces.md §5 (`whenSetting`; new *Quotes board* nav and
  `open-quotes-board` action with i18n `actions.openQuotesBoard.*`, `nav.quotesBoard.label`).
  Test: `CRM/admin/index.test.ts` declarations; `admin/test/unit/palette-coverage.test.ts`.
- [x] T067 [C] Redirects: list → board view, `/new` → board with notice, `/crm/opportunities/:id`
  of a quote's opportunity → quote page with tab mapping, only after the detail read succeeded. Tests in `admin/test/modules/crm/quote-led-redirects.test.tsx` (new).
- [x] T068 [C] Board: *Quotes board* header in the mode; quote cards (number, buyer, value) open
  the quote; closing columns not drop targets for quote cards; server refusal message shown.
  Tests in `admin/test/modules/crm/board.test.tsx`.
- [x] T069 [C] `opportunityHref` helper used by Organization and order panels, calendar, analytics
  drill-down, events tab, list (research R-13). Tests `CRM/admin/lib/opportunity-address.test.ts` and `admin/test/modules/crm/{analytics,CalendarPage}.test.tsx`.
- [x] T069a [C] A-4: for an operator without `rfqs:handle`, `opportunityHref` returns `null` and every
  caller (board card, Organization and order panels, calendar, analytics drill-down, events tab,
  mention chips, search result) renders the quote number as plain text with no link; the backend
  bell and reminder e-mail link is built per recipient the same way. Tests in
  `admin/test/modules/crm/quote-led-plain-number.test.tsx` (new) and
  `BT/integration/crm/quote-led-links.test.ts`.
- [x] T070 [C] Hide `CreateFromOpportunity` actions in the mode; owner/value/title editors hidden
  for a quote's opportunity wherever still reachable. Tests in `admin/test/modules/crm/create-from-opportunity.test.tsx`.
- [x] T071 [C] Workflow: *Quote triggers* section (`QuoteTriggerMappings.tsx`, the
  `OrderStatusMappings` pattern), shown only in the mode; "needs Quote Requests" state. Stage
  dialog offers `closed` only in the mode; stage bar/icons for `closed`. Tests in `admin/test/modules/crm/WorkflowConfigPage.test.tsx` and `CRM/admin/lib/workflow-sections.test.ts`.
- [x] T072 [C] UI i18n keys en + pl (CRMI), rebased onto A's keys; `check:language`.

**Verification**: `pnpm --filter admin exec vitest run test/modules/crm/quote-led-redirects.test.tsx test/modules/crm/quote-led-plain-number.test.tsx test/modules/crm/board.test.tsx test/modules/crm/analytics.test.tsx test/modules/crm/CalendarPage.test.tsx test/modules/crm/create-from-opportunity.test.tsx test/modules/crm/WorkflowConfigPage.test.tsx`;
`pnpm --filter @endora-commerce/mod-crm exec vitest run src/admin/index.test.ts src/admin/lib`;
`pnpm --filter admin exec vitest run test/unit/palette-coverage.test.ts`;
`pnpm --filter backend exec vitest run --config vitest.unit.config.ts test/unit/_i18n`; `pnpm run check:naming && pnpm run check:language`.

---

## Checkpoint B — UI review (after Phase 11)

- [x] T073 Parallel review on a different model than the author: `designer` (UX laws, the quote
  page strip, board), `qa-engineer`, `code-reviewer`, `security-engineer` (threat-model items 4, 6).
  Review findings fixed in 428b20117c (QA closed-stage test a2967d2137).

**Verification**: review reports on the PR; Phase 9–11 Verification commands re-run by the reviewer.

---

## Phase 12 — Off state, privacy, docs, release (A, then C for docs screenshots if any)

- [x] T074 [A] Off-state (FR-003, US5 1, SC-005): `BT/integration/crm/quote-led-off-state.test.ts`
  — mode off: every creation path behaves as `auto-create.test.ts` expects; responses carry no new
  key; no CRM reaction to any quote event; the new in-process quote events emitted and consumed
  by nothing (A-1); v1 payloads unchanged; v2 present and never carrying `closed` or
  `quote_trigger` (A-9); no pairing rows; trigger routes 409; `closed` not offered; nav/palette
  declarations evaluate to today's set. Extend `BT/integration/crm/off-state.test.ts` for CRM off
  with the mode on (FR-004, US5 2).
- [x] T075 [A] Switching (US5 3–5, FR-005): `BT/integration/crm/quote-led-switching.test.ts` — on,
  pair, off (pairs kept, ordinary: listed, owner change and linking back allowed, triggers ignored),
  on again (old pairs quote-led again, new quotes paired, quotes created while off not paired).
- [x] T076 [A] Privacy (FR-021, SC-006): `BT/integration/quote_requests/crm-privacy.test.ts` — a
  paired quote with a note, a message and an attachment named `source-inquiry.pdf`: the storefront
  quote routes, the customer events projection, the customer quote e-mails (rendered templates),
  the PDF data builder, the quote export if one exists, and the `rfq.*` webhook payloads contain
  none of them; the CRM attachment download route answers 403 without `crm:read` and no quote-side
  file URL resolves to it.
- [x] T077 [A] Docs: `packages/modules/crm/docs/` (en + pl) quote-led mode section; upgrade note
  `docs/docs/upgrading-an-instance/<next>.md` (+ pl): the setting, the v2 events and legacy
  projection, the deprecations, admin kind widening, the seeded stages and edges.
- [x] T078 [A] Regenerate: `composer:generate`, `manifests:generate`, `pnpm install --lockfile-only`;
  `.specify/scripts/bash/update-agent-context.sh` (no new dependency; recent changes only).
- [x] T079 [A] Re-run drift (research R-16); rebase; run the checks of plan § *Checks the merge
  request must pass*. *Done 2026-12-10:* rebased onto `origin/master`, renumbered 203 → 209
  (research R-16). Named checks, `check:naming`, `check:language`, the four unit tests,
  `composer:generate` / `manifests:generate` (no change), `pnpm install --lockfile-only` pass;
  typecheck and lint pass in every touched workspace (the rebase broke one test stub of
  `admin_actions`, fixed); the touched workspaces' package tests, 48 admin test files and the
  32 contract/integration files of the feature pass on the test Postgres.
- [x] T080 [PO] At acceptance: dated amendment lines in `specs/143-crm-sales-opportunities/spec.md`
  per spec § *Amendment of 143* (2026-12-10: Vocabulary *Opportunity Status*, User Stories 9, 10
  and 17, FR-071).
- [x] T081 [A] Before merge (acceptance 2026-12-10, FR-023): assert that tags and custom fields are
  editable from the quote page. (a) `admin/test/modules/crm/linked-opportunity-panel.test.tsx`,
  quote-led block: with a tag and an opportunity custom-field definition in the answers, a reader
  with `crm:write` gets the tag picker and the field editor, one with `crm:read` only gets the
  values and nothing to change. (b) `backend/test/contract/crm/quote-led-refusals.contract.test.ts`:
  a `customFields` PATCH on a quote's opportunity in the mode answers 200 and stores the value
  (the test title already claims it; the body asserts only the tags PUT).

**Verification**: `pnpm --filter backend exec vitest run test/integration/crm/quote-led-off-state.test.ts test/integration/crm/off-state.test.ts test/integration/crm/quote-led-switching.test.ts test/integration/quote_requests/crm-privacy.test.ts`;
`pnpm --filter backend exec vitest run --config vitest.unit.config.ts test/unit/docs/agents-router.test.ts`;
`pnpm --filter backend run test:unit:fast`; `pnpm -r run typecheck && pnpm -r run lint`.

## Maintainer review (2026-12-12) — lands in 0.116.0

- [x] R1 An unknown surface flag reads as its declared default, pinned to `false`
  (`SURFACE_FLAG_DEFAULT`, refined in `SettingManifestEntrySchema`), through one predicate
  (`surfaceConditionHolds`) the kit, CRM's workflow tabs and `admin_actions` call: classic CRM
  surfaces stay with presence failed or unloaded and with no `surfaceFlags`; quote-led ones stay
  hidden. Tests: `packages/contracts/src/settings.test.ts`, `admin/test/kit/kit-surface-visibility.test.tsx`,
  `admin/test/components/AppShell.surface-flags.test.tsx`,
  `packages/modules/admin_actions/src/backend/services/surface-conditions.unit.test.ts`.
- [x] R2 OpenAPI baseline regenerated with the trigger-mapping and pairing routes.
- [x] R3 `origin/master` merged (not rebased); the upgrade section moved to 0.116.0.
- [x] R4a The quote-led subscribers ask the mode before they open a system scope
  (`quote-led-off-state.test.ts`: no quote-led escape-hatch record with the mode off).
- [x] R4b A timed-out sweep create backs off at least the lease
  (`quote-led-sweep-service.test.ts`, `quote-led-pairing-service.test.ts`).

---

## FR → test

| FR | Test (task) |
|---|---|
| FR-001, FR-002 | `quote-led-mode.test.ts`, `manifest.test.ts`, `quote-led-create.test.ts` (T021, T024) |
| FR-003, FR-004, FR-005 | `quote-led-off-state`, `off-state`, `quote-led-switching` (T074, T075) |
| FR-010 – FR-015, FR-017, FR-018 | `quote-led-create`, `resubmit-event`, `quote-led-owner.test.ts`, `quote-led-refusals` (T023–T027, T024a, T038) |
| FR-014 | `quote-led-retry`, `quote-led-pairing-service.test.ts` (T022, T026) |
| FR-016 | read port + components (T048, T064) |
| FR-019 | `party-assign-events`, `quote-led-follow` (T039a, T042) |
| FR-020, FR-022, FR-024 (tabs) | `admin/test/modules/crm/quote-page-tabs.test.tsx` (T061, T065); the CRM history tab's quote entries `admin/test/modules/crm/history.test.tsx` (T062) |
| FR-023, FR-024 (panel) | `admin/test/modules/crm/linked-opportunity-panel.test.tsx` (T063, T064; tag picker and field editor with `crm:write`, values only without — T081); `quote-led-refusals` (custom-fields PATCH answered 200 and stored — T081); the editors themselves `tags.test.tsx`, `custom-fields.test.tsx` |
| FR-025 | no screen of its own: `admin/test/modules/crm/quote-led-redirects.test.tsx` (T067); tabs and panel as FR-020, FR-023; title, value and owner as FR-017, FR-018 |
| FR-021 | `crm-privacy` (T076) |
| FR-026 | `quote-led-reach` (T043); A-4 plain number `quote-led-plain-number` (T069a) |
| FR-030, FR-032 | nav/palette/redirect/board tests (T066–T069), `quote-led-links` (T044) |
| FR-031, FR-035, FR-036 | `quote-led-refusals`, `quote-led-system.test.ts` (T036–T038) |
| FR-032a | `linked-records-quote-led` (T019), read port (T048) |
| FR-033 | `quote-led-create` (order not from a quote with `auto_create_from_orders`) (T024) |
| FR-034 | `quote-trigger-mappings`, `workflow` contract (T033) |
| FR-040 – FR-046, FR-048 | `quote-triggers.test.ts`, `quote-led-triggers` (T028, T035) |
| FR-047 | `quote-led-registered-trigger`, command-port (T032, T049) |
| FR-049 | `quote-led-seed` (T034) |
| FR-050 – FR-052 | `share-event` (T016) |
| FR-053 – FR-056 | `quote-led-events`, `analytics`, `workflow` contract, `WorkflowConfigPage.test.tsx` (closed kind offered only in the mode) (T045–T047, T071) |
