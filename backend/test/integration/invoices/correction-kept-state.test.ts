import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compareDecimals, moneyDifference, moneySum, roundHalfUp } from '@endora-commerce/contracts';
import type { CorrectiveInvoicePort } from '@endora-commerce/contracts';
import { CreditLimit, Invoice, InvoiceLine, Order, OrderItem, Refund, ReturnCase } from '../../helpers/package-entities.js';
import type { InvoiceRow } from '../../helpers/package-entities.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { ensureSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { ADMIN_COOKIE, setSellerSettings, settledPastTheMandatoryCorrection } from './helpers.js';
import { CUSTOMER_COOKIE, anyReasonId, resetReturnGraph, withDeductionReasons } from '../returns/helpers.js';
import { SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';

let CH: string;

type Rows = Map<string, { net: string; vat: string; gross: string }>;

/**
 * Issue #873 — a correction is anchored on what the invoice keeps. An order
 * invoiced first and then returned (corrections) ends with the same per-rate
 * figures, to the cent, as the same order returned first and then invoiced
 * (since #2787 a full-value invoice and the corrections issued straight after
 * it; a kept-lines invoice, #435, before), and both equal what is left paid.
 *
 * Issue #885 — a complaint settled with money after invoicing is a price
 * reduction: the correction credits the approved amount at the line's rate,
 * stored with quantity 0 under the price-reduction label, with no discount, and
 * it lowers no kept quantity. Replacement and repair issue no correction.
 */
describe('invoices — a correction leaves what the invoice keeps (#873, #885)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
    CH = await ensureSalesChannelId(h.em(), 'inv-kept-state');
    await resetReturnGraph(h.em());
    await setSellerSettings(h);
    for (const [key, pattern] of [
      ['invoices.numbering.invoice.pattern', 'FVKS {seq}/{YYYY}'],
      ['invoices.numbering.correction.pattern', 'KORKS {seq}/{YYYY}'],
    ] as const) {
      await h.settings.adminService.setValueForSubset(key, ['inv-kept-state'], pattern, null, {
        actorAdminUserId: '00000000-0000-0000-0000-000000000000',
      });
    }
    const em = h.em().fork();
    if (!(await em.findOne(CreditLimit, { organizationId: TEST_ORGANIZATION_ID }))) {
      em.create(CreditLimit, { organizationId: TEST_ORGANIZATION_ID, grantedAmount: '500.00', currency: 'PLN' });
      await em.flush();
    }
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  interface SeedLine {
    name: string;
    unitPrice: string;
    quantity: number;
    taxRate: string;
    /** The line's own gross, informational, as placement stores it. */
    lineTotal: string;
  }

  /** A completed, paid per-rate order, the way `OrderService.placeOrder` writes one. */
  /** Issue #2787 (PR 3) — a settlement's lines, each reduced return line with its reason. */
  const reasoned = <L extends { returnCaseItemId: string; approvedRefundAmount: number }>(caseId: string, lines: L[], movesMoney: boolean) =>
    movesMoney ? withDeductionReasons(h, caseId, lines) : Promise.resolve(lines);

  async function seedOrder(
    lines: SeedLine[],
    totals: { subtotal: string; taxTotal: string; discount?: string; delivery?: string; surcharge?: string },
  ): Promise<{ orderId: string; items: string[]; total: string }> {
    const em = h.em().fork();
    const discount = totals.discount ?? '0.00';
    const delivery = totals.delivery ?? '0.00';
    const surcharge = totals.surcharge ?? '0.00';
    const total = moneyDifference(moneySum([totals.subtotal, totals.taxTotal, delivery, surcharge]), discount);
    const order = em.create(Order, {
      organizationId: TEST_ORGANIZATION_ID,
      placedByCustomerAccountId: TEST_CUSTOMER_ID,
      salesChannelId: CH,
      status: 'completed',
      paymentStatus: 'paid',
      vatMethod: 'per_rate',
      deliveryAddress: { recipientName: 'A', street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
      billingAddress: {
        recipientName: 'Jan Kowalski',
        street: 'ul. Testowa 1',
        city: 'Warszawa',
        postalCode: '00-002',
        country: 'PL',
        companyName: 'Example Buyer Sp. z o.o.',
        taxId: '1231231230',
      },
      deliveryMethodId: randomUUID(),
      deliveryMethodSnapshot: { code: 'dm', name: 'DM', cost: Number(delivery) },
      paymentMethodId: randomUUID(),
      paymentMethodSnapshot: {
        code: 'pm',
        name: 'Przelew',
        kind: 'bank_transfer',
        ...(compareDecimals(surcharge, 0) > 0 ? { additionalPrice: Number(surcharge) } : {}),
      },
      subtotal: totals.subtotal,
      taxTotal: totals.taxTotal,
      deliveryTotal: delivery,
      discountTotal: discount,
      total,
      currency: 'PLN',
      placedAt: new Date(),
    });
    await em.persist(order).flush();
    const items = lines.map((l, position) =>
      em.create(OrderItem, {
        orderId: order.id,
        productId: randomUUID(),
        productSnapshot: { sku: `KS-${position}`, name: l.name, primaryAssetUrl: null },
        quantity: l.quantity,
        position,
        unitPrice: l.unitPrice,
        taxRate: l.taxRate,
        lineTotal: l.lineTotal,
      }),
    );
    await em.persist(items).flush();
    return { orderId: order.id, items: items.map((i) => i.id), total };
  }

  const BOLT: SeedLine = { name: 'Bolt', unitPrice: '10.0100', quantity: 3, taxRate: '0.2300', lineTotal: '36.94' };
  const WASHER: SeedLine = { name: 'Washer', unitPrice: '4.9950', quantity: 2, taxRate: '0.0800', lineTotal: '10.79' };

  const seedBolts = () => seedOrder([BOLT], { subtotal: '30.03', taxTotal: '6.91' });
  /** Two rates, a 5.00 order discount, 10.00 delivery and a 2.50 surcharge. */
  const seedTwoRate = () =>
    seedOrder([BOLT, WASHER], { subtotal: '40.02', taxTotal: '7.71', discount: '5.00', delivery: '10.00', surcharge: '2.50' });

  /** Submit a case, authorize it, receive it and settle it; `amounts` overrides the approved amount per line. */
  async function settleCase(
    orderId: string,
    lines: Array<{ orderItemId: string; quantity: number }>,
    opts: {
      kind?: 'return' | 'complaint';
      resolutionType?: 'refund' | 'credit' | 'replacement' | 'repair';
      amounts?: number[];
      /** `false` settles without a correction (the settlement's own switch). */
      createCorrectiveInvoice?: boolean;
    } = {},
  ): Promise<{ caseId: string; rmaNumber: string; correctiveInvoiceId: string | null }> {
    const reasonId = await anyReasonId(h.em());
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/returns',
      cookies: CUSTOMER_COOKIE,
      payload: { orderId, kind: opts.kind ?? 'return', lines: lines.map((l) => ({ ...l, reasonId })) },
    });
    expect(created.statusCode, created.body).toBe(201);
    const detail = (created.json() as { data: { id: string; items: Array<{ id: string; defaultRefundAmount: number }> } }).data;
    const authorized = await h.app.inject({ method: 'POST', url: `/api/v1/admin/returns/${detail.id}/authorize`, cookies: ADMIN_COOKIE });
    expect(authorized.statusCode, authorized.body).toBe(200);
    const rmaNumber = (authorized.json() as { data: { rmaNumber: string } }).data.rmaNumber;
    const received = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/returns/${detail.id}/transition`,
      cookies: ADMIN_COOKIE,
      payload: { to: 'received' },
    });
    expect(received.statusCode, received.body).toBe(200);
    const resolutionType = opts.resolutionType ?? 'refund';
    const movesMoney = resolutionType === 'refund' || resolutionType === 'credit';
    const settled = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/returns/${detail.id}/settlement`,
      cookies: ADMIN_COOKIE,
      payload: {
        resolutionType,
        // Issue #2787 (PR 3) — a reduced return line says what it withheld.
        lines: await reasoned(
          detail.id,
          detail.items.map((it, i) => ({
            returnCaseItemId: it.id,
            approvedRefundAmount: movesMoney ? (opts.amounts?.[i] ?? it.defaultRefundAmount) : 0,
          })),
          movesMoney,
        ),
        ...(resolutionType === 'refund' ? { refundPaymentMethodId: SEED_PAYMENT_METHOD_ID } : {}),
        ...(opts.createCorrectiveInvoice === false ? { createCorrectiveInvoice: false } : {}),
      },
    });
    expect(settled.statusCode, settled.body).toBe(200);
    const result = (settled.json() as { data: { correctiveInvoiceId?: string | null } }).data;
    return { caseId: detail.id, rmaNumber, correctiveInvoiceId: result.correctiveInvoiceId ?? null };
  }

  async function issueInvoice(orderId: string): Promise<InvoiceRow> {
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${orderId}/invoices`,
      cookies: ADMIN_COOKIE,
      payload: { kind: 'invoice' },
    });
    expect(res.statusCode, res.body).toBe(201);
    return h.em().fork().findOneOrFail(Invoice, { orderId, kind: 'invoice' });
  }

  const rowsOf = (invoice: InvoiceRow): Rows =>
    new Map(
      (invoice.vatSummary ?? []).map((r) => [
        roundHalfUp(r.taxRate, 4),
        { net: roundHalfUp(r.netTotal), vat: roundHalfUp(r.vatAmount), gross: roundHalfUp(r.grossTotal) },
      ]),
    );

  /** The invoice's per-rate summary less every correction issued against it. */
  async function keptRows(orderId: string): Promise<{ rows: Rows; gross: string }> {
    const em = h.em().fork();
    const invoice = await em.findOneOrFail(Invoice, { orderId, kind: 'invoice' });
    const corrections = await em.find(Invoice, { originalInvoiceId: invoice.id, kind: 'correction' });
    const rows = rowsOf(invoice);
    for (const c of corrections) {
      for (const [rate, r] of rowsOf(c)) {
        const cur = rows.get(rate) ?? { net: '0.00', vat: '0.00', gross: '0.00' };
        rows.set(rate, {
          net: moneyDifference(cur.net, r.net),
          vat: moneyDifference(cur.vat, r.vat),
          gross: moneyDifference(cur.gross, r.gross),
        });
      }
    }
    for (const [rate, r] of rows) if ([r.net, r.vat, r.gross].every((v) => v === '0.00')) rows.delete(rate);
    return { rows, gross: moneyDifference(invoice.total, moneySum(corrections.map((c) => c.total))) };
  }

  /** What the order's payment still holds: its total less every refund the settlements recorded. */
  async function leftPaid(orderId: string, total: string): Promise<string> {
    return withSystemScope('test: read the refunds', async () => {
      const em = h.em().fork();
      const cases = await em.find(ReturnCase, { orderId });
      const refunds = cases.length > 0 ? await em.find(Refund, { returnCaseId: { $in: cases.map((c) => c.id) } }) : [];
      return moneyDifference(total, moneySum(refunds.map((r) => r.amount)));
    });
  }

  const correctionLines = async (invoiceId: string) =>
    h.em().fork().find(InvoiceLine, { invoiceId }, { orderBy: { ordinal: 'asc' } });

  describe('the same returns, invoiced before and after, end on the same figures (#873)', () => {
    const scenarios = [
      {
        name: '3 × 10.01 at 23 %, one unit then one more',
        seed: seedBolts,
        cases: (items: string[]) => [[{ orderItemId: items[0]!, quantity: 1 }], [{ orderItemId: items[0]!, quantity: 1 }]],
      },
      {
        name: 'two rates with a discount, delivery and a surcharge: 1A + 1B, then 1A',
        seed: seedTwoRate,
        cases: (items: string[]) => [
          [
            { orderItemId: items[0]!, quantity: 1 },
            { orderItemId: items[1]!, quantity: 1 },
          ],
          [{ orderItemId: items[0]!, quantity: 1 }],
        ],
      },
    ];
    for (const s of scenarios) {
      it(s.name, async () => {
        // X: invoiced, then returned — the corrections take the goods off.
        const x = await s.seed();
        await issueInvoice(x.orderId);
        const cases = s.cases(x.items);
        for (const [k, lines] of cases.entries()) {
          await settleCase(x.orderId, lines);
          // Y: the same first k + 1 returns, then invoiced — the invoice at full
          // value, and the corrections issued straight after it (#2787).
          const y = await s.seed();
          for (const earlier of s.cases(y.items).slice(0, k + 1)) await settleCase(y.orderId, earlier);
          await issueInvoice(y.orderId);
          const yKept = await keptRows(y.orderId);

          const xKept = await keptRows(x.orderId);
          expect(xKept.rows, `after case ${k + 1}`).toEqual(yKept.rows);
          expect(xKept.gross).toBe(yKept.gross);
          expect(await leftPaid(x.orderId, x.total)).toBe(xKept.gross);
          expect(await leftPaid(y.orderId, y.total)).toBe(yKept.gross);
        }
      });
    }

    it('3 × 10.01, one unit back: the correction credits 10.01 net and 2.31 VAT and the invoice keeps 20.02 / 4.60', async () => {
      const x = await seedBolts();
      await issueInvoice(x.orderId);
      const { correctiveInvoiceId } = await settleCase(x.orderId, [{ orderItemId: x.items[0]!, quantity: 1 }]);
      const correction = await h.em().fork().findOneOrFail(Invoice, { id: correctiveInvoiceId! });
      expect([correction.total, correction.netTotal, correction.taxTotal]).toEqual(['12.32', '10.01', '2.31']);
      expect((await keptRows(x.orderId)).rows).toEqual(new Map([['0.2300', { net: '20.02', vat: '4.60', gross: '24.62' }]]));
    });
  });

  describe('a complaint refunded after invoicing is a price reduction (#885)', () => {
    it('AC-885-1 — 6.15 on 1 of 3 × 10.01: 5.00 / 1.15 on a quantity-0 line under the label, no discount', async () => {
      const x = await seedBolts();
      await issueInvoice(x.orderId);
      const { caseId, rmaNumber, correctiveInvoiceId } = await settleCase(x.orderId, [{ orderItemId: x.items[0]!, quantity: 1 }], {
        kind: 'complaint',
        amounts: [6.15],
      });
      expect(correctiveInvoiceId).not.toBeNull();
      const correction = await h.em().fork().findOneOrFail(Invoice, { id: correctiveInvoiceId! });
      expect(correction.vatSummary).toEqual([{ taxRate: '0.2300', netTotal: '5.00', vatAmount: '1.15', grossTotal: '6.15' }]);
      const lines = await correctionLines(correction.id);
      // Issue #2754 — the reason names the date the reduction was agreed: the calendar day the
      // complaint was settled in the shop's `returns.time_zone` (the default, Europe/Warsaw).
      const settledCase = await withSystemScope('test: read the case', () => h.em().fork().findOneOrFail(ReturnCase, { id: caseId }));
      const agreedOn = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Europe/Warsaw',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(settledCase.resolvedAt as Date);
      expect(lines.map((l) => [l.name, l.quantity, l.unitNetPrice, l.taxRate, l.netValue, l.grossValue])).toEqual([
        // Named in the invoice's language (owner answer N5).
        [`Uznana reklamacja (${rmaNumber} uzgodniona ${agreedOn}) – obniżka ceny: Bolt`, '0.000', '1.6667', '0.2300', '5.00', '6.15'],
      ]);
      const refund = await withSystemScope('test: read the refund', () => h.em().fork().findOneOrFail(Refund, { returnCaseId: caseId }));
      expect([refund.correctiveInvoiceOutcome, refund.correctiveInvoiceId]).toEqual(['issued', correction.id]);
      // The invoice keeps 25.03 / 5.76 / 30.79 — what is left paid.
      const kept = await keptRows(x.orderId);
      expect(kept.rows).toEqual(new Map([['0.2300', { net: '25.03', vat: '5.76', gross: '30.79' }]]));
      expect(await leftPaid(x.orderId, x.total)).toBe('30.79');
    });

    it('AC-885-2 — then a return of 1 unit at its default of 12.32: the kept quantity goes 3 → 2, credit 10.01 / 2.31', async () => {
      const x = await seedBolts();
      const invoice = await issueInvoice(x.orderId);
      await settleCase(x.orderId, [{ orderItemId: x.items[0]!, quantity: 1 }], { kind: 'complaint', amounts: [6.15] });
      const { caseId, correctiveInvoiceId } = await settleCase(x.orderId, [{ orderItemId: x.items[0]!, quantity: 1 }]);
      // The complaint is outside the kept state (#874): the return refunds the drop in the kept value.
      const refund = await withSystemScope('test: read the refund', () => h.em().fork().findOneOrFail(Refund, { returnCaseId: caseId }));
      expect(roundHalfUp(refund.amount)).toBe('12.32');
      const correction = await h.em().fork().findOneOrFail(Invoice, { id: correctiveInvoiceId! });
      expect([correction.total, correction.netTotal, correction.taxTotal]).toEqual(['12.32', '10.01', '2.31']);
      const em = h.em().fork();
      const corrections = await em.find(Invoice, { originalInvoiceId: invoice.id, kind: 'correction' });
      const credited = await em.find(InvoiceLine, { invoiceId: { $in: corrections.map((c) => c.id) }, orderItemId: x.items[0]! });
      // The complaint's line credits no quantity; the return's credits 1.
      expect(credited.map((l) => [l.invoiceId === correctiveInvoiceId, l.quantity]).sort()).toEqual([
        [false, '0.000'],
        [true, '1.000'],
      ]);
      const kept = await keptRows(x.orderId);
      // 36.94 − 6.15 − 12.32.
      expect(kept.rows).toEqual(new Map([['0.2300', { net: '15.02', vat: '3.45', gross: '18.47' }]]));
      expect(kept.gross).toBe(await leftPaid(x.orderId, x.total));
      expect(compareDecimals(moneySum(corrections.map((c) => c.total)), invoice.total)).toBeLessThanOrEqual(0);
    });

    it('AC-885-3 — on a discounted order the complaint credits no discount, the discount line is untouched, then 1A refunds 11.03', async () => {
      const x = await seedTwoRate();
      await issueInvoice(x.orderId);
      const { correctiveInvoiceId } = await settleCase(x.orderId, [{ orderItemId: x.items[0]!, quantity: 1 }], {
        kind: 'complaint',
        amounts: [6.15],
      });
      const lines = await correctionLines(correctiveInvoiceId!);
      expect(lines.map((l) => [l.quantity, l.taxRate, l.netValue, l.grossValue])).toEqual([['0.000', '0.2300', '5.00', '6.15']]);
      const kept = await keptRows(x.orderId);
      // 0 %: 10.00 delivery + 2.50 surcharge − 5.00 discount, as invoiced.
      expect(kept.rows.get('0.0000')).toEqual({ net: '7.50', vat: '0.00', gross: '7.50' });
      expect(kept.rows.get('0.2300')).toEqual({ net: '25.03', vat: '5.76', gross: '30.79' });
      expect(kept.gross).toBe(await leftPaid(x.orderId, x.total));

      // Then a return of 1A at its default of 11.03, carrying 1.29 of the discount.
      const ret = await settleCase(x.orderId, [{ orderItemId: x.items[0]!, quantity: 1 }]);
      const refund = await withSystemScope('test: read the refund', () => h.em().fork().findOneOrFail(Refund, { returnCaseId: ret.caseId }));
      expect(roundHalfUp(refund.amount)).toBe('11.03');
      const retLines = await correctionLines(ret.correctiveInvoiceId!);
      expect(retLines.map((l) => [compareDecimals(l.netValue, 0) < 0 ? 'discount' : 'goods', l.taxRate, l.netValue, l.grossValue])).toEqual([
        ['goods', '0.2300', '10.01', '12.32'],
        ['discount', '0.0000', '-1.29', '-1.29'],
      ]);
      const after = await keptRows(x.orderId);
      expect(after.rows).toEqual(
        new Map([
          // 10.00 delivery + 2.50 surcharge − 3.71 of discount kept.
          ['0.0000', { net: '8.79', vat: '0.00', gross: '8.79' }],
          ['0.0800', { net: '9.99', vat: '0.80', gross: '10.79' }],
          ['0.2300', { net: '15.02', vat: '3.45', gross: '18.47' }],
        ]),
      );
      // The goods: 18.47 + 10.79 − 3.71 = 25.55 = 42.73 − 6.15 − 11.03.
      expect(after.gross).toBe(moneySum(['25.55', '12.50']));
      expect(after.gross).toBe(await leftPaid(x.orderId, x.total));
    });

    it('AC-885-5 — a complaint resolved by replacement or repair issues no correction', async () => {
      const x = await seedBolts();
      const invoice = await issueInvoice(x.orderId);
      await settleCase(x.orderId, [{ orderItemId: x.items[0]!, quantity: 1 }], { kind: 'complaint', resolutionType: 'replacement' });
      await settleCase(x.orderId, [{ orderItemId: x.items[0]!, quantity: 1 }], { kind: 'complaint', resolutionType: 'repair' });
      expect(await h.em().fork().find(Invoice, { originalInvoiceId: invoice.id, kind: 'correction' })).toHaveLength(0);
    });
  });

  /**
   * Issue #1365 (`specs/pricing/worked-examples.md` §10.22) — a return approved
   * below its default after invoicing carries the line's whole default
   * discount back, so the invoice less its corrections splits the VAT as an
   * invoice issued after the same cases does: what was withheld stays at the
   * goods' rate and carries no discount (issue #854).
   */
  describe('a reduced return after invoicing carries its whole discount back (#1365)', () => {
    type Lines = (items: string[]) => Array<{ orderItemId: string; quantity: number }>;
    type Step = { lines: Lines; opts?: Parameters<typeof settleCase>[2] };

    /** X: invoiced, then the cases (corrections). Y: the same cases, then invoiced (a kept-lines invoice). */
    async function bothPaths(seed: () => ReturnType<typeof seedOrder>, steps: Step[]) {
      const x = await seed();
      await issueInvoice(x.orderId);
      const xCases = [];
      for (const step of steps) xCases.push(await settleCase(x.orderId, step.lines(x.items), step.opts));
      const y = await seed();
      for (const step of steps) await settleCase(y.orderId, step.lines(y.items), step.opts);
      await issueInvoice(y.orderId);
      const xKept = await keptRows(x.orderId);
      // Issue #2754 — a complaint settled before the invoice is corrected straight
      // after it, so the invoiced-after path keeps the invoice less that correction.
      const yKept = await keptRows(y.orderId);
      return {
        x,
        xCases,
        xKept,
        yRows: yKept.rows,
        yGross: roundHalfUp(yKept.gross),
        xLeft: await leftPaid(x.orderId, x.total),
        yLeft: await leftPaid(y.orderId, y.total),
      };
    }

    /**
     * Both paths agree per rate on the gross and the VAT split; `nearest` lists the
     * rates whose gross no net carries, where each path keeps a nearest net (E1).
     */
    function expectSameRows(xRows: Rows, yRows: Rows, nearest: string[] = []) {
      expect([...xRows.keys()].sort()).toEqual([...yRows.keys()].sort());
      for (const [rate, y] of yRows) {
        const x = xRows.get(rate)!;
        if (nearest.includes(rate)) {
          expect(x.gross, `gross at ${rate}`).toBe(y.gross);
          expect(Math.abs(Number(moneyDifference(x.net, y.net))), `net at ${rate}: ${x.net} against ${y.net}`).toBeLessThanOrEqual(0.01);
        } else {
          expect(x, `at ${rate}`).toEqual(y);
        }
      }
    }

    const seedDiscountedBolts = () => seedOrder([BOLT], { subtotal: '30.03', taxTotal: '6.91', discount: '6.94' });
    const oneBolt: Lines = (items) => [{ orderItemId: items[0]!, quantity: 1 }];

    it('RD1 — 5.00 of 10.01 back: both paths keep 24.09 / 5.54 / 29.63 at 23 % and −4.63 at 0 %', async () => {
      const r = await bothPaths(seedDiscountedBolts, [{ lines: oneBolt, opts: { amounts: [5] } }]);
      const expected: Rows = new Map([
        ['0.0000', { net: '-4.63', vat: '0.00', gross: '-4.63' }],
        ['0.2300', { net: '24.09', vat: '5.54', gross: '29.63' }],
      ]);
      expect(r.yRows).toEqual(expected);
      expect(r.xKept.rows).toEqual(expected);
      expect([r.xKept.gross, r.xLeft, r.yGross, r.yLeft]).toEqual(['25.00', '25.00', '25.00', '25.00']);
      // The correction: the goods at 5.00 + 2.31, the whole share back on the discount line.
      const lines = await correctionLines(r.xCases[0]!.correctiveInvoiceId!);
      expect(lines.map((l) => [l.taxRate, l.netValue, l.grossValue])).toEqual([
        ['0.2300', '5.94', '7.31'],
        ['0.0000', '-2.31', '-2.31'],
      ]);
    });

    it('RD2 — 0.00 of 10.01 approved: a zero correction moves 2.31 from 0 % to 23 %; the paths agree but for the E1 grosz', async () => {
      const r = await bothPaths(seedDiscountedBolts, [{ lines: oneBolt, opts: { amounts: [0] } }]);
      // After invoicing: the correction totals 0.00, 1.88 / 0.43 / 2.31 at 23 % and −2.31 at 0 %.
      const correction = await h.em().fork().findOneOrFail(Invoice, { id: r.xCases[0]!.correctiveInvoiceId! });
      expect(roundHalfUp(correction.total)).toBe('0.00');
      const lines = await correctionLines(correction.id);
      expect(lines.map((l) => [l.taxRate, l.netValue, l.grossValue])).toEqual([
        ['0.2300', '1.88', '2.31'],
        ['0.0000', '-2.31', '-2.31'],
      ]);
      // 34.63 has no exact net at 23 %: the corrected invoice keeps the nearest (E1), the money exact.
      expect(r.xKept.rows).toEqual(
        new Map([
          ['0.0000', { net: '-4.63', vat: '0.00', gross: '-4.63' }],
          ['0.2300', { net: '28.15', vat: '6.48', gross: '34.63' }],
        ]),
      );
      expect([r.xKept.gross, r.xLeft]).toEqual(['30.00', '30.00']);
      // The first invoice takes the same 2.31 off its discount line. Its 23 % row is set by the
      // row target, which no net carries either, so it is a grosz off (E1, unchanged by #1365).
      expect(r.yRows.get('0.0000')).toEqual(r.xKept.rows.get('0.0000'));
      const y = r.yRows.get('0.2300')!;
      expect(Math.abs(Number(moneyDifference(y.gross, '34.63')))).toBeLessThanOrEqual(0.01);
      expect(Math.abs(Number(moneyDifference(y.net, '28.15')))).toBeLessThanOrEqual(0.01);
    });

    it('two rates with a discount (K2): 5.50 of 11.03 on 1A and 1B at its default agree per rate', async () => {
      const r = await bothPaths(seedTwoRate, [
        {
          lines: (items) => [
            { orderItemId: items[0]!, quantity: 1 },
            { orderItemId: items[1]!, quantity: 1 },
          ],
          opts: { amounts: [5.5] },
        },
      ]);
      expectSameRows(r.xKept.rows, r.yRows);
      expect(r.xKept.gross).toBe(r.xLeft);
      expect(r.yGross).toBe(r.yLeft);
      expect(r.xKept.gross).toBe(r.yGross);
    });

    it('ceiling-bound (P3): a complaint of 11.03 on 1A, then 2A approved at 15.00 of 22.04, agree per rate', async () => {
      const seed = () => seedOrder([BOLT, WASHER], { subtotal: '40.02', taxTotal: '7.71', discount: '5.00' });
      const r = await bothPaths(seed, [
        { lines: oneBolt, opts: { kind: 'complaint', amounts: [11.03] } },
        { lines: (items) => [{ orderItemId: items[0]!, quantity: 2 }], opts: { amounts: [15] } },
      ]);
      expectSameRows(r.xKept.rows, r.yRows);
      // 0 %: −5.00 + the whole 2.58 of 2A.
      expect(r.xKept.rows.get('0.0000')).toEqual({ net: '-2.42', vat: '0.00', gross: '-2.42' });
      expect([r.xKept.gross, r.yGross]).toEqual([r.xLeft, r.yLeft]);
      expect(r.xKept.gross).toBe(r.yGross);
    });

    it('a correction issued before the fix (scaled carry), then a reduced return: nothing refused, the old document untouched, the gross is what is left paid', async () => {
      const port = h.container.resolve<CorrectiveInvoicePort>('correctiveInvoicePort');
      const x = await seedDiscountedBolts();
      const invoice = await issueInvoice(x.orderId);
      // Case 1, settled before the upgrade: 5.00 of 10.01, its correction carrying 2.31 × 5.00 / 10.01 = 1.15.
      // Settled past the mandatory correction (#2819): the correction below stands in for its own.
      const first = await settledPastTheMandatoryCorrection(h, x.orderId, () =>
        settleCase(x.orderId, oneBolt(x.items), { amounts: [5], createCorrectiveInvoice: false }),
      );
      const old = await withSystemScope('test: a correction issued before the upgrade', () =>
        port.createCorrection({
          orderId: x.orderId,
          lines: [{ orderItemId: x.items[0]!, productName: 'Bolt', quantity: 1, amount: 5, basis: 'returned_goods', discount: 1.15 }],
          total: 5,
          currency: 'PLN',
          idempotencyKey: first.caseId,
        }),
      );
      if (!old.issued) throw new Error(`expected the pre-fix correction, got ${old.reason}`);
      const snapshot = async () => {
        const em = h.em().fork();
        const doc = await em.findOneOrFail(Invoice, { id: old.invoiceId });
        const lines = await em.find(InvoiceLine, { invoiceId: old.invoiceId }, { orderBy: { ordinal: 'asc' } });
        return { doc: [doc.total, doc.netTotal, doc.taxTotal, doc.vatSummary], lines: lines.map((l) => [l.taxRate, l.netValue, l.grossValue]) };
      };
      const before = await snapshot();
      expect(before.lines).toEqual([
        ['0.2300', '5.00', '6.15'],
        ['0.0000', '-1.15', '-1.15'],
      ]);

      // Case 2, after the upgrade: 4.00 of the next unit's default, carrying its whole share.
      const second = await settleCase(x.orderId, oneBolt(x.items), { amounts: [4] });
      expect(second.correctiveInvoiceId).not.toBeNull();
      expect(await snapshot()).toEqual(before);
      const kept = await keptRows(x.orderId);
      expect(kept.gross).toBe(await leftPaid(x.orderId, x.total));
      expect(kept.gross).toBe('21.00');
      const corrections = await h.em().fork().find(Invoice, { originalInvoiceId: invoice.id, kind: 'correction' });
      expect(corrections).toHaveLength(2);

      // The same two cases before invoicing, corrected after it (#2787): the same gross; case 1's
      // residual, −2.31 × (1 − 5.00 / 10.01) = −1.16, stays on the discount line of the invoice
      // corrected before the fix, and its counterpart at 23 %.
      const y = await seedDiscountedBolts();
      await settleCase(y.orderId, oneBolt(y.items), { amounts: [5] });
      await settleCase(y.orderId, oneBolt(y.items), { amounts: [4] });
      await issueInvoice(y.orderId);
      const yKept = await keptRows(y.orderId);
      const yRows = yKept.rows;
      expect(yKept.gross).toBe(kept.gross);
      expect(moneyDifference(kept.rows.get('0.0000')!.gross, yRows.get('0.0000')!.gross)).toBe('-1.16');
      expect(moneyDifference(kept.rows.get('0.2300')!.gross, yRows.get('0.2300')!.gross)).toBe('1.16');
    });
  });
});
