import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { shippedCoreBundle, shippedModuleBundle } from '../../helpers/core-bundle';
import { adminSession, withSession } from '../../helpers/render-with-session';
import { installOffsetParentShim } from '../../helpers/layout-shim';
import { setMobileViewport } from '../../setup';

/**
 * Issue #1664 (UX audit SALES-24, #1500) — the promotions list read the whole
 * array into a plain table, with an Edit, a Statistics and a red Delete button
 * on every row, and English built in code ("10% off cart", "Free delivery") and
 * raw codes (`percentage_off_cart`) in its cells. It is the kit `ListPage` now,
 * server-paged through the endpoint's `page` / `pageSize`.
 */
installOffsetParentShim();

const api = vi.hoisted(() => ({ get: vi.fn(), delete: vi.fn() }));
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...a: unknown[]) => api.get(...a),
      post: vi.fn(),
      put: vi.fn(),
      patch: vi.fn(),
      delete: (...a: unknown[]) => api.delete(...a),
    },
  };
});

const { PromotionsPage } = await import('../../../../packages/modules/promotions/src/admin/pages/PromotionsPage');

const BUNDLE = { ...shippedCoreBundle('en'), ...shippedModuleBundle('promotions', 'en') };
const core = BUNDLE.core!;
const promo = BUNDLE.promotions!;

const fill = (template: string, values: Record<string, string | number>): string =>
  Object.entries(values).reduce((text, [key, value]) => text.replaceAll(`{${key}}`, String(value)), template);

const promotion = (n: number, overrides: Record<string, unknown> = {}) => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  code: null,
  name: `Promo ${n}`,
  kind: null,
  value: null,
  currency: null,
  minCartSubtotal: null,
  validFrom: null,
  validUntil: null,
  criteria: [],
  isActive: true,
  status: 'active',
  createdAt: '2026-11-01T10:00:00.000Z',
  action: { type: 'percentage_off_cart', percent: 10 },
  ...overrides,
});

function answer(rows: ReturnType<typeof promotion>[], total = rows.length): void {
  api.get.mockImplementation(async (path: string) => {
    if (path === '/api/v1/admin/promotions/time-zone') return { data: { timeZone: 'America/New_York' } };
    const query = new URLSearchParams(path.split('?')[1] ?? '');
    return {
      data: rows,
      meta: { page: Number(query.get('page')), pageSize: Number(query.get('pageSize')), total },
    };
  });
}

const listCalls = (): URLSearchParams[] =>
  api.get.mock.calls
    .map((c) => c[0] as string)
    .filter((p) => p.startsWith('/api/v1/admin/promotions?'))
    .map((p) => new URLSearchParams(p.split('?')[1] ?? ''));

function render(permissions: string[] = ['*']): void {
  renderWithI18n(
    withSession(
      <MemoryRouter>
        <PromotionsPage />
      </MemoryRouter>,
      { session: adminSession({ permissions }) },
    ),
    BUNDLE,
  );
}

beforeEach(() => {
  setMobileViewport(false);
  api.get.mockReset();
  api.delete.mockReset();
});
afterEach(() => cleanup());

describe('PromotionsPage (issue #1664)', () => {
  it('asks the endpoint for one page and draws the kit pager over its total', async () => {
    answer([promotion(1), promotion(2)], 45);
    render();
    expect(await screen.findByText('Showing 1–20 of 45')).toBeInTheDocument();
    expect(listCalls()[0]!.get('page')).toBe('1');
    expect(listCalls()[0]!.get('pageSize')).toBe('20');
    expect(screen.getByRole('status')).toHaveTextContent(fill(promo['list.count']!, { count: 45 }));
    await userEvent.click(screen.getByRole('button', { name: core['common.pagination.next']! }));
    await waitFor(() => expect(listCalls().at(-1)!.get('page')).toBe('2'));
  });

  it('says that the dates cannot be shown when the time zone did not come, and asks again on Retry', async () => {
    answer([promotion(1, { validFrom: '2026-11-02T10:00:00.000Z' })]);
    const served = api.get.getMockImplementation()!;
    api.get.mockImplementation((path: string) =>
      path.endsWith('/time-zone') ? Promise.reject(new Error('network')) : served(path),
    );
    render();
    const notice = (await screen.findByText(promo['list.zoneFailed']!)).parentElement!;
    expect(screen.getByText('Promo 1')).toBeInTheDocument();
    api.get.mockImplementation(served);
    await userEvent.click(within(notice).getByRole('button', { name: core['common.action.retry']! }));
    expect(await screen.findByText(/Nov 2, 2026/)).toBeInTheDocument();
    expect(screen.queryByText(promo['list.zoneFailed']!)).toBeNull();
  });

  it('says what a promotion does in the admin language, never as a code', async () => {
    answer([
      promotion(1),
      promotion(2, { action: { type: 'free_delivery' } }),
      promotion(3, {
        action: null,
        kind: 'percentage_off',
        value: 15,
        criteria: [
          { type: 'attribute', attributeKey: 'brand', op: 'in', values: ['Acme', 'Bolt'] },
          { type: 'category', categoryIds: ['00000000-0000-4000-8000-0000000000c1'] },
        ],
      }),
    ]);
    render();
    await screen.findByText('Promo 1');
    expect(screen.queryByText('percentage_off_cart')).toBeNull();
    expect(screen.queryByText(/off cart/)).toBeNull();
    expect(screen.getAllByText(promo['action.percentage_off_cart']!)).toHaveLength(1);
    expect(screen.getByText(promo['action.free_delivery']!)).toBeInTheDocument();
    expect(screen.getByText(promo['list.kind.percentage_off']!)).toBeInTheDocument();
    expect(screen.getByText('10%')).toBeInTheDocument();
    expect(screen.getByText('15%')).toBeInTheDocument();
    // Every criterion kind is drawn, not only the attribute one.
    expect(
      screen.getByText(
        `${fill(promo['list.criterion.attribute']!, { attribute: 'brand', op: promo['list.criterion.op.in']!, values: 'Acme, Bolt' })}; ${fill(promo['list.criterion.category']!, { count: 1 })}`,
      ),
    ).toBeInTheDocument();
  });

  it('says in a few words what each newer action gives', async () => {
    const product = '00000000-0000-4000-8000-0000000000a1';
    const currency = 'PLN';
    answer([
      promotion(1, { action: { type: 'buy_x_get_y_free', buyQuantity: 2, freeQuantity: 1, target: 'cheapest' } }),
      promotion(2, { action: { type: 'spend_x_percent_off', spendStep: 100, percent: 5, currency } }),
      promotion(3, { action: { type: 'spend_x_amount_off', spendStep: 100, amount: 20, currency } }),
      promotion(4, { action: { type: 'every_nth_product_percent_off', nth: 3, percent: 50 } }),
      promotion(5, { action: { type: 'buy_x_units_y_free', productId: product, buyUnits: 5, freeUnits: 1 } }),
      promotion(6, { action: { type: 'buy_x_units_percent_off', productId: product, buyUnits: 5, percent: 10 } }),
      promotion(7, { action: { type: 'buy_x_units_amount_off', productId: product, buyUnits: 5, amount: 20, currency } }),
    ]);
    render();
    const row = async (n: number): Promise<HTMLElement> => (await screen.findByRole('link', { name: `Promo ${n}` })).closest('tr')!;
    const words: Array<[string, Record<string, string | number>]> = [
      ['buy_x_get_y_free', { buy: 2, free: 1 }],
      ['spend_x_percent_off', { discount: '5%', step: 'PLN 100.00' }],
      ['spend_x_amount_off', { discount: 'PLN 20.00', step: 'PLN 100.00' }],
      ['every_nth_product_percent_off', { discount: '50%', nth: 3 }],
      ['buy_x_units_y_free', { buy: 5, free: 1 }],
      ['buy_x_units_percent_off', { discount: '10%', buy: 5 }],
      ['buy_x_units_amount_off', { discount: 'PLN 20.00', buy: 5 }],
    ];
    for (const [index, [type, values]] of words.entries()) {
      expect(await row(index + 1)).toHaveTextContent(fill(promo[`list.value.${type}`]!, values));
    }
  });

  it('puts New promotion in the header, the name as the link, and Delete last in the row menu, confirmed', async () => {
    answer([promotion(1)]);
    api.delete.mockResolvedValue(undefined);
    render();
    const header = screen.getByRole('heading', { level: 1, name: core['promotions.page.title']! }).closest('header')!;
    expect(within(header).getByRole('link', { name: promo['list.new']! })).toHaveAttribute('href', '/promotions/new');
    expect(await screen.findByRole('link', { name: 'Promo 1' })).toHaveAttribute(
      'href',
      '/promotions/00000000-0000-4000-8000-000000000001',
    );
    expect(screen.queryByRole('button', { name: core['promotions.action.delete']! })).toBeNull();

    fireEvent.pointerDown(screen.getByRole('button', { name: fill(promo['list.rowMenu.label']!, { name: 'Promo 1' }) }), {
      button: 0,
      ctrlKey: false,
    });
    const menu = await screen.findByRole('menu');
    const items = within(menu).getAllByRole('menuitem');
    expect(items.at(-1)).toHaveTextContent(core['promotions.action.delete']!);
    await userEvent.click(items.at(-1)!);
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: core['common.action.delete']! }));
    await waitFor(() =>
      expect(api.delete).toHaveBeenCalledWith('/api/v1/admin/promotions/00000000-0000-4000-8000-000000000001'),
    );
  });

  it('offers neither New promotion nor Delete to a reader', async () => {
    answer([promotion(1)]);
    render(['promotions:read']);
    expect(await screen.findByText('Promo 1')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: promo['list.new']! })).toBeNull();
    // The promotion itself opens for a reader too, read-only.
    expect(screen.getByRole('link', { name: 'Promo 1' })).toHaveAttribute('href', expect.stringMatching(/^\/promotions\//));
  });

  it('shows the empty state for no promotions, and a translated error with Retry', async () => {
    answer([]);
    render();
    expect(await screen.findByText(promo['list.emptyTitle']!)).toBeInTheDocument();
    cleanup();
    api.get.mockReset();
    api.get.mockRejectedValue(new Error('network'));
    render();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(core['common.list.loadError']!);
    answer([promotion(1)]);
    await userEvent.click(within(alert).getByRole('button', { name: core['common.action.retry']! }));
    expect(await screen.findByText('Promo 1')).toBeInTheDocument();
  });

  // Issue #3990 — *Active: yes* stood beside a promotion that had ended and beside one still to start.
  it.each([false, true])('says where each promotion stands, on a phone too (mobile: %s)', async (mobile) => {
    setMobileViewport(mobile);
    const statuses = ['scheduled', 'active', 'used_up', 'ended', 'off'];
    answer(statuses.map((status, n) => promotion(n + 1, { status })));
    render();
    await screen.findByText('Promo 5');
    const filter = screen.getByRole('combobox', { name: promo['list.status.label']! });
    for (const status of statuses) {
      const shown = screen.getAllByText(promo[`list.status.${status}`]!).filter((node) => !filter.contains(node));
      expect(shown, status).toHaveLength(1);
    }
  });

  it('filters by status from the first page, and offers a way out of an empty answer', async () => {
    answer([promotion(1)], 45);
    render();
    await userEvent.click(await screen.findByRole('button', { name: core['common.pagination.next']! }));
    await waitFor(() => expect(listCalls().at(-1)!.get('page')).toBe('2'));
    answer([]);
    const filter = screen.getByRole('combobox', { name: promo['list.status.label']! });
    await userEvent.selectOptions(filter, 'ended');
    await waitFor(() => expect(listCalls().at(-1)!.toString()).toBe('page=1&pageSize=20&status=ended'));
    await waitFor(() => expect(screen.queryByText('Promo 1')).toBeNull());
    expect(screen.queryByText(promo['list.emptyTitle']!)).toBeNull();
    answer([promotion(2)]);
    await userEvent.selectOptions(filter, '');
    expect(await screen.findByText('Promo 2')).toBeInTheDocument();
    expect(listCalls().at(-1)!.has('status')).toBe(false);
  });

  it('writes the dates in the named zone, and a dash for a promotion without any', async () => {
    answer([promotion(1, { validFrom: '2026-07-01T04:00:00.000Z' }), promotion(2)]);
    render();
    expect(await screen.findByText(/Jul 1, 2026, 12:00\sAM → —/)).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /\(America\/New_York\)$/ })).toBeInTheDocument();
    expect(screen.queryByText('— → —', { exact: false })).toBeNull();
  });
});
