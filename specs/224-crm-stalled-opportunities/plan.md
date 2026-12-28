# Implementation Plan: Stalled opportunities — per-status idle threshold, alerts and stall analytics

**Branch**: `feat/crm-stalled-opportunities` (design); implementation branches per PR below | **Date**: 2026-12-27 |
**Spec**: `specs/224-crm-stalled-opportunities/spec.md` | **Issues**: #381, #382

## Summary

Add an optional idle threshold (days, 24-hour periods) to open CRM statuses. One module-internal definition
(`CRM/backend/domain/opportunity-stall.ts`) decides whether an opportunity is *stalled* (open, current stay longer than
its status's threshold) and, separately, *overdue* (expected close date before today in the reporting time zone). A
repeatable BullMQ job records one **stall fact** per stay — unique on the history row that began the stay — and tells
the assignee (or the organization's default representative) through the bell, once, with three guards against floods:
baseline (crossed before the threshold took its value), late (found over 24 h after crossing) and digest (more than five
for one person in one pass). List, board and the opportunity screen show the marks and filter on them. PR 2 extends
*Time in status* and adds three analytics figures (stalled now, stalls over time, after stalling) with breakdowns by
representative, status, source and organization; money per currency, full and weighted.

`CRM/` = `packages/modules/crm/src/`.

## Technical Context

**Language/Version**: TypeScript 5.x strict, Node ≥ 22.22.2
**Primary Dependencies**: existing only — Fastify, MikroORM, Zod, BullMQ, ioredis, React 19, admin kit (`EChart`)
**Storage**: PostgreSQL — three columns on `crm_opportunity_statuses`, one new table
`crm_opportunity_stalls`, a history backfill; one migration (`data-model.md`)
**Testing**: Vitest — co-located module unit tests, `backend/test/contract/crm/`, `backend/test/integration/crm/`,
`backend/test/perf/`; admin component tests beside the components
**Target Platform**: backend API + worker processes; admin SPA
**Project Type**: monorepo module extension (`crm` only)
**Performance Goals**: detection statement < 2 s over 50 000 open opportunities in thresholded statuses (SC-004); summary
marks add one statement per list page
**Constraints**: no currency addition; tenant predicate in every aggregate; at-most-once bell delivery; module off = absent
**Scale/Scope**: one module, ~6 new backend files, ~6 new admin components, 4 new endpoints (PR 2), 1 migration

## Constitution Check

*Gate before research and after design. Verdict at the end.*

| Principle | How the design meets it |
| --- | --- |
| **I. Modular (NN)** | Everything in `crm`. Cross-module reads through ports the module already resolves (`adminUserReadPort`, `permissionService`, `adminTenantScopePort`, `organizationSalesRepScopePort`, `organizationDetailsPort`, `adminNotificationRecordPort`, `reportingTimeZonePort`). No other module's table touched; no new manifest edge. The quote-led exclusion reads CRM's own `crm_quote_trigger_outcomes`, not `quote_requests`. |
| **II. API-first** | Every shape added to `packages/contracts/src/crm.ts` first, additively (`contracts/admin-api.md`); contract tests per route. |
| **III. TDD (NN)** | `tasks.md` orders a failing test before every implementation task; every FR traces to a test (`tasks.md` *Traceability*). |
| **IV. YAGNI / deps** | No new dependency. No e-mail (OQ-6), no domain event (R-12), no setting for tunables (R-7), no materialised flag (R-4). |
| **V. TypeScript** | Yes. |
| **VI. Naming (NN)** | Table `crm_opportunity_stalls`, columns snake_case, entity `CrmOpportunityStall`, migration tail `…CrmOpportunityStalls`, Command actions `crm.status.set_stall_threshold`, `crm.opportunity_stall.{detect,claim,record}`, queue `crm-opportunity-stalls`. `check:naming` in each verification task. |
| **VII. SEO/perf** | No storefront change. Perf case added (SC-004). |
| **VIII. English (NN)** | Artefacts, code, comments English; Polish only in `pl.json` and the Polish docs page. |
| **IX. UI reuse** | Admin kit `Badge`, toggles, `FigureCard`, `<EChart>`, `Table`; patterns of the existing analytics cards. Two small badge components are the only new UI. |
| **X. Queue consumers** | The reminder's Job Scheduler pattern exactly: data-less tick, table is the schedule, `skip locked` claims, probe before scope, `ctx.worker`. |
| **XI. Tenancy (NN)** | Facts `@TransitivelyScoped('CrmOpportunity', 'opportunityId')`; every aggregate joins `crm_opportunities o` and applies `analyticsScopePredicate`; list/board filters and the board's stalled count are `exists` conditions correlated with the row of the scoped read, so their cost follows the reader's reach; the job runs in a named system scope behind a one-bit probe; recipients must reach the organization. No no-organization path. |
| **XII. Channel scoping (NN)** | Not channel-scoped content; `sales_channel_id` remains a filter only, as today. |
| **XIII. Command Bus (NN)** | Threshold/probability writes are status Commands with before/after state. Job writes are Commands with `skipAudit` (bookkeeping), the `crm.event_reminder.*` precedent. |
| **XIV. Extensibility** | Not a "add a field" requirement for operators; a workflow attribute with constraints. |
| **XV. Overlay** | Core feature; nothing deployment-specific. |
| **XVI. Palette** | New action `open-stalled-opportunities` for the new static route; analytics action keywords. |
| **XVII. Toggleable (NN)** | Routes via `ctx.routes`, worker via `ctx.worker` + presence checks in job and tick, admin surfaces from the enabled set; off-state test extended; off keeps facts and thresholds; `late` rule on return. |

**Verdict: PASS**. OQ-1 … OQ-12 were ruled on 2026-12-27 (`spec.md` § *Clarifications*). No Complexity Tracking entry is
needed.

## Project Structure

### Documentation (this feature)

```text
specs/224-crm-stalled-opportunities/
├── spec.md
├── plan.md
├── research.md            # decisions R-1 … R-17, open questions OQ-1 … OQ-12, risks
├── data-model.md
├── contracts/
│   ├── admin-api.md       # routes and schemas
│   ├── stall-detection.md # the definition, the job, recipients, bell entries
│   └── admin-ui.md        # screens, palette, i18n, docs
└── tasks.md
```

### Source code touched

```text
packages/contracts/src/crm.ts                                   # PR 1 + PR 2 schemas
packages/modules/crm/
├── src/manifest.ts                                             # palette action, error token, degrades-without text, keywords
├── src/migrations/<stamp>_crm_opportunity_stalls.ts            # PR 1 (scaffolded)
├── src/backend/
│   ├── domain/opportunity-stall.ts (+ .test.ts)                # THE definition
│   ├── entities/crm-opportunity-stall.entity.ts                # new
│   ├── entities/crm-opportunity-status.entity.ts               # columns
│   ├── domain/opportunity-status-graph.ts                      # status def carries threshold/probability
│   ├── services/workflow-read-service.ts, workflow-config-service.ts
│   ├── services/opportunity-stall-service.ts (+ .test.ts)      # detect / claim / deliver / settle, marks, filters
│   ├── services/crm-notifier.ts                                # two kinds, digest branch
│   ├── services/opportunity-service.ts, board-service.ts       # marks, filters, stalledCount
│   ├── services/analytics-service.ts                           # PR 2: timeInStatus extension, three figures
│   ├── routes/routes.analytics.ts                              # PR 2: three routes
│   ├── workers/opportunity-stall-worker.ts (+ .test.ts)        # the clock
│   └── index.ts                                                # wiring
├── src/admin/
│   ├── components/StallBadge.tsx, OverdueBadge.tsx
│   ├── pages/workflow/StatusDialog.tsx, StatusesTable.tsx
│   ├── pages/OpportunitiesList.tsx, OpportunitiesPage.tsx, components/OpportunityBoard.tsx, BoardCardFields.tsx
│   ├── pages/opportunity-detail/OpportunityTitle.tsx
│   ├── index.ts                                                # route /crm/opportunities/stalled
│   ├── analytics-api.ts, pages/AnalyticsPage.tsx               # PR 2
│   └── pages/analytics/{StalledNowCard,StallTrendCard,StallOutcomesCard}.tsx, TimeInStatusCard.tsx  # PR 2
├── i18n/en.json, i18n/pl.json
└── docs/crm.md
docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/crm.md
backend/test/contract/crm/{workflow,opportunities,board,analytics}.contract.test.ts
backend/test/integration/crm/{opportunity-stalls,stall-analytics,off-state,migration}.test.ts
backend/test/perf/crm/stall-detection.bench.ts
.changeset/224-crm-stalled-*.md
generated: backend/src/db/migrations-registry.generated.ts and whatever composer:generate / manifests:generate rewrite
```

**Structure decision**: extend `crm`; no new module. Stalling is a property of CRM's own workflow and history; a separate
module would need CRM's history, statuses and notifier through ports and could not be detached meaningfully from CRM.

## Pull-request slicing

| PR | Content | Depends on | Ships to users |
| --- | --- | --- | --- |
| **PR 1** — thresholds, facts, job, alert, marks | contracts §1–§3; migration; entity; the definition; workflow Commands; job + worker; notifier; list/board/detail marks and filters; `/crm/opportunities/stalled` + palette; i18n; docs (EN+PL); off-state; perf case (SC-004) | — (OQ-1 ruled) | operators set thresholds; reps get bell entries; marks and filters |
| **PR 2** — analytics (#382) | contracts §4; `timeInStatus` extension; three figures + routes; four cards; keywords; i18n; docs (EN+PL) | PR 1 merged (needs facts) | the stall section of `/crm/analytics` |

Each PR carries its changesets (`@endora-commerce/contracts`: minor; the `crm` module package: minor —
`specs/conventions/release-intent.md`), regenerated artefacts, and a verification task.

## Wiring notes (for the implementer)

- `OpportunityStallService` is registered in the CRM cradle beside `crmEventReminderService`
  (`CRM/backend/index.ts:1573-1604`); the worker is started in the same `ctx.routes` block as the reminders and the
  quote-led sweep (`CRM/backend/index.ts:1626-1648`).
- `OpportunityService` and `BoardService` gain a `reportingTimeZone` dependency (for overdue) — reuse the one built at
  `CRM/backend/index.ts:1361-1364` rather than a second `reportingTimeZoneOf`.
- `AnalyticsService` gains `organizations: OrganizationDetailsPort` (names for the organization breakdown) and
  `stall: OpportunityStallSql` (the fragments), injected at the composition root.
- `CrmNotifier` gets the digest branch; the notifier's `subjectType` for a digest is `crm_opportunity_stall`.
- `opportunity-stall.test.ts` adds the "no other file restates the rule" sweep in the shape of `effective-value.test.ts`.

## Risks

See `research.md` § *Risks*. The two that change the plan: **OQ-1** (migration shape) and **D-198** (integration and
contract tests do not run on the PR; each verification task runs them locally against `pnpm run dev:infra:test`).

## Complexity Tracking

None. No new runtime dependency, no new module, no new permission code.

## Handoff to `endora-commerce-dev`

1. OQ-1 … OQ-13 are ruled (`spec.md` § *Clarifications*); build to the rulings.
2. Work from `tasks.md`, PR 1 first, test-first, in a worktree off `origin/master` (`scripts/setup-worktree.sh`).
3. The definition file is the heart: write `opportunity-stall.test.ts` (pure boundaries, origin table, the sweep) before
   anything consumes it, and make every consumer compose it.
4. Copy the reminder's job shape, not its code: `event-reminder-worker.ts` / `event-reminder-service.ts` are the
   reference for presence, probe, claim, settle and give-back.
5. Regenerate (`composer:generate`, `manifests:generate`, `pnpm install --lockfile-only`), run `check:naming`,
   `check:language`, the palette/bundle tests, typecheck, lint, the targeted unit, contract and integration tests, and
   `pnpm --filter '!backend' run test` for the module package before each PR.
