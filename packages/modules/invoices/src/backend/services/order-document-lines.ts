import type { EntityManager } from '@mikro-orm/postgresql';
import {
  compareDecimals,
  lineAmountHalfUp,
  moneyDifference,
  type OrderChargeLine,
  type OrderItemRecord,
  type SupportedLanguage,
  type TranslationLanguage,
} from '@endora-commerce/contracts';
import { InvoiceLine } from '../entities/invoice-line.entity.js';
import { invoicesProseTable, type InvoicesProseKey, type InvoicesTranslate } from '../invoices-prose.js';
import {
  orderItemName,
  orderItemUnit,
  proseLanguages,
  secondText,
  type InvoiceLanguages,
  type NamePair,
} from './invoice-languages.js';
import type { BuiltInvoiceTotals, RawOrderLine } from './invoice-line-builder.js';

/** The names of the lines a document of an order itemises beside the products, in this module's bundle. */
export const INVOICE_LINE_NAME_KEYS = [
  'lines.item',
  'lines.unit.piece',
  'lines.unit.service',
  'lines.delivery',
  'lines.paymentSurcharge',
  'lines.discount',
] as const satisfies readonly InvoicesProseKey[];

/** What an order's document is worded with: this module's bundle, and a language replacing the primary one. */
export interface LineProseSource {
  readonly translate?: InvoicesTranslate | undefined;
  readonly language?: SupportedLanguage;
}

/** A line's name and unit as they are stored, each in the document's languages. */
export type LineTexts = Required<Pick<RawOrderLine, 'name' | 'unit' | 'secondaryName' | 'secondaryUnit'>>;

/**
 * The names an order's document gives its lines, in its two languages (issue
 * #2556), and its labels, read once when the document is written. Shared by the
 * proforma an order is placed with and by every document issued later.
 */
export interface DocumentTexts {
  /** The languages this module's own texts are read in. */
  readonly prose: { readonly primary: TranslationLanguage; readonly secondary: TranslationLanguage | null };
  own(key: (typeof INVOICE_LINE_NAME_KEYS)[number]): NamePair;
  line(name: NamePair, unit: NamePair): LineTexts;
  itemName(item: OrderItemRecord): NamePair;
  itemUnit(item: OrderItemRecord): NamePair;
}

export async function documentTexts(source: LineProseSource, languages: InvoiceLanguages): Promise<DocumentTexts> {
  const both = proseLanguages(languages);
  const prose = { ...both, primary: source.language ?? both.primary };
  const names = await invoicesProseTable(source.translate, INVOICE_LINE_NAME_KEYS, prose.primary);
  const secondNames =
    prose.secondary === null ? null : await invoicesProseTable(source.translate, INVOICE_LINE_NAME_KEYS, prose.secondary);
  const own: DocumentTexts['own'] = (key) => ({
    primary: names[key],
    secondary: secondText(names[key], secondNames?.[key]),
  });
  return {
    prose,
    own,
    line: (name, unit) => ({
      name: name.primary.slice(0, 512),
      unit: unit.primary.slice(0, 32),
      secondaryName: name.secondary?.slice(0, 512) ?? null,
      secondaryUnit: unit.secondary?.slice(0, 32) ?? null,
    }),
    itemName: (item) => orderItemName(item, names['lines.item'], languages),
    itemUnit: (item) => orderItemUnit(item, languages) ?? own('lines.unit.piece'),
  };
}

/**
 * A goods line of an order's document. Its net is its unit price times its
 * quantity, exactly (issue #417), less its own part of the discount (#926) — **not** the order line's `lineTotal`, which is
 * a gross: reading it as the net taxed every line twice.
 */
export function goodsDocumentLine(
  item: OrderItemRecord,
  quantity: number,
  texts: DocumentTexts,
  /** What the discount takes off these units, net; the whole line's unless some of it was returned. */
  discountNet: string = item.discountNet ?? '0.00',
): RawOrderLine {
  return {
    ...texts.line(texts.itemName(item), texts.itemUnit(item)),
    quantity,
    unitNetPrice: item.unitPrice,
    taxRate: item.taxRate,
    discountNet,
    netValue: moneyDifference(lineAmountHalfUp(item.unitPrice, quantity), discountNet),
    orderItemId: item.id,
    lineKind: 'goods',
  };
}

/**
 * The delivery and surcharge lines of an order's document: one per part, at the
 * part's rate (issue #904). A part whose net is 0.00 is printed too, so the
 * document and `orders.charge_lines` never disagree.
 */
export function chargeDocumentLines(parts: readonly OrderChargeLine[], texts: DocumentTexts): RawOrderLine[] {
  return parts.map((part) => ({
    ...texts.line(
      texts.own(part.kind === 'delivery' ? 'lines.delivery' : 'lines.paymentSurcharge'),
      texts.own('lines.unit.service'),
    ),
    quantity: 1,
    unitNetPrice: part.net,
    taxRate: part.rate,
    netValue: part.net,
    chargedGross: part.gross,
    lineKind: part.kind,
  }));
}

/**
 * The discount of an order placed before it lowered the VAT (issue #926): the
 * order took it off the gross without VAT of its own, so it is a negative 0 %
 * line. None for no discount.
 */
export function discountDocumentLines(discountTotal: string, texts: DocumentTexts): RawOrderLine[] {
  if (compareDecimals(discountTotal, 0) <= 0) return [];
  const negative = `-${discountTotal}`;
  return [
    {
      ...texts.line(texts.own('lines.discount'), texts.own('lines.unit.service')),
      quantity: 1,
      unitNetPrice: negative,
      taxRate: 0,
      netValue: negative,
      lineKind: 'discount',
    },
  ];
}

/** Writes a document's lines on the caller's transaction, in their order. */
export function createDocumentLines(tx: EntityManager, invoiceId: string, built: BuiltInvoiceTotals): void {
  // command-coverage-ignore: the lines of a document its caller writes and audits.
  for (const l of built.lines) {
    tx.create(InvoiceLine, {
      invoiceId,
      ordinal: l.ordinal,
      name: l.name,
      unit: l.unit,
      secondaryName: l.secondaryName ?? null,
      secondaryUnit: l.secondaryUnit ?? null,
      quantity: String(l.quantity),
      unitNetPrice: l.stored.unitNetPrice,
      taxRate: l.stored.taxRate,
      discountNet: l.stored.discountNet,
      netValue: l.stored.netValue,
      grossValue: l.stored.grossValue,
      orderItemId: l.orderItemId ?? null,
      lineKind: l.lineKind,
    });
  }
}
