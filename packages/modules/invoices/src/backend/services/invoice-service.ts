import { randomUUID } from 'crypto';
import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import {
  ERROR_CODES,
  compareDecimals,
  lineAmountHalfUp,
  moneyDifference,
  quotientHalfUp,
  roundHalfUp,
  type InvoiceDetail,
  type InvoiceKind,
  type IssuedInvoiceCorrections,
  type OrderPriceReduction,
  type PendingCorrectiveInvoices,
  type OrderItemRecord,
  type UnfinishedSettlement,
  type OrderReadPort,
  type OrderRefundedCharges,
  type OrderReturnRefund,
  type OrderReturnedQuantity,
  type SupportedLanguage,
  type TranslationLanguage,
  isUuidShape,
} from '@endora-commerce/contracts';
import { Invoice } from '../entities/invoice.entity.js';
import { InvoiceDeferredIssue } from '../entities/invoice-deferred-issue.entity.js';
import { InvoiceLine } from '../entities/invoice-line.entity.js';
import { orgInScope } from '@endora-commerce/platform/tenancy';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import { refuseDuplicateInvoiceNumber } from './duplicate-number-refusal.js';
import { isProformaPlaceholder, proformaAlreadyIssued } from './proforma.js';
import type { InvoiceNumberGenerator } from './invoice-number-generator.js';
import type { SellerSettingsResolver } from './seller-settings.js';
import { buildInvoiceLines, readModelVatSummary, type RawOrderLine } from './invoice-line-builder.js';
import { correctionWordingOf, reductionAmountOf } from './correction-direction.js';
import { invoicePaidPosition } from './invoice-paid.js';
import { keptDiscount, keptOrderLines, priceAdjustmentLines } from './kept-quantities.js';
import type { OrderReturnsLock } from './order-returns-lock.js';
import { invoicesProse, invoicesProseTable, type InvoicesTranslate } from '../invoices-prose.js';
import {
  languagePair,
  orderItemName,
  orderItemUnit,
  paymentMethodName,
  proseLanguages,
  secondText,
  type InvoiceLanguagesResolver,
  type NamePair,
} from './invoice-languages.js';
import { INVOICE_RENDER_LANGUAGE } from '../document/invoice-document-type.js';
import { labelsAtIssue, type StoredInvoiceLabels } from '../document/issued-labels.js';
import {
  shouldHoldForVendorNumber,
  type LedgerNumberingLookup,
} from './vendor-number-hold.js';
import { makeIssueInvoiceCommand } from '../commands/invoice-issue.commands.js';

/** The greater of two decimals, as the first one's text when they are equal. */
function maxDecimal(a: string, b: string): string {
  return compareDecimals(a, b) >= 0 ? a : b;
}

export interface IssueInvoiceOptions {
  saleDate?: string;
  paymentDueDate?: string;
  issuedBy?: string;
  /**
   * Issue #2602 — the language the admin is answered in, any enabled one: a
   * refused duplicate number names the channel holding it in this language.
   */
  language?: string;
}

/**
 * What was captured for an order and what was refunded from it, each summed
 * over the captured payment attempts as a two-place decimal — or `null` when no
 * attempt was captured, or the `payments` module is absent and nothing can say
 * (issue #417, review of PR #423).
 */
export interface CapturedPaymentsLookup {
  capturedFor(orderId: string): Promise<{ captured: string; refunded: string } | null>;
}

/**
 * What the order's settled return cases refunded (issue #428), and what of the
 * order came back with them (issue #435) — empty lists when the `returns`
 * module is absent and nothing can say.
 */
export interface ReturnRefundsLookup {
  refundsFor(orderId: string): Promise<OrderReturnRefund[]>;
  returnedQuantitiesFor(orderId: string): Promise<OrderReturnedQuantity[]>;
  /**
   * What those cases refunded of the order's delivery and surcharge (issue
   * #876) — `0.00` each when `returns` is absent and nothing can say.
   */
  refundedChargesFor(orderId: string): Promise<OrderRefundedCharges>;
  /**
   * The complaint money of each order line (issue #1364): the complaints
   * settled with a refund or a credit, whatever state the money is in — an
   * empty list when `returns` is absent and nothing can say.
   */
  priceReductionsFor(orderId: string): Promise<OrderPriceReduction[]>;
  /**
   * Issue #2754 — issue the corrections the order's complaints wait for, right
   * after its first VAT invoice and under the order's returns lock. Nothing
   * issued nor failed when `returns` is absent.
   */
  issuePendingCorrections(orderId: string): Promise<PendingCorrectiveInvoices>;
  /**
   * Issue #2903 — a return of the order whose settlement was started and not
   * finished; `null` when there is none, or when `returns` is absent.
   */
  unfinishedSettlementFor(orderId: string): Promise<UnfinishedSettlement | null>;
  /** The zone the channel's returns count calendar days in; `UTC` when `returns` is absent. */
  returnsTimeZoneFor(salesChannelId: string): Promise<string>;
}

/** An issued invoice, and the corrections issued straight after it (issue #2754). */
export interface IssuedInvoiceOutcome {
  detail: InvoiceDetail;
  /**
   * Only for a VAT invoice; a proforma is followed by none. A failure that
   * belongs to no one case is reported with `returnCaseId: null`.
   */
  corrections?: IssuedInvoiceCorrections;
}

/**
 * What issuing runs its writes on (issue #2474, Constitution XIII): an invoice
 * and a correction are each one Command, and the bus records the one audit
 * entry (FR-035) in the transaction the document is written in.
 */
export type InvoiceCommandRunner = Pick<CommandBus, 'run'>;

/**
 * Domain-event seam (feature 059, contracts/invoices-integration.md §1).
 * Emissions are inert without a subscriber — the KSeF module (or any other
 * consumer) subscribes; removing it changes nothing here.
 */
export interface InvoiceDomainEventEmitter {
  emit(eventName: string, payload: { eventId: string; occurredAt: string } & Record<string, unknown>): void;
}

/** The names of the lines an invoice itemises beside the products, in this module's bundle. */
const INVOICE_LINE_NAME_KEYS = [
  'lines.item',
  'lines.unit.piece',
  'lines.unit.service',
  'lines.delivery',
  'lines.paymentSurcharge',
  'lines.discount',
] as const;

/**
 * Core invoice issuance + read service (feature 047, US1). Issues invoices /
 * proformas (and is reused by the corrective-invoice provider for credit
 * notes). Numbers are drawn inside the issuing transaction; lines and the
 * seller/buyer snapshot are frozen at issuance. Immutable once `ready`.
 *
 * The order and its lines are read over {@link OrderReadPort} (feature 075,
 * Phase C). They were `em.findOne(Order, …)` and `em.find(OrderItem, …)` here,
 * which is a query against another module's tables that no gate can see:
 * deactivation drops no tables, so an invoice went on being drawn from an
 * `orders` an operator had switched off. Over the port the same read answers
 * 503 `MODULE_DISABLED`, which is the binding dependency this manifest already
 * declares — issuing a legal document about an order the platform will not read
 * is worse than refusing to issue one.
 */
export class InvoiceService {
  constructor(
    private readonly emFactory: () => EntityManager,
    /** `orders`' read model. Not optional: an invoice is about an order. */
    private readonly orders: OrderReadPort,
    private readonly numbers: InvoiceNumberGenerator,
    private readonly sellerSettings: SellerSettingsResolver,
    /** Runs `invoice.issued`; the bus, not this service, records the entry. */
    private readonly commandBus: InvoiceCommandRunner,
    private readonly events?: InvoiceDomainEventEmitter,
    private readonly emailOnReady?: (invoiceId: string) => Promise<void>,
    private readonly ledgerRouting?: LedgerNumberingLookup,
    private readonly capturedPayments?: CapturedPaymentsLookup,
    private readonly returnRefunds?: ReturnRefundsLookup,
    /**
     * The language the lines an invoice itemises beside the products are named
     * in, and this module's bundle to name them from (issue #95). The name is
     * stored with the line — an issued invoice does not change — so it is
     * written at issue, in the invoice's two languages (issue #2556). `language`
     * replaces the primary one. Without a translator, English.
     */
    private readonly lineProse: {
      readonly translate?: InvoicesTranslate | undefined;
      readonly language?: SupportedLanguage;
    } = {},
    /**
     * The order's returns lock (review of PR #865, F3): issuing holds it, so an
     * invoice never reads a case a settlement has moved money for but not yet
     * recorded. The composition always supplies it; without it (a unit test's
     * fake entity manager) issuance takes no lock.
     */
    private readonly returnsLock?: OrderReturnsLock,
    /**
     * Issue #2556 — the languages the document is issued in. The composition
     * always supplies it; without it (a unit test) the document is in Polish.
     */
    private readonly languages?: InvoiceLanguagesResolver,
  ) {}

  /** Issue an invoice/proforma for an order. Idempotent per (order, kind). */
  async issue(
    orderId: string,
    kind: Exclude<InvoiceKind, 'correction' | 'wz'>,
    opts: IssueInvoiceOptions = {},
  ): Promise<InvoiceDetail> {
    return (await this.issueWithOutcome(orderId, kind, opts)).detail;
  }

  /**
   * {@link issue}, and what became of the corrections a VAT invoice is followed
   * by (issue #2754): a complaint settled with money before the order's first
   * VAT invoice is corrected straight after it, still under the order's
   * returns lock, so no settlement reads the order in between. A correction
   * that fails leaves the invoice issued; it is named in `corrections.failed`.
   *
   * Nothing after the invoice can fail its issuance (review of #2756): an error
   * of the call into `returns` as a whole — its reads, the recording of an
   * outcome, `returns` switched off in between — is reported as one failure
   * with `returnCaseId: null`, so the route still answers 201 and still sends
   * the invoice's e-mail. The cases stay waiting, and the operator issues
   * their corrections from each case.
   */
  async issueWithOutcome(
    orderId: string,
    kind: Exclude<InvoiceKind, 'correction' | 'wz'>,
    opts: IssueInvoiceOptions = {},
  ): Promise<IssuedInvoiceOutcome> {
    const run = async (): Promise<IssuedInvoiceOutcome> => {
      const detail = await this.#issue(orderId, kind, opts);
      if (kind !== 'invoice' || !this.returnRefunds) return { detail };
      return { detail, corrections: await this.#pendingCorrections(this.returnRefunds, orderId) };
    };
    if (this.returnsLock) return this.returnsLock.run(orderId, run);
    return run();
  }

  /** The corrections after a VAT invoice; whatever the call throws is reported, never rethrown. */
  async #pendingCorrections(returnRefunds: ReturnRefundsLookup, orderId: string): Promise<IssuedInvoiceCorrections> {
    try {
      return await returnRefunds.issuePendingCorrections(orderId);
    } catch (error) {
      // Not `rethrowIfModuleDisabled`: the invoice is committed and stands, so
      // even `returns` switched off in between is an outcome to report
      // (`MODULE_DISABLED`), never a 503 for a document that was issued.
      const code = error instanceof HttpError ? error.code : ERROR_CODES.INTERNAL;
      return { issued: [], failed: [{ returnCaseId: null, code }] };
    }
  }

  async #issue(
    orderId: string,
    kind: Exclude<InvoiceKind, 'correction' | 'wz'>,
    opts: IssueInvoiceOptions,
  ): Promise<InvoiceDetail> {
    const em = this.emFactory();
    const order = await this.orders.findById(orderId);
    // Feature 050 — Invoice is transitively scoped through its Order's org.
    if (!order || !(await orgInScope(order.organizationId ?? ''))) {
      throw new HttpError(404, ERROR_CODES.ORDER_NOT_FOUND, 'Order not found.');
    }

    const existing = await em.findOne(Invoice, { orderId, kind });
    if (kind === 'proforma') {
      if (order.status === 'cancelled') {
        throw new HttpError(
          409,
          ERROR_CODES.PROFORMA_ORDER_CANCELLED,
          'The order is cancelled, so no proforma can be issued for it. Nothing was issued.',
        );
      }
      if (existing && existing.status !== 'pending') throw proformaAlreadyIssued(existing.number);
    } else if (existing) {
      throw new HttpError(409, ERROR_CODES.VERSION_CONFLICT, `An ${kind} already exists for this order.`);
    }

    // Issue #2903 — a settlement that was started and not finished may have
    // refunded money no record says yet, so the invoice waits for it. Read
    // under the order's returns lock: no settlement starts in between.
    const unfinished = kind === 'invoice' ? await this.returnRefunds?.unfinishedSettlementFor(orderId) : null;
    if (unfinished) {
      throw new HttpError(
        409,
        ERROR_CODES.INVOICE_RETURN_UNFINISHED,
        `The settlement of return ${unfinished.reference} was started and not finished. Finish return ${unfinished.reference} first.`,
        { reference: unfinished.reference, returnCaseId: unfinished.returnCaseId },
      );
    }

    const seller = await this.sellerSettings.resolve(order.salesChannelId);
    const items = await this.orders.listItems(orderId);
    // A line's net is its unit price times its quantity, exactly (issue #417).
    // It is **not** the order line's `lineTotal`: placement stores that gross
    // (`unitPrice × quantity × (1 + taxRate)`), and reading it as the net taxed
    // every VAT-payer line twice — the invoice's net was the order's gross.
    // Issue #2556 — the languages are decided here and stored: a reprint, and a
    // correction, read them from the invoice.
    const languages = (await this.languages?.forOrder(order)) ?? languagePair(INVOICE_RENDER_LANGUAGE, null);
    const prose = proseLanguages(languages);
    const primaryProse = this.lineProse.language ?? prose.primary;
    const names = await invoicesProseTable(this.lineProse.translate, INVOICE_LINE_NAME_KEYS, primaryProse);
    const secondNames =
      prose.secondary === null
        ? null
        : await invoicesProseTable(this.lineProse.translate, INVOICE_LINE_NAME_KEYS, prose.secondary);
    const own = (key: (typeof INVOICE_LINE_NAME_KEYS)[number]): NamePair => ({
      primary: names[key],
      secondary: secondText(names[key], secondNames?.[key]),
    });
    /** A line's name and unit as they are stored, each in the document's languages. */
    const texts = (name: NamePair, unit: NamePair) => ({
      name: name.primary.slice(0, 512),
      unit: unit.primary.slice(0, 32),
      secondaryName: name.secondary?.slice(0, 512) ?? null,
      secondaryUnit: unit.secondary?.slice(0, 32) ?? null,
    });
    const itemName = (item: OrderItemRecord): NamePair => orderItemName(item, names['lines.item'], languages);
    const itemUnit = (item: OrderItemRecord): NamePair => orderItemUnit(item, languages) ?? own('lines.unit.piece');
    /** One of this module's sentences about a product, in both languages. */
    const about = async (key: 'lines.retainedOnReturn' | 'lines.priceReductionUnreferenced', item: OrderItemRecord): Promise<NamePair> => {
      const product = itemName(item);
      const fill = async (language: TranslationLanguage, name: string): Promise<string> =>
        (await invoicesProse(this.lineProse.translate, key, language, { product: name })).slice(0, 512);
      const primary = await fill(primaryProse, product.primary);
      if (prose.secondary === null) return { primary, secondary: null };
      return { primary, secondary: secondText(primary, await fill(prose.secondary, product.secondary ?? product.primary)) };
    };
    // Issue #2787 (accountant's ruling of 2026-12-20) — the tax point is the
    // delivery, so a VAT invoice documents the sale as delivered: every line at
    // its ordered quantity, the whole discount, the delivery and the surcharge.
    // A return settled before it is documented by the corrective invoice issued
    // straight after it (`returnCaseCommandPort`), as a complaint is (#2754).
    //
    // A proforma is a request for payment, not a VAT document: it lists only
    // what the buyer kept (issue #435, product-owner ruling of 2026-11-07) —
    // each line at its ordered quantity less what came back, a line returned in
    // full dropping out, the delivery and surcharge less what a consumer's
    // withdrawal refunded of them (issue #876), and the kept goods' share of
    // the discount (ruling Q3).
    //
    // Issue #2787 (PR 2, accountant's ruling of 2026-12-20) — the one thing a
    // VAT invoice leaves off: goods whose parcel was refused and never
    // delivered (`deliveryRefused`). No delivery, no tax point, and no
    // correction follows, so the #435 composition — the quantity, the discount
    // and the charges those cases carried back — applies to them, and to them
    // alone. Nothing withheld on them is charged: with no supply there is no
    // fee with VAT, and `returns` lets a refused parcel withhold damages only,
    // which a debit note documents (PR 3).
    const fullValue = kind === 'invoice';
    const allReturned = (await this.returnRefunds?.returnedQuantitiesFor(orderId)) ?? [];
    const returned = fullValue ? allReturned.filter((r) => r.deliveryRefused === true) : allReturned;
    const raw: RawOrderLine[] = keptOrderLines(items, returned).map(({ item: it, quantity }) => ({
      ...texts(itemName(it), itemUnit(it)),
      quantity,
      unitNetPrice: it.unitPrice,
      taxRate: it.taxRate,
      netValue: lineAmountHalfUp(it.unitPrice, quantity),
      orderItemId: it.id,
      lineKind: 'goods',
    }));
    // Issue #854 (owner ruling of 2026-11-07) — on a proforma, what a settled
    // return withheld is part of the goods' price, at the VAT rate of the line
    // it was withheld from: a `retained` line, quantity 1, naming no order
    // item, so a correction never reads it as goods.
    //
    // Issue #1364 — on a proforma, what a complaint settled with money refunded
    // or credited before it is a price reduction of the goods the buyer keeps,
    // at the same rate and with no discount, netted per order line with what a
    // return withheld: more refunded is a `price_reduction` line stored with
    // quantity 0. A VAT invoice carries neither (issues #2754, #2787): it
    // charges the goods at full value, and the corrections issued straight
    // after it credit what was refunded, leaving what was withheld charged.
    // Nor does it for a refused parcel, whose goods it leaves off (above).
    const reductions = kind === 'proforma' ? ((await this.returnRefunds?.priceReductionsFor(orderId)) ?? []) : [];
    for (const adjustment of fullValue ? [] : priceAdjustmentLines(items, returned, reductions)) {
      if (adjustment.kind === 'retained') {
        raw.push({
          ...texts(await about('lines.retainedOnReturn', adjustment.item), own('lines.unit.service')),
          quantity: 1,
          unitNetPrice: adjustment.net,
          taxRate: adjustment.item.taxRate,
          netValue: adjustment.net,
          lineKind: 'retained',
        });
        continue;
      }
      // Several complaints and a return of the line may be netted here, so no
      // one case reference names it.
      raw.push({
        ...texts(await about('lines.priceReductionUnreferenced', adjustment.item), itemUnit(adjustment.item)),
        quantity: 0,
        // The net spread over the units kept, as a correction's reduction
        // states it (#885). Informational: the value is the net.
        unitNetPrice: quotientHalfUp(adjustment.net, Math.max(1, adjustment.kept), 4),
        taxRate: adjustment.item.taxRate,
        netValue: adjustment.net,
        orderItemId: adjustment.item.id,
        lineKind: 'price_reduction',
      });
    }

    // Itemize the order's non-product amounts so the invoice total reconciles
    // with the order total. The order model adds delivery + payment surcharge
    // and subtracts the discount on the gross without extra VAT, so each is a
    // 0%-VAT line (the discount is a negative line).
    // The amounts are read as the decimals they are stored as (issue #417).
    // Issue #876 — less what a settled return refunded of each: a consumer's
    // withdrawal from the whole sale refunds the delivery and the surcharge, so
    // the invoice charges only what is left, and a line that reaches 0 drops
    // out. What is left is a delivery the operator reduced to the standard
    // price (art. 13(2)), or one a business customer's return kept.
    // A VAT invoice charges them in full (issue #2787): the correction that
    // follows it credits what a withdrawal refunded — less what a refused
    // parcel's case refunded of them, which no correction follows.
    const charges = returned.length > 0 || !fullValue ? await this.returnRefunds?.refundedChargesFor(orderId) : undefined;
    const refundedCharges = (fullValue ? charges?.deliveryRefused : charges) ?? { delivery: '0', surcharge: '0' };
    const deliveryTotal = maxDecimal(moneyDifference(roundHalfUp(order.deliveryTotal ?? 0), refundedCharges.delivery), '0.00');
    if (Number(deliveryTotal) > 0) {
      raw.push({
        ...texts(own('lines.delivery'), own('lines.unit.service')),
        quantity: 1,
        unitNetPrice: deliveryTotal,
        taxRate: 0,
        netValue: deliveryTotal,
        lineKind: 'delivery',
      });
    }
    const surcharge = maxDecimal(
      moneyDifference(roundHalfUp(order.paymentMethodSnapshot?.additionalPrice ?? 0), refundedCharges.surcharge),
      '0.00',
    );
    if (Number(surcharge) > 0) {
      raw.push({
        ...texts(own('lines.paymentSurcharge'), own('lines.unit.service')),
        quantity: 1,
        unitNetPrice: surcharge,
        taxRate: 0,
        netValue: surcharge,
        lineKind: 'payment_surcharge',
      });
    }
    // Whether anything is left to sell: a product line, an amount withheld on
    // a return (issue #854: part of the goods' price), the delivery or the
    // payment surcharge. A negative line is not a sale: neither a price
    // reduction left alone (issue #1364) nor a discount line alone (F4).
    const keptSale = raw.some((l) => compareDecimals(l.netValue, 0) >= 0);
    // The discount the settled returns did not carry back (issue #435,
    // product-owner ruling Q3 of 2026-11-07): their refunds already gave the
    // buyer the rest, so the invoice of the kept goods, like what was paid,
    // takes only this much off. Without a return — and on a VAT invoice, which
    // documents the sale as delivered (issue #2787) — it is the order's discount.
    const discountTotal = keptDiscount(order.discountTotal ?? 0, returned);
    if (Number(discountTotal) > 0) {
      const negative = `-${discountTotal}`;
      raw.push({
        ...texts(own('lines.discount'), own('lines.unit.service')),
        quantity: 1,
        unitNetPrice: negative,
        taxRate: 0,
        netValue: negative,
        lineKind: 'discount',
      });
    }
    const built = buildInvoiceLines(raw);

    const issuedAt = new Date();
    // What was actually paid for the order — never the invoice gross (issue
    // #417, review of PR #423). An order placed before 0.108.0 charged its own
    // total (40.80), and its invoice, issued now under the per-rate method, may
    // be a cent more (40.81): the cent is shown as still due, not invented as
    // paid. What was received — captured by `payments`, or the stored total of
    // an order recorded as paid with nothing captured — less everything refunded,
    // each refund once: what `payments` recorded and, since issue #428, what a
    // settled return refunded outside it (a manual transfer, a credit-limit
    // top-up). `invoicePaidPosition` states the rule.
    const position = invoicePaidPosition({
      orderTotal: order.total,
      paymentStatus: order.paymentStatus,
      paymentKind: order.paymentMethodSnapshot?.kind ?? null,
      payments: (await this.capturedPayments?.capturedFor(orderId)) ?? null,
      returnRefunds: (await this.returnRefunds?.refundsFor(orderId)) ?? [],
      // Issues #2754 (owner ruling Q2), #2787 — the refund a complaint's or a
      // return's correction after this invoice documents is not netted out of
      // what it states paid.
      excludeAwaitingCorrection: kind === 'invoice',
    });
    // An order whose payments were refunded in full before it was invoiced —
    // nothing kept, and the refunds cover the whole order — has no sale left to
    // document, so it is not invoiced (owner ruling of 2026-10-24). One refunded
    // in part is invoiced, with what was kept as paid. Answered before a number
    // is drawn; a proforma is not refused.
    //
    // Issue #2787 — an order returned before it was invoiced is no longer
    // refused, in full or in part: its refunds wait for the corrections that
    // follow the invoice, so they are not counted here, and the invoice
    // documents the sale as delivered.
    //
    // Save an order refused in full (PR 2): every product line's parcel
    // refused and never delivered, and no delivery or surcharge kept. Nothing
    // was delivered, so there is no sale to document, whether or not the
    // refund has been paid out yet — refused the same way 0.116.0 refused an
    // order returned in full (product-owner ruling on F4, review of PR #865),
    // and named for the goods rather than the money: the refunds that cover
    // the order are those cases'.
    if (kind === 'invoice' && (!keptSale || position.refundedInFull)) {
      throw new HttpError(
        422,
        ERROR_CODES.INVOICE_ORDER_REFUNDED,
        !keptSale
          ? 'Every parcel of the order was refused and never delivered, so there is no sale to invoice.'
          : 'The order was refunded in full before it was invoiced, so there is no sale left to invoice.',
        { reason: !keptSale ? 'returned_in_full' : 'refunded_in_full' },
      );
    }
    const paidTotal = position.paid;
    const paymentMethod = paymentMethodName(order, languages);
    const issuedLabels = await labelsAtIssue(this.lineProse.translate, { ...prose, primary: primaryProse });
    const saleDate =
      opts.saleDate ??
      (kind === 'invoice' ? await this.#dayDue(em, orderId, order.salesChannelId) : null) ??
      issuedAt.toISOString().slice(0, 10);
    const buyer = {
      name: order.billingAddress.companyName ?? order.billingAddress.recipientName,
      taxId: order.billingAddress.taxId ?? '',
      addressLine1: order.billingAddress.street,
      addressLine2: '',
      postalCode: order.billingAddress.postalCode,
      city: order.billingAddress.city,
      country: order.billingAddress.country,
    };

    // Captured out of the transaction on purpose: the callback's result is lost
    // when the transaction aborts, and the duplicate-number refusal exists to
    // name the number that was drawn.
    //
    // Issue #3448 — a proforma never waits for a vendor's number: a ledger is not sent one.
    const holdForVendor =
      kind === 'invoice' && (await shouldHoldForVendorNumber(this.ledgerRouting, order.salesChannelId));
    let drawnNumber: string | null = null;
    const invoiceId = existing?.id ?? randomUUID();
    const write = async (tx: EntityManager): Promise<Invoice> => {
      // Issue #3448 — a `pending` proforma of the order is taken over: the empty one checkout stored
      // until 0.118.0, or one that waited for a vendor's number, which keeps the number it drew.
      const open = existing
        ? await tx.findOne(Invoice, { id: existing.id }, { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true })
        : null;
      if (open && open.status !== 'pending') throw proformaAlreadyIssued(open.number);
      const number =
        open && !isProformaPlaceholder(open)
          ? open.number
          : await this.numbers.next(tx, kind, order.salesChannelId, issuedAt);
      drawnNumber = number;
      if (open) await tx.nativeDelete(InvoiceLine, { invoiceId: open.id });
      const document = {
        salesChannelId: order.salesChannelId,
        number,
        issuedAt,
        saleDate,
        paymentDueDate: opts.paymentDueDate ?? null,
        paymentMethod: paymentMethod?.primary.slice(0, 64) ?? null,
        secondaryPaymentMethod: paymentMethod?.secondary?.slice(0, 64) ?? null,
        primaryLanguage: this.languages ? languages.primary : null,
        secondaryLanguage: languages.secondary,
        issuedLabels,
        currency: order.currency,
        netTotal: built.netTotal,
        taxTotal: built.taxTotal,
        total: built.grossTotal,
        paidTotal,
        sellerSnapshot: seller,
        buyerSnapshot: buyer,
        vatSummary: built.storedVatSummary,
        issuedBy: opts.issuedBy ?? 'system',
        status: holdForVendor ? ('pending' as const) : ('ready' as const),
      };
      const inv = open ? tx.assign(open, document) : tx.create(Invoice, { id: invoiceId, orderId, kind, ...document });
      await tx.persist(inv).flush();
      let ordinal = 0;
      for (const l of built.lines) {
        ordinal += 1;
        tx.create(InvoiceLine, {
          invoiceId: inv.id,
          ordinal,
          name: l.name,
          unit: l.unit,
          secondaryName: l.secondaryName ?? null,
          secondaryUnit: l.secondaryUnit ?? null,
          quantity: String(l.quantity),
          unitNetPrice: l.stored.unitNetPrice,
          taxRate: l.stored.taxRate,
          netValue: l.stored.netValue,
          grossValue: l.stored.grossValue,
          orderItemId: l.orderItemId ?? null,
          lineKind: l.lineKind,
        });
      }
      await tx.flush();
      // Issue #2903 — an automatic invoice that waited is this one, whoever issued it.
      if (kind === 'invoice') await tx.nativeDelete(InvoiceDeferredIssue, { orderId });
      return inv;
    };
    // Issue #2474 — the `invoice.issued` Command: the document, its lines, its
    // number and its one audit entry (FR-035) commit together, and the entry
    // names the operator in scope — the one who issued it, or the one whose
    // order status change auto-issued it — or nobody under a system scope.
    const invoice = await this.runIssuance(
      makeIssueInvoiceCommand(
        { invoiceId, orderId, salesChannelId: order.salesChannelId, takenOverNumber: existing?.number },
        write,
      ),
      () => drawnNumber,
      order.salesChannelId,
      opts.language,
    );

    // Feature 059 — domain event for downstream consumers (e.g. KSeF submission).
    this.events?.emit('invoice.issued.v1', {
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      invoiceId: invoice.id,
      orderId,
      kind,
      salesChannelId: order.salesChannelId ?? null,
    });

    return this.buildDetail(invoice.id);
  }

  /**
   * Issue #2903 — the day an invoice that waited for a return was due, which
   * is the day of the sale it documents: a wait past the end of a month does
   * not move the sale into the next. `null` when it did not wait.
   */
  async #dayDue(em: EntityManager, orderId: string, salesChannelId: string | null): Promise<string | null> {
    const waiting = await em.findOne(InvoiceDeferredIssue, { orderId });
    if (!waiting) return null;
    const timeZone = salesChannelId ? ((await this.returnRefunds?.returnsTimeZoneFor(salesChannelId)) ?? 'UTC') : 'UTC';
    // `en-CA` writes a date as `YYYY-MM-DD`.
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(waiting.createdAt);
  }

  /**
   * Run the issuing Command, translating a duplicated invoice number into
   * `409 INVOICE_NUMBER_ALREADY_ISSUED` (feature 078, D-95.2).
   *
   * `rethrowIfModuleDisabled` is the **first** line of the catch, before any
   * other test. `ModuleDisabledError` is an `HttpError`, so a status-code or
   * class test would let it through by accident rather than by decision, and
   * everything inside the Command can reach a port.
   */
  private async runIssuance(
    command: Command<Invoice>,
    drawnNumber: () => string | null,
    salesChannelId: string | null,
    language?: string,
  ): Promise<Invoice> {
    try {
      return await this.commandBus.run(command);
    } catch (err) {
      rethrowIfModuleDisabled(err);
      await refuseDuplicateInvoiceNumber({
        error: err,
        drawnNumber: drawnNumber(),
        salesChannelId,
        emFactory: this.emFactory,
        ...(language ? { language } : {}),
      });
      throw err;
    }
  }

  /**
   * Record the KSeF identity assigned to an invoice (feature 059,
   * contracts/invoices-integration.md §2). The invoices module is the SOLE
   * writer of these columns. Idempotent for the same number; a different
   * non-null number is refused — an accepted KSeF number is immutable.
   */
  async recordKsefAssignment(
    invoiceId: string,
    assignment: { ksefReferenceNumber: string; ksefProcessedAt: Date },
  ): Promise<void> {
    const em = this.emFactory().fork();
    if (!isUuidShape(invoiceId)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Invoice not found.');
    const inv = await em.findOne(Invoice, { id: invoiceId });
    if (!inv) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Invoice not found.');
    if (inv.ksefReferenceNumber) {
      if (inv.ksefReferenceNumber === assignment.ksefReferenceNumber) return;
      throw new HttpError(
        409,
        ERROR_CODES.VERSION_CONFLICT,
        'The invoice already carries a different KSeF number — KSeF identity is immutable.',
      );
    }
    // command-coverage-ignore: idempotent stamp of the already-audited KSeF
    // identity onto the invoice — the outcome is audited by the KSeF submission
    // flow (`ksef.submission.accepted`); this is the sole-writer projection of it.
    inv.ksefReferenceNumber = assignment.ksefReferenceNumber;
    inv.ksefProcessedAt = assignment.ksefProcessedAt;
    await em.persist(inv).flush();
  }

  /**
   * Mode B: overwrite the Endora-drawn number with the vendor's, then ready.
   * No-op when the invoice already carries that number and is ready.
   */
  async applyVendorAssignedNumber(invoiceId: string, number: string): Promise<void> {
    const em = this.emFactory().fork();
    if (!isUuidShape(invoiceId)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Invoice not found.');
    const inv = await em.findOne(Invoice, { id: invoiceId });
    if (!inv) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Invoice not found.');
    if (inv.status === 'cancelled') {
      throw new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'The invoice is cancelled.');
    }
    if (inv.number === number && inv.status === 'ready') return;
    if (inv.status !== 'pending' && inv.number !== number) {
      throw new HttpError(
        409,
        ERROR_CODES.VERSION_CONFLICT,
        'The invoice is not waiting for a vendor number.',
      );
    }
    const holder = await em.findOne(Invoice, { number });
    if (holder && holder.id !== inv.id) {
      throw new HttpError(
        409,
        ERROR_CODES.INVOICE_NUMBER_ALREADY_ISSUED,
        `Invoice number ${number} is already issued.`,
      );
    }
    // command-coverage-ignore: idempotent stamp of the vendor-assigned number
    // the ledger webhook already claimed — same shape as `recordKsefAssignment`.
    inv.number = number;
    inv.status = 'ready';
    await em.persist(inv).flush();
    await this.emailOnReady?.(invoiceId);
  }

  /**
   * Infakt `invoice_paid` → stamp paidTotal to the invoice gross. Never Payments.
   */
  async recordPaidFromLedger(invoiceId: string): Promise<void> {
    const em = this.emFactory().fork();
    if (!isUuidShape(invoiceId)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Invoice not found.');
    const inv = await em.findOne(Invoice, { id: invoiceId });
    if (!inv) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Invoice not found.');
    if (compareDecimals(inv.paidTotal, inv.total) >= 0) return;
    // command-coverage-ignore: idempotent paidTotal projection of Infakt
    // `invoice_paid` — the webhook receipt is the claim; this is the sole-writer stamp.
    inv.paidTotal = inv.total;
    await em.persist(inv).flush();
  }

  /** The labels the document was issued with; `null` for one that stores none (issue #2556). */
  async issuedLabels(invoiceId: string): Promise<StoredInvoiceLabels | null> {
    if (!isUuidShape(invoiceId)) return null;
    const invoice = await this.emFactory().findOne(Invoice, { id: invoiceId }, { fields: ['issuedLabels'] });
    return invoice?.issuedLabels ?? null;
  }

  /** Load an invoice as a render-ready detail (lines + derived VAT summary). */
  async buildDetail(invoiceId: string): Promise<InvoiceDetail> {
    const em = this.emFactory();
    if (!isUuidShape(invoiceId)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Invoice not found.');
    const inv = await em.findOne(Invoice, { id: invoiceId });
    if (!inv) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Invoice not found.');
    const order = inv.orderId ? await this.orders.findById(inv.orderId) : null;
    if (inv.origin === 'erp_import') {
      if (!(await orgInScope(inv.organizationId ?? ''))) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Invoice not found.');
      }
    } else if (!order || !(await orgInScope(order.organizationId ?? ''))) {
      throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Invoice not found.');
    }
    const lineRows = await em.find(InvoiceLine, { invoiceId }, { orderBy: { ordinal: 'asc' } });

    const lines = lineRows.map((l) => ({
      ordinal: l.ordinal,
      name: l.name,
      unit: l.unit,
      secondaryName: l.secondaryName ?? null,
      secondaryUnit: l.secondaryUnit ?? null,
      quantity: Number(l.quantity),
      unitNetPrice: Number(l.unitNetPrice),
      taxRate: Number(l.taxRate),
      netValue: Number(l.netValue),
      grossValue: Number(l.grossValue),
      // Issue #2663: a consumer matches a price reduction to the goods line it
      // reduces by the order item, never by the (translatable) name.
      orderItemId: l.orderItemId ?? null,
      lineKind: l.lineKind ?? null,
    }));

    // The summary the document was issued with, or — issued before 0.108.0 —
    // the one derived from its stored lines as it was then (review of PR #423).
    const vatSummary = readModelVatSummary(lineRows, inv.vatSummary);

    const grossTotal = Number(inv.total);
    const paidTotal = Number(inv.paidTotal);
    // Issue #3282 — a correction names the invoice it corrects, and one that
    // lowers the amount asks for no payment.
    const corrected =
      inv.kind === 'correction' && inv.originalInvoiceId
        ? await em.findOne(Invoice, { id: inv.originalInvoiceId })
        : null;
    const reduction = reductionAmountOf(inv);
    return {
      id: inv.id,
      orderId: inv.orderId ?? null,
      orderBusinessId: order?.businessId ?? null,
      salesChannelId: inv.salesChannelId ?? null,
      kind: inv.kind,
      number: inv.number,
      status: inv.status,
      currency: inv.currency,
      issuedAt: inv.issuedAt.toISOString(),
      saleDate: inv.saleDate ?? null,
      paymentDueDate: inv.paymentDueDate ?? null,
      paymentMethod: inv.paymentMethod ?? null,
      netTotal: Number(inv.netTotal ?? moneyDifference(inv.total, inv.taxTotal ?? '0')),
      taxTotal: inv.taxTotal != null ? Number(inv.taxTotal) : 0,
      grossTotal,
      paidTotal,
      // Never negative (issue #428): what was paid above the gross is the
      // overpayment, stated on its own, and nothing is then due.
      amountDue: reduction !== null ? 0 : Number(maxDecimal(moneyDifference(inv.total, inv.paidTotal), '0.00')),
      overpayment: Number(maxDecimal(moneyDifference(inv.paidTotal, inv.total), '0.00')),
      total: grossTotal,
      originalInvoiceId: inv.originalInvoiceId ?? null,
      templateId: inv.templateId ?? null,
      pdfAssetId: inv.pdfAssetId ?? null,
      ksefReferenceNumber: inv.ksefReferenceNumber ?? null,
      ksefProcessedAt: inv.ksefProcessedAt ? inv.ksefProcessedAt.toISOString() : null,
      lines,
      vatSummary,
      // Issue #2820 — printed under a correction's header.
      correctionReason: inv.correctionReason ?? null,
      correctionCause: inv.correctionCause ?? null,
      correctedInvoice: corrected
        ? {
            id: corrected.id,
            number: corrected.number,
            issuedAt: corrected.issuedAt.toISOString(),
            ksefReferenceNumber: corrected.ksefReferenceNumber ?? null,
          }
        : null,
      reductionAmount: reduction !== null ? Number(reduction) : null,
      correctionWording: correctionWordingOf(inv),
      // Issue #2556 — what the document was issued in, whatever the order or the setting says today.
      primaryLanguage: inv.primaryLanguage ?? null,
      secondaryLanguage: inv.secondaryLanguage ?? null,
      secondaryPaymentMethod: inv.secondaryPaymentMethod ?? null,
      secondaryCorrectionReason: inv.secondaryCorrectionReason ?? null,
      seller: inv.sellerSnapshot ?? {
        legalName: '',
        addressLine1: '',
        addressLine2: '',
        postalCode: '',
        city: '',
        country: '',
        taxId: '',
        bankName: '',
        bankAccount: '',
        swift: '',
        email: '',
        phone: '',
      },
      buyer: inv.buyerSnapshot ?? {
        name: '',
        taxId: '',
        addressLine1: '',
        addressLine2: '',
        postalCode: '',
        city: '',
        country: '',
      },
    };
  }
}
