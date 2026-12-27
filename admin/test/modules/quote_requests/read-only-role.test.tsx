import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { installOffsetParentShim } from '../../helpers/layout-shim';

/**
 * Issue #3238 — a role holding `rfqs:read` and not `rfqs:handle` reads the quote
 * list and a quote, and is offered nothing the server would refuse it: no
 * create, no saved-view writes (shared views can still be applied), no status step, no menu of actions, no Modify
 * tab, no party change, no base-quote choice and no custom-field edit. Each case
 * has its control: the same screen for a holder of `rfqs:handle` offers it.
 */

const getSpy = vi.fn();
const customFieldPanelProps: Array<Record<string, unknown>> = [];

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: vi.fn(() => Promise.resolve({ data: {} })),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

vi.mock('@endora-commerce/admin-kit/components', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/components')>(
    '@endora-commerce/admin-kit/components',
  );
  return {
    ...actual,
    CustomFieldValuesPanel: (props: Record<string, unknown>) => {
      customFieldPanelProps.push(props);
      return null;
    },
    ProductPicker: () => null,
  };
});

installOffsetParentShim();

const { RfqDetail } = await import('../../../../packages/modules/quote_requests/src/admin/pages/RfqDetail');
const { RfqList } = await import('../../../../packages/modules/quote_requests/src/admin/pages/RfqList');
const { contributions } = await import('../../../../packages/modules/quote_requests/src/admin/index');

function bundle(module: string): Record<string, string> {
  return JSON.parse(
    readFileSync(resolve(process.cwd(), `../packages/modules/${module}/i18n/en.json`), 'utf8'),
  ) as Record<string, string>;
}
const CORE_EN = bundle('_i18n');
const QUOTE_EN = bundle('quote_requests');
const core = (key: string): string => {
  const value = CORE_EN[key];
  if (value === undefined) throw new Error(`no core key ${key}`);
  return value;
};
const quote = (key: string): string => {
  const value = QUOTE_EN[key];
  if (value === undefined) throw new Error(`no quote_requests key ${key}`);
  return value;
};

const READ_ONLY = ['rfqs:read'];
const HANDLER = ['rfqs:handle'];

const RFQ_ID = '00000000-0000-4000-8000-0000000000r9';
const BASE = { id: '00000000-0000-4000-8000-0000000000b9', businessId: 'QR-000010', status: 'Pending' };
const ADDRESS = { recipientName: 'Acc', street: 'Main 1', city: 'Gdańsk', postalCode: '80-001', country: 'PL' };
const PARTIES = {
  branch: { organizationId: '00000000-0000-4000-8000-0000000000a1', name: 'Branch North', taxId: '1111111111', address: ADDRESS, deleted: false },
  payer: { organizationId: '00000000-0000-4000-8000-0000000000a2', name: 'Head Office SA', taxId: '2222222222', address: ADDRESS, kind: 'root', deleted: false },
  contact: { customerAccountId: '00000000-0000-4000-8000-0000000000c1', name: 'Anna Nowak', email: 'anna@example.test', organizationId: '00000000-0000-4000-8000-0000000000a1', role: 'branch', status: 'active' },
  payerFixedAt: null,
  payerChangeable: 'open',
};

function rfqPayload(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: RFQ_ID,
    businessId: 'QR-000011',
    organizationId: '00000000-0000-4000-8000-0000000000a1',
    customerAccountId: '00000000-0000-4000-8000-0000000000c1',
    organization: null,
    customer: null,
    createdByAdminUserId: null,
    assignedAdminUserId: null,
    status: 'Pending',
    awaitingCustomerRevisionAcceptance: false,
    currentRevisionNumber: 1,
    headerNote: null,
    cancellationReason: null,
    customFieldValues: {},
    items: [],
    events: [],
    submittedAt: '2026-12-01T10:00:00.000Z',
    approvedAt: null,
    canceledAt: null,
    completedAt: null,
    expiredAt: null,
    expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    convertedOrderId: null,
    taxRate: 0,
    parties: PARTIES,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    version: 3,
    ...extra,
  };
}

function renderDetail(permissions: readonly string[], extra: Record<string, unknown> = {}, search = ''): void {
  getSpy.mockImplementation((url: string) => {
    if (url === `/api/v1/admin/quote-requests/${RFQ_ID}`) return Promise.resolve({ data: rfqPayload(extra) });
    return Promise.resolve({ data: [] });
  });
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[`/quote-requests/${RFQ_ID}${search}`]}>
        <Routes>
          <Route path="/quote-requests/:id" element={<RfqDetail />} />
        </Routes>
      </MemoryRouter>,
      {
        session: adminSession({ permissions }),
        presence: modulePresence({ present: ['quote_requests', 'document_templates', 'transactional_emails'] }),
        contributions: [],
      },
    ),
    { core: CORE_EN, quote_requests: QUOTE_EN },
  );
}

function headerGroup(): HTMLElement {
  const group = document.querySelector<HTMLElement>('[data-slot="detail-header-actions"]');
  if (group === null) throw new Error('the quote-request header has no DetailHeaderActions');
  return group;
}

beforeEach(() => {
  getSpy.mockReset();
  customFieldPanelProps.length = 0;
});

describe('quote request admin surface — routes and nav for the read code', () => {
  it('opens the list, the detail and the sidebar entry to either code, and keeps the create screen on rfqs:handle', () => {
    const byPath = new Map((contributions.routes ?? []).map((route) => [route.path, route.requiredPermission]));
    expect(byPath.get('/quote-requests')).toEqual(['rfqs:read', 'rfqs:handle']);
    expect(byPath.get('/quote-requests/:id')).toEqual(['rfqs:read', 'rfqs:handle']);
    expect(byPath.get('/quote-requests/new')).toBe('rfqs:handle');
    const nav = (contributions.nav ?? []).find((entry) => entry.to === '/quote-requests');
    expect(nav?.requiredPermission).toEqual(['rfqs:read', 'rfqs:handle']);
  });
});

describe('RfqList — a read-only role', () => {
  function renderList(permissions: readonly string[], rows: unknown[] = []): void {
    getSpy.mockImplementation((path: string) => {
      if (path.startsWith('/api/v1/admin/quote-requests?')) {
        return Promise.resolve({ data: rows, pagination: { page: 1, pageSize: 25, total: rows.length } });
      }
      return Promise.resolve({ data: [] });
    });
    renderWithI18n(
      withSession(
        <MemoryRouter initialEntries={['/quote-requests']}>
          <RfqList />
        </MemoryRouter>,
        { session: adminSession({ permissions }) },
      ),
      { core: CORE_EN, quote_requests: QUOTE_EN },
    );
  }

  it('offers no create link and no saved-view writes to a holder of rfqs:read only, and lets them apply a view', async () => {
    renderList(READ_ONLY);
    expect(await screen.findByText(quote('list.emptyTitle'))).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: core('rfq.list.create') })).toBeNull();
    // The views the server lists them — the shared ones — can be chosen; saving and deleting cannot.
    expect(await screen.findByRole('combobox', { name: core('savedViews.label') })).toBeInTheDocument();
    expect(getSpy).toHaveBeenCalledWith('/api/v1/admin/quote-requests/list-views');
    expect(screen.queryByRole('button', { name: core('savedViews.save') })).toBeNull();
    expect(screen.queryByRole('button', { name: core('savedViews.delete') })).toBeNull();
  });

  it('offers both to a holder of rfqs:handle', async () => {
    renderList(HANDLER);
    expect(await screen.findByText(quote('list.emptyTitle'))).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: core('rfq.list.create') }).length).toBeGreaterThan(0);
    expect(await screen.findByRole('button', { name: core('savedViews.save') })).toBeInTheDocument();
  });
});

describe('RfqDetail — a read-only role', () => {
  it('shows a Pending quote with no Approve, no More menu, no Modify tab, no party change and read-only custom fields', async () => {
    renderDetail(READ_ONLY);
    await screen.findByRole('tablist');
    expect(await screen.findByText('Head Office SA')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: core('rfq.detail.approve') })).toBeNull();
    expect(screen.queryByRole('button', { name: core('common.action.more') })).toBeNull();
    expect(document.querySelector('[data-slot="detail-header-actions"]')).toBeNull();
    expect(screen.queryByRole('tab', { name: core('rfq.detail.tabs.modify') })).toBeNull();
    expect(screen.queryByRole('button', { name: quote('parties.change') })).toBeNull();
    expect(customFieldPanelProps.length).toBeGreaterThan(0);
    expect(customFieldPanelProps.every((props) => props['readOnly'] === true)).toBe(true);
  });

  it.each(['Pending', 'Approved', 'Expired', 'Canceled'])(
    'draws no empty action area on a %s quote, where nothing is offered',
    async (status) => {
      renderDetail(READ_ONLY, { status });
      await screen.findByRole('tablist');
      expect(document.querySelector('[data-slot="detail-header-actions"]')).toBeNull();
    },
  );

  it('offers all of it to a holder of rfqs:handle', async () => {
    renderDetail(HANDLER);
    await screen.findByRole('tablist');
    expect(await screen.findByRole('button', { name: core('rfq.detail.approve') })).toBeInTheDocument();
    expect(within(headerGroup()).getByRole('button', { name: core('common.action.more') })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: core('rfq.detail.tabs.modify') })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: quote('parties.change') })).toBeInTheDocument();
    expect(customFieldPanelProps.some((props) => props['readOnly'] === true)).toBe(false);
  });

  it('opens Overview, not the Modify editor, when the address asks for Modify', async () => {
    renderDetail(READ_ONLY, {}, '?tab=modify');
    await screen.findByRole('tablist');
    expect(screen.getByRole('tab', { name: core('rfq.detail.tabs.overview') })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByTestId('rfq-modify-panel')).toBeNull();
  });

  it('offers no Share on an unshared draft', async () => {
    renderDetail(READ_ONLY, { status: 'Created from admin', sharedWithCustomer: false, shareValidityDays: null });
    await screen.findByRole('tablist');
    expect(screen.queryByRole('button', { name: quote('share.action') })).toBeNull();
  });

  it('offers no basket step on an Approved quote', async () => {
    renderDetail(READ_ONLY, { status: 'Approved' });
    await screen.findByRole('tablist');
    expect(screen.queryByRole('button', { name: core('rfq.detail.convert.placeOrder') })).toBeNull();
  });

  it('says the deadline lapsed without offering to set a new one', async () => {
    renderDetail(READ_ONLY, { expiresAt: '2026-01-01T10:00:00.000Z' });
    await screen.findByRole('tablist');
    expect(screen.queryByRole('button', { name: core('rfq.detail.validity.lapsed.setNewDeadline') })).toBeNull();
  });

  it('shows the base-quote choice with its options disabled', async () => {
    renderDetail(READ_ONLY, {
      status: 'Created from admin',
      sharedWithCustomer: false,
      shareValidityDays: null,
      baseQuote: BASE,
      baseQuoteOutOfReach: false,
      baseQuoteOnShare: 'close',
      derivedQuotes: [],
      derivedQuotesOutOfReach: false,
    });
    await screen.findByRole('tablist');
    const radios = await screen.findAllByRole('radio');
    expect(radios.length).toBe(2);
    for (const radio of radios) expect(radio).toBeDisabled();
  });
});
