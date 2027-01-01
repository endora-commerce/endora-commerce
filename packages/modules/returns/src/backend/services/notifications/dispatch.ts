import { createHash } from 'node:crypto';
import {
  GUEST_VERIFICATION_LINK_VALID_MINUTES,
  type CustomerAccountReadPort,
  type OrganizationDetailsPort,
  type TransactionalEmailSender,
  type WithdrawalAcknowledgementText,
} from '@endora-commerce/contracts';
import type { ReturnAddressSnapshot, ReturnCostBearer } from '@endora-commerce/contracts';
import { ModuleDisabledError, rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import { returnShippingVariables } from '../return-shipping.js';
import { caseReference } from '../../domain/case-reference.js';
import type { DebitNoteEmail } from '../debit-note-email.js';
import type { GuestLinks } from '../guest/guest-tracking-link.js';
import type { AdminBell, BellOutcome } from './admin-bell.js';
import type { CaseLanguageResolver } from '../notification-context.js';
import { acknowledgementPlainText } from './acknowledgement-text.js';
import { acknowledgementAddresses, customerMessageFor, trackingUrlOf, type AccountMessageCode, type GuestMessageCode } from './customer-message.js';
import {
  caseLink,
  formatDay,
  formatReceivedAt,
  formatSubmittedAt,
  kindLabel,
  productList,
  settlementVariables,
  statusNameIn,
  type ReturnsBundle,
  type SettledCase,
} from './messages.js';
import type { RecipientList } from './recipients.js';

/**
 * What one `returns-notifications` job does (`specs/180-off-platform-complaints/`
 * research R-2 – R-5; FR-A02, FR-A03, FR-A10, FR-A20, FR-A31, FR-A50, FR-A51) — the
 * worker's body, written without BullMQ so it can be driven directly. Modelled on
 * `forms`' `NotificationDispatch`.
 *
 * 1. **Presence first.** A module that is off does no work and loses none: the job
 *    fails with `ModuleDisabledError` before anything is read, so it is tried again.
 * 2. **The rows as they are now.** A job carries ids only; a case, comment or status
 *    gone since is simply not mailed.
 * 3. **Every message is the template's**, sent through `transactional_emails`'
 *    sender in the channel's language with a deterministic `messageId`, so a retried
 *    job is suppressed by the sender rather than sent twice (FR-A51).
 * 4. **Every outcome is reported** — `invalid_recipient`, `no_recipient`, and each
 *    status the sender answers other than `sent` — in the report and in the log
 *    operators read, and none of them throws (FR-A50).
 * 5. **A transport failure is rethrown** for BullMQ's retry, after every other
 *    message was tried. What already went out — each shop recipient by key (never
 *    an address), the customer's message, each administrator's bell entry — is
 *    kept on the job's own progress, so the retry repeats none of it.
 */

export type ReturnsNotificationJob =
  | { readonly kind: 'case_submitted'; readonly returnCaseId: string }
  | { readonly kind: 'comment_notify'; readonly returnCaseCommentId: string }
  | { readonly kind: 'status_entered'; readonly returnCaseId: string; readonly statusCode: string; readonly eventId: string }
  /** Issue #905 — a case with a withdrawal statement was cancelled, by the customer or the shop. */
  | { readonly kind: 'withdrawal_cancelled'; readonly returnCaseId: string; readonly by: 'customer' | 'shop' }
  /** `specs/181-guest-complaints/` research R-3 — the verification link, after the row committed. */
  | { readonly kind: 'guest_verification'; readonly verificationId: string }
  /** Issue #3284 — a case was settled: what became of it. */
  | { readonly kind: 'case_settled'; readonly returnCaseId: string }
  /** Issue #3513 — a settled case's debit note was issued: `invoices` mails it to the buyer of the order. */
  | { readonly kind: 'debit_note_issued'; readonly returnCaseId: string }
  /** 181 FR-046 — a replaced tracking link, after Command `return_case.tracking_link.reissue` committed. */
  | { readonly kind: 'guest_link_reissued'; readonly caseId: string; readonly trackingVersion: number };

export interface NotificationCase {
  readonly id: string;
  readonly rmaNumber: string | null;
  readonly kind: 'return' | 'complaint';
  /** `null` = a case without a platform order (phase B). */
  readonly orderId: string | null;
  readonly salesChannelId: string;
  /** `null` = a guest case (`specs/181-guest-complaints/`): no account to look up. */
  readonly customerAccountId: string | null;
  readonly organizationId: string | null;
  readonly submittedAt: Date;
  readonly lines: ReadonlyArray<{ productName: string; quantity: number }>;
  /** 181 — a guest case's contact, its erasure and its tracking version; absent on older stores. */
  readonly contact?: { readonly name: string; readonly email: string } | null;
  readonly personalDataErasedAt?: Date | null;
  readonly trackingVersion?: number | null;
  /** How the case was settled (issue #3284); `null` or absent until it is. */
  readonly settlement?: SettledCase | null;
  /** A guest case's language (issue #3346); absent on older cases. */
  readonly language?: string | null;
  /** Issue #3896 — who pays for sending the goods back, as stated at filing; `null` or absent = nothing. */
  readonly statedCostBearer?: ReturnCostBearer | null;
  /** Issue #3777 — a return delivery method fetches the goods: no address to send them to. */
  readonly returnDeliveryMethodId?: string | null;
}

/** A withdrawal statement, as its acknowledgement repeats it (issue #905). */
export interface NotificationStatement {
  readonly id: string;
  readonly submittedAt: Date;
  /** `null` with the address once the customer's personal data is erased. */
  readonly consumerName: string | null;
  readonly confirmationEmail: string | null;
  readonly orderNumber: string;
  readonly wholeOrder: boolean;
  readonly lines: ReadonlyArray<{ productName: string; quantity: number }>;
  /** What a withdrawal from the whole order left out, because it cannot be returned. */
  readonly notIncluded: ReadonlyArray<{ productName: string; quantity: number }>;
  /** The account number sent with it was no valid one and was not kept. */
  readonly refundAccountRejected: boolean;
  /** Issue #905 — goods are expected back, so the refund may wait for them; not for goods never sent. */
  readonly goodsExpected: boolean;
  readonly acknowledgementSentAt: Date | null;
  /** The copy to the account's own address. */
  readonly copySentAt: Date | null;
}

export interface NotificationComment {
  readonly id: string;
  readonly returnCaseId: string;
  readonly body: string;
  readonly isCustomerVisible: boolean;
  readonly notifyCustomer: boolean;
}

export interface NotificationStatus {
  readonly code: string;
  readonly name: Record<string, string>;
  readonly defaultName: string;
}

/** A guest's verification request, as its e-mail needs it (`specs/181-guest-complaints/`). */
export interface NotificationGuestVerification {
  readonly id: string;
  readonly salesChannelId: string;
  readonly email: string;
  /** The language the link was asked for in. */
  readonly language: string;
  readonly linkExpiresAt: Date;
  readonly redeemedAt: Date | null;
}

/** Where a job reads its rows — called inside the system scope the worker enters. */
export interface NotificationStore {
  loadCase(returnCaseId: string): Promise<NotificationCase | null>;
  /** The case's withdrawal statement, when it was filed with one (issue #905). */
  loadStatement(returnCaseId: string): Promise<NotificationStatement | null>;
  /** The acknowledgement, or its `copy`, reached the mail server at `at`; the first moment is kept. */
  markAcknowledged(statementId: string, copy: boolean, at: Date): Promise<void>;
  /**
   * Issue #905 — claims the acknowledgement for one try until `until`: `false` while another try
   * holds it. A claim of its own, never inside a transaction.
   */
  claimAcknowledgement(statementId: string, now: Date, until: Date): Promise<boolean>;
  /** Lets go of the claim, whatever the try came to. */
  releaseAcknowledgement(statementId: string): Promise<void>;
  loadGuestVerification(verificationId: string): Promise<NotificationGuestVerification | null>;
  loadComment(returnCaseCommentId: string): Promise<NotificationComment | null>;
  loadStatus(code: string): Promise<NotificationStatus | null>;
}

export interface DispatchDeps {
  readonly isPresent: () => boolean;
  readonly store: NotificationStore;
  /** `transactional_emails`' late-bound sender; `undefined` reads as `no_transport`. */
  readonly sender: () => Pick<TransactionalEmailSender, 'send'> | undefined;
  /** `findByEmail`: whether a guest's address belongs to an account, for one sentence (181 FR-025). */
  readonly customers: Pick<CustomerAccountReadPort, 'findById' | 'findByEmail'>;
  readonly organizations: Pick<OrganizationDetailsPort, 'findById'>;
  /** The channel's default language: the shop's own copy (R-5). */
  readonly language: (salesChannelId: string) => Promise<string>;
  /** The language of what is written to the filer of a case (issue #3346). */
  readonly filerLanguage: CaseLanguageResolver;
  /** `returns.time_zone` for the channel, for the filing date. */
  readonly timeZone: (salesChannelId: string) => Promise<string>;
  /**
   * The last instant of the order's statutory withdrawal period as it stands now, with the zone it
   * is counted in: what the storefront shows for the order (issue #905). `null` = not started.
   */
  readonly withdrawalPeriodEnd: (orderId: string) => Promise<{ endsAt: Date; timeZone: string } | null>;
  readonly newCaseRecipients: (salesChannelId: string) => Promise<RecipientList>;
  readonly bell: Pick<AdminBell, 'announceNewCase' | 'announceUnsentAcknowledgement'>;
  /** Issue #3513 — asks `invoices` to mail the case's debit note; `false` when there is nothing to ask. */
  readonly debitNoteEmail: DebitNoteEmail;
  /** The guest's sealed links (`specs/181-guest-complaints/` research R-5). */
  readonly guestLinks: Pick<GuestLinks, 'verificationToken' | 'trackingToken'>;
  /**
   * A sentence of this module's bundle in a language, with parameters — the shop e-mail's
   * "{name} (guest)" (181 FR-050). Absent or failing: the English sentence.
   */
  readonly translate?: (key: string, language: string, params: Record<string, string>) => Promise<string>;
  /**
   * This module's bundle read in an enabled translation language, for the kind
   * label every case e-mail carries (issue #2457). Absent: the English label.
   */
  readonly bundle?: ReturnsBundle;
  readonly now?: () => Date;
  /** The address of the case's channel, without a trailing slash; `''` when there is none. */
  readonly storefrontOrigin: (salesChannelId: string, language: string) => Promise<string>;
  /** The shop's e-mail address and telephone number for its customers; `''` when it has set none. */
  readonly shopContact: (salesChannelId: string) => Promise<string>;
  /** Issue #3777 — `returns.return_address` of the channel, `null` while none is set. Absent: none. */
  readonly returnAddress?: (salesChannelId: string) => Promise<ReturnAddressSnapshot | null>;
  readonly adminBaseUrl: string | null;
  readonly log: (message: string, context: Record<string, unknown>) => void;
}

/** What an earlier attempt of the same job already did, and how to record more of it. */
export interface DispatchAttempt {
  readonly done: readonly string[];
  record(done: readonly string[]): Promise<void>;
}

export type NotificationCode =
  | 'return_new_case'
  | AccountMessageCode
  | GuestMessageCode
  | 'return_withdrawal_acknowledgement'
  | 'return_withdrawal_cancelled'
  | 'return_guest_verification'
  | 'return_guest_link_reissued';

export type MessageStatus =
  | 'sent'
  | 'invalid_recipient'
  | 'no_recipient'
  | 'logged'
  | 'deactivated'
  | 'no_transport'
  | 'no_definition'
  | 'failed';

/**
 * What one try of a withdrawal's acknowledgement came to (issue #905): out, or why not — the
 * sender's answer, `no_recipient` when there is no address, `gone` when the case or the statement is.
 */
/**
 * How a try of an acknowledgement ended. `busy`: another try holds it right now, and this one sent
 * nothing — never a failure, and never shown as one.
 */
export type AcknowledgementOutcome =
  | { readonly sent: true }
  | { readonly sent: false; readonly reason: Exclude<MessageStatus, 'sent'> | 'gone' | 'busy' };

/** How long one try may hold the acknowledgement: past a mail server's timeout, and short of the next pass. */
export const ACKNOWLEDGEMENT_CLAIM_MS = 2 * 60_000;

export interface MessageOutcome {
  readonly code: NotificationCode;
  readonly recipient: 'shop' | 'customer' | 'guest';
  readonly status: MessageStatus;
}

export interface DispatchReport {
  readonly skipped?: 'gone' | 'not_requested';
  readonly messages: MessageOutcome[];
  readonly bell?: BellOutcome;
}

const NOT_SENT = '[returns] the return e-mail was not sent';
const CUSTOMER_KEY = 'customer';
const CUSTOMER_COPY_KEY = 'customer-copy';
const GUEST_KEY = 'guest';
const UNSENT_ACKNOWLEDGEMENT_KEY = 'unsent-acknowledgement';

/** A shop recipient's progress key — a digest, so neither Redis nor a log holds the address. */
export function recipientKey(returnCaseId: string, address: string): string {
  return createHash('sha256').update(`${returnCaseId}\n${address}`).digest('hex').slice(0, 16);
}

/** One job's working state: its progress and its outcomes. */
class Run {
  readonly done: Set<string>;
  readonly messages: MessageOutcome[] = [];
  readonly failures: unknown[] = [];

  constructor(
    private readonly log: DispatchDeps['log'],
    /** What the log names the job by: `{ returnCaseId }`, or `{ verificationId }` for a guest's link. */
    readonly subject: Readonly<Record<string, string>>,
    done: readonly string[],
  ) {
    this.done = new Set(done);
  }

  outcome(code: NotificationCode, recipient: MessageOutcome['recipient'], status: MessageStatus, error?: unknown): void {
    this.messages.push({ code, recipient, status });
    if (status === 'sent') return;
    this.log(NOT_SENT, {
      ...this.subject,
      kind: code,
      recipient,
      reason: status,
      ...(error === undefined ? {} : { error: error instanceof Error ? error.message : String(error) }),
    });
  }
}

export class ReturnsNotificationDispatch {
  constructor(private readonly deps: DispatchDeps) {}

  async dispatch(job: ReturnsNotificationJob, attempt?: DispatchAttempt): Promise<DispatchReport> {
    if (!this.deps.isPresent()) throw new ModuleDisabledError('returns');
    switch (job.kind) {
      case 'case_submitted':
        return this.caseSubmitted(job.returnCaseId, attempt);
      case 'comment_notify':
        return this.commentNotify(job.returnCaseCommentId, attempt);
      case 'status_entered':
        return this.statusEntered(job, attempt);
      case 'withdrawal_cancelled':
        return this.withdrawalCancelled(job, attempt);
      case 'case_settled':
        return this.caseSettled(job.returnCaseId, attempt);
      case 'debit_note_issued':
        return this.debitNoteIssued(job.returnCaseId);
      case 'guest_verification':
        return this.guestVerification(job.verificationId, attempt);
      case 'guest_link_reissued':
        return this.guestLinkReissued(job, attempt);
    }
  }

  /**
   * The hourly retry of an acknowledgement that did not go out (issue #905, design D4.4): this
   * message alone, never the shop's e-mail or the bell again. Answers whether it is sent now.
   */
  async acknowledge(returnCaseId: string): Promise<boolean> {
    return (await this.sendAcknowledgementNow(returnCaseId)).sent;
  }

  /**
   * One try of a withdrawal's acknowledgement, by the hourly retry or an operator's *Send the
   * confirmation again* (issue #905): the same message, the same id, and why it did not go out.
   */
  async sendAcknowledgementNow(returnCaseId: string): Promise<AcknowledgementOutcome> {
    const [rc, statement] = await Promise.all([
      this.deps.store.loadCase(returnCaseId),
      this.deps.store.loadStatement(returnCaseId),
    ]);
    if (!rc || !statement) return { sent: false, reason: 'gone' };
    if (statement.acknowledgementSentAt !== null && statement.copySentAt !== null) return { sent: true };
    // One try at a time: two presses, or a press and the hourly pass, send one message.
    const now = this.deps.now ? this.deps.now() : new Date();
    if (!(await this.deps.store.claimAcknowledgement(statement.id, now, new Date(now.getTime() + ACKNOWLEDGEMENT_CLAIM_MS)))) {
      return { sent: false, reason: 'busy' };
    }
    try {
      // Read again under the claim: a try that held it until now may have sent it.
      const current = await this.deps.store.loadStatement(returnCaseId);
      if (!current) return { sent: false, reason: 'gone' };
      const run = new Run(this.deps.log, { returnCaseId: rc.id }, []);
      const [language, timeZone] = await Promise.all([this.deps.filerLanguage(rc), this.deps.timeZone(rc.salesChannelId)]);
      return await this.sendAcknowledgement(run, rc, current, language, timeZone);
    } finally {
      await this.deps.store.releaseAcknowledgement(statement.id);
    }
  }

  /**
   * The acknowledgement as plain text, for the operator to send or print when the e-mail cannot go
   * out (issue #905): the same content, language and time of receipt as
   * the e-mail. `null` when the case or its statement is gone. Sends nothing.
   */
  async acknowledgementText(returnCaseId: string): Promise<WithdrawalAcknowledgementText | null> {
    const [rc, statement] = await Promise.all([
      this.deps.store.loadCase(returnCaseId),
      this.deps.store.loadStatement(returnCaseId),
    ]);
    if (!rc || !statement) return null;
    const [language, timeZone] = await Promise.all([this.deps.filerLanguage(rc), this.deps.timeZone(rc.salesChannelId)]);
    const account = rc.customerAccountId ? await this.deps.customers.findById(rc.customerAccountId) : null;
    const to = acknowledgementAddresses(statement.confirmationEmail, account);
    const variables = await this.acknowledgementVariables(rc, statement, to.stated ?? '', language, timeZone);
    return acknowledgementPlainText(language, variables);
  }

  // --- the three jobs --------------------------------------------------------------

  private async caseSubmitted(returnCaseId: string, attempt?: DispatchAttempt): Promise<DispatchReport> {
    const rc = await this.deps.store.loadCase(returnCaseId);
    if (!rc) return { skipped: 'gone', messages: [] };
    const run = new Run(this.deps.log, { returnCaseId: rc.id }, attempt?.done ?? []);
    const [language, filerLanguage, timeZone] = await Promise.all([
      this.deps.language(rc.salesChannelId),
      this.deps.filerLanguage(rc),
      this.deps.timeZone(rc.salesChannelId),
    ]);
    const commonIn = async (language: string) => ({
      caseReference: caseReference(rc),
      kindLabel: await kindLabel(rc.kind, language, this.deps.bundle),
      productList: productList(rc.lines),
      submittedAt: formatSubmittedAt(rc.submittedAt, language, timeZone),
    });
    const common = await commonIn(language);

    // The shop (FR-A02): every valid recipient of the case's channel.
    const { recipients, invalid } = await this.deps.newCaseRecipients(rc.salesChannelId);
    for (const _entry of invalid) run.outcome('return_new_case', 'shop', 'invalid_recipient');
    if (recipients.length > 0) {
      const [customer, organization] = await Promise.all([
        rc.customerAccountId ? this.deps.customers.findById(rc.customerAccountId) : Promise.resolve(null),
        rc.organizationId ? this.deps.organizations.findById(rc.organizationId) : Promise.resolve(null),
      ]);
      const variables = {
        caseReference: common.caseReference,
        kindLabel: common.kindLabel,
        customerName: customer
          ? `${customer.firstName} ${customer.lastName}`.trim()
          : await this.guestName(rc, language),
        organizationName: organization?.name ?? '',
        productList: common.productList,
        offPlatform: rc.orderId === null ? 'yes' : '',
        submittedAt: common.submittedAt,
        adminCaseUrl: caseLink(this.deps.adminBaseUrl, rc.id),
      };
      for (const to of recipients) {
        const key = `shop:${recipientKey(rc.id, to)}`;
        if (run.done.has(key)) continue;
        await this.send(run, key, 'shop', {
          code: 'return_new_case',
          salesChannelId: rc.salesChannelId,
          language,
          to,
          messageId: `return_new_case:${rc.id}:${recipientKey(rc.id, to)}`,
          variables,
          meta: { returnCaseId: rc.id, kind: 'return_new_case' },
        });
      }
    }

    // The filer (FR-A10): the account that filed the case, not the order's placer — or
    // the guest, at the verified address, with the tracking link (181 FR-036).
    const statement = await this.deps.store.loadStatement(rc.id);
    const unaddressed = statement !== null && statement.confirmationEmail === null && !rc.personalDataErasedAt;
    if (statement && !unaddressed) {
      // Issue #905 — a withdrawal has one message: the acknowledgement, in place of the confirmation.
      await this.sendAcknowledgement(run, rc, statement, filerLanguage, timeZone);
    } else {
      const own = await commonIn(filerLanguage);
      await this.toCustomer(
        run,
        rc,
        filerLanguage,
        {
          code: 'return_submitted',
          messageId: `return_submitted:${rc.id}`,
          variables: { ...own, caseUrl: caseLink(await this.deps.storefrontOrigin(rc.salesChannelId, filerLanguage), rc.id) },
        },
        {
          messageId: `return_guest_submitted:${rc.id}`,
          variables: { caseReference: own.caseReference, productList: own.productList, submittedAt: own.submittedAt },
        },
      );
    }

    if (unaddressed && !run.done.has(UNSENT_ACKNOWLEDGEMENT_KEY)) {
      // Nowhere to send the acknowledgement: the ordinary confirmation above is all the platform can
      // try, and the administrators are told at once.
      try {
        await this.deps.bell.announceUnsentAcknowledgement({ id: rc.id, reference: common.caseReference });
        run.done.add(UNSENT_ACKNOWLEDGEMENT_KEY);
      } catch (error) {
        if (attempt) await attempt.record([...run.done].sort());
        rethrowIfModuleDisabled(error);
        run.failures.push(error);
      }
    }

    // The bell (FR-A03): after the e-mails, so its failure holds none of them back.
    let bell: BellOutcome | undefined;
    try {
      bell = await this.deps.bell.announceNewCase(
        {
          id: rc.id,
          kind: rc.kind,
          reference: common.caseReference,
          submittedAt: rc.submittedAt,
          // 181 FR-051 — a guest's case reaches only the unrestricted administrators.
          guest: rc.customerAccountId == null,
        },
        { done: run.done },
      );
    } catch (error) {
      // An `admin_notifications` switched off between the presence check and the
      // call answers as itself, after what already went out is recorded, so the
      // retry repeats none of it; any other failure is retried with the rest.
      if (attempt) await attempt.record([...run.done].sort());
      rethrowIfModuleDisabled(error);
      run.failures.push(error);
    }
    return this.finish(run, attempt, bell);
  }

  private async commentNotify(returnCaseCommentId: string, attempt?: DispatchAttempt): Promise<DispatchReport> {
    const comment = await this.deps.store.loadComment(returnCaseCommentId);
    if (!comment) return { skipped: 'gone', messages: [] };
    if (!comment.isCustomerVisible || !comment.notifyCustomer) return { skipped: 'not_requested', messages: [] };
    const rc = await this.deps.store.loadCase(comment.returnCaseId);
    if (!rc) return { skipped: 'gone', messages: [] };
    const run = new Run(this.deps.log, { returnCaseId: rc.id }, attempt?.done ?? []);
    const language = await this.deps.filerLanguage(rc);
    await this.toCustomer(
      run,
      rc,
      language,
      {
        code: 'return_comment_added',
        messageId: `return_comment:${comment.id}`,
        variables: {
          caseReference: caseReference(rc),
          commentBody: comment.body,
          caseUrl: caseLink(await this.deps.storefrontOrigin(rc.salesChannelId, language), rc.id),
        },
      },
      {
        messageId: `return_guest_comment:${comment.id}`,
        variables: { caseReference: caseReference(rc), commentBody: comment.body },
      },
    );
    return this.finish(run, attempt);
  }

  private async statusEntered(
    job: Extract<ReturnsNotificationJob, { kind: 'status_entered' }>,
    attempt?: DispatchAttempt,
  ): Promise<DispatchReport> {
    const [rc, status] = await Promise.all([this.deps.store.loadCase(job.returnCaseId), this.deps.store.loadStatus(job.statusCode)]);
    // A status deleted since sends nothing; a renamed one sends its new name.
    if (!rc || !status) return { skipped: 'gone', messages: [] };
    const run = new Run(this.deps.log, { returnCaseId: rc.id }, attempt?.done ?? []);
    const language = await this.deps.filerLanguage(rc);
    await this.toCustomer(
      run,
      rc,
      language,
      {
        code: 'return_status_entered',
        messageId: `return_status:${job.eventId}`,
        variables: {
          caseReference: caseReference(rc),
          statusName: statusNameIn(status, language),
          caseUrl: caseLink(await this.deps.storefrontOrigin(rc.salesChannelId, language), rc.id),
        },
      },
      {
        messageId: `return_guest_status:${job.eventId}`,
        variables: { caseReference: caseReference(rc), statusName: statusNameIn(status, language) },
      },
    );
    return this.finish(run, attempt);
  }

  /**
   * Issue #3284 — how the case was settled, once per case. The shop's note about
   * a settlement outside it is never sent: the store does not even read it.
   */
  private async caseSettled(returnCaseId: string, attempt?: DispatchAttempt): Promise<DispatchReport> {
    const rc = await this.deps.store.loadCase(returnCaseId);
    if (!rc?.settlement) return { skipped: 'gone', messages: [] };
    const run = new Run(this.deps.log, { returnCaseId: rc.id }, attempt?.done ?? []);
    const language = await this.deps.filerLanguage(rc);
    const settled = settlementVariables(rc.settlement, language);
    await this.toCustomer(
      run,
      rc,
      language,
      {
        code: 'return_settled',
        messageId: `return_settled:${rc.id}`,
        variables: {
          caseReference: caseReference(rc),
          ...settled,
          caseUrl: caseLink(await this.deps.storefrontOrigin(rc.salesChannelId, language), rc.id),
        },
      },
      {
        messageId: `return_guest_settled:${rc.id}`,
        // A guest's complaint moves no money.
        variables: {
          caseReference: caseReference(rc),
          isReplacement: settled.isReplacement,
          isRepair: settled.isRepair,
          isSettledOutside: settled.isSettledOutside,
        },
      },
    );
    return this.finish(run, attempt);
  }

  /** Issue #3513 — `invoices` writes this one, and logs what becomes of it; a failure is thrown, for the retry. */
  private async debitNoteIssued(returnCaseId: string): Promise<DispatchReport> {
    const rc = await this.deps.store.loadCase(returnCaseId);
    if (!rc || !(await this.deps.debitNoteEmail(rc))) return { skipped: 'gone', messages: [] };
    return { messages: [] };
  }

  /**
   * The guest's verification link (`specs/181-guest-complaints/` FR-020, FR-025; research
   * R-3). The link is re-derived here from the row's id — no secret travelled in the job.
   * A row gone, already redeemed or no longer valid (superseded, expired) sends nothing:
   * its link would not work. Whether the address belongs to an account is decided here,
   * never in the request, and exists only inside the e-mail; a failing lookup leaves the
   * sentence out.
   */
  private async guestVerification(verificationId: string, attempt?: DispatchAttempt): Promise<DispatchReport> {
    const row = await this.deps.store.loadGuestVerification(verificationId);
    const now = this.deps.now ? this.deps.now() : new Date();
    if (!row || row.redeemedAt !== null || row.linkExpiresAt.getTime() <= now.getTime()) {
      return { skipped: 'gone', messages: [] };
    }
    const run = new Run(this.deps.log, { verificationId: row.id }, attempt?.done ?? []);
    if (run.done.has(GUEST_KEY)) return this.finish(run, attempt);
    const language = await this.deps.filerLanguage({
      orderId: null,
      customerAccountId: null,
      salesChannelId: row.salesChannelId,
      language: row.language,
    });
    const base = await this.deps.storefrontOrigin(row.salesChannelId, language);
    if (base === '') {
      run.outcome('return_guest_verification', 'guest', 'no_recipient');
      return this.finish(run, attempt);
    }
    const hasAccount = await this.hasAccount(row.email);
    const token = this.deps.guestLinks.verificationToken(row.id);
    await this.send(run, GUEST_KEY, 'guest', {
      code: 'return_guest_verification',
      salesChannelId: row.salesChannelId,
      language,
      to: row.email,
      messageId: `return_guest_verification:${row.id}`,
      variables: {
        verifyUrl: `${base}/returns/guest/verify?token=${encodeURIComponent(token)}`,
        linkValidMinutes: String(GUEST_VERIFICATION_LINK_VALID_MINUTES),
        hasAccount: hasAccount ? 'yes' : '',
        signInUrl: `${base}/login`,
        accountSignInUrl: hasAccount ? `${base}/login` : '',
      },
      meta: { verificationId: row.id, kind: 'return_guest_verification' },
    });
    return this.finish(run, attempt);
  }

  /**
   * A replaced tracking link (181 FR-046), to the verified address. Sent only while the
   * job's version is still the case's: a link replaced again since would not work, and
   * the newer job carries the one that does. An erased case is sent nothing (FR-072).
   */
  private async guestLinkReissued(
    job: Extract<ReturnsNotificationJob, { kind: 'guest_link_reissued' }>,
    attempt?: DispatchAttempt,
  ): Promise<DispatchReport> {
    const rc = await this.deps.store.loadCase(job.caseId);
    if (!rc || rc.customerAccountId != null || rc.trackingVersion !== job.trackingVersion) return { skipped: 'gone', messages: [] };
    const run = new Run(this.deps.log, { returnCaseId: rc.id }, attempt?.done ?? []);
    if (run.done.has(GUEST_KEY)) return this.finish(run, attempt);
    const to = rc.personalDataErasedAt ? '' : (rc.contact?.email ?? '').trim();
    const language = await this.deps.filerLanguage(rc);
    const trackingUrl = await this.trackingUrl(rc, language);
    if (to === '' || trackingUrl === '') {
      run.outcome('return_guest_link_reissued', 'guest', 'no_recipient');
      return this.finish(run, attempt);
    }
    await this.send(run, GUEST_KEY, 'guest', {
      code: 'return_guest_link_reissued',
      salesChannelId: rc.salesChannelId,
      language,
      to,
      messageId: `return_guest_link:${rc.id}:${job.trackingVersion}`,
      variables: { caseReference: caseReference(rc), trackingUrl },
      meta: { returnCaseId: rc.id, kind: 'return_guest_link_reissued' },
    });
    return this.finish(run, attempt);
  }

  /** The case's current tracking link, re-derived at send time (181 FR-044); `''` without one. */
  private async trackingUrl(rc: NotificationCase, language: string): Promise<string> {
    if (rc.customerAccountId != null || rc.trackingVersion == null) return '';
    return trackingUrlOf(
      await this.deps.storefrontOrigin(rc.salesChannelId, language),
      this.deps.guestLinks.trackingToken(rc.id, rc.trackingVersion),
    );
  }

  /** "{name} (guest)" in the e-mail's language, for the shop (181 FR-050); `''` once erased. */
  private async guestName(rc: NotificationCase, language: string): Promise<string> {
    const name = rc.personalDataErasedAt ? '' : (rc.contact?.name ?? '').trim();
    if (rc.customerAccountId != null || name === '') return '';
    try {
      if (this.deps.translate) return await this.deps.translate('notifications.newCase.guestName', language, { name });
    } catch {
      // The English sentence below.
    }
    return `${name} (guest)`;
  }

  private async hasAccount(email: string): Promise<boolean> {
    try {
      const account = await this.deps.customers.findByEmail(email);
      return account !== null && account.deletedAt === null && account.anonymizedAt === null;
    } catch {
      return false;
    }
  }

  /** The withdrawal is cancelled and the contract stands (issue #905), to the acknowledgement's addresses. */
  private async withdrawalCancelled(
    job: Extract<ReturnsNotificationJob, { kind: 'withdrawal_cancelled' }>,
    attempt?: DispatchAttempt,
  ): Promise<DispatchReport> {
    const [rc, statement] = await Promise.all([
      this.deps.store.loadCase(job.returnCaseId),
      this.deps.store.loadStatement(job.returnCaseId),
    ]);
    if (!rc || !statement) return { skipped: 'gone', messages: [] };
    const run = new Run(this.deps.log, { returnCaseId: rc.id }, attempt?.done ?? []);
    const code = 'return_withdrawal_cancelled' as const;
    const [language, timeZone, period, account] = await Promise.all([
      this.deps.filerLanguage(rc),
      this.deps.timeZone(rc.salesChannelId),
      rc.orderId ? this.deps.withdrawalPeriodEnd(rc.orderId) : Promise.resolve(null),
      rc.customerAccountId ? this.deps.customers.findById(rc.customerAccountId) : Promise.resolve(null),
    ]);
    const to = acknowledgementAddresses(statement.confirmationEmail, account);
    if (to.stated === null) {
      run.outcome(code, 'customer', 'no_recipient');
      return this.finish(run, attempt);
    }
    const now = this.deps.now ? this.deps.now() : new Date();
    const base = await this.deps.storefrontOrigin(rc.salesChannelId, language);
    const variables = {
      byCustomer: job.by === 'customer' ? 'yes' : '',
      byShop: job.by === 'shop' ? 'yes' : '',
      orderNumber: statement.orderNumber,
      submittedAt: formatReceivedAt(statement.submittedAt, language, timeZone),
      withdrawnItems: productList(statement.lines),
      withdrawUntil:
        period !== null && period.endsAt > now ? formatDay(period.endsAt, language, period.timeZone) : '',
      orderUrl: base === '' || rc.orderId === null ? '' : `${base}/orders/${rc.orderId}`,
      shopContact: await this.deps.shopContact(rc.salesChannelId),
    };
    for (const [key, address] of [
      [CUSTOMER_KEY, to.stated],
      [CUSTOMER_COPY_KEY, to.account],
    ] as const) {
      if (address === null || run.done.has(key)) continue;
      await this.send(run, key, 'customer', {
        code,
        salesChannelId: rc.salesChannelId,
        language,
        to: address,
        messageId: `${code}:${rc.id}${key === CUSTOMER_COPY_KEY ? ':account' : ''}`,
        variables,
        meta: { returnCaseId: rc.id, kind: code },
      });
    }
    return this.finish(run, attempt);
  }

  /**
   * The acknowledgement of a withdrawal on a durable medium (Directive 2011/83 art. 11a(4)): what
   * the consumer stated, and when it was received. To the address on the statement, and the same
   * message to the account's own address when that is another one, each recorded and sent once. Answers whether
   * the first is out; only a mail server's answer counts, so an instance with no transport keeps it unsent.
   */
  private async sendAcknowledgement(
    run: Run,
    rc: NotificationCase,
    statement: NotificationStatement,
    language: string,
    timeZone: string,
  ): Promise<AcknowledgementOutcome> {
    const code = 'return_withdrawal_acknowledgement' as const;
    const account = rc.customerAccountId ? await this.deps.customers.findById(rc.customerAccountId) : null;
    const to = acknowledgementAddresses(statement.confirmationEmail, account);
    if (to.stated === null) {
      run.outcome(code, 'customer', 'no_recipient');
      return { sent: false, reason: 'no_recipient' };
    }
    const variables = await this.acknowledgementVariables(rc, statement, to.stated, language, timeZone);
    const message = (address: string, messageId: string) => ({
      code,
      salesChannelId: rc.salesChannelId,
      language,
      to: address,
      messageId,
      variables,
      meta: { returnCaseId: rc.id, kind: code },
    });
    const messageId = `${code}:${rc.id}`;
    const once = async (key: string, sentAt: Date | null, address: string, id: string): Promise<MessageStatus> => {
      if (sentAt !== null) return 'sent';
      // Answered already in an earlier attempt of this job, and not by a mail server.
      if (run.done.has(key)) return 'failed';
      const status = await this.send(run, key, 'customer', message(address, id));
      if (status !== 'sent') return status;
      const now = this.deps.now ? this.deps.now() : new Date();
      await this.deps.store.markAcknowledged(statement.id, key === CUSTOMER_COPY_KEY, now);
      return 'sent';
    };
    const status = await once(CUSTOMER_KEY, statement.acknowledgementSentAt, to.stated, messageId);
    if (to.account !== null) await once(CUSTOMER_COPY_KEY, statement.copySentAt, to.account, `${messageId}:account`);
    return status === 'sent' ? { sent: true } : { sent: false, reason: status };
  }

  /** What the acknowledgement states: the statement as received, with the time it was received. */
  private async acknowledgementVariables(
    rc: NotificationCase,
    statement: NotificationStatement,
    confirmationEmail: string,
    language: string,
    timeZone: string,
  ): Promise<Record<string, string>> {
    return {
      consumerName: statement.consumerName ?? '',
      orderNumber: statement.orderNumber,
      // Art. 11a(4): the date and time the statement was received, also when this goes out days later.
      submittedAt: formatReceivedAt(statement.submittedAt, language, timeZone),
      wholeOrder: statement.wholeOrder ? 'yes' : '',
      partOfOrder: statement.wholeOrder ? '' : 'yes',
      withdrawnItems: productList(statement.lines),
      refundAccountRejected: statement.refundAccountRejected ? 'yes' : '',
      goodsExpected: statement.goodsExpected ? 'yes' : '',
      notIncludedItems: statement.notIncluded.length > 0 ? productList(statement.notIncluded) : '',
      confirmationEmail,
      caseReference: caseReference(rc),
      caseUrl: caseLink(await this.deps.storefrontOrigin(rc.salesChannelId, language), rc.id),
      shopContact: await this.deps.shopContact(rc.salesChannelId),
      // Issues #3777, #3896 — where the goods go back to, and who pays for it as stated at filing.
      ...returnShippingVariables(
        rc,
        this.deps.returnAddress ? await this.deps.returnAddress(rc.salesChannelId) : null,
        language,
        statement.goodsExpected,
      ),
    };
  }

  // --- internals ----------------------------------------------------------------------

  /**
   * The filer's message, once per job. Which message and where is
   * `customerMessageFor`'s (181 research R-7): an account that is gone, deleted or
   * anonymised has no address; a guest's case gets the guest twin at the verified
   * address, with the case's current tracking link; an erased guest case gets nothing.
   */
  private async toCustomer(
    run: Run,
    rc: NotificationCase,
    language: string,
    account: { code: AccountMessageCode; messageId: string; variables: Record<string, string> },
    guest: { messageId: string; variables: Record<string, string> },
  ): Promise<void> {
    if (run.done.has(CUSTOMER_KEY)) return;
    const message = customerMessageFor(rc, account.code);
    if (message === null) {
      run.outcome(account.code, 'guest', 'no_recipient');
      return;
    }
    if (message.audience === 'guest') {
      const trackingUrl = await this.trackingUrl(rc, language);
      if (trackingUrl === '') {
        run.outcome(message.code, 'guest', 'no_recipient');
        return;
      }
      await this.send(run, CUSTOMER_KEY, 'guest', {
        code: message.code,
        salesChannelId: rc.salesChannelId,
        language,
        to: message.to,
        messageId: guest.messageId,
        variables: { ...guest.variables, trackingUrl },
        meta: { returnCaseId: rc.id, kind: message.code },
      });
      return;
    }
    const found = await this.deps.customers.findById(message.customerAccountId);
    const to = found && found.deletedAt === null && found.anonymizedAt === null ? found.email : null;
    if (!to) {
      run.outcome(account.code, 'customer', 'no_recipient');
      return;
    }
    await this.send(run, CUSTOMER_KEY, 'customer', {
      code: account.code,
      salesChannelId: rc.salesChannelId,
      language,
      to,
      messageId: account.messageId,
      variables: account.variables,
      meta: { returnCaseId: rc.id, kind: account.code },
    });
  }

  private async send(
    run: Run,
    key: string,
    recipient: MessageOutcome['recipient'],
    input: Parameters<TransactionalEmailSender['send']>[0] & { code: NotificationCode },
  ): Promise<MessageStatus> {
    const sender = this.deps.sender();
    if (!sender) {
      run.outcome(input.code, recipient, 'no_transport');
      return 'no_transport';
    }
    try {
      const outcome = await sender.send(input);
      run.outcome(input.code, recipient, outcome.status);
      // Any answer is final for this message: retrying a deactivated template or a
      // missing transport changes nothing, and `sent`/`logged` must not repeat.
      run.done.add(key);
      return outcome.status;
    } catch (error) {
      run.outcome(input.code, recipient, 'failed', error);
      run.failures.push(error);
      return 'failed';
    }
  }

  private async finish(run: Run, attempt: DispatchAttempt | undefined, bell?: BellOutcome): Promise<DispatchReport> {
    if (attempt) await attempt.record([...run.done].sort());
    if (run.failures.length > 0) throw run.failures[0];
    return { messages: run.messages, ...(bell ? { bell } : {}) };
  }
}
