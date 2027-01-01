import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { shippedCoreBundle, shippedModuleBundle } from '../../helpers/core-bundle';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import type { ProductFeedDto, UpdateFeedBody } from '../../../../packages/modules/product_feeds/src/admin/api';

/**
 * `specs/202-product-visibility-rules/` T175 (FR-110, D32; US5-47) — a restricted administrator is
 * refused feed generate and an edit that changes what the feed selects or prices. No control is
 * disabled beforehand (OP-27e); the server's refusal sentence is what the screen shows, on the
 * feed's *Generate now*, on the feed list's row action and on the settings form's save, never a
 * generic failure. The settings form sends a selection field only when the user changed it, so a
 * rename does not carry the rule and the price fields.
 */

const get = vi.fn();
const list = vi.fn();
const listRuns = vi.fn();
const generate = vi.fn();
const update = vi.fn<(id: string, body: UpdateFeedBody) => Promise<{ data: ProductFeedDto }>>();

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
      generate: (id: string) => generate(id),
      update: (id: string, body: UpdateFeedBody) => update(id, body),
      priceBookOptions: () => Promise.resolve({ data: [] }),
      previewSelection: () => Promise.resolve({ data: { matchedCount: 0, sample: [] } }),
    },
  };
});

const { ProductFeedDetailPage } = await import('../../../../packages/modules/product_feeds/src/admin/pages/ProductFeedDetailPage');
const { ProductFeedsListPage } = await import('../../../../packages/modules/product_feeds/src/admin/pages/ProductFeedsListPage');
const { FeedSettingsForm } = await import('../../../../packages/modules/product_feeds/src/admin/components/FeedSettingsForm');

const FEEDS_EN = shippedModuleBundle('product_feeds', 'en').product_feeds!;
const BUNDLE = { ...shippedCoreBundle('en'), ...shippedModuleBundle('product_feeds', 'en') };

const GENERATE_SENTENCE =
  'Your role has limited product visibility, so it cannot generate product feeds. Ask an administrator with full product visibility.';
const SELECTION_SENTENCE =
  'Your role has limited product visibility, so it cannot change which products or prices a product feed holds. Ask an administrator with full product visibility.';

async function refusal(code: string, message: string): Promise<Error> {
  const { ApiError } = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return new ApiError(403, {
    error: { code: 'FORBIDDEN', message, details: { reason: 'product_visibility_restricted', code }, requestId: 'r' },
  } as never) as Error;
}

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
  taxCountry: 'PL',
  selectionRule: { kind: 'all' },
  schedule: null,
  enabled: true,
  earlyRunOnChange: false,
  waitingChange: null,
  token: { prefix: '0fgh4wx9', rotatedAt: '2026-08-01T10:00:00.000Z', revokedAt: null, url: null, urlIsLive: false },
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
  countsWithheld: true,
};

const SESSION = {
  session: adminSession({ permissions: ['product_feeds:read', 'product_feeds:write'] }),
  presence: modulePresence({ present: ['product_feeds'] }),
};

function render(path: string, element: ReactElement, route: string): void {
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path={route} element={element} />
        </Routes>
      </MemoryRouter>,
      SESSION,
    ),
    BUNDLE,
  );
}

beforeEach(() => {
  get.mockReset().mockResolvedValue({ data: FEED });
  list.mockReset().mockResolvedValue({ data: [FEED] });
  listRuns.mockReset().mockResolvedValue({ data: [] });
  generate.mockReset();
  update.mockReset();
});

describe('restricted generate and selection edits in the Admin UI (spec 202 FR-110)', () => {
  it('the feed screen: Generate now is not disabled, and its refusal shows the server sentence', async () => {
    generate.mockRejectedValue(await refusal('product_visibility_restricted_product_feed_generate', GENERATE_SENTENCE));
    render('/product-feeds/f1', <ProductFeedDetailPage />, '/product-feeds/:feedId');
    const button = await screen.findByRole('button', { name: FEEDS_EN['feeds.action.generate']! });
    expect(button).toBeEnabled();
    await userEvent.setup().click(button);
    expect(await screen.findByText(GENERATE_SENTENCE)).toBeInTheDocument();
    expect(screen.queryByText(/FORBIDDEN/)).not.toBeInTheDocument();
  });

  it('the feed list: the row’s Generate now shows the refusal sentence, not a load failure', async () => {
    generate.mockRejectedValue(await refusal('product_visibility_restricted_product_feed_generate', GENERATE_SENTENCE));
    render('/product-feeds', <ProductFeedsListPage />, '/product-feeds');
    const buttons = await screen.findAllByRole('button', { name: FEEDS_EN['feeds.action.generate']! });
    expect(buttons[0]).toBeEnabled();
    await userEvent.setup().click(buttons[0]!);
    expect(await screen.findByText(GENERATE_SENTENCE)).toBeInTheDocument();
    expect(screen.queryByText(FEEDS_EN['feeds.loadFailed']!)).not.toBeInTheDocument();
  });

  it('the settings form: a refused save shows the server sentence', async () => {
    update.mockRejectedValue(await refusal('product_visibility_restricted_product_feed_selection_update', SELECTION_SENTENCE));
    renderWithI18n(withSession(<FeedSettingsForm feed={FEED} onSaved={vi.fn()} />, SESSION), BUNDLE);
    await userEvent.setup().selectOptions(screen.getByLabelText(FEEDS_EN['feeds.settings.presentation']!), 'net');
    await userEvent.setup().click(screen.getByRole('button', { name: FEEDS_EN['feeds.settings.save']! }));
    expect(await screen.findByText(SELECTION_SENTENCE)).toBeInTheDocument();
    expect(screen.queryByText(/FORBIDDEN/)).not.toBeInTheDocument();
  });

  it('the settings form: a rename sends no selection field', async () => {
    update.mockImplementation((_id, body) => Promise.resolve({ data: { ...FEED, ...body } as ProductFeedDto }));
    renderWithI18n(withSession(<FeedSettingsForm feed={FEED} onSaved={vi.fn()} />, SESSION), BUNDLE);
    const name = screen.getByLabelText(FEEDS_EN['feeds.create.name']!);
    await userEvent.setup().clear(name);
    await userEvent.setup().type(name, 'Renamed');
    await userEvent.setup().click(screen.getByRole('button', { name: FEEDS_EN['feeds.settings.save']! }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    const body = update.mock.calls[0]![1];
    expect(body).toMatchObject({ name: 'Renamed' });
    for (const field of ['selectionRule', 'pricePresentation', 'taxCountry', 'priceListId']) {
      expect(body, field).not.toHaveProperty(field);
    }
  });

  it('the settings form: a changed price presentation sends it, with the tax country it needs', async () => {
    update.mockImplementation((_id, body) => Promise.resolve({ data: { ...FEED, ...body } as ProductFeedDto }));
    renderWithI18n(withSession(<FeedSettingsForm feed={FEED} onSaved={vi.fn()} />, SESSION), BUNDLE);
    await userEvent.setup().selectOptions(screen.getByLabelText(FEEDS_EN['feeds.settings.presentation']!), 'net');
    await userEvent.setup().click(screen.getByRole('button', { name: FEEDS_EN['feeds.settings.save']! }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    const body = update.mock.calls[0]![1];
    expect(body).toMatchObject({ pricePresentation: 'net', taxCountry: null });
    expect(body).not.toHaveProperty('selectionRule');
  });
});
