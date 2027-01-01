import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Download, Play, Plus, Rss, Trash2 } from 'lucide-react';
import { Alert, AlertDescription, Button, EmptyState } from '@endora-commerce/admin-kit/ui';
import {
  ListPage,
  ResponsiveTable,
  RowActionMenu,
  RowActionMenuItem,
  RowActionMenuSeparator,
  type ListPageLoad,
  type ResponsiveColumn,
  useConfirmDialog,
} from '@endora-commerce/admin-kit/components';
import { ApiError, formatDateTime, useAuth } from '@endora-commerce/admin-kit/lib';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { isValidCronExpression } from '@endora-commerce/contracts';
import { productFeedsClient, type ProductFeedDto } from '../api.js';
import { CountValue } from '../components/CountValue.js';
import { FeedSectionTabs } from '../components/FeedSectionTabs.js';
import { FeedStatusBadge } from '../components/FeedStatusBadge.js';

/**
 * Feed list — ux-design §2.1, FR-055.
 *
 * Three deliberate behaviours:
 *  - **Status is icon + word**, never colour alone, and a failed run shows its
 *    reason inline so the operator does not have to open the run to learn that
 *    the channel is missing.
 *  - **Polling only while something is in flight.** A run takes minutes, so a
 *    5-second poll while `isRunning` is true is the difference between "did my
 *    click do anything" and a dead screen; when nothing is running the page
 *    makes no requests at all.
 *  - **A read-only administrator sees every write control `disabled` with a
 *    `title` explaining why** (US6 AS-7) rather than a screen that silently
 *    lacks buttons they were told about.
 *
 * The kit's `ListPage` since issue #1749. A failure once the feeds are on
 * screen — a poll, a generate — keeps them there and says so above the rows,
 * with *Retry*; only a first load that fails is the list's error.
 */

const POLL_INTERVAL_MS = 5_000;

export function ProductFeedsListPage(): ReactNode {
  const { language } = useTranslationContext();
  const t = useTranslation('product_feeds');
  const { confirm, confirmDialog } = useConfirmDialog();
  const navigate = useNavigate();
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('product_feeds:write');

  const [feeds, setFeeds] = useState<ProductFeedDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Spec 202 FR-110 — why a row action did not happen (a refused generate), apart from the list's own
  // load failure, which offers a retry.
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const pollRef = useRef<number | null>(null);

  const load = useCallback(async (): Promise<void> => {
    try {
      const response = await productFeedsClient.list();
      setFeeds(response.data);
      setError(null);
    } catch {
      setError(t('feeds.loadFailed'));
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  // Poll only while a run holds a feed. `window.setInterval` is cleared on both
  // the dependency change and unmount, so a navigation never leaves it running.
  const anyRunning = (feeds ?? []).some((f) => f.isRunning);
  useEffect(() => {
    if (!anyRunning) return undefined;
    pollRef.current = window.setInterval(() => void load(), POLL_INTERVAL_MS);
    return () => {
      if (pollRef.current !== null) window.clearInterval(pollRef.current);
      pollRef.current = null;
    };
  }, [anyRunning, load]);

  const generate = async (feed: ProductFeedDto): Promise<void> => {
    setBusyId(feed.id);
    setActionError(null);
    try {
      await productFeedsClient.generate(feed.id);
      await load();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.envelope.error.message : t('feeds.loadFailed'));
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (feed: ProductFeedDto): Promise<void> => {
    const ok = await confirm({
      message: t('feeds.delete.confirm'),
      confirmLabel: t('feeds.action.delete'),
      destructive: true,
    });
    if (!ok) return;
    setBusyId(feed.id);
    try {
      await productFeedsClient.remove(feed.id);
      await load();
    } finally {
      setBusyId(null);
    }
  };

  const columns: ResponsiveColumn<ProductFeedDto>[] = [
    {
      id: 'name',
      header: t('feeds.table.name'),
      primary: true,
      render: (row) => (
        <div className="flex flex-col">
          <Link to={`/product-feeds/${row.id}`} className="font-medium hover:underline">
            {row.name}
          </Link>
          {!row.enabled && (
            <span className="text-xs text-muted-foreground">{t('feeds.state.disabled')}</span>
          )}
        </div>
      ),
      meta: (row) => `${row.salesChannelCode} · ${row.languageCode}`,
    },
    {
      id: 'channel',
      header: t('feeds.table.channel'),
      hideOnMobile: true,
      render: (row) => row.salesChannelCode,
    },
    {
      id: 'template',
      header: t('feeds.table.template'),
      hideOnMobile: true,
      render: (row) => row.feedTemplateName,
    },
    {
      id: 'lastRun',
      header: t('feeds.table.lastRun'),
      render: (row) =>
        row.lastRun ? (
          <div className="flex flex-col gap-0.5">
            <FeedStatusBadge status={row.isRunning ? 'running' : row.lastRun.status} />
            <span className="text-xs text-muted-foreground">
              {row.lastRun.finishedAt ? formatDateTime(row.lastRun.finishedAt, language) : ''}
            </span>
            {row.lastRun.failureCode && (
              // The reason inline — an operator should not have to open a run to
              // learn that the channel went missing.
              <span className="text-xs text-destructive">
                {t(`runs.failure.${row.lastRun.failureCode}`)}
              </span>
            )}
            {row.lastRun.status === 'withdrawn' && (
              // Feature 160 (FR-029): why the link stopped serving a file.
              <span className="text-xs text-muted-foreground">{t('runs.withdrawn.inline')}</span>
            )}
          </div>
        ) : (
          <span className="text-muted-foreground">{t('feeds.table.never')}</span>
        ),
    },
    {
      id: 'items',
      header: t('feeds.table.items'),
      hideOnMobile: true,
      // Spec 202 FR-109 — a withheld count says so; `null` without the marker is "no file yet".
      render: (row) =>
        row.countsWithheld ? <CountValue value={null} /> : row.publishedItemCount === null ? '—' : String(row.publishedItemCount),
    },
    {
      id: 'nextRun',
      header: t('feeds.table.nextRun'),
      hideOnMobile: true,
      // FR-033 — the "runs may overlap" hint sits next to the next run rather
      // than in a separate column: it is a fact about this schedule, and an
      // operator reading "every 15 minutes" needs to see it in the same glance.
      render: (row) => (
        <div className="flex flex-col gap-0.5">
          {row.schedule !== null && !isValidCronExpression(row.schedule.cron) ? (
            <span className="text-destructive">{t('feeds.table.scheduleNotValid')}</span>
          ) : (
            <span>{row.nextRunAt ? formatDateTime(row.nextRunAt, language) : t('feeds.table.manualOnly')}</span>
          )}
          {row.scheduleTooTightWarning && (
            <span className="text-xs text-[var(--warn)]">
              {t('feeds.table.scheduleTooTight')}
            </span>
          )}
        </div>
      ),
    },
  ];

  const writeTitle = canWrite ? undefined : t('permission.needWrite');

  const newFeed = (
    <Button
      className="min-h-11 sm:min-h-9"
      onClick={() => {
        navigate('/product-feeds/new');
      }}
      disabled={!canWrite}
      title={writeTitle}
    >
      <Plus size={16} aria-hidden="true" />
      {t('page.newFeed')}
    </Button>
  );
  const listLoad: ListPageLoad =
    feeds !== null ? { kind: 'ready' } : error ? { kind: 'error', message: error } : { kind: 'loading' };

  return (
    <>
      <ListPage
        title={t('page.title')}
        description={t('page.subtitle')}
        // The Templates button is gone: it is a tab now, so the header keeps
        // only the action that creates something.
        actions={feeds !== null && feeds.length === 0 ? null : newFeed}
        tabs={<FeedSectionTabs />}
        count={t('feeds.count', { count: feeds?.length ?? 0 })}
        notice={
          feeds !== null && (error || actionError) ? (
            <>
              {actionError && (
                <Alert variant="destructive">
                  <AlertDescription>{actionError}</AlertDescription>
                </Alert>
              )}
              {error && (
                <Alert variant="destructive">
                  <AlertDescription className="flex items-center justify-between gap-3">
                    <span>{error}</span>
                    <Button size="sm" variant="outline" onClick={() => void load()}>
                      {t('feeds.retry')}
                    </Button>
                  </AlertDescription>
                </Alert>
              )}
            </>
          ) : null
        }
        load={listLoad}
        onRetry={() => void load()}
      >
        <ResponsiveTable
          columns={columns}
          data={feeds ?? []}
          keyExtractor={(row) => row.id}
          emptyState={
            <EmptyState icon={<Rss size={20} />} title={t('feeds.empty.title')} description={t('feeds.empty.subtitle')} action={newFeed} />
          }
          renderActions={(row) => (
            // No `relative` any more: the menu is portalled out of the
            // table, so there is no absolutely-positioned child to contain.
            <div className="flex items-center justify-end gap-1">
              <Button
                size="sm"
                variant="outline"
                onClick={() => void generate(row)}
                disabled={!canWrite || row.isRunning || !row.enabled || busyId === row.id}
                title={writeTitle}
              >
                <Play size={14} aria-hidden="true" />
                {t('feeds.action.generate')}
              </Button>
              {/* Named per row: "More" repeated down a column tells a
                  screen-reader user nothing about which feed it acts on. */}
              <RowActionMenu label={t('feeds.action.more', { name: row.name })}>
                <RowActionMenuItem asChild>
                  <Link to={`/product-feeds/${row.id}`}>{t('feeds.action.open')}</Link>
                </RowActionMenuItem>
                <RowActionMenuItem
                  asChild={canWrite && Boolean(row.publishedArtefactId)}
                  disabled={!canWrite || !row.publishedArtefactId}
                  title={writeTitle}
                >
                  {canWrite && row.publishedArtefactId ? (
                    <a href={productFeedsClient.artefactUrl(row.id)}>
                      <Download size={14} aria-hidden="true" />
                      {t('feeds.action.download')}
                    </a>
                  ) : (
                    <span className="flex items-center gap-2">
                      <Download size={14} aria-hidden="true" />
                      {t('feeds.action.download')}
                    </span>
                  )}
                </RowActionMenuItem>
                {/* Delete last, after a separator — it is the only
                    irreversible entry in this menu. */}
                <RowActionMenuSeparator />
                <RowActionMenuItem
                  destructive
                  onSelect={() => void remove(row)}
                  disabled={!canWrite || busyId === row.id}
                  title={writeTitle}
                >
                  <Trash2 size={14} aria-hidden="true" />
                  {t('feeds.action.delete')}
                </RowActionMenuItem>
              </RowActionMenu>
            </div>
          )}
        />
      </ListPage>
      {confirmDialog}
    </>
  );
}

/**
 * The default export the route declaration's dynamic-import factory takes
 * (`contracts/admin-contribution.md` R6). The named export is kept because the
 * screen is also the subject of this module's own admin tests.
 */
export default ProductFeedsListPage;
