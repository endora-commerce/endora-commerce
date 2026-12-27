import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { SavedListView } from '@endora-commerce/contracts';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, withSession } from '../../helpers/render-with-session';
import { installOffsetParentShim } from '../../helpers/layout-shim';
import core from '../../../../packages/modules/_i18n/i18n/en.json';
import own from '../../../../packages/modules/quote_requests/i18n/en.json';

/**
 * `specs/199-quote-request-parties/` T046 (FR-005, FR-022, R3-R8) — the list shows each quote's
 * payer (or "payer not set"), branch, contact and currency; filters by payer, contact and currency;
 * keeps them in a saved view and empties them with *Clear filters*. Each total stays in its own
 * currency and nothing adds totals up. No payer links to an Organization's card (PQ-3).
 */

const LIST = '/api/v1/admin/quote-requests?';
const VIEWS_ENDPOINT = '/api/v1/admin/quote-requests/list-views';
const PAYER = '00000000-0000-4000-8000-0000000000e1';
const CONTACT = '00000000-0000-4000-8000-0000000000c1';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() }));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    useAuth: () => ({ me: { role: { code: 'platform_admin' } }, hasPermission: () => true }),
    apiClient: {
      get: (...args: unknown[]) => api.get(...args),
      post: (...args: unknown[]) => api.post(...args),
      put: (...args: unknown[]) => api.put(...args),
      patch: (...args: unknown[]) => api.patch(...args),
      delete: (...args: unknown[]) => api.delete(...args),
    },
  };
});

installOffsetParentShim();

const { RfqList } = await import('../../../../packages/modules/quote_requests/src/admin/pages/RfqList');

const OWN = own as Record<string, string>;
const CORE = core as Record<string, string>;

function row(n: number, extra: Record<string, unknown>) {
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    businessId: `RFQ-${n}`,
    organizationId: '00000000-0000-4000-8000-0000000000a1',
    organizationName: 'Branch North',
    customerAccountId: CONTACT,
    customerDisplayName: 'Old name',
    contactDisplayName: 'Anna Nowak',
    status: 'Pending',
    awaitingCustomerRevisionAcceptance: false,
    lineCount: 1,
    submittedAt: null,
    expiresAt: null,
    updatedAt: `2026-11-${String(n).padStart(2, '0')}T12:00:00Z`,
    version: 1,
    ...extra,
  };
}

const PARTIES_VIEW: SavedListView = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Head office in EUR',
  shared: false,
  ownerAdminUserId: '00000000-0000-4000-8000-0000000000b1',
  ownedByCaller: true,
  canModify: true,
  filters: { scope: 'all', payerOrganizationId: PAYER, customerAccountId: CONTACT, currency: 'EUR' },
};
const UNSEEN_PAYER = '00000000-0000-4000-8000-0000000000e9';
const UNSEEN_CONTACT = '00000000-0000-4000-8000-0000000000c9';
/** A saved view naming a payer and a contact no loaded row carries (checkpoint B D-4). */
const UNSEEN_VIEW: SavedListView = {
  ...PARTIES_VIEW,
  id: '33333333-3333-4333-8333-333333333333',
  name: 'Elsewhere',
  filters: { scope: 'all', payerOrganizationId: UNSEEN_PAYER, customerAccountId: UNSEEN_CONTACT },
};
const ODD_VIEW: SavedListView = { ...PARTIES_VIEW, id: '22222222-2222-4222-8222-222222222222', name: 'Odd', filters: { scope: 'all', currency: 'euro' } };

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  api.get.mockImplementation(async (path: string) => {
    if (path.startsWith(VIEWS_ENDPOINT)) return { data: [PARTIES_VIEW, ODD_VIEW, UNSEEN_VIEW] };
    if (path.startsWith('/api/v1/admin/organizations')) {
      return { data: [{ id: UNSEEN_PAYER, name: 'Faraway Payer', legalName: null, status: 'active', version: 1 }], pagination: { nextCursor: null } };
    }
    if (path.startsWith(LIST)) {
      const rows = [
        row(3, { payerOrganizationId: PAYER, payerName: 'Head Office SA', currency: 'EUR', amount: '100.00', agreement: 'agreed' }),
        row(2, { payerOrganizationId: null, payerName: null, currency: 'PLN', amount: '50.00', agreement: 'agreed' }),
        row(1, { payerOrganizationId: UNSEEN_PAYER, payerName: null, currency: 'PLN', amount: '10.00', agreement: 'agreed' }),
      ];
      return { data: rows, pagination: { page: 1, pageSize: 25, total: rows.length } };
    }
    return { data: [] };
  });
  api.post.mockImplementation(async (_path: string, body: Record<string, unknown>) => ({
    data: { ...PARTIES_VIEW, id: '55555555-5555-4555-8555-555555555555', name: String(body['name']), filters: {} },
  }));
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function renderList(): Promise<ReturnType<typeof userEvent.setup>> {
  const user = userEvent.setup();
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/quote-requests']}>
        <RfqList />
      </MemoryRouter>,
      { session: adminSession({ permissions: ['*'] }) },
    ),
    { core: CORE, quote_requests: OWN },
  );
  await screen.findByText('#RFQ-3');
  await screen.findByRole('option', { name: PARTIES_VIEW.name });
  return user;
}

function lastListRequest(): URLSearchParams {
  const paths = api.get.mock.calls
    .map(([path]) => path)
    .filter((path): path is string => typeof path === 'string' && path.startsWith(LIST));
  const last = paths[paths.length - 1];
  if (last === undefined) throw new Error('no list request');
  return new URLSearchParams(last.slice(LIST.length));
}

function rowOf(number: string): HTMLElement {
  const tableRow = screen.getAllByRole('link', { name: `#${number}` })[0]?.closest('tr');
  if (!tableRow) throw new Error(`no row for ${number}`);
  return tableRow;
}

describe('RfqList — payer, contact and currency (199 T046)', () => {
  it('shows payer, contact and currency per row, "payer not set" in words, and links no payer', async () => {
    await renderList();
    const withPayer = rowOf('RFQ-3');
    expect(within(withPayer).getByText('Head Office SA')).toBeInTheDocument();
    expect(within(withPayer).queryByRole('link', { name: 'Head Office SA' })).toBeNull();
    expect(within(withPayer).getByText('Anna Nowak')).toBeInTheDocument();
    expect(within(withPayer).getByText('EUR')).toBeInTheDocument();
    expect(within(rowOf('RFQ-2')).getByText(OWN['parties.payer.notSet']!)).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: OWN['list.column.payer']! })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: OWN['list.column.currency']! })).toBeInTheDocument();
  });

  it('keeps each total in its own currency and adds none up across currencies', async () => {
    await renderList();
    expect(within(rowOf('RFQ-3')).getByText(/100\.00 EUR/)).toBeInTheDocument();
    expect(within(rowOf('RFQ-2')).getByText(/50\.00 PLN/)).toBeInTheDocument();
    expect(screen.queryByText(/150[.,]00/)).toBeNull();
  });

  it('sends a well-formed currency only, says why a short one is not sent, and shows it as a filter', async () => {
    const user = await renderList();
    await user.click(screen.getByRole('button', { name: /^More filters/ }));
    const box = screen.getByLabelText(OWN['list.filter.currency']!);
    await user.type(box, 'eu');
    expect(box).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(OWN['list.filter.currencyInvalid']!)).toBeInTheDocument();
    expect(lastListRequest().has('currency')).toBe(false);
    await user.type(box, 'r');
    await waitFor(() => expect(lastListRequest().get('currency')).toBe('EUR'));
    expect(lastListRequest().get('page')).toBe('1');
    expect(screen.getByText(`${OWN['list.filter.currency']}: EUR`)).toBeInTheDocument();
  });

  it('restores payer, contact and currency from a saved view, drops a malformed currency, and clears them all', async () => {
    const user = await renderList();
    const views = screen.getByRole('combobox', { name: 'Saved views' });
    await user.selectOptions(views, PARTIES_VIEW.id);
    await waitFor(() => expect(lastListRequest().get('currency')).toBe('EUR'));
    expect(lastListRequest().get('payerOrganizationId')).toBe(PAYER);
    expect(lastListRequest().get('customerAccountId')).toBe(CONTACT);
    expect(screen.getByText(`${OWN['list.filter.payer']}: Head Office SA`)).toBeInTheDocument();
    expect(screen.getByText(`${OWN['list.filter.contact']}: Anna Nowak`)).toBeInTheDocument();

    await user.selectOptions(views, ODD_VIEW.id);
    await waitFor(() => expect(lastListRequest().has('payerOrganizationId')).toBe(false));
    expect(lastListRequest().has('currency')).toBe(false);

    await user.selectOptions(views, PARTIES_VIEW.id);
    await waitFor(() => expect(lastListRequest().get('currency')).toBe('EUR'));
    await user.click(screen.getAllByRole('button', { name: CORE['common.listToolbar.clearAll']! })[0]!);
    await waitFor(() => expect(lastListRequest().has('currency')).toBe(false));
    expect(lastListRequest().has('payerOrganizationId')).toBe(false);
    expect(lastListRequest().has('customerAccountId')).toBe(false);
  });

  it('stores payer, contact and currency in a saved view', async () => {
    const user = await renderList();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Saved views' }), PARTIES_VIEW.id);
    await waitFor(() => expect(lastListRequest().get('currency')).toBe('EUR'));
    await user.click(screen.getByRole('button', { name: 'Save view' }));
    const dialog = await screen.findByRole('dialog', { name: 'Save view' });
    await user.type(within(dialog).getByLabelText('Name'), 'Copy{Enter}');
    await waitFor(() => expect(api.post).toHaveBeenCalled());
    const body = api.post.mock.calls.find(([path]) => path === VIEWS_ENDPOINT)?.[1] as Record<string, unknown>;
    expect(body['filters']).toMatchObject({ payerOrganizationId: PAYER, customerAccountId: CONTACT, currency: 'EUR' });
  });

  // Checkpoint B D-4: no raw id fragment reaches the operator, in the column or in a filter chip.
  it('shows a dash, not an id fragment, for a payer the reply does not name', async () => {
    await renderList();
    const unnamed = rowOf('RFQ-1');
    expect(within(unnamed).queryByText(UNSEEN_PAYER.slice(0, 8))).toBeNull();
    expect(within(unnamed).getAllByText('—').length).toBeGreaterThan(0);
  });

  it('names a filter the loaded rows do not carry as unavailable, never by an id fragment', async () => {
    const user = await renderList();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Saved views' }), UNSEEN_VIEW.id);
    await waitFor(() => expect(lastListRequest().get('payerOrganizationId')).toBe(UNSEEN_PAYER));
    expect(screen.getByText(`${OWN['list.filter.payer']}: ${OWN['list.filter.nameUnavailable']}`)).toBeInTheDocument();
    expect(screen.getByText(`${OWN['list.filter.contact']}: ${OWN['list.filter.nameUnavailable']}`)).toBeInTheDocument();
    expect(screen.queryByText(new RegExp(UNSEEN_PAYER.slice(0, 8)))).toBeNull();
    expect(screen.queryByText(new RegExp(UNSEEN_CONTACT.slice(0, 8)))).toBeNull();
  });

  it('keeps the name of a payer picked in the filter, whatever rows answer', async () => {
    const user = await renderList();
    await user.click(screen.getByRole('button', { name: /^More filters/ }));
    const picker = screen.getByRole('combobox', { name: OWN['list.filter.payer']! });
    await user.click(picker);
    await user.type(picker, 'Far');
    await user.click(await screen.findByRole('option', { name: /Faraway Payer/ }));
    await waitFor(() => expect(lastListRequest().get('payerOrganizationId')).toBe(UNSEEN_PAYER));
    expect(screen.getByText(`${OWN['list.filter.payer']}: Faraway Payer`)).toBeInTheDocument();
  });

  // Checkpoint B QA nit: the pickers' own placeholders were clipped in the filter panel; the label
  // above each already names what it searches, so the placeholder is one short word.
  it('gives the organization, payer and contact filters a placeholder that fits', async () => {
    const user = await renderList();
    await user.click(screen.getByRole('button', { name: /^More filters/ }));
    for (const name of [OWN['list.filter.buyer']!, OWN['list.filter.payer']!, OWN['list.filter.contact']!]) {
      expect(screen.getByRole('combobox', { name })).toHaveAttribute('placeholder', OWN['list.filter.searchPlaceholder']!);
    }
  });

  // Owner manual test 2026-12-04, item 9: the currency box was a fixed narrow `w-24` beside
  // full-width neighbours; it now takes the panel column's width like them.
  it('gives the currency filter the width of its neighbours', async () => {
    const user = await renderList();
    await user.click(screen.getByRole('button', { name: /^More filters/ }));
    const box = screen.getByLabelText(OWN['list.filter.currency']!);
    expect(box.className).toContain('w-full');
    expect(box.className).not.toMatch(/\bw-(\d+|auto)\b/);
  });
});
