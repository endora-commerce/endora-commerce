import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { EventBus } from '@endora-commerce/platform/events';
import type { AuditPort, PlatformLogger } from '@endora-commerce/platform/kernel';
import type {
  AdminNotificationRecordPort,
  AdminRolePort,
  AdminTenantScopePort,
  AdminUserReadPort,
  BuyerLinePricePort,
  CartWritePort,
  CatalogProductAvailabilityPort,
  CatalogProductReadPort,
  CustomerAccountReadPort,
  CustomerNotificationRecordPort,
  CustomerPushPort,
  CustomFieldListFilterPort,
  CustomFieldValuePort,
  OrderReadPort,
  OrderQuoteSourcePort,
  OrganizationDetailsPort,
  OrganizationPermissionPort,
  OrganizationRoleReadPort,
  PermissionReadPort,
  ProductTaxRateResolver,
  SalesRepAssignmentPort,
  TransactionalEmailSender,
} from '@endora-commerce/contracts';
import { RfqService, type RfqEventBus, type RfqServiceDeps } from './services/rfq-service.js';
import { createQuoteRequestBusinessIdGenerator } from './services/quote-request-business-id-generator.js';
import { RfqAdminService } from './services/rfq-admin-service.js';
import { quoteRequestStatusName } from './services/quote-request-status-name.js';
import { RfqEventService } from './services/rfq-event-service.js';
import { RfqRevisionService } from './services/rfq-revision-service.js';
import { RfqNotificationService } from './services/rfq-notification-service.js';
import type { NotificationKick } from './services/notifications/kick.js';
import { createRecipientResolver, orgWideViewerRoleIds } from './services/notifications/recipients.js';
import { createAssigneeEligibility } from './services/assignee-eligibility.js';
import { RfqExpiryWorker, type RfqExpiryRule } from './services/rfq-expiry-worker.js';
import { RfqNotificationDeliveryService } from './services/notifications/delivery-service.js';
import { createChannelAdapters, type ChannelAdapterDeps } from './services/notifications/channel-adapters.js';
import { QuoteRequestListViewService } from './services/quote-request-list-view-service.js';
import { createOrderCompletionReactor } from './services/order-completion-reactor.js';
import {
  registerQuoteRequestsCustomerRoutes,
  type CustomerContextResolver,
  type RequireCustomerGuard,
} from './routes.customer.js';
import {
  registerQuoteRequestsAdminRoutes,
  type AdminContextResolver,
} from './routes.admin.js';
import { registerQuoteRequestsSalesRepRoutes } from './routes.sales-reps.js';
import type { QuoteVisibility } from './services/quote-visibility.js';
import type { QuoteLineVisibility } from './services/admin-product-visibility.js';
import type { LineCatalog } from './services/line-catalog.js';
import type { AccessorySuggestions } from './services/accessory-suggestions.js';
import { registerQuoteRequestDocumentRoutes } from './routes.document.js';
import type { QuoteRequestDocumentService } from './document/document-service.js';
import { registerQuoteRequestsNegotiationRoutes } from './routes.negotiation.js';
import type { NegotiationPolicyService } from './services/negotiation-policy-service.js';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { RequireAdminAnyFactory, RequireAdminFactory } from '@endora-commerce/platform/kernel';
import type { SalesChannelMembershipPort, SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import type { AddressReadPort, LinkedPayer } from '@endora-commerce/contracts';
import { PartyCandidatesService } from './services/party-candidates-service.js';
import { PartiesFillService } from './services/parties-fill-service.js';
import { QuoteBulkAssignService } from './services/quote-bulk-assign-service.js';

/**
 * Conditions the storefront flag handler has already reported (D-43). Per
 * process: these two flags are read on every product card render, so one line
 * per condition is what makes a settings outage findable and one line per read
 * is what buries it.
 */
const storefrontFlagWarned = new Set<string>();

export interface QuoteRequestsModuleOptions {
  emFactory: () => EntityManager;
  eventBus: EventBus;
  requireCustomer: RequireCustomerGuard;
  requireAdmin: RequireAdminFactory;
  resolveCustomerContext: CustomerContextResolver;
  resolveAdminContext: AdminContextResolver;
  /** Reads `quote_requests.expiry_days` for every sales channel (issue #239). */
  resolveExpiryRule: () => Promise<RfqExpiryRule>;
  /**
   * `specs/192-quote-request-draft-share/` (R-12) — reads
   * `quote_requests.default_validity_days`, one global value; `0` = no deadline.
   */
  resolveDefaultValidityDays?: () => Promise<number>;
  /**
   * `specs/205-quote-conversion-line-consolidation/` (FR-003) — reads
   * `quote_requests.consolidate_lines_on_conversion` for the sales channel a conversion seeds the
   * basket on. Absent: off.
   */
  resolveConsolidateLinesOnConversion?: (salesChannelId: string) => Promise<boolean>;
  /**
   * `specs/208-quote-line-editing/` (data-model §1.5) — reads
   * `quote_requests.line_attribute_columns`, one global value: attribute keys in the chosen order.
   * Absent: no columns.
   */
  resolveLineAttributeColumns?: () => Promise<string[]>;
  /**
   * `specs/208-quote-line-editing/` (data-model §1.5) — reads `quote_requests.kind_attribute`, one
   * global value: an attribute key, `''` for none. Absent: no per-kind summary.
   */
  resolveKindAttribute?: () => Promise<string>;
  /** Reads the storefront-visibility flags from settings. */
  resolveBoolSetting: (key: 'show_add_to_quote_on_card' | 'show_add_to_quote_on_pdp') => Promise<boolean>;
  /**
   * Reads the business Quote Request ID prefix/suffix from settings
   * (`quote_requests.business_id.*`). Optional — when omitted, generated IDs
   * are the bare sequence number.
   */
  resolveBusinessIdPrefix?: () => Promise<string>;
  resolveBusinessIdSuffix?: () => Promise<string>;
  /**
   * Feature 026 — refuses RFQ submission when the Customer's Organization is
   * not `active`.
   */
  assertOrganizationCanTransact?: (organizationId: string) => Promise<void>;
  /**
   * Resolves the VAT rate (fraction, e.g. `0.23`) of each product class for the
   * given Organization. Supplied by composition (reads the Organization VAT
   * status + tax rules).
   *
   * Required since issue #124: omitting it quoted every organization at 0% VAT
   * and called that a price, which is indistinguishable from a deployment whose
   * rules genuinely say 0%. An absent `taxes` module now reaches the caller as
   * the 503 `MODULE_DISABLED` envelope through this resolver.
   */
  productTaxRates: ProductTaxRateResolver;
  /** Feature 055 — validates + reads RFQ custom-field values on the admin edit path. */
  customFieldValues?: CustomFieldValuePort;
  /**
   * Spec 202 (T084, research R-23 decision 2) — the operator create and modify line check against
   * the administrator's visibility category. Required: the module's presence is decided inside it
   * (`degrades-without`), never by leaving it out.
   */
  productVisibility: QuoteLineVisibility;
  /**
   * `specs/208-quote-line-editing/` (R-7) — the identification data the two line-catalogue routes
   * answer, narrowed to the requesting administrator's visible lines through `productVisibility`.
   */
  lineCatalog: LineCatalog;
  /**
   * `specs/208-quote-line-editing/` (R-10) — the accessories the suggestions route answers, narrowed on
   * both ends to the requesting administrator's visible products through `productVisibility`.
   */
  accessorySuggestions: AccessorySuggestions;
  /** Feature 157 — the admin list's custom-field filters. */
  customFieldListFilter?: CustomFieldListFilterPort;
  /**
   * Feature 075, Phase C — the five owners this module reads, and the one it
   * writes. Each replaces an `em.find` against another module's table, which
   * deactivation cannot reach; each owner is a binding dependency of this
   * manifest, so every one of them fails closed.
   */
  catalogProducts: CatalogProductReadPort;
  /**
   * The sanctioned bridge accessor (Constitution XII), for the assortment gate
   * a quote line owes (issue #259). Kernel-registered, so it is not one of the
   * six module edges above.
   */
  channelMembership: SalesChannelMembershipPort;
  /** Feature 163 — `catalog`'s availability answer for every quote-line seam. */
  catalogAvailability: Pick<
    CatalogProductAvailabilityPort,
    'filterAvailable' | 'effectiveTexts' | 'effectivePackagingUnitNames' | 'effectiveOrderRules'
  >;
  customerAccounts: CustomerAccountReadPort;
  organizations: OrganizationDetailsPort;
  adminUsers: AdminUserReadPort;
  /** `specs/228-bulk-owner-reassignment/` (R-12) — the assignments the admin history shows. */
  assignmentLog: Pick<AuditPort, 'findByObjectIds'>;
  /** `specs/228-bulk-owner-reassignment/` — the roles an assignment's author is shown with. */
  adminRoles: Pick<AdminRolePort, 'list'>;
  orders: OrderReadPort;
  /** `specs/219-quote-base-document/` (research R-06) — `orders`' lock on a base quote a share closes. */
  orderQuoteSource?: Pick<OrderQuoteSourcePort, 'lockForSupersession'>;
  /**
   * `specs/199-quote-request-parties/` (FR-006) — the payer's billing address on the quote.
   */
  addresses: Pick<AddressReadPort, 'findByIds' | 'findDefault'>;
  /**
   * `specs/199-quote-request-parties/` research R-02 — the branch's usable payer links,
   * `relatedPayerLinkReadPort` asked only while `related_payers` is present; `[]` otherwise
   * (FR-014). Absent = no linked payers.
   */
  linkedPayers?: (
    buyerOrganizationId: string,
    opts: { salesChannelId: string | null; at: Date },
  ) => Promise<readonly LinkedPayer[]>;
  /**
   * How the completion reactor looks again for an order whose commit was still
   * in flight when `order.created.v1` reached it
   * (`specs/143-crm-sales-opportunities/`, FR-104): `deferAfterCommit` runs the
   * later reads off the bus's chain in a scope of their own, and
   * `isStillPresent` is asked before each of them.
   */
  deferAfterCommit: (work: () => Promise<void>) => Promise<void>;
  isStillPresent: () => boolean;
  carts: CartWritePort;
  /**
   * Feature 146 — `price_lists`' buyer line price, the reference a quote line
   * stores at every customer write (FR-001; research R2).
   */
  buyerLinePrices: BuyerLinePricePort;
  /**
   * Feature 146, US4 — the request owner's price-negotiation lock, enforced
   * on customer create and draft edit (FR-022; research R11).
   */
  negotiationPolicy: RfqServiceDeps['negotiationPolicy'];
  /**
   * Feature 146, US4 — the lock's display read, for the admin panels and the
   * buyer's own read (coordinator ruling D-3V: never the system-scoped
   * enforcement read). Resolved per call.
   */
  negotiationDisplay: () => Pick<NegotiationPolicyService, 'displayFor'>;
  /** Feature 146, US4 — the audited path of the two policy writes (Principle XIII). */
  commandBus: Pick<CommandBus, 'run'>;
  /** Feature 146, US4 — the any-of gate the policy reads open with (`customers:read` or `customers:manage`). */
  requireAdminAny: RequireAdminAnyFactory;
  /**
   * `organizations`' sales-rep assignment port (issue #108).
   *
   * This used to be `salesRepSubtree`, the feature-056 deps out of which this
   * module built its **own** `SalesRepAssignmentService`. One class, assembled
   * in three places — its owner and two consumers — and the assembly here was
   * complete; the one in `customers` omitted the optional argument that carries
   * the roll-up, which is what a copy makes possible. The scope is
   * `organizations`', so it is resolved, not rebuilt.
   */
  salesRepAssignment: SalesRepAssignmentPort;
  /** `specs/222-quote-request-visibility/` — the one rule over the setting `quote_requests.visibility`. */
  quoteVisibility: QuoteVisibility;
  /**
   * Feature 153 — the quote PDF's service (choices, remembered template,
   * download, e-mail), resolved when the routes are mounted. Absent: the four
   * quote PDF routes are not registered.
   */
  documentService?: () => QuoteRequestDocumentService;
  /**
   * The module's logger. The saved-view service writes its actor-≠-owner trail
   * through it (`specs/147-saved-views/` research R-18, S-11).
   */
  log?: PlatformLogger;
  /**
   * `organizations`' permission port, resolved per call
   * (`specs/170-organization-roles/`): the customer routes' guards (FR-040)
   * and the *Administrator*-only Organization-wide visibility (R-30).
   */
  organizationPermissions: () => OrganizationPermissionPort;
  /**
   * `organizations`' role read, resolved per call: the Organization's
   * predefined *Administrator* role, which `orgWideViewerRoleIds` answers until
   * P3 — the storefront's Organization-wide visibility and the customer-side
   * notification recipients (`specs/179-rfq-and-customer-notifications/`
   * research R-3).
   */
  organizationRoles: () => Pick<OrganizationRoleReadPort, 'predefinedRoleId'>;
  /**
   * `admin_roles`' effective permissions of one administrator: the operator-side
   * recipients are kept only while they hold `rfqs:handle` (research R-5).
   */
  permissions: Pick<PermissionReadPort, 'listPermissions'>;
  /**
   * Issue #1906 — `organizations`' reach of one administrator, for the assignee
   * a command hook on the buyer's create names: it must reach the request's
   * Organization (`services/assignee-eligibility.ts`).
   */
  adminTenantScope: Pick<AdminTenantScopePort, 'resolveForAdmin'>;
  /**
   * Wakes the notification delivery worker after a transition that recorded
   * deliveries has committed (`specs/179-rfq-and-customer-notifications/`
   * research R-8). Never throws. Absent: nothing is kicked.
   */
  notificationKick?: NotificationKick;
  /**
   * What the notification delivery worker delivers through
   * (`specs/179-rfq-and-customer-notifications/` WP-05, WP-08, WP-10):
   * `admin_notifications`' record port for the bell, `customer_notifications`'
   * record port for the buyer's centre, `pwa`'s push port and this module's
   * bundle the push is rendered from, `transactional_emails`' late-bound
   * sender, the request's sales channel and its storefront address, and the
   * presence question asked in front of each channel's owner (FR-012).
   */
  delivery: {
    bell: AdminNotificationRecordPort<EntityManager>;
    centre: CustomerNotificationRecordPort<EntityManager>;
    push: CustomerPushPort;
    /** Worded for `options.channel` (spec 206, FR-008 c); see `ChannelAdapterDeps.translate`. */
    translate: ChannelAdapterDeps['translate'];
    sender: () => TransactionalEmailSender | undefined;
    salesChannels: Pick<SalesChannelResolutionPort, 'getById' | 'getSystemDefault'>;
    storefrontUrl: (salesChannelId: string) => Promise<string | null>;
    /** Issue #2991 — the time zone the channel shows dates in. */
    timeZone: (salesChannelId: string | null) => Promise<string>;
    isPresent: (moduleId: string) => boolean;
  };
  /**
   * `specs/199-quote-request-parties/` checkpoint A, decision D1 — a channel's own
   * `sales_channels.storefront_url`, without the `STOREFRONT_BASE_URL` rung (`null` = not set): the
   * only address a cross-channel conversion may send a buyer to.
   */
  channelStorefrontUrl: (salesChannelId: string) => Promise<string | null>;
}

export interface QuoteRequestsModuleHandle {
  /** US5 reactor; `backend.ts` owns its subscription. */
  orderCompletionReactor: ReturnType<typeof createOrderCompletionReactor>;
  expiryWorker: RfqExpiryWorker;
  /** The notification delivery pass the worker runs (WP-05). */
  deliveryService: RfqNotificationDeliveryService;
  rfqService: RfqService;
  adminService: RfqAdminService;
  salesRepAssignment: SalesRepAssignmentPort;
  /** `specs/199-quote-request-parties/` T035 — the quote PDF reads the parties here. */
  partyCandidates: PartyCandidatesService;
  /** `specs/199-quote-request-parties/` T041 — the `parties-fill` operator command's pass. */
  partiesFill: PartiesFillService;
}

/**
 * Where the module writes when the composition hands it no `log` (a fixture, a hand-built
 * composition): the console, with the bound object kept whole so an `err` keeps its stack.
 */
const consoleLogger: PlatformLogger = {
  // eslint-disable-next-line no-console
  info: (obj, msg) => console.info(msg, obj),
  warn: (obj, msg) => console.warn(msg, obj),
  error: (obj, msg) => console.error(msg, obj),
};

export function quoteRequestsModule(options: QuoteRequestsModuleOptions): {
  register: (app: FastifyInstance) => Promise<void>;
  handle: () => QuoteRequestsModuleHandle;
} {
  const eventService = new RfqEventService(options.emFactory);
  const revisionService = new RfqRevisionService(options.emFactory);
  // One rule, two callers (research R-3): who sees every quote request of an
  // Organization is who is told about each of them.
  const orgWideViewers = (organizationId: string) => orgWideViewerRoleIds(options.organizationRoles(), organizationId);
  // `specs/199-quote-request-parties/` T020, T022 — the parties a quote may have, read by
  // every create path, the share, the first response and the party-candidates route,
  // and (T030) the notification recipients' head-office contact.
  const partyCandidates = new PartyCandidatesService({
    organizations: options.organizations,
    linkedPayers: options.linkedPayers ?? (async () => []),
    addresses: options.addresses,
    customerAccounts: options.customerAccounts,
    systemScope: withSystemScope,
    now: () => new Date(),
  });

  const rootOf = (organizationId: string) => partyCandidates.rootOf(organizationId);
  const notificationService = new RfqNotificationService(
    createRecipientResolver({
      orgWideViewerRoleIds: orgWideViewers,
      rootOf,
      customerAccounts: options.customerAccounts,
      salesRepAssignment: options.salesRepAssignment,
      adminUsers: options.adminUsers,
      permissions: options.permissions,
      quoteVisibility: options.quoteVisibility,
    }),
  );
  // `specs/147-saved-views/` (US3) — the Quote Request list's saved views.
  const listViewService = new QuoteRequestListViewService(options.emFactory, options.log);
  const salesRepAssignment = options.salesRepAssignment;

  // Business Quote Request ID generator — adapts the composition-wired
  // prefix/suffix resolver closures (SettingsService-backed) to the
  // generator's settings port; the generator itself draws the sequence.
  const businessIdGenerator = createQuoteRequestBusinessIdGenerator(
    options.resolveBusinessIdPrefix || options.resolveBusinessIdSuffix
      ? {
          resolvePrefix: () => options.resolveBusinessIdPrefix?.() ?? Promise.resolve(''),
          resolveSuffix: () => options.resolveBusinessIdSuffix?.() ?? Promise.resolve(''),
        }
      : undefined,
  );

  // Issue #1906 — one assignee rule for the hooks, the assign route and port, and the picker.
  const assigneeEligibility = createAssigneeEligibility({
    adminUsers: options.adminUsers,
    permissions: options.permissions,
    adminTenantScope: options.adminTenantScope,
    salesRepAssignment,
  });

  const rfqService = new RfqService({
    emFactory: options.emFactory,
    events: options.eventBus as RfqEventBus,
    eventService,
    revisionService,
    notificationService,
    ...(options.notificationKick ? { notificationKick: options.notificationKick } : {}),
    salesRepAssignment,
    quoteVisibility: options.quoteVisibility,
    catalogProducts: options.catalogProducts,
    channelMembership: options.channelMembership,
    catalogAvailability: options.catalogAvailability,
    customerAccounts: options.customerAccounts,
    adminUsers: options.adminUsers,
    carts: options.carts,
    buyerLinePrices: options.buyerLinePrices,
    negotiationPolicy: options.negotiationPolicy,
    businessId: businessIdGenerator,
    productTaxRates: options.productTaxRates,
    // Issue #3166: with `orders` off, an ordered quote's VAT is unknown and the
    // quote still reads. Any other failure of the port is the caller's to see.
    orders: {
      listItemsForOrders: async (orderIds) =>
        options.delivery.isPresent('orders') ? options.orders.listItemsForOrders(orderIds) : [],
    },
    orgWideViewerRoleIds: orgWideViewers,
    ...(options.customFieldValues ? { customFieldValues: options.customFieldValues } : {}),
    ...(options.log ? { log: options.log } : {}),
    // `specs/205-quote-conversion-line-consolidation/` — absent means off.
    ...(options.resolveConsolidateLinesOnConversion
      ? { resolveConsolidateLinesOnConversion: options.resolveConsolidateLinesOnConversion }
      : {}),
    // Issue #1906 — the buyer's create is a Command, hookable.
    commandBus: options.commandBus,
    assigneeEligibility,
    partyCandidates,
    // `specs/199-quote-request-parties/` T037 — the quote channel's storefront.
    // D1 — the channel's own address only, and `http:` only outside production.
    conversionChannels: {
      getById: (id) => options.delivery.salesChannels.getById(id),
      storefrontUrl: options.channelStorefrontUrl,
      allowHttp: process.env['NODE_ENV'] !== 'production',
    },
  });

  const partiesFill = new PartiesFillService({
    emFactory: options.emFactory,
    commandBus: options.commandBus,
    systemScope: withSystemScope,
    eventService,
    revisionService,
    partyCandidates,
  });

  const adminService = new RfqAdminService({
    emFactory: options.emFactory,
    ...(options.resolveDefaultValidityDays ? { resolveDefaultValidityDays: options.resolveDefaultValidityDays } : {}),
    // Issue #1824 — the operator's writes are Commands on the bus.
    commandBus: options.commandBus,
    channelMembership: options.channelMembership,
    events: options.eventBus as RfqEventBus,
    rfqService,
    eventService,
    revisionService,
    notificationService,
    ...(options.notificationKick ? { notificationKick: options.notificationKick } : {}),
    salesRepAssignment,
    quoteVisibility: options.quoteVisibility,
    catalogProducts: options.catalogProducts,
    catalogAvailability: options.catalogAvailability,
    customerAccounts: options.customerAccounts,
    organizations: options.organizations,
    adminUsers: options.adminUsers,
    assignmentLog: options.assignmentLog,
    adminRoles: options.adminRoles,
    ...(options.customFieldValues ? { customFieldValues: options.customFieldValues } : {}),
    ...(options.customFieldListFilter ? { customFieldListFilter: options.customFieldListFilter } : {}),
    assigneeEligibility,
    productVisibility: options.productVisibility,
    // Never absent: a failed marker read after a committed write is swallowed, so it must be said.
    log: options.log ?? consoleLogger,
    partyCandidates,
    ...(options.orderQuoteSource ? { orderQuoteSource: options.orderQuoteSource } : {}),
  });

  // `specs/228-bulk-owner-reassignment/` — the selection action on quotes, through the admin
  // service's own Commands and runner; the bell only while `admin_notifications` is present.
  const bulkAssignService = new QuoteBulkAssignService({
    admin: () => adminService,
    adminUsers: options.adminUsers,
    permissions: options.permissions,
    bell: options.delivery.bell,
    isPresent: options.delivery.isPresent,
    ...(options.log ? { log: { warn: (context: Record<string, unknown>, message: string) => options.log!.warn(context, message) } } : {}),
  });

  const expiryWorker = new RfqExpiryWorker({
    emFactory: options.emFactory,
    events: options.eventBus as RfqEventBus,
    eventService,
    notificationService,
    ...(options.notificationKick ? { notificationKick: options.notificationKick } : {}),
    resolveExpiryRule: options.resolveExpiryRule,
  });

  // `specs/179-rfq-and-customer-notifications/` WP-05, WP-08, WP-10 — delivery
  // of the records the writers above commit: the bell, the two e-mails, the
  // customer centre and the push to the buyer's devices.
  const deliveryService = new RfqNotificationDeliveryService({
    emFactory: options.emFactory,
    adapters: createChannelAdapters({
      adminUsers: options.adminUsers,
      permissions: options.permissions,
      customerAccounts: options.customerAccounts,
      orgWideViewerRoleIds: orgWideViewers,
      organizations: options.organizations,
      rootOf,
      bell: options.delivery.bell,
      centre: options.delivery.centre,
      push: options.delivery.push,
      translate: options.delivery.translate,
      sender: options.delivery.sender,
      channels: options.delivery.salesChannels,
      storefrontUrl: options.delivery.storefrontUrl,
      timeZone: options.delivery.timeZone,
    }),
    isPresent: options.delivery.isPresent,
    ...(options.log ? { log: (message: string, context: Record<string, unknown>) => options.log!.warn(context, message) } : {}),
  });

  // US5 — the `order.created.v1` reactor. `backend.ts` registers it through
  // `ctx.subscribe`, so a switched-off module completes no quote request.
  const orderCompletionReactor = createOrderCompletionReactor({
    emFactory: options.emFactory,
    orders: options.orders,
    eventService,
    defer: options.deferAfterCommit,
    stillPresent: options.isStillPresent,
    ...(options.log ? { log: { warn: (context: Record<string, unknown>, message: string) => options.log!.warn(context, message) } } : {}),
  });

  return {
    register: async (app: FastifyInstance): Promise<void> => {
      await registerQuoteRequestsCustomerRoutes(app, {
        rfqService,
        requireCustomer: options.requireCustomer,
        resolveCustomerContext: options.resolveCustomerContext,
        organizationPermissions: options.organizationPermissions,
        ...(options.assertOrganizationCanTransact
          ? { assertOrganizationCanTransact: options.assertOrganizationCanTransact }
          : {}),
      });
      await registerQuoteRequestsAdminRoutes(app, {
        adminService,
        requireAdmin: options.requireAdmin,
        requireAdminAny: options.requireAdminAny,
        resolveAdminContext: options.resolveAdminContext,
        listViewService,
        statusName: (status, language) => quoteRequestStatusName(options.delivery.translate, status, language),
        lineCatalog: options.lineCatalog,
        accessorySuggestions: options.accessorySuggestions,
        bulkAssign: bulkAssignService,
      });
      // D-166 — this module's one endpoint of the sales-rep pair, in this
      // module's own file. It used to `import()` `organizations`' route file
      // and register all four of its endpoints, which is what put a
      // `quote_requests` gate on the assignment screen and an entry in each
      // module's cross-module-import shard. The three endpoints that qualify an
      // organisation are registered by `organizations` from its own
      // `backend.ts` now, under a code that module declares.
      // Feature 146, US4 — the price-negotiation lock's controls and the
      // buyer's own read (`contracts/price-negotiation-api.md` §1 – §3).
      await registerQuoteRequestsNegotiationRoutes(app, {
        emFactory: options.emFactory,
        commandBus: options.commandBus,
        requireAdmin: options.requireAdmin,
        requireAdminAny: options.requireAdminAny,
        requireCustomer: options.requireCustomer,
        resolveCustomerContext: options.resolveCustomerContext,
        customerAccounts: options.customerAccounts,
        organizations: options.organizations,
        salesRepAssignment,
        negotiationPolicy: options.negotiationDisplay,
      });
      if (options.documentService) {
        await registerQuoteRequestDocumentRoutes(app, {
          service: options.documentService(),
          requireAdmin: options.requireAdmin,
          requireAdminAny: options.requireAdminAny,
          resolveAdminContext: options.resolveAdminContext,
        });
      }
      await registerQuoteRequestsSalesRepRoutes(app, {
        emFactory: options.emFactory,
        requireAdminAny: options.requireAdminAny,
        salesRepAssignment,
        quoteVisibility: options.quoteVisibility,
        organizations: options.organizations,
      });

      // Storefront-public Quote Requests settings (FR-032 / FR-033) so the
      // storefront can show/hide "Add to quote" buttons without going through
      // the admin-gated settings endpoint. Reads through `resolveBoolSetting`,
      // supplied by `backend.ts`, which already routes the two conditions D-43
      // allows to the module default.
      //
      // The policy — a settings outage must not hide "Add to quote" — is right
      // and stays. What was wrong is that a bare `catch` answered `true` for a
      // **switched-off module** too, which Constitution XVII rule 5 forbids: a
      // module that is off contributes no storefront element. So
      // `ModuleDisabledError` is re-thrown, and anything else is reported once
      // before the fail-open, because a fail-open nobody can see is the defect
      // this whole cluster is about.
      app.get('/api/v1/storefront/settings/quote-requests', async (_request, reply) => {
        reply.header('cache-control', 'public, max-age=60');
        try {
          const card = await options.resolveBoolSetting('show_add_to_quote_on_card');
          const pdp = await options.resolveBoolSetting('show_add_to_quote_on_pdp');
          return { data: { showAddToQuoteOnCard: card, showAddToQuoteOnPdp: pdp } };
        } catch (error) {
          if (error instanceof ModuleDisabledError) throw error;
          const name = (error as { name?: string }).name ?? 'Error';
          if (!storefrontFlagWarned.has(name)) {
            storefrontFlagWarned.add(name);
            app.log.warn(
              { err: error },
              '[quote_requests] storefront flag settings unreadable — showing the ' +
                'quote affordances (logged once per condition per process)',
            );
          }
          return { data: { showAddToQuoteOnCard: true, showAddToQuoteOnPdp: true } };
        }
      });
    },
    handle: (): QuoteRequestsModuleHandle => ({
      orderCompletionReactor,
      expiryWorker,
      deliveryService,
      rfqService,
      adminService,
      salesRepAssignment,
      partyCandidates,
      partiesFill,
    }),
  };
}

export type { CustomerContextResolver, AdminContextResolver, RequireCustomerGuard, FastifyRequest };
