import type { OrderInvoiceListItem, OrderTransferDetails } from '@endora-commerce/contracts';
import { apiGetAuthed } from './mutations';
import { publicApiBaseUrl } from '../env.mjs';

/**
 * Storefront invoice bindings (feature 047, US4). Lists the invoices attached
 * to one of the customer's own orders. The PDF download is served by the
 * backend customer route (ownership-guarded).
 */
/** One row of `GET /api/v1/orders/:id/invoices` — the published `orderInvoiceListItemSchema` (issue #599). */
export type MyOrderInvoice = OrderInvoiceListItem;

const apiBaseUrl = publicApiBaseUrl();

/** Absolute URL to the backend invoice PDF download route. */
export function invoiceDownloadUrl(orderId: string, invoiceId: string): string {
  return `${apiBaseUrl}/api/v1/orders/${orderId}/invoices/${invoiceId}/pdf`;
}

/** Absolute URL to the PDF of the debit note a return of the order was settled with (issue #3284). */
export function debitNoteDownloadUrl(orderId: string, noteId: string): string {
  return `${apiBaseUrl}/api/v1/orders/${orderId}/debit-notes/${noteId}/pdf`;
}

/** What the download of an order's document is called: a correction is not an invoice (issue #3284). */
export function downloadLabelKey(kind: OrderInvoiceListItem['kind'] | undefined): 'account.order.downloadCorrection' | 'account.order.downloadInvoice' {
  return kind === 'correction' ? 'account.order.downloadCorrection' : 'account.order.downloadInvoice';
}

export async function listMyOrderInvoices(
  sessionCookie: string,
  orderId: string,
): Promise<MyOrderInvoice[]> {
  return apiGetAuthed<MyOrderInvoice[]>({
    path: `/api/v1/orders/${orderId}/invoices`,
    sessionCookie,
  });
}

/**
 * How the buyer pays an order placed with a bank transfer (issue #3291); `null` when it awaits no
 * transfer of theirs. With invoices switched off, or on any failure, the answer is the one that
 * promises nothing the shop may not have: it sends the details itself.
 */
export async function getOrderTransferDetails(
  sessionCookie: string,
  orderId: string,
): Promise<OrderTransferDetails | null> {
  try {
    return await apiGetAuthed<OrderTransferDetails | null>({
      path: `/api/v1/orders/${orderId}/transfer-details`,
      sessionCookie,
    });
  } catch {
    return { kind: 'sent_by_shop' };
  }
}
