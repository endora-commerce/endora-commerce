import type { EmailMailerPort, ReturnAddressSnapshot, TransactionalEmailSender } from '@endora-commerce/contracts';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import type { ReturnCase } from '../entities/return-case.entity.js';
import type { ReturnNotifier } from './return-transition-service.js';
import { buildReturnAuthorizedEmail } from '../email-templates/return-authorized.js';
import { buildReturnRejectedEmail } from '../email-templates/return-rejected.js';
import { nothingComesBack } from '../domain/reimbursement-deadline.js';
import { caseReference } from '../domain/case-reference.js';
import type { CaseLanguageResolver } from './notification-context.js';
import { customerMessageFor, type AccountMessageCode } from './notifications/customer-message.js';
import { returnShippingVariables } from './return-shipping.js';

/** Resolves a customer account's email address (injected to avoid importing
 *  the customer_accounts module's internals into returns). */
export type CustomerEmailResolver = (customerAccountId: string) => Promise<string | null>;

/**
 * Why the authorize / reject e-mail did — or did not — go out (issue #78).
 *
 * Both methods answered `void`, and reaching the transactional sender counted
 * as done: they returned right after the send whatever it reported, so a
 * deactivated template, a transport-less composition and a code with no
 * definition were indistinguishable from a delivered message — and from the
 * legacy-builder path, which is the only one that put an e-mail anywhere in
 * those cases.
 */
export type ReturnEmailNotSentReason =
  /** The case carries no RMA number, so there is no authorization to announce. */
  | 'no_rma'
  /** No address resolves for the case's customer account. */
  | 'no_recipient'
  /** The operator switched this return e-mail off. */
  | 'deactivated'
  /** No mailer is wired behind the sender. */
  | 'no_transport'
  /** No template exists for this code yet. */
  | 'no_definition'
  /**
   * The transport itself declined to send (D-59) — today, an already-accepted
   * `messageId`, so an earlier call delivered the message and this one did not.
   */
  | 'suppressed'
  /** No mail server is configured: the message was only written to the log (issue #186). */
  | 'logged'
  /** The send raised, and the workflow transition stays applied. */
  | 'failed';

export type ReturnEmailResult = { sent: true } | { sent: false; reason: ReturnEmailNotSentReason };

/**
 * Where a send that did not happen is reported. Injectable so a test can read
 * it; defaults to `console.warn`, which is what the rest of this layer uses.
 */
export type ReturnEmailLog = (message: string, context: Record<string, unknown>) => void;

/** Feature 047 — optional transactional-email wiring (admin-editable templates). */
export interface ReturnNotifierEmailOptions {
  getTransactionalEmailSender?: () => TransactionalEmailSender | undefined;
  resolveLanguage?: CaseLanguageResolver;
  log?: ReturnEmailLog;
  /**
   * `specs/181-guest-complaints/` FR-044 — a guest case's current tracking link on the
   * case's channel, `<storefront>/returns/track/<token>`, re-derived at send time; `''` without a base.
   */
  guestTrackingUrl?: (rc: { id: string; salesChannelId: string }, trackingVersion: number, language: string) => Promise<string>;
  /** Issue #3777 — `returns.return_address` of the case's channel, `null` while none is set. Absent: none. */
  returnAddress?: (salesChannelId: string) => Promise<ReturnAddressSnapshot | null>;
}

/** Where one of the two e-mails goes: the account's address, or a guest's (181 research R-7). */
type Recipient = { readonly to: string; readonly guest: null } | { readonly to: string; readonly guest: { code: string; trackingUrl: string } };

/** What the templates tell a return from a complaint by (#3347): "yes" or empty, as `offPlatform` is. */
function kindVariables(rc: ReturnCase): { isReturn: string; isComplaint: string } {
  const complaint = rc.kind === 'complaint';
  return { isReturn: complaint ? '' : 'yes', isComplaint: complaint ? 'yes' : '' };
}

/**
 * ReturnEmailNotifier — feature 046 (US2, FR-017).
 *
 * Sends the authorize / reject notifications through the platform Mailer.
 * Best-effort: the caller (`ReturnAuthorizationService`) already wraps these in
 * a try/catch so a mail failure never blocks the workflow transition — which is
 * exactly why every non-sent path is written to the log here as well as named
 * in the result. That caller discards the result, so the log is what an
 * operator has; a direct caller and the tests read the result.
 *
 * **Which message goes out is unchanged.** The legacy in-code builder still
 * runs only when no sender is wired at all, including when the sender answers
 * `no_definition` — where `templateEmailPort` would fall back. Making returns
 * fall back too is a decision about what mail a client receives, not a
 * reporting repair, so it is named here and in the result rather than slipped
 * in: the reason reaches the log, and nothing is sent silently.
 */
export class ReturnEmailNotifier implements ReturnNotifier {
  private readonly log: ReturnEmailLog;

  constructor(
    private readonly mailer: EmailMailerPort,
    private readonly resolveCustomerEmail: CustomerEmailResolver,
    private readonly emailOptions: ReturnNotifierEmailOptions = {},
  ) {
    this.log = emailOptions.log ?? ((message, context): void => console.warn(message, context));
  }

  private async language(rc: ReturnCase): Promise<string> {
    if (!this.emailOptions.resolveLanguage) return 'en-US';
    try {
      return await this.emailOptions.resolveLanguage(rc);
    } catch {
      return 'en-US';
    }
  }

  async authorized(rc: ReturnCase): Promise<ReturnEmailResult> {
    const kind = 'return_authorized';
    if (!rc.rmaNumber) return this.notSent(rc, kind, 'no_rma');
    const recipient = await this.recipientOf(rc, kind);
    if (!recipient) return this.notSent(rc, kind, 'no_recipient');
    const { to } = recipient;
    const rmaNumber = rc.rmaNumber;
    const sender = this.emailOptions.getTransactionalEmailSender?.();
    try {
      // Issues #3777, #3896 — where the goods go back to, and who pays for it as stated at filing.
      const language = await this.language(rc);
      const shipping = returnShippingVariables(rc, await this.returnAddress(rc), language);
      if (recipient.guest) {
        // A guest has only the template sender: the legacy builder links an account. A guest's
        // complaint is told where to send the goods, never who pays (issue #3777).
        if (!sender) return this.notSent(rc, recipient.guest.code, 'no_transport');
        return await this.sendGuest(sender, rc, recipient.guest.code, to, `${recipient.guest.code}:${rc.id}:${rmaNumber}`, {
          caseReference: caseReference(rc),
          rmaNumber,
          trackingUrl: recipient.guest.trackingUrl,
          returnAddress: shipping.returnAddress,
        });
      }
      if (sender) {
        const outcome = await sender.send({
          code: kind,
          salesChannelId: rc.salesChannelId,
          language,
          to,
          messageId: `${kind}:${rc.id}`,
          variables: {
            rmaNumber,
            returnCaseId: rc.id,
            ...kindVariables(rc),
            goodsExpected: nothingComesBack(rc) ? '' : 'yes',
            goodsNotExpected: nothingComesBack(rc) ? 'yes' : '',
            ...shipping,
          },
          meta: { returnCaseId: rc.id, kind },
        });
        if (outcome.status !== 'sent') return this.notSent(rc, kind, outcome.status);
        return { sent: true };
      }
      const outcome = await this.mailer.send(
        buildReturnAuthorizedEmail({
          to,
          rmaNumber,
          returnCaseId: rc.id,
          kind: rc.kind,
          goodsNotExpected: nothingComesBack(rc),
          returnAddress: shipping.returnAddress,
          costBearer: shipping.costByShop ? 'shop' : shipping.costByCustomer ? 'customer' : null,
        }),
      );
      if (outcome.status !== 'sent') return this.notSent(rc, kind, outcome.status);
      return { sent: true };
    } catch (error) {
      return this.contained(rc, kind, error);
    }
  }

  /** The case channel's return address; a failing reader names none rather than holding the e-mail back. */
  private async returnAddress(rc: ReturnCase): Promise<ReturnAddressSnapshot | null> {
    if (!this.emailOptions.returnAddress) return null;
    try {
      return await this.emailOptions.returnAddress(rc.salesChannelId);
    } catch (error) {
      rethrowIfModuleDisabled(error);
      return null;
    }
  }

  async rejected(rc: ReturnCase): Promise<ReturnEmailResult> {
    const kind = 'return_rejected';
    const recipient = await this.recipientOf(rc, kind);
    if (!recipient) return this.notSent(rc, kind, 'no_recipient');
    const { to } = recipient;
    const reason = rc.rejectionReason ?? '';
    const sender = this.emailOptions.getTransactionalEmailSender?.();
    try {
      if (recipient.guest) {
        if (!sender) return this.notSent(rc, recipient.guest.code, 'no_transport');
        return await this.sendGuest(sender, rc, recipient.guest.code, to, `${recipient.guest.code}:${rc.id}`, {
          caseReference: caseReference(rc),
          rejectionReason: reason,
          trackingUrl: recipient.guest.trackingUrl,
        });
      }
      if (sender) {
        const outcome = await sender.send({
          code: kind,
          salesChannelId: rc.salesChannelId,
          language: await this.language(rc),
          to,
          messageId: `${kind}:${rc.id}`,
          variables: { reason, returnCaseId: rc.id, ...kindVariables(rc) },
          meta: { returnCaseId: rc.id, kind },
        });
        if (outcome.status !== 'sent') return this.notSent(rc, kind, outcome.status);
        return { sent: true };
      }
      const outcome = await this.mailer.send(
        buildReturnRejectedEmail({ to, reason, returnCaseId: rc.id, kind: rc.kind }),
      );
      if (outcome.status !== 'sent') return this.notSent(rc, kind, outcome.status);
      return { sent: true };
    } catch (error) {
      return this.contained(rc, kind, error);
    }
  }

  /**
   * Who receives `kind` about `rc` — `customerMessageFor`'s decision (181 research R-7):
   * the account's address, or a guest case's verified address with its tracking link.
   * `null`: nobody (no account address, an erased guest case, no link to give).
   */
  private async recipientOf(rc: ReturnCase, kind: AccountMessageCode): Promise<Recipient | null> {
    const message = customerMessageFor(rc, kind);
    if (message === null) return null;
    if (message.audience === 'customer') {
      const to = await this.resolveCustomerEmail(message.customerAccountId);
      return to ? { to, guest: null } : null;
    }
    const trackingUrl =
      rc.trackingVersion != null ? ((await this.emailOptions.guestTrackingUrl?.(rc, rc.trackingVersion, await this.language(rc))) ?? '') : '';
    if (trackingUrl === '') return null;
    return { to: message.to, guest: { code: message.code, trackingUrl } };
  }

  private async sendGuest(
    sender: TransactionalEmailSender,
    rc: ReturnCase,
    code: string,
    to: string,
    messageId: string,
    variables: Record<string, string>,
  ): Promise<ReturnEmailResult> {
    const outcome = await sender.send({
      code,
      salesChannelId: rc.salesChannelId,
      language: await this.language(rc),
      to,
      messageId,
      variables,
      meta: { returnCaseId: rc.id, kind: code },
    });
    if (outcome.status !== 'sent') return this.notSent(rc, code, outcome.status);
    return { sent: true };
  }

  /**
   * The tolerance the workflow transition needs, narrowed to what it is for.
   *
   * A switched-off module is a presence answer about the whole operation rather
   * than one message that failed to render, so it travels on. Everything else
   * is contained: the return case has already moved to its new status and must
   * not move back because the customer could not be told.
   */
  private contained(rc: ReturnCase, kind: string, error: unknown): ReturnEmailResult {
    rethrowIfModuleDisabled(error);
    return this.notSent(rc, kind, 'failed', error);
  }

  private notSent(
    rc: ReturnCase,
    kind: string,
    reason: ReturnEmailNotSentReason,
    error?: unknown,
  ): ReturnEmailResult {
    this.log('[returns] the return e-mail was not sent', {
      returnCaseId: rc.id,
      kind,
      reason,
      ...(error === undefined ? {} : { error: error instanceof Error ? error.message : error }),
    });
    return { sent: false, reason };
  }
}
