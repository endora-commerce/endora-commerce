# Data model: base-document chain

Two migrations. The schema of the chain is one, in `packages/modules/quote_requests/src/migrations/` (§4). The
other is `orders`' own, `20261223T082202_orders_source_quote_request_index`: a partial index
`orders_source_quote_request_id_index` on `orders ("source_quote_request_id") where … is not null`, so the count of
Orders naming a quote, which placement and `lockForSupersession` take under `orders`' advisory lock, reads by index
instead of scanning every order (block B review). It sets the same `lock_timeout` of three seconds. No new table.
Nothing under `packages/platform/src/migrations/`, so `platform-schema.ts` is not touched.

## 1. `quote_requests` — new columns

| Column | Type | Rule |
| --- | --- | --- |
| `base_quote_request_id` | `uuid null`, FK to `quote_requests(id)` `on delete set null` | set at insert, never updated by application code |
| `base_quote_on_share` | `varchar(16) null`, check `in ('close','keep_open')` | Until the share, the draft's choice; `null` when there is no base, when A was closed at creation, and for *Submit again*. From the share on, what the share did: `close` it closed A, `keep_open` it left an open, reachable A of the same Organization open, `null` otherwise (fix round 3) |
| `superseded_at` | `timestamptz null` | set with the status |

Checks: `quote_requests_base_not_self_check` (`base_quote_request_id <> id`);
`quote_requests_base_on_share_check`. There is **no** check tying the choice to a base: `set null` on a
deleted A would violate it and block the delete. The Command holds that rule.

Index: `quote_requests_base_idx on (base_quote_request_id, created_at desc) where base_quote_request_id is
not null`. It serves the derived list, the "has derived quotes" guard and the FK's own lookup.

Same Organization is not a database constraint. The create Command checks it under `for share` on A;
`change_parties` refuses to break it for either quote (research R-05); the merge moves both rows.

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

`up()`, in this order:
1. `set local lock_timeout = '3s'`. A timeout fails the migration and changes nothing: run it again when the
   table is quiet. The upgrade note says so.
2. Note the start, then **search**, under ordinary read locks:

```sql
create temporary table base_quote_scan on commit drop as select clock_timestamp() as started_at;

create temporary table base_quote_pairs on commit drop as
with recorded as (
  select e.quote_request_id, e.event_type, e.created_at, e.id,
         case when e.payload ->> 'sourceRfqId'
                   ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              then (e.payload ->> 'sourceRfqId')::uuid end as source_id
    from quote_request_events e
   where e.event_type in ('created', 're-submitted')
)
select distinct on (r.quote_request_id) r.quote_request_id, s.id as source_id
  from recorded r
  join quote_requests q on q.id = r.quote_request_id
  join quote_requests s on s.id = r.source_id and s.organization_id = q.organization_id
 where s.id <> q.id
 order by r.quote_request_id, (r.event_type = 're-submitted') desc, r.created_at, r.id;
```

3. `alter table quote_requests` **first**: the three columns, the FK, the two new checks, and
   `quote_requests_status_check` dropped and re-added `not valid`. Then the index.
4. `alter table quote_request_events`: `qre_event_type_check` dropped and re-added `not valid`.
5. **Apply** from the temporary table, with no read of `quote_request_events`:

```sql
update quote_requests q
   set base_quote_request_id = p.source_id
  from base_quote_pairs p
 where q.id = p.quote_request_id
   and q.base_quote_request_id is null
   and exists (select 1 from quote_requests s
                where s.id = p.source_id and s.organization_id = q.organization_id);
```

6. **Second pass**, for quotes written between the search and the lock: the same `recorded` search, limited to
   the events of quotes with `base_quote_request_id is null` and `created_at >= started_at - interval '1 day'`,
   joined by `quote_request_id` (`qre_rfq_created_idx`), then the same update. The day covers a transaction that
   was already open when the search began and a clock difference between application and database; a row
   seen twice changes nothing.

**Why the second pass is complete.** A submission writes its quote and its event in one transaction, the quote
first. Once step 3 holds `quote_requests`, every such transaction has ended or is waiting. The migration runs under
`read committed`, so step 6 sees all that ended. Both sides take the two tables in the same order, so they do not
deadlock.

**Why `not valid`.** Each widened check accepts everything the old, validated one accepted, so no stored row can
break it. Validating would scan both tables under `access exclusive` to prove that. PostgreSQL still enforces a
`not valid` check on every new or changed row. **It is validated nowhere**: in this migration `validate
constraint` would scan under the same lock, and nothing in the platform reads the flag. A later migration of
the module may validate it; none is owed. 209 ruled against leaving a `not valid` constraint behind for its own
tables; this is a deliberate difference, since `quote_request_events` grows with every action on a quote.
`quote_requests` is still read under the lock, for the new checks, the index and step 6; the events table is
read only through its index.

**Rows written by the previous release after the migration.** They would carry no link, and that release cannot
read a *Superseded* quote either. Running the two releases side by side is not supported: the upgrade note says to
stop every API and worker process of the previous release before migrating, as those of 0.109.0 to 0.111.0 and
0.114.0 do (T050). There is no repair command.

A missing source, a missing or malformed payload, another Organization and a second run of the backfill all change
nothing. `version` and `updated_at` are not written: nobody edited these quotes, and both are in the customer's
reply. Expiry is not affected either way: it counts from the latest history row, and the backfill writes none.

`down()`: first count rows with status `Superseded` and events of type `superseded`; throw naming both
counts before any change. Then drop index, checks and columns and restore the narrower checks, validated. The
links are lost on `down()`; the doc comment says so.

Order matters: the event scan runs before the exclusive locks, and every `alter` precedes the updates.

## 5. Commands

| Command | Object | Writes | Audit state |
| --- | --- | --- | --- |
| `quote_request.create_on_behalf` (extended) | B | link and choice with the insert | `baseQuoteRequestId`, `baseQuoteOnShare` |
| `quote_request.resubmit` (extended) | B | link, when A is of the same Organization | `baseQuoteRequestId` |
| `quote_request.set_base_quote_choice` (new) | B | choice, version | the code before and after |
| `quote_request.share` (extended) | B | as today; runs the next one | as today |
| `quote_request.supersede` (new, child of share) | A | status, `superseded_at`, flag, version, event | status before and after, `supersededByQuoteRequestId` |
| `quote_request.change_parties` (guard) | either | — | — |

Ids, codes and dates only (`specs/conventions/audit-state.md` §1). Each new Command gets a sentinel test,
and `QUOTE_REQUEST_AUDIT_KEYS` gains the new keys. None of them is reversible (research R-06).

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
