import type { EntityManager } from '@mikro-orm/postgresql';
import type { Redis } from 'ioredis';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  SALES_CHANNEL_TIME_ZONE_SETTING,
  salesChannelTimeZoneFor,
  ORGANIZATION_POLICY_POINTS,
  ORGANIZATION_WEBHOOK_EVENT_TYPES,
  LANGUAGE_FALLBACK,
  type ChannelMemberEntityType,
  isUuidShape,
  type WebhookEventRegistryPort,
} from '@endora-commerce/contracts';
import type {
  AddressServicePort,
  AdminI18nTranslatePort,
  AdminSearchProviderRegistryPort,
  AdminNotificationRecordPort,
  AdminTenantScopePort,
  AdminUserReadPort,
  ConfigurationTypeRegistryPort,
  CredentialsPort,
  CreditLimitReadPort,
  CustomFieldListFilterPort,
  CustomFieldValuePort,
  CustomerAccountCommandPort,
  CustomerAccountMemberCommandPort,
  CustomerAccountMemberWritePort,
  CustomerAccountReadPort,
  MembershipPort,
  CustomerAccountRoleCommandPort,
  CustomerAuthPort,
  CustomerEmailVerificationPort,
  CustomerPasswordResetPort,
  CustomerRolePort,
  CustomerSignInCompletionPort,
  DictionaryValidator,
  EmailDefaultsRegistryPort,
  EmailMailerPort,
  NewsletterAccountSubscriptionPort,
  OrganizationDetailsPort,
  PersonalOrganizationCheckPort,
  PersonalOrganizationReadPort,
  OrganizationCommandPort,
  OrganizationInheritancePort,
  OrganizationPermissionPort,
  OrganizationRestrictionPort,
  OrganizationRoleReadPort,
  OrganizationMailChannelPort,
  OrganizationTaxProfilePort,
  PermissionReadPort,
  PersonalOrganizationPort,
  PriceListReadPort,
  TemplateEmailPort,
  TransactionalEmailSender,
  VatValidator,
  DictionaryReferenceRegistryPort,
} from '@endora-commerce/contracts';
import type {
  AuditPort,
  EntityExtensionReads,
  SalesChannelMembershipPort,
  SchemaExtensionReads,
} from '@endora-commerce/platform/kernel';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { EventBus } from '@endora-commerce/platform/events';
import type { FieldWritePermissionReader, ModuleContext } from '@endora-commerce/platform/kernel';
import {
  configuredAdminBaseUrl,
  effectiveState,
  lazyEntityExtensionReads,
  lazyPort,
  deferRequireAdmin,
  deferRequireAdminAny,
  createStorefrontAddressResolver,
} from '@endora-commerce/platform/kernel';
import type { OrganizationReadPort } from '@endora-commerce/platform/kernel';
import type {
  RecordMergeService,
  RequireAdminAnyFactory,
  RequireAdminFactory,
} from '@endora-commerce/platform/kernel';
import type { SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';
import { ORGANIZATIONS_SETTING_CODES } from '../manifest.js';
import {
  moderationDefaultRule,
  validateModerationDecision,
  type ModerationMode,
} from './services/organization-moderation-policy.js';
import {
  creditInheritanceModeSchema,
  gusCredentialsRefSchema,
  moderationModeSchema,
  notificationRecipientsSchema,
  registryLookupEnabledSchema,
  registryLookupPlSourcesSchema,
} from './schemas/settings.js';
import { createAdminTenantScopePort } from './services/admin-tenant-scope.js';
import {
  completeCustomerSignInOf,
  type CustomerSignInSteps,
  type OrganizationsLoginHook,
} from './complete-customer-sign-in.js';
import { CustomerSignInStepRegistry } from './services/customer-sign-in-step-registry.js';
import { createOrganizationAdminSearchProvider } from './admin-search-provider.js';
import { OrganizationAdminSearchService } from './services/organization-admin-search.service.js';
import { assignedOrganizationIdsForRanking, withSystemScope } from '@endora-commerce/platform/tenancy';
import { OrganizationContextService } from './services/organization-context-service.js';
import {
  OrganizationDetailsService,
  toOrganizationRecord,
} from './services/organization-details-port.js';
import { PersonalOrganizationReadService } from './services/personal-organization-read-port.js';
import { PersonalOrganizationService } from './services/personal-organization-service.js';
import { ORGANIZATION_ANONYMIZED_ACTION } from './commands/anonymize-personal-organization.command.js';
import type { PersonalOrganizationProvisionApi } from '../ports/index.js';
import { OrganizationRestrictionService } from './services/organization-restriction-service.js';
import { OrganizationTreeService } from './services/organization-tree-service.js';
import { TaxIdScopeService } from './services/tax-id-scope-service.js';
import { OrganizationCommandService } from './services/organization-command-port.js';
import { organizationFieldSetRegistration } from './forms/organization-field-set.js';
import { OrganizationMergeHost } from './merge/organization-merge-host.js';
import { OrganizationMergeService } from './merge/organization-merge-service.js';
import { createOrganizationMergeNotifier } from './merge/organization-merge-notifier.js';
import { adminDisplayNames, organizationNames } from './merge/organization-merge-names.js';
import { registerOrganizationHistoryRoutes } from './routes.history.js';
import { registerOrganizationMergeRoutes } from './routes.merge.js';
import { probeTaxIdScope } from './services/tax-id-scope-probe.js';
import { OrganizationInheritanceService } from './services/organization-inheritance-service.js';
import {
  OrganizationModerationService,
  type ModerationStatusChange,
} from './services/organization-moderation-service.js';
import { OrganizationEffectivePriceListsService } from './services/organization-effective-pricelists-service.js';
import { PasswordResetDelivery } from './services/password-reset-delivery.js';
import { PasswordResetThrottleNotices, type ThrottleNoticeStore } from './services/password-reset-throttle-notices.js';
import { InvitationCreateLimit, type InvitationCreateLimitStore } from './services/invitation-create-limit.js';
import { EmailVerificationDelivery } from './services/email-verification-delivery.js';
import { ownMailChannelId } from './services/mail-channel.js';
import { EmailVerificationResendLimit } from './services/email-verification-resend-limit.js';
import {
  createEmailVerificationRequestProducer,
  emailVerificationProcessor,
  startEmailVerificationRequests,
  type EmailVerificationJobLike,
  type EmailVerificationRequestProducer,
} from './workers/email-verification-request-worker.js';
import {
  CUSTOMER_EMAIL_VERIFICATION_DEFAULT,
  CUSTOMER_EMAIL_VERIFICATION_EMAIL_CODE,
} from './email-templates/customer-verification.js';
import {
  createMemberRemovedProducer,
  memberRemovedProcessor,
  startMemberRemoved,
  type MemberRemovedProducer,
} from './workers/member-removed-worker.js';
import { MemberRemovedDelivery, type MemberRemovedJob } from './services/member-removed-delivery.js';
import { MEMBER_REMOVED_DEFAULT, MEMBER_REMOVED_EMAIL_CODE } from './email-templates/member-removed-defaults.js';
import {
  createPasswordResetRequestProducer,
  passwordResetRequestProcessor,
  startPasswordResetRequests,
  type PasswordResetRequestJobLike,
  type PasswordResetRequestProducer,
} from './workers/password-reset-request-worker.js';
import { OrganizationTaxIdValidationService } from './services/organization-tax-id-validation-service.js';
import {
  SalesRepAssignmentService,
  type SalesRepAssignmentPort,
} from './services/sales-rep-assignment-service.js';
import { OrgRegistrationNotifier } from './services/org-registration-notifier.js';
import type { OrganizationsTranslate } from './services/organizations-prose.js';
import { registrationEmailLanguage } from './services/registration-email-language.js';
import { Organization } from './entities/organization.entity.js';
import { OrganizationRole } from './entities/organization-role.entity.js';
import {
  OrganizationRoleCache,
  type CachedOrganizationRoles,
  type OrganizationRolePublisher,
  type OrganizationRoleSubscriber,
} from './services/organization-role-cache.js';
import {
  OrganizationRoleCatalogue,
  type OrganizationPermissionManifestEntry,
} from './services/organization-role-catalogue.js';
import { OrganizationRolePermissionService } from './services/organization-role-permission-port.js';
import {
  OrganizationRoleService,
  predefinedRoleName,
  translatePermissionText,
  type ModuleTranslate,
} from './services/organization-role-service.js';
import { predefinedRoleIdOn } from './services/organization-role-store.js';
import { personalOrganizationProvisionApi } from './services/personal-organization-provision-api.js';
import { ViesClient, type ViesAvailability } from './integrations/vies-client.js';
import { MinisterstwoFinansowClient } from './integrations/ministerstwo-finansow-client.js';
import { GusBirClient } from './integrations/gus-bir-client.js';
import {
  parsePlSources,
  type GusCredential,
  type OrganizationsRegistryClients,
  type RegistryPlSources,
} from './registry-lookup/company-registry-port.js';
import { MfRegistryAdapter, ViesRegistryAdapter } from './registry-lookup/registry-adapters.js';
import { RegistryLookupStore, type RegistryLookupRedis } from './registry-lookup/registry-lookup-store.js';
import { TaxIdRetryService } from './services/tax-id-retry-service.js';
import { startTaxIdRetries } from './workers/tax-id-retry-worker.js';
import { RegistryLookupService } from './registry-lookup/registry-lookup-service.js';
import {
  ORGANIZATIONS_GUS_CREDENTIAL_TYPE,
  gusBirConfigurationType,
} from './registry-lookup/gus-credential.type.js';
import { GUS_REQUEST_TIMEOUT_MS, GUS_TOTAL_TIMEOUT_MS } from './registry-lookup/limits.js';
import { organizationsModule, type OrganizationsModuleOptions } from './plugin.js';
import { organizationBuyerSelfServiceGrants } from './buyer-self-service-grants.js';
import { registerOrganizationsSalesRepRoutes } from './routes.sales-reps.js';
import { registerRegistryLookupRoutes } from './routes.registry-lookup.js';
import { registerAdminRegistryLookupRoutes } from './routes.admin-registry-lookup.js';
import { registrationOptionsRevalidation } from './registry-lookup/registration-options-revalidation.js';
import { StorefrontRevalidator } from '@endora-commerce/platform/http';
import {
  EMAIL_VERIFICATION_DEFAULT,
  NEW_ORG_REGISTRATION_DEFAULT,
  ORGANIZATION_APPROVED_DEFAULT,
  ORGANIZATION_INVITATION_DEFAULT,
  ORGANIZATION_REJECTED_DEFAULT,
  PASSWORD_RESET_DEFAULT,
} from './email-templates/transactional-defaults.js';
import { PASSWORD_RESET_EMAIL_CODE } from './services/password-reset-email.js';
import {
  JOIN_REQUEST_APPROVED_DEFAULT,
  JOIN_REQUEST_APPROVED_EMAIL_CODE,
  JOIN_REQUEST_EMAIL_CONFIRMATION_CODE,
  JOIN_REQUEST_EMAIL_CONFIRMATION_DEFAULT,
  JOIN_REQUEST_EXPIRED_DEFAULT,
  JOIN_REQUEST_EXPIRED_EMAIL_CODE,
  JOIN_REQUEST_RECEIVED_DEFAULT,
  JOIN_REQUEST_RECEIVED_EMAIL_CODE,
  JOIN_REQUEST_REJECTED_DEFAULT,
  JOIN_REQUEST_REJECTED_EMAIL_CODE,
} from './email-templates/join-request-defaults.js';
import {
  REGISTRATION_TAX_ID_REGISTERED_DEFAULT,
  REGISTRATION_TAX_ID_REGISTERED_EMAIL_CODE,
} from './email-templates/registration-outcome-defaults.js';
import { registerOrganizationCountryReferences } from './services/organization-country-reference.js';
import { EmailVerificationToken } from './entities/email-verification-token.entity.js';
import { OrganizationDeliveryMethodLink } from './entities/organization-delivery-method-link.entity.js';
import { OrganizationInvitation } from './entities/organization-invitation.entity.js';
import { OrganizationPaymentMethodLink } from './entities/organization-payment-method-link.entity.js';
import { OrganizationSalesRepAssignment } from './entities/organization-sales-rep-assignment.entity.js';
import { OrganizationTaxIdValidation } from './entities/organization-tax-id-validation.entity.js';
import { OrganizationJoinRequest } from './entities/organization-join-request.entity.js';
import { joinRequestRoutingReads, registerJoinRequests, type JoinRequestsComposition } from './join-requests.js';
import { OrganizationModerationEvaluation } from './entities/organization-moderation-evaluation.entity.js';
import { OrganizationValueChange } from './entities/organization-value-change.entity.js';
import { OrganizationTaxIdPolicy } from './entities/organization-tax-id-policy.entity.js';
import { OrganizationWarehouseLink } from './entities/organization-warehouse-link.entity.js';

/**
 * `organizations` — the tenancy root, and seven container names claimed by a
 * table that nobody was registering (feature 072, wave 4, T138).
 *
 * This module owns more root-built machinery than any other converted so far:
 * eight services, two EventBus subscriptions, and the four closures that turn a
 * request actor into a per-Organization allow-list. Converting it drains all
 * seven `HOST_REGISTERED_PORTS` entries declared `'organizations'`.
 *
 * **The allow-lists are the interesting part.** `buildOrgAllowListResolver` in
 * each root fused two unrelated reads into one closure: *actor → organization
 * id* (composition-shaped — production reads `request.actor`, the harness
 * `request.testActor`) and *organization id → allowed ids* (this module's
 * domain knowledge). Fused, it could only be a root contribution, which is why
 * `payment_methods`, `delivery_methods` and `inventory` each declared a
 * contribution point for it. Split, neither half is a contribution point: the
 * first is `customerOrganizationIdResolver`, which the **platform** registers
 * once in `composeApp` — a deployment input the roots each wrote out until
 * `specs/117-instance-bring-up/` Phase 6, where it turned out that no
 * composition other than those two had it at all — the second is
 * {@link OrganizationRestrictionService.allowedIdsFor} behind a gated port, and
 * each consumer composes the two itself.
 *
 * That split is forced, not stylistic. A module may not write a name another
 * module owns — `ctx.di.register` claims every key and the kernel throws
 * `DuplicateRegistrationError` on the second writer — so "`organizations`
 * contributes to `payment_methods`' contribution point" was never available.
 * Contribution points are a root↔module seam because a root sits outside the
 * manifest graph and has no `dependencies` array that could record the edge; a
 * module↔module edge always can be expressed as the dependent resolving the
 * provider's port, and therefore must be.
 *
 * **The degrade moved with it.** The old closure wrapped the read in a bare
 * `catch` that returned "no restriction". Around a *port* call that also
 * swallows `ModuleDisabledError`, turning a fail-closed gate into a fail-open
 * restriction check — on the one path whose whole job is to restrict. The
 * "organization unknown or soft-deleted ⇒ unrestricted" policy now lives in
 * `allowedIdsFor`'s return type, where it belongs, and no consumer needs a
 * `catch` at all.
 *
 * **Two EventBus subscriptions stop being ungated.** Both roots called
 * `eventBus.on('organization.registered.v1', …)` directly, so the admin
 * notification and the moderation reactor fired even with the module switched
 * off — the defect `shipments` and `payments` produced in wave 2. They are
 * `ctx.subscribe` now (Constitution XVII item 2).
 *
 * **`dictionaryValidator` is passed for the first time.** `RegistrationService`
 * has always taken one and `validateCountry` returns early without it; neither
 * root ever passed one, so organization registration accepted any country
 * string, including a code an operator had deactivated. Third instance of that
 * exact shape after `sales_channels` and `inventory`.
 *
 * This module is **non-deactivatable**, and `customer_accounts` and
 * `credit_limits` both declare it as a dependency. Where it sits in the
 * composer's emitted order buys nothing on top of that: since D-45 there is one
 * registration pass and registration resolves nothing, so the manifest edge is
 * what the lifecycle, the migration order and an operator's switch all read.
 *
 * **The sales-rep scope came home in T143a cluster 6, and the two roots did not
 * agree on it.** Production built `SalesRepAssignmentService` *with* the
 * feature-056 subtree deps — the org tree and the `organizations:rollup`
 * capability check — so a rep holding the capability saw the subtree of each
 * assignment. The harness built the same class with neither, and its
 * orders/RFQ scope resolver did not use even that: it ran its own raw SQL over
 * `organization_sales_rep_assignments`. So the roll-up rule was exercised by no
 * test through either path, and a flat list is what every test asserted
 * against. `organizationSalesRepScopePort` is one implementation for both
 * compositions, and it is `quote_requests`' `salesRepSubtree` wiring spelled
 * once instead of a fourth time.
 */

/** What `organizations` resolves from the container, and the names it owns. */
/**
 * `OrganizationTaxProfilePort` was declared here and is
 * `@endora-commerce/contracts`' since `specs/110-instance-repository/` T118.
 * That is a correction rather than a relocation: it is a `providePort` name, so
 * its type argument is a contract type and never the provider's own file
 * (composition checklist item 3), and every consumer of the port had to name
 * this package to spell the type it resolves.
 *
 * It is deliberately **not** re-exported from here. A transitional
 * `export type { … }` was written and withdrawn: the barrel then re-exports a
 * name whose source is another package, and
 * `test/unit/packages/module-package-entity-surface.test.ts` refuses that as
 * `unresolvable-reexport` — whether the barrel carries an entity class by name
 * becomes *unknown* rather than false, which is the direction D-168 may not be
 * wrong in. Two spellings for one type was the wrong shape anyway.
 */

export interface OrganizationsCradle {
  /**
   * Feature 120 (FR-015) — the platform's channel-bridge registry, resolved by
   * **container name** rather than imported. The shape is the narrow one this
   * module needs, which is what `ctx.cradle<C>()` asks an author to declare;
   * the registry itself is the kernel's and is published on no barrel.
   */
  readonly salesChannelBridgeRegistry: {
    register(bridge: {
      entityType: ChannelMemberEntityType;
      table: string;
      entityIdColumn: string;
    }): void;
  };
  readonly emFactory: () => EntityManager;
  readonly eventBus: EventBus;
  readonly commandBus: CommandBus;
  readonly auditLogService: AuditPort;
  readonly settingsReadPort: SettingsReadPort;
  readonly salesChannelResolutionPort: SalesChannelResolutionPort;
  readonly requireAdmin: RequireAdminFactory;
  readonly requireAdminAny: RequireAdminAnyFactory;
  readonly requireCustomer: OrganizationsModuleOptions['requireCustomer'];
  readonly customerContextResolver: OrganizationsModuleOptions['resolveCustomerContext'];
  readonly customerAuthPort: CustomerAuthPort;
  readonly passwordResetService: CustomerPasswordResetPort;
  readonly customerRolePort: CustomerRolePort;
  /**
   * The two halves of `customer_accounts`' published surface this module runs
   * its member lifecycle over (feature 075, Phase C). Every route file and
   * three services named that module's entity before the cut.
   */
  readonly customerAccountReadPort: CustomerAccountReadPort;
  readonly customerAccountMemberWritePort: CustomerAccountMemberWritePort;
  readonly addressService: AddressServicePort;
  readonly customFieldValueService: CustomFieldValuePort;
  /**
   * `specs/178-extensible-columns/` FR-051 — the platform's extension-attribute
   * reader, registered by the composition root beside `effectiveState`; read at
   * the point of use, like every kernel name this module does not capture.
   */
  readonly schemaExtensionReads: SchemaExtensionReads;
  /** `specs/187-side-table-extensions/` FR-054 — the side-table reads, kernel-registered like the line above. */
  readonly entityExtensionReads: EntityExtensionReads;
  readonly dictionaryValidator: DictionaryValidator;
  readonly emailMailer: EmailMailerPort;
  readonly adminNotificationRecordPort: AdminNotificationRecordPort;
  /** `price_lists`' own answer to "which lists are active" (feature 075, Phase C). */
  readonly priceListReadPort: PriceListReadPort;
  /**
   * `transactional_emails`' own accessors since T120. The sender is late-bound
   * — that module publishes it at route registration — and the template adapter
   * is the one this module used to build for itself from a helper it owned.
   */
  readonly transactionalEmailSenderAccessor: () => TransactionalEmailSender | undefined;
  readonly templateEmailPort: TemplateEmailPort;
  readonly emailDefaultsPort: EmailDefaultsRegistryPort;
  /**
   * Deployment inputs. The storefront origin an invitation link points at is an
   * environment fact; the probe is a harness fact — a route that hands back the
   * last verification token must never exist in production.
   */
  readonly storefrontBaseUrl: string;
  readonly organizationsExposeTestProbe: boolean;
  /**
   * Contribution point: a sign-in hook of the composition; `null` when it contributes none.
   *
   * A contributed hook still runs, before the steps (issue #3096).
   *
   * @deprecated since 0.117.0; use a step registered in `customerSignInStepRegistry` instead.
   */
  readonly organizationsLoginHook: OrganizationsLoginHook | null;
  /**
   * Contribution point: the VAT-ID clients. Production contributes nothing and
   * this module talks to VIES and Ministerstwo Finansów; the harness scripts
   * both, because no test may open that socket.
   */
  /**
   * The two tax-ID adapters. **Both required**, unlike the service's own
   * optional constructor fields: this module always registers a default pair
   * and every composition that overrides them overrides both, so an optional
   * type here would only be a way for `vatValidatorPort` to hand out
   * `undefined` for a state no composition can produce (feature 076, D-86).
   */
  readonly organizationsTaxIdClients: {
    /** Without `unavailableCountries`, every country is asked (issue #1878). */
    readonly vies: VatValidator & Partial<ViesAvailability>;
    readonly mfPl: VatValidator;
  };
  /**
   * Feature 173 — contribution point: the three registry clients the
   * registration company lookup composes. Production registers the real ones,
   * sharing the White List and VIES client **instances** with
   * `organizationsTaxIdClients`, so one throttle stands in front of each
   * registry's per-IP limit; the harness contributes counting fakes, because no
   * test may open a socket to GUS, the White List or VIES.
   */
  readonly organizationsRegistryClients: OrganizationsRegistryClients;
  /** Feature 173 — the lookup's Redis store (answer cache, tickets, budgets) and its service. */
  readonly organizationsRegistryLookupStore: RegistryLookupStore;
  readonly organizationsRegistryLookupService: RegistryLookupService;
  readonly organizationsTaxIdRetryService: TaxIdRetryService;
  readonly organizationReadPort: OrganizationReadPort;
  readonly organizationRestrictionPort: OrganizationRestrictionService;
  readonly organizationTreeService: OrganizationTreeService;
  /** Owned by `admin_roles`: whether this rep holds the roll-up capability. */
  readonly permissionService: {
    hasPermission(adminUserId: string, permission: string): Promise<boolean>;
    /** Issue #461 — `hasPermission` for many administrators: the ids it answers yes for. */
    holdersOf(adminUserIds: readonly string[], permission: string): Promise<Set<string>>;
  };
  /**
   * Which organizations a sales-rep admin may see, subtree-expanded when the
   * rep holds `organizations:rollup` (feature 056 / T143a).
   */
  readonly organizationSalesRepScopePort: SalesRepAssignmentPort;
  readonly organizationInheritancePort: OrganizationInheritanceService;
  readonly organizationModerationService: OrganizationModerationService;
  readonly organizationRegistrationNotifier: OrgRegistrationNotifier;
  readonly organizations: ReturnType<typeof organizationsModule>;
  /**
   * Feature 170 (`specs/170-organization-roles/` WP-02a, research R-16). The
   * composition's two Redis connections, typed by the halves the role cache,
   * the password-reset throttle claim and the invitation limit use, and the resolved manifest registry the permission catalogue reads —
   * core manifests plus the deployment's overlay modules, a host input as it is
   * for `admin_roles`' operator catalogue.
   */
  readonly redis: OrganizationRolePublisher & RegistryLookupRedis & ThrottleNoticeStore & InvitationCreateLimitStore;
  readonly redisSubscriber: OrganizationRoleSubscriber;
  readonly resolvedModuleRegistry: readonly OrganizationPermissionManifestEntry[];
  readonly organizationRoleCatalogue: OrganizationRoleCatalogue;
  readonly organizationRoleCache: OrganizationRoleCache;
  readonly organizationRoleService: OrganizationRoleService;
  readonly organizationMergeService: OrganizationMergeService;
  /**
   * Issue #1422 — the self-service password-reset request queue: the host's two
   * queue values, the producer the route queues on, the consumer's body, and
   * that body as the worker runs it — which is how a test drives the job the
   * shared test server never consumes.
   */
  readonly processRunsWorkers: boolean;
  readonly moduleQueueRedis: Redis | undefined;
  readonly organizationsPasswordResetProducer: PasswordResetRequestProducer;
  readonly organizationsPasswordResetDelivery: PasswordResetDelivery;
  /** Owner ruling of 2026-12-09 — one `throttled` job per address per delay, on the throttle's Redis. */
  readonly organizationsPasswordResetThrottleNotices: PasswordResetThrottleNotices;
  /** The storefront invitation limit, on the composition's Redis: one budget per Organization across processes. */
  readonly organizationsInvitationCreateLimit: InvitationCreateLimit;
  readonly organizationsPasswordResetProcessor: (job: PasswordResetRequestJobLike) => Promise<unknown>;
  /** Issue #3174 — the verification e-mails' queue, its consumer's body, and *Send again*'s budgets. */
  readonly organizationsEmailVerificationProducer: EmailVerificationRequestProducer;
  readonly organizationsEmailVerificationProcessor: (job: EmailVerificationJobLike) => Promise<void>;
  /** The queued e-mail to a removed member (issue #3115). */
  readonly organizationsMemberRemovedProducer: MemberRemovedProducer;
  readonly organizationsMemberRemovedProcessor: (job: { readonly data: MemberRemovedJob }) => Promise<void>;
  readonly organizationsEmailVerificationResendLimit: EmailVerificationResendLimit;
}

export function registerModule(ctx: ModuleContext): void {
  // `specs/189-command-middleware/` D-296.14 — the grants of this module's
  // `buyerSelfServiceActions`, asked while it registers and handed to the
  // registration's factories through the plugin's options, never the container.
  const buyerSelfServiceGrants = organizationBuyerSelfServiceGrants(ctx);
  /**
   * Feature 120 (FR-015) — the sales-channel membership bridge this module owns.
   *
   * The platform used to hold a map **total** over
   * `ChannelMemberEntityTypeSchema`, naming this module's bridge table from
   * inside the kernel. That is D-52/D-53's prohibition expressed in a contract
   * instead of an import, and it meant a membership call for 'organization' on an
   * instance that never installed this module executed SQL against a relation
   * that is not there (D-226). The module whose migration creates the table is
   * the one that says where it is; a member nothing registers now refuses at
   * the call instead.
   *
   * A **contribution** hook and deliberately **unprobed** (D-62/D-68): a
   * registration is an inert statement about the schema rather than a
   * capability, the rows outlive an operator switching this module off, and
   * probing would make a runtime activation flip require a restart. It is
   * declared first in this module so any later hook of its own that binds a
   * membership finds the bridge already there.
   */
  ctx.onBoot(() => {
    const { salesChannelBridgeRegistry } = ctx.cradle<OrganizationsCradle>();
    for (const bridge of salesChannelBridges) salesChannelBridgeRegistry.register(bridge);
  });

  const cradle = (): OrganizationsCradle => ctx.cradle<OrganizationsCradle>();
  // Assigned at the end of this function (`registerJoinRequests`); read only by
  // factories and route bodies, which run after it.
  let joinRequests: JoinRequestsComposition | undefined;
  const composedJoinRequests = (): JoinRequestsComposition => {
    if (!joinRequests) throw new Error('[organizations] the join requests were read before registerModule composed them.');
    return joinRequests;
  };
  // This module's bundle, for the prose its backend composes in a language it
  // can resolve (issues #94, #95). Resolved per call, so the gate stays live.
  const organizationsTranslate: OrganizationsTranslate = (key, language, params, options) =>
    lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService').translate(
      'organizations',
      key,
      language,
      params,
      options,
    );

  /**
   * All three `organizations.*` settings are **platform-wide**: whether a new
   * Organization needs manual moderation, who is notified when one registers,
   * and how a parent's credit limit is inherited are properties of the
   * business, not of a storefront. So the read passes `null` (feature 072,
   * D-41 case c).
   *
   * It used to pass `organizationsSettingsChannelId`, a root-supplied name
   * carrying `ORGANIZATIONS_SETTINGS_CHANNEL_ID` — an undocumented env var
   * whose default was the string `'default'`, a channel **code** against a
   * `uuid` column. D-41 deleted the name rather than fixing its value, because
   * a DI name that carries a sentinel is one no static check can see.
   *
   * The reads degrade to the manifest's own default rather than failing a
   * registration; the `manual` fallback in particular is deliberate, so a
   * brand-new install never grants an unverified Organization transaction
   * rights by accident.
   */
  const readSetting = async <T>(
    code: string,
    schema: Parameters<SettingsReadPort['get']>[2],
    fallback: T,
  ): Promise<T> => {
    try {
      return (await cradle().settingsReadPort.get(code, null, schema)) as T;
    } catch {
      return fallback;
    }
  };

  /**
   * `specs/188-policy-points/` WP-B (`contracts/organization-moderation-policy.md`
   * §2) — the `organizations.moderation` policy point this module owns. The
   * moderation setting is its default rule: read at each evaluation, and
   * **not** through `readSetting`, because a setting that cannot be read is no
   * longer a silent `manual` but a hold with its own reason
   * (`default_unreadable`, research R-19). Deployments and granted packages
   * contribute rules beside it; `OrganizationModerationService.evaluateModeration`
   * evaluates them all and records the decision.
   */
  /** The sales channels an Organization is connected to, through the kernel's membership reader, read per call. */
  const connectedChannels = (organizationId: string) =>
    lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort').listChannelsForEntity('organization', organizationId);

  /** The channel an e-mail to a customer of the Organization is written on when no request names one. */
  const mailChannelIdFor = async (organizationId: string): Promise<string> => {
    const organization = isUuidShape(organizationId)
      ? await cradle().emFactory().findOne(Organization, { id: organizationId })
      : null;
    const own = organization ? ownMailChannelId(organization, await connectedChannels(organizationId)) : null;
    return own ?? (await cradle().salesChannelResolutionPort.getSystemDefault()).id;
  };
  ctx.di.providePort(
    'organizationMailChannelPort',
    ctx.asFunction((): OrganizationMailChannelPort => ({ mailChannelIdFor })).singleton(),
  );

  const moderationPolicy = ctx.policyPoint(ORGANIZATION_POLICY_POINTS.moderation, {
    default: moderationDefaultRule(
      async () =>
        (await cradle().settingsReadPort.get(
          ORGANIZATIONS_SETTING_CODES.MODERATION_MODE,
          null,
          moderationModeSchema,
        )) as ModerationMode,
    ),
    validate: validateModerationDecision,
  });

  /**
   * The VAT-ID validator, published — feature 076, D-86.
   *
   * `customers` used to build its own `new ViesClient()` from an import of this
   * module's `integrations/` directory, over a contribution point of its own.
   * Its comment claimed the harness got "the same fake the organizations wiring
   * gets… that coupling is now structural rather than a note" while the
   * mechanism was two roots constructing two objects. Resolving one port makes
   * it structural for real, and it is one contribution point fewer for a root
   * to keep in step.
   *
   * It hands out whatever `organizationsTaxIdClients.vies` is, which is the
   * contribution point the harness already overrides — so the fake reaches both
   * consumers by construction rather than by two roots agreeing to pass it.
   *
   * The gate is unreachable, and that is fine: this module is
   * `nonDeactivatable`, so the port reads `OWNER LOCKED`. The ruling fixes the
   * ownership statement; the gate is not what was wrong.
   */
  ctx.di.providePort<VatValidator>(
    'vatValidatorPort',
    ctx
      .asFunction(
        ({ organizationsTaxIdClients }: OrganizationsCradle) => organizationsTaxIdClients.vies,
      )
      .singleton(),
  );

  /**
   * Feature 170 — organization roles (`specs/170-organization-roles/` WP-02a;
   * `contracts/organization-permission-port.md`; research R-15, R-16, R-20).
   *
   * Another module's bundle, for the labels of the organization permissions it
   * declares (R-31). Resolved per call, so the gate stays live.
   */
  const moduleTranslate: ModuleTranslate = (moduleId, key, language) =>
    lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService').translate(moduleId, key, language);

  /**
   * The permission port's implementation. Both port names below are this one
   * class over the shared cache; it holds no state of its own.
   *
   * The account fallback answers for a subject whose actor carries no role id
   * — a service judging somebody other than the requester (a cascade's
   * recipients), or an actor resolved without it: the account's own
   * `organizationRoleId`, read through `customer_accounts`' port (research
   * R-15; WP-02b, T046). `null` when the account is not a live member of the
   * subject's Organization, which the port answers by failing closed.
   */
  const permissionService = ({
    organizationRoleCache,
    organizationRoleCatalogue,
  }: OrganizationsCradle): OrganizationRolePermissionService =>
    new OrganizationRolePermissionService({
      cache: organizationRoleCache,
      catalogue: organizationRoleCatalogue,
      resolveAccountRoleId: async (subject) => {
        if (!subject.organizationId) return null;
        const account = await lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort').findInOrganization(
          subject.customerAccountId,
          subject.organizationId,
          { activeOnly: true },
        );
        return account?.organizationRoleId ?? null;
      },
      permissionLabel: (code, language) =>
        translatePermissionText(
          moduleTranslate,
          organizationRoleCatalogue,
          code,
          'label',
          language ?? LANGUAGE_FALLBACK,
        ),
      // WP-03 — the role as the session views and the impersonation answer name it (FR-008).
      predefinedRoleName: (kind, language) => predefinedRoleName(moduleTranslate, kind, language ?? LANGUAGE_FALLBACK),
    });

  ctx.di.register({
    organizationRoleCatalogue: ctx
      .asFunction(
        ({ resolvedModuleRegistry }: OrganizationsCradle) =>
          new OrganizationRoleCatalogue({
            manifests: () => resolvedModuleRegistry,
            // Both axes, read at call time: a module flip needs no cache drop.
            isModulePresent: (moduleId) => effectiveState.isPresent(moduleId),
          }),
      )
      .singleton(),

    organizationRoleCache: ctx
      .asFunction(
        ({ emFactory, redis }: OrganizationsCradle) =>
          new OrganizationRoleCache({
            publisher: redis,
            // The only read of the roles outside a request's own scope: keyed by
            // the Organization the caller already resolved, and needed for a
            // subject the request does not scope to (a cascade's recipients).
            loader: (organizationId) =>
              withSystemScope("organization roles: the role cache reads one Organization's roles", async () => {
                const rows = await emFactory().find(OrganizationRole, { organizationId });
                const roles: CachedOrganizationRoles = new Map(
                  rows.map((row) => [
                    row.id,
                    {
                      id: row.id,
                      kind: row.kind,
                      name: row.name ?? null,
                      permissions: new Set(row.permissions),
                      memberDefaultsOffered: new Set(row.memberDefaultsOffered),
                    },
                  ]),
                );
                return roles;
              }),
          }),
      )
      .singleton(),

    organizationRoleService: ctx
      .asFunction(
        (cradleValue: OrganizationsCradle) =>
          new OrganizationRoleService({
            emFactory: cradleValue.emFactory,
            commandBus: cradleValue.commandBus,
            cache: cradleValue.organizationRoleCache,
            catalogue: cradleValue.organizationRoleCatalogue,
            permissions: permissionService(cradleValue),
            customerAccountRead: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
            // WP-02b — a held role's holders move as child Commands of its
            // delete (research R-22); resolved per call, never captured.
            customerAccountRoles: lazyPort<CustomerAccountRoleCommandPort<EntityManager>>(ctx, 'customerAccountRoleCommandPort'),
            translate: moduleTranslate,
          }),
      )
      .singleton(),
  });

  ctx.di.providePort<OrganizationPermissionPort>(
    'organizationPermissionPort',
    ctx.asFunction(permissionService).singleton(),
  );
  ctx.di.providePort<OrganizationRoleReadPort>(
    'organizationRoleReadPort',
    ctx.asFunction(permissionService).singleton(),
  );
  // Issue #3096 — what a sign-in does beyond issuing the session belongs to the modules that depend on this
  // one, so they push it here; nothing in this module names them.
  ctx.di.providePort(
    'customerSignInStepRegistry',
    ctx.asFunction(() => new CustomerSignInStepRegistry((id) => effectiveState.isPresent(id))).singleton(),
  );
  const signInSteps: CustomerSignInSteps = {
    steps: () => lazyPort<CustomerSignInStepRegistry>(ctx, 'customerSignInStepRegistry').present(),
    contributedHook: () => cradle().organizationsLoginHook,
  };
  /**
   * Issue #368 — the post-sign-in step for a route that establishes a customer
   * session itself: `mfa`'s second-step verify and enforced-enrolment
   * completion, and (issue #1188) its federated callback, which also names the
   * channel the sign-in was started on. The same function the password sign-in
   * runs, over the same registered steps, read at call time; the account's
   * organization is looked up here because those routes know only the account.
   */
  ctx.di.providePort<CustomerSignInCompletionPort>(
    'customerSignInCompletionPort',
    ctx
      .asFunction(
        (): CustomerSignInCompletionPort => ({
          complete: (input) =>
            completeCustomerSignInOf(
              signInSteps,
              (id) => lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort').findById(id),
              input,
            ),
        }),
      )
      .singleton(),
  );

  /**
   * Issue #3174 — an account is asked to prove its address: `customers`' private
   * registration, *Send again* and an address an administrator changed. The
   * message is composed and sent by the queue's consumer below.
   */
  ctx.di.providePort<CustomerEmailVerificationPort>(
    'customerEmailVerificationPort',
    ctx
      .asFunction(
        ({ organizationsEmailVerificationProducer }: OrganizationsCradle): CustomerEmailVerificationPort => ({
          request: async (input) => {
            if (!(await organizationsEmailVerificationProducer.enqueue(input))) {
              ctx.log.warn({}, '[organizations] no queue is composed; the e-mail verification request was not queued');
            }
          },
        }),
      )
      .singleton(),
  );

  /**
   * Every composed process drops its role-cache entry when another announces a
   * role change (R-16). On the composition's one subscriber connection, as
   * `custom_fields` does; this module is non-deactivatable, so the hook needs
   * no presence probe (`specs/conventions/module-activation.md` item 3).
   */
  ctx.onBoot(async () => {
    const { organizationRoleCache, redisSubscriber } = ctx.cradle<OrganizationsCradle>();
    await organizationRoleCache.start(redisSubscriber);
  });

  /**
   * `specs/177-tax-id-scope/` (`contracts/tax-id-scope.md` §7) — say so at boot
   * when the stored tax-ID scope and the database constraint disagree. Logged,
   * never fatal; no presence probe, as above (non-deactivatable module).
   */
  ctx.onBoot(async () => {
    const { emFactory } = ctx.cradle<OrganizationsCradle>();
    await probeTaxIdScope(new TaxIdScopeService(emFactory), ctx.log);
  });

  /**
   * Feature 173 — one White List client and one VIES client per composition,
   * shared by the admin "Validate now" (`organizationsTaxIdClients`) and the
   * registration lookup (`organizationsRegistryClients`): two instances would
   * be two throttles against one per-IP limit (research R-2).
   */
  let sharedRegistryHttpClients: { vies: ViesClient; mfPl: MinisterstwoFinansowClient } | undefined;
  const registryHttpClients = (): { vies: ViesClient; mfPl: MinisterstwoFinansowClient } =>
    (sharedRegistryHttpClients ??= { vies: new ViesClient(), mfPl: new MinisterstwoFinansowClient() });

  /**
   * The GUS client's one log line (a refused key, once an hour) goes to the
   * Fastify logger once the app exists; before that, nowhere. Never the key or
   * the session id — the client does not hand either to a logger.
   */
  const registryLogger: { current: { warn(obj: object, msg: string): void; info(obj: object, msg: string): void } | null } = {
    current: null,
  };
  const delegatingLogger = {
    warn: (obj: object, msg: string) => registryLogger.current?.warn(obj, msg),
    info: (obj: object, msg: string) => registryLogger.current?.info(obj, msg),
  };

  /**
   * Feature 173 — the GUS credential, resolved per lookup and only when the
   * Polish-sources mode includes GUS (research R-12; the `cms` translation
   * precedent). Every step fails closed to "not configured": an unreadable
   * setting, an empty reference, `credentials` switched off, a configuration
   * that does not resolve or is of another type, a value that is not a key and
   * an environment.
   */
  const resolveGusCredential = async (): Promise<GusCredential | null> => {
    const code = await readSetting<string>(ORGANIZATIONS_SETTING_CODES.GUS_CREDENTIALS, gusCredentialsRefSchema, '');
    if (code.trim() === '') return null;
    if (!effectiveState.isPresent('credentials')) return null;
    try {
      const resolved = await lazyPort<CredentialsPort>(ctx, 'credentialsService').resolve(code);
      if (resolved.status !== 'ok' || resolved.typeCode !== ORGANIZATIONS_GUS_CREDENTIAL_TYPE) return null;
      const apiKey = resolved.values['apiKey'];
      const environment = resolved.values['environment'];
      if (typeof apiKey !== 'string' || apiKey.trim() === '') return null;
      if (environment !== 'production' && environment !== 'test') return null;
      return { apiKey: apiKey.trim(), environment };
    } catch {
      return null;
    }
  };

  /** The on/off switch (OD-2), read per request and fail-closed: off on any error. */
  const readRegistryLookupEnabled = (): Promise<boolean> =>
    readSetting<boolean>(ORGANIZATIONS_SETTING_CODES.REGISTRY_LOOKUP_ENABLED, registryLookupEnabledSchema, false);

  /** Which registries answer for a Polish number; `gus_mf` on any error. */
  const readRegistryLookupPlSources = async (): Promise<RegistryPlSources> =>
    parsePlSources(
      await readSetting<string>(ORGANIZATIONS_SETTING_CODES.REGISTRY_LOOKUP_PL_SOURCES, registryLookupPlSourcesSchema, 'gus_mf'),
    );

  ctx.di.register({
    // Production contributes nothing and reaches the real registries.
    organizationsTaxIdClients: ctx
      .asFunction((): OrganizationsCradle['organizationsTaxIdClients'] => registryHttpClients())
      .singleton(),

    organizationsRegistryClients: ctx
      .asFunction((): OrganizationsRegistryClients => {
        const http = registryHttpClients();
        return {
          gusPl: new GusBirClient({
            requestTimeoutMs: GUS_REQUEST_TIMEOUT_MS,
            totalTimeoutMs: GUS_TOTAL_TIMEOUT_MS,
            logger: delegatingLogger,
          }),
          mfPl: new MfRegistryAdapter(http.mfPl),
          vies: new ViesRegistryAdapter(http.vies),
        };
      })
      .singleton(),

    organizationsRegistryLookupStore: ctx
      .asFunction(({ redis }: OrganizationsCradle) => new RegistryLookupStore(redis))
      .singleton(),

    // Issue #1878 — repeats the lookups a registry did not answer.
    organizationsTaxIdRetryService: ctx
      .asFunction(
        ({ emFactory, commandBus, eventBus, organizationsRegistryLookupStore }: OrganizationsCradle) =>
          new TaxIdRetryService({
            emFactory,
            commandBus,
            clients: () => cradle().organizationsTaxIdClients,
            budgets: organizationsRegistryLookupStore,
            readPlSources: readRegistryLookupPlSources,
            events: eventBus,
            log: ctx.log,
          }),
      )
      .singleton(),

    organizationsRegistryLookupService: ctx
      .asFunction(
        ({ organizationsRegistryLookupStore }: OrganizationsCradle) =>
          new RegistryLookupService({
            // Read per lookup, so a composition's contribution is what runs.
            clients: () => cradle().organizationsRegistryClients,
            store: organizationsRegistryLookupStore,
            readPlSources: readRegistryLookupPlSources,
            resolveGusCredential,
            logger: delegatingLogger,
          }),
      )
      .singleton(),

    // Default: no hook beside the registered steps.
    organizationsLoginHook: ctx
      .asFunction((): OrganizationsCradle['organizationsLoginHook'] => null)
      .singleton(),

    organizationModerationService: ctx
      .asFunction(
        ({ emFactory, commandBus }: OrganizationsCradle) =>
          new OrganizationModerationService(
            emFactory,
            // The four transitions are Commands (`specs/186-aggregate-ports/`
            // T026): the bus records the audit entry in the write's
            // transaction and dispatches `organization.status_changed.v1` on
            // the platform event bus once, on commit.
            commandBus,
            // Every one of these three is another module's gated service and is
            // *stored* by the constructor, so a plain cradle read would freeze
            // a transient gate inside a singleton — it would keep answering
            // after `email` was switched off, and Awilix's strict mode refuses
            // it outright.
            lazyPort<EmailMailerPort>(ctx, 'emailMailer'),
            // Feature 075 (D-87) — who the moderation mail goes to. The
            // recipient lookup was raw SQL against `customer_accounts`' table,
            // which names no import specifier and so crossed the boundary
            // invisibly to the import predicate.
            lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
            // `specs/188-policy-points/` WP-B — the moderation policy, whose
            // default rule reads the setting (bound below), and the channel
            // its input names: the kernel's membership reader, read per call.
            {
              policy: () => moderationPolicy,
              registrationChannelIds: async (organizationId) =>
                (await connectedChannels(organizationId)).map((channel) => channel.id),
              log: ctx.log,
            },
            // The approval and rejection e-mails' templates, and the channel
            // whose template they use (issue #3107).
            lazyPort<TemplateEmailPort>(ctx, 'templateEmailPort'),
            connectedChannels,
            (salesChannelId) => {
              const channels = lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort');
              return salesChannelId ? channels.getById(salesChannelId) : channels.getSystemDefault();
            },
          ),
      )
      .singleton(),

    organizationRegistrationNotifier: ctx
      .asFunction(
        ({ emFactory }: OrganizationsCradle) =>
          new OrgRegistrationNotifier({
            emFactory,
            adminNotificationService: lazyPort<AdminNotificationRecordPort>(
              ctx,
              'adminNotificationRecordPort',
            ),
            mailer: lazyPort<EmailMailerPort>(ctx, 'emailMailer'),
            resolveRecipients: () =>
              readSetting<string[]>(
                ORGANIZATIONS_SETTING_CODES.NEW_REGISTRATION_RECIPIENTS,
                notificationRecipientsSchema,
                [],
              ),
            templateEmail: lazyPort<TemplateEmailPort>(ctx, 'templateEmailPort'),
            // Issue #94 — the fallback e-mail is written in the language the
            // template path sends in: the system-default channel's.
            translate: organizationsTranslate,
            resolveLanguage: () => registrationEmailLanguage(cradle().salesChannelResolutionPort),
            adminBaseUrl: () => configuredAdminBaseUrl(),
          }),
      )
      .singleton(),

    organizations: ctx
      .asFunction(
        ({ emFactory, eventBus, commandBus, auditLogService }: OrganizationsCradle) =>
          organizationsModule({
            translate: organizationsTranslate,
            buyerSelfServiceGrants,
            // `specs/188-policy-points/` FR-041 — a moderation reason is labelled
            // by the module that emitted its code, resolved per call.
            translateModule: (moduleId, key, language) =>
              lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService').translate(moduleId, key, language),
            emFactory,
            commandBus,
            auditLogService,
            // Feature 075, Phase C (issue #195) — the record-mapping adapter,
            // not the `addressService` class registration beside it: `Address`
            // is structurally assignable to `AddressRecord`, so the old name
            // compiled while the entity crossed. Same reasoning as the two
            // `customer_accounts` ports below.
            addressService: lazyPort<AddressServicePort>(ctx, 'addressServicePort'),
            // Every one of these is another module's **gated** port, and this
            // registration is a singleton: reading one here would put a
            // transient gate inside a longer-lived object, which Awilix's
            // strict mode refuses outright — `Dependency has a shorter lifetime
            // than its ancestor`. `lazyPort` resolves per method call, so the
            // gate stays live and the lifetimes stay honest.
            // Feature 075, Phase C — `customerAuthPort` / `customerRolePort`
            // rather than the two same-named services beside them. Those hand
            // back `customer_accounts`' entity; these hand back the published
            // record, which is what stops the entity crossing.
            customerAuthService: lazyPort<CustomerAuthPort>(ctx, 'customerAuthPort'),
            passwordResetService: lazyPort<CustomerPasswordResetPort>(
              ctx,
              'passwordResetService',
            ),
            customerRoleService: lazyPort<CustomerRolePort>(ctx, 'customerRolePort'),
            customerAccountRead: lazyPort<CustomerAccountReadPort>(
              ctx,
              'customerAccountReadPort',
            ),
            // `specs/176-command-hooks-outbox/` FR-002 — registration's first
            // account, a child Command of `organization.register`.
            customerAccountCommands: lazyPort<CustomerAccountMemberCommandPort>(
              ctx,
              'customerAccountMemberCommandPort',
            ),
            // `specs/186-aggregate-ports/` US3 (issue #1822) — the operator's
            // member panel writes through the CustomerAccount aggregate port.
            customerAccountCommandPort: lazyPort<CustomerAccountCommandPort>(ctx, 'customerAccountCommandPort'),
            customFieldValues: lazyPort<CustomFieldValuePort>(ctx, 'customFieldValueService'),
            // Issue #1903 — the admin list's custom-field filters
            // (`specs/157-custom-fields-list-filters/`).
            customFieldListFilter: lazyPort<CustomFieldListFilterPort>(ctx, 'customFieldListFilterPort'),
            // `specs/178-extensible-columns/` FR-051 — `?extensions=` on the
            // admin reads; resolved per call from the kernel registration.
            schemaExtensionReads: {
              attach: (em, host, records, requested) =>
                cradle().schemaExtensionReads.attach(em, host, records, requested),
            },
            // Passed for the first time by any composition — see the note above
            // on `validateCountry`.
            dictionaryValidator: lazyPort<DictionaryValidator>(ctx, 'dictionaryValidator'),
            mailer: lazyPort<EmailMailerPort>(ctx, 'emailMailer'),
            templateEmail: lazyPort<TemplateEmailPort>(ctx, 'templateEmailPort'),
            // Feature 154 — kernel-provided; binds a registered Organization to
            // the channel of the store it registered on (the system default
            // without one) in its creating step, and backs the admin *Sales
            // channels* endpoints and the admin create.
            salesChannelMembership: lazyPort<SalesChannelMembershipPort>(
              ctx,
              'salesChannelMembershipPort',
            ),
            storefrontBaseUrl: cradle().storefrontBaseUrl,
            // Issue #1371 — the storefront the self-service password-reset link
            // opens: the request's channel's. Read at call time; an absent
            // `sales_channels` reads as "not configured", and the base URL
            // above is used.
            readChannelStorefrontUrl: (salesChannelId) =>
              cradle().settingsReadPort.get('sales_channels.storefront_url', salesChannelId, z.string()),
            // Issue #2991 — the zone an invitation names its last day in.
            channelTimeZone: (salesChannelId) =>
              salesChannelTimeZoneFor(
                (id) => cradle().settingsReadPort.get(SALES_CHANNEL_TIME_ZONE_SETTING, id, z.string()),
                salesChannelId,
              ),
            // Issue #1422 — resolved per call, so the registration the
            // container holds when a request arrives is the one used.
            passwordResetRequests: {
              enqueue: (job) => cradle().organizationsPasswordResetProducer.enqueue(job),
              enqueueThrottled: (job) => cradle().organizationsPasswordResetProducer.enqueueThrottled(job),
            },
            passwordResetThrottleNotices: {
              claim: (email, seconds) => cradle().organizationsPasswordResetThrottleNotices.claim(email, seconds),
              release: (email) => cradle().organizationsPasswordResetThrottleNotices.release(email),
            },
            invitationCreateLimit: {
              take: (organizationId) => cradle().organizationsInvitationCreateLimit.take(organizationId),
            },
            emailVerification: lazyPort<CustomerEmailVerificationPort>(ctx, 'customerEmailVerificationPort'),
            memberRemoved: { enqueue: (job) => cradle().organizationsMemberRemovedProducer.enqueue(job) },
            emailVerificationResendLimit: {
              admits: (account) => cradle().organizationsEmailVerificationResendLimit.admits(account),
            },
            exposeTestProbe: cradle().organizationsExposeTestProbe,
            // `specs/191-membership-join-requests/` WP-3 — the conflict policy,
            // the join path and the submit on confirmation.
            joinRequests: {
              registration: composedJoinRequests().registration,
              verification: composedJoinRequests().verification,
              pendingCount: composedJoinRequests().pendingCount,
            },
            // Feature 173 — read per registration; the store is this module's own.
            registryLookup: {
              isEnabled: readRegistryLookupEnabled,
              readTicket: (lookupId) => cradle().organizationsRegistryLookupStore.readTicket(lookupId),
              deleteTicket: (lookupId) => cradle().organizationsRegistryLookupStore.deleteTicket(lookupId),
              logger: delegatingLogger,
            },
            requireAdmin: deferRequireAdmin(() => cradle().requireAdmin),
            requireAdminAny: deferRequireAdminAny(() => cradle().requireAdminAny),
            requireCustomer: (req, reply) => cradle().requireCustomer(req, reply),
            resolveCustomerContext: (req: FastifyRequest) =>
              cradle().customerContextResolver(req),
            signInSteps,
            roleService: cradle().organizationRoleService,
            roleCache: cradle().organizationRoleCache,
            organizationPermissions: () =>
              lazyPort<OrganizationPermissionPort>(ctx, 'organizationPermissionPort'),
            // WP-03 — the role every member response names, and the member
            // role Command `customer_accounts` publishes (research R-22).
            organizationRoles: lazyPort<OrganizationRoleReadPort>(ctx, 'organizationRoleReadPort'),
            customerAccountRoles: lazyPort<CustomerAccountRoleCommandPort<EntityManager>>(ctx, 'customerAccountRoleCommandPort'),
            companyChannel: async (organizationId) =>
              cradle().salesChannelResolutionPort.getById(await mailChannelIdFor(organizationId)),
            // Registered unconditionally. Before T138 each of these four was an
            // optional argument, and an omitted one silently removed a route
            // surface: no `restrictionService` meant no storefront preflight,
            // no `moderationService` meant approve/reject/block did not exist.
            // Which endpoints a deployment serves is not a function of which
            // arguments a root remembered to pass.
            moderationService: cradle().organizationModerationService,
            // Issue #698 — the one roll-up-aware instance (#108), never a second.
            salesRepScope: lazyPort<SalesRepAssignmentPort>(ctx, 'organizationSalesRepScopePort'),
            restrictionService: lazyPort<OrganizationsCradle['organizationRestrictionPort']>(
              ctx,
              'organizationRestrictionPort',
            ),
            effectivePriceListsService: new OrganizationEffectivePriceListsService({
              emFactory,
              // Feature 160 — the chain pricing reads (this module's own
              // inheritance service), passed to `listForOrganization`.
              resolveOrgChain: (organizationId) =>
                cradle().organizationInheritancePort.priceListOrgChain(organizationId),
              // Feature 075, Phase C; feature 160 — `price_lists`' own answer
              // (`listForOrganization`), where this service used to evaluate the
              // old Application rule itself.
              priceListRead: lazyPort<PriceListReadPort>(ctx, 'priceListReadPort'),
            }),
            taxIdValidationService: new OrganizationTaxIdValidationService({
              emFactory,
              // Issue #2470 — the validation's write and its one entry.
              commandBus,
              ...cradle().organizationsTaxIdClients,
              // `specs/188-policy-points/` FR-036 — a resolved deferred lookup
              // re-evaluates the moderation policy (the subscriber below).
              events: eventBus,
              readPlSources: readRegistryLookupPlSources,
            }),
          }),
      )
      .singleton(),
  });

  // The four gated ports this module owns. Every one of them was a
  // `HOST_REGISTERED_PORTS` entry — a table row asserting an owner that never
  // registered anything. `organizationReadPort` is the starkest: the kernel has
  // declared its shape since D-32 and no composition ever provided it, so the
  // name existed only in a test fixture.
  ctx.di.providePort(
    'organizationReadPort',
    ctx
      .asFunction(({ emFactory }: OrganizationsCradle) => new OrganizationContextService(emFactory))
      .singleton(),
  );

  /**
   * Feature 075, Phase P — the row-level read model.
   *
   * A **second** port beside `organizationReadPort` above, not a replacement:
   * that one is the tenancy projection D-55 settled at `{ id, status }`, and
   * `organizationTaxProfilePort` already declined to widen it for the same
   * reason. Eleven modules read the row itself, and between them they touch
   * nearly every column; that is this port.
   */
  /**
   * `specs/186-aggregate-ports/` US1 (issue #1821, D-293) — the Organization
   * aggregate's write port, for server code (an ERP, an overlay, a policy):
   * each method runs the Command the admin route for the operation runs. The
   * conversion and the tax-ID correction were its first two methods
   * (`specs/177-tax-id-scope/`). It replaced the narrow
   * `organizationWritePort` and `organizationCustomFieldWritePort`, removed in
   * 0.114.0.
   */
  ctx.di.providePort<OrganizationCommandPort>(
    'organizationCommandPort',
    ctx.asFunction(({ commandBus, organizationRoleCache }: OrganizationsCradle) => organizationCommandServiceFor(ctx, commandBus, organizationRoleCache)).singleton(),
  );

  ctx.di.providePort<OrganizationDetailsPort>(
    'organizationDetailsPort',
    ctx
      .asFunction(
        ({ emFactory }: OrganizationsCradle) =>
          // `specs/187-side-table-extensions/` FR-058 — `include` on the four
          // record reads; the kernel's `entityExtensionReads` is resolved only
          // for a read that names one.
          new OrganizationDetailsService(
            emFactory,
            lazyEntityExtensionReads(() => cradle().entityExtensionReads),
            () => cradle().organizationMergeService,
            () => cradle().organizationTreeService,
          ),
      )
      .singleton(),
  );

  // Issue #3915 — the one question an erasure pass may ask about the Organization under its row lock.
  ctx.di.providePort<PersonalOrganizationCheckPort<EntityManager>>(
    'personalOrganizationCheckPort',
    ctx
      .asFunction(
        (): PersonalOrganizationCheckPort<EntityManager> => ({
          isPersonalWithin: async (em, organizationId) =>
            (await lazyPort<PersonalOrganizationProvisionApi>(ctx, 'personalOrganizationProvisionApi').organizationWithin(em, organizationId, 'for_share'))?.isPersonal === true,
        }),
      )
      .singleton(),
  );

  // Issue #905 — whether the shop has a private customer at all.
  ctx.di.providePort<PersonalOrganizationReadPort>(
    'personalOrganizationReadPort',
    ctx.asFunction(({ emFactory }: OrganizationsCradle) => new PersonalOrganizationReadService(emFactory)).singleton(),
  );

  // --- Organization merge (`specs/192-organization-merge/`) -----------------
  //
  // This module hosts the `organization` record type in the platform's merge
  // mechanism: the operation (preview, start / cancel / resume Commands), the
  // host's own structure and finalize phases, the archived loser and the
  // merged event. Every other module moves its own rows in its own step; this
  // module names none of them (Principle I). `recordMergeService` is the
  // platform's, registered by the composition root.
  const recordMerge = (): RecordMergeService => ctx.cradle<{ recordMergeService: RecordMergeService }>().recordMergeService;
  const customFieldValues = (): CustomFieldValuePort => lazyPort<CustomFieldValuePort>(ctx, 'customFieldValueService');
  ctx.di.register({
    organizationMergeService: ctx
      .asFunction(
        ({ emFactory, commandBus }: OrganizationsCradle) =>
          new OrganizationMergeService({ emFactory, commandBus, recordMerge, customFieldValues }),
      )
      .singleton(),
  });
  // `contracts/events-and-webhooks.md` §3 — the bell entries on `needs_attention`
  // (holders of `organizations:merge` who reach both) and on completion (the
  // administrator who started it). `admin_notifications` is asked for its
  // presence first, inside the notifier.
  const mergeNotifier = createOrganizationMergeNotifier({
    isPresent: (moduleId) => effectiveState.isPresent(moduleId),
    notifications: () => lazyPort<AdminNotificationRecordPort>(ctx, 'adminNotificationRecordPort'),
    merges: () => cradle().organizationMergeService,
    names: (ids) => organizationNames(cradle().emFactory(), ids),
    holders: async () => {
      const admins = await lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort').listAll({ activeOnly: true });
      const active = admins.filter((admin) => admin.status === 'active').map((admin) => admin.id);
      if (active.length === 0) return [];
      const holding = await cradle().permissionService.holdersOf(active, 'organizations:merge');
      return active.filter((id) => holding.has(id));
    },
    reachingBoth: async (adminUserIds, survivorId, loserId) => {
      const scopes = await lazyPort<AdminTenantScopePort>(ctx, 'adminTenantScopePort').resolveForAdmins(adminUserIds);
      const reps = lazyPort<SalesRepAssignmentPort>(ctx, 'organizationSalesRepScopePort');
      const out: string[] = [];
      for (const adminUserId of adminUserIds) {
        const scope = scopes.get(adminUserId);
        if (scope === undefined || ('unresolved' in scope && scope.unresolved !== undefined)) continue;
        const reaches = scope.allowAll
          ? true
          : 'allowedOrganizationIds' in scope
            ? scope.allowedOrganizationIds.includes(survivorId) && scope.allowedOrganizationIds.includes(loserId)
            : (await reps.canSeeOrganization(adminUserId, survivorId)) && (await reps.canSeeOrganization(adminUserId, loserId));
        if (reaches) out.push(adminUserId);
      }
      return out;
    },
  });
  // `specs/193-admin-form-extensions/` WP-E1 (FR-041, FR-081) — every write of
  // the organization field set, so a deployment's tightened field rule binds
  // the admin form, the admin API, the integration port and a worker alike.
  ctx.fieldSets([organizationFieldSetRegistration]);

  ctx.merge.host(
    'organization',
    new OrganizationMergeHost({
      emFactory: () => cradle().emFactory(),
      commandBus: { run: (command) => cradle().commandBus.run(command) },
      recordMerge,
      tree: () => cradle().organizationTreeService,
      membership: () => lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort'),
      customFieldValues,
      roleCache: () => cradle().organizationRoleCache,
      warn: (message, error) => ctx.log.warn({ err: error }, message),
      notifier: () => mergeNotifier,
      joinRequestRouting: joinRequestRoutingReads(ctx),
    }),
  );
  ctx.routes(async (app) => {
    await registerOrganizationMergeRoutes(app, {
      emFactory: cradle().emFactory,
      requireAdmin: deferRequireAdmin(() => cradle().requireAdmin),
      requireAdminAny: deferRequireAdminAny(() => cradle().requireAdminAny),
      salesRepScope: lazyPort<SalesRepAssignmentPort>(ctx, 'organizationSalesRepScopePort'),
      merges: () => cradle().organizationMergeService,
      // The names the merge screens show beside the ids (survivor, loser, and
      // the administrator who started it), read here rather than by one
      // request per row from the Admin UI.
      organizationNames: (ids) => organizationNames(cradle().emFactory(), ids),
      adminNames: (ids) => adminDisplayNames(lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort'), ids),
      // T107 — the root's form registry, which asks the composition's
      // permission checker exactly as the start's field-rule check does.
      fieldWritePermissions: () => {
        const registry = ctx.cradle<{ formRegistry?: FieldWritePermissionReader }>();
        return 'formRegistry' in registry ? registry.formRegistry : undefined;
      },
    });
  });
  // Issue #1031 — the Organization's own change history: the platform's audit
  // log for what happened, this module's value store for the values.
  ctx.routes(async (app) => {
    await registerOrganizationHistoryRoutes(app, {
      emFactory: cradle().emFactory,
      requireAdminAny: deferRequireAdminAny(() => cradle().requireAdminAny),
      salesRepScope: lazyPort<SalesRepAssignmentPort>(ctx, 'organizationSalesRepScopePort'),
      auditLog: cradle().auditLogService,
      adminUsers: lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort'),
      permissions: lazyPort<PermissionReadPort>(ctx, 'permissionService'),
    });
  });
  /**
   * `organization.merged.v1` offered for outbound webhook delivery — the first
   * Organization webhook type (`contracts/events-and-webhooks.md` §2). A push
   * from a contribution-only boot hook, as `forms` does; nothing is read back.
   */
  ctx.onBoot(() => {
    const registry = lazyPort<WebhookEventRegistryPort>(ctx, 'webhookEventRegistry');
    for (const eventType of ORGANIZATION_WEBHOOK_EVENT_TYPES) {
      registry.register({ ownerModuleId: 'organizations', eventType });
    }
  });

  /**
   * Feature 075, Phase P — the personal-organization provisioner `customers`
   * calls on registration. It built its own `PersonalOrganizationService` in
   * `plugin.ts`; this is the one the module owns, and it takes the account id
   * rather than the entity.
   */
  // `specs/189-command-middleware/` D-296.12 — the kernel's grant for this
  // module's declared erasure (`organizationFieldSetRegistration.erasures`),
  // closed over by the scrub below and never registered in the container: the
  // bus runs `organization.anonymized` only with it.
  const anonymization = ctx.erasureGrant(ORGANIZATION_ANONYMIZED_ACTION);
  ctx.di.providePort<PersonalOrganizationPort>(
    'personalOrganizationPort',
    ctx
      .asFunction(
        ({ emFactory, auditLogService, commandBus }: OrganizationsCradle): PersonalOrganizationPort => {
          const service = new PersonalOrganizationService(
            emFactory,
            {
              // Feature 075, Phase C — `lazyPort` rather than a captured value:
              // the gates stay live inside this singleton, and the service reads
              // them per call.
              read: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
              write: lazyPort<CustomerAccountMemberWritePort>(
                ctx,
                'customerAccountMemberWritePort',
              ),
              // `specs/191-membership-join-requests/` T026a — the repair binds through it.
              membership: lazyPort<MembershipPort>(ctx, 'membershipPort'),
            },
            auditLogService,
            lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort'),
            // D-300.31 — the repair and the detach run `organization.personal.provision`
            // as a root Command under their caller's actor.
            commandBus,
            // 189 D-296.12 — the retention sweep's scrub carries it.
            anonymization,
          );
          return {
            ensureForCustomerAccount: async (customerAccountId) =>
              toOrganizationRecord(await service.ensureForCustomerAccountId(customerAccountId)),
            // The destination's Administrator travels with the answer: the
            // operator's detach writes it with the Organization (owner ruling
            // PR-3, research R-34).
            provisionPersonalOrganization: async (customerAccountId) => {
              const org = await service.provisionPersonalOrganizationFor(customerAccountId);
              return {
                ...toOrganizationRecord(org),
                administratorRoleId: await predefinedRoleIdOn(emFactory(), org.id, 'administrator'),
              };
            },
            anonymizeIfOrphaned: async (customerAccountId) => {
              const org = await service.anonymizeIfOrphaned(customerAccountId);
              return org ? toOrganizationRecord(org) : null;
            },
            // Issue #923 — what the retention sweep finishes besides the due accounts.
            listIncompletelyScrubbed: () => service.listIncompletelyScrubbed(),
            hasIncompletelyScrubbed: () => service.hasIncompletelyScrubbed(),
            // Issue #1407 — a personal organization takes no other customer.
            assertMembershipAllowed: (organizationId, customerAccountId) =>
              service.assertMembershipAllowed(organizationId, customerAccountId),
            // Issue #2147 — only the recorded owner gets the Administrator default.
            isOwnPersonalOrganization: (organizationId, customerAccountId) =>
              service.isOwnPersonalOrganization(organizationId, customerAccountId),
          };
        },
      )
      .singleton(),
  );

  /**
   * D-178 — the co-transactional half of the same provisioning, for the module
   * that owns the account row.
   *
   * A second registration rather than a method on `personalOrganizationPort`
   * because its signature carries the caller's `EntityManager`, which
   * `@endora-commerce/contracts` may not name (FR-034). It is declared in this
   * module's own `ports/` directory, in the shape `credit_limits` and
   * `promotions` already publish for the same reason, and what holds it
   * co-transactional is `customer_accounts_organization_fk` — see that file.
   *
   * It reads and writes nothing on `customer_accounts`, so unlike the port above
   * it needs neither of that module's two ports.
   */
  ctx.di.providePort<PersonalOrganizationProvisionApi>(
    'personalOrganizationProvisionApi',
    ctx
      .asFunction(
        ({ emFactory, auditLogService }: OrganizationsCradle): PersonalOrganizationProvisionApi => {
          const service = new PersonalOrganizationService(
            emFactory,
            {
              read: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
              write: lazyPort<CustomerAccountMemberWritePort>(
                ctx,
                'customerAccountMemberWritePort',
              ),
            },
            auditLogService,
            // Feature 154 — the personal Organization is bound to the
            // registering store's channel (the system default without one) in
            // the provisioning transaction.
            lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort'),
          );
          // The provisioning, (issue #2146) the single-owner rule and (issue
          // #1966) the Organization and role reads, all on the caller's `em`.
          return personalOrganizationProvisionApi(service);
        },
      )
      .singleton(),
  );

  ctx.di.providePort<OrganizationRestrictionPort>(
    'organizationRestrictionPort',
    ctx
      .asFunction(
        // The two allow-list writes are Commands (`specs/186-aggregate-ports/` T027).
        ({ emFactory, commandBus }: OrganizationsCradle) => new OrganizationRestrictionService(emFactory, commandBus),
      )
      .singleton(),
  );

  // One instance per composition. Production shared one; the harness built four
  // separate ones for four consumers, which is issue #44's shape.
  ctx.di.providePort(
    'organizationTreeService',
    ctx
      .asFunction(({ emFactory }: OrganizationsCradle) => new OrganizationTreeService(emFactory))
      .singleton(),
  );

  /**
   * The two Organization facts a VAT rate depends on (T143c).
   *
   * Both roots spelled the same `em.findOne(Organization, …)` inside the Quote
   * Requests tax closure — a root loading this module's entity, and doing it
   * ungated, so the quote was priced from an Organization row with
   * `organizations` switched off. Refusing is the right answer there: the
   * closure deliberately carries no `catch` (issue #84), because quoting 0 % on
   * an operator's behalf is worse than failing.
   *
   * Deliberately not a widening of the kernel's `OrganizationSnapshot`. That
   * shape is the tenancy projection every module reads; a tax profile is one
   * consumer's question, and D-55 settled the snapshot at what its callers
   * actually use.
   */
  ctx.di.providePort(
    'organizationTaxProfilePort',
    ctx
      .asFunction(
        ({ emFactory }: OrganizationsCradle): OrganizationTaxProfilePort => ({
          taxProfileOf: async (organizationId: string) => {
            if (!isUuidShape(organizationId)) return null;
            const org = await emFactory().findOne(Organization, { id: organizationId });
            if (!org) return null;
            return { vatStatus: org.vatStatus, country: org.registeredAddress?.country ?? null };
          },
        }),
      )
      .singleton(),
  );

  ctx.di.providePort<OrganizationInheritancePort>(
    'organizationInheritancePort',
    ctx
      .asFunction(
        ({ emFactory }: OrganizationsCradle) =>
          new OrganizationInheritanceService(
            emFactory,
            // Its own port, and gated all the same — a singleton may not hold
            // the gate.
            lazyPort<OrganizationTreeService>(ctx, 'organizationTreeService'),
            // `credit_limits`' membership read (feature 077, D-87). Lazily for
            // the same reason and one more: it is another module's gate, so a
            // captured reference would keep answering after an operator
            // switched credit limits off. The edge is mutual — that module
            // declares this one — so it is an `acknowledgedDependencies` entry
            // in this manifest rather than a `dependencies` one.
            lazyPort<CreditLimitReadPort>(ctx, 'creditLimitReadPort'),
            () =>
            readSetting<'shared_pool' | 'independent_default'>(
              ORGANIZATIONS_SETTING_CODES.CREDIT_INHERITANCE_MODE,
              creditInheritanceModeSchema,
              'shared_pool',
            ),
          ),
      )
      .singleton(),
  );

  /**
   * The visibility scope both roots used to build for themselves (T143a).
   *
   * A **port**, not a contribution point (D-39): it decides what an admin may
   * see, reading two tables and a capability to do it. A caller that reaches it
   * while the module is absent must get the 503 rather than an empty array,
   * because an empty array here reads as "this rep is assigned nothing" — a
   * plausible answer, and the wrong one.
   *
   * Both collaborators are read through `lazyPort`: the tree is this module's
   * own gated port and the permission check is `admin_roles`', and a singleton
   * may hold neither gate.
   *
   * Issue #108 widened it from one method to five. `customers` built its own
   * `SalesRepAssignmentService` **without** the subtree deps, so the roll-up was
   * skipped for every staff-authority decision, and `quote_requests` spelled the
   * same wiring out again. What kept them off this port was the methods it
   * did not carry — the visibility predicate, the per-organization rep list, and
   * the two writes this module's own admin routes make (routes `quote_requests`
   * hosts, because they count Quote Requests and moving them here would close a
   * manifest dependency cycle). So the port grew and the copies went.
   */
  ctx.di.providePort(
    'organizationSalesRepScopePort',
    ctx
      .asFunction(({ emFactory, commandBus }: OrganizationsCradle): SalesRepAssignmentPort => {
        const assignments = salesRepAssignmentServiceFor(ctx, emFactory, commandBus);
        return {
          canSeeOrganization: (adminUserId, organizationId) =>
            assignments.canSeeOrganization(adminUserId, organizationId),
          listAssignedOrganizationIds: (adminUserId) =>
            assignments.listAssignedOrganizationIds(adminUserId),
          listForOrganization: (organizationId) => assignments.listForOrganization(organizationId),
          listOrganizationIdsWithAssignments: () => assignments.listOrganizationIdsWithAssignments(),
          assign: (input) => assignments.assign(input),
          unassign: (input) => assignments.unassign(input),
        };
      })
      .singleton(),
  );

  /**
   * The tenant reach of an authenticated admin, for the platform's
   * request-scope hook.
   *
   * The hook establishes the ambient tenant context of every request from the
   * authenticated actor, and for an admin that needs one decision the platform
   * may not make itself: whether this admin's role confines them to the
   * organizations assigned to them. It is a role code read through
   * `admin_users` and `admin_roles`, over this module's assignment relation —
   * a module's rule — so it is published here, and the platform resolves the
   * name from whatever composition it is running in.
   *
   * It lives in this module because the Organization is the tenant concept and
   * the assignment relation is this module's; both role owners are already in
   * the manifest's `dependencies`.
   *
   * The rule itself, and what an admin without a role is answered, are in
   * `services/admin-tenant-scope.ts`. The role is read through `admin_roles`'
   * `permissionService`, which is also where the refusal for a missing role is
   * built — one statement of it, in the module that owns the noun.
   */
  ctx.di.providePort<AdminTenantScopePort>(
    'adminTenantScopePort',
    ctx
      .asFunction(
        ({ emFactory, commandBus }: OrganizationsCradle): AdminTenantScopePort =>
          createAdminTenantScopePort(
            lazyPort<PermissionReadPort>(ctx, 'permissionService'),
            // Issue #305 — the reach in one statement, from the same
            // service, built by the same function, as the visibility port:
            // the rule has one implementation, roll-up deps included (#108).
            salesRepAssignmentServiceFor(ctx, emFactory, commandBus),
          ),
      )
      .singleton(),
  );

  ctx.routes(async (app) => {
    await cradle().organizations(app);
  });

  /**
   * Issue #1422 — the self-service password-reset request, served from a queue.
   * The route counts the address and queues the request for every address; the
   * consumer looks the address up, mints the token through `customer_accounts`'
   * port and sends the `customer_password_reset` e-mail. Attached through
   * `ctx.worker`, so it stops with the module; built only where the host says
   * this process consumes queues and offers a connection.
   */
  ctx.di.register({
    organizationsPasswordResetProducer: ctx
      .asFunction(({ moduleQueueRedis }: OrganizationsCradle) => createPasswordResetRequestProducer(moduleQueueRedis))
      .singleton(),
    organizationsPasswordResetDelivery: ctx
      .asFunction(
        () =>
          new PasswordResetDelivery({
            tokens: () => lazyPort<CustomerPasswordResetPort>(ctx, 'passwordResetService'),
            channelById: (salesChannelId) => cradle().salesChannelResolutionPort.getById(salesChannelId),
            email: {
              templateEmail: lazyPort<TemplateEmailPort>(ctx, 'templateEmailPort'),
              mailer: lazyPort<EmailMailerPort>(ctx, 'emailMailer'),
            },
            log: ctx.log,
          }),
      )
      .singleton(),
    organizationsPasswordResetThrottleNotices: ctx
      .asFunction(({ redis }: OrganizationsCradle) => new PasswordResetThrottleNotices(redis))
      .singleton(),
    organizationsInvitationCreateLimit: ctx
      .asFunction(({ redis }: OrganizationsCradle) => new InvitationCreateLimit({ redis, log: ctx.log }))
      .singleton(),
    organizationsPasswordResetProcessor: ctx
      .asFunction(({ organizationsPasswordResetDelivery }: OrganizationsCradle) =>
        passwordResetRequestProcessor(organizationsPasswordResetDelivery),
      )
      .singleton(),
  });
  ctx.routes(async (app) => {
    const queues = cradle();
    app.addHook('onClose', () => queues.organizationsPasswordResetProducer.close());
    startPasswordResetRequests({
      delivery: queues.organizationsPasswordResetDelivery,
      processRunsWorkers: queues.processRunsWorkers,
      moduleQueueRedis: queues.moduleQueueRedis,
      attach: (worker, options) => ctx.worker(worker, { ...options, logger: app.log }),
    });
  });

  /** Issue #3174 — the verification e-mails, served from a queue as the password reset's are. */
  ctx.di.register({
    organizationsEmailVerificationProducer: ctx
      .asFunction(({ moduleQueueRedis }: OrganizationsCradle) => createEmailVerificationRequestProducer(moduleQueueRedis))
      .singleton(),
    organizationsEmailVerificationResendLimit: ctx
      .asFunction(({ redis }: OrganizationsCradle) => new EmailVerificationResendLimit({ redis, log: ctx.log }))
      .singleton(),
    organizationsEmailVerificationProcessor: ctx
      .asFunction(({ emFactory, storefrontBaseUrl }: OrganizationsCradle) =>
        emailVerificationProcessor(
          new EmailVerificationDelivery({
            emFactory,
            accounts: () => lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
            accountChannelId: mailChannelIdFor,
            channelById: (salesChannelId) => cradle().salesChannelResolutionPort.getById(salesChannelId),
            originFor: createStorefrontAddressResolver(
              (salesChannelId) => cradle().settingsReadPort.get('sales_channels.storefront_url', salesChannelId, z.string()),
              storefrontBaseUrl,
            ),
            templateEmail: lazyPort<TemplateEmailPort>(ctx, 'templateEmailPort'),
            mailer: lazyPort<EmailMailerPort>(ctx, 'emailMailer'),
            log: ctx.log,
          }),
        ),
      )
      .singleton(),
  });
  ctx.routes(async (app) => {
    const queues = cradle();
    app.addHook('onClose', () => queues.organizationsEmailVerificationProducer.close());
    startEmailVerificationRequests({
      process: queues.organizationsEmailVerificationProcessor,
      processRunsWorkers: queues.processRunsWorkers,
      moduleQueueRedis: queues.moduleQueueRedis,
      // The job names an account, so the drain never logs its data.
      attach: (worker) => ctx.worker(worker, { logJobData: false, logger: app.log }),
    });
  });

  /** Issue #3115 — the e-mail that tells a removed member so, served from a queue too. */
  ctx.di.register({
    organizationsMemberRemovedProducer: ctx
      .asFunction(({ moduleQueueRedis }: OrganizationsCradle) => createMemberRemovedProducer(moduleQueueRedis))
      .singleton(),
    organizationsMemberRemovedProcessor: ctx
      .asFunction(({ emFactory }: OrganizationsCradle) =>
        memberRemovedProcessor(
          new MemberRemovedDelivery({
            emFactory,
            accounts: () => lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
            organizationChannelId: mailChannelIdFor,
            channelById: (salesChannelId) => cradle().salesChannelResolutionPort.getById(salesChannelId),
            // Asked per job: with the newsletter off the e-mail says nothing about it.
            newsletterOf: async (account, language) =>
              effectiveState.isPresent('newsletter')
                ? lazyPort<NewsletterAccountSubscriptionPort>(ctx, 'newsletterAccountSubscriptionPort').runningSubscriptionOf(
                    { id: account.id, email: account.email },
                    language,
                  )
                : null,
            templateEmail: lazyPort<TemplateEmailPort>(ctx, 'templateEmailPort'),
          }),
        ),
      )
      .singleton(),
  });
  ctx.routes(async (app) => {
    const queues = cradle();
    app.addHook('onClose', () => queues.organizationsMemberRemovedProducer.close());
    startMemberRemoved({
      process: queues.organizationsMemberRemovedProcessor,
      processRunsWorkers: queues.processRunsWorkers,
      moduleQueueRedis: queues.moduleQueueRedis,
      attach: (worker) => ctx.worker(worker, { logJobData: false, logger: app.log }),
    });
  });

  /**
   * Feature 173 — the registration company lookup's two anonymous endpoints,
   * always registered; the switch is read per request (research R-16).
   */
  /**
   * Feature 173 — a change of the switch or the GUS credential drops the
   * storefront's cached registration options at once rather than after their
   * 300 s TTL (research R-11). `ctx.subscribe`, so it stops with the module;
   * the revalidator is a no-op where `STOREFRONT_BASE_URL` / `REVALIDATE_SECRET`
   * are unset (the `google_tag_manager` shape).
   */
  const registrationOptionsRevalidator = new StorefrontRevalidator({
    baseUrl: process.env['STOREFRONT_BASE_URL'],
    secret: process.env['REVALIDATE_SECRET'],
  });
  ctx.subscribe('settings.value_changed', registrationOptionsRevalidation(registrationOptionsRevalidator));

  ctx.routes(async (app) => {
    registryLogger.current = app.log;
    registrationOptionsRevalidator.setLogger(app.log);
    await registerRegistryLookupRoutes(app, {
      isEnabled: readRegistryLookupEnabled,
      lookupService: () => cradle().organizationsRegistryLookupService,
      joinRequestsOffered: () => composedJoinRequests().offered(),
    });
    // *Fetch company data* on the admin *New organization* form: the same
    // lookup behind the create's own code, whatever the storefront switch says.
    await registerAdminRegistryLookupRoutes(app, {
      requireAdmin: deferRequireAdmin(() => cradle().requireAdmin),
      lookupService: () => cradle().organizationsRegistryLookupService,
    });
  });

  /**
   * Feature 173 — the GUS REGON credential type this module owns, pushed into
   * `credentials`' registry. A **contribution** hook and deliberately unprobed
   * (the `product_feeds` shape, `specs/conventions/module-activation.md` item
   * 3): an inert descriptor into a registry the host filters by owner presence.
   */
  ctx.onBoot(() => {
    lazyPort<ConfigurationTypeRegistryPort>(ctx, 'configurationTypeRegistry').register(gusBirConfigurationType);
  });

  /**
   * The three sales-rep assignment endpoints, registered by their owner (D-166).
   *
   * They used to be registered by `quote_requests`, which dynamically imported
   * this module's route file and built its `deps` — so the screen that assigns a
   * sales representative to an organisation was gated by *quote requests'*
   * effective state, and this module had no seam through which to hand that file
   * a port its own container resolved. Both halves are gone: the registration is
   * here, and `adminUserReadPort` is resolved here, which retires this module's
   * two `routes.sales-reps.ts` ledger entries.
   *
   * `lazyPort` rather than a captured resolution, for the usual reason — a
   * captured gate keeps answering after its owner is switched off. `admin_users`
   * is declared in this manifest's `dependencies`, and directly since D-179.3:
   * it used to be satisfied transitively through `admin_notifications`, which is
   * a non-binding edge now. The edge closes no cycle either way.
   */
  ctx.routes(async (app) => {
    await registerOrganizationsSalesRepRoutes(app, {
      emFactory: cradle().emFactory,
      requireAdmin: deferRequireAdmin(() => cradle().requireAdmin),
      salesRepAssignment: lazyPort<SalesRepAssignmentPort>(
        ctx,
        'organizationSalesRepScopePort',
      ),
      adminUsers: lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort'),
      commandBus: cradle().commandBus,
    });
  });

  // Both reactors used to be bare `eventBus.on` calls in each root, so they ran
  // whether or not the module was present. Failures inside either one never
  // poison the registration itself — the EventBus catches handler throws.
  ctx.subscribe('organization.registered.v1', async (payload) => {
    const { organizationId } = payload as unknown as { organizationId: string };
    await cradle().organizationRegistrationNotifier.handleRegistered(organizationId);
  });
  // `specs/188-policy-points/` FR-035, FR-036 — the moderation policy, after a
  // self-registration commits and after a pending Organization's deferred
  // registry lookup resolves. The subscriber runs in whatever scope the
  // emitter left — a storefront visitor's, an administrator's, or none — so the
  // evaluation and its record are the system's, named (Principle XI).
  ctx.subscribe('organization.registered.v1', async (payload) => {
    const { organizationId } = payload as unknown as { organizationId: string };
    await withSystemScope('organizations: evaluate the moderation policy', () =>
      cradle().organizationModerationService.evaluateModeration(organizationId, 'registered'),
    );
  });
  ctx.subscribe('organization.tax_id_validation.resolved.v1', async (payload) => {
    const { organizationId } = payload as unknown as { organizationId: string };
    await withSystemScope('organizations: evaluate the moderation policy', () =>
      cradle().organizationModerationService.evaluateModeration(organizationId, 'registry_lookup_resolved'),
    );
  });
  // `specs/186-aggregate-ports/` research R-16.4 — the customer's approval or
  // rejection notice, after the transition committed, whichever path ran it: an
  // admin route, `organizationCommandPort`, the auto-approval, or a child
  // Command (`specs/188-policy-points/`). Best effort; it never throws.
  ctx.subscribe('organization.status_changed.v1', async (payload) => {
    await cradle().organizationModerationService.notifyStatusChanged(
      payload as unknown as ModerationStatusChange,
    );
  });

  /**
   * The default subject and content for the 3 transactional emails this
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
    defaults.register('email_verification', EMAIL_VERIFICATION_DEFAULT, 'organizations');
    defaults.register('organization_invitation', ORGANIZATION_INVITATION_DEFAULT, 'organizations');
    defaults.register('new_org_registration', NEW_ORG_REGISTRATION_DEFAULT, 'organizations');
    defaults.register('organization_approved', ORGANIZATION_APPROVED_DEFAULT, 'organizations');
    defaults.register('organization_rejected', ORGANIZATION_REJECTED_DEFAULT, 'organizations');
    defaults.register(CUSTOMER_EMAIL_VERIFICATION_EMAIL_CODE, CUSTOMER_EMAIL_VERIFICATION_DEFAULT, 'organizations');
    defaults.register(MEMBER_REMOVED_EMAIL_CODE, MEMBER_REMOVED_DEFAULT, 'organizations');
    defaults.register(PASSWORD_RESET_EMAIL_CODE, PASSWORD_RESET_DEFAULT, 'organizations');
    // `specs/191-membership-join-requests/` `contracts/join-requests.md` §4.
    defaults.register(JOIN_REQUEST_EMAIL_CONFIRMATION_CODE, JOIN_REQUEST_EMAIL_CONFIRMATION_DEFAULT, 'organizations');
    defaults.register(JOIN_REQUEST_RECEIVED_EMAIL_CODE, JOIN_REQUEST_RECEIVED_DEFAULT, 'organizations');
    defaults.register(JOIN_REQUEST_APPROVED_EMAIL_CODE, JOIN_REQUEST_APPROVED_DEFAULT, 'organizations');
    defaults.register(JOIN_REQUEST_REJECTED_EMAIL_CODE, JOIN_REQUEST_REJECTED_DEFAULT, 'organizations');
    defaults.register(JOIN_REQUEST_EXPIRED_EMAIL_CODE, JOIN_REQUEST_EXPIRED_DEFAULT, 'organizations');
    // The registration outcome a taken tax ID is told by: the reply is the same for every tax ID.
    defaults.register(REGISTRATION_TAX_ID_REGISTERED_EMAIL_CODE, REGISTRATION_TAX_ID_REGISTERED_DEFAULT, 'organizations');
  });


  /**
   * This module's rows carry a country code, so it answers "who still points at
   * this country?" about its own tables (feature 077, D-87), where the owner used
   * to count them with SQL naming this module's tables.
   *
   * A **contribution** hook: it pushes an inert descriptor into `countryReferenceRegistry`,
   * an ungated registry, and carries no presence probe (D-62/D-68). Probing
   * would be wrong in the dangerous direction — a switched-off module still owns
   * the rows, so its country must still refuse the delete, which is the
   * enumeration policy the registry states.
   */
  ctx.onBoot(() => {
    registerOrganizationCountryReferences(
      lazyPort<DictionaryReferenceRegistryPort>(ctx, 'countryReferenceRegistry'),
      ctx.cradle<OrganizationsCradle>().emFactory,
    );
  });

  /**
   * The Organization record type for admin global search
   * (`specs/150-admin-global-search/`, T041) — a **contribution** hook: it
   * pushes an inert provider into `admin_search`'s ungated registry and does
   * nothing else, so it carries no presence probe (D-67/D-68).
   *
   * The rows are the Organizations list's, which narrow to the reach rule
   * (issue #305, superseding the owner's answer to spec Q2); a sales
   * representative's assigned organizations come first (FR-015a).
   */
  ctx.onBoot(() => {
    const i18n = lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService');
    const service = new OrganizationAdminSearchService(() => ctx.cradle<OrganizationsCradle>().emFactory());
    lazyPort<AdminSearchProviderRegistryPort>(ctx, 'adminSearchProviderRegistry').register(
      createOrganizationAdminSearchProvider({
        // Issue #305 — the rows narrow to the reach rule inside the service
        // (`orgScopeWhere('id')`); the assignments only rank them.
        search: async (query) => service.search(query, await assignedOrganizationIdsForRanking()),
        translate: (key, language) => i18n.translate('organizations', key, language),
      }),
    );
  });

  // Issue #1878 — the clock of the automatic tax-ID lookups, attached through `ctx.worker` so it
  // stops with the module and only where this process consumes queues.
  ctx.routes(async (app) => {
    const cradle = () => ctx.cradle<OrganizationsCradle>();
    await startTaxIdRetries({
      processRunsWorkers: cradle().processRunsWorkers,
      moduleQueueRedis: cradle().moduleQueueRedis,
      retries: cradle().organizationsTaxIdRetryService,
      isPresent: () => effectiveState.isPresent('organizations'),
      log: ctx.log,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
      onClose: (close) => {
        app.addHook('onClose', close);
      },
    });
  });

  // `specs/191-membership-join-requests/` WP-2 — the join requests' port,
  // subscribers and expiry sweep; WP-3 — the registration-conflict policy point
  // and what registration and verification take from it. Read by the factories
  // above, which the container resolves after this function returns.
  joinRequests = registerJoinRequests(ctx);
}

/**
 * `organizationCommandPort`'s construction (`specs/186-aggregate-ports/` US1).
 * Every other module's port is resolved per call through `lazyPort`, so the
 * gates stay live inside this singleton; this module's own services are read
 * from the cradle per call, as they are built after the port's registration.
 */
function organizationCommandServiceFor(
  ctx: ModuleContext,
  commandBus: OrganizationsCradle['commandBus'],
  roleCache: OrganizationsCradle['organizationRoleCache'],
): OrganizationCommandService {
  const cradle = () => ctx.cradle<OrganizationsCradle>();
  return new OrganizationCommandService({
    commandBus,
    accounts: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
    roleCache,
    aggregate: {
      emFactory: () => cradle().emFactory(),
      membership: lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort'),
      dictionaryValidator: lazyPort<DictionaryValidator>(ctx, 'dictionaryValidator'),
      // As the admin create and the parent route pass it (`routes.admin.ts`).
      tree: lazyPort<OrganizationTreeService>(ctx, 'organizationTreeService'),
      customFieldValues: lazyPort<CustomFieldValuePort>(ctx, 'customFieldValueService'),
      moderation: () => cradle().organizationModerationService,
      restrictions: () => cradle().organizationRestrictionPort,
      adminUsers: lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort'),
    },
  });
}

/**
 * The one construction of `SalesRepAssignmentService` (issue #108, #305): the
 * roll-up deps are not optional at this seam, so no port built over the
 * service can apply the flat rule by omission.
 */
function salesRepAssignmentServiceFor(
  ctx: ModuleContext,
  emFactory: OrganizationsCradle['emFactory'],
  // `organization.sales_rep_assign` / `_unassign` run on it (`specs/186-aggregate-ports/` R-16.7).
  commandBus: OrganizationsCradle['commandBus'],
): SalesRepAssignmentService {
  return new SalesRepAssignmentService(emFactory, commandBus, {
    treeService: lazyPort<OrganizationTreeService>(ctx, 'organizationTreeService'),
    hasRollupCapability: (adminUserId: string) =>
      // `organizations:rollup` is a core `PERMISSION_CATALOGUE` code
      // rather than another module's private string, so naming it here
      // crosses no boundary — the same call `quote_requests` makes.
      lazyPort<OrganizationsCradle['permissionService']>(
        ctx,
        'permissionService',
      ).hasPermission(adminUserId, 'organizations:rollup'),
    hasRollupCapabilities: (adminUserIds: readonly string[]) =>
      lazyPort<OrganizationsCradle['permissionService']>(ctx, 'permissionService').holdersOf(
        adminUserIds,
        'organizations:rollup',
      ),
    warn: (fields, message) => ctx.log.warn(fields, message),
  });
}

/**
 * The module's persisted entity classes, on the `./backend` subpath, as one
 * array and **no named class export** (D-168).
 *
 * This is the shape the platform reads when the package is *installed*: the
 * boot-time loader (`src/packages/package-runtime.ts`, `exported['entities']`)
 * and the static declaration reader (`scripts/lib/package-declarations.ts`),
 * which is the third source of `check:module-boundary`'s `table->owner` map and
 * the package pass of `check-entity-tenant-classification`. A missing array is
 * answered with `[]` — zero entities registered, no error anywhere.
 *
 * The order is the one `db/entities-registry.generated.ts` declared before this
 * module became a package, so the registered set is the same list in the same
 * sequence.
 */
export const entities = [
  EmailVerificationToken,
  OrganizationDeliveryMethodLink,
  OrganizationInvitation,
  OrganizationPaymentMethodLink,
  OrganizationRole,
  OrganizationSalesRepAssignment,
  OrganizationTaxIdValidation,
  OrganizationWarehouseLink,
  Organization,
  OrganizationTaxIdPolicy,
  OrganizationJoinRequest,
  // `specs/188-policy-points/` WP-B — one row per applied moderation evaluation.
  OrganizationModerationEvaluation,
  // Issue #1031 — the values one write changed, for the Organization's own history.
  OrganizationValueChange,
];

/**
 * Published for the composition root, which contributes these shapes and must
 * name their types. It reached the source files by relative path until
 * 2026-08-26, which is `TS6059` under `backend/tsconfig.build.json`'s
 * `rootDir` — even for an `import type`, because a type-only import still
 * joins the program. Nothing in `backend/src` may name a package's source, so
 * the type has to arrive through the published subpath.
 */
export type { OrganizationTreeService } from './services/organization-tree-service.js';

/**
 * The sales-channel membership bridge this module owns (feature 120, FR-015).
 *
 * Exported as well as registered because the owning module is the only honest
 * source for it: a caller that composes no platform — the bare-database test
 * harness, which constructs the kernel's membership service directly — declares
 * these from here rather than from a list of nine it keeps itself, which is
 * exactly the total map this feature deleted.
 */
export const salesChannelBridges: ReadonlyArray<{
  readonly entityType: ChannelMemberEntityType;
  readonly table: string;
  readonly entityIdColumn: string;
}> = [
  { entityType: 'organization', table: 'sales_channel_organizations', entityIdColumn: 'organization_id' },
];
