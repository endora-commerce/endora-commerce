import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { OrderPaymentStatusLockPort } from '@endora-commerce/mod-orders/ports';
import type { EntityManager } from '@mikro-orm/postgresql';
import { z } from 'zod';
import type {
  AdminUserReadPort,
  CustomerAccountReadPort,
  CatalogProductAvailabilityPort,
  CorrectiveInvoicePort,
  DebitNotePort,
  ObjectStoragePort,
  TransactionalEmailStatePort,
  CreditTopupPort,
  OrderReadPort,
  OrderAmountDueReadPort,
  PaymentReadPort,
  OrderReturnContextPort,
  OrganizationDetailsPort,
  OrganizationPermissionPort,
  OrderReturnContext,
  PaymentRefundPort,
  RefundDetailsAsked,
  WithdrawalAcknowledgementText,
} from '@endora-commerce/contracts';
import { ERROR_CODES } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import type { EventBus } from '@endora-commerce/platform/events';
import type { PlatformLogger, SettingsReadPort } from '@endora-commerce/platform/kernel';
import { RETURNS_SETTING_CODES } from '../manifest.js';
import { createReturnsTimeZoneResolver } from './services/time-zone-validator.js';
import { createReturnAddressReader, createReturnCostSettingReader } from './services/return-shipping.js';
import { ReturnStatusGraphService } from './services/return-status-graph-service.js';
import { ReturnTransitionService } from './services/return-transition-service.js';
import { placedByConsumer } from './domain/consumer-order.js';
import { ReturnCaseService } from './services/return-case-service.js';
import { withdrawalReadiness, type WithdrawalReadinessDeps } from './services/withdrawal-readiness.js';
import { createFreeReturnDaysResolver } from './services/withdrawal-classifier.js';
import { ReturnCaseScope } from './services/return-case-scope.js';
import type { VatInvoiceIssuer } from './services/order-invoiced.js';
import { ReturnCommentService } from './services/return-comment-service.js';
import type { SettlementAttempts } from './services/settlement-attempts.js';
import { ClosedCaseRefundService, type ClosedCaseRefundServiceDeps } from './services/closed-case-refund-service.js';
import { ReturnSettlementService } from './services/return-settlement-service.js';
import { ReturnCorrectiveInvoiceService, type FirstInvoice } from './services/return-corrective-invoice-service.js';
import { ReturnDebitNoteService } from './services/return-debit-note-service.js';
import { ReturnRefundAccountService } from './services/return-refund-account-service.js';
import { ReturnRefundPayoutService } from './services/return-refund-payout-service.js';
import { ConsumerWithdrawalMarkService } from './services/consumer-withdrawal-mark-service.js';
import { ReturnReimbursementService } from './services/return-reimbursement-service.js';
import { ReturnConsentService } from './services/return-consent-service.js';
import { ReturnDeliveryRefusedService } from './services/return-delivery-refused-service.js';
import { ReturnDeliveryMethodService } from './services/return-delivery-method-service.js';
import { ReturnShipmentService } from './services/return-shipment-service.js';
import { ReturnReasonService } from './services/return-reason-service.js';
import { ReturnAttachmentService } from './services/return-attachment-service.js';
import { ReturnClauseService } from './services/return-clause-service.js';
import { dayIn } from './services/case-lines.js';
import { RETURN_ATTACHMENT_LIMITS } from '@endora-commerce/contracts';
import { ReturnsSeeder } from './services/returns-seeder.js';
import type { RefundMethodConsent } from './services/refund-method-consent.js';
import { ReturnListService } from './services/return-list-service.js';
import { ReturnListViewService } from './services/return-list-view-service.js';
import { ReturnExportService } from './services/return-export-service.js';
import { ReturnAuthorizationService } from './services/return-authorization-service.js';
import type { ReturnNotifier } from './services/return-transition-service.js';
import type { ReturnsNotificationJob } from './services/notifications/dispatch.js';
import { newCaseRecipientHealth } from './services/notifications/health.js';
import { createNewCaseRecipientResolver } from './services/notifications/recipients.js';
import { createRmaNumberGenerator } from './services/rma-number-generator.js';
import type { GoodsExpectationDeps } from './services/goods-expectation.js';
import { registerReturnsCustomerRoutes } from './routes.customer.js';
import { registerReturnsAdminRoutes } from './routes.admin.js';
import { registerReturnsGuestRoutes } from './routes.guest.js';
import { GuestCaseAccess } from './services/guest/guest-case-access.js';
import type { GuestAvailability } from './services/guest/guest-availability.js';
import { reissueTrackingLink, type GuestLinks } from './services/guest/guest-tracking-link.js';
import { acknowledgementTextForOperator, sendAcknowledgementByOperator } from './services/withdrawal-acknowledgement-send.js';
import type { AcknowledgementOutcome } from './services/notifications/dispatch.js';
import type { GuestVerificationService } from './services/guest/guest-verification-service.js';
import { createGuestRetentionReader, type GuestDataErasure } from './services/guest/guest-erasure.js';

export interface ReturnsModuleOptions {
  emFactory: () => EntityManager;
  eventBus: EventBus;
  settingsService: SettingsReadPort;
  requireCustomer: (req: FastifyRequest, reply: unknown) => Promise<void>;
  requireAdmin: (permission?: string) => (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  resolveCustomerAccountId: (req: FastifyRequest) => string;
  resolveAdminUserId: (req: FastifyRequest) => string;
  orderContext: OrderReturnContextPort;
  /** Issue #905 — whether the goods of a withdrawal never left the shop. */
  goods: GoodsExpectationDeps;
  orderPaymentLock: OrderPaymentStatusLockPort;
  /** Issue #3757 — what the order's returns left to pay, and what was paid above it. */
  orderAmountDue: OrderAmountDueReadPort;
  /** Issue #3887 — `payments`' reader of an order's attempts, `null` while it is off: the day a late payment was received. */
  paymentRecords?: () => Pick<PaymentReadPort, 'listByOrderId'> | null;
  /**
   * `orders`' customer-scoped order reader: the order a buyer starts a return
   * from must be one they may read (`specs/170-organization-roles/` FR-054).
   */
  orderReadPort: OrderReadPort;
  /**
   * `organizations`' permission port, a `lazyPort` proxy resolved per call:
   * `returns.create` gates opening a case, `returns.view_organization` widens
   * the buyer's case list and read (`specs/170-organization-roles/` OR-11).
   */
  organizationPermissions: OrganizationPermissionPort;
  /**
   * `organizations`' record reader, a `lazyPort` proxy resolved per call:
   * whether a return is a consumer withdrawal turns on the Organization being
   * personal (issue #905), and so does whether a withdrawal refunds the
   * delivery and the surcharge (issue #876).
   */
  organizationDetails: Pick<OrganizationDetailsPort, 'findById' | 'findByIds'>;
  /**
   * The Command Bus every write runs through (Principle XIII): the consent writes
   * (issue #905), and since issue #2474 the workflow configuration, a status
   * transition, a return delivery method's choice, a return shipment and a
   * settlement — each records its one audit-log entry through it.
   */
  commandBus: Pick<CommandBus, 'run'>;
  /** Settlement ports (US5). Money refunds, corrective invoices, credit top-up. */
  paymentRefund: PaymentRefundPort;
  /** Issue #905 — by which payment method a consumer withdrawal may be refunded. */
  refundMethods: RefundMethodConsent;
  correctiveInvoice: CorrectiveInvoicePort;
  creditTopup: CreditTopupPort;
  /** Issue #2903 — what an unfinished settlement left behind. */
  attempts: SettlementAttempts;
  /** Issue #3419 — how the unconfirmed refund of a case that has ended is read, and who stated its outcome. */
  closedCaseRefund: Pick<ClosedCaseRefundServiceDeps, 'paymentsPresent' | 'refundRecords' | 'adminUsers'>;
  /**
   * Whether the order still waits for its first VAT invoice (issue #2754): a
   * complaint settled with money before it must have its correction, issued
   * straight after that invoice. `false` while `invoices` is off — nothing can
   * say then, and the correction is not mandatory.
   */
  awaitingFirstInvoice: (orderId: string) => Promise<boolean>;
  /**
   * Issues #2787, #2819 — who issued the order's VAT invoice: after one the
   * platform issued, every settlement with money must have its correction.
   * `elsewhere` while `invoices` is off.
   */
  vatInvoiceIssuer: (orderId: string) => Promise<VatInvoiceIssuer>;
  /**
   * Issue #2787 — the order's first VAT invoice and when it was issued: a
   * refund recorded before it is corrected straight after it. Read through
   * `invoices`' published reader when an operator issues a correction.
   */
  firstInvoice: (orderId: string) => Promise<FirstInvoice | null>;
  /**
   * Issue #2787 (PR 3) — `invoices`' debit notes, which damages withheld on a
   * return are documented by, and whether `invoices` is present to issue one.
   */
  debitNote: DebitNotePort;
  debitNoteAvailable: () => boolean;
  /** Issue #905 — what says that private customers have nothing they could withdraw from. */
  withdrawalReadiness: Pick<WithdrawalReadinessDeps, 'returnable' | 'personalOrganizations'>;
  /** Best-effort customer notifications on authorize/reject. */
  notifier?: ReturnNotifier;
  /**
   * `specs/180-off-platform-complaints/` research R-2 — hand a notification job to
   * the `returns-notifications` queue after the write it announces committed. Never
   * throws (a failure to enqueue is logged by the composition). Absent: nothing is
   * enqueued.
   */
  enqueueNotification?: (job: ReturnsNotificationJob) => Promise<void>;
  /**
   * Issue #905 — `ReturnsNotificationDispatch`'s side of the operator's
   * *Send the confirmation again* and of the text offered when it cannot go out. Absent: neither
   * route finds anything to send.
   */
  acknowledgements?: {
    readonly sendNow: (returnCaseId: string) => Promise<AcknowledgementOutcome>;
    readonly text: (returnCaseId: string) => Promise<WithdrawalAcknowledgementText | null>;
  };
  /**
   * `admin_users`' reader: who authorized a case, named at read
   * (`specs/180-off-platform-complaints/` FR-A41).
   */
  adminUsers: Pick<AdminUserReadPort, 'findByIds'>;
  /** `customer_accounts`' reader: the name and address a withdrawal statement starts with (issue #905). */
  customers: Pick<CustomerAccountReadPort, 'findById' | 'findByIds'>;
  /** Issue #905 — what the withdrawal form asks about the refund. */
  refundDetails: (orderId: string) => Promise<RefundDetailsAsked>;
  /** A sentence of this module's bundle in a language (the CSV export, 180 FR-A41). */
  translate: (key: string, language: string) => Promise<string>;
  /** `catalog`'s availability and texts: a no-order line's product (180 research R-17). */
  catalog: Pick<CatalogProductAvailabilityPort, 'filterAvailable' | 'effectiveTexts'>;
  /** `assets_library`'s object store: the attachments' bytes (180 research R-12). */
  objectStorage: Pick<ObjectStoragePort, 'getActive' | 'getForBackend'>;
  /** `transactional_emails`' state read: is the confirmation e-mail on (180 D-11)? */
  emailState: Pick<TransactionalEmailStatePort, 'isActive'>;
  /**
   * `specs/181-guest-complaints/` — the guest's sealed links, the channel's effective
   * setting and the e-mail verification. Absent: no guest route is registered.
   */
  guest?: {
    readonly links: GuestLinks;
    readonly availability: GuestAvailability;
    readonly verifications: GuestVerificationService;
    /** A5 and the retention sweep's Command `return_case.guest_data.erase` (research R-9). */
    readonly erasure: Pick<GuestDataErasure, 'eraseOnRequest'>;
  };
  /**
   * The module's logger. The saved-view service writes its actor-≠-owner trail
   * through it (`specs/147-saved-views/` research R-18, S-11; #312).
   */
  log?: PlatformLogger;
}

/**
 * Composition root for the returns module (feature 046). Builds the workflow
 * engine, RMA numbering, and the case + authorization services, then registers
 * the customer (US1) and admin (US2/US3) routes. Returns a Fastify plugin in
 * the `module(options) => async (app) => {}` shape used across the codebase.
 */
export function returnsModule(
  options: ReturnsModuleOptions,
): (app: FastifyInstance) => Promise<void> {
  return async (app: FastifyInstance): Promise<void> => {
  const { emFactory, eventBus, settingsService, orderContext } = options;

  // Self-healing default seed (no-op when the migration already seeded).
  await new ReturnsSeeder(emFactory).ensureDefaults();

  const graphService = new ReturnStatusGraphService(emFactory, options.commandBus);

  const rmaGenerator = createRmaNumberGenerator({
    resolvePrefix: (sc) =>
      settingsService.get(RETURNS_SETTING_CODES.RMA_NUMBER_PREFIX, sc, z.string()),
    resolveSuffix: (sc) =>
      settingsService.get(RETURNS_SETTING_CODES.RMA_NUMBER_SUFFIX, sc, z.string()),
  });

  // Entering `authorized` or `rejected` has its dedicated effects on every path
  // (`specs/180-off-platform-complaints/` research R-7.3): the transition owns the
  // RMA number, the authorizer and the dedicated e-mail.
  const transitions = new ReturnTransitionService(emFactory, eventBus, graphService, options.commandBus, {
    rmaGenerator,
    ...(options.notifier ? { notifier: options.notifier } : {}),
    ...(options.enqueueNotification ? { enqueueNotification: options.enqueueNotification } : {}),
  });

  const resolveFreeReturnDays = createFreeReturnDaysResolver(settingsService);

  // Issue #905 — the zone the windows count calendar days in. A value the
  // runtime does not know (written around the validator, straight into the
  // table) falls back to the manifest default rather than refusing every return.
  const resolveTimeZone = createReturnsTimeZoneResolver(settingsService);

  // 180 FR-B01, FR-B21 — the channel's no-order toggles; off when unreadable.
  const readFlag = async (code: string, salesChannelId: string): Promise<boolean> => {
    try {
      return await settingsService.get(code, salesChannelId, z.boolean());
    } catch {
      return false;
    }
  };

  // Issues #3777, #3896 — how the goods travel back: who pays, and where they go.
  const resolveReturnCostSetting = createReturnCostSettingReader(settingsService);
  const resolveReturnAddress = createReturnAddressReader(settingsService, (message, context) =>
    options.log?.warn(context, message),
  );

  // Issues #876, #905 — whether a consumer placed the order, by what was known then.
  const isConsumersOrder = async (order: OrderReturnContext): Promise<boolean> =>
    placedByConsumer(order, order.organizationId ? await options.organizationDetails.findById(order.organizationId) : null);

  const caseScope = new ReturnCaseScope(options.organizationPermissions);
  const attachmentService = new ReturnAttachmentService({
    emFactory,
    storage: options.objectStorage,
    commandBus: options.commandBus,
    graphService,
    scope: caseScope,
  });

  const clauseService = new ReturnClauseService({ emFactory, commandBus: options.commandBus });

  // `specs/181-guest-complaints/` research R-1 — the one home that turns a guest
  // credential (session, tracking token) into case rows.
  const guestAccess = options.guest
    ? new GuestCaseAccess({ emFactory, links: options.guest.links, graphService, returnAddress: resolveReturnAddress })
    : null;

  const caseService = new ReturnCaseService({
    emFactory,
    orderAmountDue: options.orderAmountDue,
    ...(options.paymentRecords ? { paymentRecords: options.paymentRecords } : {}),
    graphService,
    transitions,
    orderContext,
    goods: options.goods,
    orderRead: options.orderReadPort,
    scope: caseScope,
    attachments: attachmentService,
    clauses: clauseService,
    organizationDetails: options.organizationDetails,
    customers: options.customers,
    refundDetails: options.refundDetails,
    resolveFreeReturnDays,
    isConsumersOrder,
    resolveTimeZone,
    adminUsers: options.adminUsers,
    commandBus: options.commandBus,
    catalog: options.catalog,
    offPlatformFlags: {
      enabled: (sc) => readFlag(RETURNS_SETTING_CODES.OFF_PLATFORM_COMPLAINTS_ENABLED, sc),
      proofOfPurchaseRequired: (sc) => readFlag(RETURNS_SETTING_CODES.PROOF_OF_PURCHASE_REQUIRED, sc),
    },
    ...(options.guest && guestAccess ? { guest: { access: guestAccess, links: options.guest.links } } : {}),
    // 181 (admin-api.md A2) — the detail's *erasure due* date, clamped as the sweep reads it.
    guestRetentionDays: createGuestRetentionReader(settingsService),
    // Issue #2787 — a legacy outcome on an order not invoiced yet is shown waiting.
    awaitingFirstInvoice: options.awaitingFirstInvoice,
    returnCostSetting: resolveReturnCostSetting,
    returnAddress: resolveReturnAddress,
  });

  const deliveryMethodService = new ReturnDeliveryMethodService({
    emFactory,
    graphService,
    resolveReturnCostSetting,
    commandBus: options.commandBus,
  });

  const shipmentService = new ReturnShipmentService({
    emFactory,
    transitions,
    commandBus: options.commandBus,
  });
  const reasonService = new ReturnReasonService(emFactory, options.commandBus);
  const listService = new ReturnListService({
    emFactory,
    graphService,
    transitions,
    adminUsers: options.adminUsers,
    resolveTimeZone,
    parties: { customers: options.customers, organizations: options.organizationDetails },
    orders: options.orderContext,
  });
  const listViewService = new ReturnListViewService(emFactory, options.log);
  const exportService = new ReturnExportService(listService);

  const authorizationService = new ReturnAuthorizationService({ emFactory, transitions });

  const commentService = new ReturnCommentService({
    emFactory,
    graphService,
    commandBus: options.commandBus,
    ...(options.enqueueNotification ? { enqueueNotification: options.enqueueNotification } : {}),
  });

  // Issue #3513 — a job of the notifications queue, so a mail server that does not
  // answer is tried again. Not awaited, and never rejected: the case is settled.
  const emailDebitNote = (rc: { readonly id: string }): void => {
    void options.enqueueNotification?.({ kind: 'debit_note_issued', returnCaseId: rc.id });
  };
  const settlementService = new ReturnSettlementService({
    emFactory,
    events: eventBus,
    transitions,
    graphService,
    paymentRefund: options.paymentRefund,
    refundMethods: options.refundMethods,
    correctiveInvoice: options.correctiveInvoice,
    creditTopup: options.creditTopup,
    attempts: options.attempts,
    awaitingFirstInvoice: options.awaitingFirstInvoice,
    vatInvoiceIssuer: options.vatInvoiceIssuer,
    orderContext,
    orderPaymentLock: options.orderPaymentLock,
    isConsumersOrder,
    resolveTimeZone,
    commandBus: options.commandBus,
    debitNote: options.debitNote,
    debitNoteAvailable: options.debitNoteAvailable,
    emailDebitNote,
  });
  // Issue #3419 — the unconfirmed refund of a case that has ended.
  const closedCaseRefundService = new ClosedCaseRefundService({
    emFactory,
    graphService,
    ...options.closedCaseRefund,
    settlement: settlementService,
    paymentRefund: options.paymentRefund,
    resolveTimeZone,
  });
  // Issue #905 — *Mark as paid out*, for the money a person sends.
  const refundPayoutService = new ReturnRefundPayoutService({
    emFactory,
    commandBus: options.commandBus,
    paymentRefund: options.paymentRefund,
    adminUsers: options.adminUsers,
  });
  // Issue #905 — the deadline to reimburse a consumer's withdrawal.
  const reimbursementService = new ReturnReimbursementService({ commandBus: options.commandBus, resolveTimeZone });
  // Issue #3722 — an operator marks a return as a consumer's withdrawal.
  const withdrawalMarkService = new ConsumerWithdrawalMarkService({
    commandBus: options.commandBus,
    graphService,
    orderContext,
    goods: options.goods,
    resolveTimeZone,
  });
  const consentService = new ReturnConsentService({ commandBus: options.commandBus, graphService });
  const refundAccountService = new ReturnRefundAccountService({ emFactory, commandBus: options.commandBus, graphService });
  // Issue #2787 — the refused-parcel mark, a Command of its own.
  const deliveryRefusedService = new ReturnDeliveryRefusedService({
    commandBus: options.commandBus,
    graphService,
  });
  const correctiveInvoiceService = new ReturnCorrectiveInvoiceService({
    emFactory,
    commandBus: options.commandBus,
    correctiveInvoice: options.correctiveInvoice,
    resolveTimeZone,
    orderContext,
    firstInvoice: options.firstInvoice,
  });
  // Issue #2787 (PR 3) — the operator's retry of a debit note the settlement could not issue.
  const debitNoteService = new ReturnDebitNoteService({
    emFactory,
    commandBus: options.commandBus,
    debitNote: options.debitNote,
    available: options.debitNoteAvailable,
    emailDebitNote,
    resolveTimeZone,
  });

  // 180 §C1 (research R-21): the toggles, whether the confirmation is on (D-11), the
  // shop's day (D-12), the clauses `filing` will expect (D-1) and the limits.
  const formConfigFor = async (
    salesChannelId: string,
    language: string,
    kind: 'return' | 'complaint',
    { consumerWithdrawal, statement }: { consumerWithdrawal: boolean; statement: boolean },
  ) => {
    const [offPlatformComplaintsEnabled, proofOfPurchaseRequired, confirmationEmailEnabled, timeZone, clauses] =
      await Promise.all([
        readFlag(RETURNS_SETTING_CODES.OFF_PLATFORM_COMPLAINTS_ENABLED, salesChannelId),
        readFlag(RETURNS_SETTING_CODES.PROOF_OF_PURCHASE_REQUIRED, salesChannelId),
        // Issue #905 — a withdrawal is acknowledged by an e-mail nobody can switch off.
        statement ? true : options.emailState.isActive('return_submitted'),
        resolveTimeZone(salesChannelId),
        clauseService.forForm({ salesChannelId, kind, consumerWithdrawal, language }),
      ]);
    return {
      offPlatformComplaintsEnabled,
      proofOfPurchaseRequired,
      confirmationEmailEnabled,
      today: dayIn(new Date(), timeZone),
      clauses,
      attachmentLimits: {
        maxFileBytes: RETURN_ATTACHMENT_LIMITS.maxFileBytes,
        maxSubmissionBytes: RETURN_ATTACHMENT_LIMITS.maxSubmissionBytes,
        maxFilesPerCase: RETURN_ATTACHMENT_LIMITS.maxFilesPerCase,
        acceptedMimeTypes: [...RETURN_ATTACHMENT_LIMITS.acceptedMimeTypes],
      },
    };
  };

  await registerReturnsCustomerRoutes(app, {
    caseService,
    commentService,
    deliveryMethodService,
    reasonService,
    attachmentService,
    requireCustomer: options.requireCustomer,
    resolveCustomerAccountId: options.resolveCustomerAccountId,
    organizationPermissions: () => options.organizationPermissions,
    formConfig: async ({ salesChannelId, language, kind, orderId, customer }) =>
      formConfigFor(salesChannelId, language, kind, await caseService.consumerWithdrawalFor(kind, orderId, customer)),
  });

  // `specs/181-guest-complaints/` G1 – G10 — the guest's routes, behind the same module
  // gate as every route here (`ctx.routes`, FR-080).
  if (options.guest && guestAccess) {
    await registerReturnsGuestRoutes(app, {
      availability: options.guest.availability,
      verifications: options.guest.verifications,
      access: guestAccess,
      caseService,
      commentService,
      attachmentService,
      complaintFormConfig: (salesChannelId, language) => 
        formConfigFor(salesChannelId, language, 'complaint', { consumerWithdrawal: false, statement: false }),
      complaintReasons: () => reasonService.listActive('complaint'),
    });
  }

  await registerReturnsAdminRoutes(app, {
    caseService,
    authorizationService,
    commentService,
    settlementService,
    closedCaseRefundService,
    refundPayoutService,
    reimbursementService,
    withdrawalMarkService,
    consentService,
    refundAccountService,
    deliveryRefusedService,
    correctiveInvoiceService,
    debitNoteService,
    deliveryMethodService,
    shipmentService,
    reasonService,
    listService,
    listViewService,
    exportService,
    transitions,
    graphService,
    translate: options.translate,
    reissueTrackingLink: (caseId) =>
      reissueTrackingLink(
        {
          commandBus: options.commandBus,
          ...(options.enqueueNotification ? { enqueue: options.enqueueNotification } : {}),
        },
        caseId,
      ),
    // Issue #905 — the operator's side of a withdrawal's acknowledgement.
    sendAcknowledgementAgain: (caseId) =>
      sendAcknowledgementByOperator(
        {
          emFactory,
          commandBus: options.commandBus,
          acknowledge: options.acknowledgements?.sendNow ?? (async () => ({ sent: false, reason: 'gone' })),
          log: { warn: (context, message) => options.log?.warn(context, message) },
        },
        caseId,
      ),
    acknowledgementTextOf: (caseId) =>
      acknowledgementTextForOperator({ emFactory, text: options.acknowledgements?.text ?? (async () => null) }, caseId),
    // 181 A5 — without the guest wiring no guest case can exist, so there is nothing to find.
    eraseGuestData: (caseId) =>
      options.guest
        ? options.guest.erasure.eraseOnRequest(caseId)
        : Promise.reject(new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return case not found.')),
    attachmentService,
    clauseService,
    notificationHealth: () =>
      newCaseRecipientHealth({
        emFactory,
        recipients: createNewCaseRecipientResolver({ settings: settingsService }),
      }),
    withdrawalReadiness: () => withdrawalReadiness({ emFactory, settings: settingsService, ...options.withdrawalReadiness }),
    requireAdmin: options.requireAdmin,
    resolveAdminUserId: options.resolveAdminUserId,
  });
  };
}
