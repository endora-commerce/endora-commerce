---
description: "Task list for feature 224 — stalled opportunities (issues #381, #382)"
---

# Tasks: Stalled opportunities — per-status idle threshold, alerts and stall analytics

**Input**: `specs/224-crm-stalled-opportunities/` — `spec.md`, `plan.md`, `research.md`, `data-model.md`,
`contracts/admin-api.md`, `contracts/stall-detection.md`, `contracts/admin-ui.md`.

**Tests**: required — Constitution III (TDD, NN). Every test task precedes the task it proves and is **seen failing
first** (record the failing run in the commit message or PR description). Each PR ends with its verification task.

- **[P]** parallelisable · **[USn]** user story of `spec.md`
- Paths: `CON/` = `packages/contracts/src/`, `CRM/` = `packages/modules/crm/src/`, `CRMP/` = `packages/modules/crm/`,
  `BT/` = `backend/test/`

## Shipping: phases → pull requests

| PR | Tasks | Branch | Waits for |
| --- | --- | --- | --- |
| **PR 1** — threshold column, stall facts, job, alert, marks (#381) | T001 – T059 | `feat/crm-stalled-opportunities` | — (OQ-1 … OQ-13 ruled 2026-12-27) |
| **PR 2** — analytics (#382, #381's analytics half) | T100 – T144 | `feat/crm-stalled-opportunities-analytics` off `origin/master` after PR 1 merges | PR 1 merged |

---

## PR 1 — Thresholds, stall facts, job, alert, marks

### Setup

- [x] T001 Changesets: `.changeset/224-crm-stall-contracts.md` (`@endora-commerce/contracts`: minor — status
  `stallThresholdDays`/`winProbability`, summary `stall`/`overdue`, filters `stalled`/`overdue`, board `stalledCount`) and
  `.changeset/224-crm-stall-alerts.md` (the `crm` module package: minor).

### Contracts (Principle II)

- [x] T002 [P] [US1] [US4] Failing `CON/crm.test.ts` cases: status create/update accept `stallThresholdDays` 1 and 365 and
  `null`, refuse 0, 366, 1.5, a string; `winProbability` 0/100/null accepted, −1/101 refused; workflow status parses with
  and without the three new fields; summary parses with and without `stall`/`overdue`; `stalled=true|false` and
  `overdue=true|false` parse to booleans on the list and board queries, anything else refused; board column parses with
  and without `stalledCount`.
- [x] T003 [US1] [US4] Implement in `CON/crm.ts` (`contracts/admin-api.md` §1–§3). `pnpm run build:packages`.

### Schema

- [x] T004 [US1] [US2] Failing `BT/integration/crm/migration.test.ts` cases: after migrate, the three status columns exist
  with their checks (threshold on a `won` status refused; probability 101 refused; threshold without `set_at` refused);
  `crm_opportunity_stalls` exists; a second row with the same `status_history_id` is refused by
  `crm_opportunity_stalls_stay_unique`; deleting an opportunity deletes its facts; an opportunity inserted without a history
  row gets exactly one `created` row at its `created_at` from the backfill, and a re-run inserts nothing.
- [x] T005 [US1] [US2] Scaffold `pnpm --filter backend run migration:new -- --module crm --name opportunity_stalls`; write
  `up()`/`down()` per `data-model.md` §1–§3; add `CRM/backend/entities/crm-opportunity-stall.entity.ts`
  (`@TransitivelyScoped('CrmOpportunity', 'opportunityId')`) and the three properties on `CrmOpportunityStatus`; register
  the entity in `CRM/backend/index.ts`. Run `composer:generate`; commit the regenerated registry.

### The one definition (FR-001 – FR-006)

- [x] T006 [P] [US2] [US3] [US4] Failing `CRM/backend/domain/opportunity-stall.test.ts`: `stallCrossingAt` = entered + n × 24 h
  across a `Europe/Warsaw` DST change; `isStalled` false at exactly the threshold, true 1 ms after, false for a non-open kind,
  a null threshold, an excluded opportunity; `isOverdue` by calendar date; `stallOrigin` table (baseline when crossed before
  `set_at`; late when found > 24 h after crossing; crossed otherwise; boundaries at exactly 24 h); the SQL rendering of
  `stallOrigin` agrees with the pure one on the same table (executed against a `values` list in the integration DB, or
  asserted structurally); **the sweep**: no other file under `CRM/` multiplies `stall_threshold_days` by an interval or by
  86 400 (shape of `CRM/backend/domain/effective-value.test.ts`).
- [x] T007 [US2] [US3] [US4] Implement `CRM/backend/domain/opportunity-stall.ts` (`contracts/stall-detection.md` §1),
  including `quoteLedTerminalExclusionSql` (R-13).
- [x] T008 [US4] Failing `BT/integration/crm/opportunity-stalls.test.ts` § *definition*: fixtures — open status with threshold
  7; opportunities entered 6 d 23 h, 7 d + 1 min, 30 d ago; one in a won status 30 d; one in an open status without threshold;
  one whose last history row's `to_status_code` mismatches (written by SQL) → stalled set is exactly the 7 d + 1 min and 30 d
  ones; a quote's opportunity with an `unmapped` `expired` outcome is excluded while quote-led mode is on and included while
  it is off (OQ-7 ruled), and neither the list mark nor the filter shows it then; a system move (`cause = 'quote_trigger'`) starts a new stay (FR-040).
- [x] T009 [US4] Make T008 pass through `OpportunityStallService.stalledIds` / the SQL fragments (no new rule).
  Done (2026-12-27): through the SQL fragments of `domain/opportunity-stall.ts` and `OpportunityStallMarks`; there is no `stalledIds` method.

### Threshold configuration (US1, FR-010 – FR-013)

- [x] T010 [P] [US1] Failing `CRM/backend/services/workflow-config-service.test.ts` cases: only-threshold patch →
  action `crm.status.set_stall_threshold`, before/after carry `stallThresholdDays`; a new value sets `stallThresholdSetAt`,
  `null` clears both; kind `open → won` (status unused) clears threshold and probability in the same Command; threshold on a
  `lost` status → 422 `CRM_WORKFLOW_INVALID` `stall_threshold_not_open`; create with a threshold on an open status succeeds.
- [x] T011 [P] [US1] Failing `BT/contract/crm/workflow.contract.test.ts` cases: the PATCH/POST bodies and the workflow GET shape
  (§1); `crm:read` alone gets 403 on the write.
- [x] T012 [US1] Implement in `workflow-config-service.ts`, `workflow-read-service.ts`, `domain/opportunity-status-graph.ts`
  (status def), routes unchanged; manifest `errorCodes` token `stall_threshold_not_open`; i18n `errors.…` and
  `auditLog.crm.status.set_stall_threshold` (en + pl).
- [x] T013 [US1] Failing `BT/integration/crm/audit-coverage.test.ts` addition: the new action writes one audit entry whose
  state passes `audit-state.md` §6 (no undeclared key), then implement whatever it reveals.
  Done (2026-12-27) in `BT/contract/crm/workflow.contract.test.ts` rather than `audit-coverage.test.ts`: statuses are platform-global (`audit-state.md` §5); the case asserts the state keys.

### Marks and filters (US4, FR-030 – FR-033)

- [x] T014 [P] [US4] Failing `BT/contract/crm/opportunities.contract.test.ts` and `board.contract.test.ts` cases: summary carries
  `stall` (enteredAt, thresholdDays, stalledSince) only for stalled rows and `overdue: true` only for overdue rows; the detail
  carries both; `stalled=true` / `false` and `overdue=true` / `false` filter the list and the board identically (the board's
  "filters stated twice" agreement test extended); `stalledCount` per thresholded column equals the list's `stalled=true` count
  for that status; a confined administrator's counts cover their organizations only.
  Done (2026-12-27) in `BT/integration/crm/opportunity-stalls.test.ts` (marks on summary and detail, list/board filter agreement, `stalledCount`, a confined representative) rather than in the two contract files.
- [x] T015 [US4] Failing unit cases in `CRM/backend/services/opportunity-service.test.ts`: marks are read with **one**
  statement per page (spy on the connection), not per row; overdue "today" comes from the injected reporting time zone
  (an expected close date of today is not overdue in `Pacific/Kiritimati` at 23:30 UTC the previous day, etc.).
  Done (2026-12-27) in `CRM/backend/services/opportunity-stall-marks.test.ts` (one statement per page; Kiritimati) rather than `opportunity-service.test.ts`.
- [x] T016 [US4] Implement: `OpportunityService.#summaries` marks; `list` and `BoardService.conditions`/`figures` filters and
  `stalledCount`; `reportingTimeZone` injected into both services (reuse the instance at `CRM/backend/index.ts:1361-1364`).
- [x] T017 [US4] Failing cases (FR-035, OQ-13): `createdFrom` / `createdTo` on the list and the board, and the board field
  filters on `updatedAt` / `closedAt`, in `Europe/Warsaw` — an opportunity created at 23:30 UTC on the 1st is on the 2nd's
  filter and not on the 1st's, one at 22:59:59 UTC (23:59:59 local) on the 1st's and not on the 2nd's; unchanged in `UTC`.
- [x] T018 [US4] Implement through `analyticsRange` and a zone-aware SQL day start in `domain/board-card-fields.ts`.

### Job, facts and alert (US2, US3, FR-020 – FR-029)

- [x] T020 [P] [US2] Failing `CRM/backend/workers/opportunity-stall-worker.test.ts` (shape of `event-reminder-worker.test.ts`):
  presence decided first in job and tick; probe false → no scope entered; probe throwing → treated as yes; a failed pass is
  logged, not rethrown; `ModuleDisabledError` is rethrown; scheduler upserted with id `crm-opportunity-stalls` every 15 min;
  no consumer when `processRunsWorkers` is false or no Redis.
- [x] T021 [P] [US2] [US3] Failing `CRM/backend/services/opportunity-stall-service.test.ts` (unit, fakes for ports):
  recipient order (assignee; else default representative via `resolveDefault(org, null)`; each must be active, hold `crm:read`
  or `*`, reach the organization; else `no_recipient`); digest above 5 claims per recipient, single entries at ≤ 5; a claim
  whose stay ended → `ended`, nothing written; bell off → `not_present`; recipient lookup throwing → claim given back
  (`pending`); a pass stopping early gives back the unreached; `hasStallWork` goes through `anyRowExists` only.
- [x] T022 [P] [US2] Failing `CRM/backend/services/crm-notifier.test.ts` cases: the three new kinds (`stalled`,
  `stalled_unassigned`, `stalled_digest` with and without `unassigned`); the English template filled
  with the params is the stored sentence (the module's existing proof); the digest entry's link and `subjectType`; a quote's
  opportunity links per `opportunityLinkPath`.
- [x] T023 [US2] [US3] Failing `BT/integration/crm/opportunity-stalls.test.ts` § *alerts* (drive `sweep(now)` directly):
  (a) one bell entry for a stay crossing after the threshold was set; a second and third pass write nothing;
  (b) two concurrent `sweep()` calls produce one fact and one entry (unique key + `skip locked`);
  (c) leave and re-enter the status → a new fact and a new entry after the threshold passes again;
  (d) set a 14-day threshold on a status holding 50 opportunities aged 1 year → 50 facts `baseline`/`silent`, zero bell entries,
  and the list shows 50 stalled marks (US3-1);
  (e) a stay that entered 10 days before the change crosses after it → alerted (US3-2);
  (f) lower 30 → 10: stays at 15 days `baseline`, a stay crossing 10 days later alerted (US3-3);
  (g) a crossing found 3 days late → `late`/`silent`; one found 2 hours late → alerted (US3-4);
  (h) seven stays crossing in one pass for one assignee → one digest entry, seven facts `digest` (US3-5);
  (i) unassigned opportunity, organization with an active representative holding `crm:read` → that representative is told,
  with the `stalled_unassigned` text;
  deactivated assignee → same; representative without `crm:read` → `no_recipient` (US2-4);
  (j) moved out between claim and delivery → `ended`, no entry (US2-5);
  (k) facts snapshot threshold, assignee, value, currency, probability; a later threshold or value change leaves them unchanged
  (FR-021, SC-003);
  (l) a quote's opportunity in quote-led mode: entry links to the quote page for a recipient with `rfqs:read`, no link for one
  without (FR-042).
  Done (2026-12-27) except (j) — the stay ending between claim and delivery is held by the unit test only — and (l) — the quote-page link is the existing `opportunityLinkPath`, not re-tested here. (d) uses 3 opportunities, not 50.
- [x] T024 [US2] [US3] Implement `CRM/backend/services/opportunity-stall-service.ts` (detect / claim / deliver / settle,
  `hasStallWork`) per `contracts/stall-detection.md` §2–§4; extend `CRM/backend/services/crm-notifier.ts`.
- [x] T025 [US2] Implement `CRM/backend/workers/opportunity-stall-worker.ts`; wire service, tick and `startOpportunityStalls` in
  `CRM/backend/index.ts` beside the reminders (`:1626-1648`); register the queue's close on `onClose`.
- [x] T026 [US2] `CRM/manifest.ts`: the `admin_notifications` `degrades-without` sentence mentions stalled-opportunity alerts.

### Module activation (FR-060, Constitution XVII)

- [x] T030 [US2] Failing `BT/integration/crm/off-state.test.ts` additions: with CRM off — the status PATCH with a threshold,
  the list with `stalled=true` and the board answer 503 `MODULE_DISABLED`; the job tick records nothing and writes no bell
  entry; the palette action and the `/crm/opportunities/stalled` route are absent from the admin enabled set. Back on — the
  threshold and facts are intact; a crossing that happened while off more than 24 h ago is recorded `late` and not told; one
  within 24 h is told. Covers the deactivated-while-platform-available case.
  Done (2026-12-27): the tick on both axes, the palette set, threshold kept, `late` / told after return. The route probe is the file's existing every-route sweep (the filters add no route).
- [x] T031 [US2] Make T030 pass (expected: nothing to add beyond `ctx.routes` / `ctx.worker` / presence checks; fix what it finds).

### Admin UI (US1, US4, FR-031, FR-034)

- [x] T040 [P] [US1] Failing component tests `CRM/admin/pages/workflow/StatusDialog.test.tsx` (new): threshold and probability
  fields shown only for kind `open`; cleared on kind change; only changed fields sent; the 24-hour hint present and associated
  (`aria-describedby`); `StatusesTable` shows the threshold column.
- [x] T041 [US1] Implement `StatusDialog.tsx`, `StatusesTable.tsx`, `CRM/admin/api.ts` types.
- [x] T042 [P] [US4] Failing tests `CRM/admin/components/StallBadge.test.tsx`, `OverdueBadge.test.tsx`: text present (not
  colour only), accessible name carries the long form, day count = floor of 24-hour periods, `Intl` unit wording in en and pl.
- [x] T043 [US4] Implement both badges; place them in `OpportunitiesList.tsx`, `BoardCardFields.tsx`/`OpportunityBoard.tsx`,
  `opportunity-detail/OpportunityTitle.tsx`; add the two filter toggles (URL-carried, saved-view-carried) and the column
  header count.
- [x] T044 [US4] Failing `CRM/admin/index.test.ts` cases: route `/crm/opportunities/stalled` (`crm:read`) renders the list with
  the stalled filter fixed; then implement it (`CRM/admin/index.ts`, `OpportunitiesPage.tsx`).
- [x] T045 [US4] Palette: failing run of `pnpm --filter backend exec vitest run test/unit/_i18n/registered-bundles-shape.test.ts`
  and `pnpm --filter admin exec vitest run test/unit/palette-coverage.test.ts` with the route added and no action; then add
  `open-stalled-opportunities` to `CRM/manifest.ts` (`contracts/admin-ui.md` §4), the `Hourglass` icon to
  `KnownIconNameSchema` + `admin/src/lib/admin-actions/icon-map.ts` if absent, and the bundle keys; run
  `pnpm --filter backend run check:action-route-permissions`.
- [x] T046 [US1] [US2] [US4] i18n: every PR-1 key of `contracts/admin-ui.md` §5 in `CRMP/i18n/en.json` and `pl.json`.

### Documentation

- [x] T050 [P] *Stalled opportunities* section in `CRMP/docs/crm.md` (EN) and
  `docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/crm.md` (PL): definition, what a day is, thresholds, who is
  told and when not (baseline, late, digest, no recipient, bell off), marks, filters, the palette entry, quote-led behaviour.
  `pnpm --filter backend run check:module-docs`.

### Performance

- [x] T051 `BT/perf/crm/stall-detection.bench.ts`: 50 000 open opportunities across three thresholded statuses, 10 history rows
  each; the detect statement and the summary-mark statement for a 50-row page; record the timings in the PR (SC-004).
  Measured 2026-12-27 locally (Postgres 16 in Docker, tmpfs): detect over 50 000 open opportunities, 500 000 history rows, 35 803 facts recorded — p95 1 816 ms (10 runs, 1 600–1 816 ms); marks of a 50-row page p95 2.9 ms; `GET /opportunities?stalled=true&limit=50` p95 300 ms.

### Verification (PR 1)

- [x] T059 `pnpm run build:packages`; `composer:generate` and `manifests:generate` clean (no diff);
  `pnpm install --lockfile-only` clean; `pnpm -r run typecheck`; `pnpm -r run lint`; `pnpm run check:naming && pnpm run
  check:language`; `pnpm --filter backend run test:unit:fast`; targeted contract and integration files of this PR against
  `pnpm run dev:infra:test` (D-198: they do not run on the PR); `pnpm --filter '!backend' run test` (the crm package and
  contracts); `pnpm --filter backend run check:release-intent -- --since origin/master`; the read-size band per
  `specs/conventions/check-estate.md` (re-record only what the band refuses). Designer review of the four PR-1 screens.

### Review findings (PR 1, 2026-12-28)

- [x] T060 The `stalled` / `overdue` conditions are tied to the outer row: `stalledOpportunitySql(o, …)` /
  `overdueOpportunitySql(o, …)` (an `exists` correlated with `o`) for the list's and the board's filters, and
  `stalledOpportunityJoinSql(o, …)` (a `left join lateral`) for the board's per-column count, which under the `stalled`
  filter is the column's count (or zero) without evaluating the definition twice. The uncorrelated `id in (select … from
  crm_opportunities …)` sets are gone. The current stay is read from a covering index,
  `crm_opportunity_status_history_current_stay_index`, added to this feature's migration. Failing first:
  `opportunity-stall.test.ts`, `opportunity-stall-marks.test.ts`, `migration.test.ts`.
- [x] T061 T051's benchmark extended: the list (`limit=50`) and the board, unfiltered and `stalled=true`, read by an
  administrator who reaches every organization and by a representative confined to one of ten; the tables are vacuumed
  after seeding, as autovacuum keeps them. Measured 2026-12-28 locally (Postgres 16 alpine in Docker, tmpfs, 50 000
  opportunities, 20 runs each), JIT off — p50 before → after: list stalled (one organization) 300 → 60 ms, board (one
  organization) 283 → 123 ms, board stalled (one organization) 1 310 → 154 ms, board stalled (every organization)
  1 331 → 537 ms; the rest unchanged within noise. With the server's default JIT on, a correlated condition over
  50 000 rows is priced around `jit_above_cost`, and a run either plans without compiling (list stalled, one
  organization, 78 ms) or compiles first (340 ms, against 280 ms before).
- [x] T062 The summary entry links to `/crm/opportunities/stalled` in both modes (FR-026 amended); in quote-led mode
  that address opens the Quotes board with *Stalled only* on. `crm-notifier.test.ts`, `opportunity-stalls.test.ts`.
- [x] T063 An alert still pending more than 24 hours after its crossing is settled `late` (silent) by the claim step
  (`lapseOverdue`), so nothing that old is sent and no later pass finds it (FR-024 amended, `contracts/stall-detection.md`
  §2). Failing first: `opportunity-stalls.test.ts`.
- [x] T064 `contracts/stall-detection.md` §4: the entry's `status` is the status's name in the sentence and in the
  params. The module documentation (EN, PL) names all six quote end states of the quote-led exclusion.

---

## PR 2 — Analytics (#382)

### Setup

- [x] T100 Changesets: contracts (minor — `thresholdDays`/`overThresholdCount`, the three figure schemas) and the `crm`
  package (minor). `.changeset/224-crm-stall-analytics-contracts.md`, `.changeset/224-crm-stall-analytics.md` (no test: a
  changeset has none; `check:release-intent` is its instrument).

### Contracts

- [x] T101 [P] [US5] Failing `CON/crm.test.ts` cases for `contracts/admin-api.md` §4: time-in-status rows with and without the
  two fields; `stalled-now`, `stall-trend`, `stall-outcomes` envelopes; `groupBy` enum; `weighted` nullable; `bucket` enum.
  Seen red (6 failing), then green.
- [x] T102 [US5] Implement in `CON/crm.ts`. `pnpm run build:packages`. Met with one field beyond `contracts/admin-api.md`
  §4: each per-currency value carries `unweightedCount`, how many of its opportunities have no win probability — FR-054's
  "says how many have none" has nothing to say it with otherwise.

### Time in status — extend, do not duplicate (FR-053)

- [x] T103 [P] [US5] Failing cases in `BT/integration/crm/analytics.test.ts`: each row carries the status's current
  `thresholdDays`; `overThresholdCount` counts the range's stays longer than threshold × 24 h (ended and still running); `null`
  for a status without threshold; changing the threshold changes `overThresholdCount` (it is "against today's threshold")
  and leaves `sampleCount`/`averageSeconds` unchanged. Seen red, then green.
- [x] T104 [US5] Implement in `AnalyticsService.timeInStatus` using `exceedsThresholdSql` (the sweep of T006 stays green).

### The three figures (FR-050 – FR-057)

- [x] T105 [P] [US5] Failing `BT/integration/crm/stall-analytics.test.ts`:
  *stalled now* — per status / assignee (incl. unassigned row) / source / organization; overdue counted for statuses without a
  threshold; `both`; PLN and EUR never summed; weighted only over statuses with a probability, `null` when none; agrees with the
  list's `stalled=true` count (SC-002);
  *stall trend* — day buckets for a 31-day range and month buckets for a 6-month range, in the reporting time zone (a fact at
  23:30 UTC lands on the next day in `Europe/Warsaw`); crossed vs silent split; snapshotted values; `firstRecordedAt`; changing a
  threshold after the facts changes nothing (SC-003);
  *stall outcomes* — first fact per opportunity in the range; won / lost / closed / moved on / still stalled; value at stall;
  assignee breakdown by the snapshot; organization by the current organization after a merge;
  *visibility* — a confined administrator and a sales representative (#305 reach) get figures over their organizations only;
  a reader reaching none gets empty figures with no statement run.
  Seen red, then green (16 cases). Met differently in two places: *a reader reaching none … with no statement run*, and the
  organization breakdown's 50-row cut with `truncated`, are held by the unit test
  `CRMP/src/backend/services/analytics-service.stall.test.ts` (tenancy mocked; seen red, then green) — every seeded
  organization is governed by a representative, so no integration fixture yields an empty reach, and 51 organizations
  would only test a `slice`. The trend answers only the periods that hold a stall; the card fills the chart's axis.
- [x] T106 [P] [US5] Failing `BT/contract/crm/analytics.contract.test.ts` cases: the three routes' shapes, 422 on an inverted
  range, 403 without `crm:analytics`, `timeZone` in every answer. Seen red, then green.
- [x] T107 [US5] Implement `AnalyticsService.stalledNow`, `.stallTrend`, `.stallOutcomes` (one grouped statement each,
  `contracts/admin-api.md` §4.5) and the three routes in `CRM/backend/routes/routes.analytics.ts`; inject
  `organizationDetailsPort` and the stall fragments at the composition root. The stall moment (`now`, `today`, the
  quote-led flag) comes from `OpportunityStallMarks.moment()`, so the definition stays the one of
  `domain/opportunity-stall.ts`.
- [x] T108 [US5] Failing `BT/integration/crm/off-state.test.ts` additions: the three routes 503 while CRM is off; then confirm.
  Seen red on the three new routes, then green.

### Admin UI

- [x] T110 [P] [US5] Failing component tests for `StalledNowCard`, `StallTrendCard`, `StallOutcomesCard` and the extended
  `TimeInStatusCard`: chart wrapper `aria-hidden`, a table with the same numbers, per-currency lines, weighted shown only when
  non-null, group-by select, loading/empty/failed states, the "Recorded from" and 24-hour sentences.
  `admin/test/modules/crm/stall-analytics.test.tsx`, seen red (15 failing), then green.
- [x] T111 [US5] Implement the cards (`CRM/admin/pages/analytics/`), `analytics-api.ts`, the section in `AnalyticsPage.tsx`, the
  threshold `markLine` and two columns on `TimeInStatusCard`. The `markLine` draws one dashed line per distinct threshold,
  named by the statuses that carry it.
- [x] T112 [US5] Palette keywords on `open-crm-analytics` (manifest English; `actions.openCrmAnalytics.keywords` in both bundles);
  `registered-bundles-shape.test.ts` green. Held by a case in `CRMP/src/admin/index.test.ts`, seen red, then green.
  `registered-bundles-shape.test.ts` went red on *stuck*, an English word no `en.json` uses: added to its allowlist.
- [x] T113 [US5] i18n: every PR-2 key of `contracts/admin-ui.md` §5, en + pl. The two *Time in status* columns and its note
  sit in that card's existing namespace (`analytics.status.col.threshold`, `analytics.status.col.overThreshold`,
  `analytics.status.thresholdNote`); §5 now names them so. `workflow.field.winProbabilityHint` says again that the probability weights the
  stall analytics values. No separate red run: the bundle shape is held by `CRMP/src/admin/index.test.ts` (whose key-family
  case was extended for `analytics.stall.groupBy.*` and `analytics.stall.outcome.*`) and by T110's tests.

### Documentation

- [x] T120 [P] *Stall analytics* section in `CRMP/docs/crm.md` and the Polish page: each figure, what it selects, weighted value,
  breakdowns, visibility, and **what history before the upgrade cannot show** (R-15). A `### Stall analytics
  {#stall-analytics}` subsection of *Analytics*; the *Setting a threshold* sentence says again what the probability weights.
  No test: `check:docs-translations` and `check:module-docs` are its instruments.

### Verification (PR 2)

- [x] T139 As T059, for PR 2's files; designer review of the analytics section. Verification done 2026-12-28. Designer
  review done 2026-12-28 and applied, each finding failing first in `admin/test/modules/crm/stall-analytics.test.tsx`
  (14 red) and, for the kit, `admin/test/kit/kit-analytics.test.tsx` (4 red): the three figures full width with a
  keyboard-scrollable, named table; the no-threshold empty state of the stalled list (with its *Set alert thresholds*
  link for `crm:configure`) on *Stalled now*, and its link on the *nothing recorded yet* state of the other two; the
  kit's `FigureCard` gains `emptyAction` and `headingLevel`, and `ChartColors` gains `surface`, `success`, `danger`,
  `warn`, `info` (additive); outcome colours from those tokens, segment borders, patterns on *lost* and *still
  stalled*, and the second series of a figure as a patterned tint; the days before the first recorded stall shaded
  *Not recorded*; *Stalled now* asked whatever the range fields hold; level-3 headings; row and column headers, totals
  in a footer, an off-screen caption; the *Group by* label naming its figure; the probability note's link; the
  shortened and re-worded texts; counts in the reader's language; short axis dates; threshold labels inside the
  chart's top end. US5 scenario 4 amended in `spec.md` (spec ruling).

### Review findings (PR 2, 2026-12-28)

- [x] T140 `firstRecordedAt` is held to the reader's scope by a fact in B older than anything in A (F9): the representative
  confined to A gets A's earliest, the platform administrator and the one confined to B get F9's. Seen failing with the
  scope removed from `first_fact`, then restored. `BT/integration/crm/stall-analytics.test.ts`.
- [x] T141 T105's *confined administrator*: an administrator confined to B gets figures over B only. The platform confines
  an administrator only through the sales-representative role (`organizations`' `adminTenantScopePort`; any other role
  reaches every Organization), so the case is that role's second reader, not another kind of administrator.
- [x] T142 `first_fact` reads the earliest fact in reach with `order by f."recorded_at" limit 1` on
  `crm_opportunity_stalls_recorded_at_index` (PR 1's migration), instead of `min()` over every fact.
- [x] T143 FR-054: a currency line with nothing weighted says how many have no probability when another currency of the
  same cell is weighted. Seen failing first in `admin/test/modules/crm/stall-analytics.test.tsx`.
- [x] T144 `analytics.status.col.overThreshold` (pl) reads *Powyżej dzisiejszego progu*; the admin-kit changeset says the
  five new `ChartColors` fields are required of code that builds the object itself.
---

## Traceability

| FR | Tests |
| --- | --- |
| FR-001 – FR-004 | T006, T008, T014, T105 (agreement) |
| FR-005 | T004 |
| FR-010 – FR-013 | T002, T004, T010, T011, T013 |
| FR-020 – FR-028 | T020 – T023 |
| FR-030 – FR-033 | T014, T015, T042, T044 |
| FR-034 | T045 |
| FR-040 – FR-043 | T008, T023 (l) |
| FR-050 – FR-057 | T103, T105, T106, T110 |
| FR-060 | T030, T108 |
| FR-061 | T011, T106 |
| FR-062 | T045, T046, T050, T112, T113, T120 |
