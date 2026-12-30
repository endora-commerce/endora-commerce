import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * Issue #2628 — the header note's section is titled after who created the request. A quote a
 * sales rep created in the admin carries a note written to the customer ("Note for the
 * customer"); a request the customer submitted carries the buyer's note ("Buyer note").
 *
 * The bundles are the shipped ones.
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
      post: vi.fn().mockResolvedValue({ data: [] }),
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
  return { ...actual, CustomFieldValuesPanel: () => null };
});

const { RfqDetail } = await import('../../../../packages/modules/quote_requests/src/admin/pages/RfqDetail');

type Language = 'en' | 'pl';
function bundle(module: string, language: Language): Record<string, string> {
  return JSON.parse(
    readFileSync(resolve(process.cwd(), `../packages/modules/${module}/i18n/${language}.json`), 'utf8'),
  ) as Record<string, string>;
}
const CORE = { en: bundle('_i18n', 'en'), pl: bundle('_i18n', 'pl') };
const QUOTE = { en: bundle('quote_requests', 'en'), pl: bundle('quote_requests', 'pl') };

/** The owner's wording (issue #2628). */
const TITLE = {
  forCustomer: { en: 'Note for the customer', pl: 'Notatka dla klienta' },
  fromBuyer: { en: 'Buyer note', pl: 'Uwagi kupującego' },
} as const;

const RFQ_ID = '00000000-0000-4000-8000-0000000000r1';
const NOTE = 'Delivery in two parts, please.';

function rfqPayload(createdByAdminUserId: string | null): Record<string, unknown> {
  return {
    id: RFQ_ID,
    businessId: 'RFQ-2628',
    organizationId: '00000000-0000-4000-8000-0000000000a1',
    customerAccountId: '00000000-0000-4000-8000-0000000000c1',
    salesChannelId: '00000000-0000-4000-8000-0000000000d1',
    organization: null,
    customer: { id: '00000000-0000-4000-8000-0000000000c1', firstName: 'Anna', lastName: 'Nowak', email: 'anna@example.test' },
    createdByAdminUserId,
    assignedAdminUserId: null,
    status: createdByAdminUserId ? 'Created from admin' : 'Submitted',
    awaitingCustomerRevisionAcceptance: false,
    currentRevisionNumber: 1,
    headerNote: NOTE,
    cancellationReason: null,
    customFieldValues: {},
    items: [],
    events: [],
    submittedAt: null,
    approvedAt: null,
    canceledAt: null,
    completedAt: null,
    expiredAt: null,
    expiresAt: null,
    convertedOrderId: null,
    sharedWithCustomer: false,
    sharedAt: null,
    shareValidityDays: 30,
    taxRate: 0,
    createdAt: '2026-12-16T10:00:00.000Z',
    updatedAt: '2026-12-16T10:00:00.000Z',
    version: 1,
  };
}

function renderDetail(
  payload: Record<string, unknown>,
  language: Language,
  permissions: string[] = ['rfqs:handle'],
): void {
  getSpy.mockImplementation((url: string) =>
    url === `/api/v1/admin/quote-requests/${RFQ_ID}` ? Promise.resolve({ data: payload }) : Promise.resolve({ data: [] }),
  );
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[`/quote-requests/${RFQ_ID}`]}>
        <Routes>
          <Route path="/quote-requests/:id" element={<RfqDetail />} />
        </Routes>
      </MemoryRouter>,
      {
        session: adminSession({ permissions }),
        presence: modulePresence({ present: ['quote_requests'] }),
        contributions: [],
      },
    ),
    { core: CORE[language], quote_requests: QUOTE[language] },
    { language },
  );
}

beforeEach(() => {
  getSpy.mockReset();
});

describe('RfqDetail — the header note is titled after who created the request (issue #2628)', () => {
  for (const language of ['en', 'pl'] as const) {
    it(`a quote a sales rep created reads as a note for the customer (${language})`, async () => {
      renderDetail(rfqPayload('00000000-0000-4000-8000-0000000000u1'), language);
      await screen.findByText(NOTE);
      expect(screen.getByText(TITLE.forCustomer[language])).toBeInTheDocument();
      expect(screen.queryByText(TITLE.fromBuyer[language])).toBeNull();
    });

    it(`a request the customer submitted reads as the buyer's note (${language})`, async () => {
      renderDetail(rfqPayload(null), language);
      await screen.findByText(NOTE);
      expect(screen.getByText(TITLE.fromBuyer[language])).toBeInTheDocument();
      expect(screen.queryByText(TITLE.forCustomer[language])).toBeNull();
    });
  }
});

describe('RfqDetail — the order placed from the quote', () => {
  const ORDER = '00000000-0000-4000-8000-0000000000f1';
  const ordered = { ...rfqPayload(null), status: 'Completed', convertedOrderId: ORDER };
  const link = (): HTMLElement | null => screen.queryByRole('link', { name: QUOTE.en['detail.order.link']! });

  it('is one click away for a role that reads orders', async () => {
    renderDetail(ordered, 'en', ['rfqs:handle', 'orders:read']);
    await screen.findByText(NOTE);
    expect(link()).toHaveAttribute('href', `/orders/${ORDER}`);
  });

  it.each([
    ['the role may not read orders', ordered, ['rfqs:handle']],
    ['there is no order yet', rfqPayload(null), ['rfqs:handle', 'orders:read']],
  ])('is not offered when %s', async (_why, payload, permissions) => {
    renderDetail(payload, 'en', permissions);
    await screen.findByText(NOTE);
    expect(link()).toBeNull();
  });
});
