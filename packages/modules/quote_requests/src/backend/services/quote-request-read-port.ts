import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  EntityExtensionReadOptions,
  QuoteRequestAmount,
  QuoteRequestLineRecord,
  QuoteRequestReadPort,
  QuoteRequestRecord,
  TranslationLanguage,
  WithEntityExtensions,
} from '@endora-commerce/contracts';
import { OPEN_QUOTE_REQUEST_STATUSES, isUuidShape } from '@endora-commerce/contracts';
import { lazyEntityExtensionReads, type EntityExtensionReads } from '@endora-commerce/platform/kernel';
import { QuoteRequest } from '../entities/quote-request.entity.js';
import { QuoteRequestItem } from '../entities/quote-request-item.entity.js';
import { QuoteRequestEvent } from '../entities/quote-request-event.entity.js';
import { loadArrangedQuoteLines, toLineGroup } from './line-order.js';
import { quoteRequestAmount } from './quote-amount.js';
import { quoteInScope, quoteVisibilityWhere, type QuoteVisibility } from './quote-visibility.js';
import { quoteRequestStatusName, type QuoteRequestsTranslate } from './quote-request-status-name.js';

/**
 * The row-level read model `quote_requests` publishes (feature 075, Phase P).
 *
 * Two consumers, two questions. `carts` resolves the quote a cart was
 * converted from; `organizations` counts the open quotes per organisation on
 * the sales-rep screen, where the three open statuses had been written out as
 * a literal array in a module that does not own the lifecycle.
 *
 * The full customer-facing projection stays `RfqService` — this is the row,
 * for the callers that only need to count or cross-reference one.
 *
 * `findById`, `findByBusinessId` and `findByIds` take `options.include`
 * (`specs/187-side-table-extensions/` FR-058): the quotes found under the
 * caller's scope, on the entity manager that found them, are handed to the
 * platform's `entityExtensionReads`. Without `include` nothing is resolved.
 *
 * Under an administrator every read applies `quote_requests.visibility`
 * (`specs/222-quote-request-visibility/`): a quote it hides is answered as one out of scope. A
 * caller that **writes** a figure derived from a quote reads it under a system scope instead.
 */
const HOST = 'quote_requests.QuoteRequest';

export class QuoteRequestReadService implements QuoteRequestReadPort {
  constructor(
    private readonly emFactory: () => EntityManager,
    /** This module's own bundle — the wording {@link statusName} answers in. */
    private readonly translate: QuoteRequestsTranslate,
    /** The module's visibility setting, for the ambient caller. */
    private readonly visibility: Pick<QuoteVisibility, 'current' | 'sees'>,
    /** The kernel's `entityExtensionReads`; absent in a hand-built service, which has no loader to offer. */
    private readonly extensionReads: EntityExtensionReads = lazyEntityExtensionReads(() => undefined),
  ) {}

  /** Issue #455 — a status by this module's own name for it, in `language`. */
  statusName(status: string, language: TranslationLanguage): Promise<string> {
    return quoteRequestStatusName(this.translate, status, language);
  }

  async findById(
    id: string,
    options?: EntityExtensionReadOptions,
  ): Promise<WithEntityExtensions<QuoteRequestRecord> | null> {
    if (!isUuidShape(id)) return null;
    const em = this.emFactory();
    const quote = await em.findOne(QuoteRequest, { id });
    return quote && (await this.visibility.sees(quote)) ? this.#attachOne((await this.#records(em, [quote]))[0]!, options, em) : null;
  }

  /**
   * The business id is unique by construction (`QR-<uuid>` unless a caller
   * passes one) and the column carries a unique index, so `findOne` is the
   * whole of the lookup.
   */
  async findByBusinessId(
    businessId: string,
    options?: EntityExtensionReadOptions,
  ): Promise<WithEntityExtensions<QuoteRequestRecord> | null> {
    const em = this.emFactory();
    const quote = await em.findOne(QuoteRequest, { businessId });
    return quote && (await this.visibility.sees(quote)) ? this.#attachOne((await this.#records(em, [quote]))[0]!, options, em) : null;
  }

  async listOpenForOrganizations(
    organizationIds: readonly string[],
  ): Promise<QuoteRequestRecord[]> {
    // A rep assigned nothing sees nothing. Answering the unfiltered set here
    // would be the opposite of what the caller means, and the caller is a
    // visibility screen.
    if (organizationIds.length === 0) return [];
    const visible = quoteVisibilityWhere(await this.visibility.current());
    const quotes = await this.emFactory().find(QuoteRequest, {
      organizationId: { $in: [...organizationIds] },
      status: { $in: [...OPEN_QUOTE_REQUEST_STATUSES] },
      ...(visible !== null ? { $and: [visible] } : {}),
    });
    // Open quotes are never cancelled: `canceledBy` is `null` without a read.
    return quotes.map((quote) => toQuoteRequestRecord(quote, NOBODY));
  }

  /**
   * Added in feature 075's `carts` cut. The quote-to-cart conversion read
   * `QuoteRequestItem` itself, and still ignores every money field here: it
   * re-resolves each price against the buyer's current list (FR-017).
   *
   * Feature 146 (owner decision, option (b)) adds the stored at-request
   * reference for the export readers. A cart-converted line no longer carries
   * the cart price in `desiredUnitPrice` (FR-008) — it is the line's reference
   * now, so a reader that used to find it there reads `referenceUnitPrice`.
   * Both are `null` when the line stores no reference.
   *
   * Feature 159 (FR-011, FR-087) — the lines in display order, each with its
   * `position` and its `group` (`null` when ungrouped); an ungrouped quote
   * keeps its insertion order.
   */
  async listItems(quoteRequestId: string): Promise<QuoteRequestLineRecord[]> {
    const em = this.emFactory();
    // The lines carry no Organization, author or assignee: with a rule in force, the quote is asked.
    const scope = await this.visibility.current();
    if (scope !== null) {
      const quote = isUuidShape(quoteRequestId) ? await em.findOne(QuoteRequest, { id: quoteRequestId }) : null;
      if (!quote || !quoteInScope(scope, quote)) return [];
    }
    const arranged = await loadArrangedQuoteLines(em, quoteRequestId);
    const groupById = new Map(arranged.groups.map((group) => [group.id, toLineGroup(group)]));
    return arranged.lines.map((item) => ({
      id: item.id,
      quoteRequestId: item.quoteRequestId,
      productId: item.productId,
      productName: item.productName,
      variantId: item.variantId ?? null,
      quantity: item.quantity,
      packagingUnitName: item.packagingUnitName ?? null,
      packagingUnitBaseQuantity: item.packagingUnitBaseQuantity ?? null,
      packagingUnitId: item.packagingUnitId ?? null,
      lineCurrency: item.lineCurrency,
      agreedUnitPrice: item.agreedUnitPrice ?? null,
      desiredUnitPrice: item.desiredUnitPrice ?? null,
      referenceUnitPrice: item.referenceUnitPrice ?? null,
      referenceCurrency: item.referenceCurrency ?? null,
      position: item.position,
      group: (item.groupId ? groupById.get(item.groupId) : undefined) ?? null,
    }));
  }

  /**
   * Issue #456 — the one amount rule (`quote-amount.ts`), so that `crm` and
   * `projects` stop valuing `listItems` themselves. The quote is looked up
   * first, under the caller's scope, so a quote `findById` would not answer is
   * not valued either.
   */
  async amountOf(quoteRequestId: string): Promise<QuoteRequestAmount | null> {
    if (!isUuidShape(quoteRequestId)) return null;
    const em = this.emFactory();
    const quote = await em.findOne(QuoteRequest, { id: quoteRequestId });
    if (!quote || !(await this.visibility.sees(quote))) return null;
    return quoteRequestAmount(await em.find(QuoteRequestItem, { quoteRequestId: quote.id }), quote.currency);
  }

  /**
   * Issue #457 — {@link findById} for many ids in one statement, under the
   * same scoped EntityManager, so an out-of-scope quote is absent exactly as
   * `findById` answers `null` for it.
   */
  async findByIds(
    ids: readonly string[],
    options?: EntityExtensionReadOptions,
  ): Promise<WithEntityExtensions<QuoteRequestRecord>[]> {
    const candidates = [...new Set(ids.filter(isUuidShape))];
    if (candidates.length === 0) return [];
    const em = this.emFactory();
    const quotes = await this.#visibleByIds(em, candidates);
    return [...(await this.extensionReads.attach(HOST, await this.#records(em, quotes), options, em))];
  }

  async #visibleByIds(em: EntityManager, ids: readonly string[]): Promise<QuoteRequest[]> {
    const scope = await this.visibility.current();
    return (await em.find(QuoteRequest, { id: { $in: [...ids] } })).filter((quote) => quoteInScope(scope, quote));
  }

  /**
   * `specs/209-quote-led-crm/` T017 — the records, with who cancelled each cancelled one, read
   * from its `canceled` history entry in one statement. Both cancel paths write the entry with
   * `canceledBy` in its payload (the customer's rejection, the operator's cancel — of a shared
   * quote or an unshared draft alike); an entry without it falls back to its actor.
   */
  async #records(em: EntityManager, quotes: readonly QuoteRequest[]): Promise<QuoteRequestRecord[]> {
    const canceled = quotes.filter((quote) => quote.canceledAt != null).map((quote) => quote.id);
    const by = new Map<string, QuoteCanceller>();
    if (canceled.length > 0) {
      const entries = await em.find(
        QuoteRequestEvent,
        { quoteRequestId: { $in: canceled }, eventType: 'canceled' },
        { orderBy: { createdAt: 'asc' } },
      );
      for (const entry of entries) {
        const declared = entry.payload['canceledBy'];
        by.set(entry.quoteRequestId, {
          canceledBy: declared === 'customer' || declared === 'admin' ? declared : entry.actorCustomerAccountId ? 'customer' : 'admin',
          canceledByCustomerAccountId: entry.actorCustomerAccountId ?? null,
        });
      }
    }
    return quotes.map((quote) => toQuoteRequestRecord(quote, quote.canceledAt != null ? (by.get(quote.id) ?? NOBODY) : NOBODY));
  }

  async #attachOne(
    record: QuoteRequestRecord,
    options: EntityExtensionReadOptions | undefined,
    em: EntityManager,
  ): Promise<WithEntityExtensions<QuoteRequestRecord>> {
    const [attached] = await this.extensionReads.attach(HOST, [record], options, em);
    return attached ?? record;
  }

  /**
   * Issue #457 — {@link amountOf} for many quotes in two statements: the
   * quotes under the caller's scope, then the lines of the ones found. A quote
   * not found has no entry, as `amountOf` answers `null` for it.
   */
  async amountsOf(quoteRequestIds: readonly string[]): Promise<Map<string, QuoteRequestAmount>> {
    const candidates = [...new Set(quoteRequestIds.filter(isUuidShape))];
    const amounts = new Map<string, QuoteRequestAmount>();
    if (candidates.length === 0) return amounts;
    const em = this.emFactory();
    const quotes = await this.#visibleByIds(em, candidates);
    if (quotes.length === 0) return amounts;
    const linesByQuote = new Map<string, QuoteRequestItem[]>(quotes.map((quote) => [quote.id, []]));
    for (const item of await em.find(QuoteRequestItem, { quoteRequestId: { $in: [...linesByQuote.keys()] } })) {
      linesByQuote.get(item.quoteRequestId)?.push(item);
    }
    const currencies = new Map(quotes.map((quote) => [quote.id, quote.currency]));
    for (const [id, lines] of linesByQuote) amounts.set(id, quoteRequestAmount(lines, currencies.get(id)));
    return amounts;
  }
}

/** Who cancelled a quote, from its history entry. */
export type QuoteCanceller = Required<Pick<QuoteRequestRecord, 'canceledBy' | 'canceledByCustomerAccountId'>>;
const NOBODY: QuoteCanceller = { canceledBy: null, canceledByCustomerAccountId: null };

/**
 * The published row. `canceledBy` is the caller's to resolve (it lives on the history entry);
 * a caller that did not resolve it leaves it out rather than answering a wrong `null`.
 */
export function toQuoteRequestRecord(
  quote: QuoteRequest,
  canceller?: QuoteCanceller,
): QuoteRequestRecord {
  return {
    id: quote.id,
    businessId: quote.businessId,
    organizationId: quote.organizationId,
    customerAccountId: quote.customerAccountId,
    salesChannelId: quote.salesChannelId ?? null,
    createdByAdminUserId: quote.createdByAdminUserId ?? null,
    assignedAdminUserId: quote.assignedAdminUserId ?? null,
    status: quote.status,
    headerNote: quote.headerNote ?? null,
    cancellationReason: quote.cancellationReason ?? null,
    awaitingCustomerRevisionAcceptance: quote.awaitingCustomerRevisionAcceptance,
    lastCustomerSeenRevisionNumber: quote.lastCustomerSeenRevisionNumber,
    currentRevisionNumber: quote.currentRevisionNumber,
    submittedAt: quote.submittedAt ?? null,
    approvedAt: quote.approvedAt ?? null,
    canceledAt: quote.canceledAt ?? null,
    completedAt: quote.completedAt ?? null,
    expiredAt: quote.expiredAt ?? null,
    expiresAt: quote.expiresAt ?? null,
    convertedOrderId: quote.convertedOrderId ?? null,
    customFieldValues: quote.customFieldValues ?? {},
    sharedWithCustomer: quote.sharedWithCustomer,
    payerOrganizationId: quote.payerOrganizationId ?? null,
    payerFixedAt: quote.payerFixedAt ?? null,
    sharedAt: quote.sharedAt ?? null,
    ...(canceller ?? (quote.canceledAt == null ? NOBODY : {})),
    currency: quote.currency,
    version: quote.version,
    createdAt: quote.createdAt,
    updatedAt: quote.updatedAt,
  };
}
