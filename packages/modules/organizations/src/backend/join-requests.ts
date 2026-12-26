import type { EntityManager } from '@mikro-orm/postgresql';
import type { FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import {
  SALES_CHANNEL_TIME_ZONE_SETTING,
  salesChannelTimeZoneFor,
  CUSTOMER_ACCOUNT_ANONYMIZED_EVENT,
  CUSTOMER_ACCOUNT_ORGANIZATION_CHANGED_EVENT,
  ORGANIZATION_HOOKABLE_ACTIONS,
  REGISTRATION_CONFLICT_POLICY_POINT,
  type AdminNotificationRecordPort,
  type CustomerAccountReadPort,
  type CustomerNotificationRecordPort,
  type TransactionalEmailSender,
  type CustomerRolePort,
  type MembershipPort,
  type OrganizationJoinRequestPort,
  type OrganizationPermissionPort,
  type OrganizationRoleReadPort,
  type SettingWriteValidatorRegistryPort,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import {
  effectiveState,
  lazyPort,
  type ModuleContext,
  type RequireAdminFactory,
  type SalesChannelMembershipPort,
  type SalesChannelResolutionPort,
  type SettingsReadPort,
  deferRequireAdmin,
  createStorefrontAddressResolver,
} from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { JoinRequestNotifications } from './services/join-request-notifications.js';
import { ORGANIZATIONS_SETTING_CODES } from '../manifest.js';
import type { JoinRequestSettings } from './commands/join-request-create.command.js';
import { makeProvisionPersonalOrganizationCommand } from './commands/provision-personal-organization.command.js';
import { ORGANIZATION_JOIN_REQUEST_ERASE_TEXTS_ACTION, type SubmitJoinRequestDeps } from './commands/join-request-transitions.command.js';
import type { EmailVerificationJoinRequests } from './services/email-verification-service.js';
import { PersonalOrganizationService } from './services/personal-organization-service.js';
import {
  decideRegistrationConflict,
  registrationConflictDefault,
  validateRegistrationConflict,
} from './services/registration-conflict-policy.js';
import type { RegistrationJoinRequests } from './services/registration-service.js';
import { TaxIdScopeService } from './services/tax-id-scope-service.js';
import { JoinRequestPlacementService } from './services/join-request-placement.js';
import { JoinRequestService } from './services/join-request-service.js';
import { JoinRequestViews } from './services/join-request-views.js';
import { pendingJoinRequestCount, registerJoinRequestRoutes } from './routes.join-requests.js';
import { registerAdminJoinRequestRoutes } from './routes.admin-join-requests.js';
import { createJoinRequestTimeZoneValidator, joinRequestTimeZoneOf } from './services/join-request-time-zone.js';
import { predefinedRoleIdOn } from './services/organization-role-store.js';
import type { SalesRepAssignmentPort } from './services/sales-rep-assignment-service.js';
import { startJoinRequestExpirySweep } from './workers/join-request-expiry-sweep-worker.js';

/**
 * The join requests' composition (`specs/191-membership-join-requests/` WP-2):
 * `organizationJoinRequestPort`, the two subscribers of research R-19 and the
 * expiry sweep of R-18. Called from `registerModule`.
 */
interface JoinRequestsCradle {
  readonly emFactory: () => EntityManager;
  readonly commandBus: CommandBus;
  readonly settingsReadPort: SettingsReadPort;
  readonly processRunsWorkers: boolean;
  readonly moduleQueueRedis: Redis | undefined;
  readonly transactionalEmailSenderAccessor: () => TransactionalEmailSender | undefined;
  readonly storefrontBaseUrl: string;
  readonly requireCustomer: (req: FastifyRequest, reply: unknown) => Promise<void>;
  readonly requireAdmin: RequireAdminFactory;
  readonly customerContextResolver: (req: FastifyRequest) => { customerAccountId: string; organizationId: string };
}

/** The join-request settings' defaults, platform-wide; a value outside its range reads as its default (data-model §2). */
export const JOIN_REQUEST_SETTING_DEFAULTS = {
  decidedBy: 'organization_administrators',
  expiryDays: 14,
  dailyLimit: 20,
} as const;

const PREDEFINED_ROLE_NAMES = { administrator: 'Administrator', member: 'Member' } as const;

/** One platform-wide setting, held to `schema` or read as `fallback`. */
function settingReader(ctx: ModuleContext) {
  return async <T>(code: string, schema: z.ZodType<T>, fallback: T): Promise<T> => {
    const value = (await ctx.cradle<JoinRequestsCradle>().settingsReadPort.get(code, null, z.unknown())) as unknown;
    const parsed = schema.safeParse(value);
    return parsed.success ? parsed.data : fallback;
  };
}

/**
 * What the routing of research R-12 reads, live: the `decided_by` setting and
 * a target's active Administrators. Shared by `submit` and by the merge's
 * structure step, which re-routes the open requests it moves to the survivor.
 */
export function joinRequestRoutingReads(ctx: ModuleContext): SubmitJoinRequestDeps {
  const read = settingReader(ctx);
  return {
    decidedBy: () =>
      read(
        ORGANIZATIONS_SETTING_CODES.JOIN_REQUESTS_DECIDED_BY,
        z.enum(['organization_administrators', 'operator']),
        JOIN_REQUEST_SETTING_DEFAULTS.decidedBy,
      ),
    activeAdministratorCount: async (organizationId) => {
      const administrator = await predefinedRoleIdOn(ctx.cradle<JoinRequestsCradle>().emFactory(), organizationId, 'administrator');
      const members = await lazyPort<CustomerRolePort>(ctx, 'customerRolePort').listMembers(organizationId);
      return members.filter((member) => member.organizationRoleId === administrator && !member.blockedAt).length;
    },
  };
}

/** What the registration and the verification take from the join requests (WP-3). */
export interface JoinRequestsComposition {
  readonly registration: RegistrationJoinRequests;
  readonly verification: EmailVerificationJoinRequests;
  /** FR-091 — the setting is `join_request`: the storefront offers the note field. */
  readonly offered: () => Promise<boolean>;
  /** WP-5 — the members list's `pendingJoinRequestCount`. */
  readonly pendingCount: (organizationId: string) => Promise<number>;
}

/** Research R-26 — the gate `customers` owns, read by code; anything but `true` is closed. */
const PRIVATE_REGISTRATION_SETTING = 'customers.allow_registration_without_organization';

export function registerJoinRequests(ctx: ModuleContext): JoinRequestsComposition {
  const cradle = () => ctx.cradle<JoinRequestsCradle>();
  const read = settingReader(ctx);
  const routing = joinRequestRoutingReads(ctx);
  const timeZone = joinRequestTimeZoneOf((code) => cradle().settingsReadPort.get(code, null, z.unknown()));
  const settings = async (): Promise<JoinRequestSettings> => ({
    expiryDays: await read(
      ORGANIZATIONS_SETTING_CODES.JOIN_REQUESTS_EXPIRY_DAYS,
      z.number().int().min(1).max(90),
      JOIN_REQUEST_SETTING_DEFAULTS.expiryDays,
    ),
    dailyLimit: await read(
      ORGANIZATIONS_SETTING_CODES.JOIN_REQUESTS_DAILY_LIMIT,
      z.number().int().min(1).max(1000),
      JOIN_REQUEST_SETTING_DEFAULTS.dailyLimit,
    ),
    // FR-081, R-15 — "today" starts at midnight in the store's time zone.
    timeZone: await timeZone(),
  });
  const conflictPolicySetting = () =>
    cradle().settingsReadPort.get(ORGANIZATIONS_SETTING_CODES.REGISTRATION_CONFLICT_POLICY, null, z.unknown());

  /**
   * Research R-9 (`contracts/registration-conflict-policy.md`) — the point this
   * module owns. The setting is its default, read per evaluation; the owner's
   * validation refuses a join request without exactly one target. Deployments
   * contribute participants with `ctx.policyParticipants`.
   */
  const registrationConflict = ctx.policyPoint(REGISTRATION_CONFLICT_POLICY_POINT, {
    default: registrationConflictDefault(conflictPolicySetting),
    validate: validateRegistrationConflict,
  });

  const placements = new JoinRequestPlacementService({
    canSeeOrganization: (adminUserId, organizationId) =>
      lazyPort<SalesRepAssignmentPort>(ctx, 'organizationSalesRepScopePort').canSeeOrganization(adminUserId, organizationId),
    roleName: (kind, storedName) => (kind === 'custom' ? (storedName ?? '') : PREDEFINED_ROLE_NAMES[kind]),
  });

  // `specs/189-command-middleware/` D-296.13 — the grant for the manifest's
  // `erasureActions`, closed over by the service and never put in the container.
  const erasure = ctx.erasureGrant(ORGANIZATION_JOIN_REQUEST_ERASE_TEXTS_ACTION);
  const service = new JoinRequestService({
    erasure,
    emFactory: () => cradle().emFactory(),
    commandBus: () => cradle().commandBus,
    accounts: () => lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
    membership: () => lazyPort<MembershipPort>(ctx, 'membershipPort'),
    placements,
    ...routing,
    settings,
    log: ctx.log,
  });

  // R-15 — `organizations.join_requests.time_zone` must be a zone the runtime
  // knows: a contribution into `settings`' validator registry, which filters
  // contributors by presence when it is read.
  ctx.onBoot(() => {
    lazyPort<SettingWriteValidatorRegistryPort>(ctx, 'settingWriteValidatorRegistry').register(createJoinRequestTimeZoneValidator());
  });

  /**
   * Container name `organizationJoinRequestPort` (`contracts/join-requests.md`
   * §2): server-side join requests; no permission checked, the caller is the
   * gate. A transient over one long-lived service, as every port here.
   */
  ctx.di.providePort<OrganizationJoinRequestPort>('organizationJoinRequestPort', ctx.asFunction(() => service).singleton());

  /**
   * WP-5 (`contracts/storefront-api.md` §2 – §3) — the registrant's and the
   * company administrators' routes. The approval's dependencies are the
   * service's, so a route and the port approve alike.
   */
  const views = new JoinRequestViews({
    emFactory: () => cradle().emFactory(),
    accounts: () => lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
    roles: () => lazyPort<OrganizationRoleReadPort>(ctx, 'organizationRoleReadPort'),
  });
  ctx.routes(async (app) => {
    await registerJoinRequestRoutes(app, {
      emFactory: () => cradle().emFactory(),
      commandBus: () => cradle().commandBus,
      approve: {
        placements,
        accounts: () => lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
        membership: () => lazyPort<MembershipPort>(ctx, 'membershipPort'),
      },
      placements,
      views,
      organizationPermissions: () => lazyPort<OrganizationPermissionPort>(ctx, 'organizationPermissionPort'),
      requireCustomer: (req, reply) => cradle().requireCustomer(req, reply),
      resolveCustomerContext: (req) => cradle().customerContextResolver(req),
    });
    // WP-6 (`contracts/admin-api.md` §2) — the operator's queue.
    await registerAdminJoinRequestRoutes(app, {
      emFactory: () => cradle().emFactory(),
      commandBus: () => cradle().commandBus,
      approve: {
        placements,
        accounts: () => lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
        membership: () => lazyPort<MembershipPort>(ctx, 'membershipPort'),
      },
      placements,
      views,
      canSeeOrganization: (adminUserId, organizationId) =>
        lazyPort<SalesRepAssignmentPort>(ctx, 'organizationSalesRepScopePort').canSeeOrganization(adminUserId, organizationId),
      requireAdmin: deferRequireAdmin(() => cradle().requireAdmin),
    });
  });

  ctx.subscribe(CUSTOMER_ACCOUNT_ANONYMIZED_EVENT, async (payload) => {
    const { customerAccountId } = payload as { customerAccountId?: unknown };
    if (typeof customerAccountId === 'string') await service.onAccountAnonymized(customerAccountId);
  });
  ctx.subscribe(CUSTOMER_ACCOUNT_ORGANIZATION_CHANGED_EVENT, async (payload) => {
    await service.onAccountMoved(payload as { customerAccountId?: unknown; source?: unknown });
  });

  // R-18 — the clock of the expiry: a Job Scheduler and its consumer, attached
  // through `ctx.worker` so they stop with the module. Built only where the
  // host says this process consumes queues; tests drive the tick directly.
  ctx.routes(async (app) => {
    await startJoinRequestExpirySweep({
      processRunsWorkers: cradle().processRunsWorkers,
      moduleQueueRedis: cradle().moduleQueueRedis,
      expiry: service,
      isPresent: () => effectiveState.isPresent('organizations'),
      log: ctx.log,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
      onClose: (close) => {
        app.addHook('onClose', close);
      },
    });
  });

  /**
   * WP-4 (`contracts/join-requests.md` §4, research R-17) — the notices, from
   * the `afterCommit` outbox rows of this module's own actions. The drain pins
   * a handler to the request's target; the registrant is outside it, so each
   * delivery widens to a named system scope and re-reads the request by id.
   */
  const notifications = new JoinRequestNotifications({
    emFactory: () => cradle().emFactory(),
    accounts: () => lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
    administratorRoleId: (organizationId) => predefinedRoleIdOn(cradle().emFactory(), organizationId, 'administrator'),
    sender: () => cradle().transactionalEmailSenderAccessor(),
    language: async (salesChannelId) => {
      const channels = lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort');
      const channel = salesChannelId ? await channels.getById(salesChannelId) : await channels.getSystemDefault();
      return channel?.defaultLanguage ?? 'en-US';
    },
    storefrontOrigin: (salesChannelId) =>
      createStorefrontAddressResolver(
        (channelId) => cradle().settingsReadPort.get('sales_channels.storefront_url', channelId, z.string()),
        cradle().storefrontBaseUrl,
      )(salesChannelId),
    timeZone: (salesChannelId) =>
      salesChannelTimeZoneFor((id) => cradle().settingsReadPort.get(SALES_CHANNEL_TIME_ZONE_SETTING, id, z.string()), salesChannelId),
    // Both owners are switchable and only degrade this module: presence is
    // asked in front of each port, never caught behind it (D-60).
    centre: () =>
      effectiveState.isPresent('customer_notifications')
        ? lazyPort<CustomerNotificationRecordPort>(ctx, 'customerNotificationRecordPort')
        : null,
    bell: () =>
      effectiveState.isPresent('admin_notifications')
        ? lazyPort<AdminNotificationRecordPort>(ctx, 'adminNotificationRecordPort')
        : null,
    log: (message, context) => ctx.log.warn(context, message),
  });
  const deliver = (run: () => Promise<void>) => withSystemScope('organizations: tell the parties of a join request', run);
  ctx.commandHooks([
    {
      // A port `create` for a confirmed address is routed at once (R-11): told like a submit.
      id: 'notify-join-request-created',
      on: ORGANIZATION_HOOKABLE_ACTIONS.joinRequestCreate,
      phase: 'afterCommit',
      handler: ({ data }) => deliver(() => notifications.submitted(data.requestId, data)),
    },
    {
      id: 'notify-join-request-submitted',
      on: ORGANIZATION_HOOKABLE_ACTIONS.joinRequestSubmit,
      phase: 'afterCommit',
      handler: ({ data }) => deliver(() => notifications.submitted(data.requestId, data)),
    },
    {
      id: 'notify-join-request-approved',
      on: ORGANIZATION_HOOKABLE_ACTIONS.joinRequestApprove,
      phase: 'afterCommit',
      handler: ({ data }) => deliver(() => notifications.decided(data.requestId, data)),
    },
    {
      id: 'notify-join-request-rejected',
      on: ORGANIZATION_HOOKABLE_ACTIONS.joinRequestReject,
      phase: 'afterCommit',
      handler: ({ data }) => deliver(() => notifications.decided(data.requestId, data)),
    },
    {
      // FR-038 — the registrant hears their request expired undecided; a withdrawal tells nobody.
      id: 'notify-join-request-expired',
      on: ORGANIZATION_HOOKABLE_ACTIONS.joinRequestExpire,
      phase: 'afterCommit',
      handler: ({ data }) => deliver(() => notifications.decided(data.requestId, data)),
    },
  ] as const);

  return {
    registration: {
      decide: (input) => decideRegistrationConflict(registrationConflict, input, ctx.log),
      taxIdScope: () => new TaxIdScopeService(() => cradle().emFactory()).scope(),
      settings,
      allowsPrivateRegistration: async (salesChannelId) => {
        try {
          return (await cradle().settingsReadPort.get(PRIVATE_REGISTRATION_SETTING, salesChannelId, z.unknown())) === true;
        } catch {
          return false;
        }
      },
      provisionCommand: (input) =>
        makeProvisionPersonalOrganizationCommand(
          {
            name: PersonalOrganizationService.personalName,
            channelMembership: lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort'),
          },
          input,
          { child: true },
        ),
    },
    verification: { submitOpenWithin: (within, customerAccountId) => service.submitOpenWithin(within, customerAccountId) },
    offered: async () => (await conflictPolicySetting().catch(() => null)) === 'join_request',
    pendingCount: (organizationId) => pendingJoinRequestCount(cradle().emFactory(), organizationId),
  };
}
