import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { CUSTOMER_COOKIES } from '../../helpers/test-actors.js';
import { makeAddress, makeOrganization } from '../related_payers/fixtures.js';

const ADMIN = { b2b_session: 'stub-admin-session' };
const QR = '/api/v1/admin/quote-requests';

/**
 * `specs/199-quote-request-parties/` T025 (research R-03, R3-R4; US1-13, US1-16, US1-18) — the
 * operator's first response to a customer's request (`modify` or `approve`) checks the payer
 * against the branch's candidates now and fixes it; a later response does not check again.
 *
 * - US1-13: the preset (the head office) is fixed by the first response.
 * - US1-16: a stored payer whose link was revoked refuses the first response `stale`.
 * - US1-18: with two links the payer is empty, and the first response is refused
 *   `RFQ_PAYER_REQUIRED` until one is picked (a column write here; the fill is Phase 7, T028).
 */
describe('The first response fixes the payer (199)', () => {
  let h: BackendServerHandle;
  let head = '';
  const cookies: string[] = [];

  const sql = <T>(query: string, params: unknown[] = []) => h.em().getConnection().execute<T[]>(query, params);
  const errorOf = (res: { json(): unknown }) => (res.json() as { error: { code: string; details?: { code?: string } } }).error;
  const state = async (id: string) =>
    (
      await sql<{ payer_organization_id: string | null; payer_fixed_at: Date | null; version: number }>(
        `select "payer_organization_id", "payer_fixed_at", "version" from "quote_requests" where "id" = ?`,
        [id],
      )
    )[0]!;
  const respond = (id: string, note: string) =>
    h.app.inject({ method: 'PATCH', url: `${QR}/${id}`, cookies: ADMIN, payload: { headerNote: note } });

  /** A branch below the head office and a customer request one of its members submitted. */
  async function submitted(label: string, links = 0): Promise<{ branchId: string; quoteId: string; linkIds: string[]; payerIds: string[] }> {
    const branchId = await makeOrganization(h.em(), `199 first response ${label}`);
    await withSystemScope('199 first response: a branch below the head office', () =>
      sql(`update "organizations" set "parent_id" = ?, "path" = ? where "id" = ?`, [head, `/${head}/${branchId}/`, branchId]),
    );
    const linkIds: string[] = [];
    const payerIds: string[] = [];
    for (let n = 0; n < links; n += 1) {
      const payerId = await makeOrganization(h.em(), `199 first response payer ${n}`);
      await makeAddress(h.em(), payerId, 'billing');
      const link = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/organizations/${branchId}/related-payers`,
        cookies: ADMIN,
        payload: { payerOrganizationId: payerId },
      });
      expect(link.statusCode, link.body).toBe(201);
      linkIds.push((link.json() as { data: { id: string } }).data.id);
      payerIds.push(payerId);
    }
    const em = h.em();
    const account = em.create(CustomerAccount, {
      organizationId: branchId,
      email: `199-first-${label}-${randomUUID().slice(0, 8)}@first-response.example`,
      passwordHash: 'x',
      firstName: '199',
      lastName: label,
    });
    await em.persist(account).flush();
    const cookie = `stub-199-first-${account.id.slice(0, 8)}`;
    CUSTOMER_COOKIES[cookie] = { customerAccountId: account.id, organizationId: branchId };
    cookies.push(cookie);
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/quote-requests',
      cookies: { b2b_session: cookie },
      payload: { items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1 }] },
    });
    expect(res.statusCode, res.body).toBe(201);
    return { branchId, quoteId: (res.json() as { data: { id: string } }).data.id, linkIds, payerIds };
  }

  const setRelatedPayers = async (value: boolean) => {
    const res = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/settings/related_payers.enabled/value',
      cookies: ADMIN,
      payload: { scope: 'all', value },
    });
    expect(res.statusCode, res.body).toBe(200);
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    head = await makeOrganization(h.em(), '199 first response head');
    await setRelatedPayers(true);
  }, 180_000);

  afterAll(async () => {
    await setRelatedPayers(false);
    for (const cookie of cookies) delete CUSTOMER_COOKIES[cookie];
    await teardownBackendServer(h);
  });

  it('the first response fixes the preset payer; a later one does not check again (US1-13, R3-R4)', async () => {
    const { quoteId, branchId } = await submitted('13');
    expect(await state(quoteId)).toMatchObject({ payer_organization_id: branchId, payer_fixed_at: null });

    const first = await respond(quoteId, 'first');
    expect(first.statusCode, first.body).toBe(200);
    const fixedAt = (await state(quoteId)).payer_fixed_at;
    expect(fixedAt).not.toBeNull();

    // A fixed payer is never checked again, even one no candidate any more.
    await sql(`update "quote_requests" set "payer_organization_id" = ? where "id" = ?`, [randomUUID(), quoteId]);
    const second = await respond(quoteId, 'second');
    expect(second.statusCode, second.body).toBe(200);
    expect((await state(quoteId)).payer_fixed_at).toEqual(fixedAt);
  });

  it('a stored payer whose link was revoked refuses the first response stale, writing nothing (US1-16)', async () => {
    const { quoteId, branchId, linkIds, payerIds } = await submitted('16', 1);
    expect((await state(quoteId)).payer_organization_id).toBe(payerIds[0]);
    const revoked = await h.app.inject({ method: 'POST', url: `/api/v1/admin/related-payers/links/${linkIds[0]}/revoke`, cookies: ADMIN, payload: {} });
    expect(revoked.statusCode, revoked.body).toBe(200);

    const before = await state(quoteId);
    const refused = await respond(quoteId, 'refused');
    expect(refused.statusCode, refused.body).toBe(422);
    expect(errorOf(refused)).toMatchObject({ code: 'RFQ_PAYER_NOT_CANDIDATE', details: { code: 'stale' } });
    expect(await state(quoteId)).toEqual(before);

    // The operator picks the payer again through `change_parties`: the stored one is no candidate any more.
    const picked = await h.app.inject({ method: 'PATCH', url: `/api/v1/admin/quote-requests/${quoteId}/parties`, cookies: ADMIN, payload: { payerOrganizationId: branchId } });
    expect(picked.statusCode, picked.body).toBe(200);
    expect((await respond(quoteId, 'picked again')).statusCode).toBe(200);
    expect((await state(quoteId)).payer_fixed_at).not.toBeNull();
  });

  it('two links: the payer is empty and the first response is refused until one is picked (US1-18)', async () => {
    const { quoteId, payerIds } = await submitted('18', 2);
    expect((await state(quoteId)).payer_organization_id).toBeNull();

    // `approve` runs the same check after its unpriced-line refusal (unit-tested in
    // quote-request-admin-commands.test.ts); this unpriced request would answer that first.
    const res = await respond(quoteId, 'refused');
    expect(res.statusCode, res.body).toBe(422);
    expect(errorOf(res).code).toBe('RFQ_PAYER_REQUIRED');
    expect((await state(quoteId)).payer_fixed_at).toBeNull();

    // The operator fills the empty payer through `change_parties`.
    const picked = await h.app.inject({ method: 'PATCH', url: `/api/v1/admin/quote-requests/${quoteId}/parties`, cookies: ADMIN, payload: { payerOrganizationId: payerIds[1] } });
    expect(picked.statusCode, picked.body).toBe(200);
    expect((await respond(quoteId, 'picked')).statusCode).toBe(200);
    expect(await state(quoteId)).toMatchObject({ payer_organization_id: payerIds[1] });
    expect((await state(quoteId)).payer_fixed_at).not.toBeNull();
  });
});
