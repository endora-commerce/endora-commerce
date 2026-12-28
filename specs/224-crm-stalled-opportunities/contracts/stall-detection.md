# Contract: stall detection, the job and the alert (feature 224, PR 1)

Normative for `CRM/backend/domain/opportunity-stall.ts`, `CRM/backend/services/opportunity-stall-service.ts`,
`CRM/backend/workers/opportunity-stall-worker.ts` and the notifier additions. `CRM/` = `packages/modules/crm/src/`.

## 1. The definition — one file

`CRM/backend/domain/opportunity-stall.ts` exports and is the only file that states:

| Export | Kind | Used by |
| --- | --- | --- |
| `STALL_DAY_MS = 86_400_000` | constant | everything below |
| `stallCrossingAt(enteredAt, thresholdDays): Date` | pure | marks, origin, tests |
| `isStalled({ kind, thresholdDays, enteredAt, now, excluded }): boolean` | pure | unit tests, the admin mark's wording |
| `isOverdue(expectedCloseDate, today): boolean` | pure | unit tests |
| `stallOrigin({ crossedAt, thresholdSetAt, foundAt }): 'crossed' \| 'baseline' \| 'late'` | pure | detect |
| `STALL_LATE_LIMIT_MS = 24 h` | constant | `stallOrigin` |
| `currentStayLateralSql(alias)` | SQL | every SQL consumer |
| `stalledPredicateSql(alias, { now, quoteLedOn })` | SQL + params | detect, probe, marks, `held`, `stalled-now` |
| `stalledOpportunitySql(o, { now, quoteLedOn })` | SQL + params | the list and board `stalled` filters — an `exists` correlated with the row `o`, so a read costs the rows its reader reaches, never the platform's |
| `stalledOpportunityJoinSql(o, { now, quoteLedOn })` | SQL + params | the board's per-column count — the same condition as the sub-select of a `left join lateral … on true`, correlated with `o` |
| `overduePredicateSql(alias, { today })` / `overdueOpportunitySql(o, { today })` | SQL + params | marks, filters (the latter correlated as above), `stalled-now` |
| `exceedsThresholdSql(durationExpr, thresholdDaysExpr)` | SQL | `timeInStatus` threshold column |
| `QUOTE_LED_TERMINAL_TRIGGERS` | constant | the exclusion |

`opportunity-stall.test.ts` asserts the pure rules (boundaries: exactly at the threshold is **not** stalled; one
millisecond after is), the DST case (a threshold crossing a DST change in `Europe/Warsaw` is still `n × 24 h`), and that
no other file under `CRM/` contains `stall_threshold_days` beside `interval` or `86400`/`86_400`.

## 2. The job

| | |
| --- | --- |
| Queue / scheduler id | `crm-opportunity-stalls` / `crm-opportunity-stalls` |
| Interval | `STALL_CHECK_EVERY_MS = 15 × 60 000` |
| Consumer | `concurrency: 1` per process; attached through `ctx.worker`; built only when `processRunsWorkers && moduleQueueRedis` |
| Presence | `effectiveState.isPresent('crm')` asked by the job before the probe and by the tick before the pass, outside any `try` |
| Probe | `OpportunityStallService.hasStallWork(now)` — `anyRowExists` over (a) the detect predicate, (b) `alert_state = 'pending'`, (c) `alert_state = 'sending' and alert_handled_at < now − 10 min`; no scope, one bit |
| Scope | `enterSystemScope('crm: record and announce stalled opportunities', tick)` only when the probe says yes |
| Failure | a failed pass is logged and not rethrown (next tick retries); `rethrowIfModuleDisabled` everywhere |
| Batch | at most `STALL_CLAIM_BATCH = 100` claims per pass |

### Pass

1. **Detect** — Command `crm.opportunity_stall.detect`, `objectType: 'crm_opportunity_stall'`, `objectId: 'sweep'`,
   `skipAudit: true`:

   ```sql
   insert into "crm_opportunity_stalls" (… columns …)
   select gen_random_uuid(), o."id", cur."id", o."status_code", cur."changed_at", s."stall_threshold_days",
          cur."changed_at" + s."stall_threshold_days" * interval '24 hours',
          :now, <origin>, o."assigned_admin_user_id", o."currency", <effective value of o>, s."win_probability",
          case when <origin> = 'crossed' then 'pending' else 'silent' end, null, null
     from "crm_opportunities" o <the one definition>
    where not exists (select 1 from "crm_opportunity_stalls" f where f."status_history_id" = cur."id")
   on conflict ("status_history_id") do nothing
   ```

   `<origin>` is the SQL rendering of `stallOrigin` (`case when crossed_at < s.stall_threshold_set_at then 'baseline'
   when :now - crossed_at > interval '24 hours' then 'late' else 'crossed' end`), built in `opportunity-stall.ts`; a unit
   test holds the SQL and the pure function to the same table of cases.

2. **Claim** — Command `crm.opportunity_stall.claim`, `skipAudit`: mark `interrupted` every `sending` claim older than
   ten minutes; settle as `origin = 'late'`, `alert_state = 'silent'` every `pending` fact whose `crossed_at` is more than
   `STALL_LATE_LIMIT_MS` (24 h) before `:now` — an alert that kept being given back (the bell write threw) is never
   sent that late and no later pass finds it (FR-024); then `select … from crm_opportunity_stalls f join crm_opportunities o … where f.alert_state = 'pending'
   order by f.crossed_at, f.id limit 100 for update of f skip locked`, set `sending` and `alert_handled_at = :now`,
   commit. Reads with each claim: the opportunity's number, organization, assignee, status code, and the fact's
   `status_history_id`.

3. **Deliver** — outside any transaction, per claim:
   - **still held** — the row still carries this pass's stamp and `sending`/`interrupted`;
   - **still current** — the opportunity's current stay is still `status_history_id` and it is still stalled under the
     definition **now** (else → `ended`);
   - **recipient** — §3;
   - group the claims by recipient; a recipient with ≤ `STALL_DIGEST_ABOVE = 5` claims gets one entry each, with more one
     digest entry; `CrmNotifier.notify` decides presence first (`not_present` when the bell is off).

4. **Settle** — Command `crm.opportunity_stall.record`, `skipAudit`, guarded by `alert_handled_at = :stamp and
   alert_state in ('sending', 'interrupted')`: record `bell` / `digest` / `no_recipient` / `not_present` / `ended` with
   `alert_admin_user_id`; give back (`pending`, stamp cleared) a claim for which it is known nothing was written (the
   recipient lookup or the bell write threw). A pass that stops early gives back what it never reached. This is
   `event-reminder-service.ts:253-366` with a fact in place of an Event.

**At most once.** A process dying between claim and settle leaves `sending` → `interrupted` ten minutes later, never
retried: a bell entry may exist and there is no way to know (the reminder's rule).

**Audit.** The three Commands are bookkeeping about derived facts, not a change to an opportunity, and record no audit
entry — the precedent is `crm.event_reminder.expire` / `.claim` / `.record` (`event-reminder-service.ts:454-567`).
The threshold Command that causes facts to appear *is* audited (`contracts/admin-api.md` §1).

## 3. Recipient

`OpportunityStallService.#recipientOf(claim)`, read at delivery:

1. candidates, in order, de-duplicated: the assignee; the default representative —
   `OpportunityAssignmentService.resolveDefault(organizationId, null)`
   (`CRM/backend/services/opportunity-assignment-service.ts:75-87`, i.e. `pickDefaultAssignee` over
   `salesReps.listForOrganization`, longest-standing active assignment first), asked only when the assignee does not
   qualify;
2. the first candidate for whom all hold: `isActiveAdministrator(admin)`; permissions include `crm:read` or `*`;
   `canReach(admin.id, organizationId)` (`createAdminReach`, `admin-reach.ts`);
3. none → `no_recipient`.

The recipient carries **how** it was reached (`assignee` | `default`), which picks the entry's kind (§4).

Ports: `adminUserReadPort`, `permissionService`, `adminTenantScopePort`, and `organizationSalesRepScopePort` through the
assignment service — all already resolved by the module (`CRM/backend/index.ts:464-491`); no new manifest edge.

## 4. The bell entries

Added to `crmNotificationText` (`crm-notifier.ts:66-109`) and `CrmNotificationKind`:

| Kind | English sentence (stored `title`) | `titleMessage` |
| --- | --- | --- |
| `crm.opportunity.stalled` | `Opportunity {number} has passed the alert threshold of {status} ({days} d)` | `crm` / `notifications.stalled.title` / `{ number, status, days }` |
| `crm.opportunity.stalled_unassigned` | `Opportunity {number} has passed the alert threshold of {status} ({days} d) and nobody usable is assigned to it` | `crm` / `notifications.stalledUnassigned.title` / `{ number, status, days }` |
| `crm.opportunity.stalled_digest` | `{count} opportunities have stalled` — or, when `unassigned > 0`, `{count} opportunities have stalled; nobody usable is assigned to {unassigned} of them` | `crm` / `notifications.stalledDigest.title` / `{ count }`, or `notifications.stalledDigestUnassigned.title` / `{ count, unassigned }` |

`stalled_unassigned` is the entry to the default representative (§3 step 2, OQ-3 ruled): it says that nobody usable is
assigned. A digest counts how many of its stays reached the recipient that way.

- `status` is the status's `defaultName` — its name, never its code — both in the stored sentence and in the
  `titleMessage` params, read when the fact is claimed (the code only when the status no longer exists); `days` the
  threshold.
- No title, organization or amount: the bell is read outside the tenant scope (the module's rule, `crm-notifier.ts:44-55`).
- Link: `stalled` → `opportunityLinkPath(opportunityId, {}, await linkTarget(opportunityId, recipient))` (quote page for a
  quote's opportunity when the recipient may open quotes, none when not). `stalled_digest` → `/crm/opportunities/stalled`
  in either mode — the stalled opportunities the reader may see; in quote-led mode the Admin UI opens the Quotes board
  with *Stalled only* on from that address; `subjectType: 'crm_opportunity_stall'`, `subjectId: <recipient id>`
  (a digest has no single opportunity). The notifier gains a third branch for it.

## 5. Module off and on

- Off: the consumer stops (worker seam); a tick in hand returns at the presence check; routes answer 503; no fact is
  written; thresholds and facts are kept.
- On again: the next pass records what crossed meanwhile — `late` (silent) for crossings more than 24 h old, `crossed` for
  the rest. Covered by the off-state test (tasks T046).
- `admin_notifications` off: `not_present`; the manifest's `degrades-without` sentence for that edge
  (`CRM/manifest.ts:259-270`) gains "and about stalled opportunities".
