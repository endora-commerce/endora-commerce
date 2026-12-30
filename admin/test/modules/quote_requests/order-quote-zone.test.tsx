import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import quotesEn from '../../../../packages/modules/quote_requests/i18n/en.json';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, renderWithSession } from '../../helpers/render-with-session';

/** An order names the quote it was placed from, and leads to it. */
const api = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@endora-commerce/admin-kit/lib', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  apiClient: api,
}));

const { AdminZone } = await import('@endora-commerce/admin-kit/zones');
const { contributions } = await import('@endora-commerce/mod-quote-requests/admin');
const { OrderQuote } = await import('../../../../packages/modules/quote_requests/src/admin/zones/OrderQuote');

const ORDER = '11111111-2222-4333-8444-555555555555';
const render = (): unknown =>
  renderWithI18n(<MemoryRouter><OrderQuote orderId={ORDER} /></MemoryRouter>, { quote_requests: quotesEn });

beforeEach(() => {
  api.get.mockReset();
});

describe('the quote on the order screen', () => {
  it('leads to the quote', async () => {
    api.get.mockResolvedValue({ data: [{ id: 'q-1', businessId: 'RFQ-7' }] });
    render();
    expect(await screen.findByRole('link', { name: 'RFQ-7' })).toHaveAttribute('href', '/quote-requests/q-1');
    expect(api.get).toHaveBeenCalledWith(expect.stringContaining(`convertedOrderId=${ORDER}`));
  });

  it('says that there is none', async () => {
    api.get.mockResolvedValue({ data: [] });
    render();
    expect(await screen.findByText(quotesEn['orderQuote.none'])).toBeInTheDocument();
  });

  it('says that it could not be read', async () => {
    api.get.mockRejectedValue(new Error('network'));
    render();
    expect(await screen.findByRole('alert')).toHaveTextContent(quotesEn['orderQuote.failed']);
  });
});

describe('the zone on the order screen', () => {
  const renderZone = (options: { present?: string[]; permissions?: string[] } = {}): unknown =>
    renderWithSession(
      <MemoryRouter>
        <p>host</p>
        <AdminZone name="order.detail.sidebar" props={{ orderId: ORDER }} />
      </MemoryRouter>,
      {
        session: adminSession({ permissions: options.permissions ?? ['orders:read', 'rfqs:read'] }),
        presence: modulePresence({ present: options.present ?? ['orders', 'quote_requests'] }),
        contributions: [{ moduleId: 'quote_requests', contributions }],
        bundle: { quote_requests: quotesEn },
      },
    );

  it('shows the quote while the module is on', async () => {
    api.get.mockResolvedValue({ data: [{ id: 'q-1', businessId: 'RFQ-7' }] });
    renderZone();
    expect(await screen.findByRole('link', { name: 'RFQ-7' })).toBeInTheDocument();
  });

  it.each([
    ['the module is switched off', { present: ['orders'] }],
    ['the role may not read quotes', { permissions: ['orders:read'] }],
  ])('shows and reads nothing while %s', async (_name, options) => {
    renderZone(options);
    expect(await screen.findByText('host')).toBeInTheDocument();
    expect(screen.queryByText(quotesEn['orderQuote.title'])).toBeNull();
    expect(api.get.mock.calls.filter(([url]) => String(url).includes('quote-requests'))).toEqual([]);
  });
});
