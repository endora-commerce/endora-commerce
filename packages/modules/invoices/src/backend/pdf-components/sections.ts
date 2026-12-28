import type { Content, ContentText, TableCell } from 'pdfmake/interfaces.js';
import { unitPriceFractionDigits, type InvoiceDetail } from '@endora-commerce/contracts';
import { amountToWords, type AmountToWordsLocale } from '../services/amount-to-words.js';
import { fillPlaceholders, INVOICES_PROSE_EN, type InvoicesProseKey } from '../invoices-prose.js';

/**
 * Invoice PDF section builders (feature 047, US6). Each maps a slice of the
 * invoice data (+ optional Puck props) to pdfmake `Content`. Shared by the
 * built-in generic layout and the WYSIWYG template tree mapper.
 */

/** The language an invoice's numbers are written in: its primary one (issue #2556), Polish when it stores none. */
export const numberLanguageOf = (inv: Pick<InvoiceDetail, 'primaryLanguage'>): string => inv.primaryLanguage ?? 'pl-PL';

export function money(n: number, language = 'pl-PL'): string {
  return n.toLocaleString(language, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
/**
 * A unit price — the unit net price column: its significant places, up to
 * four, at least two (owner ruling of 2026-10-25; `unitPriceFractionDigits`).
 * Line values and totals are {@link money}, two places.
 */
export function unitMoney(n: number, language = 'pl-PL'): string {
  return n.toLocaleString(language, { minimumFractionDigits: 2, maximumFractionDigits: unitPriceFractionDigits(n) });
}
export function pct(rate: number): string {
  return `${Math.round(rate * 100)}%`;
}

/**
 * Every label the PDF draws that a template prop does not supply, keyed by its
 * key in this module's bundle. The renderer resolves them in the document's
 * `language` before drawing (`document/invoice-document-type.ts`); a section
 * built without them draws English.
 */
export const INVOICE_PDF_LABEL_KEYS = (Object.keys(INVOICES_PROSE_EN) as InvoicesProseKey[]).filter(
  (key): key is Extract<InvoicesProseKey, `pdf.${string}`> => key.startsWith('pdf.'),
);
export type InvoicePdfLabelKey = (typeof INVOICE_PDF_LABEL_KEYS)[number];
export type InvoicePdfLabels = Readonly<Record<InvoicePdfLabelKey, string>>;
export const INVOICE_PDF_LABELS_EN: InvoicePdfLabels = Object.fromEntries(
  INVOICE_PDF_LABEL_KEYS.map((key) => [key, INVOICES_PROSE_EN[key]]),
) as InvoicePdfLabels;

const TITLE_KEYS: Record<InvoiceDetail['kind'], InvoicePdfLabelKey> = {
  invoice: 'pdf.title.invoice',
  proforma: 'pdf.title.proforma',
  correction: 'pdf.title.correction',
  wz: 'pdf.title.wz',
};

/** Issue #2556 — the labels in the document's second language; `null` while it is printed in one. */
export type SecondLabels = InvoicePdfLabels | null;

/** Two texts beside each other, or the one when they are the same or there is no other. */
export function beside(primary: string, secondary: string | null | undefined, separator = ' / '): string {
  return secondary && secondary !== primary ? `${primary}${separator}${secondary}` : primary;
}

/** A label in the document's languages: `Data wystawienia / Issue date`. */
function labelReader(labels: InvoicePdfLabels, second: SecondLabels): (key: InvoicePdfLabelKey) => string {
  return (key) => beside(labels[key], second?.[key]);
}

/** A table cell's text: the second language on its own line under the first one, smaller. */
export function stacked(primary: string, secondary: string | null | undefined, fontSize: number): Pick<ContentText, 'text'> {
  if (!secondary || secondary === primary) return { text: primary };
  return { text: [primary, { text: `\n${secondary}`, fontSize: Math.max(5, fontSize - 1.5) }] };
}

/** `Faktura nr / Invoice No. X`: the number once when both titles end with their `{number}`. */
export function besideNumbered(primary: string, secondary: string | null, number: string): string {
  const ending = /\s*\{number\}\s*$/u;
  const once = secondary !== null && ending.test(primary) && ending.test(secondary);
  return fillPlaceholders(
    once ? `${beside(primary.replace(ending, ''), secondary.replace(ending, ''))} {number}` : beside(primary, secondary),
    { number },
  );
}

function numberedTitle(inv: InvoiceDetail, labels: InvoicePdfLabels, second: SecondLabels): string {
  const titled = (from: InvoicePdfLabels) =>
    fillPlaceholders(from['pdf.title.numbered'], { title: from[TITLE_KEYS[inv.kind]] });
  return besideNumbered(titled(labels), second ? titled(second) : null, inv.number);
}

type Align = 'left' | 'center' | 'right';
type Props = Record<string, unknown>;

function num(p: Props, key: string, fallback: number): number {
  const v = p[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}
function bool(p: Props, key: string, fallback: boolean): boolean {
  const v = p[key];
  if (typeof v === 'boolean') return v;
  if (v === 'true') return true;
  if (v === 'false') return false;
  return fallback;
}
function str(p: Props, key: string, fallback: string): string {
  const v = p[key];
  return typeof v === 'string' && v.trim() ? v : fallback;
}
function optStr(p: Props, key: string): string | undefined {
  const v = p[key];
  return typeof v === 'string' && v.trim() ? v : undefined;
}
function alignOf(p: Props, fallback: Align = 'left'): Align {
  const v = p['align'];
  return v === 'center' || v === 'right' || v === 'left' ? v : fallback;
}
function marginBox(
  p: Props,
  defaultTop: number,
  defaultBottom: number,
): [number, number, number, number] {
  return [0, num(p, 'marginTop', defaultTop), 0, num(p, 'marginBottom', defaultBottom)];
}

/**
 * The amount a correction is printed as reducing, or `null` when the document
 * prints as any other does: every other kind, a correction that raises the
 * amount, and one issued before the wording (issue #3282).
 */
function printedReduction(inv: InvoiceDetail): number | null {
  return inv.correctionWording === 'reduction' ? (inv.reductionAmount ?? null) : null;
}

/**
 * The amount due as printed. `amountDue` is 0 on every correction that lowers
 * the amount; one issued before the wording keeps the figure it was printed
 * with, because an issued document's print does not change (issue #3282).
 */
function printedAmountDue(inv: InvoiceDetail): number {
  if (inv.kind !== 'correction' || printedReduction(inv) !== null) return inv.amountDue;
  return Math.max(inv.grossTotal - inv.paidTotal, 0);
}

/** Interpolate `{{var invoice.x}}` / `{{var order.x}}` style tokens. */
export function interpolate(text: string, inv: InvoiceDetail): string {
  const reduction = printedReduction(inv);
  const corrected = reduction !== null ? inv.correctedInvoice : null;
  const map: Record<string, string> = {
    'invoice.number': inv.number,
    'invoice.total': money(inv.grossTotal, numberLanguageOf(inv)),
    'invoice.currency': inv.currency,
    'invoice.issuedAt': inv.issuedAt.slice(0, 10),
    'invoice.saleDate': inv.saleDate ?? inv.issuedAt.slice(0, 10),
    'invoice.amountDue': money(printedAmountDue(inv), numberLanguageOf(inv)),
    'invoice.overpayment': money(inv.overpayment, numberLanguageOf(inv)),
    // Issue #3282 — empty on every document that prints no reduction.
    'invoice.reduction': reduction !== null ? money(reduction, numberLanguageOf(inv)) : '',
    'invoice.correctedNumber': corrected?.number ?? '',
    'invoice.correctedIssuedAt': corrected?.issuedAt.slice(0, 10) ?? '',
    'invoice.correctedKsefNumber': corrected?.ksefReferenceNumber ?? '',
    'buyer.name': inv.buyer.name,
    'seller.legalName': inv.seller.legalName,
    'seller.taxId': inv.seller.taxId ?? '',
  };
  return text.replace(/\{\{\s*var\s+([\w.]+)\s*\}\}/g, (_m, key: string) => map[key] ?? '');
}

/** What the renderer tells the header beyond its props. */
export interface HeaderSectionOptions {
  /**
   * A present, placed contributed block prints the KSeF number itself, so the
   * header's own row stands down (`specs/134-paid-module-extraction/` T137).
   */
  readonly suppressKsefNumber?: boolean;
  /** The labels in the document's language. Absent, English. */
  readonly labels?: InvoicePdfLabels;
  /** Issue #2556 — the labels in the document's second language, printed beside them. */
  readonly secondLabels?: SecondLabels;
}

export function headerSection(
  inv: InvoiceDetail,
  props: Props = {},
  options: HeaderSectionOptions = {},
): Content {
  const labels = options.labels ?? INVOICE_PDF_LABELS_EN;
  const second = options.secondLabels ?? null;
  const label = labelReader(labels, second);
  const titleSize = num(props, 'titleSize', 14);
  const titleColor = optStr(props, 'titleColor');
  const titleBold = bool(props, 'titleBold', true);
  const align = alignOf(props, 'left');
  const rows: TableCell[][] = [
    [
      {
        text: numberedTitle(inv, labels, second),
        bold: titleBold,
        fontSize: titleSize,
        color: titleColor,
        alignment: align,
      },
    ],
  ];
  // Issue #3282 — a correction names the invoice it corrects, with its date and,
  // once stored, its KSeF number. Statutory, so no prop hides or relabels it.
  const reduces = printedReduction(inv) !== null;
  if (reduces && inv.correctedInvoice) {
    const corrected = inv.correctedInvoice;
    rows.push([
      {
        text: fillPlaceholders(label('pdf.label.correctedInvoice'), {
          number: corrected.number,
          date: corrected.issuedAt.slice(0, 10),
        }),
        alignment: align,
      },
    ]);
    if (corrected.ksefReferenceNumber) {
      rows.push([
        { text: `${label('pdf.label.correctedKsefNumber')}: ${corrected.ksefReferenceNumber}`, alignment: align },
      ]);
    }
  }
  // Issue #2820 — a correction states why it corrects (art. 106j ust. 2
  // pkt 2a of the Polish VAT Act), right under its title. A correction issued
  // before 0.117.0 stored none and prints none.
  if (inv.kind === 'correction' && inv.correctionReason) {
    rows.push([
      {
        text: `${label('pdf.label.correctionReason')}: ${beside(inv.correctionReason, inv.secondaryCorrectionReason)}`,
        alignment: align,
      },
    ]);
  }
  // The invoice's KSeF number — `invoices`' own statutory data, whichever path
  // recorded it (T137, D22 §3(a)). A label prop and deliberately **no**
  // show/hide prop: an operator may not switch off a statutory identifier that
  // a module toggle would otherwise remove.
  if (inv.ksefReferenceNumber && !options.suppressKsefNumber) {
    rows.push([
      {
        text: `${str(props, 'labelKsefNumber', label('pdf.label.ksefNumber'))}: ${inv.ksefReferenceNumber}`,
        alignment: align,
      },
    ]);
  }
  if (bool(props, 'showIssuedAt', true)) {
    rows.push([
      {
        text: `${str(props, 'labelIssuedAt', label('pdf.label.issuedAt'))}: ${inv.issuedAt.slice(0, 10)}`,
        alignment: align,
      },
    ]);
  }
  if (bool(props, 'showSaleDate', true)) {
    rows.push([
      {
        text: `${str(props, 'labelSaleDate', label('pdf.label.saleDate'))}: ${inv.saleDate ?? inv.issuedAt.slice(0, 10)}`,
        alignment: align,
      },
    ]);
  }
  // A reduction is paid by nobody: no payment date or method when it has none.
  if (bool(props, 'showPaymentDue', true) && !(reduces && !inv.paymentDueDate)) {
    rows.push([
      {
        text: `${str(props, 'labelPaymentDue', label('pdf.label.paymentDue'))}: ${inv.paymentDueDate ?? '-'}`,
        alignment: align,
      },
    ]);
  }
  if (bool(props, 'showPaymentMethod', true) && !(reduces && !inv.paymentMethod)) {
    rows.push([
      {
        text: `${str(props, 'labelPaymentMethod', label('pdf.label.paymentMethod'))}: ${beside(inv.paymentMethod ?? '-', inv.secondaryPaymentMethod)}`,
        alignment: align,
      },
    ]);
  }
  return {
    table: { widths: ['*'], body: rows },
    layout: 'noBorders',
    margin: marginBox(props, 0, 12),
  };
}

export function partiesSection(
  inv: InvoiceDetail,
  props: Props = {},
  labels: InvoicePdfLabels = INVOICE_PDF_LABELS_EN,
  second: SecondLabels = null,
): Content {
  const label = labelReader(labels, second);
  const seller = inv.seller;
  const buyer = inv.buyer;
  const labelFs = num(props, 'labelFontSize', 10);
  const bodyFs = num(props, 'bodyFontSize', 10);
  const sellerPct = Math.min(70, Math.max(30, num(props, 'sellerWidthPercent', 50)));
  const gap = num(props, 'columnGap', 16);
  const sellerStack: Content[] = [
    { text: str(props, 'sellerLabel', label('pdf.label.seller')), bold: true, fontSize: labelFs, margin: [0, 0, 0, 2] },
    { text: seller.legalName, fontSize: bodyFs },
    { text: seller.addressLine1, fontSize: bodyFs },
  ];
  if (seller.addressLine2) sellerStack.push({ text: seller.addressLine2, fontSize: bodyFs });
  sellerStack.push({ text: `${seller.postalCode} ${seller.city}`, fontSize: bodyFs });
  sellerStack.push({ text: `${label('pdf.label.taxId')}: ${seller.taxId}`, fontSize: bodyFs });
  if (bool(props, 'showSellerBank', true) && seller.bankAccount) {
    sellerStack.push({ text: `${seller.bankName ?? ''} ${seller.bankAccount}`.trim(), fontSize: bodyFs });
  }
  if (bool(props, 'showSellerSwift', true) && seller.swift) {
    sellerStack.push({ text: `SWIFT: ${seller.swift}`, fontSize: bodyFs });
  }

  const buyerStack: Content[] = [
    { text: str(props, 'buyerLabel', label('pdf.label.buyer')), bold: true, fontSize: labelFs, margin: [0, 0, 0, 2] },
    { text: buyer.name, fontSize: bodyFs },
  ];
  if (buyer.addressLine1) buyerStack.push({ text: buyer.addressLine1, fontSize: bodyFs });
  if (buyer.postalCode || buyer.city) {
    buyerStack.push({ text: `${buyer.postalCode} ${buyer.city}`.trim(), fontSize: bodyFs });
  }
  if (bool(props, 'showBuyerTaxId', true) && buyer.taxId) {
    buyerStack.push({ text: `${label('pdf.label.taxId')}: ${buyer.taxId}`, fontSize: bodyFs });
  }

  return {
    columns: [
      { width: `${sellerPct}%`, stack: sellerStack },
      { width: gap, text: '' },
      { width: `${100 - sellerPct}%`, stack: buyerStack },
    ],
    margin: marginBox(props, 0, 16),
  };
}

export function lineItemsSection(
  inv: InvoiceDetail,
  props: Props = {},
  labels: InvoicePdfLabels = INVOICE_PDF_LABELS_EN,
  second: SecondLabels = null,
): Content {
  const fontSize = num(props, 'fontSize', 8);
  const headerBold = bool(props, 'headerBold', true);
  const headerBg = optStr(props, 'headerBackground');
  const headerColor = optStr(props, 'headerColor');
  const borderColor = optStr(props, 'borderColor') ?? '#cbd5e1';
  const zebra = bool(props, 'zebra', false);
  const showUnit = bool(props, 'showUnit', true);
  const showQty = bool(props, 'showQty', true);
  const showUnitNet = bool(props, 'showUnitNet', true);
  const showTaxRate = bool(props, 'showTaxRate', true);
  const showNet = bool(props, 'showNet', true);
  const showGross = bool(props, 'showGross', true);

  // Two languages need room for the longer words of the narrow columns, at the cost of the name's
  // (issue #2556). A document in one language keeps its widths.
  const two = second !== null;
  type Col = { key: string; label: InvoicePdfLabelKey; width: number | '*'; right?: boolean };
  const cols: Col[] = [
    { key: 'lp', label: 'pdf.column.ordinal', width: 16 },
    { key: 'name', label: 'pdf.column.name', width: '*' },
  ];
  if (showUnit) cols.push({ key: 'unit', label: 'pdf.column.unit', width: two ? 62 : 28 });
  if (showQty) cols.push({ key: 'qty', label: 'pdf.column.quantity', width: 32, right: true });
  if (showUnitNet) cols.push({ key: 'unitNet', label: 'pdf.column.unitNet', width: two ? 54 : 50, right: true });
  if (showTaxRate) cols.push({ key: 'tax', label: 'pdf.column.taxRate', width: two ? 46 : 32, right: true });
  // Issue #926 — only on a document with a discounted line: the lines without one say nothing about it.
  if (inv.lines.some((l) => (l.discountNet ?? 0) > 0)) {
    cols.push({ key: 'discount', label: 'pdf.column.discountNet', width: 44, right: true });
  }
  if (showNet) cols.push({ key: 'net', label: 'pdf.column.net', width: 56, right: true });
  if (showGross) cols.push({ key: 'gross', label: 'pdf.column.gross', width: 56, right: true });

  const headerRow: TableCell[] = cols.map((c) => ({
    ...stacked(labels[c.label], second?.[c.label], fontSize),
    bold: headerBold,
    fontSize,
    color: headerColor,
    fillColor: headerBg,
    alignment: c.right ? ('right' as const) : ('left' as const),
  }));

  const body: TableCell[][] = [headerRow];
  inv.lines.forEach((l, i) => {
    const fill = zebra && i % 2 === 1 ? '#f8fafc' : undefined;
    const cell = (text: string, right?: boolean, other?: string | null): TableCell => ({
      ...stacked(text, other, fontSize),
      fontSize,
      fillColor: fill,
      alignment: right ? ('right' as const) : ('left' as const),
    });
    const row: TableCell[] = [];
    for (const c of cols) {
      switch (c.key) {
        case 'lp':
          row.push(cell(String(l.ordinal)));
          break;
        case 'name':
          row.push(cell(l.name, false, l.secondaryName));
          break;
        case 'unit':
          row.push(cell(l.unit, false, l.secondaryUnit));
          break;
        case 'qty':
          row.push(cell(String(l.quantity), true));
          break;
        case 'unitNet':
          row.push(cell(unitMoney(l.unitNetPrice, numberLanguageOf(inv)), true));
          break;
        case 'tax':
          row.push(cell(pct(l.taxRate), true));
          break;
        case 'discount':
          row.push(cell(money(l.discountNet ?? 0, numberLanguageOf(inv)), true));
          break;
        case 'net':
          row.push(cell(money(l.netValue, numberLanguageOf(inv)), true));
          break;
        case 'gross':
          row.push(cell(money(l.grossValue, numberLanguageOf(inv)), true));
          break;
        default:
          break;
      }
    }
    body.push(row);
  });

  return {
    table: {
      headerRows: 1,
      // The rows are taller with two names; one is moved to the next page whole.
      ...(two ? { keepWithHeaderRows: 1, dontBreakRows: true } : {}),
      widths: cols.map((c) => c.width),
      body,
    },
    layout: {
      hLineWidth: () => 0.5,
      vLineWidth: () => 0.5,
      hLineColor: () => borderColor,
      vLineColor: () => borderColor,
    },
    margin: marginBox(props, 0, 12),
  };
}

export function vatSummarySection(
  inv: InvoiceDetail,
  props: Props = {},
  labels: InvoicePdfLabels = INVOICE_PDF_LABELS_EN,
  second: SecondLabels = null,
): Content {
  const label = labelReader(labels, second);
  const fontSize = num(props, 'fontSize', 8);
  const headerBold = bool(props, 'headerBold', true);
  const headerBg = optStr(props, 'headerBackground');
  const headerColor = optStr(props, 'headerColor');
  const borderColor = optStr(props, 'borderColor') ?? '#cbd5e1';
  const showTotalRow = bool(props, 'showTotalRow', true);
  const totalLabel = str(props, 'totalLabel', label('pdf.label.total'));

  const header: TableCell[] = [
    'pdf.vat.rate' as const,
    'pdf.column.net' as const,
    'pdf.vat.amount' as const,
    'pdf.column.gross' as const,
  ].map(
    (key, i) => ({
      ...stacked(labels[key], second?.[key], fontSize),
      bold: headerBold,
      fontSize,
      color: headerColor,
      fillColor: headerBg,
      alignment: i === 0 ? ('left' as const) : ('right' as const),
    }),
  );
  const rows: TableCell[][] = [header];
  for (const v of inv.vatSummary) {
    rows.push([
      { text: pct(v.taxRate), fontSize },
      { text: money(v.netTotal, numberLanguageOf(inv)), fontSize, alignment: 'right' },
      { text: money(v.vatAmount, numberLanguageOf(inv)), fontSize, alignment: 'right' },
      { text: money(v.grossTotal, numberLanguageOf(inv)), fontSize, alignment: 'right' },
    ]);
  }
  if (showTotalRow) {
    rows.push([
      { text: totalLabel, fontSize, bold: true },
      { text: money(inv.netTotal, numberLanguageOf(inv)), fontSize, alignment: 'right', bold: true },
      { text: money(inv.taxTotal, numberLanguageOf(inv)), fontSize, alignment: 'right', bold: true },
      { text: money(inv.grossTotal, numberLanguageOf(inv)), fontSize, alignment: 'right', bold: true },
    ]);
  }
  return {
    table: {
      headerRows: 1,
      // The taller header of two languages is not left alone at the foot of a page.
      ...(second ? { keepWithHeaderRows: 1, dontBreakRows: true } : {}),
      widths: ['auto', 'auto', 'auto', 'auto'],
      body: rows,
    },
    layout: {
      hLineWidth: () => 0.5,
      vLineWidth: () => 0.5,
      hLineColor: () => borderColor,
      vLineColor: () => borderColor,
    },
    margin: marginBox(props, 0, 12),
  };
}

/**
 * `locale` is the language the amount in words is written in; `labels` the
 * language of the labels, the document's. The overpayment row (issue #428) is
 * labelled from `labels` unless a template's `labelOverpayment` replaces it.
 */
export function totalsSection(
  inv: InvoiceDetail,
  locale: AmountToWordsLocale,
  props: Props = {},
  labels: InvoicePdfLabels = INVOICE_PDF_LABELS_EN,
  second: SecondLabels = null,
): Content {
  const label = labelReader(labels, second);
  const align = alignOf(props, 'right');
  const fontSize = num(props, 'fontSize', 10);
  const color = optStr(props, 'color');
  const amountDueColor = optStr(props, 'amountDueColor') ?? color;
  const stack: Content[] = [];
  const reduction = printedReduction(inv);
  // Issue #3282 — a reduction replaces the paid, due, overpayment and gross
  // rows. No prop hides or relabels it: a template's own amount-due label must not
  // turn it back into an amount to pay. It takes the amount due's style.
  if (reduction !== null) {
    stack.push({
      text: `${label('pdf.label.reduction')}: ${money(reduction, numberLanguageOf(inv))} ${inv.currency}`,
      alignment: align,
      bold: bool(props, 'amountDueBold', true),
      fontSize,
      color: amountDueColor,
    });
  }
  if (reduction === null && bool(props, 'showPaid', true)) {
    stack.push({
      text: `${str(props, 'labelPaid', label('pdf.label.paid'))}: ${money(inv.paidTotal, numberLanguageOf(inv))} ${inv.currency}`,
      alignment: align,
      fontSize,
      color,
    });
  }
  if (reduction === null && bool(props, 'showAmountDue', true)) {
    stack.push({
      text: `${str(props, 'labelAmountDue', label('pdf.label.amountDue'))}: ${money(printedAmountDue(inv), numberLanguageOf(inv))} ${inv.currency}`,
      alignment: align,
      bold: bool(props, 'amountDueBold', true),
      fontSize,
      color: amountDueColor,
    });
  }
  // Issue #428 — what was paid above the gross, beside an amount due of 0.
  if (reduction === null && bool(props, 'showOverpayment', true) && inv.overpayment > 0) {
    stack.push({
      text: `${str(props, 'labelOverpayment', label('pdf.label.overpayment'))}: ${money(inv.overpayment, numberLanguageOf(inv))} ${inv.currency}`,
      alignment: align,
      fontSize,
      color,
    });
  }
  if (reduction === null && bool(props, 'showGross', true)) {
    stack.push({
      text: `${str(props, 'labelGross', label('pdf.label.total'))}: ${money(inv.grossTotal, numberLanguageOf(inv))} ${inv.currency}`,
      alignment: align,
      fontSize,
      color,
    });
  }
  if (bool(props, 'showAmountInWords', true)) {
    stack.push({
      text: `${str(props, 'labelInWords', label('pdf.label.inWords'))}: ${amountToWords(reduction ?? inv.grossTotal, inv.currency, locale)}`,
      alignment: align,
      italics: bool(props, 'amountInWordsItalics', true),
      fontSize,
      color,
      margin: [0, 6, 0, 0],
    });
  }
  return { stack, margin: marginBox(props, 0, 16) };
}

function textBlock(
  raw: string,
  inv: InvoiceDetail,
  props: Props,
  defaults: { fontSize: number; showTopDivider: boolean; marginBottom: number },
  secondRaw?: string,
): Content {
  const align = alignOf(props, 'left');
  const fontSize = num(props, 'fontSize', defaults.fontSize);
  const color = optStr(props, 'color');
  const textNode: Content = {
    text: beside(interpolate(raw, inv), secondRaw && interpolate(secondRaw, inv), '\n'),
    alignment: align,
    fontSize,
    color,
    bold: bool(props, 'bold', false),
    italics: bool(props, 'italics', false),
  };
  const stack: Content[] = [];
  if (bool(props, 'showTopDivider', defaults.showTopDivider)) {
    stack.push({
      canvas: [{ type: 'line', x1: 0, y1: 0, x2: 515, y2: 0, lineWidth: 0.5, lineColor: '#e5e7eb' }],
      margin: [0, 0, 0, 8],
    });
  }
  stack.push(textNode);
  return { stack, margin: marginBox(props, num(props, 'marginTop', 0), defaults.marginBottom) };
}

/** The operator's text for the second language, on a document that has one (issue #2556). */
function secondText(props: Props, second: SecondLabels): string | undefined {
  return second ? optStr(props, 'textSecondary') : undefined;
}

export function notesSection(props: Props, inv: InvoiceDetail, second: SecondLabels = null): Content {
  const raw = typeof props['text'] === 'string' ? (props['text'] as string) : '';
  return textBlock(raw, inv, props, { fontSize: 11, showTopDivider: false, marginBottom: 8 }, secondText(props, second));
}

/**
 * The default footer in two languages: the sentences of both, then the first language's lines with
 * the seller's data, which say the same in either and so are printed once.
 */
function defaultFooter(labels: InvoicePdfLabels, second: InvoicePdfLabels): string {
  const lines = (from: InvoicePdfLabels) => from['pdf.footer.default'].split('\n');
  const data = (line: string) => line.includes('{{');
  const sentences = [...lines(labels), ...lines(second)].filter((line) => !data(line));
  return [...new Set(sentences), ...lines(labels).filter(data)].join('\n');
}

export function footerSection(
  props: Props,
  inv: InvoiceDetail,
  labels: InvoicePdfLabels = INVOICE_PDF_LABELS_EN,
  second: SecondLabels = null,
): Content {
  // An empty footer text prints the default one in the document's language,
  // as an empty label does (issue #437); the built-in layout leaves it empty.
  const own = optStr(props, 'text');
  const raw = own ?? labels['pdf.footer.default'];
  // A typed text is printed as typed; the default one says its sentence in both languages.
  const typedSecond = secondText(props, second);
  if (!own && !typedSecond && second) {
    return textBlock(defaultFooter(labels, second), inv, props, { fontSize: 9, showTopDivider: true, marginBottom: 8 });
  }
  return textBlock(raw, inv, props, { fontSize: 9, showTopDivider: true, marginBottom: 8 }, typedSecond);
}

export function spacerSection(props: Props = {}): Content {
  const height = Math.min(120, Math.max(4, num(props, 'height', 16)));
  const bg = optStr(props, 'backgroundColor');
  if (bg) {
    return {
      canvas: [{ type: 'rect', x: 0, y: 0, w: 515, h: height, color: bg }],
      margin: [0, 0, 0, 0],
    };
  }
  return { text: '', margin: [0, 0, 0, height] };
}

export function dividerSection(props: Props = {}): Content {
  const thickness = Math.min(8, Math.max(1, num(props, 'thickness', 1)));
  const color = optStr(props, 'color') ?? '#e5e7eb';
  const widthPercent = Math.min(100, Math.max(10, num(props, 'widthPercent', 100)));
  const align = alignOf(props, 'left');
  const full = 515;
  const w = Math.round((full * widthPercent) / 100);
  let x1 = 0;
  if (align === 'center') x1 = Math.round((full - w) / 2);
  if (align === 'right') x1 = full - w;
  const dashed = props['style'] === 'dashed';
  const marginY = num(props, 'marginY', 8);
  return {
    canvas: [
      {
        type: 'line',
        x1,
        y1: 0,
        x2: x1 + w,
        y2: 0,
        lineWidth: thickness,
        lineColor: color,
        ...(dashed ? { dash: { length: 4 } } : {}),
      },
    ],
    margin: [0, marginY, 0, marginY],
  };
}

export function logoSection(props: Props = {}): Content {
  const src = optStr(props, 'src');
  // Only a data URI, embedded from the assets library by
  // `embedInvoiceLogoImages` before render: pdfmake fetches an `image` it is
  // given as a web address, and a document fetches nothing.
  if (!src || !/^data:image\//i.test(src)) return { text: '' };
  const width = num(props, 'width', 140);
  const maxHeight = num(props, 'maxHeight', 80);
  const align = alignOf(props, 'center');
  const marginBottom = num(props, 'marginBottom', 12);
  return {
    image: src,
    width,
    height: maxHeight,
    fit: [width, maxHeight],
    alignment: align,
    margin: [0, 0, 0, marginBottom],
  };
}
