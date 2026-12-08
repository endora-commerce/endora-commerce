# Data model: Quote-led CRM

All schema is `crm`'s, in **two** migrations scaffolded with
`pnpm --filter backend run migration:new -- --module crm --name <slug>`
(`specs/conventions/module-migrations.md` §1; no number is chosen by hand), registered by
`composer:generate`. No other module's migration. `quote_requests` and `projects` change no
schema. Revised after the `database-engineer` review of 2026-12-08 (§4).

## 1. Changed tables

### `crm_opportunities`

| Column | Type | Notes |
|---|---|---|
| `payer_organization_id` | `uuid null` | FK → `organizations(id)` **`on delete restrict`** (explicit; Organizations are archived, never deleted, and a merge re-points first). Partial index `crm_opportunities_payer_organization_id_index … where payer_organization_id is not null`. Null on every opportunity not created in quote-led mode (FR-016). Declared in `merge.participates` (`organization-opportunities`, `re_point`) and moved by the existing participant. |
| `closed_kind` | check widened | `crm_opportunities_closed_kind_check`: `closed_kind is null or closed_kind in ('won','lost','closed')` |
| `source`, link `link_source` | **unchanged** | checked: a quote's opportunity keeps `source = 'quote_request'` and link source `auto` / `quote_conversion`; neither `crm_opportunities_source_check` nor `crm_opportunity_links_link_source_check` needs widening |

Entity: `CrmOpportunity.payerOrganizationId: string | null`, `closedKind: 'won' | 'lost' | 'closed' | null`.

### `crm_opportunity_statuses`

`crm_opportunity_statuses_kind_check`: `kind in ('open','won','lost','closed')`. Entity type
`CrmOpportunityStatusKind` becomes `OpportunityStageKind` from contracts.

### `crm_opportunity_status_history`

| Column | Type | Notes |
|---|---|---|
| `cause` | check widened | `cause in ('manual','order_status','system','created','quote_trigger')` |
| `cause_quote_request_id` | `uuid null` | set when `cause = 'quote_trigger'` (by value, no FK — QR owns it) |
| `cause_trigger` | `varchar(64) null` | the trigger code (FR-044 hook for a later reason dictionary) |

Check `crm_opportunity_status_history_trigger_check`: `(cause = 'quote_trigger') = (cause_trigger is not null)`.

## 2. New tables

### `crm_quote_opportunities` — the pairing (`CrmQuoteOpportunity`, `@OrgScoped`)

| Column | Type | Notes |
|---|---|---|
| `id` | `uuid` pk | |
| `quote_request_id` | `uuid not null` | **unique** `crm_quote_opportunities_quote_request_unique`; by value |
| `quote_business_id` | `varchar(64) not null` | the quote's number, immutable — shown on board cards without a port call |
| `organization_id` | `uuid not null` | FK `organizations` `on delete restrict`; the quote's buyer; tenant column; follows a branch change; merge `re_point`; index `(organization_id)` |
| `opportunity_id` | `uuid null` | FK `crm_opportunities(id) on delete set null`; **plain unique** `crm_quote_opportunities_opportunity_unique` (Postgres allows many nulls) |
| `state` | `varchar(16) not null` | check `state in ('pending','created','failed','skipped','abandoned','detached')` |
| `skip_reason` | `varchar(32) null` | check `skip_reason in ('no_currency','already_linked','field_rule','mode_off','attempts_exhausted')` |
| `attempts` | `int not null default 0` | check `attempts >= 0` |
| `last_error_code` | `varchar(64) null` | never returned by a route |
| `last_error` | `varchar(4000) null` | capped; never returned by a route; nulled on `created`, and 90 days after a terminal state (research R-03). The log keeps the full error. |
| `first_failed_at` | `timestamptz null` | 24 h stop (research R-03) |
| `next_attempt_at` | `timestamptz null` | partial index `(next_attempt_at) where state in ('pending','failed')` |
| `shared_trigger_at` | `timestamptz null` | set once when `shared` fired (Q9) |
| `reconciled_at` | `timestamptz null` | partial index `(reconciled_at nulls first) where state = 'created'` |
| `created_at`, `updated_at` | `timestamptz` | |

Checks:
- `state <> 'created' or opportunity_id is not null`;
- `state not in ('pending','failed') or next_attempt_at is not null`;
- `(state in ('skipped','abandoned')) = (skip_reason is not null)` (`abandoned` carries
  `mode_off` or `attempts_exhausted`).

**Deleting a paired opportunity.** Allowed only with the mode off (research R-10, A-5). CRM's
delete Command sets the row to `detached` **in the same transaction, before** the delete; the FK's
`set null` then empties `opportunity_id` and the first check still holds. Nothing else deletes an
opportunity, so the check relies on that ordering, and the Command's test proves it. The row is
kept, so the quote never gets a second opportunity (FR-012).

Invariants: one row per quote (FR-012); one quote per opportunity; `organization_id` = the
opportunity's `organization_id` while `created` (research R-09). The creation writes the
opportunity, its link and the row's `created` state in **one** transaction (one Command).

### `crm_quote_trigger_mappings` (`CrmQuoteTriggerMapping`, `@GlobalEntity`, like `crm_order_status_mappings`)

| Column | Type | Notes |
|---|---|---|
| `id` | `uuid` pk | |
| `trigger_code` | `varchar(64) not null` unique | check `trigger_code ~ '^[a-z][a-z0-9_]{0,63}$'`; a built-in or registered trigger (FR-047) |
| `opportunity_status_code` | `varchar(64) not null` | FK → `crm_opportunity_statuses(code)` **`on delete restrict`** |
| `created_at`, `updated_at` | `timestamptz` | |

Deleting a mapped stage is refused by the service first (`CRM_STATUS_IN_TRIGGER_MAPPING`, A-2); the
FK is the backstop. **Stricter than the order-status mapping on purpose**: `deleteStatus` keeps
cascading order-status mapping rows (FR-003) and must delete the stage's transitions and
order-status mappings **after** the trigger-mapping check. "Mapped to nothing" = no row (FR-040).
Kept while the mode is off.

### `crm_quote_trigger_outcomes` (`CrmQuoteTriggerOutcome`, `@TransitivelyScoped` through the opportunity)

| Column | Type | Notes |
|---|---|---|
| `id` | `uuid` pk | |
| `opportunity_id` | `uuid not null` | FK `on delete cascade` |
| `quote_request_id` | `uuid not null` | |
| `trigger_code` | `varchar(64) not null` | |
| `target_status_code` | `varchar(64) null` | null when unmapped |
| `outcome` | `varchar(16) not null` | check `outcome in ('applied','unmapped','ignored_closed','skipped')` |
| `detail` | `varchar(64) null` | refusal code; check `(outcome = 'skipped') = (detail is not null)` |
| `occurred_at` | `timestamptz not null` | index `(opportunity_id, occurred_at)`; unique `(opportunity_id, trigger_code)` where `outcome <> 'skipped'` (the catch-up's "already handled" test) |

Retention: lives as long as its opportunity (history, US3 scenario 8). At most one row per trigger
per opportunity beyond retries of `skipped`, so it grows with quotes, not with time.

### `crm_seed_marks` (`CrmSeedMark`, `@GlobalEntity`)

| Column | Type | Notes |
|---|---|---|
| `key` | `varchar(64)` pk | `quote_led_defaults` |
| `applied_at` | `timestamptz not null` | |
| `summary` | `jsonb not null` | codes seeded, codes recognised, kind mismatches, mappings and edges added |

## 3. Pure state (no table)

- **Quote-led mode** — `crm.quote_led_mode` (settings store).
- **Quote's opportunity** — a `crm_quote_opportunities` row in state `created`. *Active* when the
  mode is on. Read by: refusals (R-10), triggers (R-06), `OpportunityRecord.quoteRequestId` (R-12),
  links (R-13).
- **Trigger registry** — in memory, `quoteTriggerRegistry` (contribution seam, ungated, like the
  guard registry): built-ins registered by CRM, others pushed from a contribution-only boot hook.

## 4. Migrations (database-engineer review, 2026-12-08)

MikroORM runs a migration's `up()` in one transaction, so a constraint dropped and re-added
**valid** keeps `ACCESS EXCLUSIVE` through the whole validation scan. Hence two files.

**Migration 1 — `crm_quote_led_mode` (transactional).**
1. `set local lock_timeout = '3s'` first: a busy table fails the migration fast instead of
   queueing every reader behind it.
2. `alter table crm_opportunities add column payer_organization_id … on delete restrict`; the
   partial index.
3. For each widened check — `crm_opportunities_closed_kind_check`,
   `crm_opportunity_statuses_kind_check`, `crm_opportunity_status_history_cause_check`:
   `drop constraint` then `add constraint … check (…) not valid`. Status history: the two columns
   and `crm_opportunity_status_history_trigger_check … not valid`.
4. Create the four tables with their checks, uniques, partial indexes and FKs (new and empty, so
   their constraints are created valid).
5. `down()`: **first** `await this.execute(...)` counting rows that use a new value (`kind`,
   `closed_kind`, `cause` = the new members; any pairing row); throw naming the counts before any
   `addSql`. Then drop the tables and columns and restore the narrower checks. State in the
   tables is lost on `down()` (documented in the migration's doc comment).

**Migration 2 — `crm_quote_led_mode_validate` (non-transactional: the class overrides
`isTransactional()` to `false`).** `alter table … validate constraint …` for the four `not valid`
constraints. `VALIDATE` takes `SHARE UPDATE EXCLUSIVE`, so reads and writes continue during the
scan. Its `down()` is a no-op.

**Seeding is never a migration** (research R-05): it runs as a Command on the settings change and
in the sweep, inserts `on conflict do nothing` under `pg_advisory_xact_lock`.

## 5. Commands (all through `CommandBus.run`, audited)

| Command | Actor | Writes |
|---|---|---|
| `crm.quote_opportunity.claim` | system | insert pairing `pending` (`on conflict do nothing`) |
| `crm.opportunity.create` (existing, extended) | system | opportunity + link + pairing → `created`, one transaction |
| `crm.quote_opportunity.record_failure` | system | pairing `failed`/`abandoned`/`skipped` |
| `crm.opportunity.follow_quote` | system | org, contact, payer, owner; pairing `organization_id`, `reconciled_at` |
| `crm.opportunity.transition` (existing) | system, cause `quote_trigger` | status, history (+ trigger columns), outcome row, `shared_trigger_at` |
| `crm.quote_trigger.record_outcome` | system | outcome row for unmapped / ignored / skipped |
| `crm.quote_trigger_mapping.set` | admin (`crm:configure`) | replaces the mapping set (validated, R-06) |
| `crm.workflow.seed_quote_led` | system | stages, mappings, edges, seed mark |
| `crm.opportunity.delete` (existing, extended) | admin, mode off only for a pair | pairing → `detached`, then the delete |

## 6. Response fields (additive, omitted when empty — FR-003)

- `OpportunityDetail`/`OpportunitySummary`/board card: `payerOrganization?: { id, name }`,
  `quoteRequest?: { id, businessId }` (only for an active quote's opportunity), `quoteLed?: true`.
- `GET /workflow`: unchanged; the trigger mapping has its own route (contracts/admin-api.md).
- No payload ever carries `last_error` / `last_error_code`.
