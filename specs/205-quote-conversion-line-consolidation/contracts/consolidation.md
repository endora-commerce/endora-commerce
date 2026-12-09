# Contract: quote conversion line consolidation

These are the interfaces this feature adds or relies on. No HTTP request or response shape
changes, and no published port changes.

## §1 Setting

```ts
// packages/modules/quote_requests/src/manifest.ts
QUOTE_REQUESTS_SETTING_CODES.CONSOLIDATE_LINES_ON_CONVERSION = 'quote_requests.consolidate_lines_on_conversion';

{
  code: QUOTE_REQUESTS_SETTING_CODES.CONSOLIDATE_LINES_ON_CONVERSION,
  name: 'Consolidate matching lines when a quote converts to a basket',
  description:
    'Quote lines with the same product, variant, unit price and currency become one basket line with summed quantity.',
  groupCode: 'quote_requests',
  valueType: 'boolean',
  defaultValue: false,
}
```

Bundle keys, in both `i18n/en.json` and `i18n/pl.json`:

- `settingLabels.quote_requests.consolidate_lines_on_conversion.name`
- `settingLabels.quote_requests.consolidate_lines_on_conversion.description` (en ≤ 120 characters)

It is served by the existing generic settings API (`GET /api/v1/admin/settings…`,
`PUT …/:code/value`, per-channel subset writes). It is **not** served on
`/api/v1/storefront/settings/quote-requests`.

## §2 Pure function (module-internal)

```ts
// packages/modules/quote_requests/src/backend/services/conversion-consolidation.ts
export interface ConversionSeedLine {
  readonly productId: string;
  readonly variantId?: string;
  readonly quantity: number;   // base pieces, positive integer
  readonly unitPrice: string;  // agreed unit price, numeric text
  readonly currency: string;
}

export function consolidateSeedLines<L extends ConversionSeedLine>(
  lines: readonly L[],
  options: { readonly consolidate: boolean },
): readonly ConversionSeedLine[];
```

Behaviour (data-model §3, invariants I-1 – I-5):

| Input | Output |
| --- | --- |
| `consolidate: false` | `lines` itself (same reference) |
| `[X×5@10.00, X×3@10.00]` | `[X×8@10.00]` |
| `[X×2, X×3, X×4]` same key | `[X×9]` |
| `[X×5@10.00, X×3@9.50]` | unchanged, two lines |
| `[X/v1×5, X/v2×3]`, `[X×5, X/v1×3]` | unchanged |
| `[X×5 PLN, X×3 EUR]` | unchanged |
| `[X×5@'10.5', X×3@'10.5000']` | `[X×8@'10.5']` (first text kept) |
| `[X×5@10, Y×2, X×3@10, X×8@9.5]` | `[X×8@10, Y×2, X×8@9.5]` |
| key sum > `LINE_QUANTITY_MAX` | that key's lines unmerged, at their positions; other keys merged |

The input type carries no packaging unit. Packaging-unit lines merge because their quantities
are already base pieces (Q-2, US1-9). That is proven end to end in the integration test, not by
this function.

## §3 Seeding result (module-internal)

```ts
// RfqService.seedBasketFromApproved
Promise<{ cartId: string; itemCount: number; quoteLineCount: number; consolidateLines: boolean }>
```

- `itemCount`: basket lines seeded.
- `quoteLineCount`: quote lines read.
- `consolidateLines`: the setting value read for `owner.salesChannelId`.

## §4 Module option (composition)

```ts
// QuoteRequestsModuleOptions (plugin.ts) and RfqServiceDeps (rfq-service.ts)
resolveConsolidateLinesOnConversion?: (salesChannelId: string) => Promise<boolean>;
```

It is composed in `index.ts` as
`settingFor(CONSOLIDATE_LINES_ON_CONVERSION, z.boolean(), false, salesChannelId)`. Absent, it reads
as `false`.

## §5 Audit states

| Action | `stateAfter` keys |
| --- | --- |
| `quote_request.convert_to_order` | `cartId`, `itemCount`, `quoteLineCount`, `consolidateLines` |
| `quote_request.prepare_customer_basket` | `cartId`, `itemCount`, `quoteLineCount`, `consolidateLines` |

The helpers are `convertToOrderAuditState(…)` (new) and `prepareBasketAuditState(…)` (widened), in
`quote-request-audit-state.ts`. `QUOTE_REQUEST_AUDIT_KEYS` gains `quoteLineCount` and
`consolidateLines`.

## §6 Unchanged (stated so a reviewer can hold the diff to it)

- `POST /api/v1/quote-requests/:id/convert-to-order` → `{ cartId, checkoutUrl }`.
- `POST /api/v1/admin/quote-requests/:id/prepare-customer-basket` →
  `{ cartId, customerAccountId, itemCount }`, where `itemCount` is basket lines (FR-030).
- `CartWritePort.replaceItemsForCustomer`: signature and "one line per seed line, never merged".
- `QuoteRequestReadPort.listItems`: the quote's lines, never consolidated (FR-021).
- `orders`: `judgeQuoteRequestSource`, `carryQuoteGrouping`, `quotesReliedOn` /
  `judgeQuoteCommitments`, `order-money.ts`.
