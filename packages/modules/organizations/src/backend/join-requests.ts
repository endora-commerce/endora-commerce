import type { EntityManager } from '@mikro-orm/postgresql';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import {
  CUSTOMER_ACCOUNT_ANONYMIZED_EVENT,
  CUSTOMER_ACCOUNT_ORGANIZATION_CHANGED_EVENT,
  REGISTRATION_CONFLICT_POLICY_POINT,
  type CustomerAccountReadPort,
  type CustomerRolePort,
  type MembershipPort,
  type OrganizationJoinRequestPort,
  type SettingWriteValidatorRegistryPort,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import {
  effectiveState,
  lazyPort,
  type ModuleContext,
  type SalesChannelMembershipPort,
  type SettingsReadPort,
} from '@endora-commerce/platform/kernel';
import { ORGANIZATIONS_SETTING_CODES } from '../manifest.js';
import type { JoinRequestSettings } from './commands/join-request-create.command.js';
import { makeProvisionPersonalOrganizationCommand } from './commands/provision-personal-organization.command.js';
import type { SubmitJoinRequestDeps } from './commands/join-request-transitions.command.js';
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

  const service = new JoinRequestService({
    emFactory: () => cradle().emFactory(),
    commandBus: () => cradle().commandBus,
    accounts: () => lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
    membership: () => lazyPort<MembershipPort>(ctx, 'membershipPort'),
    placements,
    ...routing,
    settings,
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
    verification: { submitOpenFor: (customerAccountId) => service.submitOpenFor(customerAccountId) },
    offered: async () => (await conflictPolicySetting().catch(() => null)) === 'join_request',
  };
}
