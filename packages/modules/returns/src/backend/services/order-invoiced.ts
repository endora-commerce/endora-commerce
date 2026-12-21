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
 * Issue #2787 (coordinator's ruling) — whether the platform issued the order's
 * first VAT invoice: a row of kind `invoice` for the order, through the same
 * published reader. A refused parcel settled after it must have its correction,
 * because that invoice covers goods never delivered; the settlement and its
 * prefill ask here.
 *
 * `false` while `invoices` is off, as {@link createAwaitingFirstInvoiceReader}
 * is: nothing can say, and the operator's choice on the settlement stands.
 */
export function createFirstInvoiceIssuedReader(deps: {
  isPresent: () => boolean;
  invoices: Pick<InvoiceReadPort, 'listForOrder'>;
}): (orderId: string) => Promise<boolean> {
  return async (orderId) => {
    if (!deps.isPresent()) return false;
    const invoices = await deps.invoices.listForOrder(orderId);
    return invoices.some((invoice) => invoice.kind === 'invoice');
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
