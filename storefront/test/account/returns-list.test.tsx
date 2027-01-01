import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { visibleText } from './i18n/text';

/**
 * `specs/180-off-platform-complaints/` T113 (FR-B36, D-3, D-4; design review R-3.7): the
 * customer's list names each case by its reference, its product and, for a purchase
 * made elsewhere, its date — never `—` as the link text.
 */
let locale = 'en-US';
const base = {
  kind: 'complaint',
  customerAccountId: 'me',
  statusCode: 'new',
  statusLabel: 'New',
  currency: 'PLN',
  submittedAt: '2026-11-01T10:00:00.000Z',
  totalRefundAmount: 0,
};
const CASES = [
  { ...base, id: 'c1', rmaNumber: null, reference: '#3F9A21C0', orderId: null, offPlatform: true, productLabel: 'Drill X200', lineCount: 3, purchaseDate: '2026-10-01' },
  { ...base, id: 'c2', rmaNumber: 'RMA-7', reference: 'RMA-7', orderId: 'o1', offPlatform: false, productLabel: 'Widget', lineCount: 1, purchaseDate: null, totalRefundAmount: 12.5 },
];
let cases: unknown[] = CASES;

vi.mock('../../lib/session', () => ({ getSessionCookie: async () => 'session-cookie' }));
vi.mock('../../lib/server-context', () => ({ getServerContext: async () => ({ locale, ctx: { locale } }) }));
vi.mock('../../lib/i18n/navigation', () => ({ localeRedirect: async (to: string) => { throw new Error(`redirect ${to}`); } }));
vi.mock('../../lib/api/account', () => ({
  getMe: async () => ({ customerAccount: { id: 'me', permissions: ['returns.create'], organizationRole: { kind: 'custom' } }, organization: null, impersonation: null }),
}));
vi.mock('../../lib/api/returns', () => ({ listMyReturns: async () => cases }));

const { default: ReturnsPage } = await import('../../app/(account)/returns/page');
const html = async (): Promise<string> => renderToString(<>{(await ReturnsPage()) as React.ReactElement}</>);

beforeEach(() => {
  locale = 'en-US';
  cases = CASES;
});

describe('the customer’s returns list (180 T113)', () => {
  it('uses the reference as the link text, never a dash', async () => {
    const out = await html();
    expect(out).toMatch(/<a[^>]*href="\/returns\/c1"[^>]*>#3F9A21C0<\/a>/);
    expect(out).toMatch(/<a[^>]*href="\/returns\/c2"[^>]*>RMA-7<\/a>/);
  });

  it('shows the product with "+N more", and the purchase date and "Bought elsewhere" for an off-platform case', async () => {
    const text = visibleText(await html());
    expect(text).toContain('Drill X200 +2 more');
    expect(text).toContain('Widget');
    expect(text).toContain('Bought elsewhere');
    expect(text).toContain('10/1/2026');
  });

  it('says the refund does not apply to an off-platform case', async () => {
    const out = await html();
    expect(out).toContain('Not applicable');
    expect(visibleText(out)).toMatch(/12[.,]50/);
  });

  it('gives the expected refund of an open case, named so, and no amount where there is none (issue #3800)', async () => {
    const open = { ...CASES[1], totalRefundAmount: 0, resolutionType: null };
    cases = [{ ...open, expectedRefundAmount: 187.56 }];
    expect(visibleText(await html())).toMatch(/187[.,]56 \(expected\)/);
    locale = 'pl-PL';
    expect(visibleText(await html())).toMatch(/187,56.*\(oczekiwana\)/);
    cases = [{ ...open, nothingOwed: true }];
    expect(visibleText(await html())).toContain('Brak wpłaty');
    cases = [{ ...open, statusCode: 'rejected' }];
    const text = visibleText(await html());
    expect(text).toContain('Brak kwoty');
    expect(text).not.toMatch(/0,00/);
  });

  it('says what a settlement lowered when nothing is paid out, and else only what is paid out (issue #905)', async () => {
    const settled = { ...CASES[1], totalRefundAmount: 75.88, resolutionType: 'refund' };
    cases = [{ ...settled, refundLowered: { amount: 75.88, what: 'amount_due', givenBack: 0 } }];
    expect(visibleText(await html())).toMatch(/Nothing paid out: the amount to pay is .*75[.,]88.* lower/);
    cases = [{ ...settled, refundLowered: { amount: 70.88, what: 'debt', givenBack: 5 } }];
    const text = visibleText(await html());
    expect(text).toMatch(/5[.,]00/);
    expect(text).not.toMatch(/7[05][.,]88/);
    locale = 'pl-PL';
    cases = [{ ...settled, refundLowered: { amount: 75.88, what: 'debt', givenBack: 0 } }];
    expect(visibleText(await html())).toMatch(/Nic nie wypłacamy: dług na limicie kredytowym jest niższy o 75,88/);
  });

  it('names each value of a case with its column, for the blocks of a phone', async () => {
    const out = await html();
    const [head, body] = out.split('</thead>') as [string, string];
    const headings = [...head.matchAll(/<th [^>]*>([^<]*)<\/th>/g)].map((m) => m[1]);
    expect(headings).toHaveLength(6);
    const rows = body.split('<tr role="row"').slice(1);
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect([...row.matchAll(/<td role="cell" data-label="([^"]*)"/g)].map((m) => m[1])).toEqual(headings);
    }
  });

  it('speaks Polish', async () => {
    locale = 'pl-PL';
    const text = visibleText(await html());
    expect(text).toContain('Kupione gdzie indziej');
    expect(text).toContain('+2 więcej');
  });
});
