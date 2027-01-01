import { describe, expect, it, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import type { ProductFeedDto } from '../../../../packages/modules/product_feeds/src/admin/api';

/**
 * **The screen is `@endora-commerce/mod-product-feeds`' since feature 091's
 * Phase 4 (the plan's batch 7), so its session hooks are the kit's.** This file
 * used to replace `@/lib/auth` and `@/lib/module-presence`; both are re-export
 * shims now, and the module the screen names is
 * `@endora-commerce/admin-kit/lib`, so a mock at either old path is a no-op the
 * screen never sees. The real providers are seeded instead
 * (`helpers/render-with-session.tsx`), which is the better test anyway — a gate
 * asserted against a stub of the predicate asserts that the stub was consulted.
 *
 * `['*']` and a projection naming this module are right here because this
 * file's subject is the **layout**, not either gate; the gates are driven on
 * their own in `product-feeds.module-owned-surface.test.tsx`.
 */

/**
 * The feed list hand-rolled its surfaces (`rounded-lg border p-8`) instead of
 * reaching for `.b2b-card` / `.b2b-empty`, so it read as a different product
 * from every neighbouring page. These assertions pin the shared classes and
 * the token-driven warning colour.
 */

const list = vi.fn();

vi.mock('../../../../packages/modules/product_feeds/src/admin/api', async () => {
  const actual = await vi.importActual<
    typeof import('../../../../packages/modules/product_feeds/src/admin/api')
  >('../../../../packages/modules/product_feeds/src/admin/api');
  return {
    ...actual,
    productFeedsClient: {
      ...actual.productFeedsClient,
      list: (): Promise<{ data: ProductFeedDto[] }> => list(),
      artefactUrl: (id: string): string => `/artefact/${id}`,
    },
  };
});

const bundle = passthroughBundle('product_feeds', [
  'page.title',
  'page.subtitle',
  'page.templates',
  'page.newFeed',
  'feeds.empty.title',
  'feeds.empty.subtitle',
  'feeds.table.status',
  'feeds.table.name',
  'feeds.table.channel',
  'feeds.table.template',
  'feeds.table.lastRun',
  'feeds.table.items',
  'feeds.table.nextRun',
  'feeds.table.never',
  'feeds.table.manualOnly',
  'feeds.table.scheduleNotValid',
  'feeds.table.scheduleTooTight',
  'feeds.action.generate',
  'feeds.action.open',
  'feeds.action.download',
  'feeds.action.delete',
  'permission.needWrite',
]);

const { ProductFeedsListPage } = await import(
  '../../../../packages/modules/product_feeds/src/admin/pages/ProductFeedsListPage'
);

function feed(over: Partial<ProductFeedDto> = {}): ProductFeedDto {
  return {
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
    token: { status: 'active' },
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
    ...over,
  } as ProductFeedDto;
}

function renderPage(): void {
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/product-feeds']}>
        <ProductFeedsListPage />
      </MemoryRouter>,
      {
        session: adminSession({ permissions: ['*'] }),
        presence: modulePresence({ present: ['product_feeds'] }),
      },
    ),
    bundle,
  );
}

describe('ProductFeedsListPage — design-system alignment', () => {
  beforeEach(() => {
    list.mockReset();
  });

  it('renders the empty state through the shared .b2b-empty block', async () => {
    list.mockResolvedValue({ data: [] });
    renderPage();
    await waitFor(() => expect(screen.getByText('feeds.empty.title')).toBeTruthy());
    const empty = document.querySelector('.b2b-empty');
    expect(empty).not.toBeNull();
    expect(empty?.querySelector('.b2b-empty__icon')).not.toBeNull();
    expect(empty?.querySelector('.b2b-empty__title')?.textContent).toBe('feeds.empty.title');
    expect(empty?.querySelector('.b2b-empty__sub')?.textContent).toBe('feeds.empty.subtitle');
  });

  // Issue #3486 — the row must not promise a run of a schedule BullMQ refuses.
  it('says that a stored schedule is not valid instead of naming a next run', async () => {
    const schedule = (cron: string) => ({ cron, timezone: 'Europe/Warsaw' });
    const nextRunAt = '2026-12-28T02:00:00.000Z';
    list.mockResolvedValue({
      data: [feed({ schedule: schedule('0,0 3 * * *'), nextRunAt }), feed({ id: 'f2', name: 'Meta', schedule: schedule('0 3 * * *'), nextRunAt })],
    });
    renderPage();
    const rowOf = async (name: string) => (await screen.findByText(name)).closest('tr')!;
    expect((await rowOf('Google Shopping')).textContent).toContain('feeds.table.scheduleNotValid');
    expect((await rowOf('Google Shopping')).textContent).not.toContain('2026');
    expect((await rowOf('Meta')).textContent).toContain('2026');
    expect((await rowOf('Meta')).textContent).not.toContain('feeds.table.scheduleNotValid');
  });

  it('renders the loading placeholder on a card surface rather than a bare border', async () => {
    list.mockReturnValue(new Promise(() => undefined));
    renderPage();
    await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).not.toBeNull());
    const busy = document.querySelector('[aria-busy="true"]') as HTMLElement;
    // The kit Card since #1492 (CAT-17); since #1749 the kit ListPage's skeleton,
    // with the loading announced through the list's count region.
    expect(busy.matches('.rounded-lg.border.bg-card')).toBe(true);
    expect(busy.className).not.toMatch(/\bb2b-/);
    expect(busy.querySelector('[data-testid="list-page-skeleton"]')).not.toBeNull();
    expect(screen.getAllByRole('status').some((region) => /common\.state\.loading/.test(region.textContent ?? ''))).toBe(true);
  });

  it('puts the feed table on the same card surface every other admin list uses', async () => {
    list.mockResolvedValue({ data: [feed()] });
    renderPage();
    const table = await waitFor(() => {
      const found = document.querySelector('table');
      expect(found).not.toBeNull();
      return found!;
    });

    // Orders, Customers, Returns and the rest all render their table inside
    // `<Card><CardContent>`. This one sat bare on the page background, which is
    // the whole reason it read as a different product.
    const card = table.closest('.rounded-lg.border.bg-card');
    expect(card).not.toBeNull();
  });

  it('keeps the empty state on that same card surface', async () => {
    list.mockResolvedValue({ data: [] });
    renderPage();
    await waitFor(() => expect(screen.getByText('feeds.empty.title')).toBeTruthy());
    const empty = document.querySelector('.b2b-empty');
    expect(empty?.closest('.rounded-lg.border.bg-card')).not.toBeNull();
  });

  it('colours the too-tight schedule warning from the --warn token', async () => {
    list.mockResolvedValue({ data: [feed({ scheduleTooTightWarning: true })] });
    renderPage();
    const warning = await screen.findByText('feeds.table.scheduleTooTight');
    expect(warning.className).not.toMatch(/text-amber-\d{3}/);
    // A token utility since #1492 (CAT-17), not an inline style.
    expect(warning.className).toContain('text-[var(--warn)]');
    expect(warning.getAttribute('style')).toBeNull();
  });
});
