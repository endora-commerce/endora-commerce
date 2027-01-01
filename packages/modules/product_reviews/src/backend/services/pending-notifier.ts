import type { EntityManager } from '@mikro-orm/postgresql';
import {
  PRODUCT_REVIEW_EVENTS,
  type AdminNotificationMessage,
  type AdminNotificationRecordPort,
  type RecordAdminNotificationInput,
} from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { withSystemScope } from '@endora-commerce/platform/tenancy';

/**
 * The bell entry about a review waiting for moderation (`specs/215-product-reviews/` FR-025,
 * contracts/admin-api.md *Pending notification*).
 *
 * **Order.** The setting first (`product_reviews.notify_pending`), then the presence of
 * `admin_notifications`, decided **before** its port is resolved and outside any `try`: the module
 * only degrades without the bell (`degrades-without`), and a refusal caught behind the call would be
 * indistinguishable from a defect. Nothing here catches anything.
 *
 * **Once per review per 24 hours**, however often its author edits it: the claim on
 * `pending_notified_at` and the entry are written in one Command's transaction, so two events at once
 * cannot both announce it, and a refused entry gives the claim back.
 *
 * **What it says.** The product's name, the channel's name and the date of the oldest review in the
 * queue — never a text of the review, nor whose it is. It links the moderation queue,
 * `/product-reviews`, which opens on the reviews waiting.
 *
 * **Scope.** The queue is every organisation's and the entry is for every administrator, so the run
 * widens to the system scope under a named reason; the subscriber may run in the author's request.
 */

export const PRODUCT_REVIEW_NOTIFY_PENDING_ACTION = 'product_review.notify_pending';
export const PRODUCT_REVIEWS_PENDING_NOTIFICATION_KIND = 'product_reviews.pending';
/** The admin screen the entry opens: the moderation queue (`src/admin/index.ts`). */
export const PRODUCT_REVIEWS_QUEUE_PATH = '/product-reviews';
export const PRODUCT_REVIEWS_PENDING_SCOPE_REASON = 'product_reviews: tell the administrators of a review waiting for moderation';

const SOURCE_MODULE_ID = 'product_reviews';
const DAY_MS = 24 * 60 * 60 * 1000;
/** The longest sentence `admin_notifications` stores as an entry's `title`. */
const BELL_TITLE_MAX_LENGTH = 255;

export type PendingNotifyOutcome = 'recorded' | 'already-notified' | 'not-present' | 'off' | 'ignored';

interface PendingText {
  title: string;
  titleMessage: AdminNotificationMessage;
  body: string;
  bodyMessage: AdminNotificationMessage;
}

const message = (key: string, params: Record<string, string>): AdminNotificationMessage => ({
  scope: SOURCE_MODULE_ID,
  key: `notifications.${key}`,
  params,
});

const bellTitle = (sentence: string): string =>
  sentence.length <= BELL_TITLE_MAX_LENGTH ? sentence : `${sentence.slice(0, BELL_TITLE_MAX_LENGTH - 1)}…`;

/** The sentences, each beside its key. A product without a name has a sentence of its own. */
export function pendingNotificationText(facts: { product: string | null; channel: string; oldest: Date }): PendingText {
  const oldest = facts.oldest.toISOString().slice(0, 10);
  const body = {
    body: `The oldest review waiting for moderation was written on ${oldest}.`,
    bodyMessage: message('pending.body', { oldest }),
  };
  if (facts.product === null) {
    return {
      title: bellTitle(`A review on ${facts.channel} is waiting for moderation`),
      titleMessage: message('pendingUnnamed.title', { channel: facts.channel }),
      ...body,
    };
  }
  return {
    title: bellTitle(`A review of ${facts.product} on ${facts.channel} is waiting for moderation`),
    titleMessage: message('pending.title', { product: facts.product, channel: facts.channel }),
    ...body,
  };
}

export interface PendingNotifierDeps {
  /** `product_reviews.notify_pending`, platform-wide. */
  readonly notifyPending: () => Promise<boolean>;
  readonly isPresent: (moduleId: string) => boolean;
  /** Resolved only after `isPresent('admin_notifications')` answered yes. */
  readonly adminNotifications: () => Pick<AdminNotificationRecordPort<EntityManager>, 'recordWithin'>;
  readonly commandBus: Pick<CommandBus, 'run'>;
  /** The product's name at the channel's default language (null when it has none) and the channel's. */
  readonly names: (productId: string, salesChannelId: string) => Promise<{ product: string | null; channel: string }>;
  readonly now?: () => Date;
}

export interface PendingNotifier {
  onReviewEvent(eventName: string, payload: unknown): Promise<PendingNotifyOutcome>;
}

interface ReviewFacts {
  readonly reviewId: string;
  readonly productId: string;
  readonly salesChannelId: string;
}

/** The review a payload says entered `pending`, or null. */
function enteredPending(eventName: string, payload: unknown): ReviewFacts | null {
  if (payload === null || typeof payload !== 'object') return null;
  const event = payload as Record<string, unknown>;
  const pending =
    (eventName === PRODUCT_REVIEW_EVENTS.SUBMITTED && event['status'] === 'pending') ||
    (eventName === PRODUCT_REVIEW_EVENTS.STATUS_CHANGED && event['to'] === 'pending');
  const { reviewId, productId, salesChannelId } = event;
  if (!pending || typeof reviewId !== 'string' || typeof productId !== 'string' || typeof salesChannelId !== 'string') return null;
  return { reviewId, productId, salesChannelId };
}

function notifyPendingCommand(
  review: ReviewFacts,
  now: Date,
  record: (tx: EntityManager, oldest: Date) => void,
): Command<PendingNotifyOutcome> {
  return {
    action: PRODUCT_REVIEW_NOTIFY_PENDING_ACTION,
    objectType: 'product_review',
    objectId: review.reviewId,
    run: async ({ em }) => {
      const tx = em as EntityManager;
      const connection = tx.getConnection();
      const claimed = (await connection.execute(
        `update "product_reviews" set "pending_notified_at" = ?
          where "id" = ? and "status" = 'pending'
            and ("pending_notified_at" is null or "pending_notified_at" <= ?)
          returning "id"`,
        [now, review.reviewId, new Date(now.getTime() - DAY_MS)],
        'all',
        tx.getTransactionContext(),
      )) as unknown[];
      if (claimed.length === 0) return { result: 'already-notified', skipAudit: true };
      const [row] = (await connection.execute(
        `select min("status_changed_at") as "oldest" from "product_reviews" where "status" = 'pending'`,
        [],
        'all',
        tx.getTransactionContext(),
      )) as Array<{ oldest: Date | string | null }>;
      record(tx, row?.oldest ? new Date(row.oldest) : now);
      return {
        result: 'recorded',
        before: null,
        after: { id: review.reviewId, productId: review.productId, salesChannelId: review.salesChannelId },
      };
    },
  };
}

export function createPendingNotifier(deps: PendingNotifierDeps): PendingNotifier {
  return {
    async onReviewEvent(eventName, payload) {
      const review = enteredPending(eventName, payload);
      if (review === null) return 'ignored';
      if (!(await deps.notifyPending())) return 'off';
      if (!deps.isPresent('admin_notifications')) return 'not-present';
      const names = await deps.names(review.productId, review.salesChannelId);
      const now = deps.now?.() ?? new Date();
      return withSystemScope(PRODUCT_REVIEWS_PENDING_SCOPE_REASON, () =>
        deps.commandBus.run(
          notifyPendingCommand(review, now, (tx, oldest) => {
            const input: RecordAdminNotificationInput = {
              audience: 'all_admins',
              kind: PRODUCT_REVIEWS_PENDING_NOTIFICATION_KIND,
              subjectType: 'product_review',
              subjectId: review.reviewId,
              ...pendingNotificationText({ ...names, oldest }),
              // The queue, not the review: the queue is what the entry asks the operator to work.
              linkPath: PRODUCT_REVIEWS_QUEUE_PATH,
              sourceModuleId: SOURCE_MODULE_ID,
            };
            deps.adminNotifications().recordWithin(tx, input);
          }),
        ),
      );
    },
  };
}
