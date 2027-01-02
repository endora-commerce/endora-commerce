import type { TranslateOptions, TranslationLanguage } from '@endora-commerce/contracts';

/**
 * The prose this module's backend composes for a reader whose language it
 * knows: the labels of a rendered invoice PDF, which carries its own
 * `language`, and the names of the lines an invoice itemises beside the
 * products, which are written in the invoice's language when it is issued
 * (`specs/conventions/module-i18n.md`, the case where the backend can resolve
 * the reader's language).
 *
 * The sentences live in this module's bundle; this table keeps their English
 * beside the code as the last tier, for when the bundle cannot answer.
 * `invoices-prose.test.ts` holds it equal to `i18n/en.json`.
 */
export const INVOICES_PROSE_EN = {
  'pdf.title.invoice': 'Invoice',
  'pdf.title.proforma': 'Proforma invoice',
  'pdf.title.correction': 'Corrective invoice',
  'pdf.title.wz': 'Goods dispatch note',
  'pdf.title.numbered': '{title} No. {number}',
  'pdf.label.ksefNumber': 'KSeF number',
  'pdf.label.issuedAt': 'Issue date',
  'pdf.label.saleDate': 'Sale date',
  'pdf.label.paymentDue': 'Payment due',
  'pdf.label.paymentMethod': 'Payment method',
  'pdf.label.seller': 'Seller',
  'pdf.label.buyer': 'Buyer',
  'pdf.label.taxId': 'Tax ID',
  'pdf.label.correctionReason': 'Reason for correction',
  'pdf.label.correctedInvoice': 'Corrects invoice: {number} of {date}',
  'pdf.label.correctedKsefNumber': 'KSeF number of the corrected invoice',
  'pdf.label.reduction': "Amount of the reduction (in the buyer's favour)",
  'pdf.column.ordinal': 'No.',
  'pdf.column.name': 'Name',
  'pdf.column.unit': 'Unit',
  'pdf.column.quantity': 'Qty',
  'pdf.column.unitNet': 'Net price',
  'pdf.column.taxRate': 'Rate',
  'pdf.column.discountNet': 'Net discount',
  'pdf.column.net': 'Net value',
  'pdf.column.gross': 'Gross value',
  'pdf.vat.rate': 'VAT rate',
  'pdf.vat.amount': 'VAT amount',
  'pdf.label.total': 'Total',
  'pdf.label.paid': 'Paid',
  'pdf.label.amountDue': 'Amount due',
  'pdf.label.overpayment': 'Overpayment',
  'pdf.label.inWords': 'In words',
  'pdf.footer.default': 'Thank you for your business.\n{{var seller.legalName}} · Tax ID {{var seller.taxId}}',
  'lines.item': 'Item',
  'lines.unit.piece': 'pcs',
  'lines.unit.service': 'svc',
  'lines.delivery': 'Delivery',
  'lines.paymentSurcharge': 'Payment method surcharge',
  'lines.discount': 'Discount',
  'lines.priceReduction': 'Price reduction (complaint {rma}): {product}',
  'lines.priceReductionUnreferenced': 'Price reduction (complaint): {product}',
  'lines.priceReductionAgreed': 'Accepted complaint ({rma} agreed {date}) – price reduction: {product}',
  'lines.priceReductionAgreedUnreferenced': 'Accepted complaint (agreed {date}) – price reduction: {product}',
  'lines.retainedOnReturn': 'Retained on return: {product}',
  'lines.returnedGoods': 'Returned goods (return {rma} of {date}): {product}',
  'lines.returnedGoodsUnreferenced': 'Returned goods (return of {date}): {product}',
  'lines.returnedGoodsFee': 'Returned goods (return {rma} of {date}; {amount} {currency} gross withheld: {feeReason}): {product}',
  'lines.returnedGoodsFeeUnreferenced': 'Returned goods (return of {date}; {amount} {currency} gross withheld: {feeReason}): {product}',
  'lines.returnedGoodsAfterComplaint': 'Returned goods after a complaint (complaint {complaints}; return {rma} of {date}): {product}',
  'lines.returnedGoodsAfterComplaintUnreferenced': 'Returned goods after a complaint (complaint {complaints}; return of {date}): {product}',
  'lines.returnedGoodsAfterComplaintFee': 'Returned goods after a complaint (complaint {complaints}; return {rma} of {date}; {amount} {currency} gross withheld: {feeReason}): {product}',
  'lines.returnedGoodsAfterComplaintFeeUnreferenced': 'Returned goods after a complaint (complaint {complaints}; return of {date}; {amount} {currency} gross withheld: {feeReason}): {product}',
  'lines.deliveryRefused': 'Delivery refused (return {rma} of {date}): {product}',
  'lines.deliveryRefusedUnreferenced': 'Delivery refused (return of {date}): {product}',
  'lines.returnedGoodsUndated': 'Returned goods (return {rma}): {product}',
  'lines.returnedGoodsUndatedUnreferenced': 'Returned goods: {product}',
  'lines.returnedGoodsFeeUndated': 'Returned goods (return {rma}; {amount} {currency} gross withheld: {feeReason}): {product}',
  'lines.returnedGoodsFeeUndatedUnreferenced': 'Returned goods ({amount} {currency} gross withheld: {feeReason}): {product}',
  'lines.returnedGoodsAfterComplaintUndated': 'Returned goods after a complaint (complaint {complaints}; return {rma}): {product}',
  'lines.returnedGoodsAfterComplaintUndatedUnreferenced': 'Returned goods after a complaint (complaint {complaints}): {product}',
  'lines.returnedGoodsAfterComplaintFeeUndated': 'Returned goods after a complaint (complaint {complaints}; return {rma}; {amount} {currency} gross withheld: {feeReason}): {product}',
  'lines.returnedGoodsAfterComplaintFeeUndatedUnreferenced': 'Returned goods after a complaint (complaint {complaints}; {amount} {currency} gross withheld: {feeReason}): {product}',
  'lines.deliveryRefusedUndated': 'Delivery refused (return {rma}): {product}',
  'lines.deliveryRefusedUndatedUnreferenced': 'Delivery refused: {product}',
  'lines.complaintAgreed': '{rma} agreed {date}',
  'lines.complaintAgreedUnreferenced': 'agreed {date}',
  'lines.returnFeeReason': 'return-related fee',
  // Issue #2787 (PR 3) — the debit note a return's damages are documented by.
  'debitNote.heading': 'Debit note No. {number}',
  'debitNote.line': 'Damages ({reason}), return {rma}: {product}',
  'debitNote.lineUnreferenced': 'Damages ({reason}), return: {product}',
  // What fills `{reason}` when the case has none left: erased with the customer's data.
  'debitNote.reasonGeneric': 'return-related',
  'debitNote.lineDeliveryRefused': 'Damages for not taking delivery, return {rma}: {product}',
  'debitNote.lineDeliveryRefusedUnreferenced': 'Damages for not taking delivery, return: {product}',
  'debitNote.references': 'Refers to: {references}',
  'debitNote.reference.order': 'order {order}',
  'debitNote.reference.return': 'return {rma}',
  'debitNote.reference.invoice': 'invoice {invoice}',
  'debitNote.reference.correction': 'correction {correction}',
  'debitNote.setOff': 'Settled by set-off against the refund (return {rma} of {date})',
  'debitNote.setOffUnreferenced': 'Settled by set-off against the refund (return of {date})',
  'debitNote.column.amount': 'Amount',
  'debitNote.footer':
    'This document is not a VAT invoice. The amount is not subject to VAT (damages / contractual penalty \u2013 outside the scope of the VAT Act).',
} as const;

export type InvoicesProseKey = keyof typeof INVOICES_PROSE_EN;

export type ProseParams = Record<string, string | number>;

/**
 * `_i18n`'s `adminI18nService.translate`, bound to this module's bundle. It
 * answers `invoices.<key>` for a key no bundle carries.
 */
export type InvoicesTranslate = (
  key: string,
  language: TranslationLanguage,
  params?: ProseParams,
  options?: TranslateOptions,
) => Promise<string>;

/** One sentence of this module's prose in `language`, English when the bundle cannot answer. */
export async function invoicesProse(
  translate: InvoicesTranslate | undefined,
  key: InvoicesProseKey,
  language: TranslationLanguage,
  params?: ProseParams,
  options?: TranslateOptions,
): Promise<string> {
  if (translate) {
    try {
      const text = await translate(key, language, params, options);
      if (text !== `invoices.${key}`) return text;
    } catch {
      // The English tier below is the answer to an unreachable bundle.
    }
  }
  return fillPlaceholders(INVOICES_PROSE_EN[key], params);
}

/** The language {@link invoicesProse} answers `key` in: `language`, or English when it has no text for it. */
export async function invoicesProseLanguage(
  translate: InvoicesTranslate | undefined,
  key: InvoicesProseKey,
  language: TranslationLanguage,
  options?: TranslateOptions,
): Promise<TranslationLanguage> {
  try {
    const own = await translate?.(key, language, undefined, { ...options, englishFallback: false });
    return own === undefined || own === `invoices.${key}` ? 'en' : language;
  } catch {
    return 'en'; // `invoicesProse` answers in English then.
  }
}

/** Every key at once, for a renderer that draws synchronously. */
export async function invoicesProseTable<K extends InvoicesProseKey>(
  translate: InvoicesTranslate | undefined,
  keys: readonly K[],
  language: TranslationLanguage,
  options?: TranslateOptions,
): Promise<Record<K, string>> {
  // One at a time: every lookup is a read of `_i18n`'s bundle table, and a
  // table of them at once would take that many pool connections together.
  const table = {} as Record<K, string>;
  for (const key of keys) table[key] = await invoicesProse(translate, key, language, undefined, options);
  return table;
}

export function fillPlaceholders(template: string, params?: ProseParams): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    params[name] != null ? String(params[name]) : match,
  );
}
