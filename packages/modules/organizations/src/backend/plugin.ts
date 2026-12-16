import type { OrganizationRoleCache } from './services/organization-role-cache.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  AddressServicePort,
  CartMergeOutcome,
  CustomFieldListFilterPort,
  CustomFieldValuePort,
  CustomerAccountMemberCommandPort,
  CustomerAccountCommandPort,
  CustomerAccountReadPort,
  CustomerAuthPort,
  CustomerPasswordResetPort,
  CustomerAccountRoleCommandPort,
  CustomerRolePort,
  EmailMailerPort,
  OrganizationPermissionPort,
  OrganizationRoleReadPort,
  TranslationLanguage,
} from '@endora-commerce/contracts';
import type { EventBus } from '@endora-commerce/platform/events';
import type { OrganizationModerationService } from './services/organization-moderation-service.js';
import type { OrganizationRestrictionService } from './services/organization-restriction-service.js';
import type { OrganizationEffectivePriceListsService } from './services/organization-effective-pricelists-service.js';
import type { OrganizationTaxIdValidationService } from './services/organization-tax-id-validation-service.js';
import {
  RegistrationService,
  type OrganizationEventBus,
  type RegistrationJoinRequests,
  type RegistrationRegistryLookup,
} from './services/registration-service.js';
import { EmailVerificationService, type EmailVerificationJoinRequests } from './services/email-verification-service.js';
import { InvitationService } from './services/invitation-service.js';
import { noopOrgTemplateEmail, type OrgTemplateEmail } from './services/org-template-email.js';
import type {
  AuditPort,
  SalesChannelMembershipPort,
  SchemaExtensionReads,
} from '@endora-commerce/platform/kernel';
import { registerOrganizationsPublicRoutes } from './routes.public.js';
import { createStorefrontOriginResolver } from './services/storefront-origin.js';
import { registerOrganizationsCustomerRoutes } from './routes.customer.js';
import { registerOrganizationsStorefrontRoutes } from './routes.storefront.js';
import { OrganizationContextService } from './services/organization-context-service.js';
import { registerMembersRoutes } from './routes.members.js';
import { registerOrganizationsAdminRoutes } from './routes.admin.js';
import { registerOrganizationRoleRoutes } from './routes.roles.js';
import { registerOrganizationCustomFieldRoutes } from './routes.custom-fields.js';
import { registerOrganizationAdminRoleRoutes } from './routes.admin-roles.js';
import type { OrganizationRoleService } from './services/organization-role-service.js';
import { OrganizationTreeService } from './services/organization-tree-service.js';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { OrganizationBuyerSelfServiceGrants } from './buyer-self-service-grants.js';
import type { RequireAdminAnyFactory } from '@endora-commerce/platform/kernel';
import type { DictionaryValidator, SalesRepAssignmentPort } from '@endora-commerce/contracts';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import type { ModuleTranslate } from './services/moderation-evaluation-reads.js';
import type { OrganizationsTranslate } from './services/organizations-prose.js';
import type { PasswordResetRequestProducer } from './workers/password-reset-request-worker.js';
import type { PasswordResetThrottleNotices } from './services/password-reset-throttle-notices.js';
import type { InvitationCreateLimit } from './services/invitation-create-limit.js';

/**
 * Composition root for the organizations + customer_accounts + addresses
 * module family. One plugin registers all three because their routes share
 * the same auth flow and serializers.
 */

export interface OrganizationsModuleOptions {
  /**
   * `specs/189-command-middleware/` D-296.14 — the grants `registerModule`
   * received for this module's `buyerSelfServiceActions`; the registration's
   * Commands carry them.
   */
  buyerSelfServiceGrants: OrganizationBuyerSelfServiceGrants;
  /**
   * Feature 072 (T094) — `customer_accounts` owns these now. Injected rather
   * than built here, because this host and `customers` each built their own and the
   * MFA argument differed between them.
   */
  customerAuthService: CustomerAuthPort;
  passwordResetService: CustomerPasswordResetPort;
  customerRoleService: CustomerRolePort;
  /**
   * `customer_accounts`' published read (feature 075, Phase C). Registration,
   * invitation accept, the member panel, `GET /me` and the Org-Admin gate all
   * reached this module's entity directly before the cut.
   */
  customerAccountRead: CustomerAccountReadPort;
  /**
   * `customer_accounts`' child-Command factories: registration's first account
   * is a child of its `organization.register` Command
   * (`specs/176-command-hooks-outbox/` FR-002), and the verification link's
   * stamp a child of `organization.email_verified` (issue #2128).
   */
  customerAccountCommands: CustomerAccountMemberCommandPort;
  /**
   * `specs/186-aggregate-ports/` US3 (issue #1822) — the CustomerAccount
   * aggregate port the operator's member panel runs its writes through: create,
   * role, roll-up, profile, removal and the break-glass recovery — and, since
   * `customerAccountMemberWritePort` lost them in 0.114.0, the invitation
   * accept's account and the e-mail verification stamp.
   */
  customerAccountCommandPort: CustomerAccountCommandPort;
  /**
   * Feature 170 (`specs/170-organization-roles/` WP-02a) — role management and
   * this module's own permission port, behind the storefront and operator role
   * routes. The port is a thunk, resolved per request.
   */
  roleService: OrganizationRoleService;
  /** `specs/177-tax-id-scope/` — dropped and announced after a conversion commits. */
  roleCache?: Pick<OrganizationRoleCache, 'dropAndAnnounce'>;
  organizationPermissions: () => OrganizationPermissionPort;
  /**
   * WP-03 — the role as every member response names it (FR-008), and
   * `customer_accounts`' `customer_account.change_role` factory the member
   * routes run on the bus (research R-22).
   */
  organizationRoles: OrganizationRoleReadPort;
  customerAccountRoles: CustomerAccountRoleCommandPort;
  /**
   * The language the template invitation e-mail is sent in — the
   * system-default sales channel's, as `templateEmailPort` resolves it, reduced
   * to an enabled translation language (issue #2457) — for the role label it
   * shows (#667, FR-008).
   */
  resolveEmailLanguage: () => Promise<TranslationLanguage>;
  emFactory: () => EntityManager;
  eventBus: EventBus;
  requireCustomer: (req: FastifyRequest, reply: unknown) => Promise<void>;
  resolveCustomerContext: (req: FastifyRequest) => {
    customerAccountId: string;
    organizationId: string;
    impersonatorAdminUserId?: string | null;
  };
  /** Expose the /api/v1/_test/latest-verification-token probe (test-only). */
  exposeTestProbe?: boolean;
  /**
   * Optional post-login hook — the commerce module uses this to merge
   * carts; the comparisons module uses it to adopt the customer's
   * anonymous Comparison (R-2). Each token is extracted from the request
   * cookies if present and forwarded to the hook. The optional
   * `cartMerge` return field carries the outcome of the cart-merge step
   * back to the login route so it can serialise the result for the
   * storefront (feature 037-cart-merge-on-login).
   */
  onLogin?: (ctx: {
    customerAccountId: string;
    /** Null for no-org Customer accounts (feature 026 US2). */
    organizationId: string | null;
    anonymousCartToken?: string;
    /** `compare_token` cookie value, if the caller was building an anonymous comparison. */
    anonymousCompareToken?: string;
    /**
     * Issue #1188 — the channel the sign-in belongs to when its request carries
     * none (the federated callback). Absent: the request's resolved channel.
     */
    salesChannelId?: string;
  }) => Promise<{ cartMerge?: CartMergeOutcome }>;
  /** Admin gate for /admin/organizations routes. */
  requireAdmin?: RequireAdminFactory;
  /** Read-only org routes accept `customers:read` OR `customers:manage`. */
  requireAdminAny?: RequireAdminAnyFactory;
  /**
   * Transport for the invitation and verification e-mails.
   *
   * Required since feature 075's Phase C. It defaulted to `new ConsoleMailer()`
   * — a value import of `email`'s driver — and the default has had no reachable
   * caller since the container started resolving `emailMailer` for every
   * composition: an omitted mailer would mean an e-mail nobody receives and a
   * registration that reports it as sent.
   */
  mailer: EmailMailerPort;
  /**
   * Feature 047 / 072 (T120) — the template-routed sender, supplied by
   * `transactional_emails` through `templateEmailPort`. Absent, every
   * template-routed send falls back to the legacy in-code builder.
   */
  templateEmail?: OrgTemplateEmail;
  // `resolveScopeSalesChannelId` and `resolveSalesChannelLanguage` were here
  // until T120. They existed only to feed the template adapter this module used
  // to assemble; `transactional_emails` resolves both inside the one adapter it
  // now owns.
  /** Storefront base URL for the invitation accept link. */
  storefrontBaseUrl?: string;
  /**
   * Issue #1371 — a channel's `sales_channels.storefront_url`, the storefront
   * the self-service password-reset link opens. Absent, or answering nothing
   * usable: {@link storefrontBaseUrl}.
   */
  readChannelStorefrontUrl?: (salesChannelId: string) => Promise<string | null>;
  /**
   * Issue #1422 — the queue a self-service password-reset request is put on;
   * the worker process looks the address up, mints the token and sends the link.
   */
  passwordResetRequests: Pick<PasswordResetRequestProducer, 'enqueue' | 'enqueueThrottled'>;
  /**
   * Owner ruling of 2026-12-09 — admits one `throttled` job per address per
   * delay when the throttle refuses a reset request.
   */
  passwordResetThrottleNotices: Pick<PasswordResetThrottleNotices, 'claim' | 'release'>;
  /**
   * The storefront invitation limit, counted in Redis so every API process of
   * a deployment spends one budget per Organization.
   */
  invitationCreateLimit: Pick<InvitationCreateLimit, 'take'>;
  /** Required when `requireAdmin` is set — audit trail for admin org mutations. */
  auditLogService?: AuditPort;
  /**
   * Required when `requireAdmin` is set (issue #698) — who may reach an
   * Organization's `/admin/organizations/:id` routes: `organizationSalesRepScopePort`.
   */
  salesRepScope?: Pick<SalesRepAssignmentPort, 'canSeeOrganization'>;
  dictionaryValidator?: DictionaryValidator;
  /** Resolved from the container since feature 072 (T090) — one instance, always armed. */
  addressService: AddressServicePort;
  /**
   * Feature 026 — moderation service that owns approve / reject / block /
   * unblock. When provided alongside `requireAdmin`, the matching admin
   * endpoints are mounted; otherwise only the legacy PATCH endpoint runs.
   */
  moderationService?: OrganizationModerationService;
  /**
   * Feature 026 US4 — restriction service that owns the per-Organization
   * payment / delivery / warehouse allow-lists. When provided alongside
   * `requireAdmin`, the matching admin endpoints are mounted.
   */
  restrictionService?: OrganizationRestrictionService;
  /**
   * Feature 026 US5 — service returning the Price Lists currently
   * applicable to an Organization. Mounts the
   * `/applicable-price-lists` admin endpoint when provided.
   */
  effectivePriceListsService?: OrganizationEffectivePriceListsService;
  /**
   * Feature 026 US7 — service that runs VAT-ID validation via VIES /
   * Ministerstwo Finansów. Mounts the `/vat-validations` admin endpoints
   * when provided.
   */
  taxIdValidationService?: OrganizationTaxIdValidationService;
  /**
   * Feature 055 — validates + reads organization custom-field values on the
   * admin edit path; feature 175 — and the buyer's values at registration and
   * the values of the admin Organization and member creates; and the buyer's
   * read and edit on their account (`organization.account`). Absent, the
   * `/api/v1/organizations/mine/custom-fields` routes are not mounted.
   */
  customFieldValues?: CustomFieldValuePort;
  /**
   * Issue #1903 — `custom_fields`' list-filter port, for the admin
   * Organizations list's custom-field filters.
   */
  customFieldListFilter?: CustomFieldListFilterPort;
  /**
   * `specs/178-extensible-columns/` FR-051 — the platform's reader of declared
   * extension columns, for `?extensions=` on the admin detail and list reads.
   */
  schemaExtensionReads?: SchemaExtensionReads;
  /**
   * The Command Bus (Principle XIII): the org-hierarchy tree mutations
   * (`organization.set_parent` / `organization.move`, feature 056) and, since
   * `specs/170-organization-roles/` WP-03, the invitation and member-role
   * Commands. Required since WP-03 — the member routes cannot write without it.
   */
  commandBus: CommandBus;
  /**
   * Feature 154 — the kernel's channel-membership writer, which binds a
   * registered Organization to the channel of the store it registered on (the
   * system default without one), and backs the admin *Sales channels*
   * endpoints and the admin create.
   */
  /**
   * This module's bundle (`_i18n`'s `adminI18nService`), for the customer-safe
   * moderation sentences the storefront endpoints answer in the request's
   * language (issue #95). Absent, they are answered in English.
   */
  translate?: OrganizationsTranslate;
  /**
   * `specs/188-policy-points/` FR-041 — any module's bundle, for the moderation
   * reasons the admin queue and history label. Absent, they answer the codes.
   */
  translateModule?: ModuleTranslate;
  salesChannelMembership?: Pick<
    SalesChannelMembershipPort,
    'bindToDefaultIfEmpty' | 'replaceChannelsForEntity' | 'listChannelsForEntity'
  >;
  /**
   * Feature 173 — the switch and the ticket store, so a registration carrying a
   * lookup reference persists the registry snapshot (research R-13).
   */
  registryLookup?: RegistrationRegistryLookup;
  /**
   * `specs/191-membership-join-requests/` WP-3 — the registration-conflict
   * policy and the join path, and the submit on confirmation. Absent, an
   * existing tax ID is refused as before and confirming submits nothing.
   */
  joinRequests?: {
    readonly registration: RegistrationJoinRequests;
    readonly verification: EmailVerificationJoinRequests;
    /** WP-5 — the members list's `pendingJoinRequestCount` (`storefront-api.md` §3). */
    readonly pendingCount?: (organizationId: string) => Promise<number>;
  };
}

export function organizationsModule(options: OrganizationsModuleOptions) {
  return async (app: FastifyInstance): Promise<void> => {
    const mailer = options.mailer;
    // Feature 072 (T120) — supplied rather than assembled. This used to build
    // its own adapter from three options; `transactional_emails` owns the
    // implementation now and every module that sends template-routed mail
    // resolves the same one.
    const orgTemplateEmail = options.templateEmail ?? noopOrgTemplateEmail;
    const storefrontBaseUrl = options.storefrontBaseUrl ?? 'http://localhost:3000';
    const latestTokenByEmail = new Map<string, string>();
    const accountPorts = {
      read: options.customerAccountRead,
      write: options.customerAccountCommandPort,
    };
    // `specs/176-command-hooks-outbox/` — registration is one
    // `organization.register` Command; the first account is its child.
    const registrationService = new RegistrationService({
      emFactory: options.emFactory,
      commandBus: options.commandBus,
      events: options.eventBus as OrganizationEventBus,
      accounts: { read: options.customerAccountRead, commands: options.customerAccountCommands },
      buyerSelfServiceGrants: options.buyerSelfServiceGrants,
      ...(options.dictionaryValidator ? { dictionaryValidator: options.dictionaryValidator } : {}),
      ...(options.salesChannelMembership ? { channelMembership: options.salesChannelMembership } : {}),
      ...(options.registryLookup ? { registryLookup: options.registryLookup } : {}),
      // Feature 175 — the buyer's custom-field values (research R-5).
      ...(options.customFieldValues ? { customFieldValues: options.customFieldValues } : {}),
      ...(options.joinRequests ? { joinRequests: options.joinRequests.registration } : {}),
    });
    // Issue #2128 — one `organization.email_verified` Command; the account's
    // stamp and the join request's submit are its children.
    const verificationService = new EmailVerificationService({
      emFactory: options.emFactory,
      commandBus: options.commandBus,
      accounts: { read: options.customerAccountRead, commands: options.customerAccountCommands },
      ...(options.joinRequests ? { joinRequests: options.joinRequests.verification } : {}),
    });
    const customerAuthService = options.customerAuthService;
    const invitationService = new InvitationService({
      emFactory: options.emFactory,
      accounts: accountPorts,
      commandBus: options.commandBus,
      mailer,
      acceptBaseUrl: storefrontBaseUrl,
      events: options.eventBus as OrganizationEventBus,
      templateEmail: orgTemplateEmail,
      ...(options.translate ? { translate: options.translate } : {}),
      resolveEmailLanguage: options.resolveEmailLanguage,
      // 189 D-296.15 — the caller grant the account create is claimed with.
      buyerSelfService: options.buyerSelfServiceGrants.invitationAccountCreate,
    });
    const roleService = options.customerRoleService;
    const passwordResetService = options.passwordResetService;
    const addressService = options.addressService;
    const latestInvitationToken: { value: string | null } = { value: null };

    await registerOrganizationsPublicRoutes(app, {
      registrationService,
      verificationService,
      customerAuthService,
      passwordResetService,
      exposeTestProbe: options.exposeTestProbe ?? false,
      latestTokenByEmail,
      mailer,
      templateEmail: orgTemplateEmail,
      storefrontBaseUrl,
      storefrontOriginFor: createStorefrontOriginResolver(
        options.readChannelStorefrontUrl ?? (async () => null),
        storefrontBaseUrl,
      ),
      passwordResetRequests: options.passwordResetRequests,
      passwordResetThrottleNotices: options.passwordResetThrottleNotices,
      organizationRoles: options.organizationRoles,
      organizationPermissions: options.organizationPermissions,
      ...(options.onLogin ? { onLogin: options.onLogin } : {}),
    });
    await registerOrganizationsCustomerRoutes(app, {
      customerAuthService,
      addressService,
      customerAccountRead: options.customerAccountRead,
      requireCustomer: options.requireCustomer,
      resolveCustomerContext: options.resolveCustomerContext,
      resolveCustomerActorOptionalOrg: resolveOptionalOrgContext,
      emFactory: options.emFactory,
      organizationRoles: options.organizationRoles,
      organizationPermissions: options.organizationPermissions,
      ...(options.translate ? { translate: options.translate } : {}),
    });
    if (options.restrictionService) {
      await registerOrganizationsStorefrontRoutes(app, {
        contextService: new OrganizationContextService(options.emFactory),
        restrictionService: options.restrictionService,
        requireCustomer: options.requireCustomer,
        // The preflight endpoint must accept no-org Customers (they receive
        // platform defaults). We read the actor decoration directly rather
        // than going through `resolveCustomerContext`, which throws 422 for
        // no-org callers — that behavior is correct for order placement and
        // RFQ submission but wrong here.
        resolveCustomerContext: resolveOptionalOrgContext,
        ...(options.translate ? { translate: options.translate } : {}),
      });
    }
    await registerMembersRoutes(app, {
      invitationService,
      roleService,
      customerAccountRead: options.customerAccountRead,
      organizationPermissions: options.organizationPermissions,
      organizationRoles: options.organizationRoles,
      customerAccountRoles: options.customerAccountRoles,
      commandBus: options.commandBus,
      requireCustomer: options.requireCustomer,
      resolveCustomerContext: options.resolveCustomerContext,
      exposeTestProbe: options.exposeTestProbe ?? false,
      latestInvitationToken,
      invitationCreateLimit: options.invitationCreateLimit,
      ...(options.joinRequests?.pendingCount ? { pendingJoinRequestCount: options.joinRequests.pendingCount } : {}),
    });
    await registerOrganizationRoleRoutes(app, {
      roleService: options.roleService,
      organizationPermissions: options.organizationPermissions,
      requireCustomer: options.requireCustomer,
      resolveCustomerContext: options.resolveCustomerContext,
    });
    // The buyer's read and edit of the Organization's custom fields — the
    // `organization.account` input surface.
    if (options.customFieldValues) {
      await registerOrganizationCustomFieldRoutes(app, {
        customFieldValues: options.customFieldValues,
        commandBus: options.commandBus,
        emFactory: options.emFactory,
        organizationPermissions: options.organizationPermissions,
        requireCustomer: options.requireCustomer,
        resolveCustomerContext: options.resolveCustomerContext,
      });
    }
    if (options.requireAdmin) {
      if (!options.auditLogService) {
        throw new Error('organizationsModule: auditLogService is required when requireAdmin is set');
      }
      if (!options.requireAdminAny) {
        throw new Error('organizationsModule: requireAdminAny is required when requireAdmin is set');
      }
      if (!options.salesRepScope) {
        throw new Error('organizationsModule: salesRepScope is required when requireAdmin is set');
      }
      await registerOrganizationsAdminRoutes(app, {
        emFactory: options.emFactory,
        requireAdmin: options.requireAdmin,
        requireAdminAny: options.requireAdminAny,
        invitationService,
        customerAccountRead: options.customerAccountRead,
        customerAccountCommandPort: options.customerAccountCommandPort,
        organizationRoles: options.organizationRoles,
        commandBus: options.commandBus,
        auditLogService: options.auditLogService,
        salesRepScope: options.salesRepScope,
        eventBus: options.eventBus as OrganizationEventBus,
        addressService,
        ...(options.moderationService ? { moderationService: options.moderationService } : {}),
        ...(options.restrictionService ? { restrictionService: options.restrictionService } : {}),
        ...(options.effectivePriceListsService
          ? { effectivePriceListsService: options.effectivePriceListsService }
          : {}),
        ...(options.taxIdValidationService
          ? { taxIdValidationService: options.taxIdValidationService }
          : {}),
        ...(options.customFieldValues ? { customFieldValues: options.customFieldValues } : {}),
        ...(options.customFieldListFilter ? { customFieldListFilter: options.customFieldListFilter } : {}),
        ...(options.schemaExtensionReads ? { schemaExtensionReads: options.schemaExtensionReads } : {}),
        // Feature 154 — the Organization's *Sales channels* endpoints and the
        // admin create.
        ...(options.salesChannelMembership
          ? { salesChannelMembership: options.salesChannelMembership }
          : {}),
        ...(options.dictionaryValidator ? { dictionaryValidator: options.dictionaryValidator } : {}),
        treeService: new OrganizationTreeService(options.emFactory),
        ...(options.roleCache ? { roleCache: options.roleCache } : {}),
        // Issue #629 (#86) — the status labels of the moderation status refusal.
        ...(options.translate ? { translate: options.translate } : {}),
        ...(options.translateModule ? { translateModule: options.translateModule } : {}),
      });
      await registerOrganizationAdminRoleRoutes(app, {
        roleService: options.roleService,
        requireAdmin: options.requireAdmin,
        requireAdminAny: options.requireAdminAny,
      });
    }
  };
}

/**
 * Reads the customer context from whichever actor decoration is present —
 * `request.actor` in production, `request.testActor` in the test harness.
 * Returns `organizationId: null` for no-org Customer accounts (feature 026
 * US2). Used by the storefront preflight endpoint which must accept both
 * org-bound and no-org Customers.
 */
function resolveOptionalOrgContext(
  request: FastifyRequest,
): {
  customerAccountId: string;
  organizationId: string | null;
  impersonatorAdminUserId?: string | null;
} {
  const r = request as FastifyRequest & {
    testActor?: {
      kind: string;
      customerAccountId?: string;
      organizationId?: string | null;
      impersonatorAdminUserId?: string | null;
    };
    actor?: {
      kind: string;
      customerAccountId?: string;
      organizationId?: string | null;
      impersonatorAdminUserId?: string | null;
    };
  };
  if (r.testActor?.kind === 'customer' && r.testActor.customerAccountId) {
    return {
      customerAccountId: r.testActor.customerAccountId,
      organizationId: r.testActor.organizationId ?? null,
      impersonatorAdminUserId: r.testActor.impersonatorAdminUserId ?? null,
    };
  }
  if (r.actor?.kind === 'customer' && r.actor.customerAccountId) {
    return {
      customerAccountId: r.actor.customerAccountId,
      organizationId: r.actor.organizationId ?? null,
      impersonatorAdminUserId: r.actor.impersonatorAdminUserId ?? null,
    };
  }
  throw new Error(
    'resolveOptionalOrgContext: no Customer actor on the request — requireCustomer preHandler should have rejected.',
  );
}
