# Contract: ports, Commands, events, cache tags

## 1. `OrderReadPort.listPurchasesOfProductForCustomer` — added to `orders` (PR B)

In `packages/contracts/src/orders.ts`, on the existing `OrderReadPort` (container `orderReadPort`,
owner `orders`):

```ts
/** One candidate order of {@link OrderReadPort.listPurchasesOfProductForCustomer}. */
export interface OrderProductPurchase {
  orderId: string;
  placedAt: Date;
  /** Refunded as a whole (`paymentStatus` `refunded`): answered only with `options.includeRefunded`. */
  refunded: boolean;
  /** The order's lines of the product (itself or any of its variants); at least one. */
  lines: Array<{ orderItemId: string; quantity: number }>;
}

/**
 * The orders this customer may read — the rule {@link findByIdForCustomer} applies — that were placed
 * no later than `options.placedAtOrBefore`, hold a line of `productId` (the product itself or any of
 * its variants), are not cancelled (this module's own status definition), and whose `paymentStatus`
 * is `paid` or `deferred` — so an order awaiting payment, with a failed payment, or refunded as a
 * whole is not answered, unless `options.includeRefunded` asks for the refunded ones too, each marked
 * `refunded` (added in PR B3b). `options.orderId` asks about that one order by the same terms,
 * however many newer ones there are (added in PR B4). `deferred` is `orders`' own classification of an order placed on deferred
 * payment terms (assigned at placement from the payment method, e.g. `credit_limit`). Newest first, at
 * most `options.limit` (1–20).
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
  options: { placedAtOrBefore: Date; limit: number; includeRefunded?: boolean; orderId?: string },
): Promise<OrderProductPurchase[]>;
```

**Caller context**: `orders` pins this read to the customer's Organization under any scope that is not
the customer's own. At writing, `product_reviews` calls it in the request's own customer context. At
re-verification it calls it under its named system scope for the organisation the author's account
belongs to **now**, and asks a stored verifying order of another organisation by id (research R-5a,
*coordinator ruling of 2026-12-22*). The port is not widened for it.

Additive (a new method on a published port is not a contract break, `contract-surface.md`); changesets
`@endora-commerce/contracts` minor, `@endora-commerce/mod-orders` minor. `orders` is
non-deactivatable, so no consumer probes presence. Tests in `orders`' port tests: own order;
organisation order with and without `orders.view_organization`; another organisation's order → none;
cancelled order → excluded; payment status `refunded`, `awaiting_payment`, `failed` → excluded each;
`paid` and `deferred` → included each (ruling S2); variant line → included with its
`orderItemId`; two lines of the product → both; `placedAtOrBefore` cut-off; newest first; `limit`
honoured and refused outside 1–20.

### 1a. Composition in `product_reviews` (`src/backend/services/purchase-verification.service.ts`)

```ts
verify(author, productId, cutOff): Promise<{
  verified: boolean; verifiedOrderId: string | null; returnsChecked: boolean;
}>
// 1. candidates = orderReadPort.listPurchasesOfProductForCustomer(author, productId,
//      { placedAtOrBefore: cutOff, limit: 20, includeRefunded: true })
// 2. returnsPresent = effectiveState.isPresent('returns')
// 3. for each candidate (newest first):
//      returned = returnsPresent ? returnRefundReadPort.listReturnedQuantities(orderId) : []
//      kept = candidate.lines with line.quantity > Σ returned[line.orderItemId]
//      candidate.refunded: kept = the kept lines named by returnRefundReadPort.listPriceReductions(orderId)
//        (none while returns is absent)
//      if kept is not empty → { verified: true, verifiedOrderId: orderId, returnsChecked: returnsPresent }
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

### 1c. Re-verification subscribers (PR B; both directions since revision 4)

`ctx.subscribe` on:

| Event (publisher) | Direction | Selects |
| --- | --- | --- |
| `order.cancelled.v1` (`orders`) | revoke | reviews with `verified_order_id = orderId` |
| `payment.failed.v1` (`payments`) | revoke | reviews with `verified_order_id = orderId` |
| `payment.refunded.v1` (`payments`) | revoke | reviews with `verified_order_id = orderId` |
| `return.refund.settled.v1` (`returns`) | revoke and restore | reviews with `verified_order_id = orderId`, with or without the badge: a gateway can report the refund before the complaint is recorded. Restores for that order only |
| `payment.received.v1` (`payments`) | grant | unverified storefront reviews whose stored `organization_id` is the order's organisation, on the order's products, written no earlier than the order's placement (a candidate set only); R-5a then decides whether the order is theirs to count |
| `order.payment_status_changed.v1` (`orders`, §1d) | grant when `to` is `paid` or `deferred`, revoke otherwise | as the two rows above, by direction |

Each reads `orderId` defensively (`typeof === 'string'`, else ignore) and enqueues one job per event on
the module's maintenance queue; the worker selects the reviews and runs one `product_review.reverify`
Command per review under `enterSystemScope(PRODUCT_REVIEWS_REVERIFY_REASON)`, deciding as research R-5a
says. The grant direction reads the order and its lines through `orderReadPort.findById` and
`listItems` (existing methods); it never reads `orders`' or `payments`' tables. The
daily maintenance run backs every row up within its windows (FR-019), including orders that stay in
`awaiting_payment`.

### 1d. `orders` — `order.payment_status_changed.v1` (new, additive; PR B) *(review S3, ruling S2)*

`OrderService.transitionPaymentStatus` (Command `order.payment_status_transition`) — the operator's
whole-order payment-status change, including `refunded` — emits nothing today, and `payments`' events
cover only the gateway path. Commands on master have no after-commit step of their own (`afterCommit`
exists only for hook handlers run through the outbox), so the service emits it **after
`commandBus.run` returns**, beside the existing `transitionEffects.drainForOrder` call *(re-review
N-new-1)*:

- the Command's result (`makeOrderPaymentStatusTransitionCommand`,
  `packages/modules/orders/src/backend/commands/order-payment-status-transition.command.ts`) gains
  `from: PaymentStatus` — the status read on the locked row before the decision;
- when the decision was `unchanged` (`from === order.paymentStatus`, the branch that already returns
  with `skipAudit: true`) nothing is emitted;
- otherwise the service emits once, after the commit the bus has already completed, so a refused or
  rolled-back Command emits nothing because `run` threw.

```ts
export const ORDER_PAYMENT_STATUS_CHANGED_EVENT = 'order.payment_status_changed.v1';
export interface OrderPaymentStatusChangedEventV1 extends EventBase {
  orderId: string;
  organizationId: string;
  salesChannelId: string;
  from: PaymentStatus;   // the existing type in packages/contracts/src/orders.ts
  to: PaymentStatus;
  /**
   * The kind of the ambient actor the Command ran under: `admin` for the admin payment-status route
   * (the only caller today), `system` for a call made under a system scope. No actor id.
   */
  actor: 'admin' | 'system';
}
```

Declared in `packages/contracts/src/orders.ts` beside the existing order events; emitted by
`OrderService.transitionPaymentStatus` after `commandBus.run`, only when `from !== to`. Additive (a new event is not a contract break);
changesets `@endora-commerce/contracts` minor, `@endora-commerce/mod-orders` minor. Test in `orders`:
an operator transition emits one event with `from`/`to`; an `unchanged` decision emits none; a refused
transition (`ORDER_PAYMENT_STATUS_TRANSITION_NOT_ALLOWED`) and a rolled-back Command emit none; the
Command result carries `from`. `OrderPaymentStatusApplyService` (the settlement path on `payments`' transaction)
is unchanged — its outcome already reaches subscribers as `payments`' own events.

## 2. `productReviewImportPort` — published by `product_reviews` (PR D)

`packages/contracts/src/product-reviews.ts`:

```ts
/**
 * Container name: `productReviewImportPort`. Owner: `product_reviews`.
 *
 * A capability port (module-composition item 2a.9): the bulk import and export of reviews for the
 * import/export centre. Each `importBatch` that writes runs one `product_review.import`
 * Command per 500 rows (counts-only audit), with the ambient actor; no permission is checked here — the caller
 * (the centre's route) is the gate. An organisation-scoped administrator is refused `403`.
 * Called after the caller's own commit.
 *
 * Owner off: the port is registered with `providePort`, so resolving it throws `ModuleDisabledError`
 * (503 `MODULE_DISABLED`); `import_export` asks presence first and does not offer the entity.
 */
export interface ProductReviewImportPort {
  importBatch(rows: readonly ProductReviewImportRow[], options: { dryRun: boolean; language: TranslationLanguage }): Promise<ProductReviewImportReport>;
  exportRows(): AsyncIterable<ProductReviewImportRow>;
}

/** The file's cells under the names of its columns, `PRODUCT_REVIEW_CSV_COLUMNS`. */
export type ProductReviewImportRow = Readonly<Record<ProductReviewCsvColumn, string>>;

/** Not a `BulkImportReport`: there one error means nothing was applied, here the other rows are. */
export interface ProductReviewImportReport {
  imported: number;
  skippedDuplicates: number;
  /** `index` is 0-based; the centre turns it into the file's row number. */
  errors: { index: number; code: ProductReviewImportRefusal; reason: string }[];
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
| `product_review.reply_set` / `.reply_remove` | `product_review` | admin | — (the admin service revalidates the product after `commandBus.run` returns, review S6) |
| `product_review.reports_dismiss` | `product_review` | admin | — |
| `product_review.remove` | `product_review` | admin | `product_review.deleted.v1` |
| `product_review.report` | `product_review` | customer | — |
| `product_review.import` | `product_review` (objectId = batch id) | admin | — (summaries recomputed in the Command; touched products revalidated after commit, review S6) |
| `product_review.erase_personal_data` | `product_review` (objectId = a fresh erasure-run id — neutral, because whether the object may be the customer account is audit-state's *Open: not ruled*, review N7; the account id is not in the entry) | system | — (revalidates each touched product, review S6) |
| `product_review.retention_prune` | `product_review` (objectId = maintenance-run id) | system | — (counts only, research R-30) |
| `product_review.merge_reassign` | `organization` (objectId = survivor) | system | — |
| `product_review_request.schedule` | `product_review_request` | system | — |
| `product_review_request.send` / `.skip` | `product_review_request` | system | — |
| *(consent grant / withdrawal)* | — | — | Not this module's Commands since the owner's S4 ruling: `communication_consent.grant` / `.withdraw` of `customer_accounts`, run by `communicationConsentPort` (`contracts/communication-consents.md` §5) |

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
`pending`, and `status_changed` to `pending` after an author edit; at most once per review per day,
`pending_notified_at`, review S12). Foreign subscriptions: §1c, `customer_account.anonymized.v1`
(R-15), `order.status_changed.v1` (review requests, R-14), and `settings.value_changed` (payload
`{ settingCode, salesChannelIds, globalValueUpdated }`, the blog precedent
`packages/modules/blog/src/backend/index.ts`) — when `settingCode` is one of the module's channel
settings it drops `product_reviews:all` and `product_reviews:summaries` (review S6).

## 5. Storefront cache tags (`packages/contracts/src/storefront-cache-tags.ts`)

```ts
export const PRODUCT_REVIEWS_STOREFRONT_CACHE_TAGS = {
  /** The product page's public reviews read, on every channel and language. */
  product: (productId: string): string => `product_reviews:product:${productId}`,
  /** Every listing batch summary read. */
  summaries: 'product_reviews:summaries',
  /** Every public read of the module — dropped when one of its channel settings changes. */
  all: 'product_reviews:all',
  maxLength: 256,
} as const;
```

Dropped by `productReviewsStorefrontRevalidator` after any committed write that changes a product's
public answer (the product's tag and the summaries tag), best-effort — the review Commands, reply,
redaction, re-verification, erasure and import (each touched product). A settings change drops `all`.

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
