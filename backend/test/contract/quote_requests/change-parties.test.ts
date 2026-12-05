import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { quoteRequestSchema } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { ADMIN_COOKIES, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { ensureAdminWithRole } from '../../helpers/admin-search-fixtures.js';
import { deepStrict, disagreements } from '../../helpers/strict-schema.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { CustomerAccount } from '../../helpers/package-entities.js';

const ADMIN = { b2b_session: 'stub-admin-session' };
const QR = '/api/v1/admin/quote-requests';
const stamp = Date.now();
const NONE_ID = '00000000-0000-4000-8000-0000001940c1';
const NONE_SESSION = `stub-199-parties-none-${stamp}`;

/**
 * `specs/199-quote-request-parties/` T029 — the shapes of `PATCH /api/v1/admin/quote-requests/:id/parties`
 * (contracts/admin-api.md §3): the `200` reply is the published admin projection; the gate is
 * `rfqs:handle`, ahead of the body; the body is strict and names at least one party; each refusal
 * answers its status, code and `details.code`; with `quote_requests` off the route answers 503.
 */
describe('PATCH /api/v1/admin/quote-requests/:id/parties — shapes', () => {
  let h: BackendServerHandle;
  let colleague = '';

  async function draft() {
    const res = await h.app.inject({
      method: 'POST',
      url: QR,
      cookies: ADMIN,
      payload: {
        organizationId: TEST_ORGANIZATION_ID,
        customerAccountId: TEST_CUSTOMER_ID,
        items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 4 }],
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string; version: number } }).data;
  }
  const patch = (id: string, payload: unknown, cookies: Record<string, string> = ADMIN, headers: Record<string, string> = {}) =>
    h.app.inject({ method: 'PATCH', url: `${QR}/${id}/parties`, cookies, headers, payload: payload as Record<string, unknown> });
  const errorOf = (res: { json(): unknown }) => (res.json() as { error: { code: string; details?: { code?: string } } }).error;

  beforeAll(async () => {
    h = await setupBackendServer();
    await ensureAdminWithRole(h, NONE_ID, 'quote_parties_none', ['orders:read']);
    ADMIN_COOKIES[NONE_SESSION] = { adminUserId: NONE_ID };
    const em = h.em();
    const created = em.create(CustomerAccount, {
      organizationId: TEST_ORGANIZATION_ID,
      email: `199-parties-colleague-${stamp}@change-parties.example`,
      passwordHash: 'x',
      firstName: '199',
      lastName: 'Colleague',
    });
    await em.persist(created).flush();
    colleague = created.id;
  }, 120_000);

  afterAll(async () => {
    delete ADMIN_COOKIES[NONE_SESSION];
    await teardownBackendServer(h);
  });

  it('200: the admin projection, strictly as published, with the new contact and a new ETag', async () => {
    const { id, version } = await draft();
    const res = await patch(id, { customerAccountId: colleague }, ADMIN, { 'if-match': `"${version}"` });
    expect(res.statusCode, res.body).toBe(200);
    const data = (res.json() as { data: { customerAccountId: string; version: number } }).data;
    expect(disagreements(deepStrict(quoteRequestSchema), data)).toEqual([]);
    expect(data.customerAccountId).toBe(colleague);
    expect(res.headers['etag']).toBe(`"${data.version}"`);
    expect(data.version).toBe(version + 1);
  });

  it('401 without a session and 403 without rfqs:handle, ahead of the body', async () => {
    const { id } = await draft();
    expect((await patch(id, { nonsense: true }, {})).statusCode).toBe(401);
    expect((await patch(id, { nonsense: true }, { b2b_session: NONE_SESSION })).statusCode).toBe(403);
  });

  it('400 VALIDATION_FAILED for an empty body, an unknown key or a malformed id', async () => {
    const { id } = await draft();
    for (const body of [{}, { notify: true }, { customerAccountId: 'not-a-uuid' }]) {
      const res = await patch(id, body);
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
      expect(errorOf(res).code).toBe('VALIDATION_FAILED');
    }
  });

  it('404 NOT_FOUND for an unknown or malformed quote id', async () => {
    for (const id of ['00000000-0000-4000-8000-0000001940ff', 'not-a-uuid']) {
      const res = await patch(id, { customerAccountId: colleague });
      expect(res.statusCode).toBe(404);
      expect(errorOf(res).code).toBe('NOT_FOUND');
    }
  });

  it('404 NOT_FOUND for an unknown branch', async () => {
    const { id } = await draft();
    const res = await patch(id, { organizationId: '00000000-0000-4000-8000-0000001940fe' });
    expect(res.statusCode, res.body).toBe(404);
    expect(errorOf(res).code).toBe('NOT_FOUND');
  });

  it('409 VERSION_CONFLICT for a stale If-Match', async () => {
    const { id, version } = await draft();
    const res = await patch(id, { customerAccountId: colleague }, ADMIN, { 'if-match': `"${version + 3}"` });
    expect(res.statusCode).toBe(409);
    expect(errorOf(res).code).toBe('VERSION_CONFLICT');
  });

  it('409 RFQ_PARTY_CHANGE_NOT_ALLOWED with details.code, and 409 RFQ_SHARE_CUSTOMER_UNAVAILABLE with details.code', async () => {
    const { id } = await draft();
    const canceled = await h.app.inject({ method: 'POST', url: `${QR}/${id}/cancel`, cookies: ADMIN, payload: { reason: 'x' } });
    expect(canceled.statusCode, canceled.body).toBe(200);
    const status = await patch(id, { customerAccountId: colleague });
    expect(status.statusCode, status.body).toBe(409);
    expect(errorOf(status)).toMatchObject({ code: 'RFQ_PARTY_CHANGE_NOT_ALLOWED', details: { code: 'status' } });

    const fresh = await draft();
    const unknown = await patch(fresh.id, { customerAccountId: '00000000-0000-4000-8000-0000001940fd' });
    expect(unknown.statusCode, unknown.body).toBe(409);
    expect(errorOf(unknown)).toMatchObject({ code: 'RFQ_SHARE_CUSTOMER_UNAVAILABLE', details: { code: 'not_member' } });
  });

  it('422 RFQ_PAYER_NOT_CANDIDATE with details.code for a payer that is no candidate', async () => {
    const { id } = await draft();
    const res = await patch(id, { payerOrganizationId: '00000000-0000-4000-8000-0000001940fc' });
    expect(res.statusCode, res.body).toBe(422);
    expect(errorOf(res)).toMatchObject({ code: 'RFQ_PAYER_NOT_CANDIDATE', details: { code: 'not_candidate' } });
  });

  it('answers 503 MODULE_DISABLED while quote_requests is off', async () => {
    const { id } = await draft();
    await withModuleOff('quote_requests', 'deactivated', async () => {
      const res = await patch(id, { customerAccountId: colleague });
      expect(res.statusCode, res.body).toBe(503);
      expect(errorOf(res).code).toBe('MODULE_DISABLED');
    });
  });
});
