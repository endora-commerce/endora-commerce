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
import { InvoiceEmailDispatcher, type InvoiceEmailAttempt, type InvoiceEmailDispatchDeps, type PayerNotice } from './invoice-email-dispatch.js';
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

const NOTE = {
  id: 'ffffffff-0000-4000-8000-000000000003',
  orderId: DETAIL.orderId,
  returnCaseId: 'ffffffff-0000-4000-8000-000000000004',
  salesChannelId: DETAIL.salesChannelId,
  number: 'NK 1/2026',
  total: 9.6,
  currency: 'PLN',
} as unknown as DebitNote;

function dispatcher(opts: { sendOnIssue: boolean; mode?: 'attachment' | 'link'; status?: string; broken?: object; log?: InvoiceEmailDispatchDeps['log']; kind?: string; payer?: PayerNotice; enqueueIssued?: InvoiceEmailDispatchDeps['enqueueIssued']; send?: TransactionalEmailSender['send']; recordSent?: InvoiceEmailDispatchDeps['recordSent'] }) {
  const sent: TransactionalEmailSendInput[] = [];
  const base = deps({ send: opts.send ?? (async (input) => (sent.push(input), { status: 'sent' })) }, async () => ({ bytes: Buffer.from('correction pdf') }));
  const detail = { ...DETAIL, kind: opts.kind ?? 'correction', number: 'KOR 1/2026', status: opts.status ?? 'ready' } as unknown as InvoiceDetail;
  const values: Record<string, unknown> = {
    [INVOICES_SETTING_CODES.EMAIL_DELIVERY_MODE]: opts.mode ?? 'attachment',
    [INVOICES_SETTING_CODES.EMAIL_SEND_ON_ISSUE]: opts.sendOnIssue,
    [INVOICES_SETTING_CODES.STOREFRONT_BASE_URL]: 'https://shop.example',
  };
  return {
    sent,
    service: new InvoiceEmailDispatcher({
      ...base,
      invoiceService: { buildDetail: async () => detail, ...opts.broken } as unknown as InvoiceEmailDispatchDeps['invoiceService'],
      settingsService: { get: async (code, _channel, schema) => schema.parse(values[code]), ...opts.broken },
      ...(opts.log ? { log: opts.log } : {}),
      ...(opts.enqueueIssued ? { enqueueIssued: opts.enqueueIssued } : {}),
      ...(opts.recordSent ? { recordSent: opts.recordSent } : {}),
      resolvePayerNotice: async () => opts.payer ?? null,
    }),
  };
}

/** Issue #3284 — `invoices.email.send_on_issue` covers the documents of a return too. */
describe('the e-mails about a correction and a debit note', () => {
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

  it("tells the payer's people of a correction too, and of a debit note only the buyer", async () => {
    const { service, sent } = dispatcher({
      sendOnIssue: true,
      payer: { recipients: [{ customerAccountId: 'p1', email: 'accounting@payer.example' }], orderPagePath: '/paid-orders/ORDER' },
    });
    await service.issued(DETAIL.id);
    expect(sent.map((m) => [m.to, m.code, m.messageId])).toEqual([
      ['accounting@payer.example', 'invoice_correction_issued', `invoice_correction_issued:${DETAIL.id}:payer:p1`],
      ['buyer@example.com', 'invoice_correction_issued', `invoice_correction_issued:${DETAIL.id}`],
    ]);
    expect(sent[0]).toMatchObject({ variables: { invoice: { downloadUrl: 'https://shop.example/paid-orders/ORDER' } } });
    sent.length = 0;
    await service.debitNoteIssued(NOTE, { buyerReadsReturn: true });
    expect(sent.map((m) => m.to)).toEqual(['buyer@example.com']);
  });

  it('waits for the number a vendor assigns', async () => {
    const { service, sent } = dispatcher({ sendOnIssue: true, status: 'pending' });
    await service.issued(DETAIL.id);
    expect(sent).toEqual([]);
  });

  it('sends the debit note, with the link to its return', async () => {
    const { service, sent } = dispatcher({ sendOnIssue: true });
    await service.debitNoteIssued(NOTE, { buyerReadsReturn: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      code: 'debit_note_issued',
      messageId: `debit_note_issued:${NOTE.id}`,
      document: { type: 'debit_note', id: NOTE.id },
      variables: { debitNote: { number: 'NK 1/2026', total: '9.60', downloadUrl: `https://shop.example/returns/${NOTE.returnCaseId}` } },
    });
    expect(sent[0]!.attachments).toEqual([{ filename: 'debit-note-NK_1_2026.pdf', content: Buffer.from('note pdf'), contentType: 'application/pdf' }]);
  });

  it('sends the debit note itself, without a link, to a buyer who cannot open the return', async () => {
    const { service, sent } = dispatcher({ sendOnIssue: true, mode: 'link' });
    await service.debitNoteIssued(NOTE, { buyerReadsReturn: false });
    expect(sent[0]).toMatchObject({ variables: { debitNote: { number: 'NK 1/2026', downloadUrl: '' } } });
    expect(sent[0]!.attachments).toHaveLength(1);
  });

  it.each([
    ['the document', { buildDetail: async () => Promise.reject(new Error('connection lost')) }],
    ['the setting', { get: async () => Promise.reject(new Error('connection lost')) }],
  ] as const)('never fails the caller when %s cannot be read, and logs it (#3452)', async (_label, broken) => {
    const logged: unknown[] = [];
    const { service, sent } = dispatcher({ sendOnIssue: true, broken, log: (_message, context) => void logged.push(context) });
    await service.issued(DETAIL.id);
    expect(sent).toEqual([]);
    expect(logged).toEqual([{ invoiceId: DETAIL.id, reason: 'failed', error: 'connection lost' }]);
  });

  it('sends neither while the setting is off', async () => {
    const { service, sent } = dispatcher({ sendOnIssue: false });
    await service.issued(DETAIL.id);
    await service.debitNoteIssued(NOTE, { buyerReadsReturn: true });
    expect(sent).toEqual([]);
  });
});

/** Issue #3513 — what is mailed on issue goes through a queue, and its job tries again what failed. */
describe('the queue of the e-mails about an issued document', () => {
  const PAYER = { recipients: [{ customerAccountId: 'p1', email: 'accounting@payer.example' }], orderPagePath: '/paid-orders/ORDER' };

  it('is handed the document instead of sending it, once it is issued and wanted', async () => {
    const enqueueIssued = vi.fn(async () => true);
    const { service, sent } = dispatcher({ sendOnIssue: true, enqueueIssued });
    await expect(service.issued(DETAIL.id)).resolves.toBeNull();
    expect(enqueueIssued).toHaveBeenCalledExactlyOnceWith(DETAIL.id);
    expect(sent).toEqual([]);
    // A document that waits for its number is queued when it has it: a job of now would take that job's place.
    await dispatcher({ sendOnIssue: true, enqueueIssued, status: 'pending' }).service.issued(DETAIL.id);
    await dispatcher({ sendOnIssue: false, enqueueIssued }).service.issued(DETAIL.id);
    expect(enqueueIssued).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['there is none', async (): Promise<boolean> => false, 0],
    ['it does not take the job', async (): Promise<boolean> => Promise.reject(new Error('no redis')), 1],
  ] as const)('is not waited for when %s: the e-mail is sent at once', async (_label, enqueueIssued, warnings) => {
    const log = vi.fn();
    const { service, sent } = dispatcher({ sendOnIssue: true, enqueueIssued, log });
    await expect(service.issued(DETAIL.id)).resolves.toEqual({ sent: true });
    expect(sent).toHaveLength(1);
    expect(log).toHaveBeenCalledTimes(warnings);
  });

  it.each([
    ['the setting was switched off', { sendOnIssue: false }],
    ['the document was cancelled', { sendOnIssue: true, status: 'cancelled' }],
  ])('sends nothing when %s before the job runs', async (_label, now) => {
    const { service, sent } = dispatcher(now);
    await service.sendIssued(DETAIL.id);
    expect(sent).toEqual([]);
  });

  it.each(['accounting@payer.example', 'buyer@example.com'])('fails when %s could not be told, and repeats nobody else', async (unreachable) => {
    let down = true;
    const told: string[] = [];
    const recordSent = vi.fn(async () => undefined);
    const { service } = dispatcher({
      sendOnIssue: true,
      recordSent,
      payer: PAYER,
      log: () => undefined,
      send: async ({ to }) => {
        if (down && to === unreachable) throw new Error('the mail server is down');
        told.push(to);
        return { status: 'sent' };
      },
    });
    let done: readonly string[] = [];
    const attempt = (): InvoiceEmailAttempt => ({ done, record: async (now: readonly string[]) => void (done = now) });
    await expect(service.sendIssued(DETAIL.id, attempt())).rejects.toThrow('the mail server is down');
    expect(told).toHaveLength(1);
    expect(done.join()).not.toContain('@');
    // That the document was e-mailed is recorded with the buyer's copy.
    expect(recordSent).toHaveBeenCalledTimes(unreachable === 'buyer@example.com' ? 0 : 1);
    down = false;
    await service.sendIssued(DETAIL.id, attempt());
    expect([...told].sort()).toEqual(['accounting@payer.example', 'buyer@example.com']);
    expect(recordSent).toHaveBeenCalledExactlyOnceWith(DETAIL.id);
  });

  it('a document that was e-mailed, and could not be recorded as such, is not sent again', async () => {
    const log = vi.fn();
    const { service, sent } = dispatcher({ sendOnIssue: true, log, recordSent: async () => Promise.reject(new Error('no database')) });
    await service.sendIssued(DETAIL.id);
    expect(sent).toHaveLength(1);
    expect(log).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('not recorded'), { invoiceId: DETAIL.id, error: 'no database' });
  });

  it('takes an answer other than "sent" as final, and logs it', async () => {
    const log = vi.fn();
    const recordSent = vi.fn(async () => undefined);
    const { service } = dispatcher({ sendOnIssue: true, log, recordSent, send: async () => ({ status: 'deactivated' }) });
    await service.sendIssued(DETAIL.id);
    expect(recordSent).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.any(String), { invoiceId: DETAIL.id, reason: 'deactivated' });
  });

  it('a debit note that could not be sent fails the job of returns that asked', async () => {
    const { service } = dispatcher({ sendOnIssue: true, send: async () => Promise.reject(new Error('the mail server is down')) });
    await expect(service.debitNoteIssued(NOTE, { buyerReadsReturn: true })).rejects.toThrow('the mail server is down');
  });
});

/** Issue #3387 — the invoice of an order another Organization pays for reaches its people as well. */
describe('the payer of the order', () => {
  const PAYER = {
    recipients: [
      { customerAccountId: 'p1', email: 'accounting@payer.example' },
      { customerAccountId: 'p2', email: 'Buyer@Example.com' },
    ],
    orderPagePath: '/paid-orders/ORDER',
  };
  const settings: InvoiceEmailDispatchDeps['settingsService'] = {
    async get<T>(code: string, _channel: string | null, schema: z.ZodType<T>): Promise<T> {
      return schema.parse(code === INVOICES_SETTING_CODES.EMAIL_DELIVERY_MODE ? 'attachment' : 'https://shop.example');
    },
  };
  const render = () => vi.fn(async () => ({ bytes: new Uint8Array([0x25]) }));
  const urlOf = (input: TransactionalEmailSendInput) => (input.variables as { invoice: { downloadUrl: string } }).invoice.downloadUrl;

  it.each([
    ['invoice', 'invoice_issued'],
    ['proforma', 'proforma_issued'],
  ] as const)('an %s sent again has an id of its own, named after its e-mail', async (kind, code) => {
    const sent: TransactionalEmailSendInput[] = [];
    const base = deps({ send: async (input) => (sent.push(input), { status: 'sent' }) }, render());
    const dispatcher = new InvoiceEmailDispatcher({
      ...base,
      settingsService: settings,
      invoiceService: { buildDetail: async () => ({ ...DETAIL, kind }) },
    } as never);
    await dispatcher.dispatch(DETAIL.id);
    await dispatcher.dispatch(DETAIL.id, { resend: true });
    expect(sent[0]!.messageId).toBe(`${code}:${DETAIL.id}`);
    expect(sent[1]!.messageId).toMatch(new RegExp(`^${code}:${DETAIL.id}:resend:\\d+$`));
  });

  it('gets the same e-mail with a link to its own page; somebody who is also the buyer gets one', async () => {
    const sent: TransactionalEmailSendInput[] = [];
    const pdf = render();
    const result = await new InvoiceEmailDispatcher({
      ...deps({ send: async (input) => (sent.push(input), { status: 'sent' }) }, pdf),
      settingsService: settings,
      resolvePayerNotice: async () => PAYER,
    }).dispatch(DETAIL.id);
    expect(result).toEqual({ sent: true });
    expect(sent.map((m) => [m.to, m.messageId, urlOf(m)])).toEqual([
      ['accounting@payer.example', `invoice_issued:${DETAIL.id}:payer:p1`, 'https://shop.example/paid-orders/ORDER'],
      ['buyer@example.com', `invoice_issued:${DETAIL.id}`, `https://shop.example/orders/${DETAIL.orderId}`],
    ]);
    expect(sent.every((m) => m.attachments?.length === 1)).toBe(true);
    expect(pdf).toHaveBeenCalledTimes(1);
  });

  it('a message to the payer that fails leaves the buyer\'s alone, and is logged', async () => {
    const logged: string[] = [];
    const sent: string[] = [];
    const result = await new InvoiceEmailDispatcher({
      ...deps(
        {
          send: async (input) => {
            if (input.to === 'accounting@payer.example') throw new Error('smtp');
            sent.push(input.to);
            return { status: 'sent' };
          },
        },
        render(),
      ),
      resolvePayerNotice: async () => PAYER,
      log: (message) => void logged.push(message),
    }).dispatch(DETAIL.id);
    expect(result).toEqual({ sent: true });
    expect(sent).toEqual(['buyer@example.com']);
    expect(logged).toEqual(["[invoices] the payer's invoice e-mail was not sent"]);
  });

  it('is told also when the buyer has no address', async () => {
    const sent: string[] = [];
    const result = await new InvoiceEmailDispatcher({
      ...deps({ send: async (input) => (sent.push(input.to), { status: 'sent' }) }, render()),
      resolveRecipientEmail: async () => null,
      resolvePayerNotice: async () => PAYER,
    }).dispatch(DETAIL.id);
    expect(result).toEqual({ sent: false, reason: 'no_recipient' });
    expect(sent).toEqual(['accounting@payer.example', 'Buyer@Example.com']);
  });
});
