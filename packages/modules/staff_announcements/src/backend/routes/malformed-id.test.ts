import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { RequireAdminAnyFactory, RequireAdminFactory } from '@endora-commerce/platform/kernel';
import type { StaffAnnouncementsPorts } from '../ports.js';
import { AnnouncementService, type AnnouncementServiceDeps } from '../services/announcement-service.js';
import { InboxService } from '../services/inbox-service.js';
import { ReportService } from '../services/report-service.js';
import { registerStaffAnnouncementsInboxRoutes } from './routes.inbox.js';
import { registerStaffAnnouncementsManageRoutes } from './routes.manage.js';
import { registerStaffAnnouncementsReportRoutes } from './routes.report.js';

/**
 * Issue #2759 (the convention of issue #781, owner ruling: `404`) — a path id
 * that is not a UUID names no announcement, so every `:id` route of the module
 * answers it exactly as it answers a well-formed id that names nothing: the
 * module's own `404 NOT_FOUND`, before any database read. The id schema used
 * to demand a UUID, so a malformed id answered `400 VALIDATION_FAILED`
 * instead; PATCH, publish and DELETE only agreed with the sweep in
 * `backend/test/contract/http/malformed-id.contract.test.ts` because their
 * body or query refused first, so each one is called here with a valid body.
 *
 * The routes run over the real services, the real Commands and a stand-in
 * EntityManager that behaves like PostgreSQL: a well-formed id names no row,
 * and a value of any other shape is refused with the driver's error (a `500`).
 */

const ADMIN_ID = '33333333-3333-4333-8333-333333333333';
const MALFORMED = '1c0785cf';
const UNKNOWN_ID = '00000000-0000-4000-8000-00000000f781';
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface IdRoute {
  readonly method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  /** The path, with `:id` where the id goes. */
  readonly path: string;
  readonly payload?: Record<string, unknown>;
}

const ROUTES: readonly IdRoute[] = [
  { method: 'GET', path: '/api/v1/admin/staff-announcements/:id' },
  { method: 'PATCH', path: '/api/v1/admin/staff-announcements/:id', payload: { expectedVersion: 1 } },
  { method: 'POST', path: '/api/v1/admin/staff-announcements/:id/publish', payload: { expectedVersion: 1 } },
  { method: 'DELETE', path: '/api/v1/admin/staff-announcements/:id?expectedVersion=1' },
  { method: 'POST', path: '/api/v1/admin/staff-announcements/:id/withdraw', payload: {} },
  { method: 'GET', path: '/api/v1/admin/staff-announcements/:id/report' },
  { method: 'POST', path: '/api/v1/admin/my-announcements/:id/open', payload: {} },
  { method: 'POST', path: '/api/v1/admin/my-announcements/:id/acknowledge', payload: {} },
];

let app: FastifyInstance | null = null;

afterEach(async () => {
  await app?.close();
  app = null;
});

/** A dependency whose every member records its use and throws. */
function tripwire<T>(name: string, used: string[]): T {
  return new Proxy(
    {},
    {
      get: (_target, member) => {
        if (member === 'then') return undefined;
        return () => {
          used.push(`${name}.${String(member)}`);
          throw new Error(`${name}.${String(member)} reached`);
        };
      },
    },
  ) as T;
}

async function appWith(reads: string[]): Promise<FastifyInstance> {
  const used: string[] = [];
  /** PostgreSQL's answer to a `uuid` column read: no row, or the driver's refusal. */
  const lookup = async (where: Record<string, unknown>) => {
    const id = String(where['id'] ?? where['announcementId']);
    reads.push(id);
    if (!UUID_SHAPE.test(id)) throw new Error(`invalid input syntax for type uuid: "${id}"`);
    return null;
  };
  const em = {
    findOne: async (_entity: unknown, where: Record<string, unknown>) => lookup(where),
    find: async (_entity: unknown, where: Record<string, unknown>) => {
      await lookup(where);
      return [];
    },
    execute: async () => {
      throw new Error('em.execute reached');
    },
  };
  const commandBus: AnnouncementServiceDeps['commandBus'] = {
    run: (async (command: { run: (context: unknown) => Promise<{ result: unknown }> }) =>
      (await command.run({ em, actor: { actorAdminUserId: ADMIN_ID } })).result) as never,
  };
  const ports = tripwire<StaffAnnouncementsPorts>('ports', used);
  const emFactory = (() => em) as unknown as AnnouncementServiceDeps['emFactory'];
  const announcements = new AnnouncementService({ emFactory, commandBus, ports });
  const inbox = new InboxService({ emFactory, commandBus, ports });
  const reports = new ReportService({ emFactory, ports });

  const instance = Fastify();
  // What `@fastify/type-provider-zod` does: the route's Zod schema validates the request.
  instance.setValidatorCompiler(({ schema }) => (data) => {
    const parsed = (
      schema as { safeParse(value: unknown): { success: boolean; data?: unknown; error?: { issues: unknown[] } } }
    ).safeParse(data);
    // An array of issues is what Fastify turns into `error.validation`.
    return parsed.success ? { value: parsed.data } : { error: parsed.error?.issues as never };
  });
  // The platform envelope's shape, for what these assertions read.
  instance.setErrorHandler((error: Error & { validation?: unknown }, _request, reply) => {
    if (error instanceof HttpError) {
      return reply.status(error.statusCode).send({ error: { code: error.code } });
    }
    if (error.validation) {
      return reply.status(400).send({ error: { code: ERROR_CODES.VALIDATION_FAILED } });
    }
    return reply.status(500).send({ error: { code: 'INTERNAL', message: error.message } });
  });
  const allow = (() => async () => undefined) as unknown;
  const deps = {
    requireAdmin: allow as RequireAdminFactory,
    requireAdminAny: allow as RequireAdminAnyFactory,
    ports,
    announcements: () => announcements,
    inbox: () => inbox,
    reports: () => reports,
  };
  await registerStaffAnnouncementsManageRoutes(instance, deps);
  await registerStaffAnnouncementsReportRoutes(instance, deps);
  await registerStaffAnnouncementsInboxRoutes(instance, deps);
  app = instance;
  return instance;
}

async function call(route: IdRoute, id: string, reads: string[]) {
  const server = await appWith(reads);
  const res = await server.inject({
    method: route.method,
    url: route.path.replace(':id', id),
    ...(route.payload ? { payload: route.payload } : {}),
  });
  const code = (res.json() as { error?: { code?: string } }).error?.code;
  return { status: res.statusCode, code, body: res.body };
}

describe('a malformed announcement id answers as an unknown one (issue #2759)', () => {
  for (const route of ROUTES) {
    const label = `${route.method} ${route.path}`;

    it(`${label}: an unknown id is 404 NOT_FOUND`, async () => {
      const reads: string[] = [];
      const unknown = await call(route, UNKNOWN_ID, reads);
      expect(unknown, unknown.body).toMatchObject({ status: 404, code: ERROR_CODES.NOT_FOUND });
    });

    it(`${label}: a malformed id is the same 404 NOT_FOUND, before any database read`, async () => {
      const reads: string[] = [];
      const malformed = await call(route, MALFORMED, reads);
      expect(malformed, malformed.body).toMatchObject({ status: 404, code: ERROR_CODES.NOT_FOUND });
      expect(reads).toEqual([]);
    });
  }
});
