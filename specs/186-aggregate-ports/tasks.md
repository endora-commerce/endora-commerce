---
description: "Task list for 186 — aggregate ports"
---

# Tasks: Aggregate ports — one write port per core aggregate

**Input**: `specs/186-aggregate-ports/` — `spec.md`, `plan.md`, `research.md`, `data-model.md`,
`contracts/`, `quickstart.md`.
**Tests**: required (Principle III). In every story the tests come first and must fail for the right
reason before the implementation task after them starts.
**Markers**: `[P]` parallelisable; `[USn]` user story; **(after #1866)** — may start only after the
MikroORM 7 switch merges (D-293.4, entity freeze); unmarked tasks may merge before it.
**Every task ends with** `pnpm run build:packages` after a package edit, `typecheck` + `lint` + the
targeted tests, and a changeset for anything a package publishes (`specs/conventions/release-intent.md`).

## Phase 1: Setup — inventory (confirms the `?` rows of research R-2)

Each task reads the admin route(s), the service and the Command (if any) for every operation in its
contract, and rewrites the contract's table with: Command action, readiness (C / H-in / H-post / N),
and every side effect the route performs outside its write (notices, cache invalidation, reindex,
events). No code change.

- [x] T001 [P] Inventory Organization operations, including the sales-channel write path through `sales_channels`, in `specs/186-aggregate-ports/contracts/organization-command-port.md` — #1821: the sales-channel write is the kernel membership writer (H-post), the sales-rep writes are H-in, seven findings for T019/T028 in § *Inventory findings*
- [x] T002 [P] Inventory CustomerAccount operations (`createStandalone`, `updateProfile`, `markEmailVerified` actions and the session revocation on block) in `specs/186-aggregate-ports/contracts/customer-account-command-port.md` — #1822: block, unblock, soft-delete, restore and the group assignment are H-post, `update_profile` and `email_verified` H-in; the session revocation and the last-administrator guard are `customers`', around the port call; ten findings in § *Inventory findings*, decided in research R-17
- [x] T003 [P] Inventory Order operations (status, payment status, comments, external reference; placement for US11) in `specs/186-aggregate-ports/contracts/order-command-port.md` — #1823: status and payment status H-in, comments N (buyer's too), the settlement's payment-status port is not a duplicate; eight findings, R-18
- [x] T004 [P] Inventory QuoteRequest operations, the send-document route path and whether admin custom-field values ride on `modify`, in `specs/186-aggregate-ports/contracts/quote-request-command-port.md` — done with #1824: `update` is `modify` only (`patch_draft` is the buyer's), values ride on `modify`, the path is `/pdf/send`
- [x] T005 [P] Inventory Product and Attribute operations, the scoped-values route and the validator a caller uses for attribute values, in `specs/186-aggregate-ports/contracts/catalog-product-command-port.md` — #1825: every operation C; the port runs `product.scoped_values.import`, not the editor's save (R-19.1); the owner, not `validateAndMerge`, validates attribute values (R-19.2); seven findings in § *Inventory findings*
- [x] T006 [P] Inventory Project operations and the stage-move route in `specs/186-aggregate-ports/contracts/project-command-port.md` — #1828: every operation is C (nothing converts), the move is `POST …/:id/move` in `routes/routes.stages.ts`; eight findings, decided as R-22.1–R-22.8 (architect rulings 2026-11-26; owed: the `expectedVersion` JSDoc in `aggregate-ports.ts`, R-22.3; one JSDoc sentence on `setOrganizations`, R-22.5)
- [x] T007 [P] Inventory Category operations (move, values-only update, the threshold audit split with `inventory`) in `specs/186-aggregate-ports/contracts/catalog-category-command-port.md` — #1826: move and values-only are `category.update` (C), thresholds N → `category.inventory_thresholds.set`; six findings in § *Inventory findings*, decisions R-20.1–R-20.7
- [x] T008 [P] Inventory Opportunity operations in `specs/186-aggregate-ports/contracts/opportunity-command-port.md` — #1827: every operation a Command already (no conversion); the Commands are built by the routes' service methods, not factories (R-21.1); `setCustomFieldValues` is the update Command values-only; eight interface findings, R-21.1–R-21.8
- [x] T009 [P] Inventory Task operations (`createMany`, child Commands on `update`, the 8 hand audits) in `specs/186-aggregate-ports/contracts/task-command-port.md` — #1829: every operation is C, nothing converts (the four hand-recorded entries are a second object's, inside Commands); the `PATCH` is up to seven Commands, each its own transaction, not children of one; eight findings, R-23.1–R-23.8, ruled by the architect 2026-11-26 (R-23.1 changed: `update` is `tasks.task.update` only, plus five one-Command methods)
- [ ] T010 Record in `specs/186-aggregate-ports/research.md` R-2 any readiness the inventory changed, and any operation it moves in or out of scope (an owner question if it changes FR-020–FR-028) — Organization recorded with #1821 (sales reps H-in, sales channels H-post through the kernel; one owner question for T028); CustomerAccount recorded with #1822 (R-2 paragraph, R-17), no operation in or out of FR-021; Order recorded with #1823 (R-2 *Inventory (T003)*, R-18; `orderPaymentStatusApplyPort` kept); Product recorded with #1825 (all C, nothing moves; R-19); Project recorded with #1828 (all C, R-22); Opportunity recorded with #1827 (R-21); Category recorded with #1826 (R-2 *Inventory (T007)*, R-20; move and values-only C, thresholds N → `category.inventory_thresholds.set`); Task recorded with #1829 (R-2 paragraph, R-23), no operation in or out of FR-028; the other inventories are open

---

## Phase 2: Foundational (blocks every story)

- [x] T011 [P] Write a failing type test for `AggregateCommandOptions` and `CustomFieldMerge` (`expectTypeOf`) in `packages/contracts/src/aggregate-ports.test.ts` — landed with #1824
- [x] T012 Add `packages/contracts/src/aggregate-ports.ts` (types per `data-model.md`) and export it from `packages/contracts/src/index.ts`; make `OrganizationCommandPortOptions` an alias in `packages/contracts/src/organizations.ts` — the file and the export landed with #1824 (plus `aggregateCommandSourceSchema`); the `OrganizationCommandPortOptions` alias is left to US1, whose port would otherwise advertise `expectedVersion` and `source` it does not honour; the alias landed with US1a (#1821), when the port honours both
- [x] T013 [P] Write a failing test that every `CUSTOM_FIELD_HOST_BINDINGS` entry carries a non-empty `aggregatePort` in `packages/contracts/src/custom-fields.test.ts`
- [x] T014 Add `aggregatePort` to each entry of `CUSTOM_FIELD_HOST_BINDINGS` in `packages/contracts/src/custom-fields.ts` (values per `data-model.md`)
- [x] T015 [P] Write `backend/test/helpers/aggregate-port-parity.ts`: `expectPortParity({ viaRoute, viaPort })` asserting the same audit action, object type, `stateBefore`/`stateAfter` shape (modulo actor and `source`), the same hooks fired and outbox rows written, and a caller-supplied side-effect probe; with its own test `backend/test/unit/helpers/aggregate-port-parity.test.ts` — #1821: `expectPortParity` plus `observeWrite`, the measurement of one path against PostgreSQL; the test sits in `backend/test/unit/harness/`, beside the other helpers' tests (`bounded-pool.test.ts`)
- [x] T016 Write the port-per-aggregate rule into `specs/conventions/module-composition.md` as item 2a from `specs/186-aggregate-ports/contracts/aggregate-port-convention.md`, and the server-side-writes paragraph of `specs/conventions/custom-field-writes.md` naming the aggregate ports instead of the two narrow ones — done as a pointer to item 2a (#1820); the list itself is rewritten by T033 and T053, when the two ports exist
- [x] T017 Create `specs/conventions/contract-surface.md` from `specs/186-aggregate-ports/contracts/contract-surface.md` (sanctioned-break section included), add its one router row to `AGENTS.md` § *Where the rest of it lives*, and run `pnpm --filter backend exec vitest run test/unit/docs/agents-router.test.ts`
- [x] T018 Add a paragraph on surface stability (OD-4, the deprecation grammar, the comparison inside `check:release-intent --since`, the D-293.7 ledger) to `specs/conventions/release-intent.md`, pointing at `contract-surface.md` rather than restating it

**Checkpoint**: shared types, conventions and parity helper in place.

---

## Phase 3: User Story 1 — Organization (Priority: P1) — MVP

**Goal**: `organizationCommandPort` is the Organization aggregate port (#1821).
**Independent test**: parity per operation; worker test with no administrator.

### Contracts (may merge before #1866)

- [x] T019 [US1] Widen `OrganizationCommandPort` in `packages/contracts/src/organizations.ts` with every method of `contracts/organization-command-port.md`, the template JSDoc, and `@deprecated since 0.113.0; use {@link …} instead.` on `OrganizationWritePort` (all three methods) and `OrganizationCustomFieldWritePort.setCustomFieldValues` — #1821 US1a: every method but `setSalesChannels` (US1b, R-16.9); `setParent` takes `parentId: string | null` (R-16.3), `reject` `OrganizationRejectInput` and `block` `OrganizationBlockInput` (R-16.4); new `OrganizationAllowListsReplace` / `OrganizationAllowListPatch` / `OrganizationRestrictions`; type test `packages/contracts/src/organizations.command-port.test.ts`. US1b: `setSalesChannels(id, OrganizationSalesChannelsUpdateBody, options?)` — the route's body type rather than the contract sketch's non-empty tuple, so the input type is the admin API's own
- [x] T020 [US1] Changeset (minor, consumer-facing: old call → new call) for `@endora-commerce/contracts` in `.changeset/` — #1821: `.changeset/1821-contracts-organization-command-port.md`

### Tests first (after #1866)

- [x] T021 [P] [US1] Failing co-located tests for the four moderation Commands (status guard, version conflict, audit inside the transaction, event on commit only, notice after commit) in `packages/modules/organizations/src/backend/commands/approve-organization.command.test.ts`, `reject-…`, `block-…`, `unblock-organization.command.test.ts` — #1821: `approve-organization.command.test.ts` carries the transaction properties (commit failure, optimistic lock, notice order, auto mode); the other three the guard, version and reason handling
- [x] T022 [P] [US1] Failing co-located tests for the restriction Commands (`organization.allow_lists_replace`, `organization.allow_list_patch`) and `organization.sales_channels.set` in `packages/modules/organizations/src/backend/commands/` — US1a (#1821) did the restriction half, `commands/allow-list.commands.test.ts`, and the sales-rep Commands of R-16.7, `commands/sales-rep-assignment.commands.test.ts`; `organization.sales_channels.set` is US1b's — done in US1b: `commands/set-sales-channels.command.test.ts`
- [x] T023 [P] [US1] Failing parity contract test per method in `backend/test/contract/organizations/organization-command-port.test.ts` — #1821 US1a: every method but `setSalesChannels`; `update` and `setCustomFieldValues` against the deprecated narrow ports (R-16.2); plus `source`, unclaimed extension, `expectedVersion` and the refusals. US1b: `setSalesChannels` against `PUT …/sales-channels`, with a probe of the membership entries, their actor and the access cache; `source`, `expectedVersion` ignored, `UNKNOWN_SALES_CHANNEL` vs the route's `VALIDATION_FAILED`, the empty set, `404`. `admin-sales-channels.contract.test.ts` asserts the Command's entry beside the membership rows
- [x] T024 [P] [US1] Failing worker integration test (create under a parent, `setParent` of an existing branch, approve, block/unblock under `withSystemScope` with no administrator; hook veto rolls back; unclaimed extension refused; `source` recorded beside a `system` actor, a malformed `source` refused `VALIDATION_FAILED` with nothing written — D-293.6) in `backend/test/integration/organizations/organization-command-port.worker.test.ts` — #1821 US1a, without the sales-channel parts; the veto is the `example` deployment's `command_hook_fixture` on `organization.create`
- [x] T025 [P] [US1] Failing delegation tests (the deprecated ports write identical entries) in `backend/test/contract/organizations/organization-narrow-ports-delegate.test.ts` — #1821

### Implementation (after #1866)

- [x] T026 [US1] Convert approve/reject/block/unblock to Commands in `packages/modules/organizations/src/backend/commands/{approve,reject,block,unblock}-organization.command.ts`; `OrganizationModerationService.transition` runs them and loses its post-commit `auditLogService.record` (`packages/modules/organizations/src/backend/services/organization-moderation-service.ts`); `handleNewlyRegistered` approves through the same Command — **land this first** (unblocks `specs/188-policy-points/`) — #1821: one shared `commands/moderation-transition.ts`; the service now takes the Command Bus instead of the audit port and event bus, and the auto-approval runs under `withSystemScope`; contract test `backend/test/contract/organizations/moderation-commands.contract.test.ts`
- [x] T027 [US1] Convert restriction writes to Commands and remove their `recordAuditFromContext` calls in `packages/modules/organizations/src/backend/services/organization-restriction-service.ts` — #1821: the factories are `commands/allow-list.commands.ts`; the service runs them on the bus (its second constructor argument is the bus now). Also R-16.7: `commands/sales-rep-assignment.commands.ts`, the hand audits of `sales-rep-assignment-service.ts` removed. R-16.4: the moderation notice moved to an organizations subscriber of `organization.status_changed.v1`, whose payload gained `notifyCustomer`
- [x] T028 [US1] Make the sales-channel assignment a Command `organization.sales_channels.set` in `packages/modules/organizations/src/backend/commands/set-sales-channels.command.ts`, writing through `sales_channels`' seam on the Command's transaction (per T001) — #1821 US1b, on #1926's enlisting writer (PR #1928): `replaceChannelsForEntity` on `ctx.em`, so the membership entries commit with the Command's `organization` entry (`before`/`after` `{ salesChannelIds }`) and the cache drop waits for the commit (R-16.1); `before` is the writer's own in-transaction read, answered as the new `MembershipMutationResult.previousChannelIds` (review of #1935); `skipAudit` when the writer answers `changed: false`; rollback under a failing parent held by `backend/test/contract/organizations/organization-sales-channels-rollback.contract.test.ts`; the 404 and the channel guard run inside the Command, the unknown-channel code chosen by the caller (R-16.5)
- [x] T029 [US1] Point every admin route of `contracts/organization-command-port.md` at the shared factories in `packages/modules/organizations/src/backend/routes.admin.ts` and `routes.sales-reps.ts` — #1821 US1a: the parent route through `makePlaceInTreeCommand` (shared with `setParent`), the sales-rep routes through the new Commands; the moderation and restriction routes through their services, which run the factories; `PUT …/sales-channels` is US1b's — done in US1b: the route runs `makeSetSalesChannelsCommand`, status codes and response unchanged
- [x] T030 [US1] Implement the widened port in `packages/modules/organizations/src/backend/services/organization-command-port.ts` and register it in `packages/modules/organizations/src/backend/index.ts` — #1821 US1a, without `setSalesChannels`; US1b added it
- [x] T031 [US1] Make `organizationWritePort` and `organizationCustomFieldWritePort` delegate in `packages/modules/organizations/src/backend/services/organization-write-port.ts` and `organization-custom-field-write-port.ts` — #1821
- [x] T032 [US1] Drain the `organization` entry of the aggregate-port ledger in `backend/scripts/check-port-shape.ts` (if US2's T042 landed first) — #1821 US1b: the ledger does not exist yet (T042), so there is no entry to drain; T042 has none to add, as the port is complete — closed by T042 (R-24.5): the ledger was born empty, the host passes signal 5
- [x] T033 [US1] "Server-side writes" section in `packages/modules/organizations/docs/organizations.md` per `specs/conventions/module-documentation.md`; changeset for `@endora-commerce/module-organizations` — #1821 US1a: *Server-side writes* in EN and PL (re-pinned), the hook-author note on `admin_patch` + `set_custom_field_values` (R-16.2), the `specs/conventions/custom-field-writes.md` list; `.changeset/1821-organizations-command-port.md`. The sales-channel row is US1b's — done in US1b: the row, a *Sales channels* paragraph and the `organization.sales_channels.set` audit bullet, EN and PL (re-pinned); both 1821 changesets extended

**Checkpoint**: Organization port complete; notify the owners of 188 and 191.

---

## Phase 4: User Story 2 — Contract surface, deprecation, and the check (Priority: P1)

**Goal**: #1820 — the rule is written, the surface classified, and the **existing**
`check:release-intent` (`backend/package.json` → `backend/scripts/check-release-intent.ts`) is extended
to enforce OD-4 with the D-293.7 exception. Nothing is built beside it
(`contracts/release-intent-contract-surface.md`).
**Independent test**: fixture pairs make every finding red and its twin green; a missing base is exit 2.
**Read first**: the header of `backend/scripts/check-release-intent.ts` (its modes, `ReleaseIntentFindingKind`,
the exit-2 rules, the `--since` / `release-changeset` placement) and `backend/test/unit/scripts/check-release-intent.test.ts`.

### Tests first

- [x] T034 [P] [US2] Failing fixture tests over the pure analysis, one red/green pair per finding kind of `contracts/release-intent-contract-surface.md` §6 — port method removed with and without a base deprecation, container name changed (frozen), method gaining an optional parameter = green, a required one = red, return narrowed = green, widened = red, additive-only narrowing in both directions, unparseable deprecation, backdated deprecation (new marker naming the base version) — in `backend/test/unit/scripts/check-release-intent.contract-surface.test.ts` — US2 PR (`feat/186-us2-contract-surface-gate`): `backend/test/unit/scripts/check-release-intent.contract-surface.test.ts`, plus the interface-set and shared-method cases of R-24.1
- [x] T035 [P] [US2] Failing tests in the same file for exit 2 (no reachable `v*` tag / shallow clone, unresolvable `--contract-base`, `--contract-base` without a value, failed `git archive`, empty base or HEAD port population, probe compiling no assertion) — the git cases over a temporary repository with a real tag — and that a `contained` branch skips the comparison — US2 PR (`feat/186-us2-contract-surface-gate`); the git cases over a temporary repository with a real tag, the CLI cases spawned
- [x] T036 [P] [US2] Failing port-shape tests for the aggregate-port signal (named port unpublished, unregistered by `ownerModuleId`, lacking `setCustomFieldValues`; stale ledger entry) in `backend/test/unit/kernel/port-shape-check.test.ts`, the existing port-shape test file — US2 PR (`feat/186-us2-contract-surface-gate`): five cases and the shipped-ledger case at the end of `port-shape-check.test.ts`
- [x] T037 [P] [US2] Failing sanctioned-break tests (D-293.7) in the same file as T034: live entry licenses exactly its finding kind (and not another kind on the same id); `contract-break-unannounced` when the `{#anchor}` is missing in EN, missing in PL, or the section omits the symbol or the D-number; `stale-contract-break`; spent entry green on an `ordinary` shape and `spent-contract-break` on a `release` shape; `contract-break-malformed` for a bad D-number, a non-tag base, a base newer than the run's, an empty `why` — US2 PR (`feat/186-us2-contract-surface-gate`)
- [x] T038 [P] [US2] Failing real-branch case in `backend/test/release/changeset-gate.test.ts`: a branch removing an undeprecated port method reds `--since`; the same branch with a valid ledger entry and upgrade-note section is green. Also US12's former T106 case: on a branch cut from `v0.113.0`, removing one method deprecated in 0.113.0 reds with `--contract-base v0.112.0` and passes with `--contract-base v0.113.0` — US2 PR (`feat/186-us2-contract-surface-gate`): the fixture workspace now carries the smallest contract surface, a `v0.1.0` tag, a `zod` and its own ledger; the former T106 case runs over `v0.1.0` / `v0.2.0`. Against the real tree: `--contract-base v0.112.0` reds the US12 removals, `v0.113.0` accepts all of them

### Implementation

- [x] T039 [US2] Move `modulePortsPopulation()` out of `backend/scripts/check-port-shape.ts` into `backend/scripts/lib/port-population.ts` (exported, unchanged behaviour) and import it back; `check:port-shape` output and read size unchanged (run `pnpm --filter backend run check:port-shape` before and after) — US2 PR (`feat/186-us2-contract-surface-gate`): `lib/port-population.ts` (`portsPopulationOf`, `modulePortsPopulation`); `check:port-shape` output byte-identical before and after
- [x] T040 [US2] Write the pure analysis `backend/scripts/lib/contract-surface.ts`: the kind registry (rows of `contracts/contract-surface.md` owned by 186, ports first — `port:<containerName>` frozen, `port:<containerName>#<method>` stable — derived through `lib/port-population.ts`, no `@api` tag), the compile probe through the TypeScript compiler API, the deprecation grammar and the deprecation-release rule (§4), the sanctioned-break matching (§5); header states the overload and dependency-type limits. Create the ledger `backend/scripts/ledgers/contract-surface-breaks.ts` (`SanctionedContractBreak`, `SANCTIONED_CONTRACT_BREAKS = {}`), its header stating the two directions and the spent rule — includes the 2026-12-01 owner ruling (B2): a `port:<containerName>` absent at HEAD is accepted when every method of it carried `@deprecated` at the base (contract §2) — US2 PR (`feat/186-us2-contract-surface-gate`): plus `port:<c>#interfaces` (R-24.1); the ledger opens with the six D-301 entries (R-24.3)
- [x] T041 [US2] Extend `backend/scripts/check-release-intent.ts`: add the ten `contract-*` / `deprecation-*` members to `ReleaseIntentFindingKind`; run the comparison inside `reportPublishedSurface` (the `--since` mode) after the existing analysis and for every shape but `contained`; add `--contract-base <ref>` (override, and alone = comparison only) beside `--since` in `main()`; base via `git describe --tags --abbrev=0 --match 'v[0-9]*' HEAD`; materialise the base with `git archive`; print the `contract-base=` line; extend the header's mode list and exit-2 list. The default mode, `--print-publish-scope` and `--publish-registry` stay byte-identical — US2 PR (`feat/186-us2-contract-surface-gate`): the ledger is read from `--root`'s tree (the release-gate fixtures carry their own); `main` is async for it
- [x] T042 [US2] Add the aggregate-port signal to `packages/cli/src/rules/port-shape.ts` and its two-way ledger (nine hosts, each entry naming the story that drains it) to `backend/scripts/check-port-shape.ts` — US2 PR (`feat/186-us2-contract-surface-gate`): signal 5 in `packages/cli/src/rules/port-shape.ts`; `HOSTS_AWAITING_AN_AGGREGATE_PORT` ships empty, every host passes (R-24.5)
- [x] T043 [US2] Estate and inventory: one sentence in the `reason` of the existing `check:release-intent` entry in `packages/cli/src/check/estate.ts` (compares against this repository's `v*` tags); extend the existing `check:release-intent` row of `specs/conventions/check-inventory.md` (family, ledger, exit-2 list); a comment at `release-changeset`'s `fetch-depth: 0` in `.github/workflows/quality.yml` naming the comparison's tags. No `check-read-sizes.ts` change (the record runs the default mode). Run `backend/test/unit/scripts/check-inventory.test.ts`, `check-read-size.test.ts` and `backend/test/unit/ci/gate-coverage.test.ts` — US2 PR (`feat/186-us2-contract-surface-gate`): the `check:port-shape` row gained signal 5 as well; `check-inventory`, `check-read-size` and `gate-coverage` tests green
- [x] T044 [P] [US2] Published guide `docs/docs/architecture/contract-surface.md` (tiers, kinds, deprecation grammar, the sanctioned-break rule) and its Polish translation under `docs/i18n/pl/docusaurus-plugin-content-docs/current/architecture/` (`docs/docs/contributing/documentation-i18n.md`); point rung 3 of `docs/docs/architecture/customisation-ladder.md` and the ports section of `docs/docs/architecture/kernel.md` at the rule and the guide, same in the Polish translations
- [x] T045 [US2] Changesets for `@endora-commerce/cli` (port-shape signal, estate reason) and `@endora-commerce/contracts` — US2 PR (`feat/186-us2-contract-surface-gate`): `.changeset/186-us2-cli-port-shape-aggregate-port.md`, `.changeset/186-us2-contracts-deprecation-grammar.md` (the two tags of R-24.2)

**Checkpoint**: from here on, every story's deprecations are checked, and a ruled break has one sanctioned path.

---

## Phase 5: User Story 3 — CustomerAccount (Priority: P2)

- [x] T046 [US3] Declare `CustomerAccountCommandPort` and move `listDueForAnonymization` / `hasDueForAnonymization` to `CustomerAccountReadPort` in `packages/contracts/src/customer-accounts.ts`; `@deprecated` per `data-model.md` § *Port disposition* (not the membership methods — `specs/191-membership-join-requests/` marks those) — #1822: plus `listDueForAnonymization` / `hasDueForAnonymization` on `CustomerAccountReadPort`; type test `packages/contracts/src/customer-accounts.command-port.test.ts`; `customerAccountPreferencePort.setPreferredLanguage` is not deprecated (R-17.4, `data-model.md` amended); changeset `.changeset/1822-contracts-customer-account-command-port.md`
- [x] T047 [P] [US3] (after #1866) Failing co-located Command tests for block, unblock, soft-delete, restore, set group, create standalone, anonymise (and update profile / mark verified if T002 found them hand-audited) in `packages/modules/customer_accounts/src/backend/commands/` — #1822: `commands/customer-account-lifecycle.commands.test.ts` (block, unblock, delete, restore, group, standalone, profile, e-mail verified — on the real bus) and the anonymisation cases moved to `commands/customer-account-anonymize.command.test.ts`. Written after the conversion's first draft rather than strictly before it; a mutation (the block's session revocation removed) was confirmed red in the worker and parity tests
- [x] T048 [P] [US3] (after #1866) Failing parity test in `backend/test/contract/customer_accounts/customer-account-command-port.test.ts` — #1822: every method; the member panel's `customer_account.admin_*` host entries left out by action (inventory finding 6); `promoteToOrganizationAdmin`, `markEmailVerified`, `anonymize` and `setPreferredLanguage` against the deprecated / buyer ports, `createStandalone` against the public registration; plus `source`, the unclaimed extension and the refusals
- [x] T049 [P] [US3] (after #1866) Failing worker test (block with no administrator ends sessions; audit actor system) in `backend/test/integration/customer_accounts/customer-account-command-port.worker.test.ts` — #1822: also the deletion's sessions, a role change against the Organization, and the refusals that write nothing
- [x] T050 [US3] (after #1866) Convert the hand-audited writes of `packages/modules/customer_accounts/src/backend/services/customer-account-lifecycle-ports.ts` to Commands, removing `auditLog.record*` / `recordAuditFromContext` there in the same change — #1822: the factories are `commands/customer-account-lifecycle.commands.ts`, `customer-account-register-standalone.command.ts`, `customer-account-anonymize.command.ts`, `customer-account-profile.commands.ts`; the hand audits of the two Organization moves stay, `specs/191-membership-join-requests/` replaces them (T026 there); the block and deletion end the sessions after commit and hold the depletion guard (R-17.1, R-17.2)
- [x] T051 [US3] (after #1866) Implement `packages/modules/customer_accounts/src/backend/services/customer-account-command-port.ts`, register it in `packages/modules/customer_accounts/src/backend/index.ts`; narrow ports delegate — #1822: `services/customer-account-command-port.ts`; the lifecycle, member-write and preference ports delegate (lazy-resolved), the work-list reads to `customerAccountReadPort`; `commands/caller-options.ts` is a copy of `organizations`' (R-17.6)
- [x] T052 [US3] (after #1866) Move the admin routes onto the port: `packages/modules/customers/src/backend/` (customer routes) and `packages/modules/organizations/src/backend/routes.members.ts`; declare the edges in both manifests; regression `backend/test/contract/customers/` — #1822: `customers`' block, unblock, delete, restore, group, custom-field, registration and sweep; `organizations/routes.admin.ts`'s member panel (the operator routes — `routes.members.ts` is the storefront's and stays on the kept ports, R-17.5); edge in `organizations`' manifest (`customers` already declares `customer_accounts`); `backend/test/contract/customers/` green unchanged
- [x] T053 [US3] Drain the `customer` ledger entry; docs section in `packages/modules/customer_accounts/docs/`; changesets — #1822: the ledger does not exist yet (T042 has not landed), so there is no entry to drain and T042 has none to add; *Server-side writes* in `packages/modules/customer_accounts/docs/customer_accounts.md`, EN and PL (re-pinned), the `specs/conventions/custom-field-writes.md` list; changesets `.changeset/1822-*.md` (contracts, customer-accounts, customers, organizations)

---

## Phase 6: User Story 4 — Order lifecycle (Priority: P2)

- [x] T054 [US4] Declare `OrderCommandPort` (without `place`), add `isTerminal` to `OrderReadPort` and `payer` to `OrderRecord` in `packages/contracts/src/orders.ts`; `@deprecated` on `orderTransitionPort`, `orderPaymentStatusApplyPort` (in `packages/modules/orders/src/ports/index.ts` if declared there) and `OrderExternalReferencePort.set` — #1823: `payer` optional on the type (R-18.7); `orderPaymentStatusApplyPort` **not** deprecated (R-18.1); type test `packages/contracts/src/orders.command-port.test.ts`
- [x] T055 [P] [US4] (after #1866) Failing co-located Command tests for `order.status_transition`, `order.payment_status_transition`, `order.comment.add` in `packages/modules/orders/src/backend/commands/` — #1823: `order-commands.test.ts`, plus the merge-shaped `order.custom_fields.update`
- [x] T056 [P] [US4] (after #1866) Failing parity test (refusal outcomes write and audit nothing; `already_there` records nothing) in `backend/test/contract/orders/order-command-port.test.ts` — #1823: parity per method (external reference against the deprecated `set`), `source`, unclaimed extension, the deprecated `orderTransitionPort` delegating
- [x] T057 [P] [US4] (after #1866) Failing worker test (status and payment status from a worker with `source: 'payment'`; comment notice sent) in `backend/test/integration/orders/order-command-port.worker.test.ts`
- [x] T058 [US4] (after #1866) Convert status and payment-status transitions to Commands in `packages/modules/orders/src/backend/services/order-transition-service.ts` and `order-service.ts`, removing their `recordWithin` calls; transition effects keep running on the Command's transaction — #1823: `commands/order-status-transition.command.ts`, `commands/order-payment-status-transition.command.ts`; guards, drain and announcements stay around the Command in the service; the audit actor is now the ambient one (R-18.2)
- [x] T059 [US4] (after #1866) Make order comments a Command in `packages/modules/orders/src/backend/services/order-comment-service.ts` (new action `order.comment.add`; buyer notice after commit) — #1823: the buyer's comment runs it too (R-18.4)
- [x] T060 [US4] (after #1866) Implement `packages/modules/orders/src/backend/services/order-command-port.ts`, register it; routes in `packages/modules/orders/src/backend/routes.ts` use the factories; `orderTransitionPort`, `orderPaymentStatusApplyPort` and `orderExternalReferencePort.set` delegate (`order-transition-port.ts`, `order-payment-status-apply-port.ts`, `order-external-reference-service.ts`) — #1823: `orderPaymentStatusApplyPort` kept, not delegated (R-18.1); the routes reach the Commands through the shared services and the merge-shaped custom-field factory
- [x] T061 [US4] (after #1866) Move in-repo consumers of the deprecated ports (`payments`, `shipments`, `quick_order` stays on placement until US11) to `orderCommandPort` — #1823: also `crm`'s propagation; `payments`' retry reads `orderReadPort.isTerminal`; the buyer's cancellation runs the module-internal helper (R-18.5); paid `comarch_xl` still on the deprecated port
- [x] T062 [US4] Drain the `order` ledger entry; docs in `packages/modules/orders/docs/`; changesets — #1823: docs (*Server-side writes*, EN and PL, re-pinned) and changesets done; the ledger does not exist yet (T042), so there is no entry to drain — closed by T042 (R-24.5): the ledger was born empty, the host passes signal 5

---

## Phase 7: User Story 5 — QuoteRequest (Priority: P2)

- [x] T063 [US5] Declare `QuoteRequestCommandPort` in `packages/contracts/src/quote-requests.ts`, with the "not offered" paragraph
- [x] T064 [P] [US5] (after #1866) Failing co-located Command tests (create on behalf, patch draft, modify, approve, assign, cancel, custom-field values) in `packages/modules/quote_requests/src/backend/commands/` — #1824: approve, cancel, assign and custom-field values in `quote-request-admin-commands.test.ts`; create on behalf and modify are measured against Postgres in the T065 parity test; patch draft is the buyer's and not on the port
- [x] T065 [P] [US5] (after #1866) Failing parity test and off-state test (owner off → 503, nothing written) in `backend/test/contract/quote_requests/quote-request-command-port.test.ts`
- [x] T066 [P] [US5] (after #1866) Failing worker test (create for a customer and approve) in `backend/test/integration/quote_requests/quote-request-command-port.worker.test.ts`
- [x] T067 [US5] (after #1866) Convert the `#audit` writes in `packages/modules/quote_requests/src/backend/services/rfq-admin-service.ts` and `rfq-service.ts` to Commands, removing `#audit` from each converted path (buyer-side paths keep theirs — out of scope) — #1824: the five operator writes on the port; every `#audit` of `rfq-service.ts` is buyer-side, and `quote_request.prepare_customer_basket` (an operator write the port does not offer) keeps its hand audit
- [x] T068 [US5] (after #1866) Implement and register `packages/modules/quote_requests/src/backend/services/quote-request-command-port.ts`; routes use the factories
- [x] T069 [US5] Drain the `quote_request` ledger entry; docs; changesets — docs and changesets landed with #1824; the ledger does not exist yet (T042), so there is no entry to drain — closed by T042 (R-24.5): the ledger was born empty, the host passes signal 5

---

## Phase 8: User Story 6 — Product and attributes (Priority: P2)

- [x] T070 [US6] Declare `CatalogProductCommandPort` and `CatalogAttributeCommandPort` in `packages/contracts/src/catalog.ts`; `@deprecated` on `CatalogProductWritePort` (all) and `CatalogProductScopeWritePort.applyScopes` (`packages/contracts/src/product-scopes.ts`) — #1825: plus `CatalogProductUpdateInput` (the `PATCH` body without `version`, R-19.7) and the named option inputs `CatalogAttributeOptionCreateInput` / `CatalogAttributeOptionPatch`; type test `packages/contracts/src/catalog.command-port.test.ts`; changeset `.changeset/1825-contracts-catalog-product-command-port.md`
- [x] T071 [P] [US6] (after #1866) Failing parity tests including reindex and cache side effects in `backend/test/contract/catalog/catalog-product-command-port.test.ts` and `catalog-attribute-command-port.test.ts` — #1825: the probe is the `product.*` events per product (what the index, page revalidation and webhooks react to) and the default channel binding on `create`; `applyScopedValues` against the deprecated `applyScopes` (R-19.1); plus `source`, unclaimed extension, `expectedVersion`, the dropped key and the owner's refusal; co-located `packages/modules/catalog/src/backend/services/catalog-command-ports.test.ts` (no database: source, version, caller options, both deprecated ports delegating). The searchable-flip reindex is not probed: the harness's reindex runner is a stub
- [x] T072 [P] [US6] (after #1866) Failing worker test (PIM-style scoped apply with `source`) in `backend/test/integration/catalog/catalog-product-command-port.worker.test.ts` — #1825: variant, attribute values, scoped apply and archive under `withSystemScope`, `source` beside the `system` actor, an attribute definition, the refusals
- [x] T073 [US6] (after #1866) Implement both ports in `packages/modules/catalog/src/backend/services/catalog-command-ports.ts` over the existing Commands of `catalog-admin.service.ts`; register in `packages/modules/catalog/src/backend/index.ts`; move any route-side side effect into the shared path — #1825: the service methods take a trailing `caller` (R-19.4, local `commands/caller-options.ts`); new `setAttributeValues` (R-19.2); the routes already call those methods, so they run the same Commands unchanged; the searchable-flip reindex is shared with the container's instance (`shareSearchReindexEnqueuer`, R-19.6)
- [x] T074 [US6] (after #1866) Make `catalogProductWritePort` and `catalogProductScopeWritePort` delegate (`packages/modules/catalog/src/backend/services/catalog-write-ports.ts`); move in-repo consumers (`pim_connector`, `import_export`, `erp_connector` where they use them) — #1825: both delegate; the two attribute reads stay on the admin service (R-19.8); no in-repo module consumes either port (only tests), so no consumer moved and no manifest edge was owed; `../paid-modules` callers listed in the contract, finding 7
- [x] T075 [US6] Drain the `product` ledger entry; docs in `packages/modules/catalog/docs/`; changesets — #1825: *Server-side writes* in `catalog.md` and the connector paragraph of `catalog/url-keys-and-redirects.md`, EN and PL (re-pinned); `specs/conventions/custom-field-writes.md` list; `.changeset/1825-*.md`. The ledger does not exist yet (T042), so there is no entry to drain — closed by T042 (R-24.5): the ledger was born empty, the host passes signal 5

---

## Phase 9: User Story 7 — Project (Priority: P2)

- [x] T076 [US7] Declare `ProjectCommandPort` (with its `Container name:` marker in the registering change, per the file's rule) and add `customFieldValues` to `ProjectRecord` in `packages/contracts/src/projects.ts` — #1828: also `version` and `configurationVersion` on the record (R-22.3), `ProjectUpdatePatch`, `ProjectCloseInput`; type test `packages/contracts/src/projects.command-port.test.ts`; `.changeset/1828-contracts-project-command-port.md`
- [x] T077 [P] [US7] (after #1866) Failing parity test (stage guard veto on `moveToStage`) and off-state test in `backend/test/contract/projects/project-command-port.test.ts` — #1828: parity for all twelve methods, the guard veto on `moveToStage` and `close`, `source`, extensions, both `expectedVersion` tokens, the 403 without an administrator, off-state
- [x] T078 [P] [US7] (after #1866) Failing record test (`projectReadPort` carries `customFieldValues`) in `backend/test/contract/projects/project-read-port.custom-fields.test.ts` — #1828, with an `adminAccess: 'hidden'` field; `project-read-port.contract.test.ts` updated for the three new members
- [x] T079 [P] [US7] (after #1866) Failing worker test in `backend/test/integration/projects/project-command-port.worker.test.ts` — #1828
- [x] T080 [US7] (after #1866) Implement and register `packages/modules/projects/src/backend/services/project-command-port.ts`; fill `customFieldValues` in the read port's mapper — #1828: over the routes' own service methods, split into the write and the route's rendering (R-22.1); `commands/caller-options.ts` copied (R-18.6, refs #1961); `source` joins `PROJECTS_AUDIT_KEYS`; the shared `projects.project.custom_fields_update` builder (R-22.7). No narrow port to deprecate, no in-repo consumer to move
- [x] T081 [US7] Drain the `project` ledger entry; docs (with the investor example of the contract); changesets — #1828: docs (*Writing projects from another module*, EN and PL, re-pinned), `specs/conventions/custom-field-writes.md` list, `.changeset/1828-projects-command-port.md`; the ledger does not exist yet (T042), so there is no entry to drain — closed by T042 (R-24.5): the ledger was born empty, the host passes signal 5

---

## Phase 10: User Story 8 — Category (Priority: P3)

- [x] T082 [US8] Declare `CatalogCategoryCommandPort` in `packages/contracts/src/catalog.ts`; `@deprecated` on `CatalogCategoryWritePort` (`listAll` → `catalogCategoryReadPort.listAll`) — #1826: with `CategoryMoveInput`; type test `packages/contracts/src/catalog.category-command-port.test.ts`
- [x] T083 [P] [US8] (after #1866) Failing parity test (navigation cache refresh on move) and a no-double-audit test for thresholds in `backend/test/contract/catalog/catalog-category-command-port.test.ts` — #1826: every method, the delegation of the deprecated port, `source`, extensions, refusals; worker test `backend/test/integration/catalog/catalog-category-command-port.worker.test.ts`; DB-free `packages/modules/catalog/src/backend/commands/category.commands.test.ts`
- [x] T084 [US8] (after #1866) Make thresholds a Command `category.inventory_thresholds.set` in `packages/modules/catalog/src/backend/services/category-admin.service.ts` (removing its `command-coverage-ignore`) and narrow `inventory`'s own audit to its settings in `packages/modules/inventory/src/backend/` — #1826: every category Command is a factory in `commands/category.commands.ts`, run by the service; `inventory`'s summary drops `perCategoryCount` and is not written for a categories-only patch (R-20.3)
- [x] T085 [US8] (after #1866) Implement and register the port; `catalogCategoryWritePort` delegates; move in-repo consumers (`inventory`) — #1826: `services/catalog-category-command-port.ts`; `create` / `update` of the deprecated port skip the input parse (R-20.4)
- [x] T086 [US8] Drain the `category` ledger entry; docs; changesets — docs (`catalog/category-server-side-writes.md`, EN + PL) and changesets landed with #1826; the ledger does not exist yet (T042), so there is no entry to drain — closed by T042 (R-24.5): the ledger was born empty, the host passes signal 5

---

## Phase 11: User Story 9 — Opportunity (Priority: P3)

- [x] T087 [US9] Declare `OpportunityCommandPort` and add `customFieldValues` to `OpportunityRecord` in `packages/contracts/src/crm.ts`; `@deprecated` on `OpportunityTransitionPort.applyStatus` — #1827: plus `OpportunityTransitionInput`; `customFieldValues` optional on the type (R-21.4); type test `packages/contracts/src/crm.command-port.test.ts`
- [x] T088 [P] [US9] (after #1866) Failing parity test (guard veto outcome) and off-state test in `backend/test/contract/crm/opportunity-command-port.test.ts` — #1827: parity per method (`setCustomFieldValues` against the route's values-only `PATCH`), the veto and the other refusals as outcomes, `source`, extension and `source` refusals before the guards run, `expectedVersion`, the comment with no administrator, delegation of the deprecated port
- [x] T089 [P] [US9] (after #1866) Failing worker test in `backend/test/integration/crm/opportunity-command-port.worker.test.ts` — #1827
- [x] T090 [US9] (after #1866) Implement and register `packages/modules/crm/src/backend/services/opportunity-command-port.ts`; the transition port delegates; fill `customFieldValues` in the read mapper — #1827: the routes and the port call the same service methods, each gaining a `caller` for `withCallerOptions` (`commands/caller-options.ts`, R-21.6); the Change history tab drops a caller's `source` (R-21.7)
- [x] T091 [US9] Drain the `opportunity` ledger entry; docs; changesets — #1827: *Server-side writes* in EN and PL (re-pinned), the `custom-field-writes.md` list, `.changeset/1827-contracts-opportunity-command-port.md` and `1827-crm-opportunity-command-port.md`; the ledger does not exist yet (T042), so there is no entry to drain — closed by T042 (R-24.5): the ledger was born empty, the host passes signal 5

---

## Phase 12: User Story 10 — Task (Priority: P3)

- [x] T092 [US10] Declare `TaskCommandPort` and add `customFieldValues` to `TaskRecord` in `packages/contracts/src/tasks.ts`; `@deprecated` on `TaskWritePort` — #1829: also `TaskUpdatePatch` (the fields of `tasks.task.update`), `TaskAssigneesChange`, `TaskStatusMove`, and `setParent` / `setPriority` / `setTags` / `setAssignees` / `setPrivate` (R-23.1 changed, R-23.4); type test `packages/contracts/src/tasks.command-port.test.ts`; `.changeset/1829-contracts-task-command-port.md`
- [x] T093 [P] [US10] (after #1866) Failing parity and off-state tests in `backend/test/contract/tasks/task-command-port.test.ts` — #1829: parity for all nineteen methods (the five one-Command methods of R-23.1, changed, each asserting exactly one audit row) (`createMany` and `deleteInContext` against the deprecated port), the status move's refusals, `source`, extensions, the seven methods refused with no administrator, a private Task read-only to the system, off-state
- [x] T094 [P] [US10] (after #1866) Failing worker test (publish notifies assignees) in `backend/test/integration/tasks/task-command-port.worker.test.ts` — #1829
- [x] T095 [US10] (after #1866) Implement and register `packages/modules/tasks/src/backend/services/task-command-port.ts`; `taskWritePort` delegates (`task-write-port.ts`); move `projects`' stage-task calls to the new port with an unchanged `nonBindingDependencies` declaration — #1829: over the routes' own service methods, split into the write and the route's rendering (R-22.1), one Command per method, the `PATCH`'s pre-checks shared as `TaskService` helpers (R-23.1); `commands/caller-options.ts` copied (R-18.6, refs #1961); `source` joins `TASKS_AUDIT_KEYS`; one `tasks.task.custom_fields_change` factory over a merge (R-23.8); `taskWritePort` is a two-method object over the same service; `projects` resolves `taskCommandPort` under the same `degrades-without` edge, renamed
- [x] T096 [US10] Drain the `task` ledger entry (the ledger is now empty — delete it, as its header says); docs; changesets — #1829: docs (*Writing tasks from another module*, EN and PL, re-pinned; Projects' page and its module reference), `specs/conventions/custom-field-writes.md` list, `.changeset/1829-*.md` (contracts, tasks, projects); the ledger does not exist yet (T042), so there is no entry to drain — closed by T042 (R-24.5): the ledger was born empty, the host passes signal 5

---

## Phase 13: User Story 11 — Order placement with a payer (Priority: P3)

**May ship in a later release than Phase 6, as an additive method.**

US11 (T097–T101) continues in issue #1887.

- [ ] T097 [US11] Add `place` and `OrderPlaceOptions` to `OrderCommandPort` in `packages/contracts/src/orders.ts`
- [ ] T098 [P] [US11] (after #1866) Failing integration tests: payer allowed (billed to payer, record carries `payer`), payer refused (related-payer refusal, nothing written), `related_payers` off, stock and credit effects identical to checkout, one audit entry, in `backend/test/integration/orders/order-command-port.place.test.ts`
- [x] T099 [US11] (after #1866) Wrap placement in a Command `order.place` in `packages/modules/orders/src/backend/services/order-service.ts` (`order.place_on_behalf` stays the action when an administrator places for a customer; its post-commit `auditLog.record` moves inside), with the admin create route and the buyer checkout running it — done by #1887 (branch feat/1887-order-place-command)
- [ ] T100 [US11] (after #1866) Implement `place` on the port; `@deprecated` on `OrderPlacementPort` in the same change; move `quick_order` to the new method
- [ ] T101 [US11] Docs; changesets

---

## Phase 14: Polish and release preparation (0.113.0)

- [x] T102 [P] Upgrade note for 0.113.0 (every deprecation: old call → new call; the comparison) in `docs/docs/upgrading-an-instance.md` and its Polish translation — #2065 (release `0.113.0`): *Deprecated ports: the old call and the new one* (`{#after-0-113-0-deprecations}`), EN and PL, now in `docs/docs/upgrading-an-instance/0.113.0.md` since each release's notes have a page of their own
- [x] T103 [P] Open a tracking issue (labels per the repository's practice) for the paid modules' migration off the eight superseded ports, to be done after 0.113.0 publishes and before 0.114.0 — #2068 is the tracking issue; it was closed after the paid set moved off the deprecated ports
- [ ] T104 Run `pnpm --filter backend exec tsx scripts/check-release-intent.ts --since origin/master --contract-base v0.112.0` on the release branch: expect zero contract findings, `ruled=0` (SC-003)
- [ ] T105 Full verification: `pnpm -r run typecheck`, `pnpm -r run lint`, `pnpm --filter backend run test:unit:fast`, `pnpm --filter '!backend' run test`, `check:port-shape`, `check:port-dependencies`, `check:port-catches`, `check:command-coverage`, `check:custom-field-writes`, `check:module-boundary`, and a `workflow_dispatch` of `.github/workflows/backend-suite.yml` on the branch (D-198)

---

## Phase 15: User Story 12 — Removal (Priority: P3) — on the 0.114.0 branch only

- [x] T106 [US12] **N/A for US12** (architect verdict, 2026-12-01): the instrument this task tests is US2's (`--contract-base`, the contract-surface comparison, `SANCTIONED_CONTRACT_BREAKS`: T034–T043, open), so it cannot fail a removal yet; on `v0.113.0` the script ignores the unknown flag (both bases give the same verdict: red without a changeset, green with one). The removal was checked by hand against the `@deprecated since 0.113.0` markers at `v0.113.0`. The case moves to US2 as an acceptance case of T038, run against `v0.113.0` / `v0.114.0`. Frozen `port:<containerName>` entries vs whole-port removal: owner ruling of 2026-12-01 on #2107 adopts the derived rule (a port whose every method was `@deprecated` at the base may be removed whole); contract §2/§6 and `specs/conventions/contract-surface.md` are amended, and T040/T041 implement it in US2's check
- [x] T107 [US12] Remove every port and method listed as deprecated in `data-model.md` § *Port disposition* (not the membership methods, which spec 191 schedules) from `packages/contracts/src/` and their delegating implementations from the owner modules — the eleven ports, each member checked against its marker at `v0.113.0`; `orderPlacementPort.placeOrder` stays (not deprecated in 0.113.0). Two consumers on `master` still used removed members and moved: `related_payers` (`organizationWritePort.create`) and `organizations`' invitation accept and e-mail verification (`customerAccountMemberWritePort.create` / `.markEmailVerified`)
- [x] T108 [US12] Grep `backend/test/**` and `packages/**` for every removed name (AGENTS.md trap: deleting a file) and re-derive anything derived from them (port-dependency ledgers, read sizes) — tests that only proved a delegate removed, the rest moved to the replacement; module docs EN + PL re-pinned. No ledger names a removed port; read sizes left to the release sweep (`check-estate.md`, inside the band)
- [x] T109 [US12] Upgrade note for 0.114.0 (EN + PL) and changesets (minor in `0.x`, D-225); the 0.114.0 release pull request also removes every spent `SANCTIONED_CONTRACT_BREAKS` entry (SC-007) — **partial**: changesets `.changeset/186-t107-*.md`, `186-t108-pim-connector-docs.md`; the upgrade-note section for `docs/docs/upgrading-an-instance/0.114.0.md` (EN + PL) is still owed, and the ledger does not exist yet (T040), so there is no spent entry to remove — **done 2026-12-01**: changesets (contracts and the six owner modules minor, with a Breaking change paragraph; `related_payers` and `pim_connector` patch); the note is `docs/docs/upgrading-an-instance/0.114.0.md` § *The ports deprecated in 0.113.0 are removed* (`{#after-0-114-0-removed-ports}`) and its Polish twin. No spent `SANCTIONED_CONTRACT_BREAKS` entry exists to remove: the ledger is US2's T040

---

## Dependencies and execution order

- Phase 1 (inventory) → Phase 2 (foundation) → everything else.
- US2 (Phase 4) is pure tooling: it may land before or in parallel with US1; its T042 ledger is drained
  by each story's last task. T039 (the population move) lands before T040 and T042.
- All "Declare" tasks (T019, T046, T054, T063, T070, T076, T082, T087, T092, T097) may merge before
  #1866. Everything marked (after #1866) waits for it.
- After #1866: **US1 first** (T026 before anything else in it). Then US3, US4, US5, US6, US7 may run in
  parallel — different owner modules — except that US3 touches `organizations` (`routes.members.ts`) and
  must not run beside US1's route work. US8–US10 after, US11 last, US12 only in the next release.
- Within a story: tests → conversion → port → delegation → consumers → ledger/docs/changeset.

## Parallel examples

- Phase 1: T001–T009 all at once (read-only).
- US1 tests: T021, T022, T023, T024, T025 together.
- After US1: US4 (orders), US5 (quote_requests), US6 (catalog products), US7 (projects) by four agents.

## Implementation strategy

MVP = Phase 1–3 (Organization port), which unblocks 188 and 191. Then Phase 4 so every later
deprecation is checked. Then the P2 aggregates, the P3 aggregates, placement, and — in the next
release — the removals. Each story is independently shippable; a story that slips leaves its narrow
ports undeprecated, which is safe.

## FR → task trace

| FR | Tasks |
| --- | --- |
| FR-001, FR-010, FR-011, FR-014 | T012–T014, T036, T042, each story's declare/drain task |
| FR-002, FR-003, FR-013 | T015, each story's parity test and conversion task |
| FR-004, FR-005, FR-007 | T024, T049, T057, T066, T072, T079, T089, T094 |
| FR-006, FR-008, FR-009, FR-012 | each story's declare task and parity test |
| FR-015 | T054, T076, T078, T087, T092 |
| FR-020 … FR-028 | Phases 3, 5–13 |
| FR-030 | T016, T044 |
| FR-031, FR-035 | T019 and each declare task, T106–T109 |
| FR-032 | T017, T044 |
| FR-033, FR-034 | T034, T035, T038–T041, T043 |
| FR-036 | each story's changeset task, T045 |
| FR-037 | T037, T038, T040, T041, T109 |
