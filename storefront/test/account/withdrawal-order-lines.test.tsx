import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { ORDER_LINE_ITEMS_MAX, type WithdrawalAvailability } from '@endora-commerce/contracts';

/**
 * Issue #943 — a quote of up to 1,000 lines becomes one order, and a consumer withdraws from part
 * of it through the same three steps as from a small one: the form, the review and the
 * confirmation. The answers travel from the form to the review in a cookie of 4 KiB; an order of
 * 1,000 lines must not be told it has too many products for one form.
 */
const api = vi.hoisted(() => ({ availability: vi.fn(), submit: vi.fn() }));
let cookie: string | undefined;
vi.mock('../../lib/api/returns', () => ({ getWithdrawalAvailability: api.availability, submitWithdrawal: api.submit }));
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => 'sess-1' }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => (cookie ? { value: cookie } : undefined) }), headers: async () => new Headers() }));
vi.mock('../../lib/i18n/navigation', () => ({
  localeRedirect: async (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));
vi.mock('../../lib/i18n/localized-link', () => ({
  LocalizedLink: ({ children, ...rest }: { children: ReactNode }) => <a {...rest}>{children}</a>,
  LocalizedForm: ({ children, ...rest }: { children: ReactNode }) => <form {...rest}>{children}</form>,
}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({ locale: 'en-US', ctx: {}, modules: { isPresent: () => true } }),
}));

const ORDER = '0f0e0d0c-0b0a-4908-8706-050403020100';
const id = (n: number): string => `${n.toString(16).padStart(8, '0')}-1111-4111-8111-${n.toString(16).padStart(12, '0')}`;
const LINES = Array.from({ length: ORDER_LINE_ITEMS_MAX + 1 }, (_, n) => ({
  orderItemId: id(n + 1),
  productId: id(5000 + n),
  name: `Product ${n + 1}`,
  purchasedQty: 3,
  remainingReturnableQty: 3,
  paidUnitAmount: 10,
  currency: 'PLN',
  returnable: true,
}));
const AVAILABILITY: WithdrawalAvailability = {
  available: true,
  periodStartsAt: '2999-01-01T00:00:00.000Z',
  periodEndsAt: '2999-01-15T22:59:59.999Z',
  availableUntil: '2999-01-22T22:59:59.999Z',
  shopPeriodEndsAt: null,
  timeZone: 'Europe/Warsaw',
  prefill: { consumerName: 'Ewa Nowak', confirmationEmail: 'ewa@example.com', orderNumber: 'ZAM-943' },
  refundDetails: 'none',
  lines: LINES,
};
const params = Promise.resolve({ id: ORDER });
const text = (html: string) => html.replaceAll('<!-- -->', '');

async function post(fields: Array<[string, string]>): Promise<Response> {
  const body = new FormData();
  for (const [name, value] of fields) body.append(name, value);
  const { POST } = await import('../../app/orders/[id]/withdraw/submit/route');
  return POST(new Request(`https://shop.test/orders/${ORDER}/withdraw/submit`, { method: 'POST', body }), { params });
}
const keptCookie = (res: Response): string | undefined => /withdrawal_draft=([^;]*)/.exec(res.headers.get('set-cookie') ?? '')?.[1];
/** The hidden fields of the review's form, in the order it posts them. */
const hiddenFields = (html: string): Array<[string, string]> =>
  [...html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)].map((m) => [m[1]!, m[2]!]);

beforeEach(() => {
  cookie = undefined;
  api.availability.mockReset().mockResolvedValue(AVAILABILITY);
  api.submit.mockReset().mockResolvedValue({ returnCase: { id: 'case-1' } });
});

describe(`a withdrawal from ${ORDER_LINE_ITEMS_MAX} lines of an order`, () => {
  it('offers every line on the form', async () => {
    const html = text(renderToString(await (await import('../../app/(account)/orders/[id]/withdraw/page')).default({ params })));
    expect(html.match(/type="checkbox" name="include_/g)).toHaveLength(ORDER_LINE_ITEMS_MAX + 1);
  });

  it('goes from the form to the review with every line chosen, and confirms them all', async () => {
    const chosen = LINES.slice(0, ORDER_LINE_ITEMS_MAX);
    const draft = await post([
      ['consumerName', 'Ewa Nowak'],
      ['confirmationEmail', 'ewa@example.com'],
      ['scope', 'lines'],
      ...chosen.flatMap((l, i): Array<[string, string]> => [[`include_${l.orderItemId}`, 'on'], [`qty_${l.orderItemId}`, String(1 + (i % 3))]]),
    ]);
    expect([draft.status, draft.headers.get('location')]).toEqual([303, `/orders/${ORDER}/withdraw/review`]);
    cookie = keptCookie(draft);
    expect(cookie?.length).toBeGreaterThan(0);
    expect(cookie!.length).toBeLessThanOrEqual(3700);

    const html = text(renderToString(await (await import('../../app/(account)/orders/[id]/withdraw/review/page')).default({ params })));
    expect(html).toContain('Product 1 × 1');
    expect(html).toContain(`Product ${ORDER_LINE_ITEMS_MAX} × ${1 + ((ORDER_LINE_ITEMS_MAX - 1) % 3)}`);
    expect(html).not.toContain(`Product ${ORDER_LINE_ITEMS_MAX + 1} ×`);

    const confirmed = await post(hiddenFields(html));
    expect([confirmed.status, confirmed.headers.get('location')]).toEqual([303, `/orders/${ORDER}/withdraw/received?case=case-1`]);
    const [, , body] = api.submit.mock.calls[0]!;
    expect(body.scope).toBe('lines');
    expect(body.lines).toEqual(chosen.map((l, i) => ({ orderItemId: l.orderItemId, quantity: 1 + (i % 3) })));
  });

  it('keeps the chosen lines when the review is refused, so the form shows them again', async () => {
    api.submit.mockRejectedValue(new Error('network'));
    const chosen = LINES.slice(0, ORDER_LINE_ITEMS_MAX);
    const res = await post([
      ['step', 'confirm'],
      ['submissionId', '9b2d3c4e-5f60-4718-8a9b-0c1d2e3f4a5b'],
      ['consumerName', 'Ewa Nowak'],
      ['confirmationEmail', 'ewa@example.com'],
      ['scope', 'lines'],
      ...chosen.flatMap((l): Array<[string, string]> => [[`include_${l.orderItemId}`, 'on'], [`qty_${l.orderItemId}`, '3']]),
    ]);
    expect(res.headers.get('location')).toBe(`/orders/${ORDER}/withdraw/review#withdraw-errors`);
    cookie = keptCookie(res);
    const html = text(renderToString(await (await import('../../app/(account)/orders/[id]/withdraw/review/page')).default({ params })));
    expect(hiddenFields(html).filter(([name]) => name.startsWith('include_'))).toHaveLength(ORDER_LINE_ITEMS_MAX);
  });
});
