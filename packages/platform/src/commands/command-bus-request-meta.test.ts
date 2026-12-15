import { describe, expect, it } from 'vitest';
import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import type { RequestMeta } from '@endora-commerce/contracts';
import { CommandBus } from './command-bus.js';
import { type Command } from './command.js';
import { EventBus, type EventBase } from '../events/bus.js';
import { type AuditPort, type RecordAuditInput } from '../kernel/ports/audit.js';
import { createRootContainer } from '../kernel/container.js';
import { enterPlatformScope } from '../kernel/scope.js';
import { runWithTenantContext, type TenantContext } from '../tenancy/tenant-context.js';
import { withOrgScope, withSystemScope } from '../tenancy/escape-hatch.js';

/**
 * Issue #997 — the request metadata a bus-written audit entry carries.
 *
 * The bus is constructed exactly as both composition roots construct it — with
 * no options — and must read the IP, user agent and request id of the request
 * in flight from the ambient platform scope. Outside a request (a worker, a
 * CLI script, a boot reconciler) the entry carries none of them, and never the
 * values of another request that is, or was, in flight.
 */
function makeHarness() {
  const auditCalls: RecordAuditInput[] = [];
  const fakeEm = {
    async transactional<T>(cb: (em: EntityManager) => Promise<T>): Promise<T> {
      return cb(fakeEm as unknown as EntityManager);
    },
  };
  const fakeOrm = { em: { fork: () => fakeEm } } as unknown as MikroORM;
  const fakeAudit = {
    recordWithin(_em: EntityManager, input: RecordAuditInput) {
      auditCalls.push(input);
      return {} as never;
    },
  } as unknown as AuditPort;
  const bus = new CommandBus(fakeOrm, fakeAudit, new EventBus<Record<string, EventBase>>());
  return { bus, auditCalls };
}

const adminCtx: TenantContext = { mode: 'all', actor: { kind: 'admin', id: 'admin-1' } };

/** A command whose `run` awaits `gate` first, so two runs can be interleaved. */
function command(objectId: string, gate: Promise<void> = Promise.resolve()): Command<void> {
  return {
    action: 'thing.update',
    objectType: 'thing',
    objectId,
    async run() {
      await gate;
      return { result: undefined, after: { ok: true } };
    },
  };
}

const requestA: RequestMeta = { ipAddress: '203.0.113.10', userAgent: 'agent-a', requestId: 'req_a' };
const requestB: RequestMeta = { ipAddress: '198.51.100.20', userAgent: 'agent-b', requestId: 'req_b' };

function fieldsOf(entry: RecordAuditInput | undefined) {
  return {
    ipAddress: entry?.ipAddress,
    userAgent: entry?.userAgent,
    requestId: entry?.requestId,
  };
}

function inRequest<T>(meta: RequestMeta, run: () => Promise<T>, ctx: TenantContext = adminCtx): Promise<T> {
  return enterPlatformScope(ctx, run, {
    entryPoint: 'http',
    requestMeta: meta,
    container: createRootContainer(),
  });
}

describe('CommandBus — request metadata on the audit entry (issue #997)', () => {
  it('stamps the IP, user agent and request id of the request in flight', async () => {
    const h = makeHarness();

    await inRequest(requestA, () => h.bus.run(command('t1')));

    expect(h.auditCalls).toHaveLength(1);
    expect(fieldsOf(h.auditCalls[0])).toEqual({
      ipAddress: '203.0.113.10',
      userAgent: 'agent-a',
      requestId: 'req_a',
    });
  });

  it('keeps two interleaved requests apart: each entry carries its own request', async () => {
    const h = makeHarness();
    let releaseA!: () => void;
    const gateA = new Promise<void>((resolve) => {
      releaseA = resolve;
    });

    // A starts first and parks inside its command; B then runs to completion;
    // only then does A resume and record its entry.
    const a = inRequest(requestA, () => h.bus.run(command('a', gateA)));
    await inRequest(requestB, () => h.bus.run(command('b')));
    releaseA();
    await a;

    const byObject = new Map(h.auditCalls.map((entry) => [entry.objectId, entry]));
    expect(h.auditCalls.map((entry) => entry.objectId)).toEqual(['b', 'a']);
    expect(fieldsOf(byObject.get('a'))).toEqual({
      ipAddress: '203.0.113.10',
      userAgent: 'agent-a',
      requestId: 'req_a',
    });
    expect(fieldsOf(byObject.get('b'))).toEqual({
      ipAddress: '198.51.100.20',
      userAgent: 'agent-b',
      requestId: 'req_b',
    });
  });

  it('records no request fields for a worker run after a request', async () => {
    const h = makeHarness();

    await inRequest(requestA, () => h.bus.run(command('during-request')));
    await enterPlatformScope(adminCtx, () => h.bus.run(command('worker')), {
      entryPoint: 'worker',
      container: createRootContainer(),
    });

    const worker = h.auditCalls.find((entry) => entry.objectId === 'worker');
    expect(fieldsOf(worker)).toEqual({ ipAddress: null, userAgent: null, requestId: null });
  });

  it('records no request fields for a worker scope opened inside a request', async () => {
    const h = makeHarness();

    await inRequest(requestA, () =>
      enterPlatformScope(adminCtx, () => h.bus.run(command('nested-worker')), {
        entryPoint: 'worker',
        container: createRootContainer(),
      }),
    );

    expect(fieldsOf(h.auditCalls[0])).toEqual({ ipAddress: null, userAgent: null, requestId: null });
  });

  it('records no request fields outside any platform scope (CLI, boot)', async () => {
    const h = makeHarness();

    await runWithTenantContext(adminCtx, () => h.bus.run(command('cli')));

    expect(fieldsOf(h.auditCalls[0])).toEqual({ ipAddress: null, userAgent: null, requestId: null });
  });

  it('lets an explicit getRequestMeta override the ambient scope', async () => {
    const auditCalls: RecordAuditInput[] = [];
    const fakeEm = {
      async transactional<T>(cb: (em: EntityManager) => Promise<T>): Promise<T> {
        return cb(fakeEm as unknown as EntityManager);
      },
    };
    const bus = new CommandBus(
      { em: { fork: () => fakeEm } } as unknown as MikroORM,
      {
        recordWithin(_em: EntityManager, input: RecordAuditInput) {
          auditCalls.push(input);
          return {} as never;
        },
      } as unknown as AuditPort,
      new EventBus<Record<string, EventBase>>(),
      { getRequestMeta: () => ({ requestId: 'explicit' }) },
    );

    await inRequest(requestA, () => bus.run(command('explicit')));

    expect(fieldsOf(auditCalls[0])).toEqual({ ipAddress: null, userAgent: null, requestId: 'explicit' });
  });
});

/**
 * Issue #2502 — the network columns follow the actor. A customer-caused entry
 * carries the request id and neither the IP nor the user agent; an
 * administrator (also while impersonating a customer) and an API key keep
 * both. `specs/conventions/audit-state.md` §7.
 */
describe('CommandBus — network columns follow the actor (issue #2502)', () => {
  const customerCtx: TenantContext = {
    mode: 'single-org',
    organizationId: 'org-1',
    customerAccountId: 'cust-1',
    actor: { kind: 'customer', id: 'cust-1' },
  };
  const impersonationCtx: TenantContext = {
    mode: 'single-org',
    organizationId: 'org-1',
    customerAccountId: 'cust-1',
    actor: { kind: 'customer', id: 'cust-1' },
    impersonation: { realAdminUserId: 'admin-1', impersonatedCustomerAccountId: 'cust-1' },
  };
  const apiKeyCtx: TenantContext = {
    mode: 'single-org',
    organizationId: 'org-1',
    customerAccountId: 'cust-svc',
    actor: { kind: 'api_key', id: 'key-1' },
  };

  it('records the request id and no IP or user agent for a customer acting for themselves', async () => {
    const h = makeHarness();

    await inRequest(requestA, () => h.bus.run(command('customer')), customerCtx);

    expect(h.auditCalls[0]?.actorCustomerAccountId).toBe('cust-1');
    expect(fieldsOf(h.auditCalls[0])).toEqual({ ipAddress: null, userAgent: null, requestId: 'req_a' });
  });

  it('keeps the IP and user agent for an administrator', async () => {
    const h = makeHarness();

    await inRequest(requestA, () => h.bus.run(command('admin')));

    expect(fieldsOf(h.auditCalls[0])).toEqual({
      ipAddress: '203.0.113.10',
      userAgent: 'agent-a',
      requestId: 'req_a',
    });
  });

  it('keeps the IP and user agent for an administrator impersonating a customer', async () => {
    const h = makeHarness();

    await inRequest(requestA, () => h.bus.run(command('impersonated')), impersonationCtx);

    expect(h.auditCalls[0]?.actorAdminUserId).toBe('admin-1');
    expect(h.auditCalls[0]?.impersonatedCustomerAccountId).toBe('cust-1');
    expect(fieldsOf(h.auditCalls[0])).toEqual({
      ipAddress: '203.0.113.10',
      userAgent: 'agent-a',
      requestId: 'req_a',
    });
  });

  it('keeps the IP and user agent for an API key', async () => {
    const h = makeHarness();

    await inRequest(requestA, () => h.bus.run(command('api-key')), apiKeyCtx);

    expect(fieldsOf(h.auditCalls[0])).toEqual({
      ipAddress: '203.0.113.10',
      userAgent: 'agent-a',
      requestId: 'req_a',
    });
  });

  it('records no request fields for a customer Command outside a request', async () => {
    const h = makeHarness();

    await runWithTenantContext(customerCtx, () => h.bus.run(command('customer-cli')));

    expect(fieldsOf(h.auditCalls[0])).toEqual({ ipAddress: null, userAgent: null, requestId: null });
  });

  it('drops the IP and user agent of a customer entry written by a nested Command too', async () => {
    const h = makeHarness();
    const parent: Command<void> = {
      action: 'thing.parent',
      objectType: 'thing',
      objectId: 'parent',
      async run(ctx) {
        await ctx.run!(command('child'));
        return { result: undefined, after: { ok: true } };
      },
    };

    await inRequest(requestA, () => h.bus.run(parent), customerCtx);

    expect(h.auditCalls.map((entry) => entry.objectId).sort()).toEqual(['child', 'parent']);
    for (const entry of h.auditCalls) {
      expect(fieldsOf(entry)).toEqual({ ipAddress: null, userAgent: null, requestId: 'req_a' });
    }
  });
});

/**
 * Issue #2502, rule (b) — a system-actor entry (a Command run under
 * `withSystemScope` or `withOrgScope`) written inside a request follows the
 * request's session: a customer session leaves the IP and user agent null; an
 * administrator session, also while impersonating, and a request with no
 * customer session (an unbound API key) keep both.
 */
describe('CommandBus — a system actor inside a request follows the session (issue #2502)', () => {
  const customerSession: TenantContext = {
    mode: 'single-org',
    organizationId: 'org-1',
    customerAccountId: 'cust-1',
    actor: { kind: 'customer', id: 'cust-1' },
  };
  const impersonationSession: TenantContext = {
    ...customerSession,
    impersonation: { realAdminUserId: 'admin-1', impersonatedCustomerAccountId: 'cust-1' },
  };
  const unboundApiKeySession: TenantContext = { mode: 'system', actor: { kind: 'system' }, reason: 'actor:api_key' };

  const underSystemScope = (h: ReturnType<typeof makeHarness>, id: string) => () =>
    withSystemScope('issue 2502 test', () => h.bus.run(command(id)));

  it('records no IP or user agent for withSystemScope under a customer session', async () => {
    const h = makeHarness();

    await inRequest(requestA, underSystemScope(h, 'system-customer'), customerSession);

    expect(h.auditCalls[0]?.actorAdminUserId).toBeNull();
    expect(h.auditCalls[0]?.actorCustomerAccountId).toBeNull();
    expect(fieldsOf(h.auditCalls[0])).toEqual({ ipAddress: null, userAgent: null, requestId: 'req_a' });
  });

  it('records no IP or user agent for withOrgScope under a customer session', async () => {
    const h = makeHarness();

    await inRequest(
      requestA,
      () => withOrgScope('org-1', 'issue 2502 test', () => h.bus.run(command('org-customer'))),
      customerSession,
    );

    expect(fieldsOf(h.auditCalls[0])).toEqual({ ipAddress: null, userAgent: null, requestId: 'req_a' });
  });

  it('keeps the IP and user agent for withSystemScope under an administrator session', async () => {
    const h = makeHarness();

    await inRequest(requestA, underSystemScope(h, 'system-admin'), adminCtx);

    expect(fieldsOf(h.auditCalls[0])).toEqual({
      ipAddress: '203.0.113.10',
      userAgent: 'agent-a',
      requestId: 'req_a',
    });
  });

  it('keeps the IP and user agent for withSystemScope under an impersonation session', async () => {
    const h = makeHarness();

    await inRequest(requestA, underSystemScope(h, 'system-impersonation'), impersonationSession);

    expect(fieldsOf(h.auditCalls[0])).toEqual({
      ipAddress: '203.0.113.10',
      userAgent: 'agent-a',
      requestId: 'req_a',
    });
  });

  it('keeps the IP and user agent for an unbound API key, which resolves to a system actor', async () => {
    const h = makeHarness();

    await inRequest(requestA, () => h.bus.run(command('unbound-key')), unboundApiKeySession);

    expect(fieldsOf(h.auditCalls[0])).toEqual({
      ipAddress: '203.0.113.10',
      userAgent: 'agent-a',
      requestId: 'req_a',
    });
  });

  it('records no request fields for withSystemScope outside a request', async () => {
    const h = makeHarness();

    await runWithTenantContext(customerSession, underSystemScope(h, 'system-cli'));

    expect(fieldsOf(h.auditCalls[0])).toEqual({ ipAddress: null, userAgent: null, requestId: null });
  });
});
