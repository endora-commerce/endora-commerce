import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { shippedCoreBundle, shippedModuleBundle } from '../../helpers/core-bundle';
import type { ProductFeedDto, UpdateFeedBody } from '../../../../packages/modules/product_feeds/src/admin/api';

/**
 * Issue #3808 — a feed stored with a condition that holds more values than it reads: the rest of the
 * settings can be saved around it, the feed cannot be switched on before the operator decides.
 */

const update = vi.fn<(id: string, body: UpdateFeedBody) => Promise<{ data: ProductFeedDto }>>();

vi.mock('../../../../packages/modules/product_feeds/src/admin/api', async () => {
  const actual = await vi.importActual<typeof import('../../../../packages/modules/product_feeds/src/admin/api')>(
    '../../../../packages/modules/product_feeds/src/admin/api',
  );
  return {
    ...actual,
    productFeedsClient: {
      ...actual.productFeedsClient,
      update: (id: string, body: UpdateFeedBody) => update(id, body),
      priceBookOptions: () => Promise.resolve({ data: [] }),
      previewSelection: () => Promise.resolve({ data: { matchedCount: 0, sample: [] } }),
    },
  };
});

const { FeedSettingsForm } = await import(
  '../../../../packages/modules/product_feeds/src/admin/components/FeedSettingsForm'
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
  schedule: { cron: '0 0 * 13 *', timezone: 'UTC' },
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
const WRONG: ProductFeedDto = {
  ...FEED,
  enabled: false,
  schedule: null,
  selectionRule: { kind: 'condition', field: { kind: 'builtin', key: 'price' }, op: 'gte', values: [10, 5] },
};

describe('FeedSettingsForm: a stored condition with too many values', () => {
  beforeEach(() => {
    update.mockReset();
    update.mockImplementation((_id, body) => Promise.resolve({ data: { ...WRONG, ...body } as ProductFeedDto }));
  });

  it('saves the rest and does not send the condition', async () => {
    renderForm(WRONG);
    await userEvent.click(saveButton());
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0]![1]).not.toHaveProperty('selectionRule');
  });

  it('switches the feed on only after the decision', async () => {
    renderForm(WRONG);
    await userEvent.click(screen.getAllByRole('checkbox')[0]!);
    await userEvent.click(saveButton());
    expect(update).not.toHaveBeenCalled();
    expect(screen.getByText('Correct the highlighted condition before you save.')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Use 10.50' }));
    await userEvent.click(saveButton());
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0]![1]).toMatchObject({ enabled: true, selectionRule: { values: [10.5] } });
  });
});
