# Admin API

Zod first, in `packages/contracts/src/quote-requests.ts`. Every route is guarded by `rfqs:handle` and
absent while `quote_requests` is off. Codes marked *new* are added to `packages/contracts/src/errors.ts`
with English and Polish messages, whose text is in [ui.md](./ui.md) §6.

## 1. `GET /api/v1/admin/quote-requests/:id/derivation-draft` — new

The prefill of the create screen. Reads only; nothing is stored or recorded.
`404 NOT_FOUND` when the quote is unknown, malformed or out of the caller's reach: one answer for all.

```ts
{
  baseQuote: RelatedQuote,
  organizationId: string,
  customerAccountId: string | null,      // null: no longer eligible (199)
  payerOrganizationId: string | null,    // null: not a current candidate
  salesChannelId: string | null,         // null: no longer an active channel of the Organization
  currency: string,                      // A's; applies while the channel is A's
  headerNote: string | null,             // null: A has none, or the customer wrote it
  customFieldValues: Record<string, unknown>,   // A's stored values, every one, as the admin detail of A answers them
  groups: Array<{ key: string, name: string }>,
  lines: Array<{
    baseLineId: string, productId: string, productName: string,
    variantId: string | null, variantLabel: string | null,
    packagingUnitName: string | null, packagingUnitBaseQuantity: number | null,
    quantity: number, agreedUnitPrice: number | null,   // a number, as in every quote reply and the create body
    lineNote: string | null, lineDescription: string | null,
    groupKey: string | null,
  }>,                                    // display order
  separators: SeparatorInput[],          // anchored to the remaining lines
  leftOutLines: Array<{ productName: string, variantLabel: string | null }>,
  baseQuoteOnShareDefault: 'close' | 'keep_open' | null,   // null: A is closed, offer no choice
}
```

`customFieldValues` is not filtered by what the caller may write: the save validates the bag with the caller's
rules (`validateAndMerge`), as for any operator quote, and refuses a value it may not write. The customer's proposed
price is not in the reply, not even as `null`. Validity is not in the reply:
the screen uses `create-defaults` as today (FR-005). A separator whose following lines were all left out
moves before the next remaining line of its group.

## 2. `POST /api/v1/admin/quote-requests` — extended

| Field | Rule |
| --- | --- |
| `baseQuoteRequestId?: uuid` | the caller must be able to read it, else `404 NOT_FOUND` |
| `baseQuoteOnShare?: 'close' \| 'keep_open'` | absent with an open base: the default. With a closed base: stored as `null`, whatever was sent. Without a base: `400 VALIDATION_FAILED` |
| `items[].baseLineId?: uuid` | must be a line of that base and of the same product, used once, else `400 VALIDATION_FAILED` |

For a line with `baseLineId` the server copies variant, variant label and packaging from A's line. No discount is
copied: it follows from the new line's own reference price. A `variantId` sent on such a line must equal it. Other
fields are the screen's.

Refusals, before anything is written: `422 RFQ_BASE_QUOTE_ORGANIZATION_MISMATCH` (*new*): "The buyer of a
quote based on another one cannot be changed. Start a new quote instead." It answers an administrator who may
open the base. The same fields are accepted by `quoteRequestCommandPort.create`, which checks no reader. For the
system operator (an API key, a worker) no reach gates the base, so a base of another Organization answers the
`404 NOT_FOUND` of an unknown id, body for body: the refusal never tells that the id names a quote.

## 3. `PUT /api/v1/admin/quote-requests/:id/base-quote-choice` — new

Body `{ onShare: 'close' | 'keep_open' }`, strict. Honours `If-Match`. Answers the admin detail.

| Refusal | When |
| --- | --- |
| `404 NOT_FOUND` | unknown or out of reach |
| `409 RFQ_ALREADY_SHARED` | B is shared |
| `409 RFQ_NOT_QUOTED` | B is not an open draft |
| `409 RFQ_BASE_QUOTE_CHOICE_UNAVAILABLE` (*new*) | no base, or the base is closed, or (a merge half-way) of another Organization |
| `404 NOT_FOUND` | the base is out of the caller's reach: no choice exists for them, and its status is not told; judged before the base's status |
| `409 VERSION_CONFLICT` | stale `If-Match` |

## 4. `POST /api/v1/admin/quote-requests/:id/share` — extended

Body gains `confirmedBaseQuoteStatus?: RfqStatus`: A's status as the confirmation showed it.

`409 RFQ_BASE_QUOTE_ACCEPTED` (*new*) when the choice is *close*, A is `Approved` at the lock, no order names it,
and the confirmed status is anything but `Approved`. Nothing is changed. `details` carries the base's `status` only.

A is closed, and `RFQ_BASE_QUOTE_ACCEPTED` can be answered, only when A and B share an Organization and the caller
can see A, both judged under the row locks. Otherwise B is shared with its link, A is untouched, and neither the
reply nor any refusal says anything about A; `confirmedBaseQuoteStatus` is ignored. Existing refusals keep their
order and come first. A hook that vetoes the share leaves A as it was. `409 VERSION_CONFLICT` also answers a choice
that became *close* while the share was starting. The share and the closure cannot be undone.

## 5. `GET /api/v1/admin/quote-requests/:id` — extended

```ts
RelatedQuote = { id: string, businessId: string, status: RfqStatus }

baseQuote: RelatedQuote | null
baseQuoteOutOfReach: boolean
baseQuoteOnShare: 'close' | 'keep_open' | null
derivedQuotes: RelatedQuote[]            // newest first, readable ones only
derivedQuotesOutOfReach: boolean         // at least one exists; never how many
```

`baseQuoteOnShare` is, until the share, the draft's choice; from the share on, what the share did: `close` it
closed the base, `keep_open` it left an open, reachable base of the same Organization open, `null` otherwise (fix
round 3). It is `null` when `baseQuoteOutOfReach` is `true` or the two quotes are of different Organizations,
whatever is stored: the share would not close the base. In `events[].payload`,
`sourceRfqId`, `newRfqId`, `baseRfqId` and `supersededByRfqId` are left out when the caller may not read the quote they
name. `supersededAt: string | null` is added beside the other lifecycle dates. `status` may be `Superseded`
here, in the list, in the list filter and in saved views. The list gains no chain field.

## 6. `GET /api/v1/admin/quote-requests/:id/history` — extended

Two kinds, `derived_quote_created` and `superseded`, and one optional field on every entry:
`relatedQuote: RelatedQuote | null`. The `created` and `re-submitted` entries of B fill it with A.
`relatedQuoteRequestId` stays for published clients but is `null` when the caller may not read the quote.

## 7. Status refusals on a *Superseded* quote

`409 RFQ_SUPERSEDED` (*new*) from modify, approve, cancel, share, change parties, send document and prepare basket,
after the visibility check: an unreadable quote stays `404`. Assignment, custom fields, reading, PDF download,
derivation draft: unchanged. `PATCH …/parties` on a quote with a base, or with derived quotes, that names another
Organization: `409 RFQ_BASE_QUOTE_ORGANIZATION_FIXED` (*new*), after the visibility check, so a quote the caller
cannot see stays `404`. Contact and payer changes still pass.

## 8. CRM and Projects

- `SetValueCountingStatusesRequestSchema.quoteRequest` accepts `Superseded`; stored sets are not changed.
- The quote trigger mapping lists `superseded` between `draft_discarded` and `expired`; its order
  follows `BUILT_IN_QUOTE_TRIGGERS`.
- No Projects route changes.
