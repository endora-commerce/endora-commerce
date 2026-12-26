import type { EntityManager } from '@mikro-orm/postgresql';
import { compareDecimals, lineAmountHalfUp, moneyDifference, type OrderChargeLine } from '@endora-commerce/contracts';
import { InvoiceLine } from '../entities/invoice-line.entity.js';
import type { InvoicesProseKey } from '../invoices-prose.js';
import type { ProformaInvoiceContents } from '../../ports/index.js';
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

export type InvoiceLineNames = Record<(typeof INVOICE_LINE_NAME_KEYS)[number], string>;

/**
 * A goods line of an order's document. Its net is its unit price times its
 * quantity, exactly (issue #417), less its own part of the discount (#926) — **not** the order line's `lineTotal`, which is
 * a gross: reading it as the net taxed every line twice.
 */
export function goodsDocumentLine(
  line: Omit<ProformaInvoiceContents['goods'][number], 'name'> & { readonly name: string | null },
  names: InvoiceLineNames,
): RawOrderLine {
  return {
    name: line.name ?? names['lines.item'],
    unit: line.unit ?? names['lines.unit.piece'],
    quantity: line.quantity,
    unitNetPrice: line.unitNetPrice,
    taxRate: line.taxRate,
    discountNet: line.discountNet,
    netValue: moneyDifference(lineAmountHalfUp(line.unitNetPrice, line.quantity), line.discountNet),
    orderItemId: line.orderItemId,
    lineKind: 'goods',
  };
}

/**
 * The delivery and surcharge lines of an order's document: one per part, at the
 * part's rate (issue #904). A part whose net is 0.00 is printed too, so the
 * document and `orders.charge_lines` never disagree.
 */
export function chargeDocumentLines(parts: readonly OrderChargeLine[], names: InvoiceLineNames): RawOrderLine[] {
  return parts.map((part) => ({
    name: names[part.kind === 'delivery' ? 'lines.delivery' : 'lines.paymentSurcharge'],
    unit: names['lines.unit.service'],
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
export function discountDocumentLines(discountTotal: string, names: InvoiceLineNames): RawOrderLine[] {
  if (compareDecimals(discountTotal, 0) <= 0) return [];
  const negative = `-${discountTotal}`;
  return [
    {
      name: names['lines.discount'],
      unit: names['lines.unit.service'],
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
