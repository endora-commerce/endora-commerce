# Research: Bulk change of the responsible person

**Spec**: `spec.md` | **Read on**: `origin/master` `1007d436b3` | **Date**: 2026-12-30

`PM/` = `packages/modules/`, `CON/` = `packages/contracts/src/`, `PLAT/` = `packages/platform/src/`.
Each entry is *decision, rationale, alternatives rejected*. A, B and the actor are used as in the spec.

## R-1 The hand-over is a module of its own

**Decision.** New switchable module `record_handovers` (`PM/record_handovers/`). It owns the run, its items, the
report, the substitution, the permission `record_handovers:manage`, the screens, the palette action and the
contribution registry `recordHandoverRegistry`. The five record-owning modules push a participant into the registry
from a contribution-only boot hook, with a `contributes-to` entry in `nonBindingDependencies`. The selection actions
stay in the record-owning modules and work without this module.

**Rationale.**
- *Principle XVII*: the hand-over can be switched off as one thing, and off it is as if never installed. A push into a
  registry that is not composed is dropped by `PLAT/kernel/contribution-sinks.ts`, so no participant needs a guard.
- *Principle I*: no participant imports another, nor the hand-over's sources. The types live in `packages/contracts`.
- *Principle IV*: one consumer, so nothing is added to the kernel. The precedent for the shape is `taskContextRegistry`
  (`CON/tasks.ts`, registered ungated by `PM/tasks/src/backend/index.ts:203`, filled by
  `PM/projects/src/backend/index.ts:289`).

**Rejected.**
- *Platform kernel plus a host module*, as `specs/192-organization-merge/` does. The merge is there because it has two
  hosts and a completeness analysis over every reference in the tree. Neither applies. A natural host would be
  `admin_users`, which cannot be switched off, so the hand-over could not be either.
- *Inside one record module* (for example `crm`): the other four would lose the hand-over when it is off.
- *A general bulk engine* that also replaces the catalog's bulk operations: one real consumer, and the catalog's run
  is about product fields, not people.

## R-2 The participant contract is complete from its first release

**Decision.** `RecordHandoverParticipant` (`contracts/ports-and-events.md` §2) is published in full with slice 5, with
the return member (`giveBack`) optional. A type without `giveBack` can be handed over for good; for a
substitution it is shown as "cannot return by itself" and is not selectable.

**Rationale.** The interface is contract surface (`specs/conventions/contract-surface.md`) from the first release that
ships it. A required member added in slice 12 would stop an overlay from compiling. The result and reason sets are
closed sets a consumer reads, so both carry `@extensible unknown values:` from the start; adding the marker later
together with a member is refused.

**People are arguments, never ambient.** Every member that judges somebody takes that administrator's id:
`access(adminUserId)`, `judge({ toAdminUserId })`, `visibleTo(adminUserId, ids)`. The run is in tenancy mode `system`
(R-7), where the ambient context does not describe the actor's reach, and the return has no actor at all. `visibleTo`
also answers for the reader of a report and for B's bell (FR-030), so one function decides all three.

**Rejected.** Separate count, obstacle and list calls that each re-derive the scope: they can disagree. One
`enumerate` plus one `judge` feeds the preview and the run alike, so the preview cannot promise what the run does not
do.

## R-3 Overlay modules

**Decision.** An overlay module joins exactly as a packaged one: a `contributes-to` entry in its manifest and a
`register` call in `ctx.onBoot`. An overlay's `backend.ts` gets an ordinary `ModuleContext`
(`specs/conventions/module-activation.md`, `overlay-modules.md`), so nothing new is needed. Slice 7 proves it with a
sample type in a test and a page for third parties. The registry refuses at boot: a duplicate `recordType`, an
`ownerModuleId` other than the registering module's own id, and a participant that names a built-in type it does not
own.

**Order.** The five built-in types run in the fixed order of FR-017, taken from `RECORD_HANDOVER_BUILTIN_ORDER` in
contracts. All others follow by `recordType`. A participant cannot ask to run earlier.

## R-4 Judging B "as B will be at that point of the run" (FR-037)

**Decision.** `judge` receives `assumed: HandoverAssumptions` = the organisations B will represent and, per record
type, the records B will hold. Two owners need an additive way to answer under an assumption:

- `SalesRepAssignmentPort.reachableOrganizationIds(adminUserId, organizationIds, { assumeRepresents? })`, a new
  method. An organisation is reachable under the assumption when it is reachable today, is itself assumed, or B holds
  the roll-up permission and its row in `organization_reach_governor` names an assumed organisation as governor.
  That is exact: A already represents every assumed organisation, so each is already a governor, and replacing A by B
  moves no governor.
- `TaskContextDescriptor.canSeeAs(adminUserId, id, assumed?)`: an optional third argument. A descriptor that ignores
  it still compiles and answers for today, which can only show an obstacle that later disappears.

**Rationale.** Without it the preview would list A's quotes as impossible in the very run that opens the customer to B
(US2 scenario 4).
**Rejected.** Running the hand-over in a transaction and rolling it back: locks, events and hooks on every record. A
rule copied into `record_handovers`: it would know other modules' visibility.

## R-5 A paired opportunity belongs to the quote type (FR-011 to FR-014)

**Decision.** `crm` registers, beside its own participant, a *companion* of `quote_request`
(`contracts/ports-and-events.md` §3). It answers (a) which quotes without an assignee are led by an opportunity A
owns, and (b) which of A's paired opportunities stay because their quote is somebody else's. The run hands (a) to the
quote participant with `heldBy: null`, so the quote must still be unassigned when it is written. `quote_requests`
therefore needs no edge to `crm`. With `crm` off the companion is absent.

When quotes are not selected, the opportunity participant itself lists A's paired opportunities as following their
quote (`selectedTypes` tells it).

**Quotes are offered only to an actor who also sees all opportunities, while quote-led mode is on** (finding F-3).
The companion states this condition as `seesAll(adminUserId)`, and `record_handovers` joins it to the quote
participant's `access` in one function (`type-access.ts`), used by the list of types, the preview, the order and the
run. Without it the type is `needs_all_records`: no quote stays behind silently, and none appears because of a record
the actor cannot see. The answer is about the actor and the mode, never about what A holds.

- *Mode off, or `quote_requests` off*: no pair is active (`QuoteLedGuard.activeQuotesOf`), pairs from earlier included.
  `seesAll` is `true`, the companion lists nothing, every opportunity is a record of its own.
- *`crm` off*: the companion is not enumerated, so there is no condition.
- *Mode switched on between preview and order, or during a run*: the condition is asked again at the order (`422`) and
  before every record, so the quote type stops with `actor_lost_access`. Opportunities reached after the switch are
  listed as following their quote.
- *`seesAll` throws*: the type is `needs_all_records`, never `complete`.

**The opportunity a quote moved for is stored with it.** `HeldRecord.because` names it, and the run writes it on the
item, moved or skipped (`because_type`, `because_id`). Such a row says that A had this opportunity, so it exists only
for somebody who may see **both** records: in report rows and totals, in B's bell count, in `endsSubstitutions` and in
the report and the bell entries of a return, whose item copies the pair. One function, `item-visibility.ts`, applies
this for every caller. If the opportunity was deleted, or `crm` is off, nobody can be shown to see it and the row is
left out.

**Rejected.** `crm` moving the quote through a port during its own step: two types would then count one record. Leaving
such a quote with A without a word: it breaks SC-001 and the answer to Q-15. Asking `crm` at reading time which
opportunity leads a quote: the pair may have changed since.

## R-6 One Command per record, with an atomic journal

**Decision.** `move` runs the owner's own audited Command. The run passes a `journal(em, entry)` callback that the
Command calls on its own transactional `EntityManager` before it commits. `EM` is a type parameter, as on
`AdminNotificationRecordPort`, because contracts import no `@mikro-orm`. It inserts the item row, with what a return
needs. The precedent for writing another module's row on the caller's transaction through a function the owner supplies
is `AdminNotificationRecordPort.recordWithin`.

**Rationale.** A crash leaves both the move and its row, or neither. After a restart the run enumerates what A still
holds, and what moved is no longer there, so nothing is written twice (FR-020). Without this, a crash between commit
and bookkeeping would lose the restore state of a record that did move.

**Rejected.** Writing the item after the Command: exactly that loss. Reconstructing it from the audit log: the log has
no operation column to search by, and a return must not depend on parsing history.

## R-7 Run lifecycle

**Decision.** The row in the database is the truth, BullMQ only wakes it (constitution X).

- Queue `record-handovers`, `jobId` = run id, concurrency 2 per worker process, registered through `ctx.worker`.
- A run is claimed by one conditional update that sets a lease (`lease_until`, renewed after every batch).
- A repeatable, data-less tick every 5 minutes enqueues: pending runs, running ones with an expired lease, runs with a
  type waiting for its module, and substitutions that are due. The shapes are `PLAT/kernel/merge/worker.ts` (job id,
  catch-up) and `PM/crm/src/backend/workers/opportunity-stall-worker.ts` (data-less tick, presence first, a probe
  before the scope is entered).
- A batch is 50 records inside one `withSystemScopeActingFor(actorId, reason, …)` from
  `@endora-commerce/platform/tenancy` (used so by `PM/catalog/src/backend/services/bulk-operation.service.ts:504`). One
  scope per batch, because each call writes an escape-hatch audit record.
- Before **each** record the run asks again: the actor is active and holds `record_handovers:manage`, and the type's
  `access(actorId)` is still `complete`. If not, the type stops with `actor_lost_access`. If B is no longer active or
  lacks the type's permission, it stops with `recipient_not_eligible`.

**Two runs over one record.** Each owner Command locks the row and requires that A still holds it. The second run gets
`no_longer_held`.

**Double click.** The order carries a client-made `requestId`, unique per orderer. A repeated request answers the first
run.

**What the ambient scope still gives.** Under `withSystemScopeActingFor` the quote, project and task rules narrow as
for that administrator (`quote-visibility.ts`; `ProjectCommandPort` and `TaskCommandPort` headers), but the
organisation filter is that of the system. The organisation reach therefore rests on `access()` alone. It is a full
reach by definition (FR-015), so the two agree as long as `access()` is asked per record. The threat model in `plan.md`
names this.

**Rejected.** Synchronous for small runs: two code paths for one promise (FR-021). One transaction per run: locks over
thousands of rows, and one failure would undo all.

## R-8 "Sees all records of the type" (FR-015), fail-closed

`resolveForAdmin` is `adminTenantScopePort.resolveForAdmin(id)`; only `allowAll: true` passes. An `unresolved` scope,
and a sales representative's `excluding` reach, do not.

| Type | `complete` needs |
| --- | --- |
| Organisation | `customers:read` or `customers:manage`; `organizations:assign-sales-rep`; `allowAll` |
| Quote request | `rfqs:handle`, which also opens the list; `allowAll`; `quote_requests.visibility` = `everyone` or `rfqs:see_all`; in quote-led mode the companion's `seesAll`: `crm:read` and `allowAll` |
| Opportunity | `crm:read`, `crm:write` and `allowAll` |
| Project | `projects:read`, `projects:write`, `projects:see_all` and `allowAll` |
| Task | `tasks:read`, `tasks:write`, and every present `TaskContextDescriptor` answers `seesAll(adminUserId)` with `true` |

**The read permission is asked by name**, the same one the type's list route asks. A write permission that was granted
without it must not make the preview count records the actor cannot open. Without the read or the write permission the
answer is `not_permitted`.

`TaskContextDescriptor.seesAll?(adminUserId): Promise<boolean>` is a new optional method. A descriptor without it
makes tasks not offered, for everybody. The `project` descriptor answers with the project row above minus the write
permission. The wildcard `*` counts as every permission.

`access` answers `complete`, `needs_all_records` or `not_permitted`. It never reads records, so it cannot depend on
whether A holds any.

**Rejected.** Counting visible against all records: the difference is what must not be told.

## R-9 Organisation: one replacement, one entry, A's place (FR-018)

**Decision.** New Command `organization.sales_rep_replace` in
`PM/organizations/src/backend/commands/sales-rep-assignment.commands.ts`. In one transaction it locks the
organisation's assignment rows, deletes those of the replaced people, and inserts B or keeps B's row. It refuses a
personal organisation with the existing `422 ORGANIZATION_PERSONAL` and one being merged with
`409 RECORD_MERGE_IN_PROGRESS`. B is inserted before the others are deleted, so the organisation has a representative
at every statement, also for the statement triggers of `organization_reach_governor`.

**B's place is a new column** `ordered_at timestamptz not null default now()`, backfilled from `created_at`. B gets the
earliest `ordered_at` of the replaced people and of B's own row. `pickDefaultAssignee`
(`PM/crm/src/backend/domain/default-assignee.ts`) sorts by `ordered_at`, then the administrator's id, as its tie-break
does today. `SalesRepAssignmentRow` gains
`orderedAt`.

- *Effect on default assignee*: none until the first replacement, because the backfill keeps the order.
- *Effect on the merge*: `merge-structure.command.ts:136-148` inserts the loser's representatives with
  `created_at = now()`. `ordered_at` takes its default, so they still go to the end.
- *Return*: needs A's `ordered_at`, whether B was there before, and B's previous `ordered_at`.

The action name is new because neither existing one describes the change. No existing hook is skipped: none of the
`sales_rep_*` actions is declared hookable (`PM/organizations/src/manifest.ts:1203-1219`). There is no domain event
for these changes today, so none is added.

**Rejected.** *Overwriting `created_at`*: the order would work without a migration, but the screen shows it as
"Assigned at" (`OrganizationSalesRepsTab.tsx`) and it would state a false date. *An integer position*: needs
renumbering and a rule for the merge's insert. *Assign then unassign in one request*: two entries, and a crash leaves
both people.

## R-10 Quotes and opportunities

**Decision.** `makeAssignQuoteRequestCommand` stays as it is. A second factory, `makeReassignQuoteRequestCommand`, uses
the same action `quote_request.assign`, the same `findVisible`, `assertAssigneeEligible` and `lockUnchangedRow`, and the
same event builder. It differs in three ways: it states whom it expects to hold the quote, it answers `unchanged`
without a write, a version or an entry, and it takes the operation id and the journal. It is published as
`QuoteRequestCommandPort.reassign`, which `crm` needs for a selected paired opportunity. There the expected holder is
the one the opportunity showed, and `orUnassigned` also accepts a quote that nobody holds. A quote that was reassigned
after the confirmation, and whose opportunity has not followed yet, is `no_longer_held` (FR-019).

`OpportunityAssignmentService.assign` is already a no-op for the same person. It gains a sibling `reassign` with the
expected holder, the operation id, the journal and no bell entry. The single route keeps calling `assign`.

**Why the same action name.** History labels, `rfq.assigned.v1` (which the paired opportunity follows,
`PM/crm/src/backend/index.ts:1070`), `crm.opportunity.assigned` and the audit coverage tests all key on it (FR-010).
Hooks are not an argument: neither action is declared hookable.

**Rejected.** An option on the existing factory that turns the no-op on: a caller of the single route could not tell
which behaviour it gets.

## R-11 Project and task

**Project.** New `ProjectService.replaceMembers(id, { replace, toAdminUserId, … })` with action
`projects.project.member_set` and the same `{ members: [...] }` before and after. It takes
`lockProjectForConfiguration` and `lockRolesShared`, computes the new set under the lock, and checks **only B**
(active, may open the project). `#assertMembers` stays for the hand-saved set (FR-009). B gets B's roles and all roles
of the replaced people, archived ones included. Rows of people who stay are not touched, so their ids survive.

**Task.** New `reassignTaskCommand` with action `tasks.task.assignees_change`, computed under `lockedTask`. It differs
from `{ add, remove }` in that a replaced person who no longer holds the task is noticed and nothing is written.
`assertMayBeAssigned` and `assertAssigneesSeeContext` are asked for B only. A private task or a draft of somebody else
is refused by `assertMayChange`; a hand-over does not enumerate either. The event is sent as today, so an open group
offer of `specs/226-department-tasks/` ends by its own rule. The bell is sent by `TaskService.#tellAssignees`, not by
the Command, so a path that does not call it stays silent.

**Rejected.** Calling `setMembers` with a computed set: it refuses when C is inactive, and it can overwrite a change
made between the read and the write.

## R-12 Operation identifier and history (FR-029)

**Decision.** `stateAfter.operationId` on every moved record, as `mergeId` is carried by the merge
(`specs/192-organization-merge/contracts/merge-participant.md` §2). For a hand-over and a return it is the run's id;
a return adds `substitutionId`. Both are identifiers, so `audit-state.md` allows them. Each module adds the two keys to
its audit key list and sentinel test.

What the screens show today, and what is needed:

| History | Today | Change |
| --- | --- | --- |
| Quote | **Nothing about assignment.** `RfqAdminService.history` reads `quote_request_events`; the assign Command writes only an audit entry | Merge the audit entries of `quote_request.assign` into the page |
| Organisation | A heading only; `SERVED_KEYS` serves no person | Serve the ids of this action, resolve names |
| Opportunity | Names only people already on the screen, others as "someone" | Resolve the two people for the reader |
| Project | Names, added and removed members | Show "part of a bulk change" |
| Task | A heading only; the person is never a row | Serve added and removed, resolve names |

**Quote history reads the audit log**, not a new `quote_request_events` type. A new event would move
`LAST_ACTIVITY` in `PM/quote_requests/src/backend/services/rfq-expiry-worker.ts:113`, which is
`max(created_at)` over those events, so a hand-over would postpone the expiry of every quote. It would also need a
wider check constraint, which the 225 branches change too, and an exclusion from the customer's history. Reading the
log has one more effect: changes made one by one, also past ones, become visible (finding F-2).

**Rejected.** A correlation column on the audit log: a kernel change for one consumer.

## R-13 Bell entries (FR-030)

**Decision.** `planReassignmentDigest(results)`, a pure function in contracts, turns per-record results into at most
one entry for B and one per replaced person. It drops the actor, inactive and removed people and zero counts. Each
module writes the entry of its own selection action, with its own bundle. The hand-over module writes the entries of a
run. B's count is first reduced to the items B may see (R-5: for a quote moved because of an opportunity, both
records). On a return the same rule for the pair applies to B as the person replaced; otherwise the count of a
replaced person stays complete.

**The actor's own entry links to the report, so it ships with the report page (slice 8).** Slice 5 writes the entries
of A and B, which link to lists that exist.

**The text is a key and its params, never a finished translation.** An entry is read later, in its reader's language, so
it is stored as `titleMessage` and `bodyMessage` with the English sentence beside them
(`specs/conventions/module-i18n.md`; precedents: `crm.opportunity.stalled_digest` in
`PM/crm/src/backend/services/crm-notifier.ts`, the bulk notices of
`PM/catalog/src/backend/services/bulk-operation.service.ts`). The bell resolves no plural groups, so each count is a
figure after a label: "Organisations: {organizations}, quotes: {quotes}, opportunities: {opportunities}, projects:
{projects}, tasks: {tasks}". Params are plain text and cannot carry another module's translated label, so types added by
modules are one sum, in a second template ending in "other records: {other}". Entries carry `sourceModuleId`.

*Rejected*: finishing the text in the recipient's language when it is written. It would name every type, but it breaks
the convention, and the entry would stay in the old language after the person changes theirs.

**Link.** To B's own list of the type with the most records: `/quote-requests?scope=mine`, `/projects?memberId=me`,
`/tasks/mine`, the opportunity list filtered by assignee. The organisation list has no filter by representative, so
there the link is the plain list (finding F-9).

## R-14 Substitution: what is stored and what "held since" means

**Decision.** The run stores `last_day` as a date only. The tick compares it with today in the zone of R-15, so a
changed zone or last day needs no rescheduling. Each item keeps `restore`, an object that only its participant reads:
identifiers, dates and booleans.

**A nullable marker `handover_ref uuid`** on the five holders (`quote_requests`, `crm_opportunities`,
`organization_sales_rep_assignments`, `project_members`, `task_assignees`) holds the id of the action that last put
this person there.

- *Quote, opportunity*: a `before update` trigger clears the marker whenever `assigned_admin_user_id` changes and the
  statement did not set a new marker. The record returns only if the marker is this run's. So a record somebody else
  took, and that later came back to B, does not return (FR-040). Approving one's own quote changes no assignee and
  keeps it.
- *Organisation, project, task*: B's row still exists with the same row id. Removing B and adding B again makes a new
  row. The marker decides whether B **leaves**: only if B's row still carries this run's marker and B was not there
  before.

**Why a trigger.** The quote's assignee is written in at least eight places, and the 225 and 208 branches edit the
same file. A rule "every writer clears it" would be broken by the first merge. A module's migration may put a trigger
on its own table (`module-migrations.md` item 4a counts it as a write); the precedent for a `before ... for each row`
trigger is `20261110T173752_organizations_tax_id_write_lock.ts`.

**Overlapping substitutions (FR-044).** A hands over to B, then D hands over to B, on the same organisation. When the
first ends, B must stay for the second. The marker is then the second run's, so B's row stays, and the second item's
"B was there before" is replaced by the first item's, in the same transaction. When the second ends first, B gets back
the first run's place and marker. Both orders end with the original holders (SC-004).

**What reached B anew (Q-17).** No assignment date is stored on quotes or opportunities, so "anew" cannot be read
later. At the organisation step of a substitution the run stores the ids B already holds there as `baseline` items,
which no report shows. At the return, what B holds there and is neither in the run nor in the baseline is listed.

**Rejected.** Comparing only the present holder: a record that went to C and back would return. Finding out from the
audit log: per record, and approve and cancel change the assignee under other actions.

## R-15 The deployment's time zone (FR-039)

**Decision.** There is no single one. The new module gets its own setting `record_handovers.time_zone`, an IANA name,
default `Europe/Warsaw`, the default of `tasks.time_zone`.

**Rationale.** What exists: `analytics.reporting_time_zone` (default UTC, and `analytics` can be switched off, after
which the answer falls back to UTC), `tasks.time_zone`, `projects.alerts_time_zone`,
`organizations.join_requests.time_zone`, `returns.time_zone`, `related_payers.time_zone`, and a zone per sales
channel. `PM/tasks/src/manifest.ts:56` explains why it does not use the analytics one, and the reason is the same
here: switching analytics off would move a return by hours. Reading another module's setting would tie the return to a
module that may be off.

**Rejected.** A new platform-wide setting that the others follow: right in the long run, but it changes four modules.
Named as a follow-up.

## R-16 The return

**Decision.** A run with `kind = 'return'`, `parent_run_id` and its own id as operation id, under
`enterSystemScope`, with no administrator as the actor. It takes the items of its parent that moved, in the order of
FR-017, and calls `giveBack`. It asks no question about the orderer (Q-20). It checks A as B was checked (FR-008).

- *A inactive*: nothing is written, the substitution becomes `blocked`, B and the orderer are told once.
- *By hand*: a holder of the permission starts a blocked return, or ends an active substitution early, with one route
  and one Command (`record_handover.start_return`). It ships with the return itself (slice 11a), so a blocked one is
  never without a way out. While A is inactive it answers `409` and changes nothing.
- *Closed meanwhile* (Q-18): not returned, unless the record was already closed when it moved, which `restore` says.
- *A type's module is off*: the type waits, the others finish. The tick resumes it when the module is present.
- *`record_handovers` itself is off*: nothing runs; due returns start on the first tick after it is on (finding F-7).
- *Bell*: sent when every type that could run is done. If a waiting type finishes later, the entry is replaced through
  `removeBySubjectWithin`, so there is still at most one unread (SC-003).

## R-17 Selection endpoints (FR-024, FR-027, FR-035)

**Decision.** One endpoint per module, like `POST /api/v1/admin/orders/bulk/status`
(`PM/orders/src/backend/routes.ts:772`), at most 200 ids, answered at once with one shared result shape. Each record is
its own Command. A record that is hidden, deleted or unknown takes one code path and answers `not_available` with the
id from the request. B is checked first: a B who is inactive or lacks the type's permission is a `422` for the whole
request (for projects only inactivity: whether B can open a project is answered per record, Q-12), because that is a
fact about B, not about a record.

*The code of that `422`* is the one each module has: `RFQ_ASSIGNEE_NOT_ELIGIBLE`, `CRM_ASSIGNEE_INVALID`,
`PROJECT_MEMBER_INVALID`, `TASK_ASSIGNEE_INVALID`. `organizations` has none: a single assignment answers
`404 NOT_FOUND` for an unknown administrator and accepts an inactive one, and `ORGANIZATION_PERSONAL` is about the
organisation. So it gets a new one, `ORGANIZATION_SALES_REP_NOT_ELIGIBLE`. Adding a code is an additive change under
`specs/conventions/contract-surface.md`; giving an existing code a second meaning is not.

Organisations, projects and tasks have a second, read-only endpoint that lists the present holders of the selected
records with counts, over visible records only, because the lists do not carry every holder.

**Rejected.** One endpoint for all types in `record_handovers`: the selection action would go away when the hand-over
is switched off. `404` or `403` for the whole request when one id is hidden: an existence oracle.

## R-18 Admin UI

**Decision.** `admin-kit` gets `useRowSelection`, `selectionColumn` and `SelectionBar`
(`packages/admin-kit/src/components/row-selection/`). The hook keeps ids of the rows on screen only and drops them when
the page, the filter or the sort changes (Q-7). `ResponsiveTable` already draws a selected row (`isRowSelected`). The
column is outside the pickable columns, as `specs/227-list-layouts/spec.md` FR-008 requires of a structural column.

The five private selections (orders, catalog products, returns, product reviews, URL redirects) **do not migrate** in
this feature. Follow-up, one list at a time.

The hand-over screens are in `PM/record_handovers/src/admin/`: the form with the preview, the list of runs and
substitutions, the report. Nav entry in section `access` and the palette action are gated by
`record_handovers:manage`. The report's route is open to any signed-in administrator, because the orderer may have
lost the permission (FR-026); the API answers `404` to everybody else.

## R-19 Report and progress without disclosure (SC-002, FR-021, FR-023)

**Decision.** Counts are never stored. A report is computed on reading: item ids per type, reduced by `visibleTo(reader,
ids)` in batches of 500, then counted. An item with a `because` record needs both to be visible (R-5). Rows are paged
the same way. A type the run covered is listed also with zero, unless its module is off. Progress is the state of the
run and, per type, waiting, running or done. No number is shown that the reader's own rows do not produce, and no "more
exist" hint is.

**Rejected.** Stored totals and a percentage: both tell the reader how many records are hidden from them.

## Risks

1. **Contract and integration tests do not run on a pull request** (D-198). Every verification task names the ones to
   run locally on `pnpm run dev:infra:test`.
2. **Report cost.** Visibility is computed per reading. The perf case is 10 000 items under 2 s; if it fails, page the
   counts per type, do not store them.
3. **Same files as other branches.** `CON/quote-requests.ts`, `quote-request-admin-commands.ts` and `RfqList.tsx`
   change on the 225 branches. See the conflicts per slice in `tasks.md`.
4. **Two migrations on busy tables** (R-9, R-14). Both add a nullable or defaulted column; the backfill of
   `ordered_at` is one update over a small table.
