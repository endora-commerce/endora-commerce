# Data model: Quote request parties and the document currency

All of it belongs to the module `quote_requests` (`packages/modules/quote_requests/`). No other
module gains a table or a column. Decisions are in [research.md](research.md) (R-n).

## 1. `quote_requests` (existing table) — new and re-read columns

| Column | Type | Null | Meaning | Written by |
|---|---|---|---|---|
| `organization_id` (existing) | uuid | no | **Branch**: the Organization that buys | create; `change_parties` (unshared only); merge |
| `customer_account_id` (existing) | uuid | no | **Contact**: the quote's platform recipient | create; `change_parties` |
| `payer_organization_id` (new) | uuid | yes | **Payer**. `null` only in the R3-2 and FR-016 cases: several links and nobody picked | create (route, command port, customer paths); `change_parties`; `fill_parties`; merge (FR-015) |
| `payer_fixed_at` (new) | timestamptz | yes | When the payer was frozen: at the share, or at the first operator response. `null` = open (research R-03) | `share`; `modify` / `approve` (first response); migration |
| `currency` (new) | char(3) | no | Document currency, from the raised-on channel's default currency. Never changes | create; migration backfill |

**Foreign key for `payer_organization_id`**:
- `organization_id`'s existing treatment applies: `organizations` is a declared dependency.
- Task T009 copies whatever constraint `organization_id` has, so delete and merge behave alike.

**Index**:
- New: `quote_requests_payer_organization_id_index`, for the payer filter (FR-005).
- `currency` gets no index. It is low-cardinality and is filtered together with other
  predicates.

### Invariants

- **I-1**: `currency` equals the currency of every line of the quote. A line write in another
  currency is refused. This is a guard that must never fire.
- **I-2**: when `payer_fixed_at is not null` and the payer is set, no write changes
  `payer_organization_id` except an Organization merge.
- **I-3**: when the payer is `null`, `fill_parties` and `change_parties` may set it **once**
  from the current candidates, and that write sets nothing else. If the row is open and
  shared, the later freeze still applies.
- **I-4**: when `shared_with_customer = false`, `payer_fixed_at` is `null`. A draft is never
  frozen.
- **I-5**: the customer reads the payer only when `payer_fixed_at is not null and
  payer_organization_id is not null`. The PDF leaves the payer out only for a shared, open
  row. An operator draft's PDF preview prints it.
- **I-6**: `organization_id` changes only while `shared_with_customer = false`. The new branch's
  candidates must include the stored payer, and it must be assigned to `sales_channel_id`.

### Regimes (derived; research R-03)

```text
                     share / first response (payer checked)
   open (fixed_at null) ───────────────────────────────────▶ fixed
     │  payer null + several links                              │
     ▼                                                          │
   to-be-picked ──pick (required before share/first response)──┘
   old fixed row with null payer ──fill once──▶ fixed (payer set)
```

## 2. `quote_request_events.type` (existing check `qre_event_type_check`)

Two values are added:
- `parties-changed`: a `change_parties` write that changes contact, branch or a set payer.
  The payload is `{ contact?, branch?, payer? }`, each `{ before, after }` as ids.
- `parties-filled`: a write that only fills an empty payer. That is the one-time CLI fill
  (`fill_parties`) or an operator's fill through `change_parties`. The payload is
  `{ payer: { before: null, after } }`. If a `change_parties` body fills the payer and also
  changes the contact or branch, one `parties-changed` event is written.

Both are shown in the admin history (`RfqHistory.tsx`).
- The customer projection shows `parties-changed` **only** as a contact change on a shared
  quote, worded "contact person changed". It never shows `parties-filled`.
- This is hole 5, confirmed by the owner: the customer history shows it, without names
  (FR-009a).

## 3. Migration `<stamp>_quote_requests_quote_request_parties.ts` (one, own table)

1. `alter table quote_requests add column payer_organization_id uuid null, add column
   payer_fixed_at timestamptz null, add column currency char(3) null`.
2. **Backfill `currency`**:
   - the first line's `line_currency`, by `position`;
   - else the row's channel's default currency;
   - else the default channel's currency. `sales_channels` is a declared dependency, so this
     read is allowed (R1). At most one channel is the system default (partial unique index
     `sales_channels_one_system_default`), so `limit 1` picks no arbitrary row;
   - else the module's legacy line currency `PLN` (`LEGACY_LINE_CURRENCY`, frozen in the
     migration): a row with no line on an instance with no channel at all. Decision (block 1
     review, item 2): the tier stays rather than letting `set not null` fail, because such a row
     can only predate channels, and issue #303 already gave its lines this currency.
   - A copied `line_currency` is upper-cased; line ties on `position` break by `created_at`, then
     `id`.
   - Steps 2 and 4 are one `update`, so the table is rewritten once.
3. `alter column currency set not null`.
4. **`payer_fixed_at = now()`** where `shared_with_customer = true` **and** any of these
   holds:
   - `created_by_admin_user_id is not null`;
   - `status <> 'Pending'`;
   - a `modified` event with `actor_admin_user_id is not null` exists for the row. A
     customer's own edit is not an operator response.

   Unshared drafts stay open (I-4).
5. The FK and index for `payer_organization_id`.
6. Widen `qre_event_type_check` with the two new types.

**`down()`**:
- drops the three columns and restores the previous check;
- fails while a row with a new event type exists, as 192's migration does.

The migration is scaffolded by the platform's migration generator, so there is no
hand-numbered file (`specs/conventions/module-migrations.md`).

## 4. Reads (DTOs; shapes in `contracts/admin-api.md` §6)

- **Admin detail** `parties`:
  ```text
  {
    branch:  { organizationId, name, taxId, address },
    payer:   { organizationId, name, taxId, address, kind: linked|root|self } | null,
    contact: { customerAccountId, name, email, organizationId,
               role: branch|head_office, status },
    payerFixedAt,
    payerChangeable: open|fill|none
  }
  ```
  plus `currency`.
- **Customer detail**: the same `parties`, but `payer` only under I-5. No `payerChangeable`.
  Plus `currency`.
- **Admin summary**: `payerOrganizationId`, `payerName`, `contactDisplayName`. `currency` is
  already there.
- **`QuoteRequestRecord`** (`quoteRequestReadPort`): `payerOrganizationId`, `payerFixedAt`,
  `currency`. They are additive, for consumers of the read port.

## 5. Not stored

- Payer name, tax ID and address. They are shown live (R3-R6).
- The candidate list. It is recomputed on each read and each check.
- Root or head office. It is derived from `organizations.path` when needed.
