import {
  PRODUCT_REVIEW_REQUEST_CONSENT_PURPOSE,
  uuidSchema,
  type CommunicationConsentPort,
  type OrderReadPort,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { REQUEST_DELAY_MAX_DAYS } from './request-delay.js';
import { scheduleReviewRequestCommand } from '../commands/review-request-schedule.command.js';

/**
 * From an order's status to one scheduled review request (`specs/215-product-reviews/` FR-060,
 * research R-14).
 *
 * A producer and nothing more (Principle X): it writes the row the sweep reads, and sends nothing. A
 * row is written only for a customer who has agreed; the sweep asks again before it sends.
 */

export const ORDER_STATUS_CHANGED_EVENT = 'order.status_changed.v1';
export const PRODUCT_REVIEWS_SCHEDULE_REQUEST_REASON =
  'product_reviews: read the order whose status may ask its customer for a review';

const DAY_MS = 24 * 60 * 60 * 1000;

export type ScheduleOutcome = 'scheduled' | 'already-scheduled' | 'no-consent' | 'off' | 'ignored';

export interface ReviewRequestSchedulerDeps {
  /** `request_trigger_status`, platform-wide. */
  readonly triggerStatus: () => Promise<string>;
  /** `request_delay_days`, platform-wide, as stored. */
  readonly delayDays: () => Promise<number>;
  /** Whether the channel sends review requests. */
  readonly requestsOffered: (salesChannelId: string) => Promise<boolean>;
  readonly orders: () => Pick<OrderReadPort, 'findById'>;
  readonly consents: () => Pick<CommunicationConsentPort, 'activeAmong'>;
  readonly commandBus: Pick<CommandBus, 'run'>;
  readonly now?: () => Date;
}

export interface ReviewRequestScheduler {
  onOrderStatusChanged(payload: unknown): Promise<ScheduleOutcome>;
}

/** The stored delay, held to what can be written. */
export function clampDelayDays(value: number): number {
  return Math.min(REQUEST_DELAY_MAX_DAYS, Math.max(0, Math.trunc(value)));
}

/** The part of the event this module reads; `null` for a payload that is not one. */
function changeOf(payload: unknown): { orderId: string; salesChannelId: string; to: string } | null {
  const { orderId, salesChannelId, to } = (payload ?? {}) as Record<string, unknown>;
  const [order, channel] = [uuidSchema.safeParse(orderId), uuidSchema.safeParse(salesChannelId)];
  if (!order.success || !channel.success || typeof to !== 'string') return null;
  return { orderId: order.data, salesChannelId: channel.data, to };
}

export function createReviewRequestScheduler(deps: ReviewRequestSchedulerDeps): ReviewRequestScheduler {
  return {
    async onOrderStatusChanged(payload) {
      const change = changeOf(payload);
      if (change === null) return 'ignored';
      if (change.to !== (await deps.triggerStatus())) return 'ignored';
      if (!(await deps.requestsOffered(change.salesChannelId))) return 'off';
      const now = deps.now?.() ?? new Date();
      return withSystemScope(PRODUCT_REVIEWS_SCHEDULE_REQUEST_REASON, async () => {
        const order = await deps.orders().findById(change.orderId);
        if (order === null) return 'ignored';
        const customerAccountId = order.placedByCustomerAccountId;
        const consented = await deps.consents().activeAmong([customerAccountId], PRODUCT_REVIEW_REQUEST_CONSENT_PURPOSE, order.salesChannelId);
        if (!consented.has(customerAccountId)) return 'no-consent';
        const scheduled = await deps.commandBus.run(
          scheduleReviewRequestCommand({
            orderId: order.id,
            customerAccountId,
            organizationId: order.organizationId,
            salesChannelId: order.salesChannelId,
            dueAt: new Date(now.getTime() + clampDelayDays(await deps.delayDays()) * DAY_MS),
          }),
        );
        return scheduled ? 'scheduled' : 'already-scheduled';
      });
    },
  };
}
