import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { installOffsetParentShim } from '../../helpers/layout-shim';
import { CASE_180 } from './return-detail-fixture';
import en from '../../../../packages/modules/_i18n/i18n/en.json';
import returnsEn from '../../../../packages/modules/returns/i18n/en.json';

/** Issue #3791 — what the customer said about each line, and who filed the case. */

installOffsetParentShim();

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() }));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => api.get(...args),
      post: (...args: unknown[]) => api.post(...args),
      put: (...args: unknown[]) => api.put(...args),
      patch: (...args: unknown[]) => api.patch(...args),
      delete: (...args: unknown[]) => api.delete(...args),
    },
  };
});

const { ReturnDetail } = await import('../../../../packages/modules/returns/src/admin/pages/ReturnDetail');

const ITEM = {
  id: 'i1',
  orderItemId: 'oi1',
  productId: 'p1',
  productName: 'Drill X200',
  quantity: 1,
  reasonId: 'reason-1',
  description: 'First line\n<b>second</b> line',
  inspectionOutcome: null,
  defaultRefundAmount: 0,
  approvedRefundAmount: 0,
  serialNumber: 'SN-778',
};
const EMPTY = { ...ITEM, id: 'i2', productName: 'Gloves', reasonId: null, description: null, serialNumber: null };
const REASONS = [{ id: 'reason-1', label: { en: 'Damaged', pl: 'Uszkodzony' }, appliesTo: 'both', isActive: false, weight: 1 }];
const PARTIES = {
  customer: { id: 'c1', name: 'Ewa Nowak' },
  organization: { id: 'o1', name: 'Acme', hasPage: true },
};

let rc: Record<string, unknown>;

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  rc = { ...CASE_180, items: [ITEM, EMPTY], ...PARTIES };
  api.get.mockImplementation((path: string) => {
    if (path === '/api/v1/admin/returns/r1') return Promise.resolve({ data: rc });
    if (path === '/api/v1/admin/returns/statuses') return Promise.resolve({ data: { statuses: [], transitions: [] } });
    if (path === '/api/v1/admin/returns/reasons') return Promise.resolve({ data: REASONS });
    return Promise.resolve({ data: [] });
  });
});

async function renderDetail(permissions = ['returns:read', 'customers:read'], present = ['returns', 'customers', 'organizations']): Promise<void> {
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/returns/r1']}>
        <Routes>
          <Route path="/returns/:id" element={<ReturnDetail />} />
        </Routes>
      </MemoryRouter>,
      { session: adminSession({ permissions }), presence: modulePresence({ present }) },
    ),
    { core: en as Record<string, string>, returns: returnsEn as Record<string, string> },
  );
  await screen.findByText('Drill X200');
}

const rowOf = (product: string): HTMLElement => screen.getByText(product).closest('tr')!;

describe('ReturnDetail — what the customer said about a line', () => {
  it('shows the reason (switched off since), the description as typed and the serial number', async () => {
    await renderDetail();
    const row = within(rowOf('Drill X200'));
    expect(row.getByText('Damaged')).toBeInTheDocument();
    expect(row.getByText('SN-778')).toBeInTheDocument();
    const description = row.getByText(/First line/);
    expect(description.textContent).toBe('First line\n<b>second</b> line');
    expect(description).toHaveClass('whitespace-pre-wrap');
  });

  it('draws nothing for a line without them', async () => {
    await renderDetail();
    expect(rowOf('Gloves').querySelector('dl')).toBeNull();
  });
});

describe('ReturnDetail — who filed the case', () => {
  it('links the customer and the organization for an administrator who may open them', async () => {
    await renderDetail();
    expect(screen.getByRole('link', { name: 'Ewa Nowak' })).toHaveAttribute('href', '/customers/c1');
    expect(screen.getByRole('link', { name: 'Acme' })).toHaveAttribute('href', '/organizations/o1');
  });

  it('names them as text without customers:read', async () => {
    await renderDetail(['returns:read']);
    expect(screen.getByText('Ewa Nowak').closest('a')).toBeNull();
    expect(screen.getByText('Acme').closest('a')).toBeNull();
  });

  it('names as text what has no page: a deleted organization, a customer while the customers module is off', async () => {
    rc = { ...rc, organization: { ...PARTIES.organization, hasPage: false } };
    await renderDetail(undefined, ['returns', 'organizations']);
    expect(screen.getByText('Ewa Nowak').closest('a')).toBeNull();
    expect(screen.getByText('Acme').closest('a')).toBeNull();
  });

  it('draws no row for one it does not know', async () => {
    rc = { ...rc, customer: null, organization: null };
    await renderDetail();
    expect(screen.queryByText('Customer')).toBeNull();
    expect(screen.queryByText('Organization')).toBeNull();
  });
});
