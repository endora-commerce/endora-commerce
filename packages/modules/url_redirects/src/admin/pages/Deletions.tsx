import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Trash2, Undo2 } from 'lucide-react';
import type { UrlRedirectOperation } from '@endora-commerce/contracts';
import { ApiError, formatDateTime, useAuth } from '@endora-commerce/admin-kit/lib';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { Badge, Button, EmptyState, InlineStatus, useInlineStatus } from '@endora-commerce/admin-kit/ui';
import { ListPage, ResponsiveTable, useBreadcrumbTrail, useCursorPagination, type ListPageLoad, type ResponsiveColumn } from '@endora-commerce/admin-kit/components';
import { SectionTabs } from '../components/SectionTabs.js';
import { UndoConflictList } from '../components/UndoConflictList.js';
import { listOperations, undoOperation } from '../lib/api.js';
import { LIST_PATH } from '../lib/routes.js';
import { undoStatusLabels } from '../lib/labels.js';

const MAX_PAGE_SIZE = 200;

/**
 * The bulk deletions that can still be undone (`specs/213-url-redirects/` T126, US9, owner ruling
 * OD-1; `contracts/admin-api.md` §2a), newest first: when, who, how many redirects, until when the
 * undo is offered, its status and the rules the last undo left out. **Undo** runs one
 * `url_redirect.operation.undo` Command on a row not yet fully undone, for an operator with
 * `url_redirects:write`; it restores what can be restored now and says so in the inline status,
 * and the row lists each rule left out by its source and reason. A deletion more than 180 days old
 * is gone.
 *
 * Designer review (T127): the usual status is an outline badge and a partial undo the warning one,
 * so no filled badge repeats down the table; the row's Undo is an outline button with its icon and
 * label, as the Imports screen's; the empty state leads back to the rules, named as that screen
 * titles itself.
 */
export function Deletions(): ReactNode {
  const t = useTranslation('url_redirects');
  const { language } = useTranslationContext();
  const { hasPermission, me } = useAuth();
  const canWrite = hasPermission('url_redirects:write');
  const pager = useCursorPagination({ scope: 'url_redirects.deletions', maxPageSize: MAX_PAGE_SIZE });
  const { syncPage } = pager;
  const { cursor, limit } = pager.query;
  const [load, setLoad] = useState<ListPageLoad>({ kind: 'loading' });
  const [rows, setRows] = useState<UrlRedirectOperation[]>([]);
  const [reloadKey, setReloadKey] = useState(0);
  const [undoing, setUndoing] = useState<string | null>(null);
  const status = useInlineStatus();
  const resultsRef = useRef<HTMLDivElement>(null);
  const statusRef = useRef<HTMLDivElement>(null);
  useBreadcrumbTrail([{ label: t('deletions.title') }]);

  useEffect(() => {
    let live = true;
    listOperations({ limit, cursor })
      .then((page) => {
        if (!live) return;
        setRows(page.data);
        syncPage({ cursor: page.nextCursor, hasMore: page.nextCursor !== null }, page.data.length);
        setLoad({ kind: 'ready' });
      })
      .catch((error: unknown) => {
        if (live) setLoad(error instanceof ApiError ? { kind: 'error', message: error.envelope.error.message } : { kind: 'error' });
      });
    return () => {
      live = false;
    };
  }, [limit, cursor, reloadKey, syncPage]);

  const undo = async (row: UrlRedirectOperation): Promise<void> => {
    if (undoing !== null) return;
    setUndoing(row.id);
    status.clear();
    try {
      const result = await undoOperation(row.id);
      // The rules left out are listed on the row itself once the list is read again.
      if (result.conflicts.length === 0) status.show(t('bulkDelete.undone', { count: result.restored }), 'success');
      else status.show(t('bulkDelete.undonePartly', { restored: result.restored, conflicts: result.conflicts.length }), 'warning');
    } catch {
      status.show(t('bulkDelete.undoFailed'), 'error');
    } finally {
      setUndoing(null);
      setReloadKey((key) => key + 1);
      // The row's button may be gone with the new status: focus stays where the result is said.
      statusRef.current?.focus();
    }
  };

  const requestedBy = (row: UrlRedirectOperation): ReactNode => {
    if (row.requestedByAdminUserId === null) return <span className="text-muted-foreground">{t('deletions.requestedBy.unknown')}</span>;
    if (row.requestedByAdminUserId === me?.adminUser.id) return t('deletions.requestedBy.you');
    // The administrator's name (213 T160); the id where it cannot be read (`admin_users` absent, or unknown).
    if (row.requestedByName !== null) return row.requestedByName;
    return <span className="font-mono text-xs break-all">{row.requestedByAdminUserId}</span>;
  };

  const columns: ResponsiveColumn<UrlRedirectOperation>[] = [
    {
      id: 'createdAt',
      header: t('deletions.column.createdAt'),
      primary: true,
      render: (row) => formatDateTime(row.createdAt, language),
    },
    { id: 'requestedBy', header: t('deletions.column.requestedBy'), render: requestedBy },
    {
      id: 'ruleCount',
      header: t('deletions.column.ruleCount'),
      className: 'text-right tabular-nums',
      render: (row) => row.ruleCount,
    },
    {
      id: 'expiresAt',
      header: t('deletions.column.expiresAt'),
      render: (row) => (row.undoStatus === 'reverted' ? <span className="text-muted-foreground">—</span> : formatDateTime(row.expiresAt, language)),
    },
    {
      id: 'status',
      header: t('deletions.column.status'),
      render: (row) => (
        <div className="space-y-1">
          {/* The usual state is the quietest: no filled badge competes in every row (Von Restorff). */}
          <Badge variant={row.undoStatus === 'reverted' ? 'secondary' : row.undoStatus === 'partially_reverted' ? 'warning' : 'outline'}>
            {undoStatusLabels.label(t, row.undoStatus)}
          </Badge>
          {row.undoStatus === 'partially_reverted' && row.lastConflicts !== null && row.lastConflicts.length > 0 ? (
            <UndoConflictList conflicts={row.lastConflicts} label={t('deletions.column.lastConflicts')} />
          ) : null}
        </div>
      ),
    },
    {
      id: 'undo',
      header: <span className="sr-only">{t('deletions.column.undo')}</span>,
      className: 'text-right',
      render: (row) =>
        canWrite && row.undoStatus !== 'reverted' ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="max-lg:min-h-11"
            aria-busy={undoing === row.id}
            disabled={undoing !== null}
            onClick={() => void undo(row)}
          >
            <Undo2 size={14} aria-hidden="true" />
            {undoing === row.id ? t('bulkDelete.undoing') : t('bulkDelete.undo')}
          </Button>
        ) : null,
    },
  ];

  return (
    <ListPage
      title={t('deletions.title')}
      description={t('deletions.description')}
      tabs={<SectionTabs />}
      // A failure the server did not explain is this screen's, not the kit's generic one.
      load={load.kind === 'error' && load.message === undefined ? { kind: 'error', message: t('deletions.loadFailed') } : load}
      resultsRef={resultsRef}
      onRetry={() => setReloadKey((key) => key + 1)}
      pagination={pager.footer(rows.length)}
      notice={
        <div ref={statusRef} tabIndex={-1} data-testid="url-redirects-deletions-status" className="outline-none">
          {/* Mounted before it has text, so the undo's result is announced (WCAG 2.2 SC 4.1.3). */}
          <InlineStatus {...status.props} />
        </div>
      }
    >
      <ResponsiveTable
        columns={columns}
        data={rows}
        keyExtractor={(row) => row.id}
        label={t('deletions.title')}
        emptyState={
          <EmptyState
            icon={<Trash2 size={20} />}
            title={t('deletions.empty')}
            description={t('deletions.emptyBody')}
            action={
              <Button asChild variant="outline">
                <Link to={LIST_PATH}>{t('pages.rules.title')}</Link>
              </Button>
            }
          />
        }
      />
    </ListPage>
  );
}
