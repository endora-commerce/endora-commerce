import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { shippedCoreBundle, shippedModuleBundle } from '../../helpers/core-bundle';
import type { ProductFeedDto, UpdateFeedBody } from '../../../../packages/modules/product_feeds/src/admin/api';

/**
 * Issue #3271 — a feed stored with a schedule that can never run still loads
 * and saves: the settings tab says the schedule is not valid without blocking
 * the rest of the form, and does not send the stored schedule back, which the
 * API now refuses. A refusal of the schedule lands on the schedule field.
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
const cronInput = (): HTMLElement => screen.getByLabelText(FEEDS_EN['feeds.schedule.custom']!);

describe('FeedSettingsForm — a stored schedule that can never run (issue #3271)', () => {
  beforeEach(() => {
    update.mockReset();
    update.mockImplementation((_id, body) => Promise.resolve({ data: { ...FEED, ...body } as ProductFeedDto }));
  });

  it('says on load that the schedule is not valid, and which field', () => {
    renderForm();
    expect(cronInput()).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('The month must be between 1 and 12.')).toBeTruthy();
    expect(screen.getByText(FEEDS_EN['feeds.schedule.storedInvalid']!)).toBeTruthy();
  });

  it('says a stored schedule with a repeated value stopped running, and still saves the rest (issue #2950)', async () => {
    renderForm({ ...FEED, schedule: { cron: '0,0 3 * * *', timezone: 'UTC' } });
    expect(cronInput()).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(FEEDS_EN['errors.PRODUCT_FEED_SCHEDULE_INVALID.minute_value_repeated']!)).toBeTruthy();
    expect(screen.getByText(FEEDS_EN['feeds.schedule.storedRepeated']!)).toBeTruthy();
    const name = screen.getByLabelText(FEEDS_EN['feeds.create.name']!);
    await userEvent.clear(name);
    await userEvent.type(name, 'Renamed');
    await userEvent.click(saveButton());
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0]![1]).not.toHaveProperty('schedule');
  });

  it('saves the rest of the form without sending the stored schedule back', async () => {
    renderForm();
    const name = screen.getByLabelText(FEEDS_EN['feeds.create.name']!);
    await userEvent.clear(name);
    await userEvent.type(name, 'Renamed');
    expect(saveButton()).toBeEnabled();
    await userEvent.click(saveButton());
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0]![1]).toMatchObject({ name: 'Renamed' });
    expect(update.mock.calls[0]![1]).not.toHaveProperty('schedule');
  });

  it('sends a schedule the operator changed', async () => {
    renderForm();
    await userEvent.clear(cronInput());
    await userEvent.type(cronInput(), '0 0 * 12 *');
    await userEvent.tab();
    await userEvent.click(saveButton());
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0]![1]).toMatchObject({ schedule: { cron: '0 0 * 12 *', timezone: 'UTC' } });
  });

  it('puts a refusal of the schedule on the schedule field, not in the save bar', async () => {
    update.mockRejectedValue(
      new ApiError(400, {
        error: {
          code: 'PRODUCT_FEED_SCHEDULE_INVALID',
          message: 'The hour must be between 0 and 23.',
          details: { field: 'schedule.cron', code: 'hour_out_of_range', cronField: 'hour' },
        },
      }),
    );
    renderForm({ ...FEED, schedule: null });
    await userEvent.selectOptions(screen.getByLabelText(FEEDS_EN['feeds.schedule.preset']!), 'daily');
    await userEvent.click(saveButton());
    const schedule = screen.getByRole('region', { name: FEEDS_EN['feeds.settings.schedule']! });
    expect(await within(schedule).findByRole('alert')).toHaveTextContent('The hour must be between 0 and 23.');
    expect(screen.getAllByText('The hour must be between 0 and 23.')).toHaveLength(1);
  });
});
