import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler } from '@fastify/type-provider-zod';
import { describe, expect, it, vi } from 'vitest';
import type { DebitNote } from '@endora-commerce/contracts';
import { fillPlaceholders, type InvoicesTranslate } from '../invoices-prose.js';
import { labelsAtIssue, type StoredInvoiceLabels } from '../document/issued-labels.js';
import { registerInvoicesAdminRoutes, type InvoicesAdminDeps } from '../routes.admin.js';
import { DEBIT_NOTE_LABEL_KEYS, debitNoteDefinition, renderDebitNotePdf } from './debit-note-pdf.js';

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
  it('reads missing labels on the note channel in both languages, without leaking between renders (#2444)', async () => {
    const channelA = '22222222-0000-4000-8000-0000000000a1';
    const channelB = '22222222-0000-4000-8000-0000000000b1';
    const scoped: InvoicesTranslate = async (key, language, params, options) => {
      if (key !== 'pdf.label.seller') return translate(key, language, params);
      const scope = options?.channel === undefined ? 'ambient-admin' : options.channel ?? 'instance';
      return `${scope} ${language} seller`;
    };
    const note = { ...NOTE, primaryLanguage: 'pl-PL', secondaryLanguage: 'en-US' };
    const render = async (channel: string | null, labels: StoredInvoiceLabels | null = null) =>
      texts(await debitNoteDefinition({ ...note, salesChannelId: channel }, { translate: scoped, labels }));

    expect(await render(channelA)).toContain(`${channelA} pl seller / ${channelA} en seller`);
    expect(await render(channelB)).toContain(`${channelB} pl seller / ${channelB} en seller`);
    expect(await render(null)).toContain('instance pl seller / instance en seller');
    expect(await render(channelA, { primary: { 'pdf.label.seller': 'Original seller' }, secondary: {} }))
      .toContain('Original seller / ' + `${channelA} en seller`);
  });

  it('prints the day it is dated, and the UTC one for a note without it (#3424)', async () => {
    const late = { ...NOTE, issuedAt: '2026-12-31T23:30:00.000Z' };
    expect(texts(await debitNoteDefinition({ ...late, issuedOn: '2027-01-01' }, { translate })).join('\n')).toContain('2027-01-01');
    expect(texts(await debitNoteDefinition(late, { translate })).join('\n')).toContain('2026-12-31');
  });

  it('says it is not a VAT invoice, in the accountant’s words, in Polish', async () => {
    const drawn = texts(await debitNoteDefinition(NOTE, { translate }));
    expect(drawn).toContain(
      'Dokument nie jest fakturą VAT. Kwota nie podlega opodatkowaniu VAT (odszkodowanie / kara umowna – poza zakresem ustawy o VAT).',
    );
    expect(drawn).toContain('Nota księgowa (obciążeniowa) nr NK 1/DEFAULT/2026');
    expect(drawn).toContain('Dotyczy: zamówienie ORD-2787; zwrot RMA-7; faktura FV 1/2026; korekta KOR 1/2026');
    expect(drawn).toContain('Rozliczono przez potrącenie z kwoty zwrotu (zwrot RMA-7 z dnia 2026-12-21)');
  });

  it('draws the same in English', async () => {
    const drawn = texts(await debitNoteDefinition({ ...NOTE, primaryLanguage: 'en-US' }, { translate }));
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
        { ...NOTE, primaryLanguage: 'en-US', returnReference: null, invoiceId: null, invoiceNumber: null, correctionId: null, correctionNumber: null },
        { translate },
      ),
    );
    expect(drawn).toContain('Refers to: order ORD-2787');
    expect(drawn).toContain('Settled by set-off against the refund (return of 2026-12-21)');
    for (const vat of ['VAT rate', 'VAT amount', 'Net value', 'Rate']) expect(drawn).not.toContain(vat);
    expect(drawn).toContain('Damages (Scratched housing), return RMA-7: Bolt');
    expect(drawn).toContain('22.50 PLN');
  });

  // Captured from the renderer before issue #3389.
  it('a note issued before the two languages is drawn text for text as it was', async () => {
    const { content } = await debitNoteDefinition(NOTE, { translate });
    const layout = new Set(['title', '*', 'auto', 'right', 'lightHorizontalLines', '', 'footer']);
    expect(texts(content).filter((text) => !layout.has(text))).toEqual([
      'Nota księgowa (obciążeniowa) nr NK 1/DEFAULT/2026',
      'Data wystawienia: 2026-12-21',
      'Sprzedawca',
      'Seller sp. z o.o.',
      'NIP: 9876543210',
      'Seller 1',
      '00-002 Warsaw',
      'PL',
      'Nabywca',
      'Buyer S.A.',
      'NIP: 1234567890',
      'Buyer 2',
      '00-001 Cracow',
      'PL',
      'Dotyczy: zamówienie ORD-2787; zwrot RMA-7; faktura FV 1/2026; korekta KOR 1/2026',
      'Lp',
      'Nazwa',
      'Kwota',
      '1',
      'Damages (Scratched housing), return RMA-7: Bolt',
      '20,00 PLN',
      '2',
      'Damages (Dented), return RMA-7: Washer',
      '2,50 PLN',
      'Razem: ',
      '22,50 PLN',
      'Rozliczono przez potrącenie z kwoty zwrotu (zwrot RMA-7 z dnia 2026-12-21)',
      'Dokument nie jest fakturą VAT. Kwota nie podlega opodatkowaniu VAT (odszkodowanie / kara umowna – poza zakresem ustawy o VAT).',
    ]);
  });

  it('draws two languages as an invoice does: labels beside each other, table texts and sentences under each other', async () => {
    const note: DebitNote = {
      ...NOTE,
      primaryLanguage: 'pl-PL',
      secondaryLanguage: 'en-US',
      lines: [{ ...NOTE.lines[0]!, name: 'Primary name', secondaryName: 'Second name' }, NOTE.lines[1]!],
    };
    const drawn = texts(await debitNoteDefinition(note, { translate }));
    for (const text of [
      'Nota księgowa (obciążeniowa) nr / Debit note No. NK 1/DEFAULT/2026',
      'Data wystawienia / Issue date: 2026-12-21',
      'Sprzedawca / Seller',
      'Nabywca / Buyer',
      'NIP / Tax ID: 1234567890',
      'Razem / Total: ',
      '22,50 PLN',
      '\nName',
      '\nAmount',
      '\nSecond name',
      '\nRefers to: order ORD-2787; return RMA-7; invoice FV 1/2026; correction KOR 1/2026',
      '\nSettled by set-off against the refund (return RMA-7 of 2026-12-21)',
      '\nThis document is not a VAT invoice. The amount is not subject to VAT (damages / contractual penalty – outside the scope of the VAT Act).',
    ]) {
      expect(drawn).toContain(text);
    }
    expect(drawn.filter((text) => text === NOTE.lines[1]!.name)).toHaveLength(1);
  });

  it('prints the labels it was issued with, whatever the translations say later (#3389)', async () => {
    const note: DebitNote = { ...NOTE, primaryLanguage: 'pl-PL', secondaryLanguage: 'en-US' };
    const before = texts(await debitNoteDefinition(note, { translate }));
    const labels = await labelsAtIssue(translate, { primary: 'pl', secondary: 'en' }, DEBIT_NOTE_LABEL_KEYS);
    const asked: string[] = [];
    const changed: InvoicesTranslate = async (key, language) => {
      asked.push(key);
      return `changed ${language} ${key}`;
    };

    expect(texts(await debitNoteDefinition(note, { translate: changed, labels }))).toEqual(before);
    // Every label is stored, so none is read again.
    expect(asked).toEqual([]);
    // A note that stores none reads them live.
    const live = texts(await debitNoteDefinition(note, { translate: changed, labels: null }));
    expect(live).toContain('changed pl pdf.label.seller / changed en pdf.label.seller');
  });

  it('renders PDF bytes', async () => {
    const bytes = await renderDebitNotePdf({ ...NOTE, secondaryLanguage: 'en-US' }, { translate });
    expect(Buffer.from(bytes.subarray(0, 5)).toString('latin1')).toBe('%PDF-');
  });
});

describe('the download in the panel (#3389)', () => {
  it('prints the labels the note was issued with, not those of today', async () => {
    const pdfmake = createRequire(import.meta.url)('pdfmake') as { createPdf(definition: unknown): unknown };
    const createPdf = vi.spyOn(pdfmake, 'createPdf');
    const app = Fastify();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    await registerInvoicesAdminRoutes(app, {
      requireAdmin: () => async () => undefined,
      debitNotes: {
        get: async () => NOTE,
        issuedLabels: async () => ({ primary: { 'debitNote.heading': 'Nota sprzed zmiany {number}' }, secondary: null }),
      },
      debitNoteProse: { translate },
    } as unknown as InvoicesAdminDeps);
    try {
      const res = await app.inject({ method: 'GET', url: `/api/v1/admin/debit-notes/${NOTE.id}/pdf` });
      expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
      expect(texts(createPdf.mock.calls[0]![0])).toContain('Nota sprzed zmiany NK 1/DEFAULT/2026');
    } finally {
      createPdf.mockRestore();
      await app.close();
    }
  });
});
