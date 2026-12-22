import type { InvoiceReadPort } from '@endora-commerce/contracts';

/**
 * Whether an order still waits for its first VAT invoice (issue #2754), read
 * through `invoices`' published `invoiceReadPort` — never its table. The same
 * test the corrective path applies before it corrects anything: no row of kind
 * `invoice` for the order. A complaint settled with money before that invoice
 * must have its correction, issued straight after the invoice; the settlement
 * and its prefill ask here.
 *
 * `false` while `invoices` is off: no invoice is coming then, nothing can say,
 * and the operator's choice on the settlement stands, as it does for every
 * other case — a settlement asking for a correction then refuses anyway.
 */
export function createAwaitingFirstInvoiceReader(deps: {
  isPresent: () => boolean;
  invoices: Pick<InvoiceReadPort, 'listForOrder'>;
}): (orderId: string) => Promise<boolean> {
  return async (orderId) => {
    if (!deps.isPresent()) return false;
    const invoices = await deps.invoices.listForOrder(orderId);
    return !invoices.some((invoice) => invoice.kind === 'invoice');
  };
}

/**
 * Who issued the order's VAT invoice, as far as a settlement's correction is
 * concerned (issues #2787, #2819).
 *
 * - `platform` — `invoices` issued a row of kind `invoice` for the order. A
 *   settlement that lowers its value must have its correction (owner's ruling
 *   on #2819, art. 106j(1) of the Polish VAT Act), and a refused parcel's
 *   correction removes goods never delivered (#2787).
 * - `elsewhere` — the only VAT invoice was imported from an ERP connector, or
 *   `invoices` is off and nothing can say. The operator's choice stands, and
 *   the correction belongs where that invoice was issued.
 * - `null` — `invoices` is on and the order has no VAT invoice yet.
 */
export type VatInvoiceIssuer = 'platform' | 'elsewhere' | null;

/**
 * Issues #2787, #2819 — {@link VatInvoiceIssuer} for an order, through the
 * same published reader. The settlement and its prefill ask here.
 */
export function createVatInvoiceIssuerReader(deps: {
  isPresent: () => boolean;
  invoices: Pick<InvoiceReadPort, 'listForOrder'>;
}): (orderId: string) => Promise<VatInvoiceIssuer> {
  return async (orderId) => {
    if (!deps.isPresent()) return 'elsewhere';
    const vatInvoices = (await deps.invoices.listForOrder(orderId)).filter((invoice) => invoice.kind === 'invoice');
    if (vatInvoices.some((invoice) => invoice.origin === 'platform')) return 'platform';
    return vatInvoices.length > 0 ? 'elsewhere' : null;
  };
}

/**
 * Issue #2787 — the order's first VAT invoice, through the same published
 * reader: when it was issued, which is what tells a refund recorded before it
 * (corrected straight after it) from one recorded after it. `null` while there
 * is none. Read only where `invoices` is asked to correct anything, so a
 * switched-off owner answers through the port's own refusal.
 */
export function createFirstInvoiceReader(deps: {
  invoices: Pick<InvoiceReadPort, 'listForOrder'>;
}): (orderId: string) => Promise<{ id: string; issuedAt: Date } | null> {
  return async (orderId) => {
    const invoices = (await deps.invoices.listForOrder(orderId)).filter((invoice) => invoice.kind === 'invoice');
    if (invoices.length === 0) return null;
    const first = invoices.reduce((a, b) => (b.issuedAt.getTime() < a.issuedAt.getTime() ? b : a));
    return { id: first.id, issuedAt: first.issuedAt };
  };
}
