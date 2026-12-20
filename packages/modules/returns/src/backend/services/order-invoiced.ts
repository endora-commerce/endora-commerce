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
