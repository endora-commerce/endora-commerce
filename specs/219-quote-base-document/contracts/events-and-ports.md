# Events, ports and module edges

## 1. Published types

| Entry | Change | Compatible |
| --- | --- | --- |
| `QuoteRequestStatus` | marked `@extensible` (release N), then gains `'Superseded'` (release N+1) | yes in that order only, research R-01 |
| `OrderQuoteSourcePort` | new method, §2 | yes, additive |
| `AdminCreateQuoteRequest` (input of `quoteRequestCommandPort.create`) | three optional fields | yes, supplied by the caller |
| `AdminZonePropsMap['quote_request.detail.sidebar']` | its own props type, extending the shared one with optional `baseQuoteRequestId` | yes, additive |
| `QuoteRequestRecord` | **no new field**; the doc says the base is not on it | — |
| `BUILT_IN_QUOTE_TRIGGERS` | gains `'superseded'` | a value, not a surface entry; changeset names it |

`quote_request.share` stays hookable with unchanged hook data. `quote_request.supersede` and
`quote_request.set_base_quote_choice` are **not** hookable.

## 2. `orderQuoteSourcePort.lockForSupersession`

```ts
/**
 * Takes, on the caller's transaction, the lock placement takes before it relies on a quote, and
 * answers whether an Order names the quote. Held until that transaction ends: no Order can be
 * placed from the quote meanwhile. Call it before locking any quote row.
 */
lockForSupersession(input: { quoteRequestId: string; tx: unknown }): Promise<{ orderExists: boolean }>;
```

`tx` is the caller's entity manager, opaque in contracts as in `RelatedPayerPolicyPort.assertUsable`. A
call outside a transaction throws, since the lock would be released at once. Owner off: `orders` is
non-deactivatable.

`quote_requests` manifest, `acknowledgedDependencies`: `{ moduleId: 'orders', port:
'orderQuoteSourcePort' }`, with the cycle reason the `orderReadPort` entry gives.

`orders` placement calls the same internal helper **once**, with the distinct, sorted set of the cart's mark and every
relied-on quote id, before it reads any quote. No other lock on a quote id is taken in placement.

## 3. `rfq.superseded.v1`

```ts
{ ...envelope, rfqId: string /* A */, supersededByRfqId: string /* B */, organizationId: string }
```

Emitted once by `quote_request.supersede`, after the share's transaction commits, whether or not anyone
listens. Not pushed to `webhookEventRegistry`; a test pins the registered names. A customer-facing
subscriber must check `sharedWithCustomer` of both quotes.

## 4. `rfq.created_by_admin.v1`

Gains `baseQuoteRequestId?: string`, absent for a quote without a base.

## 5. Subscribers

| Module | Event | Does |
| --- | --- | --- |
| `crm` | `rfq.superseded.v1` | fires trigger `superseded` for A's paired opportunity; recalculates A's linked opportunities' values; follows the quote |
| `crm` | the sweep | `triggersOwedBy` owes `superseded` for a *Superseded* quote |
| `projects` | `rfq.created_by_admin.v1` | with no Project origin and a base: links B to A's Project under 207's checks, as the creating administrator |

Neither `quote_requests` nor `orders` names `crm` or `projects`.

## 6. CRM seed

`QUOTE_LED_SEED_MAPPINGS.superseded = 'superseded'`. Only a first switch-on runs the seed. If the
installation has a stage coded `superseded` of another kind, the trigger stays unmapped, as 209 does for
every other one.
