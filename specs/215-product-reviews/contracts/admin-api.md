# Contract: admin API

All routes under `/api/v1/admin/product-reviews`, registered through `ctx.routes`, gated by
`requireAdmin('<code>')` as the route's `preHandler` (`module-admin-surfaces.md` item 3). Reads run
under the admin's tenant context: a scoped admin sees reviews of their organisations only, and an
out-of-reach id answers `404 PRODUCT_REVIEW_NOT_FOUND` exactly like a missing one (Principle XI).

| Method | Path | Permission | Command |
| --- | --- | --- | --- |
| GET | `/api/v1/admin/product-reviews` | `product_reviews:read` | — |
| GET | `/api/v1/admin/product-reviews/:id` | `product_reviews:read` | — |
| POST | `/api/v1/admin/product-reviews/:id/approve` | `product_reviews:moderate` | `product_review.approve` |
| POST | `/api/v1/admin/product-reviews/:id/reject` | `product_reviews:moderate` | `product_review.reject` |
| POST | `/api/v1/admin/product-reviews/bulk-moderate` | `product_reviews:moderate` | one `product_review.approve` / `.reject` per id |
| PUT | `/api/v1/admin/product-reviews/:id/reply` | `product_reviews:moderate` | `product_review.reply_set` |
| DELETE | `/api/v1/admin/product-reviews/:id/reply` | `product_reviews:moderate` | `product_review.reply_remove` |
| POST | `/api/v1/admin/product-reviews/:id/reports/dismiss` | `product_reviews:moderate` | `product_review.reports_dismiss` |
| DELETE | `/api/v1/admin/product-reviews/:id` | `product_reviews:moderate` | `product_review.remove` |
| GET | `/api/v1/admin/product-reviews/summaries?productId=` | `product_reviews:read` | — |

## List — `GET /api/v1/admin/product-reviews`

Query (`productReviewAdminListQuerySchema`): `status` (`pending` default | `approved` | `rejected` |
`all`), `salesChannelId`, `language`, `rating` (1–5), `verified` (bool), `reported` (bool → `open_report_count > 0`),
`source` (`storefront` | `import`), `productId`, `customerAccountId`, `q` (title/body/display name
`ilike`, ≥ 2 chars), `sort` (`oldest` default for pending, `newest`, `rating_asc`, `rating_desc`,
`reports_desc`), `page`, `pageSize` (≤ 100).

Row (`productReviewAdminRowSchema`): every field of the public shape plus `productId`, `productName`
(effective at the review's channel, `catalogProductAvailabilityPort.effectiveTexts`; null if the
product is gone), `productSku`, `salesChannelId`, `status`, `rejectionReason`, `internalNote`,
`source`, `externalSource`, `externalId`, `customerAccountId`, `customerName` (from
`customerAccountReadPort`, null when absent), `openReportCount`, `moderatedByAdminUserId`,
`statusChangedAt`, `updatedAt`, `version`.

Detail adds `reports: Array<{ id, reason, status, createdAt }>` (no reporter identity beyond a count
per reason — reporters are not shown to operators in v1).

## Writes

- `approve` body `{ expectedVersion: number }` → row. `409 VERSION_CONFLICT`; approving an approved
  review is a no-op answering the row (no audit entry).
- `reject` body `{ expectedVersion, reason, internalNote? }` → row. Closes open reports.
- `bulk-moderate` body `{ action: 'approve' | 'reject', ids: uuid[1..200], reason? (required for
  reject), internalNote? }` → `{ succeeded: uuid[], failed: Array<{ id, code }> }`. Each id is its own
  Command and transaction (FR-022); an out-of-reach id fails as `PRODUCT_REVIEW_NOT_FOUND`.
- `reply` PUT body `{ body: string(1..2000) }` → row; DELETE → row.
- `reports/dismiss` → row (`open_report_count = 0`).
- DELETE → `204`. Irreversible; the admin asks for confirmation.

Every write recomputes the product's summaries when it changes the approved set (research R-10), and
emits its event after commit (contracts/ports-and-events.md).

## Summaries — `GET /api/v1/admin/product-reviews/summaries?productId=`

`{ productId, channels: Array<{ salesChannelId, reviewCount, averageRating, distribution,
verifiedCount, pendingCount }> }` — per writing channel (not per pool), for the product editor tab.
