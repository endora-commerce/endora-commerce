# Research addendum: the freeze also holds a write that moves a row out of the frozen loser (#2294)

An addendum to `research.md` R-6 (*Freezing the loser*). Decisions are stated as **decision →
rationale → alternatives rejected**. Measured on `master` `d194dcd2d`, with
`@mikro-orm/core` 7.2.13 as installed in the lockfile.

Origin: issue #2294, split out of #2239 by the architect ruling of 2026-12-04. #2239 (the stale
mapped role demoting the survivor's last Administrator) is fixed locally in `customer_accounts`
by `54735010b`. This addendum closes the general gap that made #2239 reachable.

## 0. The gap, as the code stands

FR-004 promises that, from the start, *"every write naming the loser, other than the merge's own
steps, MUST be refused as merge in progress"*. Three seams hold it (R-6). Two of them read only the
value a write **sets**:

- `packages/platform/src/tenancy/org-write-guard.ts:139-153` (`assertInScope`) reads
  `entity.organizationId` in `beforeCreate` and `beforeUpdate`. By then the entity holds the new
  value.
- `packages/platform/src/tenancy/merge-reference-guard.ts:120-131` (`#check`) reads
  `entity[reference.property]` for each declared, non-`kept` reference that is in the change set's
  payload. That is the new value too.

Both ask `mergeWriteRefusal(host, id)` (`merge-freeze.ts:151-173`) about that new value. A write
that changes `organizationId` from the frozen loser to the survivor, or to any third
Organization, names an id that is not frozen, and it passes. The third seam, tenant resolution,
does not apply: an administrator's context is never pinned to one Organization
(`merge-freeze.ts:177-191`).

These non-merge writers in this repository move a host reference off its current value, and so
reach the gap today:

| Module | Site | What moves |
| --- | --- | --- |
| `customer_accounts` | `commands/customer-account-change-organization.command.ts:378` (modes `move`, `detach_to_personal`) | an account out of its Organization. This is the #2239 path |
| `customer_accounts` | `services/customer-account-ports.ts:475` (the operator assign path) | the same |
| `quote_requests` | `commands/party-commands.ts:155` | a quote to another branch |
| `invoices` | `services/erp-sale-document-write-port.ts:187` | an ERP-imported invoice re-assigned by its source system |
| `pwa` | `services/push-preference-service.ts:83` | a push preference re-bound to the account's current Organization |
| `webhooks` | `services/webhook-service.ts:127` (`@GlobalEntity`) | a webhook's Organization |
| `organizations` | `organization.move` (`Organization.parentId`, declared by the host) | a loser's child re-parented elsewhere |

**Correction found while implementing (2026-12-05).** The last row is wrong: `Organization.parentId`
is **not** a declared reference — no `merge.participates` entry names it, and the name-derived
population (`organizationId`, `*OrganizationId(s)`) does not reach it; the host's structure step moves
the loser's children itself (`organization-merge-structure.ts`, `childrenOf`). So the source side of
D2, which reads declared references only, does **not** hold an `organization.move` of a child of the
frozen loser to another parent, and the host route checks the child's id, not its old parent's. That
row stayed open after this change; closing it was a separate decision (declare `parentId`, or refuse
in the host's re-parent Command), tracked in #2314.

**Closed by #2314 (2026-12-05): the row is held.** The reviewer ruled to declare `Organization.parentId`
as a `re_point` reference of the host, under its reserved key `host-structure`
(`packages/modules/organizations/src/manifest.ts`). The guard reads every declared, non-`kept`
reference, so an `organization.move` of a child of the frozen loser now gets `409
RECORD_MERGE_IN_PROGRESS` with `details.mergeId`, to the survivor or to any third parent. The
declaration changes no merge outcome, and the structure step stays the **only** writer of the
re-point, with no new flag, because there is no generic re-point. A participation under
`host-structure` is fulfilled by the host's `applyStructureBatch` and never becomes a participant
(`packages/platform/src/kernel/merge/registry.ts`, the `HOST_STRUCTURE_STEP_KEY` branch of `seal`).
So no participant step moves the children, and the finalize re-count, which asks only
`participantsOf(host)` (`runner.ts`, `sweepResidue`), never reads them. The other two readers of a
declaration do not write: the runtime coverage twin and `check:merge-participation` report no
finding for it, and no site outside the host's merge code sets `parent_id` in SQL. The structure
step's own move passes the guard: the loser is frozen when the start commits and announces, before
the runner runs the step, and the step runs in the merge's scope (`isMergeScopeOf`). The integration
test (`backend/test/integration/platform/merge-freeze-move-off.test.ts`) holds the 409 on the move,
the child re-pointed under the survivor once the merge completes, and exactly one audit entry naming
that child: the structure step's `organization.merge.structure`, with the merge id. All seven rows
are held.

R-6's finalize sweep does not catch these. It asks each participant for the rows **still naming
the loser**, and a row that was moved out no longer names it. It was moved without the
participant's disposition (role map, union, sum, fill-gaps) and without the merge id in its
audit entry.

## D1: Where the pre-write value comes from

**Decision.** Read the pre-write value from the MikroORM change set that the `beforeUpdate` event
already carries, `args.changeSet.originalEntity`. This adds no query and no load.

**Evidence, from the installed MikroORM source.**

- `ChangeSetComputer.computeChangeSet` (`unit-of-work/ChangeSetComputer.js:35,56`) classifies a
  change set as `UPDATE` exactly when the entity has `__originalEntityData`. It sets
  `changeSet.originalEntity = wrapped.__originalEntityData`.
- `__originalEntityData` is the comparator's snapshot (`prepareEntity`), taken when the entity was
  loaded or merged into the identity map (`UnitOfWork.js:75-76`, `156-166`). It is re-taken only
  **after** a successful update (`UnitOfWork.js:1218`). So during `beforeUpdate` it is the value as
  this `EntityManager` last saw it in the database. The snapshot is keyed by **property name**, and
  a relation holds its foreign key. That is the key `#check` already uses for `payload`.
- `commitUpdateChangeSets` dispatches `beforeUpdate` with `{ entity, meta, em, changeSet }`
  (`UnitOfWork.js:1211-1214`, `runHooks` at `941-954`). That runs before `executeUpdates`, inside
  the flush. A throw there aborts the flush, so the Command Bus transaction rolls back whole, as
  `org-write-guard.ts:34-37` already relies on.

**Which paths bypass this, and whether the current guard covers them today:**

| Path | Fires `beforeUpdate`? | Pre-write value in memory? | Covered today (new value)? | Covered after D2 (old value)? | Instances that move a host reference outside merge code |
| --- | --- | --- | --- | --- | --- |
| Unit of work: a loaded entity, mutated or `em.assign`ed, then `flush` | yes | yes (`originalEntity`) | yes | **yes** | all seven rows of §0 |
| Blind write: `em.getReference(...)`, mutated, then `flush` | yes (an `UPDATE` change set) | no. The snapshot holds the primary key only | yes | **no** (recorded gap) | 0 (`getReference(` has no call site under `packages/modules/*/src`) |
| `em.upsert` / `upsertMany` | `beforeUpsert` | no | yes (reference guard) | **no** (recorded gap) | 0 (the 18 call sites write no host reference) |
| `em.nativeUpdate`, a QueryBuilder `update`, `em.execute` / raw SQL | no event at all | no | only where the module declares `freeze: 'guarded'` and calls `assertMergeWritable(host, newIds)`, as enforced by `check:merge-participation`'s `unguarded-reference-write` | **no**, unless the site also passes the value it replaces (D2.4) | 0. A multiline search for `update "<t>" set … <ref> =` outside merge code finds only `customer_accounts`' migration `20260611T140351`. Every other hit is a `*merge*` Command running in merge scope |

So the fix closes every in-repo instance through the unit-of-work path alone. The bypass paths are
the same set the existing new-value rule already leaves to the static check. They hold no
move-out site today.

**Alternatives rejected.**

- *Re-read the row's current reference in the guard* (`select <col> from <table> where id = ?` per
  updated row). It is one query per row per flush on every declared entity, inside a unit-of-work
  event. `org-write-guard.ts:42-45` already rejected a query at flush time for that reason. It
  also reads no fresher value than the snapshot does unless it locks the row.
- *A `WHERE <col> <> ALL(:frozen)` predicate injected into updates* (a global filter on `UPDATE`).
  It turns a loud refusal into a silent zero-row update, which `org-write-guard.ts:34-37` names as
  the failure mode to avoid. It also needs a filter on every declared entity, not only
  `@OrgScoped` ones.
- *A database trigger on every holder table.* It writes other modules' schemas (Principle I). FR-046
  and the owner decision of 2026-11-27 already weighed it and did not choose it.
- *`onFlush` with `uow.getChangeSets()`.* It has the same data, but it is one more subscriber shape
  in the platform, and its refusal has the same effect as a throw in `beforeUpdate`. It buys
  nothing.

## D2: The rule

**Decision.** In `MergeReferenceGuardSubscriber.#check`, on `beforeUpdate` only, add a **source
side** to the existing **target side**:

> An update that **changes** a declared, non-`kept` reference (the property is in
> `changeSet.payload`) is refused `409 RECORD_MERGE_IN_PROGRESS` when the reference's **pre-write**
> value (`changeSet.originalEntity[property]`) names a **frozen** record of that host that the
> post-write value no longer names, unless the ambient context is that merge's own scope
> (`record-merge:<mergeId>`).

In detail:

1. **Home: the reference guard, not the org write guard.** The reference guard already holds every
   declared reference of both hosts (organization and project), whatever the entity's tenancy
   classification. That includes `@OrgScoped` `organizationId`: `CustomerAccount.organizationId`
   is declared by `customer_accounts` (`manifest.ts:275-283`), and the completeness twin refuses a
   merge start while any present module holds an undeclared reference
   (`contracts/merge-participation-check.md` §4). So one rule in one place covers
   `@OrgScoped`, `@GlobalEntity`, id arrays, text keys and polymorphic project ids.
   `org-write-guard.ts` is **not changed**. Its existing check keeps refusing any update whose
   unchanged `organizationId` is still the frozen loser, which is the "stays on the loser" case.
2. **"Names … no longer names" is per id**, using the guard's existing `idsIn` extraction: for
   every id `F` in `idsIn(original[property])` with `F` frozen, refuse if `F` is not in
   `idsIn(entity[property])`. That one formulation covers:
   - a scalar moved to the survivor, to a third record, or to `null`: refused;
   - an id array that drops the loser: refused. An array that keeps the loser and adds another id
     is already refused on the target side;
   - a text key that stops naming the loser: refused;
   - a relation-typed reference, where the original holds the foreign key and the entity holds an
     entity or `Ref`. `idsIn` finds no id in the new value, so a changed relation off the loser is
     refused. That is correct, because "in payload" means it changed.
3. **Polymorphic references.** The source side tests the **original** discriminator
   (`original[discriminator] === value`), not the new one. A row whose `contextType` was `project`
   and whose `contextId` named the frozen project is held even if the same write also changes the
   discriminator.
4. **Frozen only, not archived.** A move off an **archived** loser is not refused. After completion
   nothing races: what is left on an archived loser is `kept` history (excluded anyway),
   *survivor wins* / *stricter* leftovers, or a deferred step's rows. A hand repair of the last of
   these that moves a row to the survivor (R-4: *"repair a deferred step by hand"*) must keep
   working. The target side's `ORGANIZATION_MERGED` refusal is unchanged.
5. **Updates only, not deletes, creates or upserts.** A create and an upsert have no pre-write
   value in memory. A delete moves nothing anywhere: the participant's step re-reads and consumes
   loser-side state (R-3), so a deleted row is simply not moved, and FR-007's idempotence holds. A
   hard delete of a loser row mid-merge is a separate question (see Open questions), not this
   issue. `org-write-guard.ts:60-65` records why `beforeDelete` is unsubscribed.
6. **The exemption is the existing one.** `mergeWriteRefusal` already returns `null` inside
   `isMergeScopeOf(ctx, mergeId)` (`merge-freeze.ts:141-144,166`). Every participant step, the
   host's structure and finalize Commands, and their child Commands run in
   `withSystemScope(recordMergeScopeReason(mergeId))`. So the merge's own moves (loser to
   survivor) pass, and a write inside a **different** merge's scope does not. No new mechanism is
   needed.
7. **Implementation shape** (for the dev, not normative):
   - `merge-freeze.ts`: add `mergeMoveOffRefusal(hostType, id, ctx = getTenantContext())`, which
     returns the `RECORD_MERGE_IN_PROGRESS` `HttpError` for a **frozen** id outside its merge's
     scope and `null` for anything else, including archived. Add a `MergeFreezeState.hasFrozen()`
     (the frozen map's size is not zero) for the fast path. **Do not export either from the
     `tenancy` barrel** (`tenancy/index.ts`); both are used only by the subscriber in the same
     directory.
   - `merge-reference-guard.ts` `#check(args, changedOnly)`: when `changedOnly` and
     `mergeFreezeState.hasFrozen()` and `args.changeSet?.originalEntity` is present, apply the
     per-reference source test for each reference in `payload`, before or after the existing
     target test. A missing `originalEntity` is the blind-write gap: no refusal, and a comment says
     so.
   - Update the file header (*"Two halves"*) and `org-write-guard.ts`'s R-6 comment
     (lines 145-148) so the second points to the reference guard for the source side.
8. **Native writes, as guidance only.** A future `native*` / SQL site that **changes** a declared
   reference already has to call `assertMergeWritable(host, newIds)`. It should also call
   `assertMergeWritable(host, currentIds)` on the value it replaces, read `for update` in the same
   transaction. This is stricter than D2.4, because it also refuses an archived source, which is
   acceptable for SQL sites that have no repair role. No site needs it today (D1 table), and the
   static check cannot see which value a site passes. So this is one added sentence in
   `contracts/merge-participation-check.md` §2 and in the module-author bullet of the
   `organizations` documentation. It adds no instrument (YAGNI).

**Rationale.** FR-004's subject is the loser, not the column's new value. A row of the loser that
leaves it mid-merge escapes the participant's disposition, its audit entry with the merge id, and
the preview's count, and the finalize sweep is blind to it by construction. Holding the source
side on the same seam, with the same exemption and the same code, restores R-6's *"enforced at
three seams, and nowhere per module"*. R-6 rejected the alternative in which every participant
defends itself, as #2239 had to, as *"thirty edits, and the next one forgotten"*.

**Alternatives rejected.**

- *Put the rule in `org-write-guard.ts`*, as the issue sketched. It covers only `@OrgScoped`
  `organizationId`. It misses `@GlobalEntity` references (`Webhook`), id arrays, `parentId`, and
  the whole project host (a task moved off a frozen project). It would also need a second copy for
  those in the reference guard.
- *Put it in both guards.* That gives a double refusal path and two places to keep in step,
  for no extra coverage.
- *Refuse any update whose original value names the frozen loser, changed or not.* For `@OrgScoped`
  rows `org-write-guard` already does this through the unchanged value. For other declared
  references it would newly freeze unrelated columns of `@GlobalEntity` rows (a promotion's name
  because its `organizationId` is the loser). That goes beyond the issue and is not asked for.
- *Exempt a move whose target is the merge's own survivor* ("the merge would have done it anyway").
  That move skips the participant's disposition: a role map (the #2239 class), a *sum* or *union*
  that would collide with or duplicate the survivor's row, or *fill gaps*. The survivor is exactly
  the target to refuse.

## D3: Error shape

**Decision.** Reuse `409 RECORD_MERGE_IN_PROGRESS` with `details: { mergeId }`, the same envelope
`mergeWriteRefusal` produces. The English message names the move, for example *"This organization
is being merged; a record cannot be moved out of it until the merge completes."*. Clients key on
the code, and the code's pl/en strings already exist
(`packages/modules/_i18n/i18n/{en,pl}.json`, `errors.RECORD_MERGE_IN_PROGRESS`), so there is no new
i18n key. Amend the JSDoc of `RECORD_MERGE_ERROR_CODES.IN_PROGRESS`
(`packages/contracts/src/record-merge.ts:134`) to *"a write names, or moves a reference off, a
record a running merge has frozen"*.

**Alternatives rejected.** *A new code (`RECORD_MERGE_SOURCE_FROZEN`).* It is the same condition
from the caller's side, retryable once the merge completes. A new code means a new contract entry,
new i18n strings, and every client learning it for nothing. *Adding `details.side`.* Nobody acts
on it, and widening `details` is a contract change with no consumer.

## D4: Performance

- **No merge running (the steady state):** one `hasFrozen()` check (a `Map.size` read) per updated
  entity whose class has declared references. That is behind the `referencesOf(className)` map
  lookup the guard already does for every update. No allocation, no regex.
- **A merge running:** for each declared reference **in the payload** of an updated entity, one
  `idsIn` over the original value and one over the new value (the guard already runs a regex over
  the new value), plus one `Map.get` per id found. Typical declared references are a single UUID
  column, so that is two short regex runs and one or two map lookups per changed reference.
- **Zero queries** in every case, and no change to what MikroORM loads. The frozen set stays the
  process-local map refreshed by `b2b:record-merge:changed` and the five-minute reload
  (`merge-freeze.ts:9-29`).

No perf test is warranted. The cost is the same order as the existing target-side check.

## D5: Test plan (Principle III: each test is written red first)

**Unit, co-located** (`specs/106-module-owned-tests/contracts/module-test-ownership.md` §2):

`packages/platform/src/tenancy/merge-reference-guard.test.ts`: extend `args()` to accept an
`originalEntity`, and add a `describe('moving a reference off a frozen record (#2294)')`:

1. A scalar moved from the frozen loser to a third record is refused `409
   RECORD_MERGE_IN_PROGRESS` with `details.mergeId`.
2. The same move **to the survivor** is refused.
3. A move to `null` is refused.
4. Inside `record-merge:<MERGE>` the move passes. Inside `record-merge:<OTHER_MERGE>` and
   `withSystemScope('integration')` it is refused.
5. An **archived** source is not refused (D2.4).
6. No freeze at all: passes, and the `hasFrozen()` fast path is taken (spy, or the absence of a
   call to `refusalFor`).
7. The reference is not in the payload while the original names the loser: this guard does not
   refuse. That case belongs to `org-write-guard`, which `org-write-guard.merge.test.ts` already
   proves.
8. An id array that drops the loser is refused. An array that drops another id and keeps the
   loser is refused on the target side, as today.
9. A text key (`Counter.scopeKey`) that stops naming the loser is refused.
10. Polymorphic: the original `contextType = 'project'` with a frozen project id, and the write
    changes both discriminator and id: refused. The original discriminator is another type: passes.
11. A `kept` reference moved off the loser: passes.
12. `changeSet.originalEntity` absent (a blind write): passes. The test pins the recorded gap so
    that closing it later is a visible decision.
13. `beforeCreate` and `beforeUpsert` are unchanged (the existing cases stay green).

`packages/platform/src/tenancy/merge-freeze.test.ts`: `mergeMoveOffRefusal` returns frozen
outside scope, `null` inside its merge's scope, `null` for archived, and `null` for unknown.
`hasFrozen` follows `freeze` / `unfreeze` / `archive` / `replace` / `clear`.

**Integration, over a real composition and a real MikroORM flush**, so the true change-set shape
and `originalEntity` keys are what is tested:

`backend/test/integration/platform/merge-freeze-move-off.test.ts` (new). The setup freezes a loser
with a real `recordMergeService.begin` plus `announce`, as
`backend/test/integration/customer_accounts/organization-merge-survivor-administrator.test.ts:281-298`
does. Under an `all`-mode admin context, it loads each row and changes its reference:

| Entity | Classification | Phase | Expectation while frozen | Expectation with no merge |
| --- | --- | --- | --- | --- |
| `CustomerAccount.organizationId` (through `membershipPort.changeOrganization`, mode `move`, and the `detach_to_personal` path) | `@OrgScoped` | members | 409, row unchanged, no audit entry, no `customer_account.organization_changed.v1` | moves |
| `Address.organizationId` | `@OrgScoped` | addresses | 409 | moves |
| `QuoteRequest.organizationId` (an ORM flush, or the party command's branch change if the fixture has a tree) | `@OrgScoped` | records | 409 | moves |
| `Webhook.organizationId` | `@GlobalEntity`, declared | records | 409 | moves |
| a project-host reference (for example `ProjectMember.projectId`, or a task's polymorphic `contextId`) with a frozen **project** | per entity | — | 409 | moves |

Plus:

- **The merge's own move is exempt.** Running the real participant batch
  (`CustomerAccountMergeParticipant.applyBatch` in `record-merge:<id>`) moves the loser's accounts,
  and `{ moved: n }` matches the preview.
- **Unaffected writes.** Updating another field of a survivor row, moving a row between two
  unrelated Organizations while the merge runs, and an archived-loser leftover moved to the
  survivor after completion all succeed.

`backend/test/integration/customer_accounts/organization-merge-survivor-administrator.test.ts`
**must change**: its second case (lines 141-225) performs, as the "concurrent operator", exactly
the move off the frozen loser that this fix refuses. That case would turn red. Rework it into two:

- **The #2294 repro:** the operator's `membershipPort.changeOrganization` during the batch is
  refused `409 RECORD_MERGE_IN_PROGRESS`. The batch then moves the account with the mapped role,
  and the survivor's Administrator is untouched.
- **#2239's defence in depth stays proven:** the same race, with the operator's write made from "a
  process that has not yet learnt the freeze". Wrap the operator's write in
  `mergeFreezeState.unfreeze(...)` and re-`freeze` it afterwards, which is the real pub/sub latency
  window. The case keeps today's assertions (`{ moved: 0 }`, no demotion). The unit cases in
  `customer-account-change-organization.merge.test.ts` stay as they are.

**Full suite.** The rule changes a check that every declared entity's update passes through, so
run `pnpm --filter backend run test` (COMPLETE: unit, contract and integration, on
`pnpm run dev:infra:test`) before merging. Under D-198 a pull request does not run it. The usual
alternative is a `workflow_dispatch` of `.github/workflows/backend-suite.yml` on the branch. Also
run `pnpm --filter '!backend' run test` for the platform package's co-located tests. Look in
particular for a test that moves a fixture row off an Organization that another test left frozen.
The frozen set is process-global (`mergeFreezeState`), and test files that freeze without clearing
in `afterEach` would now leak into unrelated update tests.

## D6: Contract surface, release intent, migration, documentation

- **Contract surface** (`specs/conventions/contract-surface.md`): **not touched.**
  `assertMergeWritable`, `mergeWriteRefusal` and the subscriber keep their signatures. The new
  helper is not exported from `@endora-commerce/platform/tenancy`, so
  `backend/test/unit/kernel/published-surface.test.ts` and the barrel are unchanged. The error code
  and its `details` are unchanged. It is a behaviour tightening on a seam that already answers this
  code, so no deprecation.
- **Release intent** (`specs/conventions/release-intent.md`): the platform's emitted code changes,
  so add one changeset: `'@endora-commerce/platform': patch`. Write it for the consumer: a
  module or overlay whose ORM update moves a declared reference off a record a running merge has
  frozen now gets `409 RECORD_MERGE_IN_PROGRESS`. The JSDoc amendment in `contracts` and the
  module-documentation edits need their own patch changesets if `check:release-intent -- --since
  origin/master` asks for them (it did for `customer_accounts`' documentation in `54735010b`).
- **Migration: none.** No schema change. The frozen set is the existing in-memory one.
- **Admin surfaces, i18n, settings, command palette, permissions: none.** The admin already shows
  `RECORD_MERGE_IN_PROGRESS` through its pl/en error strings.
- **Spec and documentation amendments in the same merge request:**
  - `spec.md` FR-004: *"every write naming the loser **as the value it sets or the value it
    replaces**, other than the merge's own steps …"*.
  - `research.md` R-6 seam 2: one line pointing to this addendum.
  - `contracts/merge-mechanism.md` §4: the reference-guard row gains *"or an update that changes
    one **off** a frozen record (#2294)"*.
  - `contracts/merge-participation-check.md` §2: the D2.8 sentence.
  - `packages/modules/organizations/docs/organizations.md` *While a merge runs* (around line 1944)
    and its pl twin `docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/organizations.md`
    (around line 1867): *"a write naming it, **or moving a record out of it**, … is refused"*.
    Follow `specs/conventions/module-i18n.md` / `module-documentation.md` for the pl twin and any
    generated JSON. Check `packages/modules/projects/docs/projects.md:1199` for the same sentence
    about a project.

## D7: Recommendation: fix, do not accept

**Recommend the fix (D2).** Reasons, against the issue's "accept" alternative:

1. **"Later batches move what remains" does not cover this case.** A batch reads rows **still on the
   loser** (R-3). A row moved off is no longer on the loser. It is never re-read, never given the
   participant's disposition (role map, union, sum, fill-gaps), never audited with the merge id, and
   the finalize sweep cannot see it. Accepting means accepting rows that silently left a merge's
   scope.
2. **Accepting keeps the #2239 class open per participant.** #2239 was one participant whose step
   decided on an unlocked batch read. It took a local fix, an amended contract and a 299-line
   integration repro. Any other participant with a disposition that reads before it writes is open
   to the same race and needs its own fix. R-6 rejected exactly that (*"thirty edits, and the next
   one forgotten"*).
3. **The fix is small and cheap.** About twenty lines in one platform subscriber that already sits
   on the path, a fast path that costs a `Map.size` read when no merge runs, zero queries, no
   migration, no new code, no contract change.
4. **Its cost is bounded and retryable.** The writes that start answering 409 are the seven in §0,
   only while a merge of their Organization (or project) is running. That is the same answer those
   writers already get today for any write that **stays** on the loser. The one buyer-visible case
   is the `pwa` push preference re-bind: between the members phase and the records phase, a buyer
   whose account already moved to the survivor may get a 409 on saving push preferences. It is
   retryable, and it closes when the `pwa` step runs.

**Size, said plainly:** the issue did **not** understate the work. Code-wise it is smaller than the
issue implies, because the pre-write value is free in the change set and the exemption already
exists. Two things are larger than it says. The rule belongs in the **reference guard**, so it
also changes behaviour for `@GlobalEntity` references and the **project** host, not only
`@OrgScoped` rows. And it **turns one existing integration case red** (#2239's operator race),
which has to be reworked as in D5.

## Open questions for the reviewer

**Answered 2026-12-05.** The reviewer accepted the design and all four defaults: (1) a hard delete
of a loser row during the freeze is allowed — it is a legitimate removal, the merged result simply
lacks that row, and nothing is left inconsistent the way a silent move leaves it; (2) a move off an
archived loser after completion is allowed; (3) the propagation window is accepted, as for every
existing freeze seam; (4) no `check:merge-participation` finding for a native update while no such
site exists. The answers and their reasons are recorded in `spec.md`, *Clarifications*, Session
2026-12-05. The questions as they were asked:

1. **Hard deletes of loser rows during the freeze.** They are left out (D2.5) because they move
   nothing and the steps stay idempotent. FR-004's *"every write naming the loser"* could be read
   to include them, and `org-write-guard` deliberately does not subscribe `beforeDelete`. Owner's
   call whether that is a separate issue, or the end of the question. **[NEEDS CLARIFICATION]**
2. **Archived source left writable (D2.4).** This keeps hand repairs of deferred steps possible after
   completion. Confirm that no one expects an archived loser's leftovers to be immovable.
   **[NEEDS CLARIFICATION]**
3. **The pub/sub window.** A process that has not yet received `b2b:record-merge:changed` (normally
   milliseconds, at most the five-minute reload) still lets a move off the loser through. That is
   the same window every freeze seam has today, and #2239's local fix covers its worst known
   consequence. Closing it would need a row lock or a database read on the guard path; it is not
   proposed.
4. **The recorded gaps (blind `getReference` writes, `em.upsert`, native SQL).** No instance exists
   today. Should `check:merge-participation` grow a finding for a native **update** of a declared
   reference whose file does not read the current value, or is the D2.8 sentence enough?
