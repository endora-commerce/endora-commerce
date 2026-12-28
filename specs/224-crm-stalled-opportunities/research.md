# Research: Stalled opportunities (feature 224)

Every decision is stated as decision → rationale → alternatives rejected. Paths are relative to the
repository root; `CRM/` abbreviates `packages/modules/crm/src/`. Line numbers are those of `origin/master`
at `c941627499`.

## What the code already gives us

| Fact | Evidence |
| --- | --- |
| Every status move writes a history row with `changed_at`; creation writes one too (`from_status_code = null`, `cause = 'created'`) | `CRM/backend/entities/crm-opportunity-status-history.entity.ts:9-16`; writers `CRM/backend/services/opportunity-service.ts:606-613` (create) and `CRM/backend/services/opportunity-transition-service.ts:304-314` (every transition, whatever the cause) |
| There is no other writer of `status_code` | `grep '.statusCode = '` finds only `opportunity-transition-service.ts:300`; the demo pipeline writes its own history rows, the first `cause: 'created'` (`packages/demo-composition/src/sales-pipeline.ts:818-828`) |
| The history table was created in the same migration as the opportunities table | `CRM/migrations/20261005T132439_crm_init.ts:200-217` — no opportunity can predate the history table in this schema |
| Time in status is already measured, per stay, with `lead()` ordered by `changed_at, id`, and in seconds | `CRM/backend/services/analytics-service.ts:191-246` (the window at `:212-214`) |
| The screen turns seconds into days with a fixed 86 400 s day | `CRM/admin/lib/analytics-format.ts:9`, `daysOf()` |
| A status has `kind` (`open` / `won` / `lost` / `closed`) and `weight` | `CRM/backend/entities/crm-opportunity-status.entity.ts:110-118` |
| **`weight` is the display and board-column order**, 0 – 100 000, rewritten in steps by drag-reorder | entity comment `:116` ("Display order, and the board's column order"); `packages/contracts/src/crm.ts:686`; `specs/143-crm-sales-opportunities/data-model.md:101`; `CRM/backend/services/status-reorder.ts` (`REORDER_WEIGHT_STEP`) |
| No probability exists anywhere in CRM | `grep -ri probabil packages/modules/crm packages/contracts/src/crm.ts` — no match |
| Analytics never add currencies; values are per currency `{ currency, total }` | `analytics-service.ts:121-123`, `OpportunityCurrencyTotalSchema` `packages/contracts/src/crm.ts:945-948`; cents arithmetic on the client `CRM/admin/pages/analytics/RepEffectivenessCard.tsx:22-51` |
| The effective value has one SQL statement and a test holding it | `CRM/backend/domain/effective-value.ts:30-43`; `effective-value.test.ts` |
| Analytics visibility = the tenant predicate (organization reach; a sales representative's reach is every organization nobody else governs, issue #305), not the assignee | `analytics-service.ts:61-78` |
| Opportunities have no visibility rule beyond organization reach | `specs/222-quote-request-visibility/spec.md:77` (*Out of scope*) |
| Reporting time zone: `analytics.reporting_time_zone` through a gated port, `UTC` without `analytics` | `CRM/backend/services/reporting-time-zone.ts:17-24`; wired at `CRM/backend/index.ts:1361-1363` |
| A repeatable job pattern with a no-scope yes/no probe, claim-then-deliver, at most once | `CRM/backend/workers/event-reminder-worker.ts` (whole file), `CRM/backend/services/event-reminder-service.ts:116-161, 223-567`, `CRM/backend/services/scheduled-work-probe.ts` |
| Reminder recipient rules: assignee, then creator; each active, holding `crm:read`, reaching the organization **now** | `event-reminder-service.ts:391-414` |
| The bell: `CrmNotifier`, presence decided first, message keys + English sentence, number only | `CRM/backend/services/crm-notifier.ts:44-109, 206-251` |
| The default-assignee rule (organization's representatives, longest-standing first) | `CRM/backend/domain/default-assignee.ts:1-41`; port `organizationSalesRepScopePort` at `CRM/backend/index.ts:491` |
| Quote-led: operators may not move a quote's opportunity into or out of a closing stage | `opportunity-transition-service.ts:229-233, 286` (209 FR-045) |
| Quote-led: a trigger that did not move the opportunity is recorded (`unmapped`, `skipped`, `ignored_closed`) | `CRM/backend/entities/crm-quote-trigger-outcome.entity.ts:6-17` |
| A palette `targetRoute` cannot carry a query string | `specs/conventions/module-admin-surfaces.md:140` |
| In quote-led mode the opportunities list is not in the menu or the palette; the board is | `CRM/manifest.ts` actions (`whenSetting: { code: 'crm.quote_led_mode', … }`); 209 FR-032 |

## R-1. Where the threshold lives

**Decision.** Two nullable columns on `crm_opportunity_statuses`: `stall_threshold_days` and
`stall_threshold_set_at`, written by the existing status Commands (`WorkflowConfigService.createStatus` /
`updateStatus`, `CRM/backend/services/workflow-config-service.ts:176-283`), shown and edited in the
existing status dialog.

**Rationale.** The threshold is an attribute of one status row, like its colour and kind. It is deleted
with the status, read in the same `loadGraph` every surface already performs, and audited in the
status snapshot (`workflow-config-service.ts:71-81`). A check constraint can tie it to `kind = 'open'`.

**Rejected.** *A Settings entry (JSON map status code → days)*: a second write path for one status,
orphaned on delete, readable only through a port, and with no constraint against a closing status. The
Settings module is the home for module-level values (`crm.quote_led_mode`), not for per-row attributes of
a module's own entity. *A separate `crm_status_stall_rules` table*: one row per status with no other
attribute is a column.

## R-2. What a "day" is

**Decision.** A day is a 24-hour period counted from the instant the stay began. Crossing instant =
`entered_at + threshold_days × interval '24 hours'` (never `interval '1 day'`, which Postgres applies as a
calendar day in the session time zone). Every screen that shows days against a threshold says so in one
sentence.

**Rationale.** (1) Time in status is already 86 400-second days (`analytics-format.ts:9`), so the threshold,
the existing figure and its new threshold marker speak one unit. (2) It needs no time zone per stay and
behaves identically across DST changes. (3) Alerts spread over the day as stays cross, rather than all
firing at midnight. The reporting time zone still decides every *calendar* question: range bounds and
buckets (as today) and "today" for overdue (R-11).

**Rejected.** *Calendar days in the reporting time zone* ("stalled on the 8th calendar day"): a burst of
alerts at local midnight, a threshold of 1 meaning anything from 1 second to 24 hours, and a second notion
of a day beside the one *Time in status* uses.

## R-3. The start of a stay, and opportunities without a first row

**Decision.** The current stay starts at the `changed_at` of the opportunity's latest history row ordered by
`changed_at desc, id desc` (the reverse of the window order at `analytics-service.ts:212-214`), and it is
identified by that row's `id`. The PR-1 migration inserts, for any opportunity that has no history row, one
row `(from = null, to = status_code, changed_at = created_at, cause = 'created')`, idempotently
(`where not exists`). The definition additionally requires the latest row's `to_status_code` to equal the
opportunity's `status_code`; a mismatch (which no writer can produce) is never stalled and is asserted
absent by an integration test.

**Rationale.** The owner asked to verify that every opportunity has a first row. It does, for every row
written through code: both service writers and the demo writer create one, and the table was born with the
opportunities table (see the table above). The only way to lack one is SQL written outside the module (a
hand import). For those the defined start is `created_at` — the only instant known about them — and a real
row (rather than a `coalesce` in the definition) gives the stay an id, which the uniqueness of facts needs
(R-5). The expected count on every known database is zero; the migration logs the number it inserted.

**Rejected.** *`coalesce(latest.changed_at, o.created_at)` in the definition*: gives a start but no stay id,
so a fact for such an opportunity could not be keyed. *Leaving them unstalled*: a silent false negative.
*`cause = 'system'` for the backfilled row*: the row then reads as a move, and *Time in status* would treat
`from = null` rows of two causes differently. See OQ-4.

## R-4. One definition, one place

**Decision.** `CRM/backend/domain/opportunity-stall.ts` is the single statement of the rule, in the shape
`effective-value.ts` set:

- pure: `stallCrossingAt(enteredAt, thresholdDays)`, `isStalled({ kind, thresholdDays, enteredAt, now })`,
  `isOverdue(expectedCloseDate, todayInZone)`, `stallOrigin({ crossedAt, thresholdSetAt, foundAt })`;
- SQL: `currentStaySql()` (the lateral read of the latest history row), `stalledPredicateSql(alias)`,
  `overdueSql(alias)`, `exceedsThresholdSql(durationExpr, thresholdExpr)` and
  `quoteLedTerminalExclusionSql(alias)` (R-13).

Every consumer composes these: the job's detection, the summary marks, the list and board filters, the
board's per-column count, *Stalled now* and the threshold column of *Time in status*.
`opportunity-stall.test.ts` holds that no other file under `CRM/` spells `stall_threshold_days` arithmetic
(`interval '24 hours'` or `* 86400` beside a threshold), as `effective-value.test.ts` holds its rule.

**Rejected.** *A materialised `is_stalled` column maintained by the job*: the mark would be up to one tick
stale and would disagree with the filter, and a threshold change would need a rewrite of every row. *A
database view*: a view cannot take the reporting time zone or "now" as a parameter, and an extra migrated
object for what is a query fragment.

## R-5. The stall fact

**Decision.** A table `crm_opportunity_stalls` (data-model.md §2), one row per stay that became stalled,
`unique (status_history_id)`. The job inserts with `on conflict (status_history_id) do nothing returning id`;
only the rows returned are considered for alerting. The row snapshots the threshold, the crossing instant,
the assignee, the effective value, the currency and the status probability as they were.

**Rationale.** Ruling 2 (one alert per stay, guaranteed by a database key) and ruling 5 (facts, not
recomputation). Keying on the history row is exactly "a stay": a stay that begins again has a new history
row and so a new key. Snapshots are what make *Stalls over time* and *After stalling* immune to a later
threshold or value change.

**Rejected.** *Key `(opportunity_id, status_code)`*: a stay that begins again would never alert again,
against ruling 2. *Key `(opportunity_id, entered_at)`*: two history rows may share a timestamp (the window
already breaks that tie by `id`). *A boolean on the history row*: writes into an append-only table whose
writers are the transition paths, and cannot carry the snapshot.

## R-6. No flood when a threshold is set or lowered

**Decision.** Three rules, all applied by the job when it records a fact, none of them a write in the
configuration request:

1. **Baseline.** A stay whose crossing instant is earlier than `stall_threshold_set_at` (the moment the
   threshold took its current value) is recorded with `origin = 'baseline'` and told to nobody. Setting a
   14-day threshold on a status holding 400 year-old opportunities marks all 400 at once (the mark is computed
   live) and alerts none; a stay that crosses after the change alerts.
2. **Late.** A stay found more than 24 hours after its crossing instant is recorded `origin = 'late'`, told to
   nobody. This covers CRM being off, workers being down and a backlog — the reminder's late limit
   (`event-reminder-service.ts:20`) applied to the same problem.
3. **Digest.** When one pass would tell one recipient about more than five stays, it writes one summary entry
   instead.

**Rationale.** Rule 1 is the owner's "baseline marks recorded silently at threshold change, only stays that
cross after the change alert", computed from one timestamp instead of a bulk write: the facts it produces are
the same rows, recorded by the same statement that records every other fact, so there is one code path. Rule
2 protects the case rule 1 cannot see (a threshold unchanged, the clock stopped). Rule 3 bounds the remaining
burst — many stays genuinely crossing in one 15-minute window — without delaying any of them.

**Rejected.** *Insert baseline facts inside the threshold Command*: a write proportional to the open pipeline
inside a configuration request, a second insert path for facts, and a race with the job (both would try to
record the same stays). *A per-run cap with the rest deferred*: bounds a pass, not a person, and turns a flood
into a slow trickle of the same flood. *No alerting for stays that began before the change*: a stay that
entered the status a day before the threshold was set and crosses a fortnight later is exactly what the
operator wants to hear about.

## R-7. The job

**Decision.** A queue of its own, `crm-opportunity-stalls`, one module-wide Job Scheduler every **15 minutes**,
consumer attached through `ctx.worker`, built only where `processRunsWorkers` and `moduleQueueRedis` say so —
`event-reminder-worker.ts` line for line. One pass, in the system scope its worker enters after a yes/no probe:

1. **detect** — one Command (`crm.opportunity_stall.detect`, `skipAudit`): insert the facts of every stay that is
   stalled now and has none (`stalledPredicateSql` + `not exists`), with `origin` and `alert_state` decided by
   `stallOrigin`, `on conflict do nothing`;
2. **claim** — one Command: `for update skip locked limit 100` over `alert_state = 'pending'`, set `sending` and
   `alert_handled_at`, commit; also mark `interrupted` the `sending` claims older than ten minutes;
3. **deliver** — outside any transaction: per claim, re-check the stay is still current and stalled, resolve the
   recipient (R-8), group by recipient, write one entry each or one digest;
4. **settle** — one Command per batch, guarded by the claim stamp, recording `bell`, `digest`, `no_recipient`,
   `not_present` or `ended`, or giving the claim back (`pending`) when nothing was written.

The probe (`hasStallWork`) is `anyRowExists` over the detect predicate, the pending facts and the stale claims —
the pass's own row sources, as `hasSweepWork` is (`event-reminder-service.ts:245-251`).

**Rationale.** Constitution X; the reminder's design already answers every operational question here (a flushed
Redis loses a tick, not a fact; two workers split rows; module off stops the consumer). Fifteen minutes is ample
precision for a threshold measured in days and keeps the probe to 96 statements a day; it is a constant, not a
setting, for the reminder's reason (nobody has asked to tune it).

**Rejected.** *A second job kind on `crm-event-reminders`*: different cadence and payload, and one queue would
couple the two (the reminder worker's header makes the same argument). *A job per opportunity scheduled at its
crossing instant*: every move, threshold change and reopening would need queue bookkeeping, and a flushed Redis
would lose alerts. *Detect on transition (event subscriber)*: a stay crosses its threshold precisely when nothing
happens.

## R-8. Who is told

**Decision.** At delivery time, the first candidate who is an active administrator, holds `crm:read` (or `*`) and
reaches the opportunity's organization:

1. the assignee;
2. otherwise the representative the default-assignee rule chooses today —
   `OpportunityAssignmentService.resolveDefault(organizationId, null)`
   (`CRM/backend/services/opportunity-assignment-service.ts:75-87`: `pickDefaultAssignee` over the organization's
   sales-rep assignments, so the longest-standing active one).

With nobody qualifying the fact is `no_recipient`. A reassignment during a stay does not re-alert (the fact exists);
the new assignee sees the mark. The bell only; no e-mail (R-17).

**Rationale.** Ruling 3. The three conditions are the reminder's and the mention's (`event-reminder-service.ts:391-414`)
for the same reason: the entry calls somebody to an opportunity, so they must be able to open it. The second step
reuses the module's own answer to "who should hold an unassigned opportunity of this organization" rather than
inventing a third rule; it also covers the deactivated assignee, which is the case most likely to leave an
opportunity rotting.

**Rejected.** *Every holder of `crm:configure`*: a configuration permission is not a duty to chase deals, and on a
large team it multiplies every alert. *A new setting naming fallback recipients*: YAGNI until asked (OQ-3). *The
opportunity's creator* (the reminder's fallback): for an automatically created opportunity there is none, and for a
manual one the creator is often an assistant who entered it.

## R-9. Cost

**Decision.** Detection starts from the open opportunities in statuses that have a threshold and reads each one's
latest history row through a `lateral … order by changed_at desc, id desc limit 1`, which the index
`crm_opportunity_status_history_current_stay_index` (`(opportunity_id, changed_at desc, id desc) include
(to_status_code)`, this feature's migration) answers from the index alone — the init migration's
`(opportunity_id, changed_at)` index left a sort on `id` and a table visit per Opportunity (review of PR 1); the
`not exists` against facts uses the unique index. The summary mark reads the same lateral for one page of ids. The
perf suite gets one case (SC-004).

**Rationale.** Cost proportional to the open pipeline in thresholded statuses, never to history length.

**Rejected.** *`distinct on (opportunity_id)` over the whole history table*: grows with history, not with the
pipeline.

## R-10. Money and weighting

**Decision.** Every amount is per currency, as `{ currency, total, weighted }`. `total` is the sum of the effective
value (`effectiveOpportunityValueSql`); for facts it is the snapshotted value. `weighted` is
`sum(value × win_probability / 100)` over the opportunities whose status has a probability, `null` when none has.
The probability is a **new** optional status attribute (OQ-1), snapshotted on the fact.

**Rationale.** Ruling 4 says "weighted by status `weight`". The code says `weight` is the column order — a number
from 0 to 100 000 that drag-reorder rewrites in steps (evidence above). Multiplying a value by it would produce a
number that changes when someone reorders the board. A probability has to be something an operator sets on
purpose. Until it is set, the weighted column is simply empty.

**Rejected.** *Use `weight`*: see above. *Derive probability from the column position (n-th of m open
statuses)*: invents a figure nobody configured and silently changes when a status is added. *Probability per
opportunity*: a new field on every opportunity, not what the issue or the ruling describe.

## R-11. Overdue

**Decision.** Open, and `expected_close_date < today` where today is the current date in the reporting time zone.
Computed in `opportunity-stall.ts` (`overdueSql(alias, todayParam)`). The opportunity and board services take the
same `reportingTimeZone()` dependency the analytics service has.

**Rationale.** Ruling 1 (separate mark), ruling 7 (reporting time zone). `expected_close_date` is a calendar date,
so "passed" needs a calendar.

**Rejected.** *UTC today*: an opportunity due today in Warsaw would turn overdue at 01:00 local time. (The list's
`createdFrom`/`createdTo` filters were UTC, as `analytics-service.ts:133` said; the owner ruled to move them to the
reporting time zone in PR 1 — R-18.)

## R-12. No domain event

**Decision.** No `crm.opportunity.stalled.v1` event in this feature.

**Rationale.** No consumer exists; a published event is contract surface (`specs/conventions/contract-surface.md`).
The fact table makes adding one later a one-line emit in the detect step.

## R-13. Quote-led mode

**Decision.**

- System moves (quote triggers, order statuses) begin a new stay; nothing special (FR-040). They write history rows
  through the same transition path (`opportunity-transition-service.ts:304-314`).
- **Excluded from stalled:** an opportunity with a `crm_quote_trigger_outcomes` row for a terminal trigger
  (`rejected`, `canceled`, `draft_discarded`, `expired`, `superseded`, `converted`) whose outcome is `unmapped` or
  `skipped`. Its quote is over, the trigger did not close the opportunity, and the operator is refused the closing
  move (209 FR-045) — an alert would ask for an action the system refuses. The predicate lives in
  `opportunity-stall.ts`.
- Links and names in the bell follow `opportunityLinkPath` with the recipient's link target, which already handles a
  recipient who may not open quotes (`crm-notifier.ts:159-171, 242-246`).

**Rationale.** Ruling 8 ("nothing there counted as stalled by mistake"). The three ways a quote's opportunity could be
miscounted were checked: (a) automatic moves — they restart the stay, correctly; (b) a dead quote whose terminal
trigger was unmapped or refused — excluded; (c) a trigger caught up late by the sweep (60-second tick,
`quote-led-sweep-worker.ts:13`) — a lag of a minute against thresholds of days, accepted.

**Rejected.** *Exclude every quote's opportunity*: a quote shared and forgotten is the most valuable stall to hear about,
and the rep can act on the quote. *Read the quote's status through `quoteRequestReadPort` in the detection*: a port call
per opportunity in a system-scope sweep, and a dependency on `quote_requests` being present; the outcome table is
CRM's own record of what the quote did.

## R-14. Admin surfaces

**Decision.**

- Status dialog: "Alert after … days" (open kinds only) and "Win probability %" (OQ-1), with the 24-hour sentence as
  hint. The statuses table gains a threshold column.
- List and board: a *Stalled* badge (text + icon, never colour alone) with "12 days in *Offer sent* (limit 7)", an
  *Overdue* badge, and *Stalled only* / *Overdue only* filter toggles. Board columns show "3 stalled".
- Opportunity screen: the same two badges in the header.
- A new static route `/crm/opportunities/stalled` (the list with the filter fixed on), and a palette action
  `open-stalled-opportunities` targeting it, `crm:read`, `whenSetting: crm.quote_led_mode = false` (the list is
  withdrawn in that mode, 209 FR-032).
- Analytics: a *Stalled opportunities* section on `/crm/analytics`, three cards plus the extended *Time in status*
  card; the analytics palette action gains "stalled, stuck, stale" keywords (PL via `keywordsKey`).
- No new nav entry (the screens are reached from the list, the board and analytics).

**Rationale.** Principle XVI needs the stalled list reachable from ⌘K; a `targetRoute` cannot carry `?stalled=true`
(`module-admin-surfaces.md:140`), so the filtered list needs an address of its own. Principle IX: badges, toggles and
cards are the admin kit's (`Badge`, `FigureCard`, `EChart`).

**Rejected.** *A dedicated "Stalled" screen with its own table*: duplicates the list. *A sidebar entry*: the sidebar is
for destinations, and this is a view of one.

## R-15. What history before the upgrade can and cannot show

**Can:** every past stay's duration, from the status history, measured against **today's** threshold — the extended
*Time in status* figure (FR-053), which says so on screen. **Cannot:** whether a past stay was stalled *by the
threshold in force then* (no threshold existed), when the system would have noticed, who would have been told, or what
the opportunity was worth at that moment (`crm_opportunity_value_changes` exists only from migration
`20261109T163616` (issue #470) and records what Commands changed, for the change history — it is not a valuation series,
and whether every computed-value recalculation lands in it was not verified for this design). So no fact is synthesised
for the past, and
*Stalls over time* / *After stalling* begin at the upgrade; their empty state says "Recorded from <date of first fact>".

**Rejected.** *Synthesise facts from history against today's threshold at migration time*: would present today's
threshold as the past's and violate ruling 5 at the moment of installation.

## R-16. The analytics figures

**Decision.** Extend `timeInStatus` (two fields per row: `thresholdDays`, `overThresholdCount`); add three figures, one
endpoint and one card each, gated `crm:analytics`, narrowed by `analyticsScopePredicate`, answering `{ data, timeZone }`:

| Figure | Selects | Source |
| --- | --- | --- |
| `stalled-now` | now, no range; Sales Channel and assignee filters | live, the one definition |
| `stall-trend` | facts with `recorded_at` in the range | facts |
| `stall-outcomes` | opportunities with a fact recorded in the range (their first one in it) | facts + the opportunity's state now |

`groupBy ∈ { status, assignee, source, organization }` on `stalled-now` and `stall-outcomes`. For facts, *assignee*
is the snapshotted one and the assignee filter applies to it; *organization* and *source* are the opportunity's
current ones (a merge moves the opportunity; `source` never changes). Buckets: day for ranges up to 62 days, else month,
both in the reporting time zone. Organization rows: the 50 largest by count, `truncated` saying whether there were
more.

**Rationale.** Owner: "extend `timeInStatus`, do not build a second one". The analytics service's existing shape
(one grouped statement per figure, `analytics-service.ts:107-134`) and screen shape (one card per figure, its own
loading/empty/error state, `AnalyticsPage.tsx:16-46`) are followed.

**Rejected.** *One endpoint answering all stall figures*: one slow figure would hold the others, against the screen's
stated design. *Counting facts rather than opportunities in outcomes*: an opportunity stalling in three statuses would
count as three losses.

## R-17. E-mail

**Decision.** Not in this feature. Ruling 3: "e-mail only if the reminder pattern gives it almost free". It does not: it
needs a new `transactionalEmails` declaration (`CRM/manifest.ts:598-617`), default subject and body in two languages
pushed at boot (`CRM/backend/email-templates/event-reminder-defaults.ts`, `CRM/backend/index.ts:1615-1621`), a sender
wrapper (`event-reminder-email.ts`, 147 lines), the online check, a digest e-mail as well as a single one, and their
tests and documentation — roughly the size of the bell work again.

---

## Open questions for the owner — ruled 2026-12-27

Each had a recommendation; the owner's answer of 2026-12-27 follows it as **Ruling**, and is binding. The
recorded rulings are also in `spec.md` § *Clarifications*.

1. **OQ-1 — "Weighted by status `weight`" conflicts with the code.** `weight` is the display/board order, 0–100 000,
   rewritten by drag-reorder (`CRM/backend/entities/crm-opportunity-status.entity.ts:116-118`,
   `packages/contracts/src/crm.ts:686`, `specs/143-crm-sales-opportunities/data-model.md:101`,
   `CRM/backend/services/status-reorder.ts`). Multiplying by it gives a figure that changes when someone drags a
   column. **Recommendation:** add an optional `win_probability` (0–100 %) to open statuses, set in the same dialog,
   snapshotted on each fact; show weighted value only where it is set. Alternative: drop "weighted" from this feature.
   Needed **before PR 1**, because the fact table snapshots it.
   **Ruling:** the recommendation — optional `win_probability` 0–100 on open statuses only, copied onto the fact; no
   default, no guessed value; a weighted figure covers only rows that have one and says how many have none, and with none
   set says where to set it instead of showing 0. Column, admin field, validation and the copy in PR 1; cards in PR 2.
2. **OQ-2 — "Days" = 24-hour periods** from entering the status (R-2), stated on screen. Consistent with *Time in
   status* (`CRM/admin/lib/analytics-format.ts:9`). **Recommendation:** accept.
   **Ruling:** accepted; stated in the threshold field's help text and in the mark's tooltip.
3. **OQ-3 — Recipient when there is no usable assignee.** **Recommendation:** the representative the default-assignee rule
   picks today for the organization (`CRM/backend/domain/default-assignee.ts:19-41`), else nobody (recorded
   `no_recipient`, still marked and counted). Alternatives: nobody at all; a configurable fallback list (new setting).
   **Ruling:** the recommendation — `resolveDefault`, active, holding `crm:read`, reaching the organization at send time;
   the bell text to the default representative says that nobody usable is assigned (kind
   `crm.opportunity.stalled_unassigned`, `contracts/stall-detection.md` §4). Otherwise `no_recipient`.
4. **OQ-4 — Opportunities without a first history row.** None can exist through code (writers
   `opportunity-service.ts:606-613`, `opportunity-transition-service.ts:304-314`, demo `sales-pipeline.ts:818-828`; table
   born with the opportunities table, `20261005T132439_crm_init.ts:200-217`). **Recommendation:** the PR-1 migration
   inserts a `created` row at `created_at` for any that do (expected 0, logged). Alternative: leave them never stalled.
   **Ruling:** the recommendation (defensive backfill, expected 0 rows).
5. **OQ-5 — Flood-control numbers.** Late limit 24 h (as reminders, `event-reminder-service.ts:20`), digest above 5 entries
   per recipient per pass, tick every 15 min, threshold 1–365 days. **Recommendation:** accept as constants.
   **Ruling:** accepted as constants.
6. **OQ-6 — E-mail.** Not "almost free" (R-17). **Recommendation:** bell only now; e-mail as a follow-up issue if
   representatives miss bell entries.
   **Ruling:** bell only, no e-mail.
7. **OQ-7 — Quote-led dead quotes.** **Recommendation:** exclude from stalled a quote's opportunity whose terminal trigger was
   `unmapped`/`skipped` (`CRM/backend/entities/crm-quote-trigger-outcome.entity.ts:6`), because the operator cannot close
   it (`opportunity-transition-service.ts:229-233`). Sub-question: keep the exclusion after the mode is switched off (when
   the operator *can* close it)? Recommendation: exclude only while the mode is on — then the alert becomes actionable.
   **Ruling:** excluded while quote-led mode is on, and the board and list do not mark it either: the exclusion is inside
   the single definition, so mark, alert and figures always agree.
8. **OQ-8 — Attribution in *After stalling*.** **Recommendation:** representative = assignee when it stalled (snapshot);
   value lost = value at the moment it stalled. Alternatives: current assignee; value at closing.
   **Ruling:** the assignee at the moment of stalling, the value then, counted once by the first stall in the range (PR 2).
9. **OQ-9 — Palette in quote-led mode.** A `targetRoute` cannot carry a filter (`specs/conventions/module-admin-surfaces.md:140`)
   and the list is withdrawn in quote-led mode (209 FR-032). **Recommendation:** the new action only in classic mode; in
   quote-led mode the board's *Stalled only* toggle and the analytics action's new keywords. Alternative: a
   `/crm/board/stalled` route as well.
   **Ruling:** the recommendation — new route `/crm/opportunities/stalled` with its action in classic mode; in quote-led
   mode the board's *Stalled only* toggle plus keywords on the analytics action.
10. **OQ-10 — Visibility (ruling 6) matches the code, confirm the consequence.** CRM analytics are narrowed by organization
    reach only, not by assignee (`CRM/backend/services/analytics-service.ts:61-78`; 222 *Out of scope*,
    `specs/222-quote-request-visibility/spec.md:77`). So a representative holding `crm:analytics` sees colleagues' stalls in
    the organizations they reach, as they see colleagues' wins today. **Recommendation:** keep it identical (ruling 6).
    **Ruling:** organization reach, as CRM analytics today.
11. **OQ-11 — Reassignment during a stay.** One alert per stay (ruling 2) means a new assignee is not told about a stay that
    stalled before they took it. **Recommendation:** accept; the mark and the *Stalled only* filter on "mine" show it.
    **Ruling:** no new alert; the new assignee sees the mark.
12. **OQ-12 — Threshold bounds and probability on closing statuses.** **Recommendation:** threshold 1–365 on open statuses only;
    probability on open statuses only (won is 100 %, lost 0 % by meaning, and closed-not-lost has none).
    **Ruling:** threshold and probability on open statuses only; refused for won, lost and closed.

13. **OQ-13 — Overdue against the list's UTC date filters** (R-11). **Ruling:** move the list's date filters to the
    reporting time zone in PR 1 if small and safe, with tests on both edges of midnight. **Done in PR 1** (R-18).

## R-18. The list's date filters follow the reporting time zone (owner ruling, OQ-13)

**Decision.** `createdFrom` / `createdTo` on the list and the board, and the board field filters over instants
(`updatedAt`, `closedAt`), count calendar days in the reporting time zone through `analyticsRange`
(`CRM/backend/domain/analytics-range.ts`) and, in SQL, `?::date::timestamp at time zone ?`. The `expectedCloseDate`
filter is a calendar date already and is unchanged.

**Rationale.** Overdue is a calendar question answered in the reporting time zone (R-11); a list that filtered by UTC days
beside it would disagree around midnight. The change is two sites in the services and one helper in
`domain/board-card-fields.ts`, and with the default zone (`UTC`) every answer is what it was.

**Rejected.** *Leave UTC and document the gap*: the owner asked for the fix where it is small and safe, and it is.

## Risks

- **The PR-1 migration shape depends on OQ-1.** If the owner drops weighting after PR 1, a column is dropped later.
- **Clock skew.** `changed_at` is written by the application clock (`crm-opportunity-status-history.entity.ts:46`) and the job
  compares with the application clock too; a skew between nodes shifts a crossing by the skew. Negligible against days.
- **Deleting an opportunity deletes its facts** (cascade), so past *Stalls over time* numbers drop when opportunities are deleted
  — a deletion, not a threshold change, rewrites them. Accepted; consistent with the status history.
- **The late rule hides real crossings after an outage longer than a day.** They are marked and counted, only not told.
- **A wrong digest threshold** either floods (too high) or hides detail (too low); it is one constant.
- ~~**Overdue uses the reporting time zone while the list's created-date filters use UTC**~~ — resolved by R-18.
- **D-198: pull requests do not run the contract and integration suites.** The integration tests this feature adds run on
  `master` afterwards; each PR's verification task runs them locally (`specs/conventions/backend-test-suite.md`).
- **Read sizes and generated artefacts move** with new files (AGENTS.md *traps*): `composer:generate`, `manifests:generate`,
  `pnpm install --lockfile-only` and the check estate are explicit tasks.
