import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { InvoiceDetail } from '@endora-commerce/contracts';
import {
  INVOICE_PDF_LABEL_KEYS,
  headerSection,
  interpolate,
  lineItemsSection,
  money,
  totalsSection,
  unitMoney,
  vatSummarySection,
  type InvoicePdfLabels,
} from './sections.js';
import { sampleInvoiceDetail } from './sample.js';

/**
 * Owner ruling of 2026-10-25 (`specs/pricing/worked-examples.md` §10.18) — the
 * invoice's unit net price column shows up to four places (a Polish invoice
 * may: art. 106e ust. 1 pkt 9 names the unit price without prescribing its
 * precision); the line values and the totals keep two.
 */
describe('invoice PDF — unit net price', () => {
  it('shows a unit price with its significant places, up to four', () => {
    expect(unitMoney(0.0125)).toBe('0,0125');
    expect(unitMoney(1.505)).toBe('1,505');
    expect(unitMoney(1.5)).toBe('1,50');
    expect(unitMoney(1234.5)).toBe(money(1234.5));
  });

  it('the lines table prints the unit net price at four places and the line value at two', () => {
    const invoice = {
      lines: [
        { ordinal: 1, name: 'Screw', unit: 'szt.', quantity: 10_000, unitNetPrice: 0.0125, taxRate: 0.23, netValue: 125, grossValue: 153.75 },
      ],
    } as unknown as InvoiceDetail;
    const table = lineItemsSection(invoice) as { table: { body: Array<Array<{ text: string }>> } };
    const row = table.table.body[1]!.map((c) => c.text);
    expect(row).toContain('0,0125');
    expect(row).toContain(money(125));
  });
});

/**
 * Issue #428 point 2 — an invoice paid above its gross shows the amount due
 * clamped at 0 and the excess as an explicit overpayment, never a negative
 * amount due.
 */
describe('invoice PDF — overpayment', () => {
  const pl = JSON.parse(
    readFileSync(new URL('../../../i18n/pl.json', import.meta.url), 'utf8'),
  ) as Record<string, string>;
  const PL: InvoicePdfLabels = Object.fromEntries(
    INVOICE_PDF_LABEL_KEYS.map((key) => [key, pl[key]!]),
  ) as InvoicePdfLabels;
  const texts = (content: unknown): string[] =>
    ((content as { stack: Array<{ text: string }> }).stack ?? []).map((c) => c.text);

  it('prints the overpayment beside an amount due of 0', () => {
    const invoice = { ...sampleInvoiceDetail(), grossTotal: 2400, paidTotal: 2450, amountDue: 0, overpayment: 50 };
    const lines = texts(totalsSection(invoice, 'pl', { showAmountInWords: false }, PL));
    expect(lines).toContain(`Do zapłaty: ${money(0)} USD`);
    expect(lines).toContain(`Nadpłata: ${money(50)} USD`);
  });

  it('takes the label from the template, and can be hidden', () => {
    const invoice = { ...sampleInvoiceDetail(), paidTotal: 2450, amountDue: 0, overpayment: 50 };
    expect(texts(totalsSection(invoice, 'pl', { labelOverpayment: 'Overpayment' }, PL))).toContain(
      `Overpayment: ${money(50)} USD`,
    );
    expect(texts(totalsSection(invoice, 'pl', { showOverpayment: false }, PL)).join('\n')).not.toContain('Nadpłata');
  });

  it('labels it in English on an English document', () => {
    const invoice = { ...sampleInvoiceDetail(), paidTotal: 2450, amountDue: 0, overpayment: 50 };
    expect(texts(totalsSection(invoice, 'en', {}))).toContain(`Overpayment: ${money(50)} USD`);
  });

  it('prints no overpayment line when nothing was overpaid', () => {
    const lines = texts(totalsSection(sampleInvoiceDetail(), 'pl', {}, PL));
    expect(lines.join('\n')).not.toContain('Nadpłata');
  });

  it('offers the overpayment as a merge field', () => {
    const invoice = { ...sampleInvoiceDetail(), overpayment: 50 };
    expect(interpolate('{{var invoice.overpayment}}', invoice)).toBe(money(50));
  });
});

/**
 * Issue #2820 — a correction prints its reason under the header, in the
 * document's language, as art. 106j ust. 2 pkt 2a of the Polish VAT Act asks.
 */
describe('invoice PDF — correction reason', () => {
  const pl = JSON.parse(
    readFileSync(new URL('../../../i18n/pl.json', import.meta.url), 'utf8'),
  ) as Record<string, string>;
  const PL: InvoicePdfLabels = Object.fromEntries(
    INVOICE_PDF_LABEL_KEYS.map((key) => [key, pl[key]!]),
  ) as InvoicePdfLabels;
  const rows = (content: unknown): string[] =>
    (content as { table: { body: Array<Array<{ text: string }>> } }).table.body.map((r) => r[0]!.text);
  const reason = 'Zwrot towaru (zwrot RMA-2026-0002 z dnia 2026-12-11)';
  const correction = { ...sampleInvoiceDetail(), kind: 'correction' as const, correctionReason: reason, correctionCause: 'return' as const };

  it('prints the reason right under the title', () => {
    const printed = rows(headerSection(correction, {}, { labels: PL }));
    expect(printed[1]).toBe(`Przyczyna korekty: ${reason}`);
    expect(rows(headerSection(correction))[1]).toBe(`Reason for correction: ${reason}`);
  });

  it('prints none for a correction issued without one, nor on any other kind', () => {
    const legacy = rows(headerSection({ ...correction, correctionReason: null }, {}, { labels: PL }));
    expect(legacy.join('\n')).not.toContain('Przyczyna korekty');
    const invoice = rows(headerSection({ ...correction, kind: 'invoice' }, {}, { labels: PL }));
    expect(invoice.join('\n')).not.toContain('Przyczyna korekty');
  });
});

/**
 * Issue #3282 — a correction issued with the reduction wording names the
 * invoice it corrects and states its amount as a reduction, never as an amount
 * to pay. One issued before it (no marker) keeps the print it was issued with.
 */
describe('invoice PDF — a correction that lowers the amount', () => {
  const pl = JSON.parse(
    readFileSync(new URL('../../../i18n/pl.json', import.meta.url), 'utf8'),
  ) as Record<string, string>;
  const PL: InvoicePdfLabels = Object.fromEntries(
    INVOICE_PDF_LABEL_KEYS.map((key) => [key, pl[key]!]),
  ) as InvoicePdfLabels;
  const rows = (content: unknown): string[] =>
    (content as { table: { body: Array<Array<{ text: string }>> } }).table.body.map((r) => r[0]!.text);
  const texts = (content: unknown): string[] =>
    (content as { stack: Array<{ text: string }> }).stack.map((c) => c.text);
  const correction: InvoiceDetail = {
    ...sampleInvoiceDetail(),
    kind: 'correction',
    number: 'KOR 1/2026',
    currency: 'PLN',
    paymentDueDate: null,
    paymentMethod: null,
    grossTotal: 71.98,
    total: 71.98,
    paidTotal: 0,
    amountDue: 0,
    overpayment: 0,
    correctionReason: 'Zwrot towaru',
    reductionAmount: 71.98,
    correctionWording: 'reduction',
    correctedInvoice: {
      id: '00000000-0000-4000-8000-0000000000cc',
      number: 'FV 1/2026',
      issuedAt: '2026-12-01T10:00:00.000Z',
      ksefReferenceNumber: null,
    },
  };
  const legacy: InvoiceDetail = { ...correction, correctionWording: null };

  it('names the corrected invoice right under the title, and asks for no payment', () => {
    const printed = rows(headerSection(correction, {}, { labels: PL }));
    expect(printed[1]).toBe('Dotyczy faktury: FV 1/2026 z dnia 2026-12-01');
    expect(printed[2]).toBe('Przyczyna korekty: Zwrot towaru');
    expect(printed.join('\n')).not.toMatch(/KSeF|Termin płatności|Metoda płatności/);
    expect(rows(headerSection(correction))[1]).toBe('Corrects invoice: FV 1/2026 of 2026-12-01');
  });

  it('prints the corrected invoice’s KSeF number once it is stored, also beside a block that prints the document’s own', () => {
    const filed = {
      ...correction,
      ksefReferenceNumber: 'KSEF-KOR',
      correctedInvoice: { ...correction.correctedInvoice!, ksefReferenceNumber: 'KSEF-FV' },
    };
    expect(rows(headerSection(filed, {}, { labels: PL }))[2]).toBe('Numer KSeF faktury korygowanej: KSEF-FV');
    const standsDown = rows(headerSection(filed, {}, { labels: PL, suppressKsefNumber: true })).join('\n');
    expect(standsDown).toContain('KSEF-FV');
    expect(standsDown).not.toContain('KSEF-KOR');
  });

  it('states the amount as a reduction, whatever a template shows or labels', () => {
    const expected = `Kwota zmniejszenia (na korzyść nabywcy): ${money(71.98)} PLN`;
    const lines = texts(totalsSection(correction, 'pl', {}, PL));
    expect(lines[0]).toBe(expected);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatch(/^Słownie: /);
    const custom = texts(
      totalsSection(
        { ...correction, paidTotal: 71.98 },
        'pl',
        { labelAmountDue: 'Do zapłaty', labelPaid: 'Paid', showAmountDue: false, showGross: false, showAmountInWords: false },
        PL,
      ),
    );
    expect(custom).toEqual([expected]);
  });

  it('keeps the print of a correction issued before the wording', () => {
    expect(rows(headerSection(legacy, {}, { labels: PL })).join('\n')).not.toContain('Dotyczy faktury');
    expect(texts(totalsSection(legacy, 'pl', { showAmountInWords: false }, PL))).toEqual([
      `Zapłacono: ${money(0)} PLN`,
      `Do zapłaty: ${money(71.98)} PLN`,
      `Razem: ${money(71.98)} PLN`,
    ]);
    expect(interpolate('{{var invoice.amountDue}}', legacy)).toBe(money(71.98));
  });

  it('keeps "to be paid" on a correction that raises the amount', () => {
    const raise: InvoiceDetail = { ...legacy, reductionAmount: null, amountDue: 71.98 };
    expect(texts(totalsSection(raise, 'pl', {}, PL))).toContain(`Do zapłaty: ${money(71.98)} PLN`);
  });

  it('offers the new values as merge fields, empty where the document does not print them', () => {
    const text =
      '{{var invoice.correctedNumber}}|{{var invoice.correctedIssuedAt}}|{{var invoice.correctedKsefNumber}}|{{var invoice.reduction}}';
    expect(interpolate(text, correction)).toBe(`FV 1/2026|2026-12-01||${money(71.98)}`);
    expect(interpolate(text, legacy)).toBe('|||');
    expect(interpolate(text, sampleInvoiceDetail())).toBe('|||');
    expect(interpolate('{{var invoice.amountDue}}', correction)).toBe(money(0));
  });
});

/** Issue #3424 — the date printed is the stored day, and the UTC one on a document without it. */
describe('invoice PDF — the issue date', () => {
  const at = '2026-12-31T23:30:00.000Z';
  const drawn = (over: Partial<InvoiceDetail>): string =>
    JSON.stringify(headerSection({ ...sampleInvoiceDetail(), issuedAt: at, saleDate: null, ...over }));

  it('is the day of the document, for the sale as well when none is stored', () => {
    expect(drawn({ issuedOn: '2027-01-01' })).toContain('Issue date: 2027-01-01');
    expect(drawn({ issuedOn: '2027-01-01' })).not.toContain('2026-12-31');
    expect(drawn({})).toContain('Issue date: 2026-12-31');
    expect(interpolate('{{ var invoice.issuedAt }}', { ...sampleInvoiceDetail(), issuedAt: at, issuedOn: '2027-01-01' })).toBe('2027-01-01');
  });
});

/** Issue #3406 — the VAT table prints the stored amounts and works nothing out again. */
describe('invoice PDF — the VAT per rate', () => {
  it('prints 0.99 where the stored row has it, though 4.28 × 23 % is 0.98', () => {
    const inv: InvoiceDetail = {
      ...sampleInvoiceDetail(),
      vatSummary: [{ taxRate: 0.23, netTotal: 4.28, vatAmount: 0.99, grossTotal: 5.27 }],
    };
    const printed = JSON.stringify(vatSummarySection(inv));
    for (const amount of [4.28, 0.99, 5.27]) expect(printed).toContain(`"${money(amount)}"`);
    expect(printed).not.toContain(`"${money(0.98)}"`);
  });
});
