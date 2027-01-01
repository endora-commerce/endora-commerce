import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { Download, History, Play } from 'lucide-react';
import { Alert, AlertDescription, Button, Card, CardContent, EmptyState, PageHeader, TabPanel, Tabs } from '@endora-commerce/admin-kit/ui';
import { ResponsiveTable, type ResponsiveColumn } from '@endora-commerce/admin-kit/components';
import { ApiError, formatDateTime, useAuth } from '@endora-commerce/admin-kit/lib';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import {
  productFeedsClient,
  type FeedRunDetail,
  type IssuedFeedToken,
  type ProductFeedDto,
} from '../api.js';
import { CountValue } from '../components/CountValue.js';
import { FeedDeliveryPanel } from '../components/FeedDeliveryPanel.js';
import { FeedLinkCard } from '../components/FeedLinkCard.js';
import { FeedSettingsForm } from '../components/FeedSettingsForm.js';
import { FeedStatusBadge } from '../components/FeedStatusBadge.js';

type Tab = 'overview' | 'runs' | 'delivery' | 'settings';

const TABS: readonly Tab[] = ['overview', 'runs', 'delivery', 'settings'];

const POLL_INTERVAL_MS = 5_000;

/**
 * Feed detail — ux-design §2.3.
 *
 * The success state after the first run ("Your feed is ready" plus the link)
 * lives in `FeedLinkCard`; this page owns the tabs, the manual-generate action
 * and the run history.
 *
 * The plaintext link is passed through `location.state` from the create page
 * and from a rotation, and is deliberately never fetched: the platform stores
 * only the token's sha256, so after a reload the card falls back to the prefix.
 */
export function ProductFeedDetailPage(): ReactNode {
  const { language } = useTranslationContext();
  const t = useTranslation('product_feeds');
  const { feedId } = useParams<{ feedId: string }>();
  const location = useLocation();
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('product_feeds:write');
  const writeTitle = canWrite ? undefined : t('permission.needWrite');

  const [tab, setTab] = useState<Tab>('overview');
  const [feed, setFeed] = useState<ProductFeedDto | null>(null);
  const [runs, setRuns] = useState<FeedRunDetail[]>([]);
  const [issuedToken, setIssuedToken] = useState<IssuedFeedToken | null>(
    (location.state as { issuedToken?: IssuedFeedToken } | null)?.issuedToken ?? null,
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    if (!feedId) return;
    try {
      const [detail, runList] = await Promise.all([
        productFeedsClient.get(feedId),
        productFeedsClient.listRuns(feedId),
      ]);
      setFeed(detail.data);
      setRuns(runList.data);
      setError(null);
    } catch {
      setError(t('feeds.loadFailed'));
    }
  }, [feedId, t]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!feed?.isRunning) return undefined;
    const handle = window.setInterval(() => void load(), POLL_INTERVAL_MS);
    return () => window.clearInterval(handle);
  }, [feed?.isRunning, load]);

  const generate = async (): Promise<void> => {
    if (!feedId) return;
    setBusy(true);
    try {
      await productFeedsClient.generate(feedId);
      await load();
    } catch (err) {
      // Spec 202 FR-110 — a refusal is shown in its own words (the server's translated sentence),
      // never with its error code in front.
      setError(err instanceof ApiError ? err.envelope.error.message : err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (!feed) {
    return (
      <div>
        <PageHeader title={t('page.title')} back={{ label: t('page.title'), to: '/product-feeds' }} />
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
      </div>
    );
  }

  /**
   * A skipped tick is history, not news: the schedule fired while the previous
   * run was still going, or while the feed was disabled (FR-033). Those rows are
   * rendered muted with their reason spelled out, so the Runs tab reads as "here
   * is what happened" rather than a wall of identical-looking entries.
   *
   * The greying is per cell rather than per row because `ResponsiveTable` is a
   * shared primitive with no row-styling hook, and growing one for a single
   * caller is not worth the blast radius.
   */
  const muted = (row: FeedRunDetail, node: ReactNode): ReactNode =>
    row.status === 'skipped' ? <span className="text-muted-foreground">{node}</span> : node;

  const runColumns: ResponsiveColumn<FeedRunDetail>[] = [
    {
      id: 'status',
      header: t('feeds.table.status'),
      primary: true,
      // The whole cell is the link into the run detail: the operator's next
      // question after "it completed with warnings" is always "which ones".
      render: (row) => (
        <Link to={`/product-feeds/${feed.id}/runs/${row.id}`} className="flex flex-col gap-0.5">
          <FeedStatusBadge status={row.status} />
          {row.status === 'skipped' && row.skipReason && (
            <span className="text-xs text-muted-foreground">
              {t(`runs.skipReason.${row.skipReason}`)}
            </span>
          )}
        </Link>
      ),
      meta: (row) => formatDateTime(row.startedAt ?? row.createdAt, language),
    },
    {
      id: 'startedAt',
      header: t('runs.table.startedAt'),
      hideOnMobile: true,
      render: (row) => muted(row, formatDateTime(row.startedAt ?? row.createdAt, language)),
    },
    {
      id: 'trigger',
      header: t('runs.table.trigger'),
      hideOnMobile: true,
      render: (row) => muted(row, t(`runs.trigger.${row.trigger}`)),
    },
    {
      id: 'emitted',
      header: t('runs.table.emitted'),
      render: (row) => muted(row, <CountValue value={row.emittedCount} />),
    },
    {
      id: 'skipped',
      header: t('runs.table.skipped'),
      hideOnMobile: true,
      render: (row) => muted(row, <CountValue value={row.skippedCount} />),
    },
    {
      id: 'warnings',
      header: t('runs.table.warnings'),
      hideOnMobile: true,
      render: (row) => muted(row, <CountValue value={row.warningCount} />),
    },
    {
      id: 'duration',
      header: t('runs.table.duration'),
      hideOnMobile: true,
      render: (row) =>
        muted(row, row.durationMs === null ? '—' : `${Math.round(row.durationMs / 100) / 10}s`),
    },
    {
      id: 'download',
      header: '',
      // Present-but-disabled for a read-only administrator (US6 AS-7): the file
      // exists and they may not have it, which is a fact worth stating rather
      // than an affordance worth hiding.
      render: (row) =>
        row.artefact ? (
          <a
            href={productFeedsClient.runArtefactUrl(feed.id, row.id)}
            aria-label={t('runs.detail.download')}
            title={writeTitle ?? t('runs.detail.download')}
            aria-disabled={!canWrite}
            className={`inline-flex justify-end ${canWrite ? '' : 'pointer-events-none opacity-50'}`}
          >
            <Download size={14} aria-hidden="true" />
          </a>
        ) : null,
    },
  ];

  const lastFailed = feed.lastRun?.status === 'failed';
  const lastWithdrawn = feed.lastRun?.status === 'withdrawn';

  return (
    <div>
      <PageHeader
        title={feed.name}
        description={`${feed.salesChannelCode} · ${feed.languageCode} · ${feed.currencyCode}`}
        back={{ label: t('page.title'), to: '/product-feeds' }}
        actions={
          <Button
            onClick={() => void generate()}
            disabled={!canWrite || feed.isRunning || !feed.enabled || busy}
            title={writeTitle}
          >
            <Play size={16} aria-hidden="true" />
            {t('feeds.action.generate')}
          </Button>
        }
      />

      {error && (
        <Alert variant="destructive" className="mb-4">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {lastFailed && (
        // The degraded-configuration alert: state the failure AND that the
        // previously published file keeps serving, so the operator knows
        // whether this is an emergency.
        <Alert variant="destructive" className="mb-4">
          <AlertDescription>
            {feed.lastRun?.failureCode ? t(`runs.failure.${feed.lastRun.failureCode}`) : ''}{' '}
            {feed.publishedArtefactId ? t('runs.failed.previousServed') : ''}
          </AlertDescription>
        </Alert>
      )}

      {(feed.pinnedPriceBookWarning || lastWithdrawn) && (
        // Feature 160 (FR-029) — a feed pinned to a price book that does not
        // apply now gets no prices from it; say so where the operator looks
        // first, with the reason. Owner ruling 2026-10-23: a run that found it
        // so withdrew the published file, and the link answers as if the feed
        // had never been generated until a run publishes again.
        <Alert variant="warning" className="mb-4" role="status">
          <AlertDescription className="flex flex-col gap-1">
            {feed.pinnedPriceBookWarning && <span>{t(`feeds.pinnedBook.${feed.pinnedPriceBookWarning}`)}</span>}
            {lastWithdrawn && <span>{t('feeds.pinnedBook.withdrawn')}</span>}
          </AlertDescription>
        </Alert>
      )}

      {feed.waitingChange && !feed.isRunning && (
        // Issue #439 — a product started or stopped being sellable and no run has picked it up yet.
        <Alert className="mb-4" role="status">
          <AlertDescription>
            {t(`feeds.waitingChange.${feed.waitingChange.by}`, {
              since: formatDateTime(feed.waitingChange.since, language),
              when: formatDateTime(feed.waitingChange.runsAt, language),
            })}
          </AlertDescription>
        </Alert>
      )}

      {/* The kit's strip (issue #1491): named, one tab stop, ←/→ and Home/End,
          and the selected section in the one panel its tab labels. */}
      <Tabs
        items={TABS.map((id) => ({ value: id, label: t(`feeds.tab.${id}`) }))}
        value={tab}
        onValueChange={setTab}
        idBase="product-feed"
        aria-label={t('feeds.tabs.label')}
        className="mb-4"
      />

      <TabPanel idBase="product-feed" value={tab}>
        {tab === 'overview' && (
          <FeedLinkCard
            feed={feed}
            issuedToken={issuedToken}
            onChanged={(issued) => {
              setIssuedToken(issued);
              void load();
            }}
          />
        )}

        {tab === 'runs' && (
          // Same card surface as every other admin list, and the same kit
          // `EmptyState` the feed list uses — the hand-rolled dashed box was a
          // third empty-state design in one module.
          <Card>
            <CardContent>
              <ResponsiveTable
                columns={runColumns}
                data={runs}
                keyExtractor={(row) => row.id}
                emptyState={
                  <EmptyState
                    icon={<History size={20} />}
                    title={t('feeds.runs.empty.title')}
                    description={t('feeds.runs.empty.subtitle')}
                  />
                }
              />
            </CardContent>
          </Card>
        )}

        {/* Feature 070 — where this feed is pushed, and whether the partner got it. */}
        {tab === 'delivery' && <FeedDeliveryPanel feedId={feed.id} />}

        {tab === 'settings' && <FeedSettingsForm feed={feed} onSaved={setFeed} />}
      </TabPanel>
    </div>
  );
}

/**
 * The default export the route declaration's dynamic-import factory takes
 * (`contracts/admin-contribution.md` R6). The named export is kept because the
 * screen is also the subject of this module's own admin tests.
 */
export default ProductFeedDetailPage;
