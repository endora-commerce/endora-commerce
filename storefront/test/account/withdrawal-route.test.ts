import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StorefrontApiError } from '../../lib/api/client';

/** Issue #905 — the handler behind the withdrawal form and its review. */
const submitWithdrawal = vi.fn();
let session: string | null;
let present: boolean;
const listMyReturns = vi.fn();
const getMyReturn = vi.fn();
vi.mock('../../lib/api/returns', () => ({
  submitWithdrawal: (...args: unknown[]) => submitWithdrawal(...args),
  listMyReturns: (...args: unknown[]) => listMyReturns(...args),
  getMyReturn: (...args: unknown[]) => getMyReturn(...args),
}));
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => session }));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale: 'pl-PL',
    ctx: { salesChannelCode: 'default', locale: 'pl-PL' },
    modules: { isPresent: () => present },
    urlState: {
      languages: [
        { languageCode: 'en-US', prefix: 'en', prefixed: false, isDefault: true },
        { languageCode: 'pl-PL', prefix: 'pl', prefixed: true, isDefault: false },
      ],
      aliases: [],
      current: 'pl-PL',
    },
  }),
}));

const ORDER = '0f0e0d0c-0b0a-4908-8706-050403020100';
const KEY = '9b2d3c4e-5f60-4718-8a9b-0c1d2e3f4a5b';
const FORM = `/pl/orders/${ORDER}/withdraw`;
const BASE = { consumerName: 'Ewa Nowak', confirmationEmail: 'ewa@example.com', scope: 'whole_order' };
const CONFIRM = { ...BASE, step: 'confirm', submissionId: KEY };

async function post(fields: Record<string, string>, id = ORDER, cookie?: string): Promise<Response> {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) body.set(name, value);
  const { POST } = await import('../../app/orders/[id]/withdraw/submit/route');
  const headers = cookie ? { cookie } : undefined;
  return POST(new Request(`https://shop.test/orders/${id}/withdraw/submit`, { method: 'POST', body, ...(headers ? { headers } : {}) }), {
    params: Promise.resolve({ id }),
  });
}
function kept(res: Response): Record<string, unknown> {
  const value = /withdrawal_draft=([^.;]+)/.exec(res.headers.get('set-cookie') ?? '')![1]!;
  return JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as Record<string, unknown>;
}
const refusal = (status: number, code: string) => submitWithdrawal.mockRejectedValue(new StorefrontApiError(status, code, code));

beforeEach(() => {
  session = 'sess-1';
  present = true;
  listMyReturns.mockReset().mockResolvedValue([]);
  getMyReturn.mockReset();
  submitWithdrawal.mockReset().mockResolvedValue({ returnCase: { id: 'case-1' } });
});

describe('POST /orders/:id/withdraw/submit', () => {
  it('files nothing for the form: it leads to the review, the answers in a cookie of these pages only', async () => {
    const res = await post(BASE);
    expect([res.status, res.headers.get('location')]).toEqual([303, `${FORM}/review`]);
    expect(res.headers.get('set-cookie')).toMatch(new RegExp(`Path=${FORM}; Max-Age=\\d+; HttpOnly; SameSite=Lax; Secure`));
    expect(kept(res)).toMatchObject({ consumerName: 'Ewa Nowak', errors: [] });
    expect(submitWithdrawal).not.toHaveBeenCalled();
  });

  it('files the confirmed review under its own id and forgets the answers', async () => {
    const res = await post({ ...CONFIRM, accountNumber: 'wrong', transferConsent: 'on' });
    expect(submitWithdrawal).toHaveBeenCalledWith(
      'sess-1',
      ORDER,
      { ...BASE, submissionId: KEY, refund: { accountNumber: 'wrong', transferConsent: true }, confirm: true },
      expect.anything(),
    );
    expect(res.headers.get('location')).toBe(`${FORM}/received?case=case-1`);
    expect(res.headers.get('set-cookie')).toContain('Max-Age=0');
  });

  it('goes back to the form with the fields to correct', async () => {
    const res = await post({ ...BASE, confirmationEmail: 'ewa' });
    expect(res.headers.get('location')).toBe(`${FORM}#withdraw-errors`);
    expect(kept(res)['errors']).toEqual(['confirmationEmail']);
  });

  it('keeps the id when nobody knows whether the statement arrived, so a retry names the same one', async () => {
    for (const error of [new TypeError('fetch failed'), new StorefrontApiError(502, 'BAD_GATEWAY', 'x')]) {
      submitWithdrawal.mockRejectedValue(error);
      const res = await post(CONFIRM);
      expect(res.headers.get('location')).toBe(`${FORM}/review#withdraw-errors`);
      expect(kept(res)).toMatchObject({ submissionId: KEY, errors: ['failed'] });
    }
  });

  it('takes a new id after a withdrawal cancelled since, and asks to confirm again', async () => {
    refusal(409, 'RETURN_WITHDRAWAL_CANCELLED');
    const res = await post(CONFIRM);
    expect(res.headers.get('location')).toBe(`${FORM}#withdraw-errors`);
    expect(kept(res)['errors']).toEqual(['cancelled']);
    expect(kept(res)['submissionId']).not.toBe(KEY);
  });

  it('takes a new id for what was changed since, and asks to confirm again', async () => {
    refusal(422, 'RETURN_WITHDRAWAL_SUBMISSION_ID_USED');
    const draft = kept(await post(CONFIRM));
    expect(draft['errors']).toEqual(['changed']);
    expect(draft['submissionId']).not.toBe(KEY);
  });

  it('says when to try again after too many confirmations, with the same statement kept', async () => {
    submitWithdrawal.mockRejectedValue(new StorefrontApiError(429, 'RETURN_WITHDRAWAL_RATE_LIMITED', 'x', undefined, { minutes: 12 }));
    const res = await post(CONFIRM);
    expect(res.headers.get('location')).toBe(`${FORM}/review#withdraw-errors`);
    expect(kept(res)).toMatchObject({ submissionId: KEY, errors: ['rate_limited:12'] });
  });

  it('tells an administrator in a support session that only the customer can send it', async () => {
    refusal(403, 'RETURN_WITHDRAWAL_CUSTOMER_ONLY');
    const res = await post(CONFIRM);
    expect(res.headers.get('location')).toBe(`${FORM}#withdraw-errors`);
    expect(kept(res)['errors']).toEqual(['customer_only']);
  });

  it.each([[409, 'RETURN_WITHDRAWAL_UNAVAILABLE'], [404, 'NOT_FOUND']])(
    'leaves the reason to the form on %s %s',
    async (status, code) => {
      refusal(status, code);
      const res = await post(CONFIRM);
      expect(res.headers.get('location')).toBe(FORM);
      expect(res.headers.get('set-cookie')).toContain('Max-Age=0');
    },
  );

  describe('confirmed again in a second tab, with nothing left to withdraw (#3802)', () => {
    const refused = (reason: string) =>
      submitWithdrawal.mockRejectedValue(
        new StorefrontApiError(422, 'RETURN_WITHDRAWAL_UNAVAILABLE', 'unavailable', undefined, { reason }),
      );
    const filed = (id: string, over: object = {}) => ({ id, orderId: ORDER, kind: 'return', statusCode: 'new', ...over });
    const statementOf = (scopes: Record<string, string | null>) =>
      getMyReturn.mockImplementation(async (_session: string, id: string) => ({
        id,
        withdrawalStatement: scopes[id] ? { orderId: ORDER, scope: scopes[id] } : null,
      }));

    it('shows the receipt of the whole-order statement already made', async () => {
      refused('nothing_to_withdraw');
      listMyReturns.mockResolvedValue([
        filed('other-order', { orderId: 'o-2' }),
        filed('complaint', { kind: 'complaint' }),
        filed('taken-back', { statusCode: 'cancelled' }),
        filed('part'),
        filed('whole'),
      ]);
      statementOf({ 'other-order': 'whole_order', complaint: 'whole_order', 'taken-back': 'whole_order', part: 'lines', whole: 'whole_order' });
      const res = await post(CONFIRM);
      expect([res.status, res.headers.get('location')]).toEqual([303, `${FORM}/received?case=whole`]);
      expect(res.headers.get('set-cookie')).toContain('Max-Age=0');
    });

    it('goes to the form where no statement took the whole order, or the cases cannot be read', async () => {
      refused('nothing_to_withdraw');
      listMyReturns.mockResolvedValue([filed('part'), filed('ordinary')]);
      statementOf({ part: 'lines', ordinary: null });
      expect((await post(CONFIRM)).headers.get('location')).toBe(FORM);
      listMyReturns.mockRejectedValue(new Error('down'));
      expect((await post(CONFIRM)).headers.get('location')).toBe(FORM);
    });

    it('goes to the form for another reason, and looks for no statement', async () => {
      refused('period_ended');
      expect((await post(CONFIRM)).headers.get('location')).toBe(FORM);
      expect(listMyReturns).not.toHaveBeenCalled();
    });
  });

  it('leads through signing in and back to the form, with or without an expired session', async () => {
    session = null;
    const login = `/pl/login?next=${encodeURIComponent(`/orders/${ORDER}/withdraw`)}`;
    expect((await post(CONFIRM)).headers.get('location')).toBe(login);
    expect(submitWithdrawal).not.toHaveBeenCalled();
    session = 'old';
    refusal(401, 'UNAUTHENTICATED');
    expect((await post(CONFIRM)).headers.get('location')).toBe(login);
  });

  it('is not there with returns off, or for an id that is no order', async () => {
    expect((await post(CONFIRM, 'nonsense')).status).toBe(404);
    present = false;
    expect((await post(CONFIRM)).status).toBe(404);
  });
});

/**
 * Issue #905 — the draft holds the account number for its 30 minutes, in a cookie of one order's
 * withdrawal pages, which a sign-out elsewhere cannot name. So a cookie of the whole shop says where
 * the draft is — the path alone, nothing of what is in it — and the draft goes when the statement is
 * sent, when another order's draft takes its place, and at sign-out.
 */
describe('where the draft is, so that it can be removed', () => {
  const OTHER = '1f0e0d0c-0b0a-4908-8706-050403020100';
  const cookiesOf = (res: Response) => res.headers.getSetCookie();
  const marker = (res: Response) => cookiesOf(res).find((c) => c.startsWith('withdrawal_draft_at='));

  it('says where it is kept, in a cookie of the whole shop with nothing of its content', async () => {
    const res = await post(BASE);
    expect(marker(res)).toBe(`withdrawal_draft_at=${encodeURIComponent(FORM)}; Path=/; Max-Age=1800; HttpOnly; SameSite=Lax; Secure`);
  });

  it('forgets both once the statement is sent', async () => {
    const res = await post(CONFIRM, ORDER, `withdrawal_draft_at=${encodeURIComponent(FORM)}`);
    expect(cookiesOf(res)).toEqual(
      expect.arrayContaining([expect.stringMatching(new RegExp(`^withdrawal_draft=; Path=${FORM}; Max-Age=0`)), expect.stringMatching(/^withdrawal_draft_at=; Path=\/; Max-Age=0/)]),
    );
  });

  it('removes the draft of another order when a new one takes its place', async () => {
    const before = `/pl/orders/${OTHER}/withdraw`;
    const res = await post(BASE, ORDER, `withdrawal_draft_at=${encodeURIComponent(before)}`);
    expect(cookiesOf(res)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(new RegExp(`^withdrawal_draft=; Path=${before}; Max-Age=0`)),
        expect.stringMatching(new RegExp(`^withdrawal_draft=[^;]+; Path=${FORM}; Max-Age=1800`)),
      ]),
    );
  });

  it('never removes anything at a path that is not a withdrawal’s', async () => {
    const res = await post(BASE, ORDER, `withdrawal_draft_at=${encodeURIComponent('/account')}`);
    expect(cookiesOf(res).filter((c) => c.includes('Path=/account'))).toEqual([]);
  });
});

