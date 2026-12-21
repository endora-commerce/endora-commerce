import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { DebitNote } from '@endora-commerce/contracts';
import { fillPlaceholders, type InvoicesTranslate } from '../invoices-prose.js';
import { debitNoteDefinition, renderDebitNotePdf } from './debit-note-pdf.js';

/**
 * Issue #2787 (PR 3) — the debit note's PDF: a fixed layout drawn from what
 * the note froze at issue. No VAT: no rate, no net, no VAT summary; the
 * footer says so in the accountant's words (Q-5.3); the note names the
 * documents it refers to and that it was settled by set-off against the
 * refund.
 */
const bundle = (language: 'en' | 'pl'): Record<string, string> =>
  JSON.parse(readFileSync(new URL(`../../../i18n/${language}.json`, import.meta.url), 'utf8')) as Record<string, string>;
const translate: InvoicesTranslate = async (key, language, params) =>
  fillPlaceholders(bundle(language === 'pl' ? 'pl' : 'en')[key] ?? `invoices.${key}`, params);

const NOTE: DebitNote = {
  id: '22222222-0000-4000-8000-000000000001',
  number: 'NK 1/DEFAULT/2026',
  orderId: '22222222-0000-4000-8000-000000000002',
  orderBusinessId: 'ORD-2787',
  returnCaseId: '22222222-0000-4000-8000-000000000003',
  returnReference: 'RMA-7',
  salesChannelId: null,
  issuedAt: '2026-12-21T10:00:00.000Z',
  settledOn: '2026-12-21',
  currency: 'PLN',
  total: 22.5,
  invoiceId: '22222222-0000-4000-8000-000000000004',
  invoiceNumber: 'FV 1/2026',
  correctionId: '22222222-0000-4000-8000-000000000005',
  correctionNumber: 'KOR 1/2026',
  seller: {
    legalName: 'Seller sp. z o.o.',
    taxId: '9876543210',
    addressLine1: 'Seller 1',
    addressLine2: '',
    postalCode: '00-002',
    city: 'Warsaw',
    country: 'PL',
    bankName: '',
    bankAccount: '',
    swift: '',
    email: '',
    phone: '',
  },
  buyer: {
    name: 'Buyer S.A.',
    taxId: '1234567890',
    addressLine1: 'Buyer 2',
    addressLine2: '',
    postalCode: '00-001',
    city: 'Cracow',
    country: 'PL',
  },
  lines: [
    { ordinal: 1, orderItemId: null, name: 'Damages (Scratched housing), return RMA-7: Bolt', amount: 20 },
    { ordinal: 2, orderItemId: null, name: 'Damages (Dented), return RMA-7: Washer', amount: 2.5 },
  ],
};

/** Every string the definition draws, in order. */
function texts(node: unknown, out: string[] = []): string[] {
  if (typeof node === 'string') out.push(node);
  else if (Array.isArray(node)) for (const n of node) texts(n, out);
  else if (node && typeof node === 'object') for (const v of Object.values(node as Record<string, unknown>)) texts(v, out);
  return out;
}

describe('the debit note PDF (#2787, PR 3)', () => {
  it('says it is not a VAT invoice, in the accountant’s words, in Polish', async () => {
    const drawn = texts(await debitNoteDefinition(NOTE, { translate, language: 'pl' }));
    expect(drawn).toContain(
      'Dokument nie jest fakturą VAT. Kwota nie podlega opodatkowaniu VAT (odszkodowanie / kara umowna – poza zakresem ustawy o VAT).',
    );
    expect(drawn).toContain('Nota księgowa (obciążeniowa) nr NK 1/DEFAULT/2026');
    expect(drawn).toContain('Dotyczy: zamówienie ORD-2787; zwrot RMA-7; faktura FV 1/2026; korekta KOR 1/2026');
    expect(drawn).toContain('Rozliczono przez potrącenie z kwoty zwrotu (zwrot RMA-7 z dnia 2026-12-21)');
  });

  it('draws the same in English', async () => {
    const drawn = texts(await debitNoteDefinition(NOTE, { translate, language: 'en' }));
    expect(drawn).toContain(
      'This document is not a VAT invoice. The amount is not subject to VAT (damages / contractual penalty – outside the scope of the VAT Act).',
    );
    expect(drawn).toContain('Debit note No. NK 1/DEFAULT/2026');
    expect(drawn).toContain('Refers to: order ORD-2787; return RMA-7; invoice FV 1/2026; correction KOR 1/2026');
    expect(drawn).toContain('Settled by set-off against the refund (return RMA-7 of 2026-12-21)');
  });

  it('names only the documents that existed, and draws no VAT', async () => {
    const drawn = texts(
      await debitNoteDefinition(
        { ...NOTE, returnReference: null, invoiceId: null, invoiceNumber: null, correctionId: null, correctionNumber: null },
        { translate, language: 'en' },
      ),
    );
    expect(drawn).toContain('Refers to: order ORD-2787');
    expect(drawn).toContain('Settled by set-off against the refund (return of 2026-12-21)');
    for (const vat of ['VAT rate', 'VAT amount', 'Net value', 'Rate']) expect(drawn).not.toContain(vat);
    expect(drawn).toContain('Damages (Scratched housing), return RMA-7: Bolt');
    expect(drawn).toContain('22,50 PLN');
  });

  it('renders PDF bytes', async () => {
    const bytes = await renderDebitNotePdf(NOTE, { translate, language: 'pl' });
    expect(Buffer.from(bytes.subarray(0, 5)).toString('latin1')).toBe('%PDF-');
  });
});
