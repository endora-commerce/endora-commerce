# Contract: API changes (`quote_requests`, `related_payers`, `organizations`, `orders`)

**Rule**: Zod first, in `packages/contracts/src/quote-requests.ts`, unless a section names
another file. Every change is additive or widens an input. Nothing is removed.

## 1. Admin create: `POST /api/v1/admin/quote-requests`

`adminCreateQuoteRequestSchema` gains:
```ts
payerOrganizationId: uuidSchema.optional(),
```

**Membership rule**:
- `customerAccountId` must be an active account of `organizationId`, or of the root of its
  tree (FR-004).
- Otherwise: `404 NOT_FOUND`, "Customer does not belong to the organization or its head
  office". The message is widened; the code is unchanged.

**Payer refusals**:
- `422 RFQ_PAYER_REQUIRED` when the field is absent and there is no preset (several links).
- `422 RFQ_PAYER_NOT_CANDIDATE` when the named payer is not a current candidate.

`customFieldWrites` still declares this body. `check:custom-field-writes` is re-run.

## 2. Party candidates: `GET /api/v1/admin/quote-requests/party-candidates`

**Gate**: `requireAdmin('rfqs:handle')`, plus `adminCanSeeOrganization` on `organizationId`.

**Query**:
```text
organizationId: uuid
salesChannelId?: uuid
quoteRequestId?: uuid
```
`quoteRequestId` is for the change dialog. It also reports whether the stored payer is still a
candidate.

**Response**:
```ts
{
  branch: { organizationId, name, taxId, isRoot },
  root: { organizationId, name, taxId } | null,           // null when branch is root
  candidates: Array<{ organizationId, name, taxId, kind: 'linked'|'root'|'self', address: AddressSnapshot | null }>,
  preset: uuid | null,
  storedPayerIsCandidate?: boolean,
  contacts: Array<{ customerAccountId, name, email, organizationId, role: 'branch'|'head_office',
                    eligibility: 'eligible'|'no_rollup'|'inactive'|'blocked' }>,
  currentContact?: { customerAccountId, name, email, organizationId, role: 'branch'|'head_office'|null,
                     status: 'active'|'inactive'|'blocked'|'left' }   // only with quoteRequestId
}
```

`contacts` lists (fix round after block 2, item 7):

- **branch accounts**: every account of the branch that is not deleted, with its `eligibility`:
  `eligible`, `inactive` (account anonymised) or `blocked` (account blocked). `inactive` and
  `blocked` are listed disabled, so the operator sees why a known person is not selectable;
- **root (head-office) accounts**: only the `eligible` ones (roll-up on, not blocked, not
  anonymised, not deleted);
- **the quote's current contact** (with `quoteRequestId`): always listed while it is still an
  account of the branch or the root, whatever its standing — a deleted one as `inactive`, a
  head-office account without roll-up as `no_rollup` — and always named in `currentContact` with
  its status (FR-010), also when it has left both (`status: 'left'`, `role: null`).

Accounts that left the Organization are not listed. Only `eligible` and `no_rollup` accounts may
be chosen on a draft; on a shared quote only `eligible` ones may be chosen (research R-06 rule 4).
A `no_rollup` contact, which can only be the current one here, may be kept on a draft, and the
share then refuses it (FR-004b).

Contacts come from the branch and the root only. Accounts of intermediate Organizations are
never listed (PQ-1 = A).

**Scope (PQ-3 = A)**: the root, the linked payers and the root's accounts are read under system
scope, even when another sales representative governs them. Only the fields above are returned.
No `organizations` or `customer_accounts` route is widened, so the representative still cannot
open those Organizations' cards (FR-005).

## 2a. Branch search: `GET /api/v1/admin/quote-requests/branch-search`

**Gate**: `requireAdmin('rfqs:handle')`.

**Query**: `q` (string, 2–200 characters), `limit?` (1–50, default 20).

**Behaviour** (FR-003, PQ-3 = A):
1. Match Organizations by name (`organizationDetailsPort.searchByName`) or by tax ID
   (`findByTaxId`).
2. For each match, expand its tree from the root: `organizationDetailsPort.listTree(rootId)`
   (§11).
3. Keep only Organizations for which `adminCanSeeOrganization` answers true.
4. Order (fix round after block 2, item 2): the matched Organizations first — tax ID matches,
   then name matches — each with its root; then the rest of their trees, in pre-order. `limit`
   applies after this ordering, so a match deep in a large tree is not crowded out by its
   siblings.
5. The root is taken from the root id (the first segment of the match's path), never from the
   first node of the listing: a soft-deleted root is left out of `listTree`, is named from its
   record, and no child is marked `isRoot`.
6. Bounds: at most 10 trees are expanded and 500 nodes read per search; the reach check is asked
   per Organization (the sales-rep port has no batch read) and stops once `limit` is filled.

A match on an out-of-scope head office therefore finds the in-scope branches below it. A match on
any other out-of-scope Organization adds only the in-scope Organizations below it.

**Response**:
```ts
{ items: Array<{ organizationId, name, taxId, depth, isRoot, root: { organizationId, name, taxId } | { name, outOfReach: true } }> }
```

Only reachable Organizations are listed, each with its root's name and tax ID; a root the operator
does not reach is given by its name alone.

## 3. Change parties: `PATCH /api/v1/admin/quote-requests/:id/parties`

- `If-Match`: compared when sent, as on `PATCH /:id` and the share (as built, T029). The platform
  has no "precondition required" code, so a request without it is not refused.
- Command `quote_request.change_parties`.
- Schema `adminChangeQuoteRequestPartiesSchema`, a strict object with at least one key:
  ```ts
  { customerAccountId?: uuid, organizationId?: uuid, payerOrganizationId?: uuid }
  ```

**Answer**: the admin detail DTO.

**Refusals**:

| Code | Token | When |
|---|---|---|
| `409 RFQ_PARTY_CHANGE_NOT_ALLOWED` | `status` | the status is not `Pending` / `Created from admin` (except an empty-payer fill) |
| | `shared` | a branch change on a shared quote |
| | `payer_fixed` | a payer change on a frozen row |
| | `channel` | the new branch is not assigned to the quote's channel |
| `422 RFQ_PAYER_NOT_CANDIDATE` | `not_candidate` | the payer is not among the current candidates |
| | `different_customer` | a branch change where the stored payer is not a candidate of the new branch (FR-009 message) |
| | `stored_payer_valid` | a draft payer change while the stored payer is still a candidate (FR-009 a) |
| `409 RFQ_SHARE_CUSTOMER_UNAVAILABLE` | `not_member` / `inactive` / `blocked` / `no_rollup` | the new contact, on a shared quote, or the kept contact after a branch change (R3-R3) |
| `422 RFQ_ASSIGNEE_NOT_ELIGIBLE` | | a branch change while the quote's assignee does not reach the new branch (coordinator decision, fix round after block 2): the operator reassigns first |
| `409 VERSION_CONFLICT` | | stale `If-Match` |

**Effects**:
- a `parties-changed` event, or `parties-filled` when the write only fills an empty payer
  (data-model §2);
- on a shared quote with a contact change, including a customer request before its first
  response, a `prepared` notification for the new contact and none for the previous one;
- an audit entry from the bus (before and after: the three party ids and `version`);
- a body that names only what is stored writes nothing: no entry, no version, no record.

**Notification-matrix amendment** (T028, amends 192 `contracts/notification-matrix-amendment.md`):
`prepared` is announced by the share's `shared` entry to the whole customer side, as before, and
also by a `parties-changed` entry that changed the contact of a shared quote — then to the **new
contact alone** (`contactOnly`), on the customer e-mail, in-app and push channels, while the
customer-side rule (`recipientEligibility`) still names them. The Organization's other viewers and
the previous contact are not told. A draft's contact change, a branch or payer change and a fill
record nothing.

**Exception P7 = A** (owner decision 2026-12-02, built with T028): on an **`Approved`** quote whose
current contact is **not a member of the branch**, the contact may change to an **eligible member
of the branch** (`recipientEligibility` = `eligible`, account of
the branch itself). It is how the operator prepares the basket under fallback B (§7a). The
change writes `parties-changed` (the customer projection shows a contact change without names),
records `prepared` for the new contact, and leaves the quote `Approved`. Payer and branch still
cannot change. Any other change after the customer's decision stays refused (`status`): a
branch-member contact changed on an `Approved` quote, a head-office contact changed to another
head-office account, and any change on `Canceled`, `Expired` or `Completed`.

**Widened by D2** (checkpoint A, coordinator decision): "not a member of the branch" is any stored
contact who is not a live account of the branch itself: a head-office account, an account that
left the tree (moved to another Organization) or a deleted (or anonymised) account
(`isBranchMember`: relation `branch` and eligibility other than `inactive`). The new contact must
still be an eligible member of the branch; every other condition above stays.

## 3a. Cross-module command port: `quoteRequestCommandPort.create` (FR-016, PQ-2 = B)

The input is `AdminCreateQuoteRequest`, so it gains the same optional `payerOrganizationId`.
- **Branch, contact and a named payer**: same rules as §1.
- **Difference from the route**: with several active links and no payer named, the draft is
  created with `payerOrganizationId: null` (`422 RFQ_PAYER_REQUIRED` is not raised). Sharing it
  is then refused until a payer is picked (§4).
- **How the Command knows its caller**: as built (Phase 6), the port sets `allowEmptyPayer: true`
  on the Command's input (`makeCreateOnBehalfCommand`), not on the public
  `AggregateCommandOptions`; the route never sets it. The port's doc comment in
  `packages/contracts/src/quote-requests.ts` describes the behaviour.

## 4. Share and first response: refusals added

- **`POST …/:id/share`** (192):
  - `422 RFQ_PAYER_REQUIRED` when the payer is empty;
  - `422 RFQ_PAYER_NOT_CANDIDATE`, token `stale`;
  - `409 RFQ_SHARE_CUSTOMER_UNAVAILABLE`, now with token `no_rollup`, from
    `recipientEligibility`.
- **`PATCH …/:id` (modify) and `POST …/:id/approve`** on a shared, open row: the same payer
  refusals (FR-011, R3-1). A success sets `payer_fixed_at`.

## 5. Admin list: `GET /api/v1/admin/quote-requests`

`adminQuoteRequestListQuerySchema` gains:
```ts
payerOrganizationId?: uuid
customerAccountId?: uuid
currency?: string /^[A-Z]{3}$/
```

Saved views store them (`quote-request-list-saved-view`). The summary gains
`payerOrganizationId`, `payerName` and `contactDisplayName`. There is no cross-currency total.

## 6. Detail DTOs

- `quoteRequestSchema` gains `currency` and `parties` (data-model §4), and `salesChannelName`
  (customer detail only, §7).
- `parties.payer` is omitted from customer replies until the payer is frozen (I-5).
- A payer or branch Organization deleted after it was stored stays named. It is served with
  `deleted: true`, and the UI marks it (FR-015).
- A contact carries `status: 'active'|'inactive'|'blocked'|'left'` (FR-010).

## 7. Customer conversion: `POST /api/v1/quote-requests/:id/convert-to-order`

- **Channel**: the basket is seeded on `rfq.salesChannelId`. A legacy row with
  `sales_channel_id = null` keeps today's behaviour: the request's current channel.
- **Reply**: `checkoutUrl` is absolute when the quote's channel is not the request channel, built on
  that channel's own `sales_channels.storefront_url` (D1: no `STOREFRONT_BASE_URL` fallback). Same
  channel: relative, as before.
- **Storefront URL validation** (D1): parsed with `new URL()`; `https:` only (`http:` outside
  production), no userinfo, an origin only (no path, query or fragment beyond a trailing `/`). An
  invalid value counts as absent.
- **Refusal**: `409 RFQ_CHANNEL_MISMATCH` (`{ salesChannelId, salesChannelName }`) when that
  channel has no valid storefront address; nothing is written. A channel with no name answers the
  token `unnamed` (`{ code: 'unnamed', salesChannelId, salesChannelName: null }`, D3), whose
  sentence leaves out the name and still says to ask the sales representative.
- **Naming the channel on the storefront**: the storefront's `?error=` carries a code, never a name
  (issue #745). The customer detail reply (`GET /api/v1/quote-requests/:id`) carries
  `salesChannelName`, the same name the refusal gives (`null` for no channel or an unnamed one).
  Both name the channel in the language the reply is answered in (`request.responseLanguage()`),
  else in the channel's default language (checkpoint B CR-6). A channel read that fails on the
  detail is logged and served as `null`; the quote still reads (checkpoint B S-should-1).
  The quote page reads the name from there for `RFQ_CHANNEL_MISMATCH`. The customer reply still
  carries no `salesChannelId`.
- **Basket owner Organization**: P2 = A: `rfq.organizationId`, so the basket and the order
  belong to the quote's branch (FR-009b). **Fallback B**, if spike T003 shows that carts or
  orders cannot serve a roll-up login for a subtree Organization: a head-office contact who is
  not a member of the branch is refused conversion (`409 RFQ_PARTY_CHANGE_NOT_ALLOWED`, token
  `head_office_contact`). The branch's user or the operator converts instead.
  **Built (T030): fallback B.** The contact reaches the quote from another Organization of their
  subtree (detail, accept, reject, convert), and convert then answers the `409` above; editing and
  resubmitting stay within the caller's Organization (`404`, research R-06 T027 audit).

## 7a. Admin basket: `POST /api/v1/admin/quote-requests/:id/prepare-customer-basket`

**Fallback B** (owner decision T031, 2026-12-02; widened by D2 at checkpoint A): when the quote's
contact is not a member of the quote's branch (a head-office account, an account that left the
tree, or a deleted one; §3), the route refuses
`409 RFQ_PARTY_CHANGE_NOT_ALLOWED`, token `head_office_contact_basket`, and prepares nothing.
The operator-facing sentence (en, pl) says the basket needs a branch user: change the contact to
a branch account first (§3, exception P7 = A), or the branch orders itself. The route is not
widened: there is no option to name another branch member.

## 8. Orders: placement guard

In `packages/modules/orders`:
- `409 ORDER_CURRENCY_MISMATCH` (`{ orderCurrency, lineCurrencies }`) when the basket is
  quote-sourced (`sourceQuoteRequestId` set, or, since checkpoint A, any line carrying a
  `quoteRequestId`) and any line currency differs from the order
  currency, which is the delivery method's `currency`. Other baskets are unchanged (research
  R-09).
- The error code is declared in `orders`' manifest, with i18n in `en` and `pl`.

## 9. CLI: `pnpm run cli quote_requests parties-fill [--apply]`

- **Dry run**: lists the rows with an empty payer, the payer each would get, and the count
  that stays empty.
- **`--apply`**: writes through `quote_request.fill_parties` (system actor, `parties-filled`
  event, no notification).
- **Idempotent**.
- **Skips and failures** (checkpoint A): each row left empty names its reason
  (`several_payer_links`, `branch_not_found`, `payer_set`). A quote whose fill throws is caught,
  counted in `failed=` and listed with its id and error code; the others are still filled, and
  the command exits `1`.

## 10. New error codes (`packages/contracts/src/errors.ts`, module-owned)

- `RFQ_PAYER_REQUIRED`
- `RFQ_PAYER_NOT_CANDIDATE`
- `RFQ_PARTY_CHANGE_NOT_ALLOWED`
- `RFQ_CHANNEL_MISMATCH`
- `ORDER_CURRENCY_MISMATCH`

Each goes in the ledger `MINTED_ERROR_CODES`, with i18n `errors.<CODE>` in en and pl.

## 11. `organizations`: `OrganizationDetailsPort.listTree` (additive)

In `packages/contracts/src/organizations.ts`:

```ts
/**
 * The tree rooted at `rootId`, pre-order, root included: id, parentId, name, taxId, depth.
 * No reach is checked — the caller filters (quote_requests branch search, research R-12).
 * Bounded by the tree depth limit (10) and capped at `limit` (default 500).
 */
listTree(rootId: string, opts?: { limit?: number }): Promise<readonly OrganizationTreeNode[]>;
```

It reuses `organizationTreeNodeSchema`. It is implemented in `organizations` beside the subtree
admin route's service.

## 12. Amendment of `specs/192-quote-request-draft-share/` FR-027

**Text** (landed in `7d6797b364`): "*Amended 2026-12-02 by `specs/199-quote-request-parties/`
FR-004b*: an active account of the root of the quote Organization's tree that holds subtree
roll-up counts as a member for this rule; a root account without roll-up is refused for that
reason." The refusal reason is the token `no_rollup`.

The amendment is one dated line under FR-027; it is already in the tree.
