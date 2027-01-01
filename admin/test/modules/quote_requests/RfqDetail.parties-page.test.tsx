import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { renderRfqDetail, rfqPayload } from './rfq-reference-fixtures';

/**
 * `specs/199-quote-request-parties/` T045 — the detail page itself wires the parties card and
 * the document currency from the quote reply (FR-002, FR-020), and an older reply without
 * them still renders.
 */

const getSpy = vi.fn();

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
  return { ...actual, CustomFieldValuesPanel: () => null, ProductPicker: () => null };
});

const { RfqDetail } = await import('../../../../packages/modules/quote_requests/src/admin/pages/RfqDetail');

const ADDRESS = { recipientName: 'Acc', street: 'Main 1', city: 'Gdańsk', postalCode: '80-001', country: 'PL' };
const PARTIES = {
  branch: { organizationId: '00000000-0000-4000-8000-0000000000a1', name: 'Branch North', taxId: '1111111111', address: ADDRESS, deleted: false },
  payer: { organizationId: '00000000-0000-4000-8000-0000000000a2', name: 'Head Office SA', taxId: '2222222222', address: ADDRESS, kind: 'root', deleted: false },
  contact: { customerAccountId: '00000000-0000-4000-8000-0000000000c1', name: 'Anna Nowak', email: 'anna@example.test', organizationId: '00000000-0000-4000-8000-0000000000a1', role: 'branch', status: 'active' },
  payerFixedAt: null,
  payerChangeable: 'open',
};

function answer(extra: Record<string, unknown>, item: Parameters<typeof rfqPayload>[0] = {}): void {
  getSpy.mockImplementation((url: string) =>
    url.startsWith('/api/v1/admin/quote-requests/') && !url.includes('party-candidates')
      ? Promise.resolve({ data: { ...rfqPayload(item), ...extra } })
      : Promise.resolve({ data: {} }),
  );
}

beforeEach(() => {
  getSpy.mockReset();
});

describe('RfqDetail — parties and currency on the page', () => {
  it('shows the parties card and the document currency from the reply', async () => {
    answer({ parties: PARTIES, currency: 'EUR' }, { agreedUnitPrice: 110 });
    renderRfqDetail(RfqDetail);
    expect(await screen.findByText('Head Office SA')).toBeInTheDocument();
    expect(screen.getByText('Branch North')).toBeInTheDocument();
    expect(screen.getByText('Anna Nowak')).toBeInTheDocument();
    expect(screen.getByText('quote_requests.parties.currencyValue')).toBeInTheDocument();
    expect(screen.getByText('quote_requests.parties.contact')).toBeInTheDocument();
    // The totals are money in the document currency, not the line currency (FR-020).
    expect(document.body).toHaveTextContent(/€220\.00/);
  });

  it('an older reply without parties renders without the card', async () => {
    answer({});
    renderRfqDetail(RfqDetail);
    expect(await screen.findByText('Widget')).toBeInTheDocument();
    expect(screen.queryByText('quote_requests.parties.contact')).not.toBeInTheDocument();
  });
});
