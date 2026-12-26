import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { visibleText } from './i18n/text';

/**
 * Issue #3285: the return pages ask the API in the page's language, and write every amount in
 * it with the case's currency. The API module is the real one, so what is read here is the request.
 */
let locale = 'pl-PL';
let detail: Record<string, unknown>;
const asked: Array<{ path: string; language: string | null }> = [];

vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => 'session-cookie' }));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({ locale, ctx: { locale, salesChannelCode: 'retail' } }),
}));
vi.mock('../../lib/i18n/navigation', () => ({
  localeRedirect: async (to: string) => { throw new Error(`redirect ${to}`); },
  localizedPath: async (path: string) => path,
}));
vi.mock('../../lib/api/account', () => ({
  getMe: async () => ({ customerAccount: { id: 'me', email: 'anna@example.com', permissions: ['returns.create'], organizationRole: { kind: 'custom' } }, organization: null, impersonation: null }),
}));

const ID = '3f9a21c0-7b1e-4d2a-9c3b-0123456789ab';
const SETTLED = {
  id: ID,
  rmaNumber: 'RMA-7',
  reference: 'RMA-7',
  kind: 'return',
  orderId: '3f9a21c0-7b1e-4d2a-9c3b-0123456789ac',
  offPlatform: false,
  productLabel: 'Widget',
  lineCount: 2,
  purchaseDate: null,
  customerAccountId: 'me',
  statusCode: 'resolved',
  statusLabel: 'Rozliczone',
  totalRefundAmount: 1072.35,
  currency: 'PLN',
  submittedAt: '2026-11-13T10:00:00.000Z',
  resolutionType: 'refund',
  rejectionReason: null,
  freeReturnEligible: true,
  items: [
    { id: 'i1', productName: 'Widget', quantity: 1, defaultRefundAmount: 1042.37, approvedRefundAmount: 1042.37 },
    { id: 'i2', productName: 'Gadget', quantity: 1, defaultRefundAmount: 14.99, approvedRefundAmount: 14.99 },
  ],
  chargeRefunds: { delivery: 12.49, surcharge: 2.5 },
  comments: [],
  attachments: [],
  acceptedClauses: [],
};

const { default: ReturnPage } = await import('../../app/(account)/returns/[id]/page');
const { default: ReturnsPage } = await import('../../app/(account)/returns/page');
const page = async (searchParams: Record<string, string> = {}): Promise<string> =>
  renderToString(
    <>{(await ReturnPage({ params: Promise.resolve({ id: ID }), searchParams: Promise.resolve(searchParams) })) as React.ReactElement}</>,
  );
const list = async (): Promise<string> => renderToString(<>{(await ReturnsPage()) as React.ReactElement}</>);
/** Intl separates with no-break spaces. */
const plain = (html: string): string => visibleText(html).replace(/[\u00a0\u202f]/g, ' ');
const footOf = (html: string): string => plain(/<tfoot>[\s\S]*<\/tfoot>/.exec(html)?.[0] ?? '');

beforeEach(() => {
  locale = 'pl-PL';
  detail = { ...SETTLED };
  asked.length = 0;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const { pathname } = new URL(url);
    asked.push({ path: pathname, language: new Headers(init.headers).get('Accept-Language') });
    const data = pathname === '/api/v1/returns' ? [detail] : pathname.endsWith('/form-config') ? { confirmationEmailEnabled: true } : detail;
    return Response.json({ data });
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('the return pages in the page’s language (issue #3285)', () => {
  it.each(['pl-PL', 'en-US'])('ask the API in %s', async (language) => {
    locale = language;
    await list();
    await page({ submitted: '1' });
    expect(asked).toEqual([
      { path: '/api/v1/returns', language },
      { path: `/api/v1/returns/${ID}`, language },
      { path: '/api/v1/returns/form-config', language },
    ]);
  });

  it('write each amount of a return with its currency, as the language writes it', async () => {
    const pl = plain(await page());
    for (const amount of ['1042,37 zł', '14,99 zł', '12,49 zł', '2,50 zł']) expect(pl).toContain(amount);
    locale = 'en-US';
    const en = plain(await page());
    for (const amount of ['PLN 1,042.37', 'PLN 14.99', 'PLN 12.49', 'PLN 2.50']) expect(en).toContain(amount);
  });

  it('give a settled return the total its row in the list has', async () => {
    expect(footOf(await page())).toBe('Razem 1072,35 zł');
    expect(plain(await list())).toContain('1072,35 zł');
    locale = 'en-US';
    expect(footOf(await page())).toBe('Total PLN 1,072.35');
    expect(plain(await list())).toContain('PLN 1,072.35');
  });

  it('give no total before the settlement: the API answers 0 beside the expected line amounts', async () => {
    detail = { ...SETTLED, statusCode: 'approved', resolutionType: null, totalRefundAmount: 0 };
    const html = await page();
    expect(plain(html)).toContain('14,99 zł');
    expect(html).not.toContain('<tfoot>');
  });
});
