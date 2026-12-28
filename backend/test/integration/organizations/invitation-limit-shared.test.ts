import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  type CustomerAccountCommandPort,
  type CustomerAccountReadPort,
  type CustomerAccountRoleCommandPort,
  type CustomerRolePort,
  type OrganizationPermissionPort,
  type OrganizationRoleReadPort,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { buildServer } from '@endora-commerce/platform/composition';
import { installRequestScope, tenantFor } from '@endora-commerce/test-kit/module';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { registerMembersRoutes } from '../../../../packages/modules/organizations/src/backend/routes.members.js';
import { InvitationService } from '../../../../packages/modules/organizations/src/backend/services/invitation-service.js';
import {
  INVITATION_CREATE_LIMIT,
  InvitationCreateLimit,
  invitationCreateLimitKey,
} from '../../../../packages/modules/organizations/src/backend/services/invitation-create-limit.js';

/**
 * The storefront invitation limit is one budget per Organization across every
 * API process of a deployment, not one per process.
 *
 * Instance A is the composed harness server — the module as both composition
 * roots wire it. Instance B stands in for a second API process: its own Fastify
 * app, its own Redis connection and its own limiter, over the same Postgres and
 * the same Redis server, serving the same member routes (`registerMembersRoutes`)
 * for the same Organization administrator. Nothing is shared between the two in
 * process memory, so the only place the two can agree on a count is Redis.
 *
 * Instance C is B with a Redis that never answers: the invitation is refused,
 * not let through uncounted, and nothing is written.
 */

const INVITATIONS = '/api/v1/organizations/mine/invitations';
const LIMIT = INVITATION_CREATE_LIMIT.max;

describe('the storefront invitation limit across two API processes', () => {
  let h: BackendServerHandle;
  let redisB: Redis;
  let redisC: Redis;
  let appB: FastifyInstance;
  let appC: FastifyInstance;

  /**
   * A second API process serving the member routes over A's database. Only the
   * limiter is built here; everything else is what A's composition resolves.
   */
  async function secondProcess(invitationCreateLimit: InvitationCreateLimit): Promise<FastifyInstance> {
    const resolve = <T>(name: string): T => h.container.resolve<T>(name);
    const commandBus = resolve<CommandBus>('commandBus');
    const invitationService = new InvitationService({
      emFactory: h.em,
      accounts: {
        read: resolve<CustomerAccountReadPort>('customerAccountReadPort'),
        write: resolve<CustomerAccountCommandPort>('customerAccountCommandPort'),
      },
      commandBus,
      // Inviting claims no buyer self-service grant; accepting does, and this
      // process accepts nothing.
      buyerSelfService: undefined as never,
    });
    const actor = { customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID };
    const app = await buildServer({
      sessionCookieSecret: 'test-secret-do-not-use-in-production',
      openApi: { title: 'second process', version: 'test', serverUrl: 'http://localhost' },
      disableRateLimit: true,
      trustedProxy: 0,
      modules: [
        async (instance) => {
          await installRequestScope(instance, {
            buildTenantContext: async () => tenantFor({ kind: 'customer', ...actor, impersonatorAdminUserId: null }),
          });
          await registerMembersRoutes(instance, {
            invitationService,
            roleService: resolve<CustomerRolePort>('customerRolePort'),
            customerAccountRead: resolve<CustomerAccountReadPort>('customerAccountReadPort'),
            organizationPermissions: () => resolve<OrganizationPermissionPort>('organizationPermissionPort'),
            organizationRoles: resolve<OrganizationRoleReadPort>('organizationRoleReadPort'),
            customerAccountRoles: resolve<CustomerAccountRoleCommandPort>('customerAccountRoleCommandPort'),
            commandBus,
            requireCustomer: async () => undefined,
            resolveCustomerContext: () => actor,
            invitationCreateLimit,
            memberRemoved: { enqueue: async () => false },
          });
        },
      ],
    });
    await app.ready();
    return app;
  }

  const silent = { info: () => undefined, warn: () => undefined, error: () => undefined };

  beforeAll(async () => {
    h = await setupBackendServer();
    const redisUrl = process.env['REDIS_URL'] ?? 'redis://localhost:6379';
    // The host's connection settings: a command waits for Redis to come back.
    redisB = new Redis(redisUrl, { maxRetriesPerRequest: null });
    appB = await secondProcess(new InvitationCreateLimit({ redis: redisB, log: silent }));
    // Nothing listens on port 1, so this one never answers a command.
    redisC = new Redis('redis://127.0.0.1:1', { maxRetriesPerRequest: null, lazyConnect: true });
    // Its reconnect attempts are expected; they are not what this file reports.
    redisC.on('error', () => undefined);
    appC = await secondProcess(new InvitationCreateLimit({ redis: redisC, log: silent, storeDeadlineMs: 500 }));
  }, 120_000);

  afterAll(async () => {
    await appB?.close();
    await appC?.close();
    redisB?.disconnect();
    redisC?.disconnect();
    await teardownBackendServer(h);
  });

  const email = (): string => `shared-limit-${randomUUID().slice(0, 12)}@example.com`;
  const inviteOnA = (address = email()) =>
    h.app.inject({
      method: 'POST',
      url: INVITATIONS,
      payload: { email: address },
      cookies: { b2b_session: 'stub-customer-session' },
    });
  const inviteOn = (app: FastifyInstance, address = email()) =>
    app.inject({ method: 'POST', url: INVITATIONS, payload: { email: address } });

  it('spends one budget: invitations sent through A count on B, and B refuses the one past the limit', async () => {
    await h.redis.del(invitationCreateLimitKey(TEST_ORGANIZATION_ID));

    const statuses: number[] = [];
    for (let i = 0; i < LIMIT - 10; i += 1) statuses.push((await inviteOnA()).statusCode);
    for (let i = 0; i < 10; i += 1) statuses.push((await inviteOn(appB)).statusCode);
    expect(statuses).toEqual(Array(LIMIT).fill(201));

    const refusedOnB = await inviteOn(appB);
    expect(refusedOnB.statusCode, refusedOnB.body).toBe(429);
    expect((refusedOnB.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.RATE_LIMITED);
    expect(Number(refusedOnB.headers['retry-after'])).toBeGreaterThan(0);

    const refusedOnA = await inviteOnA();
    expect(refusedOnA.statusCode, refusedOnA.body).toBe(429);
    expect((refusedOnA.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.RATE_LIMITED);

    const counted = (await h
      .em()
      .fork()
      .getConnection()
      .execute(`select count(*)::int as count from "organization_invitations" where "organization_id" = ?`, [
        TEST_ORGANIZATION_ID,
      ])) as Array<{ count: number }>;
    expect(counted[0]?.count).toBe(LIMIT);
  });

  it('refuses the invitation when Redis does not answer, and writes nothing', async () => {
    await h.redis.del(invitationCreateLimitKey(TEST_ORGANIZATION_ID));
    const address = email();

    const refused = await inviteOn(appC, address);
    expect(refused.statusCode, refused.body).toBe(429);
    expect((refused.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.RATE_LIMITED);
    expect(refused.headers['retry-after']).toBe('5');

    const rows = (await h
      .em()
      .fork()
      .getConnection()
      .execute(`select 1 from "organization_invitations" where "email" = ?`, [address])) as unknown[];
    expect(rows).toHaveLength(0);
    // The same invitation is admitted by a process whose Redis answers.
    expect((await inviteOn(appB, address)).statusCode).toBe(201);
  });
});
