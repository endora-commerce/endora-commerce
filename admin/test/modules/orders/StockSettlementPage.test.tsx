import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { StockSettlementSchema, type StockSettlement, type StockSettlementItem } from '@endora-commerce/contracts';
import { ApiError, formatDateTime } from '@endora-commerce/admin-kit/lib';
import { BreadcrumbTrailContext, type PageCrumbTrail } from '@endora-commerce/admin-kit/components';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { shippedCoreBundle } from '../../helpers/core-bundle';
import en from '../../../../packages/modules/orders/i18n/en.json';
import pl from '../../../../packages/modules/orders/i18n/pl.json';

/**
 * Issue #3898, part 3 — the screen that settles the stock of orders sent before the 0.118.0
 * upgrade: preparing a preview, its totals and the returns sentence, the lines filtered by outcome
 * and reason, the operator's confirmation of listed lines, the apply dialog that refuses until its
 * box is ticked, the progress of an apply and its result. Asserted from the module's shipped bundles.
 */

const getSpy = vi.fn();
const postSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: (...args: unknown[]) => postSpy(...args),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { StockSettlementPage } = await import('../../../../packages/modules/orders/src/admin/pages/StockSettlementPage');

const BASE = '/api/v1/admin/orders/stock-settlement';
const ID = '00000000-0000-4000-8000-00000000e001';
const P1 = '00000000-0000-4000-8000-00000000f001';
const P2 = '00000000-0000-4000-8000-00000000f002';
const bundle = en as Record<string, string>;

function fill(key: string, params: Record<string, string | number> = {}, from: Record<string, string> = bundle): string {
  let text = from[key];
  if (text === undefined) throw new Error(`missing orders key ${key}`);
  for (const [name, value] of Object.entries(params)) text = text.replaceAll(`{${name}}`, String(value));
  return text;
}

const count = (allocations: number, units: number) => ({ allocations, units });

function settlement(overrides: Partial<StockSettlement> = {}): StockSettlement {
  return {
    id: ID,
    status: 'previewed',
    asOf: '2026-12-31T10:00:00.000Z',
    startedAt: null,
    finishedAt: null,
    digestSentAt: null,
    lastProgressAt: '2026-12-31T10:00:00.000Z',
    consumeOnSent: true,
    timeZone: 'Europe/Warsaw',
    lastError: null,
    totals: {
      orders: 3,
      allocations: 4,
      byOutcome: { consume: count(1, 2), free: count(1, 4), left_to_run: count(1, 1), listed: count(1, 3) },
      products: [
        { productId: P1, name: 'Hammer', sku: 'HAM-1', onHandBefore: 10, onHandAfter: 8, reservedBefore: 2, reservedAfter: 0, orderableBefore: 8, orderableAfter: 8 },
        { productId: P2, name: 'Saw', sku: 'SAW-1', onHandBefore: 6, onHandAfter: 6, reservedBefore: 4, reservedAfter: 0, orderableBefore: 2, orderableAfter: 6 },
      ],
    },
    applied: null,
    progress: { items: 4, pending: 4, done: 0, changedSincePreview: 0, skipped: 0 },
    reasons: [
      { reason: 'counted_by_hand_after_sent', allocations: 1 },
      { reason: 'nothing_since_sent', allocations: 1 },
    ],
    ...overrides,
  };
}

function item(id: string, overrides: Partial<StockSettlementItem> = {}): StockSettlementItem {
  return {
    id,
    allocationId: id,
    order: { id: '00000000-0000-4000-8000-00000000a001', businessId: 'ORD-1' },
    productId: P1,
    productName: 'Hammer',
    productSku: 'HAM-1',
    variantId: null,
    warehouseId: '00000000-0000-4000-8000-00000000b001',
    warehouseName: 'Warsaw',
    units: 2,
    outcome: 'consume',
    reason: 'nothing_since_sent',
    state: 'pending',
    confirmedAt: null,
    ...overrides,
  };
}

const LISTED_A = '00000000-0000-4000-8000-00000000c001';
const LISTED_B = '00000000-0000-4000-8000-00000000c002';
let current: StockSettlement | null;
/** When set, a read of the settlement is refused with it. */
let readRefusal: unknown = null;

function page(items: StockSettlementItem[]) {
  return { data: items, total: items.length, pagination: { cursor: null, hasMore: false, limit: 50 } };
}

function serve(): void {
  getSpy.mockImplementation((path: string) => {
    if (path === BASE) return readRefusal === null ? Promise.resolve({ data: current }) : Promise.reject(readRefusal);
    if (path.startsWith(`${BASE}/${ID}/items`)) {
      const query = new URLSearchParams(path.split('?')[1]);
      if (query.get('outcome') === 'listed') {
        return Promise.resolve(
          page([
            item(LISTED_A, { outcome: 'listed', reason: 'counted_by_hand_after_sent', productName: 'Saw', productSku: 'SAW-1' }),
            item(LISTED_B, { outcome: 'listed', reason: 'counted_by_hand_after_sent', productName: 'Drill', productSku: 'DRL-1', order: null }),
          ]),
        );
      }
      if (query.get('reason') === 'on_hand_short') return Promise.resolve(page([]));
      return Promise.resolve(page([item('00000000-0000-4000-8000-00000000c009')]));
    }
    return Promise.reject(new Error(`unexpected GET ${path}`));
  });
}

let trail: PageCrumbTrail | null = null;
const setTrail = (update: (now: PageCrumbTrail | null) => PageCrumbTrail | null): void => {
  trail = update(trail);
};

function renderPage(language: 'en' | 'pl' = 'en', roleCode?: string): void {
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/orders/stock-settlement']}>
        <BreadcrumbTrailContext.Provider value={setTrail}>
          <Routes>
            <Route path="/orders/stock-settlement" element={<StockSettlementPage />} />
          </Routes>
        </BreadcrumbTrailContext.Provider>
      </MemoryRouter>,
      {
        session: adminSession({ permissions: ['*'], ...(roleCode ? { roleCode } : {}) }),
        presence: modulePresence({ present: ['orders', 'inventory'] }),
      },
    ),
    { ...shippedCoreBundle(language), orders: (language === 'pl' ? pl : en) as Record<string, string> },
    { language },
  );
}

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
  current = settlement();
  readRefusal = null;
  trail = null;
  serve();
});

const refusal = (status: number, code: string, message: string) => new ApiError(status, { error: { code, message } } as never);
afterEach(() => cleanup());

describe('the stock settlement screen (issue #3898)', () => {
  it('offers to prepare a preview when there is none, and queues it', async () => {
    current = null;
    postSpy.mockResolvedValue({ data: { settlementId: ID, status: 'previewing' } });
    renderPage();
    expect(await screen.findByText(fill('stockSettlement.empty.title'))).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: fill('stockSettlement.action.prepare') }));
    // A first start names none.
    expect(postSpy).toHaveBeenCalledWith(BASE);
    expect(postSpy.mock.calls[0]).toHaveLength(1);
  });

  it('shows the totals per outcome, what becomes orderable again, and the returns sentence', async () => {
    renderPage();
    expect(await screen.findByText(fill('stockSettlement.returns'))).toBeInTheDocument();
    for (const outcome of ['consume', 'free', 'left_to_run', 'listed']) {
      expect(screen.getAllByText(fill(`stockSettlement.outcome.${outcome}`)).length).toBeGreaterThan(0);
    }
    expect(screen.getByText(fill('stockSettlement.card.count', { allocations: 1, units: 4 }))).toBeInTheDocument();
    // The first table is the products whose *can be ordered* rises: the free's product only.
    const [orderable] = screen.getAllByRole('table');
    const saw = within(orderable!).getByText('Saw').closest('tr')!;
    expect(within(saw).getByText(fill('stockSettlement.change', { before: 2, after: 6 }))).toBeInTheDocument();
    expect(within(orderable!).queryByText('Hammer')).toBeNull();
  });

  it('writes its figures in the language of the panel', async () => {
    const shown = settlement();
    const totals = shown.totals!;
    current = settlement({ totals: { ...totals, byOutcome: { ...totals.byOutcome, free: count(1, 12345) } } });
    renderPage('pl');
    expect(await screen.findByText('12 345')).toBeInTheDocument();
  });

  it('filters the lines by outcome and by reason, and says when none match', async () => {
    renderPage();
    await screen.findByText(fill('stockSettlement.returns'));
    await screen.findByText(fill('stockSettlement.filter.count', { count: 1 }));
    await userEvent.selectOptions(screen.getByLabelText(fill('stockSettlement.filter.outcome')), 'consume');
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith(expect.stringMatching(/\/items\?outcome=consume&limit=50$/)));
    await userEvent.selectOptions(screen.getByLabelText(fill('stockSettlement.filter.reason')), 'nothing_since_sent');
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith(expect.stringMatching(/outcome=consume&reason=nothing_since_sent/)));
    const reasons = within(screen.getByLabelText(fill('stockSettlement.filter.reason'))).getAllByRole('option').map((o) => o.textContent);
    expect(reasons).toEqual([
      fill('stockSettlement.filter.any'),
      fill('stockSettlement.reason.counted_by_hand_after_sent'),
      fill('stockSettlement.reason.nothing_since_sent'),
    ]);
  });

  it('confirms the selected listed lines, and one line from its row', async () => {
    postSpy.mockResolvedValue({ data: { confirmed: 1, settlement: settlement() } });
    renderPage();
    await screen.findByText(fill('stockSettlement.returns'));
    await userEvent.click(screen.getByRole('tab', { name: new RegExp(fill('stockSettlement.tab.listed')) }));
    const confirmAll = await screen.findByRole('button', { name: fill('stockSettlement.listed.confirm') });
    expect(confirmAll).toBeDisabled();
    await userEvent.click(screen.getByRole('checkbox', { name: fill('stockSettlement.listed.select', { product: 'Drill' }) }));
    await userEvent.click(confirmAll);
    expect(postSpy).toHaveBeenCalledWith(`${BASE}/${ID}/confirm`, { itemIds: [LISTED_B] });
    // An order is named only when the server names it.
    expect(screen.getByText(fill('stockSettlement.orderHidden'))).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'ORD-1' }).getAttribute('href')).toBe('/orders/00000000-0000-4000-8000-00000000a001');

    const rowConfirm = await screen.findByRole('button', { name: fill('stockSettlement.listed.confirmOne', { product: 'Saw' }) });
    // A 44 px target where the pointer is a finger.
    expect(rowConfirm.className).toContain('pointer-coarse:size-11');
    await userEvent.click(rowConfirm);
    expect(postSpy).toHaveBeenLastCalledWith(`${BASE}/${ID}/confirm`, { itemIds: [LISTED_A] });
  });

  it('tells the variants of one product apart, and never shows the product’s SKU as a variant’s', async () => {
    const V = (n: number): string => `00000000-0000-4000-8000-00000000d00${n}`;
    const line = { outcome: 'listed', reason: 'counted_by_hand_after_sent' } as const;
    getSpy.mockImplementation((path: string) =>
      Promise.resolve(
        path === BASE
          ? { data: current }
          : page([
              item(LISTED_A, { ...line, variantId: V(1), variantSku: 'HAM-1-RED' }),
              item(LISTED_B, { ...line, variantId: V(2), variantSku: 'HAM-1-BLUE' }),
              item(V(8), { ...line, variantId: V(3), variantSku: null }),
              // An answer of an older release, during a rolling upgrade.
              item(V(9), { ...line, variantId: V(4) }),
            ]),
      ),
    );
    renderPage();
    expect(await screen.findByText('HAM-1-RED')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: new RegExp(fill('stockSettlement.tab.listed')) }));
    expect(await screen.findByRole('checkbox', { name: fill('stockSettlement.listed.select', { product: 'Hammer, HAM-1-BLUE' }) })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: fill('stockSettlement.listed.confirmOne', { product: 'Hammer, HAM-1-RED' }) })).toBeInTheDocument();
    expect(screen.getAllByText(fill('stockSettlement.unknownVariant'))).toHaveLength(2);
    const lines = screen.getAllByRole('table').at(-1)!;
    expect(within(lines).queryByText('HAM-1')).not.toBeInTheDocument();
  });

  it('asks before applying: names pieces and products, cannot be undone, and refuses until the box is ticked', async () => {
    postSpy.mockResolvedValue({ data: { settlementId: ID, status: 'applying' } });
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: fill('stockSettlement.action.apply') }));
    const dialog = screen.getByRole('dialog', { name: fill('stockSettlement.apply.title') });
    // On hand loses the consume's 2; reserved loses the consume's 2 and the free's 4; both rows change.
    expect(within(dialog).getByText(fill('stockSettlement.apply.message', { consume: 2, reserved: 6, products: 2 }))).toBeInTheDocument();
    expect(within(dialog).getByText(fill('stockSettlement.apply.irreversible'))).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: fill('stockSettlement.apply.keep') })).toHaveFocus();
    const apply = within(dialog).getByRole('button', { name: fill('stockSettlement.apply.confirm') });
    expect(apply).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(apply);
    expect(postSpy).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('checkbox', { name: fill('stockSettlement.apply.acknowledge') }));
    await userEvent.click(apply);
    expect(postSpy).toHaveBeenCalledWith(`${BASE}/${ID}/apply`);
  });

  it('says on hand drops, apart from reserved, and that unconfirmed and ERP lines keep their reservation', () => {
    expect(bundle['stockSettlement.apply.message']).toBe(
      'On hand: −{consume} pcs. Reserved: −{reserved} pcs. Products: {products}. Listed lines you did not confirm, and lines left to the ERP, keep their reservation.',
    );
    expect((pl as Record<string, string>)['stockSettlement.apply.message']).toBe(
      'Na stanie: −{consume} szt. W rezerwacji: −{reserved} szt. Produkty: {products}. Niepotwierdzone pozycje do decyzji i pozycje zostawione ERP zachowują rezerwację.',
    );
  });

  it('says nothing is to be settled, and offers no apply, when no line would be written', async () => {
    current = settlement({
      totals: { orders: 0, allocations: 0, byOutcome: { consume: count(0, 0), free: count(0, 0), left_to_run: count(0, 0), listed: count(0, 0) }, products: [] },
      progress: { items: 0, pending: 0, done: 0, changedSincePreview: 0, skipped: 0 },
      reasons: [],
    });
    renderPage();
    expect(await screen.findByText(fill('stockSettlement.nothing.none'))).toBeInTheDocument();
    expect(bundle['stockSettlement.nothing.none']).toBe('Nothing to settle: no order sent before the upgrade still holds pieces.');
    expect((pl as Record<string, string>)['stockSettlement.nothing.none']).toBe(
      'Nie ma czego rozliczać: żadne zamówienie wysłane przed aktualizacją nie trzyma już sztuk.',
    );
    expect(screen.queryByRole('button', { name: fill('stockSettlement.action.apply') })).toBeNull();
    expect(screen.queryByRole('tab')).toBeNull();
  });

  it('says only listed lines are left, and keeps them to confirm, with no apply', async () => {
    current = settlement({
      totals: { orders: 1, allocations: 1, byOutcome: { consume: count(0, 0), free: count(0, 0), left_to_run: count(0, 0), listed: count(1, 3) }, products: [] },
      progress: { items: 1, pending: 1, done: 0, changedSincePreview: 0, skipped: 0 },
    });
    renderPage();
    expect(await screen.findByText(fill('stockSettlement.nothing.listedOnly'))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: fill('stockSettlement.action.apply') })).toBeNull();
    expect(screen.getByRole('tab', { name: new RegExp(fill('stockSettlement.tab.listed')) })).toBeInTheDocument();
  });

  it('names itself in the breadcrumb trail', async () => {
    renderPage();
    await screen.findByText(fill('stockSettlement.returns'));
    expect(trail?.crumbs.map((crumb) => crumb.label)).toEqual([fill('stockSettlement.title')]);
  });

  it('refuses in words an administrator who sees only some customers, with nothing to retry', async () => {
    const message = 'The stock settlement covers the orders of every customer, so only an administrator who sees every customer can open it.';
    getSpy.mockRejectedValue(refusal(403, 'STOCK_SETTLEMENT_SCOPE_REFUSED', message));
    renderPage('en', 'sales_representative');
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /retry|try again/i })).toBeNull();
  });

  it('offers no retry while inventory is off, and names the module rather than its id (issue #3964)', async () => {
    getSpy.mockRejectedValue(refusal(503, 'MODULE_DISABLED', 'The "inventory" module is off, so this action was refused.'));
    renderPage();
    expect(await screen.findByText(fill('stockSettlement.inventoryOff'))).toBeInTheDocument();
    expect(screen.queryByText(/"inventory"/)).toBeNull();
    expect(screen.queryByRole('button', { name: /retry|try again/i })).toBeNull();
  });

  it('names the module in Polish too when inventory is off', async () => {
    getSpy.mockRejectedValue(refusal(503, 'MODULE_DISABLED', 'Moduł "inventory" jest wyłączony.'));
    renderPage('pl');
    expect(await screen.findByText(fill('stockSettlement.inventoryOff', {}, pl as Record<string, string>))).toBeInTheDocument();
    expect(screen.queryByText(/"inventory"/)).toBeNull();
  });

  it('offers a new preview under More while a preview is shown', async () => {
    postSpy.mockResolvedValue({ data: { settlementId: ID, status: 'previewing' } });
    renderPage();
    await screen.findByText(fill('stockSettlement.returns'));
    await userEvent.click(screen.getByRole('button', { name: /^More$/ }));
    await userEvent.click(await screen.findByRole('menuitem', { name: fill('stockSettlement.action.prepareAgain') }));
    // The open preview is closed first, then a new one is prepared.
    const dialog = await screen.findByRole('dialog', { name: fill('stockSettlement.action.prepareAgain') });
    await userEvent.click(within(dialog).getByRole('button', { name: fill('stockSettlement.action.prepareAgain') }));
    await waitFor(() => expect(postSpy).toHaveBeenLastCalledWith(BASE));
    expect(postSpy).toHaveBeenNthCalledWith(1, `${BASE}/${ID}/abandon`);
  });

  it('does not announce every poll: the counts are not live regions', async () => {
    current = settlement({ status: 'previewing', totals: null, progress: { items: 7, pending: 7, done: 0, changedSincePreview: 0, skipped: 0 } });
    renderPage();
    const counted = await screen.findByText(fill('stockSettlement.preparing.count', { count: 7 }));
    expect(counted.closest('[aria-live]')).toBeNull();
  });

  it('shows how far an apply has got, and offers to continue after a failed batch', async () => {
    current = settlement({ status: 'applying', lastError: 'deadlock detected', progress: { items: 4, pending: 1, done: 2, changedSincePreview: 1, skipped: 0 } });
    postSpy.mockResolvedValue({ data: { settlementId: ID, status: 'applying' } });
    renderPage();
    const bar = await screen.findByRole('progressbar', { name: fill('stockSettlement.applying.title') });
    expect(bar).toHaveAttribute('value', '3');
    expect(bar).toHaveAttribute('max', '4');
    expect(screen.getByText(fill('stockSettlement.applying.count', { done: 3, total: 4 }))).toBeInTheDocument();
    // The error itself is in a collapsed block: the title says what happened, the detail is one click away.
    const detail = screen.getByText(fill('stockSettlement.lastError.body', { error: 'deadlock detected' }));
    expect(detail.closest('details')).not.toHaveAttribute('open');
    await userEvent.click(screen.getByRole('button', { name: fill('stockSettlement.action.continue') }));
    expect(postSpy).toHaveBeenCalledWith(`${BASE}/${ID}/apply`);
  });

  it('shows the result: what was written, what changed since the preview, and the e-mail', async () => {
    current = settlement({
      status: 'finished',
      finishedAt: '2026-12-31T11:00:00.000Z',
      digestSentAt: '2026-12-31T11:00:01.000Z',
      progress: { items: 4, pending: 0, done: 2, changedSincePreview: 1, skipped: 1 },
      applied: {
        done: { consume: count(1, 2), free: count(0, 0) },
        changedSincePreview: count(1, 4),
        skipped: count(0, 0),
        products: [{ productId: P1, name: 'Hammer', sku: 'HAM-1', onHandTaken: 2, reservedFreed: 2, orderableAdded: 0 }],
        deltaByOutcome: { consume: { allocations: 0, units: 0 }, free: { allocations: -1, units: -4 } },
        differsFromPreview: true,
      },
    });
    renderPage();
    expect(await screen.findByText(fill('stockSettlement.result.differs'))).toBeInTheDocument();
    expect(screen.getByText(fill('stockSettlement.result.changed'))).toBeInTheDocument();
    expect(screen.getByText(fill('stockSettlement.result.onHandTaken', { count: 2 }))).toBeInTheDocument();
    expect(screen.getByText(new RegExp(fill('stockSettlement.result.digestSent', { date: 'X' }).split('X')[0]!))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: fill('stockSettlement.action.apply') })).toBeNull();
    // The page no longer says that orders still hold their pieces.
    expect(screen.getByText(fill('stockSettlement.descriptionFinished'))).toBeInTheDocument();
    expect(screen.queryByText(fill('stockSettlement.description'))).toBeNull();
  });

  it('writes every date in the shop’s time zone, named after the time, not in the browser’s (issue #3964)', async () => {
    // UTC+14: 10:00 on 31 December is already midnight on 1 January there, whatever zone runs the test.
    current = settlement({
      status: 'finished',
      finishedAt: '2026-12-31T11:00:00.000Z',
      digestSentAt: '2026-12-31T11:30:00.000Z',
      timeZone: 'Pacific/Kiritimati',
      progress: { items: 4, pending: 0, done: 4, changedSincePreview: 0, skipped: 0 },
      applied: {
        done: { consume: count(1, 2), free: count(1, 4) },
        changedSincePreview: count(0, 0),
        skipped: count(0, 0),
        products: [],
        deltaByOutcome: { consume: { allocations: 0, units: 0 }, free: { allocations: 0, units: 0 } },
        differsFromPreview: false,
      },
    });
    renderPage();
    const finished = await screen.findByText(new RegExp(fill('stockSettlement.result.finishedAt', { date: 'X' }).split('X')[0]!));
    expect(finished.textContent).toMatch(/Jan 1, 2027.*1:00\sAM \(Pacific\/Kiritimati\)/);
    const digest = screen.getByText(new RegExp(fill('stockSettlement.result.digestSent', { date: 'X' }).split('X')[0]!));
    expect(digest.textContent).toMatch(/Jan 1, 2027.*1:30\sAM \(Pacific\/Kiritimati\)/);

    cleanup();
    current = settlement({ timeZone: 'Pacific/Kiritimati' });
    renderPage();
    const asOf = await screen.findByText(new RegExp(fill('stockSettlement.asOf', { date: 'X' }).split('X')[0]!));
    expect(asOf.textContent).toMatch(/Jan 1, 2027.*12:00\sAM \(Pacific\/Kiritimati\)/);
  });

  it('shows the dates in the browser’s zone, unnamed, when an older server sends no time zone (issue #3964)', async () => {
    const { timeZone: _omitted, ...older } = settlement();
    expect(StockSettlementSchema.safeParse(older).success).toBe(true);
    current = older;
    renderPage();
    const asOf = await screen.findByText(new RegExp(fill('stockSettlement.asOf', { date: 'X' }).split('X')[0]!));
    expect(asOf.textContent).not.toMatch(/\(/);
    expect(asOf.textContent).toContain(formatDateTime(older.asOf, 'en'));
  });

  it('reads the lines again once the apply ends, and says which the settlement left as they were', async () => {
    const applied = {
      done: { consume: count(1, 2), free: count(1, 4) },
      changedSincePreview: count(0, 0),
      skipped: count(0, 0),
      products: [],
      deltaByOutcome: null,
      differsFromPreview: false,
    };
    current = settlement({ status: 'finished', finishedAt: '2026-12-31T11:00:00.000Z', applied });
    const kept = item(LISTED_A, { outcome: 'listed', reason: 'counted_by_hand_after_sent', productName: 'Saw', state: 'skipped' });
    const asked: URLSearchParams[] = [];
    getSpy.mockImplementation((path: string) => {
      if (path === BASE) return Promise.resolve({ data: current });
      const query = new URLSearchParams(path.split('?')[1]);
      asked.push(query);
      // As the server answers: nothing is pending any more.
      return Promise.resolve(page(query.get('state') === 'pending' ? [] : [kept, item(LISTED_B, { productName: 'Drill', state: 'skipped' }), item('00000000-0000-4000-8000-00000000c003', { productName: 'Plane', outcome: 'left_to_run', reason: 'left_to_stock_run', state: 'skipped' })]));
    });
    renderPage();
    await userEvent.click(await screen.findByRole('tab', { name: new RegExp(fill('stockSettlement.tab.listed')) }));
    const saw = (await screen.findByText('Saw')).closest('tr')!;
    expect(within(saw).getByText(fill('stockSettlement.state.kept'))).toBeInTheDocument();
    expect(within(screen.getByText('Plane').closest('tr')!).getByText(fill('stockSettlement.state.kept'))).toBeInTheDocument();
    // A line that was to be written, and whose order moved on, says what it always said.
    expect(within(screen.getByText('Drill').closest('tr')!).getByText(fill('stockSettlement.state.skipped'))).toBeInTheDocument();
    expect(asked.at(-1)!.get('outcome')).toBe('listed');
    // Nothing can be confirmed here any more, so the tab does not ask for it.
    expect(screen.getByText(fill('stockSettlement.listed.descriptionClosed'))).toBeInTheDocument();
    expect(screen.queryByText(fill('stockSettlement.listed.description'))).toBeNull();
  });

  it('reads the open tab again when the status changes under it', async () => {
    current = settlement({ status: 'applying' });
    renderPage();
    const lines = () => getSpy.mock.calls.filter(([path]) => String(path).includes('/items')).length;
    await waitFor(() => expect(lines()).toBe(1));
    current = settlement({ status: 'finished', finishedAt: '2026-12-31T11:00:00.000Z' });
    await waitFor(() => expect(lines()).toBe(2), { timeout: 4000 });
  });

  describe('when nothing moves (issue #3964)', () => {
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
    });
    afterEach(() => {
      vi.useRealTimers();
    });
    const wait = async (ms: number): Promise<void> => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    };
    /** Seconds, one at a time, so that every poll on the way runs. */
    const seconds = async (count: number): Promise<void> => {
      for (let n = 0; n < count; n += 1) await wait(1_000);
    };
    const stalledTitle = () => screen.queryByText(fill('stockSettlement.stalled.title'));
    const announcement = () => screen.queryByText(fill('stockSettlement.announce.stalled'));
    const APPLYING = { status: 'applying' as const, lastProgressAt: '2026-12-31T10:00:00.000Z', progress: { items: 4, pending: 3, done: 1, changedSincePreview: 0, skipped: 0 } };
    const PREVIEWING = { status: 'previewing' as const, totals: null, lastProgressAt: '2026-12-31T10:00:00.000Z', progress: { items: 7, pending: 7, done: 0, changedSincePreview: 0, skipped: 0 } };

    it('says after about a minute of an apply that did not move that it is slow or stopped, once, and offers to continue', async () => {
      current = settlement(APPLYING);
      postSpy.mockResolvedValue({ data: { settlementId: ID, status: 'applying' } });
      renderPage();
      await screen.findByRole('progressbar', { name: fill('stockSettlement.applying.title') });
      // A slow step is not a stall: nothing is said for well over 20 s.
      await seconds(50);
      expect(stalledTitle()).toBeNull();
      expect(screen.queryByRole('button', { name: fill('stockSettlement.action.continue') })).toBeNull();
      await seconds(11);
      expect(stalledTitle()).toBeInTheDocument();
      expect(screen.getByText(fill('stockSettlement.stalled.body'))).toBeInTheDocument();
      expect(screen.queryByText(fill('stockSettlement.lastError.title'))).toBeNull();
      const announced = announcement()!;
      const region = announced.closest('[role="status"]')!;
      expect(region).not.toBeNull();
      // A warning, not a success: the header's status carries the warning tone.
      expect(region.getAttribute('data-tone')).toBe('warning');
      expect(stalledTitle()!.closest('[aria-live]')).toBeNull();
      await seconds(10);
      expect(announcement()).toBe(announced);

      await userEvent.click(screen.getByRole('button', { name: fill('stockSettlement.action.continue') }), { advanceTimers: vi.advanceTimersByTime } as never);
      await waitFor(() => expect(postSpy).toHaveBeenCalledWith(`${BASE}/${ID}/apply`));
      await waitFor(() => expect(stalledTitle()).toBeNull());
    });

    it('takes the stall sentence out of the header once the run moves again', async () => {
      current = settlement(APPLYING);
      renderPage();
      await screen.findByRole('progressbar', { name: fill('stockSettlement.applying.title') });
      await seconds(61);
      expect(announcement()).toBeInTheDocument();
      current = settlement({ ...APPLYING, lastProgressAt: '2026-12-31T10:01:05.000Z', progress: { items: 4, pending: 2, done: 2, changedSincePreview: 0, skipped: 0 } });
      await seconds(3);
      expect(stalledTitle()).toBeNull();
      expect(announcement()).toBeNull();
    });

    it('offers to continue preparing a preview that did not move', async () => {
      current = settlement(PREVIEWING);
      postSpy.mockResolvedValue({ data: { settlementId: ID, status: 'previewing' } });
      renderPage();
      await screen.findByText(fill('stockSettlement.preparing.count', { count: 7 }));
      await seconds(61);
      expect(stalledTitle()).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: fill('stockSettlement.action.continuePreparing') }), { advanceTimers: vi.advanceTimersByTime } as never);
      // It names the preview on screen, so that it carries on that one only (issue #3997).
      await waitFor(() => expect(postSpy).toHaveBeenCalledWith(BASE, { settlementId: ID }));
    });

    it('waits again whenever the settlement moves, even by a step that recorded no line', async () => {
      current = settlement(PREVIEWING);
      renderPage();
      await screen.findByText(fill('stockSettlement.preparing.count', { count: 7 }));
      await seconds(45);
      // A batch that recorded no line: only its moment moved.
      current = settlement({ ...PREVIEWING, lastProgressAt: '2026-12-31T10:00:45.000Z' });
      let waited = 0;
      while (waited < 90 && stalledTitle() === null) {
        await wait(1_000);
        waited += 1;
      }
      // Seen by the next read, within a poll, then about a minute of standing still again.
      expect(waited).toBeGreaterThanOrEqual(60);
      expect(waited).toBeLessThanOrEqual(60 + 3);
    });

    it('says the reading failed, not that the run stalled, while the reads are refused', async () => {
      current = settlement(APPLYING);
      renderPage();
      await screen.findByRole('progressbar', { name: fill('stockSettlement.applying.title') });
      readRefusal = refusal(500, 'INTERNAL', 'boom');
      await seconds(3);
      expect(screen.getByText(fill('stockSettlement.readFailed'))).toBeInTheDocument();
      // The figures read before stay; a failed read is not a run that stands still.
      expect(screen.getByRole('progressbar', { name: fill('stockSettlement.applying.title') })).toBeInTheDocument();
      await seconds(70);
      expect(stalledTitle()).toBeNull();
      expect(announcement()).toBeNull();
      expect(screen.queryByRole('button', { name: fill('stockSettlement.action.continue') })).toBeNull();
      // Read again: the wait starts from the read that succeeded.
      readRefusal = null;
      await seconds(3);
      expect(screen.queryByText(fill('stockSettlement.readFailed'))).toBeNull();
      await seconds(50);
      expect(stalledTitle()).toBeNull();
    });

    it('says Inventory is off when a read is refused for it, with the figures read before', async () => {
      current = settlement(APPLYING);
      renderPage();
      await screen.findByRole('progressbar', { name: fill('stockSettlement.applying.title') });
      readRefusal = refusal(503, 'MODULE_DISABLED', 'The "inventory" module is off, so this action was refused.');
      await seconds(3);
      expect(screen.getByText(fill('stockSettlement.inventoryOff'))).toBeInTheDocument();
      expect(screen.queryByText(/"inventory"/)).toBeNull();
      await seconds(70);
      expect(stalledTitle()).toBeNull();
    });

    it('says the switch is off instead, at once, with no button to continue', async () => {
      current = settlement({ ...APPLYING, consumeOnSent: false });
      renderPage();
      expect(await screen.findByText(fill('stockSettlement.switchedOff.title'))).toBeInTheDocument();
      expect(screen.getByText(fill('stockSettlement.switchedOff.body'))).toBeInTheDocument();
      await seconds(61);
      expect(stalledTitle()).toBeNull();
      expect(screen.queryByRole('button', { name: fill('stockSettlement.action.continue') })).toBeNull();
    });

    it('offers to continue as soon as the switch is back on, without a minute of waiting', async () => {
      current = settlement({ ...APPLYING, consumeOnSent: false });
      postSpy.mockResolvedValue({ data: { settlementId: ID, status: 'applying' } });
      renderPage();
      await screen.findByText(fill('stockSettlement.switchedOff.title'));
      current = settlement({ ...APPLYING, consumeOnSent: true });
      await seconds(3);
      expect(screen.queryByText(fill('stockSettlement.switchedOff.title'))).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: fill('stockSettlement.action.continue') }), { advanceTimers: vi.advanceTimersByTime } as never);
      await waitFor(() => expect(postSpy).toHaveBeenCalledWith(`${BASE}/${ID}/apply`));
    });

    it('offers to continue preparing as soon as the switch is back on', async () => {
      current = settlement({ ...PREVIEWING, consumeOnSent: false });
      renderPage();
      await screen.findByText(fill('stockSettlement.switchedOff.title'));
      current = settlement({ ...PREVIEWING, consumeOnSent: true });
      await seconds(3);
      expect(screen.getByRole('button', { name: fill('stockSettlement.action.continuePreparing') })).toBeInTheDocument();
    });

    it('offers one Continue applying after a failed batch, with no second notice', async () => {
      current = settlement({ ...APPLYING, lastError: 'deadlock detected' });
      renderPage();
      await screen.findByText(fill('stockSettlement.lastError.title'));
      await seconds(61);
      expect(stalledTitle()).toBeNull();
      expect(screen.getAllByRole('button', { name: fill('stockSettlement.action.continue') })).toHaveLength(1);
    });

    it('reads again, with no error, when Continue applying meets a run that has just finished', async () => {
      current = settlement(APPLYING);
      renderPage();
      await screen.findByRole('progressbar', { name: fill('stockSettlement.applying.title') });
      await seconds(61);
      postSpy.mockImplementation(async () => {
        current = settlement({ status: 'finished', finishedAt: '2026-12-31T11:00:00.000Z' });
        throw refusal(409, 'STOCK_SETTLEMENT_NOT_PREVIEWED', 'The stock settlement is not previewed.');
      });
      await userEvent.click(screen.getByRole('button', { name: fill('stockSettlement.action.continue') }), { advanceTimers: vi.advanceTimersByTime } as never);
      await waitFor(() => expect(screen.queryByRole('progressbar', { name: fill('stockSettlement.applying.title') })).toBeNull());
      expect(screen.queryByText('The stock settlement is not previewed.')).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('reads again, and opens nothing new, when Continue preparing meets a preview someone abandoned (issue #3997)', async () => {
      current = settlement(PREVIEWING);
      renderPage();
      await screen.findByText(fill('stockSettlement.preparing.count', { count: 7 }));
      await seconds(61);
      postSpy.mockImplementation(async () => {
        current = settlement({ ...PREVIEWING, status: 'abandoned' });
        throw refusal(409, 'STOCK_SETTLEMENT_NOT_PREVIEWED', 'The stock settlement is not open.');
      });
      await userEvent.click(screen.getByRole('button', { name: fill('stockSettlement.action.continuePreparing') }), { advanceTimers: vi.advanceTimersByTime } as never);
      expect(await screen.findByRole('button', { name: fill('stockSettlement.action.prepare') })).toBeInTheDocument();
      expect(postSpy).toHaveBeenCalledTimes(1);
      expect(postSpy).toHaveBeenCalledWith(BASE, { settlementId: ID });
      expect(screen.queryByText('The stock settlement is not open.')).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('reads again, with no error, when Continue preparing meets a preview that has just finished', async () => {
      current = settlement(PREVIEWING);
      renderPage();
      await screen.findByText(fill('stockSettlement.preparing.count', { count: 7 }));
      await seconds(61);
      postSpy.mockImplementation(async () => {
        current = settlement();
        throw refusal(409, 'STOCK_SETTLEMENT_OPEN', 'Another stock settlement is open.');
      });
      await userEvent.click(screen.getByRole('button', { name: fill('stockSettlement.action.continuePreparing') }), { advanceTimers: vi.advanceTimersByTime } as never);
      await waitFor(() => expect(screen.queryByText(fill('stockSettlement.preparing.count', { count: 7 }))).toBeNull());
      expect(screen.queryByText('Another stock settlement is open.')).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
    });
  });

  it('still says so when a first start meets another open settlement (issue #3964)', async () => {
    current = null;
    postSpy.mockRejectedValue(refusal(409, 'STOCK_SETTLEMENT_OPEN', 'Another stock settlement is open.'));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: fill('stockSettlement.action.prepare') }));
    expect(await screen.findByText('Another stock settlement is open.')).toBeInTheDocument();
  });

  it('stops showing the earlier failure once Continue applying starts a new run (issue #3964)', async () => {
    current = settlement({ status: 'applying', lastError: 'deadlock detected', progress: { items: 4, pending: 3, done: 1, changedSincePreview: 0, skipped: 0 } });
    postSpy.mockImplementation(async () => {
      // As the server answers a start: the earlier failure is cleared.
      current = settlement({ status: 'applying', lastError: null, progress: { items: 4, pending: 3, done: 1, changedSincePreview: 0, skipped: 0 } });
      return { data: { settlementId: ID, status: 'applying' } };
    });
    renderPage();
    await screen.findByText(fill('stockSettlement.lastError.title'));
    await userEvent.click(screen.getByRole('button', { name: fill('stockSettlement.action.continue') }));
    await waitFor(() => expect(screen.queryByText(fill('stockSettlement.lastError.title'))).toBeNull());
  });

  it('does not say the listed lines were left while the settlement is still applying (issue #3964)', async () => {
    current = settlement({ status: 'applying', progress: { items: 4, pending: 3, done: 1, changedSincePreview: 0, skipped: 0 } });
    renderPage();
    await userEvent.click(await screen.findByRole('tab', { name: new RegExp(fill('stockSettlement.tab.listed')) }));
    expect(await screen.findByText(fill('stockSettlement.listed.descriptionApplying'))).toBeInTheDocument();
    expect(screen.queryByText(fill('stockSettlement.listed.descriptionClosed'))).toBeNull();
  });

  it('ships every string of the screen in Polish too, with the same placeholders', () => {
    const english = en as Record<string, string>;
    const polish = pl as Record<string, string>;
    const keys = Object.keys(english).filter((key) => key.startsWith('stockSettlement.') || key.startsWith('actions.stockSettlement.'));
    expect(keys.length).toBeGreaterThan(50);
    for (const key of keys) {
      expect(polish[key], key).toBeTruthy();
      const holes = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
      expect(holes(polish[key]!), key).toEqual(holes(english[key]!));
    }
    expect(polish['stockSettlement.returns']).toBe('Towar, który wrócił i nie został przyjęty na stan, trzeba przyjąć ręcznie po rozliczeniu.');
    // The ERP's run is its synchronisation, in Polish as in the inventory guide.
    for (const key of keys) expect(polish[key], key).not.toMatch(/przebieg/i);
    expect(polish['stockSettlement.outcome.left_to_run']).toBe('Zostawione najbliższej synchronizacji z ERP');
    expect(english['stockSettlement.outcome.help.left_to_run']).toBe('Your ERP confirmed the order: its next stock synchronisation settles it.');
    expect(polish['stockSettlement.help']).toContain('albo zostawić do Twojej decyzji');
    expect(polish['stockSettlement.apply.acknowledge']).toBe('Potwierdzam, że podgląd jest sprawdzony.');
    expect(polish['stockSettlement.state.skipped']).toBe('Nieaktualne');
    expect(polish['stockSettlement.lastError.title']).toBe('Partia nie została zapisana');
    expect(english['stockSettlement.listed.description']).toBe(
      'Confirm a line only after counting the shelf, when on hand already leaves these pieces out. If on hand still counts them, they can be sold twice.',
    );
    expect(polish['stockSettlement.listed.description']).toBe(
      'Potwierdź pozycję dopiero po policzeniu półki, gdy stan nie obejmuje już tych sztuk. Jeśli wciąż je obejmuje, mogą zostać sprzedane dwa razy.',
    );
    expect(english['stockSettlement.listed.confirm']).toBe('Free the reservation (on hand matches the shelf)');
    expect(polish['stockSettlement.listed.confirm']).toBe('Zwolnij rezerwację (stan zgodny z półką)');
  });
});
