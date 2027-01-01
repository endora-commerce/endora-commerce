import type { ReactElement } from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { shippedCoreBundle, shippedModuleBundle } from '../../helpers/core-bundle';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { expectNoAxeViolations } from '../../helpers/axe';
import type { FeedRunDetail, ProductFeedDto } from '../../../../packages/modules/product_feeds/src/admin/api';

/**
 * `specs/202-product-visibility-rules/` T165 (FR-109, D31; US5-41) — a count withheld from a restricted
 * administrator is shown as "—" with an explanation, never as `0`: the run detail's count tiles (with
 * a visible note), the feed's runs table and the feed list's published-items column; the overflow
 * notice is not shown when `issueOverflow` is withheld.
 */

const get = vi.fn();
const list = vi.fn();
const listRuns = vi.fn();
const getRun = vi.fn();
const listRunIssues = vi.fn();

vi.mock('../../../../packages/modules/product_feeds/src/admin/api', async () => {
  const actual = await vi.importActual<typeof import('../../../../packages/modules/product_feeds/src/admin/api')>(
    '../../../../packages/modules/product_feeds/src/admin/api',
  );
  return {
    ...actual,
    productFeedsClient: {
      ...actual.productFeedsClient,
      get: (id: string) => get(id),
      list: () => list(),
      listRuns: (id: string) => listRuns(id),
      getRun: (id: string, runId: string) => getRun(id, runId),
      listRunIssues: (id: string, runId: string) => listRunIssues(id, runId),
      artefactUrl: (id: string): string => `/artefact/${id}`,
    },
  };
});

const { FeedRunDetailPage } = await import('../../../../packages/modules/product_feeds/src/admin/pages/FeedRunDetailPage');
const { ProductFeedDetailPage } = await import('../../../../packages/modules/product_feeds/src/admin/pages/ProductFeedDetailPage');
const { ProductFeedsListPage } = await import('../../../../packages/modules/product_feeds/src/admin/pages/ProductFeedsListPage');

const FEEDS_EN = shippedModuleBundle('product_feeds', 'en').product_feeds!;
const BUNDLE = { ...shippedCoreBundle('en'), ...shippedModuleBundle('product_feeds', 'en') };

const SUMMARY = {
  id: 'r1',
  status: 'completed_with_warnings',
  trigger: 'manual',
  startedAt: '2026-12-14T08:00:00.000Z',
  finishedAt: '2026-12-14T08:01:00.000Z',
  emittedCount: null,
  skippedCount: null,
  warningCount: null,
  failureCode: null,
  withdrawalReason: null,
  countsWithheld: true,
};

const RUN: FeedRunDetail = {
  ...(SUMMARY as unknown as FeedRunDetail),
  productFeedId: 'f1',
  triggeredByAdminUserId: null,
  consideredCount: null,
  durationMs: 60_000,
  failureDetail: null,
  skipReason: null,
  issueOverflow: null,
  artefact: null,
  createdAt: '2026-12-14T08:00:00.000Z',
  countsWithheld: true,
};

const FEED: ProductFeedDto = {
  id: 'f1',
  name: 'Google Shopping',
  slug: 'google-shopping',
  feedTemplateId: 't1',
  feedTemplateName: 'Google',
  salesChannelId: 'sc1',
  salesChannelCode: 'web',
  languageCode: 'pl',
  currencyCode: 'PLN',
  priceListId: null,
  pricePresentation: 'gross',
  taxCountry: null,
  selectionRule: { kind: 'all' },
  schedule: null,
  enabled: true,
  earlyRunOnChange: false,
  waitingChange: null,
  token: { prefix: '0fgh4wx9', rotatedAt: '2026-08-01T10:00:00.000Z', revokedAt: null, url: null, urlIsLive: false },
  lastRun: SUMMARY as unknown as ProductFeedDto['lastRun'],
  nextRunAt: null,
  publishedArtefactId: 'a1',
  publishedItemCount: null,
  publishedAt: '2026-12-14T08:01:00.000Z',
  isRunning: false,
  scheduleTooTightWarning: false,
  pinnedPriceBookWarning: null,
  version: 1,
  createdAt: '2026-08-01T10:00:00.000Z',
  updatedAt: '2026-08-01T10:00:00.000Z',
  countsWithheld: true,
};

function render(path: string, element: ReactElement, route: string): ReturnType<typeof renderWithI18n> {
  return renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path={route} element={element} />
        </Routes>
      </MemoryRouter>,
      {
        session: adminSession({ permissions: ['product_feeds:read'] }),
        presence: modulePresence({ present: ['product_feeds'] }),
      },
    ),
    BUNDLE,
  );
}

beforeEach(() => {
  get.mockReset().mockResolvedValue({ data: FEED });
  list.mockReset().mockResolvedValue({ data: [FEED] });
  listRuns.mockReset().mockResolvedValue({ data: [RUN] });
  getRun.mockReset().mockResolvedValue({ data: RUN });
  listRunIssues.mockReset().mockResolvedValue({ data: [{ id: 'i1', severity: 'warning', reason: 'missing_image', productId: null, variantId: null, sku: null, outputName: null, detail: null }] });
});

describe('withheld run counts in the Admin UI (spec 202 FR-109)', () => {
  it('the run detail shows each withheld count as "—" with its label, a visible note, and never 0', async () => {
    const { container } = render('/product-feeds/f1/runs/r1', <FeedRunDetailPage />, '/product-feeds/:feedId/runs/:runId');
    expect(await screen.findByText(FEEDS_EN['runs.counts.withheldNote']!)).toBeInTheDocument();
    for (const key of ['runs.counts.considered', 'runs.counts.emitted', 'runs.counts.skipped', 'runs.counts.warnings']) {
      const tile = screen.getByText(FEEDS_EN[key]!, { selector: 'p.text-xs' }).parentElement!;
      expect(within(tile).getByText('—')).toBeInTheDocument();
      expect(within(tile).getByText(FEEDS_EN['runs.counts.withheld']!)).toBeInTheDocument();
      expect(tile.textContent).not.toMatch(/\b0\b/);
    }
    expect(screen.queryByText(FEEDS_EN['runs.issues.overflow']!.split('{')[0]!.trim(), { exact: false })).not.toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it('the feed’s runs table shows "—", not 0', async () => {
    render('/product-feeds/f1', <ProductFeedDetailPage />, '/product-feeds/:feedId');
    const tablist = await screen.findByRole('tablist');
    await userEvent.setup().click(within(tablist).getAllByRole('tab')[1]!);
    const panel = screen.getByRole('tabpanel');
    await within(panel).findAllByText(FEEDS_EN['runs.counts.withheld']!);
    expect(within(panel).getAllByText('—').length).toBeGreaterThanOrEqual(1);
    for (const cell of within(panel).getAllByRole('cell')) expect(cell.textContent?.trim()).not.toBe('0');
  });

  it('the feed list’s published items column shows "—" with the explanation', async () => {
    render('/product-feeds', <ProductFeedsListPage />, '/product-feeds');
    expect((await screen.findAllByText(FEEDS_EN['runs.counts.withheld']!)).length).toBeGreaterThanOrEqual(1);
  });
});
