# Admin API

Zod first, in `packages/contracts/src/quote-requests.ts`. Every route is guarded by `rfqs:handle` and
absent while `quote_requests` is off. Codes marked *new* are added to `packages/contracts/src/errors.ts`
with English and Polish messages.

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
  headerNote: string | null,
  customFieldValues: Record<string, unknown>,   // only those the caller may write
  groups: Array<{ key: string, name: string }>,
  lines: Array<{
    baseLineId: string, productId: string, productName: string,
    variantId: string | null, variantLabel: string | null,
    packagingUnitName: string | null, packagingUnitBaseQuantity: number | null,
    quantity: number, agreedUnitPrice: string | null,
    lineNote: string | null, lineDescription: string | null,
    groupKey: string | null,
  }>,                                    // display order
  separators: SeparatorInput[],          // anchored to the remaining lines
  leftOutLines: Array<{ productName: string, variantLabel: string | null }>,
  baseQuoteOnShareDefault: 'close' | 'keep_open' | null,   // null: A is closed, offer no choice
}
```

The customer's proposed price is not in the reply, not even as `null`. Validity is not in the reply:
the screen uses `create-defaults` as today (FR-005). A separator whose following lines were all left out
moves before the next remaining line of its group.

## 2. `POST /api/v1/admin/quote-requests` — extended

| Field | Rule |
| --- | --- |
| `baseQuoteRequestId?: uuid` | the caller must be able to read it, else `404 NOT_FOUND` |
| `baseQuoteOnShare?: 'close' \| 'keep_open'` | absent with an open base: the default. With a closed base: stored as `null`, whatever was sent. Without a base: `400 VALIDATION_FAILED` |
| `items[].baseLineId?: uuid` | must be a line of that base and of the same product, used once, else `400 VALIDATION_FAILED` |

For a line with `baseLineId` the server copies variant, variant label, packaging and discount from A's
line. A `variantId` sent on such a line must equal it. Other fields are the screen's.

Refusals, before anything is written: `422 RFQ_BASE_QUOTE_ORGANIZATION_MISMATCH` (*new*): "The buyer of a
quote based on another one cannot be changed. Start a new quote instead." The same fields are accepted by
`quoteRequestCommandPort.create`, which checks no reader.

## 3. `PUT /api/v1/admin/quote-requests/:id/base-quote-choice` — new

Body `{ onShare: 'close' | 'keep_open' }`, strict. Honours `If-Match`. Answers the admin detail.

| Refusal | When |
| --- | --- |
| `404 NOT_FOUND` | unknown or out of reach |
| `409 RFQ_ALREADY_SHARED` | B is shared |
| `409 RFQ_NOT_QUOTED` | B is not an open draft |
| `409 RFQ_BASE_QUOTE_CHOICE_UNAVAILABLE` (*new*) | no base, or the base is closed |
| `409 VERSION_CONFLICT` | stale `If-Match` |

## 4. `POST /api/v1/admin/quote-requests/:id/share` — extended

Body gains `confirmedBaseQuoteStatus?: RfqStatus`: A's status as the confirmation showed it.

`409 RFQ_BASE_QUOTE_ACCEPTED` (*new*) when the choice is *close*, A is `Approved` at the lock, no order
names it, and the confirmed status is anything but `Approved`. Nothing is changed. `details` carries the
base's `status` only. Existing refusals keep their order and come first. A hook that vetoes the share
leaves A as it was. `409 VERSION_CONFLICT` also answers a choice that became *close* while the share was starting.

## 5. `GET /api/v1/admin/quote-requests/:id` — extended

```ts
RelatedQuote = { id: string, businessId: string, status: RfqStatus }

baseQuote: RelatedQuote | null
baseQuoteOutOfReach: boolean
baseQuoteOnShare: 'close' | 'keep_open' | null
derivedQuotes: RelatedQuote[]            // newest first, readable ones only
derivedQuotesOutOfReach: boolean         // at least one exists; never how many
```

`supersededAt: string | null` is added beside the other lifecycle dates. `status` may be `Superseded`
here, in the list, in the list filter and in saved views. The list gains no chain field.

## 6. `GET /api/v1/admin/quote-requests/:id/history` — extended

Two kinds, `derived_quote_created` and `superseded`, and one optional field on every entry:
`relatedQuote: RelatedQuote | null`. The `created` and `re-submitted` entries of B fill it with A.
`relatedQuoteRequestId` stays for published clients but is `null` when the caller may not read the quote.

## 7. Status refusals on a *Superseded* quote

`409 RFQ_SUPERSEDED` (*new*) from modify, approve, cancel, share, change parties, send document and
prepare basket, after the visibility check: an unreadable quote stays `404`. Assignment, custom fields, reading, PDF download, derivation draft: unchanged.
`PATCH …/parties` on a quote with a base, or with derived quotes, that names another Organization:
`409 RFQ_BASE_QUOTE_ORGANIZATION_FIXED` (*new*); contact and payer changes still pass.

## 8. CRM and Projects

- `SetValueCountingStatusesRequestSchema.quoteRequest` accepts `Superseded`; stored sets are not changed.
- The quote trigger mapping lists `superseded` between `draft_discarded` and `expired`; its order
  follows `BUILT_IN_QUOTE_TRIGGERS`.
- No Projects route changes.
