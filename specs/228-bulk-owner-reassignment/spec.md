# Feature Specification: Bulk change of the responsible person

**Feature Branch**: `docs/228-bulk-owner-reassignment`
**Created**: 2026-12-29
**Status**: Draft; clarify round 1 answered 2026-12-29 (*Clarifications*). Planned on six working assumptions
the owner has not confirmed yet (*Open questions*); analyzed 2026-12-30 (*Clarifications*). Task: Endora Hub `TM-196`
**Input**: Somebody leaves or is away for a long time, and their customers, quotes, opportunities, projects and tasks
have to go to somebody else. Today each record is opened and changed by hand. A manager needs to select many records
and change their responsible person, or to hand everything over from person A to person B in one action, and to get a
report: what moved, what was skipped and why.

**Words used here.** *A* is the person who gives records up, *B* the person who takes them over, the *actor* the
administrator who does it. The *responsible person* is the assignee of a quote request or an opportunity, an assigned
sales representative of an organisation, a member of a project, or an assignee of a task. *Selection action*: the
change made to rows ticked on a list. *Hand-over*: everything A holds, moved in one *run*. *Substitution*: a hand-over
with an end date, after which its records return to A. *Paired opportunity*: one that belongs to a quote in quote-led
mode (`specs/209-quote-led-crm/`). A branch is an organisation with a parent.

## Current behaviour this rests on

Read on `origin/master` `8dbd3374ed`; paths are under `packages/modules/`.

- **Quote request**: one assignee, and a separate creator. Assigning needs `rfqs:handle`; the new person must be
  active, hold `rfqs:handle` and reach the organisation
  (`quote_requests/src/backend/services/assignee-eligibility.ts`). Naming the same person again still raises the
  version and writes a history entry, and nobody is notified
  (`quote_requests/src/backend/commands/quote-request-admin-commands.ts:451`). Approving, cancelling or modifying a
  quote makes the acting operator its assignee (`:331`, `:392`, `:847`); that stays, also for a quote that was moved.
- **Opportunity**: one assignee; `crm:write`; the new person must be active and reach the organisation; the same
  person is a no-op; one bell entry per record (`crm/src/backend/services/opportunity-assignment-service.ts`).
- **Quote-led mode**: a paired opportunity follows its quote's assignee after the quote is saved
  (`crm/src/backend/index.ts:1070`), without a bell entry; a sweep repairs a missed follow, and a pair is due for it
  after 3600 seconds (`crm/src/backend/services/quote-led-sweep-probe.ts:19`). A quote without an assignee leaves the
  opportunity's owner as it was. Assigning a paired opportunity directly is refused
  (`crm/src/backend/services/quote-led-guard.ts`).
- **Organisation**: any number of sales representatives, none of them primary. Changing them needs
  `organizations:assign-sales-rep` **and** an actor whose access is not limited to some organisations
  (`organizations/src/backend/routes.sales-reps.ts:87`). The new person is only checked to exist. Adding and removing
  are two operations with two history entries; personal organisations are refused
  (`organizations/src/backend/commands/sales-rep-assignment.commands.ts`). Nobody is notified.
- **Project**: no owner, only a creator and members, each with any number of project roles. Saving members replaces
  the whole set and refuses it if **any** listed member is inactive, or if an archived role is given to somebody who
  does not hold it (`projects/src/backend/services/project-service.ts:1108`, `:1143`). Nobody is notified.
- **Task**: up to 20 assignees, none of them primary; people can be added and removed, and only the added are checked:
  active, holding `tasks:read`, able to see the record the task belongs to. A private task has no assignee but its
  creator, and somebody else's private task or draft cannot be changed
  (`tasks/src/backend/services/task-access.ts:277`). One bell entry per task.
- No owner change refuses a closed record. Deactivating or removing an administrator moves nothing.
- **Bulk precedents**: order status changes run at once and answer what changed and what was skipped
  (`orders/src/backend/routes.ts:772`); product updates above 50 records are a stored background run
  (`catalog/src/backend/routes.admin.ts:474`). There is no general bulk mechanism and no shared selection bar.
- The bell keeps at most 50 unread entries per person (`admin_notifications/src/backend/index.ts:29`).

## Clarifications

### Session 2026-12-29 (owner)

- **As recommended**: Q-1 closed records stay with A unless ticked; Q-2 the definition of open; Q-3 who may run it;
  Q-6 B takes A's place and roles in a project; Q-7 one page of a list at a time; Q-11 B also gets an archived role;
  Q-13 reports are not deleted; Q-14 B takes A's place among the representatives; Q-16 the person who offered a task
  to a group does not change.
- **Q-5**, as a working assumption: under `own`, A keeps seeing the quotes A created.
- **Q-4** Both people are told, by the bell only: B what came, A how much went (FR-030).
- **Q-8** Temporary substitution with automatic return is in scope, delivered last (FR-039 to FR-045).
- **Q-9** Different holders must cause no friction. Quotes and opportunities just get B. On the other types the actor
  ticks one or more people to replace (FR-004).
- **Q-10** If the quote of an opportunity A owns has no assignee, the quote is assigned to B. If it is somebody
  else's, the quote decides (FR-014).
- **Q-15** After a hand-over no record may be left that did not go to B. So a type is handed over only by an actor who
  sees all of it, obstacles are shown before confirming, and what A still holds is listed (FR-015, FR-023, FR-037,
  FR-038).

### Session 2026-12-30 (analyze)

Not owner answers: precisions found while planning (`plan.md`, F-n). Each can be changed by the owner.

- FR-022 allows a reason for a whole record type (analyze, F-1).
- FR-029: single assignments, past ones included, become visible in record histories too (analyze, F-2).
- FR-039: the time zone is one set for hand-overs; the deployment has no single one (analyze, F-4).
- FR-021: progress is a state per record type, never a percentage (analyze, F-5).
- FR-045: a later entry replaces the first one (analyze, F-6); the hand-over itself can be off too (analyze, F-7).
- FR-040: "arrived anew" is listed for quotes and opportunities (analyze, F-8); only a record closed since it was
  moved stays (analyze, F-10).
- FR-030 and User Story 5: one link per entry; types added by modules are one count (analyze, F-9).
- FR-044 and SC-004: B leaves a record only when the last substitution that brought B there ends (analyze, F-11).
- FR-014, FR-015: in quote-led mode a hand-over of quotes also needs the sight of all opportunities (analyze, F-3).
  This follows from the owner's answer to Q-15: nothing may stay behind silently.

## User Scenarios & Testing

### User Story 1 - Change the responsible person of selected quotes and opportunities (Priority: P1)

A manager filters the quote list, ticks rows, chooses *Change responsible person*, picks B and confirms. The result
says what changed and what did not.

**Why this priority**: It is the daily case, and useful without the hand-over.
**Independent Test**: Move the quotes on one page and compare the list, each history and the result.

1. **Given** 40 quotes assigned to A on one page and an eligible B, **When** the actor selects them and moves them to
   B, **Then** all 40 show B, each has one new entry in its own history with A, B and the actor, and the result says
   40 moved.
2. **Given** a selection holding a quote that is already B's, **When** it runs, **Then** that quote is reported as
   unchanged and gets neither a new version nor a history entry.
3. **Given** a selection in which one quote became hidden from the actor or was deleted, **When** it runs, **Then** it
   is reported as "not available" with nothing but the identifier the actor's own request carried, and the other
   quotes move.
4. **Given** quote-led mode and a paired opportunity selected on the opportunity list, **When** the actor may assign
   its quote, **Then** the quote moves and the opportunity follows it; **When** they may not, **Then** it is skipped
   with the reason of FR-013.
5. **Given** selected quotes with different assignees, **When** the action opens, **Then** it shows them as
   information, asks only for B, and sets B on all of them.
6. **Given** a quote that another operator reassigned after the actor confirmed, **When** the run reaches it, **Then**
   it is skipped as changed in the meantime and not overwritten.

### User Story 2 - Hand everything over from A to B (Priority: P1)

A leaves. A manager opens the hand-over screen, picks A and B, sees how many records of each type would move and which
cannot, removes the obstacles and confirms once.

**Why this priority**: It is the case the feature was asked for.
**Independent Test**: Give A records of all five types, run the hand-over, check every record.

1. **Given** A holds organisations and open quotes, projects and tasks, and the preview shows no obstacle, **When**
   the hand-over runs with every type selected, **Then** B holds them all, A holds none of them apart from private
   tasks and drafts, and people other than A and B are as before.
2. **Given** A is deactivated or removed, **When** the actor looks for A, **Then** A can be chosen and the hand-over
   works the same.
3. **Given** an actor who does not see all quotes, **When** the preview opens, **Then** quotes cannot be chosen and
   show "needs access to all records of this type", whether or not A has any.
4. **Given** B holds the `sales_representative` role and cannot yet reach A's customers, **When** organisations are
   part of the run, **Then** the preview shows no obstacle for their quotes, B is added to the organisations first and
   the quotes that follow are accepted; **When** they are not selected, **Then** the preview lists those quotes,
   before confirming, as unable to move because B cannot access the customer.
5. **Given** B is already in one of A's projects, **When** it runs, **Then** A is gone from it, B appears once and
   holds both B's own roles and A's.
6. **Given** a run stopped half way or left records behind, **When** it ends or is opened, **Then** the report lists
   what A still holds in the chosen types; **When** the actor runs it again, **Then** only that is moved, and nothing
   that already moved is written again.
7. **Given** A owns a paired opportunity whose quote has no assignee, **When** it runs, **Then** the quote gets B and
   the opportunity follows.

### User Story 3 - A report that leaks nothing (Priority: P1)

**Why this priority**: Without it nobody knows what is left; done carelessly it discloses records.
**Independent Test**: Read one report as people with different access and compare.

1. **Given** a stored report, **When** another holder of the hand-over permission who sees fewer records opens it,
   **Then** they see only the records they may see, with totals counted from those, and the same fixed sentence as
   every reader (FR-023).
2. **Given** the person who ran it later loses the access to some of its records, **When** they open the report,
   **Then** those records are in neither its rows nor its totals.
3. **Given** A has private tasks and drafts, or has none, **When** the preview and the report are shown, **Then** both
   say in the same words that private tasks and drafts are not moved, without a number.

### User Story 4 - The same on organisations, projects and tasks (Priority: P2)

**Why this priority**: The hand-over already covers the mass case for these types.
**Independent Test**: Replace one of several people on each type; the others must not change.

1. **Given** selected organisations with different representatives, **When** the action opens, **Then** it lists them
   with the number of selected records each holds and nobody ticked; **When** the actor ticks A and D, **Then** only A
   and D are replaced, and an organisation that had both gets B once, in the earlier of their places.
2. **Given** a selected organisation that none of the ticked people represents, **When** it runs, **Then** it is
   skipped as "not held by the chosen people"; one with no representative gets B.
3. **Given** a project whose other member C is inactive, **When** A is replaced by B, **Then** it succeeds and C
   stays.

### User Story 5 - Both people are told once (Priority: P2)

**Why this priority**: The records move correctly without it, but one bell entry per record would push out everything
else they have not read.
**Independent Test**: Move records of three types from A to B and read both bells.

1. **Given** a run that moved 60 records to B, **When** it ends, **Then** B has one new bell entry with a count per
   type and a link to B's own records of the type with the most of them (analyze, F-9).
2. **Given** the same run and an active A, **When** it ends, **Then** A has one new bell entry with the number of
   records per type that went to B, and no record is named.
3. **Given** A is inactive, or A or B is the actor, **When** the run ends, **Then** that person gets no such entry; if
   nothing moved, neither does.

### User Story 6 - A module adds its own kind of responsible person (Priority: P3)

A module, or a deployment's overlay module, that stores a responsible person of its own (for example, one set directly
on a customer contact) joins the hand-over as one more record type.

**Why this priority**: Without it such a deployment has to repeat the hand-over by hand.
**Independent Test**: Register a sample record type in a test and run a hand-over with it.

1. **Given** a module that joined with its record type, **When** the hand-over screen opens, **Then** the type is
   listed with its count, moves with the others and appears in the report.
2. **Given** that module is switched off, **When** the screen opens, **Then** the type is not listed.
3. **Given** the module fails during a run, **When** it ends, **Then** its records are reported as not moved and every
   other type is complete.

### User Story 7 - Stand in for somebody until they are back (Priority: P3)

**Why this priority**: The hand-over is complete without it; this saves the second, manual one.
**Independent Test**: Run a hand-over with an end date, change some records meanwhile, let it end.

1. **Given** a substitution that moved 30 records, all open and still B's, **When** its last day is over, **Then** all
   30 are A's again with nobody signed in, each with a history entry of its own, and there is a report and one bell
   entry for A and one for B.
2. **Given** B was already in a project with a role of B's own, **When** it returns, **Then** B keeps that place and
   role, and A has exactly the roles A had.
3. **Given** a record that somebody else took over in the meantime, **When** the return runs, **Then** it is left as
   it is and listed as not returned.
4. **Given** A is inactive on that day, **When** the return is due, **Then** nothing returns, and the person who
   ordered it and B are told.
5. **Given** A comes back early, **When** the actor ends the substitution, **Then** the same return runs at once.

### Edge Cases

- **B stops being eligible, or the actor loses a permission or the sight of all records, during a run**: the remaining
  records it concerns are not changed, and the report says so.
- **Two hand-overs from the same A to different people**: each record goes to whichever run reaches it first; the
  other reports it as no longer held by A. No record ends with both.
- **Merged or deleted organisation**: "not available" in a selection, absent from a hand-over. An organisation being
  merged is skipped as temporarily locked; a later run picks it up.
- **Private tasks and drafts**: a hand-over never moves them, not even when A is the actor, nor somebody else's draft
  that names A as an assignee. In a selection, somebody else's are skipped as not changeable if the actor can see
  them, otherwise "not available".
- **Tasks of a module that is off**: absent for everybody, so not part of a run. When the module is on again, running
  the hand-over again picks them up.

## Requirements

### What a change means

- **FR-001**: Two actions MUST be offered: a selection action on the lists of organisations, quote requests,
  opportunities, projects and tasks, and a hand-over from A to B on a screen of its own.
- **FR-002**: On a quote or an opportunity the change MUST set B as the assignee. On an organisation, project or task
  it MUST replace the people named with B and leave every other holder as they were.
- **FR-003**: B MUST appear on a record once, also when B already holds it or replaces several people there. In a
  project B MUST end with B's own roles and all roles of those replaced, archived ones included.
- **FR-004**: In the selection action on quotes and opportunities the actor chooses only B; the present holders and
  their numbers are shown as information. On organisations, projects and tasks the dialog MUST list the present
  holders of the selected records, with the number of records each, and the actor ticks one or more to be replaced. A
  single holder is ticked already; with more than one nobody is, because replacing everybody would empty projects of
  their members. B cannot be ticked, and there is no further warning step. A record held by none of the ticked people
  is skipped, or unchanged if B holds it.
- **FR-005**: A record with nobody responsible MUST get B in the selection action (in a project, as a member without a
  role). A hand-over MUST NOT touch it, except a quote under FR-014.
- **FR-006**: A record that already is as asked MUST be left as it is: no new version, no history entry, no
  notification. It is reported as unchanged.
- **FR-007**: The creator of a record MUST never be changed.
- **FR-008**: B MUST be active and, per record type, meet the rules a single assignment applies today. Two rules are
  new, for this feature only: a representative added to an organisation MUST be active, and B MUST be able to open a
  project they are put in (provisional, Q-12). B cannot open one without `projects:read`, nor, when B's reach is
  limited, one that has no organisation or has any organisation outside that reach, even as a member
  (`projects/src/backend/domain/visibility-rule.ts`).
- **FR-009**: A MAY be inactive or removed. Another holder who is inactive MUST NOT block the change: people already
  on the record are not checked again, only B is. Saving a project's members by hand keeps its present check.
- **FR-010**: Except for notifications (FR-030), a moved record MUST have every effect the same change has when made
  by hand, including what other modules do in response.

### Quotes and opportunities

- **FR-011**: For a paired opportunity only the quote MUST be written, under the quote's permission and the quote's
  rules for B. The report shows the opportunity with its quote as one row and one count, never as a failure of its
  own.
- **FR-012**: The two show the same person once the opportunity has followed, normally right after the quote is saved;
  if that is missed, the existing sweep repairs it. Until then the report MUST say the opportunity *will follow its
  quote*, and MUST NOT say that it moved.
- **FR-013**: A paired opportunity whose quote the actor may not assign MUST be skipped with "the owner follows the
  quote, and you cannot change it there". The wording MUST be the same whether the actor lacks the permission or
  cannot see the quote, and MUST NOT carry the quote's number or id.
- **FR-014**: An opportunity without a quote, and every opportunity while quote-led mode is off, is a record of its
  own. A hand-over moves both the quote and the opportunity when A holds both. A paired opportunity belongs to the
  quote type. If A owns one whose quote has no assignee, the hand-over MUST assign the quote to B. If the quote is
  assigned to somebody else, nothing is written: the report says that the opportunity follows its quote's assignee,
  not B. If quotes are not among the chosen types, A's paired opportunities stay with A and are listed as following
  their quote. Because a paired opportunity belongs to the quote type, "all records of the type" for quotes includes
  all opportunities while quote-led mode is on (FR-015; analyze, F-3). With the mode or `crm` off there is no such
  condition.

### The hand-over

- **FR-015**: The actor MUST choose A, B (a different person) and the record types and confirm once. A type can be
  handed over only by an actor who may change it **and sees all records of it**: a reach not limited to some
  organisations and, where a rule narrows a type, the permission that lifts it: `rfqs:see_all` while
  `quote_requests.visibility` is `own`; `projects:see_all` for projects; for tasks `projects:see_all`, and the
  equivalent of every other kind of record a task can belong to; for quotes in quote-led mode also the sight of all
  opportunities (FR-014). Any other type is shown as "needs access to all records of this type" or as not permitted: a
  statement about the actor, the same whether or not A holds any, and without a count. If this cannot be
  established, the type is not offered. Every offered type is selected at first.
- **FR-016**: Open records only MUST be moved unless the actor also ticks *closed records*. Organisations have no
  closed state and always count as open. Otherwise the preview and the report say how many closed ones stay with A.
  Open means:

  | Type | Open | Closed |
  | --- | --- | --- |
  | Quote request | Pending, Created from admin, Approved (`OPEN_QUOTE_REQUEST_STATUSES`) | every other status: Canceled, Completed, Expired, Superseded |
  | Opportunity | stage kind `open` | stage kind `won`, `lost`, `closed` |
  | Project | `open` | `completed`, `lost` |
  | Task | status category `open` | `done`, `cancelled` |

  A paired opportunity goes with its quote, whatever its own stage: the quote's status decides.
- **FR-017**: The order MUST be: organisations, quotes, opportunities without a quote, projects, tasks, then record
  types added by modules. B's eligibility depends on what B can reach: becoming a representative can open a customer's
  quotes to B, and joining a project can open its tasks.
- **FR-018**: On an organisation, adding B and removing A MUST be one indivisible change, so there is never a moment
  without a representative. An organisation with none would open to every holder of the `sales_representative` role.
  Moving a parent does not move its branches: each organisation moves only if A is assigned to it. B MUST take A's
  place in the order of the organisation's representatives, so that new records which went to A go to B. If B was
  already a representative or replaces several, B gets the earliest of the places.
- **FR-019**: Each record MUST be independent: one that is skipped or fails never undoes or stops the others. Each is
  checked again when it is written: the actor's permission and view of it (in a hand-over, also of all records of the
  type), that a person to be replaced still holds it (on a quote or an opportunity in a selection action: that the
  holder shown at confirmation still does), that it is still open where that matters, and that B is eligible.
- **FR-020**: Running again MUST be safe and MUST move only what is left.
- **FR-021**: A run MUST act as the actor and with no more access than the actor has. It MUST continue if the actor
  closes the browser, and its progress and end MUST be visible on its report. Progress is the state of each record
  type (waiting, running, done), never a percentage or a count of what is left (analyze, F-5).
- **FR-037**: Before confirming, the actor MUST see how many of A's records would move per type, and which cannot and
  why, by the checks of FR-019. The preview MUST judge B as B will be at that point of the run: already a
  representative of the organisations, and in the projects, that the same run moves. The actor may confirm all the
  same; those records are then skipped.
- **FR-038**: When a run ends, its report MUST list what A still holds in the chosen types, with the reason, for the
  records its reader can see. Running again picks these up.

### The report

- **FR-022**: Every result MUST count, per type, what moved, what was unchanged and what was skipped, and MUST list
  the skipped records with a reason from one fixed set, in the reader's language: not available (selection only); not
  held by the chosen people, or changed in the meantime; the new person cannot access this customer, or this record;
  the owner follows a quote you cannot change; the opportunity follows its quote's assignee; private or draft
  (selection only); personal organisation; temporarily locked; could not be changed, try again. A return adds: closed
  in the meantime. A record type that stops during a run also shows one reason for the whole type, once: the actor lost
  access, or the new person is no longer eligible. Its remaining records say "could not be changed, try again"
  (analyze, F-1).
- **FR-023**: The stored report MUST cover only records its reader can see, and MUST always carry one fixed sentence,
  the same whether or not anything is hidden: "This covers only records you have access to." It MUST NOT say or imply
  that others exist, or how many. The preview and the report MUST also always say "Private tasks and drafts are not
  moved", without a number and whether or not there are any, wherever tasks are among the types.
- **FR-024**: In a selection action, a record that is hidden, deleted or unknown MUST get one identical answer, "not
  available", with nothing but what the actor's own request carried.
- **FR-025**: No reason may name a confidentiality rule. The original request asked for the reason "confidential
  project"; it is deliberately not given, because it would confirm that the project exists.
- **FR-026**: The report of a hand-over MUST be stored and readable by the person who ran it and by holders of the
  hand-over permission. Each reading MUST apply the reader's **present** visibility to rows and totals alike, so a
  record the reader has lost access to is no longer in it. Anybody else gets the answer for a report that does not
  exist. Reports are not deleted; they hold identifiers and codes, no names, numbers or titles.
- **FR-027**: A selection action MUST answer at once with its result, which is not stored. It counts every record it
  moved, also one the actor can no longer see, and shows nothing of such a record beyond what the actor's request
  carried.

### Permissions and history

- **FR-028**: The selection action MUST need exactly what a single change of that type needs today. The hand-over MUST
  need a permission of its own **and** the existing permission of each type it moves; no existing role gets it by an
  upgrade. Organisations also keep requiring an actor whose access is not limited to some organisations.
- **FR-029**: Each moved record MUST get exactly one entry in its **own** history, saying who was replaced by whom,
  who did it, and that it was part of a bulk change, with an operation identifier shared by the whole action. The
  entry holds identifiers only, as `specs/conventions/audit-state.md` requires; names are resolved for the reader. No
  free-text reason is offered. A paired opportunity keeps the entry its follow writes today, without the operation
  identifier.
  The histories of quotes, organisations and tasks show no people for an assignment today. Showing them for bulk
  changes shows them for single ones too, past ones included; that is intended (analyze, F-2).

### Notifications

- **FR-030**: Per action, single-type or hand-over, B and each person replaced MUST get one bell entry with a count
  per type, instead of one per record, and no e-mail. Types added by modules are one count together. B's entry counts
  only what B can see and links to B's own records of the type with the most of them; the organisation list has no
  filter by representative, so there it is the whole list (analyze, F-9). The entry of a person replaced counts only
  the records taken from them, also those they no longer see, names no record and says who B is; if it links anywhere,
  then only to that person's own lists. Neither links to a report its reader may not open. Nobody is told who is the
  actor, inactive or removed, or from or to whom nothing moved. When a hand-over ends, the actor gets one bell entry
  linking to its report. On a return, a quote that came to B because of an opportunity B cannot see is left out of B's
  count, as it was when it arrived (analyze, F-12).

### Extension point

- **FR-031**: A module, a deployment's overlay module included, MUST be able to add a record type with a responsible
  person of its own, without a change to the platform. It provides the name of the type, the count for the preview,
  the move, a result per record, the rule of who may see and change a record, and the history entry. It also says
  whether the actor sees all records of the type, which of them cannot go to B and why, and how a record returns
  (FR-042). FR-006, FR-015, FR-019, FR-020, FR-023 to FR-026, FR-029, FR-037 and FR-038 apply to it.
- **FR-032**: The platform MUST ship the extension point and its own five types only. A type whose module is off or
  absent is not listed, not counted and not named in a stored report. A type that fails MUST be reported and MUST NOT
  stop the others.

### Temporary substitution

- **FR-039**: A hand-over MAY carry a last day. The records MUST return at the start of the next day in the time
  zone set for hand-overs, `Europe/Warsaw` unless changed (provisional, Q-19; analyze, F-4), without anybody signed in
  and also if the person who ordered it has since left or lost a permission (provisional, Q-20): it was authorised at
  confirmation and touches only what that run moved. A holder of the hand-over permission may change the last day or
  end the substitution early, which starts the return at once. Substitutions that have not ended are listed on the
  hand-over screen.
- **FR-040**: Exactly the records that this run moved and that B has held since MUST go back to A. Not returned, but
  listed: a record somebody else took over, even if it later came back to B, and one closed since it was moved
  (provisional, Q-18; analyze, F-10). A record already closed when it moved does return. Records that reached B anew
  stay with B; the quotes and opportunities among them that belong to the organisations this run moved are listed too
  (provisional, Q-17; analyze, F-8).
- **FR-041**: A MUST be active at the return; otherwise nothing returns, the person who ordered it and B are told, and
  the return can be started by hand once A is active. Per record, A is checked as B was (FR-008), in the order of
  FR-017; a record A may not take stays with B, with the reason.
- **FR-042**: A MUST get back exactly the place and project roles A had. If B was a holder before, B keeps B's own
  place and roles, and otherwise B is removed. Holders added or changed by others meanwhile stay as they are. A quote
  that had no assignee and came to B under FR-014 goes to A, so that its opportunity returns as well.
- **FR-043**: The return MUST be a run of its own: own operation identifier, one history entry per record made by the
  system and naming the substitution, own stored report under FR-023 and FR-026, and one bell entry each for A and B
  under FR-030. It follows FR-018 to FR-020 except for the checks on an actor and, for the places, FR-042. An
  interrupted return continues.
- **FR-044**: Substitutions MAY overlap. Each returns only its own records, and a record that a later action moved on
  from B no longer returns by the earlier one. When two substitutions bring B to the same organisation, project or
  task, B leaves it only when the last of them ends (analyze, F-11). The preview of a hand-over from B MUST say how
  many of the visible records are due to return to somebody and will not any more.
- **FR-045**: If a module is off when the return is due, its records MUST wait and return once it is on again; the
  other types return on time. If the hand-over itself is off, nothing returns, and what is due returns once it is on;
  the description of its activation setting says so (analyze, F-7). When waiting records return after the bell entries
  were written, each entry is replaced by one with the new totals, so nobody gets a second unread one (analyze, F-6).

### Platform obligations

- **FR-033**: With a module off, its type and its selection action MUST be absent as if never installed, with tests
  for that state (constitution XVII). With `quote_requests` or `crm` off, the other one still works on its own; an
  opportunity whose owner cannot be changed today stays skipped.
- **FR-034**: The hand-over screen MUST be reachable from the command palette, gated by its permission (constitution
  XVI). The permission MUST appear on `/admin-roles` with a label. Every text MUST exist in Polish and English.
- **FR-035**: A selection action MUST cover the ticked rows of one page, at most 200 records in one request
  (provisional; precedent: the largest page of the quote, opportunity and organisation lists; project and task pages
  stop at 100). A hand-over has no limit on records and runs in the background, at most two at a time per worker
  process (provisional; precedent: product updates).
- **FR-036**: The upgrade notes MUST name the new permission, say that whoever hands records over also needs to see
  all of them (FR-015), and say that nothing changes until it is granted, and the documentation MUST include the table
  below.

## What A and B see afterwards

B reaches every record that moved and sees it as far as B's own permissions go. For A:

| Situation | `own` (A without `rfqs:see_all`) | `everyone` |
| --- | --- | --- |
| Quote, A was only its assignee | gone (404) | unchanged |
| Quote, A created it | stays visible | unchanged |
| Quote, A is still a representative of the organisation | visible until that assignment moves too | unchanged |
| A holds `sales_representative` and the organisation now belongs only to others | gone, also quotes A created | gone, also quotes A created |
| Opportunity | as long as A reaches the organisation | the same |
| Project | only if A is a viewer, holds `projects:see_all`, or it is open to everyone, and A reaches all its organisations | the same |
| Task | being an assignee never gave access; A may lose the tasks of a project A no longer sees | the same |

In a selection action the actor is subject to the same rules and can lose sight of a record by moving it. The change
still succeeds (`specs/222-quote-request-visibility/` FR-010).

**New records after a hand-over** follow the existing rule. A new opportunity goes to its creator if the creator
represents the organisation, otherwise to the active representative assigned longest, and without one to nobody. B
takes A's place in that order, so an organisation whose new opportunities went to A sends them to B. A new stage's
tasks go to the one active holder of the project role, now B, unless somebody else holds that role too.

## Success Criteria

- **SC-001**: After a finished run, every record A held in the chosen types and scope is B's, or is listed as
  following its quote or as still A's with a reason. Private tasks and drafts are the only exception, and it is always
  stated.
- **SC-002**: For two sets of data that differ only in records the reader cannot see, the preview and the stored
  report are identical.
- **SC-003**: B and each person replaced get at most one new unread bell entry per action.
- **SC-004**: After a return, every record has the holders it had before, or is listed with the reason why not. Where
  another substitution still keeps B on it, this holds once that one has ended too (analyze, F-11).

## Open questions (clarify)

The recommendations below are **working assumptions** since 2026-12-30: the owner asked to go on without answering
them, and can still change each. Q-12 has to be confirmed before its slice is built (projects), Q-17 to Q-21 before
the substitution slices. Requirements that depend on one say so. Q-1 to Q-11 and Q-13 to Q-16 are settled (*Clarifications*).

| Id | Question | Recommendation |
| --- | --- | --- |
| Q-12 | Today a project member only has to be active, so B could join a project B cannot open (FR-008). Allow that here? | No: do not move it, and show it before confirming, so that B's access can be corrected first. Adding members by hand stays as it is. |
| Q-17 | New quotes, opportunities or customers reached B during a substitution because B stood in. Do they go to A at the end? | No: they all stay with B. New quotes and opportunities of the organisations that were moved are listed in the return report, so that they can be moved with the selection action. New customers are not listed. |
| Q-18 | B closed a record during the substitution. Does it return? | No: it stays with B, as the history of who won or finished it. |
| Q-19 | When exactly does the return happen? | At the start of the day after the last day, in the time zone set for hand-overs (analyze, F-4). |
| Q-20 | The person who ordered the substitution has left or lost the permission by its end. Does the return still happen? | Yes: it was authorised when it was ordered and only gives back what was moved. Otherwise A returns to work without their records. |
| Q-21 | Quote-led mode is switched off during a substitution. The quote returns, but its opportunity no longer follows and stays with B. Accept that? | Yes, and list such opportunities in the return report, so that they can be moved with the selection action. |

## Out of scope

- An undo of a permanent hand-over. A substitution can be ended early (FR-039).
- Confidential-project lists and region-based visibility, which do not exist yet. This feature applies whatever
  visibility rule a record type has; a later rule only has to say which permission lifts it (FR-015).
- Orders and notes: they have no responsible person (a note has an author).
- Offers of a task to a group and group membership (`specs/226-department-tasks/`, in preparation): an open offer, a
  declined one, a membership and the person who made an offer are not assignments and are not moved.
- List columns and layouts (`specs/227-list-layouts/`, in preparation). The selection column is part of the list's
  structure and is not a column a layout can hide or move.

## Left to the plan

- Which module owns the run, and whether it becomes a general bulk mechanism. The closest patterns are the
  product-update run and the participant registry of `specs/192-organization-merge/`.
- How FR-018 becomes one operation with one history entry, and how the operation identifier is carried (precedent:
  `mergeId` in the after-state); the name of the time zone setting of FR-039.

## Delivery slices

An order, not a schedule; each slice can ship on its own.

- **1** Shared row selection and bulk-action bar in the admin design system.
- **2a** Quotes, **2b** opportunities: bulk assignment, backend, with the digests to both people.
- **3** Organisations, backend: one indivisible replacement of a representative, single and bulk.
- **4a** Tasks, **4b** projects, backend: replacement of an assignee or a member, bulk.
- **5** Hand-over run for quotes and opportunities, backend: permission, stored report.
- **6a** Organisations and tasks, **6b** projects join the run, in the order of FR-017.
- **7** Extension point for record types of other modules.
- **8** Hand-over screen with the preview, report page and the entry to the actor.
- **9** Selection on the quote and opportunity lists.
- **10** Selection on the organisation, project and task lists.
- **11a** Substitution, backend: last day, what each person had before, the return run, early end and start by hand;
  **11b** the same for projects.
- **12** Return for record types of other modules, change of the last day, backend.
- **13** Substitution on the hand-over screen, return report and notifications.

Slices 9 and 10 come after the parallel work on the same list screens: `specs/223-project-value-and-parties/`,
`specs/225-quote-decline-reasons/`, `specs/227-list-layouts/` and the fix to the quote list's status filter.
