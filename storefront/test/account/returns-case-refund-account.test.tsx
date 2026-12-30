import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { visibleText } from './i18n/text';

/**
 * Issue #905 — the customer's own case page names the account their refund goes to, masked as the
 * receipt shows it, for as long as the shop keeps the number; once it is cleared, nothing.
 */
let locale = 'en-US';
let detail: Record<string, unknown>;
let me = 'me';

vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => 'session-cookie' }));
vi.mock('../../lib/server-context', () => ({ getServerContext: async () => ({ locale, ctx: { locale } }) }));
vi.mock('../../lib/i18n/navigation', () => ({
  localeRedirect: async (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  localizedPath: async (path: string) => path,
}));
vi.mock('../../lib/api/account', () => ({
  getMe: async () => ({
    customerAccount: { id: me, email: 'ewa@example.com', permissions: ['returns.create', 'returns.view_organization'] },
    organization: null,
    impersonation: null,
  }),
}));
vi.mock('../../lib/api/returns', () => ({
  getMyReturn: async () => detail,
  addReturnComment: async () => undefined,
  getReturnFormConfig: async () => ({ confirmationEmailEnabled: true, clauses: [], today: '2026-12-28' }),
}));
vi.mock('../../lib/api/invoices', async (original) => ({
  ...(await original<typeof import('../../lib/api/invoices')>()),
  listMyOrderInvoices: async () => [],
}));

const ID = '7c3d0e22-2222-4222-8222-222222222222';
const ORDER = '0f0e0d0c-0b0a-4908-8706-050403020100';
const CASE = {
  id: ID,
  rmaNumber: null,
  reference: '#7C3D0E22',
  kind: 'return',
  orderId: ORDER,
  offPlatform: false,
  productLabel: 'Drill',
  lineCount: 1,
  purchaseDate: null,
  customerAccountId: 'me',
  statusCode: 'new',
  statusLabel: 'New',
  totalRefundAmount: 0,
  currency: 'PLN',
  submittedAt: '2026-12-27T23:30:00.000Z',
  resolutionType: null,
  rejectionReason: null,
  freeReturnEligible: false,
  items: [{ id: 'i1', productId: null, productName: 'Drill', quantity: 1, defaultRefundAmount: 100, approvedRefundAmount: 100 }],
  comments: [],
  withdrawalStatement: {
    id: '9b2d3c4e-5f60-4718-8a9b-0c1d2e3f4a5b',
    returnCaseId: ID,
    orderId: ORDER,
    channel: 'withdrawal_function',
    submittedAt: '2026-12-27T23:30:00.000Z',
    consumerName: 'Ewa Nowak',
    confirmationEmail: 'ewa@example.com',
    orderNumber: 'ZAM-7',
    scope: 'whole_order',
    lines: [],
    notIncludedLines: [],
    withinStatutoryPeriod: true,
    periodEndsAt: null,
    acknowledgementSentAt: null,
  },
};
const MASKED = 'DE •••• 3000';

const { default: ReturnPage } = await import('../../app/(account)/returns/[id]/page');
const render = async (): Promise<string> =>
  visibleText(renderToString(<>{(await ReturnPage({ params: Promise.resolve({ id: ID }), searchParams: Promise.resolve({}) })) as React.ReactElement}</>));

beforeEach(() => {
  locale = 'en-US';
  me = 'me';
  detail = { ...CASE, refundAccount: { accountNumberMasked: MASKED, accountNumberRejected: false, consent: null } };
});

describe('the customer’s case page — the refund account (#905)', () => {
  it('shows the number masked as the receipt does, in either language', async () => {
    expect(await render()).toContain(`Bank account number ${MASKED}`);
    locale = 'pl-PL';
    expect(await render()).toContain(`Numer konta bankowego ${MASKED}`);
  });

  it('shows nothing once the number is cleared, or when none was kept', async () => {
    detail = { ...CASE, refundAccount: { accountNumberMasked: null, accountNumberRejected: false, consent: null } };
    expect(await render()).not.toContain('Bank account number');
    detail = { ...CASE, refundAccount: null };
    expect(await render()).not.toContain('Bank account number');
  });

  it('shows it to nobody but the customer who withdrew', async () => {
    me = 'colleague';
    expect(await render()).not.toContain(MASKED);
  });
});
