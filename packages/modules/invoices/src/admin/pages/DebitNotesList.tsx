import { documentDayOf } from '@endora-commerce/contracts';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { FileDown, FileText } from 'lucide-react';
import { apiBaseUrl, apiClient, ApiError, formatDate, formatMoney, useModulePresence } from '@endora-commerce/admin-kit/lib';
import { EmptyState } from '@endora-commerce/admin-kit/ui';
import {
  ListPage,
  ResponsiveTable,
  useCursorPagination,
  type ListPageLoad,
  type ResponsiveColumn,
} from '@endora-commerce/admin-kit/components';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import type { AdminDebitNoteListItem, AdminDebitNoteListResponse } from '@endora-commerce/contracts';
import { InvoiceSectionTabs } from '../components/InvoiceSectionTabs.js';

/** The page size the endpoint accepts at most (`adminDebitNotesListQuerySchema`). */
const DEBIT_NOTE_LIST_MAX_LIMIT = 200;

/**
 * Invoices › Debit notes — issue #2787 (PR 3). The notes `invoices` issued
 * for damages withheld on returns, newest first: each with its order, its
 * return case and its PDF.
 *
 * Read-only. A note is issued by a return's settlement, never from here, and
 * it is not a VAT document — which is why it has a list of its own rather than
 * a kind in the invoice list.
 */
export function DebitNotesList(): ReactNode {
  const { language } = useTranslationContext();
  const ti = useTranslation('invoices');
  const returnsPresent = useModulePresence().isPresent('returns');
  const pager = useCursorPagination({ scope: 'debit-notes', maxPageSize: DEBIT_NOTE_LIST_MAX_LIMIT });
  const { syncPage } = pager;
  const [rows, setRows] = useState<AdminDebitNoteListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Bumped by every request, so a page answering after a newer one was asked
  // for does not replace its rows.
  const generation = useRef(0);

  const { cursor, limit } = pager.query;
  const refresh = useCallback(async (): Promise<void> => {
    const current = ++generation.current;
    setLoading(true);
    setLoadError(null);
    try {
      const params = new URLSearchParams({ limit: String(limit) });
      if (cursor) params.set('cursor', cursor);
      const res = await apiClient.get<AdminDebitNoteListResponse>(`/api/v1/admin/debit-notes?${params.toString()}`);
      if (current !== generation.current) return;
      setRows(res.data);
      syncPage(res.pagination, res.data.length);
    } catch (err) {
      if (current !== generation.current) return;
      setLoadError(err instanceof ApiError ? err.envelope.error.message : ti('debitNotes.error.load'));
    } finally {
      if (current === generation.current) setLoading(false);
    }
  }, [cursor, limit, syncPage, ti]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const columns: ResponsiveColumn<AdminDebitNoteListItem>[] = [
    {
      id: 'number',
      header: ti('debitNotes.columns.number'),
      primary: true,
      render: (n) => <span className="font-medium">{n.number}</span>,
      meta: (n) => formatDate(documentDayOf(n), language),
    },
    {
      id: 'issued',
      header: ti('debitNotes.columns.issued'),
      hideOnMobile: true,
      render: (n) => formatDate(documentDayOf(n), language),
    },
    {
      id: 'order',
      header: ti('debitNotes.columns.order'),
      render: (n) => (
        <Link to={`/orders/${n.orderId}`} className="font-mono text-xs underline underline-offset-2">
          {n.orderBusinessId ?? n.orderId.slice(0, 8)}
        </Link>
      ),
    },
    {
      id: 'return',
      header: ti('debitNotes.columns.return'),
      render: (n) => {
        const reference = n.returnReference ?? n.returnCaseId.slice(0, 8);
        // The case has no page while the returns module is off.
        if (!returnsPresent) return <span className="font-mono text-xs">{reference}</span>;
        return (
          <Link to={`/returns/${n.returnCaseId}`} className="font-mono text-xs underline underline-offset-2">
            {reference}
          </Link>
        );
      },
    },
    {
      id: 'total',
      header: ti('debitNotes.columns.total'),
      render: (n) => <span className="tabular-nums">{formatMoney(n.total, n.currency, language)}</span>,
    },
  ];

  const load: ListPageLoad = loading
    ? { kind: 'loading' }
    : loadError !== null
      ? { kind: 'error', message: loadError }
      : { kind: 'ready' };

  return (
    <ListPage
      title={ti('debitNotes.title')}
      tabs={<InvoiceSectionTabs />}
      load={load}
      onRetry={(): void => void refresh()}
      pagination={pager.footer(rows.length)}
    >
      <ResponsiveTable
        data={rows}
        keyExtractor={(n) => n.id}
        columns={columns}
        // Notes are issued by return settlements, so the empty state offers no create action.
        emptyState={
          <EmptyState
            icon={<FileText size={20} />}
            title={ti('debitNotes.emptyState.title')}
            description={ti('debitNotes.emptyState.body')}
          />
        }
        renderActions={(n) => (
          <a
            href={`${apiBaseUrl}/api/v1/admin/debit-notes/${n.id}/pdf`}
            target="_blank"
            rel="noreferrer"
            aria-label={ti('debitNotes.download', { number: n.number })}
            className="inline-flex size-9 items-center justify-center rounded-md hover:bg-muted"
          >
            <FileDown size={16} aria-hidden="true" />
          </a>
        )}
      />
    </ListPage>
  );
}

/**
 * The registry loads a route component through a dynamic-import factory and
 * reads its default export (feature 091, FR-013).
 */
export default DebitNotesList;
