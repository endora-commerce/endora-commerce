# Feature Specification: Bulk change of the responsible person

**Feature Branch**: `docs/228-bulk-owner-reassignment`
**Created**: 2026-12-29
**Status**: Draft, awaiting the owner's clarify answers (*Open questions*). Task: Endora Hub `TM-196`
**Input**: Somebody leaves or is away for a long time, and their customers, quotes, opportunities, projects
and tasks have to go to somebody else. Today each record is opened and changed by hand. A manager needs to
select many records and change their responsible person, or to hand everything over from person A to person B
in one action, and to get a report: what moved, what was skipped and why.

**Words used here.** *A* is the person who gives records up, *B* the person who takes them over, the *actor*
the administrator who does it. The *responsible person* is the assignee of a quote request or an opportunity,
an assigned sales representative of an organisation, a member of a project, or an assignee of a task.
*Selection action*: the change made to rows ticked on a list. *Hand-over*: everything A holds, moved in one
*run*. *Paired opportunity*: one that belongs to a quote in quote-led mode (`specs/209-quote-led-crm/`). A
branch is an organisation with a parent.

## Current behaviour this rests on

Read on `origin/master` `8dbd3374ed`; paths are under `packages/modules/`.

- **Quote request**: one assignee, and a separate creator. Assigning needs `rfqs:handle`; the new person must
  be active, hold `rfqs:handle` and reach the organisation
  (`quote_requests/src/backend/services/assignee-eligibility.ts`). Naming the same person again still raises
  the version and writes a history entry, and nobody is notified
  (`quote_requests/src/backend/commands/quote-request-admin-commands.ts:451`). Approving, cancelling or
  modifying a quote makes the acting operator its assignee (`:331`, `:392`, `:847`); that stays, also for a
  quote that was moved.
- **Opportunity**: one assignee; `crm:write`; the new person must be active and reach the organisation; the
  same person is a no-op; one bell entry per record
  (`crm/src/backend/services/opportunity-assignment-service.ts`).
- **Quote-led mode**: a paired opportunity follows its quote's assignee after the quote is saved
  (`crm/src/backend/index.ts:1070`), without a bell entry; a sweep repairs a missed follow, and a pair is due
  for it after 3600 seconds (`crm/src/backend/services/quote-led-sweep-probe.ts:19`). A quote without an
  assignee leaves the opportunity's owner as it was. Assigning a paired opportunity directly is refused
  (`crm/src/backend/services/quote-led-guard.ts`).
- **Organisation**: any number of sales representatives, none of them primary. Changing them needs
  `organizations:assign-sales-rep` **and** an actor whose access is not limited to some organisations
  (`organizations/src/backend/routes.sales-reps.ts:87`). The new person is only checked to exist. Adding and
  removing are two operations with two history entries; personal organisations are refused
  (`organizations/src/backend/commands/sales-rep-assignment.commands.ts`). Nobody is notified.
- **Project**: no owner, only a creator and members, each with any number of project roles. Saving members
  replaces the whole set and refuses it if **any** listed member is inactive, or if an archived role is given
  to somebody who does not hold it (`projects/src/backend/services/project-service.ts:1108`, `:1143`). Nobody
  is notified.
- **Task**: up to 20 assignees, none of them primary; people can be added and removed, and only the added are
  checked: active, holding `tasks:read`, able to see the record the task belongs to. A private task has no
  assignee but its creator, and somebody else's private task or draft cannot be changed
  (`tasks/src/backend/services/task-access.ts:277`). One bell entry per task.
- No owner change refuses a closed record. Deactivating or removing an administrator moves nothing.
- **Bulk precedents**: order status changes run at once, record by record, and answer what changed and what
  was skipped (`orders/src/backend/routes.ts:772`). Product updates above 50 records run in the background as
  a stored run with a result per product, re-checking the requester's permission
  (`catalog/src/backend/routes.admin.ts:474`). There is no general bulk mechanism and no shared selection bar;
  lists that have selection each build their own.
- The bell keeps at most 50 unread entries per person (`admin_notifications/src/backend/index.ts:29`).

## User Scenarios & Testing

### User Story 1 - Change the responsible person of selected quotes and opportunities (Priority: P1)

A manager filters the quote list, ticks rows, chooses *Change responsible person*, picks B and confirms. The
result says what changed and what did not.

**Why this priority**: It is the daily case, and useful without the hand-over.
**Independent Test**: Move the quotes on one page and compare the list, each history and the result.

1. **Given** 40 quotes assigned to A on one page and an eligible B, **When** the actor selects them and moves
   them to B, **Then** all 40 show B, each has one new entry in its own history with A, B and the actor, and
   the result says 40 moved.
2. **Given** a selection holding a quote that is already B's, **When** it runs, **Then** that quote is
   reported as unchanged and gets neither a new version nor a history entry.
3. **Given** a selection in which one quote became hidden from the actor or was deleted, **When** it runs,
   **Then** it is reported as "not available" with nothing but the identifier the actor's own request carried,
   and the other quotes move.
4. **Given** quote-led mode and a paired opportunity selected on the opportunity list, **When** the actor may
   assign its quote, **Then** the quote moves and the opportunity follows it; **When** they may not, **Then**
   it is skipped with the reason of FR-013.
5. **Given** a quote that another operator reassigned after the actor confirmed, **When** the run reaches it,
   **Then** it is skipped as changed in the meantime and not overwritten.

### User Story 2 - Hand everything over from A to B (Priority: P1)

A leaves. A manager opens the hand-over screen, picks A and B, sees how many records of each type would move,
adjusts the types and confirms once.

**Why this priority**: It is the case the feature was asked for.
**Independent Test**: Give A records of all five types, run the hand-over, check every record.

1. **Given** A holds organisations and open quotes, projects and tasks, **When** the hand-over runs with every type
   selected, **Then** B holds them all, A holds none of those the actor can see and which the report does not
   list as skipped, and people other than A and B are as before.
2. **Given** A is deactivated or removed, **When** the actor looks for A, **Then** A can be chosen and the
   hand-over works the same.
3. **Given** B holds the `sales_representative` role and cannot yet reach A's customers, **When**
   organisations are part of the run, **Then** B is added there first and the quotes that follow are accepted.
4. **Given** the same B, **When** the organisations are not selected or the actor may not change them,
   **Then** those quotes are skipped with "the new person cannot access this customer".
5. **Given** B is already in one of A's projects, **When** it runs, **Then** A is gone from it, B appears once
   and holds both B's own roles and A's.
6. **Given** a run stopped half way or left records behind, **When** the actor runs it again, **Then** only
   what A still holds is moved, and nothing that already moved is written again.

### User Story 3 - A report that leaks nothing (Priority: P1)

After a run the actor reads what moved, what was skipped and why, and can come back to it.

**Why this priority**: Without it nobody knows what is left; done carelessly it discloses records.
**Independent Test**: Read one report as people with different access and compare.

1. **Given** A holds records the actor cannot see, **When** the preview and the report are shown, **Then**
   neither mentions them, counts them or hints that there are any; both always show the same fixed sentence
   (FR-023).
2. **Given** a stored report, **When** another holder of the hand-over permission opens it, **Then** they see
   only the records they may see, with totals counted from those.
3. **Given** `quote_requests.visibility` is `own` and the actor loses sight of a quote by moving it, **When**
   they open the stored report later, **Then** that quote is in neither its rows nor its totals.

### User Story 4 - The same on organisations, projects and tasks (Priority: P2)

The selection action works on the three lists whose records can have several responsible people.

**Why this priority**: The hand-over already covers the mass case for these types.
**Independent Test**: Replace one of several people on each type; the others must not change.

1. **Given** selected organisations have different representatives, **When** the action opens, **Then** it
   asks who is to be replaced; **When** the actor names A, **Then** only A is replaced.
2. **Given** a selected organisation where the chosen A is not a representative but somebody else is, **When**
   it runs, **Then** it is skipped as "not held by the chosen person" (provisional, Q-9).
3. **Given** a project whose other member C is inactive, **When** A is replaced by B, **Then** it succeeds and
   C stays.

### User Story 5 - B is told once (Priority: P2)

**Why this priority**: The records move correctly without it, but one bell entry per record would push out
everything else B has not read.
**Independent Test**: Move records of three types to B and read B's bell.

1. **Given** a run that moved 60 records to B, **When** it ends, **Then** B has one new bell entry with a
   count per type and a link to what B now holds.
2. **Given** the actor is B, or nothing moved, **When** the run ends, **Then** B gets no entry.

### User Story 6 - A module adds its own kind of responsible person (Priority: P3)

A module, or a deployment's overlay module, that stores a responsible person of its own (for example, one set
directly on a customer contact) joins the hand-over as one more record type.

**Why this priority**: Without it such a deployment has to repeat the hand-over by hand.
**Independent Test**: Register a sample record type in a test and run a hand-over with it.

1. **Given** a module that joined with its record type, **When** the hand-over screen opens, **Then** the type
   is listed with its count, moves with the others and appears in the report.
2. **Given** that module is switched off, **When** the screen opens, **Then** the type is not listed.
3. **Given** the module fails during a run, **When** the run ends, **Then** its records are reported as not
   moved and every other type is complete.

### Edge Cases

- **A and B are the same person**: refused before anything runs.
- **B stops being eligible, or the actor loses a permission, during a run**: the remaining records it concerns
  are not changed, and the report says so.
- **Two hand-overs from the same A to different people**: each record goes to whichever run reaches it first;
  the other reports it as no longer held by A. No record ends with both.
- **Merged or deleted organisation**: "not available" in a selection, absent from a hand-over. An organisation
  being merged is skipped as temporarily locked; a later run picks it up.
- **Personal organisation**: has no representative. Selected on a list, it is skipped with that reason.
- **Private tasks and drafts of somebody else**: skipped as not changeable, and only if the actor can see
  them; otherwise not mentioned. A leaver's private tasks therefore stay with the leaver.
- **A task with 20 assignees**: replacing A never makes the set larger, so the limit cannot refuse it.

## Requirements

### What a change means

- **FR-001**: Two actions MUST be offered: a selection action on the lists of organisations, quote requests,
  opportunities, projects and tasks, and a hand-over from A to B on a screen of its own.
- **FR-002**: On a quote or an opportunity the change MUST set B as the assignee. On an organisation, project
  or task it MUST replace A with B and leave every other holder as they were.
- **FR-003**: If B already holds a record together with A, A MUST be removed and B MUST appear once. In a
  project B MUST end with B's own roles and all of A's (provisional, Q-6; an archived role: Q-11).
- **FR-004**: The selection action MUST say who is replaced. When the selected records have more than one
  holder between them, the actor chooses A from the holders the actor can see; a record that has holders but
  not the chosen one is skipped, or unchanged if B is among them (provisional, Q-9). Nobody is removed without
  being named.
- **FR-005**: A record with nobody responsible MUST get B in the selection action (in a project, as a member
  without a role) and MUST NOT be touched by a hand-over.
- **FR-006**: A record that already is as asked MUST be left as it is: no new version, no history entry, no
  notification. It is reported as unchanged.
- **FR-007**: The creator of a record MUST never be changed.
- **FR-008**: B MUST be active and, per record type, meet the rules a single assignment applies today. Two
  rules are new, for this feature only: a representative added to an organisation MUST be active, and B MUST
  be able to open a project they are put in (provisional, Q-12).
- **FR-009**: A MAY be inactive or removed. Another holder who is inactive MUST NOT block the change: people
  already on the record are not checked again, only B is. Saving a project's members by hand keeps its present
  check.
- **FR-010**: Except for notifications (FR-030), a moved record MUST have every effect the same change has
  when made by hand, including what other modules do in response.

### Quotes and opportunities

- **FR-011**: For a paired opportunity only the quote MUST be written, under the quote's permission and the
  quote's rules for B. The report shows the opportunity with its quote as one row and one count, never as a
  failure of its own.
- **FR-012**: The two show the same person once the opportunity has followed, normally right after the quote
  is saved; if that is missed, the existing sweep repairs it. Until then the report MUST say the opportunity
  *will follow its quote*, and MUST NOT say that it moved.
- **FR-013**: A paired opportunity whose quote the actor may not assign MUST be skipped with "the owner
  follows the quote, and you cannot change it there". The wording MUST be the same whether the actor lacks the
  permission or cannot see the quote, and MUST NOT carry the quote's number or id.
- **FR-014**: An opportunity without a quote, and every opportunity while quote-led mode is off, is a record
  of its own. A hand-over moves both the quote and the opportunity when A holds both. A paired opportunity
  that A owns while its quote is not A's is skipped (provisional, Q-10).

### The hand-over

- **FR-015**: The actor MUST choose A, B and the record types, see a count of A's records per type, and
  confirm once. Everything the actor may move is selected at first. A type the actor may not change is shown
  as not permitted, without a count.
- **FR-016**: Open records only MUST be moved unless the actor also ticks *closed records* (provisional, Q-1).
  Organisations have no closed state and always count as open. Open means (provisional, Q-2):

  | Type | Open | Closed |
  | --- | --- | --- |
  | Quote request | Pending, Created from admin, Approved (`OPEN_QUOTE_REQUEST_STATUSES`) | every other status: Canceled, Completed, Expired, Superseded |
  | Opportunity | stage kind `open` | stage kind `won`, `lost`, `closed` |
  | Project | `open` | `completed`, `lost` |
  | Task | status category `open` | `done`, `cancelled` |

  A paired opportunity goes with its quote, whatever its own stage.
- **FR-017**: The order MUST be: organisations, quotes, opportunities without a quote, projects, tasks, then
  record types added by modules. B's eligibility depends on what B can reach: becoming a representative can
  open a customer's quotes to B, and joining a project can open its tasks.
- **FR-018**: On an organisation, adding B and removing A MUST be one indivisible change, so there is never a
  moment without a representative. An organisation with none would open to every holder of the
  `sales_representative` role. Moving a parent does not move its branches: each organisation moves only if A
  is assigned to it. B MUST take A's place in the order of the organisation's representatives, so that new
  records which went to A go to B, and an earlier colleague is not picked before B (provisional, Q-14). If B
  was already a representative, B keeps the earlier of the two places.
- **FR-019**: Each record MUST be independent: one that is skipped or fails never undoes or stops the others.
  Each is checked again when it is written: the actor's permission and view of it, that A still holds it (in a
  selection action on a single-owner record: that the person shown at confirmation still does), that it is
  still open where that matters, and that B is eligible.
- **FR-020**: Running again MUST be safe and MUST move only what is left.
- **FR-021**: A run MUST act as the actor and with no more access than the actor has. It MUST continue if the
  actor closes the browser, and its progress and end MUST be visible on its report.

### The report

- **FR-022**: Every result MUST count, per type, what moved, what was unchanged and what was skipped, and MUST
  list the skipped records with a reason from one fixed set, in the reader's language: not available
  (selection only); not held by the chosen person any more, or changed in the meantime; the new person cannot
  access this customer, or this record; the owner follows a quote you cannot change; the quote has nobody
  assigned; private or draft; personal organisation; temporarily locked; could not be changed, try again.
- **FR-023**: The preview and the report MUST cover only records the reader can see. They MUST always carry
  one fixed sentence, the same whether or not anything is hidden: "This covers only records you have access
  to." They MUST NOT say or imply that others exist, or how many (provisional, Q-15).
- **FR-024**: In a selection action, a record that is hidden, deleted or unknown MUST get one identical
  answer, "not available", with nothing but what the actor's own request carried.
- **FR-025**: No reason may name a confidentiality rule. The original request asked for the reason
  "confidential project"; it is deliberately not given, because it would confirm that the project exists.
- **FR-026**: The report of a hand-over MUST be stored and readable by the person who ran it and by holders of
  the hand-over permission. Each reading MUST apply the reader's **present** visibility to rows and totals
  alike, so a record the actor lost sight of by moving it is no longer in it. Anybody else gets the answer for
  a report that does not exist. How long it is kept: Q-13.
- **FR-027**: A selection action MUST answer at once with its result, which is not stored. It counts every
  record it moved, also one the actor can no longer see, and shows nothing of such a record beyond what the
  actor's request carried.

### Permissions and history

- **FR-028**: The selection action MUST need exactly what a single change of that type needs today. The
  hand-over MUST need a permission of its own **and** the existing permission of each type it moves; no
  existing role gets it by an upgrade. Organisations also keep requiring an actor whose access is not limited
  to some organisations (provisional, Q-3).
- **FR-029**: Each moved record MUST get exactly one entry in its **own** history, saying who was replaced by
  whom, who did it, and that it was part of a bulk change, with an operation identifier shared by the whole
  action. The entry holds identifiers only, as `specs/conventions/audit-state.md` requires; names are resolved
  for the reader. No free-text reason is offered. A paired opportunity keeps the entry its follow writes
  today, without the operation identifier.

### Notifications

- **FR-030**: B MUST get one bell entry per action, single-type or hand-over, with a count per type and a
  link, instead of one per record; none if B is the actor or nothing moved. It counts only what B can see, and
  its link leads to B's own records, never to a report B may not open. A is not told. When a hand-over ends,
  the actor gets one bell entry linking to its report (provisional, Q-4).

### Extension point

- **FR-031**: A module, a deployment's overlay module included, MUST be able to add a record type with a
  responsible person of its own, without a change to the platform. It provides the name of the type, the count
  for the preview, the move, a result per record, the rule of who may see and change a record, and the history
  entry. FR-006, FR-019, FR-020, FR-023 to FR-026 and FR-029 apply to it.
- **FR-032**: The platform MUST ship the extension point and its own five types only. A type whose module is
  off or absent is not listed, not counted and not named in a stored report. A type that fails MUST be
  reported and MUST NOT stop the others.

### Platform obligations

- **FR-033**: With a module off, its type and its selection action MUST be absent as if never installed, with
  tests for that state (constitution XVII). With `quote_requests` or `crm` off, the other one still works on
  its own; an opportunity whose owner cannot be changed today stays skipped.
- **FR-034**: The hand-over screen MUST be reachable from the command palette, gated by its permission
  (constitution XVI). The permission MUST appear on `/admin-roles` with a label. Every text MUST exist in
  Polish and English.
- **FR-035**: A selection action MUST cover the ticked rows of one page, at most 200 records in one request
  (provisional, Q-7; precedent: the largest page of the quote, opportunity and organisation lists; project and
  task pages stop at 100). A hand-over has no limit on records and runs in the background, at most two at a
  time per worker process (provisional; precedent: product updates).
- **FR-036**: The upgrade notes MUST name the new permission and say that nothing changes until it is granted,
  and the documentation MUST include the table below.

## What A and B see afterwards

B reaches every record that moved and sees it as far as B's own permissions go. For A:

| Situation | `own` (A without `rfqs:see_all`) | `everyone` |
| --- | --- | --- |
| Quote, A was only its assignee | gone (404) | unchanged |
| Quote, A created it | stays visible (Q-5) | unchanged |
| Quote, A is still a representative of the organisation | visible until that assignment moves too | unchanged |
| A holds `sales_representative` and the organisation now belongs only to others | gone, also quotes A created | gone, also quotes A created |
| Opportunity | as long as A reaches the organisation | the same |
| Project | only if A is a viewer, holds `projects:see_all`, or it is open to everyone, and A reaches all its organisations | the same |
| Task | being an assignee never gave access; A may lose the tasks of a project A no longer sees | the same |

The actor is subject to the same rules and can lose sight of a record by moving it. The change still succeeds
(`specs/222-quote-request-visibility/` FR-010).

**New records after a hand-over** follow the existing rule. A new opportunity goes to its creator if the
creator represents the organisation, otherwise to the active representative assigned longest, and without one
to nobody. B takes A's place in that order (provisional, Q-14), so an organisation whose new opportunities went
to A sends them to B. Without that rule B would count from the day of the hand-over, and any active colleague
already assigned would be picked first. A new stage's tasks go to the one active holder of the
project role, now B, unless somebody else holds that role too.

## Key Entities

- **Hand-over run**: who ran it, A, B, the chosen types, closed records or not, state, start and end, and its
  operation identifier.
- **Run result**: one per record: type, record, outcome and reason code; no names, numbers or titles.
- **Record type participant**: what a module provides so that its records can be handed over.

## Success Criteria

- **SC-001**: Handing over all five types needs one confirmation and no visit to a single record.
- **SC-002**: After a finished run, every record the actor can see that A held and that was in scope either is
  B's or is listed as skipped with a reason; none is unaccounted for.
- **SC-003**: Every moved record has exactly one new history entry, and every unchanged one has none.
- **SC-004**: For two sets of data that differ only in records the reader cannot see, the preview and the
  stored report are identical.
- **SC-005**: No organisation that had a representative is without one at any moment of a run.
- **SC-006**: B's unread bell entries grow by at most one per action, whatever the number of records.
- **SC-007**: A sample overlay module joins the hand-over without a change to any platform file.

## Open questions (clarify)

None is answered. Requirements that depend on one say so.

| Id | Question | Recommendation |
| --- | --- | --- |
| Q-1 | Does a hand-over include closed records? | Open only by default, with an *also closed records* checkbox; organisations always. The person on a closed record is the history of who won or lost it, and sales statistics read it. |
| Q-2 | Is the definition of open in FR-016 right? | Yes: it is the platform's own definition for each type. |
| Q-3 | Who may run it? | Hand-over: a new permission plus each type's existing one. Selection: the type's existing permission only. Organisations keep requiring an actor with unlimited access. |
| Q-4 | Who is told, and how? | B: one bell entry per action, no e-mail. The actor: one when a hand-over ends. A: not told. |
| Q-5 | Under `own`, A keeps seeing quotes A created. Acceptable? | Yes; the rule of spec 222 stays. A leaver's account is deactivated anyway. |
| Q-6 | What happens to A in a project? | B takes A's place and roles; A is removed from the members. |
| Q-7 | One page, or also *select all matching the filter*? | One page first; the hand-over covers the mass case. *All matching* can be a later change. |
| Q-8 | Temporary substitution with automatic return? | Out of scope. The stored report makes a manual "hand these records back" possible later. |
| Q-9 | Selected records have different holders: what does the action do? | Ask who is replaced, then add B in place of the chosen A. Never remove anybody unnamed; skip records A does not hold. |
| Q-10 | A owns a paired opportunity whose quote has no assignee. Skip it, or assign the quote to B? | Skip it and say that the quote needs an assignee. Assigning the quote then fixes both. |
| Q-11 | A holds an archived project role, which today is not handed out again. Does B get it? | Yes: B takes over a place that exists; no new one is created. Otherwise the project loses the role without anybody noticing. |
| Q-12 | Today a project member only has to be active, so B could join a project B cannot open. Allow that here? | No: skip it with "the new person cannot access this record". Adding members by hand stays as it is. |
| Q-13 | How long is a hand-over report kept? | No automatic deletion at first; it holds identifiers only. |
| Q-14 | An organisation has several representatives. Does B take A's place in their order, or join at the end? | B takes A's place. At the end, new opportunities of a customer A looked after would go to a colleague, not to B. |
| Q-15 | Records the actor cannot see are left out of a hand-over, and the report only carries the fixed sentence. Is that enough? | Yes; a count would disclose them. The consequence: an actor without full access leaves such records with A and is not told, so a leaver's hand-over should be run by somebody who sees everything. |
| Q-16 | Spec 226 plans to record who offered a task to a group (the *delegator*). Does that role move from A to B as well? | Not in this feature: it says who made the offer, not who does the task. Look at it again once 226 is delivered. |

## Out of scope

- Temporary substitution with automatic return (Q-8), and an undo of a run.
- Confidential-project lists and region-based visibility, which do not exist yet. This feature applies
  whatever visibility rule a record type has, so a later rule needs no change here.
- Orders and notes: they have no responsible person (a note has an author).
- Offers of a task to a group and group membership (`specs/226-department-tasks/`, in preparation): an open
  offer, a declined one, a membership and the person who made an offer are not assignments and are not moved
  (Q-16).
- Bulk actions other than changing the responsible person.
- List columns and layouts (`specs/227-list-layouts/`, in preparation). The selection column is part of the
  list's structure and is not a column a layout can hide or move.
- Who may read the audit log: a holder of `audit_log:read` sees its entries, these included, as today.

## Left to the plan

- Which module owns the run, and whether it becomes a general bulk mechanism. The closest patterns are the
  product-update run and the participant registry of `specs/192-organization-merge/`.
- How FR-018 becomes one operation with one history entry, and how the operation identifier is carried
  (precedent: `mergeId` in the after-state).

## Delivery slices

An order, not a schedule. Each slice can ship on its own and leaves nothing half-visible.

1. Shared row selection and bulk-action bar in the admin design system.
2. Bulk assignment of quotes and opportunities, backend, with the digest to B.
3. Organisations, backend: one indivisible replacement of a representative, single and bulk.
4. Projects and tasks, backend: replacement of one member or assignee, bulk.
5. Hand-over run for quotes and opportunities: permission, stored report, backend.
6. Organisations, projects and tasks join the run, in the order of FR-017.
7. Extension point for record types of other modules.
8. Hand-over screen, report page and the entry to the actor.
9. Selection on the quote and opportunity lists.
10. Selection on the organisation, project and task lists.

Slices 9 and 10 come after the parallel work on the same list screens: `specs/223-project-value-and-parties/`,
`specs/225-quote-decline-reasons/`, `specs/227-list-layouts/` and the fix to the quote list's status filter.
