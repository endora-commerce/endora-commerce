import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { ADMIN_COOKIES, TEST_ADMIN_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { ensureAdminWithRole } from '../../helpers/admin-search-fixtures.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';

/**
 * Issue #3238 — `rfqs:read` reads quote requests; `rfqs:handle` keeps every write.
 *
 * Three custom roles: one holding `rfqs:read` alone, one holding `rfqs:handle`
 * alone, and one holding neither. Each reading `GET` answers the read-only role
 * exactly as it answers the handler — whatever the quote's visibility makes of
 * either — and refuses the role holding neither. The PDF `GET`, which may
 * remember a template on the way, and every write stay refused to the read-only
 * role, before their input is validated.
 */
describe('quote requests — the read-only role (issue #3238)', () => {
  let h: BackendServerHandle;
  const stamp = randomUUID().slice(0, 8);
  const READ = { b2b_session: `stub-3238-read-${stamp}` };
  const HANDLE = { b2b_session: `stub-3238-handle-${stamp}` };
  const NONE = { b2b_session: `stub-3238-none-${stamp}` };
  const QR = '/api/v1/admin/quote-requests';
  let quoteId = '';

  beforeAll(async () => {
    h = await setupBackendServer();
    const roles: Array<[Record<string, string>, string, string[]]> = [
      [READ, `rfq_3238_read_${stamp}`, ['rfqs:read']],
      [HANDLE, `rfq_3238_handle_${stamp}`, ['rfqs:handle']],
      [NONE, `rfq_3238_none_${stamp}`, ['orders:read']],
    ];
    for (const [cookies, roleCode, permissions] of roles) {
      const adminUserId = randomUUID();
      await ensureAdminWithRole(h, adminUserId, roleCode, permissions);
      ADMIN_COOKIES[cookies['b2b_session']!] = { adminUserId };
    }
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/quote-requests',
      cookies: { b2b_session: 'stub-customer-session' },
      payload: { items: [{ productId: SEED_PRODUCT_101_ID, quantity: 2 }] },
    });
    expect(created.statusCode, created.body).toBe(201);
    quoteId = (created.json() as { data: { id: string } }).data.id;
  });

  afterAll(async () => {
    for (const cookies of [READ, HANDLE, NONE]) delete ADMIN_COOKIES[cookies['b2b_session']!];
    await teardownBackendServer(h);
  });

  const get = (url: string, cookies: Record<string, string>) => h.app.inject({ method: 'GET', url, cookies });

  it('lists quote requests for the read-only role and refuses a role holding neither code', async () => {
    const read = await get(QR, READ);
    expect(read.statusCode, read.body).toBe(200);
    expect((await get(QR, NONE)).statusCode).toBe(403);
  });

  it('answers every reading GET to the read-only role as it answers the handler', async () => {
    const reads = [
      `${QR}/custom-field-filters`,
      `${QR}?page=1&pageSize=25`,
      `${QR}/${quoteId}`,
      `${QR}/${quoteId}/derivation-draft`,
      `${QR}/${quoteId}/line-catalog`,
      `${QR}/${quoteId}/history`,
      `${QR}/list-views`,
      `${QR}/${quoteId}/document-templates`,
      `/api/v1/admin/sales-reps/${TEST_ADMIN_ID}/organizations`,
    ];
    for (const url of reads) {
      const read = await get(url, READ);
      const handle = await get(url, HANDLE);
      expect(read.statusCode, `${url}: ${read.body}`).not.toBe(403);
      expect(read.statusCode, url).toBe(handle.statusCode);
      expect((await get(url, NONE)).statusCode, url).toBe(403);
    }
  });

  it('refuses the create screen\'s GETs to the read-only role and answers them to the handler', async () => {
    const createScreen = [
      `${QR}/create-defaults`,
      `${QR}/party-candidates?organizationId=${TEST_ORGANIZATION_ID}`,
      `${QR}/branch-search?q=a`,
    ];
    for (const url of createScreen) {
      const read = await get(url, READ);
      expect(read.statusCode, `${url}: ${read.body}`).toBe(403);
      const handle = await get(url, HANDLE);
      expect(handle.statusCode, `${url}: ${handle.body}`).not.toBe(403);
    }
  });

  it('refuses the PDF GET and every write to the read-only role, ahead of validation', async () => {
    const id = quoteId;
    const refused: Array<['GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', string]> = [
      ['GET', `${QR}/${id}/pdf?templateId=nope`],
      ['POST', QR],
      ['PATCH', `${QR}/${id}`],
      ['POST', `${QR}/${id}/share`],
      ['PATCH', `${QR}/${id}/parties`],
      ['PUT', `${QR}/${id}/base-quote-choice`],
      ['POST', `${QR}/${id}/approve`],
      ['POST', `${QR}/${id}/prepare-customer-basket`],
      ['POST', `${QR}/${id}/cancel`],
      ['POST', `${QR}/${id}/assign`],
      ['POST', `${QR}/line-catalog`],
      ['POST', `${QR}/accessory-suggestions`],
      ['POST', `${QR}/list-views`],
      ['PATCH', `${QR}/list-views/${randomUUID()}`],
      ['DELETE', `${QR}/list-views/${randomUUID()}`],
      ['PUT', `${QR}/${id}/document-template`],
      ['POST', `${QR}/${id}/pdf/send`],
    ];
    for (const [method, url] of refused) {
      const res = await h.app.inject({ method, url, cookies: READ, payload: { nonsense: true } });
      expect(res.statusCode, `${method} ${url}: ${res.body}`).toBe(403);
    }
  });
});
