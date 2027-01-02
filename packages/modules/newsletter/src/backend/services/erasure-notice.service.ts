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

/**
 * A notice still waiting after this long lost its job, and one claimed this long ago lost its attempt: the
 * daily pass sends the first and finishes the second, unsent.
 */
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

/** What one daily pass did: the notices it took up, and how many of those it could not finish. */
export interface ErasureNoticePassResult {
  readonly handled: number;
  readonly failed: number;
}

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
 * Why something failed, as a code: never the error's text, which can quote the address (a mail server's
 * `550 <address>`, a database's key detail).
 */
export function erasureFailureReason(error: unknown): string {
  if (error instanceof ErasureNoticeNotSentError) return error.permanent ? 'refused' : 'not_sent';
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && code.length > 0) return code;
  return error instanceof Error ? error.name : 'unknown';
}

/**
 * Issue #3755 — the notices the two erasures queue in `newsletter_erasure_notices`, sent after their commit.
 *
 * **At most once.** An attempt claims the notice (`claimed_at`, on its own statement) before it hands the
 * message to the transport, and clears the claim only when the transport reports a failure. A notice still
 * claimed is one whose attempt stopped after the claim — sent or not, nobody can tell — and it is finished
 * without another message: a second notice is worse than none.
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
   * once, and then a failure is the last attempt. Never throws but for a module switched off meanwhile: the
   * erasure has committed, and a notice whose clean-up failed here is finished by the daily pass.
   */
  async dispatch(noticeIds: readonly string[]): Promise<void> {
    for (const noticeId of noticeIds) {
      try {
        if (this.deps.enqueue) {
          try {
            await this.deps.enqueue(noticeId);
            continue;
          } catch (error) {
            rethrowIfModuleDisabled(error);
            // The queue refused the job: the notice is sent here instead, once.
            this.deps.log?.warn({ noticeId, reason: erasureFailureReason(error) }, 'newsletter: an erasure notice could not be queued and is sent at once');
          }
        }
        await this.#sendOnce(noticeId);
      } catch (error) {
        rethrowIfModuleDisabled(error);
        this.deps.log?.warn({ noticeId, reason: erasureFailureReason(error) }, 'newsletter: an erasure notice is left to the daily pass');
      }
    }
  }

  /** Queues what an erasure pass left behind. One that cannot be queued waits for the daily pass. Never sends here. */
  async queue(noticeIds: readonly string[]): Promise<void> {
    for (const noticeId of noticeIds) {
      try {
        await this.deps.enqueue?.(noticeId);
      } catch (error) {
        rethrowIfModuleDisabled(error);
        this.deps.log?.warn({ noticeId, reason: erasureFailureReason(error) }, 'newsletter: an erasure notice is left to the daily pass');
      }
    }
  }

  async #sendOnce(noticeId: string): Promise<void> {
    try {
      await this.deliver(noticeId);
    } catch (error) {
      rethrowIfModuleDisabled(error);
      // A notice sent here has no other attempt: it is given up, so its address goes now.
      this.deps.log?.warn({ noticeId, reason: erasureFailureReason(error) }, 'newsletter: an erasure notice was not sent');
      await this.giveUp(noticeId);
    }
  }

  /**
   * One attempt. A failure throws {@link ErasureNoticeNotSentError} and leaves the row for the next one; a
   * sent message, or one that is no longer to be sent, is finished. A notice another attempt claimed is not
   * sent: it is finished once that claim is older than the repair window, and left alone before.
   */
  async deliver(noticeId: string): Promise<ErasureNoticeOutcome> {
    const em = this.deps.emFactory();
    const notice = await em.findOne(NewsletterErasureNotice, { id: noticeId });
    if (!notice) return 'gone';
    if (notice.finishedAt) {
      await this.#finish(noticeId);
      return 'gone';
    }
    if (notice.claimedAt) {
      if (notice.claimedAt.getTime() < this.#repairBefore().getTime()) await this.#finish(noticeId);
      return 'gone';
    }
    const bounced = (await em.count(NewsletterSuppression, { email: notice.email, reason: 'bounce' })) > 0;
    if (bounced) {
      await this.#finish(noticeId);
      return 'not_sent';
    }
    // command-coverage-ignore: the bookkeeping of a message after the erasure Command that queued it, which
    // is the audited write; there is no domain state here to undo.
    const claimed = await em.nativeUpdate(NewsletterErasureNotice, { id: noticeId, claimedAt: null, finishedAt: null }, { claimedAt: new Date() });
    if (claimed === 0) return 'gone';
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
      // The transport said it did not send: the next attempt may. A claim that cannot be released stays,
      // and the notice is then taken as sent — at most once.
      await em.nativeUpdate(NewsletterErasureNotice, { id: noticeId }, { claimedAt: null });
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

  /**
   * The daily pass: finishes the half-finished and the stale claimed notices without sending them, and sends
   * the ones whose job was lost. One that fails is logged by its id and a reason code and left for the next
   * pass; the rest go on.
   */
  async reconcile(): Promise<ErasureNoticePassResult> {
    const overdue = await this.deps.emFactory().find(NewsletterErasureNotice, this.#overdue(), { orderBy: { createdAt: 'asc' }, limit: 500 });
    let failed = 0;
    for (const notice of overdue) {
      try {
        if (notice.finishedAt || notice.claimedAt) await this.#finish(notice.id);
        else await this.dispatch([notice.id]);
      } catch (error) {
        rethrowIfModuleDisabled(error);
        failed += 1;
        this.deps.log?.warn({ noticeId: notice.id, reason: erasureFailureReason(error) }, 'newsletter: an erasure notice is left to the next daily pass');
      }
    }
    return { handled: overdue.length, failed };
  }

  /** Whether a notice waits that {@link clearWaiting} would take. */
  async hasWaiting(): Promise<boolean> {
    return (await this.deps.emFactory().count(NewsletterErasureNotice, this.#notInFlight())) > 0;
  }

  /**
   * While the newsletter is off nobody sends what still waits, so its address goes now: every notice is
   * finished unsent, but for one an attempt took a moment ago, which finishes it itself or is taken the
   * next day. `deliveries` is the port the erasure pass was handed.
   */
  async clearWaiting(deliveries: EmailDeliveryMessageErasurePort): Promise<void> {
    const waiting = await this.deps.emFactory().find(NewsletterErasureNotice, this.#notInFlight(), { orderBy: { createdAt: 'asc' } });
    for (const { id } of waiting) {
      try {
        await this.#finish(id, deliveries);
      } catch (error) {
        rethrowIfModuleDisabled(error);
        this.deps.log?.warn({ noticeId: id, reason: erasureFailureReason(error) }, 'newsletter: an erasure notice is left to the next daily pass');
      }
    }
  }

  #notInFlight() {
    return { $or: [{ finishedAt: { $ne: null } }, { claimedAt: null }, { claimedAt: { $lt: this.#repairBefore() } }] };
  }

  #repairBefore(): Date {
    return new Date(Date.now() - ERASURE_NOTICE_REPAIR_AFTER_MS);
  }

  #overdue() {
    const before = this.#repairBefore();
    return {
      $or: [
        { finishedAt: { $ne: null } },
        { claimedAt: { $lt: before } },
        { claimedAt: null, createdAt: { $lt: before } },
      ],
    };
  }

  /** Marks the notice finished, takes its address out of the delivery log, then deletes it. */
  async #finish(noticeId: string, deliveries: EmailDeliveryMessageErasurePort = this.deps.deliveries): Promise<void> {
    // command-coverage-ignore: the clean-up of a message's own bookkeeping after the erasure Command that
    // queued it, which is the audited write; there is no domain state here to undo.
    const em = this.deps.emFactory();
    await em.nativeUpdate(NewsletterErasureNotice, { id: noticeId, finishedAt: null }, { finishedAt: new Date() });
    await deliveries.anonymizeForMessage(erasureNoticeMessageId(noticeId));
    await em.nativeDelete(NewsletterErasureNotice, { id: noticeId });
  }
}
