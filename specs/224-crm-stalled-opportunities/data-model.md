# Data model: Stalled opportunities (feature 224)

All changes are in module `crm` (`packages/modules/crm/`). **One migration, in PR 1**, scaffolded with
`pnpm --filter backend run migration:new -- --module crm --name opportunity_stalls` and registered with
`composer:generate` (`specs/conventions/module-migrations.md` items 1–2). No other module's table is read or
written by it; no new cross-module foreign key, so no new manifest dependency. PR 2 adds no schema.

## 1. `crm_opportunity_statuses` — three new columns

| Column | Type | Rule |
| --- | --- | --- |
| `stall_threshold_days` | `integer null` | `check (stall_threshold_days between 1 and 365)`; `check (kind = 'open' or stall_threshold_days is null)` |
| `stall_threshold_set_at` | `timestamptz null` | set by the Command whenever `stall_threshold_days` takes a new value (including from null), nulled when it is cleared; `check ((stall_threshold_days is null) = (stall_threshold_set_at is null))` |
| `win_probability` (OQ-1, ruled) | `smallint null` | `check (win_probability between 0 and 100)`; `check (kind = 'open' or win_probability is null)` |

Entity `CrmOpportunityStatus` (`CRM/backend/entities/crm-opportunity-status.entity.ts`) gains the three properties,
all in `OptionalProps`. `GlobalEntity` as before (platform-wide configuration).

`OpportunityStatusDef` (the graph, `CRM/backend/domain/opportunity-status-graph.ts`) and `WorkflowReadService.loadGraph`
carry them, so every consumer that already loads the graph has the threshold without another read.

**Audit state** (`specs/conventions/audit-state.md`): the status `snapshot()` (`workflow-config-service.ts:71-81`) adds
`stallThresholdDays` and `winProbability` — configuration values, platform-global, allowed by §5.
`stall_threshold_set_at` is derived bookkeeping and is not in the state (§7).

## 2. `crm_opportunity_stalls` — new table, the stall facts

One row per stay that became stalled. Append-mostly: the alert columns are updated by the job; nothing else is ever
updated.

```sql
create table "crm_opportunity_stalls" (
  "id"                     uuid         not null,
  "opportunity_id"         uuid         not null,
  "status_history_id"      uuid         not null,  -- the history row that began the stay = the stay's identity
  "status_code"            varchar(64)  not null,  -- by value, as everywhere in the module
  "entered_at"             timestamptz  not null,  -- copy of the history row's changed_at
  "threshold_days"         integer      not null,  -- the threshold in force when recorded
  "crossed_at"             timestamptz  not null,  -- entered_at + threshold_days * 24 h
  "recorded_at"            timestamptz  not null,  -- when the job recorded it
  "origin"                 varchar(8)   not null,  -- crossed | baseline | late
  "assigned_admin_user_id" uuid         null,      -- the assignee when recorded, by value
  "currency"               varchar(3)   not null,
  "value"                  numeric(14,2) null,     -- effective value when recorded; null = not valued
  "win_probability"        smallint     null,      -- the status's probability when recorded (OQ-1)
  "alert_state"            varchar(16)  not null,
  "alert_admin_user_id"    uuid         null,      -- who was told (bell or digest), by value
  "alert_handled_at"       timestamptz  null,      -- the claim stamp, then the settle time
  constraint "crm_opportunity_stalls_pkey" primary key ("id"),
  constraint "crm_opportunity_stalls_stay_unique" unique ("status_history_id"),
  constraint "crm_opportunity_stalls_opportunity_fk" foreign key ("opportunity_id")
    references "crm_opportunities" ("id") on delete cascade,
  constraint "crm_opportunity_stalls_history_fk" foreign key ("status_history_id")
    references "crm_opportunity_status_history" ("id") on delete cascade,
  constraint "crm_opportunity_stalls_origin_check" check ("origin" in ('crossed', 'baseline', 'late')),
  constraint "crm_opportunity_stalls_alert_state_check" check ("alert_state" in
    ('pending', 'sending', 'bell', 'digest', 'no_recipient', 'not_present', 'ended', 'interrupted', 'silent')),
  constraint "crm_opportunity_stalls_silent_check" check (("origin" = 'crossed') = ("alert_state" <> 'silent')),
  constraint "crm_opportunity_stalls_threshold_check" check ("threshold_days" between 1 and 365),
  constraint "crm_opportunity_stalls_probability_check" check ("win_probability" between 0 and 100)
);
create index "crm_opportunity_stalls_opportunity_id_index" on "crm_opportunity_stalls" ("opportunity_id");
create index "crm_opportunity_stalls_recorded_at_index"    on "crm_opportunity_stalls" ("recorded_at");
create index "crm_opportunity_stalls_open_alerts_index"    on "crm_opportunity_stalls" ("alert_handled_at")
  where "alert_state" in ('pending', 'sending');
```

**The unique key is the guarantee of ruling 2**: `insert … on conflict ("status_history_id") do nothing returning "id"`
is the only insert, and only returned rows can be alerted. A stay that begins again has a new history row, hence a new
key.

Entity `CrmOpportunityStall` (`CRM/backend/entities/crm-opportunity-stall.entity.ts`),
`@TransitivelyScoped('CrmOpportunity', 'opportunityId')` like the history — no tenant column of its own, read only
joined to its opportunity (analytics) or under the job's system scope. It is not a side table (its primary key is its
own `id`; `module-migrations.md` item 4b does not apply).

### Alert states

| State | Meaning | Set by |
| --- | --- | --- |
| `silent` | `origin` is `baseline` or `late`: recorded, told to nobody | detect |
| `pending` | `origin = crossed`, waiting to be delivered | detect; settle (claim given back) |
| `sending` | claimed by a pass (`alert_handled_at` = the claim stamp) | claim |
| `bell` | one bell entry written to `alert_admin_user_id` | settle |
| `digest` | counted in one summary entry to `alert_admin_user_id` | settle |
| `no_recipient` | nobody qualified (FR-022) | settle |
| `not_present` | the notifications module is off | settle |
| `ended` | at delivery the stay was over, or no longer stalled (threshold raised or cleared, opportunity closed or excluded) | settle |
| `interrupted` | a claim unsettled after ten minutes; never retried (at most once) | claim step of a later pass |

### Origin

`stallOrigin({ crossedAt, thresholdSetAt, foundAt })` in `CRM/backend/domain/opportunity-stall.ts`:

1. `crossedAt < thresholdSetAt` → `baseline` (already over when the threshold took its value);
2. else `foundAt − crossedAt > 24 h` → `late`;
3. else `crossed`.

## 3. `crm_opportunity_status_history` — backfill only

No schema change. The migration inserts a first row for any opportunity that has none (research R-3, OQ-4 ruled: defensive, expected 0 rows):

```sql
insert into "crm_opportunity_status_history"
  ("id", "opportunity_id", "from_status_code", "to_status_code", "changed_at", "cause")
select gen_random_uuid(), o."id", null, o."status_code", o."created_at", 'created'
  from "crm_opportunities" o
 where not exists (select 1 from "crm_opportunity_status_history" h where h."opportunity_id" = o."id");
```

Same module's tables, so `check:module-boundary` R1/R2 are not engaged. Idempotent; expected to insert 0 rows.

## 4. The one definition (read model, not a table)

`CRM/backend/domain/opportunity-stall.ts` composes, over `crm_opportunities o`:

```sql
join "crm_opportunity_statuses" s
  on s."code" = o."status_code" and s."kind" = 'open' and s."stall_threshold_days" is not null
cross join lateral (
  select h."id", h."changed_at", h."to_status_code"
    from "crm_opportunity_status_history" h
   where h."opportunity_id" = o."id"
   order by h."changed_at" desc, h."id" desc
   limit 1
) cur
where cur."to_status_code" = o."status_code"
  and cur."changed_at" + s."stall_threshold_days" * interval '24 hours' < :now
  and not <quoteLedTerminalExclusion(o)>      -- R-13, OQ-7
```

`quoteLedTerminalExclusion(o)`:

```sql
exists (
  select 1 from "crm_quote_trigger_outcomes" t
   where t."opportunity_id" = o."id"
     and t."trigger_code" in ('rejected', 'canceled', 'draft_discarded', 'expired', 'superseded', 'converted')
     and t."outcome" in ('unmapped', 'skipped')
) and <quote-led mode on>                       -- OQ-7 ruled: only while the mode is on; a bound parameter
```

Overdue: `s."kind" = 'open' and o."expected_close_date" < :todayInReportingZone`.

Indexes used: `crm_opportunities (status_code)`, `crm_opportunity_status_history_current_stay_index`
(`(opportunity_id, changed_at desc, id desc) include (to_status_code)`, added by this feature's migration so the
current stay is read from the index alone, in the definition's order), `crm_opportunity_stalls_stay_unique`, the
outcomes' `(opportunity_id, occurred_at)` index.

The list's and the board's `stalled` / `overdue` filters are `exists` conditions correlated with the row of the
tenant-scoped read (`stalledOpportunitySql(o, …)`, `overdueOpportunitySql(o, …)`), and the board's per-column count a
lateral join on the same definition (`stalledOpportunityJoinSql(o, …)`), so they cost the Opportunities the reader
reaches; never an `id in (…)` set over every Organization's Opportunities.

## 5. Contracts (`packages/contracts/src/crm.ts`) — additive only

| Schema | Change |
| --- | --- |
| `CreateOpportunityStatusRequestSchema` (and so `Update…`) | `stallThresholdDays: int 1–365, nullable, optional`; `winProbability: int 0–100, nullable, optional` |
| `OpportunityWorkflowStatusSchema` | `stallThresholdDays: number \| null`, `stallThresholdSetAt: iso \| null`, `winProbability: number \| null` |
| `OpportunitySummarySchema` | `stall?: { enteredAt: iso, thresholdDays: int, stalledSince: iso }`; `overdue?: true` |
| `opportunityFilterShape` | `stalled?: 'true' \| 'false'`, `overdue?: 'true' \| 'false'` (→ boolean) |
| `OpportunityBoardColumnSchema` | `stalledCount?: int ≥ 0` (present for a column whose status has a threshold) |
| `OpportunityTimeInStatusRowSchema` | `thresholdDays: int \| null`, `overThresholdCount: int \| null` (PR 2) |
| new (PR 2) | `OpportunityStallValueSchema`, `OpportunityStalledNow…`, `OpportunityStallTrend…`, `OpportunityStallOutcomes…` — `contracts/admin-api.md` §4 |

Every addition is optional on reads that existed, so a consumer that predates it parses as before.
