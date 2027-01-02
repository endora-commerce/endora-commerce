import { randomUUID } from 'crypto';
import { QueryOrder, raw, type EntityManager, type FilterQuery, type QueryOrderMap } from '@mikro-orm/postgresql';
import {
  type CustomFieldValuePort,
  ERROR_CODES,
  isProductVisibleTo,
  type ProductAudience,
  type QuoteRequest as RfqDto,
  type QuoteRequestSummary,
  CLOSED_SECTION_QUOTE_REQUEST_STATUSES,
  type CustomerQuoteRequestSection,
  type CustomerQuoteRequestSectionCounts,
  type CreateQuoteRequest,
  type PatchQuoteRequest,
  type ResubmitQuoteRequest,
  type RfqComparisonAgainstLastSeen,
  type AdminUserReadPort,
  type CartWritePort,
  type CatalogProductAvailabilityPort,
  type CatalogProductReadPort,
  type CatalogPackagingUnitRecord,
  type CatalogProductRecord,
  type CreateQuoteRequestLine,
  type CustomerAccountReadPort,
  type CustomerAccountRecord,
  type SalesRepAssignmentPort,
  type BuyerLinePricePort,
  type CreateForCustomerOptions,
  type OrderMinimumLine,
  withChannelOrderRules,
  isUuidShape,
} from '@endora-commerce/contracts';
import { representativeKeptOnResubmit } from './resubmit-representative.js';
import type { EventBase, EventBus } from '@endora-commerce/platform/events';
import { quoteVisibilityWhere, type QuoteVisibility } from './quote-visibility.js';
import { HttpError } from '@endora-commerce/platform/http';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { PlatformLogger } from '@endora-commerce/platform/kernel';
import {
  makeBuyerConvertToOrderCommand,
  makeBuyerCreateQuoteRequestCommand,
  makeBuyerPatchDraftCommand,
  makeBuyerRespondToRevisionCommand,
  makeBuyerResubmitQuoteRequestCommand,
  type QuoteRequestBuyerCreateInput,
  type QuoteRequestBuyerCommandDeps,
  type QuoteRequestDraftRewrite,
  type QuoteRequestBuyerLine,
} from '../commands/quote-request-buyer-commands.js';
import type { AssigneeEligibility } from './assignee-eligibility.js';
import { readQuoteVat, type QuoteVat, type QuoteVatDeps, type QuoteVatSource } from './quote-vat.js';
import { readRowUnderLock } from './transition-lock.js';
import { QuoteRequest } from '../entities/quote-request.entity.js';
import { QuoteRequestItem } from '../entities/quote-request-item.entity.js';
import { QuoteRequestEvent } from '../entities/quote-request-event.entity.js';
import type { QuoteRequestRevisionLine } from '../entities/quote-request-revision.entity.js';
import type { RfqEventService } from './rfq-event-service.js';
import type { RfqRevisionService } from './rfq-revision-service.js';
import type { RfqNotificationService } from './rfq-notification-service.js';
import type { OrgWideViewerRoleIds } from './notifications/recipients.js';
import type { QuoteRequestBusinessIdGenerator } from './quote-request-business-id-generator.js';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { raisedInScopeLanguage, raisedOnChannelId } from './raised-on-channel.js';
import { hasUnpricedLine, quoteIncompleteError, unitPriceText } from './agreed-price.js';
import {
  COMPLETABLE_STATUSES,
  assertLineVariants,
  awaitingSellerError,
  missingVariantRefusal,
  quoteLineVariantCodes,
} from './quote-line-variants.js';
import { channelMismatchError, conversionStorefrontOrigin, quoteChannelName } from './conversion-storefront.js';
import type { NotificationKick } from './notifications/kick.js';
import { summarize } from './summarize.js';
import { channelCurrency } from './line-currency.js';
import type { PartyCandidatesService } from './party-candidates-service.js';
import { contactEligibility } from './recipient-eligibility.js';
import { readQuoteChainWith, relatedQuoteIdsOf, toRelatedQuote, withReadableRelatedIds, type QuoteReader } from './base-quote-chain.js';
import {
  assertValidSuppliedReferences,
  referenceColumns,
  resolveReferencePrices,
  storedReferenceColumns,
  type LineReference,
  type ReferenceColumns,
  type ReferencePriceRequest,
} from './reference-price.js';
import { carriedProposal, pairLines } from './line-carry-over.js';
import { consolidateSeedLines } from './conversion-consolidation.js';
import { LINE_STORAGE_ORDER, loadArrangedQuoteLines, nonEmptyGroups, toLineGroup } from './line-order.js';
import { planLineGrouping, type PlannedLineGroup } from './line-grouping.js';
import { planSeparators } from './separator-placement.js';
import {
  customerSeparators,
  loadQuoteSeparators,
  orderSeparators,
  toSeparatorReply,
} from './quote-separators.js';
import type { NegotiationPolicyService } from './negotiation-policy-service.js';
import {
  CUSTOMER_EVENT_KEYS,
  CUSTOMER_ITEM_KEYS,
  customerChainEvents,
  customerEventPayload,
  customerEventsOf,
  pickKeys,
} from './customer-projection.js';
import { assertDraftOpenForCustomer, submissionRecordProposals } from './draft-guard.js';
import { assertNotSuperseded } from './superseded-guard.js';
import {
  carriesPackagingReference,
  packagingMismatchError,
  resolveLinePackaging,
  type ResolvedPackaging,
} from './packaging-resolution.js';
import {
  assertQuoteMeetsMinimums,
  draftEditExemptions,
  quoteMinimumLines,
  quoteMinimumWarnings,
  resubmitMinimumLines,
  type QuoteLineMinimumWarning,
} from './quote-minimums.js';

/**
 * Customer-facing Quote Requests service — feature 008 workflow.
 *
 * Lifecycle methods exposed (each maps to one HTTP route):
 *   - list / getById             (US1)
 *   - create + submit            (US1)
 *   - patchDraft                 (US1, customer-side edit before any internal-side action)
 *   - resubmit                   (US1, "Submit again")
 *   - acceptRevision / rejectRevision (US3 — also covers Created from admin per US4)
 *   - convertToOrder             (US5)
 *
 * The service writes through RfqEventService, RfqRevisionService, and
 * RfqNotificationService for every state change so audit + comparison
 * + notifications are consistent across all entry points.
 */

export interface RfqEvents extends Record<string, EventBase> {
  'rfq.created.v1': EventBase & { rfqId: string; organizationId: string };
  'rfq.approved.v1': EventBase & { rfqId: string };
  // `specs/192-quote-request-draft-share/` — the operator's cancel and modify
  // emit these for unshared quotes too: a customer-facing subscriber must check
  // `sharedWithCustomer` before telling anyone.
  'rfq.canceled.v1': EventBase & { rfqId: string; reason: string | null };
  'rfq.modified.v1': EventBase & { rfqId: string; revisionNumber: number };
}
export type RfqEventBus = EventBus<RfqEvents>;

/**
 * Who is asking, on this module's customer routes.
 *
 * `organizationRoleId` is the role the actor carries (`specs/170-organization-roles/`,
 * research R-15), handed to `organizationPermissionPort` so it need not read
 * the account again; absent, the port reads it. Whether the caller sees every
 * quote request of the Organization is **not** carried here: it is asked of
 * the port where it is needed (research R-30), so no caller can state it.
 */
export interface CustomerContext {
  customerAccountId: string;
  organizationId: string;
  organizationRoleId?: string | null;
}

export interface RfqServiceDeps {
  emFactory: () => EntityManager;
  events: RfqEventBus;
  eventService: RfqEventService;
  revisionService: RfqRevisionService;
  notificationService: RfqNotificationService;
  /**
   * Wakes the notification delivery worker once a transition that recorded
   * deliveries has committed (`specs/179-rfq-and-customer-notifications/`
   * research R-8). Never throws. Absent: nothing is kicked, and the worker's
   * schedule reaches the records.
   */
  notificationKick?: NotificationKick;
  salesRepAssignment: SalesRepAssignmentPort;
  /**
   * `specs/222-quote-request-visibility/` — an administrator reads a customer's quotes through
   * {@link RfqService.listForCustomer} too. Narrows nothing for a customer.
   */
  quoteVisibility: Pick<QuoteVisibility, 'current'>;
  /**
   * Narrows a quote's custom-field values to the ones a customer may read
   * (`custom_fields`' `projectForCustomer`). Absent — the port is not wired —
   * means the customer-facing reply carries none of them.
   */
  customFieldValues?: Pick<CustomFieldValuePort, 'projectForCustomer'>;
  /**
   * Feature 075, Phase C — the four rows this service reads and none of which
   * it owns, plus the one it writes.
   *
   * Every one of them was an `em.find` / `em.create` against another module's
   * table, which is the shape Principle XVII cannot gate: deactivation drops no
   * tables, so a quote kept resolving product names, requester identities and
   * admin recipients — and kept seeding a cart — out of modules an operator had
   * switched off. All four owners are binding `dependencies` of this manifest
   * and every read fails closed; a quote priced against a catalogue the
   * platform is not serving is worse than a refused quote.
   *
   * `carts` is the write, and it is the one that mattered most:
   * `convertToOrder` created a `Cart` and hand-built `CartItem` rows, with the
   * clear-then-seed rule spelled out here and `lastActivityAt` maintained
   * nowhere. `replaceItemsForCustomer` is the port `carts` published for
   * exactly this — its own doc comment names this call site — so the operation
   * is owned end to end by the module that owns the tables (D-78 rule 1).
   */
  catalogProducts: CatalogProductReadPort;
  /**
   * The sanctioned bridge accessor (Constitution XII), for the assortment gate
   * a quote line owes (issue #259). A kernel registration rather than a
   * module's, so it is not one of the four edges the block above declares.
   */
  channelMembership: SalesChannelMembershipPort;
  /**
   * Feature 163 — `catalog`'s one answer to "may this buyer acquire this
   * product here, now" (FR-004, FR-018): membership, effective status at
   * (channel, L), window and effective audience.
   */
  catalogAvailability: Pick<
    CatalogProductAvailabilityPort,
    'filterAvailable' | 'effectiveTexts' | 'effectivePackagingUnitNames' | 'effectiveOrderRules'
  >;
  customerAccounts: CustomerAccountReadPort;
  adminUsers: AdminUserReadPort;
  carts: CartWritePort;
  /**
   * Feature 146 — `price_lists`' answer to "what would this buyer pay for these
   * lines on this channel, now", asked at every customer write for the
   * request's owner and stored as each line's reference (FR-001). A binding
   * `dependencies` entry of this manifest; a failure other than the owner being
   * off is tolerated in `reference-price.ts` (research R2).
   */
  buyerLinePrices: BuyerLinePricePort;
  /**
   * Feature 146, US4 — the price-negotiation lock of the request's **owner**
   * (FR-022, FR-037; research R11). Asked on create and draft edit only; a body
   * with no proposal reads nothing.
   */
  negotiationPolicy: Pick<NegotiationPolicyService, 'assertProposalsAllowed' | 'precheckProposalsAllowed'>;
  /**
   * Generates the customer-facing business Quote Request ID. Optional so
   * legacy/test compositions that don't wire it fall back to the entity's
   * placeholder default.
   */
  businessId?: QuoteRequestBusinessIdGenerator;
  /**
   * Resolves the VAT rate (fraction, e.g. `0.23`) of each product class for the
   * given Organization, by the rule an order is charged by (issue #3290).
   *
   * Required since issue #124 — see `QuoteRequestsModuleOptions.productTaxRates`.
   */
  productTaxRates: QuoteVatDeps['productTaxRates'];
  /** `orders`' lines, for the VAT of a quote that became an order (issue #3166). */
  orders: QuoteVatDeps['orders'];
  /**
   * Issue #1906 — the buyer's create-and-submit and submit-again run as the
   * Commands `quote_request.create` and `.resubmit` (Principle XIII), declared
   * hookable; issue #2474 — the draft edit, the answer to an offer and the
   * conversion run as `.patch_draft`, `.respond_to_revision` and
   * `.convert_to_order`, not hookable (`commands/quote-request-buyer-commands.ts`).
   */
  commandBus: Pick<CommandBus, 'run'>;
  /**
   * Issue #1906 — who a command hook on `quote_request.create` may make the
   * request's assignee (`assignee-eligibility.ts`).
   */
  assigneeEligibility: AssigneeEligibility;
  /**
   * `specs/199-quote-request-parties/` T022 — the payer a customer's new request takes (the
   * preset of its branch on its channel, or none with several payer links).
   */
  partyCandidates: Pick<PartyCandidatesService, 'resolve' | 'rootOf' | 'partiesOf' | 'payerCountries'>;
  /**
   * `specs/199-quote-request-parties/` T037 (FR-024, research R-09) and checkpoint A, decision D1 —
   * a conversion seeds the basket of the channel the quote was raised on. When that is not the
   * channel the buyer converts on, the checkout is that channel's storefront: its own
   * `sales_channels.storefront_url` only (`null` = none; no `STOREFRONT_BASE_URL` fallback), and
   * its name for the refusal when there is none. `allowHttp`: whether an `http:` address may be
   * used (outside production).
   */
  conversionChannels: {
    getById(id: string): Promise<{ code: string; name: Record<string, string>; defaultLanguage: string } | null>;
    storefrontUrl(salesChannelId: string): Promise<string | null>;
    readonly allowHttp: boolean;
  };
  /**
   * Feature 155 (threat F6) — where the server-side cause of an `unknown_unit`
   * refusal goes; the buyer's answer never carries it. Absent: not logged.
   */
  log?: PlatformLogger;
  /**
   * The Organization roles whose holders see every quote request of that
   * Organization — until P3 its *Administrator* role
   * (`specs/170-organization-roles/`, FR-041 in its P2 form, research R-30).
   * The **same** function decides the customer-side notification recipients
   * (`specs/179-rfq-and-customer-notifications/` research R-3), so nobody is
   * told about a request this service answers them `404` for.
   */
  orgWideViewerRoleIds: OrgWideViewerRoleIds;
  /**
   * `specs/205-quote-conversion-line-consolidation/` FR-003 — reads
   * `quote_requests.consolidate_lines_on_conversion` for the sales channel a basket is seeded on.
   * Absent: off, every quote line seeds its own basket line, as before.
   */
  resolveConsolidateLinesOnConversion?: (salesChannelId: string) => Promise<boolean>;
}

/**
 * A basket is seeded only from an `Approved` quote — the customer's conversion, the operator's
 * basket and the seeding itself ask here, each before any refusal about who the basket is for
 * (`specs/199-quote-request-parties/` fix round item 5).
 */
export function assertApprovedForBasket(rfq: Pick<QuoteRequest, 'status'>): void {
  // `specs/219-quote-base-document/` (FR-054) — a replaced quote says so, before "not approved".
  assertNotSuperseded(rfq);
  if (rfq.status !== 'Approved') {
    throw new HttpError(409, ERROR_CODES.RFQ_NOT_QUOTED, 'Quote Request is not approved.');
  }
}

export class RfqService {
  constructor(private readonly deps: RfqServiceDeps) {}

  /**
   * The products a quote line may name, keyed by id — the two scoping axes a
   * buyer-facing product read owes, applied together.
   *
   * `isProductVisibleTo` is issue #227's: may this buyer see the row at all.
   * The channel narrowing is issue #259's, and the predicate says in writing
   * that it is *not* that answer — the channel belongs to the request, so it is
   * read off the request scope (the same slot `raisedOnChannelId` stamps on the
   * quote) and never re-resolved here. `null` from the narrowing means there is
   * no request at all — a worker, a CLI script, a fixture calling this service
   * directly — and then there is no channel for a line to be outside of.
   *
   * The admin's own create path is `RfqAdminService.createOnBehalf` and does
   * not come through here. It applies neither axis, deliberately and as issue
   * #227 left it: the operator is naming both the organisation and the lines,
   * and the `quote_requests:write` permission is the enforcement.
   *
   * Both callers compare `size` against the requested set and answer one 404
   * for any shortfall, so a line that is restricted, a line sold on another
   * channel and a line naming a product that never existed are one response.
   */
  async #acquirableProductsById(
    productIds: readonly string[],
    ctx: CustomerContext,
    /** The request's language (feature 163): L is it resolved against the channel. */
    languageTag: string | undefined,
    /**
     * Feature 163 — the channel the buyer's route resolved, named explicitly
     * so a buyer's lines are always asked about at a channel.
     */
    salesChannelId: string | undefined,
    /**
     * `specs/202-product-visibility-rules/` FR-091 — passed by the create path only, from
     * `CreateForCustomerOptions.admitRuleExcluded` (the operator's clone of an order); the buyer's
     * draft edit and resubmit never pass it.
     */
    admitRuleExcluded?: true,
  ): Promise<Map<string, CatalogProductRecord>> {
    // Feature 163, owner decision P-3 = A — an archived product is never a quote
    // line, at any channel or none. With a channel `filterAvailable` already says
    // so; without one the audience rule below would not.
    const records = (await this.deps.catalogProducts.findByIds(productIds)).filter(isNotArchived);
    const channelId = salesChannelId ?? raisedOnChannelId();
    // Outside a request, with no channel named, there is no channel to ask
    // about (FR-007): the audience filter alone, as before. A buyer route
    // never reaches this branch — it names the channel it resolved.
    if (channelId === null) {
      return new Map(records.filter((p) => isProductVisibleTo(p, rfqAudience(ctx))).map((p) => [p.id, p]));
    }
    // Feature 163 (FR-018) — the request's channel and language; one answer for
    // every reason a line is not acquirable.
    const available = await this.deps.catalogAvailability.filterAvailable(
      records.map((p) => p.id),
      {
        channelId,
        languageCode: raisedInScopeLanguage(languageTag, channelId),
        audience: rfqAudience(ctx),
        ...(admitRuleExcluded ? { admitRuleExcluded } : {}),
      },
    );
    return new Map(records.filter((p) => available.has(p.id)).map((p) => [p.id, p]));
  }

  /**
   * Feature 163 (FR-017 d, N2) — the names a quote line snapshots: the effective
   * name `catalog` answers at `channelId` in the request's scope language
   * (`languageTag` resolved against the channel), or at the channel's default
   * language for an operator (`languageTag` `null`). Empty without a channel; the
   * caller keeps its baseline pick then.
   */
  async lineNames(
    products: readonly CatalogProductRecord[],
    channelId: string | null,
    languageTag: string | null | undefined,
  ): Promise<Map<string, string>> {
    if (channelId === null || products.length === 0) return new Map();
    const texts = await this.deps.catalogAvailability.effectiveTexts(
      products.map((p) => p.id),
      { channelId, languageCode: languageTag === null ? null : raisedInScopeLanguage(languageTag, channelId) },
    );
    return new Map([...texts].map(([id, text]) => [id, text.name]));
  }

  /**
   * Issue #3558 — the labels a quote's lines keep for their variants, by variant id, in the language
   * {@link lineNames} names the products in. A variant that was deleted has none.
   */
  async lineVariantLabels(
    variantIds: ReadonlyArray<string | null | undefined>,
    channelId: string | null,
    languageTag: string | null | undefined,
  ): Promise<Map<string, string>> {
    const ids = [...new Set(variantIds.flatMap((id) => id ?? []))];
    if (ids.length === 0) return new Map();
    const raisedIn = languageTag === null ? null : raisedInScopeLanguage(languageTag, channelId);
    const language =
      raisedIn ?? (channelId === null ? null : await this.deps.conversionChannels.getById(channelId))?.defaultLanguage ?? 'en-US';
    const described = await this.deps.catalogProducts.describeVariants(ids, [language]);
    const labels = new Map(described.map((variant) => [variant.variantId, (variant.labels[language] ?? variant.sku).slice(0, 255)]));
    // Keyed as asked: a request may write an id in capitals.
    return new Map(ids.flatMap((id): Array<[string, string]> => {
      const label = labels.get(id.toLowerCase());
      return label === undefined ? [] : [[id, label]];
    }));
  }

  /**
   * Feature 155 (FR-026, R13.1) — resolves each line's packaging against the
   * catalogue, or refuses the whole write with `422 PACKAGING_UNIT_MISMATCH`.
   *
   * Runs after the product 404, so every product here passed
   * `#acquirableProductsById`, and the units are read only for those vetted ids
   * — and only for the lines that name a unit at all (threat F12). Which of an
   * unknown, a deleted or another product's unit an `unknown_unit` was goes to
   * the log, never to the buyer (threat F6).
   */
  async #resolvePackaging(
    lines: readonly CreateQuoteRequestLine[],
    productById: ReadonlyMap<string, CatalogProductRecord>,
    /** Feature 163 — the request's language tag, the unit and product names' scope language is resolved from. */
    languageTag: string | undefined,
    /**
     * Feature 163 (FR-079, T138) — the channel the line names are asked at
     * (`lineNames`'s), so the unit name is snapshotted in the same scope
     * language as the product name it is appended to.
     */
    channelId: string | null,
  ): Promise<{ packaging: ResolvedPackaging[]; units: CatalogPackagingUnitRecord[] }> {
    const vettedIds = Array.from(
      new Set(lines.filter(carriesPackagingReference).map((line) => line.productId)),
    ).filter((id) => productById.has(id));
    const units =
      vettedIds.length > 0 ? await this.deps.catalogProducts.listPackagingUnitsByProductIds(vettedIds) : [];
    // Feature 174 (FR-030, FR-032) — the unit names snapshotted at the line names' scope. No
    // channel: none asked, the Global names (as `lineNames` asks nothing then).
    const unitNamesAtScope =
      channelId === null || units.length === 0
        ? new Map<string, string | null>()
        : await this.deps.catalogAvailability.effectivePackagingUnitNames(
            units.map((unit) => unit.id),
            { channelId, languageCode: raisedInScopeLanguage(languageTag, channelId) },
          );
    const { lines: packaging, mismatches } = resolveLinePackaging(lines, units, unitNamesAtScope);
    if (mismatches.length > 0) {
      const causes = mismatches.filter((m) => m.cause !== undefined);
      if (causes.length > 0) {
        this.deps.log?.info(
          { lines: causes.map((m) => ({ index: m.index, productId: m.productId, cause: m.cause })) },
          'quote_requests: a packaging unit id did not resolve on a buyer write',
        );
      }
      throw packagingMismatchError(
        mismatches,
        productNames(productById.values(), await this.lineNames([...productById.values()], channelId, languageTag)),
      );
    }
    return { packaging, units };
  }

  /**
   * Feature 155 (FR-012, FR-029) — the minimum check of a buyer's write, after
   * the packaging resolution and before any reference price is resolved or
   * anything is written. `'warn'` is set only by an in-process caller acting
   * for a representative (`CreateForCustomerOptions.minimums`).
   */
  async #assertMinimums(
    lines: readonly OrderMinimumLine[],
    products: Iterable<CatalogProductRecord>,
    packagingUnits: readonly CatalogPackagingUnitRecord[],
    mode: 'enforce' | 'warn',
    /** Feature 163 (FR-100) — the request's channel, whose minimums apply; none = the global ones. */
    channelId: string | null | undefined,
    /** Feature 174 (FR-030) — the request's language tag: a refusal names products at (channel, L). */
    languageTag: string | null | undefined,
  ): Promise<void> {
    const records = await this.#withChannelOrderRules(Array.from(products), channelId);
    const names = productNames(records, await this.lineNames(records, channelId ?? null, languageTag));
    assertQuoteMeetsMinimums(lines, { products: records, packagingUnits }, names, mode);
  }

  /** Feature 163 (FR-100, research R26) — the records with the request channel's minimum and returnable flag. */
  async #withChannelOrderRules(
    records: CatalogProductRecord[],
    channelId: string | null | undefined,
  ): Promise<CatalogProductRecord[]> {
    if (records.length === 0 || !channelId) return records;
    return withChannelOrderRules(
      records,
      await this.deps.catalogAvailability.effectiveOrderRules(
        records.map((record) => record.id),
        channelId,
      ),
    );
  }

  /**
   * After a commit that recorded deliveries, and never before it: a kick for a
   * transaction that then rolled back would wake the worker for nothing.
   */
  private kickNotificationDelivery(): void {
    this.deps.notificationKick?.();
  }

  /**
   * Draws the next business Quote Request ID, or `undefined` when no generator
   * is wired (so the entity placeholder default applies). Shared with
   * RfqAdminService so admin-created RFQs are numbered identically.
   */
  async generateBusinessId(em: EntityManager): Promise<string | undefined> {
    return this.deps.businessId ? this.deps.businessId.generate(em) : undefined;
  }

  /**
   * The VAT each quote shows, by its id (issue #3166): its order's once it has one, else the rates
   * an order placed now would charge. No unwired branch (issue #124): an absent `taxes` surfaces as
   * `MODULE_DISABLED` rather than as a quote silently shown at 0% VAT.
   */
  async vatOfQuotes(
    quotes: readonly QuoteVatSource[],
    productIdsOf: (quoteId: string) => readonly string[],
  ): Promise<Map<string, QuoteVat>> {
    return readQuoteVat(
      {
        orders: this.deps.orders,
        products: this.deps.catalogProducts,
        productTaxRates: this.deps.productTaxRates,
        payerCountries: (paidByAnother) => this.deps.partyCandidates.payerCountries(paidByAnother),
      },
      quotes,
      productIdsOf,
    );
  }

  // -------------------------------------------------------------------------
  // Read paths
  // -------------------------------------------------------------------------

  /**
   * The quote requests **the account itself** raised — `RfqCustomerPort`'s
   * answer, which `customers` reads for a buyer's own list and for one
   * customer's list in the Admin UI. Never widened to the Organization, whoever
   * the account is: that is {@link listVisibleForCustomer}, this module's own
   * storefront list.
   */
  async listForCustomer(ctx: CustomerContext): Promise<QuoteRequestSummary[]> {
    return this.#listSummaries(ctx, false);
  }

  /**
   * `GET /api/v1/quote-requests` — the caller's own quote requests, or every
   * quote request of its Organization when it holds the *Administrator* role
   * (`specs/170-organization-roles/`, FR-041 P2 form, research R-30).
   */
  async listVisibleForCustomer(ctx: CustomerContext): Promise<QuoteRequestSummary[]> {
    return this.#listSummaries(ctx, await this.#seesOrganization(ctx));
  }

  /**
   * `specs/225-quote-decline-reasons/` (FR-038, R-12) — `GET /api/v1/quote-requests?section=…`: the
   * quotes of one section, in the list's order, and how many each section holds. Rows and counts read
   * one `where`, so a quote the caller may not list is never counted.
   */
  async listSectionForCustomer(
    ctx: CustomerContext,
    section: CustomerQuoteRequestSection,
  ): Promise<{ data: QuoteRequestSummary[]; counts: CustomerQuoteRequestSectionCounts }> {
    const em = this.deps.emFactory();
    const where = await this.#customerListWhere(ctx, await this.#seesOrganization(ctx));
    const closed = { status: { $in: [...CLOSED_SECTION_QUOTE_REQUEST_STATUSES] } };
    const current = { status: { $nin: [...CLOSED_SECTION_QUOTE_REQUEST_STATUSES] } };
    const counts = {
      current: await em.count(QuoteRequest, { ...where, ...current }),
      closed: await em.count(QuoteRequest, { ...where, ...closed }),
    };
    return { data: await this.#summariesOf(em, { ...where, ...(section === 'closed' ? closed : current) }), counts };
  }

  /**
   * Whether the caller sees every quote request of its Organization: its role
   * is one of {@link orgWideViewerRoleIds} — until P3 the *Administrator* role
   * (research R-30), never the legacy `role` column. The role is the one the
   * actor carries; absent, the account's own role **in that Organization**,
   * and an account that is not a member there sees nothing of it.
   */
  async #seesOrganization(ctx: CustomerContext): Promise<boolean> {
    const roleId =
      ctx.organizationRoleId ??
      (await this.deps.customerAccounts.findInOrganization(ctx.customerAccountId, ctx.organizationId))
        ?.organizationRoleId ??
      null;
    if (roleId === null) return false;
    return (await this.deps.orgWideViewerRoleIds(ctx.organizationId)).includes(roleId);
  }

  async #listSummaries(ctx: CustomerContext, seesOrganization: boolean): Promise<QuoteRequestSummary[]> {
    return this.#summariesOf(this.deps.emFactory(), await this.#customerListWhere(ctx, seesOrganization));
  }

  async #customerListWhere(ctx: CustomerContext, seesOrganization: boolean) {
    // Feature 056 (T032) — an Organization's administrator sees "their org(s)";
    // the org predicate is enforced by the always-on tenant filter (single-org,
    // or the SUBTREE for a roll-up-enabled head-office login), so we do not pin
    // `ctx.organizationId` here. Anyone else sees only their own RFQs.
    // `specs/192-quote-request-draft-share/` (FR-003) — an operator's quote
    // the customer has not been shared yet is no customer's to list, whoever
    // reads: own account, Organization Administrator or roll-up login.
    const visible = quoteVisibilityWhere(await this.deps.quoteVisibility.current());
    return {
      ...(seesOrganization ? {} : { customerAccountId: ctx.customerAccountId }),
      sharedWithCustomer: true,
      ...(visible !== null ? { $and: [visible] } : {}),
    };
  }

  async #summariesOf(em: EntityManager, where: FilterQuery<QuoteRequest>): Promise<QuoteRequestSummary[]> {
    const rfqs = await em.find(QuoteRequest, where, { orderBy: customerListOrder() });
    if (rfqs.length === 0) return [];

    const items = await em.find(QuoteRequestItem, {
      quoteRequestId: { $in: rfqs.map((r) => r.id) },
    });
    const itemsByRfq = groupBy(items, (i) => i.quoteRequestId);

    const requesterIds = [...new Set(rfqs.map((r) => r.customerAccountId))];
    const requesters = await this.deps.customerAccounts.findByIds(requesterIds);
    const requesterById = new Map(requesters.map((r) => [r.id, r]));

    // The present rates once per Organization, the products and the ordered quotes' order lines in one read each.
    const vatByRfq = await this.vatOfQuotes(rfqs, (id) => (itemsByRfq.get(id) ?? []).map((it) => it.productId));
    return rfqs.map((rfq) => {
      const rfqItems = itemsByRfq.get(rfq.id) ?? [];
      const requester = requesterById.get(rfq.customerAccountId);
      return summarize(rfq, rfqItems, {
        requesterDisplayName: requester ? customerDisplayName(requester) : null,
        vat: vatByRfq.get(rfq.id)!,
      });
    });
  }

  /**
   * `options.language` — the language the reply is answered in (`request.responseLanguage()`): the
   * quote store's name is given in it (199 CR-6). Absent: the channel's default language.
   */
  async getForCustomer(rfqId: string, ctx: CustomerContext, options: { language?: string } = {}): Promise<RfqDto> {
    // command-coverage-ignore: read-tracking side effect — advances
    // last_customer_seen_revision_number on view, not an audited domain mutation.
    const em = this.deps.emFactory();
    const rfq = await this.findVisibleForCustomer(em, rfqId, ctx, { contactAcrossSubtree: true });

    // Compute the response BEFORE bumping last_customer_seen_revision_number.
    // The comparison block must diff against the revision the customer last
    // saw, which is the value as-of-this-read; bumping first would always
    // produce an empty diff.
    const dto = await this.serializeFull(em, rfq, this.customerReader(ctx));
    // 199 FR-024 — the store the quote is ordered in, named as `409 RFQ_CHANNEL_MISMATCH` names
    // it, so the page can say which store a refused conversion needs (the URL carries only a code).
    dto.salesChannelName = rfq.salesChannelId ? await this.#customerChannelName(rfq.id, rfq.salesChannelId, options.language) : null;

    // Side-effect on read: advance last_customer_seen so the next visit
    // reflects what the customer has now seen (FR-035 + US3).
    if (rfq.lastCustomerSeenRevisionNumber < rfq.currentRevisionNumber) {
      rfq.lastCustomerSeenRevisionNumber = rfq.currentRevisionNumber;
      await em.flush();
    }

    return dto;
  }

  // -------------------------------------------------------------------------
  // Create + submit (US1)
  // -------------------------------------------------------------------------

  async createForCustomer(
    ctx: CustomerContext,
    input: CreateQuoteRequest,
    options: CreateForCustomerOptions = {},
  ): Promise<RfqDto> {
    if (input.items.length === 0) {
      throw new HttpError(400, ERROR_CODES.RFQ_EMPTY, 'Quote Request must have at least one line item.');
    }
    // Threat model T6 — an in-process caller's references are checked before
    // anything is read or written, so a malformed one writes nothing.
    if (options.lineReferencePrices) {
      assertValidSuppliedReferences(options.lineReferencePrices, input.items.length);
    }
    const em = this.deps.emFactory();
    // FR-022 / FR-037 — the acting customer is the owner of what they create.
    // After the body is validated and before anything is priced, numbered or
    // persisted, so a refusal writes nothing and draws no business id (T4).
    await this.deps.negotiationPolicy.assertProposalsAllowed(ctx.customerAccountId, input.items, em);
    const productById = await this.#acquirableProductsById(
      input.items.map((it) => it.productId),
      ctx,
      options.languageTag,
      options.salesChannelId,
      options.admitRuleExcluded === true ? true : undefined,
    );
    if (productById.size !== new Set(input.items.map((it) => it.productId)).size) {
      // Issues #227 and #259 — a line the buyer may not see, and a line the
      // request's channel does not publish, are both refused the same way a
      // line naming a product that does not exist is. One message for all
      // three, so the response cannot be used to tell them apart.
      throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'One or more products do not exist.');
    }
    // Issue #3558 — a buyer asks about a variant, not about the product it belongs to.
    if (options.variantsLater !== true) {
      await assertLineVariants(
        this.deps.catalogProducts,
        input.items.map((line) => ({ product: productById.get(line.productId)!, variantId: line.variantId })),
      );
    }

    // Feature 155 (FR-026, FR-012, FR-029) — packaging, then minimums, after
    // the 404 above and before anything is priced, numbered or written.
    // The channel this request is raised on: the reference prices, the stored
    // row and the snapshot names (product and unit) all speak about it.
    const salesChannelId = raisedOnChannelId();
    const { packaging, units } = await this.#resolvePackaging(
      input.items,
      productById,
      options.languageTag,
      salesChannelId,
    );
    const resolvedLines = input.items.map((line, index) => withResolvedPackaging(line, packaging[index]!));
    await this.#assertMinimums(
      quoteMinimumLines(resolvedLines),
      productById.values(),
      units,
      options.minimums ?? 'enforce',
      options.salesChannelId,
      options.languageTag,
    );

    // FR-001 / FR-008 — each line's reference, for the request's owner on the
    // channel it is raised on; a cart conversion supplies its own snapshot.
    // Resolved before any write: a pricing failure leaves no reference and
    // never blocks the request (research R2).
    const references = await resolveReferencePrices(this.deps.buyerLinePrices, {
      owner: { customerAccountId: ctx.customerAccountId, organizationId: ctx.organizationId },
      salesChannelId,
      lines: input.items,
      ...(options.lineReferencePrices ? { supplied: options.lineReferencePrices } : {}),
    });
    const capturedAt = new Date();

    const lineNames = await this.lineNames([...productById.values()], salesChannelId, options.languageTag);
    const variantLabels = await this.lineVariantLabels(
      input.items.map((line) => line.variantId),
      salesChannelId,
      options.languageTag,
    );
    // Issue #303 — decided here, once: the raised-on channel's currency.
    const lineCurrency = await channelCurrency(em, salesChannelId);

    const lines = input.items.map((lineInput, index): QuoteRequestBuyerLine => {
      const product = productById.get(lineInput.productId)!;
      const unit = packaging[index]!;
      // Feature 043 — append the packaging-unit name to the snapshot name so
      // RFQ views show "<name> (Paleta)", and persist the structured snapshot.
      // Feature 155 (FR-026) — the name and base quantity are the catalogue
      // unit's, beside its id; a line naming no unit stores plain pieces.
      // Feature 163 (FR-017 d, N2) — the name is the one the buyer saw: the
      // effective name at the request's (channel, language).
      const baseName = lineNames.get(product.id) || product.name;
      return {
        productId: product.id,
        productName: unit.packagingUnitName ? `${baseName} (${unit.packagingUnitName})` : baseName,
        productSlug: product.slug,
        variantId: lineInput.variantId ?? null,
        variantLabel: lineInput.variantId ? (variantLabels.get(lineInput.variantId) ?? null) : null,
        quantity: lineInput.quantity,
        packagingUnitId: unit.packagingUnitId,
        packagingUnitName: unit.packagingUnitName,
        packagingUnitBaseQuantity: unit.packagingUnitBaseQuantity,
        desiredUnitPrice: lineInput.desiredUnitPrice !== undefined ? unitPriceText(lineInput.desiredUnitPrice) : null,
        lineNote: lineInput.lineNote ?? null,
        lineCurrency,
        ...referenceColumns(references[index] ?? null, capturedAt),
        // Feature 159 — the request's order, stored (ungrouped: one section).
        position: index,
      };
    });

    // Issue #1906 — the write is a Command, `quote_request.create`, hookable
    // for both phases: a `beforeCommit` hook may veto it or set its assignee
    // before the operators' notifications are fixed. The request, its lines,
    // revision 1, its two history entries and the records naming `submitted`
    // commit together, or none of them does
    // (`specs/179-rfq-and-customer-notifications/` FR-001); `rfq.created.v1`
    // is announced on the commit.
    const customer = { customerAccountId: ctx.customerAccountId, organizationId: ctx.organizationId };
    // Only somebody the rule narrows: whoever sees every quote anyway leaves the request the
    // customer's alone, so `crm` keeps giving its Opportunity to the Organization's owner.
    const createdByAdminUserId = (await this.deps.quoteVisibility.current())?.adminUserId ?? null;
    const rfq = await this.deps.commandBus.run(
      makeBuyerCreateQuoteRequestCommand(
        await this.#buyerCommandDeps('submitted', { customer, salesChannelId, createdByAdminUserId }),
        {
          customer,
          salesChannelId,
          currency: lineCurrency,
          createdByAdminUserId,
          headerNote: input.headerNote ?? null,
          lines,
        },
      ),
    );
    this.kickNotificationDelivery();

    return this.serializeFull(this.deps.emFactory(), rfq, this.customerReader(ctx));
  }

  // -------------------------------------------------------------------------
  // Customer-side patch on a Pending RFQ that no internal user has touched yet
  // -------------------------------------------------------------------------

  async patchDraft(
    rfqId: string,
    ctx: CustomerContext,
    body: PatchQuoteRequest,
    expectedVersion: number | null,
    /**
     * The language a refusal names a product in (feature 155, D3/D4); the
     * channel the buyer's route resolved and the request's language tag, which
     * the lines' scope language is resolved from (feature 163,
     * `CreateForCustomerOptions.languageTag`).
     */
    options: { language?: string | undefined; languageTag?: string | undefined; salesChannelId?: string | undefined } = {},
  ): Promise<RfqDto> {
    const em = this.deps.emFactory();
    const rfq = await this.findVisibleForCustomer(em, rfqId, ctx);
    // `specs/219-quote-base-document/` (FR-054) — after visibility, before the status.
    assertNotSuperseded(rfq);
    if (rfq.status !== 'Pending') {
      throw new HttpError(409, ERROR_CODES.RFQ_NOT_DRAFT, 'Quote Request is not editable.');
    }

    // FR-038 / research R15 — a cheap refusal before anything else is read;
    // repeated inside the row lock below, which is the check that counts.
    await assertDraftOpenForCustomer(em, rfq.id, rfq.awaitingCustomerRevisionAcceptance);

    if (expectedVersion !== null && rfq.version !== expectedVersion) {
      throw new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'Quote Request was updated concurrently.');
    }

    // FR-022 — a cheap refusal before the line rewrite is priced, so a refused
    // edit costs no call into `price_lists`. A display-style read in the
    // caller's scope, so it writes no escape-hatch row; repeated, authoritative
    // and audited, inside the row lock below, which is the check that counts.
    await this.deps.negotiationPolicy.precheckProposalsAllowed(rfq.customerAccountId, body.items, em);

    // Everything the line rewrite needs is read and priced before the row is
    // taken: the reference is a call into `price_lists`, and the lock is held
    // for the row's own write only. What was read here is what is rewritten —
    // every write to a request bumps its `version`, and the Command refuses
    // the change if the version it locks is not the one read here.
    let rewrite: QuoteRequestDraftRewrite | null = null;
    if (body.items) {
      const productById = await this.#acquirableProductsById(
        body.items.map((it) => it.productId),
        ctx,
        options.languageTag,
        options.salesChannelId,
      );
      if (productById.size !== new Set(body.items.map((it) => it.productId)).size) {
        // Issues #227 and #259 — see `createForCustomer`. A revision may not
        // add a line the original submission could not have carried, on either
        // axis.
        throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'One or more products do not exist.');
      }
      // Feature 159 — in display order (the order the buyer saw), with the
      // stored groups a paired line keeps (R-13).
      const { lines: existing, groups: storedGroups } = await loadArrangedQuoteLines(em, rfq.id);
      // Feature 155 (FR-026) — packaging resolved against the catalogue
      // before the pairing, which reads the **resolved** name: a line naming
      // its unit by id alone pairs with the stored row of that unit.
      const { packaging, units } = await this.#resolvePackaging(
        body.items,
        productById,
        options.languageTag,
        rfq.salesChannelId ?? null,
      );
      const resolvedLines = body.items.map((line, index) => withResolvedPackaging(line, packaging[index]!));

      // Research R5.3 — pair by product, variant, packaging name, position.
      const { paired } = pairLines(existing, resolvedLines, 'customer');
      // Issue #3558 — a line stored before a variant was asked for stays editable; the seller sets it.
      await assertLineVariants(
        this.deps.catalogProducts,
        body.items.flatMap((line, index) => {
          const row = paired[index];
          return row && (row.variantId ?? null) === (line.variantId ?? null)
            ? []
            : [{ product: productById.get(line.productId)!, variantId: line.variantId }];
        }),
      );

      // A paired line whose product, variant, quantity and packaging unit are
      // unchanged keeps its stored reference; every other line is priced
      // afresh — for the request's **owner**, on the channel it was raised on,
      // never for the acting user (an organization administrator editing a
      // colleague's draft prices it as the colleague would pay).
      //
      // Feature 155 (FR-031 (b)) — the same predicate exempts the line from the
      // minimums: an unchanged line is not refused, and still counts toward its
      // product's total. Judged before pricing (FR-029).
      const keeps = draftEditExemptions(paired, resolvedLines);
      await this.#assertMinimums(
        quoteMinimumLines(resolvedLines, keeps),
        productById.values(),
        units,
        'enforce',
        rfq.salesChannelId,
        options.languageTag,
      );
      const toResolve = resolvedLines.filter((_, index) => !keeps[index]);
      const resolved = await resolveReferencePrices(this.deps.buyerLinePrices, {
        owner: { customerAccountId: rfq.customerAccountId, organizationId: rfq.organizationId },
        salesChannelId: rfq.salesChannelId ?? null,
        lines: toResolve,
      });
      const capturedAt = new Date();
      let next = 0;
      const references: ReferenceColumns[] = body.items.map((_, index) =>
        keeps[index]
          ? storedReferenceColumns(paired[index]!)
          : referenceColumns(resolved[next++] ?? null, capturedAt),
      );

      // Issue #303, `specs/199-quote-request-parties/` FR-020 — every line takes the
      // request's stored document currency.
      const lineCurrency = rfq.currency;
      // Feature 163 — the names the edited lines snapshot (FR-017 d).
      const lineNames = await this.lineNames(
        [...productById.values()],
        rfq.salesChannelId ?? null,
        options.languageTag,
      );
      const variantLabels = await this.lineVariantLabels(
        body.items.map((line) => line.variantId),
        rfq.salesChannelId ?? null,
        options.languageTag,
      );
      // Feature 159 (R-13, FR-025) — a customer body carries no grouping: a
      // paired line keeps its group, a new line is ungrouped, no group changes;
      // positions follow the body order within each section.
      const grouping = planLineGrouping({ storedGroups, body: { items: body.items.map(() => ({})) }, pairedRows: paired });
      // Spec 208 (research R-3, FR-022) — a customer body carries no
      // separators: the stored ones are re-anchored to the lines they preceded.
      const separators = await loadQuoteSeparators(em, rfq.id);
      const separatorPlan = planSeparators({
        storedGroups,
        storedLines: existing,
        storedSeparators: separators,
        pairedRows: paired,
        grouping,
        body: {},
      });
      const lines = body.items.map((lineInput, index): QuoteRequestItemDraft => {
        const product = productById.get(lineInput.productId)!;
        const row = paired[index] ?? null;
        const unit = packaging[index]!;
        // FR-035 — packaging stored with the name suffix `createForCustomer`
        // writes; feature 155 (FR-026) — the catalogue unit's, beside its id;
        // feature 163 — the effective name at the request's (channel, language).
        const baseName = lineNames.get(product.id) || product.name;
        return {
          quoteRequestId: rfq.id,
          productId: product.id,
          productName: unit.packagingUnitName ? `${baseName} (${unit.packagingUnitName})` : baseName,
          productSlug: product.slug,
          variantId: lineInput.variantId ?? null,
          variantLabel:
            (row !== null && (row.variantId ?? null) === (lineInput.variantId ?? null) ? row.variantLabel : null) ??
            (lineInput.variantId ? variantLabels.get(lineInput.variantId) : null) ??
            null,
          quantity: lineInput.quantity,
          packagingUnitId: unit.packagingUnitId,
          packagingUnitName: unit.packagingUnitName,
          packagingUnitBaseQuantity: unit.packagingUnitBaseQuantity,
          // Threat model T5 — an omitted proposal on a paired line is kept.
          desiredUnitPrice: carriedProposal(lineInput.desiredUnitPrice, row),
          lineNote: lineInput.lineNote ?? null,
          // Spec 208 (FR-002) — the representative's description is not the
          // customer's to write: a paired line keeps it, a new line has none.
          lineDescription: row?.lineDescription ?? null,
          lineCurrency,
          ...references[index]!,
          groupId: plannedGroupId(grouping.lines[index]!.group),
          position: grouping.lines[index]!.position,
        };
      });
      rewrite = {
        existingLineIds: existing.map((line) => line.id),
        lines,
        separatorPlan,
        // No group changes on this path, so a planned group is a stored one;
        // a new one would mean the plan and this path disagree — refuse it.
        groupIdOf: (group) => {
          if (group === null) return null;
          if (group.kind === 'new') {
            throw new Error(`patchDraft: separator plan names a new group "${group.key}" on a path that creates none`);
          }
          return group.id;
        },
      };
    }

    // Issue #2474 — the write and its one audit entry are the Command
    // `quote_request.patch_draft`, on the row taken `for update` at the version
    // read here. Inside it, before anything is written: threat model T3 — an
    // admin `modify` commits its revision and lines before it appends its
    // event, so the draft guard is asked again, of what is committed now; and
    // FR-022 / FR-037 — the lock of the request's **owner**, not of whoever is
    // editing (an organization administrator editing a colleague's draft is
    // held to the colleague's value), asked of the body as sent: the rewrite's
    // lines also carry the stored proposals an edit omits (T5), which are not a
    // proposal being made (T4).
    const edited = await this.deps.commandBus.run(
      makeBuyerPatchDraftCommand(
        { negotiationPolicy: this.deps.negotiationPolicy },
        {
          quoteRequest: rfq,
          ownerCustomerAccountId: rfq.customerAccountId,
          proposals: body.items,
          headerNote: body.headerNote,
          rewrite,
        },
      ),
    );

    // Feature 159 — the revision records the lines in display order. Read on
    // a fresh EntityManager: `em` still holds the lines and the row as read.
    const after = this.deps.emFactory();
    const items = (await loadArrangedQuoteLines(after, edited.id)).lines;
    const previousRevision = await this.deps.revisionService.byNumber(
      edited.id,
      edited.currentRevisionNumber - 1,
    );
    const revision = await this.deps.revisionService.record({
      rfq: edited,
      items,
      actor: { customerAccountId: ctx.customerAccountId },
      previousRevisionId: previousRevision?.id ?? null,
    });

    const diff = previousRevision
      ? this.deps.revisionService.diffRevisions({
          beforeHeaderNote: previousRevision.headerNoteSnapshot ?? null,
          afterHeaderNote: edited.headerNote ?? null,
          beforeItems: previousRevision.itemsSnapshot,
          afterItems: revision.itemsSnapshot,
        })
      : [];

    const evt = await this.deps.eventService.append({
      quoteRequestId: edited.id,
      eventType: 'modified',
      actor: { customerAccountId: ctx.customerAccountId, roleLabel: 'Customer' },
      payload: { type: 'modified', diff },
      revisionId: revision.id,
    });
    void evt;

    return this.serializeFull(after, edited, this.customerReader(ctx));
  }

  // -------------------------------------------------------------------------
  // Resubmit (US1) — clones the original at the customer's current price list
  // -------------------------------------------------------------------------

  async resubmit(
    rfqId: string,
    ctx: CustomerContext,
    body: ResubmitQuoteRequest,
    /**
     * The language a refusal names a product in (feature 155, D3/D4); the
     * channel the buyer's route resolved and the request's language tag, which
     * the lines' scope language is resolved from (feature 163,
     * `CreateForCustomerOptions.languageTag`).
     */
    options: { language?: string | undefined; languageTag?: string | undefined; salesChannelId?: string | undefined } = {},
  ): Promise<RfqDto> {
    const em = this.deps.emFactory();
    const sourceRfq = await this.findVisibleForCustomer(em, rfqId, ctx);

    // Feature 159 — copied in the order the buyer saw them; no group is copied (FR-026).
    const sourceItems = (await loadArrangedQuoteLines(em, sourceRfq.id)).lines;
    if (sourceItems.length === 0) {
      throw new HttpError(400, ERROR_CODES.RFQ_EMPTY, 'Source RFQ has no items.');
    }

    // Issue #259 — a resubmit is raised on *this* request's channel, not the
    // source RFQ's (see `salesChannelId` below), so without this it is the
    // one-hop bypass of every other seam on this list: raise a quote on the
    // channel that publishes the product, resubmit it with another channel's
    // header, and the line arrives in a pipeline that does not sell it. Copying
    // the lines is what makes it invisible — nothing here names a product id
    // the caller supplied.
    //
    // Whole-request 404, the same answer `createForCustomer` gives, because a
    // resubmit *is* a create over lines the buyer already chose.
    // Feature 163 — and every other reason a line is not acquirable here, now.
    const acquirable = await this.#acquirableProductsById(
      Array.from(new Set(sourceItems.map((it) => it.productId))),
      ctx,
      options.languageTag,
      options.salesChannelId,
    );
    if (sourceItems.some((it) => !acquirable.has(it.productId))) {
      throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'One or more products do not exist.');
    }

    // Feature 155 (FR-031 (c), FR-029) — judged as a new submission, before
    // pricing: pieces only (no packaging is copied below), no exemption. The
    // records are those of the buyer's own request's products; a product with
    // no record is the unknown-product 404 (FR-037).
    const sourceProducts = await this.deps.catalogProducts.findByIds(
      Array.from(new Set(sourceItems.map((it) => it.productId))),
    );
    await this.#assertMinimums(
      resubmitMinimumLines(sourceItems),
      sourceProducts,
      [],
      'enforce',
      options.salesChannelId,
      options.languageTag,
    );

    // The resubmit is its own request, so it is raised on the channel *this*
    // request resolved to — not the one the source RFQ carries. A buyer who
    // asks again from a different storefront asked from there. Its references
    // are resolved afresh on that channel, for the caller, who is its owner
    // (FR-001; spec Assumptions).
    const salesChannelId = raisedOnChannelId();
    const references = await resolveReferencePrices(this.deps.buyerLinePrices, {
      owner: { customerAccountId: ctx.customerAccountId, organizationId: ctx.organizationId },
      salesChannelId,
      lines: sourceItems,
    });
    const capturedAt = new Date();

    // Issue #1906 — the write is a Command, `quote_request.resubmit`, hookable
    // for both phases like the create: a `beforeCommit` hook may veto it or set
    // the new request's assignee before the operators' notifications are fixed.
    // A re-submitted request is numbered like any other, never with the
    // entity's `QR-<uuid>` placeholder; it and everything naming it commit
    // together (FR-001). The source request is not written.
    const customer = { customerAccountId: ctx.customerAccountId, organizationId: ctx.organizationId };
    const newRfq = await this.deps.commandBus.run(
      makeBuyerResubmitQuoteRequestCommand(await this.#buyerCommandDeps('resubmitted', { customer, salesChannelId }, sourceRfq), {
        customer,
        salesChannelId,
        // `specs/199-quote-request-parties/` FR-020 — the source request's stored currency.
        currency: sourceRfq.currency,
        headerNote: body.headerNote ?? null,
        sourceQuoteRequestId: sourceRfq.id,
        lines: sourceItems.map((src, index) => ({
          productId: src.productId,
          productName: src.productName,
          productSlug: src.productSlug ?? null,
          variantId: src.variantId ?? null,
          variantLabel: src.variantLabel ?? null,
          quantity: src.quantity,
          desiredUnitPrice: null,
          lineNote: src.lineNote ?? null,
          lineCurrency: sourceRfq.currency,
          ...referenceColumns(references[index] ?? null, capturedAt),
          // Feature 159 — the order the buyer was shown, ungrouped (FR-026).
          position: index,
        })),
      }),
    );
    this.kickNotificationDelivery();

    return this.serializeFull(this.deps.emFactory(), newRfq, this.customerReader(ctx));
  }

  /**
   * What the buyer's two submission Commands write through (issue #1906), read
   * before their transaction opens: the number's prefix and suffix, the parties,
   * the representative kept from the request submitted again and who is told. With the transaction open each of these would take a second
   * connection, and as many submissions at once as the pool has connections
   * would wait for each other.
   */
  async #buyerCommandDeps(
    change: 'submitted' | 'resubmitted',
    input: Pick<QuoteRequestBuyerCreateInput, 'customer' | 'salesChannelId' | 'createdByAdminUserId'>,
    /** The request submitted again, whose representative the new one may keep. */
    source?: Pick<QuoteRequest, 'organizationId' | 'assignedAdminUserId'>,
  ): Promise<QuoteRequestBuyerCommandDeps> {
    const { customer } = input;
    const parties = await this.deps.partyCandidates.resolve(customer.organizationId, input.salesChannelId);
    const drawBusinessId = await this.deps.businessId?.prepare();
    const keptRepresentative =
      source?.organizationId === customer.organizationId ? await representativeKeptOnResubmit(this.deps, source) : null;
    const notificationSides = await this.deps.notificationService.sidesOf(change, {
      ...customer,
      createdByAdminUserId: input.createdByAdminUserId ?? null,
      assignedAdminUserId: keptRepresentative,
    });
    return {
      generateBusinessId: async (within) => drawBusinessId?.(within),
      revisionService: this.deps.revisionService,
      eventService: this.deps.eventService,
      notificationService: this.deps.notificationService,
      assigneeEligibility: this.deps.assigneeEligibility,
      salesRepAssignment: this.deps.salesRepAssignment,
      partyCandidates: { resolve: async () => parties },
      keptRepresentative,
      notificationSides,
    };
  }

  // -------------------------------------------------------------------------
  // Accept / reject revision (US3 — also handles Created from admin per US4)
  // -------------------------------------------------------------------------

  async acceptRevision(
    rfqId: string,
    ctx: CustomerContext,
    expectedRevisionNumber: number,
  ): Promise<RfqDto> {
    return this.respondToRevision(rfqId, ctx, expectedRevisionNumber, 'accept');
  }

  async rejectRevision(
    rfqId: string,
    ctx: CustomerContext,
    expectedRevisionNumber: number,
    reason: string | undefined,
  ): Promise<RfqDto> {
    return this.respondToRevision(rfqId, ctx, expectedRevisionNumber, 'reject', reason);
  }

  private async respondToRevision(
    rfqId: string,
    ctx: CustomerContext,
    expectedRevisionNumber: number,
    decision: 'accept' | 'reject',
    reason?: string,
  ): Promise<RfqDto> {
    const em = this.deps.emFactory();
    const rfq = await this.findVisibleForCustomer(em, rfqId, ctx, { contactAcrossSubtree: true });
    // `specs/219-quote-base-document/` (FR-054) — after visibility, before the status.
    assertNotSuperseded(rfq);

    if (rfq.status !== 'Pending' && rfq.status !== 'Created from admin') {
      throw new HttpError(409, ERROR_CODES.RFQ_NOT_QUOTED, 'Quote Request is not awaiting your decision.');
    }
    // Accepting is the buyer's answer to an offer, so there has to be one.
    // A request the buyer raised sits in `Pending` from the moment it is
    // submitted, and the status alone does not say whether the seller has
    // answered it — see `sellerHasOffered`.
    //
    // **Only the accept half**, for the reason the deadline below gives:
    // declining commits nobody to a price, and it is how a buyer withdraws a
    // request nobody has answered yet.
    if (decision === 'accept' && !sellerHasOffered(rfq)) {
      throw new HttpError(409, ERROR_CODES.RFQ_NOT_QUOTED, 'Quote Request is not awaiting your decision.');
    }
    // The offer the operator dated stops being acceptable on the date both
    // parties were shown — restored 2026-08-29, see `validityHasLapsed`.
    //
    // **Only the accept half.** Declining a lapsed offer consumes no price the
    // seller committed to, and refusing it would leave the buyer no way to
    // clear a row they have already been told is dead. Their other way forward,
    // `resubmit`, raises a new request at current prices and copies no
    // deadline; neither is reached by this rule.
    //
    // Ahead of the revision-number CAS deliberately: once the deadline has
    // passed, answering `VERSION_CONFLICT` — "refresh and try again" — would
    // send the buyer round a loop that has no way out.
    if (decision === 'accept' && validityHasLapsed(rfq, Date.now())) {
      throw new HttpError(
        410,
        ERROR_CODES.RFQ_EXPIRED,
        'This quote is no longer valid — its validity period has ended.',
      );
    }
    if (rfq.currentRevisionNumber !== expectedRevisionNumber) {
      throw new HttpError(
        409,
        ERROR_CODES.VERSION_CONFLICT,
        'Quote Request was revised again — refresh and try again.',
      );
    }
    // An offer is acceptable once it is a price for every line. An operator's
    // revision does not have to carry one — `modify` accepts a note alone, and
    // a line with `agreedUnitPrice: null` — and accepting it would approve a
    // request nobody can order from. After the revision pin, so the buyer is
    // judged on the revision they are looking at.
    if (decision === 'accept') {
      const lines = await em.find(QuoteRequestItem, { quoteRequestId: rfq.id }, { orderBy: LINE_STORAGE_ORDER });
      if (hasUnpricedLine(lines)) throw quoteIncompleteError();
    }

    const now = new Date();
    // FR-001 — the answer, its two history entries and the records naming the
    // terminal one commit together, with the one audit entry: the Command
    // `quote_request.respond_to_revision` (issue #2474), on the row taken `for
    // update` at the version read here.
    const answered = await this.deps.commandBus.run(
      makeBuyerRespondToRevisionCommand(
        { eventService: this.deps.eventService, notificationService: this.deps.notificationService },
        {
          quoteRequest: rfq,
          customerAccountId: ctx.customerAccountId,
          decision,
          reason,
          revisionNumber: rfq.currentRevisionNumber,
          now,
        },
      ),
    );
    this.kickNotificationDelivery();

    if (decision === 'accept') {
      this.deps.events.emit('rfq.approved.v1', {
        eventId: randomUUID(),
        occurredAt: now.toISOString(),
        rfqId: rfq.id,
      });
    } else {
      this.deps.events.emit('rfq.canceled.v1', {
        eventId: randomUUID(),
        occurredAt: now.toISOString(),
        rfqId: rfq.id,
        reason: reason ?? null,
      });
    }

    // A fresh EntityManager: `em` still holds the row as read.
    return this.serializeFull(this.deps.emFactory(), answered, this.customerReader(ctx));
  }

  // -------------------------------------------------------------------------
  // Convert to order (US5)
  // -------------------------------------------------------------------------

  /**
   * Seed the customer's basket on the quote's channel (T037; a legacy quote on
   * no channel: `salesChannelId`, the channel of the caller's request) with the
   * approved quote's agreed lines. A customer holds one basket per channel
   * (`specs/154-sales-channel-access/`), so the basket seeded is the one of the
   * store the quote was agreed in, and the buyer checks out there.
   */
  async convertToOrder(
    rfqId: string,
    ctx: CustomerContext,
    salesChannelId: string,
    /** The language the refusal is answered in: `409 RFQ_CHANNEL_MISMATCH` names the store in it (199 CR-6). */
    options: { language?: string } = {},
  ): Promise<{ cartId: string; checkoutUrl: string }> {
    const em = this.deps.emFactory();
    const rfq = await this.findVisibleForCustomer(em, rfqId, ctx, { contactAcrossSubtree: true });
    // The status first (fix round item 5): a quote that is not approved answers as such.
    assertApprovedForBasket(rfq);
    // `specs/199-quote-request-parties/` FR-009b, fallback B (research R-05, T003): `orders`
    // places for the caller's Organization, so a head-office contact's basket could never be
    // placed at the branch's agreed prices. The branch converts, or the operator after handing
    // the contact over to a branch account (P7 = A).
    if (rfq.organizationId !== ctx.organizationId) {
      throw new HttpError(
        409,
        ERROR_CODES.RFQ_PARTY_CHANGE_NOT_ALLOWED,
        'This quote belongs to a branch, so a user of that branch or the sales representative converts it.',
        { code: 'head_office_contact' },
      );
    }
    // `specs/199-quote-request-parties/` T037 (FR-024, research R-09) — the quote's channel, as
    // `prepareCustomerBasket` already seeds: its lines are priced in that channel's currency. A
    // legacy quote recorded on no channel keeps the channel converted on. Refused before anything
    // is written when the buyer could not reach that channel's checkout.
    const basketChannelId = rfq.salesChannelId ?? salesChannelId;
    const storefront = basketChannelId === salesChannelId ? '' : await this.#conversionStorefront(basketChannelId, options.language);
    // Issue #2474 — the seed and its one audit entry are the Command
    // `quote_request.convert_to_order`; the basket itself commits in `carts`.
    const seeded = await this.deps.commandBus.run(
      makeBuyerConvertToOrderCommand({
        quoteRequestId: rfq.id,
        seed: (within) =>
          this.seedBasketFromApproved(within, rfq, {
            customerAccountId: ctx.customerAccountId,
            organizationId: ctx.organizationId,
            salesChannelId: basketChannelId,
          }),
      }),
    );
    const cartId = seeded.cartId;

    return {
      cartId,
      checkoutUrl: `${storefront}/checkout?cartId=${cartId}&fromRfq=${rfq.id}`,
    };
  }

  /**
   * The quote's store name for the buyer's quote detail (FR-024). It only words one refusal
   * sentence, so a channel read that fails does not fail the quote page (checkpoint B S-should-1):
   * the error is logged in full and the name is served as `null`, the D3 unnamed sentence.
   */
  async #customerChannelName(quoteRequestId: string, salesChannelId: string, language: string | undefined): Promise<string | null> {
    try {
      return quoteChannelName(await this.deps.conversionChannels.getById(salesChannelId), language);
    } catch (err) {
      const context = { err, quoteRequestId, salesChannelId };
      const message = "quote_requests: the quote's sales channel could not be read for its name; served without one";
      if (this.deps.log) this.deps.log.error(context, message);
      else console.error(message, context);
      return null;
    }
  }

  /**
   * The storefront origin a conversion onto another channel sends the buyer to (T037, D1): the
   * channel's own address, validated. None, or one that fails the check: `409 RFQ_CHANNEL_MISMATCH`
   * (D3: named, or the `unnamed` variant).
   */
  async #conversionStorefront(salesChannelId: string, language: string | undefined): Promise<string> {
    const origin = conversionStorefrontOrigin(await this.deps.conversionChannels.storefrontUrl(salesChannelId), {
      allowHttp: this.deps.conversionChannels.allowHttp,
    });
    if (origin !== null) return origin;
    throw channelMismatchError(salesChannelId, quoteChannelName(await this.deps.conversionChannels.getById(salesChannelId), language));
  }

  /**
   * Seed `owner`'s basket on `owner.salesChannelId` with an approved request's
   * lines at the agreed unit prices — the rules a conversion is held to, in one
   * place. The customer's own conversion calls it for the caller on the
   * channel they convert on; the admin's `prepareCustomerBasket` (issue #170)
   * for the customer who owns the request, on the channel it was raised on.
   * Records nothing itself: each caller runs it inside its own Command
   * (`quote_request.convert_to_order`, `.prepare_customer_basket`), whose entry
   * is the record of the seed.
   *
   * One basket line per quote line, with one exception
   * (`specs/205-quote-conversion-line-consolidation/`): with
   * `quote_requests.consolidate_lines_on_conversion` on for `owner.salesChannelId`, lines of one
   * product, variant, agreed price and currency are folded into one line here
   * (`consolidateSeedLines`). It is the only place a conversion departs from one line per quote
   * line; `carts.replaceItemsForCustomer` keeps its own "never merged" rule, which reorder relies on.
   */
  async seedBasketFromApproved(
    em: EntityManager,
    rfq: QuoteRequest,
    owner: { customerAccountId: string; organizationId: string; salesChannelId: string },
    /** Issue #3558 — who reads the refusal of a line without a variant: the seller completes it. */
    audience: 'customer' | 'operator' = 'customer',
  ): Promise<{ cartId: string; itemCount: number; quoteLineCount: number; consolidateLines: boolean }> {
    assertApprovedForBasket(rfq);
    // `specs/219-quote-base-document/` (FR-054) — asked again on the row as locked, `for share`, on
    // the seeding Command's transaction: a share that closes this quote holds it `for update`, so a
    // closure and a seed take turns, and a seed after the closure is refused for it.
    const locked = await readRowUnderLock(em, rfq.id, 'share');
    if (locked) assertApprovedForBasket(locked);
    // The seller's price commitment is *consumed* here, not at acceptance:
    // this is the call that seeds a cart at `agreedUnitPrice`, which `orders`
    // then copies onto the order line without recomputing. So the deadline
    // binds here too, and this is the site that made "expires <date>" a
    // sentence with no consequence — an accepted quote is `Approved`, and the
    // expiry worker sweeps only `Pending` / `Created from admin`, so nothing
    // in the platform ever reached this row again.
    //
    // Issue #167 (owner ruling of 2026-11-02) — and not only here. The
    // commitment is consumed when the order is *placed*, so `orders` reads this
    // request again at placement, through `quoteRequestReadPort`, for every
    // basket line still priced at its agreement, and refuses with the same
    // code once the date has passed: a basket seeded inside the window cannot
    // be ordered at the agreed prices after it; a new quote must be issued.
    //
    // `QUOTE_VALIDITY_ENDED` rather than `RFQ_EXPIRED`: the buyer here already
    // made their decision inside the window and it is the *quote* that has run
    // out, which is a different sentence and a different remedy from an offer
    // that lapsed undecided. The split is
    // `specs/001-b2b-platform-foundation/contracts/quote_requests.contract.md`'s
    // own — `410 RFQ_EXPIRED` on accept, `410 QUOTE_VALIDITY_ENDED` on
    // convert — restored rather than invented.
    if (validityHasLapsed(rfq, Date.now())) {
      throw new HttpError(
        410,
        ERROR_CODES.QUOTE_VALIDITY_ENDED,
        'The accepted quote is no longer valid — its validity period has ended.',
      );
    }

    // Feature 159 — the basket is seeded in the quote's display order.
    const items = (await loadArrangedQuoteLines(em, rfq.id)).lines;
    if (items.length === 0) {
      throw new HttpError(409, ERROR_CODES.RFQ_EMPTY, 'Quote Request has no items.');
    }

    // The basket is seeded at the agreed unit price and at nothing else. A
    // line the seller never priced has no price to seed, so the conversion is
    // refused rather than given one: `orders` copies the basket's unit price
    // onto the order line without recomputing it, which makes this the last
    // place the question can be asked.
    //
    // Both routes into `Approved` already refuse an unpriced line. This is
    // the same rule held where the price is consumed, so it also covers a row
    // approved before they did and any route added after them.
    const lines = items.map((it) => {
      if (it.agreedUnitPrice == null) throw quoteIncompleteError();
      return {
        productId: it.productId,
        ...(it.variantId ? { variantId: it.variantId } : {}),
        quantity: it.quantity,
        unitPrice: it.agreedUnitPrice.toString(),
        currency: it.lineCurrency,
      };
    });

    // Validate every line's product is still resolvable. The spec edge
    // case "product archived between approve and convert" maps to a 409
    // here so the customer is forced to contact the rep.
    //
    // **No sales-channel filter here, by an owner ruling of 2026-08-21**
    // (issue #259) — a decision, not the seam that was missed. The other three
    // write paths in this service grew one in that issue and this one did not,
    // for two reasons:
    //
    //  1. A conversion names **no product the caller supplied**. It re-acquires
    //     the lines of a quote an operator *approved*, at the unit prices they
    //     agreed — a commitment the seller has already made. `createForCustomer`
    //     and `patchDraft` filter because they take ids from the buyer;
    //     `resubmit` filters because it raises a **new** quote on the current
    //     request's channel. This raises nothing: it hands the agreed lines to
    //     `carts.replaceItemsForCustomer`.
    //  2. Refusing would strand the buyer. An approved quote they cannot act on
    //     is worse than one converted on a storefront that does not list the
    //     line, and the only channel this operation could honestly be judged
    //     against is the one the quote was raised on (`rfq.salesChannelId`),
    //     which the buyer has no way to switch back to from here.
    //
    // The sibling ruling covers `orders`' reorder, which re-acquires a placed
    // order's lines through the same port; its comment carries the second-order
    // consequence that makes the obvious fix wrong there.
    //
    // Feature 163, P-3 = A (2026-10-26) — "archived" is now `archivedAt`, which
    // `findByIds` does not filter, so the edge case above is asked of it here.
    // Archived is global and not the channel question the ruling exempts; the
    // seeded basket's placement would refuse the line anyway (consumers.md row
    // 14), and this answers before the basket is cleared.
    const productIds = items.map((it) => it.productId);
    const products = (await this.deps.catalogProducts.findByIds(productIds)).filter(isNotArchived);
    if (products.length !== new Set(productIds).size) {
      throw new HttpError(
        409,
        ERROR_CODES.PRODUCT_NOT_FOUND,
        'One or more Quote Request line products are no longer available.',
      );
    }

    // Issue #3558 — a quote agreed before its lines named variants, or whose variant was deleted.
    const variantMissing = await missingVariantRefusal(this.deps.catalogProducts, { lines: items });
    if (variantMissing) throw audience === 'operator' ? variantMissing : awaitingSellerError();

    // `specs/205-quote-conversion-line-consolidation/` — read after every refusal above and before
    // the basket is cleared, for the basket's own channel (FR-003, FR-018). A read that fails throws
    // here, so the basket is left as it was (research R-6). Off passes `lines` through untouched.
    const consolidate = (await this.deps.resolveConsolidateLinesOnConversion?.(owner.salesChannelId)) ?? false;
    const seedLines = consolidateSeedLines(lines, { consolidate });

    // Get-or-create the customer's active cart, clear it, and reseed at the
    // RFQ's agreed unit prices. The orders module copies `CartItem.unitPrice`
    // straight onto `OrderItem.unitPrice` (no recomputation), so the negotiated
    // price flows through unchanged.
    //
    // Feature 075, Phase C — one port call where this module used to create a
    // `Cart` and hand-build `CartItem` rows in `carts`' tables. The
    // clear-then-seed rule and the `lastActivityAt` bookkeeping now live once,
    // inside the module that owns them; `carts` published
    // `replaceItemsForCustomer` naming this call site.
    const seeded = await this.deps.carts.replaceItemsForCustomer(
      owner,
      seedLines,
      // The basket remembers which request these prices were agreed on, and
      // `orders` copies that onto the order it places from it — after reading
      // this request again through `quoteRequestReadPort`. Without it the order
      // named no source, `order-completion-reactor.ts` never fired, and an
      // accepted quote stayed `Approved` and convertible for ever
      // (`specs/143-crm-sales-opportunities/`, FR-100).
      { sourceQuoteRequestId: rfq.id },
    );
    return {
      cartId: seeded.cart.id,
      itemCount: seeded.items.length,
      quoteLineCount: items.length,
      consolidateLines: consolidate,
    };
  }

  // -------------------------------------------------------------------------
  // Lookup with visibility check
  // -------------------------------------------------------------------------

  private async findVisibleForCustomer(
    em: EntityManager,
    rfqId: string,
    ctx: CustomerContext,
    /**
     * `specs/199-quote-request-parties/` T030 (R-05, FR-009a) — whether the quote's contact may
     * reach it from another Organization of their subtree: a head-office contact holding
     * roll-up opens, accepts, rejects and (to be refused, fallback B) converts a branch quote.
     * Editing and resubmitting stay within the caller's Organization (research R-06, T027).
     */
    options: { contactAcrossSubtree?: boolean } = {},
  ): Promise<QuoteRequest> {
    // A malformed id names no request; PostgreSQL would answer it with a 500 (issue #753).
    if (!isUuidShape(rfqId)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Quote Request not found.');
    const rfq = await em.findOne(QuoteRequest, { id: rfqId });
    if (!rfq || !(await this.#customerMayOpen(rfq, ctx, options, {}))) {
      throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Quote Request not found.');
    }
    return rfq;
  }

  /**
   * `specs/219-quote-base-document/` T010 (research R-05) — the batch form of
   * {@link findVisibleForCustomer} in the detail page's variant (`contactAcrossSubtree`): the
   * quotes among `ids` this customer may open, unshared ones never. One read of the rows; the
   * rule's own lookups once per batch. The predicate is the single read's, so the two cannot drift.
   */
  async visibleForCustomer(em: EntityManager, ids: readonly string[], ctx: CustomerContext): Promise<QuoteRequest[]> {
    const wanted = ids.filter((value) => isUuidShape(value));
    if (wanted.length === 0) return [];
    const rows = await em.find(QuoteRequest, { id: { $in: wanted } });
    const memo: CustomerVisibilityMemo = {};
    const visible: QuoteRequest[] = [];
    for (const row of rows) {
      if (await this.#customerMayOpen(row, ctx, { contactAcrossSubtree: true }, memo)) visible.push(row);
    }
    return visible;
  }

  /**
   * `specs/219-quote-base-document/` T018 (FR-006, owner answer Q-C) — each line's reference price
   * for the quote's owner on its channel, captured when an operator creates a quote based on
   * another one, as a customer's own request captures it. A pricing failure answers no reference
   * and never blocks the create (`resolveReferencePrices`).
   */
  referencePricesFor(request: ReferencePriceRequest): Promise<Array<LineReference | null>> {
    return resolveReferencePrices(this.deps.buyerLinePrices, request);
  }

  /** `specs/219-quote-base-document/` — this customer as a reader of related quotes (`base-quote-chain.ts`). */
  customerReader(ctx: CustomerContext): QuoteReader {
    return { audience: 'customer', visibleAmong: (em, ids) => this.visibleForCustomer(em, ids, ctx) };
  }

  /**
   * Whether this customer may open `rfq` — the one rule of the single and the batch read. `memo`
   * holds, for one batch, what the rule looks up about the caller rather than about the quote.
   */
  async #customerMayOpen(
    rfq: QuoteRequest,
    ctx: CustomerContext,
    options: { contactAcrossSubtree?: boolean },
    memo: CustomerVisibilityMemo,
  ): Promise<boolean> {
    // `specs/192-quote-request-draft-share/` (FR-003, FR-004) — an unshared
    // quote answers exactly as one that does not exist, for every customer
    // read and action that resolves a quote here.
    if (!rfq.sharedWithCustomer) return false;
    if (rfq.organizationId !== ctx.organizationId) {
      // The tenant filter already bounds the read to the caller's subtree; only the contact
      // passes, and only while the one rule names them (`recipientEligibility`).
      if (options.contactAcrossSubtree !== true || rfq.customerAccountId !== ctx.customerAccountId) return false;
      memo.account ??= this.deps.customerAccounts.findById(ctx.customerAccountId);
      const eligible = (memo.eligibleIn ??= new Map());
      let answer = eligible.get(rfq.organizationId);
      if (answer === undefined) {
        answer = (async () =>
          (await contactEligibility(await memo.account!, rfq.organizationId, (id) => this.deps.partyCandidates.rootOf(id))) ===
          'eligible')();
        eligible.set(rfq.organizationId, answer);
      }
      return answer;
    }
    // A colleague's request exists for the caller only if it sees the whole
    // Organization (R-30); otherwise it is 404, never 403 (Principle XI).
    if (rfq.customerAccountId === ctx.customerAccountId) return true;
    memo.seesOrganization ??= this.#seesOrganization(ctx);
    return memo.seesOrganization;
  }

  // -------------------------------------------------------------------------
  // Serialisation
  // -------------------------------------------------------------------------

  /** Serialise to the customer-facing response shape. Hides internal admin
   * actor identity behind `actorRoleLabel` per FR-037 unless
   * `includeFullActorIdentity = true` (admin path).
   *
   * The same flag decides the custom-field values: the admin path answers
   * every stored value, the customer path only those whose definition has the
   * `customer` audience — an `internal` field's value, and one whose definition
   * is gone, are not answered to a customer. This is the one place the quote
   * surface applies that rule. */
  private customFieldValuesFor(
    rfq: QuoteRequest,
    forAdmin: boolean,
  ): Promise<Record<string, unknown>> {
    return quoteCustomFieldValuesFor(this.deps.customFieldValues, rfq.customFieldValues ?? {}, forAdmin);
  }

  /**
   * Feature 155 (FR-030, research R13.5) — each stored line's warning against
   * today's minimums: no exemption, product totals across the request. One
   * batched catalogue read of the products (no audience or channel filter —
   * this is the operator's view), and of the units only when a line names one.
   */
  async #minimumWarnings(
    items: readonly QuoteRequestItem[],
    /** Feature 163 (FR-100) — the request's channel, whose minimums apply. */
    channelId: string | null | undefined,
  ): Promise<Array<QuoteLineMinimumWarning | null>> {
    if (items.length === 0) return [];
    const productIds = Array.from(new Set(items.map((it) => it.productId)));
    const unitProductIds = Array.from(
      new Set(items.filter((it) => it.packagingUnitId != null).map((it) => it.productId)),
    );
    const [products, packagingUnits] = await Promise.all([
      this.deps.catalogProducts.findByIds(productIds),
      unitProductIds.length > 0
        ? this.deps.catalogProducts.listPackagingUnitsByProductIds(unitProductIds)
        : Promise.resolve([]),
    ]);
    return quoteMinimumWarnings(
      quoteMinimumLines(
        items.map((it) => ({
          productId: it.productId,
          quantity: it.quantity,
          packagingUnitId: it.packagingUnitId ?? null,
          packagingUnitBaseQuantity: it.packagingUnitBaseQuantity ?? null,
        })),
      ),
      { products: await this.#withChannelOrderRules(products, channelId), packagingUnits },
    );
  }

  /**
   * `specs/219-quote-base-document/` (research R-05) — `reader` says for whom the reply is built:
   * an administrator gets the admin keys, a customer the allow-listed ones, and each gets the
   * related quotes of the chain, and the related-quote ids of the history payloads, only as far as
   * that reader may open them (`base-quote-chain.ts`). A projection cannot be built without saying
   * for whom.
   */
  async serializeFull(em: EntityManager, rfq: QuoteRequest, reader: QuoteReader): Promise<RfqDto> {
    const includeFullActorIdentity = reader.audience === 'admin';
    // Feature 159 (FR-011) — the lines in display order; this read had no
    // order at all before (research R-1).
    const arranged = await loadArrangedQuoteLines(em, rfq.id);
    const items = arranged.lines;
    const separators = orderSeparators(await loadQuoteSeparators(em, rfq.id), arranged.groups);
    const vat = (await this.vatOfQuotes([rfq], () => items.map((it) => it.productId))).get(rfq.id)!;
    const events = await em.find(
      QuoteRequestEvent,
      { quoteRequestId: rfq.id },
      { orderBy: { createdAt: 'asc' } },
    );
    const forAdmin = includeFullActorIdentity;
    // `specs/219-quote-base-document/` T011 — the chain and the quotes the payloads name, in one batch.
    const chain = await readQuoteChainWith(em, reader, rfq, relatedQuoteIdsOf(events));
    const submittedProposals = forAdmin
      ? await submissionRecordProposals(em, items, events)
      : new Map<string, number | null>();
    // Feature 155 (FR-030) — computed for the admin reply only; the customer
    // path never reads the catalogue for it (threat S7).
    const minimumWarnings = forAdmin ? await this.#minimumWarnings(items, rfq.salesChannelId) : [];
    // Issue #3558 — both replies: the seller sets the variant, the customer reads why they wait.
    const variantCodes = COMPLETABLE_STATUSES.has(rfq.status)
      ? await quoteLineVariantCodes(this.deps.catalogProducts, items)
      : new Map<string, never>();

    let comparison: RfqComparisonAgainstLastSeen | null = null;
    if (rfq.awaitingCustomerRevisionAcceptance) {
      // On `em`: an operator's write builds its answer inside its Command
      // (issue #2390), where only `em` sees the revision it recorded.
      const last = await this.deps.revisionService.byNumber(rfq.id, rfq.lastCustomerSeenRevisionNumber, em);
      const current = await this.deps.revisionService.byNumber(rfq.id, rfq.currentRevisionNumber, em);
      if (current) {
        const beforeItems: QuoteRequestRevisionLine[] = last?.itemsSnapshot ?? [];
        const beforeHeaderNote = last?.headerNoteSnapshot ?? null;
        comparison = {
          diff: this.deps.revisionService.diffRevisions({
            beforeHeaderNote,
            afterHeaderNote: current.headerNoteSnapshot ?? null,
            beforeItems,
            afterItems: current.itemsSnapshot,
          }),
          lastSeenRevisionNumber: rfq.lastCustomerSeenRevisionNumber,
          currentRevisionNumber: rfq.currentRevisionNumber,
        };
      }
    }

    return {
      id: rfq.id,
      businessId: rfq.businessId,
      organizationId: rfq.organizationId,
      customerAccountId: rfq.customerAccountId,
      // Administrator identifiers are the admin surface's to answer. A customer
      // reply carries none of them — not as `null` either: the key is absent.
      // Feature 146: so is the channel, which only the admin screen's
      // current-price probe reads.
      ...(includeFullActorIdentity
        ? {
            salesChannelId: rfq.salesChannelId ?? null,
            createdByAdminUserId: rfq.createdByAdminUserId ?? null,
            assignedAdminUserId: rfq.assignedAdminUserId ?? null,
            // `specs/192-quote-request-draft-share/` (contracts/admin-api.md §8).
            sharedWithCustomer: rfq.sharedWithCustomer,
            sharedAt: rfq.sharedAt?.toISOString() ?? null,
            sharedByAdminUserId: rfq.sharedByAdminUserId ?? null,
            shareValidityDays: rfq.shareValidityDays ?? null,
          }
        : {}),
      status: rfq.status,
      awaitingCustomerRevisionAcceptance: rfq.awaitingCustomerRevisionAcceptance,
      awaitingSeller: variantCodes.size > 0,
      currentRevisionNumber: rfq.currentRevisionNumber,
      lastCustomerSeenRevisionNumber: rfq.lastCustomerSeenRevisionNumber,
      headerNote: rfq.headerNote ?? null,
      cancellationReason: rfq.cancellationReason ?? null,
      customFieldValues: await this.customFieldValuesFor(rfq, includeFullActorIdentity),
      // Feature 159 — the admin editor needs every group, empty ones included;
      // a customer is shown only the groups holding a line (D2, FR-034).
      itemGroups: forAdmin ? arranged.groups.map(toLineGroup) : nonEmptyGroups(arranged),
      // Spec 208 (contract §1.3) — in display order; a customer is shown none
      // of a section holding no line (FR-023 as amended, D2).
      separators: (forAdmin ? separators : customerSeparators(separators, items)).map(toSeparatorReply),
      // Feature 146 (threat model T7): the customer reply is built from an
      // explicit allow-list of item, event and payload keys — a key added to
      // the admin projection, or one that reaches a stored payload, never
      // reaches the customer by default.
      items: items.map((it, index) => {
        const item = {
          id: it.id,
          productId: it.productId,
          productName: it.productName,
          productSlug: it.productSlug ?? null,
          variantId: it.variantId ?? null,
          variantLabel: it.variantLabel ?? null,
          needsVariant: variantCodes.has(it.id),
          quantity: it.quantity,
          desiredUnitPrice: it.desiredUnitPrice != null ? Number(it.desiredUnitPrice) : null,
          agreedUnitPrice: it.agreedUnitPrice != null ? Number(it.agreedUnitPrice) : null,
          lineNote: it.lineNote ?? null,
          // Spec 208 (FR-001, FR-008) — both replies; the customer reads it on the offer.
          lineDescription: it.lineDescription ?? null,
          lineCurrency: it.lineCurrency,
          discountPercent: it.discountPercent != null ? Number(it.discountPercent) : null,
          taxRate: vat.rateOf(it.productId),
          packagingUnitName: it.packagingUnitName ?? null,
          packagingUnitBaseQuantity: it.packagingUnitBaseQuantity ?? null,
          // Feature 155 — the resolved catalogue unit; both replies (analyze F14).
          packagingUnitId: it.packagingUnitId ?? null,
          // Feature 159 — the line's group and its order within its section.
          groupId: it.groupId ?? null,
          position: it.position,
        };
        if (!forAdmin) return pickKeys(item, CUSTOMER_ITEM_KEYS);
        return {
          ...item,
          referencePrice:
            it.referenceUnitPrice != null && it.referenceCurrency != null && it.referenceCapturedAt != null
              ? {
                  amount: Number(it.referenceUnitPrice),
                  currency: it.referenceCurrency,
                  capturedAt: it.referenceCapturedAt.toISOString(),
                }
              : null,
          customerProposedUnitPrice:
            item.desiredUnitPrice ?? submittedProposals.get(it.id) ?? null,
          minimumWarning: minimumWarnings[index] ?? null,
        };
      }),
      // `specs/192-quote-request-draft-share/` (FR-012) — a customer's history
      // of a quote an operator shared starts at the share.
      events: forAdmin
        ? events.map((e) => ({
            ...eventReply(e),
            // `specs/219-quote-base-document/` T011 — a related quote out of reach is named by no payload.
            payload: withReadableRelatedIds(e.payload, chain.readable),
            actorAdminUserId: e.actorAdminUserId ?? null,
          }))
        : // `specs/219-quote-base-document/` T013 — the chain as this customer may see it.
          customerChainEvents(
            customerEventsOf(events, rfq.sharedAt ?? null).map((e) => ({
              reply: { ...pickKeys(eventReply(e), CUSTOMER_EVENT_KEYS), payload: customerEventPayload(e.payload, chain.readable) },
              stored: e.payload,
            })),
            {
              base: chain.baseQuote,
              derived: chain.derivedRows.map((row) => ({ quote: toRelatedQuote(row), visibleAt: row.sharedAt ?? row.createdAt })),
              readable: chain.readable,
              firstVisibleAt: rfq.sharedAt ?? rfq.createdAt,
            },
          ),
      comparisonAgainstLastSeen: comparison,
      submittedAt: rfq.submittedAt?.toISOString() ?? null,
      approvedAt: rfq.approvedAt?.toISOString() ?? null,
      canceledAt: rfq.canceledAt?.toISOString() ?? null,
      completedAt: rfq.completedAt?.toISOString() ?? null,
      expiredAt: rfq.expiredAt?.toISOString() ?? null,
      expiresAt: rfq.expiresAt?.toISOString() ?? null,
      convertedOrderId: rfq.convertedOrderId ?? null,
      taxRate: vat.taxRate,
      taxRateStatus: vat.status,
      // `specs/199-quote-request-parties/` T034 (FR-020, data-model §4) — the stored document
      // currency, and the parties: the payer reaches a customer only once fixed (I-5).
      currency: rfq.currency,
      parties: await this.deps.partyCandidates.partiesOf(
        {
          organizationId: rfq.organizationId,
          customerAccountId: rfq.customerAccountId,
          payerOrganizationId: rfq.payerOrganizationId ?? null,
          payerFixedAt: rfq.payerFixedAt ?? null,
          status: rfq.status,
          salesChannelId: rfq.salesChannelId ?? null,
        },
        forAdmin ? 'admin' : 'customer',
      ),
      // Feature 153 (owner answer Q2) — the remembered PDF template, admin
      // replies only; the customer reply carries no key.
      ...(includeFullActorIdentity ? { documentTemplateId: rfq.documentTemplateId ?? null } : {}),
      // `specs/219-quote-base-document/` (admin-api.md §5, customer-api.md §1) — the chain as this
      // reader may see it; the flags, the choice and the closing moment are the administrator's.
      baseQuote: chain.baseQuote,
      derivedQuotes: chain.derivedQuotes,
      ...(forAdmin
        ? {
            baseQuoteOutOfReach: chain.baseQuoteOutOfReach,
            derivedQuotesOutOfReach: chain.derivedQuotesOutOfReach,
            // The share would not close a base out of reach or of another Organization.
            baseQuoteOnShare:
              chain.baseQuote !== null && chain.baseOrganizationId === rfq.organizationId ? (rfq.baseQuoteOnShare ?? null) : null,
            supersededAt: rfq.supersededAt?.toISOString() ?? null,
          }
        : {}),
      createdAt: rfq.createdAt.toISOString(),
      updatedAt: rfq.updatedAt.toISOString(),
      version: rfq.version,
    };
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** One stored event as both replies start from: the keys every reply carries (`specs/192-quote-request-draft-share/`). */
function eventReply(e: QuoteRequestEvent) {
  return {
    id: e.id,
    eventType: e.eventType,
    actorCustomerAccountId: e.actorCustomerAccountId ?? null,
    actorRoleLabel: e.actorRoleLabel ?? null,
    payload: e.payload,
    revisionId: e.revisionId ?? null,
    createdAt: e.createdAt.toISOString(),
  };
}

/** What `#customerMayOpen` looks up about the caller, once per batch (`specs/219-quote-base-document/`). */
interface CustomerVisibilityMemo {
  account?: ReturnType<RfqServiceDeps['customerAccounts']['findById']>;
  eligibleIn?: Map<string, Promise<boolean>>;
  seesOrganization?: Promise<boolean>;
}

/**
 * `specs/192-quote-request-draft-share/` (research R-20, OQ-6 answered by the
 * owner on 2026-11-24) — the order of a customer's quote request list: by
 * when the customer received each quote, newest first. That is the share for
 * an operator's quote (`shared_at`) and the creation for every other one, so
 * a draft prepared long ago and shared today sorts with today's quotes. The
 * id breaks ties, so the order is stable.
 */
export function customerListOrder(): QueryOrderMap<QuoteRequest>[] {
  // A fresh fragment per call: MikroORM forgets a raw key once a query used it.
  return [
    { [raw((alias: string) => `coalesce(${alias}."shared_at", ${alias}."created_at")`)]: QueryOrder.DESC },
    { id: QueryOrder.DESC },
  ];
}

/**
 * Feature 155 (D3/D4), on feature 174's model — the names a refusal gives its products: the
 * effective name at the request's (channel, language), `namesAtScope` (`lineNames`), else the
 * Global name.
 */
function productNames(
  products: Iterable<CatalogProductRecord>,
  namesAtScope: ReadonlyMap<string, string>,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const product of products) out.set(product.id, namesAtScope.get(product.id) || product.name);
  return out;
}

/** A body line with its packaging replaced by the catalogue's resolution. */
function withResolvedPackaging(
  line: CreateQuoteRequestLine,
  packaging: ResolvedPackaging,
): {
  productId: string;
  variantId: string | null;
  quantity: number;
  packagingUnitId: string | null;
  packagingUnitName: string | null;
  packagingUnitBaseQuantity: number | null;
} {
  return {
    productId: line.productId,
    variantId: line.variantId ?? null,
    quantity: line.quantity,
    ...packaging,
  };
}

/**
 * Has the validity deadline an operator set on *this* request passed?
 *
 * `expiresAt` is written by `RfqAdminService.modify` / `createOnBehalf` from
 * the operator's `expiresInDays`, is serialised into the admin's `RfqDetail`
 * and into the storefront's types, and both parties are shown
 * `expires <date>`. Between the feature-008 workflow rewrite (`4f24dc948`,
 * which dropped the live check `accept()` carried) and its restoration on
 * 2026-08-29 it was read by no rule at all.
 *
 * **This is not the expiry worker's concept.** `RfqExpiryWorker` sweeps
 * `updatedAt` against a settings-wide `expiryDays` and flips `Pending` /
 * `Created from admin` rows to `Expired`; it never reads `expiresAt` and
 * never reaches `Approved`. The original comment called this the check that
 * "covers the window before the expiry worker runs" — for an approved quote
 * that window never closes, because no sweep reaches it.
 *
 * Absent means the operator set no deadline and answers `false`: the rule
 * binds a date somebody chose, never a default of this module's choosing.
 */
function validityHasLapsed(rfq: QuoteRequest, nowMs: number): boolean {
  return rfq.expiresAt != null && rfq.expiresAt.getTime() <= nowMs;
}

/**
 * Is there an operator's offer on this request for the buyer to answer?
 *
 * `awaitingCustomerRevisionAcceptance` is the marker, and it has exactly two
 * writers that set it: `RfqAdminService.modify` (the seller revises a request)
 * and `RfqAdminService.createOnBehalf` (the seller drafts one). Everything
 * that clears it — approve, cancel, the buyer's own answer — also moves the
 * request out of the two statuses this is asked in. A request the buyer raised
 * or edited themselves never has it set.
 *
 * `Created from admin` is named as well although `createOnBehalf` always sets
 * the flag: that status *is* the seller's offer by construction, and a row
 * written before the flag was set at creation
 * (`20260617T095510_quote_requests_backfill_admin_created_awaiting`) is still
 * one.
 *
 * It says an offer exists, not that it is complete — whether every line of it
 * is priced is `hasUnpricedLine`'s question.
 */
function sellerHasOffered(rfq: QuoteRequest): boolean {
  return rfq.awaitingCustomerRevisionAcceptance || rfq.status === 'Created from admin';
}

function customerDisplayName(c: CustomerAccountRecord): string {
  return [c.firstName, c.lastName].filter(Boolean).join(' ') || c.email;
}

/** The columns of a quote line a rewrite creates. */
export type QuoteRequestItemDraft = Pick<
  QuoteRequestItem,
  | 'quoteRequestId'
  | 'productId'
  | 'productName'
  | 'productSlug'
  | 'variantId'
  | 'variantLabel'
  | 'quantity'
  | 'packagingUnitId'
  | 'packagingUnitName'
  | 'packagingUnitBaseQuantity'
  | 'desiredUnitPrice'
  | 'lineNote'
  | 'lineDescription'
  | 'lineCurrency'
  | 'groupId'
  | 'position'
> &
  ReferenceColumns;

function groupBy<T, K>(arr: T[], key: (t: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const v of arr) {
    const k = key(v);
    const existing = out.get(k);
    if (existing) existing.push(v);
    else out.set(k, [v]);
  }
  return out;
}

/**
 * The {@link ProductAudience} an RFQ line speaks for (issue #227).
 *
 * A quote request is always a signed-in buyer's, and its `organizationId` is
 * the one the RFQ is filed under — so it is also the one the product's
 * allow-list has to name.
 */
export function rfqAudience(ctx: Pick<CustomerContext, 'organizationId'>): ProductAudience {
  return { organizationId: ctx.organizationId, authenticated: true };
}

/**
 * Feature 163, owner decision P-3 = A (2026-10-26) — may this product be a quote
 * line at all? Archived (`archivedAt` set by catalog's Archive action) is global,
 * not a scope axis, so it is asked of the record on every path that names
 * products — the buyer's and the operator's alike — and a line that fails it
 * gets the same answer as a product that does not exist.
 */
export function isNotArchived(product: Pick<CatalogProductRecord, 'archivedAt'>): boolean {
  return (product.archivedAt ?? null) === null;
}

/**
 * A quote's custom-field values as one reader may see them: all of them for an
 * administrator, only the customer-visible ones for anyone else — and none at
 * all when the `custom_fields` port is not wired, because then nothing can say
 * which of them are internal.
 */
export async function quoteCustomFieldValuesFor(
  port: Pick<CustomFieldValuePort, 'projectForCustomer'> | undefined,
  bag: Record<string, unknown>,
  forAdmin: boolean,
): Promise<Record<string, unknown>> {
  if (forAdmin) return bag;
  return port ? port.projectForCustomer('quote_request', bag) : {};
}

/** A customer rewrite only ever keeps stored groups (it creates none). */
function plannedGroupId(group: PlannedLineGroup): string | null {
  return group?.kind === 'existing' ? group.id : null;
}
