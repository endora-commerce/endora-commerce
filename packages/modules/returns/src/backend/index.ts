import type { OrderPaymentStatusLockPort } from '@endora-commerce/mod-orders/ports';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import {
  CUSTOMER_ACCOUNT_ANONYMIZED_EVENT,
  RETURN_CASE_CREATED_EVENT,
  type CustomerAccountAnonymizedEventV1,
} from '@endora-commerce/contracts';
import { ownFilesIn, RETURNS_ERASE_PERSONAL_DATA_ACTION, ReturnErasureService } from './services/return-erasure-service.js';
import {
  RETURNS_ERASURE_SCOPE_REASON,
  RETURNS_REFUND_REASONS_SCOPE_REASON,
  RETURNS_UPLOAD_SWEEP_SCOPE_REASON,
  startReturnsMaintenance,
  type ReturnsClockInput,
  type ReturnsMaintenanceJobDeps,
} from './workers/returns-maintenance-worker.js';
import { startReturnsHousekeeping, type ReturnsHousekeepingJobDeps } from './workers/returns-housekeeping-worker.js';
import { REIMBURSEMENT_BELL_SCOPE_REASON, ReimbursementBell } from './services/reimbursement-bell.js';
import { REIMBURSEMENT_DEADLINES_SCOPE_REASON, ReimbursementDeadlines } from './services/reimbursement-deadlines.js';
import { createFreeReturnDaysResolver } from './services/withdrawal-classifier.js';
import type {
  AdminI18nTranslatePort,
  AdminNotificationRecordPort,
  AdminTenantScopePort,
  AdminUserReadPort,
  CatalogProductAvailabilityPort,
  ObjectStoragePort,
  ReturnCaseCreatedEventV1,
  TransactionalEmailStatePort,
  CorrectiveInvoicePort,
  DebitNotePort,
  CreditTopupPort,
  CreditTopupReadPort,
  IssuedCorrectionReadPort,
  PaymentRefundRecordReadPort,
  PaymentMethodReadPort,
  PaymentRefundRouteReadPort,
  ShipmentReadPort,
  WithdrawalFunctionReadPort,
  CatalogReturnableReadPort,
  PersonalOrganizationReadPort,
  UnfinishedSettlementReadPort,
  InvoiceReadPort,
  CustomerAccountReadPort,
  EmailDefaultsRegistryPort,
  EmailDeliveryErasurePort,
  PaymentStatementReasonErasurePort,
  StoredObjectErasurePort,
  EmailMailerPort,
  OrderEmailLanguagePort,
  OrderReadPort,
  OrderAmountDueReadPort,
  PaymentReadPort,
  OrderReturnContextPort,
  OrganizationDetailsPort,
  OrganizationPermissionPort,
  PaymentRefundPort,
  PermissionReadPort,
  ReturnCaseCommandPort,
  ReturnRefundReadPort,
  ReturnStoredFilePort,
  SettingWriteValidatorRegistryPort,
  TransactionalEmailSender,
} from '@endora-commerce/contracts';
import type { EventBus } from '@endora-commerce/platform/events';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import {
  configuredAdminBaseUrl,
  effectiveState,
  lazyPort,
  deferRequireAdmin,
  messageLanguageOf,
  createStorefrontAddressResolver,
  rethrowIfModuleDisabled,
} from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import { returnsModule, type ReturnsModuleOptions } from './plugin.js';
import { ReturnEmailNotifier } from './services/return-email-notifier.js';
import { SettlementAttempts } from './services/settlement-attempts.js';
import { UnfinishedSettlementReadService } from './services/unfinished-settlement-read-service.js';
import { ReturnRefundReadService } from './services/return-refund-read-service.js';
import { ReturnStoredFileService } from './services/return-stored-file-service.js';
import { ReturnCorrectiveInvoiceService } from './services/return-corrective-invoice-service.js';
import { withdrawalPeriod, withdrawalPeriodAnchor } from './domain/withdrawal-period.js';
import { createReturnsTimeZoneResolver, createReturnsTimeZoneValidator } from './services/time-zone-validator.js';
import { createReturnAddressReader, createReturnAddressValidator } from './services/return-shipping.js';
import { createAwaitingFirstInvoiceReader, createFirstInvoiceReader, createVatInvoiceIssuerReader } from './services/order-invoiced.js';
import {
  createCaseLanguageResolver,
  createChannelLanguageResolver,
  createLanguageStorefrontAddress,
  type CaseLanguageResolver,
  createCustomerEmailResolver,
} from './services/notification-context.js';
import {
  RETURN_AUTHORIZED_DEFAULT,
  RETURN_COMMENT_ADDED_DEFAULT,
  RETURN_GUEST_AUTHORIZED_DEFAULT,
  RETURN_GUEST_COMMENT_ADDED_DEFAULT,
  RETURN_GUEST_LINK_REISSUED_DEFAULT,
  RETURN_GUEST_REJECTED_DEFAULT,
  RETURN_GUEST_SETTLED_DEFAULT,
  RETURN_GUEST_STATUS_ENTERED_DEFAULT,
  RETURN_GUEST_SUBMITTED_DEFAULT,
  RETURN_GUEST_VERIFICATION_DEFAULT,
  RETURN_NEW_CASE_DEFAULT,
  RETURN_REJECTED_DEFAULT,
  RETURN_SETTLED_DEFAULT,
  RETURN_STATUS_ENTERED_DEFAULT,
  RETURN_SUBMITTED_DEFAULT,
  RETURN_WITHDRAWAL_ACKNOWLEDGEMENT_DEFAULT,
  RETURN_WITHDRAWAL_CANCELLED_DEFAULT,
} from './email-templates/transactional-defaults.js';
import { createChannelTimeZoneResolver } from './services/time-zone-validator.js';
import { createAdminBell, type AdminBell } from './services/notifications/admin-bell.js';
import { createGuestLinks, type GuestLinkSeal, type GuestLinks } from './services/guest/guest-tracking-link.js';
import { createGuestAvailability, type GuestAvailability } from './services/guest/guest-availability.js';
import { GuestVerificationService } from './services/guest/guest-verification-service.js';
import {
  GuestDataErasure,
  RETURNS_GUEST_DATA_ERASE_ACTION,
  RETURNS_GUEST_RETENTION_SCOPE_REASON,
  RETURNS_GUEST_VERIFICATION_PURGE_SCOPE_REASON,
  createGuestRetentionReader,
} from './services/guest/guest-erasure.js';
import { trackingUrlOf } from './services/notifications/customer-message.js';
import { createDebitNoteEmail } from './services/debit-note-email.js';
import { ReturnStatusGraphService } from './services/return-status-graph-service.js';
import { ReturnCaseScope } from './services/return-case-scope.js';
import { ReturnsNotificationDispatch, type ReturnsNotificationJob } from './services/notifications/dispatch.js';
import { createNewCaseRecipientResolver } from './services/notifications/recipients.js';
import { createNotificationStore } from './services/notifications/store.js';
import {
  createReturnsNotificationProducer,
  returnsNotificationProcessor,
  startReturnsNotifications,
  type ReturnsNotificationJobLike,
  type ReturnsNotificationProducer,
} from './workers/returns-notifications-worker.js';
import { Refund } from './entities/refund.entity.js';
import { ReturnCaseAttachment } from './entities/return-case-attachment.entity.js';
import { ReturnCaseClause } from './entities/return-case-clause.entity.js';
import { ReturnCaseComment } from './entities/return-case-comment.entity.js';
import { ReturnCaseItem } from './entities/return-case-item.entity.js';
import { ReturnCase } from './entities/return-case.entity.js';
import { ReturnDeliveryMethod } from './entities/return-delivery-method.entity.js';
import { ReturnGuestVerification } from './entities/return-guest-verification.entity.js';
import { ReturnListSavedView } from './entities/return-list-saved-view.entity.js';
import { ReturnReason } from './entities/return-reason.entity.js';
import { ReturnShipment } from './entities/return-shipment.entity.js';
import { ReturnStatusTransition } from './entities/return-status-transition.entity.js';
import { ReturnStatus } from './entities/return-status.entity.js';
import { ReturnWithdrawalStatement } from './entities/return-withdrawal-statement.entity.js';
import {
  RETURNS_MERGE_PARTICIPATION_KEY,
  ReturnsOrganizationMergeParticipant,
} from './merge/organization-merge-participant.js';
import { WithdrawalFunctionReadService } from './services/withdrawal-function-read-port.js';
import { RETURNS_REFUND_ACCOUNT_SCOPE_REASON, ReturnRefundAccountService } from './services/return-refund-account-service.js';
import { createShopContactReader } from './services/notifications/shop-contact.js';
import { RefundMethodConsent } from './services/refund-method-consent.js';
import { refundDetailsAsked } from './services/refund-details-asked.js';
import { RETURNS_ACKNOWLEDGEMENT_SCOPE_REASON, WithdrawalAcknowledgementService } from './services/withdrawal-acknowledgement-service.js';

/**
 * `returns` — four settlement ports and a dead callback (feature 072, wave 2,
 * T109).
 *
 * The settlement ports are the interesting part. Authorising a return can move
 * money four ways — refund a payment, issue a corrective invoice, top up a
 * credit limit, and read the order it came from — and each is a port its owning
 * module publishes: `orderReturnContextPort`, `paymentRefundPort`,
 * `correctiveInvoicePort` and `creditTopupPort`.
 *
 * **T118c retired the bridge that used to carry them.** They arrived as one
 * `returnsBridge` object a composition root assembled, on the argument that a
 * composition supplies all of them or none. That argument was about the days
 * when the four were *adapters a root constructed*; since T143c each has been a
 * forwarder onto its owner's port, and forwarding through a root left the edge
 * undeclared — `payments`, `invoices` and `credit_limits` appeared in no
 * manifest of this module's, so nothing could tell an operator what switching
 * one of them off costs. This module resolves the four itself now and says so in
 * its manifest. The bridge's other four members went the same way: the two actor
 * resolvers are the platform's own contributions, and the address and the
 * language are in `services/notification-context.ts`.
 *
 * **`exposeServices` is deleted rather than converted.** It was a callback for
 * handing the transition services back to a composition — declared, called, and
 * supplied by nobody. Its comment said "e.g. for settlement guards", which is a
 * use that never arrived. A conversion is the right moment to notice that: the
 * option survived because reading a factory's signature does not tell you
 * whether anything passes a given argument, and the container makes that
 * visible by refusing to register a name nothing provides.
 *
 * `auditLog` is gone (issue #2474). FR-041 requires status changes *and*
 * settlement to be recorded, and settlement is where the money moved: both are
 * Commands now, and the Command Bus records their entries, so the module takes no
 * audit-log writer of its own.
 */

/**
 * What this module reads out of the composition, now that `returnsBridge` is
 * gone (`specs/110-instance-repository/` T118c).
 *
 * The bridge held eight members and none of them was a composition's answer to
 * give. The four settlement adapters are the ports `orders`, `payments`,
 * `invoices` and `credit_limits` publish, resolved below with `lazyPort`; the
 * recipient's address is `customer_accounts`' published record; the channel's
 * language is a read of the platform's own entity. What is left here is the pair
 * only a composition can answer — *who is asking* — and both are names the
 * platform contributes for every module that takes one (`compose-app.ts`, the
 * actor-shaped nine of T118b), not a shape this module invents.
 */
export interface ReturnsCradle {
  readonly emFactory: () => EntityManager;
  readonly eventBus: EventBus;
  /** The platform's Command Bus: every write of this module runs through it (issues #905, #2474). */
  readonly commandBus: CommandBus;
  readonly requireAdmin: RequireAdminFactory;
  readonly requireCustomer: (req: FastifyRequest, reply: unknown) => Promise<void>;
  readonly settingsReadPort: ReturnsModuleOptions['settingsService'];
  /**
   * How this composition names the calling customer, for the customer-facing RMA
   * routes. It asserts a customer session and nothing more — a return is
   * submitted by an account with or without an Organization, which is why this is
   * `customerAccountIdResolver` and not `customerContextResolver`.
   */
  readonly customerAccountIdResolver: ReturnsModuleOptions['resolveCustomerAccountId'];
  /** How this composition names the acting admin; root-shaped, like the above. */
  readonly adminContextResolver: (req: FastifyRequest) => { adminUserId: string };
  /**
   * `transactional_emails`' late-bound sender, read per send. It answers
   * `undefined` until that module announces it, which is later than this module
   * composes — the reason it is an accessor rather than the sender itself.
   */
  readonly transactionalEmailSenderAccessor: () => TransactionalEmailSender | undefined;
  /** The factory returns a bare plugin, not a `{ plugin, handle }` pair. */
  readonly returns: ReturnType<typeof returnsModule>;
  // --- Notifications (`specs/180-off-platform-complaints/` research R-2) ---
  readonly processRunsWorkers: boolean;
  readonly moduleQueueRedis: Redis | undefined;
  /** The deployment's storefront, for a channel without its own **Storefront URL**. */
  readonly storefrontBaseUrl: string;
  /** Where a customer's case page lives: `<origin of the case's channel>/returns/<id>` (R-5). */
  readonly returnsStorefrontOrigin: (salesChannelId: string, language: string) => Promise<string>;
  /** The language of the messages to the person who filed a case (issue #3346). */
  readonly returnsCaseLanguage: CaseLanguageResolver;
  readonly returnsNotificationProducer: ReturnsNotificationProducer;
  readonly returnsAdminBell: AdminBell;
  readonly returnsNotificationDispatch: ReturnsNotificationDispatch;
  readonly returnsNotificationProcessor: (job: ReturnsNotificationJobLike) => Promise<unknown>;
  // --- Erasure and maintenance (180 research R-15) ---
  readonly returnsErasureService: ReturnErasureService;
  readonly returnsMaintenanceDeps: ReturnsMaintenanceJobDeps;
  /** Issue #905 — the hourly passes a consumer's withdrawal needs. */
  readonly returnsHousekeepingDeps: ReturnsHousekeepingJobDeps;
  /** Issue #905 — the refund deadlines of earlier withdrawals; issue #3887, a late payment's difference. */
  readonly returnsReimbursementDeadlines: ReimbursementDeadlines;
  // --- Guest complaints (`specs/181-guest-complaints/`) ---
  /**
   * The platform's purpose-bound seal (`cursorSeal`, owner ruling of 2026-11-16, research
   * R-5), named by its shape: this module never imports the platform's composition
   * subpath (`check:platform-surface`).
   */
  readonly cursorSeal: GuestLinkSeal;
  readonly returnsGuestLinks: GuestLinks;
  readonly returnsGuestAvailability: GuestAvailability;
  readonly returnsGuestVerificationService: GuestVerificationService;
  readonly returnsGuestDataErasure: GuestDataErasure;
}

/**
 * Hand one notification job to the queue after the write it announces committed
 * (`specs/180-off-platform-complaints/` research R-2). A failure to enqueue is
 * logged and goes no further: the action it follows has already been answered
 * (FR-A50). This is the accepted loss window R-2 states. So is a job a
 * composition without queues does not take.
 */
function enqueueAfterCommit(
  ctx: ModuleContext,
  producer: () => ReturnsNotificationProducer,
): (job: ReturnsNotificationJob) => Promise<void> {
  return async (job) => {
    try {
      if (!(await producer().enqueue(job))) {
        ctx.log.warn({ kind: job.kind }, '[returns] a notification was not sent: this process has no queue connection');
      }
    } catch (error) {
      ctx.log.warn(
        { kind: job.kind, error: error instanceof Error ? error.message : String(error) },
        '[returns] a notification job could not be enqueued',
      );
    }
  };
}

export function registerModule(ctx: ModuleContext): void {
  ctx.di.register({
    returns: ctx
      .asFunction(({ emFactory, eventBus, commandBus }: ReturnsCradle) => {
        const cradle = (): ReturnsCradle => ctx.cradle<ReturnsCradle>();
        /**
         * The customer notification, built here rather than handed in (T143c).
         *
         * It is this module's own class, and a root that constructs its own
         * class builds it slightly differently in each root — which is what
         * happened: the two spellings differed in the mailer they passed and in
         * nothing that made the difference visible. The mailer is resolved per
         * send, so a composition that contributes one later (the harness does)
         * is not a race, and the sender accessor stays late-bound because
         * `transactional_emails` announces it after this module composes.
         *
         * T118c — its two remaining inputs are this module's own now. The
         * address comes from `customer_accounts`' published record and the
         * language from the case's channel; both were `returnsBridge` closures a
         * root wrote twice, and both live in `services/notification-context.ts`
         * so the mapping and its fallbacks are testable with nothing composed.
         */
        const notifier = new ReturnEmailNotifier(
          lazyPort<EmailMailerPort>(ctx, 'emailMailer'),
          createCustomerEmailResolver(
            lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
          ),
          {
            getTransactionalEmailSender: () => cradle().transactionalEmailSenderAccessor(),
            resolveLanguage: (rc) => cradle().returnsCaseLanguage(rc),
            // `specs/181-guest-complaints/` FR-044 — the guest twins carry the case's
            // current link, re-derived at send time.
            guestTrackingUrl: async (rc, trackingVersion, language) =>
              trackingUrlOf(
                await cradle().returnsStorefrontOrigin(rc.salesChannelId, language),
                cradle().returnsGuestLinks.trackingToken(rc.id, trackingVersion),
              ),
            // Issue #3777 — where the goods go back to, read when the e-mail is sent.
            returnAddress: createReturnAddressReader(
              lazyPort<ReturnsModuleOptions['settingsService']>(ctx, 'settingsReadPort'),
              (message, context) => ctx.log.warn(context, message),
            ),
          },
        );
        return returnsModule({
          emFactory,
          eventBus,
          log: ctx.log,
          settingsService: lazyPort<ReturnsModuleOptions['settingsService']>(
            ctx,
            'settingsReadPort',
          ),
          requireAdmin: deferRequireAdmin(() => cradle().requireAdmin),
          requireCustomer: (req, reply) => cradle().requireCustomer(req, reply),
          resolveCustomerAccountId: (req) => cradle().customerAccountIdResolver(req),
          resolveAdminUserId: (req) => cradle().adminContextResolver(req).adminUserId,
          // The four settlement adapters, resolved here since T118c. Each was a
          // forwarder a composition root built onto the owning module's port and
          // handed over as a `returnsBridge` member, which meant the edge into
          // `payments`, `invoices` and `credit_limits` appeared in no manifest:
          // a root's resolution is nobody's declared dependency, so an operator
          // switching one of the three off was told nothing about what stops.
          // The `lazyPort` proxy resolves per call, so the gate still answers at
          // the settlement it is about rather than at composition.
          orderContext: lazyPort<OrderReturnContextPort>(ctx, 'orderReturnContextPort'),
          goods: {
            isPresent: () => effectiveState.isPresent('shipments'),
            shipments: lazyPort<ShipmentReadPort>(ctx, 'shipmentReadPort'),
          },
          orderPaymentLock: lazyPort<OrderPaymentStatusLockPort>(ctx, 'orderPaymentStatusLockPort'),
          orderAmountDue: lazyPort<OrderAmountDueReadPort>(ctx, 'orderAmountDueReadPort'),
          // Issue #3887 — the day a late payment was received, while `payments` is present.
          paymentRecords: () => (effectiveState.isPresent('payments') ? lazyPort<PaymentReadPort>(ctx, 'paymentReadPort') : null),
          // `specs/170-organization-roles/` OR-11 (research R-41). `orders`'
          // customer-scoped reader judges the order a return is started from,
          // and `organizations`' permission port the two `returns` codes. Both
          // are `lazyPort` proxies resolved per call, never captured.
          orderReadPort: lazyPort<OrderReadPort>(ctx, 'orderReadPort'),
          organizationPermissions: lazyPort<OrganizationPermissionPort>(ctx, 'organizationPermissionPort'),
          // Issue #905 — whether a return is a consumer withdrawal turns on the
          // Organization being personal, and so does whether a withdrawal refunds
          // the delivery and the surcharge (issue #876); `organizations` is a
          // binding dependency and `nonDeactivatable`.
          organizationDetails: lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
          withdrawalReadiness: {
            returnable: lazyPort<CatalogReturnableReadPort>(ctx, 'catalogReturnableReadPort'),
            personalOrganizations: lazyPort<PersonalOrganizationReadPort>(ctx, 'personalOrganizationReadPort'),
          },
          commandBus,
          paymentRefund: lazyPort<PaymentRefundPort>(ctx, 'paymentRefundPort'),
          refundMethods: new RefundMethodConsent({
            isPresent: (moduleId) => effectiveState.isPresent(moduleId),
            methods: lazyPort<PaymentMethodReadPort>(ctx, 'paymentMethodReadPort'),
            routes: lazyPort<PaymentRefundRouteReadPort>(ctx, 'paymentRefundRouteReadPort'),
          }),
          correctiveInvoice: lazyPort<CorrectiveInvoicePort>(ctx, 'correctiveInvoicePort'),
          creditTopup: lazyPort<CreditTopupPort>(ctx, 'creditTopupPort'),
          // Issue #2903 — what an unfinished settlement left behind, each
          // owner asked only while it is present (`degrades-without`).
          attempts: new SettlementAttempts({
            isPresent: (moduleId) => effectiveState.isPresent(moduleId),
            isOff: (moduleId) => {
              const state = effectiveState.presence(moduleId);
              return state !== undefined && state.platformState !== 'not-installed' && !effectiveState.isPresent(moduleId);
            },
            refundRecords: lazyPort<PaymentRefundRecordReadPort>(ctx, 'paymentRefundRecordReadPort'),
            creditTopups: lazyPort<CreditTopupReadPort>(ctx, 'creditTopupReadPort'),
            issuedCorrections: lazyPort<IssuedCorrectionReadPort>(ctx, 'issuedCorrectionReadPort'),
          }),
          closedCaseRefund: {
            paymentsPresent: () => effectiveState.isPresent('payments'),
            refundRecords: lazyPort<PaymentRefundRecordReadPort>(ctx, 'paymentRefundRecordReadPort'),
            adminUsers: lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort'),
          },
          // Issue #2754 — whether the order still waits for its first VAT invoice,
          // through `invoices`' published reader; asked only while that owner is present.
          awaitingFirstInvoice: createAwaitingFirstInvoiceReader({
            isPresent: () => effectiveState.isPresent('invoices'),
            invoices: lazyPort<InvoiceReadPort>(ctx, 'invoiceReadPort'),
          }),
          // Issues #2787, #2819 — who issued the order's VAT invoice: after one
          // the platform issued, every settlement with money has its
          // correction; asked only while `invoices` is present.
          vatInvoiceIssuer: createVatInvoiceIssuerReader({
            isPresent: () => effectiveState.isPresent('invoices'),
            invoices: lazyPort<InvoiceReadPort>(ctx, 'invoiceReadPort'),
          }),
          // Issue #2787 — when the first VAT invoice was issued, for the operator's
          // correction; read only where `invoices` is asked to correct anything.
          firstInvoice: createFirstInvoiceReader({ invoices: lazyPort<InvoiceReadPort>(ctx, 'invoiceReadPort') }),
          // Issue #2787 (PR 3) — the debit note damages are documented by;
          // asked only while `invoices` is present (`degrades-without`).
          debitNote: lazyPort<DebitNotePort>(ctx, 'debitNotePort'),
          debitNoteAvailable: () => effectiveState.isPresent('invoices'),
          notifier,
          // `specs/180-off-platform-complaints/` research R-2: filing, a notifying
          // comment and a transition into a marked status each enqueue a job.
          enqueueNotification: enqueueAfterCommit(ctx, () => cradle().returnsNotificationProducer),
          // Issue #905 — the operator sends a withdrawal's acknowledgement through the retry's own send.
          acknowledgements: {
            sendNow: (returnCaseId) => cradle().returnsNotificationDispatch.sendAcknowledgementNow(returnCaseId),
            text: (returnCaseId) => cradle().returnsNotificationDispatch.acknowledgementText(returnCaseId),
          },
          adminUsers: lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort'),
          customers: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
          refundDetails: refundDetailsAsked({
            isPresent: () => effectiveState.isPresent('payments'),
            routes: lazyPort<PaymentRefundRouteReadPort>(ctx, 'paymentRefundRouteReadPort'),
            log: ctx.log,
          }),
          // 180 phase B — a no-order line's product (R-17) and the attachments' bytes
          // (R-12). Both owners are non-deactivatable.
          catalog: lazyPort<CatalogProductAvailabilityPort>(ctx, 'catalogProductAvailabilityPort'),
          objectStorage: lazyPort<ObjectStoragePort>(ctx, 'objectStoragePort'),
          // 180 D-11 — the confirmation e-mail's state, from its owner (a binding dependency).
          emailState: lazyPort<TransactionalEmailStatePort>(ctx, 'transactionalEmailStatePort'),
          // `specs/181-guest-complaints/` — the guest routes, registered with the rest.
          // Resolved when the plugin runs, which is after every registration below.
          guest: {
            links: cradle().returnsGuestLinks,
            availability: cradle().returnsGuestAvailability,
            verifications: cradle().returnsGuestVerificationService,
            erasure: cradle().returnsGuestDataErasure,
          },
          // The CSV export's wording, from this module's own bundle in the
          // request's language, any enabled one (`_i18n`, non-deactivatable;
          // issue #2557).
          translate: (key, language) =>
            lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService').translate(
              'returns',
              key,
              messageLanguageOf(language),
            ),
        });
      })
      .singleton(),
  });

  ctx.routes(async (app) => {
    await ctx.cradle<ReturnsCradle>().returns(app);
  });

  // --- Notifications (`specs/180-off-platform-complaints/` research R-2 – R-5) -----
  // The four e-mails and the bell, sent from the `returns-notifications` queue. The
  // producer is built on the host's queue connection (none on the shared test
  // server, which enqueues nothing); the dispatch is the worker's body, and the
  // processor is it inside the system scope — what the worker runs, and what a test
  // drives. Modelled on `forms`' notifications.
  ctx.di.register({
    returnsStorefrontOrigin: ctx
      .asFunction(({ storefrontBaseUrl, emFactory }: ReturnsCradle) => {
        const settings = lazyPort<ReturnsModuleOptions['settingsService']>(ctx, 'settingsReadPort');
        return createLanguageStorefrontAddress(
          emFactory,
          createStorefrontAddressResolver(
            (salesChannelId) => settings.get('sales_channels.storefront_url', salesChannelId, z.string()),
            storefrontBaseUrl,
          ),
        );
      })
      .singleton(),
    returnsCaseLanguage: ctx
      .asFunction(({ emFactory }: ReturnsCradle) =>
        createCaseLanguageResolver({
          emFactory,
          orders: lazyPort<OrderReadPort>(ctx, 'orderReadPort'),
          orderLanguage: lazyPort<OrderEmailLanguagePort>(ctx, 'orderEmailLanguagePort'),
          accounts: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
        }),
      )
      .singleton(),
    returnsNotificationProducer: ctx
      .asFunction(({ moduleQueueRedis }: ReturnsCradle) => createReturnsNotificationProducer(moduleQueueRedis))
      .singleton(),
    returnsAdminBell: ctx
      .asFunction(() =>
        createAdminBell({
          // `degrades-without` (R-3): asked first, never caught as a refusal.
          isPresent: () => effectiveState.isPresent('admin_notifications'),
          adminUsers: lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort'),
          permissions: lazyPort<PermissionReadPort>(ctx, 'permissionService'),
          notifications: lazyPort<AdminNotificationRecordPort>(ctx, 'adminNotificationRecordPort'),
          // 181 FR-051 — a guest case's bell reaches only unrestricted administrators;
          // `organizations` is a binding dependency and `nonDeactivatable`.
          tenantScope: lazyPort<AdminTenantScopePort>(ctx, 'adminTenantScopePort'),
        }),
      )
      .singleton(),
    returnsNotificationDispatch: ctx
      .asFunction(({ emFactory, returnsAdminBell, returnsStorefrontOrigin, returnsCaseLanguage, returnsGuestLinks }: ReturnsCradle) => {
        const settings = lazyPort<ReturnsModuleOptions['settingsService']>(ctx, 'settingsReadPort');
        return new ReturnsNotificationDispatch({
          isPresent: () => effectiveState.isPresent('returns'),
          store: createNotificationStore(emFactory),
          sender: () => ctx.cradle<ReturnsCradle>().transactionalEmailSenderAccessor(),
          customers: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
          organizations: lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
          language: createChannelLanguageResolver(emFactory),
          filerLanguage: returnsCaseLanguage,
          // The zone the storefront shows the same date in, not `returns.time_zone`.
          timeZone: createChannelTimeZoneResolver(settings),
          // Issue #905 — what the storefront shows for the order: counted now, in `returns.time_zone`.
          withdrawalPeriodEnd: async (orderId) => {
            const order = await lazyPort<OrderReturnContextPort>(ctx, 'orderReturnContextPort').getReturnContext(orderId);
            if (!order) return null;
            const timeZone = await createReturnsTimeZoneResolver(settings)(order.salesChannelId);
            const { endsAt } = withdrawalPeriod(withdrawalPeriodAnchor(order), { timeZone, freeReturnDays: 0 });
            return endsAt === null ? null : { endsAt, timeZone };
          },
          newCaseRecipients: createNewCaseRecipientResolver({ settings }),
          bell: returnsAdminBell,
          // Issue #3513 — `invoices` is asked first, never caught as a refusal (`degrades-without`).
          debitNoteEmail: createDebitNoteEmail({
            debitNote: lazyPort<DebitNotePort>(ctx, 'debitNotePort'),
            available: () => effectiveState.isPresent('invoices'),
            log: (message, context) => ctx.log.warn(context, message),
            orderContext: lazyPort<OrderReturnContextPort>(ctx, 'orderReturnContextPort'),
            scope: new ReturnCaseScope(lazyPort<OrganizationPermissionPort>(ctx, 'organizationPermissionPort')),
          }),
          guestLinks: returnsGuestLinks,
          // 181 FR-050 — "{name} (guest)" in the e-mail's language, any enabled
          // one (issue #2605); a language that is not enabled reads English.
          translate: (key, language, params) =>
            lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService').translate(
              'returns',
              key,
              messageLanguageOf(language),
              params,
            ),
          // Issue #2457 — the kind label in any enabled language; `messages.ts`
          // reduces the e-mail's language before it asks.
          bundle: (key, language) =>
            lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService').translate('returns', key, language),
          storefrontOrigin: returnsStorefrontOrigin,
          shopContact: createShopContactReader(settings),
          // Issue #3777 — where the goods go back to, read when the acknowledgement is sent.
          returnAddress: createReturnAddressReader(settings, (message, context) => ctx.log.warn(context, message)),
          adminBaseUrl: configuredAdminBaseUrl(),
          log: (message, context) => ctx.log.warn(context, message),
        });
      })
      .singleton(),
    returnsNotificationProcessor: ctx
      .asFunction(({ returnsNotificationDispatch }: ReturnsCradle) =>
        returnsNotificationProcessor(returnsNotificationDispatch),
      )
      .singleton(),
  });

  // Every filed case asks for its notifications (`specs/180-off-platform-complaints/`
  // T060, research R-2): `return_case.created.v1` is dispatched by the bus after the
  // `return_case.create` Command commits — a refused filing emits nothing. A failure to
  // enqueue is logged and never reaches the customer, whose answer was already written.
  // `ctx.subscribe` stops it with the module.
  ctx.subscribe(RETURN_CASE_CREATED_EVENT, (payload) =>
    enqueueAfterCommit(ctx, () => ctx.cradle<ReturnsCradle>().returnsNotificationProducer)({
      kind: 'case_submitted',
      returnCaseId: (payload as ReturnCaseCreatedEventV1).returnCaseId,
    }),
  );

  // The consumer: attached where `app.log` exists and through `ctx.worker`, which
  // stops it with the module and puts back a job taken while it is off. Built only
  // where the host says this process consumes queues and offers a connection.
  ctx.routes(async (app) => {
    const cradle = ctx.cradle<ReturnsCradle>();
    app.addHook('onClose', () => cradle.returnsNotificationProducer.close());
    startReturnsNotifications({
      dispatch: cradle.returnsNotificationDispatch,
      processRunsWorkers: cradle.processRunsWorkers,
      moduleQueueRedis: cradle.moduleQueueRedis,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
    });
  });
  // --- end of Notifications -----------------------------------------------------------

  // --- Erasure and the maintenance clock (`specs/180-off-platform-complaints/` R-15) ---
  // The anonymisation erases the cases' personal data at once; the daily
  // `returns-maintenance` tick deletes unclaimed uploads and catches an anonymisation
  // missed while the module was off. Both stop with the module (`ctx.subscribe`,
  // `ctx.worker`).
  // `specs/189-command-middleware/` D-296.13 — the kernel's grant for the erasure this module's
  // manifest lists in `erasureActions`, closed over by the erasure service below and never
  // registered in the container: the bus runs `return_case.erase_personal_data` only with it.
  const erasure = ctx.erasureGrant(RETURNS_ERASE_PERSONAL_DATA_ACTION);
  // Issue #3915 — the daily tick runs both while the module is on, the platform's daily job while it is off.
  const erasurePasses = [
    ctx.erasurePass({
      id: 'cases',
      scopeReason: RETURNS_ERASURE_SCOPE_REASON,
      ports: ['emailDeliveryErasurePort', 'storedObjectErasurePort'],
      hasWork: () => ctx.cradle<ReturnsCradle>().returnsErasureService.hasCases(),
      accounts: (page) => ctx.cradle<ReturnsCradle>().returnsErasureService.accounts(page),
      erase: (customerAccountId, run) =>
        ctx.cradle<ReturnsCradle>().returnsErasureService.eraseCases(customerAccountId, {
          // Neither owner can be uninstalled under this module: it depends on both.
          emailDeliveries: run.port<EmailDeliveryErasurePort>('emailDeliveryErasurePort')!,
          files: run.port<StoredObjectErasurePort>('storedObjectErasurePort')!,
        }),
    }),
    // Issue #3419 — why an operator stated the outcome of a refund, kept by `payments`.
    ctx.erasurePass({
      id: 'refund-reasons',
      scopeReason: RETURNS_REFUND_REASONS_SCOPE_REASON,
      // It lists only accounts whose cases were erased already, so a missing record widens nothing.
      erasesAccountsWithoutRecord: true,
      ports: ['paymentStatementReasonErasurePort'],
      hasWork: () => ctx.cradle<ReturnsCradle>().returnsErasureService.hasErasedCases(),
      accounts: (page) =>
        ctx
          .cradle<ReturnsCradle>()
          .returnsErasureService.accountsWithStatedReasons(page, page.port<PaymentStatementReasonErasurePort>('paymentStatementReasonErasurePort') ?? null),
      erase: async (customerAccountId, run) => {
        const refundReasons = run.port<PaymentStatementReasonErasurePort>('paymentStatementReasonErasurePort');
        if (refundReasons) await ctx.cradle<ReturnsCradle>().returnsErasureService.eraseRefundReasons(customerAccountId, refundReasons);
      },
    }),
  ];
  // The same for the guest-data erasure (FR-070 – FR-073), closed over by `returnsGuestDataErasure`.
  const guestDataErasure = ctx.erasureGrant(RETURNS_GUEST_DATA_ERASE_ACTION);
  ctx.di.register({
    returnsErasureService: ctx
      .asFunction(
        ({ emFactory, commandBus }: ReturnsCradle) =>
          new ReturnErasureService({
            emFactory,
            commandBus,
            erasure,
            log: ctx.log,
            ports: () => ({
              emailDeliveries: lazyPort<EmailDeliveryErasurePort>(ctx, 'emailDeliveryErasurePort'),
              files: ownFilesIn(lazyPort<ObjectStoragePort>(ctx, 'objectStoragePort')),
              refundReasons: effectiveState.isPresent('payments')
                ? lazyPort<PaymentStatementReasonErasurePort>(ctx, 'paymentStatementReasonErasurePort')
                : null,
            }),
          }),
      )
      .singleton(),
    returnsMaintenanceDeps: ctx
      .asFunction(
        ({ returnsErasureService, returnsGuestDataErasure }: ReturnsCradle): ReturnsMaintenanceJobDeps => ({
          isPresent: () => effectiveState.isPresent('returns'),
          uploads: {
            scopeReason: RETURNS_UPLOAD_SWEEP_SCOPE_REASON,
            hasWork: async () => true,
            run: (now) => returnsErasureService.sweepExpiredUploads(now),
          },
          erasures: erasurePasses,
          // `specs/181-guest-complaints/` research R-9 — after the account erasures.
          guestRetention: {
            scopeReason: RETURNS_GUEST_RETENTION_SCOPE_REASON,
            hasWork: () => returnsGuestDataErasure.hasDueCases(),
            run: (now) => returnsGuestDataErasure.sweep(now),
          },
          guestVerifications: {
            scopeReason: RETURNS_GUEST_VERIFICATION_PURGE_SCOPE_REASON,
            hasWork: async () => true,
            run: (now) => returnsGuestDataErasure.purgeVerifications(now),
          },
          log: ctx.log,
        }),
      )
      .singleton(),
    // Issue #905 — the hourly passes: acknowledgements that did not go out, then the refund deadlines of
    // consumers who withdrew: earlier cases first, then the bell.
    returnsReimbursementDeadlines: ctx
      .asFunction(({ emFactory, commandBus }: ReturnsCradle) => {
        const settings = lazyPort<ReturnsModuleOptions['settingsService']>(ctx, 'settingsReadPort');
        return new ReimbursementDeadlines({
          emFactory,
          commandBus,
          graph: new ReturnStatusGraphService(emFactory, commandBus),
          resolveTimeZone: createReturnsTimeZoneResolver(settings),
          orderContext: lazyPort<OrderReturnContextPort>(ctx, 'orderReturnContextPort'),
          log: ctx.log,
          organizationDetails: lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
          resolveFreeReturnDays: createFreeReturnDaysResolver(settings),
          orderAmountDue: lazyPort<OrderAmountDueReadPort>(ctx, 'orderAmountDueReadPort'),
          payments: () => (effectiveState.isPresent('payments') ? lazyPort<PaymentReadPort>(ctx, 'paymentReadPort') : null),
        });
      })
      .singleton(),
    returnsHousekeepingDeps: ctx
      .asFunction(({ emFactory, commandBus, returnsAdminBell, returnsNotificationDispatch, returnsReimbursementDeadlines: deadlines }: ReturnsCradle): ReturnsHousekeepingJobDeps => {
        const acknowledgements = new WithdrawalAcknowledgementService({
          emFactory,
          acknowledge: (returnCaseId) => returnsNotificationDispatch.sendAcknowledgementNow(returnCaseId),
          bell: returnsAdminBell,
          log: ctx.log,
        });
        const settings = lazyPort<ReturnsModuleOptions['settingsService']>(ctx, 'settingsReadPort');
        const shared = {
          emFactory,
          graph: new ReturnStatusGraphService(emFactory, commandBus),
          resolveTimeZone: createReturnsTimeZoneResolver(settings),
          orderContext: lazyPort<OrderReturnContextPort>(ctx, 'orderReturnContextPort'),
          log: ctx.log,
        };
        const refundAccounts = new ReturnRefundAccountService({ emFactory, commandBus, graphService: shared.graph, bell: returnsAdminBell });
        const bell = new ReimbursementBell({
          ...shared,
          isPresent: () => effectiveState.isPresent('admin_notifications'),
          adminUsers: lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort'),
          permissions: lazyPort<PermissionReadPort>(ctx, 'permissionService'),
          notifications: lazyPort<AdminNotificationRecordPort<EntityManager>>(ctx, 'adminNotificationRecordPort'),
        });
        return {
          isPresent: () => effectiveState.isPresent('returns'),
          passes: [
            {
              scopeReason: RETURNS_ACKNOWLEDGEMENT_SCOPE_REASON,
              hasWork: (now) => acknowledgements.hasUnsent(now),
              run: (now) => acknowledgements.resend(now),
            },
            { scopeReason: REIMBURSEMENT_DEADLINES_SCOPE_REASON, hasWork: (now) => deadlines.hasWork(now), run: (now) => deadlines.run(now) },
            { scopeReason: REIMBURSEMENT_BELL_SCOPE_REASON, hasWork: (now) => bell.hasDue(now), run: (now) => bell.run(now) },
            {
              scopeReason: RETURNS_REFUND_ACCOUNT_SCOPE_REASON,
              hasWork: (now) => refundAccounts.hasExpired(now),
              run: (now) => refundAccounts.clearExpired(now, ctx.log),
            },
          ],
          log: ctx.log,
        };
      })
      .singleton(),
  });

  // Issue #3887 — a payment received after a withdrawal was settled with nothing paid out (#3757) may
  // leave a difference owed: its deadline runs from that day, so it is judged at once, and then every
  // hour until its return is recorded. `payments` announces it after the payment committed; a failure
  // is logged and goes no further, and the case page judges the difference as it is now.
  ctx.subscribe('payment.received.v1', async (payload) => {
    const { orderId } = payload as { orderId?: unknown };
    if (typeof orderId !== 'string') return;
    try {
      await withSystemScope(REIMBURSEMENT_DEADLINES_SCOPE_REASON, () => ctx.cradle<ReturnsCradle>().returnsReimbursementDeadlines.judgeOrder(orderId));
    } catch (error) {
      rethrowIfModuleDisabled(error);
      ctx.log.warn(
        { orderId, error: error instanceof Error ? error.message : String(error) },
        'returns: a late payment could not be judged for a difference owed to a consumer',
      );
    }
  });

  ctx.subscribe(CUSTOMER_ACCOUNT_ANONYMIZED_EVENT, async (payload) => {
    const { customerAccountId } = payload as CustomerAccountAnonymizedEventV1;
    await ctx.cradle<ReturnsCradle>().returnsErasureService.eraseForAccount(customerAccountId);
  });

  ctx.routes(async (app) => {
    const cradle = ctx.cradle<ReturnsCradle>();
    const clock = {
      processRunsWorkers: cradle.processRunsWorkers,
      moduleQueueRedis: cradle.moduleQueueRedis,
      attach: (worker: Parameters<ReturnsClockInput['attach']>[0]) => ctx.worker(worker, { logger: app.log }),
      onClose: (close: () => Promise<void>) => void app.addHook('onClose', close),
    };
    await startReturnsMaintenance({ ...clock, deps: cradle.returnsMaintenanceDeps });
    await startReturnsHousekeeping(clock, cradle.returnsHousekeepingDeps);
  });
  // --- end of Erasure and maintenance --------------------------------------------------

  // --- Guest complaints (`specs/181-guest-complaints/`) ----------------------------------
  // The guest's sealed links, the effective setting of a channel, and the e-mail
  // verification that opens a guest session. The guest routes are registered through
  // `ctx.routes`, so they are absent while the module is off (FR-080); the verification
  // e-mail rides the existing `returns-notifications` worker.
  ctx.di.register({
    returnsGuestLinks: ctx.asFunction(({ cursorSeal }: ReturnsCradle) => createGuestLinks(cursorSeal)).singleton(),
    returnsGuestAvailability: ctx
      .asFunction(() =>
        createGuestAvailability(lazyPort<ReturnsModuleOptions['settingsService']>(ctx, 'settingsReadPort')),
      )
      .singleton(),
    returnsGuestVerificationService: ctx
      .asFunction(
        ({ emFactory, returnsGuestLinks }: ReturnsCradle) =>
          new GuestVerificationService({
            emFactory,
            links: returnsGuestLinks,
            enqueue: enqueueAfterCommit(ctx, () => ctx.cradle<ReturnsCradle>().returnsNotificationProducer),
          }),
      )
      .singleton(),
    // FR-070 – FR-073 — erasure on request (A5) and after the retention period (the sweep).
    returnsGuestDataErasure: ctx
      .asFunction(
        ({ emFactory, commandBus }: ReturnsCradle) =>
          new GuestDataErasure({
            emFactory,
            commandBus,
            storage: lazyPort<ObjectStoragePort>(ctx, 'objectStoragePort'),
            retentionDays: createGuestRetentionReader(
              lazyPort<ReturnsModuleOptions['settingsService']>(ctx, 'settingsReadPort'),
            ),
            erasure: guestDataErasure,
          }),
      )
      .singleton(),
  });
  // The guest routes (G1 – G10) are registered by the `returns` plugin with the rest of
  // the module's routes, because filing and tracking need its case services.
  // --- end of Guest complaints ---------------------------------------------------------

  /**
   * What an order's settled return cases refunded (issue #428), for the invoice
   * that states what was paid for the order: a refund an operator transferred
   * by hand, or a credit-limit top-up, never passes through `payments`.
   */
  ctx.di.providePort<ReturnRefundReadPort>(
    'returnRefundReadPort',
    ctx
      .asFunction(
        ({ emFactory }: ReturnsCradle) =>
          new ReturnRefundReadService(
            emFactory,
            // Issue #2787 — a legacy outcome waits for the first VAT invoice while
            // there is none; asked only while `invoices` is present.
            createAwaitingFirstInvoiceReader({
              isPresent: () => effectiveState.isPresent('invoices'),
              invoices: lazyPort<InvoiceReadPort>(ctx, 'invoiceReadPort'),
            }),
          ),
      )
      .singleton(),
  );

  // Issue #905 — where a consumer withdraws from an order, for `orders`' confirmation e-mail.
  ctx.di.providePort<WithdrawalFunctionReadPort>(
    'withdrawalFunctionReadPort',
    ctx
      .asFunction(
        ({ returnsStorefrontOrigin }: ReturnsCradle) =>
          new WithdrawalFunctionReadService({
            orderContext: lazyPort<OrderReturnContextPort>(ctx, 'orderReturnContextPort'),
            organizationDetails: lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
            storefrontOrigin: returnsStorefrontOrigin,
          }),
      )
      .singleton(),
  );

  /** Issue #2903 — whether a settlement of an order was started and not finished; `invoices` asks before the first VAT invoice. */
  ctx.di.providePort<UnfinishedSettlementReadPort>(
    'unfinishedSettlementReadPort',
    ctx
      .asFunction(
        ({ emFactory }: ReturnsCradle) =>
          new UnfinishedSettlementReadService(emFactory),
      )
      .singleton(),
  );

  /**
   * Issue #2754 — the return case aggregate's write port: the corrections the
   * order's complaints wait for, issued straight after the order's first VAT
   * invoice by `invoices`, which calls it inside the order's returns lock.
   */
  ctx.di.providePort<ReturnCaseCommandPort>(
    'returnCaseCommandPort',
    ctx
      .asFunction(
        ({ emFactory, commandBus }: ReturnsCradle) =>
          new ReturnCorrectiveInvoiceService({
            emFactory,
            commandBus,
            correctiveInvoice: lazyPort<CorrectiveInvoicePort>(ctx, 'correctiveInvoicePort'),
            // The days a correction names are calendar days in the shop's
            // `returns.time_zone`, as the settlement names them.
            resolveTimeZone: createReturnsTimeZoneResolver(
              lazyPort<ReturnsModuleOptions['settingsService']>(ctx, 'settingsReadPort'),
            ),
            // Issue #2787 — the ordered quantities and the line ceiling's facts,
            // and when the first VAT invoice was issued.
            orderContext: lazyPort<OrderReturnContextPort>(ctx, 'orderReturnContextPort'),
            firstInvoice: createFirstInvoiceReader({ invoices: lazyPort<InvoiceReadPort>(ctx, 'invoiceReadPort') }),
          }),
      )
      .singleton(),
  );

  /** Issue #2700 — the files whose attachment rows a demo reset has deleted, removed after its commit. */
  ctx.di.providePort<ReturnStoredFilePort>(
    'returnStoredFilePort',
    ctx
      .asFunction(
        ({ emFactory }: ReturnsCradle) =>
          new ReturnStoredFileService(emFactory, lazyPort<ObjectStoragePort>(ctx, 'objectStoragePort')),
      )
      .singleton(),
  );

  /**
   * The default subject and content for the transactional emails this
   * module declares in its manifest (T143a).
   *
   * These were fourteen `emailDefaultsRegistry.register(...)` calls in
   * `composition.ts`, each importing a template constant out of the module that
   * owns it — a root reaching into seven modules to hand their own content to
   * an eighth. Each module registers its own now.
   *
   * `ctx.onBoot` rather than a registration: the registry is *read* once, by
   * `transactional_emails`' boot reconciler inside its plugin body. Boot hooks
   * run during composition and plugin bodies only when the Fastify app is
   * built, so this always lands first — by construction, not by ordering luck.
   */
  ctx.onBoot(async () => {
    const defaults = lazyPort<EmailDefaultsRegistryPort>(ctx, 'emailDefaultsPort');
    defaults.register('return_authorized', RETURN_AUTHORIZED_DEFAULT, 'returns');
    defaults.register('return_rejected', RETURN_REJECTED_DEFAULT, 'returns');
    defaults.register('return_new_case', RETURN_NEW_CASE_DEFAULT, 'returns');
    defaults.register('return_submitted', RETURN_SUBMITTED_DEFAULT, 'returns');
    defaults.register('return_withdrawal_acknowledgement', RETURN_WITHDRAWAL_ACKNOWLEDGEMENT_DEFAULT, 'returns');
    defaults.register('return_withdrawal_cancelled', RETURN_WITHDRAWAL_CANCELLED_DEFAULT, 'returns');
    defaults.register('return_comment_added', RETURN_COMMENT_ADDED_DEFAULT, 'returns');
    defaults.register('return_status_entered', RETURN_STATUS_ENTERED_DEFAULT, 'returns');
    defaults.register('return_settled', RETURN_SETTLED_DEFAULT, 'returns');
    defaults.register('return_guest_settled', RETURN_GUEST_SETTLED_DEFAULT, 'returns');
    defaults.register('return_guest_verification', RETURN_GUEST_VERIFICATION_DEFAULT, 'returns');
    defaults.register('return_guest_submitted', RETURN_GUEST_SUBMITTED_DEFAULT, 'returns');
    defaults.register('return_guest_comment_added', RETURN_GUEST_COMMENT_ADDED_DEFAULT, 'returns');
    defaults.register('return_guest_status_entered', RETURN_GUEST_STATUS_ENTERED_DEFAULT, 'returns');
    defaults.register('return_guest_authorized', RETURN_GUEST_AUTHORIZED_DEFAULT, 'returns');
    defaults.register('return_guest_rejected', RETURN_GUEST_REJECTED_DEFAULT, 'returns');
    defaults.register('return_guest_link_reissued', RETURN_GUEST_LINK_REISSUED_DEFAULT, 'returns');
  });

  /**
   * `returns.time_zone` must be a zone the runtime knows (issue #905) — a
   * **contribution** into `settings`' validator registry, which filters
   * contributors by presence when it is read, so the hook carries no probe.
   */
  ctx.onBoot(() => {
    const validators = lazyPort<SettingWriteValidatorRegistryPort>(ctx, 'settingWriteValidatorRegistry');
    validators.register(createReturnsTimeZoneValidator());
    // Issue #3777 — a return address that is no address is refused when it is saved, naming the field.
    validators.register(createReturnAddressValidator());
  });
  /**
   * `specs/192-organization-merge/` T050 — this module's part of an
   * Organization merge: the loser's return cases, attachments and withdrawal
   * statements move to the survivor in the `records` phase, through
   * `return_case.merge_reassign`. Registration only; the platform's runner calls it.
   */
  ctx.merge.participate(
    'organization',
    RETURNS_MERGE_PARTICIPATION_KEY,
    new ReturnsOrganizationMergeParticipant({
      emFactory: () => ctx.cradle<ReturnsCradle>().emFactory(),
      commandBus: () => ctx.cradle<ReturnsCradle>().commandBus,
    }),
  );
}

/**
 * The module's persisted entity classes, on the `./backend` subpath, as one
 * array and **no named class export** (D-168).
 *
 * This is the shape the platform reads when the package is *installed*: the
 * boot-time loader (`src/packages/package-runtime.ts`, `exported['entities']`)
 * and the static declaration reader (`scripts/lib/package-declarations.ts`),
 * which is the third source of `check:module-boundary`'s `table→owner` map and
 * the package pass of `check-entity-tenant-classification`. A missing array is
 * answered with `[]` — zero entities registered, no error anywhere.
 */
export const entities = [
  Refund,
  ReturnCaseAttachment,
  ReturnCaseClause,
  ReturnCaseComment,
  ReturnCaseItem,
  ReturnCase,
  ReturnDeliveryMethod,
  ReturnGuestVerification,
  ReturnListSavedView,
  ReturnReason,
  ReturnShipment,
  ReturnStatusTransition,
  ReturnStatus,
  ReturnWithdrawalStatement,
];
