import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { visibleText } from './i18n/text';

/**
 * Issue #905 — the customer cancels a withdrawal from its case page, after a confirmation. The
 * page offers *Cancel* exactly while the API says the case may be cancelled
 * (`customerCancellable`) and re-derives nothing; the confirmation says that the withdrawal then no
 * longer counts and that a new one is possible only within the withdrawal period.
 */
let locale = 'en-US';
let detail: Record<string, unknown>;

const cancelMyReturn = vi.fn();
const revalidatePath = vi.fn();

vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('next/cache', () => ({ revalidatePath: (...a: unknown[]) => revalidatePath(...a) }));
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => 'session-cookie' }));
vi.mock('../../lib/server-context', () => ({ getServerContext: async () => ({ locale, ctx: { locale } }) }));
vi.mock('../../lib/i18n/navigation', () => ({
  localeRedirect: async (to: string) => { throw new Error(`redirect ${to}`); },
  localizedPath: async (path: string) => path,
}));
vi.mock('../../lib/api/account', () => ({
  getMe: async () => ({ customerAccount: { id: 'me', email: 'ewa@example.com', permissions: ['returns.create'] }, organization: null, impersonation: null }),
}));
vi.mock('../../lib/api/returns', () => ({
  getMyReturn: async () => detail,
  addReturnComment: async () => undefined,
  getReturnFormConfig: async () => ({ confirmationEmailEnabled: true, clauses: [], today: '2026-12-30' }),
  cancelMyReturn: (...a: unknown[]) => cancelMyReturn(...a),
}));

const ID = '3f9a21c0-7b1e-4d2a-9c3b-0123456789ab';
const WITHDRAWAL = {
  id: ID,
  rmaNumber: null,
  reference: '#3F9A21C0',
  kind: 'return',
  orderId: '00000000-0000-4000-8000-000000000001',
  customerAccountId: 'me',
  statusCode: 'new',
  statusLabel: 'New',
  totalRefundAmount: 0,
  currency: 'PLN',
  submittedAt: '2026-12-20T10:00:00.000Z',
  resolutionType: null,
  rejectionReason: null,
  freeReturnEligible: false,
  consumerWithdrawal: true,
  customerCancellable: true,
  items: [{ id: 'i1', productId: 'p1', productName: 'Drill X200', quantity: 1, defaultRefundAmount: 100, approvedRefundAmount: 100 }],
  comments: [],
  attachments: [],
  acceptedClauses: [],
  clausesAcceptedAt: null,
};

const { default: ReturnPage } = await import('../../app/(account)/returns/[id]/page');
const render = async (): Promise<string> =>
  visibleText(
    renderToString(
      <>{(await ReturnPage({ params: Promise.resolve({ id: ID }), searchParams: Promise.resolve({}) })) as React.ReactElement}</>,
    ),
  );

beforeEach(() => {
  locale = 'en-US';
  detail = { ...WITHDRAWAL };
  cancelMyReturn.mockReset();
  revalidatePath.mockReset();
});

describe('the case page offers to cancel a withdrawal while the API allows it (#905)', () => {
  it('shows the button and its confirmation while the flag is true', async () => {
    const text = await render();
    expect(text).toContain('Cancel the withdrawal');
    expect(text).toContain('Once cancelled, this withdrawal no longer counts. You can withdraw again only within the withdrawal period.');
    expect(text).toContain('Keep the withdrawal');
  });

  it('says it in Polish', async () => {
    locale = 'pl-PL';
    const text = await render();
    expect(text).toContain('Anuluj odstąpienie');
    expect(text).toContain('Po anulowaniu to odstąpienie przestaje się liczyć. Ponownie odstąpić od umowy można tylko w terminie na odstąpienie.');
  });

  it('hides it when the flag is false, and when the API sent none', async () => {
    detail = { ...WITHDRAWAL, customerCancellable: false };
    expect(await render()).not.toContain('Cancel the withdrawal');
    const { customerCancellable: _gone, ...older } = WITHDRAWAL;
    detail = older;
    expect(await render()).not.toContain('Cancel the withdrawal');
  });

  it('shows the cancelled state, without the button, once the case is cancelled', async () => {
    detail = { ...WITHDRAWAL, statusCode: 'cancelled', statusLabel: 'Cancelled', customerCancellable: false };
    const text = await render();
    expect(text).toContain('Status: Cancelled');
    expect(text).not.toContain('Cancel the withdrawal');
  });

  it('offers an ordinary return the API allows to cancel in words that are not a withdrawal’s', async () => {
    detail = { ...WITHDRAWAL, consumerWithdrawal: false };
    const text = await render();
    expect(text).toContain('Cancel this request');
    expect(text).not.toContain('withdrawal');
  });
});

describe('cancelReturnAction (#905)', () => {
  it('cancels the case named by the form and refreshes its page', async () => {
    const { cancelReturnAction } = await import('../../lib/actions/returns');
    cancelMyReturn.mockResolvedValue({ id: ID, statusCode: 'cancelled' });
    const form = new FormData();
    form.set('id', ID);
    await cancelReturnAction(form);
    expect(cancelMyReturn).toHaveBeenCalledTimes(1);
    expect(cancelMyReturn).toHaveBeenCalledWith('session-cookie', ID, { locale: 'en-US' });
    expect(revalidatePath).toHaveBeenCalledWith(`/returns/${ID}`);
  });

  it('lets a refusal reach the dialog, which says it failed, and refreshes nothing', async () => {
    const { cancelReturnAction } = await import('../../lib/actions/returns');
    cancelMyReturn.mockRejectedValue(new Error('409'));
    const form = new FormData();
    form.set('id', ID);
    await expect(cancelReturnAction(form)).rejects.toThrow();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('sends nothing for a value that names no case', async () => {
    const { cancelReturnAction } = await import('../../lib/actions/returns');
    const form = new FormData();
    form.set('id', '../orders');
    await expect(cancelReturnAction(form)).rejects.toThrow();
    expect(cancelMyReturn).not.toHaveBeenCalled();
  });
});
