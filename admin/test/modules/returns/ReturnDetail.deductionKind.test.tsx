import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { expectNoAxeViolations } from '../../helpers/axe';
import { summed } from './return-detail-fixture';

/**
 * Issue #2787 (PR 3) — what was withheld on a return line is declared at
 * settlement: a fee, which stays in the sale with its VAT, or damages, which a
 * debit note documents outside VAT. The choice has no default and a reason is
 * required; a refused parcel can withhold only damages. The case then shows
 * each line's deduction, and the debit note with its download and, when it
 * could not be issued, a retry.
 */

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() }));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  const { asksForSum, previewAnswer } = await import('./return-detail-fixture');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => api.get(...args),
      post: (...args: unknown[]) =>
        asksForSum(args[0]) ? Promise.resolve({ data: previewAnswer(args[1]) }) : api.post(...args),
      put: (...args: unknown[]) => api.put(...args),
      patch: (...args: unknown[]) => api.patch(...args),
      delete: (...args: unknown[]) => api.delete(...args),
    },
  };
});

const { ReturnDetail } = await import('../../../../packages/modules/returns/src/admin/pages/ReturnDetail');

const NOTE_ID = '00000000-0000-4000-8000-0000000000d1';
const PM = '00000000-0000-4000-8000-0000000000f1';

const ITEM = {
  id: 'i1',
  orderItemId: '00000000-0000-4000-8000-000000000004',
  productId: '00000000-0000-4000-8000-000000000005',
  productName: 'Bolt',
  quantity: 1,
  reasonId: null,
  description: null,
  inspectionOutcome: null,
  defaultRefundAmount: 12.3,
  approvedRefundAmount: 12.3,
};

const RECEIVED = {
  id: 'r1',
  rmaNumber: 'RMA-1',
  kind: 'return',
  orderId: '00000000-0000-4000-8000-000000000001',
  statusCode: 'received',
  statusLabel: 'Received',
  totalRefundAmount: 0,
  currency: 'PLN',
  submittedAt: '2026-12-01T10:00:00Z',
  salesChannelId: '00000000-0000-4000-8000-000000000001',
  customerAccountId: '00000000-0000-4000-8000-000000000002',
  organizationId: '00000000-0000-4000-8000-000000000003',
  returnDeliveryMethodId: null,
  appliedReturnCost: 0,
  returnCostBearer: 'customer',
  freeReturnEligible: false,
  resolutionType: null,
  rejectionReason: null,
  items: [ITEM] as unknown[],
  comments: [],
  correctiveInvoice: null,
  deliveryRefused: false,
};

const PREFILL = {
  currency: 'PLN',
  resolutionOptions: ['refund', 'credit', 'replacement', 'repair'],
  defaultResolution: 'refund',
  defaultRefundPaymentMethodId: PM,
  correctiveInvoiceRequired: false,
  debitNoteAvailable: true,
  items: [
    {
      returnCaseItemId: 'i1',
      productName: 'Bolt',
      quantity: 1,
      defaultRefundAmount: 12.3,
      approvedRefundAmount: 12.3,
      allowedDeductionKinds: ['fee', 'damages'],
    },
  ],
};

const LEGEND = 'detail.settlement.deductionKind.legend';
const FEE = 'detail.settlement.deductionKind.fee';
const DAMAGES = 'detail.settlement.deductionKind.damages';
const REASON = 'detail.settlement.deductionReason';
const REASON_FEE = 'detail.settlement.deductionReasonFee';
const REASON_DAMAGES = 'detail.settlement.deductionReasonDamages';
const REASON_REFUSED = 'detail.settlement.deductionReasonRefused';
const FEE_HINT = 'detail.settlement.deductionKind.feeHint';
const DAMAGES_HINT = 'detail.settlement.deductionKind.damagesHint';
const KIND_REQUIRED_DAMAGES = 'detail.settlement.deductionKind.requiredDamages';
const KIND_REQUIRED = 'detail.settlement.deductionKind.required';
const REASON_REQUIRED = 'detail.settlement.deductionReasonRequired';
const REFUSED_ONLY = 'detail.settlement.deductionKind.refusedDamagesOnly';
const UNAVAILABLE = 'detail.settlement.debitNoteUnavailable';

const BUNDLE = {
  ...passthroughBundle('core', [
    'returns.detail.settlement.title',
    'returns.detail.settlement.settle',
    'returns.detail.settlement.done',
    'returns.detail.settlement.resolution',
    'returns.detail.settlement.paymentMethodId',
    'returns.detail.settlement.maxPaid',
    'returns.detail.settlement.createCorrectiveInvoice',
    'returns.detail.col.product',
    'returns.detail.col.approved',
    'returns.detail.actionFailed',
    'returns.detail.resolution.refund',
    'returns.detail.resolution.credit',
    'returns.detail.resolution.replacement',
    'returns.detail.resolution.repair',
  ]),
  ...passthroughBundle('returns', [
    LEGEND,
    FEE,
    DAMAGES,
    REASON,
    REASON_FEE,
    REASON_DAMAGES,
    REASON_REFUSED,
    FEE_HINT,
    DAMAGES_HINT,
    KIND_REQUIRED,
    KIND_REQUIRED_DAMAGES,
    REASON_REQUIRED,
    REFUSED_ONLY,
    UNAVAILABLE,
    'detail.settlement.deductionNotApplicable',
    'detail.deliveryRefused.withheld',
    'detail.deduction.fee',
    'detail.deduction.damages',
    'detail.debitNote.title',
    'detail.debitNote.issued',
    'detail.debitNote.failed',
    'detail.debitNote.unavailable',
    'detail.debitNote.issue',
    'detail.debitNote.download',
    'detail.debitNote.issuedInfo',
    'detail.debitNote.invoicesOffDownload',
    'detail.debitNote.invoicesOffIssue',
    'settlement.approvedFor',
    'detail.settlement.earlierComplaint',
    'detail.settlement.earlierComplaintLower',
    'detail.settlement.earlierComplaintTaken',
    'detail.settlement.maxRefund',
    'detail.settlement.chargesNotReturned',
    'detail.settlement.opensInNewTab',
  ]),
};

function stub(detail: Record<string, unknown>, prefill: Record<string, unknown> | null = PREFILL): void {
  api.get.mockImplementation((path: string) => {
    if (path === '/api/v1/admin/returns/r1') return Promise.resolve({ data: detail });
    if (path === '/api/v1/admin/returns/r1/settlement' && prefill) return Promise.resolve({ data: prefill });
    if (path === '/api/v1/admin/returns/statuses') {
      return Promise.resolve({ data: { statuses: [{ code: detail['statusCode'], isTerminal: false, name: {}, defaultName: 'S' }], transitions: [] } });
    }
    return Promise.resolve({ data: [] });
  });
}

function render(
  permissions: readonly string[] = ['returns:read', 'returns:write', 'invoices:read'],
  options: { present?: readonly string[]; bundle?: typeof BUNDLE } = {},
): void {
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/returns/r1']}>
        <Routes>
          <Route path="/returns/:id" element={<ReturnDetail />} />
        </Routes>
      </MemoryRouter>,
      {
        session: adminSession({ permissions }),
        presence: modulePresence({ present: [...(options.present ?? ['returns', 'invoices'])] }),
      },
    ),
    options.bundle ?? BUNDLE,
  );
}

async function reduceTo(value: string): Promise<void> {
  const amount = await screen.findByRole('spinbutton', { name: 'settlement.approvedFor' });
  await userEvent.clear(amount);
  await userEvent.type(amount, value);
}

const settleButton = (): HTMLElement => screen.getByRole('button', { name: 'returns.detail.settlement.settle' });

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
});

describe('ReturnDetail — an earlier complaint on the same line (#921)', () => {
  it('names it beside the amount, with the way to it', async () => {
    const items = [{ ...PREFILL.items[0], earlierComplaints: [{ returnCaseId: 'c9', reference: 'RMA-9', amount: 6.15 }] }];
    stub(RECEIVED, { ...PREFILL, items });
    render();
    const amount = await screen.findByRole('spinbutton', { name: 'settlement.approvedFor' });
    expect(amount).toHaveAccessibleDescription(/earlierComplaint.*earlierComplaintLower/);
    const link = screen.getByRole('link', { name: /detail\.settlement\.earlierComplaint.*opensInNewTab/ });
    expect(link).toHaveAttribute('href', '/returns/c9');
    // The form keeps what was typed into it.
    expect(link).toHaveAttribute('target', '_blank');
    await expectNoAxeViolations(document.body);
  });

  it('says on a consumer withdrawal that the reduction is left out, and what may be approved at most (#905)', async () => {
    const items = [
      { ...PREFILL.items[0], maxRefundAmount: 130, earlierComplaints: [{ returnCaseId: 'c9', reference: 'RMA-9', amount: 6.15 }] },
    ];
    stub({ ...RECEIVED, consumerWithdrawal: true }, { ...PREFILL, items });
    render();
    const amount = await screen.findByLabelText('settlement.approvedFor');
    expect(amount).toHaveAccessibleDescription(/earlierComplaintTaken.*maxRefund/);
    expect(amount).not.toHaveAccessibleDescription(/earlierComplaintLower/);
  });

  it('says on a complaint that its full refund leaves out delivery and the surcharge (#905)', async () => {
    stub(RECEIVED, { ...PREFILL, chargesNotReturned: { delivery: 15, surcharge: 2.5 } });
    render();
    expect(await screen.findByText('detail.settlement.chargesNotReturned')).toBeInTheDocument();
  });

  it('says nothing when there is none', async () => {
    stub(RECEIVED);
    render();
    expect(await screen.findByRole('spinbutton', { name: 'settlement.approvedFor' })).not.toHaveAttribute('aria-describedby');
  });
});

describe('ReturnDetail — fee or damages at settlement (#2787, PR 3)', () => {
  it('asks nothing while every line is refunded in full', async () => {
    stub(RECEIVED);
    render();
    await screen.findByRole('spinbutton', { name: 'settlement.approvedFor' });
    expect(screen.queryByRole('group', { name: LEGEND })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: REASON })).not.toBeInTheDocument();
  });

  it('asks what a reduced line withheld — fee or damages, nothing chosen — and why', async () => {
    stub(RECEIVED);
    render();
    await reduceTo('10');
    const group = await screen.findByRole('radiogroup', { name: LEGEND });
    const options = within(group).getAllByRole('radio');
    expect(options).toHaveLength(2);
    expect(options[0]).toBe(within(group).getByRole('radio', { name: FEE }));
    expect(options[1]).toBe(within(group).getByRole('radio', { name: DAMAGES }));
    for (const option of options) expect(option).not.toBeChecked();
    expect(screen.getByRole('textbox', { name: REASON })).toBeRequired();
    // Each option says, in one line, what it does to the documents.
    expect(options[0]).toHaveAccessibleDescription(FEE_HINT);
    expect(options[1]).toHaveAccessibleDescription(DAMAGES_HINT);
    await expectNoAxeViolations(document.body);
  });

  it('blocks the settlement until both the kind and the reason are given, and says which is missing', async () => {
    stub(RECEIVED);
    api.post.mockResolvedValue({ data: { totalRefundAmount: 10 } });
    render();
    await reduceTo('10');
    await screen.findByRole('button', { name: 'returns.detail.settlement.settle' });
    await summed();
    await userEvent.click(settleButton());
    expect(await screen.findByText(KIND_REQUIRED)).toBeInTheDocument();
    expect(api.post).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('radio', { name: DAMAGES }));
    await screen.findByRole('button', { name: 'returns.detail.settlement.settle' });
    await summed();
    await userEvent.click(settleButton());
    expect(await screen.findByText(REASON_REQUIRED)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: REASON_DAMAGES })).toHaveAttribute('aria-invalid', 'true');
    expect(api.post).not.toHaveBeenCalled();

    await userEvent.type(screen.getByRole('textbox', { name: REASON_DAMAGES }), 'Scratched housing');
    await screen.findByRole('button', { name: 'returns.detail.settlement.settle' });
    await summed();
    await userEvent.click(settleButton());
    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith(
        '/api/v1/admin/returns/r1/settlement',
        expect.objectContaining({
          lines: [{ returnCaseItemId: 'i1', approvedRefundAmount: 10, deductionKind: 'damages', deductionReason: 'Scratched housing' }],
        }),
      ),
    );
  });

  it('focuses what a line lacks when the page is drawn later than the next frame', async () => {
    stub(RECEIVED);
    render();
    await reduceTo('10');
    // A frame that comes at once, so before React has given the line's field its ref.
    const frame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(0);
      return 0;
    });
    try {
      await screen.findByRole('button', { name: 'returns.detail.settlement.settle' });
      await summed();
      await userEvent.click(settleButton());
      const kinds = (await screen.findByText(KIND_REQUIRED)).closest('td')!;
      await waitFor(() => expect(within(kinds).getAllByRole('radio')).toContain(document.activeElement));
    } finally {
      frame.mockRestore();
    }
  });

  it('names the product and the amount withheld in the question', async () => {
    stub(RECEIVED);
    const bundle = { ...BUNDLE, returns: { ...BUNDLE['returns'], [LEGEND]: 'Withheld {amount} on {product}' } };
    render(undefined, { bundle });
    await reduceTo('10');
    expect(await screen.findByRole('radiogroup', { name: /^Withheld .*2[.,]30.* on Bolt$/ })).toBeInTheDocument();
  });

  it('says on the reason which document prints it, for the kind chosen', async () => {
    stub(RECEIVED);
    render();
    await reduceTo('10');
    expect(await screen.findByRole('textbox', { name: REASON })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: FEE }));
    expect(screen.getByRole('textbox', { name: REASON_FEE })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: DAMAGES }));
    expect(screen.getByRole('textbox', { name: REASON_DAMAGES })).toBeInTheDocument();
  });

  const REFUSED_PREFILL = { ...PREFILL, items: [{ ...PREFILL.items[0], allowedDeductionKinds: ['damages'] }] };

  it('offers only damages on a refused parcel, chosen already, and says why', async () => {
    stub({ ...RECEIVED, deliveryRefused: true }, REFUSED_PREFILL);
    api.post.mockResolvedValue({ data: { totalRefundAmount: 10 } });
    render();
    await reduceTo('10');
    const group = await screen.findByRole('radiogroup', { name: LEGEND });
    expect(within(group).getAllByRole('radio')).toHaveLength(1);
    expect(within(group).getByRole('radio', { name: DAMAGES })).toBeChecked();
    expect(screen.getByText(REFUSED_ONLY)).toBeInTheDocument();
    // The debit note prints a fixed wording on a refused parcel, not the reason.
    await userEvent.type(screen.getByRole('textbox', { name: REASON_REFUSED }), 'Not collected');
    await screen.findByRole('button', { name: 'returns.detail.settlement.settle' });
    await summed();
    await userEvent.click(settleButton());
    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith(
        '/api/v1/admin/returns/r1/settlement',
        expect.objectContaining({
          lines: [{ returnCaseItemId: 'i1', approvedRefundAmount: 10, deductionKind: 'damages', deductionReason: 'Not collected' }],
        }),
      ),
    );
    expect(screen.queryByText(KIND_REQUIRED)).not.toBeInTheDocument();
  });

  it('offers only damages, chosen, once the parcel is marked refused on the open page after a fee was picked', async () => {
    let prefill: Record<string, unknown> = PREFILL;
    api.get.mockImplementation((path: string) => {
      if (path === '/api/v1/admin/returns/r1') return Promise.resolve({ data: RECEIVED });
      if (path === '/api/v1/admin/returns/r1/settlement') return Promise.resolve({ data: prefill });
      if (path === '/api/v1/admin/returns/statuses') {
        return Promise.resolve({ data: { statuses: [{ code: 'received', isTerminal: false, name: {}, defaultName: 'S' }], transitions: [] } });
      }
      return Promise.resolve({ data: [] });
    });
    api.put.mockImplementation(() => {
      prefill = REFUSED_PREFILL;
      return Promise.resolve({ data: { ...RECEIVED, deliveryRefused: true } });
    });
    api.post.mockResolvedValue({ data: { totalRefundAmount: 10 } });
    const bundle = {
      ...BUNDLE,
      returns: { ...BUNDLE['returns'], ...passthroughBundle('returns', ['detail.deliveryRefused.label'])['returns'] },
    };
    render(undefined, { bundle });
    await reduceTo('10');
    await userEvent.click(await screen.findByRole('radio', { name: FEE }));
    await userEvent.type(screen.getByRole('textbox', { name: REASON_FEE }), 'Not collected');

    await userEvent.click(screen.getByRole('switch', { name: 'detail.deliveryRefused.label' }));
    expect(await screen.findByText(REFUSED_ONLY)).toBeInTheDocument();
    const group = screen.getByRole('radiogroup', { name: LEGEND });
    expect(within(group).getAllByRole('radio')).toHaveLength(1);
    expect(within(group).getByRole('radio', { name: DAMAGES })).toBeChecked();

    await screen.findByRole('button', { name: 'returns.detail.settlement.settle' });
    await summed();
    await userEvent.click(settleButton());
    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith(
        '/api/v1/admin/returns/r1/settlement',
        expect.objectContaining({
          lines: [{ returnCaseItemId: 'i1', approvedRefundAmount: 10, deductionKind: 'damages', deductionReason: 'Not collected' }],
        }),
      ),
    );
    expect(screen.queryByText(KIND_REQUIRED)).not.toBeInTheDocument();
  });

  it('marks the line a refused parcel’s refusal names, in words that fit its one kind', async () => {
    stub({ ...RECEIVED, deliveryRefused: true }, REFUSED_PREFILL);
    api.post.mockRejectedValue(
      new ApiError(422, {
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Thrower English',
          details: { code: 'delivery_refused_withheld', returnCaseItemId: 'i1', allowedKinds: ['damages'] },
        },
      } as never),
    );
    render();
    await reduceTo('10');
    await userEvent.type(await screen.findByRole('textbox', { name: REASON_REFUSED }), 'Not collected');
    await screen.findByRole('button', { name: 'returns.detail.settlement.settle' });
    await summed();
    await userEvent.click(settleButton());
    expect(await screen.findByText(KIND_REQUIRED_DAMAGES)).toBeInTheDocument();
    expect(screen.getByRole('radiogroup', { name: LEGEND })).toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByText(KIND_REQUIRED)).not.toBeInTheDocument();
  });

  it('marks the reason of the line a refusal names', async () => {
    stub(RECEIVED);
    api.post.mockRejectedValue(
      new ApiError(422, {
        error: { code: 'VALIDATION_FAILED', message: 'Thrower English', details: { code: 'deduction_reason_required', returnCaseItemId: 'i1' } },
      } as never),
    );
    render();
    await reduceTo('10');
    await userEvent.click(await screen.findByRole('radio', { name: FEE }));
    await userEvent.type(screen.getByRole('textbox', { name: REASON_FEE }), 'x');
    await screen.findByRole('button', { name: 'returns.detail.settlement.settle' });
    await summed();
    await userEvent.click(settleButton());
    await waitFor(() => expect(screen.getByRole('textbox', { name: REASON_FEE })).toHaveAttribute('aria-invalid', 'true'));
  });

  it('warns that the debit note will not be issued now while invoices is off, once damages are chosen', async () => {
    stub(RECEIVED, { ...PREFILL, debitNoteAvailable: false });
    render();
    await reduceTo('10');
    expect(screen.queryByText(UNAVAILABLE)).not.toBeInTheDocument();
    await userEvent.click(await screen.findByRole('radio', { name: DAMAGES }));
    expect(await screen.findByText(UNAVAILABLE)).toBeInTheDocument();
  });

  it('says a refusal of the reason in the operator’s language', async () => {
    stub(RECEIVED);
    api.post.mockRejectedValue(
      new ApiError(422, { error: { code: 'VALIDATION_FAILED', message: 'Thrower English', details: { code: 'deduction_reason_required' } } } as never),
    );
    render();
    await reduceTo('10');
    await userEvent.click(await screen.findByRole('radio', { name: FEE }));
    await userEvent.type(screen.getByRole('textbox', { name: REASON_FEE }), 'x');
    await screen.findByRole('button', { name: 'returns.detail.settlement.settle' });
    await summed();
    await userEvent.click(settleButton());
    expect((await screen.findAllByText(REASON_REQUIRED)).length).toBeGreaterThan(0);
    expect(screen.queryByText('Thrower English')).not.toBeInTheDocument();
  });

  // Issue #2903 — a settlement retried after a failed commit with other damages
  // than the debit note already issued states. The backend says it in the
  // operator's language, naming the note's number, total and line amounts; the
  // form keeps what was typed so the operator can settle with those amounts.
  it('says a retry with other damages than the issued note, naming the note’s amounts, and keeps the form', async () => {
    stub(RECEIVED);
    const sentence =
      'Dla tego zwrotu wystawiono już notę księgową NK 1/2026 na 2.30 PLN (Bolt: 2.30 PLN), więc nie można wystawić noty ' +
      'na inne kwoty. Rozlicz zwrot z tymi kwotami odszkodowania w każdej pozycji. Niczego nie wystawiono.';
    api.post.mockRejectedValue(
      new ApiError(422, {
        error: {
          code: 'DEBIT_NOTE_AMOUNT_CHANGED',
          message: sentence,
          details: { returnCaseId: 'r1', number: 'NK 1/2026', currency: 'PLN', total: '2.30', lineAmounts: 'Bolt: 2.30 PLN' },
        },
      } as never),
    );
    render();
    await reduceTo('5');
    await userEvent.click(await screen.findByRole('radio', { name: DAMAGES }));
    await userEvent.type(screen.getByRole('textbox', { name: REASON_DAMAGES }), 'Scratched housing');
    await screen.findByRole('button', { name: 'returns.detail.settlement.settle' });
    await summed();
    await userEvent.click(settleButton());
    expect(await screen.findByText(sentence)).toBeInTheDocument();
    expect(screen.getByRole('spinbutton', { name: 'settlement.approvedFor' })).toHaveValue(5);
    expect(screen.getByRole('radio', { name: DAMAGES })).toBeChecked();
    expect(screen.getByRole('textbox', { name: REASON_DAMAGES })).not.toHaveAttribute('aria-invalid', 'true');
    expect(settleButton()).toBeEnabled();
  });
});

describe('ReturnDetail — a settled return’s deductions and debit note (#2787, PR 3)', () => {
  const SETTLED = {
    ...RECEIVED,
    statusCode: 'resolved',
    resolutionType: 'refund',
    items: [{ ...ITEM, approvedRefundAmount: 10, deduction: { kind: 'damages', amount: 2.3, reason: 'Scratched housing' } }],
  };

  it('shows each line’s deduction: its kind, amount and reason', async () => {
    stub(SETTLED, null);
    render();
    expect(await screen.findByText('detail.deduction.damages')).toBeInTheDocument();
  });

  it('shows the issued note, with its download to a reader of invoices', async () => {
    stub({ ...SETTLED, debitNote: { outcome: 'issued', id: NOTE_ID, number: 'NK 1/2026' } }, null);
    render();
    expect(await screen.findByText('detail.debitNote.issued')).toBeInTheDocument();
    const download = screen.getByRole('link', { name: /detail\.debitNote\.download/ });
    expect(download.getAttribute('href')).toMatch(new RegExp(`/api/v1/admin/debit-notes/${NOTE_ID}/pdf$`));
    expect(screen.queryByRole('button', { name: 'detail.debitNote.issue' })).not.toBeInTheDocument();
    await expectNoAxeViolations(document.body);
  });

  it('offers no download without invoices:read', async () => {
    stub({ ...SETTLED, debitNote: { outcome: 'issued', id: NOTE_ID, number: 'NK 1/2026' } }, null);
    render(['returns:read', 'returns:write']);
    expect(await screen.findByText('detail.debitNote.issued')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /detail\.debitNote\.download/ })).not.toBeInTheDocument();
  });

  it.each([
    ['failed', 'detail.debitNote.failed'],
    ['unavailable', 'detail.debitNote.unavailable'],
  ])('offers a note that %s to be issued again, to a holder of returns:write', async (outcome, sentence) => {
    stub({ ...SETTLED, debitNote: { outcome, id: null, number: null } }, null);
    api.post.mockResolvedValue({ data: { outcome: 'issued', id: NOTE_ID, number: 'NK 1/2026' } });
    render();
    expect(await screen.findByText(sentence)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'detail.debitNote.issue' }));
    expect(api.post).toHaveBeenCalledWith('/api/v1/admin/returns/r1/debit-note', {});
    expect(await screen.findByText('detail.debitNote.issuedInfo')).toBeInTheDocument();
  });

  it('offers no download while invoices is off, and says why', async () => {
    stub({ ...SETTLED, debitNote: { outcome: 'issued', id: NOTE_ID, number: 'NK 1/2026' } }, null);
    render(undefined, { present: ['returns'] });
    expect(await screen.findByText('detail.debitNote.issued')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /detail\.debitNote\.download/ })).not.toBeInTheDocument();
    expect(screen.getByText('detail.debitNote.invoicesOffDownload')).toBeInTheDocument();
  });

  it('offers no retry while invoices is off, and says why', async () => {
    stub({ ...SETTLED, debitNote: { outcome: 'unavailable', id: null, number: null } }, null);
    render(undefined, { present: ['returns'] });
    expect(await screen.findByText('detail.debitNote.unavailable')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'detail.debitNote.issue' })).not.toBeInTheDocument();
    expect(screen.getByText('detail.debitNote.invoicesOffIssue')).toBeInTheDocument();
  });

  it('holds the button busy while the note is issued, then says it was issued once', async () => {
    stub({ ...SETTLED, debitNote: { outcome: 'failed', id: null, number: null } }, null);
    let resolve: (value: unknown) => void = () => {};
    api.post.mockReturnValue(new Promise((r) => (resolve = r)));
    render();
    const button = await screen.findByRole('button', { name: 'detail.debitNote.issue' });
    await userEvent.click(button);
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
    stub({ ...SETTLED, debitNote: { outcome: 'issued', id: NOTE_ID, number: 'NK 1/2026' } }, null);
    resolve({ data: { outcome: 'issued', id: NOTE_ID, number: 'NK 1/2026' } });
    expect(await screen.findByText('detail.debitNote.issued')).toBeVisible();
    // Announced to a screen reader, not shown a second time.
    expect(screen.getByText('detail.debitNote.issuedInfo').closest('[role="status"]')).toHaveClass('sr-only');
  });

  it('shows a refused retry inside the card', async () => {
    stub({ ...SETTLED, debitNote: { outcome: 'failed', id: null, number: null } }, null);
    api.post.mockRejectedValue(
      new ApiError(422, { error: { code: 'DEBIT_NOTE_EMPTY', message: 'The debit note has no line.' } } as never),
    );
    render();
    await userEvent.click(await screen.findByRole('button', { name: 'detail.debitNote.issue' }));
    const card = screen.getByText('detail.debitNote.title').closest('[data-debit-note-card]') as HTMLElement;
    expect(await within(card).findByText('The debit note has no line.')).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'detail.debitNote.issue' })).toBeEnabled();
  });

  it('offers no retry without returns:write', async () => {
    stub({ ...SETTLED, debitNote: { outcome: 'failed', id: null, number: null } }, null);
    render(['returns:read', 'invoices:read']);
    expect(await screen.findByText('detail.debitNote.failed')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'detail.debitNote.issue' })).not.toBeInTheDocument();
  });
});
