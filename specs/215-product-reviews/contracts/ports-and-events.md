# Contract: ports, Commands, events, cache tags

## 1. `OrderReadPort.listPurchasesOfProductForCustomer` — added to `orders` (PR B)

In `packages/contracts/src/orders.ts`, on the existing `OrderReadPort` (container `orderReadPort`,
owner `orders`):

```ts
/** One candidate order of {@link OrderReadPort.listPurchasesOfProductForCustomer}. */
export interface OrderProductPurchase {
  orderId: string;
  placedAt: Date;
  /** The order's lines of the product (itself or any of its variants); at least one. */
  lines: Array<{ orderItemId: string; quantity: number }>;
}

/**
 * The orders this customer may read — the rule {@link findByIdForCustomer} applies — that were placed
 * no later than `options.placedAtOrBefore`, hold a line of `productId` (the product itself or any of
 * its variants), are not cancelled (this module's own status definition) and are not refunded as a
 * whole (`paymentStatus` `refunded`). Newest first, at most `options.limit` (1–20).
 *
 * Answers `orders`' own facts only: whether goods came back is `returns`' to say
 * (`ReturnRefundReadPort.listReturnedQuantities`), and a caller that needs it composes the two.
 *
 * Published for `product_reviews`' verified-purchase badge (`specs/215-product-reviews/` research
 * R-5).
 */
listPurchasesOfProductForCustomer(
  customer: Pick<OrderCustomerContext, 'customerAccountId' | 'organizationId'>,
  productId: string,
  options: { placedAtOrBefore: Date; limit: number },
): Promise<OrderProductPurchase[]>;
```

Additive (a new method on a published port is not a contract break, `contract-surface.md`); changesets
`@endora-commerce/contracts` minor, `@endora-commerce/mod-orders` minor. `orders` is
non-deactivatable, so no consumer probes presence. Tests in `orders`' port tests: own order;
organisation order with and without `orders.view_organization`; another organisation's order → none;
cancelled order → excluded; payment status `refunded` → excluded; variant line → included with its
`orderItemId`; two lines of the product → both; `placedAtOrBefore` cut-off; newest first; `limit`
honoured and refused outside 1–20.

### 1a. Composition in `product_reviews` (`src/backend/services/purchase-verification.service.ts`)

```ts
verify(author, productId, cutOff): Promise<{
  verified: boolean; verifiedOrderId: string | null; returnsChecked: boolean;
}>
// 1. candidates = orderReadPort.listPurchasesOfProductForCustomer(author, productId,
//      { placedAtOrBefore: cutOff, limit: 20 })
// 2. returnsPresent = effectiveState.isPresent('returns')
// 3. for each candidate (newest first):
//      returned = returnsPresent ? returnRefundReadPort.listReturnedQuantities(orderId) : []
//      kept = Σ line.quantity − Σ returned[line.orderItemId] over candidate.lines
//      if kept > 0 → { verified: true, verifiedOrderId: orderId, returnsChecked: returnsPresent }
// 4. → { verified: false, verifiedOrderId: null, returnsChecked: returnsPresent }
```

`returnRefundReadPort` is never resolved while `returns` is absent, and its refusal is never caught
(`module-composition.md`; `check:port-catches`).

### 1b. `returns` — `return.refund.settled.v1` gains `orderId` (PR B)

In `packages/modules/returns/src/backend/services/return-settlement-service.ts` (`emitSettled`), the
payload gains `orderId: string | null` (null for a case without a platform order,
`specs/180-off-platform-complaints/`). The payload type is published in
`packages/contracts/src/returns.ts`:

```ts
export const RETURN_REFUND_SETTLED_EVENT = 'return.refund.settled.v1';
export interface ReturnRefundSettledEventV1 {
  eventId: string; occurredAt: string; returnCaseId: string;
  /** Added by `specs/215-product-reviews/` (additive). Null for a case without a platform order. */
  orderId: string | null;
  refundId: string | null; resolutionType: string | null; amount: number; currency: string;
  settlementState: string | null;
}
```

Additive; changesets `@endora-commerce/contracts` minor, `@endora-commerce/mod-returns` minor. Test:
`returns`' settlement test asserts the emitted payload carries the case's order id.

### 1c. Re-verification subscribers (PR B)

`ctx.subscribe` on `order.cancelled.v1`, `payment.refunded.v1` and `return.refund.settled.v1`; each
reads `orderId` defensively (`typeof === 'string'`, else ignore), selects the reviews with
`verified_order_id = orderId` under `enterSystemScope(PRODUCT_REVIEWS_REVERIFY_REASON)`, and runs one
`product_review.reverify` Command per review (R-5a).

## 2. `productReviewImportPort` — published by `product_reviews` (PR D)

`packages/contracts/src/product-reviews.ts`:

```ts
/**
 * Container name: `productReviewImportPort`. Owner: `product_reviews`.
 *
 * A capability port (module-composition item 2a.9): the bulk import and export of reviews for the
 * import/export centre. Each `importBatch` that writes runs exactly one `product_review.import`
 * Command (counts-only audit), with the ambient actor; no permission is checked here — the caller
 * (the centre's route) is the gate. Called after the caller's own commit.
 *
 * Owner off: the port is registered with `providePort`, so resolving it throws `ModuleDisabledError`
 * (503 `MODULE_DISABLED`); `import_export` asks presence first and does not offer the entity.
 */
export interface ProductReviewImportPort {
  importBatch(rows: readonly ProductReviewImportRow[], options: { dryRun: boolean }): Promise<ProductReviewImportReport>;
  exportRows(): AsyncIterable<ProductReviewImportRow>;
}

export interface ProductReviewImportRow {
  sku: string; rating: string; title: string; body: string; authorName: string; createdAt: string;
  language: string; channel: string; status: string; verifiedAtSource: string; source: string;
  externalId: string; reply: string; replyAt: string;
}

/** `BulkImportReport` (packages/contracts/src/import-export.ts) plus the skipped duplicates. */
export interface ProductReviewImportReport extends BulkImportReport {
  skippedDuplicates: number;
}
```

`import_export` declares it as `nonBindingDependencies: [{ moduleId: 'product_reviews', name:
'productReviewImportPort', kind: 'degrades-without', whenAbsent: 'product reviews cannot be imported
or exported', reason: … }]`.

## 3. Commands (all through `CommandBus.run`; audit per data-model.md)

| Action | Object type | Actor | Event after commit |
| --- | --- | --- | --- |
| `product_review.submit` | `product_review` | customer | `product_review.submitted.v1` |
| `product_review.update` | `product_review` | customer (author) | `product_review.status_changed.v1` if status moved |
| `product_review.delete` | `product_review` | customer (author) | `product_review.deleted.v1` |
| `product_review.approve` | `product_review` | admin | `product_review.status_changed.v1` |
| `product_review.reject` | `product_review` | admin | `product_review.status_changed.v1` |
| `product_review.redact` | `product_review` | admin | `product_review.redacted.v1` |
| `product_review.reverify` | `product_review` | system | `product_review.verification_changed.v1` (only when `verified` or the basis changed) |
| `product_review.reply_set` / `.reply_remove` | `product_review` | admin | — (revalidation is driven by a module-internal after-commit) |
| `product_review.reports_dismiss` | `product_review` | admin | — |
| `product_review.remove` | `product_review` | admin | `product_review.deleted.v1` |
| `product_review.report` | `product_review` | customer | — |
| `product_review.import` | `product_review` (objectId = batch id) | admin | — (summaries recomputed in the Command) |
| `product_review.erase_personal_data` | `product_review` (objectId = customer account id — the returns precedent; see audit-state "Open: not ruled") | system | — |
| `product_review.merge_reassign` | `organization` (objectId = survivor) | system | — |
| `product_review_request.schedule` | `product_review_request` | system | — |
| `product_review_request.send` / `.skip` | `product_review_request` | system | — |
| `product_review_request.consent_grant` | `product_review_request_consent` | customer | — |
| `product_review_request.consent_withdraw` | `product_review_request_consent` | customer (account) / system (e-mail token) | — |

`erasureActions: ['product_review.erase_personal_data']` in the manifest; the Command carries the
kernel's grant from `ctx.erasureGrant(…)`.

## 4. Events (`packages/contracts/src/product-reviews.ts`, Zod + `PRODUCT_REVIEW_EVENTS`)

```ts
export const PRODUCT_REVIEW_EVENTS = {
  SUBMITTED: 'product_review.submitted.v1',
  STATUS_CHANGED: 'product_review.status_changed.v1',
  DELETED: 'product_review.deleted.v1',
  VERIFICATION_CHANGED: 'product_review.verification_changed.v1',
  REDACTED: 'product_review.redacted.v1',
} as const;
// payloads: EventBase & { reviewId, productId, salesChannelId } plus
//   submitted: { status }, status_changed: { from, to }, verification_changed: { verified }.
//   Ids and codes only.
```

Subscribers in this module: revalidation (all five), admin notification (`submitted` with status
`pending`, and `status_changed` to `pending` after an author edit).

## 5. Storefront cache tags (`packages/contracts/src/storefront-cache-tags.ts`)

```ts
export const PRODUCT_REVIEWS_STOREFRONT_CACHE_TAGS = {
  /** The product page's public reviews read, on every channel and language. */
  product: (productId: string): string => `product_reviews:product:${productId}`,
  /** Every listing batch summary read. */
  summaries: 'product_reviews:summaries',
  maxLength: 256,
} as const;
```

Dropped by `productReviewsStorefrontRevalidator` after any committed write that changes a product's
public answer (both tags), best-effort.

## 6. Organisation merge (`merge.participates`)

```ts
merge: {
  participates: [{
    host: 'organization', key: 'product_reviews', phase: 'records',
    references: [
      { entity: 'ProductReview', property: 'organizationId', disposition: 're_point' },
      { entity: 'ProductReviewReport', property: 'organizationId', disposition: 're_point' },
      { entity: 'ProductReviewRequest', property: 'organizationId', disposition: 're_point' }, // PR E
    ],
  }],
},
```

Participant registered with `ctx.merge.participate('organization', 'product_reviews', …)` and proven
with `expectMergeParticipant` (`@endora-commerce/test-kit/merge`).
