import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { FileUp, RotateCw, Undo2 } from 'lucide-react';
import type { UrlRedirectImportRevertResult, UrlRedirectImportSummary } from '@endora-commerce/contracts';
import { ApiError, formatDateTime, useAuth } from '@endora-commerce/admin-kit/lib';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  EmptyState,
  InlineStatus,
  PageHeader,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  useInlineStatus,
} from '@endora-commerce/admin-kit/ui';
import { useBreadcrumbTrail, useConfirmDialog } from '@endora-commerce/admin-kit/components';
import { SectionTabs } from '../components/SectionTabs.js';
import { issueOfError, RefusalItem } from '../components/IssueList.js';
import { listImports, revertImport } from '../lib/api.js';

type Load = { kind: 'loading' } | { kind: 'ready'; imports: UrlRedirectImportSummary[] } | { kind: 'error'; message: string | null };

/** The import centre, where a URL redirects file is checked and applied. */
const IMPORT_CENTRE = '/import-export';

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
  const tc = useTranslation('core');
  const { language } = useTranslationContext();
  const canWrite = useAuth().hasPermission('url_redirects:write');
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);
  const [result, setResult] = useState<UrlRedirectImportRevertResult | null>(null);
  const status = useInlineStatus();
  const resultsRef = useRef<HTMLDivElement>(null);
  const { confirm, confirmDialog } = useConfirmDialog();
  useBreadcrumbTrail([{ label: t('pages.imports.title') }]);

  useEffect(() => {
    let live = true;
    listImports()
      .then((imports) => {
        if (live) setLoad({ kind: 'ready', imports });
      })
      .catch((error: unknown) => {
        if (live) setLoad({ kind: 'error', message: error instanceof ApiError ? error.envelope.error.message : null });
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

  const centreLink = (
    <Button asChild variant="outline" size="sm">
      <Link to={IMPORT_CENTRE}>
        <FileUp size={14} aria-hidden="true" />
        {t('imports.openImportCentre')}
      </Link>
    </Button>
  );

  return (
    <>
      <PageHeader
        title={t('pages.imports.title')}
        description={t('imports.description')}
        // The empty state carries the same link, as its one action.
        actions={load.kind === 'ready' && load.imports.length === 0 ? null : centreLink}
      />
      <SectionTabs />
      <div ref={resultsRef} tabIndex={-1} className="space-y-4 outline-none">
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
                      {conflict.ruleId}
                    </Link>
                  </li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        ) : null}

        {load.kind === 'loading' ? <ImportsSkeleton label={tc('common.state.loading')} /> : null}
        {load.kind === 'error' ? (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
              <span>{load.message ?? t('imports.loadFailed')}</span>
              <Button type="button" variant="outline" size="sm" onClick={() => setReloadKey((key) => key + 1)}>
                <RotateCw size={14} aria-hidden="true" />
                {tc('common.action.retry')}
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}
        {load.kind === 'ready' && load.imports.length === 0 ? (
          <EmptyState
            icon={<FileUp size={20} />}
            title={t('imports.empty')}
            description={t('imports.emptyBody')}
            action={
              <Button asChild variant="outline">
                <Link to={IMPORT_CENTRE}>{t('imports.openImportCentre')}</Link>
              </Button>
            }
          />
        ) : null}
        {load.kind === 'ready' && load.imports.length > 0 ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('imports.column.file')}</TableHead>
                <TableHead>{t('imports.column.createdAt')}</TableHead>
                <TableHead className="text-right">{t('imports.column.created')}</TableHead>
                <TableHead className="text-right">{t('imports.column.updated')}</TableHead>
                <TableHead className="text-right">{t('imports.column.deleted')}</TableHead>
                <TableHead>
                  <span className="sr-only">{t('imports.column.undo')}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {load.imports.map((entry) => (
                <TableRow key={entry.id}>
                  <TableCell className="break-all font-mono text-xs">{entry.fileName}</TableCell>
                  <TableCell data-testid="import-created-at">{formatDateTime(entry.createdAt, language)}</TableCell>
                  <TableCell className="text-right tabular-nums" data-testid="import-created">
                    {entry.createdCount}
                  </TableCell>
                  <TableCell className="text-right tabular-nums" data-testid="import-updated">
                    {entry.updatedCount}
                  </TableCell>
                  <TableCell className="text-right tabular-nums" data-testid="import-deleted">
                    {entry.deletedCount}
                  </TableCell>
                  <TableCell className="text-right">
                    {entry.revertedAt !== null ? (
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
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : null}
      </div>
      {confirmDialog}
    </>
  );
}

/** The first load, shaped like the table that replaces it. */
function ImportsSkeleton({ label }: { readonly label: string }): ReactNode {
  return (
    <div role="status" aria-busy="true" className="space-y-2">
      <span className="sr-only">{label}</span>
      {[0, 1, 2].map((row) => (
        <Skeleton key={row} className="h-8 w-full" />
      ))}
    </div>
  );
}
