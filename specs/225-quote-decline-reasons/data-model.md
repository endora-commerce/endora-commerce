# Data model

## 1. `quote_decline_reasons` — new (PR 1)

Platform-wide (`@GlobalEntity`), owned by `quote_requests`.

| Column | Type | Rule |
| --- | --- | --- |
| `id` | uuid | primary key |
| `code` | text | unique, `^[a-z0-9_]{1,64}$`, set once |
| `default_name` | varchar(120) | not blank |
| `name` | jsonb | names per language, default `{}`; each 1–120 |
| `position` | int | last + 10 |
| `archived_at` | timestamptz null | null = active |
| `created_at`, `updated_at` | timestamptz | |

Indexes: unique `(code)`; unique `(lower(default_name))`. The migration inserts no row (FR-004).

## 2. `quote_requests` — new columns

| Column | PR | Type | Meaning |
| --- | --- | --- | --- |
| `decline_reason_id` | 1 | uuid null, FK → `quote_decline_reasons` `on delete restrict` | the reason of a decline or cancel |
| `canceled_by` | 1 | varchar(16) null, check `customer` or `admin` | who closed it; null = not cancelled, or not recorded (DR-18) |
| `change_requested_at` | 2 | timestamptz null | the latest unanswered change request |
| `change_request_number` | 2 | int not null default 0, check `>= 0` | how many there have been |

Existing `cancellation_reason` stays the comment.

The foreign key and both checks are added `not valid`: every row is written after them or from the scan, and a validating scan of a
busy table buys nothing.

**Being changed** = `change_requested_at is not null and status in ('Pending', 'Created from admin')`.

After an order completes a declined quote, `decline_reason_id` and `canceled_by` stay: history names the
reason, and the reason stays in use. Replies show them only while the status is *Canceled*.

Indexes, all partial, created after both backfill passes (§5):

| Index | PR | On | Where | For |
| --- | --- | --- | --- | --- |
| `quote_requests_decline_reason_idx` | 1 | `(decline_reason_id)` | not null | in-use check, reason filter, FK |
| `quote_requests_canceled_at_idx` | 1 | `(canceled_at, decline_reason_id, canceled_by)` | `status = 'Canceled' and shared_with_customer` | the report, and the list's period filter **for shared *Canceled* quotes** only |
| `quote_requests_being_changed_idx` | 2 | `(updated_at)` | `change_requested_at is not null and status in ('Pending','Created from admin')` | *being changed* filter |

The canceled index does not serve the period filter over `expired_at` or `superseded_at`, nor over unshared cancelled drafts. T048 measures
those cases with a selective period and adds an index only if its threshold is passed (R-11).

## 3. `quote_request_events` (PR 2)

`qre_event_type_check` gains `change-requested`, `not valid`. Payloads:

| Event | New keys |
| --- | --- |
| `canceled`, `customer-rejected-revision` | `declineReasonCode` when there is one |
| `change-requested` | `note` (the comment), `revisionNumber`, `changeRequestNumber` |

`note` is already a customer-readable payload key (`customer-projection.ts`). `declineReasonCode` joins the
allow-list; the reply replaces it with `declineReason`.

## 4. `crm_quote_change_outcomes` — new (PR 7)

Outcomes of the two triggers that may repeat. `@TransitivelyScoped('CrmOpportunity')`, owned by `crm`.
**`crm_quote_trigger_outcomes` and its unique index do not change**, so old and new code run side by side (R-13).

| Column | Type | Rule |
| --- | --- | --- |
| `id` | uuid | primary key |
| `opportunity_id` | uuid, FK as in `crm_quote_trigger_outcomes` | |
| `quote_request_id` | uuid | |
| `trigger_code` | varchar(64) | check: `change_requested` or `change_answered` |
| `occurrence` | int | the quote's change request number, check `>= 1` |
| `target_status_code`, `outcome`, `detail`, `occurred_at` | as in `crm_quote_trigger_outcomes` | |

Indexes: unique `(opportunity_id, trigger_code, occurrence) where outcome <> 'skipped'`; `(opportunity_id, occurred_at)`.

## 5. Backfill of `canceled_by` (PR 1)

One rule, *closer of a `canceled` event*, for the migration, the repair SQL and the read port (DR-18):

1. the payload's `canceledBy`, when it is `customer` or `admin`;
2. else `admin` when the event has an administrator actor, `customer` when it has a customer actor;
3. else null. An event that names nobody records nobody.

Steps:

1. `lock_timeout` 3 s. Remember the start time.
2. First pass, scan: into a temporary table, for each quote with status *Canceled*, its **latest** `canceled` event and that event's closer.
3. `alter table`: columns; foreign key and check `not valid`.
4. Update from the temporary table where the closer is not null. `version` and `updated_at` are not written.
5. Second pass: the same update for quotes with `status = 'Canceled' and canceled_by is null and canceled_at >= <start> - interval '1 day'`, reading
   their events through `qre_rfq_created_idx`. It selects by the moment of cancelling, not of creating, because an old quote may be cancelled during the scan.
6. The partial indexes of §2.
7. Quotes without a closer keep null.

`cancellation_reason` is not touched and no reason is assigned (FR-024). No process stop is needed: the columns are additive. What a process of the previous
release still writes is read correctly by the port's event fallback and is put right for the filters by the repair SQL.

### Repair SQL

For a deployment in which the previous release ran after the migration (a rolling deploy, or a code rollback). Safe to run again; it changes
only rows that need it. The upgrade note and T063/T026 carry it. Run it when only the new release is running.

```sql
-- 1. Who closed it (from PR 1)
update quote_requests q set canceled_by = c.closer
from (
  select distinct on (e.quote_request_id) e.quote_request_id,
    case when e.payload->>'canceledBy' in ('customer', 'admin') then e.payload->>'canceledBy'
         when e.actor_admin_user_id is not null then 'admin'
         when e.actor_customer_account_id is not null then 'customer' end as closer
  from quote_request_events e join quote_requests x on x.id = e.quote_request_id
  where e.event_type = 'canceled' and x.status = 'Canceled' and x.canceled_by is null
  order by e.quote_request_id, e.created_at desc, e.id desc
) c
where q.id = c.quote_request_id and c.closer is not null and q.canceled_by is null and q.status = 'Canceled';

-- 2. A revision by the previous release did not end the change request (from PR 2)
update quote_requests set change_requested_at = null
where change_requested_at is not null and awaiting_customer_revision_acceptance
  and status in ('Pending', 'Created from admin');
```

The second statement is exact: a change request sets the awaiting flag to false, and only an answer sets it to true. A keep-open share made by the previous release leaves
the older quote being changed; the operator answers it by a revision. That is the same state as after a share by somebody who may not see it.

## 6. `down()`

Refuses, naming the counts, while a reason is stored (PR 1), a `change-requested` event or a number above 0
exists (PR 2), or a row of `crm_quote_change_outcomes` exists (PR 7). Otherwise it drops what the migration added. The event type check is
restored **`not valid`** and to the list as it was before PR 2, which includes `superseded`.

## 7. State of an open quote

```text
awaiting ──request-change──▶ being changed ──revision, or a keep-open share by someone who may see it──▶ awaiting
   │                              │
   ├─accept─▶ Approved            ├─ accept: refused
   ├─decline─▶ Canceled           ├─ decline, operator cancel ─▶ Canceled
   └─expiry─▶ Expired             ├─ approve (Pending only) ─▶ Approved
                                  ├─ expiry ─▶ Expired
                                  └─ share that closes it ─▶ Superseded
```
