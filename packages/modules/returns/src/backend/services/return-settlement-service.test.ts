import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CorrectiveInvoiceInput, OrderReturnContextPort } from '@endora-commerce/contracts';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { HttpError } from '@endora-commerce/platform/http';
import { ReturnSettlementService, type ReturnSettlementServiceDeps } from './return-settlement-service.js';
import { settledReturnLine } from '../domain/refund-math.js';

/**
 * Issue #875 (architect's ruling on PR #937, item 5): the settlement recomputes
 * the default from the order, so an order it cannot read is refused — `404`,
 * before any effect and with nothing written — never settled on the figures
 * stored at creation. A switched-off `orders` still answers `503`.
 */
const CASE_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const ITEM_ID = 'aaaaaaaa-0000-4000-8000-000000000002';

function harness(
  getReturnContext: OrderReturnContextPort['getReturnContext'],
  over: { rc?: Record<string, unknown>; awaitingFirstInvoice?: boolean; vatInvoiceIssuer?: 'platform' | 'elsewhere' | null } = {},
) {
  const rc = {
    id: CASE_ID,
    kind: 'return',
    orderId: 'aaaaaaaa-0000-4000-8000-000000000003',
    statusCode: 'received',
    resolutionType: null,
    currency: 'PLN',
    organizationId: 'aaaaaaaa-0000-4000-8000-000000000004',
    ...over.rc,
  };
  const item = {
    id: ITEM_ID,
    returnCaseId: CASE_ID,
    orderItemId: 'aaaaaaaa-0000-4000-8000-000000000005',
    productName: 'Bolt',
    quantity: 1,
    defaultRefundAmount: '12.32',
    defaultDiscountAmount: '0.00',
    approvedRefundAmount: '12.32',
  };
  const em = {
    findOne: vi.fn(async () => rc),
    find: vi.fn(async () => [item]),
    getConnection: () => ({
      transactional: async <T>(work: (lock: unknown) => Promise<T>) => work({}),
      execute: async () => [],
    }),
    flush: vi.fn(),
    persist: vi.fn(),
  };
  const deps = {
    emFactory: () => em as unknown as EntityManager,
    events: { emit: vi.fn() },
    transitions: { prepare: vi.fn() },
    graphService: { loadGraph: vi.fn(async () => ({ canTransition: () => true })) },
    paymentRefund: { refund: vi.fn() },
    correctiveInvoice: { validateCorrection: vi.fn(), createCorrection: vi.fn() },
    creditTopup: { creditFromReturn: vi.fn() },
    orderContext: { getReturnContext: vi.fn(getReturnContext) },
    // Issue #2787 — the prefill asks for a return too whether its correction is mandatory.
    awaitingFirstInvoice: vi.fn(async () => over.awaitingFirstInvoice ?? false),
    // Issues #2787, #2819 — every correction is mandatory once the platform issued the order's VAT invoice.
    vatInvoiceIssuer: vi.fn(async () => over.vatInvoiceIssuer ?? null),
    // Issue #2903 — no earlier attempt left anything behind.
    refundMethods: { methodsWithoutConsent: vi.fn(async () => null), assertAllowed: vi.fn(async () => {}) },
    attempts: { withoutDecision: vi.fn(async () => null), moneyState: vi.fn(async () => 'not_recorded'), unanswered: vi.fn(() => []), refundUnconfirmed: vi.fn(async () => null), reportedAfterStatement: vi.fn(async () => null), canAsk: vi.fn(() => true), noMoneyAsked: vi.fn(async () => true) },
    commandBus: { run: vi.fn() },
  };
  const service = new ReturnSettlementService(deps as unknown as ReturnSettlementServiceDeps);
  const nothingHappened = () => {
    expect(deps.paymentRefund.refund).not.toHaveBeenCalled();
    expect(deps.creditTopup.creditFromReturn).not.toHaveBeenCalled();
    expect(deps.correctiveInvoice.validateCorrection).not.toHaveBeenCalled();
    expect(deps.correctiveInvoice.createCorrection).not.toHaveBeenCalled();
    expect(deps.transitions.prepare).not.toHaveBeenCalled();
    expect(deps.commandBus.run).not.toHaveBeenCalled();
    expect(em.flush).not.toHaveBeenCalled();
    expect(em.persist).not.toHaveBeenCalled();
  };
  return { service, nothingHappened };
}

const request = {
  resolutionType: 'refund' as const,
  refundPaymentMethodId: 'aaaaaaaa-0000-4000-8000-000000000006',
  lines: [{ returnCaseItemId: ITEM_ID, approvedRefundAmount: 12.32 }],
};

describe('ReturnSettlementService — an order it cannot read (#875)', () => {
  it('refuses with 404 and makes no gateway, credit or correction call, and writes nothing', async () => {
    const { service, nothingHappened } = harness(async () => null);
    await expect(service.settle(CASE_ID, 'admin', request)).rejects.toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });
    nothingHappened();
  });

  it('lets a switched-off orders module answer 503, uncaught', async () => {
    const { service, nothingHappened } = harness(async () => {
      throw new ModuleDisabledError('orders');
    });
    await expect(service.settle(CASE_ID, 'admin', request)).rejects.toBeInstanceOf(ModuleDisabledError);
    nothingHappened();
  });

  // Issue #2787 (PR 2) — a refused parcel before the first VAT invoice: its
  // goods stay off that invoice and nothing is corrected, so nothing is mandatory.
  it('does not make the correction of a refused parcel mandatory before the first invoice', async () => {
    const delivered = harness(async () => null, { awaitingFirstInvoice: true });
    expect((await delivered.service.getPrefill(CASE_ID)).correctiveInvoiceRequired).toBe(true);
    const refused = harness(async () => null, { awaitingFirstInvoice: true, rc: { deliveryRefused: true } });
    expect((await refused.service.getPrefill(CASE_ID)).correctiveInvoiceRequired).toBe(false);
  });

  // Issue #2819 (owner's ruling, 2026-12-22) — once the platform issued the
  // order's VAT invoice, every settlement that lowers its value is corrected
  // (art. 106j(1) of the Polish VAT Act): a return, a complaint and a refused
  // parcel alike (#2787). The prefill says so, and on what basis.
  it('makes every correction mandatory after the VAT invoice the platform issued', async () => {
    for (const rc of [{}, { kind: 'complaint' }, { deliveryRefused: true }]) {
      const { service } = harness(async () => null, { vatInvoiceIssuer: 'platform', rc });
      const prefill = await service.getPrefill(CASE_ID);
      expect(prefill.correctiveInvoiceRequired).toBe(true);
      expect(prefill.correctiveInvoiceBasis).toBe('platform_invoice');
    }
  });

  // Issue #2819 — `invoices` off, or a VAT invoice issued elsewhere (an ERP
  // import): the opt-out stays, and the form says where the correction belongs.
  it('leaves the correction to the operator when the VAT invoice was issued elsewhere', async () => {
    for (const rc of [{}, { kind: 'complaint' }, { deliveryRefused: true }]) {
      const { service } = harness(async () => null, { vatInvoiceIssuer: 'elsewhere', rc });
      const prefill = await service.getPrefill(CASE_ID);
      expect(prefill.correctiveInvoiceRequired).toBe(false);
      expect(prefill.correctiveInvoiceBasis).toBe('issued_elsewhere');
    }
  });

  // Before any VAT invoice: unchanged (#2754, #2787) — mandatory, after that
  // invoice, except for a refused parcel, whose goods stay off it.
  it('keeps the rule before the first VAT invoice', async () => {
    const delivered = harness(async () => null, { awaitingFirstInvoice: true });
    expect(await delivered.service.getPrefill(CASE_ID)).toMatchObject({ correctiveInvoiceRequired: true, correctiveInvoiceBasis: 'awaiting_first_invoice' });
    const refused = harness(async () => null, { awaitingFirstInvoice: true, rc: { deliveryRefused: true } });
    const prefill = await refused.service.getPrefill(CASE_ID);
    expect(prefill.correctiveInvoiceRequired).toBe(false);
    expect(prefill).not.toHaveProperty('correctiveInvoiceBasis');
  });

  it('keeps showing the stored figures in the prefill', async () => {
    const { service } = harness(async () => null);
    const prefill = await service.getPrefill(CASE_ID);
    expect(prefill.items).toEqual([expect.objectContaining({ defaultRefundAmount: 12.32, approvedRefundAmount: 12.32 })]);
  });
});

describe('the credit a settlement tops up (`specs/182-related-payers/` FR-082, RP-7)', () => {
  it('is the payer\'s for an order a related payer paid', async () => {
    const { creditTopupOrganizationId } = await import('./return-settlement-service.js');
    expect(creditTopupOrganizationId('buyer-x', { payerOrganizationId: 'payer-y' })).toBe('payer-y');
  });

  it('is the buyer\'s otherwise, and nobody\'s for a case with no organization', async () => {
    const { creditTopupOrganizationId } = await import('./return-settlement-service.js');
    expect(creditTopupOrganizationId('buyer-x', { payerOrganizationId: null })).toBe('buyer-x');
    expect(creditTopupOrganizationId('buyer-x', null)).toBe('buyer-x');
    expect(creditTopupOrganizationId(null, { payerOrganizationId: null })).toBeNull();
  });
});

/**
 * Issue #1365 — a `returned_goods` line of the correction a settlement asks for
 * carries the line's **whole** recomputed default discount, whatever amount was
 * approved: the goods left, and their share of the discount left with them. It
 * is the figure the read port reports for the line (`settledReturnLine`), so an
 * order invoiced before the return and one invoiced after it split the VAT the
 * same way (`specs/pricing/worked-examples.md` §10.22). A complaint's
 * `price_reduction` line still carries none.
 */
describe('ReturnSettlementService — the discount a returned line carries back (#1365)', () => {
  const ORDER_ID = 'bbbbbbbb-0000-4000-8000-000000000001';
  const A = 'bbbbbbbb-0000-4000-8000-0000000000a1';
  const B = 'bbbbbbbb-0000-4000-8000-0000000000b1';
  const COMPLAINT_ID = 'bbbbbbbb-0000-4000-8000-000000000002';

  const orderLine = (orderItemId: string, unitNetPrice: string, purchasedQty: number, taxRate: string, paidLineAmount: number) => ({
    orderItemId,
    productId: orderItemId,
    name: orderItemId === A ? 'Bolt' : 'Washer',
    purchasedQty,
    paidUnitAmount: paidLineAmount / purchasedQty,
    paidLineAmount,
    unitNetPrice,
    taxRate,
    returnableAtPurchase: true,
  });
  const context = (lines: ReturnType<typeof orderLine>[], productsPaidTotal: string, discountTotal: string) => ({
    salesChannelId: 'bbbbbbbb-0000-4000-8000-000000000003',
    customerAccountId: 'bbbbbbbb-0000-4000-8000-000000000004',
    organizationId: 'bbbbbbbb-0000-4000-8000-000000000005',
    payerOrganizationId: null,
    currency: 'PLN',
    completingStatusEnteredAt: new Date(),
    placedAt: new Date(),
    paymentMethodId: null,
    vatMethod: 'per_rate' as const,
    productsPaidTotal,
    discountTotal,
    deliveryTotal: '0.00',
    paymentSurcharge: '0.00',
    lines,
  });
  /** RD1: 3 × 10.01 at 23 % less a 6.94 order discount — 30.00 paid for the goods. */
  const discountedBolts = () => context([orderLine(A, '10.0100', 3, '0.2300', 36.94)], '30.00', '6.94');
  /** P3's shape: A = 3 × 10.01 at 23 %, B = 2 × 4.995 at 8 %, a 5.00 order discount — 42.73 paid. */
  const twoRate = () =>
    context([orderLine(A, '10.0100', 3, '0.2300', 36.94), orderLine(B, '4.9950', 2, '0.0800', 10.79)], '42.73', '5.00');

  interface Line {
    orderItemId: string;
    quantity: number;
    defaultRefundAmount: string;
    defaultDiscountAmount: string;
  }

  /** Settles case `CASE_ID` of `kind` at `approved`, and returns the correction it asked for. */
  async function correctionAsked(opts: {
    order: ReturnType<typeof context>;
    kind: 'return' | 'complaint';
    lines: Line[];
    approved: number[];
    /** Earlier cases of the order, already settled. */
    history?: Array<{ id: string; kind: 'return' | 'complaint'; resolutionType: 'refund'; lines: Array<Line & { approvedRefundAmount: string }> }>;
    /** Issue #2787 — the operator's opt-out, and whether the order still waits for its first VAT invoice. */
    createCorrectiveInvoice?: boolean;
    awaitingFirstInvoice?: boolean;
    /** Issues #2787, #2819 — who issued the order's VAT invoice: the platform, elsewhere, or nobody yet. */
    vatInvoiceIssuer?: 'platform' | 'elsewhere' | null;
    /** Issue #2819 — the resolution settled; a refund unless given. */
    resolutionType?: 'refund' | 'credit' | 'replacement' | 'repair';
    /** Issue #2787 (PR 2) — the case marked *Parcel refused — never delivered*. */
    deliveryRefused?: boolean;
    /** When given, the settlement is expected to be refused before any correction is asked for; the refusal lands here. */
    refusal?: { error?: unknown };
    /** Issue #2787 (PR 3) — what the operator said was withheld on each line. */
    deductions?: Array<{ deductionKind?: 'fee' | 'damages'; deductionReason?: string } | undefined>;
    /** When true, the settlement is expected to move the money and ask for no correction at all. */
    noCorrection?: boolean;
  }) {
    const rc = {
      id: CASE_ID,
      kind: opts.kind,
      deliveryRefused: opts.deliveryRefused ?? false,
      orderId: ORDER_ID,
      statusCode: 'received',
      resolutionType: null,
      currency: 'PLN',
      organizationId: opts.order.organizationId,
      freeReturnEligible: false,
      submittedAt: new Date(),
    };
    const items = opts.lines.map((l, i) => ({
      id: `cccccccc-0000-4000-8000-00000000000${i}`,
      returnCaseId: CASE_ID,
      productName: 'Bolt',
      approvedRefundAmount: l.defaultRefundAmount,
      ...l,
    }));
    const earlierCases = (opts.history ?? []).map((c) => ({ id: c.id, kind: c.kind, orderId: ORDER_ID, statusCode: 'resolved', resolutionType: c.resolutionType }));
    const earlierItems = (opts.history ?? []).flatMap((c) =>
      c.lines.map((l, i) => ({ id: `dddddddd-0000-4000-8000-00000000000${i}`, returnCaseId: c.id, productName: 'Bolt', ...l })),
    );
    const em = {
      findOne: vi.fn(async () => rc),
      find: vi.fn(async (_entity: unknown, where: { orderId?: string; returnCaseId?: string | { $in: string[] } }) => {
        if (where.orderId) return [rc, ...earlierCases];
        if (typeof where.returnCaseId === 'string') return items;
        return [...items, ...earlierItems];
      }),
      getConnection: () => ({
        transactional: async <T>(work: (lock: unknown) => Promise<T>) => work({}),
        execute: async () => [],
      }),
      execute: vi.fn(async () => []),
      count: vi.fn(async () => 1),
      flush: vi.fn(),
      persist: vi.fn(),
    };
    let asked: CorrectiveInvoiceInput | undefined;
    const stop = new Error('the correction was validated');
    const deps = {
      emFactory: () => em as unknown as EntityManager,
      events: { emit: vi.fn() },
      transitions: { prepare: vi.fn() },
      graphService: { loadGraph: vi.fn(async () => ({ canTransition: () => true })) },
      paymentRefund: { refund: vi.fn() },
      correctiveInvoice: {
        validateCorrection: vi.fn(async (input: CorrectiveInvoiceInput) => {
          asked = input;
          throw stop;
        }),
        createCorrection: vi.fn(),
      },
      creditTopup: { creditFromReturn: vi.fn() },
      orderContext: { getReturnContext: vi.fn(async () => opts.order) },
      resolveTimeZone: vi.fn(async () => 'Europe/Warsaw'),
      awaitingFirstInvoice: vi.fn(async () => opts.awaitingFirstInvoice ?? false),
      vatInvoiceIssuer: vi.fn(async () => opts.vatInvoiceIssuer ?? null),
      // Issue #2903 — no earlier attempt left anything behind.
      refundMethods: { methodsWithoutConsent: vi.fn(async () => null), assertAllowed: vi.fn(async () => {}) },
      attempts: { withoutDecision: vi.fn(async () => null), moneyState: vi.fn(async () => 'not_recorded'), unanswered: vi.fn(() => []), refundUnconfirmed: vi.fn(async () => null), reportedAfterStatement: vi.fn(async () => null), canAsk: vi.fn(() => true), noMoneyAsked: vi.fn(async () => true) },
      commandBus: { run: vi.fn() },
      // Issue #2787 (PR 3) — the debit note damages are documented on.
      debitNote: { validateForReturn: vi.fn(), validateNoNoteForReturn: vi.fn(), issueForReturn: vi.fn() },
      debitNoteAvailable: vi.fn(() => true),
    };
    const service = new ReturnSettlementService(deps as unknown as ReturnSettlementServiceDeps);
    const settling = service.settle(CASE_ID, 'admin', {
      resolutionType: opts.resolutionType ?? 'refund',
      refundPaymentMethodId: 'aaaaaaaa-0000-4000-8000-000000000006',
      lines: items.map((it, i) => ({ returnCaseItemId: it.id, approvedRefundAmount: opts.approved[i]!, ...opts.deductions?.[i] })),
      ...(opts.createCorrectiveInvoice === undefined ? {} : { createCorrectiveInvoice: opts.createCorrectiveInvoice }),
    });
    if (opts.noCorrection) {
      // The settlement goes on past the money into the unit of work, which this harness does not wire.
      const stopped = await settling.then(
        () => undefined,
        (err: unknown) => err,
      );
      expect(deps.correctiveInvoice.validateCorrection).not.toHaveBeenCalled();
      expect(deps.correctiveInvoice.createCorrection).not.toHaveBeenCalled();
      expect(deps.paymentRefund.refund).toHaveBeenCalledTimes(opts.resolutionType === undefined || opts.resolutionType === 'refund' ? 1 : 0);
      // Whatever stopped the harness, it was never the opt-out refused.
      expect((stopped as { details?: { code?: unknown } } | undefined)?.details?.code).not.toBe('corrective_invoice_required');
      return asked!;
    }
    if (opts.refusal) {
      opts.refusal.error = await settling.then(
        () => undefined,
        (err: unknown) => err,
      );
      expect(deps.correctiveInvoice.validateCorrection).not.toHaveBeenCalled();
    } else {
      await expect(settling).rejects.toBe(stop);
    }
    expect(deps.paymentRefund.refund).not.toHaveBeenCalled();
    return asked!;
  }

  const oneBolt: Line = { orderItemId: A, quantity: 1, defaultRefundAmount: '10.01', defaultDiscountAmount: '2.31' };

  it('RD1 — 5.00 approved of a 10.01 default sends the whole 2.31, the figure the read port reports', async () => {
    const asked = await correctionAsked({ order: discountedBolts(), kind: 'return', lines: [oneBolt], approved: [5], deductions: [{ deductionReason: 'Opened' }] });
    expect(asked.total).toBe(5);
    expect(asked.lines).toEqual([expect.objectContaining({ orderItemId: A, amount: 5, basis: 'returned_goods', discount: 2.31 })]);
    const read = settledReturnLine({ defaultRefundAmount: '10.01', defaultDiscountAmount: '2.31', approvedRefundAmount: '5.00' });
    expect(asked.lines[0]!.discount).toBe(Number(read.discount));
  });

  it('RD2 — 0.00 approved still sends the whole 2.31', async () => {
    const asked = await correctionAsked({ order: discountedBolts(), kind: 'return', lines: [oneBolt], approved: [0], deductions: [{ deductionReason: 'Opened' }] });
    expect(asked.total).toBe(0);
    expect(asked.lines).toEqual([expect.objectContaining({ amount: 0, basis: 'returned_goods', discount: 2.31 })]);
  });

  it('the default approved sends the whole share, as before', async () => {
    const asked = await correctionAsked({ order: discountedBolts(), kind: 'return', lines: [oneBolt], approved: [10.01] });
    expect(asked.lines).toEqual([expect.objectContaining({ amount: 10.01, discount: 2.31 })]);
  });

  it('a line the ceiling binds (P3: 15.00 < 22.04 effective < 22.05 default) sends its whole 2.58', async () => {
    const asked = await correctionAsked({
      order: twoRate(),
      kind: 'return',
      lines: [{ orderItemId: A, quantity: 2, defaultRefundAmount: '22.05', defaultDiscountAmount: '2.58' }],
      approved: [15],
      deductions: [{ deductionReason: 'Opened' }],
      history: [
        {
          id: COMPLAINT_ID,
          kind: 'complaint',
          resolutionType: 'refund',
          lines: [{ orderItemId: A, quantity: 1, defaultRefundAmount: '11.03', defaultDiscountAmount: '1.29', approvedRefundAmount: '11.03' }],
        },
      ],
    });
    expect(asked.lines).toEqual([expect.objectContaining({ amount: 15, basis: 'returned_goods', discount: 2.58 })]);
  });

  it('a complaint\'s price_reduction line still sends no discount', async () => {
    const asked = await correctionAsked({ order: discountedBolts(), kind: 'complaint', lines: [oneBolt], approved: [6.15] });
    expect(asked.lines).toHaveLength(1);
    expect(asked.lines[0]).toMatchObject({ amount: 6.15, basis: 'price_reduction' });
    expect(asked.lines[0]).not.toHaveProperty('discount');
  });

  // Issue #2787 — a return settled before the order's first VAT invoice is
  // corrected after it, as a complaint is: the operator cannot opt out.
  it('validates the correction of a return before the first invoice whatever the opt-out', async () => {
    const asked = await correctionAsked({
      order: discountedBolts(),
      kind: 'return',
      lines: [oneBolt],
      approved: [10.01],
      createCorrectiveInvoice: false,
      awaitingFirstInvoice: true,
    });
    expect(asked.lines).toEqual([expect.objectContaining({ amount: 10.01, basis: 'returned_goods' })]);
  });

  // Issue #2787 (Q-7) — the reason the correction names: the return's day,
  // and what the operator withheld below the line's effective default.
  it('names the fee withheld below the effective default, a gross amount, and the day of the return', async () => {
    const asked = await correctionAsked({
      order: discountedBolts(),
      kind: 'return',
      lines: [oneBolt],
      approved: [5],
      deductions: [{ deductionReason: 'Missing packaging' }],
    });
    expect(asked.lines).toEqual([expect.objectContaining({ amount: 5, fee: { amount: 5.01, reason: 'Missing packaging' } })]);
    expect(asked.returnedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('never names the cut the line ceiling made for complaint money as a fee', async () => {
    const asked = await correctionAsked({
      order: twoRate(),
      kind: 'return',
      lines: [{ orderItemId: A, quantity: 2, defaultRefundAmount: '22.05', defaultDiscountAmount: '2.58' }],
      approved: [15],
      deductions: [{ deductionKind: 'fee', deductionReason: 'Opened' }],
      history: [
        {
          id: COMPLAINT_ID,
          kind: 'complaint',
          resolutionType: 'refund',
          lines: [{ orderItemId: A, quantity: 1, defaultRefundAmount: '11.03', defaultDiscountAmount: '1.29', approvedRefundAmount: '11.03' }],
        },
      ],
    });
    // 22.04 effective (the ceiling), 15.00 approved: 7.04 withheld, not 7.05.
    expect(asked.lines).toEqual([expect.objectContaining({ amount: 15, fee: { amount: 7.04, reason: 'Opened' } })]);
    const settledAtDefault = await correctionAsked({ order: discountedBolts(), kind: 'return', lines: [oneBolt], approved: [10.01] });
    expect(settledAtDefault.lines[0]).not.toHaveProperty('fee');
  });

  // Issue #2787 (PR 2) — goods a VAT invoice already covers, never delivered:
  // the correction zeroing them says the parcel was refused.
  it('asks for a correction that says the parcel was refused', async () => {
    const asked = await correctionAsked({ order: discountedBolts(), kind: 'return', lines: [oneBolt], approved: [10.01], deliveryRefused: true });
    expect(asked).toMatchObject({ deliveryRefused: true, lines: [expect.objectContaining({ amount: 10.01, basis: 'returned_goods' })] });
    const delivered = await correctionAsked({ order: discountedBolts(), kind: 'return', lines: [oneBolt], approved: [10.01] });
    expect(delivered).not.toHaveProperty('deliveryRefused');
  });

  // Issue #2787 — a refused parcel was never delivered, so nothing withheld on
  // it is a fee with VAT (accountant's ruling of 2026-12-21): it is damages,
  // documented on a debit note, or the parcel is refunded in full.
  it('refuses a fee, or no kind, on a refused parcel, before any money moves', async () => {
    for (const deductions of [undefined, [{ deductionKind: 'fee' as const, deductionReason: 'Not collected' }]]) {
      const refusal: { error?: unknown } = {};
      await correctionAsked({ order: discountedBolts(), kind: 'return', lines: [oneBolt], approved: [5], deliveryRefused: true, refusal, ...(deductions ? { deductions } : {}) });
      expect(refusal.error).toMatchObject({
        statusCode: 422,
        code: 'VALIDATION_FAILED',
        details: { code: 'delivery_refused_withheld', returnCaseItemId: 'cccccccc-0000-4000-8000-000000000000', allowedKinds: ['damages'] },
      });
    }
    // Refunded in full, it settles as before.
    const asked = await correctionAsked({ order: discountedBolts(), kind: 'return', lines: [oneBolt], approved: [10.01], deliveryRefused: true });
    expect(asked.lines[0]).not.toHaveProperty('fee');
  });

  it('settles damages on a refused parcel: the goods credited in full, no fee named', async () => {
    const asked = await correctionAsked({
      order: discountedBolts(),
      kind: 'return',
      lines: [oneBolt],
      approved: [5],
      deliveryRefused: true,
      deductions: [{ deductionKind: 'damages', deductionReason: 'Parcel not collected' }],
    });
    expect(asked).toMatchObject({ deliveryRefused: true, total: 10.01 });
    expect(asked.lines).toEqual([expect.objectContaining({ amount: 10.01, basis: 'returned_goods', discount: 2.31 })]);
    expect(asked.lines[0]).not.toHaveProperty('fee');
  });

  // Issue #2787 (PR 3) — the operator says what each withheld amount is.
  it('credits damages in full after the invoice, and counts them in the correction total', async () => {
    const asked = await correctionAsked({
      order: discountedBolts(),
      kind: 'return',
      lines: [oneBolt],
      approved: [5],
      deductions: [{ deductionKind: 'damages', deductionReason: 'Scratched housing' }],
    });
    expect(asked.total).toBe(10.01);
    expect(asked.lines).toEqual([expect.objectContaining({ amount: 10.01, basis: 'returned_goods' })]);
    expect(asked.lines[0]).not.toHaveProperty('fee');
  });

  it('refuses a reduced line without a reason', async () => {
    for (const deductions of [undefined, [{ deductionKind: 'damages' as const }], [{ deductionKind: 'fee' as const }]]) {
      const refusal: { error?: unknown } = {};
      await correctionAsked({ order: discountedBolts(), kind: 'return', lines: [oneBolt], approved: [5], refusal, ...(deductions ? { deductions } : {}) });
      expect(refusal.error).toMatchObject({
        statusCode: 422,
        code: 'VALIDATION_FAILED',
        details: { code: 'deduction_reason_required', returnCaseItemId: 'cccccccc-0000-4000-8000-000000000000' },
      });
    }
  });

  it('refuses a kind or a reason on a line nothing is withheld on, or on a complaint line', async () => {
    const cases = [
      { kind: 'return' as const, approved: [10.01], deductions: [{ deductionKind: 'damages' as const }] },
      { kind: 'return' as const, approved: [10.01], deductions: [{ deductionReason: 'Opened' }] },
      { kind: 'complaint' as const, approved: [6.15], deductions: [{ deductionKind: 'fee' as const, deductionReason: 'Opened' }] },
    ];
    for (const c of cases) {
      const refusal: { error?: unknown } = {};
      await correctionAsked({ order: discountedBolts(), lines: [oneBolt], refusal, ...c });
      expect(refusal.error).toMatchObject({
        statusCode: 422,
        code: 'VALIDATION_FAILED',
        details: { code: 'deduction_not_applicable', returnCaseItemId: 'cccccccc-0000-4000-8000-000000000000' },
      });
    }
  });

  // The kind is judged against the effective default recomputed under the
  // lock: the ceiling's cut for complaint money is not a withheld amount.
  it('judges the kind against the recomputed effective default, not the stored one', async () => {
    const refusal: { error?: unknown } = {};
    await correctionAsked({
      order: twoRate(),
      kind: 'return',
      lines: [{ orderItemId: A, quantity: 2, defaultRefundAmount: '22.05', defaultDiscountAmount: '2.58' }],
      // 22.04 is the effective default: nothing is withheld, so no kind.
      approved: [22.04],
      deductions: [{ deductionKind: 'fee', deductionReason: 'Opened' }],
      refusal,
      history: [
        {
          id: COMPLAINT_ID,
          kind: 'complaint',
          resolutionType: 'refund',
          lines: [{ orderItemId: A, quantity: 1, defaultRefundAmount: '11.03', defaultDiscountAmount: '1.29', approvedRefundAmount: '11.03' }],
        },
      ],
    });
    expect(refusal.error).toMatchObject({ statusCode: 422, details: { code: 'deduction_not_applicable' } });
  });

  // Issue #2819 (owner's ruling, 2026-12-22) — after the VAT invoice the
  // platform issued, the opt-out is refused before any money moves: a return,
  // a complaint and a refused parcel (#2787) alike, refunded or credited.
  it('refuses the opt-out after the VAT invoice the platform issued, before any money moves', async () => {
    for (const opts of [
      { kind: 'return' as const },
      { kind: 'complaint' as const },
      { kind: 'return' as const, deliveryRefused: true },
      { kind: 'return' as const, resolutionType: 'credit' as const },
    ]) {
      const refusal: { error?: unknown } = {};
      await correctionAsked({
        order: discountedBolts(),
        lines: [oneBolt],
        approved: [10.01],
        createCorrectiveInvoice: false,
        vatInvoiceIssuer: 'platform',
        refusal,
        ...opts,
      });
      expect(refusal.error).toMatchObject({ statusCode: 422, code: 'VALIDATION_FAILED', details: { code: 'corrective_invoice_required' } });
    }
  });

  it('validates the correction after the VAT invoice the platform issued when it is asked for', async () => {
    const asked = await correctionAsked({
      order: discountedBolts(),
      kind: 'return',
      lines: [oneBolt],
      approved: [10.01],
      vatInvoiceIssuer: 'platform',
      deliveryRefused: true,
    });
    expect(asked).toMatchObject({ deliveryRefused: true, lines: [expect.objectContaining({ amount: 10.01, basis: 'returned_goods' })] });
  });

  // What stays as it was: the opt-out after a VAT invoice issued elsewhere
  // (`invoices` off, or an ERP import), and for a refused parcel before the
  // first invoice (its goods stay off that invoice).
  it('asks for no correction when opted out after an invoice issued elsewhere, nor of a refused parcel before the first invoice', async () => {
    for (const opts of [
      { vatInvoiceIssuer: 'elsewhere' as const, deliveryRefused: false },
      { vatInvoiceIssuer: 'elsewhere' as const, deliveryRefused: true },
      { vatInvoiceIssuer: null, awaitingFirstInvoice: true, deliveryRefused: true },
    ]) {
      await correctionAsked({ order: discountedBolts(), kind: 'return', lines: [oneBolt], approved: [10.01], createCorrectiveInvoice: false, noCorrection: true, ...opts });
    }
  });

  // A complaint settled by replacement or repair moves no money: no
  // correction, and nothing refused, whoever issued the invoice.
  it('neither asks for a correction nor refuses the opt-out of a replacement after the invoice', async () => {
    for (const resolutionType of ['replacement', 'repair'] as const) {
      await correctionAsked({
        order: discountedBolts(),
        kind: 'complaint',
        lines: [oneBolt],
        approved: [0],
        createCorrectiveInvoice: false,
        vatInvoiceIssuer: 'platform',
        resolutionType,
        noCorrection: true,
      });
    }
  });
});

/**
 * Issue #2787 (PR 3) — what a settlement stores of the deduction: the kind
 * (absent: a fee), the gross amount withheld below the effective default, and
 * the operator's reason; the audit entry names the kind by line, never the
 * amount or the reason (#470).
 */
describe('ReturnSettlementService — the deduction it stores (#2787, PR 3)', () => {
  const ORDER_ID = 'eeeeeeee-0000-4000-8000-000000000001';
  const A = 'eeeeeeee-0000-4000-8000-0000000000a1';
  const B = 'eeeeeeee-0000-4000-8000-0000000000b1';
  const line = (orderItemId: string) => ({
    orderItemId,
    productId: orderItemId,
    name: orderItemId === A ? 'Bolt' : 'Washer',
    purchasedQty: 1,
    paidUnitAmount: 10,
    paidLineAmount: 10,
    unitNetPrice: '8.1301',
    taxRate: '0.2300',
    returnableAtPurchase: true,
  });
  const order = {
    salesChannelId: 'eeeeeeee-0000-4000-8000-000000000003',
    customerAccountId: 'eeeeeeee-0000-4000-8000-000000000004',
    organizationId: 'eeeeeeee-0000-4000-8000-000000000005',
    payerOrganizationId: null,
    currency: 'PLN',
    completingStatusEnteredAt: new Date(),
    placedAt: new Date(),
    paymentMethodId: null,
    vatMethod: 'per_rate' as const,
    productsPaidTotal: '20.00',
    discountTotal: '0.00',
    deliveryTotal: '0.00',
    paymentSurcharge: '0.00',
    lines: [line(A), line(B)],
  };

  function settled(over: { kind?: 'return' | 'complaint'; deliveryRefused?: boolean; resolutionType?: string | null } = {}) {
    const rc: Record<string, unknown> = {
      id: CASE_ID,
      kind: over.kind ?? 'return',
      deliveryRefused: over.deliveryRefused ?? false,
      orderId: ORDER_ID,
      statusCode: 'received',
      resolutionType: over.resolutionType ?? null,
      currency: 'PLN',
      organizationId: order.organizationId,
      salesChannelId: order.salesChannelId,
      freeReturnEligible: false,
      submittedAt: new Date(),
    };
    const items: Array<Record<string, unknown>> = [A, B].map((orderItemId, i) => ({
      id: `ffffffff-0000-4000-8000-00000000000${i}`,
      returnCaseId: CASE_ID,
      orderItemId,
      productName: orderItemId === A ? 'Bolt' : 'Washer',
      quantity: 1,
      defaultRefundAmount: '10.00',
      defaultDiscountAmount: '0.00',
      approvedRefundAmount: '10.00',
    }));
    const em = {
      findOne: vi.fn(async () => rc),
      find: vi.fn(async (_entity: unknown, where: { orderId?: string; returnCaseId?: unknown }) => (where.orderId ? [rc] : items)),
      getConnection: () => ({
        transactional: async <T>(work: (lock: unknown) => Promise<T>) => work({}),
        execute: async () => [],
      }),
      execute: vi.fn(async () => []),
      count: vi.fn(async () => 1),
      flush: vi.fn(),
      persist: vi.fn(),
    };
    const audited: Array<{ action: string; after: unknown }> = [];
    const deps = {
      emFactory: () => em as unknown as EntityManager,
      events: { emit: vi.fn() },
      transitions: {
        prepare: vi.fn(async (_id: string, _to: string, _actor: unknown, opts: { mutate: (target: unknown, tx: unknown) => Promise<void> }) => {
          await opts.mutate(rc, { find: async () => items, create: (_e: unknown, data: unknown) => data, persist: () => undefined });
          return { kind: 'changed', command: {}, afterCommit: async () => undefined };
        }),
      },
      graphService: { loadGraph: vi.fn(async () => ({ canTransition: () => true })) },
      paymentRefund: { refund: vi.fn(async () => ({ state: 'succeeded' })) },
      correctiveInvoice: {
        validateCorrection: vi.fn(),
        createCorrection: vi.fn(async () => ({ issued: true, invoiceId: 'eeeeeeee-0000-4000-8000-0000000000c1', number: 'FK 1/2026' })),
      },
      creditTopup: { creditFromReturn: vi.fn() },
      orderContext: { getReturnContext: vi.fn(async () => order) },
      resolveTimeZone: vi.fn(async () => 'Europe/Warsaw'),
      awaitingFirstInvoice: vi.fn(async () => false),
      vatInvoiceIssuer: vi.fn(async () => null),
      // Issue #2903 — no earlier attempt left anything behind.
      refundMethods: { methodsWithoutConsent: vi.fn(async () => null), assertAllowed: vi.fn(async () => {}), paidOutBy: vi.fn(async () => 'hand') },
      attempts: { withoutDecision: vi.fn(async () => null), moneyState: vi.fn(async () => 'not_recorded'), unanswered: vi.fn(() => []), refundUnconfirmed: vi.fn(async () => null), reportedAfterStatement: vi.fn(async () => null), canAsk: vi.fn(() => true), noMoneyAsked: vi.fn(async () => true) },
      commandBus: {
        run: vi.fn(async (cmd: { action: string; run: (ctx: unknown) => Promise<{ result: unknown; after: unknown }> }) => {
          const out = await cmd.run({ run: async () => rc, em });
          audited.push({ action: cmd.action, after: out.after });
          return out.result;
        }),
      },
      debitNote: {
        validateForReturn: vi.fn(),
        validateNoNoteForReturn: vi.fn(),
        issueForReturn: vi.fn(async () => ({ id: 'eeeeeeee-0000-4000-8000-0000000000d1', number: 'NK 1/2026' })),
      },
      debitNoteAvailable: vi.fn(() => true),
      emailDebitNote: vi.fn(),
    };
    const service = new ReturnSettlementService(deps as unknown as ReturnSettlementServiceDeps);
    return { service, rc, items, audited, deps };
  }

  const settle = (service: ReturnSettlementService, lines: Array<Record<string, unknown>>, resolutionType = 'refund') =>
    service.settle(CASE_ID, 'admin', {
      resolutionType,
      ...(resolutionType === 'refund' ? { refundPaymentMethodId: 'eeeeeeee-0000-4000-8000-000000000006' } : {}),
      lines: lines.map((l, i) => ({ returnCaseItemId: `ffffffff-0000-4000-8000-00000000000${i}`, approvedRefundAmount: 10, ...l })),
    } as never);

  it('stores the kind, the amount withheld and the reason; an absent kind is a fee', async () => {
    const { service, items, audited } = settled();
    await settle(service, [
      { approvedRefundAmount: 8, deductionKind: 'damages', deductionReason: 'Scratched housing' },
      { approvedRefundAmount: 7, deductionReason: 'Opened' },
    ]);
    expect(items[0]).toMatchObject({ approvedRefundAmount: '8.00', deductionKind: 'damages', deductionAmount: '2.00', deductionReason: 'Scratched housing' });
    expect(items[1]).toMatchObject({ approvedRefundAmount: '7.00', deductionKind: 'fee', deductionAmount: '3.00', deductionReason: 'Opened' });
    const settledEntry = audited.find((a) => a.action === 'return.settled')!;
    expect((settledEntry.after as { deductions: unknown }).deductions).toEqual([
      { itemId: 'ffffffff-0000-4000-8000-000000000000', kind: 'damages' },
      { itemId: 'ffffffff-0000-4000-8000-000000000001', kind: 'fee' },
    ]);
  });

  it('stores nothing on a line nothing is withheld on, and names no deductions', async () => {
    const { service, items, audited } = settled();
    await settle(service, [{}, {}]);
    for (const it of items) {
      expect(it['deductionKind'] ?? null).toBeNull();
      expect(it['deductionAmount'] ?? null).toBeNull();
      expect(it['deductionReason'] ?? null).toBeNull();
    }
    expect(audited.find((a) => a.action === 'return.settled')!.after).not.toHaveProperty('deductions');
  });

  it('refuses a kind or a reason on a settlement that moves no money', async () => {
    const { service, deps } = settled();
    await expect(settle(service, [{ deductionKind: 'damages', deductionReason: 'Scratched' }, {}], 'replacement')).rejects.toMatchObject({
      statusCode: 422,
      details: { code: 'deduction_not_applicable' },
    });
    expect(deps.commandBus.run).not.toHaveBeenCalled();
  });

  it('offers a fee or damages on a delivered parcel, damages only on a refused one, nothing on a complaint', async () => {
    const delivered = await settled().service.getPrefill(CASE_ID);
    expect(delivered.items.map((it) => it.allowedDeductionKinds)).toEqual([
      ['fee', 'damages'],
      ['fee', 'damages'],
    ]);
    expect(delivered.debitNoteAvailable).toBe(true);
    const refused = await settled({ deliveryRefused: true }).service.getPrefill(CASE_ID);
    expect(refused.items.map((it) => it.allowedDeductionKinds)).toEqual([['damages'], ['damages']]);
    const complaint = await settled({ kind: 'complaint' }).service.getPrefill(CASE_ID);
    expect(complaint.items.every((it) => it.allowedDeductionKinds === undefined)).toBe(true);
  });

  // T12 — the debit note damages are documented by: validated before any money
  // moves, issued after the refund and the correction, its outcome stored on
  // the case in the settlement's unit of work and named in its audit entry.
  describe('the debit note (#2787, PR 3)', () => {
    const DAMAGES = [{ approvedRefundAmount: 8, deductionKind: 'damages', deductionReason: 'Scratched housing' }, {}];

    it('validates the note before the refund, and issues it after the refund and the correction', async () => {
      const { service, rc, deps } = settled();
      rc['rmaNumber'] = 'RMA-7';
      await settle(service, DAMAGES);
      const input = {
        returnCaseId: CASE_ID,
        orderId: ORDER_ID,
        currency: 'PLN',
        rmaNumber: 'RMA-7',
        settledOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        lines: [{ orderItemId: A, productName: 'Bolt', amount: '2.00', reason: 'Scratched housing' }],
      };
      expect(deps.debitNote.validateForReturn).toHaveBeenCalledWith(input);
      expect(deps.debitNote.issueForReturn).toHaveBeenCalledWith(input);
      const order = (fn: { mock: { invocationCallOrder: number[] } }) => fn.mock.invocationCallOrder[0]!;
      expect(order(deps.debitNote.validateForReturn)).toBeLessThan(order(deps.paymentRefund.refund));
      expect(order(deps.paymentRefund.refund)).toBeLessThan(order(deps.correctiveInvoice.createCorrection));
      expect(order(deps.correctiveInvoice.createCorrection)).toBeLessThan(order(deps.debitNote.issueForReturn));
      expect(order(deps.debitNote.issueForReturn)).toBeLessThan(order(deps.transitions.prepare));
      // Issue #2903 — the decision is stored after every check and before the money.
      expect(order(deps.debitNote.validateForReturn)).toBeLessThan(order(deps.commandBus.run));
      expect(order(deps.commandBus.run)).toBeLessThan(order(deps.paymentRefund.refund));
    });

    it('stores the note on the case, and names its outcome and id in the audit entry', async () => {
      const { service, rc, audited } = settled();
      await settle(service, DAMAGES);
      expect(rc).toMatchObject({
        debitNoteOutcome: 'issued',
        debitNoteId: 'eeeeeeee-0000-4000-8000-0000000000d1',
        debitNoteNumber: 'NK 1/2026',
      });
      expect(audited.find((a) => a.action === 'return.settled')!.after).toMatchObject({
        debitNote: 'issued',
        debitNoteId: 'eeeeeeee-0000-4000-8000-0000000000d1',
      });
    });

    it('mails the note only once the case is settled (#3284)', async () => {
      const { service, rc, deps, audited } = settled();
      deps.emailDebitNote.mockImplementation(() => void expect(audited.map((a) => a.action)).toContain('return.settled'));
      await settle(service, DAMAGES);
      expect(deps.emailDebitNote).toHaveBeenCalledExactlyOnceWith(rc);
    });

    it('mails no note when the settlement does not commit, or the note was not issued (#3284)', async () => {
      const broken = settled();
      const run = broken.deps.commandBus.run.getMockImplementation()!;
      broken.deps.commandBus.run.mockImplementation(async (cmd) => {
        if (cmd.action === 'return.settled') throw new Error('the transition failed');
        return run(cmd);
      });
      await expect(settle(broken.service, DAMAGES)).rejects.toThrow('the transition failed');
      expect(broken.deps.debitNote.issueForReturn).toHaveBeenCalled();
      expect(broken.deps.emailDebitNote).not.toHaveBeenCalled();

      const { service, deps } = settled();
      deps.debitNote.issueForReturn.mockRejectedValueOnce(new Error('numbering down'));
      await settle(service, DAMAGES);
      expect(deps.emailDebitNote).not.toHaveBeenCalled();
    });

    it('marks the note of a refused parcel as one', async () => {
      const { service, deps } = settled({ deliveryRefused: true });
      await settle(service, [{ approvedRefundAmount: 8, deductionKind: 'damages', deductionReason: 'Not collected' }, {}]);
      expect(deps.debitNote.issueForReturn).toHaveBeenCalledWith(expect.objectContaining({ deliveryRefused: true }));
    });

    it('a refusal of the note before the money refuses the settlement, with nothing moved', async () => {
      const { service, deps } = settled();
      deps.debitNote.validateForReturn.mockRejectedValueOnce(Object.assign(new Error('no seller'), { statusCode: 422 }));
      await expect(settle(service, DAMAGES)).rejects.toThrow('no seller');
      expect(deps.paymentRefund.refund).not.toHaveBeenCalled();
      expect(deps.commandBus.run).not.toHaveBeenCalled();
    });

    it('a note that fails after the refund leaves the settlement standing, recorded as failed', async () => {
      const { service, rc, deps, audited } = settled();
      deps.debitNote.issueForReturn.mockRejectedValueOnce(new Error('numbering down'));
      await expect(settle(service, DAMAGES)).resolves.toMatchObject({ totalRefundAmount: 18 });
      expect(rc).toMatchObject({ debitNoteOutcome: 'failed', debitNoteId: null, debitNoteNumber: null });
      expect(audited.find((a) => a.action === 'return.settled')!.after).toMatchObject({ debitNote: 'failed' });
    });

    it('a switched-off invoices met while issuing is a presence answer, never a failed note', async () => {
      const { service, deps } = settled();
      deps.debitNote.issueForReturn.mockRejectedValueOnce(new ModuleDisabledError('invoices'));
      await expect(settle(service, DAMAGES)).rejects.toBeInstanceOf(ModuleDisabledError);
    });

    it('with invoices absent, settles and records the note as unavailable, asking nothing', async () => {
      const { service, rc, deps, audited } = settled();
      deps.debitNoteAvailable.mockReturnValue(false);
      await settle(service, DAMAGES);
      expect(deps.debitNote.validateForReturn).not.toHaveBeenCalled();
      expect(deps.debitNote.issueForReturn).not.toHaveBeenCalled();
      expect(rc).toMatchObject({ debitNoteOutcome: 'unavailable', debitNoteId: null, debitNoteNumber: null });
      expect(audited.find((a) => a.action === 'return.settled')!.after).toMatchObject({ debitNote: 'unavailable' });
    });

    it('issues no note, and records none, when only a fee is withheld — asking first that the case has none', async () => {
      const { service, rc, deps, audited } = settled();
      await settle(service, [{ approvedRefundAmount: 8, deductionReason: 'Opened' }, {}]);
      expect(deps.debitNote.validateForReturn).not.toHaveBeenCalled();
      expect(deps.debitNote.issueForReturn).not.toHaveBeenCalled();
      expect(deps.debitNote.validateNoNoteForReturn).toHaveBeenCalledWith(CASE_ID);
      expect(rc['debitNoteOutcome'] ?? null).toBeNull();
      expect(audited.find((a) => a.action === 'return.settled')!.after).not.toHaveProperty('debitNote');
    });

    // Review of #2932 (issue #2903) — a retry after a failed commit that
    // withholds no damages, while the failed attempt's note stands.
    it('withholding no damages, asks that the case has no note before any money moves', async () => {
      const { service, deps } = settled();
      await settle(service, [{}, {}]);
      expect(deps.debitNote.validateNoNoteForReturn).toHaveBeenCalledWith(CASE_ID);
      const order = (fn: { mock: { invocationCallOrder: number[] } }) => fn.mock.invocationCallOrder[0]!;
      expect(order(deps.debitNote.validateNoNoteForReturn)).toBeLessThan(order(deps.paymentRefund.refund));
    });

    it('a note already issued for a case withholding no damages refuses the settlement, with nothing moved', async () => {
      const { service, deps } = settled();
      const refusal = Object.assign(new Error('note issued'), { statusCode: 422, code: 'DEBIT_NOTE_AMOUNT_CHANGED' });
      deps.debitNote.validateNoNoteForReturn.mockRejectedValueOnce(refusal);
      await expect(settle(service, [{}, {}])).rejects.toBe(refusal);
      expect(deps.paymentRefund.refund).not.toHaveBeenCalled();
      expect(deps.correctiveInvoice.createCorrection).not.toHaveBeenCalled();
      expect(deps.commandBus.run).not.toHaveBeenCalled();
    });

    it('with invoices absent, a settlement withholding no damages asks nothing and settles', async () => {
      const { service, deps } = settled();
      deps.debitNoteAvailable.mockReturnValue(false);
      await settle(service, [{}, {}]);
      expect(deps.debitNote.validateNoNoteForReturn).not.toHaveBeenCalled();
      expect(deps.commandBus.run).toHaveBeenCalled();
    });

    it('a settlement asking damages does not also ask that the case has no note', async () => {
      const { service, deps } = settled();
      await settle(service, DAMAGES);
      expect(deps.debitNote.validateNoNoteForReturn).not.toHaveBeenCalled();
    });

    // Issue #4006 — the preview names the seller data the note needs, as the settlement would refuse it.
    describe('the preview of a settlement with damages (#4006)', () => {
      const preview = (service: ReturnSettlementService, lines: Array<Record<string, unknown>>) =>
        service.preview(CASE_ID, {
          resolutionType: 'refund',
          refundPaymentMethodId: 'eeeeeeee-0000-4000-8000-000000000006',
          lines: lines.map((l, i) => ({ returnCaseItemId: `ffffffff-0000-4000-8000-00000000000${i}`, approvedRefundAmount: 10, ...l })),
        } as never);
      const sellerMissing = () =>
        new HttpError(422, 'INVOICE_SELLER_DATA_MISSING', 'Seller data missing', { setting: 'invoices.seller.company_data', fields: [] });

      it('lists the missing seller data, and issues nothing', async () => {
        const { service, deps } = settled();
        deps.debitNote.validateForReturn.mockRejectedValue(sellerMissing());
        const figures = await preview(service, DAMAGES);
        expect(figures.missing).toEqual([{ code: 'seller_data' }]);
        expect(figures.withheld).toBe(2);
        expect(deps.debitNote.issueForReturn).not.toHaveBeenCalled();
        expect(deps.paymentRefund.refund).not.toHaveBeenCalled();
        expect(deps.commandBus.run).not.toHaveBeenCalled();
      });

      it('lists nothing when the seller data is there', async () => {
        const { service } = settled();
        expect((await preview(service, DAMAGES)).missing).toEqual([]);
      });

      it('does not ask about the seller without damages, nor while invoices is absent', async () => {
        const fee = settled();
        fee.deps.debitNote.validateForReturn.mockRejectedValue(sellerMissing());
        expect((await preview(fee.service, [{ approvedRefundAmount: 8, deductionReason: 'Opened' }, {}])).missing).toEqual([]);
        expect(fee.deps.debitNote.validateForReturn).not.toHaveBeenCalled();

        const absent = settled();
        absent.deps.debitNoteAvailable.mockReturnValue(false);
        absent.deps.debitNote.validateForReturn.mockRejectedValue(sellerMissing());
        expect((await preview(absent.service, DAMAGES)).missing).toEqual([]);
        expect(absent.deps.debitNote.validateForReturn).not.toHaveBeenCalled();
      });

      it('lets a switched-off invoices met while asking answer as a presence refusal', async () => {
        const { service, deps } = settled();
        deps.debitNote.validateForReturn.mockRejectedValue(new ModuleDisabledError('invoices'));
        await expect(preview(service, DAMAGES)).rejects.toBeInstanceOf(ModuleDisabledError);
      });

      it('leaves any other refusal of the note to the settlement', async () => {
        const { service, deps } = settled();
        deps.debitNote.validateForReturn.mockRejectedValue(new HttpError(422, 'DEBIT_NOTE_AMOUNT_CHANGED', 'Changed'));
        expect((await preview(service, DAMAGES)).missing).toEqual([]);
      });

      /** A first attempt that recorded its decision and stopped at the refund, so the next one repeats it. */
      async function repeated() {
        const s = settled();
        s.deps.paymentRefund.refund.mockRejectedValueOnce(new Error('Gateway timed out'));
        await expect(settle(s.service, DAMAGES)).rejects.toThrow('Gateway timed out');
        expect(s.rc['settlementDecision']).toBeTruthy();
        s.deps.debitNote.validateForReturn.mockReset();
        s.deps.debitNote.validateForReturn.mockRejectedValue(sellerMissing());
        return s;
      }

      it('asks nothing of the seller on a repeat whose money has moved: the settlement goes on and leaves the note failed', async () => {
        const { service, rc, deps } = await repeated();
        deps.attempts.moneyState.mockResolvedValue('moved');
        expect((await preview(service, DAMAGES)).missing).toEqual([]);

        deps.debitNote.issueForReturn.mockRejectedValue(sellerMissing());
        await settle(service, DAMAGES);
        expect(rc).toMatchObject({ debitNoteOutcome: 'failed', debitNoteId: null });
      });

      it('still lists the seller data on a repeat whose money has not moved, which the settlement refuses', async () => {
        const { service } = await repeated();
        expect((await preview(service, DAMAGES)).missing).toEqual([{ code: 'seller_data' }]);
        await expect(settle(service, DAMAGES)).rejects.toMatchObject({ code: 'INVOICE_SELLER_DATA_MISSING' });
      });
    });
  });
});
