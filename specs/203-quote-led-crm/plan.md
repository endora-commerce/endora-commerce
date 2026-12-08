# Implementation Plan: Quote-led CRM — one opportunity per quote

**Branch**: `feat/203-quote-led-crm` | **Date**: 2026-12-08 | **Spec**: [spec.md](./spec.md)

**Input**: `specs/203-quote-led-crm/spec.md`, clarify exhausted (rounds 1–3, owner answers
2026-12-08). Four decisions were left to the plan; they are research R-03, R-05, R-07 and R-12.

**Measured against**: `origin/master` `6b6ca49826` (the spec's base), branch tip `b64487ad5d`.
Drift is re-run in T001 (research R-16).

## Summary

One new CRM setting, `crm.quote_led_mode` (boolean, platform-wide, off). While it is on:

- **Pairing.** CRM keeps one row per quote created in the mode, `crm_quote_opportunities`
  (quote id unique, opportunity id unique, state, attempts, last error). It is the marker of a
  *quote's opportunity* (FR-048), the retry queue for a failed create (FR-014), the "first
  response already fired" memory (Q9) and the answer the projects module asks (FR-032a).
- **Creation** stays the existing subscriber pair (`rfq.created.v1`, `rfq.created_by_admin.v1`)
  and `OpportunityService.createForDocument`, extended with the quote's contact, payer, channel,
  owner and project (FR-015, FR-017). A failure is recorded on the pairing row and retried by a
  BullMQ job scheduler with backoff (R-03).
- **Follow the quote.** A reconcile-from-the-quote-record step (owner, contact, buyer, payer,
  title untouched) runs at once on new in-process quote events `rfq.parties_changed.v1` and
  `rfq.assigned.v1` (amended FR-003, analyze A-1), on every other quote event of a paired quote,
  and on a 60 s sweep that is the safety net; project links follow
  `projects.record.linked/unlinked.v1` (R-07, R-08). *Submit again* is a creation path through
  `rfq.resubmitted.v1`.
- **Triggers.** A trigger mapping (`crm_quote_trigger_mappings`, built like the order-status
  mapping) moves the opportunity with a new cause `quote_trigger`. The seven built-in triggers
  are derived from quote events plus the quote record (R-06); another module adds one through a
  registry and fires it through `OpportunityCommandPort.applyQuoteTrigger` (FR-047).
- **Refusals.** One CRM error code, `CRM_QUOTE_LED_MANAGED`, with a token per refused act, raised
  in the service/Command layer so the routes and `OpportunityCommandPort` share it (R-10).
- **One screen.** CRM contributes five record tabs to `quote_request.detail.tabs`, and forwards
  every contribution of `opportunity.detail.tabs` to the quote page. The admin kit gains two
  additive capabilities for that, and every gated surface (nav, palette, zones) gains a
  `whenSetting` condition so the list, *New opportunity* and the *Quotes board* entry follow the
  mode (R-11).

Unconditional (Scope 6–10): `rfq.shared.v1` and the three signal events above from their
Commands; a fourth stage kind `closed`
published through a new `@extensible` type and `.v2` successors of two webhook events, the v1
events keeping their vocabulary (R-01); `crm_opportunities.payer_organization_id`.

## Technical Context

**Language/Version**: TypeScript 5.x strict, Node ≥ 22.22.2.

**Primary Dependencies**: existing only (Fastify, MikroORM, Zod, BullMQ, the Command Bus, React 19
with `@endora-commerce/admin-kit`). **No new dependency.**

**Storage**: PostgreSQL. Two CRM migrations (data-model.md §4: the change, then a non-transactional validate): 1 column on `crm_opportunities`,
3 widened check constraints, 2 new columns on `crm_opportunity_status_history`, 4 new tables
(`crm_quote_opportunities`, `crm_quote_trigger_mappings`, `crm_quote_trigger_outcomes`,
`crm_seed_marks`). No migration in another module.

**Testing**: co-located vitest in `packages/modules/{crm,quote_requests,projects}/src/**`,
`packages/admin-kit/src/**`, `packages/admin-shell/src/**`, `packages/contracts/src/**`; backend
contract and integration under `backend/test/{contract,integration}/crm/` and
`backend/test/integration/quote_requests/`; admin component tests beside the components.

**Target Platform**: backend API, Admin SPA. No storefront change (FR-021 is proven by tests).

**Project Type**: modular monorepo. Owning module: `crm`. Touched through published surfaces:
`quote_requests` (event, record fields), `projects` (one read-port method, one filter),
`settings` (one manifest flag, one effective-state payload field), `admin-kit`, `admin-shell`,
`contracts`.

**Performance Goals**: a trigger moves its opportunity in the event's own dispatch (SC-004: same
minute); a failed create is retried within 30 s; the reconcile sweep reads at most 200 pairs per
tick in one `findByIds`.

**Constraints**: the CRM never blocks a quote (FR-014): every CRM step runs after the quote's
commit, off its transaction. Off is today (FR-003): every additive response field is omitted when
empty, every new route answers only in the mode, and the v1 events keep their vocabulary.

**Scale/Scope**: ~45 backend files, ~25 admin files, 6 contracts files, 1 migration, 1 worker.

## Constitution Check

*Gate before Phase 0 and re-checked after design: both pass.*

| Principle | Verdict | How |
|---|---|---|
| I Modular (NN) | Pass | State and rules in `crm`. `quote_requests` gets an event and record fields it owns; `projects` filters its own list from a CRM read-port field; CRM reads `projects` through ports on `degrades-without` edges. No cross-module import, no foreign table read (R-08, R-12). |
| II API-first | Pass | Zod first: [contracts/events-and-ports.md](contracts/events-and-ports.md), [contracts/admin-api.md](contracts/admin-api.md), [contracts/admin-surfaces.md](contracts/admin-surfaces.md). Every published change is additive; the kind widening goes through new names (R-01). |
| III TDD (NN) | Pass | Every task lists failing tests first; every FR maps to a Verification line (tasks.md, *FR → test*). |
| IV YAGNI | Pass | No dependency. One setting. The kit additions are the smallest that FR-020, FR-024, FR-030 and FR-032 can be built on (R-11). |
| V / VI / VIII | Pass | TypeScript; names `quote_led`, `quote_trigger`, `payer`; English artefacts. |
| VII SEO | Pass | No storefront change. |
| IX UI reuse | Pass | `RecordTabs`, the existing tab components, `OrderStatusMappings` as the pattern for the trigger mapping, admin-kit primitives only. |
| X Queues | Pass | Retry and reconcile run in one BullMQ job scheduler, the `event-reminder-worker` pattern (R-03). |
| XI Tenancy (NN) | Pass | `crm_quote_opportunities` is `@OrgScoped` on the quote's buyer and declared in `merge.participates`; the payer column is declared too. The quote page's CRM reads reuse the opportunity routes, whose Organization is the quote's (R-09). No no-organization path. |
| XII Channel scoping (NN) | Pass | The opportunity inherits the quote's stored channel; nothing reads a request channel. |
| XIII Command Bus (NN) | Pass | Pairing, follow, trigger moves, mapping writes and seeding are Commands (data-model.md §5). |
| XIV Custom fields | Pass, justified | The payer is read by rules and shown beside Organization and contact (FR-016), as 199's payer is. |
| XV Untouched core | Pass | Generic core feature; a deployment adds triggers through the registry (FR-047). |
| XVI Palette | Pass | *Quotes board* gets a palette action in the mode; *Opportunities* and *New opportunity* leave it (FR-032). |
| XVII Toggleable (NN) | Pass | Every subscriber, route and worker is CRM's gated one; mode off is a separate, tested axis (FR-003, FR-004). `projects` and `quote_requests` absent are handled. |

**Gate: PASS.**

## Project Structure

### Documentation (this feature)

```text
specs/203-quote-led-crm/
├── spec.md
├── plan.md                       # this file
├── research.md                   # R-01 … R-16
├── data-model.md                 # tables, columns, constraints, Commands, migration
├── contracts/
│   ├── events-and-ports.md       # rfq.shared.v1, record fields, stage kind, cause, v2 events, ports, registry
│   ├── admin-api.md              # routes, refusals, error codes, setting, trigger mapping, seeding
│   └── admin-surfaces.md         # kit: whenSetting, available, forward; CRM contributions; nav/palette
├── checklists/
└── tasks.md
```

### Source Code (repository root)

```text
packages/contracts/src/
├── crm.ts                    # stage kind, cause, v2 events, triggers, record fields, port method, codes
├── quote-requests.ts         # rfq.shared.v1 schema + const, QuoteRequestRecord.sharedAt/.canceledBy
├── projects.ts               # ProjectReadPort.findLinkByRecord
├── settings.ts               # SettingManifestEntry.surfaceFlag, effective-state surfaceFlags
├── admin-contributions.ts    # whenSetting on nav/zones, record-tab available + forward
├── admin-actions.ts          # whenSetting on palette actions
└── errors.ts                 # CRM_QUOTE_LED_MANAGED, CRM_QUOTE_LED_OFF, CRM_STATUS_IN_TRIGGER_MAPPING

packages/modules/crm/
├── src/manifest.ts           # setting, error codes, edges, palette, merge participation
├── src/migrations/<stamp>_crm_quote_led_mode.ts, <stamp>_crm_quote_led_mode_validate.ts
├── src/backend/entities/{crm-quote-opportunity,crm-quote-trigger-mapping,
│                         crm-quote-trigger-outcome,crm-seed-mark}.entity.ts      # new
├── src/backend/entities/{crm-opportunity,crm-opportunity-status,crm-opportunity-status-history}.entity.ts
├── src/backend/domain/{quote-led-mode,quote-triggers,quote-led-seed}.ts           # new, pure
├── src/backend/services/{quote-led-pairing-service,quote-led-reconcile-service,
│                         quote-trigger-service,quote-trigger-registry,quote-led-seed-service}.ts  # new
├── src/backend/services/{opportunity-auto-create-service,opportunity-service,opportunity-link-service,
│                         opportunity-assignment-service,opportunity-transition-service,
│                         opportunity-origin-link-service,opportunity-read-port,opportunity-command-port,
│                         workflow-config-service,analytics-service,board-service,crm-notifier,
│                         reference-service,admin-search-provider}.ts
├── src/backend/events/opportunity-status-events.ts
├── src/backend/workers/quote-led-sweep-worker.ts                                   # new
├── src/backend/routes/{routes.quote-led.ts (new),routes.workflow.ts,routes.documents.ts}
├── src/backend/merge/organization-merge-participant.ts
├── src/backend/index.ts      # subscribers, registry, worker, settings notice + subscriber
├── src/admin/index.ts        # nav/palette whenSetting, quote tabs, forward, workflow section
├── src/admin/zones/{QuoteRequestOpportunity,QuoteRequestCrmTab,quote-pairing}.tsx|ts
├── src/admin/pages/workflow/{QuoteTriggerMappings,StatusDialog}.tsx, pages/OpportunityDetail.tsx,
│   components/{OpportunityBoard,LinkedOpportunityPanel,StageBar}.tsx, zones/{OrderOpportunity,OrganizationOpportunities}.tsx
├── i18n/{en,pl}.json
└── docs/crm.md (+ pl)

packages/modules/quote_requests/src/backend/{commands/{share-command,party-commands,quote-request-admin-commands,
                                            quote-request-buyer-commands}.ts,services/quote-request-read-port.ts}
packages/modules/projects/src/backend/{services/link-service.ts,services/linked-records.ts,…read-port}
packages/modules/settings/src/backend/…        # surfaceFlags in the effective-state payload (R-11)
packages/platform/src/…                        # only if the effective-state payload is served there (T052 locates it)
packages/admin-kit/src/{lib/surface-visibility.ts,zones/use-record-tab-zone.tsx,contributions/zone-component.ts,lib/module-presence/*}
packages/admin-shell/src/components/AppShell.tsx
docs/docs/upgrading-an-instance/<next>.md (+ pl), specs/143-crm-sales-opportunities/spec.md (dated lines, at acceptance)
specs/197-universal-record-tabs/contracts/record-tab-hosts.md (dated amendment RT16, RT17)
```

## Delivery order and streams

1. **Phase 1–2** (stream A): gates, then contracts — every other phase waits on Phase 2.
2. **Stream A** backend (Phases 3–8), then **checkpoint A** (T051).
3. **Stream B** platform/kit surfaces (Phase 9) starts when Phase 2 is committed and runs beside
   stream A. Its files are disjoint from A's (tasks.md, *Streams and file ownership*).
4. **Stream C** CRM admin UI (Phases 10–11) starts when checkpoint A and Phase 9 are both done.
5. **Checkpoint B** after Phase 11, then Phase 12 (off-state proof, privacy, docs, release intent).

## Test strategy

- Pure rules first: trigger derivation (`domain/quote-triggers.ts`), seed recognition
  (`domain/quote-led-seed.ts`), legacy kind projection, owner resolution.
- Every refusal of FR-031/FR-045/FR-017/FR-018 is a contract test that sends the request
  (route **and** `OpportunityCommandPort`) and asserts nothing was written (FR-035).
- **Off-state** (FR-003): one integration file runs every creation path, the workflow read, the
  board, the opportunity detail and the webhook payload collector with the mode off and asserts
  today's answers: no pairing row, no new response key, no CRM reaction to any quote event; the
  new in-process quote events are emitted and consumed by nothing (A-1); v1 webhook payloads
  unchanged; the unconditional v2 events (AQ-1 = A) are present and never carry `closed` or
  `quote_trigger` (A-9). Plus the CRM-off file (FR-004).
- **Privacy** (FR-021, SC-006): for a quote whose opportunity holds a note, a message and an
  attachment, none of them (nor the file name) appears in the storefront quote routes, the
  customer events projection, the customer quote e-mails, the quote PDF, the quote export (if the
  quote list offers one), or the `rfq.*` webhook payloads; the CRM attachment download route is
  `crm:read`-gated and no quote-side file URL reaches it.
- Builders run only the files named in each Verification line (`specs/conventions/backend-test-suite.md`);
  contract/integration files locally against `pnpm run dev:infra:test` — D-198: PRs do not run them.

## Checks the merge request must pass

- `pnpm -r run typecheck`, `pnpm -r run lint`, `pnpm run check:naming && pnpm run check:language`
- `pnpm --filter backend run` each of: `check:module-boundary`, `check:port-dependencies`, `check:port-shape`, `check:admin-zones`,
  `check:merge-participation`, `check:custom-field-writes`, `check:release-intent` (with changesets)
- `backend/test/unit/db/{module-graph,fk-dependency-drift,migrations-registry}.test.ts`
- `backend/test/unit/docs/agents-router.test.ts` (appendix regenerated)
- `composer:generate` and `manifests:generate` committed; `pnpm install --lockfile-only`

## Threat-model surface (for `security-engineer`)

1. **New server refusals** (FR-031, FR-045, FR-017, FR-018, FR-025, delete): the bypass surface is
   every write path that is not the route — `OpportunityCommandPort` (callable by any module, also
   under `withSystemScope`), the origin-link branch of `order.created.v1` / `rfq.created_by_admin.v1`,
   the board move (the transition route), `link_sync_set`. The refusals key on **"not CRM's own
   quote-led path"**, not on the actor kind, so a system-scope port call is refused too (R-10).
2. **Quote page tabs** (FR-026): no reach bypass is built. The invariant "the quote's
   Organization is the opportunity's Organization" makes the tenant filter equal on both; a test
   proves an operator outside the Organization gets 404 on both (R-09).
3. **Private attachments on the quote page** (FR-021): uploaded through the existing CRM routes
   (`CRM_ATTACHMENT_NOT_PRIVATE` stays the gate); the privacy tests above.
4. **Permissions**: no new code. Tabs `crm:read`/`crm:write`; trigger mapping `crm:configure`;
   the mode setting under the settings screen's own gate. Links that now open the quote page
   reach operators who may lack `rfqs:handle` (research R-13, a spec hole).
5. **Disclosure to webhooks**: `status_changed.v2.reason` would carry the **customer's** rejection
   text (FR-044) to an outbound endpoint — **SEC-1 = A (owner, 2026-12-08)**: for customer-caused
   moves v1 and v2 both send `reason: null` (v2 adds a `reasonKind` code); the text stays in CRM.
6. **Setting flags exposed to every admin session**: `surfaceFlags` publishes the value of each
   boolean setting declared `surfaceFlag: true`, only on the authenticated admin endpoint; only
   booleans, only declared ones. `whenSetting` is display only — routes enforce the mode (R-11).
7. **Error text**: logs keep the **full** error (owner rule). The pairing row's `last_error` is
   capped, never returned by a route, and nulled after 90 days; a driver error may carry personal
   data, governed by log retention (R-03).
8. **The internal capability** `quoteLedSystem` cannot be a port input, route body or schema
   field (type-level guard + test); mode and pairing are re-checked inside the write's
   transaction; `applyQuoteTrigger` takes only a registered trigger code and never a stage (R-10).
9. **Sweep**: one row at a time with `skip locked`, ≤ 50 per tick, 30 s per row, each in its
   quote's Organization context; a stale `pending` re-run counts as an attempt (R-03).

**`database-engineer` review: done 2026-12-08** and folded into data-model.md §2 and §4 (two
migrations: `not valid` under `lock_timeout`, then a non-transactional `validate`).

## Risks and collision points

1. **Platform/kit scope** (R-11): `whenSetting`, `available` and `forward` change
   `admin-kit`, `admin-shell`, `contracts/admin-contributions.ts`, `admin-actions.ts`,
   `settings.ts` and the settings effective-state payload. Shared by every module; likely
   upstream collisions. Stream B lands it in its own commits so it can be split into its own PR.
2. **Hot files**: `packages/modules/crm/src/backend/index.ts` (one-file composition),
   `crm/src/admin/index.ts`, `crm/src/manifest.ts`, `contracts/src/crm.ts`,
   `quote_requests/.../share-command.ts`, `quote_requests/src/admin/pages/RfqDetail.tsx` (**not
   edited** — the tabs arrive through the zone), `projects/.../link-service.ts`,
   `admin-kit/src/zones/use-record-tab-zone.tsx`, `AppShell.tsx`. T001 and T079 re-run drift.
3. **Contract versioning of the kind** (R-01): the default is new names plus legacy projection;
   the owner chose it (**AQ-1 = A**, 2026-12-08); no in-place break.
4. **New quote events** (R-07, A-1): `rfq.parties_changed.v1`, `rfq.assigned.v1` and
   `rfq.resubmitted.v1` are added to three `quote_requests` Commands (`party-commands.ts`,
   `quote-request-admin-commands.ts`, `quote-request-buyer-commands.ts`) — collision-prone files.
   The one-minute rule (FR-019) rests on them; the sweep only bounds a lost event.
5. **Seeded edges** (R-05): the seed adds workflow transitions only, as A-3 ruled.
6. **Owner answers** (2026-12-08, research R-14): AQ-1 = A, AQ-2 = A, SEC-1 = A. Nothing else
   is gated.

## Complexity Tracking

| Deviation | Why needed | Simpler alternative rejected because |
|---|---|---|
| Three additive kit/platform capabilities (`whenSetting`, record-tab `available`, record-tab `forward`) | FR-024, FR-030, FR-032 and Q11 need surfaces conditioned on a setting and on a per-record answer; no such mechanism exists (R-11) | CRM-only tricks (one nav entry whose page swaps; a single "Sales" tab with a sub-strip) contradict FR-020 and FR-032 wording |
| A pairing table instead of a column on the opportunity | It must exist before the opportunity (failure, retry) and hold retry state (R-03) | A column cannot record a failed create; a separate retry table would duplicate the quote → opportunity key |
| `.v2` successors of two webhook events | A fourth kind and a fourth cause are closed-set widenings in read positions (D-302) | In-place widening needs an owner-ruled break (D-293.7) — left as the owner's alternative |
| Three new in-process quote events plus a reconcile sweep | FR-019's one minute (A-1) and resubmit as a creation path need signals that do not exist; the bus is best-effort, so a sweep bounds a lost event | Reconcile only: 200 pairs per 60 s cannot promise one minute at scale; command hooks need `quote_requests` in CRM's `dependencies` (R-03) |

## Handoff

Analyze is done (A-1 … A-12, recorded in research R-14). The owner answered AQ-1, AQ-2 and
SEC-1 (2026-12-08, R-14); nothing is gated. Build by stream: A from Phase 1; B after Phase 2; C after
checkpoint A and Phase 9.
