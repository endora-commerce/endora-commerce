import type { EntityManager } from '@mikro-orm/postgresql';
import {
  describeEmailFailure,
  type EmailDeliveryMessageErasurePort,
  type TemplateEmailPort,
} from '@endora-commerce/contracts';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import { formatKeptUntil, NEWSLETTER_ERASURE_NOTICE_EMAIL_CODE } from '../email-templates/transactional-defaults.js';
import { NewsletterErasureNotice } from '../entities/newsletter-erasure-notice.entity.js';
import { NewsletterSuppression } from '../entities/newsletter-suppression.entity.js';

/** A notice still waiting after this long lost its job; the daily pass sends it (or finishes it). */
export const ERASURE_NOTICE_REPAIR_AFTER_MS = 60 * 60_000;

/** The message id of one notice: what its delivery records are found by when the address goes. */
export const erasureNoticeMessageId = (noticeId: string): string => `newsletter-erasure-notice-${noticeId}`;

/** Why an attempt sent nothing, without the address: the queue keeps this error, not the one it stands for. */
export class ErasureNoticeNotSentError extends Error {
  override readonly name = 'ErasureNoticeNotSentError';
  /** The mail server refused the e-mail for good; another attempt is refused too. */
  readonly permanent: boolean;

  constructor(error: unknown) {
    const { text, permanent } = describeEmailFailure(error);
    super(`the erasure notice was not sent: ${text}`);
    this.permanent = permanent;
  }
}

export type ErasureNoticeOutcome = 'sent' | 'not_sent' | 'gone';

export interface ErasureNoticeDeps {
  readonly emFactory: () => EntityManager;
  /** `templateEmailPort`, owned by `transactional_emails`, which is never off. */
  readonly templateEmail: TemplateEmailPort;
  /** `emailDeliveryMessageErasurePort`, owned by `email`, which is never off. */
  readonly deliveries: EmailDeliveryMessageErasurePort;
  /** Queues one notice's job (the `newsletter.erasure-notice` queue); absent: sent at once, here. */
  readonly enqueue?: ((noticeId: string) => Promise<unknown>) | undefined;
  readonly log?: { warn(context: Record<string, unknown>, message: string): void };
}

/**
 * Issue #3755 — the notices the two erasures queue in `newsletter_erasure_notices`, sent after their commit.
 *
 * **The address leaves when the message is done** (ruling 4). The notice is the one thing that writes an
 * erased address down after the erasure: into its own row, and — by the transport seam — into the delivery
 * log, whose anonymisation ran before it and does not come back. So once the message is sent, or has been
 * given up, the row is marked finished, the delivery records of its message id lose the address
 * (`emailDeliveryMessageErasurePort`, not by address: the address's other records are not this module's),
 * and the row is deleted. A row marked finished whose clean-up did not complete is finished by the daily
 * pass, and never sent again.
 *
 * It goes out from the subscriber's sales channel, in their language, and not to an address that has
 * hard-bounced since: that is asked again here, before the send.
 */
export class NewsletterErasureNotices {
  constructor(private readonly deps: ErasureNoticeDeps) {}

  /**
   * Sends what one erasure queued: through the queue, or — where there is none, or it refuses the job — at
   * once, and then a failure is the last attempt. Never throws: the erasure has committed.
   */
  async dispatch(noticeIds: readonly string[]): Promise<void> {
    for (const noticeId of noticeIds) {
      if (this.deps.enqueue) {
        try {
          await this.deps.enqueue(noticeId);
          continue;
        } catch (error) {
          // The queue refused the job: the notice is sent here instead, once.
          this.deps.log?.warn({ noticeId, error: error instanceof Error ? error.message : String(error) }, 'newsletter: an erasure notice could not be queued and is sent at once');
        }
      }
      await this.#sendOnce(noticeId);
    }
  }

  async #sendOnce(noticeId: string): Promise<void> {
    try {
      await this.deliver(noticeId);
    } catch (error) {
      rethrowIfModuleDisabled(error);
      // A notice sent here has no other attempt: it is given up, so its address goes now.
      this.deps.log?.warn({ noticeId, error: error instanceof Error ? error.message : String(error) }, 'newsletter: an erasure notice was not sent');
      await this.giveUp(noticeId);
    }
  }

  /**
   * One attempt. A failure throws {@link ErasureNoticeNotSentError} and leaves the row for the next one; a
   * sent message, or one that is no longer to be sent, is finished.
   */
  async deliver(noticeId: string): Promise<ErasureNoticeOutcome> {
    const em = this.deps.emFactory();
    const notice = await em.findOne(NewsletterErasureNotice, { id: noticeId });
    if (!notice) return 'gone';
    if (notice.finishedAt) {
      await this.#finish(noticeId);
      return 'gone';
    }
    const bounced = (await em.count(NewsletterSuppression, { email: notice.email, reason: 'bounce' })) > 0;
    if (bounced) {
      await this.#finish(noticeId);
      return 'not_sent';
    }
    try {
      await this.deps.templateEmail.trySend({
        code: NEWSLETTER_ERASURE_NOTICE_EMAIL_CODE,
        to: notice.email,
        messageId: erasureNoticeMessageId(notice.id),
        variables: { keptUntil: formatKeptUntil(notice.keptUntil, notice.language ?? null) },
        salesChannelId: notice.salesChannelId ?? null,
        language: notice.language ?? null,
      });
    } catch (error) {
      rethrowIfModuleDisabled(error);
      throw new ErasureNoticeNotSentError(error);
    }
    await this.#finish(noticeId);
    return 'sent';
  }

  /** The last attempt failed: the notice is given up, and its address goes from the row and the log. */
  async giveUp(noticeId: string): Promise<void> {
    await this.#finish(noticeId);
  }

  /** Whether the daily pass has anything to do: a notice that waited too long, or one left half finished. */
  async hasWork(): Promise<boolean> {
    return (await this.deps.emFactory().count(NewsletterErasureNotice, this.#overdue())) > 0;
  }

  /** The daily pass: finishes the half-finished notices and sends the ones whose job was lost. */
  async reconcile(): Promise<number> {
    const overdue = await this.deps.emFactory().find(NewsletterErasureNotice, this.#overdue(), { orderBy: { createdAt: 'asc' }, limit: 500 });
    for (const notice of overdue) {
      if (notice.finishedAt) await this.#finish(notice.id);
      else await this.dispatch([notice.id]);
    }
    return overdue.length;
  }

  #overdue() {
    return { $or: [{ finishedAt: { $ne: null } }, { createdAt: { $lt: new Date(Date.now() - ERASURE_NOTICE_REPAIR_AFTER_MS) } }] };
  }

  /** Marks the notice finished, takes its address out of the delivery log, then deletes it. */
  async #finish(noticeId: string): Promise<void> {
    // command-coverage-ignore: the clean-up of a message's own bookkeeping after the erasure Command that
    // queued it, which is the audited write; there is no domain state here to undo.
    const em = this.deps.emFactory();
    await em.nativeUpdate(NewsletterErasureNotice, { id: noticeId, finishedAt: null }, { finishedAt: new Date() });
    await this.deps.deliveries.anonymizeForMessage(erasureNoticeMessageId(noticeId));
    await em.nativeDelete(NewsletterErasureNotice, { id: noticeId });
  }
}
