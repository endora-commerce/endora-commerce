import type { SettlementDocument } from '../../components/returns/CaseSettlement';
import { debitNoteDownloadUrl, invoiceDownloadUrl, listMyOrderInvoices } from '../api/invoices';
import type { ReturnCaseDetail } from '../api/returns';
import { format } from '../i18n/format';
import type { tForLocale } from '../i18n/messages';

/**
 * The correction and the debit note of a settled return (issue #3284). A reader of the return may
 * have no access to its order, or invoices may be switched off: the order's own list says so. The
 * documents then have no links: the correction is left out and the debit note is only named.
 */
export async function settlementDocuments(
  session: string,
  detail: ReturnCaseDetail,
  t: ReturnType<typeof tForLocale>,
): Promise<SettlementDocument[]> {
  const { orderId, correctiveInvoice, debitNote } = detail;
  if (!orderId || (!correctiveInvoice?.invoiceId && !debitNote?.id)) return [];
  const invoices = await listMyOrderInvoices(session, orderId).catch(() => null);
  const correction = invoices?.find((inv) => inv.id === correctiveInvoice?.invoiceId);
  return [
    ...(correction
      ? [{
          key: correction.id,
          label: format(t('returns.settlement.document.correction'), { number: correction.number }),
          href: invoiceDownloadUrl(orderId, correction.id),
        }]
      : []),
    ...(debitNote?.id
      ? [{
          key: debitNote.id,
          label: format(t('returns.settlement.document.debitNote'), { number: debitNote.number ?? '' }),
          href: invoices ? debitNoteDownloadUrl(orderId, debitNote.id) : null,
        }]
      : []),
  ];
}
