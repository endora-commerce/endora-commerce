import { raw, type EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  QUOTE_REQUEST_HISTORY_EVENT_WINDOW,
  type AdminChangeQuoteRequestParties,
  type AdminCreateQuoteRequest,
  type AdminQuoteRequestDerivationDraft,
  type AdminQuoteRequestListSort,
  type AdminQuoteRequestWarning,
  type AdminPatchQuoteRequest,
  type QuoteRequest as RfqDto,
  type QuoteRequestHistory,
  type QuoteRequestSource,
  type QuoteRequestSummary,
  customFieldFilterUnavailable,
  type AdminRolePort,
  type AdminRoleRecord,
  type AdminUserRecord,
  type AdminUserReadPort,
  type CatalogProductAvailabilityPort,
  type CatalogProductReadPort,
  type CustomerAccountReadPort,
  type CustomerAccountRecord,
  type CustomFieldFilters,
  type CustomFieldListFilterField,
  type CustomFieldListFilterPort,
  type CustomFieldValuePort,
  organizationCompanyTaxId,
  type OrganizationDetailsPort,
  type RfqCreatedByAdminEventPayload,
  type SalesRepAssignmentPort,
  isUuidShape,
  type AdminQuoteRequestBranchSearchQuery,
  type AdminQuoteRequestBranchSearchResponse,
  type AdminQuoteRequestPartyCandidatesQuery,
  type AdminQuoteRequestPartyCandidatesResponse,
  type OrderQuoteSourcePort,
  type QuoteLineVariantOption,
  type RfqStatus,
  type BaseQuoteOnShare,
} from '@endora-commerce/contracts';
import type { EventBase } from '@endora-commerce/platform/events';
import { HttpError } from '@endora-commerce/platform/http';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import type { AuditPort, PlatformLogger } from '@endora-commerce/platform/kernel';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { orgConstraintFor, orgScopeSql, reachesNoOrganization, withSystemScope } from '@endora-commerce/platform/tenancy';
import { searchBranches } from './branch-search.js';
import type { PartyCandidatesService } from './party-candidates-service.js';
import type {
  QuoteRequestAdminSearchQuery,
  QuoteRequestAdminSearchRow,
} from '../admin-search-provider.js';
import {
  makeApproveQuoteRequestCommand,
  makeAssignQuoteRequestCommand,
  makeCompleteLineVariantCommand,
  makeCancelQuoteRequestCommand,
  makeCreateOnBehalfCommand,
  makeModifyQuoteRequestCommand,
  makePrepareCustomerBasketCommand,
  onBehalfChannelId,
  type QuoteRequestAdminCommandDeps,
  type QuoteRequestOperator,
} from '../commands/quote-request-admin-commands.js';
import { QuoteRequest, type QuoteRequestStatus } from '../entities/quote-request.entity.js';
import { QuoteRequestEvent } from '../entities/quote-request-event.entity.js';
import { QuoteRequestItem } from '../entities/quote-request-item.entity.js';
import { LINE_STORAGE_ORDER } from './line-order.js';
import { QuoteRequestNotification } from '../entities/quote-request-notification.entity.js';
import type { AssigneeEligibility } from './assignee-eligibility.js';
import type { NotificationKick } from './notifications/kick.js';
import type { RfqService} from './rfq-service.js';
import { rfqAudience, type RfqEventBus, type RfqEvents } from './rfq-service.js';
import type { RfqEventService } from './rfq-event-service.js';
import type { RfqRevisionService } from './rfq-revision-service.js';
import type { RfqNotificationService } from './rfq-notification-service.js';
import { readQuoteChainWith, relatedQuoteIdsOf, toRelatedQuote, type QuoteReader } from './base-quote-chain.js';
import { buildDerivationDraft } from './derivation-draft.js';
import { loadArrangedQuoteLines } from './line-order.js';
import { loadQuoteSeparators, orderSeparators } from './quote-separators.js';
import { adminCanSeeOrganization, adminOrganizationReach } from './admin-org-visibility.js';
import { quoteInScope, quoteVisibilitySql, quoteVisibilityWhere, type QuoteVisibility, type QuoteVisibilityScope } from './quote-visibility.js';
import { listTotal } from './summarize.js';
import { quoteRequestAmount } from './quote-amount.js';
import type { QuoteLineVisibility } from './admin-product-visibility.js';
import { normaliseShareValidityDays } from './operator-quote-sharing.js';
import { makeShareQuoteRequestCommand } from '../commands/share-command.js';
import { makeSetBaseQuoteChoiceCommand } from '../commands/base-quote-choice-command.js';
import { makeChangeQuoteRequestPartiesCommand } from '../commands/party-commands.js';
import { assertApprovedForBasket } from './rfq-service.js';
import {
  adminActorDirectory,
  customerActorDirectory,
  predecessorsToRead,
  partyIdsOf,
  projectHistory,
  type HistoryEventInput,
  type HistoryRevisionInput,
} from './history/history-projection.js';
import { deliveriesByEvent, type HistoryDeliveryInput } from './history/history-deliveries.js';
import { isBranchMember } from '../commands/party-commands.js';

/**
 * Who made the quote (the admin list's *Origin*): only the buyer's path stamps `submittedAt`, and an
 * operator's quote never carries it — so the answer outlives the status `Created from admin`.
 */
function quoteRequestSource(rfq: Pick<QuoteRequest, 'submittedAt'>): QuoteRequestSource {
  return rfq.submittedAt != null ? 'customer' : 'admin';
}

/**
 * Admin-facing Quote Requests service — feature 008 workflow.
 *
 * Endpoints implemented:
 *   - listAll(filter)      (US2; one server-side page since issue #317)
 *   - getById              (US2)
 *   - approve              (US2)
 *   - cancel               (US2)
 *   - assign               (US2)
 *   - modify               (US3)
 *   - createOnBehalf       (US4)
 *
 * Visibility scoping is centralised in `SalesRepAssignmentService.canSeeOrganization`
 * (research §R2), and only a `sales_representative` is narrowed by it (issue
 * #957): every other role — `platform_admin` or a custom role — resolves a
 * platform-wide tenant scope and sees every organization, as on every other
 * surface. The reads apply it through the tenant filter, which for a
 * representative *is* that rule (issue #305); the checks that name an
 * organization directly use `adminCanSeeOrganization`.
 */

/**
 * How many of the most recent events the admin History reads (threat model T9)
 * — the contracts' number, which the admin's truncation notice states too.
 */
export const HISTORY_EVENT_WINDOW = QUOTE_REQUEST_HISTORY_EVENT_WINDOW;

export interface AdminContext {
  adminUserId: string;
  /**
   * The literal `platform_admin` role. It no longer decides what this service
   * lets the actor see — the tenant scope does (issue #957).
   */
  isPlatformAdmin: boolean;
  /** Display label embedded in event records ('Sales representative', 'Platform administrator', …) */
  roleLabel: string;
}

export type AdminAssignmentScope = 'mine' | 'unassigned' | 'all';

export interface AdminListFilter {
  scope?: AdminAssignmentScope;
  status?: QuoteRequestStatus | QuoteRequestStatus[];
  organizationId?: string;
  /** `specs/157-custom-fields-list-filters/` — filters on the list-filter Quote Request custom fields. */
  customFieldFilters?: CustomFieldFilters;
  /** Issue #317 — a fragment of the business id, the organization name or the customer's name, or a whole id. */
  q?: string;
  /**
   * `specs/192-quote-request-draft-share/` (FR-009) — only the quotes the
   * customer cannot see yet, or only those it can; absent = both.
   */
  sharing?: 'unshared' | 'shared';
  /**
   * `specs/199-quote-request-parties/` T033 (FR-005, FR-022) — the stored payer (an empty payer
   * never matches), the contact, the document currency. Each only narrows the list.
   */
  payerOrganizationId?: string;
  customerAccountId?: string;
  currency?: string;
  /** Who made the quote: an operator (`admin`) or the buyer's path (`customer`); absent = both. */
  source?: QuoteRequestSource;
  convertedOrderId?: string;
  /** Issue #317 — default `updatedAt:desc`. */
  sort?: AdminQuoteRequestListSort;
  /** Issue #317 — one-based; default 1. */
  page?: number;
  /** Issue #317 — default 25, at most `ADMIN_QUOTE_REQUEST_LIST_PAGE_SIZE_MAX`. */
  pageSize?: number;
}

/**
 * `POST /api/v1/admin/quote-requests` — the quote created, and the warnings of
 * feature 163 (FR-018) about its lines, both built inside the create (#2390).
 */
export interface AdminCreateAnswer {
  quote: RfqDto;
  warnings: AdminQuoteRequestWarning[];
}

/** One page of the admin list and how many requests its filters match (issue #317). */
export interface AdminListPage {
  rows: QuoteRequestSummary[];
  total: number;
}

/**
 * The amount the list shows, as SQL over a quote request row (issue #317): per
 * line the agreed unit price, else the asked one, times the quantity, rounded
 * to two places (`round` on a non-negative numeric is half-up, as
 * `lineAmountHalfUp`), summed; a request without one sorts as zero, as the
 * list did when it sorted in the browser. The lines are this module's table.
 */
function quoteAmountSql(alias: string): string {
  return `coalesce((select sum(round(coalesce("qri"."agreed_unit_price", "qri"."desired_unit_price") * "qri"."quantity", 2))
    from "quote_request_items" "qri" where "qri"."quote_request_id" = ${alias}."id"), 0)`;
}

/** `text` matched literally inside a LIKE pattern: `%`, `_` and `\` are not wildcards. */
function likeLiteral(text: string): string {
  return text.replace(/[\\%_]/g, (character) => `\\${character}`);
}

/**
 * The events of the admin paths: the customer path's, and the one only an
 * administrator's create emits. Declared here, beside its one emitter, rather
 * than in the map `rfq-service.ts` shares with the customer path.
 */
export interface RfqAdminEvents extends RfqEvents {
  'rfq.created_by_admin.v1': EventBase & RfqCreatedByAdminEventPayload;
}

export interface RfqAdminServiceDeps {
  emFactory: () => EntityManager;
  events: RfqEventBus;
  rfqService: RfqService;
  eventService: RfqEventService;
  revisionService: RfqRevisionService;
  notificationService: RfqNotificationService;
  /** As `RfqServiceDeps.notificationKick`: after a commit that recorded deliveries. */
  notificationKick?: NotificationKick;
  salesRepAssignment: SalesRepAssignmentPort;
  /** The module's visibility setting (`specs/222-quote-request-visibility/`), beside the reach. */
  quoteVisibility: Pick<QuoteVisibility, 'current' | 'sees'>;
  /**
   * Issue #1824 — the bus the operator's writes run on, as Commands
   * (`commands/quote-request-admin-commands.ts`, Principle XIII), and the
   * share of `specs/192-quote-request-draft-share/` (`quote_request.share`,
   * refusable by another module's hook, research R-4).
   */
  commandBus: Pick<CommandBus, 'run'>;
  /**
   * `specs/192-quote-request-draft-share/` (R-12) — the
   * `quote_requests.default_validity_days` setting; absent = `0`, no deadline.
   */
  resolveDefaultValidityDays?: () => Promise<number>;
  /** Feature 055 — validates + merges custom-field values on RFQ edit. */
  customFieldValues?: CustomFieldValuePort;
  /**
   * Feature 157 — `customFieldListFilterPort`: the custom fields the admin list
   * offers as filters, and a request's filters as one condition.
   */
  customFieldListFilter?: CustomFieldListFilterPort;
  /**
   * Feature 075, Phase C — the three rows the admin list and detail read and
   * none of which this module owns. They were `em.find` calls against
   * `catalog`'s, `customer_accounts`' and `organizations`' tables; over their
   * published ports the same reads fail closed with their owners.
   */
  catalogProducts: CatalogProductReadPort;
  /**
   * Feature 163 (FR-018) — `catalog`'s availability answer, asked about an
   * operator's lines only to warn: `createOnBehalf` accepts them either way.
   */
  catalogAvailability: Pick<CatalogProductAvailabilityPort, 'filterAvailable' | 'effectiveTexts'>;
  /**
   * Feature 163 (security review M1) — the kernel's membership port: the channels an
   * Organization is assigned to, which an operator's on-behalf request may be raised on —
   * the channel it names, or the one the admin request resolved when it names none.
   */
  channelMembership: Pick<SalesChannelMembershipPort, 'listChannelsForEntity'>;
  customerAccounts: CustomerAccountReadPort;
  organizations: OrganizationDetailsPort;
  adminUsers: AdminUserReadPort;
  /**
   * `specs/228-bulk-owner-reassignment/` (research R-12) — where the history reads a quote's
   * assignments: the audit entries of `quote_request.assign`, the one record of who held it. Absent
   * only in a unit test that reads no history.
   */
  assignmentLog?: Pick<AuditPort, 'findByObjectIds'>;
  /**
   * `specs/228-bulk-owner-reassignment/` — the roles, read once per history, for the role an
   * assignment's author is shown with. Absent only in a unit test that reads no history.
   */
  adminRoles?: Pick<AdminRolePort, 'list'>;
  /**
   * Issue #1906 — the one assignee rule (`assignee-eligibility.ts`): asked of
   * the target of `quote_request.assign` and of every representative the
   * assignee picker offers.
   */
  assigneeEligibility: AssigneeEligibility;
  /**
   * Spec 202 (T084, research R-23 decision 2) — the operator's lines against their visibility
   * category, asked by the create and modify Commands (`commandDeps`).
   */
  productVisibility: QuoteLineVisibility;
  /**
   * Spec 202 — where a failed "no fixed price" read after a committed write is logged, in full.
   * Required: the write answers unmarked, so the log is the only trace of the failure.
   * `quoteRequestsModule` falls back to the console when its own `log` is absent.
   */
  log: PlatformLogger;
  /**
   * `specs/199-quote-request-parties/` T020 — the parties a quote may have (payer candidates,
   * contacts), read by the create, the share, the first response and the party-candidates route.
   */
  partyCandidates: PartyCandidatesService;
  /**
   * `specs/219-quote-base-document/` (research R-06) — `orders`' lock on a base quote, taken by a
   * share that closes it. Composed always (`orders` is non-deactivatable); optional for unit fakes.
   */
  orderQuoteSource?: Pick<OrderQuoteSourcePort, 'lockForSupersession'>;
}

export class RfqAdminService {
  constructor(private readonly deps: RfqAdminServiceDeps) {}

  // -------------------------------------------------------------------------
  // Read paths
  // -------------------------------------------------------------------------

  /**
   * `specs/199-quote-request-parties/` T021 (contracts/admin-api.md §2) — the payer candidates
   * and contacts of a branch, for the create screen and the change dialog. The operator must
   * reach the branch (and the quote, when one is named); an unreachable or unknown one answers
   * `404` as an unknown id does. The root, linked payers and root accounts are answered even
   * outside the operator's scope, with the contract's fields only (PQ-3 = A).
   */
  async partyCandidates(
    ctx: AdminContext,
    query: AdminQuoteRequestPartyCandidatesQuery,
  ): Promise<AdminQuoteRequestPartyCandidatesResponse> {
    const notFound = () => new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');
    let salesChannelId = query.salesChannelId ?? null;
    let storedPayerId: string | null | undefined;
    let currentContactId: string | undefined;
    if (query.quoteRequestId !== undefined) {
      const rfq = await this.findVisibleForAdmin(this.deps.emFactory(), ctx, query.quoteRequestId);
      storedPayerId = rfq.payerOrganizationId ?? null;
      currentContactId = rfq.customerAccountId;
      salesChannelId = query.salesChannelId ?? rfq.salesChannelId ?? null;
    }
    if (!(await adminCanSeeOrganization(this.deps.salesRepAssignment, ctx.adminUserId, query.organizationId))) {
      throw notFound();
    }
    const answer = await this.deps.partyCandidates.describe({
      organizationId: query.organizationId,
      salesChannelId,
      ...(storedPayerId !== undefined ? { storedPayerId } : {}),
      ...(currentContactId !== undefined ? { currentContactId } : {}),
    });
    if (answer === null) throw notFound();
    return answer;
  }

  /**
   * `specs/199-quote-request-parties/` T021 (contracts/admin-api.md §2a, FR-003) — Organizations
   * matched by name or tax ID, each tree expanded from its root, kept where the operator reaches.
   */
  branchSearch(ctx: AdminContext, query: AdminQuoteRequestBranchSearchQuery): Promise<AdminQuoteRequestBranchSearchResponse> {
    return searchBranches(
      {
        organizations: this.deps.organizations,
        reach: () => adminOrganizationReach(ctx.adminUserId),
        systemScope: withSystemScope,
      },
      query,
    );
  }

  /** The Quote Request custom fields the admin list offers as filters (feature 157). */
  async customFieldFilterFields(): Promise<CustomFieldListFilterField[]> {
    return (await this.deps.customFieldListFilter?.listFilterable('quote_request')) ?? [];
  }

  private async customFieldCondition(filters: CustomFieldFilters | undefined) {
    if (filters === undefined || Object.keys(filters).length === 0) return null;
    // A list asked to filter on custom fields it cannot read refuses rather
    // than answering unfiltered.
    if (!this.deps.customFieldListFilter) throw customFieldFilterUnavailable(Object.keys(filters));
    return this.deps.customFieldListFilter.condition('quote_request', filters);
  }

  /**
   * Issue #317 — one page of the admin list. Every filter is a condition of
   * the one statement that reads the page and counts the matches: the scopes
   * resolve their organizations once (`organizationId IN` / `NOT IN`), and the
   * search resolves the organization and customer names once each through
   * their owners' ports. Only the page's rows are then enriched.
   *
   * Visibility is the tenant filter's: a sales representative's scope is the
   * `canSeeOrganization` rule, every other role's is every organization
   * (issue #957). `quote_requests.visibility` narrows it further, for the page
   * and its total alike. Nothing here widens it — each condition only narrows.
   */
  async listAll(ctx: AdminContext, filter: AdminListFilter = {}): Promise<AdminListPage> {
    const page = filter.page ?? 1;
    const pageSize = filter.pageSize ?? 25;
    const em = this.deps.emFactory();
    const where: Record<string, unknown> = {};
    const and: unknown[] = [];
    const visible = quoteVisibilityWhere(await this.deps.quoteVisibility.current());
    if (visible !== null) and.push(visible);
    if (filter.organizationId) where['organizationId'] = filter.organizationId;
    if (filter.status) {
      where['status'] = Array.isArray(filter.status) ? { $in: filter.status } : filter.status;
    }
    if (filter.sharing) where['sharedWithCustomer'] = filter.sharing === 'shared';
    if (filter.payerOrganizationId) where['payerOrganizationId'] = filter.payerOrganizationId;
    if (filter.customerAccountId) where['customerAccountId'] = filter.customerAccountId;
    if (filter.currency) where['currency'] = filter.currency;
    if (filter.convertedOrderId) where['convertedOrderId'] = filter.convertedOrderId;
    // The rule of `quoteRequestSource`, as a condition.
    if (filter.source) where['submittedAt'] = filter.source === 'customer' ? { $ne: null } : null;
    // Feature 157 — one condition, a member of `$and`: it narrows the
    // organization and status conditions above and never replaces them.
    const customFieldCondition = await this.customFieldCondition(filter.customFieldFilters);
    if (customFieldCondition !== null) {
      and.push({
        id: { $in: raw(`(${customFieldCondition.sql})`, [...customFieldCondition.params]) },
      });
    }

    if (filter.scope === 'mine') {
      // The Organizations the administrator looks after, and the quotes they raised or are assigned
      // to for any other one. It is the rule of `quote_requests.visibility = own`, asked here
      // whatever the setting, so the default list never leaves out a quote of the administrator's.
      const organizationIds = await this.deps.salesRepAssignment.listAssignedOrganizationIds(ctx.adminUserId);
      and.push(quoteVisibilityWhere({ adminUserId: ctx.adminUserId, organizationIds }));
    } else if (filter.scope === 'unassigned') {
      // The flat rule `isUnassigned` answered per row: no assignment row.
      const governed = await this.deps.salesRepAssignment.listOrganizationIdsWithAssignments();
      if (governed.length > 0) and.push({ organizationId: { $nin: governed } });
    }

    const q = filter.q?.trim();
    if (q) {
      const like = `%${likeLiteral(q)}%`;
      const [orgIds, customerIds] = await Promise.all([
        this.deps.organizations.searchIdsByName(q),
        this.deps.customerAccounts.searchIdsByName(q),
      ]);
      and.push({
        $or: [
          { businessId: { $ilike: like } },
          // A whole id, exactly: a fragment of a uuid matches almost every row.
          ...(isUuidShape(q) ? [{ id: q }] : []),
          ...(orgIds.length > 0 ? [{ organizationId: { $in: orgIds } }] : []),
          ...(customerIds.length > 0 ? [{ customerAccountId: { $in: customerIds } }] : []),
        ],
      });
    }
    if (and.length > 0) where['$and'] = and;

    const [field, direction] = (filter.sort ?? 'updatedAt:desc').split(':') as ['updatedAt' | 'total', 'asc' | 'desc'];
    const primary =
      field === 'total' ? { [raw((alias) => quoteAmountSql(alias))]: direction } : { updatedAt: direction };
    const [found, total] = await em.findAndCount(QuoteRequest, where, {
      // The id breaks ties, so a page boundary is stable.
      orderBy: [primary, { id: 'asc' }] as never,
      limit: pageSize,
      offset: (page - 1) * pageSize,
    });
    const rfqs: QuoteRequest[] = [...found];
    if (rfqs.length === 0) return { rows: [], total };

    const items = await em.find(QuoteRequestItem, {
      quoteRequestId: { $in: rfqs.map((r) => r.id) },
    });
    const itemsByRfq = groupBy(items, (i) => i.quoteRequestId);

    const orgs = await this.deps.organizations.findByIds(rfqs.map((r) => r.organizationId));
    const orgById = new Map(orgs.map((o) => [o.id, o]));

    const customers = await this.deps.customerAccounts.findByIds(
      rfqs.map((r) => r.customerAccountId),
    );
    const customerById = new Map(customers.map((c) => [c.id, c]));
    // `specs/199-quote-request-parties/` T033 (FR-005, PQ-3 = A) — the payer is named even when
    // another representative governs it; only its name leaves here.
    const payerNames = await this.deps.partyCandidates.organizationNames(
      rfqs.flatMap((r) => (r.payerOrganizationId ? [r.payerOrganizationId] : [])),
    );

    // The present rates once per Organization, the products and the ordered quotes' order lines in one read each.
    const vatByRfq = await this.deps.rfqService.vatOfQuotes(rfqs, (id) =>
      (itemsByRfq.get(id) ?? []).map((it) => it.productId),
    );
    const rows = rfqs.map((rfq): QuoteRequestSummary => {
      const rfqItems = itemsByRfq.get(rfq.id) ?? [];
      const vat = vatByRfq.get(rfq.id)!;
      const customer = customerById.get(rfq.customerAccountId);
      const org = orgById.get(rfq.organizationId);
      // Exact sums (issue #417), the customer list's helper. The list shows
      // `amount` (issue #456); the two totals stay for API readers.
      const { amount, agreement } = quoteRequestAmount(rfqItems, rfq.currency);
      const totalAtAgreedPrice = rfqItems.every((it) => it.agreedUnitPrice != null)
        ? listTotal(rfqItems.map((it) => ({ price: it.agreedUnitPrice ?? '0', quantity: it.quantity })))
        : null;
      const totalAtCustomerPrice = rfqItems.every((it) => it.desiredUnitPrice != null)
        ? listTotal(rfqItems.map((it) => ({ price: it.desiredUnitPrice ?? '0', quantity: it.quantity })))
        : null;
      return {
        id: rfq.id,
        businessId: rfq.businessId,
        organizationId: rfq.organizationId,
        customerAccountId: rfq.customerAccountId,
        status: rfq.status,
        awaitingCustomerRevisionAcceptance: rfq.awaitingCustomerRevisionAcceptance,
        lineCount: rfqItems.length,
        totalAtCustomerPrice,
        totalAtAgreedPrice,
        amount,
        agreement,
        taxRate: vat.taxRate,
        taxRateStatus: vat.status,
        // `specs/199-quote-request-parties/` FR-020 — the stored document currency.
        currency: rfq.currency,
        submittedAt: rfq.submittedAt?.toISOString() ?? null,
        expiresAt: rfq.expiresAt?.toISOString() ?? null,
        createdAt: rfq.createdAt.toISOString(),
        updatedAt: rfq.updatedAt.toISOString(),
        version: rfq.version,
        organizationName: org?.name ?? '',
        customerDisplayName: customer ? customerDisplayName(customer) : null,
        // `specs/192-quote-request-draft-share/` (FR-009) — the list's *Not shared* badge.
        sharedWithCustomer: rfq.sharedWithCustomer,
        // `specs/199-quote-request-parties/` T033 (FR-005) — `null` = payer not set.
        payerOrganizationId: rfq.payerOrganizationId ?? null,
        payerName: rfq.payerOrganizationId ? (payerNames.get(rfq.payerOrganizationId) ?? null) : null,
        contactDisplayName: customer ? customerDisplayName(customer) : null,
        source: quoteRequestSource(rfq),
      };
    });
    return { rows, total };
  }

  /**
   * Global search over quote requests (`specs/150-admin-global-search/`, T032).
   *
   * The list's visibility, **in the statement**: the request's tenant scope
   * (`orgConstraintFor()`), the reach `adminTenantScopePort` derives for this
   * admin. For a sales representative that is the `canSeeOrganization` rule
   * (issue #305); every other role — `platform_admin` or a custom one —
   * reaches every organization (issue #957). Then `quote_requests.visibility`.
   *
   * Matching, ranking and the `limit + 1` page follow the other providers:
   * literal `likeEscaped` patterns, exact → prefix → rest on the number, then
   * most recent change, then id.
   */
  async searchForAdmin(
    query: QuoteRequestAdminSearchQuery,
  ): Promise<{ rows: QuoteRequestAdminSearchRow[]; hasMore: boolean }> {
    const fields = new Set(query.fields);
    const contains = `%${query.likeEscaped}%`;
    const prefix = `${query.likeEscaped}%`;
    const [orgIds, customerIds] = await Promise.all([
      fields.has('organizationName') ? this.deps.organizations.searchIdsByName(query.text) : [],
      fields.has('customer') ? this.deps.customerAccounts.searchIdsByName(query.text) : [],
    ]);
    // One predicate per selected field, OR-combined; every value is a `?`
    // placeholder, an id set one placeholder per id.
    const matches: Array<{ sql: string; params: readonly unknown[] }> = [];
    if (fields.has('number')) matches.push({ sql: '"business_id" ilike ?', params: [contains] });
    if (orgIds.length > 0) {
      matches.push({ sql: `"organization_id" in (${orgIds.map(() => '?').join(', ')})`, params: orgIds });
    }
    if (customerIds.length > 0) {
      matches.push({
        sql: `"customer_account_id" in (${customerIds.map(() => '?').join(', ')})`,
        params: customerIds,
      });
    }
    if (fields.has('customerNote')) matches.push({ sql: '"header_note" ilike ?', params: [contains] });
    if (query.isUuid) matches.push({ sql: '"id" = ?::uuid', params: [query.text] });
    if (matches.length === 0) return { rows: [], hasMore: false };

    const constraint = orgConstraintFor();
    if (reachesNoOrganization(constraint)) return { rows: [], hasMore: false };
    // The platform's predicate for the reach (issue #305): a sales
    // representative's is every organization nobody else governs.
    const tenantReach = constraint.kind === 'all' ? null : orgScopeSql('organization_id', constraint);

    const visible = quoteVisibilitySql(await this.deps.quoteVisibility.current());

    const em = this.deps.emFactory();
    const exact: string[] = [];
    const bindings: unknown[] = [];
    if (query.isUuid) {
      exact.push('"id" = ?::uuid');
      bindings.push(query.text);
    }
    if (fields.has('number')) {
      exact.push('lower("business_id") = lower(?)');
      bindings.push(query.text);
    }
    let rank = '';
    if (exact.length > 0) {
      const starts = fields.has('number') ? ' when "business_id" ilike ? then 1' : '';
      if (fields.has('number')) bindings.push(prefix);
      rank = `case when ${exact.join(' or ')} then 0${starts} else 2 end, `;
    }
    // The reach first, then the OR of the matches — in the statement.
    const where = [
      ...(tenantReach !== null ? [{ sql: `(${tenantReach.sql})`, params: tenantReach.params }] : []),
      ...(visible !== null ? [visible] : []),
      { sql: `(${matches.map((m) => m.sql).join(' or ')})`, params: matches.flatMap((m) => m.params) },
    ];
    const ids = (
      await em.execute<Array<{ id: string }>>(
        `select "id" from "quote_requests" where ${where.map((w) => w.sql).join(' and ')}
          order by ${rank}"updated_at" desc, "id" asc limit ?`,
        [...where.flatMap((w) => w.params), ...bindings, query.limit + 1],
      )
    ).map((r) => r.id);
    const page = ids.slice(0, query.limit);
    if (page.length === 0) return { rows: [], hasMore: false };

    const found = await em.find(QuoteRequest, { id: { $in: page } });
    const byId = new Map(found.map((r) => [r.id, r]));
    const ranked = page.map((id) => byId.get(id)).filter((r): r is QuoteRequest => r !== undefined);
    const orgs = await this.deps.organizations.findByIds([...new Set(ranked.map((r) => r.organizationId))]);
    const orgName = new Map(orgs.map((o) => [o.id, o.name]));
    return {
      hasMore: ids.length > query.limit,
      rows: ranked.map((quote) => ({
        id: quote.id,
        businessId: quote.businessId,
        organizationName: orgName.get(quote.organizationId) ?? null,
        submittedAt: (quote.submittedAt ?? quote.createdAt).toISOString(),
        status: quote.status,
        sharedWithCustomer: quote.sharedWithCustomer,
      })),
    };
  }

  async getById(ctx: AdminContext, rfqId: string): Promise<RfqDto> {
    const em = this.deps.emFactory();
    const rfq = await this.findVisibleForAdmin(em, ctx, rfqId);
    const dto = await this.#adminView(ctx, em, rfq);
    // Enrich with Organization + Customer display fields so the admin detail
    // can render them by name (parity with the Order detail view).
    const [org, customer] = await Promise.all([
      this.deps.organizations.findById(rfq.organizationId),
      this.deps.customerAccounts.findById(rfq.customerAccountId),
    ]);
    return {
      ...dto,
      organization: org
        ? {
            id: org.id,
            name: org.name,
            legalName: org.legalName ?? null,
            taxId: organizationCompanyTaxId(org),
            isPersonal: org.isPersonal,
            vatStatus: org.vatStatus,
          }
        : null,
      customer: customer
        ? {
            id: customer.id,
            firstName: customer.firstName ?? null,
            lastName: customer.lastName ?? null,
            email: customer.email,
          }
        : null,
    };
  }

  /**
   * Feature 146 (FR-010 – FR-019; research R8; contract §3) — the admin
   * History: the most recent {@link HISTORY_EVENT_WINDOW} events merged into
   * entries, attributed and diffed on read.
   *
   * Bounded (threat model T9): one read of `window + 1` events, the revisions
   * those events reference, then only the predecessors of the modifications'
   * revisions. One `findByIds` per actor port — customers `activeOnly`, so a
   * deleted account's PII is never read and its entries name an unknown user
   * (FR-018) — and one variant read for the labels.
   *
   * `specs/179-rfq-and-customer-notifications/` WP-06 (FR-070) — plus the
   * notification delivery records of the window's events, one read on
   * `(quote_request_id, source_event_id)`; their recipients join the actor
   * reads, so each side is still one batched read.
   */
  async history(ctx: AdminContext, rfqId: string): Promise<QuoteRequestHistory> {
    const em = this.deps.emFactory();
    const rfq = await this.findVisibleForAdmin(em, ctx, rfqId);

    const latest = await this.deps.eventService.listLatestForRfq(rfq.id, HISTORY_EVENT_WINDOW + 1);
    const truncated = latest.length > HISTORY_EVENT_WINDOW;
    const events: HistoryEventInput[] = latest
      .slice(0, HISTORY_EVENT_WINDOW)
      .reverse()
      .map((event) => ({
        id: event.id,
        eventType: event.eventType,
        actorAdminUserId: event.actorAdminUserId ?? null,
        actorCustomerAccountId: event.actorCustomerAccountId ?? null,
        actorRoleLabel: event.actorRoleLabel ?? null,
        payload: event.payload ?? {},
        revisionId: event.revisionId ?? null,
        createdAt: event.createdAt,
      }));

    const referenced = await this.deps.revisionService.findForHistory(rfq.id, {
      ids: events.flatMap((event) => (event.revisionId ? [event.revisionId] : [])),
    });
    const revisions: HistoryRevisionInput[] = referenced.map(toHistoryRevision);
    revisions.push(
      ...(await this.deps.revisionService.findForHistory(rfq.id, predecessorsToRead(events, revisions))).map(
        toHistoryRevision,
      ),
    );

    const deliveries = await this.#historyDeliveries(em, rfq.id, events.map((event) => event.id));

    // `specs/219-quote-base-document/` T012 (FR-013, FR-014) — the chain as this administrator may
    // see it: a related quote out of reach adds no entry and is named by no entry or payload.
    const chain = await readQuoteChainWith(em, this.adminReader(ctx), rfq, relatedQuoteIdsOf(events));
    // The role each derived quote's creator acted under, from its creation event (one read for all).
    const derivedCreations =
      chain.derivedRows.length === 0
        ? []
        : await em.find(
            QuoteRequestEvent,
            { quoteRequestId: { $in: chain.derivedRows.map((row) => row.id) }, eventType: 'created' },
            { fields: ['quoteRequestId', 'actorRoleLabel'] },
          );
    const derivedRoles = new Map(derivedCreations.map((event) => [event.quoteRequestId, event.actorRoleLabel ?? null]));
    const derived = chain.derivedRows.map((row) => ({
      quote: toRelatedQuote(row),
      createdAt: row.createdAt,
      actorAdminUserId: row.createdByAdminUserId ?? null,
      actorCustomerAccountId: row.createdByAdminUserId ? null : row.customerAccountId,
      actorRoleLabel: derivedRoles.get(row.id) ?? null,
    }));

    // `specs/228-bulk-owner-reassignment/` (R-12) — the assignments, from the audit log: not events,
    // so they move neither the expiry (`LAST_ACTIVITY`) nor anything the customer reads.
    const assignments = (
      this.deps.assignmentLog
        ? await this.deps.assignmentLog.findByObjectIds({ action: 'quote_request.assign', objectType: 'quote_request', objectIds: [rfq.id] })
        : []
    ).map((entry) => ({
      id: entry.id,
      occurredAt: entry.actedAt,
      actorAdminUserId: entry.actorAdminUserId ?? null,
      fromAdminUserId: idIn(entry.stateBefore, 'assignedAdminUserId'),
      toAdminUserId: idIn(entry.stateAfter, 'assignedAdminUserId'),
      operationId: idIn(entry.stateAfter, 'operationId'),
    }));

    const adminIds = unique([
      ...assignments.flatMap((entry) => [entry.actorAdminUserId, entry.fromAdminUserId, entry.toAdminUserId]),
      ...derived.map((entry) => entry.actorAdminUserId),
      ...events.map((event) => event.actorAdminUserId),
      ...deliveries.filter((d) => d.recipientKind === 'admin').map((d) => d.recipientId),
    ]);
    const customerIds = unique([
      ...derived.map((entry) => entry.actorCustomerAccountId),
      ...events.filter((event) => !event.actorAdminUserId).map((event) => event.actorCustomerAccountId),
      ...deliveries.filter((d) => d.recipientKind === 'customer').map((d) => d.recipientId),
    ]);
    const [admins, customers, variantLabels] = await Promise.all([
      adminIds.length > 0 ? this.deps.adminUsers.findByIds(adminIds) : [],
      customerIds.length > 0 ? this.deps.customerAccounts.findByIds(customerIds, { activeOnly: true }) : [],
      // Issue #3558 — a variant is named as on a line the operator adds.
      this.deps.rfqService.lineVariantLabels(
        revisions.flatMap((revision) => revision.itemsSnapshot.map((line) => line.variantId)),
        rfq.salesChannelId ?? null,
        null,
      ),
    ]);

    // `specs/228-bulk-owner-reassignment/` — the role each assignment's author is shown with, as the
    // derived quotes' are (`derivedRoles`): one read for every entry, never one per entry.
    const assignmentRoles = await this.#assignmentRoles(assignments, admins);
    const adminDirectory = adminActorDirectory(admins);
    const customerDirectory = customerActorDirectory(customers);
    // `specs/199-quote-request-parties/` T036 — the names of the parties the party entries
    // changed: payers and the quote's current branch under the system scope (PQ-3 = A), contacts
    // whatever became of them. Checkpoint A, security warn 1: any other branch is named only when
    // this operator reaches it; one they do not reach keeps its id and shows no name.
    const partyIds = partyIdsOf(events);
    const otherBranches = partyIds.branches.filter((id) => id !== rfq.organizationId);
    const reachable = await Promise.all(
      otherBranches.map((id) => adminCanSeeOrganization(this.deps.salesRepAssignment, ctx.adminUserId, id)),
    );
    const namedOrganizations = [
      ...new Set([
        ...partyIds.payers,
        ...partyIds.branches.filter((id) => id === rfq.organizationId),
        ...otherBranches.filter((_, index) => reachable[index]),
      ]),
    ];
    const [partyOrganizations, partyContacts] = await Promise.all([
      this.deps.partyCandidates.organizationNames(namedOrganizations),
      partyIds.contacts.length > 0 ? this.deps.customerAccounts.findByIds(partyIds.contacts) : [],
    ]);
    const partyNames = new Map(partyOrganizations);
    for (const [id, actor] of customerActorDirectory(partyContacts)) {
      if (actor.name !== null) partyNames.set(id, actor.name);
    }
    return {
      entries: projectHistory(
        events,
        revisions,
        {
          admins: adminDirectory,
          customers: customerDirectory,
          variantLabels,
          parties: partyNames,
        },
        deliveriesByEvent(deliveries, { admins: adminDirectory, customers: customerDirectory }),
        {
          base: chain.baseQuote,
          hasBase: chain.baseQuote !== null || chain.baseQuoteOutOfReach,
          derived,
          readable: chain.readable,
          windowStart: truncated ? (events[0]?.createdAt ?? null) : null,
          assignments: assignments.map((entry) => ({
            ...entry,
            actorRoleLabel: entry.actorAdminUserId === null ? null : (assignmentRoles.get(entry.actorAdminUserId) ?? null),
          })),
        },
      ),
      truncated,
    };
  }

  /** The delivery records announcing any of `eventIds` — the History's window, never more. */
  async #historyDeliveries(em: EntityManager, rfqId: string, eventIds: string[]): Promise<HistoryDeliveryInput[]> {
    if (eventIds.length === 0) return [];
    const records = await em.find(QuoteRequestNotification, { quoteRequestId: rfqId, sourceEventId: { $in: eventIds } });
    return records.map((record) => ({
      id: record.id,
      sourceEventId: record.sourceEventId,
      recipientKind: record.recipientKind,
      recipientId: record.recipientId,
      channel: record.channel,
      status: record.status,
      attempts: record.attempts,
      lastError: record.lastError ?? null,
      closedAt: record.closedAt ?? null,
    }));
  }

  // -------------------------------------------------------------------------
  // The operator's writes — Commands (issue #1824)
  // -------------------------------------------------------------------------

  /**
   * What the operator's Commands (`commands/quote-request-admin-commands.ts`)
   * read and write through. `quoteRequestCommandPort` builds its Commands from
   * the same factories over the same dependencies, so the route and the port
   * cannot write differently.
   */
  get commandDeps(): QuoteRequestAdminCommandDeps {
    return this.deps;
  }

  /**
   * Run one of the operator's Commands on the Command Bus — its one audit
   * entry, its history and notification records and its event commit
   * together — and then, for a write that recorded notifications, wake their
   * delivery: after the commit, never before it. The admin routes and
   * `quoteRequestCommandPort` both write through here.
   */
  async runWrite<T>(command: Command<T>, { notifies }: { notifies: boolean }): Promise<T> {
    const result = await this.deps.commandBus.run(command);
    if (notifies) this.kickNotificationDelivery();
    return result;
  }

  /**
   * `specs/208-quote-line-editing/` T042 (R-7, S10) — what `GET :id/line-catalog` reads the
   * catalogue for: the quote's lines (product and variant, in storage order) and its sales channel,
   * after the same scoped load as `GET :id`, so a quote outside the administrator's reach answers
   * 404 exactly as an unknown id does, before anything else is read.
   */
  async linesForCatalog(
    ctx: AdminContext,
    rfqId: string,
  ): Promise<{ lines: Array<{ productId: string; variantId: string | null }>; salesChannelId: string | null }> {
    const em = this.deps.emFactory();
    const rfq = await this.findVisibleForAdmin(em, ctx, rfqId);
    const items = await em.find(QuoteRequestItem, { quoteRequestId: rfq.id }, { orderBy: LINE_STORAGE_ORDER });
    return {
      lines: items.map((item) => ({ productId: item.productId, variantId: item.variantId ?? null })),
      salesChannelId: rfq.salesChannelId ?? null,
    };
  }

  /** The admin request's administrator, as the history names the writer. */
  static operatorOf(ctx: AdminContext): QuoteRequestOperator {
    return { kind: 'admin', adminUserId: ctx.adminUserId, roleLabel: ctx.roleLabel };
  }

  /**
   * The full quote as an admin answer (`serializeFull` with the admin's keys) — the detail, and the
   * answer of every write that returns the quote. `specs/202-product-visibility-rules/` T085b
   * (FR-043, M7, OQ-12): each line the shell marks for the requesting administrator gains
   * `noFixedPrice: true`, read live whatever the line's agreed price; with nothing marked — an
   * unrestricted administrator, `product_visibility_rules` off — the answer is the serializer's
   * own, untouched (SC-003). Here a failure of the read is not caught: the detail has written
   * nothing, so it fails loud. The writes answer through {@link #adminViewAfterWrite}. The customer's
   * answers never come through here.
   */
  async #adminView(ctx: AdminContext, em: EntityManager, rfq: QuoteRequest): Promise<RfqDto> {
    const dto = await this.deps.rfqService.serializeFull(em, rfq, this.adminReader(ctx));
    return this.#withNoFixedPrice(ctx, dto);
  }

  /**
   * {@link #adminView} for a write whose Command has already committed: `dto` is the answer the
   * Command built before its commit (issue #2390), and the marker is added to it afterwards. The
   * marker is informational (narrowing decisions fail closed elsewhere, and the write's lines were
   * admitted before the commit by `assertLinesInCategory`), so a failed read of it must not turn a
   * saved change into an error — a retried create would make a second quote. The answer is then
   * the Command's, unmarked, and the whole error is logged.
   */
  async #adminViewAfterWrite(ctx: AdminContext, dto: RfqDto, operation: AdminWriteOperation): Promise<RfqDto> {
    try {
      return await this.#withNoFixedPrice(ctx, dto);
    } catch (err) {
      const operator = RfqAdminService.operatorOf(ctx);
      this.deps.log.error(
        { err, quoteRequestId: dto.id, operation, operatorKind: operator.kind, adminUserId: ctx.adminUserId },
        'quote_requests: the "no fixed price" marker could not be read after a committed write; answered unmarked',
      );
      return dto;
    }
  }

  async #withNoFixedPrice(ctx: AdminContext, dto: RfqDto): Promise<RfqDto> {
    // Deliberately live, after a commit too: `checkLines` reads the category as it is now, not as
    // it was when the line was stored or admitted.
    const marked = await this.deps.productVisibility.noFixedPriceLines(
      RfqAdminService.operatorOf(ctx),
      dto.items.map((item) => ({ productId: item.productId, variantId: item.variantId })),
    );
    if (!marked.includes(true)) return dto;
    return {
      ...dto,
      items: dto.items.map((item, index) =>
        marked[index] === true ? { ...item, noFixedPrice: true as const } : item,
      ),
    };
  }

  // -------------------------------------------------------------------------
  // Approve (US2)
  // -------------------------------------------------------------------------

  async approve(
    ctx: AdminContext,
    rfqId: string,
    expectedVersion: number | null,
    note: string | undefined,
  ): Promise<RfqDto> {
    return this.#writeAnswered(
      ctx,
      'approve',
      makeApproveQuoteRequestCommand(this.deps, {
        quoteRequestId: rfqId,
        operator: RfqAdminService.operatorOf(ctx),
        expectedVersion,
        note,
      }),
      { notifies: true },
    );
  }

  /** Issue #3558 — the variants a line can be completed with: those of its product this operator may see. */
  async lineVariantOptions(ctx: AdminContext, rfqId: string, itemId: string): Promise<QuoteLineVariantOption[]> {
    const em = this.deps.emFactory();
    const rfq = await this.findVisibleForAdmin(em, ctx, rfqId);
    const line = isUuidShape(itemId) ? await em.findOne(QuoteRequestItem, { id: itemId, quoteRequestId: rfq.id }) : null;
    if (!line) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Quote Request line not found.');
    const [product] = await this.deps.catalogProducts.findByIds([line.productId], { liveOnly: true });
    if (!product) return [];
    const variants = await this.deps.catalogProducts.listVariantsByProductIds([line.productId]);
    const visible = await this.deps.productVisibility.visibleLines(
      RfqAdminService.operatorOf(ctx),
      variants.map((variant) => ({ productId: line.productId, variantId: variant.id })),
    );
    const labels = await this.deps.rfqService.lineVariantLabels(
      variants.map((variant) => variant.id),
      rfq.salesChannelId ?? null,
      null,
    );
    return variants
      .filter((_, index) => visible[index])
      .map((variant) => ({ id: variant.id, sku: variant.sku, label: labels.get(variant.id) ?? variant.sku }));
  }

  /** Issue #3558 — the variant of a line that has none, without a new negotiation. */
  async completeLineVariant(
    ctx: AdminContext,
    rfqId: string,
    expectedVersion: number | null,
    line: { itemId: string; variantId: string; expiresInDays?: number },
  ): Promise<RfqDto> {
    return this.#writeAnswered(
      ctx,
      'completeLineVariant',
      makeCompleteLineVariantCommand(this.deps, {
        quoteRequestId: rfqId,
        operator: RfqAdminService.operatorOf(ctx),
        expectedVersion,
        ...line,
      }),
      { notifies: true },
    );
  }

  // -------------------------------------------------------------------------
  // Prepare the customer's basket (issue #170)
  // -------------------------------------------------------------------------

  /**
   * Put an approved request's lines into the basket of the **customer who owns
   * it**, at the agreed prices, for that customer to check out.
   *
   * The admin screen's order action used to post to the storefront's
   * `convert-to-order`, which is `requireCustomer`-guarded: an administrator's
   * session answered `401`, which the Admin UI reads as an expired session.
   * Had it been accepted it would have seeded the *caller's* basket. This is
   * the operator's version of the same conversion — the same rules, through
   * `RfqService.seedBasketFromApproved` — aimed at the request's customer, for
   * a request this administrator may see. Like the customer's conversion it
   * replaces what that customer's basket held.
   *
   * A customer holds one basket per sales channel
   * (`specs/154-sales-channel-access/`). The one seeded is the basket of the
   * channel the quote was raised on — the store the customer agreed it in, and
   * the one channel a conversion can honestly be judged against (see
   * `seedBasketFromApproved`). A request that records no channel (raised before
   * requests did) falls back to `fallbackChannelId`, the channel the admin
   * request resolved to — the system default.
   */
  async prepareCustomerBasket(
    ctx: AdminContext,
    rfqId: string,
    fallbackChannelId: string,
  ): Promise<{ cartId: string; customerAccountId: string; itemCount: number }> {
    const em = this.deps.emFactory();
    const rfq = await this.findVisibleForAdmin(em, ctx, rfqId);
    // The status first (fix round item 5): a quote that is not approved answers as such, whoever
    // its contact is.
    assertApprovedForBasket(rfq);
    // `specs/199-quote-request-parties/` T031 (FR-009b fallback B, owner decision 2026-12-02) — a
    // basket belongs to a member of the quote's branch. Fail closed (fix round, blocker 1): the
    // contact is read under the system scope, and anything but an account of the branch itself —
    // a head-office account, one that left the tree, an unreadable one — is refused. The operator
    // changes the contact to a branch account first (P7 = A), or the branch orders itself.
    // D2 (checkpoint A): a deleted branch account is no member either.
    if (!isBranchMember(await this.deps.partyCandidates.contactFacts(rfq.customerAccountId, rfq.organizationId))) {
      throw new HttpError(
        409,
        ERROR_CODES.RFQ_PARTY_CHANGE_NOT_ALLOWED,
        "The quote's contact is not a member of its branch, so no basket is prepared for them.",
        { code: 'head_office_contact_basket' },
      );
    }
    const owner = {
      customerAccountId: rfq.customerAccountId,
      organizationId: rfq.organizationId,
      salesChannelId: rfq.salesChannelId ?? fallbackChannelId,
    };
    // Issue #2474 — the seed and its one audit entry are the Command
    // `quote_request.prepare_customer_basket`; the basket itself commits in `carts`.
    const seeded = await this.runWrite(
      makePrepareCustomerBasketCommand({
        quoteRequestId: rfq.id,
        customerAccountId: owner.customerAccountId,
        seed: (within) => this.deps.rfqService.seedBasketFromApproved(within, rfq, owner, 'operator'),
      }),
      { notifies: false },
    );
    return { cartId: seeded.cartId, customerAccountId: owner.customerAccountId, itemCount: seeded.itemCount };
  }

  // -------------------------------------------------------------------------
  // Cancel (US2)
  // -------------------------------------------------------------------------

  async cancel(
    ctx: AdminContext,
    rfqId: string,
    expectedVersion: number | null,
    reason: string | undefined,
  ): Promise<RfqDto> {
    return this.#writeAnswered(
      ctx,
      'cancel',
      makeCancelQuoteRequestCommand(this.deps, {
        quoteRequestId: rfqId,
        operator: RfqAdminService.operatorOf(ctx),
        expectedVersion,
        reason,
      }),
      { notifies: true },
    );
  }

  /** `quote_requests.default_validity_days`; `0` when no reader is composed. */
  private async defaultValidityDays(): Promise<number> {
    return (await this.deps.resolveDefaultValidityDays?.()) ?? 0;
  }

  /**
   * `GET /api/v1/admin/quote-requests/create-defaults`
   * (`specs/192-quote-request-draft-share/`, contracts/admin-api.md §2) — what
   * the create screen pre-fills: the default validity in days, `null` for none.
   */
  async createDefaults(): Promise<{ validityDays: number | null }> {
    return { validityDays: normaliseShareValidityDays(await this.defaultValidityDays()) };
  }

  // -------------------------------------------------------------------------
  // Share with the customer (`specs/192-quote-request-draft-share/`)
  // -------------------------------------------------------------------------

  /**
   * Share an unshared operator quote with its customer: the Command
   * `quote_request.share` (research R-4) — its refusals, its write and every
   * present `beforeCommit` hook in one transaction. Delivery of the `prepared`
   * records is kicked once the Command committed, never before.
   *
   * The answer is the shared quote as the Command wrote it, built inside the
   * Command (issue #2390); the Command checked the operator's reach to it.
   */
  async share(
    ctx: AdminContext,
    rfqId: string,
    expectedVersion: number | null,
    options: { confirmedBaseQuoteStatus?: RfqStatus | undefined } = {},
  ): Promise<RfqDto> {
    const { answer } = await this.runWrite(
      answeredInWrite(
        makeShareQuoteRequestCommand(
          {
            quoteRequestId: rfqId,
            expectedVersion,
            roleLabel: ctx.roleLabel,
            ...(options.confirmedBaseQuoteStatus ? { confirmedBaseQuoteStatus: options.confirmedBaseQuoteStatus } : {}),
          },
          {
            salesRepScope: this.deps.salesRepAssignment,
            quoteVisibility: this.deps.quoteVisibility,
            eventService: this.deps.eventService,
            notificationService: this.deps.notificationService,
            revisionService: this.deps.revisionService,
            partyCandidates: this.deps.partyCandidates,
            catalogProducts: this.deps.catalogProducts,
            ...(this.deps.orderQuoteSource ? { orderQuoteSource: this.deps.orderQuoteSource } : {}),
            log: { warn: (context, message) => this.deps.log.warn(context, message) },
          },
        ),
        (em, { quote }) => this.#answer(ctx, em, quote),
      ),
      { notifies: true },
    );
    return this.#adminViewAfterWrite(ctx, answer, 'share');
  }

  /**
   * `specs/219-quote-base-document/` T030 (contracts/admin-api.md §3) — what sharing this derived
   * draft does to its base quote: `quote_request.set_base_quote_choice`. Notifies nobody.
   */
  async setBaseQuoteChoice(ctx: AdminContext, rfqId: string, expectedVersion: number | null, onShare: BaseQuoteOnShare): Promise<RfqDto> {
    return this.#writeAnswered(
      ctx,
      'setBaseQuoteChoice',
      makeSetBaseQuoteChoiceCommand(
        { quoteRequestId: rfqId, onShare, expectedVersion, adminUserId: RfqAdminService.operatorOf(ctx).adminUserId },
        { salesRepAssignment: this.deps.salesRepAssignment, quoteVisibility: this.deps.quoteVisibility },
      ),
      { notifies: false },
    );
  }

  /**
   * `specs/199-quote-request-parties/` T028, T029 (contracts/admin-api.md §3) — change the
   * contact, the branch or the payer: `quote_request.change_parties`. A contact change on a
   * shared quote records `prepared` for the new contact, so the delivery is kicked.
   */
  async changeParties(
    ctx: AdminContext,
    rfqId: string,
    expectedVersion: number | null,
    body: AdminChangeQuoteRequestParties,
  ): Promise<RfqDto> {
    return this.#writeAnswered(
      ctx,
      'changeParties',
      makeChangeQuoteRequestPartiesCommand(this.deps, {
        quoteRequestId: rfqId,
        operator: RfqAdminService.operatorOf(ctx),
        expectedVersion,
        body,
      }),
      { notifies: true },
    );
  }

  // -------------------------------------------------------------------------
  // Internal-side claim (informational; visibility is per-org, not per-rfq)
  // -------------------------------------------------------------------------

  async assign(ctx: AdminContext, rfqId: string, targetAdminUserId: string): Promise<RfqDto> {
    return this.#writeAnswered(
      ctx,
      'assign',
      makeAssignQuoteRequestCommand(this.deps, {
        quoteRequestId: rfqId,
        operator: RfqAdminService.operatorOf(ctx),
        // The route reads no `If-Match` here, as before.
        expectedVersion: null,
        adminUserId: targetAdminUserId,
      }),
      { notifies: false },
    );
  }

  // -------------------------------------------------------------------------
  // Modify (US3) — also handles edits to Created from admin (US4)
  // -------------------------------------------------------------------------

  async modify(
    ctx: AdminContext,
    rfqId: string,
    expectedVersion: number | null,
    body: AdminPatchQuoteRequest,
  ): Promise<RfqDto> {
    return this.#writeAnswered(
      ctx,
      'modify',
      makeModifyQuoteRequestCommand(this.deps, {
        quoteRequestId: rfqId,
        operator: RfqAdminService.operatorOf(ctx),
        expectedVersion,
        body,
      }),
      { notifies: true },
    );
  }

  // -------------------------------------------------------------------------
  // Create on behalf (US4)
  // -------------------------------------------------------------------------

  /**
   * Feature 163 (FR-018) — the lines of an operator-created request whose
   * product is not available to the Organization at the request's channel, in
   * the channel's default language (N2), now. Accepted regardless: this is a
   * warning for the operator, never a refusal (the exemption of
   * `quote_request.create_on_behalf` stands). The channel is
   * {@link onBehalfChannelId}'s, the one the create checked and stored; a
   * request with no channel was refused there, so the `[]` below only answers
   * a direct caller (FR-007).
   */
  async onBehalfWarnings(
    body: Pick<AdminCreateQuoteRequest, 'organizationId' | 'items' | 'salesChannelId'>,
  ): Promise<AdminQuoteRequestWarning[]> {
    const channelId = onBehalfChannelId(body);
    if (channelId === null) return [];
    const productIds = Array.from(new Set(body.items.map((it) => it.productId)));
    if (productIds.length === 0) return [];
    const available = await this.deps.catalogAvailability.filterAvailable(productIds, {
      channelId,
      languageCode: null,
      // The customer the operator names: the request's own actor is the operator.
      audience: rfqAudience({ organizationId: body.organizationId }),
    });
    return productIds
      .filter((productId) => !available.has(productId))
      .map((productId) => ({ productId, code: 'PRODUCT_UNAVAILABLE_IN_SCOPE' as const }));
  }

  /**
   * The operator's create: the new quote and, feature 163 (FR-018), its lines
   * not available to the Organization at its channel — both read inside the
   * Command (issue #2390), so a create that could not answer wrote nothing and
   * a retry makes one quote request.
   */
  async createOnBehalf(ctx: AdminContext, body: AdminCreateQuoteRequest): Promise<AdminCreateAnswer> {
    // `specs/192-quote-request-draft-share/` (FR-005) — the new quote is
    // unshared and records nothing for its customer, so nothing is kicked;
    // `share` kicks the `prepared` delivery.
    const { answer } = await this.runWrite(
      answeredInWrite(
        makeCreateOnBehalfCommand(this.deps, { operator: RfqAdminService.operatorOf(ctx), body }),
        async (em, rfq) => ({ quote: await this.#answer(ctx, em, rfq), warnings: await this.onBehalfWarnings(body) }),
      ),
      { notifies: false },
    );
    return { ...answer, quote: await this.#adminViewAfterWrite(ctx, answer.quote, 'createOnBehalf') };
  }

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  /**
   * Issue #2390 — run an operator's write with its answer built inside it, on
   * its transactional `em`, before the commit. A write that could not build
   * its answer rolls back and answers the error; one that committed answers
   * success. The Command, its audit state, event and hook data are the write's
   * own ({@link answeredInWrite}).
   */
  async #writeAnswered(
    ctx: AdminContext,
    operation: AdminWriteOperation,
    command: Command<QuoteRequest>,
    options: { notifies: boolean },
  ): Promise<RfqDto> {
    const { answer } = await this.runWrite(
      answeredInWrite(command, (em, rfq) => this.#answer(ctx, em, rfq)),
      options,
    );
    return this.#adminViewAfterWrite(ctx, answer, operation);
  }

  /** The admin answer to an operator's write: the full view of the quote it wrote. */
  #answer(ctx: AdminContext, em: EntityManager, rfq: QuoteRequest): Promise<RfqDto> {
    return this.deps.rfqService.serializeFull(em, rfq, this.adminReader(ctx));
  }

  /** After a commit that recorded deliveries, never before it. */
  private kickNotificationDelivery(): void {
    this.deps.notificationKick?.();
  }

  private async findVisibleForAdmin(
    em: EntityManager,
    ctx: AdminContext,
    rfqId: string,
  ): Promise<QuoteRequest> {
    // Threat model C1 (Constitution XI) — a request outside the caller's
    // organizations, or one the visibility setting hides, answers exactly as an
    // unknown id does, so its existence does not leak.
    const notFound = () => new HttpError(404, ERROR_CODES.NOT_FOUND, 'Quote Request not found.');
    if (!isUuidShape(rfqId)) throw notFound();
    const rfq = await em.findOne(QuoteRequest, { id: rfqId });
    if (!rfq || !(await this.#adminMayOpen(rfq, ctx, new Map(), await this.deps.quoteVisibility.current()))) throw notFound();
    return rfq;
  }

  /**
   * `specs/219-quote-base-document/` T010 (research R-05) — the batch form of
   * `findVisibleForAdmin`: the quotes among `ids` this administrator may open. One read of the
   * rows; the reach asked once per Organization. The predicate is the single read's.
   */
  async visibleForAdmin(em: EntityManager, ctx: AdminContext, ids: readonly string[]): Promise<QuoteRequest[]> {
    const wanted = ids.filter((value) => isUuidShape(value));
    if (wanted.length === 0) return [];
    const rows = await em.find(QuoteRequest, { id: { $in: wanted } });
    const reach = new Map<string, Promise<boolean>>();
    // `quote_requests.visibility`, read once for the batch: a quote it hides reads as one out of reach.
    const scope = await this.deps.quoteVisibility.current();
    const visible: QuoteRequest[] = [];
    for (const row of rows) {
      if (await this.#adminMayOpen(row, ctx, reach, scope)) visible.push(row);
    }
    return visible;
  }

  /**
   * `GET /api/v1/admin/quote-requests/:id/derivation-draft` (`specs/219-quote-base-document/` T016,
   * contracts/admin-api.md §1) — the prefill of a quote based on `rfqId`. Reads only. An unknown,
   * malformed or out-of-reach id answers the one `404` of `findVisibleForAdmin`. A line whose
   * product is gone, or outside the operator's visibility category, is left out and named; an
   * archived one stays and is refused at save as today.
   */
  async derivationDraft(ctx: AdminContext, rfqId: string): Promise<AdminQuoteRequestDerivationDraft> {
    const em = this.deps.emFactory();
    const base = await this.findVisibleForAdmin(em, ctx, rfqId);
    const arranged = await loadArrangedQuoteLines(em, base.id);
    const separators = orderSeparators(await loadQuoteSeparators(em, base.id), arranged.groups);
    const lines = arranged.lines;
    const [headerNoteIsOperators, products, visible, channels, parties] = await Promise.all([
      this.deps.revisionService.headerNoteIsOperators(base),
      lines.length > 0 ? this.deps.catalogProducts.findByIds(unique(lines.map((line) => line.productId))) : [],
      this.deps.productVisibility.visibleLines(
        RfqAdminService.operatorOf(ctx),
        lines.map((line) => ({ productId: line.productId, variantId: line.variantId ?? null })),
      ),
      this.deps.channelMembership.listChannelsForEntity('organization', base.organizationId),
      this.partyCandidates(ctx, {
        organizationId: base.organizationId,
        ...(base.salesChannelId ? { salesChannelId: base.salesChannelId } : {}),
      }),
    ]);
    const existing = new Set(products.map((product) => product.id));
    return buildDerivationDraft({
      base: {
        ...toRelatedQuote(base),
        organizationId: base.organizationId,
        customerAccountId: base.customerAccountId,
        payerOrganizationId: base.payerOrganizationId ?? null,
        salesChannelId: base.salesChannelId ?? null,
        currency: base.currency,
        headerNote: base.headerNote ?? null,
        headerNoteIsOperators,
      },
      groups: arranged.groups.map((group) => ({ id: group.id, name: group.name })),
      lines: lines.map((line) => ({
        id: line.id,
        productId: line.productId,
        productName: line.productName,
        variantId: line.variantId ?? null,
        variantLabel: line.variantLabel ?? null,
        packagingUnitName: line.packagingUnitName ?? null,
        packagingUnitBaseQuantity: line.packagingUnitBaseQuantity != null ? Number(line.packagingUnitBaseQuantity) : null,
        quantity: line.quantity,
        agreedUnitPrice: line.agreedUnitPrice != null ? Number(line.agreedUnitPrice) : null,
        lineNote: line.lineNote ?? null,
        lineDescription: line.lineDescription ?? null,
        groupId: line.groupId ?? null,
      })),
      separators: separators.map((separator) => ({ title: separator.title, groupId: separator.groupId ?? null, lineIndex: separator.lineIndex })),
      usable: lines.map((line, index) => existing.has(line.productId) && visible[index] === true),
      contactEligible: parties.contacts.some(
        (contact) => contact.customerAccountId === base.customerAccountId && contact.eligibility === 'eligible',
      ),
      payerIsCandidate:
        base.payerOrganizationId != null && parties.candidates.some((candidate) => candidate.organizationId === base.payerOrganizationId),
      channelActive: base.salesChannelId != null && channels.some((channel) => channel.id === base.salesChannelId && channel.active),
      customFieldValues: base.customFieldValues ?? {},
    });
  }

  /** `specs/219-quote-base-document/` — this administrator as a reader of related quotes (`base-quote-chain.ts`). */
  adminReader(ctx: AdminContext): QuoteReader {
    return { audience: 'admin', visibleAmong: (em, ids) => this.visibleForAdmin(em, ctx, ids) };
  }

  /**
   * Whether this administrator may open `rfq`: the one rule of the single and the batch read — the
   * Organization reach, and `quote_requests.visibility` (`specs/222-quote-request-visibility/`) as
   * `scope`. Every related-quote read of the chain (`specs/219-quote-base-document/`) goes through
   * here, so a quote the setting hides reads exactly as one out of reach.
   */
  async #adminMayOpen(
    rfq: QuoteRequest,
    ctx: AdminContext,
    reach: Map<string, Promise<boolean>>,
    scope: QuoteVisibilityScope,
  ): Promise<boolean> {
    if (!quoteInScope(scope, rfq)) return false;
    let answer = reach.get(rfq.organizationId);
    if (answer === undefined) {
      answer = adminCanSeeOrganization(this.deps.salesRepAssignment, ctx.adminUserId, rfq.organizationId);
      reach.set(rfq.organizationId, answer);
    }
    return answer;
  }

  /**
   * `specs/228-bulk-owner-reassignment/` — the role label of each administrator who made one of
   * `assignments`, by their role now: an assignment is an audit entry, which records no role. One
   * read of the roles, and none at all when no administrator made one.
   */
  async #assignmentRoles(
    assignments: ReadonlyArray<{ actorAdminUserId: string | null }>,
    admins: readonly AdminUserRecord[],
  ): Promise<ReadonlyMap<string, string>> {
    const authors = new Set(assignments.flatMap((entry) => (entry.actorAdminUserId === null ? [] : [entry.actorAdminUserId])));
    if (authors.size === 0 || !this.deps.adminRoles) return new Map();
    const roles = new Map((await this.deps.adminRoles.list()).map((role) => [role.id, role]));
    const labels = new Map<string, string>();
    for (const admin of admins) {
      if (authors.has(admin.id)) labels.set(admin.id, adminRoleLabel(admin.adminRoleId ? roles.get(admin.adminRoleId) : null));
    }
    return labels;
  }
}

/**
 * What the event records call an administrator of `role` — the label beside their name in the
 * history (`rfqAdminContextFor`, and an assignment's author).
 */
export function adminRoleLabel(role: Pick<AdminRoleRecord, 'code' | 'name'> | null | undefined): string {
  if (role?.code === 'platform_admin') return 'Platform administrator';
  if (role?.code === 'sales_representative') return 'Sales representative';
  return role?.name ?? 'Administrator';
}

/** An identifier stored under `key` of an audit state, else `null`. */
function idIn(state: Record<string, unknown> | null | undefined, key: string): string | null {
  const value = state?.[key];
  return typeof value === 'string' && isUuidShape(value) ? value : null;
}

/** The operator's writes whose answer carries the "no fixed price" marker. */
type AdminWriteOperation = 'createOnBehalf' | 'modify' | 'completeLineVariant' | 'share' | 'approve' | 'cancel' | 'assign' | 'changeParties' | 'setBaseQuoteChoice';

/** What an operator's write answers once committed, beside what it wrote. */
interface AnsweredWrite<R, A> {
  readonly written: R;
  readonly answer: A;
}

/**
 * Issue #2390 — `command` with its answer built at the end of its `run`, on
 * the Command's transactional `em`, so the answer exists before the commit:
 * a failure to build it rolls the write back rather than answering an error
 * for a write that was saved. Everything else is `command`'s own — its
 * action, its `capture`, its audit state (`before`, `after`, `skipAudit`),
 * and its event, hook data and outbox data, each read from what it wrote.
 * The `beforeCommit` hooks therefore see the write's own data; a hook that
 * refuses still rolls back the write, answer included.
 */
function answeredInWrite<R, A>(
  command: Command<R>,
  answer: (em: EntityManager, written: R) => Promise<A>,
): Command<AnsweredWrite<R, A>> {
  const { event, hookData, outboxData, ...own } = command;
  return {
    ...own,
    run: async (ctx) => {
      const outcome = await command.run(ctx);
      return { ...outcome, result: { written: outcome.result, answer: await answer(ctx.em, outcome.result) } };
    },
    ...(event ? { event: (result: AnsweredWrite<R, A>) => event.call(command, result.written) } : {}),
    ...(hookData ? { hookData: (result: AnsweredWrite<R, A>) => hookData.call(command, result.written) } : {}),
    ...(outboxData ? { outboxData: (result: AnsweredWrite<R, A>) => outboxData.call(command, result.written) } : {}),
  };
}

function toHistoryRevision(revision: {
  id: string;
  revisionNumber: number;
  previousRevisionId?: string | null;
  headerNoteSnapshot?: string | null;
  itemsSnapshot: HistoryRevisionInput['itemsSnapshot'];
  separatorsSnapshot?: HistoryRevisionInput['separatorsSnapshot'];
}): HistoryRevisionInput {
  return {
    id: revision.id,
    revisionNumber: revision.revisionNumber,
    previousRevisionId: revision.previousRevisionId ?? null,
    headerNoteSnapshot: revision.headerNoteSnapshot ?? null,
    itemsSnapshot: Array.isArray(revision.itemsSnapshot) ? revision.itemsSnapshot : [],
    // Spec 208 (F12) — `null` (recorded before separators) stays `null`; `historyDiff` reads it as none.
    separatorsSnapshot: Array.isArray(revision.separatorsSnapshot) ? revision.separatorsSnapshot : null,
  };
}

function unique(values: ReadonlyArray<string | null | undefined>): string[] {
  return [...new Set(values.filter((value): value is string => typeof value === 'string' && value.length > 0))];
}

function customerDisplayName(c: CustomerAccountRecord): string {
  return [c.firstName, c.lastName].filter(Boolean).join(' ') || c.email;
}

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
