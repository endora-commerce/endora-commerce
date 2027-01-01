# Contract: admin API

All routes under `/api/v1/admin/product-reviews`, registered through `ctx.routes`, gated by
`requireAdmin('<code>')` as the route's `preHandler` (`module-admin-surfaces.md` item 3). Reads run
under the admin's tenant context: a scoped admin sees reviews of their organisations only, and an
out-of-reach id answers `404 PRODUCT_REVIEW_NOT_FOUND` exactly like a missing one (Principle XI).

**Product visibility (spec 202, review S8).** When `product_visibility_rules` is present
(`degrades-without`, research R-2), every read and write narrows to the products the administrator may
see: the list and summaries add `adminProductVisibilityPort.productPredicate(scope, { productId:
'"pr"."product_id"' })` to their query, a detail or a write on a review of an invisible product
answers `404 PRODUCT_REVIEW_NOT_FOUND`, and `bulk-moderate` fails such ids with that code. Absent →
unrestricted, as the port's JSDoc prescribes.

| Method | Path | Permission | Command |
| --- | --- | --- | --- |
| GET | `/api/v1/admin/product-reviews` | `product_reviews:read` | — |
| GET | `/api/v1/admin/product-reviews/:id` | `product_reviews:read` | — |
| POST | `/api/v1/admin/product-reviews/:id/approve` | `product_reviews:moderate` | `product_review.approve` |
| POST | `/api/v1/admin/product-reviews/:id/reject` | `product_reviews:moderate` | `product_review.reject` |
| PUT | `/api/v1/admin/product-reviews/:id/content` | `product_reviews:moderate` | `product_review.redact` |
| POST | `/api/v1/admin/product-reviews/bulk-moderate` | `product_reviews:moderate` | one `product_review.approve` / `.reject` per id |
| PUT | `/api/v1/admin/product-reviews/:id/reply` | `product_reviews:moderate` | `product_review.reply_set` |
| DELETE | `/api/v1/admin/product-reviews/:id/reply` | `product_reviews:moderate` | `product_review.reply_remove` |
| POST | `/api/v1/admin/product-reviews/:id/reports/dismiss` | `product_reviews:moderate` | `product_review.reports_dismiss` |
| DELETE | `/api/v1/admin/product-reviews/:id` | `product_reviews:moderate` | `product_review.remove` |
| GET | `/api/v1/admin/product-reviews/summaries?productId=` | `product_reviews:read` | — |

## List — `GET /api/v1/admin/product-reviews`

Query (`productReviewAdminListQuerySchema`): `status` (`pending` default | `approved` | `rejected` |
`all`), `salesChannelId`, `language`, `rating` (1–5), `verified` (bool), `reported` (bool → `open_report_count > 0`),
`verification` (`order` | `source` | `none`), `source` (`storefront` | `import`), `productId`,
`customerAccountId`, `redacted` (bool), `q` (title/body/display name
`ilike`, ≥ 2 chars), `sort` (`oldest` default for pending, `newest`, `rating_asc`, `rating_desc`,
`reports_desc`), `page`, `pageSize` (≤ 100).

**Pending queue (review S7, FR-020).** With `status = pending`, `rating` and the `rating_*` sorts are
refused `400 VALIDATION_FAILED` (the pending queue is worked oldest first, never by rating). The
response carries `oldestPendingAt: string | null` (the oldest pending review in the admin's reach,
whatever the page) so the queue can show its age.

Row (`productReviewAdminRowSchema`): every field of the public shape plus `productId`, `productName`
(effective at the review's channel, `catalogProductAvailabilityPort.effectiveTexts`; null if the
product is gone), `productSku`, `salesChannelId`, `status`, `rejectionReason`, `internalNote`,
`source`, `verificationBasis`, `verifiedOrderId` (operators may open the order), `verifiedCheckedAt`, `verificationLost`,
`redactedAt`, `redactionReason`, `externalSource`, `externalId`, `customerAccountId`, `customerName` (from
`customerAccountReadPort`, null when absent), `openReportCount`, `moderatedByAdminUserId`,
`statusChangedAt`, `updatedAt`, `version`.

**The verifying order** *(PR B3a)*. A review's verifying order can belong to an organisation the
operator does not reach (a head-office buyer who qualified through a subsidiary's order). So
`verifiedOrderId` is answered only when `orderReadPort.findById`, asked in the **operator's own
ambient scope** — never inside a system scope — returns that order; otherwise it is `null`, and the
row still answers `verificationBasis: 'order'`, `verification: 'order'` and `verifiedCheckedAt`. A
review whose mark was dropped answers only that it is not confirmed (`verification: 'none'`,
`verificationBasis: null`), that it was confirmed once (`verificationLost: true`, *PR B4*) and when it
was last checked (`verifiedCheckedAt`): no order, no organisation, no reason. An author's edit without a
qualifying order answers `verificationLost: false`, because the new text was never confirmed.

**The customer's name** *(PR B4)*. `customerName` is answered only to an administrator who also holds
`customers:read`; otherwise it is `null`. `q` never matches it: the search reads the title, the text and
the public name.

Detail adds `reports: Array<{ id, reason, status, createdAt }>` (no reporter identity beyond a count
per reason — the review screens do not show reporters in v1; the audit log records the acting customer,
as for every customer write).

## Writes

- `approve` body `{ expectedVersion: number }` → row. `409 VERSION_CONFLICT`; approving an approved
  review is a no-op answering the row (no audit entry), whatever version is named.
- `reject` body `{ expectedVersion, reason, internalNote? }` → row. `reason` is required (closed set);
  `other` without `internalNote` → `422 PRODUCT_REVIEW_REJECTION_NOTE_REQUIRED`. Closes open reports.
  No field and no reason code refers to the rating (FR-094).
- `bulk-moderate` body `{ action: 'approve' | 'reject', ids: Array<{ id, expectedVersion }>[1..200],
  reason? (required for reject), internalNote? (required with other) }` → `{ succeeded: uuid[], failed: Array<{ id, code }> }`.
  Each id is its own Command and transaction (FR-022); an out-of-reach id fails as
  `PRODUCT_REVIEW_NOT_FOUND`, and one changed since `expectedVersion` as `VERSION_CONFLICT`, so a text
  edited after the queue was read is never published unread *(PR B3b)*. Ids only: there is no filter-addressed variant. The admin disables both bulk
  decisions while a rating filter or a rating sort is active (admin-surfaces.md); the API cannot know the screen's
  filter, so this is a UI rule with its own component test (review S7).
- `content` PUT (redaction, FR-027) body `{ expectedVersion, reason: 'personal_data' | 'offensive' |
  'other', internalNote? (required with other), title?: string | null, body?: string | null,
  displayName?: string | null }` (strict; at least one of the three; **no `rating`**) → row. Status and
  verification unchanged; `redacted_*` set; `text_review_count` recomputed when title and body become
  empty; event `product_review.redacted.v1`. The audit entry records who (`actorAdminUserId`, from the
  Command Bus), when (the entry time and `redactedAt`), why (`redactionReason`) and what
  (`changedFields`) — never the old or new text, nor the note (research R-15). The admin confirms with *The
  original text will not be kept anywhere and cannot be restored.*
- `reply` PUT body `{ body: string(1..2000) }` → row; DELETE → row (no reply: a no-op answering the
  row). No event: the admin service drops the product's storefront tag after `commandBus.run`.
- `reports/dismiss` → row (`open_report_count = 0`).
- DELETE → `204`. Irreversible; the admin asks for confirmation.
- A redaction's `other` without `internalNote` is refused by the schema (`400 VALIDATION_FAILED`);
  a rejection's by the Command (`422 PRODUCT_REVIEW_REJECTION_NOTE_REQUIRED`), and so is a bulk
  rejection's, before any id is run *(PR B3a)*.

Every write reads the review under a row lock (`select … for update`, refreshed) before it compares
the version, and moves the version by one when it changes the row. The author's Commands take the
author's account lock first and the row lock second; the operator's take the row lock only, and the
summary lock after it, so the two cannot wait on each other in a cycle *(PR B3a)*. Invalid moves —
rejecting a rejected review — answer `422 PRODUCT_REVIEW_INVALID_TRANSITION`.

Every write recomputes the product's summaries when it changes the approved set (research R-10), and
emits its event after commit (contracts/ports-and-events.md).

## Pending notification *(FR-025, PR B3a)*

On `product_review.submitted.v1` with status `pending`, and on `product_review.status_changed.v1` to
`pending`, while `product_reviews.notify_pending` is on and `admin_notifications` is present, one
`all_admins` bell entry (kind `product_reviews.pending`, subject `product_review` / the review id): the
product's name, the channel's name and the date of the oldest pending review, with a `titleMessage`
/ `bodyMessage` and the English sentences. No review text. At most one per review per 24 hours,
claimed on `pending_notified_at` in the same transaction as the entry. No link until the admin
screens exist (PR B4).

## Summaries — `GET /api/v1/admin/product-reviews/summaries?productId=`

`{ productId, channels: Array<{ salesChannelId, reviewCount, averageRating, distribution,
verifiedCount, pendingCount, rejectedDistribution, oldestPendingAt }> }` — per writing channel (not per
pool), for the product editor tab. `rejectedDistribution` is the 1–5 rating distribution of the
product's rejected reviews on that channel (FR-028, review S7), counted from `product_reviews`
directly (rejected reviews are not in the public summary rows).

`channels` is empty for a product without reviews, and equally for one the operator may not see. That
answer is not an error, and the admin does not show it as one *(PR B3b)*.
