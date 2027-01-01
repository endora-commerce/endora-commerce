import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { registerRequestScopeHook, systemTenantContext } from '@endora-commerce/platform/composition';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import type { TenantContext } from '@endora-commerce/platform/tenancy';
import { fakeNip } from '../../helpers/fake-registry-clients.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #2574 — an entry written in a request that identifies nobody leaves
 * `ipAddress` and `userAgent` empty unless a composed module declares its
 * object type to keep them (`admin_users` declares `admin_user`).
 * `specs/conventions/audit-state.md` §7, D-306 as extended. Over a real
 * database, on the bus the harness composes as the production root does.
 *
 * The storefront flows go through their own routes: `organization.register`,
 * then `organization.email_verified` with the `customer_account.email_verified`
 * it runs as a child. The keep-list cases have no anonymous route that writes
 * through the bus today, so they run the composed bus behind the platform's
 * own request-scope hook on an app of their own.
 */
describe('anonymous request — network columns of the audit entry [real DB] (issue #2574)', () => {
  let h: BackendServerHandle;
  let probeApp: FastifyInstance;
  const stamp = Date.now().toString().slice(-8);
  const ADDRESS = '203.0.113.75';
  const AGENT = 'issue-2574-agent/1.0';

  beforeAll(async () => {
    h = await setupBackendServer();
    const bus = h.container.resolve<CommandBus>('commandBus');
    probeApp = Fastify({ requestIdHeader: 'x-request-id' });
    probeApp.addHook('onRequest', (request, _reply, done) => {
      if (request.headers['x-test-actor'] === 'unbound-key') {
        (request as unknown as { actor: unknown }).actor = { kind: 'api_key', apiKeyId: 'key-2574', organizationId: null };
      }
      done();
    });
    await registerRequestScopeHook(probeApp, {
      buildTenantContext: async (request: FastifyRequest): Promise<TenantContext> => {
        const actor = (request as unknown as { actor?: { kind: string } }).actor;
        return systemTenantContext(`actor:${actor?.kind ?? 'none'}`);
      },
    });
    probeApp.post('/probe/:objectType/:objectId', async (request) => {
      const { objectType, objectId } = request.params as { objectType: string; objectId: string };
      const probe: Command<void> = {
        action: 'audit_network.probe',
        objectType,
        objectId,
        async run() {
          return { result: undefined, after: { ok: true } };
        },
      };
      await bus.run(probe);
      return { ok: true };
    });
    await probeApp.ready();
  });

  afterAll(async () => {
    await probeApp?.close();
    await teardownBackendServer(h);
  });

  const headersFor = (requestId: string) => ({ 'x-request-id': requestId, 'user-agent': AGENT });

  async function entryOf(action: string, objectId: string): Promise<AuditLogEntry> {
    const entries = await h.em().fork().find(AuditLogEntry, { action, objectId });
    expect(entries, `${action} ${objectId}`).toHaveLength(1);
    return entries[0]!;
  }

  const columns = (entry: AuditLogEntry) => ({
    ipAddress: entry.ipAddress ?? null,
    userAgent: entry.userAgent ?? null,
    requestId: entry.requestId ?? null,
  });

  it('records neither column on organization.register, organization.email_verified and the nested customer_account.email_verified', async () => {
    const email = `anon-2574-${stamp}@example.test`;
    const register = await h.app.inject({
      method: 'POST',
      url: '/api/v1/organizations/register',
      remoteAddress: ADDRESS,
      headers: headersFor(`req-2574-register-${stamp}`),
      payload: {
        organization: {
          name: `Anonymous columns ${stamp}`,
          taxId: fakeNip(Number(stamp), '1'),
          registeredAddress: { street: 'ul. Sieciowa 1', city: 'Warszawa', postalCode: '00-001', country: 'PL' },
        },
        firstUser: { email, password: 'a-very-strong-password-2574!', firstName: 'Anna', lastName: 'Nowak' },
        acceptedTermsVersion: '1.0.0',
      },
    });
    expect(register.statusCode, register.body).toBe(202);
    const { token } = (await h.app.inject({ method: 'GET', url: '/api/v1/_test/latest-verification-token' })).json() as {
      token: string;
    };

    const verify = await h.app.inject({
      method: 'POST',
      url: '/api/v1/auth/email-verification/verify',
      remoteAddress: ADDRESS,
      headers: headersFor(`req-2574-verify-${stamp}`),
      payload: { token },
    });
    expect(verify.statusCode, verify.body).toBe(200);
    const { organizationId, customerAccountId } = (
      verify.json() as { data: { organizationId: string; customerAccountId: string } }
    ).data;

    expect(columns(await entryOf('organization.register', organizationId))).toEqual({
      ipAddress: null,
      userAgent: null,
      requestId: `req-2574-register-${stamp}`,
    });
    expect(columns(await entryOf('organization.email_verified', organizationId))).toEqual({
      ipAddress: null,
      userAgent: null,
      requestId: `req-2574-verify-${stamp}`,
    });
    expect(columns(await entryOf('customer_account.email_verified', customerAccountId))).toEqual({
      ipAddress: null,
      userAgent: null,
      requestId: `req-2574-verify-${stamp}`,
    });
    // Every other entry either request wrote — the registration's children
    // included — records neither column either.
    const all = await h
      .em()
      .fork()
      .find(AuditLogEntry, { requestId: { $in: [`req-2574-register-${stamp}`, `req-2574-verify-${stamp}`] } });
    expect(all.length).toBeGreaterThanOrEqual(3);
    for (const entry of all) expect({ action: entry.action, ip: entry.ipAddress ?? null, ua: entry.userAgent ?? null }).toEqual({ action: entry.action, ip: null, ua: null });
  });

  async function probe(objectType: string, objectId: string, actor?: string): Promise<AuditLogEntry> {
    const res = await probeApp.inject({
      method: 'POST',
      url: `/probe/${objectType}/${objectId}`,
      remoteAddress: ADDRESS,
      headers: { ...headersFor(`req-2574-${objectId}`), ...(actor === undefined ? {} : { 'x-test-actor': actor }) },
    });
    expect(res.statusCode, res.body).toBe(200);
    return entryOf('audit_network.probe', objectId);
  }

  it('keeps both columns on an admin_user entry, the object type admin_users declares', async () => {
    const objectId = `admin-user-${stamp}`;
    expect(columns(await probe('admin_user', objectId))).toEqual({
      ipAddress: ADDRESS,
      userAgent: AGENT,
      requestId: `req-2574-${objectId}`,
    });
  });

  it('records neither column on an object type no module declares, a global one included', async () => {
    const objectId = `undeclared-${stamp}`;
    expect(columns(await probe('catalog_attribute', objectId))).toEqual({
      ipAddress: null,
      userAgent: null,
      requestId: `req-2574-${objectId}`,
    });
  });

  // Regression guard: passes before the change. An unbound API key carries a
  // session, so it is not a request that identifies nobody.
  it('keeps both columns for an unbound API key on an undeclared object type, as before', async () => {
    const objectId = `unbound-key-${stamp}`;
    expect(columns(await probe('catalog_attribute', objectId, 'unbound-key'))).toEqual({
      ipAddress: ADDRESS,
      userAgent: AGENT,
      requestId: `req-2574-${objectId}`,
    });
  });
});
