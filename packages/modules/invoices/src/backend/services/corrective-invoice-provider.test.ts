import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AdminI18nTranslatePort, CorrectiveInvoiceInput, CorrectiveInvoicePort, TranslateOptions } from '@endora-commerce/contracts';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import { effectiveState } from '@endora-commerce/platform/kernel';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { Invoice } from '../entities/invoice.entity.js';
import { InvoiceLine } from '../entities/invoice-line.entity.js';
import { fillPlaceholders, type InvoicesTranslate } from '../invoices-prose.js';
import { CorrectiveInvoiceProvider } from './corrective-invoice.js';
import { registerModule } from '../index.js';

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

const translate: InvoicesTranslate = async (key, language, params, options) =>
  options?.englishFallback === false && language !== 'pl' && language !== 'en'
    ? `invoices.${key}`
    : fillPlaceholders(bundle(language === 'pl' ? 'pl' : 'en')[key] ?? `invoices.${key}`, params);

const ORDER_ID = 'order-1';

afterEach(() => vi.restoreAllMocks());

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

function provider(store: ReturnType<typeof fakeStore>, language: 'pl' | 'en' = 'pl', resolve: InvoicesTranslate = translate) {
  const audit: Array<Record<string, unknown>> = [];
  const events: Array<{ name: string; payload: Record<string, unknown> }> = [];
  const p = new CorrectiveInvoiceProvider(
    () => store.em,
    undefined,
    transactionalRunner(() => store.em, audit),
    { emit: (name, payload) => events.push({ name, payload }) },
    undefined,
    { translate: resolve, language },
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
  it.each([
    ['ch-original', true],
    ['ch-original', false],
    [null, true],
    [null, false],
  ] as const)('forwards original channel %s through the registered adapter (referenced=%s)', async (channel, referenced) => {
    const store = fakeStore();
    store.invoices[0]!.salesChannelId = channel;
    const originalLines = store.lines.map((line) => ({ ...line }));
    const calls: Array<Parameters<AdminI18nTranslatePort['translate']>> = [];
    const i18n: Pick<AdminI18nTranslatePort, 'translate'> = {
      translate: async (...args) => {
        calls.push(args);
        return fillPlaceholders(`${args[4]?.channel === channel ? 'Record' : 'Ambient'}: {product}`, args[3]);
      },
    };
    type Factory = (cradle: unknown) => unknown;
    const registrations = new Map<string, Factory>();
    const ctx = {
      asFunction: (factory: Factory) => ({ singleton: () => factory }),
      di: {
        register: (entries: Record<string, Factory>) => {
          for (const [name, factory] of Object.entries(entries)) registrations.set(name, factory);
        },
        providePort: (name: string, factory: Factory) => registrations.set(name, factory),
      },
      cradle: () => ({
        adminI18nService: i18n,
        invoiceNumberGenerator: { next: async () => 'KOR-TEST' },
        settingsReadPort: { get: async () => undefined },
      }),
      subscribe: () => undefined,
      commandHooks: () => undefined,
      routes: () => undefined,
      onBoot: () => undefined,
      merge: { participate: () => undefined },
    } as unknown as ModuleContext;
    registerModule(ctx);
    // The optional ledger is absent in this isolated registration fixture.
    vi.spyOn(effectiveState, 'isPresent').mockReturnValue(false);
    const factory = registrations.get('correctiveInvoicePort');
    expect(factory).toBeDefined();
    const port = factory!({
      emFactory: () => store.em,
      commandBus: transactionalRunner(() => store.em),
    }) as CorrectiveInvoicePort;
    const input = complaint(6.15);
    if (!referenced) delete input.caseReference;
    const result = await port.createCorrection(input);
    expect(result.issued).toBe(true);
    expect(calls.filter(([, key]) => key.startsWith('lines.priceReduction'))).toContainEqual([
      'invoices',
      referenced ? 'lines.priceReduction' : 'lines.priceReductionUnreferenced',
      'pl',
      referenced ? { rma: 'RMA-2026-0001', product: 'Bolt' } : { product: 'Bolt' },
      { channel },
    ]);
    expect(calls.every(([, , , , options]) => options?.channel === channel)).toBe(true);
    expect(store.lines.filter((line) => line.invoiceId === 'inv-1')).toEqual(originalLines);
    expect(store.lines.filter((line) => line.invoiceId !== 'inv-1').map((line) => line.name)).toEqual(['Record: Bolt']);
  });

  it('names only the new price-reduction line for the original invoice channel (#2444)', async () => {
    const store = fakeStore();
    store.invoices[0]!.salesChannelId = 'ch-original';
    const originalLines = store.lines.map((line) => ({ ...line }));
    const { p } = provider(store, 'en', async (key, language, params, options?: TranslateOptions) => {
      if (key === 'lines.priceReduction') {
        return fillPlaceholders(
          options?.channel === 'ch-original' ? 'Channel reduction: {product}' : 'Instance reduction: {product}',
          params,
        );
      }
      return translate(key, language, params);
    });
    const result = await p.createCorrection(complaint(6.15));
    expect(result.issued).toBe(true);
    expect(store.lines.filter((line) => line.invoiceId === 'inv-1')).toEqual(originalLines);
    expect(store.lines.filter((line) => line.invoiceId !== 'inv-1').map((line) => line.name)).toEqual(['Channel reduction: Bolt']);
  });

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

  async function nameOf(input: CorrectiveInvoiceInput, language: 'pl' | 'en' = 'pl', resolve = translate): Promise<string> {
    const store = fakeStore();
    const { p } = provider(store, language, resolve);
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
    // Issue #2520 — a language without the text reads the English sentence, with the English decimal mark.
    expect(await nameOf(withFee, 'de' as 'en')).toContain('; 2.00 PLN gross withheld');
    const german: InvoicesTranslate = async (key, language, params, options) =>
      key === 'lines.returnedGoodsFee' ? fillPlaceholders('{amount} {currency} einbehalten: {product}', params) : translate(key, language, params, options);
    expect(await nameOf(withFee, 'de' as 'en', german)).toContain('2,00 PLN einbehalten');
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

  it('every line of a correction says what it is (#904)', async () => {
    const store = fakeStore();
    const charge = (ordinal: number, taxRate: string, netValue: string, grossValue: string) => ({
      invoiceId: 'inv-1', ordinal, name: 'Dostawa', unit: 'usł.', quantity: '1.000', unitNetPrice: `${netValue}00`, taxRate, netValue, grossValue, orderItemId: null, lineKind: 'delivery',
    });
    store.lines[0]!.lineKind = 'goods';
    store.lines[1]!.lineKind = 'goods';
    store.lines[2]!.lineKind = 'discount';
    store.lines.push(charge(4, '0.0800', '5.00', '5.40'), charge(5, '0.2300', '10.00', '12.30'));
    store.invoices[0]!.total = '60.43';
    store.invoices[0]!.vatSummary = [
      { taxRate: '0', netTotal: '-5.00', vatAmount: '0.00', grossTotal: '-5.00' },
      { taxRate: '0.08', netTotal: '14.99', vatAmount: '1.20', grossTotal: '16.19' },
      { taxRate: '0.23', netTotal: '40.03', vatAmount: '9.21', grossTotal: '49.24' },
    ];
    const { p } = provider(store);
    const result = await p.createCorrection(returned({ total: line({}).amount + 17.7, charges: { delivery: 17.7 } }));
    const kinds = linesOf(store, (result as { invoiceId: string }).invoiceId).map((l) => [l.lineKind, l.taxRate]);
    expect(kinds).toEqual([['goods', '0.2300'], ['delivery', '0.0800'], ['delivery', '0.2300']]);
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

describe('correction wording follows the original invoice channel (#2444, FR-008 c)', () => {
  const scoped: InvoicesTranslate = async (key, language, params, options) => {
    const scope = options?.channel === undefined ? 'ambient-admin' : options.channel ?? 'instance';
    const source = bundle(language === 'pl' ? 'pl' : 'en')[key] ?? `invoices.${key}`;
    return fillPlaceholders(`${scope} ${language}: ${source}`, params);
  };

  const returned = (extra: Partial<CorrectiveInvoiceInput> = {}): CorrectiveInvoiceInput => ({
    orderId: ORDER_ID,
    lines: [{ orderItemId: 'A', productName: 'Bolt', quantity: 1, amount: 12.32, basis: 'returned_goods' }],
    total: 12.32,
    currency: 'PLN',
    caseReference: 'RMA-2026-0002',
    returnedOn: '2026-12-11',
    ...extra,
  });

  it.each(['ch-original', null] as const)('stores both languages of multiple line kinds and the document reason for channel %s', async (channel) => {
    const store = fakeStore();
    store.invoices[0]!.salesChannelId = channel;
    store.invoices[0]!.primaryLanguage = 'pl-PL';
    store.invoices[0]!.secondaryLanguage = 'en-US';
    store.lines[0]!.secondaryName = 'Saved English bolt';
    const originalLines = store.lines.map((l) => ({ ...l }));
    const { p, events } = provider(store, 'pl', scoped);
    const result = await p.createCorrection(returned({
      reductionAgreedOn: '2026-12-10',
      lines: [
        { orderItemId: 'A', productName: 'Changed product', quantity: 1, amount: 6.15, basis: 'price_reduction' },
        { orderItemId: 'B', productName: 'Washer', quantity: 1, amount: 5.39, basis: 'returned_goods' },
      ],
      total: 11.54,
    }));
    const correction = store.invoices.find((i) => i.id === (result as { invoiceId: string }).invoiceId)!;
    const scope = channel ?? 'instance';
    const lines = linesOf(store, correction.id as string);
    expect(lines).toHaveLength(2);
    expect(lines[0]!.name).toContain(`${scope} pl: Uznana reklamacja`);
    expect(lines[0]!.name).toContain('Bolt');
    expect(lines[0]!.secondaryName).toContain(`${scope} en: Accepted complaint`);
    expect(lines[0]!.secondaryName).toContain('Saved English bolt');
    expect(lines[1]!.name).toContain(`${scope} pl: Zwrot towaru`);
    expect(lines[1]!.secondaryName).toContain(`${scope} en: Returned goods`);
    expect(correction.correctionReason).toContain(`${scope} pl: Uznana reklamacja`);
    expect(correction.correctionReason).toContain(`${scope} pl: Zwrot towaru`);
    expect(correction.secondaryCorrectionReason).toContain(`${scope} en: Accepted complaint`);
    expect(correction.secondaryCorrectionReason).toContain(`${scope} en: Returned goods`);
    expect(correction.issuedLabels).toMatchObject({
      primary: { 'pdf.label.seller': `${scope} pl: ${bundle('pl')['pdf.label.seller']}` },
      secondary: { 'pdf.label.seller': `${scope} en: ${bundle('en')['pdf.label.seller']}` },
    });
    expect(events[0]!.payload).toMatchObject({ correctionReason: correction.correctionReason });
    expect(store.lines.filter((l) => l.invoiceId === 'inv-1')).toEqual(originalLines);
    expect(JSON.stringify(correction)).not.toContain('ambient-admin');
  });

  it('shortens translated complaint reasons without dropping record scope or admitting a typed fee reason', async () => {
    const store = fakeStore();
    store.invoices[0]!.salesChannelId = 'ch-short';
    const typed = 'Operator fee explanation';
    const complaints = Array.from({ length: 6 }, (_, i) => ({ caseReference: `RMA-2026-00${10 + i}`, agreedOn: `2026-12-0${i + 1}` }));
    const { p } = provider(store, 'en', scoped);
    const result = await p.createCorrection(returned({
      lines: [{ orderItemId: 'A', productName: 'Bolt', quantity: 1, amount: 10.32, basis: 'returned_goods', fee: { amount: 2, reason: typed }, includedComplaints: complaints }],
      total: 10.32,
    }));
    const correction = store.invoices.find((i) => i.id === (result as { invoiceId: string }).invoiceId)!;
    const [line] = linesOf(store, correction.id as string);
    expect(line!.name).toContain(typed);
    expect(line!.name).toContain('ch-short en: Returned goods');
    expect(line!.name).toContain('ch-short en: RMA-2026-0010 agreed');
    expect(correction.correctionReason).toContain('ch-short en: Returned goods');
    expect(correction.correctionReason).toContain('return RMA-2026-0002 of 2026-12-11');
    expect(correction.correctionReason).toContain('…');
    expect((correction.correctionReason as string).length).toBeLessThanOrEqual(256);
    expect(correction.correctionReason).not.toContain(typed);
    expect(correction.correctionReason).not.toContain('ambient-admin');
  });

  it('keeps stored product and charge names while giving a charge-only correction a channel-scoped reason', async () => {
    const store = fakeStore();
    store.invoices[0]!.salesChannelId = 'ch-charges';
    store.lines.push({ invoiceId: 'inv-1', ordinal: 4, name: 'Stored delivery', unit: 'svc', quantity: '1.000', unitNetPrice: '15.0000', taxRate: '0.0000', netValue: '15.00', grossValue: '15.00', orderItemId: null, lineKind: 'delivery' });
    const { p } = provider(store, 'en', scoped);
    const result = await p.createCorrection(returned({ lines: [], total: 15, charges: { delivery: 15 } }));
    const correction = store.invoices.find((i) => i.id === (result as { invoiceId: string }).invoiceId)!;
    expect(correction.correctionReason).toContain('ch-charges en: Returned goods');
    expect(linesOf(store, correction.id as string).map((l) => l.name)).toEqual(['Stored delivery']);
  });

  it('keeps channel wording isolated across corrections using the same translator', async () => {
    const issue = async (channel: string) => {
      const store = fakeStore();
      store.invoices[0]!.salesChannelId = channel;
      const { p } = provider(store, 'en', scoped);
      const result = await p.createCorrection(returned());
      return store.invoices.find((i) => i.id === (result as { invoiceId: string }).invoiceId)!.correctionReason;
    };
    expect(await issue('ch-one')).toContain('ch-one en: Returned goods');
    expect(await issue('ch-two')).toContain('ch-two en: Returned goods');
  });
});
