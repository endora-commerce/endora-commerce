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
| `canceled_by` | 1 | varchar(16) null, check `customer` or `admin` | who closed it; null = not cancelled, or not recorded |
| `change_requested_at` | 2 | timestamptz null | the latest unanswered change request |
| `change_request_number` | 2 | int not null default 0, check `>= 0` | how many there have been |

Existing `cancellation_reason` stays the comment.

**Being changed** = `change_requested_at is not null and status in ('Pending', 'Created from admin')`.

After an order completes a declined quote, `decline_reason_id` and `canceled_by` stay: history names the
reason, and the reason stays in use. Replies show them only while the status is *Canceled*.

Indexes, all partial:

| Index | PR | On | Where | For |
| --- | --- | --- | --- | --- |
| `quote_requests_decline_reason_idx` | 1 | `(decline_reason_id)` | not null | in-use check, reason filter, FK |
| `quote_requests_canceled_at_idx` | 1 | `(canceled_at, decline_reason_id, canceled_by)` | `status = 'Canceled' and shared_with_customer` | report, period filter |
| `quote_requests_being_changed_idx` | 2 | `(updated_at)` | `change_requested_at is not null and status in ('Pending','Created from admin')` | *being changed* filter |

## 3. `quote_request_events` (PR 2)

`qre_event_type_check` gains `change-requested`, `not valid`. Payloads:

| Event | New keys |
| --- | --- |
| `canceled`, `customer-rejected-revision` | `declineReasonCode` when there is one |
| `change-requested` | `note` (the comment), `revisionNumber`, `changeRequestNumber` |

`note` is already a customer-readable payload key (`customer-projection.ts`). `declineReasonCode` joins the
allow-list; the reply replaces it with `declineReason`.

## 4. `crm_quote_trigger_outcomes` (PR 7)

`occurrence int not null default 0`. The unique partial index becomes
`(opportunity_id, trigger_code, occurrence) where outcome <> 'skipped'`. The old index is dropped after the new one exists.

## 5. Backfill of `canceled_by` (PR 1)

1. `lock_timeout` 3 s.
2. Into a temporary table: for each quote with status *Canceled*, its **latest** `canceled` event; the payload's
   `canceledBy` when it is one of the two values, else `customer` if the event has a customer actor, else `admin`.
3. `alter table`: columns, foreign key, check.
4. Update from the temporary table. `version` and `updated_at` are not written.
5. Second pass for quotes cancelled between 2 and 3, through `qre_rfq_created_idx`.
6. Quotes without such an event keep null.

`cancellation_reason` is not touched and no reason is assigned (FR-024). Processes of the previous release must be
stopped before migrating, as 219 required; a cancellation one of them still writes is read through the event fallback.

## 6. `down()`

Refuses, naming the counts, while a reason is stored (PR 1), a `change-requested` event or a number above 0
exists (PR 2), or an outcome with an occurrence above 0 exists (PR 7). Otherwise it restores the previous
checks and indexes and drops the columns.

## 7. State of an open quote

```text
awaiting ──request-change──▶ being changed ──revision, or share of a quote that keeps it open──▶ awaiting
   │                              │
   ├─accept─▶ Approved            ├─ accept: refused
   ├─decline─▶ Canceled           ├─ decline, operator cancel ─▶ Canceled
   └─expiry─▶ Expired             ├─ approve (Pending only) ─▶ Approved
                                  ├─ expiry ─▶ Expired
                                  └─ share that closes it ─▶ Superseded
```
