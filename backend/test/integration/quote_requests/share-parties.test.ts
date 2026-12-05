import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { makeAddress, makeOrganization } from '../related_payers/fixtures.js';

const ADMIN = { b2b_session: 'stub-admin-session' };
const QR = '/api/v1/admin/quote-requests';

/**
 * `specs/199-quote-request-parties/` T024 (research R-03, R-05; FR-004b, FR-011, FR-014) — the
 * share checks the payer and the contact against the quote's branch and the root of its tree,
 * and fixes the payer.
 *
 * - US1-5a: the share to a head-office contact holding roll-up goes through, and records their
 *   `prepared` (T030).
 * - US1-5b: one without roll-up, an inactive or a blocked one is refused with the reason; the
 *   quote stays a draft and nobody is told.
 * - US1-12: a draft whose payer link was revoked is refused `stale` until the payer is picked
 *   again (the pick is a column write here; `change_parties` is covered in `change-parties.test.ts`).
 * - US1-27: with `related_payers` off, a formerly linked payer is no candidate: refused `stale`.
 */
describe('Share with customer — the parties (199)', () => {
  let h: BackendServerHandle;
  const ids = { head: '', headRollup: '', headPlain: '' };

  const sql = <T>(query: string, params: unknown[] = []) => h.em().getConnection().execute<T[]>(query, params);
  const share = (id: string) => h.app.inject({ method: 'POST', url: `${QR}/${id}/share`, cookies: ADMIN });
  const errorOf = (res: { json(): unknown }) => (res.json() as { error: { code: string; details?: { code?: string } } }).error;
  const state = async (id: string) =>
    (
      await sql<{ shared_with_customer: boolean; payer_fixed_at: Date | null; payer_organization_id: string | null }>(
        `select "shared_with_customer", "payer_fixed_at", "payer_organization_id" from "quote_requests" where "id" = ?`,
        [id],
      )
    )[0]!;
  const prepared = async (id: string) =>
    sql<{ recipient_id: string }>(
      `select distinct "recipient_id" from "quote_request_notifications" where "quote_request_id" = ? and "change" = 'prepared' and "recipient_kind" = 'customer'`,
      [id],
    );

  async function account(organizationId: string, label: string, extra: Record<string, unknown> = {}): Promise<string> {
    const em = h.em();
    const created = em.create(CustomerAccount, {
      organizationId,
      email: `199-share-${label}-${randomUUID().slice(0, 8)}@share-parties.example`,
      passwordHash: 'x',
      firstName: '199',
      lastName: label,
      ...extra,
    });
    await em.persist(created).flush();
    return created.id;
  }

  /** A branch below the head office with one member, fresh per case (the payer link cache). */
  async function branch(label: string): Promise<{ id: string; accountId: string }> {
    const id = await makeOrganization(h.em(), `199 share ${label}`);
    await withSystemScope('199 share: a branch below the head office', () =>
      sql(`update "organizations" set "parent_id" = ?, "path" = ? where "id" = ?`, [ids.head, `/${ids.head}/${id}/`, id]),
    );
    return { id, accountId: await account(id, label) };
  }

  async function draft(organizationId: string, customerAccountId: string): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: QR,
      cookies: ADMIN,
      payload: { organizationId, customerAccountId, items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 10 }] },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  }

  async function link(buyerId: string): Promise<{ payerId: string; linkId: string }> {
    const payerId = await makeOrganization(h.em(), '199 share payer');
    await makeAddress(h.em(), payerId, 'billing');
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/organizations/${buyerId}/related-payers`,
      cookies: ADMIN,
      payload: { payerOrganizationId: payerId },
    });
    expect(res.statusCode, res.body).toBe(201);
    return { payerId, linkId: (res.json() as { data: { id: string } }).data.id };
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
    ids.head = await makeOrganization(h.em(), '199 share head');
    ids.headRollup = await account(ids.head, 'head-rollup', { subtreeRollupEnabled: true });
    ids.headPlain = await account(ids.head, 'head-plain');
    await setRelatedPayers(true);
  }, 180_000);

  afterAll(async () => {
    await setRelatedPayers(false);
    await teardownBackendServer(h);
  });

  it('shares with a head-office contact holding roll-up, and fixes the payer (US1-5a)', async () => {
    const b = await branch('5a');
    const id = await draft(b.id, ids.headRollup);
    const res = await share(id);
    expect(res.statusCode, res.body).toBe(200);
    expect(await state(id)).toMatchObject({ shared_with_customer: true, payer_organization_id: ids.head });
    expect((await state(id)).payer_fixed_at).not.toBeNull();
    // T030: the notification recipients judge the contact by `recipientEligibility`.
    expect((await prepared(id)).map((r) => r.recipient_id)).toEqual([ids.headRollup]);
  });

  it('refuses a head-office contact without roll-up, an inactive or a blocked one, and tells nobody (US1-5b)', async () => {
    const b = await branch('5b');
    const inactive = await account(b.id, 'inactive');
    const blocked = await account(b.id, 'blocked');
    const cases: Array<[string, string, () => Promise<unknown>]> = [
      [ids.headPlain, 'no_rollup', async () => undefined],
      [inactive, 'inactive', () => sql(`update "customer_accounts" set "deleted_at" = now() where "id" = ?`, [inactive])],
      [blocked, 'blocked', () => sql(`update "customer_accounts" set "blocked_at" = now() where "id" = ?`, [blocked])],
    ];
    for (const [contact, token, after] of cases) {
      const id = await draft(b.id, contact);
      await after();
      const res = await share(id);
      expect(res.statusCode, `${token}: ${res.body}`).toBe(409);
      expect(errorOf(res)).toMatchObject({ code: 'RFQ_SHARE_CUSTOMER_UNAVAILABLE', details: { code: token } });
      expect(await state(id)).toMatchObject({ shared_with_customer: false, payer_fixed_at: null });
      expect(await prepared(id)).toEqual([]);
    }
  });

  it('refuses a draft whose payer link was revoked (stale) until the payer is picked again (US1-12)', async () => {
    const b = await branch('12');
    const { payerId, linkId } = await link(b.id);
    const id = await draft(b.id, b.accountId);
    expect((await state(id)).payer_organization_id).toBe(payerId);

    const revoked = await h.app.inject({ method: 'POST', url: `/api/v1/admin/related-payers/links/${linkId}/revoke`, cookies: ADMIN, payload: {} });
    expect(revoked.statusCode, revoked.body).toBe(200);
    const refused = await share(id);
    expect(refused.statusCode, refused.body).toBe(422);
    expect(errorOf(refused)).toMatchObject({ code: 'RFQ_PAYER_NOT_CANDIDATE', details: { code: 'stale' } });
    expect(await state(id)).toMatchObject({ shared_with_customer: false, payer_fixed_at: null });

    // The operator picks the payer again through `change_parties`: the stored one is no candidate any more.
    const picked = await h.app.inject({ method: 'PATCH', url: `${QR}/${id}/parties`, cookies: ADMIN, payload: { payerOrganizationId: ids.head } });
    expect(picked.statusCode, picked.body).toBe(200);
    expect((await share(id)).statusCode).toBe(200);
  });

  it('with related_payers off, a formerly linked payer is no candidate and the share is refused stale (US1-27, FR-014)', async () => {
    const b = await branch('27');
    const { payerId } = await link(b.id);
    const id = await draft(b.id, b.accountId);
    expect((await state(id)).payer_organization_id).toBe(payerId);

    await withModuleOff('related_payers', 'deactivated', async () => {
      const candidates = await h.app.inject({ method: 'GET', url: `${QR}/party-candidates?organizationId=${b.id}`, cookies: ADMIN });
      expect(candidates.statusCode, candidates.body).toBe(200);
      const body = (candidates.json() as { data: { candidates: Array<{ organizationId: string; kind: string }>; preset: string } }).data;
      expect(body.candidates.map((c) => [c.organizationId, c.kind])).toEqual([
        [ids.head, 'root'],
        [b.id, 'self'],
      ]);
      expect(body.preset).toBe(ids.head);

      const refused = await share(id);
      expect(refused.statusCode, refused.body).toBe(422);
      expect(errorOf(refused)).toMatchObject({ code: 'RFQ_PAYER_NOT_CANDIDATE', details: { code: 'stale' } });
    });
  });
});
