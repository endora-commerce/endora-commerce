# Contract: ports, Commands, events, cache tags

## 1. `OrderReadPort.findPurchaseOfProductForCustomer` — added to `orders` (PR B)

In `packages/contracts/src/orders.ts`, on the existing `OrderReadPort` (container `orderReadPort`,
owner `orders`):

```ts
/**
 * Whether this customer may read — the rule {@link findByIdForCustomer} applies — at least one order
 * that is not cancelled and holds a line of `productId` (the product itself or any of its variants).
 * Answers the most recently placed such order, or `null`.
 *
 * Published for `product_reviews`' verified-purchase badge (`specs/215-product-reviews/` research
 * R-5). "Cancelled" is this module's own status definition, never a string a caller compares.
 */
findPurchaseOfProductForCustomer(
  customer: Pick<OrderCustomerContext, 'customerAccountId' | 'organizationId'>,
  productId: string,
): Promise<{ orderId: string; placedAt: Date } | null>;
```

Additive (a new method on a published port is not a contract break, `contract-surface.md`); changesets
`@endora-commerce/contracts` minor, `@endora-commerce/mod-orders` minor. `orders` is
non-deactivatable, so no consumer probes presence. Tests: a contract case in `orders`' port tests
(own order, organisation order with and without `orders.view_organization`, cancelled order, variant
line, another organisation's order → `null`).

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
  language: string; channel: string; status: string; verified: string; source: string;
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
| `product_review.reply_set` / `.reply_remove` | `product_review` | admin | — (revalidation is driven by a module-internal after-commit) |
| `product_review.reports_dismiss` | `product_review` | admin | — |
| `product_review.remove` | `product_review` | admin | `product_review.deleted.v1` |
| `product_review.report` | `product_review` | customer | — |
| `product_review.import` | `product_review` (objectId = batch id) | admin | — (summaries recomputed in the Command) |
| `product_review.erase_personal_data` | `product_review` (objectId = customer account id — the returns precedent; see audit-state "Open: not ruled") | system | — |
| `product_review.merge_reassign` | `organization` (objectId = survivor) | system | — |
| `product_review_request.schedule` | `product_review_request` | system | — |
| `product_review_request.send` / `.skip` | `product_review_request` | system | — |
| `product_review_request.opt_out` / `.opt_in` | `product_review_request_opt_out` | customer / system (token) | — |

`erasureActions: ['product_review.erase_personal_data']` in the manifest; the Command carries the
kernel's grant from `ctx.erasureGrant(…)`.

## 4. Events (`packages/contracts/src/product-reviews.ts`, Zod + `PRODUCT_REVIEW_EVENTS`)

```ts
export const PRODUCT_REVIEW_EVENTS = {
  SUBMITTED: 'product_review.submitted.v1',
  STATUS_CHANGED: 'product_review.status_changed.v1',
  DELETED: 'product_review.deleted.v1',
} as const;
// payloads: EventBase & { reviewId, productId, salesChannelId } plus
//   submitted: { status }, status_changed: { from, to }. Ids and codes only.
```

Subscribers in this module: revalidation (all three), admin notification (`submitted` with status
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
