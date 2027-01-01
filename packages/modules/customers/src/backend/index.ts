import type { EntityManager } from '@mikro-orm/postgresql';
import type { FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { AuditPort, AuditRedactionPort } from '@endora-commerce/platform/kernel';
import {
  type PersonalOrganizationReadPort, ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type {
  Actor,
  AddressReadPort,
  AddressServicePort,
  AdminI18nTranslatePort,
  AdminSearchProviderRegistryPort,
  AdminRolePort,
  AdminUserReadPort,
  AuthSessionPort,
  AuthSessionReadPort,
  CartAnonymizationPort,
  CartQueryPort,
  CustomFieldListFilterPort,
  CustomFieldDefinitionReadPort,
  CustomFieldValuePort,
  CustomerAccountAdminSearchPort,
  CustomerAccountCommandPort,
  MembershipPort,
  CustomerAccountPreferencePort,
  CustomerAccountReadPort,
  CustomerAuthPort,
  CustomerAccountValueChangeReadPort,
  CustomerGroupReadPort,
  PermissionReadPort,
  CustomerPasswordResetPort,
  DefaultPreferencePort,
  EmailDefaultsRegistryPort,
  EmailDeliveryAnonymizationPort,
  EmailMailerPort,
  ImpersonationPort,
  OrderListPort,
  OrderReadPort,
  OrganizationDetailsPort,
  OrganizationMailChannelPort,
  OrganizationPermissionPort,
  OrganizationRoleReadPort,
  CustomerEmailVerificationPort,
  CustomerSignInCompletionPort,
  PersonalOrganizationPort,
  RfqCustomerPort,
  CommunicationConsentPort,
  TemplateEmailPort,
  VatValidator,
} from '@endora-commerce/contracts';
import {
  createCustomerAdminSearchProvider,
  searchCustomersForAdmin,
  type CustomerAdminSearchProviderDeps,
} from './admin-search-provider.js';
import { readChannelSetting as readSetting, type ChannelSettingScope } from './channel-setting.js';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import {
  currentSalesChannel,
  lazyPort,
  deferRequireAdmin,
  createStorefrontAddressResolver,
} from '@endora-commerce/platform/kernel';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import type { SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';
import type { SchemaExtensionReads } from '@endora-commerce/platform/kernel';
import { CUSTOMERS_SETTING_CODES } from '../manifest.js';
import { customersModule, type CustomersModuleOptions } from './plugin.js';
import { removeRetiredAddressBookQueue } from './workers/retired-address-book-queue.js';
import { startAnonymizationSweep } from './workers/anonymization-sweep-worker.js';
import { ADMIN_PASSWORD_RESET_DEFAULT } from './email-templates/transactional-defaults.js';
import { ADMIN_PASSWORD_RESET_EMAIL_CODE } from './services/admin-password-reset-email.js';

/**
 * `customers` — three settings reads that only production performed
 * (feature 072, wave 4, T140).
 *
 * `resolveAllowRegistrationWithoutOrganization`, `resolveDeletionRetentionDays`
 * and `resolvePresenceFreshnessMinutes` all read this module's own settings
 * against the system-default channel. Production spelled each as an inline
 * try/catch closure; the harness passed `async () => 365` and
 * `async () => 10` for the last two, and a **bare string literal** for the
 * first where production used `CUSTOMERS_SETTING_CODES`.
 *
 * The retention one matters beyond tidiness. It is how long a deleted
 * customer's data survives before the anonymization sweep makes the deletion
 * irreversible — a GDPR-facing number an operator configures — and the read was
 * exercised by nothing. A regression in the read, in the channel resolution, or
 * in the schema shipped green. Third instance of this exact shape after
 * `inventory` (T129) and `shopping_lists` (T133).
 *
 * All three are read here now, through the settings port, against the resolved
 * system-default channel. Both compositions run the same code.
 *
 * **The VAT validator is `organizations`' to supply** (feature 076, D-86).
 * This module used to construct `new ViesClient()` from an import of that
 * module's `integrations/` directory, over a contribution point of its own —
 * a statement that `customers` knows how the platform talks to VIES. It does
 * not. `organizations` publishes `vatValidatorPort` over the same object its
 * own tax-ID service uses, so the fake a harness contributes reaches both
 * consumers by construction rather than by two roots agreeing to pass it —
 * which is what the note this paragraph replaces claimed and the mechanism did
 * not deliver.
 *
 * Two names stay a composition's, both actor-shaped and both owned by `auth` in
 * principle: who the calling customer is, and who the moderating admin is. They
 * join the four `auth` entries already in `HOST_REGISTERED_PORTS` and drain with
 * them. The order-list getter used to be a third: it was late-bound because
 * `orders` builds the service inside its plugin body and a root bridged the
 * accessor. Feature 075's cut resolves `orderListPort` instead — the port keeps
 * that timing and answers a too-early call with a 503, so the late binding is
 * the owner's problem rather than a name two roots have to agree on.
 */

/** What `customers` resolves from the container, and the names it owns. */
export interface CustomersCradle {
  readonly emFactory: () => EntityManager;
  /** Platform-owned, beside the writer (issue #844); the retention sweep's. */
  readonly auditRedactionService: AuditRedactionPort;
  /** The kernel's audit port: the customer's change history (issue #3627). */
  readonly auditLogService: AuditPort;
  readonly settingsReadPort: SettingsReadPort;
  readonly salesChannelResolutionPort: SalesChannelResolutionPort;
  readonly requireAdmin: RequireAdminFactory;
  readonly requireCustomer: CustomersModuleOptions['requireCustomer'];
  readonly customerAuthService: CustomersModuleOptions['customerAuthService'];
  readonly passwordResetService: CustomersModuleOptions['passwordResetService'];
  readonly customFieldValueService: CustomFieldValuePort;
  /**
   * `specs/193-admin-form-extensions/` FR-015 — the platform's
   * extension-attribute reader, registered by the composition root beside
   * `effectiveState`; read at the point of use, as `organizations` reads it.
   */
  readonly schemaExtensionReads: SchemaExtensionReads;
  readonly rfqService: RfqCustomerPort;
  /** Owned by `organizations`: which organizations a staff member may act on. */
  readonly organizationSalesRepScopePort: CustomersModuleOptions['salesRepVisibility'];
  readonly emailMailer: EmailMailerPort;
  /** The storefront origin the set-password link points at. */
  readonly storefrontBaseUrl: string;
  /** Root-shaped, owner `auth`: who is asking, with a nullable organisation. */
  readonly customerActorResolver: CustomersModuleOptions['resolveCustomerActor'];
  /**
   * The moderating admin and the scope they see, defaulted by this module since
   * `specs/117-instance-bring-up/` Phase 6 — see `registerModerationActor`
   * below. A root that answers differently still contributes over it; the test
   * harness does.
   */
  readonly customerModerationActorResolver: CustomersModuleOptions['resolveModerationActor'];
  /**
   * Whether this process runs queue consumers (Principle X) — the platform's
   * one module-agnostic answer, `false` in the test kit.
   */
  readonly processRunsWorkers: boolean;
  /**
   * The connection a module may build a BullMQ queue on; `undefined` is a
   * composition that wants no queues: the anonymization sweep's consumer is
   * then not built, and the retired address-book queue is left alone.
   */
  readonly moduleQueueRedis: Redis | undefined;
  readonly customers: ReturnType<typeof customersModule>;
}

/**
 * Who is moderating, and which organizations they may act on — defaulted here
 * (`specs/117-instance-bring-up/` Phase 6, FR-033).
 *
 * It was contributed by `backend/src/composition.ts` and by
 * `backend/test/helpers/test-server.ts` and by nothing else, so a composition
 * that is neither — which is every client instance — could not resolve it, and
 * met that fact as a 500 on the first admin customer screen rather than at
 * boot.
 *
 * The production root wrote the role lookup as `knex.raw` over `admin_users`
 * and `admin_roles`, which is two modules' tables read on this module's
 * `EntityManager`, outside either owner's gate. The two ports say the same
 * thing and are already this manifest's declared `dependencies`; the test
 * harness had been written this way since T140, so the port shape is the one
 * with the prior art and the SQL is what goes.
 */
function registerModerationActor(ctx: ModuleContext): void {
  ctx.di.register({
    customerModerationActorResolver: ctx
      .asFunction(() => {
        const admins = lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort');
        const roles = lazyPort<AdminRolePort>(ctx, 'adminRolePort');
        return async (request: FastifyRequest) => {
          const actor = request.actor as Actor | undefined;
          if (actor?.kind !== 'admin') {
            throw new HttpError(401, ERROR_CODES.UNAUTHORIZED, 'Admin session required.');
          }
          return moderationActorFor({ admins, roles }, actor.adminUserId);
        };
      })
      .singleton(),
  });
}

/**
 * Who is moderating, and whether their reach is scoped at all — the customer
 * list's scope, asked by its routes for the request's admin and by global
 * search for the searching admin (`specs/150-admin-global-search/`).
 */
async function moderationActorFor(
  ports: {
    admins: AdminUserReadPort;
    roles: AdminRolePort;
  },
  adminUserId: string,
): Promise<{ adminUserId: string; isPlatformAdmin: boolean }> {
  const adminUser = await ports.admins.findById(adminUserId);
  // `getById` cannot 404 here: `admin_users_admin_role_fk` is
  // `on delete restrict`, so a non-null `adminRoleId` names a row.
  const role = adminUser?.adminRoleId ? await ports.roles.getById(adminUser.adminRoleId) : null;
  const isPlatformAdmin = role?.code !== 'sales_representative';
  // Issue #305 — which organizations a sales representative reaches is not
  // this module's to list: it is the ambient tenant context's, derived by
  // `organizations`' one reach rule (assigned, roll-up and every unassigned
  // organization), and `CustomerAccount` reads are narrowed by it.
  return { adminUserId, isPlatformAdmin };
}

/**
 * What global search's Customer provider reads through: `customer_accounts`'
 * admin search with the customer list's own scope — the moderation actor its
 * route resolves, asked for the searching admin — and this module's bundle for
 * status labels. Built outside the boot hook so the hook only registers.
 */
function customerAdminSearchDeps(ctx: ModuleContext): CustomerAdminSearchProviderDeps {
  const scopePorts = {
    admins: lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort'),
    roles: lazyPort<AdminRolePort>(ctx, 'adminRolePort'),
  };
  const searchDeps = {
    accountSearch: lazyPort<CustomerAccountAdminSearchPort>(ctx, 'customerAccountAdminSearchPort'),
    accounts: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
    organizations: lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
  };
  const i18n = lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService');
  return {
    search: async (query, adminUserId) =>
      searchCustomersForAdmin(searchDeps, query, await moderationActorFor(scopePorts, adminUserId)),
    translate: (key, language) => i18n.translate('customers', key, language),
  };
}

export function registerModule(ctx: ModuleContext): void {
  const cradle = (): CustomersCradle => ctx.cradle<CustomersCradle>();
  registerModerationActor(ctx);
  // `specs/189-command-middleware/` D-296.15 — the grant that proves the
  // storefront registration's buyer-self-service claim to
  // `customerAccountCommandPort`, asked once and handed to the service by
  // closure, never through the container.
  const registrationBuyerSelfService = ctx.buyerSelfServiceCallGrant('customer_account.register_standalone');

  /** See `readChannelSetting` in `./channel-setting.ts` (issue #773). */
  const readChannelSetting = <T>(
    code: string,
    schema: Parameters<SettingsReadPort['get']>[2],
    fallback: T,
    scope?: ChannelSettingScope,
  ): Promise<T> =>
    readSetting(
      {
        // Getters, so a cradle that cannot resolve degrades inside the reader's
        // try/catch exactly as the inline closure did.
        get settingsReadPort() {
          return cradle().settingsReadPort;
        },
        get salesChannelResolutionPort() {
          return cradle().salesChannelResolutionPort;
        },
        currentChannelId: () => currentSalesChannel()?.id,
      },
      code,
      schema,
      fallback,
      scope,
    );

  // `specs/173-b2c-address-book-merge/` release 1 removed
  // `customerAddressReadPort` and release 2 the personal address book itself:
  // every customer's one book is their Organization's (#769).

  ctx.di.register({
    customers: ctx
      .asFunction(
        ({ emFactory, auditRedactionService, auditLogService }: CustomersCradle) =>
          customersModule({
            emFactory,
            auditRedactionService,
            // Every one of these is another module's gated port and is stored by
            // the constructor, so a singleton may not hold one directly.
            // Feature 075, Phase C (issue #195) — `customerAuthPort` rather
            // than the `customerAuthService` class registration. Unlike the
            // address pair this was never a record type over a class: the
            // cradle field resolved to a direct class-type import, an ordinary
            // FR-011 edge that happened to share the container name.
            customerAuthService: lazyPort<CustomerAuthPort>(ctx, 'customerAuthPort'),
            passwordResetService: lazyPort<CustomerPasswordResetPort>(
              ctx,
              'passwordResetService',
            ),
            // D-98.2 / issue #196 — `authSessionPort` is the name the contract
            // publishes; `sessionService` is `auth`'s class registration, and
            // resolving it here was the leak D-98.1 repaired for `addressService`.
            sessionService: lazyPort<AuthSessionPort>(ctx, 'authSessionPort'),
            customerAccountReadPort: lazyPort<CustomerAccountReadPort>(
              ctx,
              'customerAccountReadPort',
            ),
            // Issue #652 (D-292) — the buyer's e-mail-language write.
            customerAccountPreferencePort: lazyPort<CustomerAccountPreferencePort>(
              ctx,
              'customerAccountPreferencePort',
            ),
            // Feature 075, Phase C — the rest of `customer_accounts`' surface
            // this module's screens run on. Every one of these replaced a
            // direct load or mutation of that module's `CustomerAccount`
            // entity: the block/unblock/delete/restore/assign writes, the
            // retention scrub, the admin list's paginated query, and the
            // customer-group names beside it.
            // `specs/186-aggregate-ports/` (issue #1822) — the account writes
            // are the aggregate port's Commands; the two Organization moves are
            // the membership Command (`specs/191-membership-join-requests/` T027).
            customerAccountCommandPort: lazyPort<CustomerAccountCommandPort>(ctx, 'customerAccountCommandPort'),
            registrationBuyerSelfService,
            membershipPort: lazyPort<MembershipPort>(ctx, 'membershipPort'),
            customerAccountAdminSearchPort: lazyPort<CustomerAccountAdminSearchPort>(
              ctx,
              'customerAccountAdminSearchPort',
            ),
            customerGroupReadPort: lazyPort<CustomerGroupReadPort>(ctx, 'customerGroupReadPort'),
            // `organizations`' row-level read (names on the admin list, the
            // existence check on the assignment screen) and its personal-org
            // provisioner, which the B2C registration and the retention sweep
            // both go through. Both replaced an `em.findOne(Organization, …)`
            // — and the sweep's three-field scrub of that row — here.
            organizationDetailsPort: lazyPort<OrganizationDetailsPort>(
              ctx,
              'organizationDetailsPort',
            ),
            customerSignInCompletionPort: lazyPort<CustomerSignInCompletionPort>(ctx, 'customerSignInCompletionPort'),
            customerEmailVerificationPort: lazyPort<CustomerEmailVerificationPort>(ctx, 'customerEmailVerificationPort'),
            personalOrganizationPort: lazyPort<PersonalOrganizationPort>(
              ctx,
              'personalOrganizationPort',
            ),
            // `specs/170-organization-roles/` WP-02b — the role an account moved
            // to another Organization holds there.
            organizationRoleReadPort: lazyPort<OrganizationRoleReadPort>(ctx, 'organizationRoleReadPort'),
            // `specs/170-organization-roles/` WP-03 — the self-service profile's permissions (FR-056).
            organizationPermissionPort: lazyPort<OrganizationPermissionPort>(ctx, 'organizationPermissionPort'),
            // `addresses`' read: the customer's Organization book, every
            // customer's one address book (`specs/173-b2c-address-book-merge/`).
            addressReadPort: lazyPort<AddressReadPort>(ctx, 'addressReadPort'),
            // …and its write: the retention sweep anonymizes with it (OD-7).
            addressServicePort: lazyPort<AddressServicePort>(ctx, 'addressServicePort'),
            customFieldValues: lazyPort<CustomFieldValuePort>(ctx, 'customFieldValueService'),
            // `specs/193-admin-form-extensions/` D-300.56 — the definitions
            // `validateAndMerge` reads, for what `extensions` means on the write.
            customFieldDefinitions: lazyPort<CustomFieldDefinitionReadPort>(ctx, 'customFieldDefinitionReadPort'),
            // `specs/193-admin-form-extensions/` FR-015 — `?extensions=` on the
            // customer detail; resolved per call from the kernel registration.
            schemaExtensionReads: {
              attach: (em, host, records, requested) =>
                cradle().schemaExtensionReads.attach(em, host, records, requested),
            },
            // Issue #1903 — the admin list's custom-field filters
            // (`specs/157-custom-fields-list-filters/`).
            customFieldListFilter: lazyPort<CustomFieldListFilterPort>(ctx, 'customFieldListFilterPort'),
            rfqService: lazyPort<RfqCustomerPort>(ctx, 'rfqService'),
            // Issue #3627 — the customer's change history: the platform's audit log for what
            // happened, `customer_accounts`' value store for the values.
            history: {
              auditLog: auditLogService,
              adminUsers: lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort'),
              permissions: lazyPort<PermissionReadPort>(ctx, 'permissionService'),
              valueChanges: lazyPort<CustomerAccountValueChangeReadPort>(ctx, 'customerAccountValueChangeReadPort'),
              customerGroups: lazyPort<CustomerGroupReadPort>(ctx, 'customerGroupReadPort'),
            },
            communicationConsentPort: lazyPort<CommunicationConsentPort>(ctx, 'communicationConsentPort'),
            // Issue #108 — `organizations`' scope, not a private copy of its
            // wiring. The copy this replaces omitted the optional subtree deps,
            // so feature 056's roll-up was skipped for every block / unblock /
            // delete / org-assign decision, and `tsc` had nothing to say about
            // it.
            salesRepVisibility: lazyPort<CustomersCradle['organizationSalesRepScopePort']>(
              ctx,
              'organizationSalesRepScopePort',
            ),
            mailer: lazyPort<EmailMailerPort>(ctx, 'emailMailer'),
            // Issue #1295 — the operator-triggered password-reset e-mail is a
            // transactional template; the mailer above is its fallback.
            templateEmail: lazyPort<TemplateEmailPort>(ctx, 'templateEmailPort'),
            // Feature 075 — `carts`' reporting read and `admin_users`'
            // impersonation seam, where this module built a second instance of
            // each from an import of the owner's directory. Both are gated
            // ports, so a singleton may not hold one directly.
            cartQueryPort: lazyPort<CartQueryPort>(ctx, 'cartQueryPort'),
            // Issue #920 — and its step in the anonymisation sweep.
            cartAnonymizationPort: lazyPort<CartAnonymizationPort>(ctx, 'cartAnonymizationPort'),
            // Issue #928 — `email`'s step: the records of the e-mails sent to the account.
            emailDeliveryAnonymizationPort: lazyPort<EmailDeliveryAnonymizationPort>(
              ctx,
              'emailDeliveryAnonymizationPort',
            ),
            impersonationPort: lazyPort<ImpersonationPort>(ctx, 'impersonationPort'),
            // `auth`'s read over the session table, for the online-customers
            // panel — the last thing in this module that named `Session`.
            authSessionReadPort: lazyPort<AuthSessionReadPort>(ctx, 'authSessionReadPort'),
            // `orders`' published list, replacing the late-bound accessor and
            // the `Pick<OrderListService, 'list'>` that typed it. `orders` is
            // non-deactivatable, so the edge is an ordinary binding dependency
            // and the panels have no absent state to degrade into: the port's
            // own 503 covers the window before `orders` registers its routes.
            orderList: lazyPort<OrderListPort>(ctx, 'orderListPort'),
            // Feature 080, T048 (D-169) — `orders`' row-level read, for the
            // customer-detail header's sales-channel list. That list was an
            // `em.find(Order, …)` inside this module: a plain read of another
            // module's table, which kept answering out of an `orders` the
            // platform was not serving. A read takes a read-port method, never
            // an `EntityManager`-taking apply port. Same binding edge as
            // `orderListPort` above and the same manifest `dependencies` entry.
            orderReadPort: lazyPort<OrderReadPort>(ctx, 'orderReadPort'),
            // Feature 076 (D-86) — `organizations`' port, resolved lazily: the
            // factory below is a singleton and stores what it is handed, and a
            // captured gate keeps answering after its owner is switched off.
            vatValidator: lazyPort<VatValidator>(ctx, 'vatValidatorPort'),
            // Issue #216 — the ordering defaults this module renders and edits
            // belong to `quick_order`. Until now it built a **second instance**
            // of that module's `DefaultPreferenceService` from an import of its
            // directory, so the two holders had to be converted together and
            // the port published for this consumer went unreached. Binding, per
            // the port's own contract: a switched-off `quick_order` answers 503
            // `MODULE_DISABLED` at the seam rather than half a set of defaults.
            defaultPreferencePort: lazyPort<DefaultPreferencePort>(ctx, 'defaultPreferencePort'),
            storefrontAddressFor: createStorefrontAddressResolver(
              (salesChannelId) => cradle().settingsReadPort.get('sales_channels.storefront_url', salesChannelId, z.string()),
              cradle().storefrontBaseUrl,
            ),
            linkChannel: async (organizationId) =>
              cradle().salesChannelResolutionPort.getById(
                await lazyPort<OrganizationMailChannelPort>(ctx, 'organizationMailChannelPort').mailChannelIdFor(organizationId),
              ),
            requireAdmin: deferRequireAdmin(() => cradle().requireAdmin),
            requireCustomer: (req, reply) => cradle().requireCustomer(req, reply),
            resolveCustomerActor: (req: FastifyRequest) => cradle().customerActorResolver(req),
            resolveModerationActor: (req: FastifyRequest) =>
              cradle().customerModerationActorResolver(req),
            // The three reads that used to be a root's, one of them exercised
            // by no test at all — see the note above.
            personalOrganizationReadPort: lazyPort<PersonalOrganizationReadPort>(ctx, 'personalOrganizationReadPort'),
            resolveAllowRegistrationWithoutOrganization: () =>
              readChannelSetting(
                CUSTOMERS_SETTING_CODES.ALLOW_REGISTRATION_WITHOUT_ORGANIZATION,
                z.boolean(),
                false,
                'request',
              ),
            resolveDeletionRetentionDays: () =>
              readChannelSetting(CUSTOMERS_SETTING_CODES.DELETION_RETENTION_DAYS, z.number(), 365),
            resolvePresenceFreshnessMinutes: () =>
              readChannelSetting(
                CUSTOMERS_SETTING_CODES.PRESENCE_FRESHNESS_MINUTES,
                z.number(),
                10,
              ),
          }),
      )
      .singleton(),
  });

  ctx.routes(async (app) => {
    await cradle().customers.plugin(app);

    // `specs/173-b2c-address-book-merge/` release 2 — the release-1 job that
    // retired the personal address book is gone with its table, and nothing
    // consumes its queue. What a release-1 process left there is removed at
    // each boot of a process that consumes queues, so it does not sit in Redis
    // for good; a failure is logged and the boot goes on.
    await removeRetiredAddressBookQueue({
      processRunsWorkers: cradle().processRunsWorkers,
      moduleQueueRedis: cradle().moduleQueueRedis,
      log: ctx.log,
    });

    // The clock of the retention sweep (issue #677): a daily Job Scheduler and
    // its consumer. Until this call existed nothing ran
    // `AnonymizationSweepWorker.sweep()` at all, so a deleted account kept its
    // personal data past `customers.deletion_retention_days` indefinitely.
    // Attached through `ctx.worker`, so no tick runs while this module is off,
    // and only where this process consumes queues.
    await startAnonymizationSweep({
      processRunsWorkers: cradle().processRunsWorkers,
      moduleQueueRedis: cradle().moduleQueueRedis,
      sweeper: cradle().customers.handle().anonymizationSweepWorker,
      log: ctx.log,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
      onClose: (close) => {
        app.addHook('onClose', close);
      },
    });
  });

  /**
   * The default subject and content for the transactional e-mail this module
   * declares in its manifest (issue #1295) — a **contribution** hook, as every
   * other module's: `transactional_emails`' boot reconciler reads the registry
   * once, inside its plugin body, so this always lands first.
   */
  ctx.onBoot(() => {
    lazyPort<EmailDefaultsRegistryPort>(ctx, 'emailDefaultsPort').register(
      ADMIN_PASSWORD_RESET_EMAIL_CODE,
      ADMIN_PASSWORD_RESET_DEFAULT,
      'customers',
    );
  });

  /**
   * The Customer record type for admin global search
   * (`specs/150-admin-global-search/`, T045) — a **contribution** hook: it
   * pushes an inert provider into `admin_search`'s ungated registry and does
   * nothing else, so it carries no presence probe (D-67/D-68). The registry
   * leaves it out at enumeration while this module is switched off.
   *
   * The scope is the customer list's: the same moderation actor its route
   * resolves, asked for the searching admin.
   */
  ctx.onBoot(() => {
    lazyPort<AdminSearchProviderRegistryPort>(ctx, 'adminSearchProviderRegistry').register(
      createCustomerAdminSearchProvider(customerAdminSearchDeps(ctx)),
    );
  });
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
 *
 * Empty since `specs/173-b2c-address-book-merge/` release 2 dropped
 * `customer_addresses`, this module's one table: the records it serves are
 * other modules', read and written through their ports.
 */
export const entities: readonly never[] = [];
