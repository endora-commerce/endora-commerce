import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { CheckCircle2 } from 'lucide-react';
import { Alert, AlertDescription, EmptyState, PageHeader } from '@endora-commerce/admin-kit/ui';
import { DownloadAction } from '../components/DownloadAction.js';
import { ApiError, formatDateTime, useAuth } from '@endora-commerce/admin-kit/lib';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import {
  productFeedsClient,
  RUN_ISSUE_PAGE_LIMIT,
  type FeedRunDetail,
  type FeedRunIssueDto,
  type ProductFeedDto,
} from '../api.js';
import { CountValue } from '../components/CountValue.js';
import { FeedStatusBadge } from '../components/FeedStatusBadge.js';
import { RunIssueGroups } from '../components/RunIssueGroups.js';

/**
 * Run detail — ux-design §2.4, FR-053, FR-054.
 *
 * The screen answers one question: *what happened, and what do I do about it?*
 * So it is a counts strip, then the skips grouped by reason, then the warnings
 * grouped by reason — in that order, because a skipped product is missing from
 * a provider's catalogue and a warning is not.
 *
 * The two sentences that carry the most weight are on the failure paths:
 * *"Your previous file is still being served"* on a failed run, and the
 * equivalent on an empty one. Without them a failed run reads like an outage;
 * with them it reads like a task.
 *
 * The template-state line in the header exists because an operator who edits a
 * template mid-morning has to be able to tell which field set produced the file
 * they are looking at (FR-076).
 */

/** The per-run issue cap's manifest default, for the overflow sentence. */
const ISSUE_CAP_HINT = 1000;

export function FeedRunDetailPage(): ReactNode {
  const t = useTranslation('product_feeds');
  const { language } = useTranslationContext();
  const { feedId, runId } = useParams<{ feedId: string; runId: string }>();
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('product_feeds:write');
  const writeTitle = canWrite ? undefined : t('permission.needWrite');

  const [feed, setFeed] = useState<ProductFeedDto | null>(null);
  const [run, setRun] = useState<FeedRunDetail | null>(null);
  const [issues, setIssues] = useState<FeedRunIssueDto[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (): Promise<void> => {
    if (!feedId || !runId) return;
    try {
      const [feedRes, runRes, issueRes] = await Promise.all([
        productFeedsClient.get(feedId),
        productFeedsClient.getRun(feedId, runId),
        productFeedsClient.listRunIssues(feedId, runId),
      ]);
      setFeed(feedRes.data);
      setRun(runRes.data);
      setIssues(issueRes.data);
      setError(null);
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.envelope.error.message : t('runs.detail.loadFailed'));
    }
  }, [feedId, runId, t]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!run || !feed) {
    return (
      <div>
        <PageHeader
          title={t('runs.detail.title', { date: '' })}
          back={{ label: t('runs.detail.feedFallback'), to: `/product-feeds/${feedId ?? ''}` }}
        />
        {error !== null ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : (
          <p role="status" className="m-0 text-sm text-muted-foreground">
            {t('feeds.criteria.counting')}
          </p>
        )}
      </div>
    );
  }

  const started = run.startedAt ?? run.createdAt;
  const hasSkips = issues.some((issue) => issue.severity === 'skip');
  const hasWarnings = issues.some((issue) => issue.severity === 'warning');
  // A full page back means rows exist that were never fetched. Saying so beats
  // a list that silently stops short of the count in the run summary.
  const issuesTruncated = issues.length >= RUN_ISSUE_PAGE_LIMIT;
  const failed = run.status === 'failed';

  const counts: Array<{ id: string; label: string; value: number | null }> = [
    { id: 'considered', label: t('runs.counts.considered'), value: run.consideredCount },
    { id: 'emitted', label: t('runs.counts.emitted'), value: run.emittedCount },
    { id: 'skipped', label: t('runs.counts.skipped'), value: run.skippedCount },
    { id: 'warnings', label: t('runs.counts.warnings'), value: run.warningCount },
  ];

  return (
    <div>
      <PageHeader
        title={t('runs.detail.title', { date: formatDateTime(started, language) })}
        description={`${t(`runs.trigger.${run.trigger}`)} · ${
          run.durationMs === null ? '—' : `${Math.round(run.durationMs / 100) / 10}s`
        } · ${t('runs.detail.templateState', {
          name: feed.feedTemplateName,
          date: formatDateTime(run.createdAt, language),
        })}`}
        back={{ label: feed.name, to: `/product-feeds/${feed.id}` }}
        actions={
          // Present-but-disabled rather than hidden: a read-only operator has
          // to learn that the file exists and that they may not have it.
          <DownloadAction
            href={productFeedsClient.runArtefactUrl(feed.id, run.id)}
            label={t('runs.detail.download')}
            enabled={canWrite && Boolean(run.artefact)}
            title={writeTitle}
          />
        }
      />

      <div className="mb-4 flex items-center gap-2">
        <FeedStatusBadge status={run.status} />
        {run.status === 'skipped' && run.skipReason ? (
          <span className="text-sm text-muted-foreground">
            {t(`runs.skipReason.${run.skipReason}`)}
          </span>
        ) : null}
      </div>

      {error !== null ? (
        <Alert variant="destructive" className="mb-4">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      {failed ? (
        // The counts strip is replaced, not decorated: on a failed run the
        // numbers are noise and the reason is everything.
        <Alert variant="destructive" className="mb-4">
          <AlertDescription className="flex flex-col gap-1">
            <span>{run.failureCode ? t(`runs.failure.${run.failureCode}`) : ''}</span>
            {run.failureDetail ? (
              <span className="text-xs">{run.failureDetail}</span>
            ) : null}
            {feed.publishedArtefactId ? <span>{t('runs.failed.previousServed')}</span> : null}
          </AlertDescription>
        </Alert>
      ) : (
        <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {counts.map((count) => (
            <div key={count.id} className="rounded-lg border border-border p-3">
              <p className="text-xs text-muted-foreground">{count.label}</p>
              <p className="text-2xl font-semibold tabular-nums">
                <CountValue value={count.value} />
              </p>
            </div>
          ))}
        </div>
      )}

      {run.countsWithheld ? (
        // Spec 202 FR-109 — said once, visibly, rather than only in each dash's title.
        <p className="mb-4 text-sm text-muted-foreground">{t('runs.counts.withheldNote')}</p>
      ) : null}

      {run.status === 'withdrawn' ? (
        // Feature 160 (FR-029), owner ruling 2026-10-23 — not a failure: the
        // pinned price book did not apply, so the run withdrew the published
        // file rather than keep serving prices that no longer apply.
        <Alert variant="warning" className="mb-4" role="status">
          <AlertDescription className="flex flex-col gap-1">
            {run.withdrawalReason ? <span>{t(`feeds.pinnedBook.${run.withdrawalReason}`)}</span> : null}
            <span>{t('runs.withdrawn.notice')}</span>
          </AlertDescription>
        </Alert>
      ) : null}

      {run.status === 'empty' ? (
        <Alert className="mb-4">
          <AlertDescription>{t('runs.empty.notice')}</AlertDescription>
        </Alert>
      ) : null}

      {!failed && run.status !== 'withdrawn' && !hasSkips && !hasWarnings ? (
        <EmptyState
          icon={<CheckCircle2 size={20} />}
          title={t('runs.issues.none.title')}
          description={t('runs.issues.none.body')}
        />
      ) : null}

      {hasSkips ? (
        <section className="mb-6">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-medium">{t('runs.section.skips')}</h2>
            <a
              href={productFeedsClient.runIssueExportUrl(feed.id, run.id)}
              className={`text-sm underline underline-offset-2 ${
                canWrite ? '' : 'pointer-events-none opacity-50'
              }`}
              title={writeTitle}
              aria-disabled={!canWrite}
            >
              {t('runs.issues.export')}
            </a>
          </div>
          <RunIssueGroups
            issues={issues}
            severity="skip"
            overflow={run.issueOverflow === true}
            issueCapHint={ISSUE_CAP_HINT}
            truncated={issuesTruncated}
            pageLimit={RUN_ISSUE_PAGE_LIMIT}
          />
        </section>
      ) : null}

      {hasWarnings ? (
        <section>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-medium">{t('runs.section.warnings')}</h2>
            {!hasSkips ? (
              <a
                href={productFeedsClient.runIssueExportUrl(feed.id, run.id)}
                className={`text-sm underline underline-offset-2 ${
                  canWrite ? '' : 'pointer-events-none opacity-50'
                }`}
                title={writeTitle}
                aria-disabled={!canWrite}
              >
                {t('runs.issues.export')}
              </a>
            ) : null}
          </div>
          <RunIssueGroups
            issues={issues}
            severity="warning"
            overflow={run.issueOverflow === true}
            issueCapHint={ISSUE_CAP_HINT}
            truncated={issuesTruncated}
            pageLimit={RUN_ISSUE_PAGE_LIMIT}
          />
        </section>
      ) : null}
    </div>
  );
}

/**
 * The default export the route declaration's dynamic-import factory takes
 * (`contracts/admin-contribution.md` R6). The named export is kept because the
 * screen is also the subject of this module's own admin tests.
 */
export default FeedRunDetailPage;
