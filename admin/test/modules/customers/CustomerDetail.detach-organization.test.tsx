import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { answerConfirm } from '../../helpers/confirm-dialog';
import { installOffsetParentShim } from '../../helpers/layout-shim';

/**
 * Issue #3239 — *Detach from organization* on the customer page acted on one
 * click, said nothing afterwards, and was offered where it changes nothing (a
 * customer whose organization is their own personal one) and to a role that
 * may not detach. It now asks in the kit's `ConfirmDialog`, naming the customer,
 * the organization and what follows, with focus on Cancel; the request runs
 * inside the dialog, so a refusal stays there; a status line says what
 * happened. The request and the permission it needs are unchanged.
 */

installOffsetParentShim();

const getSpy = vi.fn();
const deleteSpy = vi.fn();
const postSpy = vi.fn();
const OTHER_ID = '00000000-0000-4000-8000-00000000b0b0';

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: (...args: unknown[]) => postSpy(...args),
      put: vi.fn(),
      patch: vi.fn(),
      delete: (...args: unknown[]) => deleteSpy(...args),
    },
  };
});

vi.mock('@endora-commerce/admin-kit/components', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/components')>(
    '@endora-commerce/admin-kit/components',
  );
  return {
    ...actual,
    // Stands for picking another company in the organization picker.
    OrganizationPicker: ({ onChange }: { onChange: (id: string | null) => void }) => (
      <button type="button" onClick={() => onChange(OTHER_ID)}>
        pick Beta Trade
      </button>
    ),
    CustomerGroupPicker: () => null,
  };
});

vi.mock('../../../../packages/modules/customers/src/admin/panels/HistoryPanels', () => ({
  OrdersPanel: () => null,
  QuoteRequestsPanel: () => null,
  CartsPanel: () => null,
}));

vi.mock('../../../../packages/modules/customers/src/admin/panels/ManagementPanels', async () => {
  const actual = await vi.importActual<
    typeof import('../../../../packages/modules/customers/src/admin/panels/ManagementPanels')
  >('../../../../packages/modules/customers/src/admin/panels/ManagementPanels');
  return { ...actual, AddressesPanel: () => null };
});

const { CustomerDetail } = await import('../../../../packages/modules/customers/src/admin/pages/CustomerDetail');

function read(path: string): Record<string, string> {
  return JSON.parse(readFileSync(resolve(process.cwd(), path), 'utf8')) as Record<string, string>;
}
const BUNDLE = {
  core: read('../packages/modules/_i18n/i18n/en.json'),
  customers: read('../packages/modules/customers/i18n/en.json'),
};
const DETACH = BUNDLE.customers['detail.org.unassign'] as string;

const CUSTOMER_ID = '00000000-0000-4000-8000-000000003239';
const COMPANY_ID = '00000000-0000-4000-8000-00000000c0de';
const PERSONAL_ID = '00000000-0000-4000-8000-00000000beef';

function customer(organizationId: string, organizationName: string) {
  return {
    id: CUSTOMER_ID,
    email: 'ewa@buyer.test',
    firstName: 'Ewa',
    lastName: 'Nowak',
    organizationId,
    organizationName,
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
}

/** The customer starts in `start`; after a detach the read answers the personal organization. */
function renderDetail(options: { start: 'company' | 'personal'; permissions?: string[] }): void {
  let current = options.start === 'company' ? customer(COMPANY_ID, 'Acme B2B') : customer(PERSONAL_ID, 'Ewa Nowak');
  deleteSpy.mockImplementation(async () => {
    current = customer(PERSONAL_ID, 'Ewa Nowak');
    return { data: { id: CUSTOMER_ID, organizationId: PERSONAL_ID } };
  });
  postSpy.mockImplementation(async () => {
    current = customer(OTHER_ID, 'Beta Trade');
    return { data: { id: CUSTOMER_ID, organizationId: OTHER_ID } };
  });
  getSpy.mockImplementation((path: string) => {
    if (path === `/api/v1/admin/customers/${CUSTOMER_ID}`) return Promise.resolve({ data: current });
    if (path === `/api/v1/admin/organizations/${COMPANY_ID}`)
      return Promise.resolve({ data: { id: COMPANY_ID, name: 'Acme B2B', isPersonal: false } });
    if (path === `/api/v1/admin/organizations/${OTHER_ID}`)
      return Promise.resolve({ data: { id: OTHER_ID, name: 'Beta Trade', isPersonal: false } });
    if (path === `/api/v1/admin/organizations/${PERSONAL_ID}`)
      return Promise.resolve({ data: { id: PERSONAL_ID, name: 'Ewa Nowak', isPersonal: true } });
    if (path.startsWith('/api/v1/admin/custom-fields/definitions')) return Promise.resolve({ data: [] });
    return Promise.resolve({ data: [], items: [] });
  });
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[`/customers/${CUSTOMER_ID}`]}>
        <Routes>
          <Route path="/customers/:id" element={<CustomerDetail />} />
        </Routes>
      </MemoryRouter>,
      {
        session: adminSession({ permissions: options.permissions ?? ['customers:read', 'customers:manage'] }),
        presence: modulePresence({ present: ['customers', 'organizations'] }),
        contributions: [],
      },
    ),
    BUNDLE,
    { language: 'en' },
  );
}

/** The page's status line for the organization field (the page holds other status regions). */
function orgStatus(): HTMLElement {
  const el = document.getElementById('customer-organization-status');
  if (!el) throw new Error('no organization status line');
  expect(el).toHaveAttribute('role', 'status');
  return el;
}

beforeEach(() => {
  getSpy.mockReset();
  deleteSpy.mockReset();
  postSpy.mockReset();
});

describe('CustomerDetail — detaching a customer from the organization (#3239)', () => {
  it('asks first, naming the customer, the organization and what follows; Cancel detaches nothing', async () => {
    renderDetail({ start: 'company' });
    await userEvent.click(await screen.findByRole('button', { name: DETACH }));

    const dialog = await screen.findByRole('dialog', { name: 'Detach Ewa Nowak from Acme B2B?' });
    expect(dialog).toHaveTextContent('ewa@buyer.test');
    expect(dialog).toHaveTextContent('Acme B2B');
    expect(dialog).toHaveTextContent('personal account');
    expect(within(dialog).getAllByRole('button')[0]).toHaveFocus();
    await answerConfirm(false);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(deleteSpy).not.toHaveBeenCalled();
  });

  it('detaches on confirm, then says what happened', async () => {
    renderDetail({ start: 'company' });
    await userEvent.click(await screen.findByRole('button', { name: DETACH }));
    await answerConfirm(true);

    await waitFor(() =>
      expect(deleteSpy).toHaveBeenCalledWith(`/api/v1/admin/customers/${CUSTOMER_ID}/organization`),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(
      await screen.findByText('Ewa Nowak is no longer in Acme B2B and now has their own personal account.'),
    ).toBeInTheDocument();
  });

  it('announces the outcome in a status line that stays mounted while the field remounts', async () => {
    renderDetail({ start: 'company' });
    await userEvent.click(await screen.findByRole('button', { name: DETACH }));
    const status = orgStatus();
    expect(status).toHaveTextContent('');
    await answerConfirm(true);

    await waitFor(() => expect(status).toHaveTextContent('Ewa Nowak is no longer in Acme B2B'));
    expect(status.isConnected).toBe(true);
  });

  it('clears the message once the customer is assigned to another organization', async () => {
    renderDetail({ start: 'company' });
    await userEvent.click(await screen.findByRole('button', { name: DETACH }));
    await answerConfirm(true);
    const status = orgStatus();
    await waitFor(() => expect(status).toHaveTextContent('no longer in Acme B2B'));

    await userEvent.click(screen.getByRole('button', { name: 'pick Beta Trade' }));
    await userEvent.click(screen.getByRole('button', { name: BUNDLE.customers['detail.org.assign'] as string }));

    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith(`/api/v1/admin/customers/${CUSTOMER_ID}/organization`, {
        organizationId: OTHER_ID,
      }),
    );
    await waitFor(() => expect(status).toHaveTextContent(''));
    expect(status.textContent).toBe('');
  });

  it('a refusal stays in the dialog', async () => {
    renderDetail({ start: 'company' });
    deleteSpy.mockRejectedValue(
      new ApiError(409, { error: { code: 'ORG_OWNER_DEPLETION', message: 'This customer is the last administrator.' } } as never),
    );
    await userEvent.click(await screen.findByRole('button', { name: DETACH }));
    const dialog = await answerConfirm(true);
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('This customer is the last administrator.'));
    expect(screen.getByRole('dialog')).toBe(dialog);
  });

  it('is not offered for a customer whose organization is their own personal one', async () => {
    renderDetail({ start: 'personal' });
    await waitFor(() =>
      expect(getSpy).toHaveBeenCalledWith(`/api/v1/admin/organizations/${PERSONAL_ID}`),
    );
    await screen.findByText(BUNDLE.customers['detail.field.organization'] as string);
    expect(screen.queryByRole('button', { name: DETACH })).toBeNull();
  });

  it('is not offered while it is still unknown whether the organization is a personal one', async () => {
    renderDetail({ start: 'personal' });
    const answer = getSpy.getMockImplementation()!;
    getSpy.mockImplementation((path: string) =>
      path === `/api/v1/admin/organizations/${PERSONAL_ID}` ? new Promise(() => undefined) : answer(path),
    );
    await screen.findByText(BUNDLE.customers['detail.field.organization'] as string);
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith(`/api/v1/admin/organizations/${PERSONAL_ID}`));
    expect(screen.queryByRole('button', { name: DETACH })).toBeNull();
  });

  it('is offered as before when the organization cannot be read', async () => {
    renderDetail({ start: 'company' });
    const answer = getSpy.getMockImplementation()!;
    getSpy.mockImplementation((path: string) =>
      path === `/api/v1/admin/organizations/${COMPANY_ID}` ? Promise.reject(new Error('unavailable')) : answer(path),
    );
    expect(await screen.findByRole('button', { name: DETACH })).toBeInTheDocument();
  });

  it('is not offered to a role that may not manage customers', async () => {
    renderDetail({ start: 'company', permissions: ['customers:read'] });
    await screen.findByText(BUNDLE.customers['detail.field.organization'] as string);
    expect(screen.queryByRole('button', { name: DETACH })).toBeNull();
  });
});
