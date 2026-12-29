import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { installOffsetParentShim } from '../../helpers/layout-shim';

/**
 * Issue #3845 — the customer's page without the module that serves a part of it: the quote requests
 * of the Activity tab go with `quote_requests`, *Reset two-step verification* with `mfa`.
 */

installOffsetParentShim();

const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: vi.fn(),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

vi.mock('../../../../packages/modules/customers/src/admin/panels/ManagementPanels', () => ({
  OrganizationAssignmentField: () => null,
  CustomerGroupField: () => null,
  AddressesPanel: () => null,
}));
const { CustomerDetail } = await import('../../../../packages/modules/customers/src/admin/pages/CustomerDetail');

function read(path: string): Record<string, string> {
  return JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8')) as Record<string, string>;
}
const EN = read('../packages/modules/customers/i18n/en.json');
const CORE_EN = read('../packages/modules/_i18n/i18n/en.json');
const T = (key: string): string => {
  const value = EN[key];
  if (value === undefined) throw new Error(`no customers key ${key}`);
  return value;
};
const MORE = CORE_EN['common.action.more'] as string;

const CUSTOMER_ID = '00000000-0000-4000-8000-000000003238';
const CUSTOMER = {
  id: CUSTOMER_ID,
  email: 'ewa@buyer.test',
  firstName: 'Ewa',
  lastName: 'Nowak',
  organizationId: null,
  organizationName: null,
  customerGroupId: null,
  customerGroupName: null,
  blocked: false,
  deleted: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  lastLoginAt: null,
  preferredLanguage: null,
  block: null,
  deletion: null,
  customFieldValues: {},
};

function renderDetail(present: readonly string[], tab = ''): void {
  getSpy.mockImplementation((path: string) => {
    if (path === `/api/v1/admin/customers/${CUSTOMER_ID}`) return Promise.resolve({ data: CUSTOMER });
    if (path === '/api/v1/admin/custom-fields/definitions?entityType=customer') return Promise.resolve({ data: [] });
    if (path.endsWith('/carts')) return Promise.resolve({ data: { current: null, abandoned: [] } });
    return Promise.resolve({ data: [] });
  });
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[`/customers/${CUSTOMER_ID}${tab}`]}>
        <Routes>
          <Route path="/customers/:id" element={<CustomerDetail />} />
        </Routes>
      </MemoryRouter>,
      {
        session: adminSession({ permissions: ['*'] }),
        presence: modulePresence({ present: ['customers', ...present] }),
        contributions: [],
      },
    ),
    {
      core: CORE_EN,
      customers: EN,
    },
  );
}

/** The entries of the header's "More" menu, by name. */
async function menuEntries(): Promise<string[]> {
  await userEvent.click(await screen.findByRole('button', { name: MORE }));
  const menu = await screen.findByRole('menu');
  return within(menu)
    .getAllByRole('menuitem')
    .map((item) => item.textContent ?? '');
}

const asked = (part: string): string[] => getSpy.mock.calls.map(([path]) => String(path)).filter((path) => path.includes(part));

beforeEach(() => {
  getSpy.mockReset();
});

describe('CustomerDetail — without the module that serves it (#3845)', () => {
  it('lists the quote requests on Activity while the module is on', async () => {
    renderDetail(['quote_requests'], '?tab=activity');
    expect(await screen.findByRole('heading', { name: T('detail.rfqs.title') })).toBeInTheDocument();
    expect(asked('/quote-requests')).toHaveLength(1);
  });

  it('has no quote requests section and asks for none while it is off; the orders stay', async () => {
    renderDetail([], '?tab=activity');
    expect(await screen.findByRole('heading', { name: T('detail.orders.title') })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: T('detail.rfqs.title') })).toBeNull();
    expect(asked('/quote-requests')).toEqual([]);
  });

  it('offers Reset two-step verification only while mfa is on', async () => {
    renderDetail(['mfa']);
    expect(await menuEntries()).toContain(T('detail.action.resetMfa'));
    cleanup();
    renderDetail([]);
    const entries = await menuEntries();
    expect(entries).toContain(T('detail.action.block'));
    expect(entries).not.toContain(T('detail.action.resetMfa'));
  });
});
