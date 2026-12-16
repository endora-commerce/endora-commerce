# Customer API and visibility

## 1. `GET /api/v1/quote-requests/:id` — extended

```ts
baseQuote: RelatedQuote | null
derivedQuotes: RelatedQuote[]     // newest first, only those this user may open
```

A quote the user may not open is absent and unannounced: `null`, or not in the array. No flag, no count.
`baseQuoteOnShare`, `baseQuoteOutOfReach` and `derivedQuotesOutOfReach` are **not** in a customer reply.
The list route gains only the status value.

## 2. Events in the reply

- `payload` carries `sourceRfqId` and `newRfqId` only when this user may open the quote they name; today they
  are always sent. It never carries `baseRfqId` or `supersededByRfqId`.
- Each event may carry `relatedQuote: RelatedQuote | null`, resolved for this user.
- New `eventType` values: `derived-quote-created` (projected) and `superseded`.
- The first entry the user sees of B names A: `created` for a quote that started shared, `shared` for an
  operator's.
- When `superseded` on A names B, the projected entry for the same B is left out (FR-058).
- A `superseded` entry whose B the user may not open still says the quote was replaced, with no link.

## 3. Refusals on a *Superseded* quote

`409 RFQ_SUPERSEDED` from accept, reject, draft edit and convert to basket: "This quote was replaced by a
newer one." / "Ta oferta została zastąpiona nowszą." A quote the user may not open stays `404`. *Submit again* stays
available.

Order placement and preview: `quoteCommitmentRefusal: 'superseded'`, and
`410 QUOTE_VALIDITY_ENDED` with `details.code = 'superseded'`.

## 4. What each reader gets

| State | Customer on A | Customer on B | Administrator on A | Administrator on B |
| --- | --- | --- | --- | --- |
| B unshared | nothing | 404 | B in the list | A |
| B shared, both readable | B, entry dated at the share | A, first entry names it | B | A |
| B shared, A not readable | — | nothing | — | "outside your reach" |
| B shared, B not readable | nothing; if it closed A, the status and a link-less entry | — | "outside your reach" | — |
| A never shared, closed by B | 404 | nothing | B, closure entry | A |
| B cancelled while unshared | nothing | 404 | B, *Canceled* | A |
| *Submit again* | B at once | A at once | B | A |

## 5. Leak test surface (SC-003, SC-004)

For an unshared B and for an unreadable one, the test searches the **raw body** of each reply below for
B's id, its number and the first 8 characters of the id, and compares the reply with the one before B
existed, ignoring nothing but per-request values:

quote list, quote detail, PDF download, customer notification feed and count, cart and checkout preview
holding A, order detail of an order from A, the error bodies of every refused action on A.

The administrator's version covers detail, history, list, global search, share refusals and the
derivation draft, with a reader out of reach of one side.
