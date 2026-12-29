import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import { branchSearchAnswer, chooseBranchAndContact, partyCandidatesAnswer, waitForContact } from '../../helpers/party-candidates';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { ORGANIZATION_CHANNEL_ID, organizationSalesChannelsAnswer } from '../../helpers/organization-sales-channels';
import { answerEveryLine, type ResolveBody } from './price-resolve-answer';

/**
 * The create-quote-request screen opened from another screen (feature 143,
 * US10): the query string may name where the request is being created from,
 * what to preselect, and where to go back to. Without any of it the screen
 * and its request are what they were.
 */

const getSpy = vi.fn();
const postSpy = vi.fn();
/** The quote-request creations posted (the price explanation posts too, feature 160). */
const creates = () => postSpy.mock.calls.filter(([path]) => path === '/api/v1/admin/quote-requests');
const navigateSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...a: unknown[]) => getSpy(...a),
      post: (...a: unknown[]) => postSpy(...a),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => navigateSpy };
});

const { RfqCreatePage } = await import(
  '../../../../packages/modules/quote_requests/src/admin/pages/RfqCreatePage'
);

const ORIGIN_ID = '00000000-0000-4000-8000-0000000000b1';
const ORGANIZATION_ID = '00000000-0000-4000-8000-0000000000a1';
const RETURN_TO = `/crm/opportunities/${ORIGIN_ID}?created=quote_request`;
const CUSTOMER = {
  id: '00000000-0000-4000-8000-0000000c0001',
  email: 'jan@acme.test',
  firstName: 'Jan',
  lastName: 'Kowalski',
  organizationId: ORGANIZATION_ID,
  organizationName: 'Acme',
};
const PRODUCT = { id: 'prod-1', sku: 'SKU-1', slug: 'p1', status: 'active', type: 'simple', name: 'Widget' };

const BUNDLE = passthroughBundle('core', [
  'rfqCreate.submit',
  'rfq.list.title',
  'common.action.back',
  'rfqCreate.items.quickSearch',
  'rfqCreate.field.agreedUnitPrice',
  'rfqCreate.field.customer',
]);

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
  navigateSpy.mockReset();
  getSpy.mockImplementation((path: string) => {
    const channels = organizationSalesChannelsAnswer(path);
    if (channels) return channels;
    const parties = partyCandidatesAnswer(path, [CUSTOMER]) ?? branchSearchAnswer(path, [CUSTOMER]);
    if (parties) return parties;
    if (path === '/api/v1/admin/customers/00000000-0000-4000-8000-0000000c0001') return Promise.resolve({ data: CUSTOMER });
    if (path.startsWith('/api/v1/admin/customers')) return Promise.resolve({ data: [CUSTOMER] });
    if (path.startsWith('/api/v1/admin/catalog/products')) return Promise.resolve({ data: [PRODUCT] });
    return Promise.resolve({ data: [] });
  });
  postSpy.mockImplementation((path: string, body?: unknown) =>
    Promise.resolve(
      path === '/api/v1/admin/price-books/resolve'
        ? answerEveryLine(body as ResolveBody, () => '10.00')
        : { data: { id: 'new-rfq-1' } },
    ),
  );
});

function renderPage(params: Record<string, string> = {}): void {
  const query = new URLSearchParams(params).toString();
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[`/quote-requests/new${query ? `?${query}` : ''}`]}>
        <RfqCreatePage />
      </MemoryRouter>,
      {
        session: adminSession({ permissions: ['*'] }),
        presence: modulePresence({ present: ['quote_requests'] }),
      },
    ),
    BUNDLE,
  );
}

/** One priced line, added through the quick search (feature 145), then submit. */
async function addLineAndSubmit(): Promise<void> {
  const quick = screen.getByRole('combobox', { name: 'rfqCreate.items.quickSearch' });
  await userEvent.type(quick, 'Wid');
  await userEvent.click(await screen.findByRole('option', { name: /Widget/ }));
  await waitFor(() =>
    expect(screen.getByRole('textbox', { name: 'rfqCreate.field.agreedUnitPrice Widget' })).toHaveValue('10.00'),
  );
  const submit = screen.getByText('rfqCreate.submit');
  await waitFor(() => expect(submit).not.toBeDisabled());
  await userEvent.click(submit);
}

describe('RfqCreatePage opened with an origin', () => {
  it('names the branch search by its visible label, not a developer id (#1475)', async () => {
    renderPage();
    const label = document.querySelector('label[for="organizationId"]');
    expect(label?.textContent).toBeTruthy();
    const picker = await screen.findByRole('combobox', { name: label!.textContent! });
    expect(picker).toHaveAttribute('id', 'organizationId');
    expect(picker).not.toHaveAttribute('aria-label');
  });

  it('preselects the customer, sends the origin, and returns to where it came from', async () => {
    renderPage({
      originType: 'crm_opportunity',
      originId: ORIGIN_ID,
      organizationId: ORGANIZATION_ID,
      customerAccountId: '00000000-0000-4000-8000-0000000c0001',
      returnTo: RETURN_TO,
    });
    // The picker is not touched: the customer arrives chosen, by name.
    await waitForContact(CUSTOMER.id);
    await addLineAndSubmit();

    expect(postSpy).toHaveBeenCalledWith('/api/v1/admin/quote-requests', {
      organizationId: ORGANIZATION_ID,
      customerAccountId: '00000000-0000-4000-8000-0000000c0001',
      payerOrganizationId: ORGANIZATION_ID,
      salesChannelId: ORGANIZATION_CHANNEL_ID,
      items: [{ productId: 'prod-1', quantity: 1, agreedUnitPrice: 10 }],
      origin: { type: 'crm_opportunity', id: ORIGIN_ID },
    });
    await waitFor(() =>
      expect(navigateSpy).toHaveBeenCalledWith(RETURN_TO, {
        state: { createdDocument: { id: 'new-rfq-1' } },
      }),
    );
  });

  it('opened with an organization, takes it as the branch and offers its contacts before anything is typed', async () => {
    renderPage({ originType: 'crm_opportunity', originId: ORIGIN_ID, organizationId: ORGANIZATION_ID });
    await waitFor(() =>
      expect(getSpy).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`^/api/v1/admin/quote-requests/party-candidates\\?organizationId=${ORGANIZATION_ID}`))),
    );
    await waitFor(() => expect(document.getElementById('customerAccountId')).not.toBeNull());
    // No customer search: the branch's contacts come from its candidates.
    expect(getSpy.mock.calls.some(([path]) => String(path).startsWith('/api/v1/admin/customers?'))).toBe(false);
  });

  it('leads back to where it came from', async () => {
    renderPage({ returnTo: RETURN_TO });
    // Not "Quote requests": it does not lead there.
    expect(screen.getByRole('link', { name: /common.action.back/ })).toHaveAttribute('href', RETURN_TO);
    expect(screen.queryByRole('link', { name: /rfq.list.title/ })).toBeNull();
  });

  it.each(['https://evil.example/x', '//evil.example/x', '/\t/evil.example', '/\nfoo', '/\\evil'])(
    'does not follow a return address that leaves the application: %s',
    async (returnTo) => {
      renderPage({ returnTo });
      expect(screen.getByRole('link', { name: /rfq.list.title/ })).toHaveAttribute('href', '/quote-requests');
    },
  );

  it('sends no origin for one that is not well-formed', async () => {
    renderPage({ originType: 'crm_opportunity', originId: 'nope', customerAccountId: '00000000-0000-4000-8000-0000000c0001' });
    await waitForContact(CUSTOMER.id);
    await addLineAndSubmit();
    const [, body] = creates()[0] ?? [];
    expect(body).not.toHaveProperty('origin');
    await waitFor(() => expect(navigateSpy).toHaveBeenCalledWith('/quote-requests/new-rfq-1'));
  });
});

describe('RfqCreatePage opened on its own', () => {
  it('sends the request it always sent, and goes to the new quote request', async () => {
    renderPage();
    await chooseBranchAndContact('Acme', CUSTOMER.id);
    await addLineAndSubmit();

    expect(creates()).toHaveLength(1);
    expect(postSpy).toHaveBeenCalledWith('/api/v1/admin/quote-requests', {
      organizationId: ORGANIZATION_ID,
      customerAccountId: '00000000-0000-4000-8000-0000000c0001',
      payerOrganizationId: ORGANIZATION_ID,
      salesChannelId: ORGANIZATION_CHANNEL_ID,
      items: [{ productId: 'prod-1', quantity: 1, agreedUnitPrice: 10 }],
    });
    await waitFor(() => expect(navigateSpy).toHaveBeenCalledWith('/quote-requests/new-rfq-1'));
    // No read of a customer nobody named.
    expect(getSpy.mock.calls.some(([path]) => String(path).startsWith('/api/v1/admin/customers'))).toBe(false);
  });
});
