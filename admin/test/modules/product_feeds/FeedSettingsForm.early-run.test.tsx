import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { shippedCoreBundle, shippedModuleBundle } from '../../helpers/core-bundle';
import type { ProductFeedDto, UpdateFeedBody } from '../../../../packages/modules/product_feeds/src/admin/api';

/**
 * Issue #439 — the switch that generates a feed before its schedule when a
 * product starts or stops being sellable, and the notice that a change waits.
 */

const get = vi.fn<() => Promise<{ data: ProductFeedDto }>>();
const update = vi.fn<(id: string, body: UpdateFeedBody) => Promise<{ data: ProductFeedDto }>>();

vi.mock('../../../../packages/modules/product_feeds/src/admin/api', async () => {
  const actual = await vi.importActual<typeof import('../../../../packages/modules/product_feeds/src/admin/api')>(
    '../../../../packages/modules/product_feeds/src/admin/api',
  );
  return {
    ...actual,
    productFeedsClient: {
      ...actual.productFeedsClient,
      get: () => get(),
      listRuns: () => Promise.resolve({ data: [] }),
      update: (id: string, body: UpdateFeedBody) => update(id, body),
      priceBookOptions: () => Promise.resolve({ data: [] }),
      previewSelection: () => Promise.resolve({ data: { matchedCount: 0, sample: [] } }),
    },
  };
});

const { FeedSettingsForm } = await import(
  '../../../../packages/modules/product_feeds/src/admin/components/FeedSettingsForm'
);

const { ProductFeedDetailPage } = await import(
  '../../../../packages/modules/product_feeds/src/admin/pages/ProductFeedDetailPage'
);

const FEEDS_EN = shippedModuleBundle('product_feeds', 'en').product_feeds!;
const BUNDLE = { ...shippedCoreBundle('en'), ...shippedModuleBundle('product_feeds', 'en') };

const FEED = {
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
  pricePresentation: 'net',
  taxCountry: null,
  selectionRule: { kind: 'all' },
  schedule: null,
  enabled: true,
  earlyRunOnChange: false,
  waitingChange: null,
  token: { prefix: '0fgh4wx9', rotatedAt: null, revokedAt: null, url: null, urlIsLive: false },
  lastRun: null,
  nextRunAt: null,
  publishedArtefactId: null,
  publishedItemCount: null,
  publishedAt: null,
  isRunning: false,
  scheduleTooTightWarning: false,
  pinnedPriceBookWarning: null,
  version: 1,
  createdAt: '2026-08-01T10:00:00.000Z',
  updatedAt: '2026-08-01T10:00:00.000Z',
} satisfies ProductFeedDto;

function renderForm(feed: ProductFeedDto = FEED): void {
  renderWithI18n(
    withSession(<FeedSettingsForm feed={feed} onSaved={vi.fn()} />, {
      session: adminSession({ permissions: ['*'] }),
      presence: modulePresence({ present: ['product_feeds', 'price_lists'] }),
    }),
    BUNDLE,
  );
}

const saveButton = (): HTMLElement => screen.getByRole('button', { name: FEEDS_EN['feeds.settings.save']! });
const earlySwitch = (): HTMLElement => screen.getByRole('checkbox', { name: FEEDS_EN['feeds.settings.earlyRun']! });

beforeEach(() => {
  update.mockReset().mockImplementation((_id, body) => Promise.resolve({ data: { ...FEED, ...body } as ProductFeedDto }));
});

describe('the switch for early runs (issue #439)', () => {
  it('is off, says what waits for the schedule, and is sent only when it changes', async () => {
    const user = userEvent.setup();
    renderForm();
    expect(earlySwitch()).not.toBeChecked();
    expect(earlySwitch()).toHaveAccessibleDescription(/category, attribute, price or stock waits for the schedule/);

    await user.click(saveButton());
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0]![1]).not.toHaveProperty('earlyRunOnChange');

    await user.click(earlySwitch());
    await user.click(saveButton());
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
    expect(update.mock.calls[1]![1]).toMatchObject({ earlyRunOnChange: true });
  });
});

describe('a change that waits (issue #439)', () => {
  const WAITING = { since: '2026-12-28T10:00:00.000Z', runsAt: '2026-12-28T11:00:00.000Z', by: 'early' as const };

  function renderPage(feed: Partial<ProductFeedDto>): void {
    get.mockResolvedValue({ data: { ...FEED, earlyRunOnChange: true, ...feed } });
    renderWithI18n(
      withSession(
        <MemoryRouter initialEntries={['/product-feeds/f1']}>
          <Routes>
            <Route path="/product-feeds/:feedId" element={<ProductFeedDetailPage />} />
          </Routes>
        </MemoryRouter>,
        { session: adminSession({ permissions: ['*'] }), presence: modulePresence({ present: ['product_feeds'] }) },
      ),
      BUNDLE,
    );
  }

  it('says when the feed is generated early at the earliest', async () => {
    renderPage({ waitingChange: WAITING });
    expect(await screen.findByText(/The feed is generated early, at .+ at the earliest\./)).toBeInTheDocument();
  });

  it('or that the scheduled run brings the change', async () => {
    renderPage({ waitingChange: { ...WAITING, by: 'scheduled' } });
    expect(await screen.findByText(/The scheduled run at .+ brings the change\./)).toBeInTheDocument();
  });

  it('says nothing when nothing waits, or while a run is going', async () => {
    renderPage({ waitingChange: WAITING, isRunning: true });
    expect(await screen.findByRole('heading', { name: FEED.name })).toBeInTheDocument();
    expect(screen.queryByText(/started or stopped being sellable/)).not.toBeInTheDocument();
  });
});
