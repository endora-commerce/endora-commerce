import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  AdminSearchProviderRegistryPort,
  AdminNotificationRecordPort,
  AdminTenantScopePort,
  AdminUserReadPort,
  AssetReadPort,
  AssetReferenceRegistryPort,
  AssetsLibraryPort,
  AuditReferenceRegistryPort,
  AuthSessionReadPort,
  SettingNoticeRegistryPort,
  ProjectCommandPort,
  CatalogProductReadPort,
  CustomerAccountReadPort,
  CustomFieldCarryPort,
  CustomFieldCarryReceiverPort,
  CustomFieldDefinitionReadPort,
  CustomFieldListFilterPort,
  CustomFieldValuePort,
  EmailDefaultsRegistryPort,
  OpportunityCommandPort,
  OpportunityReadPort,
  OrderListPort,
  OrderReadPort,
  OrderCommandPort,
  OrganizationDetailsPort,
  PersonalOrganizationCheckPort,
  AdminNotificationErasurePort,
  QuoteRequestReadPort,
  ReportingTimeZonePort,
  PermissionReadPort,
  SalesChannelAttributionRegistryPort,
  SalesRepAssignmentPort,
  SettingsAdminPort,
  ProjectReadPort,
  TaskReadPort,
  TransactionalEmailSender,
} from '@endora-commerce/contracts';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import {
  CRM_WEBHOOK_EVENT_TYPES,
  CUSTOMER_ACCOUNT_ANONYMIZED_EVENT,
  PROJECTS_EVENTS,
  RFQ_ASSIGNED_EVENT,
  RFQ_PARTIES_CHANGED_EVENT,
  RFQ_RESUBMITTED_EVENT,
  type AdminI18nTranslatePort,
  type CustomerAccountAnonymizedEventV1,
  type LanguageReadPort,
  type WebhookEventRegistryPort,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { EventBus } from '@endora-commerce/platform/events';
import type { Redis } from 'ioredis';
import {
  effectiveState,
  enterSystemScope,
  lazyEntityExtensionReads,
  lazyPort,
  rethrowIfModuleDisabled,
  type EntityExtensionReads,
  type ModuleContext,
  type AuditPort,
  type AuditRedactionPort,
  type RequireAdminFactory,
  type SchemaExtensionReads,
  type SettingsReadPort,
  type ErasurePassRun,
} from '@endora-commerce/platform/kernel';
import { createOpportunityAdminSearchProvider } from './admin-search-provider.js';
import { opportunityFieldSetRegistration } from './forms/opportunity-field-set.js';
import { EVENT_REMINDER_DEFAULT, EVENT_REMINDER_EMAIL_CODE } from './email-templates/event-reminder-defaults.js';
import { registerCrmAnalyticsRoutes } from './routes/routes.analytics.js';
import { registerCrmAssignmentRoutes } from './routes/routes.assignment.js';
import { registerCrmAttachmentUploadRoutes } from './routes/routes.attachment-upload.js';
import { registerCrmAttachmentRoutes } from './routes/routes.attachments.js';
import { registerCrmBoardRoutes } from './routes/routes.board.js';
import { registerCrmCommentRoutes } from './routes/routes.comments.js';
import { registerCrmDocumentRoutes } from './routes/routes.documents.js';
import { registerCrmDocumentLookupRoutes } from './routes/routes.document-lookups.js';
import { registerCrmEventRoutes } from './routes/routes.events.js';
import { registerCrmHistoryRoutes } from './routes/routes.history.js';
import { registerCrmLinkRoutes } from './routes/routes.links.js';
import { registerCrmLookupRoutes } from './routes/routes.lookups.js';
import { registerCrmOpportunityRoutes } from './routes/routes.opportunities.js';
import { registerCrmTagRoutes } from './routes/routes.tags.js';
import { registerCrmListViewRoutes } from './routes/routes.list-views.js';
import { registerCrmTransitionRoutes } from './routes/routes.transitions.js';
import { registerCrmWorkflowRoutes } from './routes/routes.workflow.js';
import { registerCrmQuoteLedRoutes } from './routes/routes.quote-led.js';
import { AnalyticsService } from './services/analytics-service.js';
import { reportingTimeZoneOf } from './services/reporting-time-zone.js';
import { BoardCardFieldService } from './services/board-card-field-service.js';
import { BoardService } from './services/board-service.js';
import { CalendarService } from './services/calendar-service.js';
import { registerCrmAssetReferences } from './services/crm-asset-references.js';
import { registerCrmAuditReferences } from './services/crm-audit-references.js';
import { CrmDocumentLookupService } from './services/crm-document-lookup-service.js';
import { CrmLookupService } from './services/crm-lookup-service.js';
import { createAdminReach } from './services/admin-reach.js';
import {
  createOwnerReadCheck,
  createOwnerReadChecks,
  CRM_READ_PERMISSION,
  type OwnerReadChecks,
} from './services/owner-read-permissions.js';
import { createCrmNotifier, type CrmNotifier } from './services/crm-notifier.js';
import { createMayOpenQuotes, createOpportunityLinkTargets, type ActiveQuotesOf } from './services/opportunity-link-target.js';
import { createCrmQuoteRequests, type CrmQuoteRequests } from './services/crm-quote-requests.js';
import { createCrmProjects, type CrmProjects } from './services/crm-projects.js';
import { createCrmTasks, type CrmTasks } from './services/crm-tasks.js';
import { createCarryIntoDocument } from './services/opportunity-document-carry.js';
import { DocumentOpportunityService } from './services/document-opportunity-service.js';
import { createEventReminderEmail } from './services/event-reminder-email.js';
import { EventReminderService } from './services/event-reminder-service.js';
import { OpportunityAssignmentService } from './services/opportunity-assignment-service.js';
import { OpportunityAttachmentService } from './services/opportunity-attachment-service.js';
import { OpportunityAttachmentUploadService } from './services/opportunity-attachment-upload-service.js';
import { OpportunityAutoCreateService } from './services/opportunity-auto-create-service.js';
import { MentionService } from './services/mention-service.js';
import { OpportunityCommandService } from './services/opportunity-command-port.js';
import { OpportunityCommentService } from './services/opportunity-comment-service.js';
import { OpportunityEventService } from './services/opportunity-event-service.js';
import { OpportunityHistoryService } from './services/opportunity-history-service.js';
import { OpportunityLinkService } from './services/opportunity-link-service.js';
import { OpportunityOriginLinkService, readEventOrigin } from './services/opportunity-origin-link-service.js';
import { OpportunityReadPortService } from './services/opportunity-read-port.js';
import { OpportunityService } from './services/opportunity-service.js';
import { OpportunityTransitionGuardRegistry } from './services/opportunity-transition-guard-registry.js';
import { QuoteTriggerRegistry } from './services/quote-trigger-registry.js';
import { createQuoteLedAutoCreateNotice } from './domain/quote-led-mode.js';
import { QuoteLedPairingService } from './services/quote-led-pairing-service.js';
import { createCrmProjectLinks, followQuoteProject, type CrmProjectLinks } from './services/crm-project-links.js';
import { QuoteLedReconcileService } from './services/quote-led-reconcile-service.js';
import { QuoteLedSweepService } from './services/quote-led-sweep-service.js';
import { quoteLedSystem } from './services/quote-led-system.js';
import { quoteLedSweepTick, startQuoteLedSweep } from './workers/quote-led-sweep-worker.js';

/** `specs/209-quote-led-crm/` — the quote-led services. */
interface QuoteLedCradle {
  readonly crmQuoteLedPairingService: QuoteLedPairingService;
  readonly crmProjectLinks: CrmProjectLinks;
  readonly crmQuoteLedSweepService: QuoteLedSweepService;
  readonly crmQuoteLedSweepTick: () => Promise<void>;
  readonly crmQuoteLedSweepProbe: QuoteLedSweepProbe;
  readonly crmQuoteTriggerService: QuoteTriggerService;
  readonly crmQuoteLedSeedService: QuoteLedSeedService;
  readonly crmQuoteLedReconcileService: QuoteLedReconcileService;
}
import { OpportunityTransitionService } from './services/opportunity-transition-service.js';
import { QuoteTriggerService } from './services/quote-trigger-service.js';
import { QuoteLedGuard, QuoteLedQuotes } from './services/quote-led-guard.js';
import { QuoteLedSeedService } from './services/quote-led-seed-service.js';
import { QuoteLedSweepProbe } from './services/quote-led-sweep-probe.js';
import { CRM_SETTING_CODES } from '../manifest.js';
import { isQuoteLedMode } from './domain/quote-led-mode.js';
import { areQuotesNarrowed } from './domain/quote-visibility-setting.js';
import type { QuoteEventKind } from './domain/quote-triggers.js';
import { OpportunityValueService } from './services/opportunity-value-service.js';
import { ReferenceService } from './services/reference-service.js';
import {
  OrderStatusPropagationService,
  type OrderStatusChange,
} from './services/order-status-propagation-service.js';
import { registerOpportunitySalesChannelAttributions } from './services/sales-channel-attributions.js';
import { TagService } from './services/tag-service.js';
import { OpportunityListViewService } from './services/opportunity-list-view-service.js';
import { WorkflowConfigService } from './services/workflow-config-service.js';
import { WorkflowReadService } from './services/workflow-read-service.js';
import { eventReminderTick, startEventReminders } from './workers/event-reminder-worker.js';
import { opportunityStallTick, startOpportunityStalls } from './workers/opportunity-stall-worker.js';
import { OpportunityStallService } from './services/opportunity-stall-service.js';
import {
  createValueRecalculationProducer,
  startValueRecalculation,
  type ValueRecalculationProducer,
} from './workers/value-recalculation-worker.js';
import { CRM_MERGE_PARTICIPATION_KEY, CrmOpportunityMergeParticipant } from './merge/organization-merge-participant.js';
import { CRM_PROJECT_MERGE_PARTICIPATION_KEY, CrmProjectReferenceMergeParticipant } from './merge/project-merge-participant.js';
import { CRM_ERASE_DECLINE_REASONS_ACTION } from './commands/erase-decline-reasons.command.js';
import { CRM_ERASE_PERSONAL_TEXTS_ACTION } from './commands/erase-personal-opportunity-texts.command.js';
import {
  OPPORTUNITY_TEXT_ERASURE_REASON,
  OpportunityTextErasureService,
  type OpportunityTextErasurePorts,
} from './services/opportunity-text-erasure-service.js';
import { startOpportunityTextErasure } from './workers/opportunity-text-erasure-worker.js';
import { CrmOpportunity } from './entities/crm-opportunity.entity.js';
import { CrmOpportunityAttachment } from './entities/crm-opportunity-attachment.entity.js';
import { CrmOpportunityValueChange } from './entities/crm-opportunity-value-change.entity.js';
import { CrmOpportunityComment } from './entities/crm-opportunity-comment.entity.js';
import { CrmOpportunityEvent } from './entities/crm-opportunity-event.entity.js';
import { CrmMessageReadBaseline } from './entities/crm-message-read-baseline.entity.js';
import { CrmOpportunityMessageRead } from './entities/crm-opportunity-message-read.entity.js';
import { CrmOpportunityLink } from './entities/crm-opportunity-link.entity.js';
import { CrmOpportunityReference } from './entities/crm-opportunity-reference.entity.js';
import { CrmOpportunityStall } from './entities/crm-opportunity-stall.entity.js';
import { OpportunityStallMarks } from './services/opportunity-stall-marks.js';
import { CrmOpportunityStatus } from './entities/crm-opportunity-status.entity.js';
import { CrmOpportunityStatusHistory } from './entities/crm-opportunity-status-history.entity.js';
import { CrmOpportunityStatusTransition } from './entities/crm-opportunity-status-transition.entity.js';
import { CrmOpportunityTag } from './entities/crm-opportunity-tag.entity.js';
import { CrmOrderStatusMapping } from './entities/crm-order-status-mapping.entity.js';
import { CrmStatusPropagation } from './entities/crm-status-propagation.entity.js';
import { CrmTag } from './entities/crm-tag.entity.js';
import { CrmOpportunityListSavedView } from './entities/crm-opportunity-list-saved-view.entity.js';
import { CrmValueCountingStatus } from './entities/crm-value-counting-status.entity.js';
import { CrmQuoteOpportunity } from './entities/crm-quote-opportunity.entity.js';
import { CrmQuoteTriggerMapping } from './entities/crm-quote-trigger-mapping.entity.js';
import { CrmQuoteTriggerOutcome } from './entities/crm-quote-trigger-outcome.entity.js';
import { CrmSeedMark } from './entities/crm-seed-mark.entity.js';

/**
 * `crm` — composed by the kernel container.
 *
 * **One file, deliberately.** The plan drew one `compose/<area>.ts` per area,
 * each handed this `ModuleContext`. `check:port-dependencies` reads a module's
 * registrations from the file that exports `registerModule` and from no other:
 * a `ctx.di.register` in a helper file is reported as a name no module
 * registers, and a `ctx.di.providePort` there would not read as a gated port at
 * all — which is the fail-open direction. So every registration, route,
 * subscriber, worker and boot hook of this module is written in this file, one
 * section per area, and a story adds a section rather than a file
 * (`specs/143-crm-sales-opportunities/research.md`, Implementation notes N-6).
 *
 * The cross-module names are declared structurally, here, per section.
 */

/** What this module reads from the container: the platform's services and its own. */
interface CrmCradle {
  readonly emFactory: () => EntityManager;
  readonly commandBus: CommandBus;
  readonly eventBus: EventBus;
  readonly requireAdmin: RequireAdminFactory;
  readonly crmWorkflowReadService: WorkflowReadService;
  readonly crmWorkflowConfigService: WorkflowConfigService;
  readonly crmOpportunityService: OpportunityService;
  readonly crmNotifier: CrmNotifier;
  readonly crmTagService: TagService;
  readonly crmOpportunityCommentService: OpportunityCommentService;
  readonly crmOpportunityAttachmentService: OpportunityAttachmentService;
  readonly crmOpportunityAssignmentService: OpportunityAssignmentService;
  readonly crmOpportunityLinkService: OpportunityLinkService;
  readonly crmOrderStatusPropagationService: OrderStatusPropagationService;
  readonly crmOpportunityTransitionService: OpportunityTransitionService;
  readonly opportunityTransitionGuardRegistry: OpportunityTransitionGuardRegistry;
  readonly crmOwnerReadChecks: OwnerReadChecks;
  readonly crmMentionService: MentionService;
  /**
   * `specs/193-admin-form-extensions/` D-300.1 — the platform's admin-read
   * attachment, registered by the composition root; read at the point of use.
   */
  readonly schemaExtensionReads: SchemaExtensionReads;
}

/** What the removal of texts after an anonymisation reads (issue #3914). */
interface TextErasureCradle extends CrmCradle, ValueCradle {
  readonly auditRedactionService: AuditRedactionPort;
  readonly crmOpportunityTextErasure: OpportunityTextErasureService;
}

export function registerModule(ctx: ModuleContext): void {
  // `specs/209-quote-led-crm/` research R-02 — the mode, read per use. The quote-led subscribers
  // ask it before they open a system scope, so a mode-off install records no scope per event.
  const quoteLedModeOn = (): Promise<boolean> => isQuoteLedMode(lazyPort<SettingsReadPort>(ctx, 'settingsReadPort'));
  // `specs/209-quote-led-crm/` research R-10 — the operator acts quote-led mode refuses, asked by
  // the services' operator methods (the routes and `opportunityCommandPort` alike).
  const crmQuotePort = lazyPort<QuoteRequestReadPort>(ctx, 'quoteRequestReadPort');
  const crmQuoteLedGuard = new QuoteLedGuard(
    lazyPort<SettingsReadPort>(ctx, 'settingsReadPort'),
    () => effectiveState.isPresent('quote_requests'),
  );
  // `specs/222-quote-request-visibility/` FR-014 — off, crm asks nothing more about quotes than before.
  const crmQuotesNarrowed = (): Promise<boolean> => areQuotesNarrowed(lazyPort<SettingsReadPort>(ctx, 'settingsReadPort'));
  const crmQuoteLedQuotes = new QuoteLedQuotes({
    guard: crmQuoteLedGuard,
    quotesNarrowed: crmQuotesNarrowed,
    mayOpenQuotes: (adminUserId) =>
      createMayOpenQuotes(lazyPort<PermissionReadPort>(ctx, 'permissionService'))(adminUserId),
    visibleQuoteIds: async (ids) => new Set((await crmQuotePort.findByIds([...ids])).map((quote) => quote.id)),
  });
  // `specs/209-quote-led-crm/` research R-13 — where a link to an Opportunity leads, for a recipient.
  const crmVisibleQuotesOf: ActiveQuotesOf = (opportunityIds) =>
    crmQuoteLedQuotes.visibleQuotesOf(ctx.cradle<{ emFactory: () => EntityManager }>().emFactory(), opportunityIds);
  const crmPermissionsOf = lazyPort<PermissionReadPort>(ctx, 'permissionService');
  const crmOpportunityLinkTarget = createOpportunityLinkTargets({
    // For a recipient, so not narrowed to whoever caused the message; `quoteVisibleTo` asks for them.
    activeQuotes: (opportunityIds) =>
      crmQuoteLedGuard.activeQuotesOf(ctx.cradle<{ emFactory: () => EntityManager }>().emFactory(), opportunityIds),
    permissions: crmPermissionsOf,
    quoteVisibleTo: async (adminUserId, quoteRequestId) =>
      !(await crmQuotesNarrowed()) ||
      withSystemScopeActingFor(adminUserId, "crm: whether a message's recipient sees the quote", async () =>
        (await crmQuotePort.findById(quoteRequestId)) !== null,
      ),
  });
  // `analytics`' reporting time zone, or UTC while it is off (`degrades-without`, #474) — one
  // reader for the analytics figures, overdue and the list's date filters
  // (`specs/224-crm-stalled-opportunities/` FR-004, FR-035).
  const crmReportingTimeZone = reportingTimeZoneOf({
    present: () => effectiveState.isPresent('analytics'),
    port: lazyPort<ReportingTimeZonePort>(ctx, 'reportingTimeZonePort'),
  });
  // `specs/224-crm-stalled-opportunities/` FR-030 – FR-033 — the stalled and overdue marks and
  // filters of the list and the board, from the one definition.
  const crmStallMarks = new OpportunityStallMarks({
    reportingTimeZone: crmReportingTimeZone,
    quoteLedOn: () => crmQuoteLedGuard.modeOn(),
  });
  // --- What another module owns (research N-R3, N-R13) ----------------------
  // A linked Order or Quote Request, and a mentioned Order or Product, are
  // their owners' data: each is rendered only for a caller who holds the code
  // its owner reads it with. One answer for every service that renders one,
  // over `admin_roles`' permission port — lazily, per call.
  ctx.di.register({
    crmOwnerReadChecks: ctx
      .asFunction(() => createOwnerReadChecks(lazyPort<PermissionReadPort>(ctx, 'permissionService')))
      .singleton(),
  });

  // --- Workflow ----------------------------------------------------------
  // Reading the configured workflow, and changing it. Every change is a
  // Command and re-validates the whole workflow before it commits.
  ctx.di.register({
    crmWorkflowReadService: ctx
      .asFunction(({ emFactory }: CrmCradle) => new WorkflowReadService(emFactory))
      .singleton(),
    crmWorkflowConfigService: ctx
      .asFunction(
        ({ commandBus, crmWorkflowReadService, crmValueRecalculationProducer }: CrmCradle & ValueCradle) =>
          new WorkflowConfigService(commandBus, crmWorkflowReadService, () =>
            // After the configuration's commit: a queue that cannot be reached
            // must not answer 500 for a set that was saved. It is logged, and
            // the figures follow whatever next asks for them.
            crmValueRecalculationProducer.enqueue().catch((error: unknown) => {
              ctx.log.warn(
                { error: error instanceof Error ? error.message : String(error) },
                'crm: the recalculation of computed values could not be scheduled',
              );
              return false;
            }),
            crmQuoteLedGuard,
          ),
      )
      .singleton(),
  });

  // --- Links ---------------------------------------------------------------
  // The documents linked to an Opportunity. `orders`' read port is the
  // integrity check for a link and the source of what a link renders; it is
  // resolved lazily, per call, and never captured in this singleton.
  ctx.di.register({
    crmOpportunityLinkService: ctx
      .asFunction(
        ({
          emFactory,
          commandBus,
          crmQuoteRequests,
          crmOpportunityValueService,
          crmOwnerReadChecks,
        }: CrmCradle & ValueCradle) =>
          new OpportunityLinkService({
            quoteLed: crmQuoteLedGuard,
            emFactory,
            commandBus,
            orders: lazyPort<OrderReadPort>(ctx, 'orderReadPort'),
            quoteRequests: crmQuoteRequests,
            quotesNarrowed: crmQuotesNarrowed,
            linksChanged: (opportunityId) => crmOpportunityValueService.recalculate(opportunityId),
            mayRead: crmOwnerReadChecks,
            // Feature 162 — an Order joining from its Quote Request carries its
            // values into the Opportunity's empty fields.
            customFieldCarry: lazyPort<CustomFieldCarryPort>(ctx, 'customFieldCarryPort'),
            warn: (fields, message) => ctx.log.warn(fields, message),
          }),
      )
      .singleton(),
  });

  // --- Transitions ---------------------------------------------------------
  // The guard registry is a **contribution seam**: other modules push a guard
  // into it from a contribution-only boot hook, so it is registered ungated
  // (`ctx.di.register`, never `providePort`) — a boot hook that resolved a
  // gated port would stop the backend from starting whenever this module was
  // switched off. Nothing reads it while the module is off: the only reader is
  // the transition service, reached through this module's gated routes.
  //
  // Enumeration policy: a guard whose owner module is not effectively present
  // is skipped at dispatch. `effectiveState` is the kernel's one answer to
  // "is this module present", on both axes.
  ctx.di.register({
    opportunityTransitionGuardRegistry: ctx
      .asFunction(
        () => new OpportunityTransitionGuardRegistry((moduleId) => effectiveState.isPresent(moduleId)),
      )
      .singleton(),
    // `specs/209-quote-led-crm/` FR-047 — the quote triggers the trigger mapping offers: a
    // contribution seam like the guard registry, so registered ungated. A trigger whose owner is
    // not effectively present is not listed.
    quoteTriggerRegistry: ctx
      .asFunction(() => new QuoteTriggerRegistry((moduleId) => effectiveState.isPresent(moduleId)))
      .singleton(),
    // Forward propagation: what an Opportunity's transition asks of its linked
    // Orders, through `orders`' own transition port — after the Opportunity's
    // commit, never inside it.
    crmOrderStatusPropagationService: ctx
      .asFunction(
        ({ emFactory, commandBus, crmOwnerReadChecks }: CrmCradle) =>
          new OrderStatusPropagationService({
            emFactory,
            commandBus,
            orderTransitions: lazyPort<OrderCommandPort>(ctx, 'orderCommandPort'),
            orders: lazyPort<OrderReadPort>(ctx, 'orderReadPort'),
            canReadOrders: crmOwnerReadChecks.orders,
          }),
      )
      .singleton(),
    crmOpportunityTransitionService: ctx
      .asFunction(
        ({
          emFactory,
          commandBus,
          eventBus,
          crmWorkflowReadService,
          opportunityTransitionGuardRegistry,
          crmOrderStatusPropagationService,
        }: CrmCradle) =>
          new OpportunityTransitionService({
            quoteLed: crmQuoteLedGuard,
            emFactory,
            commandBus,
            events: eventBus,
            workflowRead: crmWorkflowReadService,
            guards: opportunityTransitionGuardRegistry,
            propagation: crmOrderStatusPropagationService,
          }),
      )
      .singleton(),
  });

  // --- Reverse mapping -----------------------------------------------------
  // An Order's status moves its Opportunity. `order.status_changed.v1` is the
  // coarse event every Order status change emits, whoever caused it — the
  // operator, a payment, a shipment, or this module's own forward direction,
  // whose echo the handler recognises and drops.
  //
  // `ctx.subscribe`, so the handler does not run while the module is off; a
  // change made meanwhile is not replayed. There is no request behind an
  // event, so the work starts a system scope of its own and the service
  // constrains by the Organization the event names.
  //
  // **One handler, and the value first** (research N-S2). The same event is
  // what a computed value follows, and a status that both counts and closes
  // the Opportunity must be counted before the close is announced:
  // `crm.opportunity.closed.v1` carries the value, and an outbound webhook
  // sends it whole. Two subscribers ran in registration order, which had the
  // announcement leave before the figure it names was written. The move runs
  // from a `finally`, so a recalculation that fails does not cost the
  // Opportunity its move — as when the two were handlers of their own.
  ctx.subscribe('order.status_changed.v1', async (payload) => {
    const orderId = readEventId(payload, 'orderId');
    if (!orderId) return;
    try {
      await enterSystemScope('crm: value follows an order status', () =>
        ctx.cradle<ValueCradle>().crmOpportunityValueService.recalculateForDocument('order', orderId),
      );
    } finally {
      const change = readOrderStatusChange(payload);
      if (change) {
        await enterSystemScope('crm: order status follows', async () => {
          const cradle = ctx.cradle<CrmCradle>();
          await cradle.crmOrderStatusPropagationService.onOrderStatusChanged(
            change,
            (opportunityId, to, causeOrderId) =>
              cradle.crmOpportunityTransitionService.apply(
                opportunityId,
                to,
                { actor: { kind: 'system' }, cause: 'order_status', causeOrderId },
                quoteLedSystem,
              ),
          );
        });
      }
    }
  });

  // --- Assignment ------------------------------------------------------------
  // Who holds an Opportunity. The Sales Reps of an Organization are
  // `organizations`' relation and the administrators are `admin_users`'; both
  // are read through their ports, lazily.
  //
  // The bell is `admin_notifications`', which an operator may switch off. This
  // module degrades without it (the manifest's `degrades-without` edge): the
  // notifier decides that module's presence before it asks, so an assignment
  // succeeds either way and nothing here catches a refusal.
  ctx.di.register({
    crmNotifier: ctx
      .asFunction(() =>
        createCrmNotifier(
          lazyPort<AdminNotificationRecordPort<EntityManager>>(ctx, 'adminNotificationRecordPort'),
          undefined,
          crmOpportunityLinkTarget,
        ),
      )
      .singleton(),
    // Who a text may mention, and telling them (User Story 18): active
    // administrators holding `crm:read` who may reach the Organization, through
    // `admin_users`', `admin_roles`' and `organizations`' ports and this bell.
    crmMentionService: ctx
      .asFunction(
        ({ crmNotifier }: CrmCradle) =>
          new MentionService({
            adminUsers: lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort'),
            permissions: lazyPort<PermissionReadPort>(ctx, 'permissionService'),
            notifier: crmNotifier,
            canReach: createAdminReach(lazyPort<AdminTenantScopePort>(ctx, 'adminTenantScopePort')),
          }),
      )
      .singleton(),
    crmOpportunityAssignmentService: ctx
      .asFunction(
        ({ emFactory, commandBus, crmNotifier }: CrmCradle) =>
          new OpportunityAssignmentService({
            quoteLed: crmQuoteLedGuard,
            emFactory,
            commandBus,
            salesReps: lazyPort<SalesRepAssignmentPort>(ctx, 'organizationSalesRepScopePort'),
            adminUsers: lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort'),
            notifier: crmNotifier,
            canReach: createAdminReach(lazyPort<AdminTenantScopePort>(ctx, 'adminTenantScopePort')),
          }),
      )
      .singleton(),
  });

  // --- Notes and messages ------------------------------------------------------
  // Internal to administrators: nothing outside this module's admin routes
  // reads them. A message tells the people in the conversation through the
  // same notifier an assignment uses, so it is stored whether or not the bell
  // is switched on.
  ctx.di.register({
    crmOpportunityCommentService: ctx
      .asFunction(
        ({
          emFactory,
          commandBus,
          crmNotifier,
          crmReferenceService,
          crmMentionService,
        }: CrmCradle & ReferencesCradle) =>
          new OpportunityCommentService({
            emFactory,
            commandBus,
            adminUsers: lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort'),
            notifier: crmNotifier,
            references: crmReferenceService,
            canReach: createAdminReach(lazyPort<AdminTenantScopePort>(ctx, 'adminTenantScopePort')),
            mentions: crmMentionService,
            // Issue #2005 — a note's values; the owner is non-deactivatable.
            customFields: lazyPort<CustomFieldValuePort>(ctx, 'customFieldValueService'),
          }),
      )
      .singleton(),
  });

  // --- Attachments -------------------------------------------------------------
  // The bytes are the media library's; an attachment is a link to one of its
  // files. Name, type and size come through `assetReadPort`, and the download
  // link through `assetsLibraryPort` — resolved here because the library's own
  // admin API asks for the library's permissions.
  ctx.di.register({
    crmOpportunityAttachmentService: ctx
      .asFunction(
        ({ emFactory, commandBus }: CrmCradle) =>
          new OpportunityAttachmentService({
            emFactory,
            commandBus,
            assets: lazyPort<AssetReadPort>(ctx, 'assetReadPort'),
            assetsLibrary: lazyPort<AssetsLibraryPort>(ctx, 'assetsLibraryPort'),
            adminUsers: lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort'),
          }),
      )
      .singleton(),
  });

  /**
   * The asset-reference scanner — a **contribution** hook.
   *
   * It pushes an inert descriptor into `assetReferenceRegistry`, an ungated
   * registry `assets_library` owns, and carries no presence probe: the
   * attachments survive a deactivation, so a scanner registered only while the
   * module is on would let an operator delete a file that comes back as a
   * broken attachment when the module is switched on again. Off is
   * non-destructive and reversible (Constitution XVII); the registry honours
   * an absent contributor for exactly this reason.
   */
  //
  // The descriptor is also **reader-restricted** (`specs/166-asset-reference-visibility/`
  // FR-002, R-15): the library shows a file only to a reader who may see a
  // record using it, and asks this module which Opportunities the caller
  // reaches. It asks only while CRM is present — the library decides that, not
  // this hook — and the permission read is a lazy port, resolved per call.
  ctx.onBoot(() => {
    registerCrmAssetReferences(
      lazyPort<AssetReferenceRegistryPort>(ctx, 'assetReferenceRegistry'),
      ctx.cradle<CrmCradle>().emFactory,
      {
        mayReadOpportunities: createOwnerReadCheck(
          lazyPort<PermissionReadPort>(ctx, 'permissionService'),
          CRM_READ_PERMISSION,
        ),
      },
    );
  });

  // --- Tags ------------------------------------------------------------------
  // The tag list is platform configuration. What a tag is on is a child of an
  // Opportunity and is written by the Opportunity service, under its parent.
  ctx.di.register({
    crmTagService: ctx
      .asFunction(({ emFactory, commandBus }: CrmCradle) => new TagService({ emFactory, commandBus }))
      .singleton(),
  });

  // `specs/193-admin-form-extensions/` WP-E4 (FR-041, FR-081) — every write of
  // the opportunity field set, so a deployment's tightened field rule binds the
  // admin forms, the inline edits, the admin API, the port and the automatic
  // creation alike.
  ctx.fieldSets([opportunityFieldSetRegistration]);

  // --- Opportunities -------------------------------------------------------
  // Create, list, read, edit, delete. The Organization, the contact person and
  // the assignee are read through their owners' ports.
  ctx.di.register({
    crmOpportunityService: ctx
      .asFunction(
        ({
          emFactory,
          commandBus,
          crmWorkflowReadService,
          crmOpportunityLinkService,
          crmOrderStatusPropagationService,
          crmOpportunityAssignmentService,
          crmTagService,
          crmOpportunityValueService,
          crmReferenceService,
          crmMentionService,
        }: CrmCradle & ValueCradle & ReferencesCradle) =>
          new OpportunityService({
            quoteLedQuotes: crmQuoteLedQuotes,
            quoteLed: crmQuoteLedGuard,
            stallMarks: crmStallMarks,
            emFactory,
            commandBus,
            workflowRead: crmWorkflowReadService,
            organizations: lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
            customerAccounts: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
            adminUsers: lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort'),
            assignment: crmOpportunityAssignmentService,
            tags: crmTagService,
            links: (opportunityId) => crmOpportunityLinkService.list(opportunityId),
            unresolvedPropagations: (opportunityId) =>
              crmOrderStatusPropagationService.listUnresolved(opportunityId),
            // --- Custom fields (User Story 15) ------------------------------
            // `custom_fields` validates and projects; the Opportunity's own
            // Commands write. The owner is non-deactivatable, so this is a
            // plain binding edge with no off state to degrade into.
            customFields: lazyPort<CustomFieldValuePort>(ctx, 'customFieldValueService'),
            // Feature 157 — the list's custom-field filters.
            customFieldListFilter: lazyPort<CustomFieldListFilterPort>(ctx, 'customFieldListFilterPort'),
            // Feature 162 — a document's values carried into the Opportunity created for it.
            customFieldCarry: lazyPort<CustomFieldCarryPort>(ctx, 'customFieldCarryPort'),
            warn: (fields, message) => ctx.log.warn(fields, message),
            // --- end of Custom fields ----------------------------------------
            recalculateValue: (opportunityId) => crmOpportunityValueService.recalculate(opportunityId),
            liveFigure: (opportunity) => crmOpportunityValueService.liveFigure(opportunity),
            references: crmReferenceService,
            mentions: crmMentionService,
            cardFields: () => ctx.cradle<BoardCardCradle>().crmBoardCardFieldService.selected(),
            // The count the Events tab's label carries (User Story 21) — on the
            // detail alone, so the list and the board ask nothing more.
            upcomingEventCount: (opportunityId) =>
              ctx.cradle<EventsCradle>().crmOpportunityEventService.upcomingCount(opportunityId),
            // What the other tabs' labels carry — each count asked of the
            // service that owns the rows, resolved per call as the one above is.
            childCounts: async (opportunityId) => {
              const cradle = ctx.cradle<CrmCradle>();
              const [noteCount, attachmentCount, unreadMessageCount] = await Promise.all([
                cradle.crmOpportunityCommentService.noteCount(opportunityId),
                cradle.crmOpportunityAttachmentService.count(opportunityId),
                cradle.crmOpportunityCommentService.unreadMessageCount(opportunityId),
              ]);
              return { noteCount, attachmentCount, unreadMessageCount };
            },
          }),
      )
      .singleton(),
  });

  /**
   * The Sales Channel attribution counter — a **contribution** hook.
   *
   * It pushes an inert counter into `salesChannelAttributionRegistry`, an
   * ungated registry `sales_channels` owns, and carries no presence probe: the
   * registry honours an absent contributor on purpose, because the
   * Opportunities survive a deactivation and their foreign key is `on delete
   * restrict` — a probe here would turn a refusal naming this module into a raw
   * constraint violation, and would make switching the module back on need a
   * restart.
   */
  ctx.onBoot(() => {
    registerOpportunitySalesChannelAttributions(
      lazyPort<SalesChannelAttributionRegistryPort>(ctx, 'salesChannelAttributionRegistry'),
      ctx.cradle<CrmCradle>().emFactory,
    );
  });

  // --- Board (User Story 7) --------------------------------------------------
  // One read: a column per status, with its figures and its first cards. The
  // cards are the list's — asked per status — so the service takes the list as
  // a function and renders no Opportunity itself. Its route is registered here,
  // in a `ctx.routes` of its own, so the whole story is this one section.
  //
  // What a card shows (User Story 19) is one Setting of this module, written
  // through `settings`' audited write and resolved against `custom_fields`'
  // definitions every time it is read. Both owners are non-deactivatable.
  ctx.di.register({
    crmBoardCardFieldService: ctx
      .asFunction(
        ({ crmQuoteRequests }: CrmCradle & ValueCradle) =>
          new BoardCardFieldService({
            settings: lazyPort<SettingsReadPort>(ctx, 'settingsReadPort'),
            settingsAdmin: lazyPort<SettingsAdminPort>(ctx, 'settingsAdminService'),
            definitions: lazyPort<CustomFieldDefinitionReadPort>(ctx, 'customFieldDefinitionReadPort'),
            quoteRequestsPresent: () => crmQuoteRequests.isPresent(),
          }),
      )
      .singleton(),
  });
  ctx.di.register({
    crmBoardService: ctx
      .asFunction(
        ({
          emFactory,
          crmWorkflowReadService,
          crmOpportunityService,
          crmTagService,
          crmBoardCardFieldService,
        }: CrmCradle & BoardCardCradle) =>
          new BoardService({
            emFactory,
            workflowRead: crmWorkflowReadService,
            listOpportunities: (query, card) => crmOpportunityService.list(query, card),
            cardFields: () => crmBoardCardFieldService.selected(),
            carryingEveryTag: (tagIds) => crmTagService.carryingEvery(tagIds),
            organizations: lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
            adminUsers: lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort'),
            stallMarks: crmStallMarks,
          }),
      )
      .singleton(),
  });
  ctx.routes(async (app) => {
    const cradle = ctx.cradle<CrmCradle & BoardCardCradle & { readonly crmBoardService: BoardService }>();
    await registerCrmBoardRoutes(app, {
      boardService: cradle.crmBoardService,
      boardCardFieldService: cradle.crmBoardCardFieldService,
      requireAdmin: cradle.requireAdmin,
    });
  });
  // --- end of Board ----------------------------------------------------------

  // --- Value and Quote Requests (User Story 8) -------------------------------
  // A computed value is a stored figure this section keeps true: it is asked
  // again when a link changes (the link service), when the mode becomes
  // `computed` (the Opportunity service), when a linked document's status or
  // amount changes (the subscribers below), and — for every computed
  // Opportunity at once — when the counting configuration is saved (the queue).
  //
  // `quote_requests` is operator-switchable and this module degrades without
  // it: `crmQuoteRequests` is the one door to its read port, and every caller
  // asks `isPresent()` before it goes through.
  ctx.di.register({
    crmQuoteRequests: ctx
      .asFunction(() => createCrmQuoteRequests(lazyPort<QuoteRequestReadPort>(ctx, 'quoteRequestReadPort')))
      .singleton(),
    crmOpportunityValueService: ctx
      .asFunction(
        ({
          emFactory,
          commandBus,
          crmQuoteRequests,
          crmOwnerReadChecks,
          crmValueRecalculationProducer,
        }: CrmCradle & ValueCradle) =>
          new OpportunityValueService({
            emFactory,
            commandBus,
            orders: lazyPort<OrderReadPort>(ctx, 'orderReadPort'),
            quoteRequests: crmQuoteRequests,
            quotesNarrowed: crmQuotesNarrowed,
            mayRead: crmOwnerReadChecks,
            // A queue that cannot be reached is logged and no more: the figure
            // is derived, and whatever changes it next asks again.
            requestRecalculation: (opportunityId) =>
              crmValueRecalculationProducer.enqueueOne(opportunityId).catch((error: unknown) => {
                ctx.log.warn(
                  { opportunityId, error: error instanceof Error ? error.message : String(error) },
                  'crm: a value recalculation could not be scheduled',
                );
                return false;
              }),
          }),
      )
      .singleton(),
    // The producing side of the recalculation queue. `moduleQueueRedis` is
    // undefined in a composition that wants no queues; nothing is enqueued then.
    crmValueRecalculationProducer: ctx
      .asFunction(({ moduleQueueRedis }: ValueCradle) => createValueRecalculationProducer(moduleQueueRedis))
      .singleton(),
  });

  // `ctx.subscribe`, so none of these runs while the module is off, and a
  // change made meanwhile is not replayed. There is no request behind an
  // event: each starts a system scope, and the value service reads only what
  // hangs off the one Opportunity the document is linked to.
  //
  // An Order's status is followed by the handler of the reverse-mapping
  // section above, which recalculates before it moves the Opportunity.
  // `specs/209-quote-led-crm/` research R-06 — a quote event's triggers, in a system scope. A
  // failure is logged in full and not rethrown: the sweep's catch-up applies what it owed.
  async function quoteTrigger(kind: QuoteEventKind, quoteRequestId: string): Promise<void> {
    try {
      // Asked before the scope, as the sweep's probe does: with the mode off a quote event opens
      // no system scope, so it writes no escape-hatch audit record (review 2026-12-12).
      if (!(await quoteLedModeOn())) return;
      await enterSystemScope('crm: a quote trigger', async () => {
        const cradle = ctx.cradle<CrmCradle & ValueCradle & QuoteLedCradle>();
        await cradle.crmQuoteTriggerService.onQuoteEvent(kind, quoteRequestId, async () =>
          cradle.crmQuoteRequests.isPresent() ? cradle.crmQuoteRequests.findRecord(quoteRequestId) : null,
        );
      });
    } catch (error) {
      // `quote_requests` switched off under the read is not a trigger to catch up on.
      rethrowIfModuleDisabled(error);
      ctx.log.error({ err: error, quoteRequestId, kind }, 'crm: a quote trigger failed; the sweep catches it up');
    }
  }
  // A Quote Request approved, canceled, modified (its prices) or expired.
  // `quote_requests` emits none of these while it is off.
  for (const eventName of QUOTE_REQUEST_VALUE_EVENTS) {
    ctx.subscribe(eventName, async (payload) => {
      const quoteRequestId = readEventId(payload, 'rfqId');
      if (!quoteRequestId) return;
      try {
        await enterSystemScope('crm: value follows a quote request', () =>
          ctx.cradle<ValueCradle>().crmOpportunityValueService.recalculateForDocument(
            'quote_request',
            quoteRequestId,
          ),
        );
      } finally {
        // `specs/209-quote-led-crm/` research R-06, R-07 — the value first, then the
        // Opportunity follows its quote, then the quote's trigger, as the order-status handler
        // moves after it recalculates.
        await followQuote(quoteRequestId, 'crm: an opportunity follows its quote');
        await quoteTrigger(QUOTE_REQUEST_TRIGGER_EVENTS[eventName], quoteRequestId);
      }
    });
  }
  // `specs/209-quote-led-crm/` research R-05 — the mode switched on seeds the defaults (once).
  ctx.subscribe('settings.value_changed', async (payload) => {
    const settingCode = (payload as { settingCode?: unknown } | null)?.settingCode;
    if (settingCode !== CRM_SETTING_CODES.QUOTE_LED_MODE) return;
    try {
      await enterSystemScope('crm: quote-led defaults', () =>
        ctx.cradle<QuoteLedCradle>().crmQuoteLedSeedService.ensureSeeded(),
      );
    } catch (error) {
      ctx.log.error({ err: error }, 'crm: seeding the quote-led defaults failed; the sweep retries');
    }
  });
  // `specs/209-quote-led-crm/` FR-050 — a quote shared with its customer: the `shared` trigger.
  ctx.subscribe('rfq.shared.v1', async (payload) => {
    const quoteRequestId = readEventId(payload, 'rfqId');
    if (quoteRequestId) await quoteTrigger('shared', quoteRequestId);
  });
  // `order.created.v1` — an Order placed from a linked Quote Request joining
  // that Opportunity (FR-027) — is one branch of the placed-document
  // subscriber in the next section; the link service recalculates the value
  // once the Order has joined.

  // The consumer of the recalculation queue, attached where `app.log` exists
  // and through `ctx.worker`, which is what stops it with the module. Built
  // only where the host says this process consumes queues and offers a
  // connection; the shared test server says neither and drives the pass itself.
  ctx.routes(async (app) => {
    const cradle = ctx.cradle<CrmCradle & ValueCradle>();
    app.addHook('onClose', () => cradle.crmValueRecalculationProducer.close());
    startValueRecalculation({
      processRunsWorkers: cradle.processRunsWorkers,
      moduleQueueRedis: cradle.moduleQueueRedis,
      recalculateAll: () => cradle.crmOpportunityValueService.recalculateAll(),
      recalculateOne: (opportunityId) => cradle.crmOpportunityValueService.recalculate(opportunityId),
      log: ctx.log,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
    });
  });
  // --- end of Value and Quote Requests ---------------------------------------

  // --- Placed documents (User Story 9) -----------------------------------------
  // One subscriber per placed document, with the branches of research R-8 in
  // its service: an Order placed from a linked Quote Request joins that
  // Opportunity whatever the settings say; otherwise, with the setting on for
  // the document, an Opportunity is created for it and linked.
  //
  // `ctx.subscribe`, so nothing is created while the module is off, and nothing
  // is created afterwards for a document placed meanwhile. Each handler starts
  // a system scope and the service works on the one Organization the document
  // names.
  ctx.di.register({
    crmOpportunityAutoCreateService: ctx
      .asFunction(
        ({ eventBus, crmQuoteRequests, crmOpportunityLinkService, crmOpportunityService }: CrmCradle & ValueCradle) =>
          new OpportunityAutoCreateService({
            orders: lazyPort<OrderReadPort>(ctx, 'orderReadPort'),
            organizations: lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
            settings: lazyPort<SettingsReadPort>(ctx, 'settingsReadPort'),
            quoteRequests: crmQuoteRequests,
            links: crmOpportunityLinkService,
            createForDocument: (input, system) => crmOpportunityService.createForDocument(input, system),
            linkByOrigin: (origin, document) =>
              ctx.cradle<OriginCradle>().crmOpportunityOriginLinkService.link(origin, document),
            events: eventBus,
            // A document whose commit is still in flight is read again off the
            // bus's dispatch chain — the bus awaits each subscriber before the
            // next, and the webhook bridge is one of them. The work gets a
            // system scope of its own (the handler's ends when it returns) and
            // never rejects: there is nobody left to hear it, so a failure is
            // logged. Whether the module is still on is asked by the work
            // itself, after every pause — `stillPresent`, below.
            defer: (work) =>
              enterSystemScope('crm: a placed document, read again after its commit', async () => {
                await work();
              }).catch((error: unknown) => {
                ctx.log.warn(
                  { error: error instanceof Error ? error.message : String(error) },
                  'crm: a placed document could not be handled after its commit',
                );
              }),
            stillPresent: () => effectiveState.isPresent('crm'),
            pairing: ctx.cradle<QuoteLedCradle>().crmQuoteLedPairingService,
            projectLinks: ctx.cradle<QuoteLedCradle>().crmProjectLinks,
            warn: (fields, message) => ctx.log.warn(fields, message),
            quoteTriggers: ctx.cradle<QuoteLedCradle>().crmQuoteTriggerService,
            logError: (fields, message) => ctx.log.error(fields, message),
          }),
      )
      .singleton(),
    // `specs/209-quote-led-crm/` research R-03, R-08.
    crmQuoteLedPairingService: ctx
      .asFunction(
        ({ commandBus }: CrmCradle) =>
          new QuoteLedPairingService({ commandBus, error: (fields, message) => ctx.log.error(fields, message) }),
      )
      .singleton(),
    crmQuoteLedSweepService: ctx
      .asFunction(
        ({ commandBus }: CrmCradle) =>
          new QuoteLedSweepService({
            commandBus,
            settings: lazyPort<SettingsReadPort>(ctx, 'settingsReadPort'),
            pairing: ctx.cradle<QuoteLedCradle>().crmQuoteLedPairingService,
            retry: (quoteRequestId, organizationId) =>
              ctx
                .cradle<PlacedDocumentsCradle>()
                .crmOpportunityAutoCreateService.retryQuoteLed(quoteRequestId, organizationId),
            log: ctx.log,
          }),
      )
      .singleton(),
    // Whether a tick has anything to do, asked outside any scope (issue #120): an idle tick in
    // the mode enters no system scope. Registered, so a test asks what the consumer asks.
    crmQuoteLedSweepProbe: ctx
      .asFunction(
        ({ emFactory }: CrmCradle) =>
          new QuoteLedSweepProbe({ emFactory, settings: lazyPort<SettingsReadPort>(ctx, 'settingsReadPort') }),
      )
      .singleton(),
    // What one tick of the sweep runs — registered, so a test drives what the consumer runs.
    crmQuoteLedSweepTick: ctx
      .asFunction(() =>
        quoteLedSweepTick({
          branches: [
            // R-05 — the settings event is best-effort; the sweep seeds what it missed. Asked
            // first, so a seeded install takes no advisory lock on every tick.
            async () => {
              const seed = ctx.cradle<QuoteLedCradle>().crmQuoteLedSeedService;
              if (await seed.needsSeed()) await seed.ensureSeeded();
            },
            () => ctx.cradle<QuoteLedCradle>().crmQuoteLedSweepService.retryDue(),
            // The error text of a terminal pair is kept 90 days (data-model, security review).
            () => ctx.cradle<QuoteLedCradle>().crmQuoteLedSweepService.purgeExpiredErrors(),
            // R-07 — the safety net of follow-the-quote and the trigger catch-up.
            () => ctx.cradle<QuoteLedCradle>().crmQuoteLedReconcileService.reconcileDue(quoteLedSystem),
          ],
          isPresent: () => effectiveState.isPresent('crm'),
          log: ctx.log,
        }),
      )
      .singleton(),
    // `specs/209-quote-led-crm/` research R-05 — the defaults, seeded once.
    crmQuoteLedSeedService: ctx
      .asFunction(
        ({ commandBus, emFactory }: CrmCradle) =>
          new QuoteLedSeedService({
            commandBus,
            emFactory,
            settings: lazyPort<SettingsReadPort>(ctx, 'settingsReadPort'),
          }),
      )
      .singleton(),
    // `specs/209-quote-led-crm/` research R-06 — quote triggers onto the quote's Opportunity.
    crmQuoteTriggerService: ctx
      .asFunction(
        ({ emFactory, commandBus, crmOpportunityTransitionService }: CrmCradle) =>
          new QuoteTriggerService({
            emFactory,
            commandBus,
            settings: lazyPort<SettingsReadPort>(ctx, 'settingsReadPort'),
            transitions: crmOpportunityTransitionService,
            defaultLanguage: async () =>
              (await lazyPort<LanguageReadPort>(ctx, 'languageReadPort').getDefault())?.code ?? null,
            // Issue #2605 — the reason sentence from this module's bundle (`_i18n`, non-deactivatable).
            translate: (moduleId, key, language) =>
              lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService').translate(moduleId, key, language),
            log: ctx.log,
          }),
      )
      .singleton(),
    crmProjectLinks: ctx
      .asFunction(() =>
        createCrmProjectLinks(
          lazyPort<ProjectReadPort>(ctx, 'projectReadPort'),
          lazyPort<ProjectCommandPort>(ctx, 'projectCommandPort'),
        ),
      )
      .singleton(),
    // `specs/209-quote-led-crm/` research R-07, R-08 — a quote's Opportunity follows its quote.
    crmQuoteLedReconcileService: ctx
      .asFunction(
        ({ commandBus, emFactory }: CrmCradle) =>
          new QuoteLedReconcileService({
            commandBus,
            emFactory,
            modeOn: () => isQuoteLedMode(lazyPort<SettingsReadPort>(ctx, 'settingsReadPort')),
            quoteRequests: {
              isPresent: () => ctx.cradle<CrmCradle & ValueCradle>().crmQuoteRequests.isPresent(),
              findRecord: (id) => ctx.cradle<CrmCradle & ValueCradle>().crmQuoteRequests.findRecord(id),
              findRecords: (ids) => lazyPort<QuoteRequestReadPort>(ctx, 'quoteRequestReadPort').findByIds(ids),
            },
            afterFollow: async (pair) => {
              await followQuoteProject(ctx.cradle<QuoteLedCradle>().crmProjectLinks, pair);
            },
            catchUp: async (quote) => {
              await ctx.cradle<QuoteLedCradle>().crmQuoteTriggerService.catchUp(quote);
            },
            log: ctx.log,
          }),
      )
      .singleton(),
  });
  // `specs/209-quote-led-crm/` research R-07 (A-1, FR-017, FR-019) — a quote's parties or its
  // assignee changed: its Opportunity follows at once, in a system scope (the service reads the
  // quote's record, never the payload). Mode off: nothing. A failure is logged in full; the
  // sweep's reconcile catches it up.
  async function followQuote(quoteRequestId: string, reason: string): Promise<void> {
    try {
      // Mode off: nothing, not even a system scope (and its audit record) — asked before it.
      if (!(await quoteLedModeOn())) return;
      await enterSystemScope(reason, () =>
        ctx.cradle<QuoteLedCradle>().crmQuoteLedReconcileService.reconcile(quoteRequestId, quoteLedSystem),
      );
    } catch (error) {
      rethrowIfModuleDisabled(error);
      ctx.log.error({ err: error, quoteRequestId }, 'crm: a quote’s opportunity could not follow it; the sweep retries');
    }
  }
  for (const eventName of [RFQ_PARTIES_CHANGED_EVENT, RFQ_ASSIGNED_EVENT]) {
    ctx.subscribe(eventName, async (payload) => {
      const quoteRequestId = readEventId(payload, 'rfqId');
      if (quoteRequestId) await followQuote(quoteRequestId, 'crm: an opportunity follows its quote');
    });
  }
  // Research R-08 — a quote linked to or unlinked from a Project: its Opportunity follows.
  for (const eventName of [PROJECTS_EVENTS.RECORD_LINKED, PROJECTS_EVENTS.RECORD_UNLINKED]) {
    ctx.subscribe(eventName, async (payload) => {
      const event = payload as { recordKind?: unknown; recordId?: unknown } | null;
      if (event?.recordKind !== 'quote_request' || typeof event.recordId !== 'string') return;
      await followQuote(event.recordId, 'crm: an opportunity follows its quote’s project');
    });
  }
  ctx.subscribe('order.created.v1', async (payload) => {
    const orderId = readEventId(payload, 'orderId');
    if (!orderId) return;
    await enterSystemScope('crm: an order was placed', () =>
      ctx
        .cradle<PlacedDocumentsCradle>()
        .crmOpportunityAutoCreateService.onOrderCreated(orderId, readEventOrigin(payload)),
    );
  });
  // Emitted for a Quote Request a customer submits. `quote_requests` emits
  // nothing while it is off.
  ctx.subscribe('rfq.created.v1', async (payload) => {
    const quoteRequestId = readEventId(payload, 'rfqId');
    if (!quoteRequestId) return;
    await enterSystemScope('crm: a quote request was submitted', () =>
      ctx.cradle<PlacedDocumentsCradle>().crmOpportunityAutoCreateService.onQuoteRequestCreated(quoteRequestId),
    );
  });
  // `specs/209-quote-led-crm/` T024a — a quote submitted again is a new quote; quote-led only.
  ctx.subscribe(RFQ_RESUBMITTED_EVENT, async (payload) => {
    const quoteRequestId = readEventId(payload, 'rfqId');
    if (!quoteRequestId) return;
    // Quote-led only: with the mode off no system scope is opened (the service asks again inside).
    if (!(await quoteLedModeOn())) return;
    await enterSystemScope('crm: a quote request was submitted again', () =>
      ctx.cradle<PlacedDocumentsCradle>().crmOpportunityAutoCreateService.onQuoteRequestResubmitted(quoteRequestId),
    );
  });
  // --- end of Placed documents ---------------------------------------------------

  // --- Created from an Opportunity (User Story 10) -------------------------------
  // The create screens of `orders` and `quote_requests` hand an opaque `origin`
  // to their create requests, and the owners hand it on, unread, on
  // `order.created.v1` and `rfq.created_by_admin.v1`. An origin is a claim: the
  // service below checks it — same Organization as the document, and within
  // reach of the administrator the event names — before it links anything. It
  // is the first branch of the placed-document service above, so a document
  // created from an Opportunity never gets a second one.
  //
  // `rfq.created_by_admin.v1` is the only announcement of a Quote Request an
  // administrator creates; without an origin that holds it is handled as a
  // submitted one. `quote_requests` emits nothing while it is off.
  ctx.di.register({
    crmOpportunityOriginLinkService: ctx
      .asFunction(
        ({ emFactory, crmOpportunityLinkService, crmQuoteRequests }: CrmCradle & ValueCradle) =>
          new OpportunityOriginLinkService({
            emFactory,
            links: crmOpportunityLinkService,
            adminScope: lazyPort<AdminTenantScopePort>(ctx, 'adminTenantScopePort'),
            warn: (fields, message) => ctx.log.warn(fields, message),
            carryIntoDocument: createCarryIntoDocument({
              orders: lazyPort<CustomFieldCarryReceiverPort>(ctx, 'orderCustomFieldCarryPort'),
              quoteRequests: lazyPort<CustomFieldCarryReceiverPort>(ctx, 'quoteRequestCustomFieldCarryPort'),
              quoteRequestsPresent: () => crmQuoteRequests.isPresent(),
            }),
          }),
      )
      .singleton(),
  });
  ctx.subscribe('rfq.created_by_admin.v1', async (payload) => {
    const quoteRequestId = readEventId(payload, 'rfqId');
    if (!quoteRequestId) return;
    await enterSystemScope('crm: an administrator created a quote request', () =>
      ctx
        .cradle<PlacedDocumentsCradle>()
        .crmOpportunityAutoCreateService.onQuoteRequestCreated(
          quoteRequestId,
          readEventOrigin(payload),
          readEventId(payload, 'adminUserId'),
        ),
    );
  });
  // --- end of Created from an Opportunity ----------------------------------------

  // --- References (User Story 12) -------------------------------------------
  // Products, Orders, people, Quote Requests and Tasks mentioned in a
  // description, a note or a message (the last two since
  // `specs/163-projects-and-tasks/` FR-044). The Opportunity and the comment
  // services store a text's references in the Command that saves the text and
  // resolve them when they render it; the names come from `catalog`'s,
  // `orders`', `admin_users`', `quote_requests`' and `tasks`' read ports, under
  // the reader's scope, every time.
  //
  // `tasks` is operator-switchable and this module degrades without it (the
  // manifest's `degrades-without` edge on `taskReadPort`): `crmTasks` is the one
  // door to its read port, and every caller asks `isPresent()` before it goes
  // through — as `crmQuoteRequests` is for the quote desk.
  ctx.di.register({
    crmTasks: ctx.asFunction(() => createCrmTasks(lazyPort<TaskReadPort>(ctx, 'taskReadPort'))).singleton(),
    // `projects` is operator-switchable too (the manifest's `degrades-without`
    // edge on `projectReadPort`, `specs/165-task-management/` R-5): the same
    // one-door rule, `isPresent()` first.
    crmProjects: ctx.asFunction(() => createCrmProjects(lazyPort<ProjectReadPort>(ctx, 'projectReadPort'))).singleton(),
    // An Opportunity referred to is this module's own: read through the same
    // class the published port is, unregistered as a port, under the reader's scope.
    crmOpportunityRecords: ctx
      .asFunction(
        ({ emFactory, crmWorkflowReadService }: CrmCradle) =>
          new OpportunityReadPortService(
            emFactory,
            crmWorkflowReadService,
            () => ctx.cradle<CrmCradle>().crmOpportunityCommentService,
          ),
      )
      .singleton(),
    crmReferenceService: ctx
      .asFunction(
        ({
          crmOwnerReadChecks,
          crmQuoteRequests,
          crmTasks,
          crmProjects,
          crmOpportunityRecords,
        }: CrmCradle & ValueCradle & ReferencesCradle) =>
          new ReferenceService({
            products: lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
            orders: lazyPort<OrderReadPort>(ctx, 'orderReadPort'),
            adminUsers: lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort'),
            quoteRequests: crmQuoteRequests,
            tasks: crmTasks,
            opportunities: crmOpportunityRecords,
            projects: crmProjects,
            mayRead: crmOwnerReadChecks,
            activeQuotes: crmVisibleQuotesOf,
          }),
      )
      .singleton(),
  });
  // --- end of References -------------------------------------------------------

  // --- Change history (User Story 11) ---------------------------------------
  // The audit log is the history: one read of the kernel's audit port for the
  // entries of one Opportunity, after the Opportunity itself was loaded through
  // the tenant-scoped EntityManager. `auditLogService` is a platform service,
  // not a module's port, and needs no manifest edge. The route is registered
  // here, in a `ctx.routes` of its own, so the whole story is this one section.
  ctx.di.register({
    crmOpportunityHistoryService: ctx
      .asFunction(
        ({
          emFactory,
          auditLogService,
          crmReferenceService,
          crmOwnerReadChecks,
        }: CrmCradle & HistoryCradle & ReferencesCradle) =>
          new OpportunityHistoryService({
            emFactory,
            auditLog: auditLogService,
            adminUsers: lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort'),
            references: crmReferenceService,
            // Feature 162 (owner ruling P2 = a) — values only for `custom_fields:read`.
            mayReadCustomFields: crmOwnerReadChecks.customFields,
          }),
      )
      .singleton(),
  });
  ctx.routes(async (app) => {
    const cradle = ctx.cradle<CrmCradle & HistoryCradle>();
    await registerCrmHistoryRoutes(app, {
      historyService: cradle.crmOpportunityHistoryService,
      requireAdmin: cradle.requireAdmin,
    });
  });
  // --- end of Change history -------------------------------------------------

  // --- Outbound webhooks (User Story 16) ----------------------------------------
  /**
   * The events this module offers to outbound webhooks — a **contribution**
   * hook.
   *
   * It pushes three event names into `webhookEventRegistry`, an ungated
   * registry `webhooks` owns, and carries no presence probe: the registry
   * leaves out a contributor that is not present when it is read, so a push
   * made while this module is off costs nothing, and one skipped here would
   * make switching the module on need a restart before its events were
   * offered. `webhooks` bridges each pushed type through its own gated
   * subscription and sends the event payload whole — which is why the three
   * have strict schemas in the contracts package.
   *
   * Nothing is read back and nothing degrades: with `webhooks` off the events
   * are emitted as ever and nobody is told; in an instance without `webhooks`
   * the push is dropped by the platform.
   */
  ctx.onBoot(() => {
    const registry = lazyPort<WebhookEventRegistryPort>(ctx, 'webhookEventRegistry');
    for (const eventType of CRM_WEBHOOK_EVENT_TYPES) registry.register({ ownerModuleId: 'crm', eventType });
  });
  // --- end of Outbound webhooks --------------------------------------------------

  // --- Quote-led mode (`specs/209-quote-led-crm/`) ------------------------------
  // FR-002, research R-02 — while the mode is on, the Settings screen shows the old
  // per-quote auto-create setting as included in it. Resolved only when registered: a
  // composition that boots crm without `settings` (an absent-owner harness) skips the
  // notice rather than failing the boot hook; with `settings` present nothing changes.
  ctx.onBoot(() => {
    if (!('settingNoticeRegistry' in ctx.cradle())) return;
    lazyPort<SettingNoticeRegistryPort>(ctx, 'settingNoticeRegistry').register(
      createQuoteLedAutoCreateNotice(lazyPort<SettingsReadPort>(ctx, 'settingsReadPort')),
    );
  });

  // --- Lookups (research N-D4) -------------------------------------------------
  // What the screens' pickers choose from — Organizations, Sales Channels,
  // assignees, contact persons — read through their owners' ports and gated by
  // CRM's own codes, so a Sales Rep needs no other module's permission to fill
  // in a filter or a form. One service, one `ctx.routes`, this one section.
  ctx.di.register({
    crmLookupService: ctx
      .asFunction(
        ({ emFactory }: CrmCradle) =>
          new CrmLookupService({
            emFactory,
            organizations: lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
            customerAccounts: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
            adminUsers: lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort'),
          }),
      )
      .singleton(),
  });
  ctx.routes(async (app) => {
    const cradle = ctx.cradle<CrmCradle & { readonly crmLookupService: CrmLookupService }>();
    await registerCrmLookupRoutes(app, {
      lookupService: cradle.crmLookupService,
      mentionService: cradle.crmMentionService,
      requireAdmin: cradle.requireAdmin,
    });
  });
  // --- end of Lookups ----------------------------------------------------------

  // --- Saved views (issue #1734) -------------------------------------------------
  // Named presets of the Opportunities page's filters and sort, one set for the
  // list and the board, on feature 147's rules (`specs/147-saved-views/`). A
  // view is an administrator's own UI configuration, not a domain write, so it
  // does not run through the Command Bus (feature 147 research R-14). One
  // service, one `ctx.routes`, this one section.
  ctx.di.register({
    crmOpportunityListViewService: ctx
      .asFunction(({ emFactory }: CrmCradle) => new OpportunityListViewService(emFactory, ctx.log))
      .singleton(),
  });
  ctx.routes(async (app) => {
    const cradle = ctx.cradle<CrmCradle & { readonly crmOpportunityListViewService: OpportunityListViewService }>();
    await registerCrmListViewRoutes(app, {
      listViewService: cradle.crmOpportunityListViewService,
      requireAdmin: cradle.requireAdmin,
    });
  });
  // --- end of Saved views --------------------------------------------------------

  // --- Attachment upload (research N-F1) ----------------------------------------
  // One request that stores a file in the media library and attaches it, gated
  // by `crm:write` alone: the library's own upload endpoint asks for the
  // library's permission, which a Sales Rep need not hold. The bytes go through
  // `assetsLibraryPort.upload` — the library's own pipeline, so its limits and
  // its storage apply unchanged — and the attaching is the attachment service's
  // Command. One service, one `ctx.routes`, this one section.
  ctx.di.register({
    crmOpportunityAttachmentUploadService: ctx
      .asFunction(
        ({ emFactory, crmOpportunityAttachmentService }: CrmCradle) =>
          new OpportunityAttachmentUploadService({
            emFactory,
            assetsLibrary: lazyPort<AssetsLibraryPort>(ctx, 'assetsLibraryPort'),
            attach: (opportunityId, assetId) => crmOpportunityAttachmentService.add(opportunityId, assetId),
          }),
      )
      .singleton(),
  });
  ctx.routes(async (app) => {
    const cradle = ctx.cradle<
      CrmCradle & { readonly crmOpportunityAttachmentUploadService: OpportunityAttachmentUploadService }
    >();
    await registerCrmAttachmentUploadRoutes(app, {
      uploadService: cradle.crmOpportunityAttachmentUploadService,
      requireAdmin: cradle.requireAdmin,
    });
  });
  // --- end of Attachment upload -------------------------------------------------

  // --- Analytics (User Story 13) -----------------------------------------------
  // Five figures over a range of days — and the three stall figures of
  // `specs/224-crm-stalled-opportunities/` — each one grouped statement constrained
  // to the Organizations the caller reaches. The most valuable Opportunities
  // are rendered by the list's own renderer, handed in as a function, so a row
  // there is the card the list shows. One service, one `ctx.routes` under the
  // module's own `crm:analytics`, this one section.
  ctx.di.register({
    crmAnalyticsService: ctx
      .asFunction(
        ({ emFactory, crmWorkflowReadService, crmOpportunityService }: CrmCradle) =>
          new AnalyticsService({
            emFactory,
            workflowRead: crmWorkflowReadService,
            adminUsers: lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort'),
            summarize: (rows) => crmOpportunityService.summarize(rows),
            // `analytics`' reporting time zone, or UTC while it is off (`degrades-without`, #474).
            reportingTimeZone: crmReportingTimeZone,
            // `specs/224-crm-stalled-opportunities/` FR-050 – FR-052 — the organization breakdown's
            // names, and the moment the one definition of stalled and overdue is evaluated at.
            organizations: lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
            stallMoment: () => crmStallMarks.moment(),
          }),
      )
      .singleton(),
  });
  ctx.routes(async (app) => {
    const cradle = ctx.cradle<CrmCradle & { readonly crmAnalyticsService: AnalyticsService }>();
    await registerCrmAnalyticsRoutes(app, {
      analyticsService: cradle.crmAnalyticsService,
      requireAdmin: cradle.requireAdmin,
    });
  });
  // --- end of Analytics --------------------------------------------------------

  // --- The Opportunity of a document (User Story 17) ---------------------------
  // One read for the panel CRM contributes to the Order screen and to the Quote
  // Request screen: which Opportunity the document is linked to. The document
  // is checked through its owner's read port, under the caller's scope, before
  // anything is said about a link — and for a Quote Request, whose owner can be
  // switched off, after that module's presence is decided.
  // One service, one `ctx.routes`, this one section.
  ctx.di.register({
    crmDocumentOpportunityService: ctx
      .asFunction(
        ({ emFactory, crmOpportunityService, crmQuoteRequests, crmOwnerReadChecks }: CrmCradle & ValueCradle) =>
          new DocumentOpportunityService({
            emFactory,
            orders: lazyPort<OrderReadPort>(ctx, 'orderReadPort'),
            quoteRequestPresence: crmQuoteRequests,
            quoteRequests: lazyPort<QuoteRequestReadPort>(ctx, 'quoteRequestReadPort'),
            mayReadQuoteRequests: crmOwnerReadChecks.quoteRequests,
            getOpportunity: (opportunityId) => crmOpportunityService.get(opportunityId),
          }),
      )
      .singleton(),
  });
  ctx.routes(async (app) => {
    const cradle = ctx.cradle<
      CrmCradle & { readonly crmDocumentOpportunityService: DocumentOpportunityService }
    >();
    await registerCrmDocumentRoutes(app, {
      documentOpportunityService: cradle.crmDocumentOpportunityService,
      requireAdmin: cradle.requireAdmin,
    });
  });
  // --- end of The Opportunity of a document ------------------------------------

  // --- Published ports and the audit reference (User Story 14) -----------------
  // What another module, or a deployment's overlay, reads and moves an
  // Opportunity through. Both are `providePort`: gated, so a consumer resolving
  // either while this module is off gets `ModuleDisabledError` (503
  // `MODULE_DISABLED`) and nothing half-executes.
  ctx.di.providePort<OpportunityReadPort>(
    'opportunityReadPort',
    ctx
      .asFunction(
        ({ emFactory, crmWorkflowReadService }: CrmCradle) =>
          new OpportunityReadPortService(
            emFactory,
            crmWorkflowReadService,
            () => ctx.cradle<CrmCradle>().crmOpportunityCommentService,
            // `specs/187-side-table-extensions/` FR-058 — `include` on the
            // record reads; resolved only for a read that names one.
            lazyEntityExtensionReads(() => ctx.cradle<{ entityExtensionReads: EntityExtensionReads }>().entityExtensionReads),
            () => isQuoteLedMode(lazyPort<SettingsReadPort>(ctx, 'settingsReadPort')),
          ),
      )
      .singleton(),
  );
  /**
   * `specs/186-aggregate-ports/` US9 (issue #1827) — the Opportunity
   * aggregate's write port: each method calls the service method its admin
   * route calls, so the two run one Command. The services are read per call
   * from the cradle, as the read port reads the comment service.
   */
  ctx.di.providePort<OpportunityCommandPort>(
    'opportunityCommandPort',
    ctx
      .asFunction(
        ({ emFactory, crmWorkflowReadService }: CrmCradle) =>
          new OpportunityCommandService({
            emFactory,
            workflowRead: crmWorkflowReadService,
            opportunities: () => ctx.cradle<CrmCradle>().crmOpportunityService,
            assignment: () => ctx.cradle<CrmCradle>().crmOpportunityAssignmentService,
            transitions: () => ctx.cradle<CrmCradle>().crmOpportunityTransitionService,
            links: () => ctx.cradle<CrmCradle>().crmOpportunityLinkService,
            comments: () => ctx.cradle<CrmCradle>().crmOpportunityCommentService,
            records: lazyPort<OpportunityReadPort>(ctx, 'opportunityReadPort'),
            quoteTriggerRegistry: ctx.cradle<{ quoteTriggerRegistry: QuoteTriggerRegistry }>().quoteTriggerRegistry,
            quoteTriggers: () => ctx.cradle<QuoteLedCradle>().crmQuoteTriggerService,
          }),
      )
      .singleton(),
  );
  /**
   * The audit-reference resolver — a **contribution** hook.
   *
   * It pushes an inert resolver into `auditReferenceRegistry`, an ungated
   * registry `audit_logs` owns, and carries no presence probe: the registry's
   * own enumeration policy skips this entry while the module is absent, and a
   * probe here would make that survive a reactivation until the next restart.
   */
  ctx.onBoot(() => {
    registerCrmAuditReferences(
      lazyPort<AuditReferenceRegistryPort>(ctx, 'auditReferenceRegistry'),
      ctx.cradle<CrmCradle>().emFactory,
    );
  });
  // --- end of Published ports --------------------------------------------------

  // --- Document lookups (research N-H2) --------------------------------------
  // The Quote Requests an Opportunity's link picker chooses from, through
  // `quote_requests`' read port and behind `crm:write` — the quote desk's own
  // list asks for the right to handle quotes. Absent with that module off.
  //
  // And the `@@` document list of an Opportunity's texts
  // (`specs/163-projects-and-tasks/` FR-044): the Organization's Orders through
  // `orders`' published list, its Quote Requests as above, and Tasks through
  // `crmTasks` — each group only for a holder of its owner's read code and only
  // while its owner is present.
  ctx.di.register({
    crmDocumentLookupService: ctx
      .asFunction(
        ({
          emFactory,
          crmQuoteRequests,
          crmOwnerReadChecks,
          crmTasks,
          crmProjects,
          crmOpportunityRecords,
        }: CrmCradle & ValueCradle & ReferencesCradle) =>
          new CrmDocumentLookupService({
            emFactory,
            quoteRequestPresence: crmQuoteRequests,
            quoteRequests: lazyPort<QuoteRequestReadPort>(ctx, 'quoteRequestReadPort'),
            orders: lazyPort<OrderListPort>(ctx, 'orderListPort'),
            tasks: crmTasks,
            opportunities: crmOpportunityRecords,
            projects: crmProjects,
            mayRead: crmOwnerReadChecks,
          }),
      )
      .singleton(),
  });
  ctx.routes(async (app) => {
    const cradle = ctx.cradle<
      CrmCradle & { readonly crmDocumentLookupService: CrmDocumentLookupService }
    >();
    await registerCrmDocumentLookupRoutes(app, {
      documentLookupService: cradle.crmDocumentLookupService,
      requireAdmin: cradle.requireAdmin,
    });
  });
  // --- end of Document lookups -----------------------------------------------

  // --- Events, the Calendar and reminders (User Stories 21 and 22) ---------------
  // An Event hangs on an Opportunity like a note does: three Commands recorded
  // against the Opportunity, so they are in its change history. Whose calendar
  // an Event is on, and who is reminded, are read from the Opportunity's
  // assignee at the moment of asking — nothing about a person is stored.
  //
  // The Calendar is the one read of the module that does not start from a
  // parent: one statement that joins the Opportunity and carries the caller's
  // reach as a predicate. Five routes, one `ctx.routes`, this one section.
  ctx.di.register({
    crmOpportunityEventService: ctx
      .asFunction(
        ({ emFactory, commandBus, crmWorkflowReadService }: CrmCradle) =>
          new OpportunityEventService({
            emFactory,
            commandBus,
            adminUsers: lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort'),
            workflowRead: crmWorkflowReadService,
          }),
      )
      .singleton(),
    crmCalendarService: ctx
      .asFunction(
        ({ emFactory }: CrmCradle) =>
          new CalendarService({
            emFactory,
            adminUsers: lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort'),
            quoteLedQuotes: crmQuoteLedQuotes,
          }),
      )
      .singleton(),
  });
  ctx.routes(async (app) => {
    const cradle = ctx.cradle<CrmCradle & EventsCradle>();
    await registerCrmEventRoutes(app, {
      eventService: cradle.crmOpportunityEventService,
      calendarService: cradle.crmCalendarService,
      requireAdmin: cradle.requireAdmin,
    });
  });

  // Reminders are a sweep, not timers: the row is the schedule, and one pass
  // claims what is due before it delivers anything. Who is reminded is read
  // when the reminder fires — the assignee, else the Event's creator, each only
  // if `admin_users` says they are active, `admin_roles` says they still hold
  // `crm:read` and `organizations` says they still reach the Opportunity's
  // Organization. The bell is this module's notifier,
  // which decides `admin_notifications`' presence itself; whether the recipient
  // is in the Admin UI to see it is `auth`'s to say; and the e-mail goes out
  // through `transactional_emails`' sender, read off the cradle per send — it
  // is a function, announced late, and `lazyPort` forwards method calls only,
  // which is why `returns` reads it the same way.
  ctx.di.register({
    crmEventReminderService: ctx
      .asFunction(
        ({ emFactory, commandBus, crmNotifier }: CrmCradle) =>
          new EventReminderService({
            emFactory,
            commandBus,
            adminUsers: lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort'),
            canReach: createAdminReach(lazyPort<AdminTenantScopePort>(ctx, 'adminTenantScopePort')),
            permissions: lazyPort<PermissionReadPort>(ctx, 'permissionService'),
            sessions: lazyPort<AuthSessionReadPort>(ctx, 'authSessionReadPort'),
            notifier: crmNotifier,
            linkTarget: crmOpportunityLinkTarget,
            email: createEventReminderEmail({
              sender: () => ctx.cradle<RemindersCradle>().transactionalEmailSenderAccessor(),
              log: (message, context) => ctx.log.warn(context, message),
            }),
            log: (message, context) => ctx.log.warn(context, message),
          }),
      )
      .singleton(),
    // What one tick of the clock runs. Registered, so that what a test drives
    // is what the consumer runs: presence first, then one pass.
    crmEventReminderTick: ctx
      .asFunction(({ crmEventReminderService }: RemindersCradle) =>
        eventReminderTick({
          reminders: crmEventReminderService,
          isPresent: () => effectiveState.isPresent('crm'),
          log: ctx.log,
        }),
      )
      .singleton(),
  });

  /**
   * The reminder e-mail's default subject and body — a **contribution** hook.
   *
   * It pushes an inert descriptor into `emailDefaultsPort`, the ungated
   * registry `transactional_emails` owns and reads once at boot, and carries
   * no presence probe: the definition is seeded from this module's manifest
   * whether the module is on or off, and a push skipped here would leave it
   * with an empty body until the next restart after a reactivation.
   */
  ctx.onBoot(() => {
    lazyPort<EmailDefaultsRegistryPort>(ctx, 'emailDefaultsPort').register(
      EVENT_REMINDER_EMAIL_CODE,
      EVENT_REMINDER_DEFAULT,
      'crm',
    );
  });

  // The clock: a Job Scheduler and its consumer, attached where `app.log`
  // exists and through `ctx.worker`, which is what stops it with the module.
  // Built only where the host says this process consumes queues and offers a
  // connection; the shared test server says neither and drives the tick itself.
  ctx.routes(async (app) => {
    const cradle = ctx.cradle<RemindersCradle & ValueCradle>();
    await startEventReminders({
      tick: cradle.crmEventReminderTick,
      isPresent: () => effectiveState.isPresent('crm'),
      hasWork: () => cradle.crmEventReminderService.hasSweepWork(),
      processRunsWorkers: cradle.processRunsWorkers,
      moduleQueueRedis: cradle.moduleQueueRedis,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
      onClose: (close) => app.addHook('onClose', close),
    });
    // `specs/209-quote-led-crm/` T026 — quote-led mode's sweep, on the same terms.
    await startQuoteLedSweep({
      tick: ctx.cradle<QuoteLedCradle>().crmQuoteLedSweepTick,
      isPresent: () => effectiveState.isPresent('crm'),
      hasWork: () => ctx.cradle<QuoteLedCradle>().crmQuoteLedSweepProbe.hasWork(),
      processRunsWorkers: cradle.processRunsWorkers,
      moduleQueueRedis: cradle.moduleQueueRedis,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
      onClose: (close) => app.addHook('onClose', close),
    });
  });
  // --- end of Events, the Calendar and reminders ---------------------------------

  // --- Stalled opportunities (`specs/224-crm-stalled-opportunities/`) ---------------
  // A sweep, as the reminders are: the opportunities, their statuses and their history are the
  // schedule, and a pass records one fact per stay that passed its status's idle threshold before
  // it tells anybody. Who is told is read when it is told — the assignee, else the representative
  // the default-assignee rule picks for the Organization today, each only if `admin_users` says
  // they are active, `admin_roles` that they hold `crm:read` and `organizations` that they reach
  // the Organization. The bell is this module's notifier, which decides `admin_notifications`'
  // presence itself. No new port and no new manifest edge.
  ctx.di.register({
    crmOpportunityStallService: ctx
      .asFunction(
        ({ emFactory, commandBus, crmNotifier, crmOpportunityAssignmentService }: CrmCradle) =>
          new OpportunityStallService({
            emFactory,
            commandBus,
            adminUsers: lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort'),
            permissions: lazyPort<PermissionReadPort>(ctx, 'permissionService'),
            canReach: createAdminReach(lazyPort<AdminTenantScopePort>(ctx, 'adminTenantScopePort')),
            defaultRepresentative: (organizationId) =>
              crmOpportunityAssignmentService.resolveDefault(organizationId, null),
            notifier: crmNotifier,
            quoteLedOn: () => crmQuoteLedGuard.modeOn(),
            log: (message, context) => ctx.log.warn(context, message),
          }),
      )
      .singleton(),
    // What one tick of the clock runs — registered, so that what a test drives is what the
    // consumer runs: presence first, then one pass.
    crmOpportunityStallTick: ctx
      .asFunction(({ crmOpportunityStallService }: StallsCradle) =>
        opportunityStallTick({
          stalls: crmOpportunityStallService,
          isPresent: () => effectiveState.isPresent('crm'),
          log: ctx.log,
        }),
      )
      .singleton(),
  });
  // The clock, on the reminders' terms: `ctx.worker`, and only where the host consumes queues.
  ctx.routes(async (app) => {
    const cradle = ctx.cradle<StallsCradle & ValueCradle>();
    await startOpportunityStalls({
      tick: cradle.crmOpportunityStallTick,
      isPresent: () => effectiveState.isPresent('crm'),
      hasWork: () => cradle.crmOpportunityStallService.hasStallWork(),
      processRunsWorkers: cradle.processRunsWorkers,
      moduleQueueRedis: cradle.moduleQueueRedis,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
      onClose: (close) => app.addHook('onClose', close),
    });
  });
  // --- end of Stalled opportunities ------------------------------------------------

  // --- Texts after an anonymisation (issue #3914) -------------------------------------
  // The grants are closed over here and never registered: the bus runs an erasure only with its own
  // (`specs/189-command-middleware/` D-296.13). The subscriber stops with the module; the two passes
  // find what it missed, and the platform runs them while this module is off (issue #3915).
  const erasures = {
    personalTexts: ctx.erasureGrant(CRM_ERASE_PERSONAL_TEXTS_ACTION),
    declineReasons: ctx.erasureGrant(CRM_ERASE_DECLINE_REASONS_ACTION),
  };
  ctx.di.register({
    crmOpportunityTextErasure: ctx
      .asFunction(
        ({ emFactory, commandBus, auditRedactionService }: TextErasureCradle) =>
          new OpportunityTextErasureService({
            emFactory,
            commandBus,
            auditRedaction: auditRedactionService,
            erasures,
            ports: () => ({
              customerAccounts: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
              organizations: lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
              personalOrganizations: lazyPort<PersonalOrganizationCheckPort<EntityManager>>(ctx, 'personalOrganizationCheckPort'),
              orders: lazyPort<OrderReadPort>(ctx, 'orderReadPort'),
              languages: lazyPort<LanguageReadPort>(ctx, 'languageReadPort'),
              i18n: lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService'),
              quoteRequests: effectiveState.isPresent('quote_requests')
                ? lazyPort<QuoteRequestReadPort>(ctx, 'quoteRequestReadPort')
                : null,
              bell: effectiveState.isPresent('admin_notifications')
                ? lazyPort<AdminNotificationErasurePort<EntityManager>>(ctx, 'adminNotificationErasurePort')
                : null,
            }),
          }),
      )
      .singleton(),
  });
  const textErasure = (): OpportunityTextErasureService => ctx.cradle<TextErasureCradle>().crmOpportunityTextErasure;
  const ERASURE_PORTS = [
    'customerAccountReadPort',
    'organizationDetailsPort',
    'personalOrganizationCheckPort',
    'orderReadPort',
    'languageReadPort',
    'adminI18nService',
    'quoteRequestReadPort',
    'adminNotificationErasurePort',
  ] as const;
  const portsOf = (port: ErasurePassRun['port']): OpportunityTextErasurePorts => ({
    // This module depends on the owners of the first six: none can be uninstalled under it.
    customerAccounts: port<CustomerAccountReadPort>('customerAccountReadPort')!,
    organizations: port<OrganizationDetailsPort>('organizationDetailsPort')!,
    personalOrganizations: port<PersonalOrganizationCheckPort<EntityManager>>('personalOrganizationCheckPort')!,
    orders: port<OrderReadPort>('orderReadPort')!,
    languages: port<LanguageReadPort>('languageReadPort')!,
    i18n: port<AdminI18nTranslatePort>('adminI18nService')!,
    quoteRequests: port<QuoteRequestReadPort>('quoteRequestReadPort') ?? null,
    bell: port<AdminNotificationErasurePort<EntityManager>>('adminNotificationErasurePort') ?? null,
  });
  const textErasurePasses = [
    ctx.erasurePass({
      id: 'personal-texts',
      scopeReason: OPPORTUNITY_TEXT_ERASURE_REASON,
      ports: ERASURE_PORTS,
      hasWork: () => textErasure().hasPersonalTexts(),
      accounts: (page) => textErasure().accountsWithPersonalTexts(page, portsOf(page.port)),
      erase: (customerAccountId, run) => textErasure().erasePersonalTexts(customerAccountId, portsOf(run.port)),
    }),
    ctx.erasurePass({
      id: 'decline-reasons',
      scopeReason: OPPORTUNITY_TEXT_ERASURE_REASON,
      ports: ERASURE_PORTS,
      hasWork: () => textErasure().hasDeclines(),
      accounts: (page) => textErasure().accountsWithDeclines(page, portsOf(page.port)),
      erase: (customerAccountId, run) => textErasure().eraseDeclines(customerAccountId, portsOf(run.port)),
    }),
  ];
  ctx.subscribe(CUSTOMER_ACCOUNT_ANONYMIZED_EVENT, async (payload) => {
    await textErasure().eraseForAccount(payload as CustomerAccountAnonymizedEventV1);
  });
  ctx.routes(async (app) => {
    const cradle = ctx.cradle<TextErasureCradle>();
    await startOpportunityTextErasure({
      passes: textErasurePasses,
      processRunsWorkers: cradle.processRunsWorkers,
      moduleQueueRedis: cradle.moduleQueueRedis,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
      onClose: (close) => app.addHook('onClose', close),
    });
  });
  // --- end of Texts after an anonymisation --------------------------------------------

  /**
   * The Sales Opportunity record type for admin global search
   * (`specs/150-admin-global-search/`, T037) — a **contribution** hook: it
   * pushes an inert provider into `admin_search`'s ungated registry and does
   * nothing else, so it carries no presence probe (D-67/D-68). The registry
   * leaves it out at enumeration while this module is switched off, and
   * switching it back on needs no restart.
   */
  ctx.onBoot(() => {
    lazyPort<AdminSearchProviderRegistryPort>(ctx, 'adminSearchProviderRegistry').register(
      createOpportunityAdminSearchProvider({
        search: (query, language) =>
          ctx.cradle<CrmCradle>().crmOpportunityService.searchForAdmin(query, language),
        activeQuotes: crmVisibleQuotesOf,
        mayOpenQuotes: createMayOpenQuotes(crmPermissionsOf),
      }),
    );
  });

  // --- Routes ----------------------------------------------------------------
  // All through `ctx.routes`, so every one of them stops with the module.
  ctx.routes(async (app) => {
    const cradle = ctx.cradle<CrmCradle>();
    const { requireAdmin } = cradle;
    await registerCrmWorkflowRoutes(app, {
      workflowReadService: cradle.crmWorkflowReadService,
      workflowConfigService: cradle.crmWorkflowConfigService,
      requireAdmin,
    });
    // `specs/209-quote-led-crm/` contracts/admin-api.md §2 — the quote trigger mapping.
    await registerCrmQuoteLedRoutes(app, {
      requireAdmin,
      workflowReadService: cradle.crmWorkflowReadService,
      workflowConfigService: cradle.crmWorkflowConfigService,
      registry: ctx.cradle<{ quoteTriggerRegistry: QuoteTriggerRegistry }>().quoteTriggerRegistry,
      isQuoteLedMode: () => isQuoteLedMode(lazyPort<SettingsReadPort>(ctx, 'settingsReadPort')),
      quoteRequestsPresent: () => effectiveState.isPresent('quote_requests'),
      mayReadQuoteRequests: () => cradle.crmOwnerReadChecks.quoteRequests(),
      seesQuoteRequest: async (quoteRequestId) =>
        (await ctx.cradle<CrmCradle & ValueCradle>().crmQuoteRequests.findRecord(quoteRequestId)) !== null,
      pairingOf: async (quoteRequestId) => {
        const [row] = await cradle.emFactory().execute<
          Array<{ state: 'created' | 'pending' | 'failed' | 'skipped' | 'abandoned' | 'detached'; opportunity_id: string | null }>
        >(`select "state", "opportunity_id" from "crm_quote_opportunities" where "quote_request_id" = ?`, [quoteRequestId]);
        return row ? { state: row.state, opportunityId: row.opportunity_id } : null;
      },
      classicOpportunityOf: (quoteRequestId) =>
        cradle.crmOpportunityLinkService.opportunityIdOf('quote_request', quoteRequestId),
      translate: (moduleId, key, language) =>
        lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService').translate(moduleId, key, language),
    });
    await registerCrmOpportunityRoutes(app, {
      opportunityService: cradle.crmOpportunityService,
      requireAdmin,
      // `specs/193-admin-form-extensions/` D-300.1 — `?extensions=` on the
      // detail; resolved per call from the kernel registration.
      schemaExtensionReads: {
        attach: (em, host, records, requested) => ctx.cradle<CrmCradle>().schemaExtensionReads.attach(em, host, records, requested),
      },
      emFactory: () => ctx.cradle<CrmCradle>().emFactory(),
    });
    await registerCrmAssignmentRoutes(app, {
      assignmentService: cradle.crmOpportunityAssignmentService,
      opportunityService: cradle.crmOpportunityService,
      requireAdmin,
    });
    await registerCrmAttachmentRoutes(app, {
      attachmentService: cradle.crmOpportunityAttachmentService,
      requireAdmin,
    });
    await registerCrmCommentRoutes(app, {
      commentService: cradle.crmOpportunityCommentService,
      requireAdmin,
    });
    await registerCrmLinkRoutes(app, {
      linkService: cradle.crmOpportunityLinkService,
      requireAdmin,
    });
    await registerCrmTagRoutes(app, {
      tagService: cradle.crmTagService,
      opportunityService: cradle.crmOpportunityService,
      requireAdmin,
    });
    await registerCrmTransitionRoutes(app, {
      transitionService: cradle.crmOpportunityTransitionService,
      propagationService: cradle.crmOrderStatusPropagationService,
      opportunityService: cradle.crmOpportunityService,
      requireAdmin,
    });
  });

  // `specs/192-organization-merge/` T062 — this module's part of an
  // Organization merge: the loser's Opportunities follow the survivor through
  // this module's own Command (`crm.opportunity.merge_reassign`). Registration
  // only; never called while this module is off (its step is deferred).
  ctx.merge.participate(
    'organization',
    CRM_MERGE_PARTICIPATION_KEY,
    new CrmOpportunityMergeParticipant({
      emFactory: () => ctx.cradle<CrmCradle>().emFactory(),
      commandBus: { run: (command) => ctx.cradle<CrmCradle>().commandBus.run(command) },
    }),
  );
  // `specs/192-organization-merge/` US6, T085 — this module's part of a Project
  // merge: references naming the loser in Opportunities' texts name the
  // survivor (`crm.opportunity_reference.merge_reassign`). Dropped by the
  // composition where no module hosts Project merges.
  ctx.merge.participate(
    'project',
    CRM_PROJECT_MERGE_PARTICIPATION_KEY,
    new CrmProjectReferenceMergeParticipant({
      emFactory: () => ctx.cradle<CrmCradle>().emFactory(),
      commandBus: { run: (command) => ctx.cradle<CrmCradle>().commandBus.run(command) },
    }),
  );
}

/** What the value section reads from the container, beside {@link CrmCradle}. */
interface ValueCradle {
  readonly crmQuoteRequests: CrmQuoteRequests;
  readonly crmOpportunityValueService: OpportunityValueService;
  readonly crmValueRecalculationProducer: ValueRecalculationProducer;
  /** Whether this process runs queue consumers — the platform's one answer. */
  readonly processRunsWorkers: boolean;
  /** The connection a module may build a queue on; undefined where a composition wants none. */
  readonly moduleQueueRedis: Redis | undefined;
}

/** What the events section registers (User Stories 21 and 22). */
interface EventsCradle {
  readonly crmOpportunityEventService: OpportunityEventService;
  readonly crmCalendarService: CalendarService;
}

/** What the stalled-opportunities section registers (`specs/224-crm-stalled-opportunities/`). */
interface StallsCradle {
  readonly crmOpportunityStallService: OpportunityStallService;
  readonly crmOpportunityStallTick: () => Promise<void>;
}

/** What the reminders half of the events section registers and reads. */
interface RemindersCradle {
  readonly crmEventReminderService: EventReminderService;
  readonly crmEventReminderTick: () => Promise<void>;
  /**
   * `transactional_emails`' late-bound sender, read per send. It answers
   * `undefined` until that module has announced it.
   */
  readonly transactionalEmailSenderAccessor: () => TransactionalEmailSender | undefined;
}

/** What the board section registers for the card's fields (User Story 19). */
interface BoardCardCradle {
  readonly crmBoardCardFieldService: BoardCardFieldService;
}

/** What the references section registers. */
interface ReferencesCradle {
  readonly crmReferenceService: ReferenceService;
  /** The one door to `tasks`' read port (`specs/163-projects-and-tasks/` FR-044). */
  readonly crmTasks: CrmTasks;
  /** The one door to `projects`' read port (`specs/165-task-management/` R-5). */
  readonly crmProjects: CrmProjects;
  /** This module's own Opportunities as records — what a reference to one is named from. */
  readonly crmOpportunityRecords: OpportunityReadPortService;
}

/** What the change-history section reads from the container. */
interface HistoryCradle {
  /** The kernel's audit port, under the name `audit_logs`' own route reads it by. */
  readonly auditLogService: AuditPort;
  readonly crmOpportunityHistoryService: OpportunityHistoryService;
}

/** What the placed-documents section reads from the container. */
interface PlacedDocumentsCradle {
  readonly crmOpportunityAutoCreateService: OpportunityAutoCreateService;
}

/** What the created-from-an-Opportunity section registers. */
interface OriginCradle {
  readonly crmOpportunityOriginLinkService: OpportunityOriginLinkService;
}

/** The `quote_requests` events after which a linked Quote Request may count differently. */
const QUOTE_REQUEST_VALUE_EVENTS = [
  'rfq.approved.v1',
  'rfq.canceled.v1',
  'rfq.modified.v1',
  'rfq.expired.v1',
  // `specs/219-quote-base-document/` (FR-030 – FR-032, research R-09) — a base quote closed by the
  // share of a quote derived from it: its value, its Opportunity, then the `superseded` trigger.
  'rfq.superseded.v1',
] as const;

/** `specs/209-quote-led-crm/` research R-06 — the quote event each value event also is. */
const QUOTE_REQUEST_TRIGGER_EVENTS: Readonly<Record<(typeof QUOTE_REQUEST_VALUE_EVENTS)[number], QuoteEventKind>> = {
  'rfq.approved.v1': 'approved',
  'rfq.canceled.v1': 'canceled',
  'rfq.modified.v1': 'modified',
  'rfq.expired.v1': 'expired',
  'rfq.superseded.v1': 'superseded',
};

/** One uuid-shaped field of a payload the bus hands over untyped, or `null`. */
function readEventId(payload: unknown, field: string): string | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const value = (payload as Record<string, unknown>)[field];
  return typeof value === 'string' && value ? value : null;
}

/**
 * The part of `order.status_changed.v1` the reverse mapping reads, taken off a
 * payload the bus hands over untyped. `orders` publishes the event's shape as a
 * TypeScript type of its own module and no schema in the contracts package, so
 * the three fields are checked here, by hand, and an event that does not carry
 * them is dropped rather than acted on.
 */
function readOrderStatusChange(payload: unknown): OrderStatusChange | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const { orderId, organizationId, to } = payload as Record<string, unknown>;
  if (typeof orderId !== 'string' || typeof organizationId !== 'string' || typeof to !== 'string') return null;
  if (!orderId || !organizationId || !to) return null;
  return { orderId, organizationId, to };
}

/**
 * The module's persisted entity classes, on the `./backend` subpath, as one
 * array and no named class export (D-168). The platform reads this array when
 * the package is installed; a missing array is answered with zero entities
 * registered and no error anywhere.
 *
 * Twenty-two classes, the whole schema of the module: two `@OrgScoped`
 * roots — the Opportunity and the quote pairing —, the Opportunity's eleven
 * children (`@TransitivelyScoped` through it) and nine global tables
 * (`@GlobalEntity`). Thirteen were here before the
 * first user story, so that no story changed a generated registry; the
 * fourteenth, `CrmOpportunityEvent`, came with User Stories 21 and 22. The
 * fifteenth and sixteenth came with the unread count of the Messages tab: a
 * ninth child, `CrmOpportunityMessageRead`, and a sixth global table of one
 * row, `CrmMessageReadBaseline`. The seventeenth, a tenth child,
 * `CrmOpportunityValueChange`, holds the values the platform audit log no
 * longer carries (issue #470). The eighteenth, a seventh global table,
 * `CrmOpportunityListSavedView`, holds the page's saved views (issue #1734).
 * Quote-led mode (`specs/209-quote-led-crm/`) brought four: the pairing
 * `CrmQuoteOpportunity` (`@OrgScoped` on the quote's buyer), an eleventh child,
 * `CrmQuoteTriggerOutcome`, and two global tables, the trigger mapping
 * `CrmQuoteTriggerMapping` and the one-off `CrmSeedMark`. Stalled opportunities
 * (`specs/224-crm-stalled-opportunities/`) brought a twelfth child, the stall facts
 * `CrmOpportunityStall`.
 */
export const entities = [
  CrmMessageReadBaseline,
  CrmOpportunity,
  CrmOpportunityAttachment,
  CrmOpportunityComment,
  CrmOpportunityEvent,
  CrmOpportunityLink,
  CrmOpportunityListSavedView,
  CrmOpportunityMessageRead,
  CrmOpportunityReference,
  CrmOpportunityStall,
  CrmOpportunityStatus,
  CrmOpportunityStatusHistory,
  CrmOpportunityStatusTransition,
  CrmOpportunityTag,
  CrmOpportunityValueChange,
  CrmOrderStatusMapping,
  CrmQuoteOpportunity,
  CrmQuoteTriggerMapping,
  CrmQuoteTriggerOutcome,
  CrmSeedMark,
  CrmStatusPropagation,
  CrmTag,
  CrmValueCountingStatus,
];

/**
 * The door to `crm_opportunity_number_seq`, published **by name** on
 * `./backend` (`specs/143-crm-sales-opportunities/research.md` N-DD1).
 *
 * The instance's demo composition creates Opportunities — rows that carry an
 * Organization and an assignee, so no demo body of this module may — and each
 * needs a number. Taking it here keeps one statement of the format and one
 * sequence: a demo Opportunity and the next one an operator creates cannot
 * collide. D-168 bars an entity class from leaving by this door; a function is
 * not one, and `price_lists`' `seedDemoPriceBooks` and `inventory`'s
 * `WarehouseChannelReconciler` are the precedent for exactly this shape.
 */
export { nextOpportunityNumber } from './services/opportunity-number.js';
