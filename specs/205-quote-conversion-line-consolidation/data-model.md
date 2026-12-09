# Data model: Quote conversion line consolidation

**No persistence change.** This feature adds no table, column, constraint, index or migration.
The new setting's row is registered at boot by the settings manifest reconciler from
`quote_requests`' settings manifest, like every other setting. The basket line already stores
everything a merged line needs (`cart_items.quantity`, `agreed_quantity`, `agreed_unit_price`,
`agreed_currency`, `quote_request_id`, `price_source`).

## 1. Consolidation setting (configuration)

| Field | Value |
| --- | --- |
| Code | `quote_requests.consolidate_lines_on_conversion` (`QUOTE_REQUESTS_SETTING_CODES.CONSOLIDATE_LINES_ON_CONVERSION`) |
| Module / group | `quote_requests` / `quote_requests` |
| Type / default | `boolean` / `false` |
| Scope | per sales channel → platform-wide → default (`packages/contracts/src/settings.ts`) |
| Read for | the basket's channel, `owner.salesChannelId` in `seedBasketFromApproved` (FR-003, research R-2) |
| Read when | once per conversion, after every refusal, before the basket is cleared (FR-018, research R-6) |
| Visibility | generic admin Settings screen; `settings:read` / `settings:write`; not storefront-readable |
| Module off | not listed, not editable; value kept; applies again when the module is back (Principle XVII) |

Changing the value affects only conversions made afterwards. A basket already seeded and an
order already placed are never re-read against it (FR-023).

## 2. Merge key (in memory)

The key of a **seed line**, the object `seedBasketFromApproved` builds per quote line:

| Part | Source on the quote line | Compared as |
| --- | --- | --- |
| product | `productId` | string equality |
| variant | `variantId`, absent → `''` | string equality; absent never equals present |
| agreed unit price | `agreedUnitPrice` (`numeric(14,4)` text) | `Number(text)` (research R-3) |
| currency | `lineCurrency` | string equality |

Not in the key: packaging unit (Q-2), group (section), position, line note, the customer's
proposed price, the reference price.

## 3. Seed line and merged seed line

Seed line (unchanged shape, the `CartSeedLine` of `packages/contracts/src/carts.ts`):

```ts
{ productId: string; variantId?: string; quantity: number /* base pieces */; unitPrice: string; currency: string }
```

A merged seed line has that same shape. For a key whose quote lines are `L1 … Lk` in display
order:

| Field | Value |
| --- | --- |
| `productId`, `variantId`, `currency` | the key's |
| `unitPrice` | `L1`'s agreed unit price text (all are equal as numbers; nothing recomputed, FR-011) |
| `quantity` | `Σ Li.quantity` (base pieces, FR-011) |
| position in the output | `L1`'s position among the emitted lines (FR-013) |

**Invariants**
- I-1: With the setting off, the output is the input, the same array and the same order (FR-020).
- I-2: With the setting on, the output holds one line per distinct key, unless I-4 applies
  (FR-010, FR-012).
- I-3: `Σ output.quantity = Σ input.quantity` for every key. No piece is lost or invented.
- I-4: If `Σ Li.quantity > LINE_QUANTITY_MAX`, the key's lines are emitted unmerged, each at its
  own position (research R-5).
- I-5: The function reads and writes no quote row. The quote, its revisions and its PDF are
  untouched (D5, FR-021).

## 4. Basket line written from a merged seed line (existing columns, `carts`)

`carts.replaceItemsForCustomer` with `sourceQuoteRequestId` writes, per seed line:
- `quantity` = `agreed_quantity` = the seed quantity;
- `unit_price` = `agreed_unit_price` = the seed price;
- `agreed_currency`, `quote_request_id`, `price_source = 'agreed'`.

A merged line is therefore indistinguishable from any quote-seeded line whose agreed quantity
is the sum (FR-016, FR-017). That is intended: nothing downstream needs to know it was merged
(research R-8).

## 5. Audit states (existing table `audit_log_entries`, new keys)

| Action | `stateAfter` |
| --- | --- |
| `quote_request.convert_to_order` | `{ cartId, itemCount, quoteLineCount, consolidateLines }` |
| `quote_request.prepare_customer_basket` | `{ cartId, itemCount, quoteLineCount, consolidateLines }` (still no `customerAccountId`) |

- `itemCount` is the number of basket lines seeded (FR-030).
- `quoteLineCount` is the number of quote lines converted.
- `consolidateLines` is the setting value this conversion read.
- Both new keys are list-1 shapes (`specs/conventions/audit-state.md`) and are added to
  `QUOTE_REQUEST_AUDIT_KEYS`.

## 6. State transitions

None new. The quote's status path (`Approved` → `Completed` on the order's creation) is
unchanged (FR-015).
