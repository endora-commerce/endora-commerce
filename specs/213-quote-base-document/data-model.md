# Data model: base-document chain

One migration, in `packages/modules/quote_requests/src/migrations/`. No new table, no other module's
schema. Nothing under `packages/platform/src/migrations/`, so `platform-schema.ts` is not touched.

## 1. `quote_requests` — new columns

| Column | Type | Rule |
| --- | --- | --- |
| `base_quote_request_id` | `uuid null`, FK to `quote_requests(id)` `on delete set null` | set at insert, never updated by application code |
| `base_quote_on_share` | `varchar(16) null`, check `in ('close','keep_open')` | `null` when there is no base, when A was closed at creation, and for *Submit again* |
| `superseded_at` | `timestamptz null` | set with the status |

Checks: `quote_requests_base_not_self_check` (`base_quote_request_id <> id`);
`quote_requests_base_on_share_check`. There is **no** check tying the choice to a base: `set null` on a
deleted A would violate it and block the delete. The Command holds that rule.

Index: `quote_requests_base_idx on (base_quote_request_id, created_at desc) where base_quote_request_id is
not null`. It serves the derived list, the "has derived quotes" guard and the FK's own lookup.

Same Organization is not a database constraint. The create Command checks it under `for share` on A;
`change_parties` refuses to break it (research R-05, Q-B); the merge moves both rows.

## 2. Status

`quote_requests_status_check` gains `Superseded`. `QuoteRequestStatus` in the entity and in contracts too.

```text
Created from admin ─┐
Pending ────────────┼── share of a derived quote, choice = close ──> Superseded (final)
Approved ───────────┘        (refused when Approved was not confirmed;
                              link only when an order already names A)
```

Writing it sets `superseded_at`, clears `awaiting_customer_revision_acceptance` and adds 1 to `version`.
No transition leaves it.

## 3. `quote_request_events`

`qre_event_type_check` gains `superseded`, on A, written by `quote_request.supersede`:

```json
{ "type": "superseded", "supersededByRfqId": "<B>" }
```

B's `created` event gains `baseRfqId` for an operator's derivation. *Submit again* keeps its
`sourceRfqId`; readers use the column, not the payload, to find the base.

The entry "quote B created based on this quote" is **not stored** (research R-04). It is projected from
the rows whose `base_quote_request_id` is A:

| Reader | Shown when | Dated | Suppressed when |
| --- | --- | --- | --- |
| administrator | B is readable | `B.created_at` | — |
| customer | B is readable, which includes shared | later of `coalesce(B.shared_at, B.created_at)` and A's own first visible moment | A's `superseded` entry names the same B (FR-058) |

For an out-of-reach B the administrator's history adds **no** entry; the notice on the screen covers it
(FR-014: "told only that a related quote exists"). This keeps the count of unreadable quotes out of the
history.

## 4. Migration

Scaffold: `pnpm --filter backend run migration:new -- --module quote_requests --name base_quote_chain`,
then `composer:generate`. Model: 209's `crm_quote_led_mode`.

`up()`:
1. `set local lock_timeout = '3s'`.
2. `create temporary table … on commit drop` holding the pairs of `recorded` and `picked` below.
3. Add the three columns, the FK, the two checks, the index.
4. Drop and re-add `quote_requests_status_check` and `qre_event_type_check`, validated.
5. Apply the pairs by primary key. The statement shows search and update together; its search is step 2:

```sql
with recorded as (
  select e.quote_request_id, e.event_type, e.created_at, e.id,
         case when e.payload ->> 'sourceRfqId'
                   ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              then (e.payload ->> 'sourceRfqId')::uuid end as source_id
    from quote_request_events e
   where e.event_type in ('created', 're-submitted')
), picked as (
  select distinct on (r.quote_request_id) r.quote_request_id, s.id as source_id, s.organization_id
    from recorded r
    join quote_requests s on s.id = r.source_id
   where s.id <> r.quote_request_id
   order by r.quote_request_id, (r.event_type = 're-submitted') desc, r.created_at, r.id
)
update quote_requests q
   set base_quote_request_id = p.source_id
  from picked p
 where q.id = p.quote_request_id
   and q.organization_id = p.organization_id
   and q.base_quote_request_id is null;
```

A missing source, a missing or malformed payload, another Organization and a second run all change
nothing. `version` and `updated_at` are not written: nobody edited these quotes, and both are in the customer's reply.
Expiry is not affected either way: it counts from the latest history row, and the backfill writes none.

`down()`: first count rows with status `Superseded` and events of type `superseded`; throw naming both
counts before any change. Then drop index, checks and columns and restore the narrower checks. The links
are lost on `down()`; the doc comment says so.

Order matters: the event scan runs before the exclusive locks, and every `alter` precedes the `update`.

## 5. Commands

| Command | Object | Writes | Audit state |
| --- | --- | --- | --- |
| `quote_request.create_on_behalf` (extended) | B | link and choice with the insert | `baseQuoteRequestId`, `baseQuoteOnShare` |
| `quote_request.resubmit` (extended) | B | link, when A is of the same Organization | `baseQuoteRequestId` |
| `quote_request.set_base_quote_choice` (new) | B | choice, version | the code before and after |
| `quote_request.share` (extended) | B | as today; runs the next one | as today |
| `quote_request.supersede` (new, child of share) | A | status, `superseded_at`, flag, version, event | status before and after, `supersededByQuoteRequestId` |
| `quote_request.change_parties` (guard) | either | — | — |

Ids, codes and dates only (`specs/conventions/audit-state.md` §1). Each new Command gets a sentinel test.

## 6. Domain events (in-process, after commit)

| Event | Change |
| --- | --- |
| `rfq.created_by_admin.v1` | optional `baseQuoteRequestId` |
| `rfq.superseded.v1` (new) | `rfqId` (A), `supersededByRfqId` (B), `organizationId`; not registered with webhooks |
| `rfq.resubmitted.v1` | unchanged, already names its source |
| `rfq.created.v1` | unchanged |

## 7. Not stored

The Project link outcome (research R-10), the default choice (a function), any count of derived quotes,
and the base id on `QuoteRequestRecord`: FR-042 asks for the event only, and the port has no reader to
judge visibility for.
