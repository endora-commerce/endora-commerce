# Feature Specification: Stalled opportunities — per-status idle threshold, alerts and stall analytics

**Feature Branch**: `feat/crm-stalled-opportunities`
**Created**: 2026-12-27
**Status**: Ruled — owner rulings 1–8 of 2026-12-27 and the owner's answers to OQ-1 … OQ-12 of
2026-12-27 (second round, § *Clarifications*) applied; PR 1 in implementation
**Input**: GitHub issues #381 ("CRM workflow: per-status idle threshold with sales-rep alerts and
stall analytics") and #382 ("CRM analytics: statistics on sales lost to stale opportunities"),
designed as one feature. Related: `specs/143-crm-sales-opportunities/` (CRM, its data model — where
status `weight` is "display and board column order", `data-model.md` line 101 — analytics R-18 / N-F2,
event reminders N-CAL4 – N-CAL7), `specs/209-quote-led-crm/` (automatic status moves),
`specs/222-quote-request-visibility/` (who sees a quote).

## Context

An opportunity that sits in one status for weeks is the commonest way a pipeline leaks money, and
nothing in the CRM says so today. The status history already records when every opportunity entered
every status (`crm_opportunity_status_history.changed_at`, one row per move and one at creation), and
CRM analytics already measures the average time spent in a status. What is missing is a statement of
*how long is too long* per status, somebody being told when an opportunity passes it, a mark on the
list and the board, and figures about what such opportunities were worth and what became of them.

## Definitions

- **Stay** — one uninterrupted period of an opportunity in one status. It begins at the status history
  row that moved the opportunity into the status (or created it there) and ends at the next such row.
  A stay that begins again — the opportunity leaves the status and comes back — is a new stay.
- **Idle threshold** — an optional whole number of days configured on an *open* status. A status that
  closes an opportunity (won, lost, closed-not-lost) takes none.
- **Day** — a 24-hour period, counted from the instant the stay began. A threshold of 3 days is passed
  72 hours after the opportunity entered the status, whatever the time zone and whatever the clock
  says at midnight. The screens say so (FR-031).
- **Stalled** — an opportunity is stalled when it is open, its current status has an idle threshold,
  and its current stay has lasted longer than that threshold. There is exactly one such definition and
  every surface uses it (FR-001).
- **Overdue** — an opportunity is overdue when it is open and its expected close date is before today
  in the reporting time zone. Overdue is a second, separate mark; an opportunity may be both, either
  or neither.
- **Stall fact** — the recorded moment the system first found a stay stalled, with what the
  opportunity was worth then. It is never rewritten by a later change of threshold.

## Clarifications

### Session 2026-12-27 (owner's answers to `research.md` OQ-1 … OQ-12)

- Q: Weighted value — status `weight` or a probability? → A: an optional `win_probability` (0–100) on **open**
  statuses only, copied onto each stall fact. No default and no guessed value. A weighted figure covers only rows that
  have one and says how many have none; with none set it says where to set it instead of showing 0. The column, the
  admin field, its validation and the copy onto facts ship in PR 1; the weighted cards in PR 2. (OQ-1, FR-014, FR-054)
- Q: What is a day? → A: a 24-hour period, stated on the screen — the threshold field's help text and the mark's
  tooltip. (OQ-2, FR-031)
- Q: Who is told when there is no usable assignee? → A: the organization's default representative (`resolveDefault`),
  who must be active, hold `crm:read` and reach the organization at send time; the bell text to them says that nobody
  usable is assigned. Otherwise nobody, recorded `no_recipient`. (OQ-3, FR-022, FR-027)
- Q: Opportunities without a first history row? → A: a defensive backfill at `created_at` in the migration; expected 0
  rows. (OQ-4, FR-005)
- Q: Flood-control numbers? → A: constants — 24 h late limit, a digest above 5 per person per pass, a pass every 15
  minutes, threshold 1–365. (OQ-5)
- Q: E-mail? → A: bell only, no e-mail. (OQ-6, FR-029)
- Q: Quote-led dead quotes? → A: an opportunity whose quote reached an end state without moving it is **not** stalled
  while quote-led mode is on, and the board and list do not mark it either — the exclusion lives inside the single
  definition, so mark, alert and figures always agree. (OQ-7, FR-041)
- Q: Attribution in *After stalling*? → A: the assignee at the moment of stalling, the value then, counted once by its
  first stall in the range. (OQ-8, PR 2)
- Q: Palette in quote-led mode? → A: the new route `/crm/opportunities/stalled` with its palette action in classic mode;
  in quote-led mode the board's *Stalled only* toggle plus keywords on the analytics action. (OQ-9, FR-034)
- Q: Visibility? → A: organization reach, as CRM analytics today. (OQ-10, FR-055)
- Q: Reassignment during a stay? → A: no new alert; the new assignee sees the mark. (OQ-11)
- Q: Threshold and probability on closing statuses? → A: open statuses only; refused for won, lost and closed. (OQ-12,
  FR-010, FR-014)
- Q: Overdue is counted in the reporting time zone while the list filters dates in UTC — fix? → A: if moving the list's
  date filters to the reporting time zone is small and safe, do it in PR 1 with tests on both edges of midnight. It is
  (two `createdFrom` / `createdTo` sites and one SQL helper for the board-field instants, reusing
  `domain/analytics-range.ts`), so PR 1 does it. (FR-035)

## User Scenarios & Testing

### User Story 1 — An operator sets how long an opportunity may sit in a status (Priority: P1)

A CRM administrator opens the workflow configuration, edits the status *Offer sent* and sets
"Alert after 7 days". From then on an opportunity that sits in *Offer sent* for more than seven days
is stalled.

**Acceptance Scenarios**

1. **Given** an open status, **when** a holder of `crm:configure` sets its idle threshold to 7, **then**
   the status shows the threshold and the change is in the audit log with the old and the new value.
2. **Given** a won, lost or closed status, **when** anyone tries to set a threshold, **then** it is
   refused, and the field is not offered.
3. **Given** an open status with a threshold, **when** its kind is changed to won (allowed only while no
   opportunity is in it), **then** the threshold is cleared in the same change.
4. **Given** a status with a threshold, **when** the threshold is cleared, **then** no opportunity in it is
   stalled any more and nothing more is recorded for it; what was recorded stays.

### User Story 2 — The sales representative is told once per stay (Priority: P1)

**Acceptance Scenarios**

1. **Given** an opportunity assigned to Anna that entered *Offer sent* (threshold 7) eight days ago and
   was not stalled yesterday, **when** the stall check runs, **then** Anna gets one bell entry naming the
   opportunity's number and the status, linking to the opportunity (or to its quote in quote-led mode).
2. **Given** the same stay, **when** the check runs again, any number of times, on any number of
   workers, **then** no second entry is written — the database refuses a second fact for one stay.
3. **Given** the opportunity is moved to *Negotiation* and back to *Offer sent*, **when** the new stay passes
   seven days, **then** Anna is told again: it is a new stay.
4. **Given** the opportunity is unassigned, or its assignee is deactivated, no longer holds `crm:read`, or
   no longer reaches its organization, **then** the recipient rules of FR-022 apply; with nobody
   qualifying, nobody is told and the fact records why.
5. **Given** the opportunity is moved out of the status between detection and delivery, **then** no entry
   is written.

### User Story 3 — Setting a threshold on a shop with years of history does not flood anybody (Priority: P1)

**Acceptance Scenarios**

1. **Given** 400 open opportunities have sat in *New* for over a year, **when** an operator sets a 14-day
   threshold on *New*, **then** all 400 are marked stalled on the list and the board at once, and nobody
   gets a bell entry for any of them.
2. **Given** that threshold, **when** an opportunity that entered *New* ten days before the change passes
   14 days, **then** its representative is told: it crossed after the threshold took its value.
3. **Given** a threshold is lowered from 30 to 10 days, **then** stays already over 10 days are marked and
   not alerted; stays that pass 10 days afterwards are alerted.
4. **Given** CRM was switched off, or no worker ran, for three days, **when** the check runs again, **then**
   stays that crossed more than 24 hours earlier are recorded silently, and only those that crossed in the
   last 24 hours are alerted.
5. **Given** a single check finds more than five newly stalled opportunities for one person, **then** that
   person gets one summary entry ("7 opportunities have stalled") linking to their stalled opportunities,
   not seven entries.

### User Story 4 — The list and the board show what is stalled and what is overdue (Priority: P1)

**Acceptance Scenarios**

1. **Given** a stalled opportunity, **then** the list row, the board card and the opportunity's own screen
   show a *Stalled* mark that says for how long it has been in the status and what the threshold is, in
   words and not only by colour.
2. **Given** an opportunity whose expected close date has passed, **then** it shows a separate *Overdue*
   mark.
3. **Given** the list or the board, **when** the operator filters *Stalled only* or *Overdue only*, **then**
   only those opportunities are shown, and the board's column counts follow the filter.
4. **Given** the board, **then** each open column with a threshold shows how many of its opportunities are
   stalled.

### User Story 5 — A manager sees what stalling costs (Priority: P2, #382)

**Acceptance Scenarios**

1. **Given** the analytics screen, **then** a *Stalled now* figure shows how many open opportunities are
   stalled per status, with their value — full and weighted — per currency, and the same for overdue.
2. **Given** a range, **then** a *Stalls over time* figure shows how many stays became stalled per day or
   month of the reporting time zone, with their value at that moment, separating those recorded silently
   (already over the threshold when it was set, or found late) from those that crossed.
3. **Given** a range, **then** an *After stalling* figure shows, of the opportunities that stalled in the
   range, how many were later won, lost, closed, moved on, or are still stalled, with the value at the
   moment they stalled.
4. **Given** *Stalled now* or *After stalling*, **then** it can be broken down by status, sales rep, source
   and organization; *Stalls over time* splits crossed from silent over time and has no breakdown
   (ruled at the design review of 2026-12-28, matching `contracts/admin-ui.md` §3).
5. **Given** the existing *Time in status* figure, **then** it also shows each status's current threshold
   and how many of the measured stays exceeded it, labelled as measured against today's threshold.
6. **Given** a chart, **then** a table carries the same numbers for screen readers.
7. **Given** a sales representative whose reach is limited, **then** every figure counts only the
   opportunities their other CRM analytics count.

### Edge Cases

- **A status deleted** — facts keep the status code by value; the analytics name it by its code.
- **An opportunity deleted** — its facts go with it, as its history does.
- **An organization merged** — the opportunity follows the survivor; the organization breakdown reads the
  opportunity's current organization.
- **Value changes after stalling** — *Stalled now* uses today's value; facts keep the value at the moment of
  stalling.
- **Currencies** — every amount is per currency; two currencies are never added.
- **A manual opportunity with no value** — counted, contributes no amount.
- **Quote-led mode** — see FR-040 – FR-043.
- **An opportunity with no status history row** — given a defined start (FR-005).

## Requirements

### The definition

- **FR-001** "Stalled" MUST be computed by one module-internal definition, and the alert, the list mark,
  the list and board filters, the board's column count and the *Stalled now* figure MUST all use it. A
  test MUST hold that no other file restates the threshold arithmetic.
- **FR-002** An opportunity is stalled iff (a) its current status is of kind `open`, (b) that status has an
  idle threshold, (c) now − (start of the current stay) > threshold × 24 hours, and (d) it is not excluded
  by FR-041.
- **FR-003** The start of the current stay is the `changed_at` of the opportunity's latest status history
  row, ordered by `changed_at` then `id` — the order the time-in-status figure already uses.
- **FR-004** "Overdue" MUST be computed in the same place: open, and `expected_close_date` before today's
  date in the reporting time zone. Overdue is never folded into stalled.
- **FR-005** Every opportunity MUST have a first status history row. One that has none MUST be given one
  whose start is its `created_at`, inserted defensively by the migration (expected 0 rows; `research.md` R-3, OQ-4).
- **FR-006** No "no activity for N days" criterion is part of this feature.

### Threshold configuration

- **FR-010** An open status MAY carry an idle threshold, a whole number of days from 1 to 365; none means no
  stall for that status. A status of another kind MUST NOT carry one, enforced by the database.
- **FR-011** Setting, changing or clearing a threshold MUST be a Command through the Command Bus, gated
  `crm:configure`, with the old and new value in the audit entry.
- **FR-012** The moment a threshold takes its current value MUST be recorded with it.
- **FR-013** Changing a status's kind away from `open` MUST clear its threshold and its win probability in the same
  Command.
- **FR-014** An open status MAY carry a win probability, a whole number from 0 to 100; there is no default and none is
  guessed. A status of another kind MUST NOT carry one, enforced by the database and refused by the Command. It is set in
  the same status dialog and Command as the threshold, audited the same way, and copied onto every stall fact (OQ-1).

### Stall facts and the alert

- **FR-020** A repeatable job (Constitution X) MUST find stays that are stalled and have no fact yet, and
  record one fact per stay, keyed in the database by the stay's starting history row (unique). A second
  fact for the same stay MUST be impossible whatever the timing or the number of workers.
- **FR-021** A fact MUST record: the stay (its history row), the status, when the stay began, the threshold
  then, the instant it was crossed, when it was recorded, the assignee then, the opportunity's effective
  value, currency and status probability then, and whether and how anybody was told.
- **FR-022** The alert goes to the first of these who is an active administrator, holds `crm:read` and
  reaches the opportunity's organization at the moment of sending: (1) the assignee; (2) the representative
  the default-assignee rule would choose for the organization today (`resolveDefault`). The entry to the default
  representative says that nobody usable is assigned. With nobody qualifying, nobody is told and the fact records
  `no_recipient`. A reassignment during a stay does not alert again (OQ-11).
- **FR-023** A fact whose crossing instant is earlier than the moment the threshold took its current value
  MUST be recorded silently (`baseline`).
- **FR-024** A fact found more than 24 hours after its crossing instant MUST be recorded silently (`late`). A
  fact whose alert is still waiting to be sent more than 24 hours after its crossing (the bell write kept
  failing, so the claim was given back each pass) MUST be settled the same way — `late`, silent — so nothing
  that old is sent and no later pass finds it again.
- **FR-025** At most one bell entry per stay. Delivery is at most once: a fact is claimed and committed
  before anything is written to the bell. A claim not settled within ten minutes is `interrupted` and never
  retried.
- **FR-026** When one pass would write more than five entries for one recipient, it MUST write one summary
  entry for that recipient instead, naming the count and opening the stalled opportunities the reader may see
  (`/crm/opportunities/stalled`, in either mode).
- **FR-027** A bell entry names the opportunity by its number and the status by its name, and nothing else
  (no title, no organization, no amount). Its text is stored in English with a translatable message key. An
  entry to the default representative (FR-022 step 2) says that nobody usable is assigned; so does a summary
  entry that counts such opportunities.
- **FR-028** With the notifications module off, nothing is written and the fact records `not_present`;
  nothing is replayed later.
- **FR-029** E-mail is not sent in this feature (OQ-6: bell only).

### Marks and filters

- **FR-030** Every opportunity summary (list, board, the opportunity's screen, analytics drill-down) MUST
  carry the stalled mark (since when, threshold, days in status) and the overdue mark when they apply.
- **FR-031** Wherever days are shown against a threshold, the screen MUST say that a day is a 24-hour period
  counted from entering the status — at least the threshold field's help text and the stalled mark's tooltip.
- **FR-032** The list and the board MUST accept `stalled=true` and `overdue=true` filters; the board's
  column counts and totals follow them.
- **FR-033** Each board column MUST carry the number of its opportunities that are stalled.
- **FR-034** A palette action MUST open the stalled opportunities at the new route `/crm/opportunities/stalled`,
  in classic mode. In quote-led mode (where the list is withdrawn) the board's *Stalled only* toggle serves, and
  the analytics action gains stall keywords (PR 2) (OQ-9).
- **FR-035** The list's and the board's date filters over instants (`createdFrom` / `createdTo`, and the board
  field filters on `updatedAt` / `closedAt`) MUST count calendar days in the reporting time zone, the calendar
  overdue uses, so the mark and the filters agree around midnight. With the reporting time zone `UTC` (the
  default) nothing changes.

### Analytics (#382)

- **FR-050** *Stalled now*: count, value and weighted value per currency of currently stalled opportunities,
  and of currently overdue ones, and of those that are both; broken down by representative (current
  assignee), status, source or organization.
- **FR-051** *Stalls over time*: facts recorded in the range per day (a range of at most 62 days) or per month
  of the reporting time zone, with the value at stall per currency, split by `crossed` vs. `silent`
  (baseline and late).
- **FR-052** *After stalling*: per opportunity that has a fact recorded in the range, its outcome now — won,
  lost, closed-not-lost, moved on (open, in another stay), still stalled (open, same stay) — with count and
  value at its first stall in the range, per currency; broken down by the four dimensions (representative
  = the assignee when it stalled).
- **FR-053** The existing *Time in status* figure MUST be extended, not duplicated: each row gains the current
  threshold and how many of its measured stays exceeded it; the screen says the comparison is against
  today's threshold.
- **FR-054** No amount in different currencies is ever added. Weighted value is value × the status's win
  probability (FR-014; the status `weight` is a display order, not a probability). A weighted figure covers only
  the rows that have a probability and says how many have none; with none set it says where to set it instead of
  showing 0 (OQ-1).
- **FR-055** Every figure is narrowed to what the reader reaches in other CRM analytics (the tenant predicate
  the analytics service already applies) and gated `crm:analytics`.
- **FR-056** Every chart is drawn with `<EChart>`, hidden from assistive technology, above a table of the
  same numbers.
- **FR-057** History before the upgrade: the figures MUST say what they cannot show. Facts exist only from the
  upgrade on; *Time in status* (FR-053) is the only view of earlier stays, measured against today's
  threshold.

### Quote-led mode (`specs/209-quote-led-crm/`)

- **FR-040** A move made by the system (a quote trigger, an order status) begins a new stay, exactly as an
  operator's move does.
- **FR-041** While quote-led mode is on, a quote's opportunity whose quote has reached a terminal trigger (`rejected`, `canceled`,
  `draft_discarded`, `expired`, `superseded`, `converted`) that did not move it (outcome `unmapped` or
  `skipped`) MUST NOT be stalled: the operator cannot close it (209 FR-045), so an alert would ask for
  something they are refused. The exclusion is part of the one definition (FR-001), so the list and board
  marks, the filters, the alert and the figures all leave such an opportunity out (OQ-7).
- **FR-042** A bell entry about a quote's opportunity links as every CRM bell entry does
  (`opportunityLinkPath`): to the quote's page for a recipient who may open quotes, to no page otherwise.
- **FR-043** A drill-down that lists opportunities names a quote only as the list does (222 FR-011).

### Module activation, permissions, i18n, documentation

- **FR-060** With CRM off, nothing is detected, recorded or told, and every route of this feature answers as
  for a module never installed; facts and thresholds are kept and resume (FR-024 applies to what crossed
  meanwhile).
- **FR-061** No new permission code: `crm:configure` writes thresholds, `crm:read` reads marks, `crm:analytics`
  reads figures.
- **FR-062** Every new string ships in English and Polish; the documentation page ships in English and Polish.

## Success Criteria

- **SC-001** Over a 30-day period on a shop where thresholds are set, every stay that passes its threshold
  after the change produces at most one bell entry, and setting a threshold produces zero.
- **SC-002** The *Stalled* mark, the filter count, the board column count and the *Stalled now* figure agree on
  the same data in every test fixture.
- **SC-003** Changing a threshold leaves every *Stalls over time* and *After stalling* number for past ranges
  unchanged.
- **SC-004** One pass of the job over 50 000 open opportunities in statuses with thresholds completes its
  detection statement in under 2 s (measured by `backend/test/perf/crm/stall-detection.bench.ts`, `research.md` R-9).

## Out of scope

- E-mail alerts (OQ-6, ruled: bell only), digests on a schedule, escalation to a manager.
- "No activity for N days".
- A domain event `crm.opportunity.stalled` for other modules or webhooks (`research.md` R-12).
- Reconstructing stall facts for stays before the upgrade.
