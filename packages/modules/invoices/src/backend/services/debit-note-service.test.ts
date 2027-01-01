import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it, vi } from 'vitest';
import type { DebitNoteInput, OrderReadPort, OrderRecord } from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { Invoice } from '../entities/invoice.entity.js';
import { InvoiceLine } from '../entities/invoice-line.entity.js';
import { DebitNote } from '../entities/debit-note.entity.js';
import { DebitNoteLine } from '../entities/debit-note-line.entity.js';
import { fillPlaceholders, type InvoicesTranslate } from '../invoices-prose.js';
import { DebitNoteService } from './debit-note-service.js';
import type { InvoiceLanguages } from './invoice-languages.js';

/**
 * Issue #2787 (PR 3) — the debit note ("nota księgowa") damages withheld on a
 * return are documented by. Outside VAT, so a separate aggregate: its own
 * number series (`debit_note`), the seller and the buyer frozen at issue, a
 * line per order line that withheld damages, named in the document's
 * language, and one note per return case however often it is asked for.
 */
const bundle = (language: 'en' | 'pl'): Record<string, string> =>
  JSON.parse(readFileSync(new URL(`../../../i18n/${language}.json`, import.meta.url), 'utf8')) as Record<string, string>;
const translate: InvoicesTranslate = async (key, language, params) =>
  fillPlaceholders(bundle(language === 'pl' ? 'pl' : 'en')[key] ?? `invoices.${key}`, params);

const ORDER_ID = '11111111-0000-4000-8000-000000000001';
const CASE_ID = '11111111-0000-4000-8000-000000000002';
const CHANNEL_ID = '11111111-0000-4000-8000-000000000003';

const SELLER = {
  legalName: 'Seller sp. z o.o.',
  taxId: '9876543210',
  addressLine1: 'Seller 1',
  addressLine2: '',
  postalCode: '00-002',
  city: 'Warsaw',
  country: 'PL',
};

const ORDER = {
  id: ORDER_ID,
  businessId: 'ORD-2787',
  organizationId: '11111111-0000-4000-8000-000000000004',
  salesChannelId: CHANNEL_ID,
  currency: 'PLN',
  billingAddress: {
    recipientName: 'Jan Kowalski',
    companyName: 'Buyer S.A.',
    taxId: '1234567890',
    street: 'Buyer 2',
    postalCode: '00-001',
    city: 'Cracow',
    country: 'PL',
  },
} as unknown as OrderRecord;

function store(seed: Pick<Over, 'invoices' | 'invoiceLines'> = {}) {
  const tables = new Map<unknown, Array<Record<string, unknown>>>([
    [Invoice, seed.invoices ?? []],
    [InvoiceLine, seed.invoiceLines ?? []],
    [DebitNote, []],
    [DebitNoteLine, []],
  ]);
  const matches = (row: Record<string, unknown>, where: Record<string, unknown>) => Object.entries(where).every(([k, v]) => row[k] === v);
  const em = {
    findOne: async (entity: unknown, where: Record<string, unknown>) => (tables.get(entity) ?? []).find((r) => matches(r, where)) ?? null,
    find: async (entity: unknown, where: Record<string, unknown>) => (tables.get(entity) ?? []).filter((r) => matches(r, where)),
    create: (entity: unknown, data: Record<string, unknown>) => {
      const row = { id: randomUUID(), ...data };
      tables.get(entity)!.push(row);
      return row;
    },
    persist: () => ({ flush: async () => undefined }),
    flush: async () => undefined,
    transactional: async <T>(cb: (tx: unknown) => Promise<T>) => cb(em),
  };
  return { tables, em: em as unknown as EntityManager };
}

interface Over {
  invoices?: Array<Record<string, unknown>>;
  invoiceLines?: Array<Record<string, unknown>>;
  items?: Array<Record<string, unknown>>;
  seller?: () => Promise<unknown>;
  /** `null`: the note's own languages, as the composition reads them. */
  language?: 'pl' | 'en' | null;
  languages?: InvoiceLanguages;
  order?: OrderRecord;
  translate?: InvoicesTranslate;
}

function harness(over: Over = {}) {
  const { tables, em } = store(over);
  const recorded: Array<{ action: string; objectType: string; after: unknown }> = [];
  const commandBus: Pick<CommandBus, 'run'> = {
    run: <T>(command: Command<T>): Promise<T> =>
      em.transactional(async (tx) => {
        const outcome = await command.run({ em: tx, actor: { kind: 'system' } } as never);
        recorded.push({ action: command.action, objectType: command.objectType, after: outcome.after });
        return outcome.result;
      }),
  };
  const next = vi.fn(async () => 'NK 1/DEFAULT/2026');
  const email = vi.fn();
  const service = new DebitNoteService({
    email,
    emFactory: () => em,
    orders: {
      findById: async (id: string) => (id === ORDER_ID ? over.order ?? ORDER : null),
      listItems: async () => over.items ?? [],
    } as unknown as Pick<OrderReadPort, 'findById' | 'listItems'>,
    numbers: () => ({ next }),
    sellerSettings: { resolve: over.seller ?? (async () => SELLER) } as never,
    commandBus,
    lineProse: { translate: over.translate ?? translate, ...(over.language === null ? {} : { language: over.language ?? 'en' }) },
    ...(over.languages ? { languages: { forOrder: async () => over.languages! } } : {}),
  });
  return { service, tables, recorded, next, email };
}

const input = (over: Partial<DebitNoteInput> = {}): DebitNoteInput => ({
  returnCaseId: CASE_ID,
  orderId: ORDER_ID,
  currency: 'PLN',
  rmaNumber: 'RMA-7',
  settledOn: '2026-12-21',
  lines: [
    { orderItemId: '11111111-0000-4000-8000-0000000000a1', productName: 'Bolt', amount: '20.00', reason: 'Scratched housing' },
    { orderItemId: '11111111-0000-4000-8000-0000000000b1', productName: 'Washer', amount: '2.50', reason: 'Dented' },
  ],
  ...over,
});

describe('debit note wording follows its order channel (#2444)', () => {
  const elsewhere = '11111111-0000-4000-8000-000000000099';
  const scoped: InvoicesTranslate = async (key, language, params, options) => {
    const channel = options?.channel === undefined ? 'ambient-admin' : options.channel ?? 'instance';
    return fillPlaceholders(`${channel} ${language} ${key}${key.startsWith('debitNote.line') ? ': {reason} / {product}' : ''}`, params);
  };

  it.each([CHANNEL_ID, null] as const)('stores line prose and both languages of issued labels for channel %s', async (channel) => {
    const { service, tables } = harness({
      order: { ...ORDER, salesChannelId: channel } as OrderRecord,
      language: null,
      languages: { primary: 'pl-PL', secondary: 'en-US' },
      translate: scoped,
    });
    await service.issueForReturn(input({ lines: [{ ...input().lines[0]!, reason: '' }] }));
    const note = tables.get(DebitNote)![0]!;
    const line = tables.get(DebitNoteLine)![0]!;
    const scope = channel ?? 'instance';
    expect(note.salesChannelId).toBe(channel);
    expect(note.issuedLabels).toMatchObject({
      primary: { 'pdf.label.seller': `${scope} pl pdf.label.seller` },
      secondary: { 'pdf.label.seller': `${scope} en pdf.label.seller` },
    });
    expect(line.name).toBe(`${scope} pl debitNote.line: ${scope} pl debitNote.reasonGeneric / Bolt`);
    expect(line.secondaryName).toBe(`${scope} en debitNote.line: ${scope} en debitNote.reasonGeneric / Bolt`);
  });

  it('keeps different order channels separate when issuing notes with the same translator', async () => {
    const issue = async (channel: string) => {
      const { service, tables } = harness({ order: { ...ORDER, salesChannelId: channel } as OrderRecord, translate: scoped });
      await service.issueForReturn(input());
      return tables.get(DebitNote)![0]!.issuedLabels as { primary: Record<string, string> };
    };
    expect((await issue(CHANNEL_ID)).primary['pdf.label.seller']).toBe(`${CHANNEL_ID} pl pdf.label.seller`);
    expect((await issue(elsewhere)).primary['pdf.label.seller']).toBe(`${elsewhere} pl pdf.label.seller`);
  });
});

describe('DebitNoteService (#2787, PR 3)', () => {
  it('issues one note for the case, numbered in its own series, its seller and buyer frozen', async () => {
    const { service, tables, next } = harness({
      invoices: [
        { id: 'inv-1', orderId: ORDER_ID, kind: 'invoice', number: 'FV 1/2026' },
        { id: 'kor-1', orderId: ORDER_ID, kind: 'correction', number: 'KOR 1/2026', correctionIdempotencyKey: CASE_ID },
      ],
    });
    const issued = await service.issueForReturn(input());
    expect(issued).toEqual({ id: expect.any(String), number: 'NK 1/DEFAULT/2026' });
    expect(next).toHaveBeenCalledWith(expect.anything(), 'debit_note', CHANNEL_ID, expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/));

    const [note] = tables.get(DebitNote)!;
    expect(note).toMatchObject({
      id: issued.id,
      number: 'NK 1/DEFAULT/2026',
      orderId: ORDER_ID,
      orderNumber: 'ORD-2787',
      returnCaseId: CASE_ID,
      returnReference: 'RMA-7',
      salesChannelId: CHANNEL_ID,
      settledOn: '2026-12-21',
      currency: 'PLN',
      total: '22.50',
      invoiceId: 'inv-1',
      invoiceNumber: 'FV 1/2026',
      correctionId: 'kor-1',
      correctionNumber: 'KOR 1/2026',
      sellerSnapshot: SELLER,
      buyerSnapshot: {
        name: 'Buyer S.A.',
        taxId: '1234567890',
        addressLine1: 'Buyer 2',
        addressLine2: '',
        postalCode: '00-001',
        city: 'Cracow',
        country: 'PL',
      },
    });
    expect(tables.get(DebitNoteLine)!.map((l) => ({ ordinal: l.ordinal, name: l.name, amount: l.amount }))).toEqual([
      { ordinal: 1, name: 'Damages (Scratched housing), return RMA-7: Bolt', amount: '20.00' },
      { ordinal: 2, name: 'Damages (Dented), return RMA-7: Washer', amount: '2.50' },
    ]);
  });

  it('answers the note already issued for the case, drawing no second number', async () => {
    const { service, tables, next, email } = harness();
    const first = await service.issueForReturn(input());
    const again = await service.issueForReturn(input());
    expect(again).toEqual(first);
    expect(next).toHaveBeenCalledTimes(1);
    expect(tables.get(DebitNote)).toHaveLength(1);
    // Issue #3284 — the case is not settled yet, so nobody is told of the note.
    expect(email).not.toHaveBeenCalled();
  });

  it('is e-mailed only when it is asked to, once the case is settled (#3284)', async () => {
    const { service, email } = harness();
    const { returnCaseId } = input();
    await service.emailForReturn({ returnCaseId, buyerReadsReturn: true });
    expect(email).not.toHaveBeenCalled();
    const note = await service.issueForReturn(input());
    await service.emailForReturn({ returnCaseId, buyerReadsReturn: false });
    expect(email).toHaveBeenCalledTimes(1);
    expect(email).toHaveBeenCalledWith(expect.objectContaining({ id: note.id, number: note.number, total: 22.5 }), { buyerReadsReturn: false });
  });

  it('names a note without an invoice or a correction, and a case without an RMA number', async () => {
    const { service, tables } = harness();
    await service.issueForReturn(input({ rmaNumber: null, lines: [input().lines[0]!] }));
    expect(tables.get(DebitNote)![0]).toMatchObject({
      returnReference: null,
      invoiceId: null,
      invoiceNumber: null,
      correctionId: null,
      correctionNumber: null,
    });
    expect(tables.get(DebitNoteLine)![0]!.name).toBe('Damages (Scratched housing), return: Bolt');
  });

  // Accountant's ruling of 2026-12-21 — after a refused parcel the amount is
  // damages for not taking delivery; the operator's reason stays on the case.
  it('says a refused parcel was not taken, in the document language', async () => {
    const en = harness();
    await en.service.issueForReturn(input({ deliveryRefused: true }));
    expect(en.tables.get(DebitNoteLine)![0]!.name).toBe('Damages for not taking delivery, return RMA-7: Bolt');
    const pl = harness({ language: 'pl' });
    await pl.service.issueForReturn(input({ deliveryRefused: true, rmaNumber: null }));
    expect(pl.tables.get(DebitNoteLine)![0]!.name).toBe('Odszkodowanie za nieodebranie przesyłki — zwrot: Bolt');
  });

  // Backend review of #2818 — a note retried after the customer's data was
  // erased has no reason left; its line states a generic one, never "()".
  it('names a line whose reason was erased in the generic wording, in the document language', async () => {
    const en = harness();
    await en.service.issueForReturn(input({ lines: [{ ...input().lines[0]!, reason: '' }] }));
    expect(en.tables.get(DebitNoteLine)![0]!.name).toBe('Damages (return-related), return RMA-7: Bolt');
    const pl = harness({ language: 'pl' });
    await pl.service.issueForReturn(input({ lines: [{ ...input().lines[0]!, reason: '  ' }] }));
    expect(pl.tables.get(DebitNoteLine)![0]!.name).toBe('Odszkodowanie (związane ze zwrotem towaru) — zwrot RMA-7: Bolt');
  });

  it('refuses a note with no line, or a line with no amount, writing nothing', async () => {
    for (const lines of [[], [{ ...input().lines[0]!, amount: '0.00' }]]) {
      const { service, tables, next } = harness();
      for (const call of [() => service.validateForReturn(input({ lines })), () => service.issueForReturn(input({ lines }))]) {
        const error = await call().catch((e: unknown) => e);
        expect(error).toBeInstanceOf(HttpError);
        expect(error).toMatchObject({ statusCode: 422, code: 'DEBIT_NOTE_EMPTY', details: { returnCaseId: CASE_ID } });
      }
      expect(next).not.toHaveBeenCalled();
      expect(tables.get(DebitNote)).toHaveLength(0);
    }
  });

  it('refuses before any money moves when the seller has no company data', async () => {
    const missing = new HttpError(422, 'INVOICE_SELLER_DATA_MISSING', 'Seller data missing.');
    const { service, tables } = harness({
      seller: async () => {
        throw missing;
      },
    });
    await expect(service.validateForReturn(input())).rejects.toBe(missing);
    expect(tables.get(DebitNote)).toHaveLength(0);
  });

  it('validates nothing more for a case whose note is already issued with the same amounts', async () => {
    let sellerReads = 0;
    const { service } = harness({
      seller: async () => {
        sellerReads += 1;
        return SELLER;
      },
    });
    await service.issueForReturn(input());
    const before = sellerReads;
    await service.validateForReturn(input());
    expect(sellerReads).toBe(before);
  });

  // Issue #2903 — a settlement retried after a failed commit, with other
  // damages, would get back the note of the first attempt. The amounts are
  // compared: the same answer the note already issued, another is refused
  // under its own code, naming what the note states.
  describe('a note already issued for the case (#2903)', () => {
    const [bolt, washer] = input().lines as [DebitNoteInput['lines'][number], DebitNoteInput['lines'][number]];

    it('accepts the same amounts, in any line order and written either way, and answers the same note', async () => {
      const { service, tables, next } = harness();
      const first = await service.issueForReturn(input());
      const same = input({ lines: [{ ...washer, amount: '2.5' }, { ...bolt, reason: 'Another wording' }] });
      await expect(service.validateForReturn(same)).resolves.toBeUndefined();
      expect(await service.issueForReturn(same)).toEqual(first);
      expect(next).toHaveBeenCalledTimes(1);
      expect(tables.get(DebitNote)).toHaveLength(1);
    });

    const named = 'Bolt: 20.00 PLN; Washer: 2.50 PLN';
    for (const [label, lines, lineAmounts] of [
      ['a different amount on a line', [{ ...bolt, amount: '15.00' }, washer], named],
      // A line the input no longer has is named by the text the note states.
      ['a line fewer', [bolt], 'Bolt: 20.00 PLN; Damages (Dented), return RMA-7: Washer: 2.50 PLN'],
      ['a line more', [bolt, washer, { ...washer, orderItemId: '11111111-0000-4000-8000-0000000000c1', productName: 'Nut' }], named],
      ['the same total over other lines', [{ ...bolt, amount: '21.00' }, { ...washer, amount: '1.50' }], named],
    ] as const) {
      it(`refuses ${label} with DEBIT_NOTE_AMOUNT_CHANGED, naming the note's number, total and line amounts, and issues nothing`, async () => {
        const { service, tables, next } = harness();
        const first = await service.issueForReturn(input());
        const changed = input({ lines: [...lines] });
        const requestedTotal = lines.reduce((sum, l) => sum + Number(l.amount), 0).toFixed(2);
        for (const call of [() => service.validateForReturn(changed), () => service.issueForReturn(changed)]) {
          const error = await call().catch((e: unknown) => e);
          expect(error).toBeInstanceOf(HttpError);
          expect(error).toMatchObject({
            statusCode: 422,
            code: 'DEBIT_NOTE_AMOUNT_CHANGED',
            details: {
              returnCaseId: CASE_ID,
              debitNoteId: first.id,
              number: 'NK 1/DEFAULT/2026',
              currency: 'PLN',
              total: '22.50',
              lineAmounts,
              lines: [
                { orderItemId: bolt.orderItemId, amount: '20.00' },
                { orderItemId: washer.orderItemId, amount: '2.50' },
              ],
              requestedTotal,
              requestedLines: lines.map((l) => ({ orderItemId: l.orderItemId, amount: Number(l.amount).toFixed(2) })),
            },
          });
        }
        expect(next).toHaveBeenCalledTimes(1);
        expect(tables.get(DebitNote)).toHaveLength(1);
        expect(tables.get(DebitNoteLine)!.map((l) => l.amount)).toEqual(['20.00', '2.50']);
      });
    }
  });

  // Review of #2932 — a settlement withholding no damages asks whether the
  // case has a note: one issued by an earlier attempt refuses it.
  describe('a settlement withholding no damages (#2903)', () => {
    it('answers nothing for a case with no note, reading nothing else', async () => {
      let sellerReads = 0;
      const { service, tables } = harness({
        seller: async () => {
          sellerReads += 1;
          return SELLER;
        },
      });
      await expect(service.validateNoNoteForReturn(CASE_ID)).resolves.toBeUndefined();
      expect(sellerReads).toBe(0);
      expect(tables.get(DebitNote)).toHaveLength(0);
    });

    it('refuses a case whose note is issued with DEBIT_NOTE_AMOUNT_CHANGED, asking for 0.00 on no line', async () => {
      const { service, tables, next } = harness();
      const first = await service.issueForReturn(input());
      const error = await service.validateNoNoteForReturn(CASE_ID).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(HttpError);
      expect(error).toMatchObject({
        statusCode: 422,
        code: 'DEBIT_NOTE_AMOUNT_CHANGED',
        details: {
          returnCaseId: CASE_ID,
          debitNoteId: first.id,
          number: 'NK 1/DEFAULT/2026',
          currency: 'PLN',
          total: '22.50',
          // No input names the products: each line by the text the note states.
          lineAmounts: 'Damages (Scratched housing), return RMA-7: Bolt: 20.00 PLN; Damages (Dented), return RMA-7: Washer: 2.50 PLN',
          lines: [
            { orderItemId: input().lines[0]!.orderItemId, amount: '20.00' },
            { orderItemId: input().lines[1]!.orderItemId, amount: '2.50' },
          ],
          requestedTotal: '0.00',
          requestedLines: [],
        },
      });
      expect(next).toHaveBeenCalledTimes(1);
      expect(tables.get(DebitNote)).toHaveLength(1);
    });

    it('leaves a first issue with no line refused as DEBIT_NOTE_EMPTY', async () => {
      const { service } = harness();
      await expect(service.validateForReturn(input({ lines: [] }))).rejects.toMatchObject({ code: 'DEBIT_NOTE_EMPTY' });
    });
  });

  // Issue #3389 — the pair of languages of the invoice the note refers to.
  describe('in two languages (#3389)', () => {
    const boltId = input().lines[0]!.orderItemId;
    const one = (over: Partial<DebitNoteInput['lines'][number]> = {}) => input({ lines: [{ ...input().lines[0]!, ...over }] });
    const item = (over: Record<string, unknown> = {}) => ({ id: boltId, productSnapshot: { name: 'Bolt' }, ...over });
    const billed = (over: Record<string, unknown> = {}) => ({
      invoiceId: 'inv-1',
      orderItemId: boltId,
      lineKind: 'goods',
      quantity: '1.000',
      name: 'Primary bolt',
      secondaryName: 'Billed bolt',
      ...over,
    });
    const invoice = (over: Record<string, unknown> = {}) => ({
      id: 'inv-1',
      orderId: ORDER_ID,
      kind: 'invoice',
      number: 'FV 1/2026',
      primaryLanguage: 'pl-PL',
      secondaryLanguage: 'en-US',
      ...over,
    });
    const orderLanguages = { primary: 'pl-PL', secondary: 'de-DE' };

    it('takes the languages and the names from the VAT invoice, never from the order', async () => {
      const { service, tables } = harness({
        language: null,
        languages: orderLanguages,
        invoices: [invoice()],
        invoiceLines: [billed({ lineKind: 'retained', name: 'A sentence' }), billed()],
        items: [item({ productNames: { 'pl-PL': 'Changed' } })],
      });
      await service.issueForReturn(one({ reason: '' }));
      expect(tables.get(DebitNote)![0]).toMatchObject({ primaryLanguage: 'pl-PL', secondaryLanguage: 'en-US' });
      expect(tables.get(DebitNoteLine)![0]).toMatchObject({
        name: 'Odszkodowanie (związane ze zwrotem towaru) — zwrot RMA-7: Primary bolt',
        secondaryName: 'Damages (return-related), return RMA-7: Billed bolt',
      });
    });

    it('before the first invoice, takes the languages the invoice would have, and the names the order kept', async () => {
      const { service, tables } = harness({
        language: null,
        languages: { primary: 'pl-PL', secondary: 'en-US' },
        items: [item({ productNames: { 'pl-PL': 'Primary bolt', 'en-US': 'Bolt' } })],
      });
      await service.issueForReturn(one());
      expect(tables.get(DebitNote)![0]).toMatchObject({ primaryLanguage: 'pl-PL', secondaryLanguage: 'en-US' });
      expect(tables.get(DebitNoteLine)![0]).toMatchObject({
        name: 'Odszkodowanie (Scratched housing) — zwrot RMA-7: Primary bolt',
        secondaryName: 'Damages (Scratched housing), return RMA-7: Bolt',
      });
    });

    it('an order that kept no names for its languages gives its one name to both', async () => {
      const { service, tables } = harness({ language: null, languages: { primary: 'pl-PL', secondary: 'en-US' }, items: [item()] });
      await service.issueForReturn(one());
      expect(tables.get(DebitNoteLine)![0]).toMatchObject({
        name: 'Odszkodowanie (Scratched housing) — zwrot RMA-7: Bolt',
        secondaryName: 'Damages (Scratched housing), return RMA-7: Bolt',
      });
    });

    it('is in Polish only beside an invoice issued before the two languages', async () => {
      const { service, tables } = harness({
        language: null,
        languages: orderLanguages,
        invoices: [invoice({ primaryLanguage: null, secondaryLanguage: null })],
        invoiceLines: [billed({ secondaryName: null })],
      });
      await service.issueForReturn(one());
      expect(tables.get(DebitNote)![0]).toMatchObject({ primaryLanguage: null, secondaryLanguage: null });
      expect(tables.get(DebitNoteLine)![0]).toMatchObject({
        name: 'Odszkodowanie (Scratched housing) — zwrot RMA-7: Primary bolt',
        secondaryName: null,
      });
    });
  });

  it('records `debit_note.issued` with the number and ids only, and emits no event', async () => {
    const { service, recorded } = harness();
    await service.issueForReturn(input());
    expect(recorded).toEqual([
      {
        action: 'debit_note.issued',
        objectType: 'debit_note',
        after: {
          number: 'NK 1/DEFAULT/2026',
          orderId: ORDER_ID,
          returnCaseId: CASE_ID,
          salesChannelId: CHANNEL_ID,
          lineCount: 2,
        },
      },
    ]);
  });
});
