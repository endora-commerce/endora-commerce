import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { FileUp, RotateCcw, Undo2 } from 'lucide-react';
import type {
  SeoMetaImport,
  SeoMetaImportListResponse,
  SeoMetaImportRevertResponse,
  SeoMetaImportRevertResult,
} from '@endora-commerce/contracts';
import {
  ApiError,
  apiClient,
  formatDateTime,
  useAuth,
  useModulePresence,
} from '@endora-commerce/admin-kit/lib';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  InlineStatus,
  Skeleton,
  useInlineStatus,
  type BadgeProps,
} from '@endora-commerce/admin-kit/ui';
import {
  ResponsiveTable,
  useConfirmDialog,
  type ResponsiveColumn,
} from '@endora-commerce/admin-kit/components';
import {
  seoEntityTypeLabels,
  seoImportConflictReasonLabels,
  seoImportUndoStateLabels,
  type SeoImportUndoState,
} from '../lib/labels.js';

/** The anchor the import centre links to after an SEO metadata sheet is applied (spec 216, T092). */
export const RECENT_IMPORTS_ANCHOR = 'recent-imports';

const LIST_ROUTE = '/api/v1/admin/seo/meta-imports';

/** The import/export centre at its SEO metadata card, where the sheet is checked and applied. */
const IMPORT_CENTRE = '/import-export#seo-meta';

/**
 * The code both `meta-imports` routes enforce — the code of the SEO editor of the same overrides
 * (spec 216 FR-028, `contracts/admin-api.md` §2). Without it nothing can be listed, so the section
 * says why rather than asking for a `403`.
 */
const WRITE_PERMISSION = 'catalog:write';

const NO_VALUE = '—';

type Load = { readonly kind: 'loading' } | { readonly kind: 'ready' } | { readonly kind: 'error' };

const UNDO_BADGE: Record<SeoImportUndoState, NonNullable<BadgeProps['variant']>> = {
  revertible: 'outline',
  reverted: 'secondary',
  partiallyReverted: 'warning',
  notRevertible: 'secondary',
};

/**
 * What the list says of an import: an undo that restored nothing and met an override changed since
 * leaves `none` and `revertible`; one that met only deleted pages is final (`partially_reverted`).
 */
function undoStateOf(entry: SeoMetaImport): SeoImportUndoState {
  if (entry.undoStatus === 'reverted') return 'reverted';
  if (entry.undoStatus === 'partially_reverted') return 'partiallyReverted';
  return entry.revertible ? 'revertible' : 'notRevertible';
}

/** An undo refused because the row is stale: the dialog closes, the list is read again. */
const STALE_ROW_STATUSES: ReadonlySet<number> = new Set([404, 409]);

/**
 * **Recent imports** on the SEO screen (`specs/216-seo-metadata-import-export/` US5, FR-030 –
 * FR-032; `contracts/admin-api.md` §2, §3): the 20 most recent SEO metadata sheet imports, newest
 * first, and an **Undo import** for each one that can still be undone.
 *
 * The undo asks through the kit dialog, stating what it is about to undo, and runs one
 * `seo_meta_override.import.revert` Command. Overrides changed since the import are left as they
 * are and listed afterwards, each opening the SEO editor on its page. An undo that restored nothing
 * because of an override changed since keeps the import undoable (FR-031), so its button stays; one
 * that met only deleted pages is final, as a deleted page never comes back. A refusal — `409
 * SEO_META_IMPORT_NOT_REVERTIBLE` once the import was undone elsewhere or fell out of the 20, or a
 * `404` once it is gone — is the backend's own translated sentence: the dialog closes, the sentence is said in the section's
 * status line and the list is read again.
 *
 * The list and undo are `seo`'s, so they keep working while `import_export` is off (research
 * R-11); only the empty state's link to the import centre goes with it.
 */
export function RecentImports(): ReactNode {
  const t = useTranslation('seo');
  const { language, tPlural } = useTranslationContext();
  const canWrite = useAuth().hasPermission(WRITE_PERMISSION);
  const centrePresent = useModulePresence().isPresent('import_export');
  const location = useLocation();
  const titleId = useId();
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [imports, setImports] = useState<SeoMetaImport[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [result, setResult] = useState<SeoMetaImportRevertResult | null>(null);
  const status = useInlineStatus();
  const { confirm, confirmDialog } = useConfirmDialog();
  const sectionRef = useRef<HTMLElement>(null);
  const scrolledRef = useRef(false);

  useEffect(() => {
    if (!canWrite) return undefined;
    let live = true;
    setRefreshing(true);
    apiClient
      .get<SeoMetaImportListResponse>(LIST_ROUTE)
      .then((listed) => {
        if (!live) return;
        setImports(listed.data);
        setLoad({ kind: 'ready' });
      })
      .catch(() => {
        if (live) setLoad({ kind: 'error' });
      })
      .finally(() => {
        if (live) setRefreshing(false);
      });
    return () => {
      live = false;
    };
  }, [canWrite, reloadKey]);

  // `/seo#recent-imports` — the import centre's link after an apply. The router does not scroll to
  // a fragment, so the section does, once, when it has its rows — and takes focus, without a second
  // scroll, so a keyboard or screen-reader user lands where the link said.
  useEffect(() => {
    if (
      scrolledRef.current ||
      load.kind === 'loading' ||
      location.hash !== `#${RECENT_IMPORTS_ANCHOR}`
    )
      return;
    scrolledRef.current = true;
    // `scrollIntoView` is absent from some non-browser DOMs (jsdom).
    const section = sectionRef.current;
    if (section && typeof section.scrollIntoView === 'function')
      section.scrollIntoView({ block: 'start' });
    section?.focus({ preventScroll: true });
  }, [load.kind, location.hash]);

  const reload = useCallback((): void => setReloadKey((key) => key + 1), []);

  const undo = async (entry: SeoMetaImport): Promise<void> => {
    setResult(null);
    status.clear();
    let outcome: SeoMetaImportRevertResult | null = null;
    // The backend's sentence of a `409 SEO_META_IMPORT_NOT_REVERTIBLE` (undone elsewhere, or out of
    // the 20) or of a `404` (the import is gone). Caught inside the action so the dialog closes
    // rather than offering a retry that can only fail again (design audit T099, B2; code review,
    // round 3).
    let refusal: string | null = null;
    const file = entry.fileName ?? t('recentImports.noFileName');
    const ok = await confirm({
      title: t('recentImports.confirm.title'),
      message: (
        <div className="space-y-2">
          <p>{t('recentImports.confirm.message', { file })}</p>
          <ul className="list-disc space-y-0.5 pl-5 tabular-nums">
            <li>{tPlural('seo', 'recentImports.confirm.created', entry.counts.created)}</li>
            <li>{tPlural('seo', 'recentImports.confirm.updated', entry.counts.updated)}</li>
            {entry.counts.removed > 0 ? (
              <li>{tPlural('seo', 'recentImports.confirm.removed', entry.counts.removed)}</li>
            ) : null}
          </ul>
          <p className="text-muted-foreground">{t('recentImports.confirm.conflictNote')}</p>
        </div>
      ),
      confirmLabel: t('recentImports.confirm.action'),
      cancelLabel: t('recentImports.confirm.cancel'),
      destructive: true,
      action: async () => {
        try {
          outcome = (
            await apiClient.post<SeoMetaImportRevertResponse>(
              `${LIST_ROUTE}/${encodeURIComponent(entry.id)}/revert`,
              {},
            )
          ).data;
        } catch (error) {
          if (!(error instanceof ApiError) || !STALE_ROW_STATUSES.has(error.status)) throw error;
          refusal = error.envelope.error.message;
        }
      },
      describeError: (error) =>
        error instanceof ApiError ? error.envelope.error.message : t('recentImports.error.undo'),
      returnFocusTo: sectionRef,
    });
    if (!ok) return;
    if (refusal !== null) {
      // The row is stale: say why in the section, and read the list again.
      status.show(refusal, 'warning');
      reload();
      return;
    }
    if (outcome === null) return;
    const done: SeoMetaImportRevertResult = outcome;
    setResult(done);
    if (done.undoStatus === 'reverted') {
      status.show(t('recentImports.result.reverted', { count: done.reverted }), 'success');
    } else if (done.undoStatus === 'partially_reverted') {
      status.show(
        t('recentImports.result.partiallyReverted', {
          count: done.reverted,
          conflicts: done.conflictCount,
        }),
        'warning',
      );
    } else {
      status.show(t('recentImports.result.nothingRestored'), 'warning');
    }
    reload();
  };

  const columns: ResponsiveColumn<SeoMetaImport>[] = [
    {
      id: 'time',
      header: t('recentImports.column.time'),
      primary: true,
      render: (entry) => (
        <span data-testid="seo-import-time" className="whitespace-nowrap">
          {formatDateTime(entry.createdAt, language)}
        </span>
      ),
    },
    {
      id: 'file',
      header: t('recentImports.column.file'),
      className: 'break-all',
      render: (entry) =>
        entry.fileName === null ? (
          <span className="text-muted-foreground">{t('recentImports.noFileName')}</span>
        ) : (
          <span className="font-mono text-xs">{entry.fileName}</span>
        ),
    },
    {
      id: 'importedBy',
      header: t('recentImports.column.importedBy'),
      render: (entry) => entry.importedByName ?? NO_VALUE,
    },
    {
      id: 'created',
      header: t('recentImports.column.created'),
      className: 'text-right tabular-nums',
      render: (entry) => <span data-testid="seo-import-created">{entry.counts.created}</span>,
    },
    {
      id: 'updated',
      header: t('recentImports.column.updated'),
      className: 'text-right tabular-nums',
      render: (entry) => <span data-testid="seo-import-updated">{entry.counts.updated}</span>,
    },
    {
      id: 'removed',
      header: t('recentImports.column.removed'),
      className: 'text-right tabular-nums',
      render: (entry) => <span data-testid="seo-import-removed">{entry.counts.removed}</span>,
    },
    {
      id: 'status',
      header: t('recentImports.column.status'),
      render: (entry) => {
        const state = undoStateOf(entry);
        return (
          <Badge variant={UNDO_BADGE[state]}>{seoImportUndoStateLabels.label(t, state)}</Badge>
        );
      },
    },
  ];

  /** Undo, among a card's actions on a phone and in the last cell on a desktop (audit B3). */
  const renderUndo = (entry: SeoMetaImport): ReactNode =>
    undoStateOf(entry) === 'revertible' ? (
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="max-lg:min-h-11"
        aria-label={t('recentImports.undoLabel', {
          file: entry.fileName ?? t('recentImports.noFileName'),
          time: formatDateTime(entry.createdAt, language),
        })}
        onClick={() => {
          void undo(entry);
        }}
      >
        <Undo2 size={14} aria-hidden="true" />
        {t('recentImports.undo')}
      </Button>
    ) : null;

  return (
    // The section is where focus goes after a confirmed undo, whose row may lose its button.
    <section
      ref={sectionRef}
      id={RECENT_IMPORTS_ANCHOR}
      tabIndex={-1}
      aria-labelledby={titleId}
      className="scroll-mt-4 focus:outline-none"
    >
      <Card>
        <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0">
          <div className="space-y-1.5">
            <CardTitle id={titleId}>{t('recentImports.title')}</CardTitle>
            {canWrite ? <CardDescription>{t('recentImports.description')}</CardDescription> : null}
          </div>
          {/* Mounted before it has text, so the undo's result is announced (WCAG 2.2 SC 4.1.3). */}
          <InlineStatus {...status.props} data-testid="seo-recent-imports-status" />
        </CardHeader>
        <CardContent className="space-y-3">
          {!canWrite ? (
            <p className="text-sm text-muted-foreground">{t('recentImports.readOnly')}</p>
          ) : (
            <>
              {result !== null && result.conflicts.length > 0 ? (
                <Conflicts result={result} />
              ) : null}
              {/* Mounted in every state, so the loading sentence is announced (audit 13). */}
              <p role="status" className="sr-only" data-testid="seo-recent-imports-loading">
                {load.kind === 'loading' ? t('recentImports.loading') : ''}
              </p>
              {load.kind === 'loading' ? (
                <div aria-busy="true" className="space-y-2">
                  <Skeleton className="h-8 w-full" />
                  <Skeleton className="h-8 w-full" />
                  <Skeleton className="h-8 w-full" />
                </div>
              ) : load.kind === 'error' ? (
                <Alert variant="destructive">
                  <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                    <span>{t('recentImports.error.load')}</span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="max-lg:min-h-11"
                      onClick={reload}
                    >
                      <RotateCcw size={14} aria-hidden="true" />
                      {t('recentImports.retry')}
                    </Button>
                  </AlertDescription>
                </Alert>
              ) : (
                // A refresh after an undo keeps the rows on screen and marks them busy (DS-14).
                <div aria-busy={refreshing || undefined}>
                  <ResponsiveTable
                    columns={columns}
                    data={imports}
                    keyExtractor={(entry) => entry.id}
                    renderActions={renderUndo}
                    label={t('recentImports.title')}
                    emptyState={
                      <EmptyState
                        icon={<FileUp size={20} />}
                        title={t('recentImports.empty.title')}
                        description={t('recentImports.empty.description')}
                        action={
                          centrePresent ? (
                            <Button asChild variant="outline">
                              <Link to={IMPORT_CENTRE}>{t('recentImports.empty.action')}</Link>
                            </Button>
                          ) : undefined
                        }
                      />
                    }
                  />
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>
      {confirmDialog}
    </section>
  );
}

/** The overrides an undo left as they are, each opening the SEO editor on its page. */
function Conflicts({ result }: { readonly result: SeoMetaImportRevertResult }): ReactNode {
  const t = useTranslation('seo');
  const unlisted = result.conflictCount - result.conflicts.length;
  return (
    <Alert variant="warning">
      <AlertDescription className="space-y-2">
        <ul aria-label={t('recentImports.conflicts.label')} className="space-y-1">
          {result.conflicts.map((conflict) => (
            <li
              key={`${conflict.entityType}:${conflict.entityId}:${conflict.language}`}
              className="flex flex-wrap items-baseline gap-x-2"
            >
              <Link
                to={`/seo?entityType=${encodeURIComponent(conflict.entityType)}&entityId=${encodeURIComponent(conflict.entityId)}&language=${encodeURIComponent(conflict.language)}`}
                className="text-primary underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {/* The sheet's key names the page; `null` once the page is gone, so its type and id do. */}
                {conflict.key ? (
                  <span className="font-mono text-xs">{conflict.key}</span>
                ) : (
                  <>
                    {seoEntityTypeLabels.label(t, conflict.entityType)}{' '}
                    <span className="font-mono text-xs">{conflict.entityId}</span>
                  </>
                )}
              </Link>
              <span className="font-mono text-xs">{conflict.language}</span>
              <span>{seoImportConflictReasonLabels.label(t, conflict.reason)}</span>
            </li>
          ))}
        </ul>
        {unlisted > 0 ? <p>{t('recentImports.conflicts.more', { count: unlisted })}</p> : null}
      </AlertDescription>
    </Alert>
  );
}
