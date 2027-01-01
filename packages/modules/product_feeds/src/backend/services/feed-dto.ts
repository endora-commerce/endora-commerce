import type { FeedArtefact } from '../entities/feed-artefact.entity.js';
import type { FeedRun } from '../entities/feed-run.entity.js';
import type { ProductFeed } from '../entities/product-feed.entity.js';
import type { ProductFeedRow, ProductFeedService } from './product-feed.service.js';
import { earlyRunPlan } from './early-run-plan.js';
import { nextRunOf } from './queues/cron-repeat-strategy.js';

/**
 * Wire mapping for the Product Feed admin surface — feature 067 / FR-055.
 *
 * Everything the list and detail pages show, assembled once here so the list
 * row and the detail row cannot drift apart. Three fields are worth explaining:
 *
 *  - `token.url` is **null while the token is revoked** (FR-047): the admin
 *    must not show a URL that no longer serves.
 *  - `isRunning` is derived from the claim (`current_run_id`), so the admin
 *    disables *Generate* on exactly the condition the worker enforces (FR-033).
 *  - `scheduleTooTightWarning` compares the rolling average run duration with
 *    half the schedule interval — the honest way to accept minute granularity
 *    while telling an operator a 100k-item feed cannot regenerate every five
 *    minutes.
 *  - `pinnedPriceBookWarning` names why the pinned price book publishes no
 *    prices now (draft, outside its dates, not on the feed's channel, for an
 *    audience) — feature 160, FR-029, owner ruling 2026-10-23.
 *
 * The plaintext token is never reachable from here; it exists only in the
 * create/rotate response.
 */

/**
 * Spec 202 FR-105 (D28, TM-22) — which link the caller may see. `'masked'` for an
 * administrator whose product visibility is restricted: the token view then has
 * the early-token shape and the token is never decrypted. Required at every call
 * site, so a new one that forgets to ask about its caller does not compile.
 */
export type FeedLinkView = 'live' | 'masked';

/**
 * Spec 202 FR-109 (D31, TM-22) — whether the caller may see the recorded counts. `'withheld'` for an
 * administrator whose product visibility is restricted: a run's counts are computed over the whole
 * catalogue, and a selection the caller may edit and generate would make them answer for products
 * the caller cannot see. Required at every call site, as `FeedLinkView`.
 */
export type FeedCountsView = 'shown' | 'withheld';

export interface FeedDtoTokenView {
  prefix: string | null;
  rotatedAt: string | null;
  revokedAt: string | null;
  url: string | null;
  /**
   * Whether `url` carries the real, working link rather than the masked form.
   * False for tokens issued before the token became recoverable, and on a
   * deployment with no encryption key — the admin then keeps the old
   * "rotate to get a new one" copy instead of offering a link that 404s.
   */
  urlIsLive: boolean;
}

export function toFeedDto(
  row: ProductFeedRow,
  feeds: Pick<ProductFeedService, 'publicUrlFor' | 'revealTokenFor'>,
  link: FeedLinkView,
  counts: FeedCountsView,
): Record<string, unknown> {
  const feed = row.feed;
  const withheld = counts === 'withheld';
  const waiting = earlyRunPlan(feed, row.lastRun?.durationMs ?? null);
  const dto: Record<string, unknown> = {
    id: feed.id,
    name: feed.name,
    slug: feed.slug,
    feedTemplateId: feed.feedTemplateId,
    feedTemplateName: row.templateName,
    salesChannelId: feed.salesChannelId,
    salesChannelCode: row.channelCode,
    languageCode: feed.languageCode,
    currencyCode: feed.currencyCode,
    priceListId: feed.priceListId ?? null,
    pricePresentation: feed.pricePresentation,
    taxCountry: feed.taxCountry ?? null,
    selectionRule: feed.selectionRule,
    schedule:
      feed.scheduleCron && feed.scheduleTimezone
        ? { cron: feed.scheduleCron, timezone: feed.scheduleTimezone }
        : null,
    enabled: feed.enabled,
    earlyRunOnChange: feed.earlyRunOnChange,
    waitingChange: waiting
      ? { since: waiting.since.toISOString(), runsAt: waiting.runsAt.toISOString(), by: waiting.by }
      : null,
    token: tokenView(feed, feeds, link),
    lastRun: row.lastRun ? toRunSummary(row.lastRun, counts) : null,
    nextRunAt: nextRunOf(feed)?.toISOString() ?? null,
    publishedArtefactId: feed.publishedArtefactId ?? null,
    publishedItemCount: row.publishedArtefact && !withheld ? row.publishedArtefact.itemCount : null,
    publishedAt: row.publishedArtefact ? row.publishedArtefact.producedAt.toISOString() : null,
    isRunning: feed.currentRunId != null,
    scheduleTooTightWarning: scheduleTooTight(feed),
    pinnedPriceBookWarning: row.pinnedPriceBookWarning,
    version: feed.version,
    createdAt: feed.createdAt.toISOString(),
    updatedAt: feed.updatedAt.toISOString(),
  };
  // Appended, so a shown answer keeps today's keys and order (SC-003).
  if (withheld) dto['countsWithheld'] = true;
  return dto;
}

function tokenView(
  feed: ProductFeed,
  feeds: Pick<ProductFeedService, 'publicUrlFor' | 'revealTokenFor'>,
  link: FeedLinkView,
): FeedDtoTokenView {
  const live = feed.tokenHash != null && feed.tokenRevokedAt == null;
  if (!live || !feed.tokenPrefix) {
    return {
      prefix: feed.tokenPrefix ?? null,
      rotatedAt: feed.tokenRotatedAt ? feed.tokenRotatedAt.toISOString() : null,
      revokedAt: feed.tokenRevokedAt ? feed.tokenRevokedAt.toISOString() : null,
      url: null,
      urlIsLive: false,
    };
  }

  // Spec 202 FR-105 — a restricted administrator gets the masked form, the same
  // wire shape as an early token, and nothing is decrypted for them.
  if (link === 'masked') {
    return {
      prefix: feed.tokenPrefix,
      rotatedAt: feed.tokenRotatedAt ? feed.tokenRotatedAt.toISOString() : null,
      revokedAt: feed.tokenRevokedAt ? feed.tokenRevokedAt.toISOString() : null,
      url: feeds.publicUrlFor(feed, `${feed.tokenPrefix}…`),
      urlIsLive: false,
    };
  }

  // The plaintext is recoverable now (it is stored encrypted at rest), so the
  // admin gets the real link — the one the operator has to paste into Merchant
  // Center, and re-paste every time a provider is reconfigured. Where it is
  // NOT recoverable — a token issued before the column existed, or no
  // encryption key on this deployment — the masked form is still the honest
  // answer, and `urlIsLive` is what tells the two apart.
  const plaintext = feeds.revealTokenFor(feed);
  return {
    prefix: feed.tokenPrefix,
    rotatedAt: feed.tokenRotatedAt ? feed.tokenRotatedAt.toISOString() : null,
    revokedAt: feed.tokenRevokedAt ? feed.tokenRevokedAt.toISOString() : null,
    url: feeds.publicUrlFor(feed, plaintext ?? `${feed.tokenPrefix}…`),
    urlIsLive: plaintext !== null,
  };
}

/**
 * A run's summary. Spec 202 FR-109 — `'withheld'` answers the three counts as `null` and appends
 * `countsWithheld: true`; `'shown'` is today's object, key for key.
 */
export function toRunSummary(run: FeedRun, counts: FeedCountsView): Record<string, unknown> {
  const withheld = counts === 'withheld';
  const dto: Record<string, unknown> = {
    id: run.id,
    status: run.status,
    trigger: run.trigger,
    startedAt: run.startedAt ? run.startedAt.toISOString() : null,
    finishedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
    emittedCount: withheld ? null : run.emittedCount,
    skippedCount: withheld ? null : run.skippedCount,
    warningCount: withheld ? null : run.warningCount,
    failureCode: run.failureCode ?? null,
    withdrawalReason: run.withdrawalReason ?? null,
  };
  if (withheld) dto['countsWithheld'] = true;
  return dto;
}

/**
 * A run in full. Spec 202 FR-109 — `'withheld'` also answers `consideredCount`, `issueOverflow`, the
 * file's `itemCount` and `byteSize` (its size grows with each item), and the detail of a
 * `skip_threshold_exceeded` failure (its text states two counts) as `null`.
 */
export function toRunDto(
  run: FeedRun,
  artefact: FeedArtefact | null,
  feed: ProductFeed,
  counts: FeedCountsView,
): Record<string, unknown> {
  const withheld = counts === 'withheld';
  const { countsWithheld: _marker, ...summary } = toRunSummary(run, counts);
  const dto: Record<string, unknown> = {
    ...summary,
    productFeedId: run.productFeedId,
    triggeredByAdminUserId: run.triggeredByAdminUserId ?? null,
    consideredCount: withheld ? null : run.consideredCount,
    durationMs: run.durationMs ?? null,
    failureDetail: withheld && run.failureCode === 'skip_threshold_exceeded' ? null : (run.failureDetail ?? null),
    skipReason: run.skipReason ?? null,
    issueOverflow: withheld ? null : run.issueOverflow,
    artefact: artefact
      ? {
          id: artefact.id,
          byteSize: withheld ? null : Number(artefact.byteSize),
          itemCount: withheld ? null : artefact.itemCount,
          contentType: artefact.contentType,
          producedAt: artefact.producedAt.toISOString(),
          isPublished: feed.publishedArtefactId === artefact.id,
        }
      : null,
    createdAt: run.createdAt.toISOString(),
  };
  if (withheld) dto['countsWithheld'] = true;
  return dto;
}

/**
 * True when the rolling average run duration exceeds half the schedule
 * interval. Only the two simplest cron shapes are measured — `*​/N` on minutes
 * and on hours — because those are what the presets produce; anything hand
 * written is left unwarned rather than guessed at.
 */
export function scheduleTooTight(feed: ProductFeed): boolean {
  if (!feed.scheduleCron || feed.avgRunDurationMs == null) return false;
  const intervalMs = approximateCronIntervalMs(feed.scheduleCron);
  if (intervalMs === null) return false;
  return feed.avgRunDurationMs > intervalMs / 2;
}

export function approximateCronIntervalMs(cron: string): number | null {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [minute, hour] = parts as [string, string, string, string, string];
  const everyMinutes = /^\*\/(\d+)$/.exec(minute);
  if (everyMinutes && hour === '*') return Number(everyMinutes[1]) * 60_000;
  const everyHours = /^\*\/(\d+)$/.exec(hour);
  if (everyHours) return Number(everyHours[1]) * 3_600_000;
  if (/^\d+$/.test(minute) && hour === '*') return 3_600_000;
  if (/^\d+$/.test(minute) && /^\d+$/.test(hour)) return 86_400_000;
  return null;
}
