import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { quoteRequestHistorySchema, quoteRequestPartiesSchema, quoteRequestSchema } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { CUSTOMER_COOKIES } from '../../helpers/test-actors.js';
import { deepStrict, disagreements } from '../../helpers/strict-schema.js';
import { makeAddress, makeOrganization } from '../../integration/related_payers/fixtures.js';

const ADMIN = { b2b_session: 'stub-admin-session' };
const QR = '/api/v1/admin/quote-requests';

interface Detail {
  currency?: string;
  parties?: Record<string, unknown> & { payer?: Record<string, unknown> | null };
}

/**
 * `specs/199-quote-request-parties/` T034 (data-model §4, contracts/admin-api.md §6; FR-002,
 * FR-006, FR-010, FR-015, US1-7a, US1-8, US1-17) — the detail replies carry `currency` and
 * `parties`:
 *
 * - the admin reply: branch, payer (kind and address), contact (role and status), `payerFixedAt`
 *   and `payerChangeable`, strictly as published;
 * - the customer reply: the same, except the payer, which it reads only once fixed (I-5), and no
 *   `payerChangeable`;
 * - a contact whose account was deleted stays named, `inactive` (FR-010).
 */
describe('quote request detail — parties and currency (199 T034)', () => {
  let h: BackendServerHandle;
  const ids = { head: '', branch: '', member: '', gone: '' };
  const cookies: string[] = [];

  const sql = <T>(query: string, params: unknown[] = []) => h.em().getConnection().execute<T[]>(query, params);
  const adminDetail = async (id: string): Promise<Detail> => {
    const res = await h.app.inject({ method: 'GET', url: `${QR}/${id}`, cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: Detail }).data;
  };
  const customerDetail = async (id: string, accountId: string): Promise<Detail> => {
    const cookie = cookies.find((c) => CUSTOMER_COOKIES[c]!.customerAccountId === accountId)!;
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/quote-requests/${id}`, cookies: { b2b_session: cookie } });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: Detail }).data;
  };

  async function account(organizationId: string, label: string): Promise<string> {
    const em = h.em();
    const created = em.create(CustomerAccount, {
      organizationId,
      email: `199-detail-${label}-${randomUUID().slice(0, 8)}@detail-parties.example`,
      passwordHash: 'x',
      firstName: '199',
      lastName: `detail ${label}`,
    });
    await em.persist(created).flush();
    const cookie = `stub-199-detail-${label}-${created.id.slice(0, 8)}`;
    CUSTOMER_COOKIES[cookie] = { customerAccountId: created.id, organizationId };
    cookies.push(cookie);
    return created.id;
  }

  async function draft(customerAccountId: string): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: QR,
      cookies: ADMIN,
      payload: { organizationId: ids.branch, customerAccountId, items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 10 }] },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  }
  const share = async (id: string) => {
    const res = await h.app.inject({ method: 'POST', url: `${QR}/${id}/share`, cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(200);
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    ids.head = await makeOrganization(h.em(), '199 detail head');
    ids.branch = await makeOrganization(h.em(), '199 detail branch');
    await sql(`update "organizations" set "parent_id" = ?, "path" = ? where "id" = ?`, [ids.head, `/${ids.head}/${ids.branch}/`, ids.branch]);
    const billing = await makeAddress(h.em(), ids.branch, 'billing');
    await sql(`update "addresses" set "is_default" = true, "recipient_name" = '199 branch billing' where "id" = ?`, [billing]);
    ids.member = await account(ids.branch, 'member');
    ids.gone = await account(ids.branch, 'gone');
  }, 180_000);

  afterAll(async () => {
    for (const cookie of cookies) delete CUSTOMER_COOKIES[cookie];
    await teardownBackendServer(h);
  });

  it('the admin reply: currency and parties, strictly as published', async () => {
    const id = await draft(ids.member);
    const data = await adminDetail(id);
    expect(disagreements(deepStrict(quoteRequestSchema), data)).toEqual([]);
    expect(data.currency).toMatch(/^[A-Z]{3}$/);
    const parties = quoteRequestPartiesSchema.parse(data.parties);
    expect(parties.branch).toMatchObject({ organizationId: ids.branch, deleted: false });
    expect(parties.payer).toMatchObject({ organizationId: ids.branch, kind: 'self', deleted: false, address: { recipientName: '199 branch billing' } });
    expect(parties.contact).toMatchObject({ customerAccountId: ids.member, organizationId: ids.branch, role: 'branch', status: 'active' });
    expect(parties.payerFixedAt).toBeNull();
    expect(parties.payerChangeable).toBe('open');
  });

  it('the customer reads the payer once the share fixes it, and never payerChangeable (I-5, US1-8)', async () => {
    const id = await draft(ids.member);
    await share(id);
    const admin = quoteRequestPartiesSchema.parse((await adminDetail(id)).parties);
    expect(admin.payerFixedAt).not.toBeNull();
    expect(admin.payerChangeable).toBe('none');
    const mine = await customerDetail(id, ids.member);
    expect(disagreements(deepStrict(quoteRequestSchema), mine)).toEqual([]);
    expect(mine.parties?.payer).toMatchObject({ organizationId: ids.branch, kind: 'self' });
    expect(mine.parties).not.toHaveProperty('payerChangeable');
    expect(mine.currency).toBe((await adminDetail(id)).currency);
  });

  it('a customer request whose payer is still open shows the customer no payer (US1-17)', async () => {
    const as = { b2b_session: cookies.find((c) => CUSTOMER_COOKIES[c]!.customerAccountId === ids.member)! };
    const res = await h.app.inject({ method: 'POST', url: '/api/v1/quote-requests', cookies: as, payload: { items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1 }] } });
    expect(res.statusCode, res.body).toBe(201);
    const id = (res.json() as { data: { id: string } }).data.id;
    const mine = await customerDetail(id, ids.member);
    expect(mine.parties).toBeDefined();
    expect(mine.parties).not.toHaveProperty('payer');
    expect(quoteRequestPartiesSchema.parse((await adminDetail(id)).parties).payer).toMatchObject({ organizationId: ids.branch });
  });

  it('a contact whose account was deleted stays named, inactive (FR-010)', async () => {
    const id = await draft(ids.gone);
    await sql(`update "customer_accounts" set "deleted_at" = now() where "id" = ?`, [ids.gone]);
    const parties = quoteRequestPartiesSchema.parse((await adminDetail(id)).parties);
    expect(parties.contact).toMatchObject({ customerAccountId: ids.gone, name: '199 detail gone', status: 'inactive' });
  });

  it('the admin History names the party a change replaced and the one it set (199 T036)', async () => {
    const id = await draft(ids.member);
    const other = await account(ids.branch, 'history');
    const before = await h.app.inject({ method: 'GET', url: `${QR}/${id}`, cookies: ADMIN });
    const res = await h.app.inject({
      method: 'PATCH',
      url: `${QR}/${id}/parties`,
      cookies: ADMIN,
      headers: { 'if-match': String(before.headers['etag']) },
      payload: { customerAccountId: other },
    });
    expect(res.statusCode, res.body).toBe(200);
    const read = await h.app.inject({ method: 'GET', url: `${QR}/${id}/history`, cookies: ADMIN });
    expect(read.statusCode, read.body).toBe(200);
    const history = (read.json() as { data: unknown }).data;
    expect(disagreements(deepStrict(quoteRequestHistorySchema), history)).toEqual([]);
    const entry = quoteRequestHistorySchema.parse(history).entries.find((e) => e.parties !== undefined);
    expect(entry, JSON.stringify(history)).toBeDefined();
    expect(entry!.parties).toEqual([
      { party: 'contact', before: { id: ids.member, name: '199 detail member' }, after: { id: other, name: '199 detail history' } },
    ]);
  });
});
