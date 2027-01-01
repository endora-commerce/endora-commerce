import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { CUSTOMER_ACCOUNT_ANONYMIZED_EVENT, type ChannelMemberEntityType } from '@endora-commerce/contracts';
import { normalizeEmailAddress } from '@endora-commerce/contracts';
import type { AuditReferenceRegistryPort } from '@endora-commerce/contracts';
import type {
  AddressReadPort,
  AddressServicePort,
  AdminI18nTranslatePort,
  AuthSessionPort,
  CartAnonymizationPort,
  CustomerAccountAdminSearchPort,
  CustomerAccountCommandPort,
  CustomerAccountLifecycleWritePort,
  CustomerAccountMemberWritePort,
  CustomerAccountReadPort,
  CustomerAccountRoleCommandPort,
  CustomerAccountMemberCommandPort,
  CustomerAccountPreferencePort,
  CustomerAuthPort,
  CustomerAuthenticationThrottlePort,
  CustomerAccountValueChangeReadPort,
  CustomerGroupReadPort,
  CustomerPasswordResetPort,
  CustomerPasswordStatePort,
  CustomerSocialLoginPort,
  CustomerPasswordVerificationPort,
  CustomerRolePort,
  CustomerRollupScopePort,
  EmailDeliveryAnonymizationPort,
  MfaEnrolmentStatePort,
  MfaLoginPort,
  OrganizationDetailsPort,
  OrganizationRoleReadPort,
  OrderReadPort,
  PersonalOrganizationPort,
  SecretReencryptionRegistryPort,
  SettingWriteValidatorRegistryPort,
} from '@endora-commerce/contracts';
import type {
  AttemptCounterStore,
  AuditPort,
  AuditRedactionPort,
  SalesChannelAccessPort,
} from '@endora-commerce/platform/kernel';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { EventBus } from '@endora-commerce/platform/events';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import {
  lazyEntityExtensionReads,
  lazyPort,
  type EntityExtensionReads,
  deferRequireAdmin,
  parseEncryptionKeyList,
} from '@endora-commerce/platform/kernel';
import { registerCustomerAccountAuditReferences } from './services/audit-references.js';
import { effectiveState } from '@endora-commerce/platform/kernel';
import type { RequireAdminFactory, RequireCustomerGuard } from '@endora-commerce/platform/kernel';
import type { SalesChannelResolutionPort, SettingsReadPort } from '@endora-commerce/platform/kernel';
import type { PersonalOrganizationProvisionApi } from '@endora-commerce/mod-organizations/ports';
import { CustomerAccount } from './entities/customer-account.entity.js';
import { CustomerCommunicationConsent } from './entities/customer-communication-consent.entity.js';
import { CustomerCommunicationConsentProof } from './entities/customer-communication-consent-proof.entity.js';
import { CustomerAccountValueChange } from './entities/customer-account-value-change.entity.js';
import { CustomerAccountValueChangeReadService } from './services/customer-account-value-store.js';
import { CustomerGroup } from './entities/customer-group.entity.js';
import { PasswordResetToken } from './entities/password-reset-token.entity.js';
import { prepareCustomerAccountCreate } from './commands/customer-account-create.command.js';
import { makeRegisterSocialCommand } from './commands/customer-account-register-social.command.js';
import { customerAccountFieldSetRegistration } from './forms/customer-account-field-set.js';
import { registerCustomerGroupAdminRoutes } from './routes.admin.js';
import {
  CustomerAccountMemberWriteService,
  CustomerAccountReadService,
  CustomerPasswordStateService,
  CustomerPasswordVerificationService,
  createCustomerAccountRoleCommandPort,
  createCustomerAccountMemberCommandPort,
  createCustomerAuthPort,
  createCustomerRolePort,
} from './services/customer-account-ports.js';
import {
  CustomerAccountAdminSearchService,
  CustomerAccountLifecycleWriteService,
} from './services/customer-account-lifecycle-ports.js';
import { CustomerAnonymizationService } from './services/customer-anonymization-service.js';
import { CustomerAuthService } from './services/customer-auth-service.js';
import { CustomerAccountCommandService } from './services/customer-account-command-port.js';
import { CustomerAccountPreferenceService } from './services/customer-account-preference-port.js';
import { CustomerAuthenticationThrottle } from './services/customer-authentication-throttle.js';
import { CustomerGroupReadService } from './services/customer-group-read-port.js';
import { CustomerGroupService } from './services/customer-group-service.js';
import { CustomerRollupScopeService } from './services/customer-rollup-scope.js';
import { deletionRetentionDaysReader } from './services/deletion-retention.js';
import { createKeptDataRetentionPort, createKeptDataRetentionValidator } from './services/kept-data-retention.js';
import { PasswordResetService } from './services/password-reset-service.js';
import { CommunicationConsentPurposeRegistry } from './services/communication-consent-purpose-registry.js';
import { CommunicationConsentSenders, createConsentSenderSettingValidator } from './services/communication-consent-sender.js';
import { CommunicationConsentService } from './services/communication-consent-service.js';
import {
  createConsentWithdrawalLinks,
  type ConsentLinkSeal,
  type ConsentWithdrawalLinks,
} from './services/consent-withdrawal-links.js';
import { ConsentProofAddressCodec } from './services/consent-proof-address-codec.js';
import { createConsentProofArchivePort } from './services/consent-proof-archive.js';
import type { ConsentProofArchivePort } from '../ports/index.js';
import { createConsentProofReencryptionStore } from './services/consent-proof-reencryption.js';
import { ConsentProofService } from './services/consent-proof-service.js';
import { EXPIRE_CONSENT_PROOF_ACTION } from './commands/consent-proof.commands.js';
import { registerConsentProofAdminRoutes } from './routes.admin.consent-proofs.js';
import { AnonymizationSweepWorker, startAnonymizationSweep } from './workers/anonymization-sweep-worker.js';
import { startConsentProofExpiry } from './workers/consent-proof-expiry-worker.js';
import { registerCommunicationConsentRoutes } from './routes.communication-consents.js';
import type { TwoFactorEnrolmentReader } from './services/two-factor-enrolments.js';
import type { KeptDataRetentionPort, MembershipPort } from '@endora-commerce/contracts';
import type { RecordMergeService } from '@endora-commerce/platform/kernel';
import { createMembershipPort } from './services/membership-port.js';
import { organizationFactsOver } from './commands/customer-account-role-rules.js';
import { toCustomerAccountRecord, toOneCustomerAccountRecord } from './services/customer-account-ports.js';
import {
  CUSTOMER_ACCOUNTS_MERGE_PARTICIPATION_KEY,
  CustomerAccountMergeParticipant,
} from './merge/organization-merge-participant.js';

/**
 * `customer_accounts` — one customer auth service, where there were two
 * (feature 072, wave 1, T094).
 *
 * The module serves no sign-in route: `organizations` serves customer login and
 * registration, `customers` serves the self-service surface. Both built their
 * own `CustomerAuthService`, and the third constructor argument differed:
 *
 *     organizations:  new CustomerAuthService(em, sessions, options.getMfaLoginPort, audit)
 *     customers:      new CustomerAuthService(em, sessions, undefined, audit)
 *                                                          ^ "not wired in the
 *                                                            customers composition"
 *
 * That comment was accurate rather than careless, and this is **not** a live
 * MFA bypass today: `getMfaLoginPort` is consulted only inside `login()`, the
 * single login route lives in `organizations`, and the `customers` instance is
 * used only for `changePassword`. What it is, is the `addresses` shape — two
 * instances of one service that are not required to agree, one of which cannot
 * enforce a second factor. The day a customer-side route needs `login()`, the
 * divergence stops being latent, and nothing in the tree would flag it.
 *
 * `PasswordResetService` was doubled the same way, with identical arguments.
 *
 * **The MFA port is resolved here now, behind a presence probe** (D-96). It was
 * a contribution both roots filled from one getter — a root resolving a gated
 * port on this module's behalf, which is composition checklist item 6 — and the
 * harness captured that gate at compose time, so `mfa` switched off was
 * unobservable. The edge is declared `degrades-without` in this module's
 * manifest: `mfa` declares `customer_accounts`, so the ordinary declaration
 * would close a cycle and would make customer login refuse the operator's flip.
 *
 * Everything here is a **port**: `organizations` and `customers` resolve these
 * services across a module boundary, so an operator switching customer accounts
 * off should get an explicit 503 rather than a service that half-answers.
 *
 * `customerOrgResolver` moves here from `HOST_REGISTERED_PORTS`, where a
 * composition root stood in for this module. `auth` reads it in its request
 * hook to attach the organization to a customer session, and to refuse a
 * session whose account is blocked or deleted; the lookup is a plain
 * read of this module's own table, so it belongs to this module and the root's
 * entry goes away.
 *
 * **Social-login account creation came home in T143a cluster 6, and the two
 * roots disagreed about what it does.** Both wrote `mfaSocialAccountResolvers`
 * closures that read and created rows in this module's table. Production gated
 * the creation on `customers.allow_registration_without_organization`, which
 * ships **off**; the harness gated it on nothing, so federated sign-in
 * auto-created an account in every test run and the gate itself was covered by
 * no test — a policy the platform has and the suite denied. Production
 * system-scoped the identity read (tenancy comes after identity) and the
 * harness did not, and production minted a random password where the harness
 * hashed one fixed string for every auto-created account. One implementation
 * now, and it is this module's, because the table is.
 */

export interface CustomerAccountsCradle {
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
  readonly auditLogService: AuditPort;
  /** Platform-owned, beside the writer (issue #844); the anonymization's. */
  readonly auditRedactionService: AuditRedactionPort;
  /** The host's Redis client, as far as the authentication throttle uses it. */
  readonly redis: AttemptCounterStore;
  /** Feature 054 — the customer-group writes audit co-transactionally. */
  readonly commandBus: CommandBus;
  /** The in-process bus `customer_account.anonymized.v1` is published on (read per call). */
  readonly eventBus: EventBus;
  /** `auth`'s admin guard, for the customer-group admin routes. */
  readonly requireAdmin: RequireAdminFactory;
  readonly settingsReadPort: SettingsReadPort;
  /**
   * The two customer-side halves of `mfa`'s `SocialIdentityDeps` (T143a): match
   * a verified provider e-mail to an account, and create one when nothing
   * matches and the platform allows an org-less registration.
   */
  readonly customerSocialLoginPort: CustomerSocialLoginPort;
  readonly customerAuthService: CustomerAuthService;
  readonly passwordResetService: PasswordResetService;
  readonly customerAuthenticationThrottle: CustomerAuthenticationThrottle;
  readonly customerGroupService: CustomerGroupService;
  readonly requireCustomer: RequireCustomerGuard;
  /**
   * The platform's purpose-bound seal, named by its shape: a module never imports the platform's
   * composition subpath (`check:platform-surface`).
   */
  readonly cursorSeal: ConsentLinkSeal;
  readonly consentWithdrawalLinks: ConsentWithdrawalLinks;
  readonly communicationConsentPurposeRegistry: CommunicationConsentPurposeRegistry;
  readonly communicationConsentSenders: CommunicationConsentSenders;
  readonly communicationConsentPort: CommunicationConsentService;
  readonly consentProofService: ConsentProofService;
  readonly anonymizationSweepWorker: AnonymizationSweepWorker;
  /** Whether this process consumes queues, and the connection to build one on. */
  readonly processRunsWorkers: boolean;
  readonly moduleQueueRedis: Redis | undefined;
}

export function registerModule(ctx: ModuleContext): void {
  /**
   * Feature 120 (FR-015) — the sales-channel membership bridge this module owns.
   *
   * The platform used to hold a map **total** over
   * `ChannelMemberEntityTypeSchema`, naming this module's bridge table from
   * inside the kernel. That is D-52/D-53's prohibition expressed in a contract
   * instead of an import, and it meant a membership call for 'customer' on an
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
    const { salesChannelBridgeRegistry } = ctx.cradle<CustomerAccountsCradle>();
    for (const bridge of salesChannelBridges) salesChannelBridgeRegistry.register(bridge);
  });

  // D-96 — resolved once, called through on every login. The gate `mfa`'s
  // `providePort` put on this name is transient, so the proxy asks about the
  // module's effective state at each call rather than at composition.
  const mfaLoginPort = lazyPort<MfaLoginPort>(ctx, 'mfaLoginPort');

  // The live source of `twoFactorEnabled`, on the same terms as the login port
  // above and for the same reason. This module's `two_factor_confirmed_at`
  // column lost its only non-null writer when the superseded TOTP path was
  // deleted, so the field derived from it was a provably constant `false` —
  // including on `GET /api/v1/me/customer`, which is the buyer's own account
  // page telling them their account is unprotected while it is not.
  const mfaEnrolmentStatePort = lazyPort<MfaEnrolmentStatePort>(ctx, 'mfaEnrolmentStatePort');

  /**
   * `specs/170-organization-roles/` — which roles an Organization has is
   * `organizations`' fact (this module already declares that module). Resolved
   * per call, like every port above; never captured into a singleton.
   */
  const organizationRoles = lazyPort<OrganizationRoleReadPort>(ctx, 'organizationRoleReadPort');

  /**
   * Issue #1966 — what this module's Commands read of an Organization and its
   * roles, on the Command's own `EntityManager`, through `organizations`'
   * co-transactional seam. `organizationRoles` above answers from the role
   * cache on another connection; it stays for reads outside a Command.
   */
  const organizationFacts = organizationFactsOver(() =>
    lazyPort<PersonalOrganizationProvisionApi>(ctx, 'personalOrganizationProvisionApi'),
  );

  /**
   * The degrade is performed by **not resolving**, exactly as the login port's
   * getter below does it — presence is decided first and there is deliberately
   * no `catch` anywhere near the port. A buyer's own account page is the wrong
   * place for a 503, and `false` is not a substitute for the answer here: with
   * `mfa` absent no sign-in asks for a second factor, so no account is
   * protected by one. The sentence an operator is shown before the flip is this
   * module's `degrades-without` entry for `mfaEnrolmentStatePort`.
   */
  const twoFactorEnrolments: TwoFactorEnrolmentReader = async (customerAccountIds) => {
    if (!effectiveState.isPresent('mfa')) return new Set<string>();
    return new Set(await mfaEnrolmentStatePort.activeSubjectIds('customer', customerAccountIds));
  };

  // ---------------------------------------------------------------------------
  // Feature 075, Phase P — the published surface.
  //
  // The three ports below this block already existed; what they lacked was a
  // contract a consumer could name without naming a file in this directory.
  // One of them (`passwordResetService`) already returns a plain shape, so it
  // gains nothing but a type parameter, which is now the compile-time proof
  // that it still satisfies what was published.
  //
  // The other two return the `CustomerAccount` **entity**, and an entity
  // crossing a boundary is the problem this feature exists to remove — so they
  // get record-returning siblings rather than a rename. `customerAuthPort` and
  // `customerRolePort` are what the consumers rewired to — `customers` was the
  // last of them, in issue #195 — and `customerAuthService` stays registered
  // because that adapter is built over it. `customerRoleService` went with
  // `RoleService` (`specs/170-organization-roles/` WP-02b): `customerRolePort`
  // runs the member Commands itself.
  // ---------------------------------------------------------------------------

  ctx.di.providePort<CustomerAccountReadPort>(
    'customerAccountReadPort',
    ctx
      .asFunction(
        ({ emFactory }: CustomerAccountsCradle) =>
          new CustomerAccountReadService(
            emFactory,
            twoFactorEnrolments,
            organizationRoles,
            // `specs/187-side-table-extensions/` FR-058 — `include` on the
            // record reads; the kernel's `entityExtensionReads` is resolved
            // only for a read that names one.
            lazyEntityExtensionReads(() => ctx.cradle<{ entityExtensionReads: EntityExtensionReads }>().entityExtensionReads),
          ),
      )
      .singleton(),
  );

  /**
   * `specs/186-aggregate-ports/` US3 (issue #1822) — the CustomerAccount
   * aggregate port: every lifecycle write of an account as one audited Command,
   * the one `customers`' and `organizations`' admin routes run. What it needs of
   * other modules is resolved per call: `organizations`' roles (already above),
   * whether an Organization is personal (the depletion guard's exemption), the
   * personal-Organization provisioning seam (D-178), and `auth`'s sessions,
   * which a block and a deletion end after their commit. The bus is read per
   * call, never captured.
   */
  // `specs/189-command-middleware/` D-296.12 — the kernel's grant for this
  // module's declared erasure (`customerAccountFieldSetRegistration.erasures`),
  // closed over by the scrub's factory below and never registered in the
  // container: the bus runs `customer_account.anonymized` only with it.
  const anonymization = ctx.erasureGrant('customer_account.anonymized');
  // Issue #3020 — the address in the proof of a consent, under the key of the secret settings. Read per use:
  // a key that is set and cannot be used refuses there, and does not keep the platform from starting.
  // Issue #3938 — the setting, read per use.
  const proofRetentionYears = (): Promise<number> => lazyPort<KeptDataRetentionPort>(ctx, 'keptDataRetentionPort').years();
  const proofAddressCodec = (): ConsentProofAddressCodec | null =>
    ConsentProofAddressCodec.from(
      process.env['SETTINGS_SECRET_ENCRYPTION_KEY'],
      parseEncryptionKeyList(process.env['SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS']),
    );
  // Issue #3585 — and the rules version the retention sweep records with each
  // history redaction, declared in the manifest's `erasureActions`: a
  // catch-all `admit` that let the scrub through must not hold the account's
  // erasure up at its last step.
  const historyRedaction = ctx.erasureGrant('customer_account.history_redaction_recorded');
  // `specs/189-command-middleware/` D-296.14 — the kernel's grants for the
  // buyer's own writes this module's manifest lists in
  // `buyerSelfServiceActions`, closed over by their factories and never
  // registered in the container: the bus honours a `buyerSelfService` claim
  // only with its own action's grant.
  const buyerSelfServiceGrants = {
    create: ctx.buyerSelfServiceGrant('customer_account.create'),
    registerStandalone: ctx.buyerSelfServiceGrant('customer_account.register_standalone'),
    registerSocial: ctx.buyerSelfServiceGrant('customer_account.register_social'),
  };
  // `specs/189-command-middleware/` D-296.15 — the checks of the callers'
  // grants for the two actions the command port offers a `buyerSelfService`
  // option on; asking for them is this module's opt-in. Closed over by the
  // port, never registered in the container.
  const buyerSelfServiceCallChecks = {
    create: ctx.buyerSelfServiceCallCheck('customer_account.create'),
    registerStandalone: ctx.buyerSelfServiceCallCheck('customer_account.register_standalone'),
  };
  ctx.di.providePort<CustomerAccountCommandPort>(
    'customerAccountCommandPort',
    ctx
      .asFunction(({ emFactory, commandBus }: CustomerAccountsCradle) => {
        return new CustomerAccountCommandService({
          commandBus,
          emFactory,
          twoFactorEnrolments,
          organizationFacts,
          // D-178 — `lazyPort` rather than a captured value: the gate stays
          // live inside this singleton and the seam is resolved per call.
          personalOrganizations: lazyPort<PersonalOrganizationProvisionApi>(ctx, 'personalOrganizationProvisionApi'),
          sessions: lazyPort<AuthSessionPort>(ctx, 'authSessionPort'),
          afterCommit: (fn) => ctx.cradle<CustomerAccountsCradle>().eventBus.afterScope(fn),
          anonymization,
          proofAddressCodec,
          proofRetentionYears,
          historyRedaction,
          buyerSelfServiceGrants,
          buyerSelfServiceCallChecks,
          // `specs/170-forms-module/` research R-17 — the anonymisation is
          // announced in a bus scope this write awaits, so a subscriber's
          // erasure runs within the sweep step (cms' `publishContentChange`
          // precedent). A handler's failure is the bus's to log and never
          // fails the sweep.
          announceAnonymized: async (payload) => {
            const bus = ctx.cradle<CustomerAccountsCradle>().eventBus;
            await bus.run(async () => {
              bus.emit(CUSTOMER_ACCOUNT_ANONYMIZED_EVENT, payload);
            });
          },
        });
      })
      .singleton(),
  );

  /**
   * Feature 075, Phase C — what is left of the member lifecycle `organizations`
   * runs over this table: `attachToOrganization`, for
   * `specs/191-membership-join-requests/` to replace. Its other writes were
   * removed in 0.114.0; they are `customerAccountCommandPort`'s.
   */
  ctx.di.providePort<CustomerAccountMemberWritePort>(
    'customerAccountMemberWritePort',
    ctx
      .asFunction(
        ({ commandBus }: CustomerAccountsCradle) =>
          new CustomerAccountMemberWriteService(
            // Issue #2474 — the attach is the `customer_account.attach_organization` Command.
            commandBus,
            twoFactorEnrolments,
            // Issue #2146 — asked on the Command's own transaction, for every caller.
            lazyPort<PersonalOrganizationProvisionApi>(ctx, 'personalOrganizationProvisionApi'),
          ),
      )
      .singleton(),
  );

  /**
   * Feature 075, Phase C — what is left of the account lifecycle `customers`
   * runs over this table: the two Organization moves, deprecated since 0.114.0
   * and delegated to `membershipPort` (`specs/191-membership-join-requests/`
   * T026). Its other writes and its work-list reads were removed in 0.114.0;
   * they are `customerAccountCommandPort`'s and `customerAccountReadPort`'s.
   */
  ctx.di.providePort<CustomerAccountLifecycleWritePort>(
    'customerAccountLifecycleWritePort',
    ctx
      .asFunction(
        () =>
          new CustomerAccountLifecycleWriteService({
            membership: lazyPort<MembershipPort>(ctx, 'membershipPort'),
          }),
      )
      .singleton(),
  );

  /**
   * Issue #652 (D-292) — the account's preferred language: the owner's choice
   * (`customers`' self-service route) and a federated sign-in's capture
   * (`mfa`). Both run `customer_account.set_preferred_language` on the bus.
   */
  ctx.di.providePort<CustomerAccountPreferencePort>(
    'customerAccountPreferencePort',
    ctx
      .asFunction(
        ({ commandBus }: CustomerAccountsCradle) =>
          new CustomerAccountPreferenceService(
            twoFactorEnrolments,
            commandBus,
            // 186 R-17.4 — the owner's choice runs the aggregate port's write.
            lazyPort<CustomerAccountCommandPort>(ctx, 'customerAccountCommandPort'),
          ),
      )
      .singleton(),
  );

  ctx.di.providePort<CustomerAccountAdminSearchPort>(
    'customerAccountAdminSearchPort',
    ctx
      .asFunction(
        ({ emFactory }: CustomerAccountsCradle) =>
          new CustomerAccountAdminSearchService(emFactory, twoFactorEnrolments),
      )
      .singleton(),
  );

  ctx.di.providePort<CustomerAuthPort>(
    'customerAuthPort',
    ctx
      .asFunction(() =>
        createCustomerAuthPort(
          () => ctx.cradle<CustomerAccountsCradle>().customerAuthService,
          twoFactorEnrolments,
        ),
      )
      .singleton(),
  );

  /**
   * Issue #222 — whether a password its holder can use is on record. Read by
   * `mfa` before it severs an account's last federated identity; nothing else
   * needs it, which is why it is its own port rather than a field on
   * `customerAccountReadPort`'s record.
   */
  /**
   * Feature 080 (T040b) — the roll-up widening the per-request tenant-context
   * builder asks about, published because both composition roots used to
   * import the derivation out of this module's sources.
   *
   * The traversal arrives as an argument rather than being resolved here: the
   * caller already holds `organizations`' tree service, and reading it from
   * this side would be a cross-module resolution of a container name no
   * contract publishes (`check:port-shape` signal 3).
   */
  ctx.di.providePort<CustomerRollupScopePort>(
    'customerRollupScopePort',
    ctx
      .asFunction(
        ({ emFactory }: CustomerAccountsCradle) => new CustomerRollupScopeService(emFactory),
      )
      .singleton(),
  );

  ctx.di.providePort<CustomerPasswordStatePort>(
    'customerPasswordStatePort',
    ctx
      .asFunction(
        ({ emFactory }: CustomerAccountsCradle) => new CustomerPasswordStateService(emFactory),
      )
      .singleton(),
  );

  /**
   * Feature 080 (T052) — step-up re-verification, for `mfa`. Both composition
   * roots used to read `passwordHash` off this module's entity and compare it
   * with the platform hasher themselves; the column and the comparison are
   * this module's, so the boolean is what crosses.
   *
   * Its own port rather than a method on `customerPasswordStatePort` for the
   * reason that port gives for existing at all: the two questions differ, and
   * only one of them takes a caller-supplied secret.
   */
  ctx.di.providePort<CustomerPasswordVerificationPort>(
    'customerPasswordVerificationPort',
    ctx
      .asFunction(
        ({ emFactory, customerAuthenticationThrottle }: CustomerAccountsCradle) =>
          new CustomerPasswordVerificationService(emFactory, customerAuthenticationThrottle),
      )
      .singleton(),
  );

  /**
   * The member-management surface `organizations` calls, over the member
   * Commands (`specs/170-organization-roles/` WP-02b) — it adapted
   * `RoleService`, which wrote and audited by hand and is gone.
   */
  ctx.di.providePort<CustomerRolePort>(
    'customerRolePort',
    ctx
      .asFunction(({ emFactory, commandBus }: CustomerAccountsCradle) =>
        createCustomerRolePort({ emFactory, commandBus, roles: organizationRoles, organizationFacts, twoFactorEnrolments }),
      )
      .singleton(),
  );

  /**
   * `specs/170-organization-roles/` WP-02b — the role assignment as a Command
   * factory (`contracts/commands-audit-events.md` §2; research R-22).
   * `organizations` runs `changeRole` as a child of `organization_role.delete`
   * through `ctx.run`, so a deleted role's holders move in that Command's
   * transaction, each with its own audit entry.
   */
  ctx.di.providePort<CustomerAccountRoleCommandPort<EntityManager>>(
    'customerAccountRoleCommandPort',
    ctx
      .asFunction(({ emFactory }: CustomerAccountsCradle) =>
        createCustomerAccountRoleCommandPort({ emFactory, organizationFacts }),
      )
      .singleton(),
  );

  /**
   * `specs/176-command-hooks-outbox/` FR-002 — the account creation as a
   * Command factory (`contracts/registration-command.md`). `organizations`
   * runs `customer_account.create` as the child of `organization.register`
   * through `ctx.run`, so a registration's Organization and administrator
   * commit together; the password is hashed before that transaction opens.
   */
  ctx.di.providePort<CustomerAccountMemberCommandPort>(
    'customerAccountMemberCommandPort',
    ctx
      .asFunction(() =>
        createCustomerAccountMemberCommandPort({
          // Issue #2146 — the single-owner rule of a personal Organization,
          // asked inside `customer_account.create` on its own transaction.
          personalMembership: () => lazyPort<PersonalOrganizationProvisionApi>(ctx, 'personalOrganizationProvisionApi'),
        }),
      )
      .singleton(),
  );

  /**
   * The throttle on repeated wrong customer passwords, second-factor codes and
   * reset requests. One instance: sign-in and the reset request use it here,
   * and `mfa` reaches the same counters through the port below, so a code
   * guessed on any of its routes is counted once.
   */
  ctx.di.register({
    customerAuthenticationThrottle: ctx
      .asFunction(
        ({ emFactory, redis, auditLogService }: CustomerAccountsCradle) =>
          new CustomerAuthenticationThrottle({
            emFactory,
            redis,
            auditLog: auditLogService,
            log: ctx.log,
          }),
      )
      .singleton(),
  });

  ctx.di.providePort<CustomerAuthenticationThrottlePort>(
    'customerAuthenticationThrottlePort',
    ctx
      .asFunction(
        ({ customerAuthenticationThrottle }: CustomerAccountsCradle) =>
          customerAuthenticationThrottle,
      )
      .singleton(),
  );

  ctx.di.providePort(
    'customerAuthService',
    ctx
      .asFunction(
        ({ emFactory, customerAuthenticationThrottle, commandBus }: CustomerAccountsCradle) =>
          new CustomerAuthService(
            emFactory,
            // Feature 075, Phase C — `auth`'s **published** session surface,
            // where this used to resolve the `sessionService` registration and
            // type itself against `auth`'s class. The port hands back a plain
            // cookie payload; the `Session` entity no longer crosses.
            lazyPort<AuthSessionPort>(ctx, 'authSessionPort'),
            // D-96 — the degrade is performed by **not resolving**. The port's
            // gate throws `ModuleDisabledError` when `mfa` is absent, and there
            // is deliberately no `catch` anywhere near this: a caught gate is a
            // fail-open degrade nobody declared. Deciding presence first is the
            // `auth`/`api_keys` shape, and `CustomerAuthService`'s
            // `if (mfaPort)` branch — the password-only fallback of feature 042
            // FR-033 — is what `undefined` selects.
            () => (effectiveState.isPresent('mfa') ? mfaLoginPort : undefined),
            // Issue #2474 — the password change is the `customer_account.change_password` Command.
            commandBus,
            customerAuthenticationThrottle,
            // Feature 154 — kernel-provided and ungated, like the membership
            // port; resolved per call so the singleton holds no captured value.
            lazyPort<SalesChannelAccessPort>(ctx, 'salesChannelAccessPort'),
            // Issue #652 (D-292) — the sign-in fills an unknown preferred
            // language. This module's own service, so built here rather than
            // resolved through its port. A failure is logged by account id —
            // never the tag, which is personal data — and the sign-in goes on.
            {
              captureIfUnset: (customerAccountId, language) =>
                new CustomerAccountPreferenceService(twoFactorEnrolments, commandBus).captureIfUnset(
                  customerAccountId,
                  language,
                ),
              onFailure: (err, customerAccountId) =>
                ctx.log.warn({ err, customerAccountId }, 'customer_accounts: preferred-language capture at sign-in failed'),
            },
          ),
      )
      .singleton(),
  );

  // The type parameter is the compile-time proof that this service still
  // satisfies what feature 075 published; it returns plain shapes already, so
  // it needed no adapter.
  ctx.di.providePort<CustomerPasswordResetPort>(
    'passwordResetService',
    ctx
      .asFunction(
        ({ emFactory, auditLogService, customerAuthenticationThrottle, commandBus }: CustomerAccountsCradle) =>
          new PasswordResetService(
            emFactory,
            lazyPort<AuthSessionPort>(ctx, 'authSessionPort'),
            auditLogService,
            // Same degrade as `customerAuthService` above: decided by presence,
            // never by catching the gate.
            () => (effectiveState.isPresent('mfa') ? mfaLoginPort : undefined),
            customerAuthenticationThrottle,
            commandBus,
          ),
      )
      .singleton(),
  );

  ctx.di.providePort(
    'customerOrgResolver',
    ctx
      .asFunction(
        ({ emFactory }: CustomerAccountsCradle) =>
          async (
            customerAccountId: string,
          ): Promise<{ organizationId: string | null; active: boolean; organizationRoleId: string } | null> => {
            // Runs in the auth hook, before a tenant context exists, so the
            // read is system-scoped — identity resolution precedes tenancy.
            return withSystemScope('auth: resolve customer org', async () => {
              const customer = await emFactory().findOne(CustomerAccount, {
                id: customerAccountId,
              });
              if (!customer) return null;
              // `active` is what lets `auth` refuse a session that outlived a
              // block or a deletion, out of the read it makes anyway.
              return {
                organizationId: customer.organizationId ?? null,
                active: customer.blockedAt == null && customer.deletedAt == null,
                // `specs/170-organization-roles/` research R-15 — the member's
                // role, stamped on the actor out of the read this hook makes
                // anyway, so a permission check needs no read of its own. Read
                // fresh on every request: an assignment change applies to the
                // next request on every process.
                organizationRoleId: customer.organizationRoleId,
              };
            });
          },
      )
      .singleton(),
  );

  /**
   * Federated sign-in's two reads/writes of this module's table (T143a).
   *
   * A **port** rather than a contribution point (D-39): `autoCreate` decides
   * whether an account may exist at all and then writes one. Both halves are
   * system-scoped because they run *before* a tenant context exists — identity
   * resolution precedes tenancy, exactly as `customerOrgResolver` above.
   *
   * The refusal is the return type rather than a throw: `null` is what
   * `SocialIdentityService` reads as `registration_disabled_in_channel`, so the policy
   * lands on the caller as a redirect to the login screen and not as a 500.
   *
   * Every answer carries the account's organisation, which the second-factor
   * decision after a federated sign-in resolves an organisation's enforcement
   * from, and both reads say whether the account is blocked. `resolveById` is
   * the account a stored provider link names, which is how a linked identity
   * signs in.
   *
   * The setting is `customers.allow_registration_without_organization`, and it
   * is named here even though `customers` owns it. That module already depends
   * on this one, so a port pointing the other way would close a cycle; the
   * platform-wide question "may an account exist without an Organization" is in
   * any case about *this* table.
   */
  ctx.di.providePort<CustomerSocialLoginPort>(
    'customerSocialLoginPort',
    ctx
      .asFunction(({ emFactory }: CustomerAccountsCradle) => ({
        async resolveByEmail(email: string): Promise<{
          id: string;
          organizationId: string | null;
          blocked: boolean;
        } | null> {
          return withSystemScope('mfa: resolve customer by email', async () => {
            // The address arrives from the provider's claim, in whatever case
            // that provider chose to send it; the row is folded, so the compare
            // is too. Unfolded, a returning buyer would be offered registration
            // for an account they already have — and `autoCreate` below would
            // then be refused by the unique index.
            const customer = await emFactory().findOne(CustomerAccount, {
              email: normalizeEmailAddress(email),
              deletedAt: null,
            });
            // `blocked` is answered rather than filtered: a blocked account
            // is still the account this address belongs to, so the caller
            // refuses the sign-in — as the password sign-in does — instead of
            // creating a second account for the same address.
            return customer
              ? {
                  id: customer.id,
                  organizationId: customer.organizationId ?? null,
                  blocked: customer.blockedAt != null,
                }
              : null;
          });
        },

        async resolveById(id: string): Promise<{
          id: string;
          organizationId: string | null;
          blocked: boolean;
        } | null> {
          return withSystemScope('mfa: resolve linked customer', async () => {
            const customer = await emFactory().findOne(CustomerAccount, { id, deletedAt: null });
            return customer
              ? {
                  id: customer.id,
                  organizationId: customer.organizationId ?? null,
                  blocked: customer.blockedAt != null,
                }
              : null;
          });
        },

        async autoCreate(
          email: string,
          context: { salesChannelId: string | null; preferredLanguage?: string | null },
        ): Promise<{ id: string; organizationId: string | null } | null> {
          const cradle = ctx.cradle<CustomerAccountsCradle>();
          // Issue #773 — the setting is read for the channel the sign-in was
          // started on, which `SocialIdentityService` carries out of the OAuth
          // transaction, exactly as `POST /api/v1/customers/register` reads it
          // for the request's channel. This read used the deployment's
          // system-default channel instead, so the default channel's value
          // opened (or closed) federated sign-up on every store. No channel
          // means no account: a gate with no channel to ask fails closed.
          //
          // Before that, both roots passed the literal `'default'`, which is
          // not a channel id: the uuid column threw on every call and the
          // `catch` below read it as "not allowed".
          const salesChannelId = context.salesChannelId;
          if (salesChannelId === null) return null;

          let allowed = false;
          try {
            allowed = await cradle.settingsReadPort.get(
              'customers.allow_registration_without_organization',
              salesChannelId,
              z.boolean(),
            );
          } catch {
            // An unregistered or out-of-scope setting denies. Not a bare catch
            // around a module port — `settingsReadPort` is kernel-owned and
            // ungated, so there is no `ModuleDisabledError` to swallow here;
            // the degrade is "no answer means no", which is the safe direction
            // for a gate on account creation.
            allowed = false;
          }
          if (!allowed) return null;

          const folded = normalizeEmailAddress(email);
          const provision = lazyPort<PersonalOrganizationProvisionApi>(
            ctx,
            'personalOrganizationProvisionApi',
          );
          // Issue #2023 — the account is the registration's child
          // `customer_account.create`, prepared (and its password hashed)
          // before the transaction opens; its id is the one the personal
          // organisation records as its account link. No password was ever
          // chosen for this account: it signs in through the provider. A random
          // one keeps the column non-null without minting a credential anybody
          // could guess — and issue #222 is the other half of that sentence:
          // `passwordChosen: false` keeps `passwordSetAt` null, so a reader can
          // tell this account from one whose holder really has a password. The
          // provider sends no name; the address is confirmed by the provider.
          const account = await prepareCustomerAccountCreate(
            {
              email: folded,
              password: randomUUID() + randomUUID(),
              firstName: '',
              lastName: '',
              emailVerified: true,
              // Issue #652 (D-292) — the language of the page the sign-in started on.
              preferredLanguage: context.preferredLanguage ?? null,
            },
            {
              // A brand-new account holds no second factor.
              toRecord: (row) => toCustomerAccountRecord(row, false),
              personalMembership: () => provision,
            },
            { passwordChosen: false },
          );
          // `specs/193-admin-form-extensions/` D-300.10, D-300.31 — the federated
          // sign-in is one Command, `customer_account.register_social`: the
          // personal organisation (`organization.personal.provision`) and the
          // account (`customer_account.create`), its children, on its one
          // transaction. It is a buyer's own write under the anonymous system
          // actor, so it says so, its children inherit it, and a deployment's
          // field rule does not refuse the visitor. The bus opens the event
          // scope itself (issue #1926): the channel binding's access-cache drop
          // follows the commit.
          return withSystemScope('mfa: auto-create customer from social login', async () =>
            cradle.commandBus.run(
              makeRegisterSocialCommand(
                { personalOrganizations: provision, buyerSelfService: buyerSelfServiceGrants.registerSocial },
                { account, email: folded, salesChannelId },
              ),
            ),
          );
        },
      }))
      .singleton(),
  );

  // ---------------------------------------------------------------------------
  // Feature 076, D-79 — customer groups.
  //
  // The entity, its service, its read port and its three admin routes moved
  // here from `price_lists`. A customer group describes the customer; a price
  // list refers to one by id. Under the previous owner the single real foreign
  // key into `customer_groups` — `customer_accounts.customer_group_id` — forced
  // this module to declare `price_lists`, which made the reverse declaration a
  // cycle `test/unit/db/module-graph.test.ts` refuses. The key is intra-module now and
  // the class of problem is gone rather than routed around.
  //
  // `customerGroupService` keeps its container name: both composition roots
  // read it for the promotion Rule Builder's target picker, and renaming it
  // would have churned two roots to encode an owner this file already states.
  // ---------------------------------------------------------------------------

  ctx.di.providePort(
    'customerGroupService',
    ctx
      .asFunction(
        ({ emFactory, commandBus }: CustomerAccountsCradle) =>
          new CustomerGroupService(emFactory, commandBus),
      )
      .singleton(),
  );

  ctx.di.providePort<CustomerGroupReadPort>(
    'customerGroupReadPort',
    ctx
      .asFunction(({ emFactory }: CustomerAccountsCradle) => new CustomerGroupReadService(emFactory))
      .singleton(),
  );

  // Issue #3627 — the values the history on the customer page shows.
  ctx.di.providePort<CustomerAccountValueChangeReadPort>(
    'customerAccountValueChangeReadPort',
    ctx
      .asFunction(({ emFactory }: CustomerAccountsCradle) => new CustomerAccountValueChangeReadService(emFactory))
      .singleton(),
  );

  // The customer-group admin surface. Customer login, registration and self-service stay with
  // `organizations` and `customers`, which own those screens.
  ctx.routes(async (app) => {
    await registerCustomerGroupAdminRoutes(app, {
      customerGroupService: () => ctx.cradle<CustomerAccountsCradle>().customerGroupService,
      requireAdmin: deferRequireAdmin(() => ctx.cradle<CustomerAccountsCradle>().requireAdmin),
    });
  });

  // ---------------------------------------------------------------------------
  // The communication-consent register
  // (`specs/215-product-reviews/contracts/communication-consents.md`): consents to e-mails that need one.
  // It lives in this module because this module cannot be switched off, so a customer can always withdraw,
  // whether or not the module that sends the e-mail is on. That module declares its purpose in the registry
  // and is asked for its presence at every read; nothing here names one.
  // ---------------------------------------------------------------------------

  ctx.di.providePort(
    'communicationConsentPurposeRegistry',
    ctx.asFunction(() => new CommunicationConsentPurposeRegistry((id) => effectiveState.isPresent(id))).singleton(),
  );
  ctx.di.register({
    consentWithdrawalLinks: ctx
      .asFunction(({ cursorSeal }: CustomerAccountsCradle) => createConsentWithdrawalLinks(cursorSeal))
      .singleton(),
  });
  ctx.di.register({
    communicationConsentSenders: ctx
      .asFunction(
        () =>
          new CommunicationConsentSenders({
            settings: lazyPort<SettingsReadPort>(ctx, 'settingsReadPort'),
            channels: lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort'),
          }),
      )
      .singleton(),
  });
  // A contribution, so no presence probe: the registry asks for the contributor's presence at each write.
  ctx.onBoot(() => {
    const validators = lazyPort<SettingWriteValidatorRegistryPort>(ctx, 'settingWriteValidatorRegistry');
    validators.register(createConsentSenderSettingValidator());
    validators.register(createKeptDataRetentionValidator());
  });
  // Issue #3938 — how long any module keeps data of an anonymized account.
  ctx.di.providePort<KeptDataRetentionPort>(
    'keptDataRetentionPort',
    ctx
      .asFunction(() =>
        createKeptDataRetentionPort(
          lazyPort<SettingsReadPort>(ctx, 'settingsReadPort'),
          lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort'),
        ),
      )
      .singleton(),
  );
  const messages = lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService');
  ctx.di.providePort(
    'communicationConsentPort',
    ctx
      .asFunction(
        ({ emFactory, consentWithdrawalLinks, communicationConsentSenders }: CustomerAccountsCradle) =>
          new CommunicationConsentService({
            emFactory,
            commandBus: () => ctx.cradle<CustomerAccountsCradle>().commandBus,
            purposes: lazyPort<CommunicationConsentPurposeRegistry>(ctx, 'communicationConsentPurposeRegistry'),
            senders: communicationConsentSenders,
            links: consentWithdrawalLinks,
            translate: (moduleId, key, language) => messages.translate(moduleId, key, language),
            proofAddressCodec,
            proofRetentionYears,
          }),
      )
      .singleton(),
  );
  ctx.routes(async (app) => {
    await registerCommunicationConsentRoutes(app, {
      consents: () => ctx.cradle<CustomerAccountsCradle>().communicationConsentPort,
      requireCustomer: (request) => ctx.cradle<CustomerAccountsCradle>().requireCustomer(request),
    });
  });

  // The proof archive (issue #3020, `specs/215-product-reviews/contracts/consent-proofs.md`): what an
  // anonymised account's consents become. Only the search below, the daily deletion and the re-encryption read
  // it, so nothing can send an e-mail or withdraw a consent from it.
  const proofExpiry = ctx.erasureGrant(EXPIRE_CONSENT_PROOF_ACTION);
  ctx.di.register({
    consentProofService: ctx
      .asFunction(
        ({ emFactory }: CustomerAccountsCradle) =>
          new ConsentProofService({
            emFactory,
            commandBus: () => ctx.cradle<CustomerAccountsCradle>().commandBus,
            codec: proofAddressCodec,
            // `orders` depends on this module, so the edge is not binding; asked before the port is resolved.
            orders: () => (effectiveState.isPresent('orders') ? lazyPort<OrderReadPort>(ctx, 'orderReadPort') : null),
            namesOf: (proof, language) =>
              ctx.cradle<CustomerAccountsCradle>().communicationConsentPort.namesOf(proof, language),
            expiry: proofExpiry,
          }),
      )
      .singleton(),
  });
  /**
   * Issue #3755 — the same archive for another module's consents, on that module's transaction (D-169):
   * `newsletter` hands over a subscriber's consents when it erases the subscriber. Declared in `./ports`.
   */
  ctx.di.providePort<ConsentProofArchivePort>(
    'consentProofArchivePort',
    ctx.asFunction(() => createConsentProofArchivePort(proofAddressCodec, proofRetentionYears)).singleton(),
  );
  ctx.onBoot(() => {
    lazyPort<SecretReencryptionRegistryPort>(ctx, 'secretReencryptionRegistry').register(
      createConsentProofReencryptionStore({
        emFactory: () => ctx.cradle<CustomerAccountsCradle>().emFactory(),
        codec: proofAddressCodec,
      }),
    );
  });
  ctx.routes(async (app) => {
    const proofs = () => ctx.cradle<CustomerAccountsCradle>().consentProofService;
    await registerConsentProofAdminRoutes(app, {
      proofs,
      requireAdmin: deferRequireAdmin(() => ctx.cradle<CustomerAccountsCradle>().requireAdmin),
    });
    await startConsentProofExpiry({
      processRunsWorkers: ctx.cradle<CustomerAccountsCradle>().processRunsWorkers,
      moduleQueueRedis: ctx.cradle<CustomerAccountsCradle>().moduleQueueRedis,
      proofs,
      log: ctx.log,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
      onClose: (close) => {
        app.addHook('onClose', close);
      },
    });
  });

  /**
   * The permanent anonymization of deleted accounts and its daily clock (issues #677, #3955). It is here
   * because this module cannot be switched off: `customers` offers the deletion and the restore, and a
   * deleted account is anonymized on time whether or not it is on.
   */
  ctx.di.register({
    anonymizationSweepWorker: ctx
      .asFunction(
        ({ auditRedactionService }: CustomerAccountsCradle) =>
          new AnonymizationSweepWorker(
            new CustomerAnonymizationService(
              lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
              lazyPort<CustomerAccountCommandPort>(ctx, 'customerAccountCommandPort'),
              lazyPort<PersonalOrganizationPort>(ctx, 'personalOrganizationPort'),
              lazyPort<AddressServicePort>(ctx, 'addressServicePort'),
              lazyPort<CartAnonymizationPort>(ctx, 'cartAnonymizationPort'),
              lazyPort<EmailDeliveryAnonymizationPort>(ctx, 'emailDeliveryAnonymizationPort'),
              {
                redaction: auditRedactionService,
                addressReads: lazyPort<AddressReadPort>(ctx, 'addressReadPort'),
                // Issue #3585 — the personal organization of an account anonymized under older rules.
                organizations: lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
              },
            ),
            deletionRetentionDaysReader(
              lazyPort<SettingsReadPort>(ctx, 'settingsReadPort'),
              lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort'),
            ),
          ),
      )
      .singleton(),
  });
  ctx.routes(async (app) => {
    const { processRunsWorkers, moduleQueueRedis, anonymizationSweepWorker } = ctx.cradle<CustomerAccountsCradle>();
    await startAnonymizationSweep({
      processRunsWorkers,
      moduleQueueRedis,
      sweeper: anonymizationSweepWorker,
      log: ctx.log,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
      onClose: (close) => {
        app.addHook('onClose', close);
      },
    });
  });

  /**
   * What an audit row calls a customer — one who acted for themselves, or one an
   * admin impersonated — and where the admin app shows it (feature 075, D-87
   * drain; issue #741).
   *
   * `audit_logs` used to answer both by hand — one SQL statement naming this
   * module's table, and this module's admin route spelled into its own switch.
   * A read port would have been the wrong repair: `audit_logs` is a
   * cross-cutting reader, and five ports into it would be five edges pointing
   * from the record towards the things it records. One of the five contributors
   * (`inventory`) is switchable, and `audit_logs` is `nonDeactivatable`, so that
   * edge would also have taken the operator's switch away. A push costs nothing
   * and reads the same for all five.
   *
   * A **contribution** hook: it pushes an inert resolver into
   * `auditReferenceRegistry`, an ungated registry, and carries no presence probe
   * (D-67/D-68). The registry's own enumeration policy is what drops this entry
   * while the module is absent — probing here would make the drop survive a
   * reactivation until the next restart.
   */
  ctx.onBoot(() => {
    registerCustomerAccountAuditReferences(
      lazyPort<AuditReferenceRegistryPort>(ctx, 'auditReferenceRegistry'),
      ctx.cradle<CustomerAccountsCradle>().emFactory,
    );
  });

  /**
   * `membershipPort` (`specs/191-membership-join-requests/contracts/membership-port.md`):
   * the membership move as one audited, hookable Command
   * (`customer_account.organization.change`) in the modes `move`,
   * `detach_to_personal` (191 WP-1, #1831) and `merge` (spec 192 T069). The
   * operator's assign / unassign and the deprecated lifecycle moves run
   * through it. No permission is checked here.
   */
  const membershipDeps = {
    // Issue #1966 — the target, the source and the target's roles, and (#2147)
    // whether the account is a personal target's recorded owner, all on the
    // move's own transaction.
    organizationFacts,
    // Issue #1407 — `organizations`' rule on who may join a personal
    // Organization, asked on the move's own transaction (#2188).
    personalMembership: () => lazyPort<PersonalOrganizationProvisionApi>(ctx, 'personalOrganizationProvisionApi'),
    recordMerge: () => ctx.cradle<{ recordMergeService: RecordMergeService }>().recordMergeService,
    // D-178 — the detach's destination, provisioned on the move's transaction.
    personalOrganizations: () => lazyPort<PersonalOrganizationProvisionApi>(ctx, 'personalOrganizationProvisionApi'),
    toRecord: (account: Parameters<typeof toOneCustomerAccountRecord>[1]) =>
      toOneCustomerAccountRecord(twoFactorEnrolments, account),
    commandBus: () => ctx.cradle<CustomerAccountsCradle>().commandBus,
  };
  ctx.di.providePort<MembershipPort>(
    'membershipPort',
    ctx.asFunction(() => createMembershipPort(membershipDeps)).singleton(),
  );

  // `specs/192-organization-merge/` T070 — the loser's members move to the
  // survivor in the `members` phase, one membership Command per account in the
  // mode `merge`, with the role the host's role map names.
  const membership = createMembershipPort(membershipDeps);
  ctx.merge.participate(
    'organization',
    CUSTOMER_ACCOUNTS_MERGE_PARTICIPATION_KEY,
    new CustomerAccountMergeParticipant({
      emFactory: () => ctx.cradle<CustomerAccountsCradle>().emFactory(),
      roles: organizationRoles,
      changeOrganization: (input) => membership.changeOrganization(input),
    }),
  );

  // `specs/193-admin-form-extensions/` WP-E3 (FR-041, FR-081, D-300.33) — every
  // write of the `customer_account` field set the field-rule check can hold:
  // the three hookable account writes and, rule-check-only, both
  // self-registrations.
  ctx.fieldSets([customerAccountFieldSetRegistration]);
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
  CustomerAccount,
  CustomerGroup,
  PasswordResetToken,
  CustomerCommunicationConsent,
  CustomerCommunicationConsentProof,
  CustomerAccountValueChange,
];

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
  { entityType: 'customer', table: 'sales_channel_customer_accounts', entityIdColumn: 'customer_account_id' },
];
