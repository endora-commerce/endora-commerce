import { describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import type {
  DebitNote,
  DocumentRenderInput,
  InvoiceDetail,
  TransactionalEmailSendInput,
  TransactionalEmailSender,
} from '@endora-commerce/contracts';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { InvoiceEmailDispatcher, type InvoiceEmailDispatchDeps } from './invoice-email-dispatch.js';
import { invoiceRenderInput } from '../document/render-invoice.js';
import { INVOICES_SETTING_CODES } from '../../manifest.js';

/**
 * `specs/152-compare-pdf-template/` T059a — FR-093 (owner answer N1): the PDF
 * attached to the invoice e-mail is rendered through the document-template
 * facility with **exactly** the download's input, so the same invoice is
 * e-mailed and downloaded from the same template. A render failure stays a
 * contained "not sent" (issuance is never undone, FR-029); a switched-off
 * facility is a presence answer and is re-thrown.
 */

const DETAIL = {
  id: 'ffffffff-0000-4000-8000-000000000001',
  orderId: 'ffffffff-0000-4000-8000-000000000002',
  number: 'FV 1/2026',
  grossTotal: 123.45,
  currency: 'PLN',
  salesChannelId: 'ffffffff-0000-4000-8000-0000000000c1',
} as unknown as InvoiceDetail;

function deps(sender: TransactionalEmailSender, render: (input: DocumentRenderInput) => Promise<{ bytes: Uint8Array }>): InvoiceEmailDispatchDeps {
  return {
    orderReadPort: { findById: async () => ({ id: DETAIL.orderId, businessId: 'ORD-1' }) } as unknown as InvoiceEmailDispatchDeps['orderReadPort'],
    invoiceService: { buildDetail: async () => DETAIL } as unknown as InvoiceEmailDispatchDeps['invoiceService'],
    documents: { render: render as unknown as InvoiceEmailDispatchDeps['documents']['render'] },
    renderDebitNote: async () => Buffer.from('note pdf'),
    settingsService: {
      async get<T>(code: string, _channel: string | null, schema: z.ZodType<T>): Promise<T> {
        return schema.parse(code === INVOICES_SETTING_CODES.EMAIL_DELIVERY_MODE ? 'attachment' : '');
      },
    },
    getSender: () => sender,
    resolveRecipientEmail: async () => 'buyer@example.com',
    resolveLanguage: async () => 'pl-PL',
    log: () => undefined,
  };
}

describe('invoice e-mail attachment (FR-093)', () => {
  it('renders the attachment with exactly the download’s input', async () => {
    const sent: TransactionalEmailSendInput[] = [];
    const render = vi.fn(async () => ({ bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46]) }));
    const result = await new InvoiceEmailDispatcher(
      deps({ send: async (input) => (sent.push(input), { status: 'sent' }) }, render),
    ).dispatch(DETAIL.id);
    expect(result).toEqual({ sent: true });
    expect(render).toHaveBeenCalledTimes(1);
    expect(render).toHaveBeenCalledWith(invoiceRenderInput(DETAIL));
    expect(invoiceRenderInput(DETAIL)).toEqual({
      documentType: 'invoices.invoice',
      salesChannelId: DETAIL.salesChannelId,
      language: 'pl-PL',
      data: { invoice: DETAIL, amountLocale: 'pl' },
    });
    expect(sent[0]!.attachments?.[0]?.content).toEqual(Buffer.from([0x25, 0x50, 0x44, 0x46]));
  });

  it('a failed render is a contained "not sent" — issuance is not undone', async () => {
    const result = await new InvoiceEmailDispatcher(
      deps({ send: async () => ({ status: 'sent' }) }, async () => Promise.reject(new Error('pdf failed'))),
    ).dispatch(DETAIL.id);
    expect(result).toEqual({ sent: false, reason: 'failed' });
  });

  it('a switched-off facility is re-thrown, not absorbed', async () => {
    await expect(
      new InvoiceEmailDispatcher(
        deps({ send: async () => ({ status: 'sent' }) }, async () => Promise.reject(new ModuleDisabledError('document_templates'))),
      ).dispatch(DETAIL.id),
    ).rejects.toBeInstanceOf(ModuleDisabledError);
  });
});

/** Issue #3284 — `invoices.email.send_on_issue` covers the documents of a return too. */
describe('the e-mails about a correction and a debit note', () => {
  const NOTE = {
    id: 'ffffffff-0000-4000-8000-000000000003',
    orderId: DETAIL.orderId,
    returnCaseId: 'ffffffff-0000-4000-8000-000000000004',
    salesChannelId: DETAIL.salesChannelId,
    number: 'NK 1/2026',
    total: 9.6,
    currency: 'PLN',
  } as unknown as DebitNote;

  function dispatcher(opts: { sendOnIssue: boolean; status?: string; kind?: string }) {
    const sent: TransactionalEmailSendInput[] = [];
    const base = deps({ send: async (input) => (sent.push(input), { status: 'sent' }) }, async () => ({ bytes: Buffer.from('correction pdf') }));
    const detail = { ...DETAIL, kind: opts.kind ?? 'correction', number: 'KOR 1/2026', status: opts.status ?? 'ready' } as unknown as InvoiceDetail;
    const values: Record<string, unknown> = {
      [INVOICES_SETTING_CODES.EMAIL_DELIVERY_MODE]: 'attachment',
      [INVOICES_SETTING_CODES.EMAIL_SEND_ON_ISSUE]: opts.sendOnIssue,
      [INVOICES_SETTING_CODES.STOREFRONT_BASE_URL]: 'https://shop.example',
    };
    return {
      sent,
      service: new InvoiceEmailDispatcher({
        ...base,
        invoiceService: { buildDetail: async () => detail } as unknown as InvoiceEmailDispatchDeps['invoiceService'],
        settingsService: { get: async (code, _channel, schema) => schema.parse(values[code]) },
      }),
    };
  }

  it('names a correction as a correction', async () => {
    const { service, sent } = dispatcher({ sendOnIssue: true });
    await service.issued(DETAIL.id);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      code: 'invoice_correction_issued',
      messageId: `invoice_correction_issued:${DETAIL.id}`,
      document: { type: 'invoice', id: DETAIL.id },
      variables: { invoice: { number: 'KOR 1/2026', downloadUrl: `https://shop.example/orders/${DETAIL.orderId}` } },
    });
    expect(sent[0]!.attachments![0]!.filename).toBe('correction-KOR_1_2026.pdf');
  });

  // Issue #3452 — also the one a vendor has just numbered.
  it.each([
    [true, ['invoice_issued']],
    [false, []],
  ])('an invoice follows the setting too (%s)', async (sendOnIssue, codes) => {
    const { service, sent } = dispatcher({ sendOnIssue, kind: 'invoice' });
    await service.issued(DETAIL.id);
    expect(sent.map((m) => m.code)).toEqual(codes);
  });

  it('waits for the number a vendor assigns', async () => {
    const { service, sent } = dispatcher({ sendOnIssue: true, status: 'pending' });
    await service.issued(DETAIL.id);
    expect(sent).toEqual([]);
  });

  it('sends the debit note, with the link to its return', async () => {
    const { service, sent } = dispatcher({ sendOnIssue: true });
    await service.debitNoteIssued(NOTE);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      code: 'debit_note_issued',
      messageId: `debit_note_issued:${NOTE.id}`,
      document: { type: 'debit_note', id: NOTE.id },
      variables: { debitNote: { number: 'NK 1/2026', total: '9.60', downloadUrl: `https://shop.example/returns/${NOTE.returnCaseId}` } },
    });
    expect(sent[0]!.attachments).toEqual([{ filename: 'debit-note-NK_1_2026.pdf', content: Buffer.from('note pdf'), contentType: 'application/pdf' }]);
  });

  it('sends neither while the setting is off', async () => {
    const { service, sent } = dispatcher({ sendOnIssue: false });
    await service.issued(DETAIL.id);
    await service.debitNoteIssued(NOTE);
    expect(sent).toEqual([]);
  });
});
