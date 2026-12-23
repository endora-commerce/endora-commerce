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
  type SupportedLanguage,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { orgInScope, withSystemScope } from '@endora-commerce/platform/tenancy';
import { DebitNote } from '../entities/debit-note.entity.js';
import { DebitNoteLine } from '../entities/debit-note-line.entity.js';
import { Invoice } from '../entities/invoice.entity.js';
import { makeIssueDebitNoteCommand } from '../commands/debit-note-issue.command.js';
import { invoicesProse, type InvoicesTranslate } from '../invoices-prose.js';
import { invoiceOwnerOrganizationId } from './invoice-owner.js';
import type { InvoiceNumberGenerator } from './invoice-number-generator.js';
import type { InvoiceCommandRunner } from './invoice-service.js';
import type { SellerSettingsResolver } from './seller-settings.js';
import { afterPosition, decodeInvoiceListCursor, encodeInvoiceListCursor, type InvoiceListPosition } from '../admin-list-cursor.js';

export interface DebitNoteServiceDeps {
  emFactory: () => EntityManager;
  /** `orders`' read model: the buyer, the channel and the order's business id. */
  orders: Pick<OrderReadPort, 'findById'> & Partial<Pick<OrderReadPort, 'findByIds'>>;
  /**
   * The module's one number generator, reached per call: it is a gated port,
   * so resolving it while this service is built would ask the gate at boot.
   */
  numbers: () => Pick<InvoiceNumberGenerator, 'next'>;
  sellerSettings: Pick<SellerSettingsResolver, 'resolve'>;
  /** Runs `debit_note.issued`; the bus records its one entry. */
  commandBus: InvoiceCommandRunner;
  /**
   * The language the lines are named in — the document's,
   * `INVOICE_RENDER_LANGUAGE` — and this module's bundle. Without a
   * translator, English.
   */
  lineProse?: { readonly translate?: InvoicesTranslate | undefined; readonly language?: SupportedLanguage };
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
 * again the service answers the note already issued (D-91).
 */
export class DebitNoteService implements DebitNotePort {
  constructor(private readonly deps: DebitNoteServiceDeps) {}

  async validateForReturn(input: DebitNoteInput): Promise<void> {
    const em = this.deps.emFactory();
    if (await em.findOne(DebitNote, { returnCaseId: input.returnCaseId })) return;
    await this.#prepare(input);
  }

  async issueForReturn(input: DebitNoteInput): Promise<DebitNoteResult> {
    const em = this.deps.emFactory();
    const already = await em.findOne(DebitNote, { returnCaseId: input.returnCaseId });
    if (already) return { id: already.id, number: already.number };

    const { order, seller, total, lines } = await this.#prepare(input);
    const invoice = await em.findOne(Invoice, { orderId: input.orderId, kind: 'invoice' });
    const correction = await em.findOne(Invoice, { correctionIdempotencyKey: input.returnCaseId, kind: 'correction' });
    const language = this.deps.lineProse?.language ?? 'en';
    const translate = this.deps.lineProse?.translate;
    const rma = input.rmaNumber;
    const names: string[] = [];
    for (const line of lines) {
      const key = input.deliveryRefused
        ? rma
          ? 'debitNote.lineDeliveryRefused'
          : 'debitNote.lineDeliveryRefusedUnreferenced'
        : rma
          ? 'debitNote.line'
          : 'debitNote.lineUnreferenced';
      // A reason erased with the customer's data before a retry: the generic wording.
      const reason = line.reason.trim() === '' ? await invoicesProse(translate, 'debitNote.reasonGeneric', language, {}) : line.reason;
      // The column's width.
      names.push(
        (await invoicesProse(translate, key, language, { reason, product: line.productName, ...(rma ? { rma } : {}) })).slice(0, 512),
      );
    }

    const debitNoteId = randomUUID();
    const issuedAt = new Date();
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
      const number = await this.deps.numbers().next(tx, 'debit_note', order.salesChannelId, issuedAt);
      const note = tx.create(DebitNote, {
        id: debitNoteId,
        number,
        orderId: input.orderId,
        orderNumber: order.businessId ?? null,
        returnCaseId: input.returnCaseId,
        returnReference: rma,
        salesChannelId: order.salesChannelId ?? null,
        issuedAt,
        settledOn: input.settledOn,
        currency: input.currency,
        total,
        sellerSnapshot: seller,
        buyerSnapshot: buyer,
        invoiceId: invoice?.id ?? null,
        invoiceNumber: invoice?.number ?? null,
        correctionId: correction?.id ?? null,
        correctionNumber: correction?.number ?? null,
      });
      await tx.persist(note).flush();
      lines.forEach((line, i) => {
        tx.create(DebitNoteLine, {
          debitNoteId: note.id,
          ordinal: i + 1,
          orderItemId: line.orderItemId,
          name: names[i]!,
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
    const lines = await em.find(DebitNoteLine, { debitNoteId: note.id }, { orderBy: { ordinal: 'asc' } });
    return {
      id: note.id,
      number: note.number,
      orderId: note.orderId,
      orderBusinessId: note.orderNumber ?? null,
      returnCaseId: note.returnCaseId,
      returnReference: note.returnReference ?? null,
      salesChannelId: note.salesChannelId ?? null,
      issuedAt: note.issuedAt.toISOString(),
      settledOn: note.settledOn,
      currency: note.currency,
      total: Number(note.total),
      invoiceId: note.invoiceId ?? null,
      invoiceNumber: note.invoiceNumber ?? null,
      correctionId: note.correctionId ?? null,
      correctionNumber: note.correctionNumber ?? null,
      seller: note.sellerSnapshot,
      buyer: note.buyerSnapshot,
      lines: lines.map((l) => ({ ordinal: l.ordinal, orderItemId: l.orderItemId ?? null, name: l.name, amount: Number(l.amount) })),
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
    currency: note.currency,
    total: Number(note.total),
  };
}

function notFound(): HttpError {
  return new HttpError(404, ERROR_CODES.NOT_FOUND, 'Debit note not found.');
}

