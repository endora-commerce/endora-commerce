import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it } from 'vitest';
import type { CorrectiveInvoiceInput } from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { Invoice } from '../entities/invoice.entity.js';
import { InvoiceLine } from '../entities/invoice-line.entity.js';
import { fillPlaceholders, type InvoicesTranslate } from '../invoices-prose.js';
import { CorrectiveInvoiceProvider } from './corrective-invoice.js';

/**
 * Issue #885 — what the provider writes for a complaint settled with money: a
 * price-reduction line stored with quantity 0, named in the document's
 * language, with no discount credit; and what it refuses before any money
 * moves. The entity manager is a fake holding one invoice — 3 × 10.01 at 23 %,
 * 2 × 4.995 at 8 % and a 5.00 discount on a 0 % line — and the corrections
 * issued against it.
 */
const bundle = (language: 'en' | 'pl'): Record<string, string> =>
  JSON.parse(readFileSync(new URL(`../../../i18n/${language}.json`, import.meta.url), 'utf8')) as Record<string, string>;

const translate: InvoicesTranslate = async (key, language, params) =>
  fillPlaceholders(bundle(language === 'pl' ? 'pl' : 'en')[key] ?? `invoices.${key}`, params);

const ORDER_ID = 'order-1';

function fakeStore() {
  const invoices: Array<Record<string, unknown>> = [
    {
      id: 'inv-1',
      orderId: ORDER_ID,
      kind: 'invoice',
      status: 'ready',
      currency: 'PLN',
      salesChannelId: null,
      total: '42.73',
      saleDate: '2026-11-01',
      vatSummary: [
        { taxRate: '0', netTotal: '-5.00', vatAmount: '0.00', grossTotal: '-5.00' },
        { taxRate: '0.08', netTotal: '9.99', vatAmount: '0.80', grossTotal: '10.79' },
        { taxRate: '0.23', netTotal: '30.03', vatAmount: '6.91', grossTotal: '36.94' },
      ],
    },
  ];
  const lines: Array<Record<string, unknown>> = [
    {
      invoiceId: 'inv-1',
      ordinal: 1,
      name: 'Bolt',
      unit: 'szt.',
      quantity: '3.000',
      unitNetPrice: '10.0100',
      taxRate: '0.2300',
      netValue: '30.03',
      grossValue: '36.94',
      orderItemId: 'A',
    },
    {
      invoiceId: 'inv-1',
      ordinal: 2,
      name: 'Washer',
      unit: 'szt.',
      quantity: '2.000',
      unitNetPrice: '4.9950',
      taxRate: '0.0800',
      netValue: '9.99',
      grossValue: '10.79',
      orderItemId: 'B',
    },
    {
      invoiceId: 'inv-1',
      ordinal: 3,
      name: 'Rabat',
      unit: 'usł.',
      quantity: '1.000',
      unitNetPrice: '-5.0000',
      taxRate: '0.0000',
      netValue: '-5.00',
      grossValue: '-5.00',
      orderItemId: null,
    },
  ];
  const matches = (row: Record<string, unknown>, where: Record<string, unknown>) =>
    Object.entries(where).every(([k, v]) =>
      v && typeof v === 'object' && '$in' in v ? (v.$in as unknown[]).includes(row[k]) : row[k] === v,
    );
  const tableOf = (entity: unknown) => (entity === Invoice ? invoices : entity === InvoiceLine ? lines : []);
  const em = {
    findOne: async (entity: unknown, where: Record<string, unknown>) => tableOf(entity).find((r) => matches(r, where)) ?? null,
    // Rows come back in the order they are stored unless the caller asks for an order, as from SQL.
    find: async (entity: unknown, where: Record<string, unknown>, options?: { orderBy?: { ordinal?: 'asc' } }) => {
      const rows = tableOf(entity).filter((r) => matches(r, where));
      return options?.orderBy?.ordinal === 'asc' ? [...rows].sort((a, b) => Number(a.ordinal) - Number(b.ordinal)) : rows;
    },
    create: (entity: unknown, data: Record<string, unknown>) => {
      const row = { id: randomUUID(), ...data };
      tableOf(entity).push(row);
      return row;
    },
    persist: () => ({ flush: async () => undefined }),
    flush: async () => undefined,
    transactional: async <T>(cb: (tx: unknown) => Promise<T>) => cb(em),
  };
  return { invoices, lines, em: em as unknown as EntityManager };
}

/**
 * Runs an issuance Command on the fake entity manager's transaction, as the
 * Command Bus does since issue #2474, with no operator in scope. What the
 * Command would record is kept in `recorded`.
 */
function transactionalRunner(
  emFactory: () => EntityManager,
  recorded: Array<Record<string, unknown>> = [],
): Pick<CommandBus, 'run'> {
  return {
    run: <T>(command: Command<T>): Promise<T> =>
      emFactory().transactional(async (em) => {
        const outcome = await command.run({
          em,
          actor: { actorAdminUserId: null, impersonatedCustomerAccountId: null, kind: 'system' },
        });
        if (!outcome.skipAudit) recorded.push({ action: command.action, objectId: command.objectId, stateAfter: outcome.after ?? null });
        return outcome.result;
      }),
  };
}

function provider(store: ReturnType<typeof fakeStore>, language: 'pl' | 'en' = 'pl') {
  const audit: Array<Record<string, unknown>> = [];
  const events: Array<{ name: string; payload: Record<string, unknown> }> = [];
  const p = new CorrectiveInvoiceProvider(
    () => store.em,
    undefined,
    transactionalRunner(() => store.em, audit),
    { emit: (name, payload) => events.push({ name, payload }) },
    undefined,
    { translate, language },
  );
  return { p, audit, events };
}

const complaint = (amount: number, extra: Partial<CorrectiveInvoiceInput> = {}): CorrectiveInvoiceInput => ({
  orderId: ORDER_ID,
  lines: [{ orderItemId: 'A', productName: 'Bolt', quantity: 1, amount, basis: 'price_reduction' }],
  total: amount,
  currency: 'PLN',
  caseReference: 'RMA-2026-0001',
  ...extra,
});

const linesOf = (store: ReturnType<typeof fakeStore>, invoiceId: string) => store.lines.filter((l) => l.invoiceId === invoiceId);

async function refusal(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (err) {
    return err as { statusCode: number; code: string; details: Record<string, unknown> };
  }
  throw new Error('expected a refusal');
}

describe('CorrectiveInvoiceProvider — a complaint refund is a price reduction (issue #885)', () => {
  it('AC-885-1 — stores the line with quantity 0, named in the document’s language, and credits no discount', async () => {
    const store = fakeStore();
    const { p, audit } = provider(store);
    const result = await p.createCorrection(complaint(6.15));
    expect(result.issued).toBe(true);
    const id = (result as { invoiceId: string }).invoiceId;
    const correction = store.invoices.find((i) => i.id === id)!;
    expect([correction.total, correction.netTotal, correction.taxTotal]).toEqual(['6.15', '5.00', '1.15']);
    expect(correction.vatSummary).toEqual([{ taxRate: '0.2300', netTotal: '5.00', vatAmount: '1.15', grossTotal: '6.15' }]);
    // One line: the price reduction. The invoice's discount line is not mirrored.
    expect(linesOf(store, id).map((l) => [l.name, l.quantity, l.unitNetPrice, l.netValue, l.grossValue, l.taxRate, l.orderItemId])).toEqual([
      ['Obniżka ceny (reklamacja RMA-2026-0001): Bolt', '0', '1.6667', '5.00', '6.15', '0.2300', 'A'],
    ]);
    expect(audit[0]).toMatchObject({ action: 'invoice.corrected', stateAfter: { priceReductionLines: 1 } });
  });

  // Issue #2754 — the reason names the date the reduction was agreed, in the
  // document's language, whether the complaint came before the first invoice
  // or after it.
  it('names the date the reduction was agreed after the case', async () => {
    const store = fakeStore();
    const { p } = provider(store);
    const result = await p.createCorrection({ ...complaint(6.15), reductionAgreedOn: '2026-12-10' } as CorrectiveInvoiceInput);
    expect(linesOf(store, (result as { invoiceId: string }).invoiceId).map((l) => l.name)).toEqual([
      'Uznana reklamacja (RMA-2026-0001 uzgodniona 2026-12-10) – obniżka ceny: Bolt',
    ]);
  });

  it('names the agreed date in English, and without a case when none is given', async () => {
    const store = fakeStore();
    const { p } = provider(store, 'en');
    const { caseReference: _omitted, ...unreferenced } = complaint(6.15);
    const result = await p.createCorrection({ ...unreferenced, reductionAgreedOn: '2026-12-10' } as CorrectiveInvoiceInput);
    expect(linesOf(store, (result as { invoiceId: string }).invoiceId).map((l) => l.name)).toEqual([
      'Accepted complaint (agreed 2026-12-10) – price reduction: Bolt',
    ]);
  });

  it('names the line in English for an English document, and without a case when none is given', async () => {
    const store = fakeStore();
    const { p } = provider(store, 'en');
    const { caseReference: _omitted, ...unreferenced } = complaint(6.15);
    const result = await p.createCorrection(unreferenced);
    expect(linesOf(store, (result as { invoiceId: string }).invoiceId).map((l) => l.name)).toEqual([
      'Price reduction (complaint): Bolt',
    ]);
  });

  it('a later return still sees the 3 units: one back at 11.03 carrying 1.29 credits 10.01 / 2.31 and the discount', async () => {
    const store = fakeStore();
    const { p } = provider(store);
    await p.createCorrection(complaint(6.15, { idempotencyKey: 'case-1' }));
    const result = await p.createCorrection({
      orderId: ORDER_ID,
      lines: [{ orderItemId: 'A', productName: 'Bolt', quantity: 1, amount: 11.03, discount: 1.29, basis: 'returned_goods' }],
      total: 11.03,
      currency: 'PLN',
      idempotencyKey: 'case-2',
    });
    const id = (result as { invoiceId: string }).invoiceId;
    expect(linesOf(store, id).map((l) => [l.name, l.quantity, l.netValue, l.grossValue])).toEqual([
      ['Bolt', '1', '10.01', '12.32'],
      ['Rabat', '1', '-1.29', '-1.29'],
    ]);
  });

  it('AC-885-8 — refuses, before anything is written, a credit above what the invoice still charges at a rate', async () => {
    const store = fakeStore();
    const { p } = provider(store);
    await p.createCorrection(complaint(6.15, { idempotencyKey: 'case-1' }));
    const before = store.invoices.length;
    const err = await refusal(() =>
      p.validateCorrection({
        orderId: ORDER_ID,
        lines: [{ orderItemId: 'A', productName: 'Bolt', quantity: 3, amount: 33.07, discount: 3.87 }],
        total: 33.07,
        currency: 'PLN',
        idempotencyKey: 'case-2',
      }),
    );
    // 33.07 is within what the whole invoice keeps (42.73 − 6.15 = 36.58), but its goods,
    // 33.07 + 3.87 = 36.94 at 23 %, are more than the 30.79 the invoice still charges there.
    expect(err.statusCode).toBe(422);
    expect(err.code).toBe('INVOICE_CORRECTION_EXCEEDS_RATE_REMAINING');
    expect(err.details).toEqual({
      taxRate: '0.2300',
      remaining: '30.79',
      vatRatePercent: '23',
      currency: 'PLN',
    });
    expect(store.invoices).toHaveLength(before);
  });

  it('AC-885-9 — refuses a price reduction that carries a discount', async () => {
    const store = fakeStore();
    const { p } = provider(store);
    const err = await refusal(() =>
      p.validateCorrection({
        ...complaint(6.15),
        lines: [{ orderItemId: 'A', productName: 'Bolt', quantity: 1, amount: 6.15, discount: 1.0, basis: 'price_reduction' }],
      }),
    );
    expect(err.statusCode).toBe(422);
    expect(err.details).toMatchObject({ code: 'price_reduction_carries_discount', orderItemId: 'A' });
  });

  it('a cancelled correction credits nothing, so its quantity is not taken off what the invoice keeps (#873)', async () => {
    const store = fakeStore();
    store.invoices.push({ id: 'kor-cancelled', orderId: ORDER_ID, kind: 'correction', status: 'cancelled', originalInvoiceId: 'inv-1', total: '11.03' });
    store.lines.push({
      invoiceId: 'kor-cancelled',
      ordinal: 1,
      name: 'Bolt',
      unit: 'szt.',
      quantity: '1.000',
      unitNetPrice: '10.0100',
      taxRate: '0.2300',
      netValue: '10.01',
      grossValue: '12.32',
      orderItemId: 'A',
    });
    const { p } = provider(store);
    const result = await p.createCorrection({
      orderId: ORDER_ID,
      lines: [{ orderItemId: 'A', productName: 'Bolt', quantity: 1, amount: 11.03, discount: 1.29 }],
      total: 11.03,
      currency: 'PLN',
    });
    // As the first unit back: 10.01 / 2.31. Counting the cancelled one would credit 10.02 / 2.30.
    const id = (result as { invoiceId: string }).invoiceId;
    expect(linesOf(store, id).map((l) => [l.netValue, l.grossValue])).toEqual([
      ['10.01', '12.32'],
      ['-1.29', '-1.29'],
    ]);
  });

  it('AC-885-9 — still stores a returned-goods line sent with quantity 0 as 1', async () => {
    const store = fakeStore();
    const { p } = provider(store);
    const result = await p.createCorrection({
      orderId: ORDER_ID,
      lines: [{ orderItemId: 'A', productName: 'Bolt', quantity: 0, amount: 12.32 }],
      total: 12.32,
      currency: 'PLN',
    });
    expect(linesOf(store, (result as { invoiceId: string }).invoiceId).map((l) => l.quantity)).toEqual(['1']);
  });
});

/**
 * Issue #2787 — a returned line names why it is credited: the return and the
 * day it was settled (never a day the goods were received), the complaints a
 * line returned in full folds in, and the fee the operator withheld, with its
 * basis — the gross amount the case line stores. Never "Obniżka ceny" (Q-A).
 * Without a return day, as from a caller built for 0.116.0, the line keeps the
 * bare product name.
 */
describe('CorrectiveInvoiceProvider — the reason a returned line names (issue #2787)', () => {
  const returned = (line: Partial<CorrectiveInvoiceInput['lines'][number]> = {}, extra: Partial<CorrectiveInvoiceInput> = {}) => ({
    orderId: ORDER_ID,
    lines: [{ orderItemId: 'A', productName: 'Bolt', quantity: 1, amount: 12.32, basis: 'returned_goods' as const, ...line }],
    total: Number(line.amount ?? 12.32),
    currency: 'PLN',
    caseReference: 'RMA-2026-0002',
    returnedOn: '2026-12-11',
    ...extra,
  });

  async function nameOf(input: CorrectiveInvoiceInput, language: 'pl' | 'en' = 'pl'): Promise<string> {
    const store = fakeStore();
    const { p } = provider(store, language);
    const result = await p.createCorrection(input);
    return linesOf(store, (result as { invoiceId: string }).invoiceId)[0]!.name as string;
  }

  it('names the return and the day it was settled', async () => {
    expect(await nameOf(returned())).toBe('Zwrot towaru (zwrot RMA-2026-0002 z dnia 2026-12-11): Bolt');
    expect(await nameOf(returned(), 'en')).toBe('Returned goods (return RMA-2026-0002 of 2026-12-11): Bolt');
    const { caseReference: _omitted, ...unreferenced } = returned();
    expect(await nameOf(unreferenced)).toBe('Zwrot towaru (zwrot z dnia 2026-12-11): Bolt');
  });

  it('names the fee withheld, gross, in the language of the document', async () => {
    const withFee = returned({ amount: 10.32, fee: { amount: 2 } });
    expect(await nameOf(withFee)).toBe(
      'Zwrot towaru (zwrot RMA-2026-0002 z dnia 2026-12-11; potrącono 2,00 PLN brutto: opłata związana ze zwrotem towaru): Bolt',
    );
    expect(await nameOf(withFee, 'en')).toBe(
      'Returned goods (return RMA-2026-0002 of 2026-12-11; 2.00 PLN gross withheld: return-related fee): Bolt',
    );
  });

  it('names the complaints a line returned in full folds in, with the day each was agreed', async () => {
    const folded = returned({
      includedComplaints: [
        { caseReference: 'RMA-2026-0001', agreedOn: '2026-12-01' },
        { agreedOn: '2026-12-03' },
      ],
    });
    expect(await nameOf(folded)).toBe(
      'Zwrot towaru po reklamacji (reklamacja RMA-2026-0001 uzgodniona 2026-12-01, uzgodniona 2026-12-03; zwrot RMA-2026-0002 z dnia 2026-12-11): Bolt',
    );
    expect(await nameOf(folded, 'en')).toBe(
      'Returned goods after a complaint (complaint RMA-2026-0001 agreed 2026-12-01, agreed 2026-12-03; return RMA-2026-0002 of 2026-12-11): Bolt',
    );
    expect(await nameOf(returned({ amount: 10.32, fee: { amount: 2 }, includedComplaints: [{ caseReference: 'RMA-2026-0001', agreedOn: '2026-12-01' }] }))).toBe(
      'Zwrot towaru po reklamacji (reklamacja RMA-2026-0001 uzgodniona 2026-12-01; zwrot RMA-2026-0002 z dnia 2026-12-11; potrącono 2,00 PLN brutto: opłata związana ze zwrotem towaru): Bolt',
    );
  });

  it('never calls a returned line a price reduction', async () => {
    const name = await nameOf(returned({ amount: 10.32, fee: { amount: 2 } }));
    expect(name).not.toMatch(/Obniżka ceny/);
  });

  it('keeps the bare product name without a return day', async () => {
    const { returnedOn: _omitted, ...before } = returned();
    expect(await nameOf(before)).toBe('Bolt');
  });

  it('never credits the fee: the line is credited at its amount', async () => {
    const store = fakeStore();
    const { p } = provider(store);
    const result = await p.createCorrection(returned({ amount: 10.32, fee: { amount: 2 } }));
    const correction = store.invoices.find((i) => i.id === (result as { invoiceId: string }).invoiceId)!;
    expect(correction.total).toBe('10.32');
  });
});

/**
 * Issue #2787 (PR 2, accountant's ruling of 2026-12-20) — goods a VAT invoice
 * already covers (issued before dispatch, say) whose parcel was refused and
 * never delivered: the correction zeroing them says so, with the return and
 * the day it was settled — never a day the goods were received.
 */
describe('CorrectiveInvoiceProvider — a refused parcel (issue #2787)', () => {
  const refused = (extra: Partial<CorrectiveInvoiceInput> = {}): CorrectiveInvoiceInput => ({
    orderId: ORDER_ID,
    lines: [{ orderItemId: 'A', productName: 'Bolt', quantity: 1, amount: 12.32, basis: 'returned_goods' }],
    total: 12.32,
    currency: 'PLN',
    caseReference: 'RMA-2026-0003',
    returnedOn: '2026-12-12',
    deliveryRefused: true,
    ...extra,
  });

  async function nameOf(input: CorrectiveInvoiceInput, language: 'pl' | 'en' = 'pl'): Promise<string> {
    const store = fakeStore();
    const { p } = provider(store, language);
    const result = await p.createCorrection(input);
    return linesOf(store, (result as { invoiceId: string }).invoiceId)[0]!.name as string;
  }

  it('names the refusal, the return and the day it was settled', async () => {
    expect(await nameOf(refused())).toBe('Odmowa przyjęcia przesyłki (zwrot RMA-2026-0003 z dnia 2026-12-12): Bolt');
    expect(await nameOf(refused(), 'en')).toBe('Delivery refused (return RMA-2026-0003 of 2026-12-12): Bolt');
    const { caseReference: _omitted, ...unreferenced } = refused();
    expect(await nameOf(unreferenced)).toBe('Odmowa przyjęcia przesyłki (zwrot z dnia 2026-12-12): Bolt');
  });

  it('never claims the goods were received', async () => {
    expect(await nameOf(refused())).not.toMatch(/przyjęcie towaru/);
  });

  it('keeps the bare product name without a return day', async () => {
    const { returnedOn: _omitted, ...before } = refused();
    expect(await nameOf(before)).toBe('Bolt');
  });
});

describe('CorrectiveInvoiceProvider — a correction that credits nothing (issue #2787)', () => {
  const empty = (extra: Partial<CorrectiveInvoiceInput> = {}): CorrectiveInvoiceInput => ({
    orderId: ORDER_ID,
    lines: [],
    total: 0,
    currency: 'PLN',
    caseReference: 'RMA-2026-0009',
    ...extra,
  });

  it('refuses one with no line and no charge, before a number is drawn, whoever asks', async () => {
    const store = fakeStore();
    const { p, audit } = provider(store);
    const before = store.invoices.length;
    for (const run of [() => p.createCorrection(empty()), () => p.validateCorrection(empty())]) {
      const err = await refusal(run);
      expect(err.statusCode).toBe(422);
      expect(err.code).toBe('INVOICE_CORRECTION_EMPTY');
      expect(err.details).toEqual({ originalInvoiceId: 'inv-1' });
    }
    // Charges of 0 are no charge.
    const zeroCharges = await refusal(() => p.createCorrection(empty({ charges: { delivery: 0, surcharge: 0 } })));
    expect(zeroCharges.code).toBe('INVOICE_CORRECTION_EMPTY');
    expect(store.invoices).toHaveLength(before);
    expect(audit).toEqual([]);
  });

  it('still answers an order with no invoice as not invoiced: there is no document to refuse', async () => {
    const store = fakeStore();
    store.invoices.splice(0, store.invoices.length);
    const { p } = provider(store);
    await expect(p.createCorrection(empty())).resolves.toEqual({ issued: false, reason: 'order_not_invoiced' });
  });
});

/**
 * Issue #2820 — a correction states its reason once, for the whole document,
 * from the templates its lines are named from, without the product, in the
 * document's language; and what caused it. Both are stored on the correction
 * and carried by `invoice.corrected.v1`.
 */
describe('CorrectiveInvoiceProvider — the correction reason and cause (issue #2820)', () => {
  const line = (extra: Partial<CorrectiveInvoiceInput['lines'][number]> = {}) => ({
    orderItemId: 'A',
    productName: 'Bolt',
    quantity: 1,
    amount: 12.32,
    basis: 'returned_goods' as const,
    ...extra,
  });
  const returned = (extra: Partial<CorrectiveInvoiceInput> = {}): CorrectiveInvoiceInput => ({
    orderId: ORDER_ID,
    lines: [line()],
    total: 12.32,
    currency: 'PLN',
    caseReference: 'RMA-2026-0002',
    returnedOn: '2026-12-11',
    ...extra,
  });

  async function issue(input: CorrectiveInvoiceInput, language: 'pl' | 'en' = 'pl') {
    const store = fakeStore();
    const { p, events } = provider(store, language);
    const result = await p.createCorrection(input);
    const correction = store.invoices.find((i) => i.id === (result as { invoiceId: string }).invoiceId)!;
    return { correction, events };
  }
  const stored = async (input: CorrectiveInvoiceInput, language: 'pl' | 'en' = 'pl') => {
    const { correction } = await issue(input, language);
    return [correction.correctionReason, correction.correctionCause];
  };

  it('a return: the return and the day it was settled, without the product', async () => {
    expect(await stored(returned())).toEqual(['Zwrot towaru (zwrot RMA-2026-0002 z dnia 2026-12-11)', 'return']);
    expect(await stored(returned(), 'en')).toEqual(['Returned goods (return RMA-2026-0002 of 2026-12-11)', 'return']);
  });

  it('a complaint: the agreed price reduction, in the wording the tax adviser confirmed', async () => {
    const complaintCase: CorrectiveInvoiceInput = {
      orderId: ORDER_ID,
      lines: [line({ amount: 6.15, basis: 'price_reduction' })],
      total: 6.15,
      currency: 'PLN',
      caseReference: 'RMA-2026-0001',
      reductionAgreedOn: '2026-12-10',
    };
    expect(await stored(complaintCase)).toEqual(['Uznana reklamacja (RMA-2026-0001 uzgodniona 2026-12-10) – obniżka ceny', 'complaint']);
    expect(await stored(complaintCase, 'en')).toEqual([
      'Accepted complaint (RMA-2026-0001 agreed 2026-12-10) – price reduction',
      'complaint',
    ]);
  });

  it('a complaint and then a return of the same line: the return folding the complaint in, and a mixed cause', async () => {
    const folded = returned({ lines: [line({ includedComplaints: [{ caseReference: 'RMA-2026-0001', agreedOn: '2026-12-01' }] })] });
    expect(await stored(folded)).toEqual([
      'Zwrot towaru po reklamacji (reklamacja RMA-2026-0001 uzgodniona 2026-12-01; zwrot RMA-2026-0002 z dnia 2026-12-11)',
      'mixed',
    ]);
  });

  it('a return with a fee: the fee withheld, gross, with its basis', async () => {
    const withFee = returned({ lines: [line({ amount: 10.32, fee: { amount: 2 } })], total: 10.32 });
    expect(await stored(withFee)).toEqual([
      'Zwrot towaru (zwrot RMA-2026-0002 z dnia 2026-12-11; potrącono 2,00 PLN brutto: opłata związana ze zwrotem towaru)',
      'return',
    ]);
  });

  it('a refused parcel: the refusal, the return and the day it was settled', async () => {
    expect(await stored(returned({ caseReference: 'RMA-2026-0003', returnedOn: '2026-12-12', deliveryRefused: true }))).toEqual([
      'Odmowa przyjęcia przesyłki (zwrot RMA-2026-0003 z dnia 2026-12-12)',
      'refused_parcel',
    ]);
  });

  it('lines stating different reasons are joined with "; ", each once', async () => {
    const two = returned({
      lines: [
        line({ amount: 10.32, fee: { amount: 2 } }),
        line({ orderItemId: 'B', productName: 'Washer', amount: 5.39 }),
        line({ orderItemId: 'B', productName: 'Washer', amount: 5.4 }),
      ],
      total: 21.11,
    });
    expect(await stored(two, 'en')).toEqual([
      'Returned goods (return RMA-2026-0002 of 2026-12-11; 2.00 PLN gross withheld: return-related fee); Returned goods (return RMA-2026-0002 of 2026-12-11)',
      'return',
    ]);
  });

  it('several reasons over 256 characters are cut on a whole reason with "…"', async () => {
    const many = returned({
      lines: [1, 2, 3].map((amount) => line({ amount: 1, fee: { amount } })),
      total: 3,
    });
    const [reason] = await stored(many);
    expect((reason as string).length).toBeLessThanOrEqual(256);
    expect(reason).toBe(
      'Zwrot towaru (zwrot RMA-2026-0002 z dnia 2026-12-11; potrącono 1,00 PLN brutto: opłata związana ze zwrotem towaru); ' +
        'Zwrot towaru (zwrot RMA-2026-0002 z dnia 2026-12-11; potrącono 2,00 PLN brutto: opłata związana ze zwrotem towaru); …',
    );
  });

  // Issue #2787 (PR 3) — the operator's reason for a fee is free text: it
  // names the fee on the line, and never reaches the document-level reason a
  // structured e-invoice states, nor the event a subscriber forwards. There
  // the fee takes the generic wording.
  it('names the fee reason an operator typed on the line only, never in the correction reason or the event', async () => {
    const operatorText = 'Box torn open by the courier, see photo 3';
    const withReason = returned({ lines: [line({ amount: 10.32, fee: { amount: 2, reason: operatorText } })], total: 10.32 });
    for (const language of ['pl', 'en'] as const) {
      const store = fakeStore();
      const { p, events } = provider(store, language);
      const result = await p.createCorrection(withReason);
      const id = (result as { invoiceId: string }).invoiceId;
      const correction = store.invoices.find((i) => i.id === id)!;
      expect(linesOf(store, id).map((l) => l.name)).toEqual([expect.stringContaining(operatorText)]);
      expect(correction.correctionReason).not.toContain(operatorText);
      expect(JSON.stringify(events.map((e) => e.payload))).not.toContain(operatorText);
      expect(correction.correctionReason).toBe(
        language === 'pl'
          ? 'Zwrot towaru (zwrot RMA-2026-0002 z dnia 2026-12-11; potrącono 2,00 PLN brutto: opłata związana ze zwrotem towaru)'
          : 'Returned goods (return RMA-2026-0002 of 2026-12-11; 2.00 PLN gross withheld: return-related fee)',
      );
      expect(events[0]!.payload).toMatchObject({ correctionReason: correction.correctionReason, correctionCause: 'return' });
    }
  });

  // Issue #2787 (PR 3) — damages are outside VAT: the correction credits the
  // goods in full and names no fee, so its reason is the plain return (or the
  // refusal) and its cause the return's; the debit note documents the damages.
  it('a return whose withheld amount is damages states the plain return, or the refusal', async () => {
    expect(await stored(returned({ lines: [line({ amount: 12.32 })] }))).toEqual(['Zwrot towaru (zwrot RMA-2026-0002 z dnia 2026-12-11)', 'return']);
    expect(await stored(returned({ deliveryRefused: true }))).toEqual([
      'Odmowa przyjęcia przesyłki (zwrot RMA-2026-0002 z dnia 2026-12-11)',
      'refused_parcel',
    ]);
  });

  it('a charge-only correction states the return', async () => {
    const store = fakeStore();
    store.lines.push({
      invoiceId: 'inv-1',
      ordinal: 4,
      name: 'Dostawa',
      unit: 'usł.',
      quantity: '1.000',
      unitNetPrice: '15.0000',
      taxRate: '0.0000',
      netValue: '15.00',
      grossValue: '15.00',
      orderItemId: null,
      lineKind: 'delivery',
    });
    const { p } = provider(store);
    const result = await p.createCorrection(returned({ lines: [], total: 15, charges: { delivery: 15 } }));
    const correction = store.invoices.find((i) => i.id === (result as { invoiceId: string }).invoiceId)!;
    expect([correction.correctionReason, correction.correctionCause]).toEqual(['Zwrot towaru (zwrot RMA-2026-0002 z dnia 2026-12-11)', 'return']);
  });

  it('a caller built for 0.116.0, with no return day, gets the same reason without the day', async () => {
    const { returnedOn: _omitted, ...before } = returned();
    expect(await stored(before)).toEqual(['Zwrot towaru (zwrot RMA-2026-0002)', 'return']);
    expect(await stored(before, 'en')).toEqual(['Returned goods (return RMA-2026-0002)', 'return']);
    const { caseReference: _none, ...unreferenced } = before;
    expect(await stored(unreferenced)).toEqual(['Zwrot towaru', 'return']);
    expect(await stored({ ...before, deliveryRefused: true })).toEqual(['Odmowa przyjęcia przesyłki (zwrot RMA-2026-0002)', 'refused_parcel']);
    const folded = { ...before, lines: [line({ amount: 10.32, fee: { amount: 2 }, includedComplaints: [{ caseReference: 'RMA-2026-0001', agreedOn: '2026-12-01' }] })], total: 10.32 };
    expect(await stored(folded)).toEqual([
      'Zwrot towaru po reklamacji (reklamacja RMA-2026-0001 uzgodniona 2026-12-01; zwrot RMA-2026-0002; potrącono 2,00 PLN brutto: opłata związana ze zwrotem towaru)',
      'mixed',
    ]);
  });

  it('the line name of such a caller stays the bare product', async () => {
    const { returnedOn: _omitted, ...before } = returned();
    const store = fakeStore();
    const { p } = provider(store);
    const result = await p.createCorrection(before);
    expect(linesOf(store, (result as { invoiceId: string }).invoiceId).map((l) => l.name)).toEqual(['Bolt']);
  });

  it('a long list of folded complaints is shortened, never the return and its day', async () => {
    const includedComplaints = Array.from({ length: 6 }, (_, i) => ({ caseReference: `RMA-2026-00${10 + i}`, agreedOn: `2026-12-0${i + 1}` }));
    const [reason, cause] = await stored(returned({ lines: [line({ includedComplaints })] }));
    expect(cause).toBe('mixed');
    expect((reason as string).length).toBeLessThanOrEqual(256);
    expect(reason).toMatch(/^Zwrot towaru po reklamacji \(reklamacja RMA-2026-0010 uzgodniona 2026-12-01, .*, …; zwrot RMA-2026-0002 z dnia 2026-12-11\)$/);
  });

  it('carries both in the invoice.corrected.v1 payload', async () => {
    const { correction, events } = await issue(returned());
    expect(events).toHaveLength(1);
    expect(events[0]!.name).toBe('invoice.corrected.v1');
    expect(events[0]!.payload).toMatchObject({
      invoiceId: correction.id,
      originalInvoiceId: 'inv-1',
      orderId: ORDER_ID,
      correctionReason: 'Zwrot towaru (zwrot RMA-2026-0002 z dnia 2026-12-11)',
      correctionCause: 'return',
    });
  });
});

// Issue #2903 — a settlement retried after a failed commit asks again under the
// case's key. The correction already issued is answered only when it credits
// what is asked now; other amounts are refused, and the document never changes.
describe('CorrectiveInvoiceProvider — a correction already issued for the case (#2903)', () => {
  const A = { orderItemId: 'A', productName: 'Bolt', quantity: 1, basis: 'returned_goods' as const };
  const B = { orderItemId: 'B', productName: 'Washer', quantity: 1, basis: 'returned_goods' as const };
  const asked = (lines: CorrectiveInvoiceInput['lines'], extra: Partial<CorrectiveInvoiceInput> = {}): CorrectiveInvoiceInput => ({
    orderId: ORDER_ID,
    lines,
    total: Number(lines.reduce((sum, l) => sum + l.amount, 0).toFixed(2)),
    currency: 'PLN',
    caseReference: 'RMA-2026-0007',
    returnedOn: '2026-12-20',
    idempotencyKey: 'case-7',
    ...extra,
  });
  const first = asked([
    { ...A, amount: 6, fee: { amount: 5.03, reason: 'Opened' } },
    { ...B, amount: 5.4 },
  ]);
  const snapshot = (store: ReturnType<typeof fakeStore>) => JSON.stringify([store.invoices, store.lines]);

  it('answers the issued one for the same amounts: another line order, day or wording changes nothing', async () => {
    const store = fakeStore();
    const { p, events } = provider(store);
    const issued = await p.createCorrection(first);
    const before = snapshot(store);
    const same = asked([{ ...B, amount: 5.4 }, { ...A, amount: 6, fee: { amount: 5.03, reason: 'Another wording' } }], {
      returnedOn: '2026-12-21',
    });
    await expect(p.validateCorrection(same)).resolves.toBeUndefined();
    expect(await p.createCorrection(same)).toEqual(issued);
    expect(snapshot(store)).toBe(before);
    expect(events).toHaveLength(1);
  });

  it('answers the issued one after another case of the order was corrected in between', async () => {
    const store = fakeStore();
    const { p } = provider(store);
    const issued = await p.createCorrection(first);
    await p.createCorrection(asked([{ ...A, amount: 11.03, discount: 1.29 }], { idempotencyKey: 'case-8' }));
    expect(await p.createCorrection(first)).toEqual(issued);
  });

  for (const [label, retry, requestedTotal] of [
    ['another approved amount', asked([{ ...A, amount: 7, fee: { amount: 4.03 } }, { ...B, amount: 5.4 }]), '12.40'],
    ['a fee turned into damages, credited in full', asked([{ ...A, amount: 11.03 }, { ...B, amount: 5.4 }]), '16.43'],
    ['the same total over other lines', asked([{ ...A, amount: 6.4 }, { ...B, amount: 5 }]), '11.40'],
    ['a line fewer', asked([{ ...A, amount: 6 }]), '6.00'],
    ['another quantity', asked([{ ...A, amount: 6, quantity: 2 }, { ...B, amount: 5.4 }]), '11.40'],
  ] as const) {
    it(`refuses ${label} with INVOICE_CORRECTION_AMOUNT_CHANGED, naming the issued document, and writes nothing`, async () => {
      const store = fakeStore();
      const { p, events } = provider(store);
      const issued = (await p.createCorrection(first)) as { invoiceId: string; number: string };
      const before = snapshot(store);
      for (const run of [() => p.validateCorrection(retry), () => p.createCorrection(retry)]) {
        const err = await refusal(run);
        expect(err.statusCode).toBe(422);
        expect(err.code).toBe('INVOICE_CORRECTION_AMOUNT_CHANGED');
        expect(err.details).toMatchObject({
          idempotencyKey: 'case-7',
          correctionId: issued.invoiceId,
          number: issued.number,
          currency: 'PLN',
          total: '11.40',
          lines: [
            { orderItemId: 'A', chargeKind: null, quantity: 1, amount: '6.00' },
            { orderItemId: 'B', chargeKind: null, quantity: 1, amount: '5.40' },
          ],
          requestedTotal,
        });
        expect(err.details.lineAmounts).toContain('Bolt: 6.00 PLN');
      }
      expect(snapshot(store)).toBe(before);
      expect(events).toHaveLength(1);
    });
  }

  it('refuses a complaint retried with another price reduction', async () => {
    const store = fakeStore();
    const { p } = provider(store);
    await p.createCorrection(complaint(6.15, { idempotencyKey: 'case-9' }));
    const err = await refusal(() => p.validateCorrection(complaint(5, { idempotencyKey: 'case-9' })));
    expect(err.code).toBe('INVOICE_CORRECTION_AMOUNT_CHANGED');
    expect(err.details).toMatchObject({ total: '6.15', requestedTotal: '5.00' });
  });

  it('a settlement asking for no correction is refused while one stands, and answers nothing without one', async () => {
    const store = fakeStore();
    const { p } = provider(store);
    await expect(p.validateNoCorrection('case-7')).resolves.toBeUndefined();
    await p.createCorrection(first);
    const before = snapshot(store);
    const err = await refusal(() => p.validateNoCorrection('case-7'));
    expect(err.statusCode).toBe(422);
    expect(err.code).toBe('INVOICE_CORRECTION_AMOUNT_CHANGED');
    expect(err.details).toMatchObject({ idempotencyKey: 'case-7', total: '11.40', requestedTotal: '0.00', requestedLines: [] });
    await expect(p.validateNoCorrection('case-8')).resolves.toBeUndefined();
    expect(snapshot(store)).toBe(before);
  });
});
