import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { registerRequestScopeHook, systemTenantContext } from '@endora-commerce/platform/composition';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { attachEscapeHatchAuditWriter } from '@endora-commerce/platform/lifecycle';
import type { TenantContext } from '@endora-commerce/platform/tenancy';
import { withOrgScope, withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { TEST_ADMIN_ID, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';

/**
 * Issue #2575 — an escape-hatch row follows the network-column rule of every
 * other audit writer (`specs/conventions/audit-state.md` §7): a widening made
 * for a request that identifies nobody, or for a customer session, leaves
 * `ipAddress` and `userAgent` empty and keeps the request id; an
 * administrator's keeps both. Both row kinds are held — `organization` for a
 * widening pinned to one Organization, `tenant_scope` for a system one.
 *
 * **Against the real writer and a real database.** The shared test server
 * composes without `composeApp`, so it attaches no escape-hatch audit writer;
 * this file attaches the production one (`attachEscapeHatchAuditWriter`, what
 * `composeApp` calls) and reads `audit_log_entries`. The requests go through
 * the platform's own request-scope hook on an app of their own, so what is held
 * is the seam the writer reads.
 */
describe('escape-hatch rows — network columns follow the request [real DB] (issue #2575)', () => {
  let h: BackendServerHandle;
  let writer: ReturnType<typeof attachEscapeHatchAuditWriter>;
  let app: FastifyInstance;
  const stamp = Date.now().toString().slice(-8);
  const ADDRESS = '203.0.113.77';
  const AGENT = 'issue-2575-agent/1.0';

  beforeAll(async () => {
    h = await setupBackendServer();
    writer = attachEscapeHatchAuditWriter({
      em: () => h.orm.em.fork() as EntityManager,
      // Never on a timer here: every case flushes by hand.
      flushIntervalMs: 3_600_000,
      log: () => undefined,
    });
    app = Fastify({ requestIdHeader: 'x-request-id' });
    app.addHook('onRequest', (request, _reply, done) => {
      const kind = request.headers['x-test-actor'];
      if (kind === 'customer') {
        (request as unknown as { actor: unknown }).actor = {
          kind: 'customer',
          customerAccountId: TEST_CUSTOMER_ID,
          organizationId: TEST_ORGANIZATION_ID,
        };
      } else if (kind === 'admin') {
        (request as unknown as { actor: unknown }).actor = { kind: 'admin', adminUserId: TEST_ADMIN_ID };
      }
      done();
    });
    await registerRequestScopeHook(app, {
      buildTenantContext: async (request: FastifyRequest): Promise<TenantContext> => {
        const actor = (request as unknown as { actor?: { kind: string } }).actor;
        if (actor?.kind === 'customer') {
          return {
            mode: 'single-org',
            organizationId: TEST_ORGANIZATION_ID,
            customerAccountId: TEST_CUSTOMER_ID,
            actor: { kind: 'customer', id: TEST_CUSTOMER_ID },
          };
        }
        if (actor?.kind === 'admin') return { mode: 'all', actor: { kind: 'admin', id: TEST_ADMIN_ID } };
        return systemTenantContext(`actor:${actor?.kind ?? 'none'}`);
      },
    });
    // The reason carries the request id, so each case is a row of its own.
    app.post('/widen/system/:tag', async (request) => {
      const { tag } = request.params as { tag: string };
      await withSystemScope(`issue 2575 probe ${tag}`, async () => 1);
      return { ok: true };
    });
    app.post('/widen/organization/:tag', async (request) => {
      const { tag } = request.params as { tag: string };
      await withOrgScope(TEST_ORGANIZATION_ID, `issue 2575 probe ${tag}`, async () => 1);
      return { ok: true };
    });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await writer?.detach();
    await teardownBackendServer(h);
  });

  async function widen(rowKind: 'system' | 'organization', actor?: 'customer' | 'admin'): Promise<AuditLogEntry> {
    const tag = `${rowKind}-${actor ?? 'anonymous'}-${stamp}`;
    const res = await app.inject({
      method: 'POST',
      url: `/widen/${rowKind}/${tag}`,
      remoteAddress: ADDRESS,
      headers: {
        'user-agent': AGENT,
        'x-request-id': `req-2575-${tag}`,
        ...(actor === undefined ? {} : { 'x-test-actor': actor }),
      },
    });
    expect(res.statusCode, res.body).toBe(200);
    await writer.flush();
    expect(writer.pendingCount, 'the audit writer could not persist its records').toBe(0);
    const rows = await h.em().fork().find(AuditLogEntry, { action: 'tenant.escape_hatch', requestId: `req-2575-${tag}` });
    expect(rows, tag).toHaveLength(1);
    const row = rows[0]!;
    expect(row.objectType).toBe(rowKind === 'system' ? 'tenant_scope' : 'organization');
    return row;
  }

  const columns = (row: AuditLogEntry) => ({
    ipAddress: row.ipAddress ?? null,
    userAgent: row.userAgent ?? null,
  });

  for (const rowKind of ['system', 'organization'] as const) {
    const objectType = rowKind === 'system' ? 'tenant_scope' : 'organization';

    it(`records neither column on the ${objectType} row for a request that identifies nobody`, async () => {
      expect(columns(await widen(rowKind))).toEqual({ ipAddress: null, userAgent: null });
    });

    it(`records neither column on the ${objectType} row for a customer session`, async () => {
      expect(columns(await widen(rowKind, 'customer'))).toEqual({ ipAddress: null, userAgent: null });
    });

    // Regression guard: passes before the change.
    it(`keeps both columns on the ${objectType} row for an administrator's session`, async () => {
      const row = await widen(rowKind, 'admin');
      expect(row.actorAdminUserId ?? null).toBe(TEST_ADMIN_ID);
      expect(columns(row)).toEqual({ ipAddress: ADDRESS, userAgent: AGENT });
    });
  }
});
