import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { FileUp, Undo2 } from 'lucide-react';
import type { UrlRedirectImportRevertResult, UrlRedirectImportSummary } from '@endora-commerce/contracts';
import { ApiError, formatDateTime, useAuth } from '@endora-commerce/admin-kit/lib';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { Alert, AlertDescription, Badge, Button, EmptyState, InlineStatus, useInlineStatus } from '@endora-commerce/admin-kit/ui';
import {
  ListPage,
  ResponsiveTable,
  useBreadcrumbTrail,
  useConfirmDialog,
  type ListPageLoad,
  type ResponsiveColumn,
} from '@endora-commerce/admin-kit/components';
import { SectionTabs } from '../components/SectionTabs.js';
import { issueOfError, RefusalItem } from '../components/IssueList.js';
import { listImports, revertImport } from '../lib/api.js';


/** The import centre at its URL redirects card, where a file is checked and applied. */
const IMPORT_CENTRE = '/import-export#url-redirects';

/**
 * The applied imports (`specs/213-url-redirects/` T081, US2; `contracts/admin-api.md` §2), newest
 * first: each file's name, time and counts, and an undo for each one that can still be undone. The
 * undo asks through the kit dialog and runs one `url_redirect.import.revert` Command: the rules the
 * import created are deleted and the ones it changed or deleted are put back, except those changed
 * since — listed as conflicts, each linking to its rule, and left as they are.
 *
 * The file itself is checked and applied in the import/export centre, which this screen links to.
 */
export function Imports(): ReactNode {
  const t = useTranslation('url_redirects');
  const { language } = useTranslationContext();
  const canWrite = useAuth().hasPermission('url_redirects:write');
  const [load, setLoad] = useState<ListPageLoad>({ kind: 'loading' });
  const [imports, setImports] = useState<UrlRedirectImportSummary[]>([]);
  const [reloadKey, setReloadKey] = useState(0);
  const [result, setResult] = useState<UrlRedirectImportRevertResult | null>(null);
  const status = useInlineStatus();
  const resultsRef = useRef<HTMLDivElement>(null);
  const { confirm, confirmDialog } = useConfirmDialog();
  useBreadcrumbTrail([{ label: t('pages.imports.title') }]);

  useEffect(() => {
    let live = true;
    listImports()
      .then((listed) => {
        if (!live) return;
        setImports(listed);
        setLoad({ kind: 'ready' });
      })
      .catch((error: unknown) => {
        if (live) setLoad(error instanceof ApiError ? { kind: 'error', message: error.envelope.error.message } : { kind: 'error' });
      });
    return () => {
      live = false;
    };
  }, [reloadKey]);

  const undo = async (entry: UrlRedirectImportSummary): Promise<void> => {
    setResult(null);
    status.clear();
    let outcome: UrlRedirectImportRevertResult | null = null;
    const ok = await confirm({
      title: t('imports.revertTitle'),
      message: t('imports.revertConfirm', { fileName: entry.fileName }),
      confirmLabel: t('imports.revert'),
      destructive: true,
      action: async () => {
        outcome = await revertImport(entry.id);
      },
      describeError: (error) => {
        const issue = issueOfError(error);
        return issue === null ? t('imports.revertFailed') : <RefusalItem issue={issue} />;
      },
      returnFocusTo: resultsRef,
    });
    if (!ok || outcome === null) return;
    const done: UrlRedirectImportRevertResult = outcome;
    setResult(done);
    status.show(t('imports.revertDone', { count: done.reverted }), done.conflicts.length > 0 ? 'warning' : 'success');
    setReloadKey((key) => key + 1);
  };

  // Only a role that may write finds an import there (issue #3130).
  const centreLink = !canWrite ? null : (
    <Button asChild variant="outline" size="sm">
      <Link to={IMPORT_CENTRE}>
        <FileUp size={14} aria-hidden="true" />
        {t('imports.openImportCentre')}
      </Link>
    </Button>
  );

  const undoCell = (entry: UrlRedirectImportSummary): ReactNode =>
    entry.revertedAt !== null ? (
      <Badge variant="secondary">{t('imports.reverted')}</Badge>
    ) : !entry.revertible ? (
      <span className="text-xs text-muted-foreground">{t('imports.notRevertible')}</span>
    ) : canWrite ? (
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="max-lg:min-h-11"
        onClick={() => {
          void undo(entry);
        }}
      >
        <Undo2 size={14} aria-hidden="true" />
        {t('imports.revert')}
      </Button>
    ) : null;

  const columns: ResponsiveColumn<UrlRedirectImportSummary>[] = [
    {
      id: 'file',
      header: t('imports.column.file'),
      primary: true,
      className: 'break-all',
      render: (entry) => <span className="font-mono text-xs">{entry.fileName}</span>,
    },
    {
      id: 'createdAt',
      header: t('imports.column.createdAt'),
      render: (entry) => <span data-testid="import-created-at">{formatDateTime(entry.createdAt, language)}</span>,
    },
    {
      id: 'created',
      header: t('imports.column.created'),
      className: 'text-right tabular-nums',
      render: (entry) => <span data-testid="import-created">{entry.createdCount}</span>,
    },
    {
      id: 'updated',
      header: t('imports.column.updated'),
      className: 'text-right tabular-nums',
      render: (entry) => <span data-testid="import-updated">{entry.updatedCount}</span>,
    },
    {
      id: 'deleted',
      header: t('imports.column.deleted'),
      className: 'text-right tabular-nums',
      render: (entry) => <span data-testid="import-deleted">{entry.deletedCount}</span>,
    },
    {
      id: 'undo',
      header: <span className="sr-only">{t('imports.column.undo')}</span>,
      className: 'text-right',
      render: (entry) => undoCell(entry),
    },
  ];

  return (
    <>
      <ListPage
        title={t('pages.imports.title')}
        description={t('imports.description')}
        // The empty state carries the same link, as its one action.
        actions={load.kind === 'ready' && imports.length === 0 ? null : centreLink}
        tabs={<SectionTabs />}
        // A failure the server did not explain is this screen's, not the kit's generic one.
        load={load.kind === 'error' && load.message === undefined ? { kind: 'error', message: t('imports.loadFailed') } : load}
        resultsRef={resultsRef}
        onRetry={() => setReloadKey((key) => key + 1)}
        notice={
          <>
            {/* Mounted before it has text, so the undo's result is announced (WCAG 2.2 SC 4.1.3). */}
            <InlineStatus {...status.props} data-testid="url-redirects-imports-status" />
            {result !== null && result.conflicts.length > 0 ? (
              <Alert variant="warning">
                <AlertDescription className="space-y-2">
                  <p>{t('imports.conflictsIntro', { count: result.conflicts.length })}</p>
                  <ul aria-label={t('imports.conflicts')} className="list-disc space-y-0.5 pl-5">
                    {result.conflicts.map((conflict) => (
                      <li key={conflict.ruleId}>
                        <Link to={`/url-redirects/${conflict.ruleId}`} className="font-mono text-xs text-primary hover:underline">
                          {conflict.sourceDisplay}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </AlertDescription>
              </Alert>
            ) : null}
          </>
        }
      >
        <ResponsiveTable
          columns={columns}
          data={imports}
          keyExtractor={(entry) => entry.id}
          label={t('pages.imports.title')}
          emptyState={
            <EmptyState
              icon={<FileUp size={20} />}
              title={t('imports.empty')}
              description={t('imports.emptyBody')}
              action={
                canWrite ? (
                  <Button asChild variant="outline">
                    <Link to={IMPORT_CENTRE}>{t('imports.openImportCentre')}</Link>
                  </Button>
                ) : undefined
              }
            />
          }
        />
      </ListPage>
      {confirmDialog}
    </>
  );
}
