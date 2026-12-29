import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { useState, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigationType } from 'react-router-dom';
import { recordTabComponent, zoneComponent, type AdminContributions } from '@endora-commerce/admin-kit/contributions';
import { apiClient } from '@endora-commerce/admin-kit/lib';
import { ImmediateBadge } from '@endora-commerce/admin-kit/components';
import { EditorSection } from '@endora-commerce/admin-kit/ui';
import type { AdminModulePresenceResponse } from '@endora-commerce/contracts';
import { adminSession, everyDeclaredModule, modulePresence, renderWithSession } from '../../helpers/render-with-session';

/**
 * `order.detail.tabs` — the tabs other modules add to the order detail's strip, and the screen's
 * new `?tab=` address (`specs/197-universal-record-tabs/`, WP-4, T030: RT10 – RT14, FR-010 – FR-014,
 * FR-020, FR-027; User Stories 1 and 2).
 *
 * `orders` enumerates the zone with `useRecordTabZone`, splices the contributed run after Comments,
 * its last tab, and selects a tab from `?tab=<id>`, with Overview as the bare address. It names no
 * contributor: the contributor here is a test-only module, `test_probe`, present only in this file.
 * The order detail has no Save; a contributed panel is layer 1 and writes immediately (RT13).
 *
 * An address without `?tab=` opens Overview, as the screen always did (spec § Edge cases).
 */

const getSpy = vi.fn();
const postSpy = vi.fn();
const patchSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: (...args: unknown[]) => postSpy(...args),
      put: vi.fn(),
      patch: (...args: unknown[]) => patchSpy(...args),
      delete: vi.fn(),
    },
  };
});

const { OrderDetail } = await import('../../../../packages/modules/orders/src/admin/pages/OrderDetail');

const read = (path: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8')) as Record<string, string>;
const coreEn = read('../packages/modules/_i18n/i18n/en.json');
const ordersEn = read('../packages/modules/orders/i18n/en.json');
const C = (key: string): string => {
  const value = coreEn[key];
  if (value === undefined) throw new Error(`missing core key ${key}`);
  return value;
};
const STRIP_LABEL = ordersEn['detail.tabs.label']!;

const ORDER_ID = '00000000-0000-4000-8000-000000002264';
const ORDER_URL = `/api/v1/admin/orders/${ORDER_ID}`;
const CLAIMS_URL = `/api/v1/admin/test-probe/orders/${ORDER_ID}/claims`;

const PROBE = 'test_probe';

interface ProbeProps {
  readonly orderId: string;
}

/** A layer-1 panel: one immediate write through a route of its own module, badged so. */
function ProbePanel({ orderId }: ProbeProps): ReactNode {
  const [recorded, setRecorded] = useState(false);
  return (
    <EditorSection title="Claims" action={<ImmediateBadge />}>
      <p>{`probe panel for ${orderId}`}</p>
      <button
        type="button"
        onClick={(): void => {
          void apiClient.post(CLAIMS_URL, { note: 'Damaged' }).then(() => setRecorded(true));
        }}
      >
        Open a claim
      </button>
      {recorded ? <p role="status">Claim opened</p> : null}
    </EditorSection>
  );
}

/** The body of the host's own Payment tab, through the unchanged tab-body zone. */
function ProbePaymentBody({ orderId }: ProbeProps): ReactNode {
  return <p>{`probe payment body for ${orderId}`}</p>;
}

const counter = vi.fn((_props: ProbeProps, _signal: AbortSignal) => Promise.resolve(3));
const countModule = vi.fn(() => Promise.resolve({ default: counter }));
const panelModule = vi.fn(() => Promise.resolve({ default: ProbePanel }));

const RECORD_TABS: AdminContributions['zones'] = [
  // Registered first but heavier: Claims (100) is drawn before Returns (200).
  recordTabComponent('order.detail.tabs', panelModule, {
    tab: { id: 'test_probe.returns', labelKey: 'recordTab.returns', countLabelKey: 'recordTab.countLabel' },
    count: countModule,
    weight: 200,
    requiredPermission: 'test_probe:read',
  }),
  recordTabComponent('order.detail.tabs', panelModule, {
    tab: { id: 'test_probe.claims', labelKey: 'recordTab.claims' },
    weight: 100,
    requiredPermission: 'test_probe:read',
  }),
  // Two of the host's own ids: never drawn, the host's tab wins — Payment even while the host
  // does not offer its own Payment tab.
  recordTabComponent('order.detail.tabs', panelModule, {
    tab: { id: 'overview', labelKey: 'recordTab.reserved' },
    weight: 300,
    requiredPermission: 'test_probe:read',
  }),
  recordTabComponent('order.detail.tabs', panelModule, {
    tab: { id: 'payment', labelKey: 'recordTab.reserved' },
    weight: 310,
    requiredPermission: 'test_probe:read',
  }),
  // A second contribution with Returns' id: the earlier (lighter) one wins.
  recordTabComponent('order.detail.tabs', panelModule, {
    tab: { id: 'test_probe.returns', labelKey: 'recordTab.duplicate' },
    weight: 400,
    requiredPermission: 'test_probe:read',
  }),
];

const PAYMENT_BODY = zoneComponent('order.detail.payment', () => Promise.resolve({ default: ProbePaymentBody }), {
  requiredPermission: 'test_probe:read',
});

type Registry = readonly { moduleId: string; contributions: AdminContributions }[];
const REGISTRY: Registry = [{ moduleId: PROBE, contributions: { zones: [...RECORD_TABS, PAYMENT_BODY] } }];
const NO_PAYMENT: Registry = [{ moduleId: PROBE, contributions: { zones: RECORD_TABS } }];

const bundle = {
  core: coreEn,
  orders: ordersEn,
  [PROBE]: {
    'recordTab.returns': 'Returns',
    'recordTab.claims': 'Claims',
    'recordTab.reserved': 'Reserved probe',
    'recordTab.duplicate': 'Duplicate probe',
    'recordTab.countLabel': '{label}, open returns: {count}',
  },
};

function LocationProbe(): ReactElement {
  const location = useLocation();
  const type = useNavigationType();
  return (
    <>
      <output data-testid="location">{location.pathname + location.search}</output>
      <output data-testid="navigation">{type}</output>
      <output data-testid="state">{JSON.stringify(location.state ?? null)}</output>
    </>
  );
}

type Axis = 'platform' | 'operator';

/** The presence projection, with `test_probe` present, or off on one axis. */
function presence(off?: Axis): AdminModulePresenceResponse {
  const base = modulePresence({ present: [...everyDeclaredModule(), 'shipments', PROBE] });
  if (off === undefined) return base;
  return {
    ...base,
    modules: base.modules.map((row) =>
      row.id !== PROBE
        ? row
        : off === 'platform'
          ? { ...row, present: false, platformState: 'disabled', activated: true }
          : { ...row, present: false, platformState: 'installed', activated: false },
    ),
  };
}

function renderDetail(
  options: {
    query?: string;
    state?: unknown;
    permissions?: readonly string[];
    off?: Axis;
    registry?: Registry;
  } = {},
): void {
  const search = options.query ? `?${options.query}` : '';
  renderWithSession(
    <MemoryRouter initialEntries={[{ pathname: `/orders/${ORDER_ID}`, search, state: options.state ?? null }]}>
      <Routes>
        <Route
          path="/orders/:id"
          element={
            <>
              <OrderDetail />
              <LocationProbe />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
    {
      session: adminSession({ permissions: [...(options.permissions ?? ['*'])] }),
      presence: presence(options.off),
      contributions: [...(options.registry ?? REGISTRY)],
      bundle,
    },
  );
}

const ORDER = {
  id: ORDER_ID,
  organizationId: '00000000-0000-4000-8000-0000000000a1',
  placedByCustomerAccountId: '00000000-0000-4000-8000-0000000000c1',
  status: 'on_hold',
  paymentStatus: 'awaiting_payment',
  deliveryAddress: { street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
  billingAddress: { street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
  deliveryMethod: { code: 'dm', name: { en: 'DM' }, cost: 0 },
  paymentMethod: { code: 'pm', name: { en: 'PM' }, kind: 'gateway' },
  items: [],
  subtotal: 10,
  taxTotal: 0,
  discountTotal: 0,
  deliveryTotal: 0,
  total: 10,
  currency: 'PLN',
  customerNote: null,
  placedAt: '2026-05-22T12:00:00Z',
};

const OWN = {
  overview: C('orderDetail.tabs.overview'),
  payment: C('orderDetail.tabs.payment'),
  delivery: C('orderDetail.tabs.delivery'),
  comments: C('orderDetail.tabs.comments'),
};

async function strip(): Promise<HTMLElement[]> {
  const list = await screen.findByRole('tablist', { name: STRIP_LABEL });
  return within(list).getAllByRole('tab');
}
const tabNames = (): string[] =>
  within(screen.getByRole('tablist', { name: STRIP_LABEL }))
    .getAllByRole('tab')
    .map((tab) => tab.textContent?.trim() ?? '');
const selected = (): HTMLElement =>
  within(screen.getByRole('tablist', { name: STRIP_LABEL }))
    .getAllByRole('tab')
    .find((tab) => tab.getAttribute('aria-selected') === 'true')!;
const address = (): string => screen.getByTestId('location').textContent ?? '';
const search = (): URLSearchParams => new URLSearchParams(address().split('?')[1] ?? '');

beforeEach(() => {
  getSpy.mockReset().mockImplementation(async (url: string) => {
    if (url === ORDER_URL) return { data: ORDER };
    if (url === '/api/v1/admin/orders/statuses') {
      return { data: { statuses: [{ code: 'on_hold', name: { en: 'On Hold' }, isTerminal: false }], transitions: [] } };
    }
    return { data: [], items: [], meta: { total: 0, page: 1, pageSize: 20 } };
  });
  postSpy.mockReset().mockResolvedValue({ data: {} });
  patchSpy.mockReset();
  counter.mockClear();
  countModule.mockClear();
  panelModule.mockClear();
});
afterEach(() => cleanup());

describe('OrderDetail — the order.detail.tabs zone (spec 197 WP-4)', () => {
  it('splices the contributed run after Comments, ordered by weight, with its count and accessible name', async () => {
    renderDetail();
    await strip();
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Returns, open returns: 3' })).toBeInTheDocument());
    expect(tabNames()).toEqual([OWN.overview, OWN.payment, OWN.delivery, OWN.comments, 'Claims', 'Returns 3']);
    expect(counter).toHaveBeenCalledWith({ orderId: ORDER_ID }, expect.any(AbortSignal));
    // Nothing of a panel is fetched until its tab is opened.
    expect(panelModule).not.toHaveBeenCalled();
  });

  it('keeps the run after Comments when the host offers no Payment tab', async () => {
    renderDetail({ registry: NO_PAYMENT });
    await strip();
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Returns, open returns: 3' })).toBeInTheDocument());
    expect(tabNames()).toEqual([OWN.overview, OWN.delivery, OWN.comments, 'Claims', 'Returns 3']);
  });

  it('draws neither a reserved id nor a duplicate id', async () => {
    renderDetail({ registry: NO_PAYMENT });
    await strip();
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Returns, open returns: 3' })).toBeInTheDocument());
    const names = tabNames();
    expect(names).not.toContain('Reserved probe');
    expect(names).not.toContain('Duplicate probe');
    expect(names.filter((name) => name === OWN.overview)).toHaveLength(1);
    // `payment` is reserved even while the host does not draw its own Payment tab.
    expect(names).not.toContain(OWN.payment);
  });

  it('marks the contributed button and its panel with data-module', async () => {
    renderDetail({ query: 'tab=test_probe.claims' });
    await strip();
    const button = await screen.findByRole('tab', { name: 'Claims' });
    expect(button).toHaveAttribute('data-module', PROBE);
    const panel = screen.getByRole('tabpanel');
    const body = await within(panel).findByText(`probe panel for ${ORDER_ID}`);
    expect(body.closest('[data-module]')).toHaveAttribute('data-module', PROBE);
    // The host's own tabs carry none.
    expect(screen.getByRole('tab', { name: OWN.overview })).not.toHaveAttribute('data-module');
  });

  it('selects it from ?tab=<id> on first paint, with no host tab body beside it', async () => {
    renderDetail({ query: 'tab=test_probe.claims' });
    await strip();
    expect(selected().textContent?.trim()).toBe('Claims');
    const panel = screen.getByRole('tabpanel');
    expect(await within(panel).findByText(`probe panel for ${ORDER_ID}`)).toBeInTheDocument();
    expect(panel).toHaveAttribute('aria-labelledby', selected().id);
    expect(within(panel).queryByRole('heading', { name: C('orderDetail.sections.items') })).toBeNull();
    expect(within(panel).queryByRole('heading', { name: C('orderDetail.sections.comments') })).toBeNull();
    expect(search().get('tab')).toBe('test_probe.claims');
  });

  it('opens Overview at the bare address, as it always did', async () => {
    renderDetail();
    await strip();
    expect(selected().textContent?.trim()).toBe(OWN.overview);
    expect(screen.getByRole('heading', { name: C('orderDetail.sections.items') })).toBeInTheDocument();
    expect(address()).toBe(`/orders/${ORDER_ID}`);
    expect(screen.getByTestId('navigation')).toHaveTextContent('POP');
  });

  it('selects one of its own tabs from ?tab=<id> on first paint', async () => {
    renderDetail({ query: 'tab=comments' });
    await strip();
    expect(selected().textContent?.trim()).toBe(OWN.comments);
    expect(screen.getByRole('heading', { name: C('orderDetail.sections.comments') })).toBeInTheDocument();
  });

  it('fills the Payment tab from the unchanged order.detail.payment zone, addressed as ?tab=payment', async () => {
    renderDetail({ query: 'tab=payment' });
    await strip();
    await waitFor(() => expect(selected().textContent?.trim()).toBe(OWN.payment));
    expect(await within(screen.getByRole('tabpanel')).findByText(`probe payment body for ${ORDER_ID}`)).toBeInTheDocument();
  });

  it('opens Overview for ?tab=payment while nothing fills Payment, and leaves the address alone', async () => {
    renderDetail({ query: 'tab=payment', registry: NO_PAYMENT });
    await strip();
    expect(selected().textContent?.trim()).toBe(OWN.overview);
    expect(search().get('tab')).toBe('payment');
  });

  it('replaces the history entry on select, keeping the other parameters and the navigation state', async () => {
    const returnTo = '/crm/opportunities/abc?tab=links';
    const state = { from: 'orders-list' };
    renderDetail({ query: `returnTo=${encodeURIComponent(returnTo)}`, state });
    await strip();
    fireEvent.click(await screen.findByRole('tab', { name: 'Claims' }));
    await waitFor(() => expect(search().get('tab')).toBe('test_probe.claims'));
    expect(screen.getByTestId('navigation')).toHaveTextContent('REPLACE');
    expect(search().get('returnTo')).toBe(returnTo);
    expect(screen.getByTestId('state')).toHaveTextContent(JSON.stringify(state));
    expect(await within(screen.getByRole('tabpanel')).findByText(`probe panel for ${ORDER_ID}`)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: OWN.delivery }));
    await waitFor(() => expect(search().get('tab')).toBe('delivery'));
    expect(screen.getByTestId('navigation')).toHaveTextContent('REPLACE');

    fireEvent.click(screen.getByRole('tab', { name: OWN.overview }));
    await waitFor(() => expect(search().has('tab')).toBe(false));
    expect(search().get('returnTo')).toBe(returnTo);
    expect(screen.getByTestId('state')).toHaveTextContent(JSON.stringify(state));
    expect(screen.queryByText(`probe panel for ${ORDER_ID}`)).toBeNull();
  });

  it.each([
    ['switched off on the platform axis', { off: 'platform' as const }],
    ['switched off by the operator', { off: 'operator' as const }],
    ['not readable', { permissions: ['orders:read', 'orders:write'] }],
  ])('is absent, costs no chunk and no count, and ?tab= opens Overview, when its module is %s', async (_case, hidden) => {
    renderDetail({ query: 'tab=test_probe.claims', ...hidden });
    await strip();
    expect(selected().textContent?.trim()).toBe(OWN.overview);
    expect(tabNames().some((name) => ['Claims', 'Returns'].some((label) => name.startsWith(label)))).toBe(false);
    expect(search().get('tab')).toBe('test_probe.claims');
    expect(countModule).not.toHaveBeenCalled();
    expect(counter).not.toHaveBeenCalled();
    expect(panelModule).not.toHaveBeenCalled();
  });

  it('draws the host’s own strip unchanged when nobody contributes', async () => {
    renderDetail({ registry: [] });
    const tabs = await strip();
    expect(tabs.map((tab) => tab.textContent?.trim())).toEqual([OWN.overview, OWN.delivery, OWN.comments]);
  });

  it('lets a contributed panel write immediately, through its own route, outside any order write', async () => {
    renderDetail({ query: 'tab=test_probe.claims' });
    await strip();
    const panel = screen.getByRole('tabpanel');
    fireEvent.click(await within(panel).findByRole('button', { name: 'Open a claim' }));
    expect(await within(panel).findByText('Claim opened')).toBeInTheDocument();
    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(postSpy).toHaveBeenCalledWith(CLAIMS_URL, { note: 'Damaged' });
    expect(patchSpy).not.toHaveBeenCalled();
  });

  it('calls the hook once, names no contributor, and offers no contributed tab on the create form (FR-015, FR-016)', () => {
    const pages = resolve(process.cwd(), '../packages/modules/orders/src/admin/pages');
    const detail = readFileSync(resolve(pages, 'OrderDetail.tsx'), 'utf8');
    expect(detail.match(/useRecordTabZone\(/g)).toHaveLength(1);
    expect(detail).toContain("useRecordTabZone('order.detail.tabs'");
    expect(detail).not.toMatch(/test_probe/);
    const create = readFileSync(resolve(pages, 'OrderCreatePage.tsx'), 'utf8');
    expect(create).not.toMatch(/useRecordTabZone|order\.detail\.tabs/);
  });
});
