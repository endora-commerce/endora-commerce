# Admin API: Stalled opportunities (feature 224)

Extends `specs/143-crm-sales-opportunities/contracts/admin-api.md`. Every route is registered through
`ctx.routes` (so it answers `503 MODULE_DISABLED` while CRM is off), gated by its `preHandler`, and every shape is a
Zod schema in `packages/contracts/src/crm.ts` first (Principle II). All changes are additive.

## §1 Workflow statuses (PR 1)

Existing routes, extended bodies. Gate unchanged: `crm:configure`.

- `POST /api/v1/admin/crm/statuses` — body gains `stallThresholdDays?: integer 1–365 | null`,
  `winProbability?: integer 0–100 | null` (OQ-1, ruled: open statuses only, no default).
- `PATCH /api/v1/admin/crm/statuses/:code` — the same two fields.
  - Only `stallThresholdDays` in the body → Command action `crm.status.set_stall_threshold`; otherwise
    `crm.status.update` as today (the `set_initial` precedent, `workflow-config-service.ts:221-227`).
  - A new value (or null → value) sets `stall_threshold_set_at = now`; null clears both.
  - `kind` changed away from `open` clears `stallThresholdDays` and `winProbability` in the same Command (FR-013).
  - A threshold or probability on a status whose resulting kind is not `open` → `422 CRM_WORKFLOW_INVALID`,
    `details.rule = details.code = 'stall_threshold_not_open'` (a new token in the manifest's `errorCodes`, with
    `errors.CRM_WORKFLOW_INVALID.stall_threshold_not_open` in both bundles).
  - Audit entry: `before` / `after` are the status snapshot, which now carries `stallThresholdDays` and `winProbability`.
- `GET /api/v1/admin/crm/workflow` — each status gains `stallThresholdDays`, `stallThresholdSetAt`, `winProbability`.

## §2 Opportunity summaries (PR 1)

Every `OpportunitySummary` — list, board card, detail (which extends it), document-opportunity lookups, analytics
drill-downs — may carry:

```ts
stall?: {
  enteredAt: string;      // ISO instant the current stay began
  thresholdDays: number;  // the status's threshold now
  stalledSince: string;   // enteredAt + thresholdDays × 24 h
};
overdue?: true;           // open and expected close date before today in the reporting time zone
```

Computed per page in `OpportunityService.#summaries` with one statement over the page's ids, from
`opportunity-stall.ts` — never per row. Absent when not stalled / not overdue.

## §3 Filters and the board (PR 1)

`GET /api/v1/admin/crm/opportunities` and `GET /api/v1/admin/crm/board` (both read `opportunityFilterShape`) accept:

- `createdFrom` / `createdTo` (and the board field filters on `updatedAt` / `closedAt`) now count calendar days in the
  reporting time zone, as overdue does (FR-035, R-18); unchanged under `UTC`.
- `stalled=true` — only stalled opportunities; `stalled=false` — only the others; absent — no filter.
- `overdue=true|false` — likewise.

Both become an `exists (…)` condition from `opportunity-stall.ts` (`stalledOpportunitySql` / `overdueOpportunitySql`),
correlated with the row of the scoped read — never an `id in (<set over every opportunity>)`, which would be evaluated
over every organization on each read; `false` is its `not exists`. The board's grouped figures statement takes the same
condition (the board states its filters twice by design, `board-service.ts:85-89`; the contract
test holds the two to the same answers).

Each board column gains `stalledCount?` — how many of the column's opportunities that match the filters are stalled,
present when the status has a threshold — from the same grouped statement (`count(*) filter (where stall."stalled")` over a `left join lateral` on the definition,
correlated with the row; under `stalled=true` it is the column's count, under `stalled=false` zero).

## §4 Analytics (PR 2)

All `GET`, gated `crm:analytics`, narrowed by `analyticsScopePredicate(orgConstraintFor())`
(`analytics-service.ts:73-78`) and answering `opportunityAnalyticsEnvelope(...)` — `{ data, timeZone }`.

Shared:

```ts
const OpportunityStallValueSchema = z.object({
  currency: z.string(),
  total: z.string(),              // numeric(16,2) as text, sum of values; never across currencies
  weighted: z.string().nullable() // sum(value × probability / 100) over rows whose status has one; null if none
});
const stallGroupBySchema = z.enum(['status', 'assignee', 'source', 'organization']);
const OpportunityStallGroupKeySchema = z.object({
  kind: stallGroupBySchema,
  id: z.string().nullable(),      // status code | admin user id | source | organization id; null = none (unassigned)
  name: z.string(),               // resolved server-side; '' when it cannot be (a deleted status: the code)
});
const OpportunityStallBucketSchema = z.object({
  count: z.number().int().nonnegative(),
  values: z.array(OpportunityStallValueSchema),
});
```

### §4.1 `GET /api/v1/admin/crm/analytics/time-in-status` — extended

Rows gain:

- `thresholdDays: number | null` — the status's threshold **now**;
- `overThresholdCount: number | null` — of the `sampleCount` stays, how many lasted (or have lasted so far) longer than
  `thresholdDays × 24 h`; `null` when the status has no threshold.

The screen labels the column "over today's threshold".

### §4.2 `GET /api/v1/admin/crm/analytics/stalled-now`

Query: `groupBy` (default `status`), `salesChannelId?`, `assignedAdminUserId?` — **no range**: it is now.

```ts
data: {
  groupBy: 'status' | 'assignee' | 'source' | 'organization',
  rows: Array<{
    key: OpportunityStallGroupKey,
    stalled: OpportunityStallBucket,
    overdue: OpportunityStallBucket,
    both: { count: number },
  }>,
  totals: { stalled: OpportunityStallBucket, overdue: OpportunityStallBucket, both: { count: number } },
  truncated: boolean,             // organization: the 50 largest rows by stalled + overdue count
}
```

Values are today's effective values; weighted by the status's probability now.

### §4.3 `GET /api/v1/admin/crm/analytics/stall-trend`

Query: `OpportunityAnalyticsQuery` (`from`, `to`, `salesChannelId?`, `assignedAdminUserId?` — the assignee filter applies
to the fact's snapshotted assignee).

```ts
data: {
  bucket: 'day' | 'month',        // day when to − from ≤ 61 days, else month; in the reporting time zone
  firstRecordedAt: string | null, // the earliest fact the reader can see — "recorded from …"
  rows: Array<{
    period: string,               // 'YYYY-MM-DD' | 'YYYY-MM'
    crossed: OpportunityStallBucket,
    silent: OpportunityStallBucket,   // baseline + late
  }>,
}
```

Values are the snapshotted values and probabilities.

### §4.4 `GET /api/v1/admin/crm/analytics/stall-outcomes`

Query: `OpportunityAnalyticsQuery` + `groupBy` (default `status`). Selects each opportunity with a fact recorded in the
range, by its **first** fact in the range.

```ts
data: {
  groupBy: ...,
  rows: Array<{
    key: OpportunityStallGroupKey,
    won: OpportunityStallBucket,
    lost: OpportunityStallBucket,
    closed: OpportunityStallBucket,       // closed, neither won nor lost (209 FR-054)
    movedOn: OpportunityStallBucket,      // open, the stay has ended
    stillStalled: OpportunityStallBucket, // open, the same stay
  }>,
  totals: { won, lost, closed, movedOn, stillStalled },
  truncated: boolean,
}
```

Values are those at the stall (OQ-8). `status` = the fact's status; `assignee` = the fact's assignee; `source` and
`organization` = the opportunity's now. Outcome = the opportunity's `closed_kind` now, else whether its current stay is
the fact's.

### §4.5 SQL sketches

`stall-trend`:

```sql
select to_char(date_trunc(:bucket, f."recorded_at" at time zone :tz), :format) as period,
       (f."origin" = 'crossed') as crossed, f."currency",
       count(*)::int, coalesce(sum(f."value"), 0)::numeric(16,2)::text as total,
       sum(f."value" * f."win_probability" / 100.0)::numeric(16,2)::text as weighted
  from "crm_opportunity_stalls" f
  join "crm_opportunities" o on o."id" = f."opportunity_id"
 where f."recorded_at" >= :start and f."recorded_at" < :end <scope on o> <channel on o> <assignee on f>
 group by 1, 2, 3
```

`stall-outcomes`:

```sql
with first_fact as (
  select distinct on (f."opportunity_id") f.*
    from "crm_opportunity_stalls" f
    join "crm_opportunities" o on o."id" = f."opportunity_id"
   where f."recorded_at" >= :start and f."recorded_at" < :end <scope on o> <filters>
   order by f."opportunity_id", f."recorded_at", f."id"
)
select <group key>, f."currency",
       case when o."closed_kind" is not null then o."closed_kind"
            when cur."id" = f."status_history_id" then 'stillStalled'
            else 'movedOn' end as outcome,
       count(*)::int, <total>, <weighted>
  from first_fact f
  join "crm_opportunities" o on o."id" = f."opportunity_id"
  cross join lateral (<latest history row of o, from opportunity-stall.ts>) cur
 group by 1, 2, 3
```

`stalled-now`: `<the one definition>` with `count(*) filter (where stalled)`, `filter (where overdue)`,
`filter (where stalled and overdue)`, grouped by key and currency, `left join` so overdue opportunities in statuses
without a threshold are counted.

Names: statuses from the graph (viewer's language), administrators through `adminUserReadPort.findByIds`, organizations
through `organizationDetailsPort` (a new dependency of `AnalyticsService`, injected at the composition root), source
labels in the Admin UI's bundle.
