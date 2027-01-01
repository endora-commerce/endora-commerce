import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { ORDER_LINE_ITEMS_MAX } from '@endora-commerce/contracts';
import type { ReturnableResponse } from '../../lib/api/returns';
import { returnFormModel } from '../../lib/returns/returnForm';
import { ReturnFormLines } from '../../components/returns/ReturnFormLines';

/**
 * Issue #943 — a quote of up to 1,000 lines becomes one order, and its customer returns every one
 * of its lines with the ordinary form: the form offers them all, and its handler files them in one
 * case.
 */
const createReturnCase = vi.fn();
vi.mock('../../lib/api/returns', () => ({
  uploadReturnFile: vi.fn(),
  createReturnCase: (...args: unknown[]) => createReturnCase(...args),
}));
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => 'sess-1' }));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({ locale: 'en-US', ctx: { salesChannelCode: 'default', locale: 'en-US' }, urlState: null }),
}));

const ORDER = '11111111-2222-4333-8444-555555555555';
const REASON = '00000000-0000-4000-8000-0000000000a1';
const id = (n: number): string => `${n.toString(16).padStart(8, '0')}-1111-4111-8111-${n.toString(16).padStart(12, '0')}`;
const returnable: ReturnableResponse = {
  eligible: true,
  freeReturnEligible: false,
  lines: Array.from({ length: ORDER_LINE_ITEMS_MAX }, (_, n) => ({
    orderItemId: id(n + 1),
    productId: id(5000 + n),
    name: `Product ${n + 1}`,
    purchasedQty: 2,
    remainingReturnableQty: 2,
    paidUnitAmount: 10,
    currency: 'PLN',
    returnable: true,
  })),
};

beforeEach(() => {
  createReturnCase.mockReset().mockResolvedValue({ id: 'case-1' });
});

describe(`a return of ${ORDER_LINE_ITEMS_MAX} lines of an order`, () => {
  it('offers every line on the form', () => {
    const model = returnFormModel(returnable, 'en-US');
    const html = renderToString(<ReturnFormLines lines={model.lines} reasons={[{ id: REASON, label: { en: 'Damaged' } }]} locale="en-US" />);
    expect(html.match(/name="include_/g)).toHaveLength(ORDER_LINE_ITEMS_MAX);
  });

  it('files every line in one case', async () => {
    const form = new FormData();
    form.append('orderId', ORDER);
    form.append('kind', 'return');
    for (const line of returnable.lines) {
      form.append(`include_${line.orderItemId}`, 'on');
      form.append(`qty_${line.orderItemId}`, '2');
      form.append(`remaining_${line.orderItemId}`, '2');
      form.append(`reason_${line.orderItemId}`, REASON);
    }
    const { POST } = await import('../../app/returns/submit/route');
    const res = await POST(new Request('http://shop.test/returns/submit', { method: 'POST', body: form }));
    expect([res.status, res.headers.get('location')]).toEqual([303, '/returns/case-1?submitted=1']);
    const [, body] = createReturnCase.mock.calls[0]!;
    expect(body.lines).toHaveLength(ORDER_LINE_ITEMS_MAX);
    expect(body.lines[ORDER_LINE_ITEMS_MAX - 1]).toEqual({ orderItemId: id(ORDER_LINE_ITEMS_MAX), quantity: 2, reasonId: REASON });
  });
});

describe('the lines on a phone (issue #3800)', () => {
  it('names the quantity and the reason where the column headings are gone, and stays a table', () => {
    const model = returnFormModel({ ...returnable, lines: returnable.lines.slice(0, 1) }, 'en-US');
    const html = renderToString(<ReturnFormLines lines={model.lines} reasons={[{ id: REASON, label: { en: 'Damaged' } }]} locale="en-US" />);
    expect(html).toContain('b2b-return-lines');
    expect(html.match(/data-label="[^"]+"/g)).toHaveLength(2);
    expect([html.match(/role="table"/g), html.match(/role="row"/g), html.match(/role="columnheader"/g), html.match(/role="cell"/g)].map((m) => m?.length)).toEqual([1, 2, 4, 4]);
  });
});
