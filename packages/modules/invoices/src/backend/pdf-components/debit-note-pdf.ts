import path from 'node:path';
import { createRequire } from 'node:module';
import type { Content, TableCell, TDocumentDefinitions, TFontDictionary } from 'pdfmake/interfaces.js';
import type { DebitNote, TranslationLanguage } from '@endora-commerce/contracts';
import { invoicesProse, type InvoicesProseKey, type InvoicesTranslate, type ProseParams } from '../invoices-prose.js';
import { money } from './sections.js';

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
  readonly language: TranslationLanguage;
}

/** The document definition, for a renderer and for a test that reads what is drawn. */
export async function debitNoteDefinition(note: DebitNote, prose: DebitNoteProse): Promise<TDocumentDefinitions> {
  const say = (key: InvoicesProseKey, params?: ProseParams): Promise<string> =>
    invoicesProse(prose.translate, key, prose.language, params);
  const references = [
    ...(note.orderBusinessId ? [await say('debitNote.reference.order', { order: note.orderBusinessId })] : []),
    ...(note.returnReference ? [await say('debitNote.reference.return', { rma: note.returnReference })] : []),
    ...(note.invoiceNumber ? [await say('debitNote.reference.invoice', { invoice: note.invoiceNumber })] : []),
    ...(note.correctionNumber ? [await say('debitNote.reference.correction', { correction: note.correctionNumber })] : []),
  ];
  const party = async (label: InvoicesProseKey, p: { name: string; taxId: string; lines: string[] }): Promise<Content> => ({
    stack: [
      { text: await say(label), bold: true, margin: [0, 0, 0, 2] },
      { text: p.name },
      ...(p.taxId ? [{ text: `${await say('pdf.label.taxId')}: ${p.taxId}` }] : []),
      ...p.lines.filter(Boolean).map((text) => ({ text })),
    ],
  });
  const address = (a: { addressLine1?: string; addressLine2?: string; postalCode?: string; city?: string; country?: string }) => [
    a.addressLine1 ?? '',
    a.addressLine2 ?? '',
    [a.postalCode, a.city].filter(Boolean).join(' '),
    a.country ?? '',
  ];
  const amount = (n: number): string => `${money(n)} ${note.currency}`;

  const content: Content[] = [
    { text: await say('debitNote.heading', { number: note.number }), style: 'title' },
    { text: `${await say('pdf.label.issuedAt')}: ${note.issuedAt.slice(0, 10)}`, margin: [0, 0, 0, 12] },
    {
      columns: [
        await party('pdf.label.seller', { name: note.seller.legalName, taxId: note.seller.taxId, lines: address(note.seller) }),
        await party('pdf.label.buyer', { name: note.buyer.name, taxId: note.buyer.taxId, lines: address(note.buyer) }),
      ],
      columnGap: 24,
      margin: [0, 0, 0, 12],
    },
    ...(references.length > 0
      ? [{ text: await say('debitNote.references', { references: references.join('; ') }), margin: [0, 0, 0, 12] } as Content]
      : []),
    {
      table: {
        headerRows: 1,
        widths: [24, '*', 'auto'],
        body: [
          [
            { text: await say('pdf.column.ordinal'), bold: true },
            { text: await say('pdf.column.name'), bold: true },
            { text: await say('debitNote.column.amount'), bold: true, alignment: 'right' },
          ],
          ...note.lines.map((l): TableCell[] => [String(l.ordinal), l.name, { text: amount(l.amount), alignment: 'right' as const }]),
        ],
      },
      layout: 'lightHorizontalLines',
      margin: [0, 0, 0, 8],
    },
    {
      columns: [{ text: '' }, { text: [`${await say('pdf.label.total')}: `, amount(note.total)], bold: true, alignment: 'right', width: 'auto' }],
      margin: [0, 0, 0, 12],
    },
    {
      text: note.returnReference
        ? await say('debitNote.setOff', { rma: note.returnReference, date: note.settledOn })
        : await say('debitNote.setOffUnreferenced', { date: note.settledOn }),
      margin: [0, 0, 0, 24],
    },
    { text: await say('debitNote.footer'), style: 'footer' },
  ];
  return {
    info: { title: note.number },
    content,
    defaultStyle: { font: 'Roboto', fontSize: 9 },
    styles: {
      title: { fontSize: 14, bold: true, margin: [0, 0, 0, 4] },
      footer: { fontSize: 8, italics: true },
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
