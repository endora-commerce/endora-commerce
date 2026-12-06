---
description: "Tasks for 189: declared command middleware, and narrowing D-156.4 (D-296)"
---

# Tasks: 189-command-middleware

**Input**: `spec.md` (ruling D-296, with the owner rulings of 2026-11-23: D-296.8 to D-296.10 and
D-296.5/D-296.6 as amended), `plan.md`, `research.md`, `contracts/`.
**Tests**: mandatory (Principle III). In each phase every RED task lands before its GREEN task and
fails for the stated reason first. `[FR-…]` is the trace.

## Format: `[ID] [P?] [Story] Description`

- **[P]** can run in parallel (different files, no dependency on an unfinished task).
- Paths are repository-relative.
- Every merge request branches from `origin/master` in its own worktree
  (`scripts/setup-worktree.sh`). Never `git stash`; never a `pgrep -f` wait loop.

---

## Phase 1: Setup (P1 merge request `feat/189-p1-command-middleware`, release 0.113.0)

- [x] T001 Check whether `specs/188-policy-points/` has merged `ModuleOrigin`/`MODULE_ORIGINS` into
  `packages/contracts/src/modules.ts`. If it has, consume it, skip T004's type half, and confirm it
  matches `specs/189-command-middleware/contracts/module-origin.md` §1 exactly (`core` /
  `deployment` / `package`; this feature owns the contract, D-296.10). If it has not, land it here
  exactly as §1 states and tell the 188 author. *Status: 188 had not landed it; landed here exactly as `contracts/module-origin.md` §1 states.*
- [x] T002 Run `pnpm run build:packages`, then record the baseline for SC-002: write
  `packages/platform/src/commands/middleware/bus-overhead.bench.ts` (10 000 no-op Commands on a
  recording audit port, no middleware) and note the median in the merge-request description. *Status: baseline median ≈ 37.8 ms per 10 000 Commands (3 runs: 37.76 / 37.81 / 38.29 ms).*

## Phase 2: Foundational (contracts and shared ordering; blocks every story)

### Contracts first (Principle II)

- [x] T003 [P] RED: `packages/contracts/src/command-middleware.test.ts`. Cover the declaration
  schema, `commandActionFilterRe` (a full action, a prefix ending in `.`; a bare `organization` matches
  only the action `organization` itself, never `organization.register`; upper case refused), the timeout caps, and
  `assertCommandMiddlewareRules` refusals (duplicate id, cap exceeded, covered filter entry).
  [FR-001, FR-003]
- [x] T004 GREEN: add `packages/contracts/src/command-middleware.ts` (contract §1). Add
  `commandMiddleware` to `ModuleManifestSchema` and `assertCommandMiddlewareRules` to
  `defineModuleManifest` in `packages/contracts/src/modules.ts`. Refuse an authored `origin` key
  with a message pointing to `contracts/module-origin.md`. Export from
  `packages/contracts/src/index.ts`. [FR-001, FR-003, FR-004] *Status: `assertCommandMiddlewareRules` lives in `command-middleware.ts` (the test imports it there) and is called by `defineModuleManifest`.*
- [x] T005 [P] RED, then GREEN: `packages/contracts/src/modules.test.ts` cases, then the changes in
  `modules.ts`: `DivergenceKind` `'command-middleware'` and its detail; `commandMiddlewareOrder` in
  `DeploymentDivergenceDeclarationSchema` (optional, `min(2)`); the `.strict()` comment corrected;
  [FR-031, FR-034]. `GUARD_SEAM_REGISTRATIONS` is **not** added here; it is P2's (T069). *Status: `.strict()` comment counts five fields.*
- [x] T006 [P] RED, then GREEN: add `COMMAND_ADMISSION_TIMEOUT`, `COMMAND_ADMISSION_FAILED` and
  `COMMAND_MIDDLEWARE_REENTRY` to `packages/contracts/src/errors.ts`, and pl and en strings to
  `packages/modules/_i18n/i18n/{en,pl}.json`. The bundle-shape and error-code inventory tests go red
  first. [FR-060] *Status: also the two reference ledgers in `backend/test/fixtures/error-code-routing/`.*

### Shared ordering

- [x] T007 RED: `packages/platform/src/commands/ordering.test.ts`, for `orderByModuleGraph`
  (dependency order, intra-module order, tie-break, contradiction, unordered pair, determinism under
  shuffled input). [FR-030, FR-031]
- [x] T008 GREEN: extract `packages/platform/src/commands/ordering.ts` from
  `packages/platform/src/commands/hooks/ordering.ts`. `orderCommandHooks` keeps its signature and
  its hook-specific errors and delegates. `packages/platform/src/commands/hooks/ordering.test.ts`
  and `registry.test.ts` stay unchanged and green. [FR-030] *Status: topological order with an optional `requiresOrder`; hook tests unchanged.*

**Checkpoint**: `pnpm --filter @endora-commerce/contracts test`, the platform hook tests green,
`pnpm -r run typecheck`.

---

## Phase 3: US1, a deployment refuses Commands it must not run (P1)

**Goal**: `admit` on every matching Command, children included, fail-closed.
**Independent test**: spec US1.

- [x] T010 [P] [US1] RED: `packages/platform/src/commands/middleware/registry.test.ts`. Cover
  register and seal, every composition refusal in contract §5 except ordering, overlap detection,
  the tie-break, stale order entries, `plan()`, and `CommandMiddlewareOriginError` for an `admit`
  of origin `package`. [FR-002, FR-004, FR-031]
- [x] T011 [US1] GREEN: `packages/platform/src/commands/middleware/{types,errors,registry,filter,budget,origin}.ts`.
  The origin ALS follows `commands/hooks/origin.ts`. The budget races a timer and aborts an
  `AbortController`. [FR-002, FR-004, FR-013]
- [x] T012 [US1] RED: `packages/platform/src/commands/command-bus.middleware.test.ts`, admission
  half:
  - the root is admitted before `transactional` (spy order);
  - a child is admitted before its `capture`, and so is a hook-started child;
  - admission happens before `assertExtensionsClaimed`;
  - the frozen meta has the exact key set, with no `data` and no `em`;
  - `organizationId` is the organisation for `single-org` and null for the other modes;
  - a refusal leaves no row and no audit entry (recording audit port);
  - the first refusal stops later admits;
  - a refused child caught by the parent leaves the parent's entry intact;
  - timeout and arbitrary-throw mapping, with the log carrying the class and not the message;
  - `module.activation.set` is exempt;
  - re-entry from `admit` is refused.

  [FR-010 – FR-015]
- [x] T013 [US1] GREEN: in `packages/platform/src/commands/command-bus.ts`, add
  `CommandBusOptions.middleware`, a private `admit()` called from `run` (after
  `resolveCommandActor`, before `events.run`) and from `execute` (after the hook-cycle check), a
  re-entry check at the top of `run`, and the `RunState` run record. Export `CommandRefusedError`,
  the handler types and `currentCommandMiddlewareOrigin` from `packages/platform/src/commands/index.ts`.
  Add `ADMISSION_EXEMPT_ACTIONS` beside the bus. [FR-010 – FR-015] *Status: the no-middleware path is the master body verbatim (an extra async frame cost ~10 %).*
- [x] T014 [P] [US1] RED, then GREEN: a new `packages/platform/src/lifecycle/commands/activation.commands.test.ts`
  that asserts `ADMISSION_EXEMPT_ACTIONS` names the action the activation Command uses. [FR-014] *Status: green on arrival: the constant landed with T013.*
- [x] T015 [US1] RED: `packages/platform/src/kernel/module-context.test.ts` and
  `packages/platform/src/kernel/compose-modules.test.ts`. `ctx.commandMiddleware` stamps the module
  id, refuses after seal, refuses without a registry, and `composeModules` seals after the hook
  registry and before boot hooks. [FR-002] *Status: context cases appended to `module-context.test.ts`, composer cases to `compose-modules.test.ts`.*
- [x] T016 [US1] GREEN: add the `ctx.commandMiddleware` member to `packages/platform/src/kernel/module-context.ts`.
  In `packages/platform/src/kernel/compose.ts`, add `commandMiddlewareRegistry` and
  `commandMiddleware` options and the seal, and log `kernel.command-middleware` once at boot.
  [FR-002, FR-034]

## Phase 4: US2, a deployment or package observes every Command (P1)

- [x] T020 [US2] RED: the observation half of `command-bus.middleware.test.ts`:
  - commit, rollback, hook veto, refused root, and a refused child that was caught;
  - names-only `notedFields`, and one entry per attempted Command in attempt order;
  - the caller settles before the observer is called;
  - a throw or timeout is swallowed and logged, and later runs are still observed;
  - a `package` observer gets `{ requestId }` only;
  - re-entry from `observe` is refused and logged;
  - the filter matches any action in the run. *Status: green on arrival: `scheduleObserve` and the run record were written with T011/T013; a mutation check (dispatch disabled) fails 10 of its cases.*

  [FR-020 – FR-022]
- [x] T021 [US2] GREEN: `CommandMiddlewareRegistry.observe()` (concurrent, budgeted, capped,
  `settled()`), and in `command-bus.ts` the `finally` in `run` that schedules it detached.
  [FR-020 – FR-023] *Status: observers are scheduled on `setImmediate`, so the caller's continuation runs first.*
- [x] T022 [P] [US2] RED, then GREEN: in-flight cap, drop counter and once-per-minute log in
  `registry.test.ts` with fake timers. [FR-023] *Status: green on arrival, for T020's reason.*
- [x] T023 [US2] RED, then GREEN: `backend/test/integration/platform/command-middleware-tenant.test.ts`.
  An observer reads under the caller's org context and not a system scope. Run it by hand
  (`TEST_DATABASE_URL`; D-198). [FR-024] *Status: run by hand against local Postgres/Redis; uses the new `command_middleware_fixture` overlay.*

## Phase 5: US3, switching a middleware module off removes it at once (P1)

- [x] T030 [US3] RED, then GREEN: off-state cases in `command-bus.middleware.test.ts` for `admit`
  and `observe`, with `isPresent` toggled between runs and no re-composition. Add a contract-tree
  case in `backend/test/contract/kernel/command-middleware-off-state.contract.test.ts`, where a
  fixture overlay's `admit` is switched through the effective state over HTTP. [FR-033] *Status: unit cases plus `backend/test/contract/kernel/command-middleware-off-state.contract.test.ts`, run by hand; presence toggled through `registryCache`, as 176's hook contract test does.*

## Phase 6: US4, composition is deterministic and visible (P2)

- [x] T040 [US4] RED: origin cases. A new `packages/platform/src/kernel/compose.origin.test.ts`
  covers the fallback from `overlay` and `installedPackage`. A new
  `packages/platform/src/packages/package-runtime.origin.test.ts` covers a first-party name+id
  giving `core`, an alias whose `package.json` name differs giving `package`, and an id match with a
  wrong name giving `package`. A paid-module fixture (a non-workspace package with an
  `@endora-commerce/` name) gives `package` (D-296.8). A further
  `package-runtime.origin.test.ts` case asserts that `installedPackageName` is the installed
  package's own `name` (an alias shows the real name) and that core and overlay entries leave it
  absent. **Grant case** (D-296.10, `contracts/module-origin.md` §5), written by whichever of this P1
  and 188's P1 merges second: a package granted policy participants in the divergence declaration
  still has origin `package` in the origin map, and an `admit` it declares is still refused with
  `CommandMiddlewareOriginError`.
  Add a table test for `moduleOriginOf` (`contracts/module-origin.md` §6, all four rows) in
  `packages/platform/src/lifecycle/services/module-origin.test.ts`, and a case that an installed
  first-party package keeps `ModuleIdClaimOrigin` `'package'` (so `deploymentShippedEntries` still
  excludes it) while its `ModuleEntry.origin` is `'core'`. [FR-004] *Status: the grant case is not written: 188's grant field has not landed (whichever merges second writes it).*
- [x] T041 [US4] GREEN: `moduleOriginOf` beside `ModuleIdClaimOrigin` in
  `packages/platform/src/lifecycle/services/module-origin.ts`, with the one-sentence doc addition
  on `ModuleIdClaimOrigin` (§6); `ModuleEntry.origin` and `ModuleEntry.installedPackageName`
  (set by the package loader only, from the installed `package.json` `name`; if 188's P1 has already
  added it, consume it) in `compose.ts`; the same origin map handed to every registry seal that
  reads it (this registry, and `PolicyRegistry.seal` once 188 lands); `origin: moduleOriginOf('overlay', false)` in
  `packages/platform/src/overlay/overlay-runtime.ts`; the first-party match through
  `moduleOriginOf('package', match)` in `packages/platform/src/packages/package-runtime.ts`; `backend/scripts/generate-composer.ts`
  renders `packages/platform/src/packages/first-party-modules.generated.ts`, imports the
  `publishablePackages` rule and does not restate it, and `overlay:check` covers its drift. Run
  `composer:generate` and commit the output. [FR-004]
- [x] T042 [US4] RED, then GREEN: in `packages/platform/src/composition/compose-app.ts`, build the
  registry with `isPresent` from `effectiveState`, pass it to `new CommandBus(…)` and to
  `composeModules`, derive `commandMiddlewareFrom(manifests)`, and add `commandMiddlewareOrder` to
  `ComposeAppOptions`. In `backend/src/composition.ts`, pass
  `divergenceDeclaration.commandMiddlewareOrder`. Export `CommandMiddlewareRegistry` and
  `commandMiddlewareFrom` from `packages/platform/src/composition/index.ts`. [FR-031, FR-041]
- [x] T043 [US4] RED: `packages/cli/test/divergence.test.ts` gains a `command-middleware` entry
  (rung 2, owner `null`, key `command-middleware:<module>:<id>`), no `unclassified-seam` for
  `ctx.commandMiddleware`, and the `stale-middleware-order` and `incomplete-middleware-order`
  findings. [FR-034, FR-031] *Status: in a sibling file `packages/cli/test/divergence-command-middleware.test.ts`, following 176's `divergence-command-hook.test.ts`.*
- [x] T044 [US4] GREEN: in `packages/cli/src/lib/divergence.ts`, add `SEAM_CLASSIFICATION`, the
  derivation from overlay manifests, the two findings and the remedies. `endora generate` reports
  an installed package's `admit` declaration as an error before boot (`packages/cli/src/generate/`).
  [FR-004, FR-034] *Status: `endora generate` decides first-party from the CLI's release index (name + module id).*
- [x] T045 [US4] Add one `observe` middleware to `backend/src/apps/example/modules/example_overlay/`
  (`manifest.ts` declaration plus `backend.ts` registration; it logs the duration of
  `organization.` runs). Add its reason to `backend/src/apps/example/divergence.ts`. Regenerate every
  divergence artefact (`backend/src/overlay/divergence.core.generated.*`,
  `backend/src/apps/{example,acceptance}/divergence.generated.*`) and commit them. [FR-034]

## Phase 7: US7, test-kit parity (P2)

- [x] T050 [US7] RED: `packages/test-kit/src/command-middleware/index.test.ts` covers the sealed
  registry, the recorder, `settled()`, `expectCommandMiddleware` (mismatch, phase forbidden for
  `package`) and `expectDeclaredRefusal`. [FR-040]
- [x] T051 [US7] GREEN: `packages/test-kit/src/command-middleware/index.ts`, plus the
  `./command-middleware` export in `packages/test-kit/package.json`. Run `manifests:generate` and
  `pnpm install --lockfile-only`. [FR-040] *Status: `manifests:generate` and `pnpm install --lockfile-only` changed nothing.*
- [x] T052 [US7] RED, then GREEN: in `packages/test-kit/src/server/compose-test-server.ts`, wire
  the registry exactly as `composeApp` does. Add the assertion to
  `backend/test/contract/kernel/harness-parity.test.ts` and run it by hand (D-198). [FR-041] *Status: harness-parity run by hand, green.*

## Phase 8: P1 polish

- [x] T055 Run `bus-overhead.bench.ts` with no middleware and with one synchronous `admit` and one
  `observe`. Report SC-002 and SC-003 in the merge request. [FR-035] *Status: see the report: SC-002 within noise, SC-003 ≈ 0.011 ms per Command.*
- [x] T056 Confirm that `command-bus.test.ts`, `command-bus.hooks.test.ts`,
  `command-bus.outbox.test.ts` and `command-bus-request-meta.test.ts` are unchanged in the diff and
  green. [FR-035] *Status: the six files are byte-identical to `origin/master`.*
- [x] T057 Update `backend/test/unit/kernel/published-surface.test.ts` expected sets
  (`./commands`, `./composition`, `./kernel`). *Status: `./kernel` needed no change (no new kernel export).*
- [x] T058 Write changesets for `contracts`, `platform`, `test-kit` and `cli` (minor; consumer-facing
  text; the `.strict()` note on `commandMiddlewareOrder` and older platforms). [FR-061] *Status: plus `mod-i18n`, whose bundle and manifest changed.*
- [x] T059 Hand `contracts/command-middleware-api.md` and `contracts/module-origin.md` to the
  `specs/190-overlay-full-modules/` author for #1857. [FR-062] *Status: the handoff is the merge-request report; 190 T083 is unblocked by `moduleOriginOf`.*
- [x] T060 Verify: `pnpm run build:packages`, `pnpm -r run typecheck`, `pnpm -r run lint`, the
  targeted tests, `pnpm --filter '!backend' run test`, `pnpm --filter backend run test:unit:fast`,
  the kernel contract and integration suites by hand, `pnpm run check:naming && pnpm run check:language`,
  `pnpm --filter backend run overlay:check`, and `check:divergence`.

---

## Phase 9: US5, one release of warning (P2 merge request `feat/189-p2-guard-seam-deprecation`, 0.113.0)

**Precondition**: P1 merged. **Scope**: the four guard seams only (D-296.5 as amended). Every
other root-supplied name keeps its D-156.4 behaviour, and the tests below hold that from both sides.

- [x] T068 [US5] RED: `packages/contracts/src/modules.test.ts` pins `GUARD_SEAM_REGISTRATIONS` to
  exactly `['commandBus', 'auditLogService', 'eventBus', 'emFactory']`, asserts
  `isGuardSeamRegistration('redis') === false`, and asserts that `guardSeamReplacementFor` returns a
  non-empty text for each of the four. The test's comment states that changing the list is a ruling
  that amends D-296. [FR-055]
  *Status: three cases; RED as a missing export, GREEN with T069.*
- [x] T069 [US5] GREEN: `GUARD_SEAM_REGISTRATIONS`, `GuardSeamRegistration`,
  `isGuardSeamRegistration` and `guardSeamReplacementFor` in `packages/contracts/src/modules.ts`
  (contract `guard-seam-narrowing.md` §1 and §2), exported from `packages/contracts/src/index.ts`.
  Then RED, then GREEN: add to `backend/test/contract/kernel/harness-parity.test.ts`, which already
  compares the two roots, an assertion that `composeApp`
  (`packages/platform/src/composition/compose-app.ts`) and the test-kit server
  (`packages/test-kit/src/server/compose-test-server.ts`) each register all four names as
  root-supplied (`ownerOf(name) === undefined`). It sits on the contract tree because the platform
  package cannot import the test kit, so run it by hand (D-198). [FR-055]
  *Status: the harness-parity case is static, like the rest of that file: each composition
  registers all four before `composeModules(` (`registerValues` keys, plus `registerOrm`'s for
  `emFactory`), so a module claiming one is refused and `ownerOf` stays undefined. RED against the
  unbuilt contracts dist; run by hand, 42/42.*
- [x] T070 [US5] RED: in `packages/platform/src/kernel/decoration-drain.test.ts` and
  `module-context.test.ts`:
  - an overlay decorating each guard seam composes, keeps the wrap, and logs
    `kernel.decoration.deprecated` exactly once per (module, guard seam), with the
    `guardSeamReplacementFor` text;
  - an overlay decorating `redis` composes, keeps the wrap and logs **nothing**, and its
    `kernel.decorations` entry has no `deprecated` flag;
  - an overlay decorating another overlay module's registration, or a workspace module's, logs
    nothing;
  - a package owner is still refused first.

  [FR-050, FR-053]
  *Status: a `189 T070` block in each file, adding two overlays on one seam and a core module
  still refused. RED: 6 failing cases.*
- [x] T071 [US5] GREEN: step 4 of `contracts/guard-seam-narrowing.md` §1 in `decorate`
  (`module-context.ts`), with the predicate
  `isDeploymentOverlay && ownerOf(name) === undefined && isGuardSeamRegistration(name)`, and
  `deprecated: true` on the ledger entry and the `kernel.decorations` line (`compose.ts`). [FR-050]
  *Status: the warned-once test reads the shared ledger (an earlier entry for the same module and
  name), so no extra state; `DecorationLedger.record` takes an optional `{ deprecated }`.*
- [x] T072 [US5] RED: `packages/cli/test/divergence.test.ts` gains a `deprecated-decoration`
  finding of `severity: 'warning'` for an overlay's decoration of a guard seam, and **no** finding
  for an overlay's decoration of `redis`. Every existing finding has no severity, which reads as an
  error. `backend/test/unit/scripts/check-divergence.test.ts` exits 0 with warnings only and 1 with
  any error. [FR-051, FR-053]
  *Status: the existing root-supplied `commandBus` instance case now expects no error finding. The
  exit is asserted through the new pure `divergenceExitCode`, and `endora generate`'s through
  `generateFindingsRefusal`, because both commands scan a whole tree.*
- [x] T073 [US5] GREEN: `DivergenceFinding.severity`, the new kind and remedy in
  `packages/cli/src/lib/divergence.ts`; the severity-aware exit and summary in
  `backend/scripts/check-divergence.ts` and in `endora generate` / `endora check`
  (`packages/cli/src/generate/`, `packages/cli/src/check/`). [FR-051]
  *Status: `endora check` has no divergence host (`check:divergence` is `repository-only` in
  `check/estate.ts`), so nothing changed under `packages/cli/src/check/`. No in-tree overlay
  decorates a guard seam, so every divergence artefact regenerated byte-identical.*
- [x] T074 [US5] Update the text in `contracts/guard-seam-narrowing.md` §5, 0.113.0 column:
  - `ForeignDecorationError` doc and the `decorate` comment (`module-context.ts`);
  - `ModuleEntry.overlay` doc (`compose.ts`);
  - the `decorationOrder` doc (`packages/contracts/src/modules.ts`);
  - the `foreign-order-member` remedy;
  - `specs/conventions/overlay-modules.md`.

  Every changed citation reads "D-156.4, narrowed by D-296", and says that the narrowing covers
  the four guard seams only. [FR-054]
  *Status: all five locations.*
- [x] T075 [US5] Apply `contracts/guard-seam-narrowing.md` §6 to `.specify/memory/constitution.md`
  (owner ruling D-296.9): a MINOR amendment, with the version line and Sync Impact Report per its
  Governance section. If 188's XV amendment has already landed, rebase onto it and take the next
  MINOR version. Tell the 190 author the text has landed, so 190 rewrites XV around it. [FR-054]
  *Status: 4.3.0 → 4.4.0; 188's XV amendment had not landed (`origin/master` at 4.3.0), so no
  rebase. Telling the 190 author is the merge-request report's.*
- [x] T076 Write changesets for `platform` and `cli` (minor; deprecation, replacement table,
  "refused from 0.114.0"). Then run the verification set from T060. [FR-061]
  *Status: plus a `contracts` changeset, which gained exports. Verification in the merge-request
  report.*

---

## Phase 10: US6, refusal (P3 merge request `feat/189-p3-guard-seam-refusal`, 0.114.0, `breaking change`)

**Precondition**: 0.113.0 published, and 190's ladder and upgrade page merged.

- [x] T080 [US6] RED: flip the P2 guard-seam cases in `decoration-drain.test.ts` and
  `module-context.test.ts` (including the `client.di.decorate('commandBus', …)` case and its comment
  block) to expect `GuardSeamDecorationError` with the container left unwrapped. Flip the
  guard-seam case in `packages/cli/test/divergence.test.ts` to severity `error`. Leave the `redis`
  cases from T070 and T072 unchanged: they must stay green. Grep `backend/test/**` for `decorate(`
  over each of the four names, flip `backend/test/integration/kernel/decoration.test.ts` where it
  wraps one, add one integration case that an overlay wrap of a non-guard root name still composes,
  and run that suite by hand. [FR-052, FR-053]
  *Status: 10 platform, 2 CLI and 5 `check-divergence.test.ts` cases RED. The FR-003 lifetime cases
  in `decoration-drain.test.ts`, which wrapped `commandBus`/`auditLogService` to test the `asValue`
  repair rather than the permission, moved to `redis` so the repair stays covered; the refusal is
  the `189 T080` block. The `endora generate` case now asserts the refusal, and the warning path is
  held on a stated warning in `check-divergence.test.ts`, since no kind raises one any more. No
  `decorate(` of a guard seam in `backend/test/**` or `backend/src/apps/**` (example and acceptance
  overlays wrap `pricingService` and `acceptanceProbeGreeter`), so nothing to move;
  `decoration.test.ts` wrapped none and gains the `redis` case, green before and after.*
- [x] T081 [US6] GREEN: add `GuardSeamDecorationError` to `module-context.ts` and to
  `alreadyNamesTheModule` in `compose.ts`. Set the finding severity to `error`. [FR-052]
  *Status: step 4 throws before `record`, so the 0.113.0 warning is gone with it.
  `DecorationRecord.deprecated` and `record`'s `flags` stay, never set: the type is published on
  `./composition` and nothing here retires the field. The error is not added to the `./composition`
  barrel, which is held to its consumers and has none for it.*
- [x] T082 [US6] Update the 0.114.0 column of `contracts/guard-seam-narrowing.md` §5. Rewrite the A8
  sentence in `backend/acceptance/instance-expected-state.json` that calls the `commandBus` family
  a target the fixture "could take". [FR-054]
  *Status: all six §5 rows, `specs/conventions/overlay-modules.md` rewritten to D-296.6, and the
  `module-context.ts` / `compose.ts` comments in the present tense.*
- [x] T083 Write a changeset labelled `breaking change` for `platform` and `cli`, with the body from
  `contracts/guard-seam-narrowing.md` §7. Label the pull request `breaking change`. Then run the
  verification set from T060. [FR-061]
  *Status: `.changeset/189-p3-guard-seam-refusal.md` (platform, cli; minor, D-225), plus the
  `#after-0-114-0-guard-seams` section of the 0.114.0 upgrade page, EN and PL, re-pinned. The
  `breaking change` label is the pull request's. Verification in the merge-request report.*

## Phase 11: declared erasures pass catch-all admission (issue #2161, D-296.11, 0.114.0)

- [x] T090 RED: registry, bus, form-seal and composer tests for FR-063 — `'*'` and prefix `admit`s
  let both erasures and their children through, an exact listing refuses, `observe` still runs, the
  plan lists the erasures named, the boot `warn` line, the seal order — and the customers worker
  test for the sweep's `error` line. Backend integration
  `backend/test/integration/customers/anonymization-sweep-admission.test.ts` on the `example`
  deployment's `command_middleware_fixture`. [FR-063]
- [x] T091 GREEN: `erasureActions` collected by the form seal and served by
  `FormRegistry.erasureActions()`; the composer seals the form registry before the middleware
  registry and hands it the set; guarded matchers compiled at seal; the bus's `underErasure`
  lineage flag; `isCommandAdmissionRefusal` on `./commands`; `AnonymizationSweepError` and the
  tick's `customers.anonymization.admission_refused` line. [FR-063]
- [x] T092 Contract §4 step 1a, R-22, `specs/conventions/overlay-modules.md`, the published
  command-bus, ladder and form-extension pages and the 0.114.0 upgrade section, EN and PL;
  changesets for `platform` (minor) and `mod-customers` (patch). [FR-063]

## Phase 12: an erasure carries its grant (issue #2171, D-296.12, 0.114.0)

- [x] T093 RED then GREEN, with the docs: `ErasureGrantRegistry` and `ErasureGrant`
  (`commands/erasure-grant.ts`), `ctx.erasureGrant`, `Command.erasure`, the bus's
  `COMMAND_ERASURE_UNBOUND` before root and child admission, `underErasure` from a bound erasure
  only, the composer's grant seal between the form and middleware seals, both roots and
  `composeModuleForTest`, `sealedErasureGrants` in the test kit; `customer_accounts` and
  `organizations` carry their grants. Contract §4 step 1b, R-23, the command-bus and form-extension
  pages and the 0.114.0 upgrade section, EN and PL; changesets. [FR-064]
  *Status: platform, test-kit and module tests green; the sweep-admission integration test was not
  run in the implementing environment (no PostgreSQL).*

## Phase 13: a buyer-self-service claim carries its grant (issue #2172, D-296.14, 0.114.0)

- [x] T094 RED then GREEN: `BuyerSelfServiceGrantRegistry` and `BuyerSelfServiceGrant`
  (`commands/buyer-self-service-grant.ts`) on the internal `KernelGrantRegistry`
  (`commands/kernel-grant.ts`), which `ErasureGrantRegistry` now extends; `ctx.buyerSelfServiceGrant`
  judged at the call; `Command.buyerSelfService` typed as the grant; the bus's
  `COMMAND_BUYER_SELF_SERVICE_UNBOUND` in `run`, `execute` and `checkFieldRules`, with or without
  middleware; the composer's seal before registration; both roots, `composeModuleForTest` and
  `sealedBuyerSelfServiceGrants` in the test kit. Tests: forged claim (bare `true`, copy, foreign
  grant, other composition) refused with and without middleware; module A's grant on module B's
  action refused; a grant on an undeclared action refused; an undeclared or foreign ask fails
  composition; the dry run agrees with the run; the declaring module's own Command passes. [FR-065]
- [x] T095 Every in-tree claim migrated: `customer_accounts` (`customer_account.create`,
  `register_standalone`, `register_social`) and `organizations` (`organization.register`,
  `organization.join_request.create`) ask for their grants and carry them; the port options stay
  boolean (R-25); the backend test helpers' bus binds a sealed registry; the T088 inventory lists
  the new grant-forwarding sources. [FR-065]
- [x] T096 Contract §4 step 1c, R-25, the code in `_i18n` (pl, en) and the error-code ledgers, the
  command-bus and form-extension pages and the 0.114.0 upgrade section, EN and PL; changesets,
  labelled `breaking change`. [FR-065]
  *Status: platform, test-kit and module suites and `test:unit:fast` green; the contract and
  integration suites were not run in the implementing environment (no PostgreSQL), except
  `harness-parity`, which reads sources only.*

## Phase 14: erasures declared outside a field set (issue #2189, D-296.13, 0.114.0)

Depends on T093 (the accessor and the grant seal it adds).

- [x] T097 RED: `defineModuleManifest` refuses a duplicate in `erasureActions` and an action also in
  `ruleCheckActions`, accepts a valid list (`contracts` `modules.test.ts`); the form seal joins the
  manifest actions to the field-set erasures, admits an unclaimed namespace, and raises each R-24
  refusal naming the module (`kernel/forms/seal.test.ts`). [FR-066] *(51b41f073, 2cdca8ab0)*
- [x] T098 GREEN: `ModuleManifestSchema.erasureActions` and the `defineModuleManifest` checks;
  `formDeclarationsFrom` carries the lists as `FormDeclarationsInput.erasureActions`, resolved
  through `actionOwnership`, with `duplicate-erasure-action` and `erasure-declared-twice`.
  [FR-066] *(51b41f073, 2cdca8ab0)*
- [x] T099 RED: `compose.forms.test.ts` — a manifest-declared erasure enters the sealed set and
  `ctx.erasureGrant` mints its frozen grant; an unlisted ask refuses the composition; a `'*'` and a
  prefix admit pass it, an exact admit refuses it and boot logs
  `kernel.command-middleware.erasure-admission`; an uncomposed module declares nothing. [FR-066]
  *(2cdca8ab0)*
- [x] T100 GREEN: the manifest actions feed the sealed `erasureActions()` / `erasureDeclarations()`,
  so the grant seal and `ctx.erasureGrant` mint for them unchanged. No new accessor, no bus change.
  [FR-066] *(2cdca8ab0)*
- [x] T101 `newsletter`: `erasureActions: ['newsletter_subscriber.erase_for_account']`, the grant
  asked in `registerModule` and closed over by `NewsletterErasureService`,
  `makeEraseSubscribersForAccountCommand({ erasure })`; co-located `erasure-grant.test.ts` (the
  grant is asked, carried, and its absence refused `COMMAND_ERASURE_UNBOUND`). [196 FR-029, FR-066]
  *(a11d47c07, 75c5f6387)*
- [x] T102 `forms` (`forms.entries.erase_for_account`) and `returns`
  (`return_case.erase_personal_data`, and `return_case.guest_data.erase` with a grant of its own),
  and `organizations` (`organization.join_request.erase_texts`): the same adoption, with co-located
  tests; the integration test `test/integration/customers/manifest-erasure-admission.test.ts` runs
  each of the three account erasures from the event body and from the reconciliation, the guest
  erasure from the retention sweep, and the join request's text erasure from the anonymisation
  subscriber, under the example deployment's `refuse-all-marked` admit. [FR-066]
  *(e74b0d1b3, c8fc63965, 0436cb726)*
- [x] T103 Docs: R-24, D-296.13, FR-066, the D-296.11 sentence, contract §4 step 1a,
  `specs/conventions/overlay-modules.md`, `command-bus.md`, the module pages of `newsletter`,
  `forms`, `returns` and `organizations` (join requests), the 0.114.0 upgrade section, EN and PL;
  changesets (`contracts` and `platform` minor, the four modules patch). [FR-066]
  *(d31d23129, 1c174d151)*

## Phase 15: a buyer-self-service port call carries the caller's grant (issue #2207, D-296.15, 0.114.0)

- [x] T104 RED then GREEN: the manifest field `buyerSelfServiceCalls` (duplicates refused),
  `BuyerSelfServiceCallGrant` in contracts, `BuyerSelfServiceCallGrantRegistry` on the kernel-grant
  base (several grants per action), `buyerSelfServiceCallsFrom`, the composer's seal beside the owner
  grants with the `undeclared`, `own`, `no-edge`, `unlisted` and `not-owner` refusals,
  `ctx.buyerSelfServiceCallGrant` and `ctx.buyerSelfServiceCallCheck`, both roots and
  `composeModuleForTest`, `sealedBuyerSelfServiceCallGrants` in the test kit. Tests: one grant per
  declaration; every refusal reason; the identity matrix (bare `true`, copy, owner grant, erasure
  grant, other action, other composition) and the positive case; the bus refuses a call grant as a
  Command's claim. [FR-067]
- [x] T105 The ports: `createStandalone` and `create` take `options.buyerSelfService` as the caller
  grant, `CustomerAccountCreateInput` loses the field, `prepareCreate` takes no claim; the port checks
  the claim before anything is hashed or built and puts the owner's grant on the Command. Tests under
  a tightened field rule: a call grant passes with the owner's grant on the Command; `true` and every
  other forgery are refused with nothing written and no audit entry; without the option the rule
  applies; a `@ts-expect-error` type test for the removed boolean. [FR-067]
- [x] T106 The callers: `customers` (`customer_account.register_standalone`) and `organizations`
  (`customer_account.create`) list their calls, ask for their grants once and pass them; the
  registration and the invitation acceptance pass under a tightened rule; the composed registration
  still answers `503 MODULE_DISABLED` with the owner off. Backend helpers seal the call grants; the
  T088 inventory, the published-surface and single-copy counts and the harness parity are updated.
  [FR-067]
- [x] T107 Contract §4 step 1d, R-26, the code in `_i18n` (pl, en) and the error-code ledgers, the
  CLI seam classification, the sanctioned-break ledger entry (`D-nnn.n` accepted as a ruling's item),
  the command-bus and form-extension pages and the 0.114.0 upgrade section, EN and PL; changesets,
  labelled `breaking change`. [FR-067]

---

## Dependencies and execution order

- Phase 2 blocks everything. T003, T005 and T006 run in parallel. T007/T008 run in parallel with
  them.
- US1 (Phase 3) blocks US2, US3 and US4's wiring task T042. US2 and US3 can proceed in parallel
  after T013. US4's T040/T041 (origin) can run in parallel with US1 after Phase 2. US7 needs T042.
- P2 (US5) needs P1 merged. Within P2, T068/T069 come first: T070 to T073 read the list. P3 (US6)
  needs 0.113.0 published and 190's ladder page.
- T040's grant case needs 188's per-package grant field in `DeploymentDivergenceDeclarationSchema`.
  It is written by whichever of 188's P1 and this P1 merges second.

## Parallel examples

- After Phase 2: T010 (registry tests) ∥ T040 (origin tests) ∥ T043 (CLI divergence tests).
- After T013: T020 (observe tests) ∥ T030 (off-state) ∥ T014 (exempt action).

## Implementation strategy

MVP is US1 + US2 + US3 (Phases 1–5): the bus point with gating, which is what a deployment needs
before 0.114.0 takes the wrap away. US4 and US7 complete the P1 merge request. They are required
for it, because composition determinism and harness parity are not optional (XV, FR-041). US5 and
US6 follow as separate merge requests in their own releases.
