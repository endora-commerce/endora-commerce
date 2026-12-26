import { storefrontPagePathFor, type ChannelUrlFacts } from '@endora-commerce/contracts';
import { z } from 'zod';
import type {
  DebitNote,
  DocumentRenderPort,
  InvoiceEmailNotSentReason,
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
  resolveLanguage: (order: OrderRecord) => Promise<string>;
  /**
   * Feature 167 (OR-14) — the channel's URL-language facts, so the e-mail links the
   * storefront order page under the e-mail language's prefix. Absent, or no channel:
   * the logical path.
   */
  channelUrlFactsFor?: (salesChannelId: string | null) => Promise<ChannelUrlFacts | null>;
  log?: InvoiceEmailLog;
}

/** What the e-mails about an invoice, a correction and a debit note differ in. */
interface DocumentEmail {
  readonly code: 'invoice_issued' | 'invoice_correction_issued' | 'debit_note_issued';
  readonly orderId: string;
  readonly salesChannelId: string | null;
  readonly messageId: string;
  readonly mode?: 'attachment' | 'link';
  /** The storefront page the document is downloaded from. */
  readonly path: string;
  readonly variables: (downloadUrl: string, order: OrderRecord) => Record<string, unknown>;
  readonly filename: string;
  readonly render: () => Promise<Buffer>;
  readonly document: { readonly type: 'invoice' | 'debit_note'; readonly id: string };
  readonly meta: Record<string, unknown>;
}

/**
 * Dispatches the `invoice_issued` transactional email (feature 047, US5), and
 * since issue #3284 the ones about a correction and a debit note.
 * Builds template variables, optionally attaches the rendered PDF (attachment
 * mode) or supplies a storefront download link (link mode), and sends through
 * the transactional_emails sender. Idempotent on `messageId`.
 *
 * **Best-effort, and now audible.** A failure still never throws to the caller
 * — issuance must not be undone (FR-029) — but the tolerance is narrow: a
 * `ModuleDisabledError` is a presence answer and is re-thrown, everything else
 * is named in the result and written to the log. Issue #78 tracks the callers
 * that discard the result; the log is what covers them until it lands.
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
    opts: { mode?: 'attachment' | 'link'; messageId?: string } = {},
  ): Promise<InvoiceEmailDispatchResult> {
    return this.contained({ invoiceId }, async (sender) => {
      const detail = await this.deps.invoiceService.buildDetail(invoiceId);
      if (!detail.orderId) return 'invoice_not_found';
      // Issue #3284 — a correction says that it is one, by a template of its own.
      const code = detail.kind === 'correction' ? 'invoice_correction_issued' : 'invoice_issued';
      return this.deliver(sender, {
        code,
        orderId: detail.orderId,
        salesChannelId: detail.salesChannelId,
        messageId: opts.messageId ?? `${code}:${detail.id}`,
        ...(opts.mode ? { mode: opts.mode } : {}),
        // Owner ruling OR-14 (feature 167) — the storefront order page, which lists
        // the order's invoices with their PDF download, in the e-mail's language. The
        // former `/orders/:id/invoices/:id/pdf` storefront address was served by nothing.
        path: `/orders/${encodeURIComponent(detail.orderId)}`,
        variables: (downloadUrl, order) => ({
          invoice: {
            number: detail.number,
            total: detail.grossTotal.toFixed(2),
            currency: detail.currency,
            downloadUrl,
          },
          order: { businessId: order.businessId },
        }),
        filename: `${detail.kind === 'correction' ? 'correction' : 'invoice'}-${detail.number.replace(/\W+/g, '_')}.pdf`,
        render: () => renderInvoicePdf(this.deps.documents, detail),
        // D-59 — the delivery record has to be findable by the document, not
        // only by the recipient: "was invoice FV 1/2026 delivered" is the
        // support question this whole record exists to answer.
        document: { type: 'invoice', id: detail.id },
        meta: { kind: code, invoiceId: detail.id, orderId: detail.orderId },
      });
    });
  }

  /**
   * Issue #3284 — what just became an issued correction is e-mailed when
   * `invoices.email.send_on_issue` is on for its channel. One that waits for a
   * vendor's number is not issued yet: it comes here again once it has it.
   */
  async correctionIssued(invoiceId: string): Promise<void> {
    const detail = await this.deps.invoiceService.buildDetail(invoiceId);
    if (detail.status === 'ready' && (await this.sendOnIssueEnabled(detail.salesChannelId))) await this.dispatch(invoiceId);
  }

  /** The same for a debit note that was just issued. Its download is on the return's page. */
  async debitNoteIssued(note: DebitNote): Promise<void> {
    if (!(await this.sendOnIssueEnabled(note.salesChannelId))) return;
    await this.contained({ debitNoteId: note.id }, (sender) =>
      this.deliver(sender, {
        code: 'debit_note_issued',
        orderId: note.orderId,
        salesChannelId: note.salesChannelId,
        messageId: `debit_note_issued:${note.id}`,
        path: `/returns/${encodeURIComponent(note.returnCaseId)}`,
        variables: (downloadUrl, order) => ({
          debitNote: {
            number: note.number,
            total: note.total.toFixed(2),
            currency: note.currency,
            downloadUrl,
          },
          order: { businessId: order.businessId },
        }),
        filename: `debit-note-${note.number.replace(/\W+/g, '_')}.pdf`,
        render: () => this.deps.renderDebitNote(note),
        document: { type: 'debit_note', id: note.id },
        meta: { kind: 'debit_note_issued', debitNoteId: note.id, orderId: note.orderId },
      }),
    );
  }

  /** One document's e-mail to the buyer of its order: `null` when it was sent, else why it was not. */
  private async deliver(sender: TransactionalEmailSender, doc: DocumentEmail): Promise<InvoiceEmailNotSentReason | null> {
    const order = await this.deps.orderReadPort.findById(doc.orderId);
    if (!order) return 'invoice_not_found';
    const to = await this.deps.resolveRecipientEmail(order);
    if (!to) return 'no_recipient';

    const channelId = doc.salesChannelId;
    const language = await this.deps.resolveLanguage(order);
    const mode = doc.mode ?? (await this.resolveMode(channelId));
    const baseUrl = await this.resolveBaseUrl(channelId);
    const pagePath = storefrontPagePathFor({
      path: doc.path,
      channel: this.deps.channelUrlFactsFor ? await this.deps.channelUrlFactsFor(channelId) : null,
      requestedLanguage: language,
    });
    const downloadUrl = baseUrl ? `${baseUrl.replace(/\/$/, '')}${pagePath}` : '';
    const attachments =
      mode === 'attachment'
        ? [{ filename: doc.filename, content: await doc.render(), contentType: 'application/pdf' }]
        : undefined;

    const outcome = await sender.send({
      code: doc.code,
      salesChannelId: channelId,
      language,
      to,
      messageId: doc.messageId,
      variables: doc.variables(downloadUrl, order),
      ...(attachments ? { attachments } : {}),
      document: doc.document,
      meta: doc.meta,
    });
    return outcome.status === 'sent' ? null : outcome.status;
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
