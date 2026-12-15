import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { RequestMeta } from '@endora-commerce/contracts';
import { recordAuditFromContext } from './audit-from-context.js';
import type { AuditPort, RecordAuditInput } from '../kernel/ports/audit.js';
import { createRootContainer } from '../kernel/container.js';
import { enterPlatformScope } from '../kernel/scope.js';
import { runWithTenantContext, type TenantContext } from '../tenancy/tenant-context.js';
import { withSystemScope } from '../tenancy/escape-hatch.js';

/**
 * Issue #2502 — `recordAuditFromContext` follows the rule the Command Bus
 * follows (`specs/conventions/audit-state.md` §7): every entry written in a
 * request carries the request id; a customer-caused entry carries no IP or
 * user agent; an administrator (also while impersonating) and an API key keep
 * the address the caller recorded.
 */
function harness() {
  const calls: RecordAuditInput[] = [];
  const auditLog = {
    recordWithin(_em: EntityManager, input: RecordAuditInput) {
      calls.push(input);
      return {} as never;
    },
  } as unknown as AuditPort;
  const write = (ipAddress?: string) =>
    recordAuditFromContext(auditLog, {} as EntityManager, {
      action: 'thing.update',
      objectType: 'thing',
      objectId: 't-1',
      stateAfter: { ok: true },
      ...(ipAddress === undefined ? {} : { ipAddress }),
    });
  return { calls, write };
}

const adminCtx: TenantContext = { mode: 'all', actor: { kind: 'admin', id: 'admin-1' } };
const customerCtx: TenantContext = {
  mode: 'single-org',
  organizationId: 'org-1',
  customerAccountId: 'cust-1',
  actor: { kind: 'customer', id: 'cust-1' },
};
const impersonationCtx: TenantContext = {
  ...customerCtx,
  impersonation: { realAdminUserId: 'admin-1', impersonatedCustomerAccountId: 'cust-1' },
};
const apiKeyCtx: TenantContext = {
  mode: 'single-org',
  organizationId: 'org-1',
  customerAccountId: 'cust-svc',
  actor: { kind: 'api_key', id: 'key-1' },
};

const request: RequestMeta = { ipAddress: '203.0.113.10', userAgent: 'agent-a', requestId: 'req_a' };

function inRequest(ctx: TenantContext, run: () => void): Promise<void> {
  return enterPlatformScope(ctx, async () => run(), {
    entryPoint: 'http',
    requestMeta: request,
    container: createRootContainer(),
  });
}

function network(entry: RecordAuditInput | undefined) {
  return {
    ipAddress: entry?.ipAddress ?? null,
    userAgent: entry?.userAgent ?? null,
    requestId: entry?.requestId ?? null,
  };
}

describe('recordAuditFromContext — network columns and request id (issue #2502)', () => {
  it('records the request id and drops the address for a customer acting for themselves', async () => {
    const h = harness();

    await inRequest(customerCtx, () => h.write('203.0.113.10'));

    expect(h.calls[0]?.actorCustomerAccountId).toBe('cust-1');
    expect(network(h.calls[0])).toEqual({ ipAddress: null, userAgent: null, requestId: 'req_a' });
  });

  it('keeps the address an administrator’s caller recorded', async () => {
    const h = harness();

    await inRequest(adminCtx, () => h.write('203.0.113.10'));

    expect(network(h.calls[0])).toEqual({ ipAddress: '203.0.113.10', userAgent: null, requestId: 'req_a' });
  });

  it('keeps the address for an administrator impersonating a customer', async () => {
    const h = harness();

    await inRequest(impersonationCtx, () => h.write('203.0.113.10'));

    expect(h.calls[0]?.actorAdminUserId).toBe('admin-1');
    expect(h.calls[0]?.impersonatedCustomerAccountId).toBe('cust-1');
    expect(network(h.calls[0])).toEqual({ ipAddress: '203.0.113.10', userAgent: null, requestId: 'req_a' });
  });

  it('keeps the address for an API key', async () => {
    const h = harness();

    await inRequest(apiKeyCtx, () => h.write('203.0.113.10'));

    expect(network(h.calls[0])).toEqual({ ipAddress: '203.0.113.10', userAgent: null, requestId: 'req_a' });
  });

  it('records the request id even when the caller passes no address', async () => {
    const h = harness();

    await inRequest(adminCtx, () => h.write());

    expect(h.calls[0]?.requestId).toBe('req_a');
  });

  it('records no request id outside a request', async () => {
    const h = harness();

    await runWithTenantContext(adminCtx, async () => h.write());

    expect(network(h.calls[0])).toEqual({ ipAddress: null, userAgent: null, requestId: null });
  });
});

describe('recordAuditFromContext — a system actor inside a request follows the session (issue #2502)', () => {
  it('drops the address for withSystemScope under a customer session', async () => {
    const h = harness();

    await enterPlatformScope(customerCtx, () => withSystemScope('issue 2502 test', async () => h.write('203.0.113.10')), {
      entryPoint: 'http',
      requestMeta: request,
      container: createRootContainer(),
    });

    expect(h.calls[0]?.actorAdminUserId).toBeNull();
    expect(network(h.calls[0])).toEqual({ ipAddress: null, userAgent: null, requestId: 'req_a' });
  });

  it('keeps the address for withSystemScope under an administrator session', async () => {
    const h = harness();

    await enterPlatformScope(adminCtx, () => withSystemScope('issue 2502 test', async () => h.write('203.0.113.10')), {
      entryPoint: 'http',
      requestMeta: request,
      container: createRootContainer(),
    });

    expect(network(h.calls[0])).toEqual({ ipAddress: '203.0.113.10', userAgent: null, requestId: 'req_a' });
  });
});
