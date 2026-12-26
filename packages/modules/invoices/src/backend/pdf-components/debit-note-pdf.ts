import path from 'node:path';
import { createRequire } from 'node:module';
import type { Content, TableCell, TDocumentDefinitions, TFontDictionary } from 'pdfmake/interfaces.js';
import type { DebitNote, TranslationLanguage } from '@endora-commerce/contracts';
import { invoicesProse, type InvoicesProseKey, type InvoicesTranslate, type ProseParams } from '../invoices-prose.js';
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
}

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
  const inBoth = async (compose: (language: TranslationLanguage) => Promise<string>): Promise<Text> => [
    await compose(languages.primary),
    languages.secondary === null ? null : await compose(languages.secondary),
  ];
  const say = (key: InvoicesProseKey, params?: ProseParams): Promise<Text> =>
    inBoth((language) => invoicesProse(prose.translate, key, language, params));
  const label = async (key: InvoicesProseKey): Promise<string> => beside(...(await say(key)));
  const references = await inBoth(async (language) => {
    const named = [
      ['debitNote.reference.order', 'order', note.orderBusinessId],
      ['debitNote.reference.return', 'rma', note.returnReference],
      ['debitNote.reference.invoice', 'invoice', note.invoiceNumber],
      ['debitNote.reference.correction', 'correction', note.correctionNumber],
    ] as const;
    const list: string[] = [];
    for (const [key, param, value] of named) {
      if (value) list.push(await invoicesProse(prose.translate, key, language, { [param]: value }));
    }
    return list.length === 0
      ? ''
      : invoicesProse(prose.translate, 'debitNote.references', language, { references: list.join('; ') });
  });
  const party = async (title: InvoicesProseKey, p: { name: string; taxId: string; lines: string[] }): Promise<Content> => ({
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
    { text: `${await label('pdf.label.issuedAt')}: ${note.issuedAt.slice(0, 10)}`, margin: [0, 0, 0, 12] },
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
