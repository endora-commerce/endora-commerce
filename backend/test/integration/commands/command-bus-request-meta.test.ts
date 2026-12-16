import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { withSystemScope, type TenantContext } from '@endora-commerce/platform/tenancy';
import { enterPlatformScope } from '../../../src/kernel/scope.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * Issue #997 — an audit entry written through the Command Bus during an admin
 * request carries that request's client IP, user agent and request id, the same
 * three fields a direct `auditLogService.record` call takes from the request
 * (`request.ip`, the `user-agent` header, `request.id`).
 *
 * `PATCH /admin/catalog/products/:id` writes through `CommandBus.run`
 * (`product.update`), on the bus the harness composes exactly as the production
 * root does. The outside-a-request cases are unit-tested beside the bus
 * (`packages/platform/src/commands/command-bus-request-meta.test.ts`).
 */
describe('Command Bus audit entry — request metadata [real DB] (issue #997)', () => {
  let h: BackendServerHandle;
  const adminCookie = { b2b_session: 'stub-admin-session' };

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it("stamps the admin request's IP, user agent and request id on the bus-written entry", async () => {
    const create = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/products',
      payload: {
        sku: 'CMDBUS-META-997',
        type: 'simple',
        name: 'Request meta product',
        description: 'desc',
        categoryIds: [],
        attributeValues: {},
        visibility: 'public',
      },
      cookies: adminCookie,
    });
    expect(create.statusCode).toBe(201);
    const id = (create.json() as { data: { id: string } }).data.id;

    const requestId = `req-997-${id}`;
    const res = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/catalog/products/${id}`,
      payload: { name: 'Request meta product renamed' },
      cookies: adminCookie,
      remoteAddress: '203.0.113.97',
      headers: { 'x-request-id': requestId, 'user-agent': 'issue-997-agent/1.0' },
    });
    expect(res.statusCode).toBe(200);

    const entries = await h.em().find(AuditLogEntry, { action: 'product.update', objectId: id });
    expect(entries).toHaveLength(1);
    expect({
      ipAddress: entries[0]!.ipAddress,
      userAgent: entries[0]!.userAgent,
      requestId: entries[0]!.requestId,
    }).toEqual({
      ipAddress: '203.0.113.97',
      userAgent: 'issue-997-agent/1.0',
      requestId,
    });
  });
  /**
   * Issue #2502, rule (b) — a Command run under `withSystemScope` has a system
   * actor; inside a request it follows the request's session. Run on the
   * composed bus inside a request scope, as the request-scope hook opens one.
   */
  async function systemRunIn(session: TenantContext, objectId: string): Promise<AuditLogEntry> {
    const bus = (h.container.cradle as unknown as { commandBus: CommandBus }).commandBus;
    const probe: Command<void> = {
      action: 'audit_network.probe',
      objectType: 'audit_network_probe',
      objectId,
      async run() {
        return { result: undefined, after: { ok: true } };
      },
    };
    await enterPlatformScope(session, () => withSystemScope('issue 2502 probe', () => bus.run(probe)), {
      requestMeta: { requestId: `req-2502-${objectId}`, ipAddress: '203.0.113.98', userAgent: 'issue-2502-agent/1.0' },
      container: h.container,
    });
    const entries = await h.em().fork().find(AuditLogEntry, { action: 'audit_network.probe', objectId });
    expect(entries).toHaveLength(1);
    return entries[0]!;
  }

  it('records no IP or user agent for a system-actor entry inside a customer session', async () => {
    const objectId = `customer-${Date.now()}`;
    const entry = await systemRunIn(
      {
        mode: 'single-org',
        organizationId: '00000000-0000-4000-8000-000000002502',
        customerAccountId: '00000000-0000-4000-8000-000000002503',
        actor: { kind: 'customer', id: '00000000-0000-4000-8000-000000002503' },
      },
      objectId,
    );
    expect({ ipAddress: entry.ipAddress ?? null, userAgent: entry.userAgent ?? null, requestId: entry.requestId }).toEqual({
      ipAddress: null,
      userAgent: null,
      requestId: `req-2502-${objectId}`,
    });
  });

  it('keeps the IP and user agent for a system-actor entry inside an administrator session', async () => {
    const objectId = `admin-${Date.now()}`;
    const entry = await systemRunIn({ mode: 'all', actor: { kind: 'admin', id: '00000000-0000-4000-8000-000000002504' } }, objectId);
    expect({ ipAddress: entry.ipAddress, userAgent: entry.userAgent, requestId: entry.requestId }).toEqual({
      ipAddress: '203.0.113.98',
      userAgent: 'issue-2502-agent/1.0',
      requestId: `req-2502-${objectId}`,
    });
  });
});
