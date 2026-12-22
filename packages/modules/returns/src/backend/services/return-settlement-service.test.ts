import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CorrectiveInvoiceInput, OrderReturnContextPort } from '@endora-commerce/contracts';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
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
      commandBus: { run: vi.fn() },
    };
    const service = new ReturnSettlementService(deps as unknown as ReturnSettlementServiceDeps);
    const settling = service.settle(CASE_ID, 'admin', {
      resolutionType: opts.resolutionType ?? 'refund',
      refundPaymentMethodId: 'aaaaaaaa-0000-4000-8000-000000000006',
      lines: items.map((it, i) => ({ returnCaseItemId: it.id, approvedRefundAmount: opts.approved[i]! })),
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
    const asked = await correctionAsked({ order: discountedBolts(), kind: 'return', lines: [oneBolt], approved: [5] });
    expect(asked.total).toBe(5);
    expect(asked.lines).toEqual([expect.objectContaining({ orderItemId: A, amount: 5, basis: 'returned_goods', discount: 2.31 })]);
    const read = settledReturnLine({ defaultRefundAmount: '10.01', defaultDiscountAmount: '2.31', approvedRefundAmount: '5.00' });
    expect(asked.lines[0]!.discount).toBe(Number(read.discount));
  });

  it('RD2 — 0.00 approved still sends the whole 2.31', async () => {
    const asked = await correctionAsked({ order: discountedBolts(), kind: 'return', lines: [oneBolt], approved: [0] });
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
    const asked = await correctionAsked({ order: discountedBolts(), kind: 'return', lines: [oneBolt], approved: [5] });
    expect(asked.lines).toEqual([expect.objectContaining({ amount: 5, fee: { amount: 5.01 } })]);
    expect(asked.returnedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('never names the cut the line ceiling made for complaint money as a fee', async () => {
    const asked = await correctionAsked({
      order: twoRate(),
      kind: 'return',
      lines: [{ orderItemId: A, quantity: 2, defaultRefundAmount: '22.05', defaultDiscountAmount: '2.58' }],
      approved: [15],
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
    expect(asked.lines).toEqual([expect.objectContaining({ amount: 15, fee: { amount: 7.04 } })]);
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

  // Issue #2787 (coordinator's ruling on PR 2) — a refused parcel was never
  // delivered, so nothing may be withheld on it as a fee with VAT: until
  // damages can be declared (PR 3) it is refunded in full.
  it('refuses to withhold anything on a refused parcel, before any money moves', async () => {
    const refusal: { error?: unknown } = {};
    await correctionAsked({ order: discountedBolts(), kind: 'return', lines: [oneBolt], approved: [5], deliveryRefused: true, refusal });
    expect(refusal.error).toMatchObject({
      statusCode: 422,
      code: 'VALIDATION_FAILED',
      details: { code: 'delivery_refused_withheld', returnCaseItemId: 'cccccccc-0000-4000-8000-000000000000' },
    });
    // Refunded in full, it settles as before.
    const asked = await correctionAsked({ order: discountedBolts(), kind: 'return', lines: [oneBolt], approved: [10.01], deliveryRefused: true });
    expect(asked.lines[0]).not.toHaveProperty('fee');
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
