import { randomUUID } from 'node:crypto';
import type { Command } from '@endora-commerce/platform/commands';
import { assertMergeWritable } from '@endora-commerce/platform/tenancy';

export const PRODUCT_REVIEW_REQUEST_SCHEDULE_ACTION = 'product_review_request.schedule';

export interface ReviewRequestDraft {
  readonly orderId: string;
  readonly customerAccountId: string;
  readonly organizationId: string;
  readonly salesChannelId: string;
  readonly dueAt: Date;
}

/**
 * `product_review_request.schedule` — one request per order (`specs/215-product-reviews/` FR-060).
 *
 * The unique order decides, not a look before the insert: a second change of the same order writes and
 * records nothing. The entry names the request, its channel and its status; whose order it is stays in
 * the row, because the audit log is read without Organization reach.
 */
export function scheduleReviewRequestCommand(draft: ReviewRequestDraft): Command<boolean> {
  const id = randomUUID();
  return {
    action: PRODUCT_REVIEW_REQUEST_SCHEDULE_ACTION,
    objectType: 'product_review_request',
    objectId: id,
    run: async ({ em }) => {
      assertMergeWritable('organization', draft.organizationId);
      const inserted = (await em.getConnection().execute(
        `insert into "product_review_requests"
           ("id", "order_id", "customer_account_id", "organization_id", "sales_channel_id", "due_at")
         values (?, ?, ?, ?, ?, ?)
         on conflict ("order_id") do nothing
         returning "id"`,
        [id, draft.orderId, draft.customerAccountId, draft.organizationId, draft.salesChannelId, draft.dueAt],
        'all',
        em.getTransactionContext(),
      )) as unknown[];
      if (inserted.length === 0) return { result: false, skipAudit: true };
      return { result: true, before: null, after: { id, salesChannelId: draft.salesChannelId, status: 'scheduled' } };
    },
  };
}
