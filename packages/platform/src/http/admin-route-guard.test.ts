import type { FastifyInstance, FastifyRequest } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';

import { buildServer, type ModulePlugin } from '../composition/index.js';
import {
  deferRequireAdmin,
  deferRequireAdminAny,
  markAdminGuard,
  type RequireAdminAnyFactory,
  type RequireAdminFactory,
} from '../kernel/ports/require-admin.js';

/**
 * Every `/api/v1/admin/*` route carries an admin guard or declares that it
 * needs none, and the server does not start otherwise. Asked of `buildServer`
 * itself, because the property is that no composition root can leave the
 * assertion out.
 */

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

/** Builds the server with one plugin and waits until every route is registered. */
async function boot(plugin: ModulePlugin): Promise<FastifyInstance> {
  const built = await buildServer({
    sessionCookieSecret: 'test-secret-do-not-use-in-production',
    openApi: { title: 'admin route guard test', version: 'test', serverUrl: 'http://localhost' },
    disableRateLimit: true,
    modules: [plugin],
  });
  app = built;
  await built.ready();
  return built;
}

/** The boot's refusal message, or `'booted'` when the server started. */
async function refusal(plugin: ModulePlugin): Promise<string> {
  try {
    await boot(plugin);
    return 'booted';
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** Stands in for `auth`'s guard: a session check with nothing to say it is one. */
const unmarked = async (_request: FastifyRequest): Promise<void> => {};

/** The same check, marked the way `auth`'s factories mark theirs. */
const stubFactory: RequireAdminFactory = () => markAdminGuard(async () => {});
const stubAnyFactory: RequireAdminAnyFactory = () => markAdminGuard(async () => {});

const ok = async (): Promise<{ ok: true }> => ({ ok: true });

describe('an admin route without an admin guard refuses the boot', () => {
  it('names the method and the path of a route with no preHandler', async () => {
    expect(
      await refusal((server) => {
        server.get('/api/v1/admin/things', ok);
      }),
    ).toMatch(/Admin route GET \/api\/v1\/admin\/things is registered without an admin guard/);
  });

  it('refuses a guard that is a bare closure, however it behaves', async () => {
    expect(
      await refusal((server) => {
        server.post('/api/v1/admin/things', { preHandler: unmarked }, ok);
      }),
    ).toMatch(/POST \/api\/v1\/admin\/things/);
  });

  it('refuses a route a plugin registers under an admin prefix', async () => {
    expect(
      await refusal(async (server) => {
        await server.register(
          async (child) => {
            child.delete('/:id', ok);
          },
          { prefix: '/api/v1/admin/things' },
        );
      }),
    ).toMatch(/DELETE \/api\/v1\/admin\/things\/:id/);
  });

  it('refuses the route written with the full declaration', async () => {
    expect(
      await refusal((server) => {
        server.route({ method: ['PUT', 'PATCH'], url: '/api/v1/admin/things', handler: ok });
      }),
    ).toMatch(/PUT,PATCH \/api\/v1\/admin\/things/);
  });
});

describe('a guarded or declared admin route boots', () => {
  it('accepts a marked guard, alone or among other hooks', async () => {
    const server = await boot((s) => {
      s.get('/api/v1/admin/one', { preHandler: stubFactory('things:read') }, ok);
      s.get('/api/v1/admin/two', { preHandler: [unmarked, stubFactory()] }, ok);
      s.get('/api/v1/admin/three', { preHandler: stubAnyFactory(['a:read', 'b:read']) }, ok);
    });
    expect((await server.inject({ method: 'GET', url: '/api/v1/admin/one' })).statusCode).toBe(200);
  });

  it('accepts the forwarding factories, and they forward to the factory resolved per request', async () => {
    const asked: string[] = [];
    const real: RequireAdminFactory = (permission) =>
      markAdminGuard(async () => {
        asked.push(permission ?? '(session)');
      });
    const realAny: RequireAdminAnyFactory = (codes) =>
      markAdminGuard(async () => {
        asked.push(codes.join('|'));
      });
    const requireAdmin = deferRequireAdmin(() => real);
    const requireAdminAny = deferRequireAdminAny(() => realAny);
    const server = await boot((s) => {
      s.get('/api/v1/admin/one', { preHandler: requireAdmin('things:read') }, ok);
      s.get('/api/v1/admin/two', { preHandler: requireAdminAny(['a:read', 'b:read']) }, ok);
    });
    await server.inject({ method: 'GET', url: '/api/v1/admin/one' });
    await server.inject({ method: 'GET', url: '/api/v1/admin/two' });
    expect(asked).toEqual(['things:read', 'a:read|b:read']);
  });

  it("accepts a route that declares `config: { adminGuard: 'none' }`", async () => {
    const server = await boot((s) => {
      s.post('/api/v1/admin/session/end', { config: { adminGuard: 'none' } }, ok);
    });
    expect((await server.inject({ method: 'POST', url: '/api/v1/admin/session/end' })).statusCode).toBe(200);
  });

  it('does not concern a route outside /api/v1/admin', async () => {
    await boot((s) => {
      s.get('/api/v1/things', ok);
      s.get('/api/v1/administrators', ok);
      s.get('/api/v1/account/admin', ok);
    });
  });
});
