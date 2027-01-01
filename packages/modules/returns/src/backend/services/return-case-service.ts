import type { EntityManager } from '@mikro-orm/postgresql';
import { randomUUID } from 'crypto';
import {
  ERROR_CODES,
  ORDER_STATUS_CANCELLED,
  RETURN_CASE_CREATED_EVENT,
  isUuidShape,
  returnCaseOrderLockKey,
} from '@endora-commerce/contracts';
import type {
  AdminUserReadPort,
  CatalogProductAvailabilityPort,
  CreateGuestComplaintRequest,
  CreateOffPlatformComplaintRequest,
  GuestCaseFiled,
  CreateOrderReturnCaseRequest,
  CreateReturnCaseRequest,
  CustomerAccountReadPort,
  OrderRecord,
  ProductAudience,
  ReturnAttachmentType,
  ReturnCaseCreatedEventV1,
  ShownClause,
  OrderReadPort,
  OrderReturnContext,
  OrderAmountDueReadPort,
  PaymentReadPort,
  OrderReturnContextPort,
  OrganizationDetailsPort,
  ReturnableResponse,
  ReturnAddressSnapshot,
  ReturnCaseDetail,
  ReturnShippingCostSetting,
  ReturnCaseSummary,
  RefundDetailsAsked,
  SubmitWithdrawalRequest,
  SubmitWithdrawalResult,
  SentWithdrawal,
  WithdrawalAvailability,
  WithdrawalChannel,
  WithdrawalScope,
  WithdrawalUnavailableReason,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { replacementOf } from '../commands/return-case-corrective-invoice-record.command.js';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { ReturnCase } from '../entities/return-case.entity.js';
import { ReturnCaseItem } from '../entities/return-case-item.entity.js';
import { ReturnCaseComment } from '../entities/return-case-comment.entity.js';
import { ReturnCaseAttachment } from '../entities/return-case-attachment.entity.js';
import { ReturnWithdrawalStatement } from '../entities/return-withdrawal-statement.entity.js';
import { caseLinesOf, dayIn, loweredByComplaints, reasonLabelsOf, refundLoweredOf, type CaseLinesSummary } from './case-lines.js';
import { ReturnReason } from '../entities/return-reason.entity.js';
import { Refund } from '../entities/refund.entity.js';
import { creditDebtOf } from '../domain/credit-debt.js';
import {
  RETURN_STATUS_AUTHORIZED,
  RETURN_STATUS_CANCELLED,
  RETURN_STATUS_RECEIVED,
  resolveReturnStatusName,
  type ReturnStatusGraph,
} from '../domain/return-status-graph.js';
import { isWithinFreeWindow } from '../domain/free-return-window.js';
import { returnShippingCost } from '../domain/return-cost.js';
import { returnShippingOf } from './return-shipping.js';
import { caseReference } from '../domain/case-reference.js';
import { resolveCaseParties } from './case-parties.js';
import { resolveAuthorizers } from './authorizer-names.js';
import { refundPayoutOf } from './return-refund-payout-service.js';
import { nothingComesBack, reimbursementDueAt } from '../domain/reimbursement-deadline.js';
import { settlesWithoutReceipt } from '../domain/settlement-source.js';
import { nothingIsOwed, ordersOwingNothing } from './money-owed.js';
import { ReturnRefundReadService } from './return-refund-read-service.js';
import { goodsNeverSent, orderHoldsReturnedGoods, type GoodsExpectationDeps } from './goods-expectation.js';
import { withdrawalMarkOf } from './consumer-withdrawal-mark-service.js';
import { isPayoutPending, reimbursementDetailOf } from './return-reimbursement-service.js';
import { lateDifferenceOf, type LateDifference } from './late-difference.js';
import { isConsumerWithdrawal, withdrawalBasisOf } from './withdrawal-classifier.js';
import { isWithinStatutoryPeriod, longerShopPeriodEnd, withdrawalPeriodAnchor } from '../domain/withdrawal-period.js';
import { approvedAmount } from '../domain/refund-math.js';
import { isWithinWithdrawalWindow } from '../domain/charge-refunds.js';
import {
  caseCharges,
  caseDefaults,
  liveItems,
  loadOrderCases,
  takenFromWithdrawal,
  withdrawalUnits,
  type OrderCaseItem,
} from './default-refund-service.js';
import type { ReturnStatusGraphService } from './return-status-graph-service.js';
import type { ReturnTransitionService } from './return-transition-service.js';
import { WITHDRAWAL_AFTER_MOVE_SCOPE_REASON, type ReturnCaseScope, type ReturnCustomerContext } from './return-case-scope.js';
import { trackingLinkValidUntil, type GuestCaseAccess } from './guest/guest-case-access.js';
import { GUEST_RETENTION_DEFAULT_DAYS, guestDataErasureDueAt } from './guest/guest-erasure.js';
import type { GuestLinks } from './guest/guest-tracking-link.js';
import { isHoneypotHit } from './guest/honeypot.js';
import {
  checkRequestedQuantities,
  isLineReturnable,
  nonReturnableRequestedLines,
  returnableVerdict,
} from './return-eligibility.js';
import { refundAccountFields, refundAccountOf, refundAccountRefusal } from './return-refund-account-service.js';
import {
  notIncludedLines,
  returnableLines,
  scopeOf,
  submissionDigest,
  wholeOrderLines,
  withdrawalRefusal,
  withdrawalStatementOf,
  type WithdrawalFacts,
} from './withdrawal-statement.js';

export interface ReturnCaseServiceDeps {
  emFactory: () => EntityManager;
  graphService: ReturnStatusGraphService;
  transitions: ReturnTransitionService;
  orderContext: OrderReturnContextPort;
  /** Whether the goods of a withdrawal never left the shop (issue #905). */
  goods: GoodsExpectationDeps;
  /**
   * `orders`' customer-scoped order reader (`specs/170-organization-roles/`
   * FR-054, Q-R1 = A): whether the buyer may start a return from an order is
   * whether they may read it, decided by `orders` itself.
   */
  orderRead: Pick<OrderReadPort, 'findByIdForCustomer' | 'findById' | 'isTerminal'>;
  /** The buyer's case scope — own cases, or the Organization's (FR-053). */
  scope: ReturnCaseScope;
  /**
   * `organizations`' record reader (issue #905, design §2): whether the case's
   * Organization is personal decides whether a return is a consumer withdrawal.
   */
  organizationDetails: Pick<OrganizationDetailsPort, 'findById' | 'findByIds'>;
  /**
   * `customer_accounts`' reader (issue #905): the name and the address the withdrawal form
   * starts with, and the ones of a statement made through the returns form.
   */
  customers: Pick<CustomerAccountReadPort, 'findById' | 'findByIds'>;
  /** What the withdrawal form asks about the refund (issue #905), from how the order was paid. */
  refundDetails: (orderId: string) => Promise<RefundDetailsAsked>;
  /** Free-return window in days for a sales channel (0 = no free-return option). */
  resolveFreeReturnDays: (salesChannelId: string) => Promise<number>;
  /**
   * Whether a consumer placed the order (`placedByConsumer`, issue #876): a
   * consumer's withdrawal refunds the delivery and the payment surcharge.
   * Absent: no order is a consumer's.
   */
  isConsumersOrder?: (context: OrderReturnContext) => Promise<boolean>;
  /**
   * `returns.time_zone` for a sales channel (issue #905): the IANA zone the
   * free-return window counts calendar days in. Always a zone the runtime
   * knows — the resolver falls back to the manifest default.
   */
  resolveTimeZone: (salesChannelId: string) => Promise<string>;
  /** Issue #3757 — whether the customer paid more than returns left to pay. Absent: the case does not say. */
  orderAmountDue?: OrderAmountDueReadPort;
  /** Issue #3887 — `payments`' reader of an order's attempts, `null` while it is off. Absent: no late payment is judged. */
  paymentRecords?: () => Pick<PaymentReadPort, 'listByOrderId'> | null;
  /** Injected for deterministic tests; defaults to `new Date()`. */
  now?: () => Date;
  /** `admin_users`' reader: who authorized the case (180 FR-A41). Absent: no name is resolved. */
  adminUsers?: Pick<AdminUserReadPort, 'findByIds'>;
  /** The Command Bus filing runs through (180 research R-11, Principle XIII). */
  commandBus: Pick<CommandBus, 'run'>;
  /** The channel's no-order toggles (180 FR-B01, FR-B21). */
  offPlatformFlags: {
    enabled(salesChannelId: string): Promise<boolean>;
    proofOfPurchaseRequired(salesChannelId: string): Promise<boolean>;
  };
  /** `catalog`'s availability and texts: a no-order line's product (180 research R-17). */
  catalog: Pick<CatalogProductAvailabilityPort, 'filterAvailable' | 'effectiveTexts'>;
  /** Claims the caller's pending uploads in the filing's transaction (180 research R-12). */
  attachments?: CaseAttachmentClaims;
  /** Judges the clauses a submission accepted and answers what to store (180 research R-14). */
  clauses?: CaseClauseCheck;
  /**
   * `specs/181-guest-complaints/` — the guest's pending uploads (read through
   * `GuestCaseAccess`, research R-1) and the tracking link a filing answers. Absent: a
   * guest filing is refused as no session.
   */
  guest?: {
    readonly access: Pick<GuestCaseAccess, 'pendingUploadsOf'>;
    readonly links: Pick<GuestLinks, 'trackingToken'>;
  };
  /**
   * `specs/181-guest-complaints/` (admin-api.md A2, research R-9) — the clamped guest data
   * retention, for the detail's *erasure due* date. Absent: the setting's default.
   */
  guestRetentionDays?: () => Promise<number>;
  /**
   * Issue #2787 — whether the order still waits for its first VAT invoice: an
   * outcome recorded before 0.117.0 that is corrected after that invoice (Q-6)
   * is shown waiting for it. Absent: shown as recorded.
   */
  awaitingFirstInvoice?: (orderId: string) => Promise<boolean>;
  /** Issue #3896 — `returns.return_shipping_cost_bearer` of a channel. Absent: nothing is stated. */
  returnCostSetting?: (salesChannelId: string) => Promise<ReturnShippingCostSetting>;
  /** Issue #3777 — `returns.return_address` of a channel, `null` while none is set. Absent: none. */
  returnAddress?: (salesChannelId: string) => Promise<ReturnAddressSnapshot | null>;
}

/** The live guest session a guest filing comes from (`specs/181-guest-complaints/` research R-4). */
export interface GuestFilingSession {
  /** The verification row's id: the case's `guest_session_id`. */
  readonly id: string;
  /** The verified address: the case's contact e-mail (FR-031). */
  readonly email: string;
  /** The language the link was asked for in: the case's (issue #3346). */
  readonly language: string;
  readonly verifiedAt: Date;
}

/** Per-identity limits of guest filing (181 research R-8). */
export const GUEST_CASES_PER_SESSION = 5;
export const GUEST_CASES_PER_ADDRESS_PER_DAY = 10;

/** Who files a complaint without a platform order: a customer, or a guest (181). */
type OffPlatformFiler =
  | { readonly kind: 'customer'; readonly customer: ReturnCustomerContext; readonly organizationId: string }
  | { readonly kind: 'guest'; readonly session: GuestFilingSession };

/** What a filing knows of its request (Principle XII: never a body field). */
export interface FilingContext {
  readonly channel: { readonly id: string; readonly defaultCurrency: string };
  /** The request language, any enabled translation language: the stored clause copy's and the name snapshot's. */
  readonly language: string;
  readonly audience: ProductAudience;
}

/** A pending upload a filing claims, and the line of the new case it shows (`null`: the whole case). */
export interface ClaimedUpload {
  readonly uploadId: string;
  readonly returnCaseItemId: string | null;
}

/** `return-attachment-service.ts`'s part in a filing (180 FR-B21, FR-B24). */
export interface CaseAttachmentClaims {
  claim(
    em: EntityManager,
    input: { uploads: readonly ClaimedUpload[]; customerAccountId: string; organizationId: string; returnCaseId: string },
  ): Promise<{ count: number; types: ReturnAttachmentType[] }>;
  /** A guest session's pending uploads (`specs/181-guest-complaints/` research R-4). */
  claimForGuest?(
    em: EntityManager,
    access: Pick<GuestCaseAccess, 'pendingUploadsOf'>,
    input: { uploads: readonly ClaimedUpload[]; guestSessionId: string; returnCaseId: string },
  ): Promise<{ count: number; types: ReturnAttachmentType[] }>;
}

/** `return-clause-service.ts`'s part in a filing (180 FR-B30, FR-B31). */
export interface CaseClauseCheck {
  verify(input: {
    salesChannelId: string;
    kind: 'return' | 'complaint';
    consumerWithdrawal: boolean;
    shown: ReadonlyArray<{ id: string; revision: number }> | undefined;
    accepted: ReadonlyArray<{ id: string; revision: number }> | undefined;
    language: string;
  }): Promise<ShownClause[]>;
}

/** What `createCase` answers: the case, and whether this call filed it (180 research R-18). */
export interface FiledCase {
  readonly detail: ReturnCaseDetail;
  readonly created: boolean;
}

/** What `submitWithdrawal` answers: the statement with its case, and whether this call made it. */
export interface FiledWithdrawal {
  readonly result: SubmitWithdrawalResult;
  readonly created: boolean;
}

/** How a withdrawal reached `createOrderCase`, when it came through the withdrawal function. */
interface WithdrawalFiling {
  readonly consumerName: string;
  readonly confirmationEmail: string;
  readonly scope: WithdrawalScope;
  readonly refund: SubmitWithdrawalRequest['refund'];
  /** `submissionDigest` of the request. */
  readonly digest: string;
}

/** An order with its return facts, for the account that placed it. */
interface PlacedOrder {
  readonly order: OrderRecord;
  readonly ctx: OrderReturnContext;
  /** The account has moved to another Organization since: `run` is in the system scope. */
  readonly moved: boolean;
}

/** A case against an order as filed: the returns form's request, or the withdrawal function's. */
type OrderFiling = Omit<CreateOrderReturnCaseRequest, 'lines'> & {
  readonly lines: ReadonlyArray<CreateOrderReturnCaseRequest['lines'][number]>;
  readonly withdrawal?: WithdrawalFiling;
};

/**
 * ReturnCaseService — feature 046 (US1).
 *
 * Eligibility evaluation, remaining-returnable computation, and case creation in
 * the initial workflow status. Reads order facts only through the
 * `OrderReturnContextPort` (Principle I).
 */
export class ReturnCaseService {
  constructor(private readonly deps: ReturnCaseServiceDeps) {}

  private now(): Date {
    return this.deps.now ? this.deps.now() : new Date();
  }

  /**
   * The order a buyer starts a return from, if they may read it
   * (`specs/170-organization-roles/` FR-054, Q-R1 = A): their own order, or a
   * colleague's when their role holds `orders.view_organization`. The rule is
   * `orders`' — `findByIdForCustomer` applies the one `GET /api/v1/orders/:id`
   * applies — so the two never disagree. Before feature 170 this compared the
   * order's placer with the caller, for every buyer, administrator included.
   * Out of reach is `404`, indistinguishable from an order that does not exist.
   */
  private async assertOrderReadable(orderId: string, customer: ReturnCustomerContext): Promise<OrderRecord> {
    const order = customer.organizationId
      ? await this.deps.orderRead.findByIdForCustomer(orderId, {
          customerAccountId: customer.customerAccountId,
          organizationId: customer.organizationId,
        })
      : null;
    if (!order) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Order not found.');
    return order;
  }

  /**
   * The order a consumer withdraws from (issue #905, owner ruling of 2026-11-07): only the account
   * that placed it may. A colleague who may read the order is answered as anybody else is, exactly
   * as for an order that does not exist.
   *
   * The right stays with the person when their account has moved to another Organization since,
   * whose tenant scope hides the order. Such an order is read, and `run` executed, in the system
   * scope — only for its own placer, and only when it was a consumer's: a former employee does not
   * reach the orders they placed for a company.
   */
  private async asPlacer<T>(
    orderId: string,
    customer: ReturnCustomerContext,
    run: (placed: PlacedOrder) => Promise<T>,
  ): Promise<T> {
    const notFound = () => new HttpError(404, ERROR_CODES.NOT_FOUND, 'Order not found.');
    if (!isUuidShape(orderId)) throw notFound();
    const own = customer.organizationId
      ? await this.deps.orderRead.findByIdForCustomer(orderId, {
          customerAccountId: customer.customerAccountId,
          organizationId: customer.organizationId,
        })
      : null;
    if (own) {
      if (own.placedByCustomerAccountId !== customer.customerAccountId) throw notFound();
      const ctx = await this.deps.orderContext.getReturnContext(orderId);
      if (!ctx) throw notFound();
      return run({ order: own, ctx, moved: false });
    }
    return withSystemScope(WITHDRAWAL_AFTER_MOVE_SCOPE_REASON, async () => {
      const order = await this.deps.orderRead.findById(orderId);
      if (order?.placedByCustomerAccountId !== customer.customerAccountId) throw notFound();
      const ctx = await this.deps.orderContext.getReturnContext(orderId);
      if (!ctx || !(await this.withdrawalFacts(order, ctx)).wasConsumer) throw notFound();
      return run({ order, ctx, moved: true });
    });
  }

  /**
   * Whether a submission of `kind` against `orderId` would be a consumer's withdrawal —
   * the classification filing makes, for the form's clauses (180 D-1, research R-21). No
   * order: never. An order the caller cannot read is 404.
   */
  async consumerWithdrawalFor(
    kind: 'return' | 'complaint',
    orderId: string | undefined,
    customer: ReturnCustomerContext,
  ): Promise<{ consumerWithdrawal: boolean; statement: boolean }> {
    if (!orderId) return { consumerWithdrawal: false, statement: false };
    if (!isUuidShape(orderId)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Order not found.');
    const order = await this.assertOrderReadable(orderId, customer);
    const ctx = await this.deps.orderContext.getReturnContext(orderId);
    if (!ctx) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Order not found.');
    const facts = await this.withdrawalFacts(order, ctx);
    const now = this.now();
    return {
      consumerWithdrawal: isConsumerWithdrawal(kind, facts, now),
      statement: makesStatement(kind, order, facts, customer, now),
    };
  }

  /** `GET /api/v1/orders/:orderId/withdrawal` (issue #905, design §5.2). */
  async withdrawalAvailability(orderId: string, customer: ReturnCustomerContext, language?: string): Promise<WithdrawalAvailability> {
    return this.asPlacer(orderId, customer, async (placed) => ({
      ...(await this.availabilityOf(placed, customer)),
      sent: await this.sentWithdrawals(orderId, customer.customerAccountId, language),
    }));
  }

  /** The withdrawals the account itself sent for the order. One an operator marked is not among them: the buyer is not told. */
  private async sentWithdrawals(orderId: string, customerAccountId: string, language?: string): Promise<SentWithdrawal[]> {
    const em = this.deps.emFactory();
    const statements = await em.find(ReturnWithdrawalStatement, { orderId, customerAccountId }, { orderBy: { submittedAt: 'desc' } });
    if (statements.length === 0) return [];
    const cases = await em.find(ReturnCase, { id: { $in: statements.map((s) => s.returnCaseId) } });
    const byId = new Map(cases.map((rc) => [rc.id, rc]));
    const graph = await this.deps.graphService.loadGraph();
    return statements.flatMap((statement) => {
      const rc = byId.get(statement.returnCaseId);
      if (!rc) return [];
      return [{
        returnCaseId: rc.id,
        reference: caseReference(rc),
        statusLabel: buyerLabelOf(graph, rc, language),
        submittedAt: statement.submittedAt.toISOString(),
      }];
    });
  }

  /** `returns.return_shipping_cost_bearer` of the channel; nothing stated without a reader. */
  private async returnCostSetting(salesChannelId: string): Promise<ReturnShippingCostSetting> {
    return this.deps.returnCostSetting ? this.deps.returnCostSetting(salesChannelId) : 'unstated';
  }

  private async availabilityOf({ order, ctx }: PlacedOrder, customer: ReturnCustomerContext): Promise<WithdrawalAvailability> {
    const [facts, history, refundDetails, account, nothingPaid, nothingSent] = await Promise.all([
      this.withdrawalFacts(order, ctx),
      loadOrderCases(this.deps.emFactory(), order.id),
      this.deps.refundDetails(order.id),
      this.deps.customers.findById(customer.customerAccountId),
      // Issue #905 — the settlement's own rule: the form then does not say that money comes back.
      nothingIsOwed(this.deps.emFactory(), order.id, ctx),
      goodsNeverSent(this.deps.goods, order.id, ctx),
    ]);
    const units = withdrawalUnits(ctx, history);
    const lines = returnableLines(ctx, takenFromWithdrawal(ctx, units)).map((line) => {
      const { underComplaint, refundedInFull } = units.get(line.orderItemId)!;
      return {
        ...line,
        ...(underComplaint > 0 ? { underComplaintQty: underComplaint } : {}),
        ...(refundedInFull > 0 ? { refundedQty: refundedInFull } : {}),
      };
    });
    const reason = withdrawalRefusal(facts, this.now()) ?? (wholeOrderLines(lines).length === 0 ? 'nothing_to_withdraw' : null);
    // Issue #3896 — what the case it files will state: on a consumer's withdrawal the setting decides.
    // Of goods that never left the shop nothing is sent back, so the form says nothing of the cost;
    // the case still records it, for goods that turn out to come back after all.
    const returnCostBearer = nothingSent
      ? null
      : returnShippingCost({
          kind: 'return',
          consumerWithdrawal: true,
          freeReturnEligible: false,
          setting: await this.returnCostSetting(ctx.salesChannelId),
        }).stated;
    return {
      available: reason === null,
      ...(reason === null ? {} : { reason }),
      periodStartsAt: facts.period.startsAt?.toISOString() ?? null,
      periodEndsAt: facts.period.endsAt?.toISOString() ?? null,
      shopPeriodEndsAt: longerShopPeriodEnd(facts.period)?.toISOString() ?? null,
      availableUntil: facts.period.availableUntil?.toISOString() ?? null,
      timeZone: await this.deps.resolveTimeZone(ctx.salesChannelId),
      prefill: {
        consumerName: account ? fullNameOf(account) : '',
        confirmationEmail: account?.email ?? '',
        orderNumber: order.businessId,
      },
      refundDetails,
      ...(nothingPaid ? { nothingPaid: true } : {}),
      ...(returnCostBearer ? { returnCostBearer } : {}),
      lines,
    };
  }

  /**
   * `POST /api/v1/orders/:orderId/withdrawal` (issue #905, design §5.3) — the consumer's confirmed
   * statement and the case it opens, in one Command. It asks for no organization permission: the
   * right is the consumer's, also when the account has become a member of a company since. A
   * repeated `submissionId` answers the statement already received, also after the period ended;
   * with other content it is refused. An administrator in a support session cannot make it.
   */
  async submitWithdrawal(
    orderId: string,
    input: SubmitWithdrawalRequest,
    customer: ReturnCustomerContext,
    filing: FilingContext,
  ): Promise<FiledWithdrawal> {
    if (customer.supportSession) {
      throw withdrawalCustomerOnly();
    }
    return this.asPlacer(orderId, customer, (placed) => this.fileWithdrawal(placed, input, customer, filing));
  }

  private async fileWithdrawal(
    placed: PlacedOrder,
    input: SubmitWithdrawalRequest,
    customer: ReturnCustomerContext,
    filing: FilingContext,
  ): Promise<FiledWithdrawal> {
    const { order, ctx } = placed;
    const orderId = order.id;
    const { customerAccountId } = customer;
    const digest = submissionDigest(input);
    const filedAlready = () => this.withdrawalFiledWith(orderId, input.submissionId, digest, customerAccountId, filing.language);
    const repeated = await filedAlready();
    if (repeated) return { result: repeated, created: false };
    const refusal = withdrawalRefusal(await this.withdrawalFacts(order, ctx), this.now());
    if (refusal) throw withdrawalUnavailable(refusal);
    const reasonId = await this.offeredReason(input.reasonId);
    // The whole order is resolved under the order's lock, from what is left of it then.
    const lines = (input.lines ?? []).map((l) => ({ ...l, ...(reasonId ? { reasonId } : {}) }));
    try {
      const caseId = await this.createOrderCase(
        {
          orderId,
          kind: 'return',
          lines,
          submissionKey: input.submissionId,
          ...(input.comment ? { comment: input.comment } : {}),
          withdrawal: {
            consumerName: input.consumerName,
            confirmationEmail: input.confirmationEmail,
            scope: input.scope,
            digest,
            refund: input.refund,
          },
        },
        customer,
        filing,
        reasonId,
        placed,
      );
      return { result: await this.withdrawalResult(caseId, filing.language), created: true };
    } catch (error) {
      // Two posts with one key raced: the second waited for the order's lock and found nothing left.
      const raced = await filedAlready();
      if (raced) return { result: raced, created: false };
      throw error;
    }
  }

  /**
   * Issue #905 — whether `input` repeats a statement this account
   * already filed for this order, with the same content: what the replay below answers with that
   * statement. A cancelled one is not, nor one whose digest was cleared with the customer's data.
   * Asked by the confirmation's rate limit, so it answers and never refuses.
   */
  async isOwnRepeatedWithdrawal(orderId: string, input: SubmitWithdrawalRequest, customerAccountId: string): Promise<boolean> {
    if (!isUuidShape(orderId) || !isUuidShape(customerAccountId)) return false;
    const em = this.deps.emFactory();
    const rc = await em.findOne(ReturnCase, { customerAccountId, submissionKey: input.submissionId, orderId });
    if (!rc || rc.statusCode === RETURN_STATUS_CANCELLED) return false;
    const statement = await em.findOne(ReturnWithdrawalStatement, { returnCaseId: rc.id });
    return statement !== null && statement.submissionDigest != null && statement.submissionDigest === submissionDigest(input);
  }

  private async withdrawalFiledWith(
    orderId: string,
    submissionId: string,
    digest: string,
    customerAccountId: string,
    language: string,
  ): Promise<SubmitWithdrawalResult | null> {
    const em = this.deps.emFactory();
    const rc = await em.findOne(ReturnCase, { customerAccountId, submissionKey: submissionId });
    if (!rc) return null;
    const statement = rc.orderId === orderId ? await em.findOne(ReturnWithdrawalStatement, { returnCaseId: rc.id }) : null;
    if (!statement) throw submissionIdUsed();
    refuseCancelledWithdrawal(rc);
    if (statement.submissionDigest !== digest) throw submissionIdUsed();
    return this.withdrawalResult(rc.id, language);
  }

  private async withdrawalResult(caseId: string, language: string): Promise<SubmitWithdrawalResult> {
    const returnCase = await this.mapDetail(this.deps.emFactory(), caseId, { customerView: true, language });
    if (!returnCase.withdrawalStatement) throw submissionIdUsed();
    return { statement: returnCase.withdrawalStatement, returnCase };
  }

  /**
   * The withdrawal form's optional reason. One switched off since the form was opened is left out:
   * the question is never required, so it never refuses a withdrawal. An id that names nothing is
   * a malformed request.
   */
  private async offeredReason(reasonId: string | undefined): Promise<string | undefined> {
    if (!reasonId) return undefined;
    const reason = await this.deps.emFactory().findOne(ReturnReason, { id: reasonId });
    if (!reason) {
      throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'Unknown or inactive reason.', { code: 'unknown_reason' });
    }
    return reason.isActive ? reason.id : undefined;
  }

  /** Lines a customer may still return for an order, with the eligibility verdict. */
  async getReturnable(orderId: string, customer: ReturnCustomerContext): Promise<ReturnableResponse> {
    await this.assertOrderReadable(orderId, customer);
    const ctx = await this.deps.orderContext.getReturnContext(orderId);
    if (!ctx) {
      throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Order not found.');
    }
    const consumed = await this.consumedQuantities(orderId);
    const lines = returnableLines(ctx, consumed);

    const verdict = returnableVerdict(ctx.completingStatusEnteredAt !== null, lines);
    if (verdict.eligible === false && verdict.reason === 'order_not_completing') {
      return { eligible: false, reason: 'order_not_completing', freeReturnEligible: false, lines };
    }
    const freeReturnEligible = await this.isWithinFreeWindow(ctx.salesChannelId, withdrawalPeriodAnchor(ctx));
    if (verdict.eligible === false) {
      return { eligible: false, reason: verdict.reason, freeReturnEligible, lines };
    }
    return { eligible: true, freeReturnEligible, lines };
  }

  /**
   * Open a return/complaint case (FR-001/002/003/005). The route has already
   * judged `returns.create` (`specs/170-organization-roles/` FR-052); the case
   * is filed in the **starter's** name — `customerAccountId` means "who filed
   * it", so its e-mails go to the starter, whoever placed the order (FR-054).
   *
   * `specs/180-off-platform-complaints/`: a case is filed by Command
   * `return_case.create` (research R-11), on either branch — against an order, or a
   * complaint without one (`orderId: null`, research R-9). The Command claims the
   * caller's pending uploads and stores the clauses shown, in its transaction, and
   * emits `return_case.created.v1` after it commits, which enqueues the notifications.
   * A repeated `submissionKey` answers the case already filed (research R-18).
   */
  async createCase(
    input: CreateReturnCaseRequest,
    customer: ReturnCustomerContext,
    filing: FilingContext,
  ): Promise<FiledCase> {
    const repeated = await this.filedWithKey(customer.customerAccountId, input.submissionKey, filing.language);
    if (repeated) return { detail: repeated, created: false };
    assertAttachmentLines(input);
    try {
      const caseId =
        input.orderId === null
          ? await this.createOffPlatformCase(input, customer, filing)
          : await this.createOrderCase(input, customer, filing);
      return {
        detail: await this.mapDetail(this.deps.emFactory(), caseId, { customerView: true, language: filing.language }),
        created: true,
      };
    } catch (error) {
      // Two posts with one key raced: the second lost on the unique index.
      const raced = await this.filedWithKey(customer.customerAccountId, input.submissionKey, filing.language);
      if (raced) return { detail: raced, created: false };
      throw error;
    }
  }

  private async filedWithKey(
    customerAccountId: string,
    submissionKey: string | undefined,
    language: string,
  ): Promise<ReturnCaseDetail | null> {
    if (!submissionKey) return null;
    const em = this.deps.emFactory();
    const rc = await em.findOne(ReturnCase, { customerAccountId, submissionKey });
    if (rc) refuseCancelledWithdrawal(rc);
    return rc ? this.mapDetail(em, rc.id, { customerView: true, language }) : null;
  }

  /**
   * A case against a platform order — the flow of features 046, 155 and #905.
   *
   * A return the placer of a consumer's order files while the withdrawal function is available is
   * their withdrawal statement, from either door (design D4.1): it is stored beside the case, it
   * needs no reason, and it is accepted before the order is completed, when the period has not
   * started. A colleague's return keeps the classification, and is an ordinary return otherwise.
   */
  private async createOrderCase(
    filed: OrderFiling,
    customer: ReturnCustomerContext,
    filing: FilingContext,
    withdrawalReasonId?: string,
    placed?: PlacedOrder,
  ): Promise<string> {
    let input = filed;
    const customerAccountId = customer.customerAccountId;
    const order = placed?.order ?? (await this.assertOrderReadable(input.orderId, customer));
    const ctx = placed?.ctx ?? (await this.deps.orderContext.getReturnContext(input.orderId));
    if (!ctx) {
      throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Order not found.');
    }
    const facts = await this.withdrawalFacts(order, ctx);
    const statedBy = await this.statementAuthor(input, order, facts, customer);
    if (ctx.completingStatusEnteredAt === null && !statedBy) {
      // One code, one reason: `details.code` would add nothing (issue #625).
      throw new HttpError(422, ERROR_CODES.RETURN_ORDER_NOT_ELIGIBLE, 'This order is not yet eligible for returns.', {
        orderId: input.orderId,
      });
    }

    const byOrderItem = new Map(ctx.lines.map((l) => [l.orderItemId, l]));
    const caseId = randomUUID();
    const organizationId = ctx.organizationId ?? customer.organizationId;
    return this.deps.commandBus.run<string>({
      action: 'return_case.create',
      objectType: 'return_case',
      objectId: caseId,
      run: async ({ em }) => {
        // One case at a time per order (issue #417, review of PR #423): the
        // quantity check and the cumulative refunds read the order's earlier
        // cases, so a concurrent case must wait for this one and then see it. A
        // transaction-scoped advisory lock keyed by the order, read once.
        await em.execute('select pg_advisory_xact_lock(hashtext(?))', [returnCaseOrderLockKey(input.orderId)]);
        const history = await loadOrderCases(em, input.orderId);
        const now = this.now();
        // Issue #905 (design §2) — fixed now, when the law fixes it.
        const consumerWithdrawal = isConsumerWithdrawal(input.kind, facts, now);
        // A withdrawal may name again a unit whose complaint ended with a refusal, a replacement, a
        // repair or a price reduction; for any other case a unit of a live case is taken.
        const units = consumerWithdrawal || input.withdrawal ? withdrawalUnits(ctx, history) : null;
        const consumed = units ? takenFromWithdrawal(ctx, units) : consumedFrom(liveItems(history));
        const lines = returnableLines(ctx, consumed);
        const complaintOpen = units !== null && [...units.values()].some((u) => u.underComplaint > 0);
        const stated = consumerWithdrawal ? statedBy : null;
        let notIncluded: ReturnType<typeof notIncludedLines> = [];
        if (input.withdrawal) {
          const left = wholeOrderLines(lines);
          const refusal = withdrawalRefusal(facts, now) ?? (left.length === 0 ? 'nothing_to_withdraw' : null);
          if (refusal) throw withdrawalUnavailable(refusal);
          if (input.withdrawal.scope === 'whole_order') {
            notIncluded = notIncludedLines(lines);
            input = {
              ...input,
              lines: left.map((l) => ({ ...l, ...(withdrawalReasonId ? { reasonId: withdrawalReasonId } : {}) })),
            };
          }
        }
        const reasons = new Map(
          (await this.deps.emFactory().find(ReturnReason, { isActive: true })).map((r) => [r.id, r]),
        );

        // Feature 155 (FR-033, SC-006) — judged on the per-line sum, for both
        // kinds, so a request cannot exceed a line's remaining quantity by naming
        // it more than once. The entries are still stored as sent.
        const quantityRefusal = checkRequestedQuantities(input.lines, ctx.lines, consumed);
        if (quantityRefusal?.code === 'unknown_line') {
          throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'Unknown order line.', {
            code: 'unknown_line',
          });
        }
        if (quantityRefusal?.code === 'qty_exceeds_returnable') {
          throw new HttpError(
            422,
            ERROR_CODES.RETURN_QUANTITY_EXCEEDS_RETURNABLE,
            `Requested quantity (${quantityRefusal.requested}) exceeds the returnable quantity (${quantityRefusal.remaining}).`,
            {
              orderItemId: quantityRefusal.orderItemId,
              requested: quantityRefusal.requested,
              remaining: quantityRefusal.remaining,
            },
          );
        }
        for (const line of input.lines) {
          if (line.reasonId === undefined) {
            // A consumer gives no reason (Directive 2011/83 art. 9(1)); anybody else does.
            if (stated) continue;
            throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'Choose a reason.', { code: 'reason_required' });
          }
          if (!reasons.has(line.reasonId)) {
            // A reason that exists but was switched off is configuration the
            // operator changed, so a refusal of its own; an id that names nothing
            // is a malformed request (issue #625).
            const inactive = isUuidShape(line.reasonId)
              ? await this.deps.emFactory().findOne(ReturnReason, { id: line.reasonId, isActive: false })
              : null;
            if (inactive) {
              throw new HttpError(422, ERROR_CODES.RETURN_REASON_INACTIVE, 'The chosen reason is no longer offered.', {
                reasonId: line.reasonId,
              });
            }
            throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'Unknown or inactive reason.', {
              code: 'unknown_reason',
            });
          }
        }

        // Feature 155 (FR-019, FR-020) — a `return` case may not include a line
        // recorded as not returnable; a complaint is never checked. Existing
        // cases are never re-evaluated (FR-022).
        const notReturnable = nonReturnableRequestedLines(input.kind, input.lines, ctx.lines);
        const firstNotReturnable = notReturnable[0];
        if (firstNotReturnable) {
          throw new HttpError(
            422,
            ERROR_CODES.RETURN_LINE_NOT_RETURNABLE,
            `"${firstNotReturnable.productName}" cannot be returned. You can still file a complaint.`,
            {
              productName: firstNotReturnable.productName,
              orderItemIds: notReturnable.map((l) => l.orderItemId),
              lines: notReturnable,
            },
          );
        }

        const graph = await this.deps.graphService.loadGraph();
        const freeReturnEligible =
          input.kind === 'return'
            ? await this.isWithinFreeWindow(ctx.salesChannelId, withdrawalPeriodAnchor(ctx))
            : false;
        // Issue #3896 — what the customer is told about sending the goods back, fixed now, and the
        // bearer the case records by the same rule.
        const cost = returnShippingCost({
          kind: input.kind,
          consumerWithdrawal,
          freeReturnEligible,
          setting: await this.returnCostSetting(ctx.salesChannelId),
        });

        // 180 FR-B30, FR-B31, D-1 — the clauses of the case's channel for its kind;
        // a consumer's withdrawal is never gated by one, and the withdrawal function shows none.
        const shownClauses = input.withdrawal
          ? []
          : await this.verifyClauses(input, ctx.salesChannelId, consumerWithdrawal, filing.language);

        // Issue #876 — the order's delivery cost and payment surcharge, on the
        // provisional basis the goods are shown on: the case that completes a
        // consumer's withdrawal refunds both, by default within the window. The
        // settlement recomputes them from the cases settled by then.
        const current = input.lines.map((line) => ({ orderItemId: line.orderItemId, quantity: line.quantity }));
        const charges = caseCharges({
          context: ctx,
          history,
          basis: 'provisional',
          kind: input.kind,
          consumerWithdrawal,
          current,
          isPersonal: (await this.deps.isConsumersOrder?.(ctx)) ?? false,
          withinWindow: isWithinWithdrawalWindow({
            freeReturnEligible,
            submittedAt: now,
            completingAt: withdrawalPeriodAnchor(ctx),
            consumerWithdrawal,
            timeZone: await this.deps.resolveTimeZone(ctx.salesChannelId),
          }),
        });

        const rc = em.create(ReturnCase, {
          id: caseId,
          kind: input.kind,
          orderId: input.orderId,
          salesChannelId: ctx.salesChannelId,
          customerAccountId,
          organizationId: ctx.organizationId,
          statusCode: graph.initialCode(),
          currency: ctx.currency,
          freeReturnEligible,
          returnCostBearer: cost.recorded,
          statedCostBearer: cost.stated,
          submittedAt: now,
          defaultDeliveryRefund: charges.delivery.default,
          approvedDeliveryRefund: charges.delivery.default,
          defaultSurchargeRefund: charges.surcharge.default,
          approvedSurchargeRefund: charges.surcharge.default,
          consumerWithdrawal,
          // The trader received the statement when the case was filed (design D2).
          withdrawalReceivedAt: consumerWithdrawal ? now : null,
          goodsNotExpected: consumerWithdrawal && (await goodsNeverSent(this.deps.goods, input.orderId, ctx)),
          nothingOwed: consumerWithdrawal && (await nothingIsOwed(em, input.orderId, ctx)),
          reimbursementDueAt: consumerWithdrawal ? reimbursementDueAt(now, await this.deps.resolveTimeZone(ctx.salesChannelId)) : null,
          acceptedClauses: shownClauses,
          clausesAcceptedAt: shownClauses.length > 0 ? now : null,
          submissionKey: input.submissionKey ?? null,
          ...refundAccountFields(input.withdrawal?.refund, now),
        });
        em.persist(rc);

        // What each returned line refunds by default — cumulatively over the
        // order's cases (issue #417, review of PR #423): no sequence of returns
        // refunds more than the order charged, and a complete return refunds
        // exactly that. Read from what the order stored, never recomputed. On
        // the provisional basis (issue #875): the live returns not settled yet
        // count as if settled in the order they were opened, and a complaint is
        // outside the kept state (issue #874). The settlement recomputes it from
        // the cases settled by then, under the same lock.
        const defaults = caseDefaults({
          context: ctx,
          history,
          basis: 'provisional',
          kind: input.kind,
          consumerWithdrawal,
          current,
        });
        // In request order: an attachment's `line` indexes into it.
        const itemIds: string[] = [];
        for (const [index, line] of input.lines.entries()) {
          const ctxLine = byOrderItem.get(line.orderItemId)!;
          const { refund: defaultRefund, discount: defaultDiscount, proposed } = defaults[index]!;
          // Owner ruling R1 (feature 155, FR-020) — a complaint may name a line that
          // was not returnable at purchase, but nothing refunds it by default: its
          // approved amount starts at 0 for the operator to set. Otherwise the
          // figure shown is the effective default, bounded by the line ceiling
          // (architect's ruling on PR #937); the stored default stays the goods'
          // value, the next case's telescoping `earlier`.
          const approvedRefund = isLineReturnable(ctxLine.returnableAtPurchase) ? proposed : '0.00';
          const item = em.create(ReturnCaseItem, {
            returnCaseId: rc.id,
            orderItemId: line.orderItemId,
            productId: ctxLine.productId,
            productName: ctxLine.name,
            quantity: line.quantity,
            reasonId: line.reasonId ?? null,
            description: line.description ?? null,
            // 180 FR-B12 — a serial number belongs to a complaint line.
            serialNumber: input.kind === 'complaint' ? (line.serialNumber || null) : null,
            defaultRefundAmount: approvedAmount(defaultRefund),
            defaultDiscountAmount: approvedAmount(defaultDiscount),
            approvedRefundAmount: approvedAmount(approvedRefund),
          });
          em.persist(item);
          itemIds.push(item.id);
        }

        const claimed = await this.claimAttachments(em, input, customer, organizationId, rc.id, itemIds);
        this.addFirstComment(em, rc.id, customerAccountId, input.comment);
        // The case first: the unit of work knows no relation between the two, and `em.create` queues
        // the statement at once, whose foreign key needs the case.
        await em.flush();
        // `stated` implies an Organization: a consumer's order has one (`withdrawalFacts`).
        const statement =
          stated && ctx.organizationId
            ? em.create(ReturnWithdrawalStatement, {
                returnCaseId: rc.id,
                orderId: input.orderId,
                organizationId: ctx.organizationId,
                customerAccountId,
                channel: stated.channel,
                // The case's own key, so one submission is one row in both tables.
                submissionId: input.submissionKey ?? randomUUID(),
                submittedAt: now,
                consumerName: stated.consumerName,
                confirmationEmail: stated.confirmationEmail,
                orderNumber: order.businessId,
                // A whole order of which something cannot be returned, or is in an open complaint, is the lines named.
                scope: (notIncluded.length > 0 || complaintOpen ? 'lines' : input.withdrawal?.scope) ?? scopeOf(input.lines, lines),
                lines: input.lines.map((line) => ({
                  orderItemId: line.orderItemId,
                  productName: byOrderItem.get(line.orderItemId)!.name,
                  quantity: line.quantity,
                })),
                notIncludedLines: notIncluded.length > 0 ? notIncluded : null,
                submissionDigest: input.withdrawal?.digest ?? null,
                withinStatutoryPeriod: isWithinStatutoryPeriod(facts.period, now),
                periodEndsAt: facts.period.endsAt,
              })
            : null;
        if (statement) await em.flush();
        const audit = filingAudit(rc, input.lines.length, claimed.count, shownClauses.length);
        return {
          result: rc.id,
          before: null,
          after: statement
            ? {
                ...audit,
                withdrawalStatementId: statement.id,
                withdrawalChannel: statement.channel,
                withdrawalScope: statement.scope,
                withinStatutoryPeriod: statement.withinStatutoryPeriod,
                // The entry's actor is the system scope's then; the statement names the account.
                ...(placed?.moved ? { by: 'customer' } : {}),
              }
            : audit,
        };
      },
      event: (id) => this.createdEvent(id, organizationId, ctx.salesChannelId, input.kind, false),
    });
  }

  /**
   * A complaint without a platform order (`specs/180-off-platform-complaints/` FR-B10 –
   * FR-B17, research R-9, R-10, R-17). Its tenant is the caller's organization and its
   * channel the request's — never a body field (Principles XI, XII); its currency is
   * the channel's and every amount is 0 (FR-B15). Contact data and the address are
   * stored as sent and change nothing in the account (FR-B16).
   */
  private async createOffPlatformCase(
    input: CreateOffPlatformComplaintRequest,
    customer: ReturnCustomerContext,
    filing: FilingContext,
  ): Promise<string> {
    const organizationId = customer.organizationId;
    // Principle XI: there is no filing without an Organization.
    if (!organizationId) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Order not found.');
    return this.fileOffPlatform(input, { kind: 'customer', customer, organizationId }, filing);
  }

  /**
   * A complaint without a platform order, from a customer or a guest. 180's rules hold
   * for both (purchase date, product, reason, proof, clauses); what differs is who the
   * case belongs to, which the caller stamps — never the body (Principles XI, XII):
   *
   * - a customer's case carries their account and organization;
   * - a guest's case carries neither (`specs/181-guest-complaints/` research R-1, R-2),
   *   but the session that filed it, the verified address as its contact e-mail, the
   *   moment it was verified and tracking version 1.
   */
  private async fileOffPlatform(
    input: CreateOffPlatformComplaintRequest,
    filer: OffPlatformFiler,
    filing: FilingContext,
  ): Promise<string> {
    const guest = filer.kind === 'guest' ? filer.session : null;
    const customerAccountId = filer.kind === 'customer' ? filer.customer.customerAccountId : null;
    const organizationId = filer.kind === 'customer' ? filer.organizationId : null;
    const channelId = filing.channel.id;
    if (!(await this.deps.offPlatformFlags.enabled(channelId))) {
      throw new HttpError(
        403,
        ERROR_CODES.RETURN_OFF_PLATFORM_DISABLED,
        'Complaints about goods not bought on this platform are not accepted here.',
      );
    }
    const now = this.now();
    if (input.purchase.date > dayIn(now, await this.deps.resolveTimeZone(channelId))) {
      throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'The purchase date cannot be in the future.', {
        code: 'purchase_date_in_future',
      });
    }

    // R-17 — a product the caller cannot see on this channel is unknown, one answer.
    const productIds = [...new Set(input.lines.map((l) => l.productId).filter((id): id is string => Boolean(id)))];
    const names = new Map<string, string>();
    if (productIds.length > 0) {
      const available = await this.deps.catalog.filterAvailable(productIds, {
        channelId,
        languageCode: null,
        audience: filing.audience,
      });
      if (productIds.some((id) => !available.has(id))) {
        throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'Unknown product.', { code: 'unknown_product' });
      }
      const texts = await this.deps.catalog.effectiveTexts(productIds, { channelId, languageCode: null });
      for (const id of productIds) names.set(id, texts.get(id)?.name ?? '');
    }

    const reasons = new Map(
      (await this.deps.emFactory().find(ReturnReason, { isActive: true, appliesTo: { $in: ['complaint', 'both'] } })).map(
        (r) => [r.id, r],
      ),
    );
    for (const line of input.lines) {
      if (reasons.has(line.reasonId)) continue;
      // Issue #625, as for an order's case: a complaint reason the operator
      // switched off is a refusal of its own; an id that names nothing is a
      // malformed request.
      const inactive = isUuidShape(line.reasonId)
        ? await this.deps.emFactory().findOne(ReturnReason, {
            id: line.reasonId,
            isActive: false,
            appliesTo: { $in: ['complaint', 'both'] },
          })
        : null;
      if (inactive) {
        throw new HttpError(422, ERROR_CODES.RETURN_REASON_INACTIVE, 'The chosen reason is no longer offered.', {
          reasonId: line.reasonId,
        });
      }
      throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'Unknown or inactive reason.', { code: 'unknown_reason' });
    }

    const caseId = randomUUID();
    const proofRequired = await this.deps.offPlatformFlags.proofOfPurchaseRequired(channelId);
    return this.deps.commandBus.run<string>({
      action: 'return_case.create',
      objectType: 'return_case',
      objectId: caseId,
      run: async ({ em }) => {
        const graph = await this.deps.graphService.loadGraph();
        const shownClauses = await this.verifyClauses(input, channelId, false, filing.language);
        const rc = em.create(ReturnCase, {
          id: caseId,
          kind: 'complaint',
          orderId: null,
          salesChannelId: channelId,
          customerAccountId,
          organizationId,
          statusCode: graph.initialCode(),
          currency: filing.channel.defaultCurrency,
          freeReturnEligible: false,
          submittedAt: now,
          consumerWithdrawal: false,
          purchaseProofNumber: input.purchase.proofNumber || null,
          purchaseDate: input.purchase.date,
          contact: { name: input.contact.name, email: input.contact.email, phone: input.contact.phone || null },
          returnAddress: input.returnAddress,
          acceptedClauses: shownClauses,
          clausesAcceptedAt: shownClauses.length > 0 ? now : null,
          submissionKey: input.submissionKey ?? null,
          // 181 data-model §1 — set on a guest's case only.
          guestSessionId: guest?.id ?? null,
          language: guest?.language ?? null,
          contactVerifiedAt: guest?.verifiedAt ?? null,
          trackingVersion: guest ? 1 : null,
        });
        em.persist(rc);
        // In request order: an attachment's `line` indexes into it.
        const itemIds: string[] = [];
        for (const line of input.lines) {
          const item = em.create(ReturnCaseItem, {
            returnCaseId: rc.id,
            orderItemId: null,
            productId: line.productId ?? null,
            // FR-B14 — the catalog name at submission, or the model as typed.
            productName: line.productId ? names.get(line.productId) || line.productId : line.modelName!,
            quantity: line.quantity,
            reasonId: line.reasonId,
            description: line.description,
            serialNumber: line.serialNumber || null,
            defaultRefundAmount: '0.00',
            defaultDiscountAmount: '0.00',
            approvedRefundAmount: '0.00',
          });
          em.persist(item);
          itemIds.push(item.id);
        }
        const claimed =
          filer.kind === 'customer'
            ? await this.claimAttachments(em, input, filer.customer, filer.organizationId, rc.id, itemIds)
            : await this.claimGuestAttachments(em, input, filer.session.id, rc.id, itemIds);
        // FR-B21 — judged on what this filing attaches.
        if (proofRequired && !claimed.types.includes('proof_of_purchase')) {
          throw new HttpError(
            422,
            ERROR_CODES.RETURN_PROOF_OF_PURCHASE_REQUIRED,
            'Attach a proof of purchase: a receipt or an invoice.',
          );
        }
        this.addFirstComment(em, rc.id, customerAccountId, input.comment);
        await em.flush();
        const audit = filingAudit(rc, input.lines.length, claimed.count, shownClauses.length);
        return {
          result: rc.id,
          before: null,
          // 181 research R-6 — the Command runs in the anonymous system context, so the
          // entry says who filed it: a guest, and which session (an opaque id).
          after: guest ? { ...audit, by: 'guest', guestSessionId: guest.id } : audit,
        };
      },
      event: (id) => this.createdEvent(id, organizationId, channelId, 'complaint', true, guest !== null),
    });
  }

  /**
   * File a complaint as a guest (`specs/181-guest-complaints/` G7; FR-030 – FR-036). The
   * route has checked the module, the setting and the session; the case is stamped from
   * the session alone — no account, no organization, the verified address (FR-033).
   *
   * - A honeypot hit is answered as a success and creates nothing (research R-8).
   * - A repeated `submissionKey` from the same session answers the case already filed;
   *   from another session it is a new case (R-4).
   * - 5 cases per session and 10 per verified address in 24 hours (R-8).
   */
  async createGuestCase(
    input: CreateGuestComplaintRequest,
    session: GuestFilingSession,
    filing: FilingContext,
  ): Promise<{ filed: GuestCaseFiled; created: boolean }> {
    const guest = this.deps.guest;
    if (!guest) throw new HttpError(401, ERROR_CODES.RETURN_GUEST_SESSION_REQUIRED, 'Confirm your e-mail address again to continue.');
    if (isHoneypotHit(input)) {
      const decoy = randomUUID();
      return {
        filed: { reference: caseReference({ id: decoy, rmaNumber: null }), trackingToken: guest.links.trackingToken(decoy, 1), email: session.email },
        created: true,
      };
    }
    const repeated = await this.filedByGuestWithKey(session.id, input.submissionKey);
    if (repeated) return { filed: this.guestFiled(repeated, session.email), created: false };
    await this.assertGuestRoom(session);
    assertAttachmentLines(input);
    const { hp: _hp, ...rest } = input;
    const complaint: CreateOffPlatformComplaintRequest = {
      ...rest,
      orderId: null,
      contact: { name: rest.contact.name, email: session.email, ...(rest.contact.phone ? { phone: rest.contact.phone } : {}) },
    };
    try {
      const caseId = await this.fileOffPlatform(complaint, { kind: 'guest', session }, filing);
      const rc = await this.deps.emFactory().findOneOrFail(ReturnCase, { id: caseId, customerAccountId: null });
      return { filed: this.guestFiled(rc, session.email), created: true };
    } catch (error) {
      // Two posts with one key raced: the second lost on the unique index.
      const raced = await this.filedByGuestWithKey(session.id, input.submissionKey);
      if (raced) return { filed: this.guestFiled(raced, session.email), created: false };
      throw error;
    }
  }

  private guestFiled(rc: ReturnCase, email: string): GuestCaseFiled {
    return {
      reference: caseReference(rc),
      trackingToken: this.deps.guest!.links.trackingToken(rc.id, rc.trackingVersion ?? 1),
      email,
    };
  }

  private async filedByGuestWithKey(guestSessionId: string, submissionKey: string | undefined): Promise<ReturnCase | null> {
    if (!submissionKey) return null;
    return this.deps.emFactory().findOne(ReturnCase, { guestSessionId, submissionKey, customerAccountId: null });
  }

  /** 181 research R-8 — the per-session and per-address limits; `429` names which. */
  private async assertGuestRoom(session: GuestFilingSession): Promise<void> {
    const em = this.deps.emFactory();
    const inSession = await em.count(ReturnCase, { guestSessionId: session.id, customerAccountId: null });
    if (inSession >= GUEST_CASES_PER_SESSION) throw guestLimit('cases_per_session');
    const since = new Date(this.now().getTime() - 24 * 3_600_000);
    const rows = (await em.execute(
      `select count(*)::int as "n" from "return_cases"
        where "customer_account_id" is null and "contact" is not null
          and lower("contact"->>'email') = lower(?) and "submitted_at" > ?`,
      [session.email.trim(), since],
    )) as Array<{ n: number }>;
    if (Number(rows[0]?.n ?? 0) >= GUEST_CASES_PER_ADDRESS_PER_DAY) throw guestLimit('cases_per_address');
  }

  private async claimGuestAttachments(
    em: EntityManager,
    input: CreateReturnCaseRequest,
    guestSessionId: string,
    returnCaseId: string,
    itemIds: readonly string[],
  ): Promise<{ count: number; types: ReturnAttachmentType[] }> {
    const uploads = (input.attachments ?? []).map((a) => ({
      uploadId: a.uploadId,
      returnCaseItemId: a.line === undefined ? null : itemIds[a.line]!,
    }));
    if (uploads.length === 0) return { count: 0, types: [] };
    if (!this.deps.attachments?.claimForGuest || !this.deps.guest) {
      throw new HttpError(422, ERROR_CODES.RETURN_ATTACHMENT_REJECTED, 'This upload cannot be attached.', {
        reason: 'unknown_upload',
        uploadId: uploads[0]!.uploadId,
      });
    }
    return this.deps.attachments.claimForGuest(em, this.deps.guest.access, { uploads, guestSessionId, returnCaseId });
  }

  private async verifyClauses(
    input: Pick<CreateReturnCaseRequest, 'kind' | 'shownClauses' | 'acceptedClauses'>,
    salesChannelId: string,
    consumerWithdrawal: boolean,
    language: string,
  ): Promise<ShownClause[]> {
    if (!this.deps.clauses) return [];
    return this.deps.clauses.verify({
      salesChannelId,
      kind: input.kind,
      consumerWithdrawal,
      shown: input.shownClauses,
      accepted: input.acceptedClauses,
      language,
    });
  }

  private async claimAttachments(
    em: EntityManager,
    input: Pick<CreateReturnCaseRequest, 'attachments'>,
    customer: ReturnCustomerContext,
    organizationId: string | null,
    returnCaseId: string,
    itemIds: readonly string[],
  ): Promise<{ count: number; types: ReturnAttachmentType[] }> {
    // `assertAttachmentLines` has judged every `line` before the Command ran.
    const uploads = (input.attachments ?? []).map((a) => ({
      uploadId: a.uploadId,
      returnCaseItemId: a.line === undefined ? null : itemIds[a.line]!,
    }));
    if (uploads.length === 0 || !this.deps.attachments || !organizationId) {
      if (uploads.length > 0) {
        throw new HttpError(422, ERROR_CODES.RETURN_ATTACHMENT_REJECTED, 'This upload cannot be attached.', {
          reason: 'unknown_upload',
          uploadId: uploads[0]!.uploadId,
        });
      }
      return { count: 0, types: [] };
    }
    return this.deps.attachments.claim(em, {
      uploads,
      customerAccountId: customer.customerAccountId,
      organizationId,
      returnCaseId,
    });
  }

  /** The filing's own comment: the customer's, or — with no account — the guest's (181). */
  private addFirstComment(em: EntityManager, returnCaseId: string, customerAccountId: string | null, comment: string | undefined): void {
    if (!comment) return;
    em.persist(
      em.create(ReturnCaseComment, {
        returnCaseId,
        authorCustomerAccountId: customerAccountId,
        authorGuest: customerAccountId === null,
        body: comment,
        isCustomerVisible: true,
        notifyCustomer: false,
      }),
    );
  }

  /** `return_case.created.v1` — ids only, dispatched by the bus after the commit. */
  private createdEvent(
    returnCaseId: string,
    organizationId: string | null,
    salesChannelId: string,
    kind: 'return' | 'complaint',
    offPlatform: boolean,
    guest = false,
  ): { eventName: string; payload: ReturnCaseCreatedEventV1 } | undefined {
    // A customer's case without an organization is never filed (Principle XI); a guest's
    // never has one (181 research R-1).
    if (!organizationId && !guest) return undefined;
    return {
      eventName: RETURN_CASE_CREATED_EVENT,
      payload: {
        eventId: randomUUID(),
        occurredAt: new Date().toISOString(),
        returnCaseId,
        organizationId: organizationId ?? null,
        salesChannelId,
        kind,
        offPlatform,
        guest,
      },
    };
  }

  /**
   * The buyer's case list: the cases they filed, or every case of their
   * Organization with `returns.view_organization` (`ReturnCaseScope`, FR-053).
   * `statusLabel` is in `language`, the request's (`resolveReturnStatusName`); without one it is
   * the status's `defaultName`.
   */
  async listForCustomer(customer: ReturnCustomerContext, language?: string): Promise<ReturnCaseSummary[]> {
    const em = this.deps.emFactory();
    const cases = await em.find(
      ReturnCase,
      await this.deps.scope.where(customer),
      { orderBy: { submittedAt: 'desc' } },
    );
    const graph = await this.deps.graphService.loadGraph();
    const lines = await caseLinesOf(em, cases.map((rc) => rc.id));
    const owingNothing = await ordersOwingNothing(em, cases, this.deps.orderContext);
    return cases.map((rc) =>
      this.toSummary(
        rc,
        buyerLabelOf(graph, rc, language),
        lines.get(rc.id),
        graph.isTerminal(rc.statusCode),
        rc.orderId != null && owingNothing.has(rc.orderId),
      ),
    );
  }

  /**
   * Runs what a buyer does with one case. An account that moved to another Organization still
   * reaches the withdrawal it sent before or after the move (issue #905): the e-mail leads there, and
   * the right is the consumer's. The case belongs to the former Organization, so `run` is then in the
   * system scope and gets that Organization; it looks the case up by its filer as always.
   */
  async withOwnCase<T>(
    id: string,
    customer: ReturnCustomerContext,
    run: (customer: ReturnCustomerContext) => Promise<T>,
  ): Promise<T> {
    if (!isUuidShape(id) || (await this.deps.emFactory().count(ReturnCase, { id })) > 0) return run(customer);
    return withSystemScope(WITHDRAWAL_AFTER_MOVE_SCOPE_REASON, async () => {
      const statement = await this.deps.emFactory().findOne(ReturnWithdrawalStatement, {
        returnCaseId: id,
        customerAccountId: customer.customerAccountId,
      });
      if (!statement) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return case not found.');
      const { organizationRoleId: _role, ...own } = customer;
      return run({ ...own, organizationId: statement.organizationId });
    });
  }

  /** One case, within the same scope as {@link listForCustomer}; out of it is `404`. */
  async getForCustomer(
    id: string,
    customer: ReturnCustomerContext,
    language?: string,
    supportSession = false,
  ): Promise<ReturnCaseDetail> {
    // A malformed id names no case; PostgreSQL would answer it with a 500 (issue #753).
    if (!isUuidShape(id)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return case not found.');
    const em = this.deps.emFactory();
    const rc = await em.findOne(ReturnCase, await this.deps.scope.where(customer, { id }));
    if (!rc) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return case not found.');
    const detail = await this.mapDetail(em, rc.id, {
      customerView: true,
      // Issue #905 — a colleague who sees the Organization's cases sees no private address.
      hideStatementEmail: rc.customerAccountId !== customer.customerAccountId,
      ...(language ? { language } : {}),
    });
    return { ...detail, customerCancellable: await this.customerCancellable(rc, customer.customerAccountId, supportSession) };
  }

  /**
   * Issue #905 — whether {@link cancelByCustomer} takes the case from this reader now, by its own
   * rule: the case read as it reads it (the filer's), no withdrawal statement in a support session,
   * and a move to `cancelled` the transition would make.
   */
  private async customerCancellable(rc: ReturnCase, customerAccountId: string, supportSession: boolean): Promise<boolean> {
    const em = this.deps.emFactory();
    if ((await em.count(ReturnCase, { id: rc.id, customerAccountId })) === 0) return false;
    if (supportSession && (await em.count(ReturnWithdrawalStatement, { returnCaseId: rc.id })) > 0) return false;
    return this.deps.transitions.permits(rc, RETURN_STATUS_CANCELLED);
  }

  /**
   * Customer withdraws their own case (if the workflow permits the transition).
   * The filer's only, whatever the caller's permissions: seeing a colleague's
   * case does not open its actions (`specs/170-organization-roles/` Q-R2 = A).
   */
  async cancelByCustomer(
    id: string,
    customerAccountId: string,
    language?: string,
    supportSession = false,
  ): Promise<ReturnCaseDetail> {
    const em = this.deps.emFactory();
    if (!isUuidShape(id)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return case not found.');
    const rc = await em.findOne(ReturnCase, { id, customerAccountId });
    if (!rc) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return case not found.');
    // Issue #905 — the consumer's own statement is theirs alone to take back.
    if (supportSession && (await em.count(ReturnWithdrawalStatement, { returnCaseId: id })) > 0) {
      throw withdrawalCustomerOnly();
    }
    const cancelled = await this.deps.transitions.apply(id, RETURN_STATUS_CANCELLED, { kind: 'customer', customerAccountId });
    const detail = await this.mapDetail(this.deps.emFactory(), id, { customerView: true, ...(language ? { language } : {}) });
    return { ...detail, customerCancellable: await this.customerCancellable(cancelled, customerAccountId, supportSession) };
  }

  /** Detail for the admin surface (includes internal comments). */
  async getByIdForAdmin(id: string): Promise<ReturnCaseDetail> {
    const em = this.deps.emFactory();
    if (!isUuidShape(id)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return case not found.');
    const rc = await em.findOne(ReturnCase, { id });
    if (!rc) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return case not found.');
    const parties = await resolveCaseParties(
      { customers: this.deps.customers, organizations: this.deps.organizationDetails },
      [rc],
    );
    const detail = { ...(await this.mapDetail(em, rc.id, { customerView: false })), ...parties.get(rc.id)! };
    if (rc.consumerWithdrawal !== true || !rc.orderId) return detail;
    const order = await this.deps.orderContext.getReturnContext(rc.orderId);
    return { ...detail, buyerTaxId: order?.buyerAtPlacement?.taxId ?? null };
  }

  // --- internals ----------------------------------------------------------

  private async consumedQuantities(orderId: string): Promise<Map<string, number>> {
    return consumedFrom(liveItems(await loadOrderCases(this.deps.emFactory(), orderId)));
  }

  private async isWithinFreeWindow(
    salesChannelId: string,
    completingAt: Date | null,
  ): Promise<boolean> {
    const [days, timeZone] = await Promise.all([
      this.deps.resolveFreeReturnDays(salesChannelId),
      this.deps.resolveTimeZone(salesChannelId),
    ]);
    return isWithinFreeWindow(this.now(), completingAt, days, timeZone);
  }

  /**
   * What decides whether a return from this order is a consumer's withdrawal (issue #905, design
   * §2): that a consumer placed it (`placedByConsumer`), the order's period, and that it was not cancelled.
   */
  private async withdrawalFacts(order: OrderRecord, ctx: OrderReturnContext): Promise<WithdrawalFacts> {
    return { ...(await withdrawalBasisOf(this.deps, ctx)), orderCancelled: order.status === ORDER_STATUS_CANCELLED };
  }

  /**
   * Who a case's withdrawal statement is by, and through which door; `null` when the filing makes
   * none. The withdrawal function states the name and the address; the returns form takes the
   * account's.
   */
  private async statementAuthor(
    input: OrderFiling,
    order: OrderRecord,
    facts: WithdrawalFacts,
    customer: ReturnCustomerContext,
  ): Promise<{ channel: WithdrawalChannel; consumerName: string | null; confirmationEmail: string | null } | null> {
    if (!makesStatement(input.kind, order, facts, customer, this.now())) return null;
    if (input.withdrawal) {
      const { consumerName, confirmationEmail } = input.withdrawal;
      return { channel: 'withdrawal_function', consumerName, confirmationEmail };
    }
    const account = await this.deps.customers.findById(customer.customerAccountId);
    return {
      channel: 'returns_form',
      consumerName: account ? fullNameOf(account) : null,
      confirmationEmail: account?.email ?? null,
    };
  }

  private toSummary(
    rc: ReturnCase,
    statusLabel: string,
    lines: CaseLinesSummary | undefined,
    closed: boolean,
    nothingOwed: boolean,
  ): ReturnCaseSummary {
    return {
      id: rc.id,
      rmaNumber: rc.rmaNumber ?? null,
      kind: rc.kind,
      orderId: rc.orderId ?? null,
      statusCode: rc.statusCode,
      statusLabel,
      totalRefundAmount: Number(rc.totalRefundAmount),
      currency: rc.currency,
      submittedAt: rc.submittedAt.toISOString(),
      // The filer (`specs/170-organization-roles/` FR-053): a holder of
      // `returns.view_organization` lists colleagues' cases too.
      customerAccountId: rc.customerAccountId ?? null,
      reference: caseReference(rc),
      ...summaryExtras(rc, lines, closed, nothingOwed),
    };
  }

  /**
   * Issue #2787 (Q-6) — a return's `not_due` or an opt-out (`not_requested`)
   * of either kind, recorded before 0.117.0 on an order that has no VAT
   * invoice yet, is corrected after that invoice: it is shown waiting for it.
   */
  private async correctiveOutcomeShown(rc: ReturnCase, refund: Refund): Promise<Refund['correctiveInvoiceOutcome']> {
    const outcome = refund.correctiveInvoiceOutcome;
    // A refused parcel's `not_due` is final: its goods stay off the first VAT invoice.
    if (rc.deliveryRefused === true) return outcome;
    const legacy = outcome === 'not_requested' || (outcome === 'not_due' && rc.kind === 'return');
    if (!legacy || rc.orderId == null || !this.deps.awaitingFirstInvoice) return outcome;
    return (await this.deps.awaitingFirstInvoice(rc.orderId)) ? 'awaiting_invoice' : outcome;
  }

  /** Issue #3887 — a difference a late payment left owed on a withdrawal settled with nothing paid out; `null`: none. */
  private async lateDifference(em: EntityManager, rc: ReturnCase): Promise<LateDifference | null> {
    const { orderAmountDue, paymentRecords } = this.deps;
    if (!orderAmountDue || !paymentRecords || rc.consumerWithdrawal !== true || !rc.resolutionType) return null;
    return lateDifferenceOf(em, rc, { orderAmountDue, payments: paymentRecords, resolveTimeZone: this.deps.resolveTimeZone });
  }

  /** Issue #3757 — the customer paid more than the order's returns left to pay, so the difference is theirs. */
  private async owedAfterPayment(rc: ReturnCase): Promise<Pick<ReturnCaseDetail, 'owedAfterPayment'>> {
    const amountDue = rc.orderId == null ? null : await this.deps.orderAmountDue?.findByOrderId(rc.orderId);
    return amountDue?.overpaid ? { owedAfterPayment: true } : {};
  }

  private async mapDetail(
    em: EntityManager,
    id: string,
    /** `language`: the buyer's request language, for `statusLabel`; absent = `defaultName`. */
    opts: { customerView: boolean; language?: string; hideStatementEmail?: boolean },
  ): Promise<ReturnCaseDetail> {
    const rc = await em.findOneOrFail(ReturnCase, { id });
    const [items, comments, graph, refund] = await Promise.all([
      em.find(ReturnCaseItem, { returnCaseId: id }),
      em.find(ReturnCaseComment, { returnCaseId: id }, { orderBy: { createdAt: 'asc' } }),
      this.deps.graphService.loadGraph(),
      // D-92 — the settled case's corrective-invoice answer, which used to live
      // only in the settlement response and the audit entry. A reloaded screen
      // reads it here.
      em.findOne(Refund, { returnCaseId: id }),
    ]);
    const reasonLabels = opts.customerView ? await reasonLabelsOf(em, items, opts.language ?? 'en') : new Map<string, string>();
    const byComplaints = opts.customerView ? await loweredByComplaints(em, rc, items) : null;
    const creditDebt = creditDebtOf(refund);
    const refundPayout = opts.customerView ? null : await refundPayoutOf(refund, this.deps.adminUsers);
    // Feature 155 (owner ruling R1) — each line's returnable-at-purchase record,
    // read through the port that already carries it, so the admin case view can
    // mark a complaint line that was not returnable when bought. A case without a
    // platform order reads no order (180 research R-10).
    const orderContext = rc.orderId == null ? null : await this.deps.orderContext.getReturnContext(rc.orderId);
    // As it is now: the column is judged again only every hour.
    const nothingOwed = rc.orderId != null && !rc.resolutionType && (await nothingIsOwed(em, rc.orderId, orderContext));
    const reimbursement = opts.customerView
      ? null
      : await reimbursementDetailOf(
          rc,
          {
            payoutPending: isPayoutPending(refund),
            closed: graph.isTerminal(rc.statusCode),
            now: this.now(),
            nothingOwed,
            // Issue #3887 — as it is now, as `owedAfterPayment` is: the list and the bell follow within the hour.
            difference: await this.lateDifference(em, rc),
          },
          this.deps.adminUsers,
        );
    const withdrawalMark = opts.customerView ? null : await withdrawalMarkOf(rc, this.deps.resolveTimeZone, this.deps.adminUsers);
    const visibleComments = comments.filter((c) => !opts.customerView || c.isCustomerVisible);
    // 180 FR-A41 — who authorized it, for the operator. The buyer's view names no
    // operator: it carries the time and leaves the authorizer out.
    const authorizedBy =
      opts.customerView || !this.deps.adminUsers
        ? null
        : ((await resolveAuthorizers(this.deps.adminUsers, [rc])).get(rc.id) ?? null);
    const returnableAtPurchase = new Map(
      (orderContext?.lines ?? []).map((l) => [l.orderItemId, l.returnableAtPurchase] as const),
    );
    // Only what a settlement gave back, and only while no goods are known to have been out.
    const orderToCancel =
      !opts.customerView &&
      rc.kind === 'return' &&
      rc.resolutionType != null &&
      rc.goodsReceivedAt == null &&
      rc.deliveryRefused !== true &&
      rc.orderId != null &&
      orderContext !== null &&
      (await orderHoldsReturnedGoods(
        {
          ...this.deps.goods,
          orders: this.deps.orderRead,
          returned: (orderId) => new ReturnRefundReadService(() => em).listReturnedQuantities(orderId),
        },
        rc.orderId,
        orderContext,
      ));
    const attachments = await em.find(
      ReturnCaseAttachment,
      { returnCaseId: id, storageLocator: { $ne: null } },
      { orderBy: { createdAt: 'asc' } },
    );
    // Issue #905 — only a consumer's withdrawal has one.
    const statement =
      rc.consumerWithdrawal === true ? await em.findOne(ReturnWithdrawalStatement, { returnCaseId: id }) : null;
    return {
      ...this.toSummary(rc, opts.customerView ? buyerLabelOf(graph, rc, opts.language) : labelOf(graph, rc.statusCode, opts.language), {
        productLabel: items[0]?.productName ?? '',
        lineCount: items.length,
        approvedRefund: items.reduce((sum, it) => sum + Number(it.approvedRefundAmount), 0),
        ...refundLoweredOf(refund),
      }, graph.isTerminal(rc.statusCode), nothingOwed),
      salesChannelId: rc.salesChannelId,
      customerAccountId: rc.customerAccountId ?? null,
      organizationId: rc.organizationId ?? null,
      returnDeliveryMethodId: rc.returnDeliveryMethodId ?? null,
      appliedReturnCost: Number(rc.appliedReturnCost),
      returnCostBearer: rc.returnCostBearer,
      freeReturnEligible: rc.freeReturnEligible,
      resolutionType: rc.resolutionType ?? null,
      rejectionReason: rc.rejectionReason ?? null,
      items: items.map((it) => ({
        id: it.id,
        orderItemId: it.orderItemId,
        productId: it.productId,
        productName: it.productName,
        quantity: it.quantity,
        reasonId: it.reasonId ?? null,
        ...(it.reasonId && reasonLabels.has(it.reasonId) ? { reasonLabel: reasonLabels.get(it.reasonId)! } : {}),
        description: it.description ?? null,
        inspectionOutcome: it.inspectionOutcome ?? null,
        defaultRefundAmount: Number(it.defaultRefundAmount),
        approvedRefundAmount: Number(it.approvedRefundAmount),
        returnableAtPurchase: it.orderItemId ? (returnableAtPurchase.get(it.orderItemId) ?? null) : null,
        serialNumber: it.serialNumber ?? null,
        // Issue #2787 (PR 3) — what the settlement withheld on the line, and
        // why. The buyer reads both (issue #3284), except the operator's words
        // about a refused parcel: its document never prints them either.
        ...(it.deductionKind && it.deductionAmount != null
          ? {
              deduction: {
                kind: it.deductionKind,
                amount: Number(it.deductionAmount),
                reason: opts.customerView && rc.deliveryRefused === true ? null : (it.deductionReason ?? null),
              },
            }
          : {}),
        ...(byComplaints?.has(it.id) ? { earlierComplaints: byComplaints.get(it.id)! } : {}),
      })),
      comments: visibleComments.map((c) => ({
        id: c.id,
        authorKind: c.authorGuest
          ? ('guest' as const)
          : c.authorAdminUserId
            ? ('admin' as const)
            : ('customer' as const),
        body: c.body,
        isCustomerVisible: c.isCustomerVisible,
        // "E-mail requested" (180 FR-A20) is the operator's; the buyer's view leaves it out.
        ...(opts.customerView ? {} : { notifyCustomer: c.notifyCustomer }),
        createdAt: c.createdAt.toISOString(),
      })),
      // Null while the case has no refund row: never settled, or settled as a
      // replacement or repair, which corrects no document at all.
      correctiveInvoice: refund
        ? {
            outcome: await this.correctiveOutcomeShown(rc, refund),
            invoiceId: refund.correctiveInvoiceId ?? null,
            // Issue #3412 — the operator's record; the buyer has the document itself.
            ...(!opts.customerView && replacementOf(refund) ? { replacedBy: replacementOf(refund)! } : {}),
          }
        : null,
      ...(refundPayout ? { refundPayout } : {}),
      ...(reimbursement ? { reimbursement } : {}),
      ...(opts.customerView ? {} : { timeZone: await this.deps.resolveTimeZone(rc.salesChannelId) }),
      ...(creditDebt
        ? {
            creditDebt: {
              lowered: Number(creditDebt.lowered),
              rest: Number(creditDebt.rest),
              ...(creditDebt.outstanding ? { restOutstanding: true as const } : {}),
            },
          }
        : {}),
      ...(refund?.amountDueLowered != null
        ? {
            amountDueLowered: Number(refund.amountDueLowered),
            ...(opts.customerView ? {} : await this.owedAfterPayment(rc)),
          }
        : {}),
      // Issue #876 — what the case refunds of the order's delivery and surcharge.
      chargeRefunds: {
        delivery: Number(rc.approvedDeliveryRefund),
        surcharge: Number(rc.approvedSurchargeRefund),
      },
      consumerWithdrawal: rc.consumerWithdrawal ?? null,
      // Issue #905 — the same fact the operator's deadline goes by, also after they changed it.
      ...(opts.customerView && rc.consumerWithdrawal === true && !rc.resolutionType && !graph.isTerminal(rc.statusCode) && nothingComesBack(rc)
        ? { nothingToSendBack: true as const }
        : {}),
      // Issue #3824 — settled from `authorized`: nothing is to be received.
      ...(!opts.customerView && settlesWithoutReceipt(rc, graph) ? { settlesWithoutGoods: true as const } : {}),
      ...(orderToCancel ? { orderToCancel: true as const } : {}),
      // Issues #3777, #3896 — where to send the goods back, read now, and who pays, as stated at filing.
      ...(await this.returnShipping(rc, opts.customerView && !rc.resolutionType && !graph.isTerminal(rc.statusCode))),
      ...(withdrawalMark ? { withdrawalMark } : {}),
      // Issue #2787 — the refused-parcel mark. The buyer's view has it as the
      // reason something was withheld (issue #3284), and not otherwise.
      ...(opts.customerView && !(rc.deliveryRefused === true && items.some((it) => it.deductionKind))
        ? {}
        : { deliveryRefused: rc.deliveryRefused === true }),
      // Issue #2787 (PR 3) — the debit note the case's damages are documented
      // by, as the case recorded it: readable while `invoices` is off. One that
      // was not issued is the operator's to know (issue #3284).
      ...(rc.debitNoteOutcome && (!opts.customerView || rc.debitNoteOutcome === 'issued')
        ? { debitNote: { outcome: rc.debitNoteOutcome, id: rc.debitNoteId ?? null, number: rc.debitNoteNumber ?? null } }
        : {}),
      withdrawalStatement: statement
        ? withdrawalStatementOf(statement, {
            hideEmail: opts.hideStatementEmail === true,
            operatorView: !opts.customerView,
            personalDataErased: rc.personalDataErasedAt != null,
          })
        : null,
      refundAccount: opts.hideStatementEmail ? null : refundAccountOf(rc, opts, refund),
      // Issue #905 — whether the operator may record or change the number, by the rule the PUT refuses by.
      ...(opts.customerView ? {} : { refundAccountWritable: refundAccountRefusal(rc, graph.isTerminal(rc.statusCode), refund) === null }),
      alternativeResolutionConsent: alternativeResolutionConsentOf(rc, opts),
      authorizedAt: rc.authorizedAt ? rc.authorizedAt.toISOString() : null,
      authorizedBy,
      // 180 phase B (contracts/admin-api.md §B2, customer-api.md §C6).
      purchase: rc.purchaseDate ? { proofNumber: rc.purchaseProofNumber ?? null, date: rc.purchaseDate } : null,
      contact: rc.contact ?? null,
      returnAddress: rc.returnAddress ?? null,
      attachments: attachments.map(attachmentDtoOf),
      acceptedClauses: rc.acceptedClauses ?? [],
      clausesAcceptedAt: rc.clausesAcceptedAt ? rc.clausesAcceptedAt.toISOString() : null,
      resolutionNote: opts.customerView ? null : (rc.resolutionNote ?? null),
      personalDataErasedAt: opts.customerView || !rc.personalDataErasedAt ? null : rc.personalDataErasedAt.toISOString(),
      // `specs/181-guest-complaints/` (admin-api.md A2, FR-063) — `null` on every customer
      // case. Both dates are computed, never stored: the link works until 90 days after
      // closing, and the data falls due at closing + the clamped retention (research R-9).
      // Both are `null` while the case is open and once its data is erased.
      contactVerifiedAt: rc.contactVerifiedAt ? rc.contactVerifiedAt.toISOString() : null,
      ...(await this.guestDates(rc, opts.customerView)),
    };
  }

  /** The buyer's `returnShipping` of an open case; `{}` when there is nothing to say, and to the operator. */
  private async returnShipping(rc: ReturnCase, shown: boolean): Promise<Pick<ReturnCaseDetail, 'returnShipping'>> {
    if (!shown) return {};
    const address = this.deps.returnAddress ? await this.deps.returnAddress(rc.salesChannelId) : null;
    const shipping = returnShippingOf(rc, address, { closed: false });
    return shipping ? { returnShipping: shipping } : {};
  }

  private async guestDates(
    rc: ReturnCase,
    customerView: boolean,
  ): Promise<Pick<ReturnCaseDetail, 'trackingLinkValidUntil' | 'guestDataErasureDueAt'>> {
    if (customerView || rc.customerAccountId != null || rc.personalDataErasedAt || !rc.closedAt) {
      return { trackingLinkValidUntil: null, guestDataErasureDueAt: null };
    }
    const retention = this.deps.guestRetentionDays ? await this.deps.guestRetentionDays() : GUEST_RETENTION_DEFAULT_DAYS;
    return {
      trackingLinkValidUntil: trackingLinkValidUntil(rc)?.toISOString() ?? null,
      guestDataErasureDueAt: guestDataErasureDueAt(rc, retention)?.toISOString() ?? null,
    };
  }
}

/**
 * The consent on record, as the case detail reports it (issue #905). The
 * evidence note and the operator who recorded it are the operator's: the
 * buyer's view leaves both out.
 */
export function alternativeResolutionConsentOf(
  rc: ReturnCase,
  opts: { customerView: boolean },
): ReturnCaseDetail['alternativeResolutionConsent'] {
  if (!rc.alternativeConsentResolution || !rc.alternativeConsentAt) return null;
  return {
    resolution: rc.alternativeConsentResolution,
    at: rc.alternativeConsentAt.toISOString(),
    source: rc.alternativeConsentSource ?? 'operator_recorded',
    ...(opts.customerView
      ? {}
      : {
          note: rc.alternativeConsentNote ?? '',
          byAdminUserId: rc.alternativeConsentByAdminUserId ?? null,
        }),
  };
}

/**
 * Whether a filing is the withdrawal statement of the consumer who placed the order. What an
 * administrator files for them in a support session is an ordinary return.
 */
function makesStatement(
  kind: CreateReturnCaseRequest['kind'],
  order: Pick<OrderRecord, 'placedByCustomerAccountId'>,
  facts: WithdrawalFacts,
  customer: ReturnCustomerContext,
  at: Date,
): boolean {
  return (
    kind === 'return' &&
    !customer.supportSession &&
    order.placedByCustomerAccountId === customer.customerAccountId &&
    withdrawalRefusal(facts, at) === null
  );
}

/**
 * A submission key names one withdrawal. Once that one is cancelled the key answers neither it,
 * which would read as a withdrawal in force, nor a new one the consumer did not confirm: the form
 * asks again with a key of its own.
 */
function refuseCancelledWithdrawal(rc: ReturnCase): void {
  if (rc.consumerWithdrawal !== true || rc.statusCode !== RETURN_STATUS_CANCELLED) return;
  throw new HttpError(409, ERROR_CODES.RETURN_WITHDRAWAL_CANCELLED, 'This withdrawal was cancelled. Confirm it again.', {
    returnCaseId: rc.id,
  });
}

function submissionIdUsed(): HttpError {
  return new HttpError(
    422,
    ERROR_CODES.RETURN_WITHDRAWAL_SUBMISSION_ID_USED,
    'This submission id was used for something else. Confirm again with a new one.',
  );
}

function withdrawalCustomerOnly(): HttpError {
  return new HttpError(
    403,
    ERROR_CODES.RETURN_WITHDRAWAL_CUSTOMER_ONLY,
    'Only the customer can send or cancel this statement. File an ordinary return for them, or open the return in the admin panel.',
  );
}

function withdrawalUnavailable(reason: WithdrawalUnavailableReason): HttpError {
  return new HttpError(422, ERROR_CODES.RETURN_WITHDRAWAL_UNAVAILABLE, 'This order cannot be withdrawn from.', { reason });
}

function fullNameOf(account: { firstName: string; lastName: string }): string {
  return `${account.firstName} ${account.lastName}`.trim();
}

/** Issue #3800 — the lines with the order's delivery and surcharge, to the cent. */
function expectedRefundOf(rc: ReturnCase, lines: number): number {
  return Math.round((lines + Number(rc.approvedDeliveryRefund) + Number(rc.approvedSurchargeRefund)) * 100) / 100;
}

/** The summary fields a list derives (180 FR-B34, D-3). */
export function summaryExtras(
  rc: ReturnCase,
  lines: CaseLinesSummary | undefined,
  closed: boolean,
  /** Whether the shop received nothing for the order, as it is now ({@link ordersOwingNothing}). */
  nothingOwed: boolean,
): Pick<
  ReturnCaseSummary,
  'offPlatform' | 'productLabel' | 'lineCount' | 'purchaseDate' | 'guest' | 'resolutionType' | 'expectedRefundAmount' | 'nothingOwed' | 'refundLowered'
> {
  const unpaid = nothingOwed && !rc.resolutionType && !rc.settlementDecidedAt && !closed;
  const expected = unpaid || rc.resolutionType || closed || rc.orderId == null ? 0 : expectedRefundOf(rc, lines?.approvedRefund ?? 0);
  return {
    resolutionType: rc.resolutionType ?? null,
    ...(expected > 0 ? { expectedRefundAmount: expected } : {}),
    ...(unpaid ? { nothingOwed: true as const } : {}),
    ...(lines?.refundLowered ? { refundLowered: lines.refundLowered } : {}),
    offPlatform: rc.orderId == null,
    // `specs/181-guest-complaints/` — derived: no account filed it. Never stored.
    guest: rc.customerAccountId == null,
    productLabel: lines?.productLabel ?? '',
    lineCount: lines?.lineCount ?? 0,
    purchaseDate: rc.orderId == null ? (rc.purchaseDate ?? null) : null,
  };
}

/** A stored, served attachment as the detail lists it (180 FR-B23). */
export function attachmentDtoOf(a: ReturnCaseAttachment): ReturnCaseDetail['attachments'][number] {
  return {
    id: a.id,
    returnCaseId: a.returnCaseId!,
    returnCaseItemId: a.returnCaseItemId ?? null,
    type: a.type,
    filename: a.filename ?? '',
    mimeType: a.mimeType ?? 'application/octet-stream',
    sizeBytes: a.sizeBytes ?? 0,
    createdAt: a.createdAt.toISOString(),
    uploadedByGuest: a.uploadedByGuest,
  };
}

/** A status's label: in `language` when the reader has one, else its `defaultName` (admin). */
/**
 * The status as the buyer reads it. *Received* is only the way to the settlement when nothing of
 * the order ever left the shop (issue #905), so the buyer keeps reading the status before it.
 */
function buyerLabelOf(graph: ReturnStatusGraph, rc: ReturnCase, language: string | undefined): string {
  const unsent = rc.statusCode === RETURN_STATUS_RECEIVED && nothingComesBack(rc) && graph.get(RETURN_STATUS_AUTHORIZED);
  return labelOf(graph, unsent ? RETURN_STATUS_AUTHORIZED : rc.statusCode, language);
}

function labelOf(graph: ReturnStatusGraph, code: string, language: string | undefined): string {
  const def = graph.get(code);
  if (!def) return code;
  return language ? resolveReturnStatusName(def, language) : def.defaultName;
}

/** `429 RETURN_GUEST_LIMIT_REACHED`, naming the limit (181 research R-8). */
function guestLimit(limit: 'cases_per_session' | 'cases_per_address'): HttpError {
  return new HttpError(429, ERROR_CODES.RETURN_GUEST_LIMIT_REACHED, 'You have reached the limit for now. Try again later.', {
    limit,
  });
}

/**
 * A file the create request ties to a line names one of the request's own lines — its
 * index in `lines` (owner request on 180: each product has its own defect photos).
 * Judged before the Command runs, so a refused filing writes nothing.
 */
function assertAttachmentLines(input: Pick<CreateReturnCaseRequest, 'attachments' | 'lines'>): void {
  for (const attachment of input.attachments ?? []) {
    if (attachment.line !== undefined && attachment.line >= input.lines.length) {
      throw new HttpError(422, ERROR_CODES.RETURN_ATTACHMENT_REJECTED, 'This file names a line the case does not have.', {
        reason: 'unknown_line',
        uploadId: attachment.uploadId,
        line: attachment.line,
      });
    }
  }
}

/**
 * What the `return_case.create` entry records (contracts/settings-emails-events.md §5):
 * names and counts — never a contact, an address, a description or a clause text.
 */
function filingAudit(rc: ReturnCase, lineCount: number, attachmentCount: number, clauseCount: number): Record<string, unknown> {
  return {
    kind: rc.kind,
    orderId: rc.orderId ?? null,
    offPlatform: rc.orderId == null,
    statusCode: rc.statusCode,
    lineCount,
    attachmentCount,
    clauseCount,
    consumerWithdrawal: rc.consumerWithdrawal ?? false,
  };
}

/** Quantities already named per order item, by the order's live cases. */
function consumedFrom(items: readonly OrderCaseItem[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const it of items) out.set(it.orderItemId, (out.get(it.orderItemId) ?? 0) + it.quantity);
  return out;
}
