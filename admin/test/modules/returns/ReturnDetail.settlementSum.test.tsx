import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { CASE_180, asksForSum, previewAnswer, summed } from './return-detail-fixture';
import en from '../../../../packages/modules/returns/i18n/en.json';

/**
 * Issue #3859 — no money is settled without its sum on the page. The figures are the server's; while
 * they are worked out, or refused, no earlier sum is shown, and a late answer changes nothing.
 */

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() }));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, apiClient: api };
});

const { ReturnDetail } = await import('../../../../packages/modules/returns/src/admin/pages/ReturnDetail');

const METHOD = '00000000-0000-4000-8000-0000000000dd';
const SETTLE = 'Settle';
const RECEIVED = { ...CASE_180, kind: 'return', statusCode: 'received', statusLabel: 'Received' };
const PREFILL = {
  currency: 'PLN',
  resolutionOptions: ['refund', 'credit', 'replacement', 'repair'],
  defaultResolution: 'refund',
  consentRequiredFor: [],
  defaultRefundPaymentMethodId: METHOD,
  items: [{ returnCaseItemId: 'it1', productName: 'Widget', quantity: 1, defaultRefundAmount: 100, approvedRefundAmount: 100, allowedDeductionKinds: ['fee', 'damages'] }],
};

type Post = (path: string, body: Record<string, unknown>) => Promise<unknown>;
const answers = (preview: Post, settle: Post = () => Promise.resolve({ data: { totalRefundAmount: 100, refund: { settlementState: 'issued' } } })) =>
  api.post.mockImplementation((path: string, body: Record<string, unknown>) => (asksForSum(path) ? preview(path, body) : settle(path, body)));
const settled = () => api.post.mock.calls.filter(([path]) => !asksForSum(path));
const asked = () => api.post.mock.calls.filter(([path]) => asksForSum(path));
const refused = (status: number, message: string) => new ApiError(status, { error: { code: 'X', message } } as never);

function render(prefill: object = PREFILL): void {
  api.get.mockImplementation((path: string) => {
    if (path === '/api/v1/admin/returns/r1') return Promise.resolve({ data: RECEIVED });
    if (path === '/api/v1/admin/returns/statuses') return Promise.resolve({ data: { statuses: [], transitions: [] } });
    if (path === '/api/v1/admin/returns/r1/settlement') return Promise.resolve({ data: prefill });
    return Promise.resolve({ data: [] });
  });
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/returns/r1']}>
        <Routes>
          <Route path="/returns/:id" element={<ReturnDetail />} />
        </Routes>
      </MemoryRouter>,
      { session: adminSession({ permissions: ['returns:read', 'returns:write'] }), presence: modulePresence({ present: ['returns'] }) },
    ),
    { core: { 'returns.detail.settlement.charge.delivery': 'Delivery refund', 'returns.detail.settlement.settle': SETTLE, 'returns.detail.resolution.replacement': 'Replacement' }, returns: en },
  );
}

const sum = async () => screen.findByRole('region', { name: 'Sum of the settlement' });
const shown = async () => {
  const region = await sum();
  await summed();
  return [...region.querySelectorAll('dl > div')].map((row) => row.textContent!.replace(/\u00a0/g, ' '));
};
const amount = () => screen.getByRole('textbox', { name: 'Approved refund: Widget' });
const settle = () => userEvent.click(screen.getByRole('button', { name: SETTLE }));

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
});

describe('ReturnDetail — the sum of a settlement (#3859)', () => {
  it('shows every part of the sum, and settles with the figure it showed', async () => {
    answers((_path, body) =>
      Promise.resolve({
        data: {
          ...previewAnswer(body),
          goods: 80,
          delivery: 15,
          surcharge: 2,
          total: 97,
          withheld: 20,
          debtLowered: 27,
          paidOut: 70,
          paidOutBy: 'gateway',
        },
      }),
    );
    render();
    expect(await shown()).toEqual([
      expect.stringMatching(/^Goods.*80[.,]00/),
      expect.stringMatching(/^Delivery.*15[.,]00/),
      expect.stringMatching(/^Payment surcharge.*2[.,]00/),
      expect.stringMatching(/^Refund.*97[.,]00/),
      expect.stringMatching(/^Withheld, not refunded.*20[.,]00/),
      expect.stringMatching(/^Lowers the debt on the credit limit.*27[.,]00/),
      expect.stringMatching(/^Paid out by the payment gateway.*70[.,]00/),
    ]);
    await settle();
    await waitFor(() => expect(settled()).toHaveLength(1));
    const [, body] = settled()[0]!;
    const { payoutAmount, ...rest } = body as Record<string, unknown>;
    expect(payoutAmount).toBe(70);
    // The sum was asked for with the settlement's own body.
    expect(asked().at(-1)![1]).toEqual(rest);
  });

  it('lists what is still missing beside the sum', async () => {
    answers((_path, body) =>
      Promise.resolve({
        data: {
          ...previewAnswer(body),
          missing: [{ code: 'payment_method' }, { code: 'deduction_reason', returnCaseItemId: 'it1' }, { code: 'deduction_reason', returnCaseItemId: 'it2' }, { code: 'of_a_newer_version' }],
        },
      }),
    );
    render();
    const region = await sum();
    await summed();
    expect([...region.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['a payment method', 'what the withheld amount is for']);
    await settle();
    expect(settled()).toEqual([]);
    expect(screen.getByText('Choose how the money is paid out.')).toBeInTheDocument();
  });

  // Issue #4006 — a debit note for damages needs the seller's company data; the sum says it is missing.
  it('says that the seller data a debit note needs is missing', async () => {
    answers((_path, body) => Promise.resolve({ data: { ...previewAnswer(body), missing: [{ code: 'seller_data' }] } }));
    render();
    const region = await sum();
    await summed();
    expect([...region.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      "the seller's VAT number (NIP) and company data in the invoice settings, which the debit note needs",
    ]);
  });

  it('keeps no earlier sum while an answer is on its way, and settles nothing then', async () => {
    let release: (() => void) | undefined;
    answers((_path, body) => {
      const answer = { data: previewAnswer(body) };
      return asked().length === 1 ? Promise.resolve(answer) : new Promise((resolve) => (release = () => resolve(answer)));
    });
    render();
    expect(await shown()).toContainEqual(expect.stringMatching(/^Refund.*100[.,]00/));
    fireEvent.change(amount(), { target: { value: '120' } });
    const region = await sum();
    expect(region).toHaveAttribute('aria-busy', 'true');
    expect(region.querySelector('dl')).toBeNull();
    expect(region).toHaveTextContent('Working out the sum…');
    await settle();
    expect(settled()).toEqual([]);
    expect(region).toHaveFocus();
    await waitFor(() => expect(release).toBeDefined());
    act(() => release!());
    expect(await shown()).toContainEqual(expect.stringMatching(/^Refund.*120[.,]00/));
  });

  it('never lets a late answer replace a newer one', async () => {
    const waiting: Array<{ total: number; resolve: () => void }> = [];
    answers(
      (_path, body) =>
        new Promise((resolve) => {
          const figures = previewAnswer(body);
          waiting.push({ total: figures.total, resolve: () => resolve({ data: figures }) });
        }),
    );
    render();
    await waitFor(() => expect(waiting).toHaveLength(1));
    fireEvent.change(amount(), { target: { value: '120' } });
    await waitFor(() => expect(waiting).toHaveLength(2));
    await act(async () => waiting[1]!.resolve());
    expect(await shown()).toContainEqual(expect.stringMatching(/^Refund.*120[.,]00/));
    await act(async () => waiting[0]!.resolve());
    expect(await shown()).toContainEqual(expect.stringMatching(/^Refund.*120[.,]00/));
  });

  it.each([
    ['a line', () => amount()],
    ['a charge', () => screen.getByRole('textbox', { name: 'Delivery refund' })],
  ])('asks nothing while the amount of %s is no number, says so, and settles nothing', async (_name, field) => {
    answers((_path, body) => Promise.resolve({ data: previewAnswer(body) }));
    render({ ...PREFILL, charges: { delivery: { cap: 15, approved: 15 }, surcharge: null } });
    await shown();
    const before = asked().length;
    fireEvent.change(field(), { target: { value: '1o' } });
    const region = await sum();
    expect(region).toHaveTextContent('An amount above is not a number, so there is no sum.');
    expect(region.querySelector('dl')).toBeNull();
    // An unreadable amount withholds nothing.
    expect(screen.queryByText(/withheld on Widget/)).toBeNull();
    await settle();
    expect(field()).toHaveFocus();
    expect(settled()).toEqual([]);
    fireEvent.change(field(), { target: { value: '10' } });
    await shown();
    expect(asked()).toHaveLength(before + 1);
    expect(JSON.stringify(asked().at(-1)![1])).not.toContain('null');
  });

  it('says why a sum is refused, shows none, and settles nothing', async () => {
    answers((_path, body) =>
      previewAnswer(body).total > 100 ? Promise.reject(refused(422, 'More than was paid.')) : Promise.resolve({ data: previewAnswer(body) }),
    );
    render();
    await shown();
    fireEvent.change(amount(), { target: { value: '120' } });
    const region = await sum();
    await waitFor(() => expect(region).toHaveTextContent('More than was paid.'));
    expect(region.querySelector('dl')).toBeNull();
    // Asking again would answer the same.
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    await settle();
    expect(settled()).toEqual([]);
    expect(region).toHaveFocus();
  });

  it('reads the form again when another return of the order was settled as paid for meanwhile (#3765)', async () => {
    answers((_path, body) =>
      body.paymentNotRecorded === 'amount_due_lowered'
        ? Promise.reject(new ApiError(409, { error: { code: 'RETURN_PAYMENT_STATED_RECEIVED', message: 'The money did arrive.' } } as never))
        : Promise.resolve({ data: previewAnswer(body) }),
    );
    let reads = 0;
    const unpaid = { ...PREFILL, paymentNotRecorded: true };
    render(unpaid);
    const get = api.get.getMockImplementation()!;
    api.get.mockImplementation((path: string) => {
      if (path !== '/api/v1/admin/returns/r1/settlement') return get(path);
      reads += 1;
      return Promise.resolve({ data: reads === 1 ? unpaid : { ...unpaid, paymentStatedReceivedBy: 'RMA-7' } });
    });
    expect(await screen.findByText(/RMA-7/)).toBeInTheDocument();
    await waitFor(() => expect(asked().at(-1)![1]).toMatchObject({ paymentNotRecorded: 'payment_received' }));
    expect(await shown()).toContainEqual(expect.stringMatching(/^Refund.*100[.,]00/));
    expect(reads).toBe(2);
  });

  it('asks again when the sum could not be read', async () => {
    answers((_path, body) => (asked().length === 1 ? Promise.reject(new TypeError('offline')) : Promise.resolve({ data: previewAnswer(body) })));
    render();
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await shown()).toContainEqual(expect.stringMatching(/^Refund.*100[.,]00/));
  });

  it('works the sum out again after a refused settlement', async () => {
    answers(
      (_path, body) => Promise.resolve({ data: { ...previewAnswer(body), total: asked().length === 1 ? 100 : 90, paidOut: asked().length === 1 ? 100 : 90 } }),
      () => Promise.reject(refused(422, 'This refund pays out 90.00 PLN, not 100.00 PLN.')),
    );
    render();
    await shown();
    await settle();
    expect(await screen.findByText('This refund pays out 90.00 PLN, not 100.00 PLN.')).toBeInTheDocument();
    await waitFor(() => expect(asked()).toHaveLength(2));
    expect(await shown()).toContainEqual(expect.stringMatching(/^Refund.*90[.,]00/));
  });

  it('asks once for a reason being typed, and nothing where no money is settled', async () => {
    answers((_path, body) => Promise.resolve({ data: previewAnswer(body) }));
    render();
    await shown();
    fireEvent.change(amount(), { target: { value: '80' } });
    await shown();
    const before = asked().length;
    await userEvent.type(screen.getByRole('textbox', { name: /^Reason, shown/ }), 'Scratched housing');
    await shown();
    expect(asked()).toHaveLength(before + 1);
    await userEvent.click(screen.getByRole('radio', { name: 'Replacement' }));
    expect(screen.queryByRole('region', { name: 'Sum of the settlement' })).toBeNull();
    await settle();
    await waitFor(() => expect(settled()).toHaveLength(1));
    expect(settled()[0]![1]).not.toHaveProperty('payoutAmount');
  });
});
