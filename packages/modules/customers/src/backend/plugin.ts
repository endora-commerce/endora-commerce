import type { FastifyInstance } from 'fastify';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { AuditPort, AuditRedactionPort, SchemaExtensionReads } from '@endora-commerce/platform/kernel';
import { CustomerRegistrationService } from './services/customer-registration-service.js';
import { AddressBookRetirementService } from './services/address-book-retirement-service.js';
import { CustomerDefaultsService } from './services/customer-defaults-service.js';
import {
  CustomerAuthorityService,
  type SalesRepVisibility,
} from './services/customer-authority-service.js';
import { CustomerModerationService } from './services/customer-moderation-service.js';
import { CustomerAdminQueryService } from './services/customer-admin-query-service.js';
import { CustomerOrgAssignmentService } from './services/customer-org-assignment-service.js';
import { CustomerDeletionService } from './services/customer-deletion-service.js';
import { CustomerPresenceService } from './services/customer-presence-service.js';
import { AnonymizationSweepWorker } from './workers/anonymization-sweep-worker.js';
import type {
  AddressReadPort,
  AddressServicePort,
  AuthSessionPort,
  AuthSessionReadPort,
  CartAnonymizationPort,
  CartQueryPort,
  EmailDeliveryAnonymizationPort,
  CustomFieldDefinitionReadPort,
  CustomFieldValuePort,
  CustomerAccountAdminSearchPort,
  CustomFieldListFilterPort,
  CustomerAccountCommandPort,
  BuyerSelfServiceCallGrant,
  MembershipPort,
  CustomerAccountPreferencePort,
  CustomerAccountReadPort,
  CustomerAuthPort,
  CustomerGroupReadPort,
  CustomerPasswordResetPort,
  DefaultPreferencePort,
  EmailMailerPort,
  TemplateEmailPort,
  ImpersonationPort,
  OrderListPort,
  OrderReadPort,
  OrganizationDetailsPort,
  OrganizationPermissionPort,
  OrganizationRoleReadPort,
  PersonalOrganizationPort,
  CustomerEmailVerificationPort,
  CustomerSignInCompletionPort,
  RfqCustomerPort,
  CommunicationConsentPort,
  VatValidator,
} from '@endora-commerce/contracts';
import { registerCustomersRegisterRoutes } from './routes.register.js';
import {
  registerCustomersSelfRoutes,
  type RequireCustomerGuard,
  type ResolveCustomerActor,
} from './routes.self.js';
import {
  registerCustomersAdminRoutes,
  type RequireAdminGuard,
  type ResolveModerationActor,
  type CustomersAdminDeps,
} from './routes.admin.js';

/**
 * The attach function this module hands its composition root.
 *
 * Typed on `fastify`'s own `FastifyInstance` rather than on the platform's
 * `ModulePlugin`, which `contracts/host-package.md` §1.4g classifies **A**: the
 * host does not publish it, so a packaged module cannot name it. The
 * already-packaged `quote_requests` types its attach function the same way.
 */
type ModuleAttach = (app: FastifyInstance) => Promise<void>;

/**
 * Customers module composition root (feature 040).
 *
 * Orchestrates the customer-lifecycle surfaces over the existing data
 * modules. Sibling services are injected from `composition.ts` so the module
 * never imports another module's internals (Constitution Principle I).
 */
export interface CustomersModuleOptions {
  /**
   * Feature 072 (T094) — `customer_accounts` owns these now. Injected rather
   * than built here, because this host and `organizations` each built their own and the
   * MFA argument differed between them.
   */
  customerAuthService: CustomerAuthPort;
  passwordResetService: CustomerPasswordResetPort;
  emFactory: () => EntityManager;
  /**
   * `auth`'s published session port, resolved under the name the contract
   * publishes (D-98.2 / issue #196). It used to be the `SessionService`
   * class, resolved as `sessionService`: the three calls this host makes —
   * `createSession`, `destroyAllForCustomer`, `listRecentlyActiveCustomers`
   * — are all on {@link AuthSessionPort}, so nothing needed the class.
   *
   * It was one of two options over the same port until this module's Phase-C
   * cut: the duplicate existed only to feed the `ImpersonationService` this
   * host built itself, and that instance is now `admin_users`' port.
   */
  sessionService: AuthSessionPort;
  /**
   * `admin_users`' published impersonation seam (feature 075). This host used
   * to construct a **second** `ImpersonationService` from an import of that
   * module's directory, over the port `admin_users`' own Phase-C cut published
   * for it — so the machinery ran here whether its owner was present or not.
   * The port is gated: a switched-off `admin_users` answers 503
   * `MODULE_DISABLED` at the seam instead of minting a session.
   */
  impersonationPort: ImpersonationPort;
  /**
   * `auth`'s published read over the session table, for the online-customers
   * panel. The panel *reports* on sessions rather than managing them, which is
   * why it is a separate port from {@link AuthSessionPort} — and why this
   * module no longer needs `Session` to answer "when was this account last
   * seen".
   */
  authSessionReadPort: AuthSessionReadPort;
  customerAccountReadPort: CustomerAccountReadPort;
  /** Issue #652 (D-292) — the buyer's e-mail-language write, for the self-service route. */
  customerAccountPreferencePort: CustomerAccountPreferencePort;
  /**
   * Feature 075, Phase C — the rest of `customer_accounts`' published surface
   * this module's own screens run on: the lifecycle writes it used to perform
   * by mutating that module's entity, the admin list's query, and the group
   * names beside it.
   *
   * Since `specs/186-aggregate-ports/` (issue #1822) the writes are
   * `customerAccountCommandPort`'s — block, unblock, delete, restore, the
   * group, the custom-field patch, the standalone registration and the
   * retention scrub. The two Organization moves are `membershipPort`'s
   * (`specs/191-membership-join-requests/` T027).
   */
  customerAccountCommandPort: CustomerAccountCommandPort;
  /**
   * `specs/189-command-middleware/` D-296.15 — the grant `registerModule`
   * received from `ctx.buyerSelfServiceCallGrant` to claim the storefront
   * registration as a buyer's own write on `customerAccountCommandPort`.
   */
  registrationBuyerSelfService: BuyerSelfServiceCallGrant;
  membershipPort: Pick<MembershipPort, 'changeOrganization' | 'detachToPersonal'>;
  customerAccountAdminSearchPort: CustomerAccountAdminSearchPort;
  customerGroupReadPort: CustomerGroupReadPort;
  /**
   * `organizations`' published surface: the row-level read the admin list and
   * the assignment screen ask for names and existence with, and the personal
   * organisation a B2C registration provisions — which is also what the
   * retention sweep cascades onto.
   */
  organizationDetailsPort: OrganizationDetailsPort;
  personalOrganizationPort: PersonalOrganizationPort;
  customerSignInCompletionPort: CustomerSignInCompletionPort;
  customerEmailVerificationPort: CustomerEmailVerificationPort;
  /**
   * `organizations`' role read (`specs/170-organization-roles/` WP-02b): the
   * target's predefined role an account moved to a company lands on (owner
   * ruling PR-11), the administrator role the depletion guards ask about, and
   * — WP-03 — the role the self-service profile and the impersonation answer
   * name (FR-008).
   */
  organizationRoleReadPort: Pick<OrganizationRoleReadPort, 'predefinedRoleId' | 'roleRef'>;
  /** `organizations`' answer to "what may this member do" — the self-service profile's permissions (FR-056). */
  organizationPermissionPort: Pick<OrganizationPermissionPort, 'effective'>;
  /**
   * `addresses`' published read: the customer's Organization book — every
   * customer's one address book since `specs/173-b2c-address-book-merge/`.
   */
  addressReadPort: AddressReadPort;
  /**
   * `addresses`' published write (`specs/173-b2c-address-book-merge/`): the
   * retirement job moves B2C personal-book rows through it, and the retention
   * sweep anonymizes a scrubbed personal Organization's addresses with it.
   */
  addressServicePort: AddressServicePort;
  /**
   * Which organizations the acting staff member may see —
   * `organizations`' `organizationSalesRepScopePort` (issue #108).
   *
   * Injected rather than built here. This module used to construct its own
   * `SalesRepAssignmentService` from an entity-manager factory and an audit log,
   * and that class's third argument — the feature-056 subtree deps — is
   * optional, so omitting it compiled and quietly reverted every
   * staff-authority decision to the flat pre-056 rule: a rep holding
   * `organizations:rollup` could not act on a customer belonging to a
   * descendant of an organization assigned to them.
   */
  salesRepVisibility: SalesRepVisibility;
  requireCustomer: RequireCustomerGuard;
  resolveCustomerActor: ResolveCustomerActor;
  /** Reads `customers.allow_registration_without_organization` for the request's channel. */
  resolveAllowRegistrationWithoutOrganization: () => Promise<boolean>;
  /**
   * `orders`' published list, which the self-service history panel and the
   * admin customer-detail orders panel both read (feature 075). It replaces
   * `Pick<OrderListService, 'list'>` over a late-bound accessor: the port keeps
   * the accessor's timing, because `orders` builds the service inside its
   * plugin body, and answers a call made before that with a 503 rather than a
   * `null` two route files had to remember to check.
   */
  orderList: OrderListPort;
  /**
   * `orders`' row-level read. Only the customer-detail header's sales-channel
   * list uses it, and that list was an `em.find(Order, …)` in this module until
   * feature 080's T048 (D-169) — a plain read of another module's table, so a
   * read-port method rather than an `EntityManager`-taking apply port.
   */
  orderReadPort: OrderReadPort;
  rfqService: RfqCustomerPort;
  /** `customer_accounts`' consent register, for the customer's record (issue #2986). */
  communicationConsentPort: Pick<CommunicationConsentPort, 'history'>;
  auditLogService: AuditPort;
  /**
   * The platform-owned audit redaction (issue #844): the retention sweep
   * erases the anonymised subject's audit history through it.
   */
  auditRedactionService: AuditRedactionPort;
  /**
   * `quick_order`'s ordering defaults, which the customer-detail screen and
   * self-service profile render and edit (issue #216).
   *
   * A **binding** dependency: the port's own contract says the seam fails
   * closed when `quick_order` is off, and this module used to answer the same
   * question out of a second instance it constructed itself — which read the
   * table whether the owner was present or not.
   */
  defaultPreferencePort: DefaultPreferencePort;
  requireAdmin: RequireAdminGuard;
  resolveModerationActor: ResolveModerationActor;
  /** VAT/NIP validator port (VIES / Biała lista in production). */
  vatValidator: VatValidator;
  mailer: EmailMailerPort;
  /**
   * `transactional_emails`' template sender (issue #1295): the operator-triggered
   * password-reset e-mail renders through it. Absent, or answering `false` for
   * a code with no definition, the plain {@link mailer} sends an English one.
   */
  templateEmail?: TemplateEmailPort;
  /**
   * `carts`' reporting read: the account's current cart and its abandoned ones,
   * for the customer-detail panel. This host used to build a second
   * `CartQueryService` from an import of that module's directory (feature 075).
   */
  cartQueryPort: CartQueryPort;
  /**
   * `carts`' step in the anonymisation sweep (issue #920): the reasons
   * operators and approvers wrote about the account's carts are erased.
   */
  cartAnonymizationPort: CartAnonymizationPort;
  /**
   * `email`'s step in the anonymisation sweep (issue #928): the records of the
   * e-mails sent to the account lose the address, the subject and the envelope.
   */
  emailDeliveryAnonymizationPort: EmailDeliveryAnonymizationPort;
  /** Base URL for the storefront set-password link in reset emails. */
  storefrontAddressFor: CustomersAdminDeps['storefrontAddressFor'];
  /** Feature 167 — the channel admin-sent storefront links are composed for (system default). */
  linkChannel?: CustomersAdminDeps['linkChannel'];
  /** Reads `customers.deletion_retention_days`. */
  resolveDeletionRetentionDays: () => Promise<number>;
  /** Reads `customers.presence_freshness_minutes`. */
  resolvePresenceFreshnessMinutes: () => Promise<number>;
  /**
   * Feature 055 — validates Customer custom-field values on the admin edit
   * path. The persistence is `customer_accounts`': its lifecycle port runs the
   * Command and takes this validator as the merge (feature 075).
   */
  customFieldValues?: CustomFieldValuePort;
  /**
   * `specs/193-admin-form-extensions/` FR-015 — the platform's
   * extension-attribute reader, for `?extensions=` on the customer detail.
   * Optional so a composition without it serves the read unchanged.
   */
  schemaExtensionReads?: SchemaExtensionReads;
  /**
   * `specs/193-admin-form-extensions/` D-300.56 — `custom_fields`' definitions,
   * which decide what `extensions` means on the custom-field write.
   */
  customFieldDefinitions?: Pick<CustomFieldDefinitionReadPort, 'listForEntity'>;
  /**
   * Issue #1903 — `custom_fields`' list-filter port: the Customer
   * custom fields the admin list offers as filters, and their condition.
   * Absent, the list offers none and refuses any it is sent.
   */
  customFieldListFilter?: CustomFieldListFilterPort;
}

export interface CustomersModuleHandle {
  registrationService: CustomerRegistrationService;
  anonymizationSweepWorker: AnonymizationSweepWorker;
  /** The release-1 personal-address-book retirement (`specs/173-b2c-address-book-merge/`). */
  addressBookRetirement: AddressBookRetirementService;
  /**
   * Exposed so the sales-rep scope this module *uses* can be asserted (issue
   * #108). The defect it closes was invisible to `tsc` and to every route test,
   * because a flat scope answers plausibly — just not with the roll-up.
   */
  authorityService: CustomerAuthorityService;
}

export function customersModule(options: CustomersModuleOptions): {
  plugin: ModuleAttach;
  handle: () => CustomersModuleHandle;
} {
  const customerAuthService = options.customerAuthService;
  const registrationService = new CustomerRegistrationService({
    accounts: options.customerAccountCommandPort,
    sessionService: options.sessionService,
    resolveAllowRegistrationWithoutOrganization:
      options.resolveAllowRegistrationWithoutOrganization,
    buyerSelfService: options.registrationBuyerSelfService,
  });
  const addressBookRetirement = new AddressBookRetirementService({
    emFactory: options.emFactory,
    accounts: options.customerAccountReadPort,
    organizations: options.organizationDetailsPort,
    addresses: options.addressServicePort,
    auditLog: options.auditLogService,
  });
  const customerDefaultsService = new CustomerDefaultsService(
    options.defaultPreferencePort,
    options.addressReadPort,
  );
  const authorityService = new CustomerAuthorityService(options.salesRepVisibility);
  // `specs/186-aggregate-ports/` (#1822) — the block's depletion guard and its
  // session revocation are inside `customer_accounts`' Command now.
  const moderationService = new CustomerModerationService(
    options.customerAccountReadPort,
    options.customerAccountCommandPort,
    authorityService,
  );
  const queryService = new CustomerAdminQueryService(customerDefaultsService, {
    accounts: options.customerAccountReadPort,
    accountSearch: options.customerAccountAdminSearchPort,
    organizations: options.organizationDetailsPort,
    customerGroups: options.customerGroupReadPort,
    orders: options.orderReadPort,
    ...(options.customFieldListFilter ? { customFieldListFilter: options.customFieldListFilter } : {}),
  });
  const orgAssignmentService = new CustomerOrgAssignmentService(
    options.customerAccountReadPort,
    options.membershipPort,
    options.organizationDetailsPort,
    authorityService,
    options.organizationRoleReadPort,
    options.customerAccountCommandPort,
  );
  const deletionService = new CustomerDeletionService(
    options.customerAccountReadPort,
    options.customerAccountCommandPort,
    options.personalOrganizationPort,
    authorityService,
    options.addressServicePort,
    options.resolveDeletionRetentionDays,
    addressBookRetirement,
    options.cartAnonymizationPort,
    options.emailDeliveryAnonymizationPort,
    {
      redaction: options.auditRedactionService,
      addressReads: options.addressReadPort,
      retiredAddressBook: addressBookRetirement,
    },
  );
  const presenceService = new CustomerPresenceService(
    {
      listRecentlyActiveCustomers: (windowMinutes) =>
        options.sessionService.listRecentlyActiveCustomers(windowMinutes),
    },
    options.authSessionReadPort,
    options.resolvePresenceFreshnessMinutes,
    options.customerAccountReadPort,
  );
  const passwordResetService = options.passwordResetService;
  const anonymizationSweepWorker = new AnonymizationSweepWorker(
    deletionService,
    options.resolveDeletionRetentionDays,
  );

  const plugin: ModuleAttach = async (app) => {
    await registerCustomersRegisterRoutes(app, {
      registrationService,
      signInCompletion: options.customerSignInCompletionPort,
      emailVerification: options.customerEmailVerificationPort,
    });
    await registerCustomersSelfRoutes(app, {
      accounts: options.customerAccountReadPort,
      organizationRoles: options.organizationRoleReadPort,
      organizationPermissions: options.organizationPermissionPort,
      requireCustomer: options.requireCustomer,
      resolveCustomerActor: options.resolveCustomerActor,
      customerAuthService,
      orderList: options.orderList,
      rfqService: options.rfqService,
      customerDefaultsService,
      preferences: options.customerAccountPreferencePort,
    });
    await registerCustomersAdminRoutes(app, {
      accounts: options.customerAccountReadPort,
      organizationRoles: options.organizationRoleReadPort,
      accountWrites: options.customerAccountCommandPort,
      requireAdmin: options.requireAdmin,
      resolveModerationActor: options.resolveModerationActor,
      moderationService,
      queryService,
      orgAssignmentService,
      organizationAddresses: options.addressReadPort,
      addressBookRetirement,
      cartQueryService: options.cartQueryPort,
      orderList: options.orderList,
      rfqService: options.rfqService,
      communicationConsents: options.communicationConsentPort,
      vatValidator: options.vatValidator,
      impersonationService: options.impersonationPort,
      deletionService,
      presenceService,
      passwordResetService,
      mailer: options.mailer,
      ...(options.templateEmail ? { templateEmail: options.templateEmail } : {}),
      storefrontAddressFor: options.storefrontAddressFor,
      ...(options.linkChannel ? { linkChannel: options.linkChannel } : {}),
      ...(options.customFieldValues ? { customFieldValues: options.customFieldValues } : {}),
      ...(options.schemaExtensionReads ? { schemaExtensionReads: options.schemaExtensionReads } : {}),
      ...(options.customFieldDefinitions ? { customFieldDefinitions: options.customFieldDefinitions } : {}),
      emFactory: options.emFactory,
    });
  };

  return {
    plugin,
    handle: () => ({ registrationService, anonymizationSweepWorker, addressBookRetirement, authorityService }),
  };
}
