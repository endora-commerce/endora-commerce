import { documentDayOf } from '@endora-commerce/contracts';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { Content, TableCell, TDocumentDefinitions, TFontDictionary } from 'pdfmake/interfaces.js';
import type { DebitNote, TranslationLanguage } from '@endora-commerce/contracts';
import { printedLabel, type StoredInvoiceLabels } from '../document/issued-labels.js';
import { type InvoicesProseKey, type InvoicesTranslate, type ProseParams } from '../invoices-prose.js';
import { proseLanguages, storedLanguages } from '../services/invoice-languages.js';
import { beside, besideNumbered, money, stacked } from './sections.js';

/**
 * The debit note's PDF — issue #2787 (PR 3). A fixed layout, drawn on demand
 * from what the note froze at issue; no asset is stored (D-6), and no
 * document template applies: a note is not an invoice, and its wording is the
 * accountant's (Q-5.3), not a layout an operator designs.
 *
 * No VAT anywhere: no rate, no net, no VAT summary. The footer says so; the
 * note names the order, the return, and the VAT invoice and correction that
 * existed when it was issued, and that it was settled by set-off against the
 * refund.
 */
export interface DebitNoteProse {
  readonly translate?: InvoicesTranslate | undefined;
  /** The labels the note was issued with (issue #3389); without them they are read live. */
  readonly labels?: StoredInvoiceLabels | null | undefined;
}

/** Every label the note prints, which it stores when it is issued. */
export const DEBIT_NOTE_LABEL_KEYS = [
  'debitNote.heading',
  'pdf.label.issuedAt',
  'pdf.label.seller',
  'pdf.label.buyer',
  'pdf.label.taxId',
  'debitNote.references',
  'debitNote.reference.order',
  'debitNote.reference.return',
  'debitNote.reference.invoice',
  'debitNote.reference.correction',
  'pdf.column.ordinal',
  'pdf.column.name',
  'debitNote.column.amount',
  'pdf.label.total',
  'debitNote.setOff',
  'debitNote.setOffUnreferenced',
  'debitNote.footer',
] as const satisfies readonly InvoicesProseKey[];
type DebitNoteLabelKey = (typeof DEBIT_NOTE_LABEL_KEYS)[number];

const FONT_SIZE = 9;
const FOOTER_SIZE = 8;

/**
 * The document definition, for a renderer and for a test that reads what is drawn. Issue #3389 — a
 * note in two languages is laid out as an invoice is: short labels beside each other, and in the
 * table, as under each sentence, the second language on its own line, smaller.
 */
export async function debitNoteDefinition(note: DebitNote, prose: DebitNoteProse): Promise<TDocumentDefinitions> {
  const stored = storedLanguages(note);
  const languages = proseLanguages(stored);
  type Text = readonly [primary: string, secondary: string | null];
  type Words = (key: DebitNoteLabelKey, params?: ProseParams) => Promise<string>;
  const words =
    (language: TranslationLanguage, labels: Readonly<Record<string, string>> | null | undefined): Words =>
    (key, params) =>
      printedLabel(labels, prose.translate, key, language, params, { channel: note.salesChannelId ?? null });
  const inBoth = async (compose: (text: Words) => Promise<string>): Promise<Text> => [
    await compose(words(languages.primary, prose.labels?.primary)),
    languages.secondary === null ? null : await compose(words(languages.secondary, prose.labels?.secondary)),
  ];
  const say = (key: DebitNoteLabelKey, params?: ProseParams): Promise<Text> => inBoth((text) => text(key, params));
  const label = async (key: DebitNoteLabelKey): Promise<string> => beside(...(await say(key)));
  const references = await inBoth(async (text) => {
    const named = [
      ['debitNote.reference.order', 'order', note.orderBusinessId],
      ['debitNote.reference.return', 'rma', note.returnReference],
      ['debitNote.reference.invoice', 'invoice', note.invoiceNumber],
      ['debitNote.reference.correction', 'correction', note.correctionNumber],
    ] as const;
    const list: string[] = [];
    for (const [key, param, value] of named) {
      if (value) list.push(await text(key, { [param]: value }));
    }
    return list.length === 0 ? '' : text('debitNote.references', { references: list.join('; ') });
  });
  const party = async (title: DebitNoteLabelKey, p: { name: string; taxId: string; lines: string[] }): Promise<Content> => ({
    stack: [
      { text: await label(title), bold: true, margin: [0, 0, 0, 2] },
      { text: p.name },
      ...(p.taxId ? [{ text: `${await label('pdf.label.taxId')}: ${p.taxId}` }] : []),
      ...p.lines.filter(Boolean).map((text) => ({ text })),
    ],
  });
  const address = (a: { addressLine1?: string; addressLine2?: string; postalCode?: string; city?: string; country?: string }) => [
    a.addressLine1 ?? '',
    a.addressLine2 ?? '',
    [a.postalCode, a.city].filter(Boolean).join(' '),
    a.country ?? '',
  ];
  const amount = (n: number): string => `${money(n, stored.primary)} ${note.currency}`;

  const content: Content[] = [
    { text: besideNumbered(...(await say('debitNote.heading')), note.number), style: 'title' },
    { text: `${await label('pdf.label.issuedAt')}: ${documentDayOf(note)}`, margin: [0, 0, 0, 12] },
    {
      columns: [
        await party('pdf.label.seller', { name: note.seller.legalName, taxId: note.seller.taxId, lines: address(note.seller) }),
        await party('pdf.label.buyer', { name: note.buyer.name, taxId: note.buyer.taxId, lines: address(note.buyer) }),
      ],
      columnGap: 24,
      margin: [0, 0, 0, 12],
    },
    ...(references[0]
      ? [{ ...stacked(...references, FONT_SIZE), margin: [0, 0, 0, 12] } as Content]
      : []),
    {
      table: {
        headerRows: 1,
        ...(languages.secondary === null ? {} : { keepWithHeaderRows: 1, dontBreakRows: true }),
        widths: [24, '*', 'auto'],
        body: [
          [
            { ...stacked(...(await say('pdf.column.ordinal')), FONT_SIZE), bold: true },
            { ...stacked(...(await say('pdf.column.name')), FONT_SIZE), bold: true },
            { ...stacked(...(await say('debitNote.column.amount')), FONT_SIZE), bold: true, alignment: 'right' },
          ],
          ...note.lines.map((l): TableCell[] => [String(l.ordinal), stacked(l.name, l.secondaryName, FONT_SIZE), { text: amount(l.amount), alignment: 'right' as const, noWrap: true }]),
        ],
      },
      layout: 'lightHorizontalLines',
      margin: [0, 0, 0, 8],
    },
    {
      columns: [{ text: '' }, { text: [`${await label('pdf.label.total')}: `, amount(note.total)], bold: true, alignment: 'right', width: 'auto' }],
      margin: [0, 0, 0, 12],
    },
    {
      ...stacked(
        ...(note.returnReference
          ? await say('debitNote.setOff', { rma: note.returnReference, date: note.settledOn })
          : await say('debitNote.setOffUnreferenced', { date: note.settledOn })),
        FONT_SIZE,
      ),
      margin: [0, 0, 0, 24],
    },
    { ...stacked(...(await say('debitNote.footer')), FOOTER_SIZE), style: 'footer' },
  ];
  return {
    info: { title: note.number },
    content,
    defaultStyle: { font: 'Roboto', fontSize: FONT_SIZE },
    styles: {
      title: { fontSize: 14, bold: true, margin: [0, 0, 0, 4] },
      footer: { fontSize: FOOTER_SIZE, italics: true },
    },
    pageMargins: [40, 40, 40, 40],
  };
}

/** The note's PDF bytes. */
export async function renderDebitNotePdf(note: DebitNote, prose: DebitNoteProse): Promise<Uint8Array> {
  return pdfBytes(await debitNoteDefinition(note, prose));
}

// pdfmake's font dictionary and URL policy are process-global; every renderer
// in the platform sets them to the same values — the bundled Roboto family,
// which covers Polish, and a deny-all URL policy (as `comparisons` and
// `document_templates` do).
interface PdfMakeSingleton {
  setFonts(fonts: TFontDictionary): void;
  setUrlAccessPolicy(policy: ((url: string) => boolean) | undefined): void;
  createPdf(definition: TDocumentDefinitions): { getBuffer(): Promise<Buffer> };
}

const requireFromHere = createRequire(import.meta.url);
let pdfMake: PdfMakeSingleton | null = null;

function configured(): PdfMakeSingleton {
  if (pdfMake) return pdfMake;
  const loaded = requireFromHere('pdfmake') as PdfMakeSingleton;
  const fontsDir = requireFromHere.resolve('pdfmake/package.json').replace(/package\.json$/, `fonts${path.sep}Roboto${path.sep}`);
  loaded.setFonts({
    Roboto: {
      normal: `${fontsDir}Roboto-Regular.ttf`,
      bold: `${fontsDir}Roboto-Medium.ttf`,
      italics: `${fontsDir}Roboto-Italic.ttf`,
      bolditalics: `${fontsDir}Roboto-MediumItalic.ttf`,
    },
  });
  loaded.setUrlAccessPolicy(() => false);
  pdfMake = loaded;
  return loaded;
}

async function pdfBytes(definition: TDocumentDefinitions): Promise<Uint8Array> {
  const buffer = await configured().createPdf(definition).getBuffer();
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}
