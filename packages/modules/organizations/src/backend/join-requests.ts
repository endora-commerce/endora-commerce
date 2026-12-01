import type { EntityManager } from '@mikro-orm/postgresql';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import {
  CUSTOMER_ACCOUNT_ANONYMIZED_EVENT,
  CUSTOMER_ACCOUNT_ORGANIZATION_CHANGED_EVENT,
  type CustomerAccountReadPort,
  type CustomerRolePort,
  type MembershipPort,
  type OrganizationJoinRequestPort,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { effectiveState, lazyPort, type ModuleContext, type SettingsReadPort } from '@endora-commerce/platform/kernel';
import { ORGANIZATIONS_SETTING_CODES } from '../manifest.js';
import { JoinRequestPlacementService } from './services/join-request-placement.js';
import { JoinRequestService } from './services/join-request-service.js';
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

/** The three join-request settings, platform-wide, each held to its range or its default (data-model §2). */
export const JOIN_REQUEST_SETTING_DEFAULTS = {
  decidedBy: 'organization_administrators',
  expiryDays: 14,
  dailyLimit: 20,
} as const;

/**
 * The store day the daily limit counts in (research R-15). `organizations`
 * holds no store time-zone setting; until one is ruled, the day is UTC.
 */
export const JOIN_REQUEST_STORE_TIME_ZONE = 'UTC';

const PREDEFINED_ROLE_NAMES = { administrator: 'Administrator', member: 'Member' } as const;

export function registerJoinRequests(ctx: ModuleContext): void {
  const cradle = () => ctx.cradle<JoinRequestsCradle>();
  const read = async <T>(code: string, schema: z.ZodType<T>, fallback: T): Promise<T> => {
    const value = (await cradle().settingsReadPort.get(code, null, z.unknown())) as unknown;
    const parsed = schema.safeParse(value);
    return parsed.success ? parsed.data : fallback;
  };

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
    decidedBy: () =>
      read(
        ORGANIZATIONS_SETTING_CODES.JOIN_REQUESTS_DECIDED_BY,
        z.enum(['organization_administrators', 'operator']),
        JOIN_REQUEST_SETTING_DEFAULTS.decidedBy,
      ),
    settings: async () => ({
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
      timeZone: JOIN_REQUEST_STORE_TIME_ZONE,
    }),
    activeAdministratorCount: async (organizationId) => {
      const administrator = await predefinedRoleIdOn(cradle().emFactory(), organizationId, 'administrator');
      const members = await lazyPort<CustomerRolePort>(ctx, 'customerRolePort').listMembers(organizationId);
      return members.filter((member) => member.organizationRoleId === administrator && !member.blockedAt).length;
    },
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
}
