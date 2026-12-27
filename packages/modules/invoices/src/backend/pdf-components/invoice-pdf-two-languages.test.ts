import { readFileSync } from 'node:fs';
import type { InvoiceDetail } from '@endora-commerce/contracts';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createInvoiceDocumentType } from '../document/invoice-document-type.js';
import { labelsAtIssue, type StoredInvoiceLabels } from '../document/issued-labels.js';
import { invoiceRenderInput } from '../document/render-invoice.js';
import { fillPlaceholders } from '../invoices-prose.js';
import { GENERIC_INVOICE_TEMPLATE_CONTENT } from '../seeds/generic-invoice-template.js';
import { sampleInvoiceDetail } from './sample.js';

/**
 * Issue #2556 — an invoice prints in the languages it was issued in: every label, the lines' names
 * and units, the payment method and a correction's reason in both, the amount in words in the
 * first. One that stores no languages prints exactly as before the two languages.
 */
const bundle = (language: string): Record<string, string> =>
  JSON.parse(readFileSync(new URL(`../../../i18n/${language}.json`, import.meta.url), 'utf8')) as Record<string, string>;
const PL = bundle('pl');
const EN = bundle('en');
/** The shop's own German labels, added on the Translations screen. */
const DE: Record<string, string> = {};

type Node = { type: string; props: Record<string, unknown> };
const LAYOUT = (GENERIC_INVOICE_TEMPLATE_CONTENT.languages as Record<string, { content: Node[] }>)['pl-PL']!.content;

const issued: InvoiceDetail = { ...sampleInvoiceDetail(), kind: 'invoice', currency: 'PLN' };
const correction: InvoiceDetail = {
  ...issued,
  kind: 'correction',
  correctionWording: 'reduction',
  reductionAmount: 123.45,
  amountDue: 0,
  correctionReason: 'Returned goods',
  correctionCause: 'return',
  paymentDueDate: null,
  paymentMethod: null,
  correctedInvoice: { id: issued.id, number: 'INV-1', issuedAt: issued.issuedAt, ksefReferenceNumber: 'KSEF-1' },
};

/** What the document stores of its labels; `null` for one issued before issue #2556. */
let stored: StoredInvoiceLabels | null = null;
const translate = async (key: string, language: string, params?: Record<string, string | number>): Promise<string> =>
  fillPlaceholders((language === 'pl' ? PL : language === 'en' ? EN : language === 'de' ? DE : {})[key] ?? `invoices.${key}`, params);

const type = createInvoiceDocumentType({
  contributed: { present: () => [] } as never,
  loadAssetImage: async () => null,
  translate,
  issuedLabels: async () => stored,
});

/** Every node of the built-in layout, with one block's props changed when asked. */
async function render(detail: InvoiceDetail, changed: Record<string, Record<string, unknown>> = {}): Promise<unknown[]> {
  const input = invoiceRenderInput(detail);
  const prepared = await type.prepareRender!(input.data, { placedBlocks: null, preview: false, language: input.language });
  const nodes: unknown[] = [];
  for (const node of LAYOUT) {
    const block = type.blocks().find((b) => b.name === node.type);
    if (!block) continue;
    nodes.push(
      await block.render({
        props: { ...node.props, ...changed[node.type] },
        data: input.data,
        prepared,
        language: input.language,
        context: {} as never,
        interpolate: (text) => text,
      }),
    );
  }
  return JSON.parse(JSON.stringify(nodes)) as unknown[];
}

/** The texts of the document in the order they are drawn, a cell of several parts as one. */
function textsOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(textsOf);
  if (!value || typeof value !== 'object') return [];
  const { text } = value as { text?: unknown };
  if (typeof text === 'string') return text ? [text] : [];
  if (Array.isArray(text)) return [text.map((t) => (typeof t === 'string' ? t : (t as { text: string }).text)).join('')];
  return Object.values(value).flatMap(textsOf);
}

const bilingual = (detail: InvoiceDetail, over: Partial<InvoiceDetail> = {}): InvoiceDetail => ({
  ...detail,
  primaryLanguage: 'pl-PL',
  secondaryLanguage: 'en-GB',
  lines: detail.lines.map((l, i) => ({ ...l, secondaryName: i === 0 ? 'Second name' : null, secondaryUnit: i === 0 ? 'pcs' : null })),
  ...over,
});

let unregister: () => void;
beforeEach(() => {
  unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl']));
});
afterEach(() => {
  unregister();
  stored = null;
  for (const key of Object.keys(DE)) delete DE[key];
});

describe('an invoice issued before the two languages', () => {
  const before = JSON.parse(readFileSync(new URL('./invoice-pdf-one-language.fixture.json', import.meta.url), 'utf8')) as Record<string, unknown[]>;

  // The fixture is what the code before issue #2556 drew for these two documents.
  it.each([
    ['invoice', issued],
    ['correction', correction],
  ])('prints the %s text for text as it did', async (name, detail) => {
    expect(await render(detail)).toEqual(before[name]);
    expect(await render({ ...detail, primaryLanguage: null, secondaryLanguage: null })).toEqual(before[name]);
    // One issued since in Polish only is the same print.
    expect(await render({ ...detail, primaryLanguage: 'pl-PL', secondaryLanguage: null })).toEqual(before[name]);
  });
});

describe('an invoice in two languages', () => {
  it('prints every label, name and unit in both, and the amount in words in the first', async () => {
    const texts = textsOf(await render(bilingual(issued, { paymentMethod: 'First method', secondaryPaymentMethod: 'Second method' })));
    const all = texts.join('\n');
    expect(texts[0]).toBe(`${PL['pdf.title.invoice']} nr / Invoice No. ${issued.number}`);
    for (const key of ['issuedAt', 'saleDate', 'paymentDue', 'taxId', 'total', 'paid', 'amountDue', 'inWords']) {
      expect(all).toContain(`${PL[`pdf.label.${key}`]} / ${EN[`pdf.label.${key}`]}: `);
    }
    expect(all).toContain(`${PL['pdf.label.paymentMethod']} / Payment method: First method / Second method`);
    for (const key of ['seller', 'buyer']) expect(texts).toContain(`${PL[`pdf.label.${key}`]} / ${EN[`pdf.label.${key}`]}`);
    for (const key of ['column.name', 'column.unit', 'column.quantity', 'column.unitNet', 'column.taxRate', 'column.net', 'vat.rate', 'vat.amount']) {
      expect(texts).toContain(`${PL[`pdf.${key}`]}\n${EN[`pdf.${key}`]}`);
    }
    expect(texts).toContain(`${issued.lines[0]!.name}\nSecond name`);
    expect(texts).toContain(`${issued.lines[0]!.unit}\npcs`);
    expect(texts).toContain(issued.lines[1]!.name);
    const [one] = textsOf(await render(issued)).filter((t) => t.startsWith(PL['pdf.label.inWords']!));
    const [two] = texts.filter((t) => t.startsWith(PL['pdf.label.inWords']!));
    expect(two!.split(': ')[1]).toBe(one!.split(': ')[1]);
    // The sentence of the default footer in both languages, the seller's line once.
    const [thanks, seller] = PL['pdf.footer.default']!.split('\n');
    expect(texts.at(-1)!.split('\n')).toEqual([
      thanks,
      EN['pdf.footer.default']!.split('\n')[0],
      seller!.replace('{{var seller.legalName}}', issued.seller.legalName).replace('{{var seller.taxId}}', issued.seller.taxId!),
    ]);
  });

  it('prints a correction’s reason, its original and its reduction in both', async () => {
    const all = textsOf(await render(bilingual(correction, { secondaryCorrectionReason: 'The second reason' }))).join('\n');
    expect(all).toContain(`${PL['pdf.label.correctionReason']} / ${EN['pdf.label.correctionReason']}: Returned goods / The second reason`);
    const ref = { number: 'INV-1', date: issued.issuedAt.slice(0, 10) };
    expect(all).toContain(`${fillPlaceholders(PL['pdf.label.correctedInvoice']!, ref)} / ${fillPlaceholders(EN['pdf.label.correctedInvoice']!, ref)}`);
    expect(all).toContain(`${PL['pdf.label.reduction']} / ${EN['pdf.label.reduction']}: 123,45 PLN`);
  });

  it('prints a text that is the same in both once', async () => {
    const texts = textsOf(
      await render(bilingual(issued, { primaryLanguage: 'en-US', secondaryLanguage: 'fr-FR', paymentMethod: 'Card', secondaryPaymentMethod: 'Card' })),
    );
    // French is not enabled, so its labels read English: the first language here.
    expect(texts[0]).toBe(`Invoice No. ${issued.number}`);
    expect(texts).toContain('Payment method: Card');
    expect(texts).toContain('Unit');
  });

  it('writes the numbers and the amount in words of an English-first invoice in English', async () => {
    const texts = textsOf(await render(bilingual(issued, { primaryLanguage: 'en-US', secondaryLanguage: 'pl-PL' })));
    expect(texts[0]).toBe(`Invoice No. / ${PL['pdf.title.invoice']} nr ${issued.number}`);
    expect(texts.join('\n')).toContain('Total / Razem: 2,400.00 PLN');
    expect(texts.join('\n')).toMatch(/In words \/ \S+: two thousand/);
  });

  it('prints a label the operator typed as typed, and their text for the second language', async () => {
    const typed = {
      'invoices.InvoiceHeader': { labelIssuedAt: 'Our date' },
      'invoices.InvoiceFooter': { text: 'First footer', textSecondary: 'Second footer {{var invoice.number}}' },
    };
    const texts = textsOf(await render(bilingual(issued), typed));
    expect(texts).toContain(`Our date: ${issued.issuedAt.slice(0, 10)}`);
    expect(texts.at(-1)).toBe(`First footer\nSecond footer ${issued.number}`);
    expect(textsOf(await render(issued, typed)).at(-1)).toBe('First footer');
    const alone = textsOf(await render(bilingual(issued), { 'invoices.InvoiceFooter': { text: 'First footer' } }));
    expect(alone.at(-1)).toBe('First footer');
  });
});

describe('an issued invoice keeps the labels it was issued with', () => {
  it('when its labels are translated, changed or lost later', async () => {
    const german = bilingual(issued, { secondaryLanguage: 'de-DE' });
    stored = await labelsAtIssue(translate, { primary: 'pl', secondary: 'de' });
    const before = await render(german);
    expect(textsOf(before).join('\n')).toContain(`${PL['pdf.label.issuedAt']} / Issue date: `);

    unregister();
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    DE['pdf.label.issuedAt'] = 'Ausstellungsdatum';
    expect(await render(german)).toEqual(before);
    stored = await labelsAtIssue(translate, { primary: 'pl', secondary: 'de' });
    const translated = await render(german);
    expect(textsOf(translated).join('\n')).toContain(`${PL['pdf.label.issuedAt']} / Ausstellungsdatum: `);
    unregister();
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl']));
    expect(await render(german)).toEqual(translated);
  });

  it('and reads only a label it does not store, one that a later version added', async () => {
    const all = await labelsAtIssue(translate, { primary: 'pl', secondary: null });
    const { 'pdf.label.saleDate': _later, ...rest } = all.primary;
    stored = { primary: { ...rest, 'pdf.label.issuedAt': 'Kept' }, secondary: null };
    const texts = textsOf(await render({ ...issued, primaryLanguage: 'pl-PL', secondaryLanguage: null }));
    expect(texts).toContain(`Kept: ${issued.issuedAt.slice(0, 10)}`);
    expect(texts.some((t) => t.startsWith(`${PL['pdf.label.saleDate']}: `))).toBe(true);
  });
});
