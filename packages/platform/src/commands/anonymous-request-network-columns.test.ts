import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import type { Actor } from '@endora-commerce/contracts';
import { CommandBus } from './command-bus.js';
import type { Command } from './command.js';
import { recordAuditFromContext } from './audit-from-context.js';
import { EventBus, type EventBase } from '../events/bus.js';
import type { AuditPort, RecordAuditInput } from '../kernel/ports/audit.js';
import { registerRequestScopeHook, scopeRequestToActor } from '../kernel/request-scope-hook.js';
import { systemTenantContext } from '../tenancy/resolve-tenant-context.js';
import { withSystemScope } from '../tenancy/escape-hatch.js';
import type { TenantContext } from '../tenancy/tenant-context.js';

/**
 * Issue #2574 — an entry written in a request that identifies nobody (no
 * session: an anonymous storefront or public request) leaves `ipAddress` and
 * `userAgent` empty, unless its object type is one a composed module declares
 * to keep them (`keepNetworkDetailsObjectTypes`; `admin_users` declares
 * `admin_user`). `specs/conventions/audit-state.md` §7, D-306 as extended.
 *
 * The requests go through the platform's own request-scope hook, so what is
 * held is the seam: the hook decides that a request identifies nobody, the bus
 * and `recordAuditFromContext` read it. A request that carries a session —
 * an administrator's, a customer's, an unbound API key's — behaves as before.
 */

type BusOptions = NonNullable<ConstructorParameters<typeof CommandBus>[3]> & {
  keepNetworkDetailsObjectTypes?: readonly string[];
};

const ORG = '00000000-0000-4000-8000-000000002574';
const CUSTOMER = '00000000-0000-4000-8000-000000002575';
const ADMIN = '00000000-0000-4000-8000-000000002576';

const customerSession: TenantContext = {
  mode: 'single-org',
  organizationId: ORG,
  customerAccountId: CUSTOMER,
  actor: { kind: 'customer', id: CUSTOMER },
};
const adminSession: TenantContext = { mode: 'all', actor: { kind: 'admin', id: ADMIN } };

/** The actor a stand-in auth hook puts on the request, by the `x-test-actor` header. */
function actorFor(header: string | undefined): Actor | undefined {
  switch (header) {
    case 'customer':
      return { kind: 'customer', customerAccountId: CUSTOMER, organizationId: ORG } as unknown as Actor;
    case 'admin':
      return { kind: 'admin', adminUserId: ADMIN } as unknown as Actor;
    case 'unbound-key':
      return { kind: 'api_key', apiKeyId: 'key-1', organizationId: null } as unknown as Actor;
    case 'anonymous':
      return { kind: 'anonymous' } as unknown as Actor;
    default:
      return undefined;
  }
}

/** The composition's mapping, as `actorTenantContext` answers these four callers. */
async function buildTenantContext(request: FastifyRequest): Promise<TenantContext> {
  const actor = (request as unknown as { actor?: { kind: string } }).actor;
  if (actor?.kind === 'customer') return customerSession;
  if (actor?.kind === 'admin') return adminSession;
  return systemTenantContext(`actor:${actor?.kind ?? 'none'}`);
}

interface Harness {
  readonly app: FastifyInstance;
  readonly entries: RecordAuditInput[];
}

const apps: FastifyInstance[] = [];

afterEach(async () => {
  while (apps.length > 0) await apps.pop()!.close();
});

/**
 * One app: a stand-in auth hook, the platform's request-scope hook, and routes
 * that write one entry through the bus or `recordAuditFromContext`.
 */
async function harness(options: BusOptions = { keepNetworkDetailsObjectTypes: ['admin_user'] }): Promise<Harness> {
  const entries: RecordAuditInput[] = [];
  const fakeEm = {
    async transactional<T>(cb: (em: EntityManager) => Promise<T>): Promise<T> {
      return cb(fakeEm as unknown as EntityManager);
    },
  };
  const audit = {
    recordWithin(_em: EntityManager, input: RecordAuditInput) {
      entries.push(input);
      return {} as never;
    },
  } as unknown as AuditPort;
  const bus = new CommandBus({ em: { fork: () => fakeEm } } as unknown as MikroORM, audit, new EventBus<Record<string, EventBase>>(), options);

  const app = Fastify({ requestIdHeader: 'x-request-id' });
  apps.push(app);
  app.addHook('onRequest', (request, _reply, done) => {
    const actor = actorFor(request.headers['x-test-actor'] as string | undefined);
    if (actor !== undefined) (request as unknown as { actor: Actor }).actor = actor;
    done();
  });
  await registerRequestScopeHook(app, { buildTenantContext });

  const probe = (objectType: string, objectId: string): Command<void> => ({
    action: `${objectType}.probe`,
    objectType,
    objectId,
    async run() {
      return { result: undefined, after: { ok: true } };
    },
  });

  // A Command run in the request's own context, as `organization.register` is.
  app.post('/bus/:objectType', async (request) => {
    const { objectType } = request.params as { objectType: string };
    await bus.run(probe(objectType, 'probe'));
    return { ok: true };
  });
  // The same under `withSystemScope`, as a customer route's widening runs one.
  app.post('/bus-hatch/:objectType', async (request) => {
    const { objectType } = request.params as { objectType: string };
    await withSystemScope('issue 2574 probe', () => bus.run(probe(objectType, 'probe')));
    return { ok: true };
  });
  // A parent on an Organization with a child on a customer account, as
  // `organization.email_verified` runs `customer_account.email_verified`.
  app.post('/bus-nested', async () => {
    await bus.run({
      action: 'organization.email_verified',
      objectType: 'organization',
      objectId: 'parent',
      async run(ctx) {
        await ctx.run!(probe('customer_account', 'child'));
        return { result: undefined, after: { ok: true } };
      },
    });
    return { ok: true };
  });
  // A gate that accepts an administrator after the scope opened, as `auth`'s does.
  app.post('/gate-admin/:objectType', async (request) => {
    (request as unknown as { actor: Actor }).actor = actorFor('admin')!;
    await scopeRequestToActor(request);
    const { objectType } = request.params as { objectType: string };
    await withSystemScope('issue 2574 probe', () => bus.run(probe(objectType, 'probe')));
    return { ok: true };
  });
  // A hand-written entry, the caller passing the address.
  app.post('/direct/:objectType', async (request) => {
    const { objectType } = request.params as { objectType: string };
    recordAuditFromContext(audit, fakeEm as unknown as EntityManager, {
      action: `${objectType}.probe`,
      objectType,
      objectId: 'direct',
      ipAddress: request.ip,
    });
    return { ok: true };
  });
  await app.ready();
  return { app, entries };
}

async function post(h: Harness, url: string, actor?: string): Promise<void> {
  const res = await h.app.inject({
    method: 'POST',
    url,
    remoteAddress: '203.0.113.74',
    headers: {
      'user-agent': 'issue-2574-agent/1.0',
      'x-request-id': 'req_2574',
      ...(actor === undefined ? {} : { 'x-test-actor': actor }),
    },
  });
  expect(res.statusCode, res.body).toBe(200);
}

function columns(entry: RecordAuditInput | undefined) {
  return { ipAddress: entry?.ipAddress ?? null, userAgent: entry?.userAgent ?? null, requestId: entry?.requestId ?? null };
}

const EMPTY = { ipAddress: null, userAgent: null, requestId: 'req_2574' };
const KEPT = { ipAddress: '203.0.113.74', userAgent: 'issue-2574-agent/1.0', requestId: 'req_2574' };

describe('a request that identifies nobody — network columns follow the object type (issue #2574)', () => {
  for (const objectType of ['customer_account', 'organization', 'organization_join_request']) {
    it(`leaves both columns empty on a ${objectType} entry`, async () => {
      const h = await harness();

      await post(h, `/bus/${objectType}`);

      expect(h.entries).toHaveLength(1);
      expect(columns(h.entries[0])).toEqual(EMPTY);
    });
  }

  it('leaves both columns empty on an object type nobody declared, a global one included', async () => {
    const h = await harness();

    await post(h, '/bus/catalog_attribute');

    expect(columns(h.entries[0])).toEqual(EMPTY);
  });

  it('treats an actor of kind `anonymous` as no actor at all', async () => {
    const h = await harness();

    await post(h, '/bus/customer_account', 'anonymous');

    expect(columns(h.entries[0])).toEqual(EMPTY);
  });

  it('leaves both columns empty on a Command run under withSystemScope too', async () => {
    const h = await harness();

    await post(h, '/bus-hatch/organization');

    expect(columns(h.entries[0])).toEqual(EMPTY);
  });

  it('leaves both columns empty on a nested customer_account entry and its Organization parent', async () => {
    const h = await harness();

    await post(h, '/bus-nested');

    expect(h.entries.map((entry) => entry.objectType).sort()).toEqual(['customer_account', 'organization']);
    for (const entry of h.entries) expect(columns(entry)).toEqual(EMPTY);
  });

  it('keeps both columns on an object type a composed module declares to keep them', async () => {
    const h = await harness();

    await post(h, '/bus/admin_user');

    expect(columns(h.entries[0])).toEqual(KEPT);
  });

  it('leaves both columns empty on a bus composed with no declaration, whatever the object type', async () => {
    const h = await harness({});

    await post(h, '/bus/admin_user');

    expect(columns(h.entries[0])).toEqual(EMPTY);
  });

  it('drops the address a hand-written entry passes, since that writer has no declarations to read', async () => {
    const h = await harness();

    await post(h, '/direct/admin_user');
    await post(h, '/direct/customer_account');

    for (const entry of h.entries) expect(entry.ipAddress).toBeNull();
    for (const entry of h.entries) expect(entry.userAgent ?? null).toBeNull();
  });
});

/**
 * Regression guards — these pass before the change. A request that carries a
 * session is not one that identifies nobody, whatever the object type.
 */
describe('a request that carries a session — unchanged (issue #2574)', () => {
  it('keeps both columns for an unbound API key, which is answered a system context', async () => {
    const h = await harness();

    await post(h, '/bus/catalog_attribute', 'unbound-key');

    expect(columns(h.entries[0])).toEqual(KEPT);
  });

  it('keeps both columns for a system actor inside an administrator session', async () => {
    const h = await harness();

    await post(h, '/bus-hatch/customer_account', 'admin');

    expect(columns(h.entries[0])).toEqual(KEPT);
  });

  it('keeps both columns once a gate accepts an administrator on a request that began with nobody', async () => {
    const h = await harness();

    await post(h, '/gate-admin/organization');

    expect(columns(h.entries[0])).toEqual(KEPT);
  });

  it('leaves both columns empty for a system actor inside a customer session, on a declared type too', async () => {
    const h = await harness();

    await post(h, '/bus-hatch/admin_user', 'customer');

    expect(columns(h.entries[0])).toEqual(EMPTY);
  });

  it('keeps the address a hand-written entry passes inside an administrator session', async () => {
    const h = await harness();

    await post(h, '/direct/customer_account', 'admin');

    expect(h.entries[0]?.ipAddress).toBe('203.0.113.74');
  });
});
