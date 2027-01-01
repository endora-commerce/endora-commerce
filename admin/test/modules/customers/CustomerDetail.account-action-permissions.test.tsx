import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { installOffsetParentShim } from '../../helpers/layout-shim';

/**
 * Issue #3238 — each account action on the customer detail is offered only to a
 * role holding the code its route enforces: Block, Unblock, Reset password,
 * Delete and Restore `customers:manage`; Reset two-step verification
 * `mfa:reset`; Log in as customer `customers:impersonate`. A role holding none
 * of them reads the customer with no "More" menu at all.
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

vi.mock('../../../../packages/modules/customers/src/admin/panels/HistoryPanels', () => ({
  OrdersPanel: () => null,
  QuoteRequestsPanel: () => null,
  CartsPanel: () => null,
}));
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

function renderDetail(permissions: readonly string[], customer: Record<string, unknown> = {}): void {
  getSpy.mockImplementation((path: string) => {
    if (path === `/api/v1/admin/customers/${CUSTOMER_ID}`) return Promise.resolve({ data: { ...CUSTOMER, ...customer } });
    if (path === '/api/v1/admin/custom-fields/definitions?entityType=customer') return Promise.resolve({ data: [] });
    return Promise.reject(new Error(`unexpected GET ${path}`));
  });
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[`/customers/${CUSTOMER_ID}`]}>
        <Routes>
          <Route path="/customers/:id" element={<CustomerDetail />} />
        </Routes>
      </MemoryRouter>,
      {
        session: adminSession({ permissions: ['customers:read', ...permissions] }),
        presence: modulePresence({ present: ['customers', 'mfa'] }),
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

beforeEach(() => {
  getSpy.mockReset();
});

describe('CustomerDetail — account actions follow the codes their routes enforce (issue #3238)', () => {
  it('offers no "More" menu to a role that only reads customers', async () => {
    renderDetail([]);
    expect((await screen.findAllByText('ewa@buyer.test')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: MORE })).toBeNull();
  });

  it('offers Block, Reset password and Delete to customers:manage, and nothing it does not hold', async () => {
    renderDetail(['customers:manage']);
    expect(await menuEntries()).toEqual([
      T('detail.action.block'),
      T('detail.action.passwordReset'),
      T('detail.action.delete'),
    ]);
  });

  it('offers Reset two-step verification to mfa:reset alone', async () => {
    renderDetail(['mfa:reset']);
    expect(await menuEntries()).toEqual([T('detail.action.resetMfa')]);
  });

  it('offers Log in as customer to customers:impersonate alone', async () => {
    renderDetail(['customers:impersonate']);
    expect(await menuEntries()).toEqual([T('detail.action.impersonate')]);
  });

  it('offers no Unblock on a blocked account without customers:manage', async () => {
    renderDetail([], { blocked: true });
    expect((await screen.findAllByText('ewa@buyer.test')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: T('detail.action.unblock') })).toBeNull();
  });

  it('offers Unblock on a blocked account to customers:manage', async () => {
    renderDetail(['customers:manage'], { blocked: true });
    expect(await screen.findByRole('button', { name: T('detail.action.unblock') })).toBeInTheDocument();
  });

  it('offers no Restore on a deleted account without customers:manage', async () => {
    renderDetail([], { deleted: true });
    expect((await screen.findAllByText('ewa@buyer.test')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: T('detail.action.restore') })).toBeNull();
  });

  it('offers Restore on a deleted account to customers:manage', async () => {
    renderDetail(['customers:manage'], { deleted: true });
    expect(await screen.findByRole('button', { name: T('detail.action.restore') })).toBeInTheDocument();
  });
});
