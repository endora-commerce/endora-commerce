# Research: Quote-led CRM — one opportunity per quote

Every entry is *decision → rationale → alternatives rejected*. Paths are relative to the repo
root; `CRM/` is `packages/modules/crm/src/`, `QR/` is `packages/modules/quote_requests/src/backend/`,
`CT/` is `packages/contracts/src/`. Measured on `origin/master` `6b6ca49826`.

## R-01 — The fourth stage kind and the fourth cause on the published surface (FR-053 – FR-055, FR-042)

**Facts.** `OpportunityStatusKind` (`CT/crm.ts:45-46`) and `OpportunityTransitionCause`
(`CT/crm.ts:1475`) are unmarked closed sets. They sit in read positions:
`OpportunityRecord.statusKind` (port return, `CT/crm.ts:1653`), the guard's
`OpportunityStatusEvent` (`:1478-1490`), and the strict webhook schemas
`OpportunityStatusChangedEventV1Schema` (`:1510-1530`, `fromKind`, `toKind`, `cause` inline) and
`OpportunityClosedEventV1Schema` (`outcome: won|lost`, `:1549`). D-302
(`specs/conventions/contract-surface.md` § *Closed sets a consumer reads*) makes a new member a
break unless the base release carried `@extensible`, and refuses marker + member in one release.
No in-tree consumer outside CRM reads the kind (grep: only `demo-composition`, which builds its
own map). The external consumers are webhook subscribers and overlays.

**Spike (2026-12-08).** Widened both sets in `CT/crm.ts` and ran
`pnpm --filter backend run check:release-intent --since v0.114.0`. The check refused to measure
(exit 2: "2 import(s) of the two trees resolve to nothing … refusing to report a verdict it did not
measure"). Reverted at once; `git status` clean. The rule text decides, not the tool.

**Decision.**
1. New closed set `OpportunityStageKind = 'open' | 'won' | 'lost' | 'closed'`, born with
   `@extensible unknown values: treat it as closed, neither won nor lost.` A new type may carry the
   marker in its first release; only adding a member to an existing unmarked set is refused.
2. New closed set `OpportunityStageTransitionCause = 'manual' | 'order_status' | 'system' |
   'quote_trigger'`, born `@extensible unknown values: treat it as system.`
3. The legacy sets keep their three members. Every legacy read position carries a **legacy
   projection**: kind `closed` → `lost`; cause `quote_trigger` → `system`. The legacy fields are
   marked `@deprecated since <next>; use …` (stageKind / v2 events).
   - `OpportunityRecord` gains `stageKind?: OpportunityStageKind` (optional on the type, always
     filled by CRM — the R-21.4 precedent of `customFieldValues`).
   - `OpportunityStatusEvent` (guards) gains `fromStageKind`, `toStageKind`, `stageCause` and
     `causeQuoteRequestId?`, `causeTrigger?`.
4. Two new webhook events, offered beside v1: `crm.opportunity.status_changed.v2` (true kinds,
   true cause, `causeQuoteRequestId`, `causeTrigger`) and `crm.opportunity.closed.v2`
   (`outcome: won | lost | closed`). v1 is emitted as today for every transition, with the legacy
   projection, so a v1 subscriber's mirror stays consistent (a closed-not-lost deal leaves its
   pipeline as a loss it cannot tell apart).
5. Admin HTTP shapes (`OpportunityWorkflowStatusSchema`, `OpportunityStatusRefSchema`,
   `OpportunitySummary.closedKind`, the list filter) switch to `opportunityStageKindSchema`. They
   are not contract-surface kinds (Principle II, OpenAPI), the admin SPA ships with them, and the
   value appears only after an operator created such a stage in the mode. Stated in the changeset
   and upgrade note.

**Alternatives rejected.**
- *Widen in place under an owner-ruled break* (D-293.7). Simplest code, one vocabulary. Needs a
  `D-nnn` ruling this plan cannot issue, an upgrade-note anchor and a ledger entry. **Rejected by
  the owner** (AQ-1 = A, 2026-12-08).
- *Do not emit v1 for transitions touching `closed`.* A v1 mirror would keep the deal open forever.
- *Mark the legacy sets `@extensible` now and add members next release.* Defers FR-053 a release.

## R-02 — The setting (FR-001, FR-002)

**Decision.** `crm.quote_led_mode`, boolean, default `false`, group `crm`, read with
`settings.get(code, null, z.boolean())` (platform-wide), declared `surfaceFlag: true` (R-11) so
the admin shell can condition surfaces on it. One reader: `domain/quote-led-mode.ts`
(`isQuoteLedMode(settings)`), called per use, never cached in a singleton. FR-002's "shown as
included": a `settingNoticeRegistry` provider (precedent `mfa/backend/index.ts:545-561`) on
`crm.auto_create_from_quote_requests` that, while the mode is on, says the setting is included in
quote-led mode. The auto-create service reads the mode first: mode on → quote path of R-04 and the
old setting is not read; mode off → today's code path, unchanged.

**Rejected.** A CRM-owned configuration screen for the mode (FR-001 says "where the CRM's other
settings are"); a per-channel setting (FR-001: platform-wide).

## R-03 — Retry of a failed auto-create (decision 1, FR-014)

**Facts.** The bus is in-process, best-effort: a throwing subscriber is logged and dropped,
nothing is replayed (`packages/platform/src/events/bus.ts:2-4, 121-133`). Command hooks with the
durable outbox are not available: `afterCommit` exists on `quote_request.create` only (not on
`create_on_behalf`), and a hook needs `quote_requests` in CRM's `dependencies`
(`hooks/registry.ts:213-222`), which would let CRM hold the quote desk's switch (owner decision
2026-10-05, CRM manifest).

**Decision.** A pairing row is the durable record and the retry queue.
1. The subscriber (mode on) inserts `crm_quote_opportunities (quote_request_id, state='pending')`
   in a Command of its own (`crm.quote_opportunity.claim`), `on conflict do nothing` — the unique
   key makes the event idempotent (FR-012).
2. It then runs the create (`createForDocument`, extended), which in the **same** transaction sets
   `state='created', opportunity_id`. Success: done.
3. A throw is caught **once, at the seam** (the house rule bans bare catches around port calls;
   this catch is around CRM's own Command), logged at `error` with the full error (message, code,
   stack, quote id — never the quote's lines or text: commercial-data rules) and written to the row:
   `state='failed', attempts+1, last_error_code, last_error, next_attempt_at = now + min(30 s ·
   2^(attempts−1), 1 h)` — the command outbox's constants.
4. A BullMQ job scheduler `crm.quote_led.sweep` (every 60 s, `event-reminder-worker` pattern,
   started through `ctx.worker`, so it stops with the module) picks `failed` rows due and `pending`
   rows older than 5 minutes (a crash between claim and create). **One row at a time**: each claim
   is `select … for update skip locked limit 1` in its own transaction, at most 50 rows per tick,
   and the row's create runs with a 30 s timeout in a system scope **pinned to the row's
   Organization**. Re-running a stale `pending` row counts as an attempt (`attempts + 1`), so a
   row that crashes the process each time still reaches the stop condition.
5. **Stop conditions.** After 10 attempts, or 24 h after the first failure, `state='abandoned'`
   with the reason logged at `error`. When the sweep finds the mode off it abandons the row with
   reason `mode_off` — also a row claimed while the mode was on and found with the mode off at
   its retry (tested by toggling the mode between a failure and the next tick); CRM off means the
   worker does not run at all (FR-004). The quote page shows
   "no sales record" for any row not `created` (FR-024).
6. **Skips** (no currency, a deployment field rule) are `state='skipped'` with `skip_reason`,
   logged, never retried.

**The error columns.** `last_error` is capped at 4 000 characters and `last_error_code` at 64;
no route, port or admin payload returns either; they are nulled when the row reaches `created`,
and nulled by the sweep 90 days after a row reaches `abandoned` or `skipped`. **The log keeps the
full error** (owner rule: never reduce logged error detail). A driver error may carry personal
data from a constraint message; the log's own retention governs it, and the column is capped.

**Residual risk.** An event lost before step 1 (process crash between the quote's commit and the
handler) leaves no row and is not recovered: a scan for unpaired quotes would be a backfill in
everything but name (D-3) and needs a new QR list method. Logged as accepted.

**Rejected.** Command-hook outbox (dependency edge, see above); in-memory retry with `setTimeout`
(lost on restart, Principle X); a CLI repair (an operator step for a system promise).

## R-04 — Creation and inheritance (FR-010 – FR-018)

**Decision.** `OpportunityAutoCreateService.onQuoteRequestCreated` branches on the mode first:

- **Mode on**: the origin branch is **not** taken (a quote created "from within an opportunity" is
  refused by R-10 and gets its own pair); "already linked" (a classic link, R-14 edge) → no pair,
  `skipped: already_linked`; otherwise claim + create with:
  - `organizationId` = quote `organizationId` (buyer branch), `customerAccountId` = contact,
    `payerOrganizationId` = `payerOrganizationId` (may be null), `currency` = quote `currency`
    (null → `skipped: no_currency`), `salesChannelId` = quote `salesChannelId` (vanished channel
    dropped as today);
  - owner: `assignedAdminUserId ?? createdByAdminUserId ?? defaultAssignee(org)` (FR-017). The
    explicit owner is written by the create Command without the Sales-Rep check of
    `opportunity-assignment-service` (the quote's assignee already passed `RFQ_ASSIGNEE_NOT_ELIGIBLE`,
    which checks reach); an owner CRM cannot reach is logged and the default rule is used;
  - title "<businessId> — <Organization>" (today's), `valueMode: 'computed'`, source
    `quote_request`, link source `auto`, custom fields carried (feature 162);
  - project: `projectReadPort.findByRecord('quote_request', id)` → `projectCommandPort.link` for
    the opportunity, after the commit, under the system scope (R-08).
- **Mode off**: today's code, byte for byte.

`createForDocument`'s `AutomaticOpportunityInput` gains optional `customerAccountId`,
`payerOrganizationId`, `assignedAdminUserId` and `pairing: { quoteRequestId }`.

**Rejected.** A second create service for the mode (two code paths for one Command); copying the
owner through `opportunity-assignment-service.assign` after create (two audit entries, a window
with the wrong owner, a notification to the wrong person).

## R-05 — Seeding on first switch-on (decision 2, FR-049)

**Facts.** Stage `code` is unique and immutable (`crm_opportunity_statuses_code_unique`, init
migration :45; entity :25-27); names are `{en, pl}` json plus `defaultName`. The default workflow
already has codes `won` and `lost` (init :340-364). There is no install hook to rely on and no
per-module "setting flipped" hook except the in-process `settings.value_changed` event (no value
in the payload; `CT/settings.ts:749-768`).

**Decision.**
1. **Recognition is by code**: `shared` (open), `won` (won), `lost` (lost), `expired` (lost),
   `superseded` (closed), `discarded` (closed). A stage with the code exists → it is used and not
   touched. A code that exists **with another kind** is used for nothing: its trigger stays
   unmapped and the seed's audit entry names it (`kindMismatch`).
2. **Mapping rows** are inserted only for triggers that have no row: shared → `shared`, accepted →
   `won`, converted → `won`, rejected → `lost`, canceled → `lost`, draft_discarded → `discarded`,
   expired → `expired`. `superseded` is not mapped.
3. **Edges** (FR-043 honours the graph, FR-049 is silent — hole H-4): for every open stage
   (existing and seeded) the seed inserts the missing transitions to each seeded/recognised target
   of rule 2, and `superseded`; `(from,to)` is unique, so existing edges are untouched. Without
   this every trigger would be skipped as "not permitted" on a stock workflow.
4. **Once per installation**: a row `crm_seed_marks (key='quote_led_defaults', applied_at)`,
   inserted in the same Command (`crm.workflow.seed_quote_led`, system actor). The Command takes a
   transaction-level advisory lock, re-checks the mark, and does nothing when it exists — so a
   deleted seeded stage is never re-seeded (US5 scenario 5).
5. **When it runs**: a `ctx.subscribe('settings.value_changed')` handler for `crm.quote_led_mode`
   re-reads the value and seeds when on; because that event is best-effort, the sweep tick
   (R-03) calls the same idempotent `ensureSeeded()` when the mode is on. No read route seeds.
   Never in a migration. Every insert is `on conflict do nothing`, under
   `pg_advisory_xact_lock`, so an operator-edited row is never overwritten.
6. New stage positions: appended after the last stage, in the listed order; names en + pl from the
   CRM bundle (`seed.stage.<code>`), copied into the json at seed time.

**Rejected.** Recognising by name (names are translatable and renameable); a hidden setting as the
marker (a settings reset or module re-install would re-seed); a migration (cannot know when the
mode is first switched on; would seed for every deployment, FR-003).

## R-06 — Trigger derivation (FR-041, FR-042, FR-044)

Pure function `domain/quote-triggers.ts`: `(event, quoteRecord, pairing) → Trigger | null`.

| Trigger code | Fires on | Distinguished by |
|---|---|---|
| `shared` | `rfq.shared.v1`; or the **first** `rfq.modified.v1` / `rfq.approved.v1` of a quote that started shared (customer request, clone-to-quote) | `pairing.shared_trigger_at IS NULL`; set in the same Command → fires once (Q9) |
| `accepted` | `rfq.approved.v1` | — (customer accept and operator approve are one trigger, R-2) |
| `converted` | CRM's own `joined` branch: an order placed from the paired quote joins its opportunity (`linkOrderPlacedFromQuoteRequest`, `CRM/backend/services/opportunity-link-service.ts:335`) | QR emits nothing on conversion |
| `rejected` | `rfq.canceled.v1` | record `canceledBy = 'customer'` |
| `canceled` | `rfq.canceled.v1` | `canceledBy = 'admin'` and (`sharedWithCustomer` and (`sharedAt` set or created by the customer)) |
| `draft_discarded` | `rfq.canceled.v1` | `canceledBy = 'admin'` and `sharedWithCustomer = false` |
| `expired` | `rfq.expired.v1` | — |

On `rfq.approved.v1` with `shared_trigger_at` null, `shared` fires first, then `accepted`
(an operator approving an unanswered customer request is its first response).

`rfq.canceled.v1` carries only `{rfqId, reason}` and the actor lives only in the history row
(`QR/services/rfq-service.ts:1162`, `QR/commands/quote-request-admin-commands.ts:316`). So
`QuoteRequestRecord` gains optional `canceledBy?: 'customer' | 'admin' | null` and
`sharedAt?: string | null` (read-port mapper `QR/services/quote-request-read-port.ts:188`; reads
the cancel history row's `canceledBy`). Additive on a read record, no event changes (FR-003).

**Lost reason (FR-044)**: `reason` of the transition = the quote's `cancellationReason` when
non-empty, else the trigger's sentence (`quoteLed.trigger.<code>.reason`, en/pl, resolved at
write time in the platform default language). The trigger is recorded as
`status_history.cause_trigger` and `cause_quote_request_id`, the hook for a later dictionary.

**Apply rules** (FR-043, FR-046, FR-048): only pairs in state `created` and only while the mode is
on; unmapped → `crm_quote_trigger_outcomes (outcome='unmapped')`; opportunity closed (`closedAt`
set) → `ignored_closed`; transition refused by graph or guard → `skipped` with the refusal code.
Each outcome is a row of `crm_quote_trigger_outcomes` and is shown in the CRM history tab (US3
scenario 8). The existing order-status closed rule (`opportunity-transition-service.ts:167, 224`)
already stops an `order_status` move out of a closing stage (FR-046).

**Rejected.** Changing `rfq.canceled.v1`'s payload (an existing event's payload is not a signal
the amended FR-003 admits; the record field is enough); emitting
`rfq.shared.v1` on first response (FR-050 defines the event as a share; the first response is a
CRM-side reading, Q9).

## R-07 — Signals for follow-the-quote, resubmit and the first response (decision 3, FR-010, FR-017, FR-019)

**Facts.** `quote_request.change_parties`, `.fill_parties` and `.assign` emit no event and are not
hookable (`QR/commands/party-commands.ts:80-85, 226`, `quote-request-admin-commands.ts:344-349`).
Resubmit creates a new quote with no event (`quote-request-buyer-commands.ts:160-169`). Analyze
A-1 amended FR-003: an in-process quote event that nothing consumes while the mode is off and that
is not offered to webhooks is allowed; resubmit MUST get its opportunity; parties and
reassignment MUST be followed **within one minute**.

**Decision — three new in-process events from `quote_requests`** (contracts/events-and-ports.md
§1a), each emitted through its Command's `event:` property (after commit, dropped on rollback),
none added to `QUOTE_REQUEST_WEBHOOK_EVENT_TYPES`:
- `rfq.parties_changed.v1` from `change_parties` and `fill_parties`;
- `rfq.assigned.v1` from `quote_request.assign` (also when a `beforeCommit` hook assigns inside a
  buyer create, since that runs the same Command as a child);
- `rfq.resubmitted.v1` from the buyer resubmit Command. The resubmit's announcement as
  `rfq.created.v1` is **not** changed (spec note under A-1), so with the mode off the existing
  auto-create setting still ignores resubmits, as today.

CRM consumes them only while the mode is on: resubmit → the creation path of R-04; parties and
assignment → `QuoteLedReconcileService.reconcile(pair)` at once.

**Decision — the sweep stays as the safety net.** Up to 200 `created` pairs per tick, least
recently reconciled first (`reconciled_at nulls first`), one `quoteRequestReadPort.findByIds`
call; it catches a handler the best-effort bus dropped. The events meet the one-minute rule; the
sweep bounds a lost event. *Amended 2026-12-09 (checkpoint B):* the tick still runs every 60 s,
but a pair is due for reconcile only when never reconciled or last reconciled over an hour ago
(`RECONCILE_DUE_AFTER_SECONDS`), and a follow that changed nothing stamps `reconciled_at` only
when the stamp is older than that or the pair names another Organization.

**Reconcile rule.** One Command `crm.opportunity.follow_quote`, audited, one history entry per
changed field: Organization (buyer), contact, payer, owner (only when the quote's assignee is set
and differs — FR-017 "cleared keeps"). Values come **only** from the quote record read through the
read port under the quote's Organization context — never from an event payload. The contact and
payer are the quote's own, already validated by `quote_requests` (199: a head-office contact or a
related payer may belong to another Organization, so CRM does not re-judge them). **Organization
merge** needs no event: CRM's merge participant re-points opportunities, and is extended to
`payerOrganizationId` and `crm_quote_opportunities.organization_id`.

**Decision — first response (decision 3).** CRM-side, from existing events: `rfq.modified.v1`
(operator modify) and `rfq.approved.v1` (operator approve) of a paired quote that **started
shared** (`sharedWithCustomer = true` and `sharedAt IS NULL`: a customer request, a resubmit or a
clone-to-quote) with `shared_trigger_at IS NULL` fire `shared`; an operator draft's edits never
do — its `shared` comes only from `rfq.shared.v1`. The claim of `shared_trigger_at` in the
transition Command makes it once.

**Trigger catch-up.** The same sweep derives the trigger the quote's **record** owes — status
`Approved` → `accepted`; `Canceled` → `rejected` / `canceled` / `draft_discarded` by `canceledBy`
and `sharedWithCustomer`; `Expired` → `expired`; `Completed` → `converted`; `sharedAt` set or a
first response seen (`payerFixedAt` set on a quote that started shared) → `shared` — and applies
it when no `crm_quote_trigger_outcomes` row exists for that trigger. Application rules are R-06's,
so a late trigger never reopens or double-moves.

**Rejected.** Reconcile only (200 pairs / 60 s cannot promise one minute at scale — the database
review's point); reconcile on the panel's GET (a write on a read); changing `rfq.created.v1` to
also announce resubmits (changes today's mode-off auto-create, FR-003).

## R-08 — Project links follow (FR-015, FR-019, Q4)

**Decision.** At creation, R-04. Later: CRM subscribes to `projects.record.linked.v1` and
`.unlinked.v1` (`CT/projects.ts:1149-1150, 1185-1189`); for `recordKind = 'quote_request'` of a
`created` pair while the mode is on, it links (`projectCommandPort.link`) or unlinks the
opportunity. Unlinking needs the link id, which no port returns: **`ProjectReadPort` gains
`findLinkByRecord(kind, id): Promise<{ projectId; linkId } | null>`** (additive method).
CRM declares `projectCommandPort` as a new `degrades-without` edge (projects off: "the project
link is not inherited"). Event lost → the sweep's reconcile also compares project links.

**Rejected.** Writing `project_links` from CRM (foreign table); a `ProjectCommandPort.unlinkRecord`
method (a read belongs on the read port; the existing `unlink` Command is reused).

## R-09 — Who sees the quote's CRM tabs (FR-026, Q8)

**Facts.** CRM reads are gated only by the tenant filter on `crm_opportunities.organization_id`
(`@OrgScoped`, `CRM/backend/services/opportunity-access.ts:30-43`); no owner-based rule exists.
`quote_requests.organization_id` is the buyer branch, under the same filter. **A quote's admin
read reach is not narrower than its Organization**: every admin quote route is
`requireAdmin('rfqs:handle')` (`QR/backend/routes.admin.ts:66`) over the `@OrgScoped` entity
(`QR/backend/entities/quote-request.entity.ts:35`); no assignment or sales-channel narrowing exists
(checked 2026-12-08). The Organization is the one boundary, plus the permission code.

**Decision.** **No reach bypass is built.** The invariant *opportunity.organization_id =
quote.organization_id* holds at creation (R-04) and is kept by the reconcile (branch change on a
draft) and the merge participant. The quote page's tabs call the existing
`/api/v1/admin/crm/opportunities/:id/*` routes with the id from
`GET /api/v1/admin/crm/quote-requests/:id/pairing` (new; quote visibility checked first through
`quoteRequestReadPort.findById` under the caller's scope → 404). A contract test proves: operator
inside the Organization sees both; outside gets 404 from both; after a branch change both follow;
an operator with `crm:read` and without `rfqs:handle` gets 404 from the pairing route (so no tab
is drawn) while CRM's own routes answer as today (A-11); `crm:write` routes for a quote's
opportunity accept notes, messages, events, attachments, tags and custom fields and refuse the
R-10 acts. The redirect from `/crm/opportunities/:id` happens only after the detail read succeeded
(the access check), so it reveals no quote id to an operator who could not read the opportunity.

**Rejected.** A quote-scoped route family duplicating every tab route (twice the surface to
secure); a reach override keyed on the quote (a new privilege path to review, for no case).

## R-10 — Where the refusals live (FR-031, FR-045, FR-017, FR-018, FR-025)

**Decision.** In the services/Commands, so the admin routes, `OpportunityCommandPort` and any
in-process caller meet the same check. A call is exempt **only** when it carries CRM's internal
`quoteLedSystem` capability (a module-private symbol passed by the pairing, reconcile, trigger and
join code). Actor kind is not the key: another module calling the port under `withSystemScope`
is refused like an operator.

- **Type-level guard.** The capability is a branded `unique symbol` value declared in
  `CRM/backend/services/quote-led-system.ts`, not exported from any package subpath, not
  serialisable, and accepted only as a separate internal parameter of service methods — never a
  field of a port input, a route body or a Zod schema. A unit test asserts that no exported
  contracts type and no route schema can carry it (`check:module-boundary` keeps the file private).
- **Re-checked in the write's transaction.** The mode and the pairing are read again inside the
  Command (the pairing row `for share`), so a mode switch or a pairing that appears between the
  route's check and the write cannot slip through.
- **`applyQuoteTrigger`** accepts only a trigger code registered in `quoteTriggerRegistry`
  (otherwise `422 VALIDATION_FAILED`), resolves the opportunity **only** through the pairing of
  that quote id, and never takes a stage: the stage comes from the mapping.

| Act | Refused when | Token |
|---|---|---|
| create (`crm.opportunity.create` from the create route and `OpportunityCommandPort.create`) | mode on | `create` |
| link / unlink / link_sync_set (route + port) | mode on (any opportunity) | `link` |
| origin link (`created_from_opportunity`) | mode on — logged, the document gets its own pair (quote) or today's order rule | — (no caller to answer) |
| assign; PATCH `assignedAdminUserId` | mode on and quote's opportunity | `owner` |
| PATCH `valueMode` / `manualValue` | mode on and quote's opportunity | `value` |
| PATCH `title`, `description`, `customerAccountId`, `salesChannelId`, `expectedCloseDate` | mode on and quote's opportunity (FR-025: no own screen; tags and custom fields stay) | `managed_field` |
| transition into/out of a won/lost/closed stage | mode on, quote's opportunity, cause `manual` (route, board, port `transition`) | `closing_stage` |
| transition into the stage mapped to the `shared` trigger *(added 2026-12-29)* | mode on, quote's opportunity, cause `manual` | `shared_stage` |
| delete (`crm:configure`) | mode on and quote's opportunity (A-5: for everyone) | `delete` |
| tags, custom fields, notes, messages, events, attachments | never (FR-023, FR-020) | — |

**Every write path is enumerated by the builder** (T037): each `commandBus.run` call site and each
Command factory under `CRM/backend/` gets a row here or in the exempt list, each refused row a
"send it, assert nothing written" test (T038). Known: the create, update, assign, link add /
remove / sync-flag routes and port methods; the transition route, which the **board move** uses
(`OpportunityBoard.tsx` `onMove`); port `transition`, `setTags`, `addComment`, `delete`; the merge
participants (exempt); the demo seed (exempt, system, its own pipeline). CRM has no bulk or import
path today; one added later must join this table.

**Enumeration (T037, block 2b — every `commandBus.run` site and Command factory under
`CRM/backend/`, 2026-12-08).** Refused rows are tested "send it, assert no row, audit entry or
event" in `BT/contract/crm/quote-led-refusals.contract.test.ts`.

| Command (`action`) | Site | Callers | Rule |
|---|---|---|---|
| `crm.opportunity.create` | `opportunity-service.ts` `#createCommand` | create route, port `create` | refused `create` (method and in-Command); `createForDocument` exempt only with `quoteLedSystem` |
| `crm.opportunity.update` | `opportunity-service.ts` `update` | PATCH route, port `update` | refused `owner` / `value` / `managed_field` on a quote's Opportunity (in-Command, pairing `for share`); tags and custom fields pass |
| `crm.opportunity.assign` | `opportunity-assignment-service.ts` | assign route, port `assign` | refused `owner` on a quote's Opportunity |
| `crm.opportunity.link_add` | `opportunity-link-service.ts` `add` | link route, port `link` | refused `link` (any Opportunity) |
| `crm.opportunity.link_add` | `opportunity-link-service.ts` `linkAutomatically` | the order joining its quote's Opportunity; origin link | refused `link` without `quoteLedSystem`; the join carries it; the origin branch is ignored and logged in the mode before it is reached |
| `crm.opportunity.link_remove` | `opportunity-link-service.ts` `remove` | unlink route, port `unlink` | refused `link` |
| `crm.opportunity.link_sync_set` | `opportunity-link-service.ts` `setSyncStatus` | PATCH link route | refused `link` |
| `crm.opportunity.transition` | `opportunity-transition-service.ts` `apply` | route (the board's move), port `transition`, trigger, order status | refused `closing_stage` / `shared_stage` (pre-check and under the lock) unless `quoteLedSystem` + cause `quote_trigger`/`order_status`; `quote_trigger` without it throws |
| `crm.opportunity.delete` | `opportunity-service.ts` `delete` | delete route (`crm:configure`), port `delete` | refused `delete` on a quote's Opportunity for everyone (A-5); mode off → pairing `detached` |
| `crm.opportunity.follow_quote` | `quote-led-reconcile-service.ts` | quote events, sweep | system only: requires `quoteLedSystem` |

**Exempt list** (never refused; not an R-10 act): `crm.opportunity.tag_set` (port `setTags`),
`note_add` / `message_add` / `note_update` / `note_delete` (port `addComment`), `event_add` /
`event_update` / `event_remove`, `attachment_add` / `attachment_remove` (FR-020, FR-023);
`crm.opportunity.value_recalculate` (system value); `propagation_echo` / `_skip` / `_retry` /
`_dismiss` / `_record` (order-status propagation bookkeeping, the Order's side);
`crm.opportunity.merge_reassign` and `crm.opportunity_reference.merge_reassign` (merge
participants); `crm.quote_opportunity.claim` / `record_failure` / `settle` / `sweep_claim` and
`crm.quote_trigger.outcome` (pairing and trigger bookkeeping); `crm.event_reminder.claim` /
`expire` / `record` (worker); workflow configuration — `crm.status.create` / `update` /
`set_initial` / `delete` (refused `CRM_STATUS_IN_TRIGGER_MAPPING` when mapped, A-2) / `reorder` /
`set_transitions`, `crm.mapping.set`, `crm.quote_trigger_mapping.set`, `crm.value_counting.set`,
`crm.workflow.seed_quote_led`; the tag catalogue `crm.tag.create` / `update` / `delete`; the demo
`seed.ts` / `reset.ts` (system, own pipeline); saved list views (an operator's own view rows, no
Command, not an Opportunity write).

**Exempt paths, named** (never refused): `createForDocument` for orders (FR-033, `auto_create_from_orders`)
and for quotes (FR-011); the order joining its quote's opportunity (`linkOrderPlacedFromQuoteRequest`,
`quote_conversion`); transitions with cause `order_status` (FR-046, US3 10 — the existing closed rule
still applies) and `quote_trigger`; the reconcile's owner/party writes; the merge participant;
the seed. Everything else that writes is an operator act.

One code `CRM_QUOTE_LED_MANAGED` (409) with `tokens`, sentence per token in en/pl. Classic
opportunities are refused only `create` and `link` (Q13, FR-036).

**Rejected.** Route-level checks only (the port would stay open — FR-035, R-3); actor-kind key
(see above).

## R-11 — Conditional admin surfaces (FR-020, FR-024, FR-030, FR-032, Q11)

**Facts.** Nav entries (`AdminNavDeclarationSchema`, `CT/admin-contributions.ts:1641-1657`),
palette actions (`ModuleActionSchema`, `CT/admin-actions.ts:222`) and zone/record-tab
contributions are gated only by module presence, permission and `match` on host props
(`packages/admin-kit/src/lib/surface-visibility.ts`, `zones/use-record-tab-zone.tsx:13`). The quote
page's props are `{ quoteRequestId }`; a contributed `opportunity.detail.tabs` tab needs
`{ opportunityId }`. Nothing conditions a surface on a setting or on a per-record answer.

**Decision — three additive capabilities, owned by stream B.**
1. **`whenSetting: { code, equals: boolean }`** on `GatedSurface` (nav, palette, zone and
   record-tab contributions). The setting must be a boolean declared `surfaceFlag: true` in its
   module's settings manifest; the effective-state payload the shell already reads for presence
   gains `surfaceFlags: Record<code, boolean>` (global values only). Evaluated in
   `useSurfaceVisibility`, the one predicate — so sidebar, palette and quick actions agree. The
   payload is served only on the authenticated admin endpoint. `whenSetting` is a **display** rule:
   every CRM route enforces the mode itself (R-10), so a stale or forged flag changes no server
   answer.
2. **Record-tab `available`**: an optional chunk `(props, signal) => Promise<boolean>`. The tab is
   not drawn until it resolves `true`; `false`, pending or failure → not drawn; `?tab=` to it opens
   the default tab, address unchanged (RT12). Loaded once per props value, like counts.
3. **Record-tab `forward`**: `recordTabForward(toZone, { from, resolve, … })` — the kit draws, in
   `toZone`'s strip, the visible contributions of `from`, with props produced by `resolve(toProps,
   signal) → fromProps | null` (null → none). Ids keep their own; a collision with the host's
   reserved ids or an earlier tab is dropped as today.

CRM uses: nav *Opportunities* and palette *Open opportunities*, *New opportunity* `whenSetting
false`; new nav *Quotes board* (`/crm/board`) and palette *Open quotes board* `whenSetting true`;
quote tabs `crm.events`, `crm.notes`, `crm.messages`, `crm.attachments`, `crm.history` with
`whenSetting true` + `available` (pairing resolves); `recordTabForward('quote_request.detail.tabs',
{ from: 'opportunity.detail.tabs' })` with the same resolver. The `/crm/opportunities/new` route
redirects to the board in the mode (FR-030), and the list view redirects to the board view.

Placement follows RT11: contributed tabs sit before the quote's own *History*, which stays last
(spec US2 says "after the quote's own tabs" — hole H-7, convention wins).

**Where the payload is served (T052, 2026-12-09).** `useModulePresence`
(`packages/admin-kit/src/lib/module-presence/`) reads `GET /api/v1/admin/module-presence`, served
by `registerModulePresenceRoutes` in `packages/platform/src/lifecycle/routes.admin.ts` and wired in
`packages/platform/src/lifecycle/backend.ts` (an ungated route of `_lifecycle`); its schema is
`AdminModulePresenceResponseSchema` in `packages/contracts/src/modules.ts`. Not `settings`: that
module only owns the store. The flags are built by `packages/platform/src/lifecycle/surface-flags.ts`
from the cradle's `resolvedModuleRegistry` (declarations) and `settingsReadPort` (global values),
one read per declared flag of a present module; a failed read is logged with the full error and
leaves that flag out (fail closed on the client), and never fails the presence route — a failed
presence fetch would make the client show everything. `surfaceFlags` is optional on the wire type
(older servers and fixtures read as "no flags"); this server always sends it. There was **no**
re-read of presence after a settings write: the generic Settings screen now calls the presence
`refresh()` after a write (T057). The `whenSetting-undeclared` refusal is a pure function in
`CT/settings.ts`, run by `check:admin-zones` over the admin declarations and the manifests (T058).

**Amended 2026-12-12 (maintainer review of PR #2460).** Fail closed for *every* condition made mode
off depend on the flag being delivered: with presence failed or not loaded, or an older backend
sending no `surfaceFlags`, the classic CRM entries (`equals: false`) vanished. An unknown flag now
reads as its **declared default**, pinned to `false` for every surface flag by
`SettingManifestEntrySchema` (`SURFACE_FLAG_DEFAULT`), through one predicate in `CT/settings.ts`
(`surfaceConditionHolds`) that the kit and `admin_actions` both call. Rejected: carrying the default
in each `whenSetting` (a second statement of the declaration, needing a drift check and a stored-row
migration) and shipping defaults in the payload (useless exactly when the payload is missing).

**Rejected.** One "Sales" tab with a sub-strip (FR-020 asks for record tabs); a nav entry whose
page swaps by mode (the label would stay *Opportunities*, FR-032); CRM asking `quote_requests` to
pass more props (the host would name a contributor, RT10); hard-coding the CRM in `admin-shell`.

## R-12 — How the projects module tells a quote's opportunity (decision 4, FR-032a)

**Decision.** `OpportunityRecord` gains optional `quoteRequestId?: string | null`: the paired
quote's id **when the pair is `created` and the mode is on**, else `null`. `projects`' linked-record
renderer (`packages/modules/projects/src/backend/services/link-service.ts:286-321`, resolver
`linked-records.ts:109-119`) drops an `opportunity` row whose record carries a non-null
`quoteRequestId`. Mode off → `null` → listed as today (FR-005, FR-003). CRM absent → the resolver
already degrades; nothing is dropped.

**Rejected.** A flag on `project_links` (projects would own CRM's mode and need a migration);
filtering in the admin component (the count and the API would still list it); a new
`isQuoteOpportunity` port method (one more call per page).

## R-13 — Where a quote's opportunity is linked from (FR-032, Q3)

One helper per side decides the destination: backend `opportunityLinkPath` (`CRM/backend/services/crm-notifier.ts:153`, used by bell, mentions, reminder e-mail), and a new admin
`opportunityHref(summary)` used by `OrganizationOpportunities.tsx:104`, `LinkedOpportunityPanel.tsx:106`,
`TopOpportunitiesCard.tsx:96`, `CalendarPage.tsx:131`, `EventsTab.tsx:41`, `OpportunitiesList.tsx:315`,
`OpportunityBoard.tsx:133`, `admin-search-provider.ts:75`, `reference-service.ts:82`. A quote's
opportunity in the mode → `/quote-requests/:quoteId` (`?tab=crm.events&event=…` for events). The
summaries/board/calendar payloads carry `quoteRequest?: { id, businessId }` (omitted when absent).
`/crm/opportunities/:id` of such an opportunity redirects to the quote page.

**A-4.** For an operator without `rfqs:handle`, each of these places shows the quote's number as
plain text, with no link and nothing else opened (the admin helper asks the session's
permissions; the backend link paths in the bell and e-mail are built per recipient the same way).
No new access is granted. **Naming**: the CRM's internal messages are labelled *Internal
messages* on the quote page, so they are not mistaken for the customer's quote messages.

## R-14 — Spec holes and their rulings

The planner's holes H-1 … H-15 were ruled at analyze (spec *Clarifications*, session analyze,
A-1 … A-12, `636863edbb`). Recorded here (T002):

| Hole | Ruling | Effect on the plan |
|---|---|---|
| H-1 resubmit | A-1: a creation path; MUST get its opportunity | `rfq.resubmitted.v1` (R-07), T024a |
| H-2 parties/owner signals | A-1: follow within one minute; in-process events allowed | `rfq.parties_changed.v1`, `rfq.assigned.v1` (R-07), T039a; sweep is the net |
| H-3 stage delete premise | A-2: deleting a stage used by the **trigger** mapping is refused; order-status mapping unchanged | service refusal `CRM_STATUS_IN_TRIGGER_MAPPING` + FK `on delete restrict` backstop (data-model §2) — stricter than the order mapping on purpose |
| H-4 edges | A-3: the seed adds the missing transitions, never removes or changes one | R-05 rule 3 |
| H-5 links for operators without quote access | A-4: the quote number as plain text, no link | T069a |
| H-6 delete | A-5: refused for everyone in the mode, `crm:configure` included; classic as today | R-10 `delete` |
| H-7 tab placement | A-6: RT11 (before the quote's *History*) | as planned |
| H-8 unanswered request cancelled | **AQ-2 = A** (owner): `canceled` → lost, as built | T028, T035 |
| H-9 FR-054 reports | A-7: every existing outcome split counts `closed` as neither | R-15 |
| H-10 pre-mode 1:1 pairs | A-8: tabs shown, otherwise classic | as planned |
| H-11, H-12 v2 events | A-9: with AQ-1 = A the new versions are unconditional; off they never carry the new kind or cause | **AQ-1 = A** (owner) — T005, T046, T074 |
| H-13 pairs changed while off | A-10: kept; limits apply from switch-on | as planned |
| H-14 FR-026 permission half | A-11: CRM routes keep CRM codes + Organization reach; FR-026 is about the quote page | R-09 |
| H-15 origin claim in the mode | A-12: the document is created, the claim ignored and logged, a quote so created gets its own pair | R-04, T037 |

**Owner answers** (2026-12-08, all option A; nothing else is gated):
- **AQ-1 = A** — `.v2` events beside v1 (R-01); v1 keeps its three kinds and reports `closed` as
  `lost`, `quote_trigger` as `system`. Rejected: an in-place v1 widening under a ruled break.
- **AQ-2 = A** — an operator cancels an unanswered customer request: the `canceled` trigger →
  lost, as built. Rejected: `draft_discarded`; a new trigger left unmapped.
- **SEC-1 = A** — for customer-caused transitions `status_changed.v2` sends `reason: null` and a
  `reasonKind` code (e.g. `'customer_rejection'`), and the same transition's `status_changed.v1`
  sends `reason: null` too (FR-044 as amended); no customer free text leaves CRM. Rejected:
  truncated text; the text as v1 sends it.

Also noted (not a feature decision): resubmit has never announced `rfq.created.v1`, so webhooks and
the classic auto-create miss resubmits today (spec note under A-1).

## R-15 — Effects of the `closed` kind inside CRM (FR-053, FR-054, FR-056)

- `crm_opportunities.closed_kind` check gains `closed`; the transition service sets
  `closedAt`/`closedKind` for any non-open target (`opportunity-transition-service.ts:229-230`).
- Reminders and calendar already key on `kind = 'open'` (`event-reminder-service.ts:148`,
  `calendar-service.ts:113`): paused, unchanged.
- Analytics: `handlingTime`'s won/lost split (`analytics-service.ts:146-173`) gains a `closed`
  bucket that is not in either; `repEffectiveness` counts only `won` (`:270`) and its denominator
  excludes `closed`. Board, stage bar, status dialog, list filter show the kind with its own icon.
- `opportunity-status-graph.ts` rules unchanged (`won_status_required`, `lost_status_required`);
  a new rule `closed_kind_not_offered` refuses **creating** a stage of kind `closed`, or changing
  a kind to it, while the mode is off (FR-056); an existing one keeps working.
- `closed.v1` is emitted for a `closed` target with `outcome: 'lost'` (legacy projection) and
  `closed.v2` with `outcome: 'closed'`.

## R-16 — Drift and gates

- Base `6b6ca49826`. T001 re-runs:
  `git fetch origin && git log --oneline 6b6ca49826..origin/master -- packages/modules/crm packages/modules/quote_requests packages/modules/projects packages/admin-kit packages/admin-shell packages/contracts/src/{crm,quote-requests,projects,settings,admin-contributions,admin-actions}.ts`
  and records the result here.
- Spec number 203: `ls -d specs/203*` on `origin/master` printed nothing at plan time.
- Spike R-01: done and reverted (no file left).
- **T001 re-run (2026-12-08)** against `origin/master` `e1520f8937`: the drift command printed
  nothing (5 commits since the base, none in the listed paths); no rebase. `specs/203*` still free
  on `origin/master`. `pnpm run build:packages` exit 0.
- **T079 re-run (2026-12-10)** against `origin/master` `6f182daa57` (236 commits since the base): the
  drift command lists 205's quote conversion line consolidation (`quote_requests`), dependency
  updates, the admin-route guard refusal (`28d99dcae1`) and an MFA audit fix. Rebased (79 commits;
  conflicts only in `AGENTS.md`'s appendix and the 0.115.0 upgrade note, both sides kept, the
  translation re-pinned). 0.115.0 is still unreleased (`v0.114.0` is the last tag), so the note
  stays there. **Renumbered 203 → 209**: `specs/203*` on `origin/master` is now
  `203-request-scope-anonymous`; 204–208 are held by other work (master, open PRs, branches).
  The records above keep the number they were made under.
- **Review merge (2026-12-14)** against `origin/master` `a6fcb2ddaa` (217 commits since the last merge):
  merged, not rebased. Conflicts only in the 0.115.0 upgrade note (EN, PL, translation pin). The
  maintainer review places this feature in **0.116.0**, so its upgrade section moved to the
  0.116.0 page (anchors `after-0-116-0-crm-quote-led*`), the 0.115.0 page is master's, and the
  deprecations in `@endora-commerce/contracts` read *since 0.116.0*.
