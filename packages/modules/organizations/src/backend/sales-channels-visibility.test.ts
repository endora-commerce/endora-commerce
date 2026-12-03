import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';

/**
 * Issue #515 — `GET` / `PUT /api/v1/admin/organizations/:id/sales-channels`
 * refuse an Organization outside the acting administrator's reach with the
 * answer a nonexistent one gets, `404 NOT_FOUND`, before the Organization is
 * read and before anything is written. Since #698 the reach is the
 * sales-representative visibility rule (`salesRepScope.canSeeOrganization`),
 * stubbed here; the contract test
 * `backend/test/contract/organizations/admin-sales-channels-visibility.contract.test.ts`
 * drives it with a real sales representative.
 */

const scope = vi.hoisted(() => ({ reachable: new Set<string>() }));

vi.mock('@endora-commerce/platform/tenancy', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/platform/tenancy')>(
    '@endora-commerce/platform/tenancy',
  );
  // A sales representative's scope: never platform-wide, so the
  // `canSeeOrganization` answer below decides.
  return { ...actual, orgConstraintFor: () => ({ kind: 'allowed', organizationIds: [] }) };
});

const { registerOrganizationsAdminRoutes } = await import('./routes.admin.js');

const OWN = '00000000-0000-4000-8000-0000000000a1';
const FOREIGN = '00000000-0000-4000-8000-0000000000a2';
const CHANNEL = '00000000-0000-4000-8000-0000000000c1';

describe('admin Organization sales channels — Organization visibility (#515)', () => {
  let app: FastifyInstance;
  const findOne = vi.fn(async (_entity: unknown, where: { id: string }) => ({ id: where.id }));
  const listChannelsForEntity = vi.fn(async () => [{ id: CHANNEL, active: true }]);
  const replaceChannelsForEntity = vi.fn(async () => undefined);

  beforeEach(async () => {
    scope.reachable = new Set([OWN]);
    findOne.mockClear();
    listChannelsForEntity.mockClear();
    replaceChannelsForEntity.mockClear();
    const em = {
      findOne,
      find: async () => [
        { id: CHANNEL, code: 'b2b', name: { en: 'B2B' }, active: true, systemDefault: true, defaultCurrency: 'EUR' },
      ],
      count: async () => 1,
    };
    const passThrough = () => async () => {};
    app = Fastify();
    app.addHook('onRequest', async (request) => {
      (request as unknown as { actor: unknown }).actor = { kind: 'admin', adminUserId: 'rep' };
    });
    app.setValidatorCompiler(() => (data) => ({ value: data }));
    app.setSerializerCompiler(() => (data) => JSON.stringify(data));
    app.setErrorHandler((err, _req, reply) => {
      if (err instanceof HttpError) {
        void reply.code(err.statusCode).send({ error: { code: err.code } });
        return;
      }
      void reply.code(500).send({ error: { code: 'UNEXPECTED', message: String(err) } });
    });
    await registerOrganizationsAdminRoutes(app, {
      requireAdmin: passThrough,
      requireAdminAny: passThrough,
      emFactory: () => em,
      auditLogService: { record: async () => undefined },
      salesChannelMembership: { listChannelsForEntity, replaceChannelsForEntity },
      salesRepScope: { canSeeOrganization: async (_admin: string, id: string) => scope.reachable.has(id) },
    } as never);
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  const url = (id: string) => `/api/v1/admin/organizations/${id}/sales-channels`;

  it('GET answers for an Organization in reach', async () => {
    const res = await app.inject({ method: 'GET', url: url(OWN) });
    expect(res.statusCode, res.body).toBe(200);
    expect(listChannelsForEntity).toHaveBeenCalledWith('organization', OWN);
  });

  it('GET names each option\'s default currency (issue #2001)', async () => {
    const res = await app.inject({ method: 'GET', url: url(OWN) });
    expect(res.statusCode, res.body).toBe(200);
    const options = (res.json() as { data: { options: Array<{ id: string; defaultCurrency?: string }> } }).data.options;
    expect(options).toEqual([expect.objectContaining({ id: CHANNEL, defaultCurrency: 'EUR' })]);
  });

  it('GET answers 404 NOT_FOUND outside reach, reading nothing', async () => {
    const res = await app.inject({ method: 'GET', url: url(FOREIGN) });
    expect(res.statusCode, res.body).toBe(404);
    expect((res.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.NOT_FOUND);
    expect(findOne).not.toHaveBeenCalled();
    expect(listChannelsForEntity).not.toHaveBeenCalled();
  });

  it('PUT answers 404 NOT_FOUND outside reach, writing nothing', async () => {
    const res = await app.inject({ method: 'PUT', url: url(FOREIGN), payload: { salesChannelIds: [CHANNEL] } });
    expect(res.statusCode, res.body).toBe(404);
    expect((res.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.NOT_FOUND);
    expect(replaceChannelsForEntity).not.toHaveBeenCalled();
  });
});
