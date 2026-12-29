import { formatDocumentValue, storefrontPagePathFor, type ChannelUrlFacts } from '@endora-commerce/contracts';
import { z } from 'zod';
import type {
  DebitNote,
  DocumentRenderPort,
  InvoiceDetail,
  InvoiceEmailNotSentReason,
  InvoiceKind,
  OrderReadPort,
  OrderRecord,
  TransactionalEmailSender,
} from '@endora-commerce/contracts';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import {
  SettingNotRegistered,
  SettingOutOfScopeForChannel,
} from '@endora-commerce/platform/kernel';
import type { InvoiceService } from './invoice-service.js';
import { renderInvoicePdf } from '../document/render-invoice.js';
import type { SettingsReader } from './seller-settings.js';
import { INVOICES_SETTING_CODES } from '../../manifest.js';

/**
 * Why the invoice e-mail did — or did not — go out (issue #103).
 *
 * `dispatch` used to answer a bare `boolean`, and the two send-on-issue call
 * sites discarded even that. Six unrelated situations therefore looked
 * identical from outside and four of them were silent: no sender wired, no
 * recipient, the operator switched the e-mail off, no template for the code, no
 * transport, and an error the FR-029 `catch` absorbed. An invoice was issued and
 * nothing anywhere said that no message had been sent.
 *
 * The seven reasons live in `@endora-commerce/contracts` since issue #149, because the admin
 * issue route answers with one and an API shape belongs there.
 */
export type { InvoiceEmailNotSentReason };

export type InvoiceEmailDispatchResult =
  | { sent: true }
  | { sent: false; reason: InvoiceEmailNotSentReason };

/**
 * Where a failed dispatch is reported. Injectable so a test can read it;
 * defaults to `console.warn`, which is what the rest of this layer uses.
 */
export type InvoiceEmailLog = (message: string, context: Record<string, unknown>) => void;

/** The people at an order's payer who are told of its invoice, and the page they read the order on. */
export interface PayerNotice {
  readonly recipients: ReadonlyArray<{ readonly customerAccountId: string; readonly email: string }>;
  /** Logical storefront path, no language prefix. */
  readonly orderPagePath: string;
}

export interface InvoiceEmailDispatchDeps {
  /**
   * `orders`' published read model (feature 075, Phase C), which replaced this
   * dispatcher's `emFactory` outright: the only thing it ever asked an
   * `EntityManager` for was `em.findOne(Order, …)`, a query against another
   * module's table.
   */
  orderReadPort: OrderReadPort;
  invoiceService: InvoiceService;
  /**
   * `document_templates`' render port (`specs/152-compare-pdf-template/`). The
   * attachment is rendered with the download's input, so it follows the
   * template the download follows (owner answer N1, FR-093).
   */
  documents: Pick<DocumentRenderPort, 'render'>;
  /** The debit note's PDF, as its download draws it (issue #3284). */
  renderDebitNote: (note: DebitNote) => Promise<Buffer>;
  settingsService: SettingsReader;
  getSender: () => TransactionalEmailSender | undefined;
  resolveRecipientEmail: (order: OrderRecord) => Promise<string | null>;
  /** Issue #3387 — `null`, or absent, when no payer is to be told. */
  resolvePayerNotice?: (order: OrderRecord) => Promise<PayerNotice | null>;
  resolveLanguage: (order: OrderRecord) => Promise<string>;
  /**
   * Feature 167 (OR-14) — the channel's URL-language facts, so the e-mail links the
   * storefront order page under the e-mail language's prefix. Absent, or no channel:
   * the logical path.
   */
  channelUrlFactsFor?: (salesChannelId: string | null) => Promise<ChannelUrlFacts | null>;
  /** Issue #3448 — records that the document was e-mailed; its failure is logged, the message has left. */
  recordSent?: (invoiceId: string) => Promise<void>;
  log?: InvoiceEmailLog;
  /**
   * Issue #3513 — hands the e-mail about an issued document to the queue; `false`
   * when this composition has none, and the e-mail is then sent at once.
   */
  enqueueIssued?: (invoiceId: string) => Promise<boolean>;
}

/** What earlier attempts of the same job already sent, by key and never by address, and how to record more of it. */
export interface InvoiceEmailAttempt {
  readonly done: readonly string[];
  record(done: readonly string[]): Promise<void>;
}

/** One run of the sending: what is sent already, and what failed and is worth another attempt. */
class Sending {
  readonly failures: unknown[] = [];
  private readonly done: Set<string>;

  constructor(private readonly attempt?: InvoiceEmailAttempt) {
    this.done = new Set(attempt?.done ?? []);
  }

  has(key: string): boolean {
    return this.done.has(key);
  }

  /** Recorded message by message, so a restart between two repeats neither. */
  async answered(key: string): Promise<void> {
    this.done.add(key);
    await this.attempt?.record([...this.done]);
  }
}

const BUYER_KEY = 'buyer';

/** What the e-mails about an invoice, a correction and a debit note differ in. */
interface DocumentEmail {
  readonly code: 'invoice_issued' | 'proforma_issued' | 'invoice_correction_issued' | 'debit_note_issued';
  readonly orderId: string;
  readonly salesChannelId: string | null;
  readonly messageId: string;
  readonly mode?: 'attachment' | 'link';
  /** The storefront page the document is downloaded from; `null` when the buyer cannot open one. */
  readonly path: string | null;
  readonly variables: (downloadUrl: string, order: OrderRecord, language: string) => Record<string, unknown>;
  readonly filename: string;
  readonly render: () => Promise<Buffer>;
  /** Whether it also goes to the people of an Organization that pays for the order (issue #3387). */
  readonly payerToo?: true;
  /** Called when the buyer's own message has left, not again when a job repeats the others. */
  readonly buyerTold?: () => Promise<void>;
  readonly document: { readonly type: 'invoice' | 'debit_note'; readonly id: string };
  readonly meta: Record<string, unknown>;
}

const NO_PAYER: PayerNotice = { recipients: [], orderPagePath: '' };
const PAYER_NOT_SENT = "[invoices] the payer's invoice e-mail was not sent";

/** An amount as the language writes it; the templates print the currency beside it (issue #3822). */
function emailNumber(amount: number, language: string): string {
  return formatDocumentValue({ kind: 'number', value: amount }, { decimals: 2 }, language);
}

/** The template of a kind that has its own, and what its file is called; any other is sent as an invoice. */
const EMAIL_OF: Partial<Record<InvoiceKind, { code: DocumentEmail['code']; file: string }>> = {
  proforma: { code: 'proforma_issued', file: 'proforma' },
  correction: { code: 'invoice_correction_issued', file: 'correction' },
};

/**
 * Dispatches the `invoice_issued` transactional email (feature 047, US5), and
 * since issue #3284 the ones about a correction and a debit note. A proforma,
 * which is no invoice, has `proforma_issued` (issue #3459).
 * Builds template variables, optionally attaches the rendered PDF (attachment
 * mode) or supplies a storefront download link (link mode), and sends through
 * the transactional_emails sender. Idempotent on the message's id.
 *
 * **Best-effort, and now audible.** A failure still never throws to the caller
 * — issuance must not be undone (FR-029) — but the tolerance is narrow: a
 * `ModuleDisabledError` is a presence answer and is re-thrown, everything else
 * is named in the result and written to the log. Issue #78 tracks the callers
 * that discard the result; the log is what covers them until it lands.
 *
 * **What nobody asked for by hand goes through a queue** (issue #3513): {@link issued}
 * hands it over, and {@link sendIssued} is the job. A job, and
 * {@link debitNoteIssued}, which a job of `returns` asks for, throw what failed, so
 * that it is tried again.
 *
 * **The payer's people get it too** (issue #3387), each a message of their own, when another
 * Organization pays for the order. The answer is about the buyer's message: one of the payer's
 * that does not go out is logged and changes nothing else.
 *
 * An invoice whose order carries **no sales channel** is an ordinary case, not a
 * failure: every setting below is then read platform-wide (`null`, D-41), and
 * the send names the same `null`.
 */
export class InvoiceEmailDispatcher {
  private readonly log: InvoiceEmailLog;

  constructor(private readonly deps: InvoiceEmailDispatchDeps) {
    this.log = deps.log ?? ((message, context): void => console.warn(message, context));
  }

  async dispatch(
    invoiceId: string,
    opts: { mode?: 'attachment' | 'link'; /** Sent again on purpose, so under an id of its own. */ resend?: boolean } = {},
  ): Promise<InvoiceEmailDispatchResult> {
    return this.contained({ invoiceId }, async (sender) =>
      this.deliverInvoice(sender, await this.deps.invoiceService.buildDetail(invoiceId), opts, new Sending()),
    );
  }

  private async deliverInvoice(
    sender: TransactionalEmailSender,
    detail: InvoiceDetail,
    opts: { mode?: 'attachment' | 'link'; resend?: boolean },
    sending: Sending,
  ): Promise<InvoiceEmailNotSentReason | null> {
    if (!detail.orderId) return 'invoice_not_found';
    // Issues #3284 and #3459 — a correction and a proforma say what they are, each by a template of its own.
    const { code, file } = EMAIL_OF[detail.kind] ?? { code: 'invoice_issued', file: 'invoice' };
    const document = { number: detail.number, currency: detail.currency };
    return this.deliver(
      sender,
      {
        code,
        orderId: detail.orderId,
        salesChannelId: detail.salesChannelId,
        messageId: `${code}:${detail.id}${opts.resend ? `:resend:${Date.now()}` : ''}`,
        ...(opts.mode ? { mode: opts.mode } : {}),
        // Owner ruling OR-14 (feature 167) — the storefront order page, which lists
        // the order's invoices with their PDF download, in the e-mail's language. The
        // former `/orders/:id/invoices/:id/pdf` storefront address was served by nothing.
        path: `/orders/${encodeURIComponent(detail.orderId)}`,
        variables: (downloadUrl, order, language) => ({
          ...(detail.kind === 'proforma'
            ? { proforma: { ...document, total: emailNumber(detail.grossTotal, language), orderUrl: downloadUrl } }
            : { invoice: { ...document, total: emailNumber(detail.grossTotal, language), downloadUrl } }),
          order: { businessId: order.businessId },
        }),
        filename: `${file}-${detail.number.replace(/\W+/g, '_')}.pdf`,
        render: () => renderInvoicePdf(this.deps.documents, detail),
        // D-59 — the delivery record has to be findable by the document, not
        // only by the recipient: "was invoice FV 1/2026 delivered" is the
        // support question this whole record exists to answer.
        document: { type: 'invoice', id: detail.id },
        payerToo: true,
        buyerTold: () => this.recordSent(detail.id),
        meta: { kind: code, invoiceId: detail.id, orderId: detail.orderId },
      },
      sending,
    );
  }

  /** Issue #3448 — the message has left by now, so a record that fails is logged and fails nothing. */
  private async recordSent(invoiceId: string): Promise<void> {
    try {
      await this.deps.recordSent?.(invoiceId);
    } catch (error) {
      rethrowIfModuleDisabled(error);
      this.log('[invoices] that the document was e-mailed was not recorded', {
        invoiceId,
        error: error instanceof Error ? error.message : error,
      });
    }
  }

  /**
   * An invoice (issue #3452) or a correction (issue #3284) just issued is
   * e-mailed when `invoices.email.send_on_issue` is on for its channel. One that
   * waits for a vendor's number is not issued yet: it comes here once it has it.
   *
   * Contained as the sending is: the number is stored by now, so a read that
   * fails must not fail the vendor's call, whose repeat has nothing left to do.
   * The log then says that nothing was sent, as when the sending fails.
   *
   * Handed to the queue where there is one (issue #3513). `null` when it was, or
   * when no e-mail is wanted; otherwise what became of the one sent here.
   */
  async issued(invoiceId: string): Promise<InvoiceEmailDispatchResult | null> {
    try {
      if (!(await this.wanted(invoiceId))) return null;
    } catch (error) {
      rethrowIfModuleDisabled(error);
      return this.notSent({ invoiceId }, 'failed', error);
    }
    if (await this.enqueued(invoiceId)) return null;
    return this.dispatch(invoiceId);
  }

  /**
   * One job of the queue. Whether an e-mail is wanted is asked again, as it is
   * now. Throws what failed, after every other message was tried.
   */
  async sendIssued(invoiceId: string, attempt?: InvoiceEmailAttempt): Promise<void> {
    const detail = await this.wanted(invoiceId);
    if (!detail) return;
    await this.sent({ invoiceId }, (sender, sending) => this.deliverInvoice(sender, detail, {}, sending), attempt);
  }

  /** The document, when it is issued and its channel mails documents on issue. */
  private async wanted(invoiceId: string): Promise<InvoiceDetail | null> {
    const detail = await this.deps.invoiceService.buildDetail(invoiceId);
    return detail.status === 'ready' && (await this.sendOnIssueEnabled(detail.salesChannelId)) ? detail : null;
  }

  /** A queue that does not take the job must not lose the e-mail: it is sent at once instead. */
  private async enqueued(invoiceId: string): Promise<boolean> {
    try {
      return (await this.deps.enqueueIssued?.(invoiceId)) ?? false;
    } catch (error) {
      rethrowIfModuleDisabled(error);
      this.log('[invoices] the invoice e-mail could not be queued, and is sent at once', {
        invoiceId,
        error: error instanceof Error ? error.message : error,
      });
      return false;
    }
  }

  /** What a job runs: an answer is final and logged when it is not `sent`; a failure is thrown, to be tried again. */
  private async sent(
    subject: Record<string, string>,
    send: (sender: TransactionalEmailSender, sending: Sending) => Promise<InvoiceEmailNotSentReason | null>,
    attempt?: InvoiceEmailAttempt,
  ): Promise<void> {
    const sender = this.deps.getSender();
    if (!sender) return void this.notSent(subject, 'no_sender');
    const sending = new Sending(attempt);
    const reason = await send(sender, sending);
    if (sending.failures.length > 0) throw sending.failures[0];
    if (reason !== null) this.notSent(subject, reason);
  }

  /**
   * The same for a debit note that was just issued. Its download is on the
   * return's page. Throws what failed: `returns` asks from a job of its own.
   */
  async debitNoteIssued(note: DebitNote, { buyerReadsReturn }: { buyerReadsReturn: boolean }): Promise<void> {
    if (!(await this.sendOnIssueEnabled(note.salesChannelId))) return;
    await this.sent({ debitNoteId: note.id }, (sender, sending) =>
      this.deliver(
        sender,
        {
          code: 'debit_note_issued',
          orderId: note.orderId,
          salesChannelId: note.salesChannelId,
          messageId: `debit_note_issued:${note.id}`,
          // A guest's order, or a colleague's return the buyer may not read: no link, so the PDF itself.
          path: buyerReadsReturn ? `/returns/${encodeURIComponent(note.returnCaseId)}` : null,
          ...(buyerReadsReturn ? {} : { mode: 'attachment' as const }),
          variables: (downloadUrl, order, language) => ({
            debitNote: {
              number: note.number,
              total: emailNumber(note.total, language),
              currency: note.currency,
              downloadUrl,
            },
            order: { businessId: order.businessId },
          }),
          filename: `debit-note-${note.number.replace(/\W+/g, '_')}.pdf`,
          render: () => this.deps.renderDebitNote(note),
          document: { type: 'debit_note', id: note.id },
          meta: { kind: 'debit_note_issued', debitNoteId: note.id, orderId: note.orderId },
        },
        sending,
      ),
    );
  }

  /** One document's e-mail to the buyer of its order, and to its payer's people: `null` when the buyer's was sent, else why it was not. */
  private async deliver(
    sender: TransactionalEmailSender,
    doc: DocumentEmail,
    sending: Sending,
  ): Promise<InvoiceEmailNotSentReason | null> {
    const order = await this.deps.orderReadPort.findById(doc.orderId);
    if (!order) return 'invoice_not_found';
    const to = await this.deps.resolveRecipientEmail(order);
    const payer = doc.payerToo ? await this.payerNotice(doc.document.id, order, to, sending) : NO_PAYER;
    if (!to && payer.recipients.length === 0) return 'no_recipient';

    const channelId = doc.salesChannelId;
    const language = await this.deps.resolveLanguage(order);
    const mode = doc.mode ?? (await this.resolveMode(channelId));
    const baseUrl = await this.resolveBaseUrl(channelId);
    const channel = this.deps.channelUrlFactsFor ? await this.deps.channelUrlFactsFor(channelId) : null;
    const pageUrl = (path: string | null): string =>
      baseUrl && path !== null ? `${baseUrl.replace(/\/$/, '')}${storefrontPagePathFor({ path, channel, requestedLanguage: language })}` : '';
    const attachments =
      mode === 'attachment'
        ? [{ filename: doc.filename, content: await doc.render(), contentType: 'application/pdf' }]
        : undefined;

    const send = (recipient: string, messageId: string, path: string | null) =>
      sender.send({
        code: doc.code,
        salesChannelId: channelId,
        language,
        to: recipient,
        messageId,
        variables: doc.variables(pageUrl(path), order, language),
        ...(attachments ? { attachments } : {}),
        document: doc.document,
        meta: doc.meta,
      });

    for (const person of payer.recipients) {
      const context = { invoiceId: doc.document.id, recipientId: person.customerAccountId };
      const key = `payer:${person.customerAccountId}`;
      if (sending.has(key)) continue;
      try {
        const outcome = await send(person.email, `${doc.messageId}:payer:${person.customerAccountId}`, payer.orderPagePath);
        if (outcome.status !== 'sent') this.log(PAYER_NOT_SENT, { ...context, reason: outcome.status });
        await sending.answered(key);
      } catch (error) {
        rethrowIfModuleDisabled(error);
        sending.failures.push(error);
        this.log(PAYER_NOT_SENT, { ...context, reason: 'failed', error: error instanceof Error ? error.message : error });
      }
    }
    if (!to) return 'no_recipient';
    if (sending.has(BUYER_KEY)) return null;
    const outcome = await send(to, doc.messageId, doc.path);
    await sending.answered(BUYER_KEY);
    if (outcome.status !== 'sent') return outcome.status;
    await doc.buyerTold?.();
    return null;
  }

  private async contained(
    subject: Record<string, string>,
    send: (sender: TransactionalEmailSender) => Promise<InvoiceEmailNotSentReason | null>,
  ): Promise<InvoiceEmailDispatchResult> {
    try {
      const sender = this.deps.getSender();
      if (!sender) return this.notSent(subject, 'no_sender');
      const reason = await send(sender);
      return reason === null ? { sent: true } : this.notSent(subject, reason);
    } catch (error) {
      // A switched-off module is a presence answer about the whole operation,
      // not an e-mail that failed to render; absorbing it would report "sent
      // nothing" where the truthful answer is "this capability is off".
      rethrowIfModuleDisabled(error);
      // Everything else is contained: issuance is committed and must not be
      // undone because the message did not go out (FR-029). It is named, though.
      return this.notSent(subject, 'failed', error);
    }
  }

  /** Who at the payer to tell, the buyer left out: somebody who is both gets one e-mail. */
  private async payerNotice(
    invoiceId: string,
    order: OrderRecord,
    buyerEmail: string | null,
    sending: Sending,
  ): Promise<PayerNotice> {
    try {
      const notice = await this.deps.resolvePayerNotice?.(order);
      if (!notice) return NO_PAYER;
      const told = new Set(buyerEmail ? [buyerEmail.toLowerCase()] : []);
      const recipients = notice.recipients.filter(({ email }) => {
        const address = email.toLowerCase();
        return told.has(address) ? false : Boolean(told.add(address));
      });
      return { ...notice, recipients };
    } catch (error) {
      rethrowIfModuleDisabled(error);
      sending.failures.push(error);
      this.log(PAYER_NOT_SENT, { invoiceId, reason: 'failed', error: error instanceof Error ? error.message : error });
      return NO_PAYER;
    }
  }

  private notSent(
    subject: Record<string, string>,
    reason: InvoiceEmailNotSentReason,
    error?: unknown,
  ): InvoiceEmailDispatchResult {
    this.log('[invoices] the invoice e-mail was not sent', {
      ...subject,
      reason,
      ...(error === undefined ? {} : { error: error instanceof Error ? error.message : error }),
    });
    return { sent: false, reason };
  }

  /**
   * The two conditions that degrade to the module's compiled-in default, and no
   * others: the setting is not registered yet, or it is scoped to a subset of
   * channels this read is not inside. A malformed channel id is a code defect
   * and propagates — the bare `catch` this replaces is precisely what turned the
   * `''` sentinel into a silent "not configured" (D-43, issue #103).
   */
  private async readSetting<T>(
    code: string,
    salesChannelId: string | null,
    schema: z.ZodType<T>,
    fallback: T,
  ): Promise<T> {
    try {
      return await this.deps.settingsService.get(code, salesChannelId, schema);
    } catch (error) {
      if (error instanceof SettingNotRegistered) return fallback;
      if (error instanceof SettingOutOfScopeForChannel) return fallback;
      throw error;
    }
  }

  private async resolveMode(channelId: string | null): Promise<'attachment' | 'link'> {
    return this.readSetting(
      INVOICES_SETTING_CODES.EMAIL_DELIVERY_MODE,
      channelId,
      z.enum(['attachment', 'link']),
      'attachment',
    );
  }

  private async resolveBaseUrl(channelId: string | null): Promise<string> {
    return this.readSetting(
      INVOICES_SETTING_CODES.STOREFRONT_BASE_URL,
      channelId,
      z.string(),
      '',
    );
  }

  /**
   * Whether send-on-issue is enabled for the channel — or, with no channel, for
   * the platform. It used to answer `false` for the no-channel case without
   * reading anything, which is how an invoice issued outside a channel reached
   * the operator with no e-mail and no explanation.
   */
  async sendOnIssueEnabled(channelId: string | null): Promise<boolean> {
    return this.readSetting(
      INVOICES_SETTING_CODES.EMAIL_SEND_ON_ISSUE,
      channelId,
      z.boolean(),
      false,
    );
  }
}
