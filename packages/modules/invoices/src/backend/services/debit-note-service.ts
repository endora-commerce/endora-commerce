import { randomUUID } from 'crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  compareDecimals,
  isUuidShape,
  moneySum,
  roundHalfUp,
  type AdminDebitNoteListItem,
  type AdminDebitNoteListResponse,
  type DebitNote as DebitNoteRecord,
  type DebitNoteInput,
  type DebitNotePort,
  type DebitNoteResult,
  type OrderReadPort,
  type TranslationLanguage,
  documentDayOf,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { orgInScope, withSystemScope } from '@endora-commerce/platform/tenancy';
import { DebitNote } from '../entities/debit-note.entity.js';
import { DebitNoteLine } from '../entities/debit-note-line.entity.js';
import { Invoice } from '../entities/invoice.entity.js';
import { InvoiceLine } from '../entities/invoice-line.entity.js';
import { labelsAtIssue, type StoredInvoiceLabels } from '../document/issued-labels.js';
import { INVOICE_RENDER_LANGUAGE } from '../document/invoice-document-type.js';
import { makeIssueDebitNoteCommand } from '../commands/debit-note-issue.command.js';
import { DEBIT_NOTE_LABEL_KEYS } from '../pdf-components/debit-note-pdf.js';
import { invoicesProse, type InvoicesTranslate } from '../invoices-prose.js';
import {
  isGoodsLine,
  languagePair,
  orderItemName,
  proseLanguages,
  secondText,
  storedLanguages,
  type InvoiceLanguages,
  type InvoiceLanguagesResolver,
  type NamePair,
} from './invoice-languages.js';
import { momentOfIssue, type DocumentTimeZoneResolver } from './document-day.js';
import { invoiceOwnerOrganizationId } from './invoice-owner.js';
import type { InvoiceNumberGenerator } from './invoice-number-generator.js';
import type { InvoiceCommandRunner } from './invoice-service.js';
import type { SellerSettingsResolver } from './seller-settings.js';
import { afterPosition, decodeInvoiceListCursor, encodeInvoiceListCursor, type InvoiceListPosition } from '../admin-list-cursor.js';

export interface DebitNoteServiceDeps {
  emFactory: () => EntityManager;
  /** `orders`' read model: the buyer, the channel, the order's business id and its lines' names. */
  orders: Pick<OrderReadPort, 'findById' | 'listItems'> & Partial<Pick<OrderReadPort, 'findByIds'>>;
  /**
   * The module's one number generator, reached per call: it is a gated port,
   * so resolving it while this service is built would ask the gate at boot.
   */
  numbers: () => Pick<InvoiceNumberGenerator, 'next'>;
  sellerSettings: Pick<SellerSettingsResolver, 'resolve'>;
  /** Runs `debit_note.issued`; the bus records its one entry. */
  commandBus: InvoiceCommandRunner;
  /**
   * This module's bundle, which the lines are named from in the note's
   * languages. `language` replaces the primary one. Without a translator, English.
   */
  lineProse?: { readonly translate?: InvoicesTranslate | undefined; readonly language?: TranslationLanguage };
  /**
   * Issue #3389 — the languages of a note whose order has no VAT invoice yet. The composition
   * always supplies it; without it (a unit test) such a note is in Polish.
   */
  languages?: InvoiceLanguagesResolver;
  /** Issue #3424 — the zone the note's day is read in. Without it, the shipped default. */
  timeZone?: DocumentTimeZoneResolver;
  /** Issue #3284 — sends the buyer's e-mail; fails when it is worth another attempt (issue #3513). */
  email?: (note: DebitNoteRecord, to: { buyerReadsReturn: boolean }) => Promise<void>;
}

/**
 * DebitNoteService — issue #2787 (PR 3). Issues and reads the debit notes
 * ("nota księgowa (obciążeniowa)") damages withheld on returns are documented
 * by, and is `invoices`' `debitNotePort`.
 *
 * Damages, or a contractual penalty, are outside VAT: the correction credits
 * the goods in full and this note documents the amount, settled by set-off
 * against the refund. It is not an invoice: it has its own number series
 * (`debit_note`), it is issued whether or not the order has a VAT invoice
 * yet, and it emits no event (ruling Q-6) — nothing downstream of invoices,
 * a ledger or e-invoicing, may take it for one.
 *
 * One note per return case: the case id is the idempotency key, and asked
 * again the service answers the note already issued (D-91) — when its
 * amounts are the ones asked for. Other amounts are refused with
 * `DEBIT_NOTE_AMOUNT_CHANGED` (issue #2903): a settlement retried after a
 * failed commit must not settle with damages the note does not state.
 */
export class DebitNoteService implements DebitNotePort {
  constructor(private readonly deps: DebitNoteServiceDeps) {}

  async validateNoNoteForReturn(returnCaseId: string): Promise<void> {
    await this.#issuedWithSameAmounts({ returnCaseId, lines: [] });
  }

  async validateForReturn(input: DebitNoteInput): Promise<void> {
    if (await this.#issuedWithSameAmounts(input)) return;
    await this.#prepare(input);
  }

  async issueForReturn(input: DebitNoteInput): Promise<DebitNoteResult> {
    const already = await this.#issuedWithSameAmounts(input);
    if (already) return { id: already.id, number: already.number };
    const em = this.deps.emFactory();

    const { order, seller, total, lines } = await this.#prepare(input);
    const invoice = await em.findOne(Invoice, { orderId: input.orderId, kind: 'invoice' });
    const correction = await em.findOne(Invoice, { correctionIdempotencyKey: input.returnCaseId, kind: 'correction' });
    const languages = invoice
      ? storedLanguages(invoice)
      : ((await this.deps.languages?.forOrder(order)) ?? languagePair(INVOICE_RENDER_LANGUAGE, null));
    const products = await this.#productNames(em, invoice, input.orderId, languages, lines);
    const prose = proseLanguages(languages);
    const channel = order.salesChannelId ?? null;
    const names = await this.#lineNames(input, lines, this.deps.lineProse?.language ?? prose.primary, products.map((p) => p.primary), channel);
    const secondNames =
      prose.secondary === null
        ? null
        : await this.#lineNames(input, lines, prose.secondary, products.map((p) => p.secondary ?? p.primary), channel);

    const issuedLabels = await labelsAtIssue(this.deps.lineProse?.translate, prose, DEBIT_NOTE_LABEL_KEYS, { channel });

    const debitNoteId = randomUUID();
    const { issuedAt, issuedOn } = await momentOfIssue(this.deps.timeZone, order.salesChannelId);
    const buyer = {
      name: order.billingAddress.companyName ?? order.billingAddress.recipientName,
      taxId: order.billingAddress.taxId ?? '',
      addressLine1: order.billingAddress.street,
      addressLine2: '',
      postalCode: order.billingAddress.postalCode,
      city: order.billingAddress.city,
      country: order.billingAddress.country,
    };
    const write = async (tx: EntityManager): Promise<DebitNote> => {
      const number = await this.deps.numbers().next(tx, 'debit_note', order.salesChannelId, issuedOn);
      const note = tx.create(DebitNote, {
        id: debitNoteId,
        number,
        orderId: input.orderId,
        orderNumber: order.businessId ?? null,
        returnCaseId: input.returnCaseId,
        returnReference: input.rmaNumber,
        salesChannelId: order.salesChannelId ?? null,
        issuedAt,
        issuedOn,
        settledOn: input.settledOn,
        currency: input.currency,
        total,
        sellerSnapshot: seller,
        buyerSnapshot: buyer,
        invoiceId: invoice?.id ?? null,
        invoiceNumber: invoice?.number ?? null,
        correctionId: correction?.id ?? null,
        correctionNumber: correction?.number ?? null,
        primaryLanguage: invoice ? (invoice.primaryLanguage ?? null) : this.deps.languages ? languages.primary : null,
        secondaryLanguage: languages.secondary,
        issuedLabels,
      });
      await tx.persist(note).flush();
      lines.forEach((line, i) => {
        tx.create(DebitNoteLine, {
          debitNoteId: note.id,
          ordinal: i + 1,
          orderItemId: line.orderItemId,
          name: names[i]!,
          secondaryName: secondText(names[i]!, secondNames?.[i]),
          amount: line.amount,
        });
      });
      await tx.flush();
      return note;
    };
    const note = await this.deps.commandBus.run(
      makeIssueDebitNoteCommand(
        {
          debitNoteId,
          orderId: input.orderId,
          returnCaseId: input.returnCaseId,
          salesChannelId: order.salesChannelId ?? null,
          lineCount: lines.length,
        },
        write,
      ),
    );
    return { id: note.id, number: note.number };
  }

  async emailForReturn({ returnCaseId, buyerReadsReturn }: Parameters<DebitNotePort['emailForReturn']>[0]): Promise<void> {
    if (!this.deps.email) return;
    const note = await this.deps.emFactory().findOne(DebitNote, { returnCaseId });
    if (note) await this.deps.email(await this.#record(note), { buyerReadsReturn });
  }

  /**
   * Issue #3389 — the products' names in the note's languages, as the VAT invoice names them; without
   * one, or for a line it does not carry, as the order kept them. Never today's product name.
   */
  async #productNames(
    em: EntityManager,
    invoice: Invoice | null,
    orderId: string,
    languages: InvoiceLanguages,
    lines: DebitNoteInput['lines'],
  ): Promise<NamePair[]> {
    const invoiced = invoice ? (await em.find(InvoiceLine, { invoiceId: invoice.id })).filter(isGoodsLine) : [];
    const billedOf = (orderItemId: string) => invoiced.find((l) => l.orderItemId === orderItemId);
    const items = lines.every((l) => billedOf(l.orderItemId)) ? [] : await this.deps.orders.listItems(orderId);
    return lines.map((line) => {
      const billed = billedOf(line.orderItemId);
      if (billed) return { primary: billed.name, secondary: billed.secondaryName ?? null };
      const item = items.find((i) => i.id === line.orderItemId);
      return item ? orderItemName(item, line.productName, languages) : { primary: line.productName, secondary: null };
    });
  }

  /** The lines' texts in one language, each naming its product. */
  async #lineNames(
    input: DebitNoteInput,
    lines: DebitNoteInput['lines'],
    language: TranslationLanguage,
    products: readonly string[],
    channel: string | null,
  ): Promise<string[]> {
    const translate = this.deps.lineProse?.translate;
    const rma = input.rmaNumber;
    const key = input.deliveryRefused
      ? rma
        ? 'debitNote.lineDeliveryRefused'
        : 'debitNote.lineDeliveryRefusedUnreferenced'
      : rma
        ? 'debitNote.line'
        : 'debitNote.lineUnreferenced';
    const names: string[] = [];
    for (const [i, line] of lines.entries()) {
      // A reason erased with the customer's data before a retry: the generic wording.
      const reason = line.reason.trim() === '' ? await invoicesProse(translate, 'debitNote.reasonGeneric', language, {}, { channel }) : line.reason;
      const text = await invoicesProse(translate, key, language, { reason, product: products[i]!, ...(rma ? { rma } : {}) }, { channel });
      // The column's width.
      names.push(text.slice(0, 512));
    }
    return names;
  }

  /**
   * Issue #2903 — the note already issued for the case, or `null`. Its line
   * amounts, by order line, and its total must be the input's: a retry with
   * the same damages is answered with it, other damages are refused, so no
   * settlement stores damages its note does not state. No lines asks for no
   * note at all: any issued note is then refused.
   */
  async #issuedWithSameAmounts(input: Pick<DebitNoteInput, 'returnCaseId' | 'lines'>): Promise<DebitNote | null> {
    const em = this.deps.emFactory();
    const note = await em.findOne(DebitNote, { returnCaseId: input.returnCaseId });
    if (!note) return null;
    const stored = (await em.find(DebitNoteLine, { debitNoteId: note.id }, { orderBy: { ordinal: 'asc' } })).sort(
      (a, b) => a.ordinal - b.ordinal,
    );
    const issued = stored.map((l) => ({ orderItemId: l.orderItemId ?? null, amount: roundHalfUp(l.amount) }));
    const names = stored.map((l) => l.name);
    const requested = input.lines.map((l) => ({ orderItemId: l.orderItemId, amount: roundHalfUp(l.amount) }));
    const requestedTotal = moneySum(requested.map((l) => l.amount));
    if (sameAmounts(issued, requested) && compareDecimals(note.total, requestedTotal) === 0) return note;
    // The sentence names each line by its product, as the operator settles
    // it; a line the input no longer has, by the text the note states.
    const productOf = new Map(input.lines.map((l) => [l.orderItemId, l.productName]));
    const lineAmounts = issued
      .map((l, i) => `${(l.orderItemId && productOf.get(l.orderItemId)) || names[i]}: ${l.amount} ${note.currency}`)
      .join('; ');
    const total = roundHalfUp(note.total);
    throw new HttpError(
      422,
      ERROR_CODES.DEBIT_NOTE_AMOUNT_CHANGED,
      `Debit note ${note.number} was already issued for this return for ${total} ${note.currency} (${lineAmounts}), ` +
        'so a note for other amounts cannot be issued. Settle the return with these damages on each line. Nothing was issued.',
      {
        returnCaseId: input.returnCaseId,
        debitNoteId: note.id,
        number: note.number,
        currency: note.currency,
        total,
        lineAmounts,
        lines: issued,
        requestedTotal,
        requestedLines: requested,
      },
    );
  }

  /**
   * Every refusal, before a number is drawn: a note with no line or no
   * amount, an order that cannot be read, a seller with no company data.
   */
  async #prepare(input: DebitNoteInput) {
    const lines = input.lines.map((l) => ({ ...l, amount: roundHalfUp(l.amount) }));
    if (lines.length === 0 || lines.some((l) => compareDecimals(l.amount, 0) <= 0)) {
      throw new HttpError(
        422,
        ERROR_CODES.DEBIT_NOTE_EMPTY,
        'The debit note has no line with an amount, so nothing was issued.',
        { returnCaseId: input.returnCaseId },
      );
    }
    const order = await this.deps.orders.findById(input.orderId);
    if (!order) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Order not found.');
    const seller = await this.deps.sellerSettings.resolve(order.salesChannelId);
    return { order, seller, lines, total: moneySum(lines.map((l) => l.amount)) };
  }

  /** The labels the note was issued with; `null` for one that stores none (issue #3389). */
  async issuedLabels(debitNoteId: string): Promise<StoredInvoiceLabels | null> {
    if (!isUuidShape(debitNoteId)) return null;
    const note = await this.deps.emFactory().findOne(DebitNote, { id: debitNoteId }, { fields: ['issuedLabels'] });
    return note?.issuedLabels ?? null;
  }

  /**
   * `GET /api/v1/admin/debit-notes`: newest first, a page at a time, of the
   * notes whose order is within the caller's reach — by the Organization the
   * order bills, as an invoice.
   */
  async list(query: {
    orderId?: string | undefined;
    returnCaseId?: string | undefined;
    cursor?: string | undefined;
    limit?: number | undefined;
  }): Promise<AdminDebitNoteListResponse> {
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
    const after = query.cursor ? decodeInvoiceListCursor(query.cursor) : null;
    const where: Record<string, unknown> = {};
    if (query.orderId) where['orderId'] = query.orderId;
    if (query.returnCaseId) where['returnCaseId'] = query.returnCaseId;
    const em = this.deps.emFactory();
    const batch = limit + 1;
    const visible: DebitNote[] = [];
    let position: InvoiceListPosition | null = after;
    for (;;) {
      const rows: DebitNote[] = await em.find(DebitNote, position ? { $and: [where, afterPosition(position)] } : where, {
        orderBy: { issuedAt: 'desc', id: 'desc' },
        limit: batch,
      });
      visible.push(...(await this.#inReach(rows)));
      const last = rows[rows.length - 1];
      if (visible.length > limit || rows.length < batch || !last) break;
      position = { issuedAt: last.issuedAt, id: last.id };
    }
    const page = visible.slice(0, limit);
    const hasMore = visible.length > limit;
    const end = page[page.length - 1];
    return {
      data: page.map(listItem),
      pagination: {
        cursor: hasMore && end ? encodeInvoiceListCursor({ issuedAt: end.issuedAt, id: end.id }) : null,
        hasMore,
        limit,
      },
    };
  }

  /** `GET /api/v1/admin/debit-notes/:id`: the note as issued; 404 out of reach. */
  async get(id: string): Promise<DebitNoteRecord> {
    if (!isUuidShape(id)) throw notFound();
    const em = this.deps.emFactory();
    const note = await em.findOne(DebitNote, { id });
    if (!note || (await this.#inReach([note])).length === 0) throw notFound();
    return this.#record(note);
  }

  /** A note of `orderId`, for a buyer whose reach of that order the caller has decided (issue #3284). */
  async getOfOrder(orderId: string, id: string): Promise<DebitNoteRecord> {
    if (!isUuidShape(id) || !isUuidShape(orderId)) throw notFound();
    const note = await this.deps.emFactory().findOne(DebitNote, { id, orderId });
    if (!note) throw notFound();
    return this.#record(note);
  }

  async #record(note: DebitNote): Promise<DebitNoteRecord> {
    const lines = await this.deps.emFactory().find(DebitNoteLine, { debitNoteId: note.id }, { orderBy: { ordinal: 'asc' } });
    return {
      id: note.id,
      number: note.number,
      orderId: note.orderId,
      orderBusinessId: note.orderNumber ?? null,
      returnCaseId: note.returnCaseId,
      returnReference: note.returnReference ?? null,
      salesChannelId: note.salesChannelId ?? null,
      issuedAt: note.issuedAt.toISOString(),
      issuedOn: documentDayOf(note),
      settledOn: note.settledOn,
      primaryLanguage: note.primaryLanguage ?? null,
      secondaryLanguage: note.secondaryLanguage ?? null,
      currency: note.currency,
      total: Number(note.total),
      invoiceId: note.invoiceId ?? null,
      invoiceNumber: note.invoiceNumber ?? null,
      correctionId: note.correctionId ?? null,
      correctionNumber: note.correctionNumber ?? null,
      seller: note.sellerSnapshot,
      buyer: note.buyerSnapshot,
      lines: lines.map((l) => ({
        ordinal: l.ordinal,
        orderItemId: l.orderItemId ?? null,
        name: l.name,
        secondaryName: l.secondaryName ?? null,
        amount: Number(l.amount),
      })),
    };
  }

  /**
   * The notes of `rows` within the ambient tenant scope, in order. A note
   * follows its order: it belongs to the Organization the order bills (its
   * payer, else its buyer), read under a system scope, then held to the reach.
   */
  async #inReach(rows: readonly DebitNote[]): Promise<DebitNote[]> {
    if (rows.length === 0) return [];
    const orderIds = [...new Set(rows.map((r) => r.orderId))];
    const findByIds = this.deps.orders.findByIds;
    const orders = findByIds
      ? await withSystemScope('invoices: the Organization a debit note bills', () => findByIds.call(this.deps.orders, orderIds))
      : [];
    const byId = new Map(orders.map((o) => [o.id, o]));
    const owners = rows.map((r) => invoiceOwnerOrganizationId({}, byId.get(r.orderId) ?? null));
    const inScope = await Promise.all(owners.map((owner) => (owner ? orgInScope(owner) : Promise.resolve(false))));
    return rows.filter((_, i) => inScope[i]);
  }
}

function listItem(note: DebitNote): AdminDebitNoteListItem {
  return {
    id: note.id,
    number: note.number,
    orderId: note.orderId,
    orderBusinessId: note.orderNumber ?? null,
    returnCaseId: note.returnCaseId,
    returnReference: note.returnReference ?? null,
    issuedAt: note.issuedAt.toISOString(),
    issuedOn: documentDayOf(note),
    currency: note.currency,
    total: Number(note.total),
  };
}

/**
 * Whether two sets of note lines carry the same amount on the same order
 * line, in any order. A stored line whose order line is no longer known
 * matches nothing, so such a note is never taken for the input.
 */
function sameAmounts(
  issued: ReadonlyArray<{ orderItemId: string | null; amount: string }>,
  requested: ReadonlyArray<{ orderItemId: string; amount: string }>,
): boolean {
  if (issued.length !== requested.length) return false;
  const remaining = [...requested];
  for (const line of issued) {
    const at = remaining.findIndex((r) => r.orderItemId === line.orderItemId && compareDecimals(r.amount, line.amount) === 0);
    if (at < 0) return false;
    remaining.splice(at, 1);
  }
  return true;
}

function notFound(): HttpError {
  return new HttpError(404, ERROR_CODES.NOT_FOUND, 'Debit note not found.');
}

