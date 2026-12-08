# Data model: Quote-led CRM

All schema is `crm`'s, in **one** migration scaffolded with
`pnpm --filter backend run migration:new -- --module crm --name quote_led_mode`
(`specs/conventions/module-migrations.md` §1; no number is chosen by hand), registered by
`composer:generate`. No other module's migration. `quote_requests` and `projects` change no
schema.

## 1. Changed tables

### `crm_opportunities`

| Column | Type | Notes |
|---|---|---|
| `payer_organization_id` | `uuid null` | FK → `organizations(id)` (CRM already depends on `organizations`). Null on every opportunity not created in quote-led mode (FR-016). Index `crm_opportunities_payer_organization_id_index`. Declared in `merge.participates` (`organization-opportunities`, `re_point`) and moved by the existing participant. |
| `closed_kind` | check widened | `crm_opportunities_closed_kind_check`: `closed_kind is null or closed_kind in ('won','lost','closed')` |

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
| `organization_id` | `uuid not null` | FK `organizations`; the quote's buyer; tenant column; follows a branch change; merge `re_point` |
| `opportunity_id` | `uuid null` | FK `crm_opportunities(id) on delete set null`; **unique** where not null. CRM's delete Command (allowed only with the mode off, research R-10) sets `state = 'detached'` in the same transaction before the delete; the row is kept, so the quote never gets a second opportunity (FR-012) |
| `state` | `varchar(16) not null` | `pending` \| `created` \| `failed` \| `skipped` \| `abandoned` \| `detached` (check) |
| `skip_reason` | `varchar(32) null` | `no_currency` \| `already_linked` \| `field_rule` \| `mode_off` \| `attempts_exhausted` |
| `attempts` | `int not null default 0` | |
| `last_error_code` | `varchar(64) null` | |
| `last_error` | `text null` | message + stack (no quote content, `commercial-data.md`) |
| `first_failed_at` | `timestamptz null` | 24 h stop (research R-03) |
| `next_attempt_at` | `timestamptz null` | partial index `(next_attempt_at) where state in ('pending','failed')` |
| `shared_trigger_at` | `timestamptz null` | set once when `shared` fired (Q9) |
| `reconciled_at` | `timestamptz null` | index for the sweep's round-robin `(reconciled_at) where state = 'created'` |
| `created_at`, `updated_at` | `timestamptz` | |

Check: `state <> 'created' or opportunity_id is not null` (a `detached` row has lost its opportunity; any other non-created row never had one).

Invariants: one row per quote (FR-012); one quote per opportunity (unique `opportunity_id`);
`organization_id` = opportunity's `organization_id` while `created` (research R-09).

### `crm_quote_trigger_mappings` (`CrmQuoteTriggerMapping`, `@GlobalEntity`, like `crm_order_status_mappings`)

| Column | Type | Notes |
|---|---|---|
| `id` | `uuid` pk | |
| `trigger_code` | `varchar(64) not null` unique | a built-in or registered trigger (research R-06, FR-047) |
| `opportunity_status_code` | `varchar(64) not null` | by value; deleting a mapped stage is refused (`CRM_STATUS_IN_TRIGGER_MAPPING`, hole H-3) |
| `created_at`, `updated_at` | `timestamptz` | |

"Mapped to nothing" = no row (FR-040). Kept while the mode is off.

### `crm_quote_trigger_outcomes` (`CrmQuoteTriggerOutcome`, `@TransitivelyScoped` through the opportunity)

| Column | Type | Notes |
|---|---|---|
| `id` | `uuid` pk | |
| `opportunity_id` | `uuid not null` | FK `on delete cascade` |
| `quote_request_id` | `uuid not null` | |
| `trigger_code` | `varchar(64) not null` | |
| `target_status_code` | `varchar(64) null` | null when unmapped |
| `outcome` | `varchar(16) not null` | `applied` \| `unmapped` \| `ignored_closed` \| `skipped` |
| `detail` | `varchar(64) null` | refusal code for `skipped` (`CRM_INVALID_TRANSITION`, `CRM_TRANSITION_VETOED`) |
| `occurred_at` | `timestamptz not null` | index `(opportunity_id, occurred_at)` |

Shown in the CRM history tab (US3 scenario 8). An applied move is also a status-history row.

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

## 4. Migration (one file, in this order)

1. `alter table crm_opportunities add column payer_organization_id uuid null references organizations(id)`; index.
2. Drop and recreate the three check constraints (kind, closed_kind, cause) with the widened lists —
   on populated tables; the recreate validates existing rows, which all satisfy the wider list.
3. Status history: two columns + the trigger check (`not valid` then `validate constraint`, so a
   large table is not locked for the scan).
4. Create the four tables, their uniques, partial indexes and FKs.
5. `down()`: drop the tables and columns; restore the narrower checks **only if no row uses a new
   value** (else throw with a message naming the rows to move first).

`database-engineer` reviews: steps 2–3 lock behaviour; the unique-where-not-null; the partial
indexes the sweep uses; the FK `on delete set null` on `opportunity_id`.

## 5. Commands (all through `CommandBus.run`, audited)

| Command | Actor | Writes |
|---|---|---|
| `crm.quote_opportunity.claim` | system | insert pairing `pending` (`on conflict do nothing`) |
| `crm.opportunity.create` (existing, extended) | system | opportunity + link + pairing → `created` |
| `crm.quote_opportunity.record_failure` | system | pairing `failed`/`abandoned`/`skipped` |
| `crm.opportunity.follow_quote` | system | org, contact, payer, owner; pairing `organization_id`, `reconciled_at` |
| `crm.opportunity.transition` (existing) | system, cause `quote_trigger` | status, history (+ trigger columns), outcome row, `shared_trigger_at` |
| `crm.quote_trigger.record_outcome` | system | outcome row for unmapped / ignored / skipped |
| `crm.quote_trigger_mapping.set` | admin (`crm:configure`) | replaces the mapping set (validated, R-06) |
| `crm.workflow.seed_quote_led` | system | stages, mappings, edges, seed mark |

## 6. Response fields (additive, omitted when empty — FR-003)

- `OpportunityDetail`/`OpportunitySummary`/board card: `payerOrganization?: { id, name }`,
  `quoteRequest?: { id, businessId }` (only for an active quote's opportunity), `quoteLed?: true`.
- `GET /workflow`: unchanged; the trigger mapping has its own route (contracts/admin-api.md).
