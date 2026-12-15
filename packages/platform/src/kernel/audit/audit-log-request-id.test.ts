import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { AuditLogService } from '../../composition/index.js';
import { createRootContainer } from '../container.js';
import { enterPlatformScope } from '../scope.js';
import type { TenantContext } from '../../tenancy/tenant-context.js';

/**
 * Issue #2502 — every entry written in a request carries the request id
 * (`specs/conventions/audit-state.md` §7), including one a writer records
 * directly through `record` / `recordWithin` without naming it. A value the
 * caller passes is kept; outside a request there is none to default to.
 */
function harness() {
  const created: Array<Record<string, unknown>> = [];
  const em = {
    create: (_entity: unknown, data: Record<string, unknown>) => {
      created.push(data);
      return data;
    },
    persist: () => ({ flush: async () => undefined }),
  } as unknown as EntityManager;
  return { service: new AuditLogService(() => em), em, created };
}

const ctx: TenantContext = { mode: 'all', actor: { kind: 'admin', id: 'admin-1' } };
const entry = { action: 'thing.update', objectType: 'thing', objectId: 't-1' } as const;

function inRequest<T>(run: () => Promise<T>): Promise<T> {
  return enterPlatformScope(ctx, run, {
    entryPoint: 'http',
    requestMeta: { requestId: 'req_a', ipAddress: '203.0.113.10', userAgent: 'agent-a' },
    container: createRootContainer(),
  });
}

describe('AuditLogService — the request id defaults to the request in flight (issue #2502)', () => {
  it('stamps the request id on a `record` call that names none', async () => {
    const h = harness();

    await inRequest(() => h.service.record(entry));

    expect(h.created[0]?.['requestId']).toBe('req_a');
  });

  it('stamps the request id on a `recordWithin` call that names none', async () => {
    const h = harness();

    await inRequest(async () => h.service.recordWithin(h.em, entry));

    expect(h.created[0]?.['requestId']).toBe('req_a');
  });

  it('keeps an explicit request id, and an explicit null', async () => {
    const h = harness();

    await inRequest(async () => {
      h.service.recordWithin(h.em, { ...entry, requestId: 'explicit' });
      h.service.recordWithin(h.em, { ...entry, requestId: null });
    });

    expect(h.created.map((row) => row['requestId'])).toEqual(['explicit', null]);
  });

  it('does not take the IP or user agent from the request', async () => {
    const h = harness();

    await inRequest(() => h.service.record(entry));

    expect(h.created[0]).not.toHaveProperty('ipAddress');
    expect(h.created[0]).not.toHaveProperty('userAgent');
  });

  it('records no request id outside a request', async () => {
    const h = harness();

    await h.service.record(entry);

    expect(h.created[0]).not.toHaveProperty('requestId');
  });
});
