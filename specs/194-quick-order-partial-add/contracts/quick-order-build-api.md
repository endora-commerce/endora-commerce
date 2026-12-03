# Contract: Quick-order basket build reports the lines it could not add

Owner: `quick_order`. Schemas: `packages/contracts/src/quick-order.ts` (Constitution II: this file
changes first). Routes:

- `POST /api/v1/quick-order/build` (buyer; `requireCustomer`; `carts.create` or
  `quote_requests.create` judged in the service).
- `POST /api/v1/admin/quick-order/build` (operator; `requireAdmin('orders:write')`; `onBehalfOf`
  required).

## 1. Request: unchanged

`quickOrderBuildRequestSchema` (`quick-order.ts:214-218`) does not change. `items` is 1 to 200
lines. The service enforces the 200 limit, with `422 VALIDATION_FAILED` `too_many_items`.

## 2. Status codes for `target: 'cart'`

| Situation | Before (0.113.x) | After |
| --- | --- | --- |
| Every line added | `200`, `rejected: []` | `200`, `addedCount: n`, `rejected: []` |
| Some lines below a minimum | `200`, those lines in `rejected` | unchanged, and each entry gains `index` |
| A line unknown, hidden, out of channel or out of language | **`404 PRODUCT_NOT_FOUND`**, nothing added | **`200`**, other lines added, the line reported `product_not_found` |
| A line quote-only, unpriced, past the line cap, past the line bound | **`422 <code>` after earlier lines were written** | **`200`**, other lines added, the line reported `refused` + `code` |
| No line added (OQ-1 (A)) | `200` if every line is below a minimum, `404` otherwise | **`200`**, `addedCount: 0`, every line reported |
| `items` empty, or more than 200 | `422 VALIDATION_FAILED` | unchanged |
| No `carts.create` (buyer) | `403 ORGANIZATION_PERMISSION_REQUIRED` | unchanged |
| `carts`, `catalog` or pricing off | `503 MODULE_DISABLED` | unchanged; never per line |
| `quick_order` off | route not registered | unchanged |

`target: 'quote_request'` does not change in any row.

If the owner answers OQ-1 with (B), the "No line added" row becomes
`422 QUICK_ORDER_NOTHING_ADDED`, with `error.details: { code: 'nothing_added', lines: QuickOrderBuildReportLine[] }`
and the basket not created. Every other row stays as written.

## 3. Response schema

```ts
// packages/contracts/src/quick-order.ts

const reportLineBase = {
  /** Zero-based position of the line in the request's `items`. */
  index: z.number().int().nonnegative(),
  /** Echoed from the request line. */
  productId: uuidSchema,
  variantId: uuidSchema.nullable(),
  quantity: z.number().int().positive(),
};

/**
 * Feature 194: one request line a basket build did not add.
 *
 * `product_not_found` is every 404 the basket gave: an unknown id, a product the buyer may
 * not see, one the channel does not sell, one outside its publication window, or one
 * switched off in the request's language. It carries the caller's own input and nothing
 * else, so those causes cannot be told apart (Constitution XII; feature 155 FR-035, threat F1).
 * `.strict()` holds that: a field added to it fails the schema test.
 */
export const quickOrderBuildReportLineSchema = z.discriminatedUnion('reason', [
  z.object({
    ...reportLineBase,
    reason: z.literal('below_minimum'),
    productName: z.string(),
    kind: z.enum(['pieces', 'packaging_unit']),
    minimum: z.number().int().positive(),
    packagingUnitName: z.string().optional(),
  }),
  z.object({ ...reportLineBase, reason: z.literal('product_not_found') }).strict(),
  z.object({
    ...reportLineBase,
    reason: z.literal('refused'),
    /** The API error code the basket refused the line with; never a 404's. */
    code: z.string().min(1).max(64),
  }),
]);
export type QuickOrderBuildReportLine = z.infer<typeof quickOrderBuildReportLineSchema>;

export const quickOrderBuildResponseSchema = z.object({
  target: quickOrderTargetSchema,
  cartId: uuidSchema.optional(),
  checkoutUrl: z.string().optional(),
  quoteRequestId: uuidSchema.optional(),
  quoteRequestBusinessId: z.string().optional(),
  /** Target `cart`: how many request lines were added. Absent otherwise. */
  addedCount: z.number().int().nonnegative().optional(),
  /**
   * Target `cart`: every request line not added, by `index`, in request order. Always
   * present for target `cart` (empty when every line was added); absent otherwise.
   * `addedCount + rejected.length === items.length`.
   */
  rejected: z.array(quickOrderBuildReportLineSchema).optional(),
});
```

`addedCount` and `rejected` stay `.optional()` at the schema level because the quote-request
target omits them. The service's unit test asserts that both are present for `cart` and both are
absent for `quote_request`.

## 4. Example: a partial build

Request:

```json
{ "target": "cart", "items": [
  { "productId": "…d", "quantity": 1 },
  { "productId": "…h", "quantity": 5 },
  { "productId": "…a", "quantity": 5 },
  { "productId": "…q", "quantity": 2 }
] }
```

Response `200`:

```json
{ "data": {
  "target": "cart",
  "cartId": "…",
  "checkoutUrl": "/checkout?cartId=…",
  "addedCount": 1,
  "rejected": [
    { "index": 1, "productId": "…h", "variantId": null, "quantity": 5, "reason": "product_not_found" },
    { "index": 2, "productId": "…a", "variantId": null, "quantity": 5, "reason": "below_minimum",
      "productName": "Widget A", "kind": "pieces", "minimum": 10 },
    { "index": 3, "productId": "…q", "variantId": null, "quantity": 2, "reason": "refused",
      "code": "CART_PRODUCT_QUOTE_ONLY" }
  ]
} }
```

## 5. Mapping from old to new, for a client author

| Old | New |
| --- | --- |
| `404 PRODUCT_NOT_FOUND` from a basket build | `200`; look for `rejected[i].reason === 'product_not_found'` |
| `422 CART_PRODUCT_QUOTE_ONLY` / `CART_PRODUCT_UNPRICED` / `CART_LINE_CAP_EXCEEDED` / `LINE_QUANTITY_EXCEEDED` from a basket build (with earlier lines already in the basket) | `200`; `rejected[i].reason === 'refused'`, `rejected[i].code` is the old error code |
| `rejected[i]` is always `below_minimum` | switch on `rejected[i].reason`; `productName`, `kind`, `minimum` exist only on `below_minimum` |
| Match a rejected entry to a request line by `productId` + `variantId` | match by `rejected[i].index` |
| Nothing added means an error was thrown | `addedCount === 0` (OQ-1 (A)) |

## 6. Tests that hold this contract

- `packages/contracts/src/quick-order.test.ts` (new, beside the schema): the union parses each
  variant. `product_not_found` with an extra `productName` fails. `refused` without `code` fails.
- `backend/test/contract/quick_order/build.test.ts`: US1 #1–#5, US2 #1 and #3, SC-001, SC-003.
  The F1 case (old US4 #16) is rewritten from "404 and nothing added" to "200, identical entries
  for hidden and unknown, D added, no `H.nameEn` in the body".
- `backend/test/contract/quick_order/cart-language.contract.test.ts`: US1 #3 (language).
- `backend/test/contract/quick_order/admin-build.test.ts`: US3 #1.
- `backend/test/integration/quick_order/off-state.test.ts`: US4 #1, unchanged and re-run.
- `packages/modules/quick_order/src/backend/services/quick-order-build-service.test.ts`: the outcome
  mapping, `'report'` mode, `ModuleDisabledError` propagation (US4 #2), and the quote target being
  unchanged.
