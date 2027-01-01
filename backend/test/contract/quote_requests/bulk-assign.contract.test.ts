import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES, type ReassignmentResult } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { ADMIN_COOKIES, TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { PLATFORM_ADMIN_ROLE_ID } from '../../helpers/seed-admins.js';
import { bindOrganizationToDefaultChannel } from '../../helpers/sales-channel-access.js';
import { withModulesDeactivated } from '../../helpers/modules-deactivated.js';
import {
  AdminRole,
  AdminUser,
  CustomerAccount,
  Organization,
  OrganizationSalesRepAssignment,
} from '../../helpers/package-entities.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';

/**
 * `specs/228-bulk-owner-reassignment/` T015 (`contracts/admin-api.md` §1) —
 * `POST /api/v1/admin/quote-requests/bulk/assign`: its answers, its gate and its refusals.
 *
 * The actor is a seller: platform-wide by reach (a custom role, issue #957), `rfqs:handle` without
 * `rfqs:see_all`, with `quote_requests.visibility` = `own`, so the setting alone hides a quote from
 * them — the one rule that can make a record "hidden" while it exists — and moving a quote off
 * themselves can take it out of their sight.
 */
describe('228 — quotes in bulk: POST …/quote-requests/bulk/assign [contract]', () => {
  let h: BackendServerHandle;
  const stamp = Date.now();
  const QR = '/api/v1/admin/quote-requests';
  const BULK = `${QR}/bulk/assign`;
  const PLATFORM = { b2b_session: 'stub-admin-session' };
  const RESTRICTED = { b2b_session: 'stub-restricted-admin-session' };
  const SELLER = { b2b_session: `stub-228-seller-${stamp}` };
  const people = { seller: '', b: '', inactive: '', removed: '', noHandle: '' };
  let mine = '';
  let foreign = '';
  const accounts = { mine: '', foreign: '' };

  const sql = <T = Record<string, unknown>>(query: string, params: unknown[] = []) =>
    h.em().getConnection().execute<T[]>(query, params);
  const bulk = (cookies: Record<string, string>, payload: unknown) =>
    h.app.inject({ method: 'POST', url: BULK, cookies, payload: payload as Record<string, unknown> });
  const resultOf = (res: { statusCode: number; body: string; json: () => unknown }) => {
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: ReassignmentResult }).data;
  };
  const setVisibility = async (value: 'own' | 'everyone') => {
    const res = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/settings/quote_requests.visibility/value',
      cookies: PLATFORM,
      payload: { scope: 'all', value },
    });
    expect(res.statusCode, res.body).toBeLessThan(300);
  };
  /** A quote raised by the platform administrator, who is its creator and its assignee. */
  const raise = async (organizationId: string, customerAccountId: string): Promise<string> => {
    const res = await withModulesDeactivated(['product_visibility_rules'], () =>
      h.app.inject({
        method: 'POST',
        url: QR,
        cookies: PLATFORM,
        payload: { organizationId, customerAccountId, items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 10 }] },
      }),
    );
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  };
  const rows = (ids: readonly string[]) =>
    sql<{ id: string; assigned_admin_user_id: string | null; created_by_admin_user_id: string | null; version: number }>(
      `select "id", "assigned_admin_user_id", "created_by_admin_user_id", "version" from "quote_requests" where "id" in (?)`,
      [ids],
    );
  const assignEntries = (ids: readonly string[]) =>
    sql<{ object_id: string; state_after: Record<string, unknown> }>(
      `select "object_id", "state_after" from "audit_log_entries" where "action" = 'quote_request.assign' and "object_id" in (?)`,
      [ids],
    );

  beforeAll(async () => {
    h = await setupBackendServer();
    await withSystemScope('228: seed the bulk-assign tenants', async () => {
      const em = h.orm.em.fork();
      const seller = em.create(AdminRole, {
        code: `seller_228_${stamp}`,
        name: 'Seller (228)',
        permissions: ['rfqs:handle', 'customers:read', 'price_lists:read', 'catalog:read'],
      });
      const noHandle = em.create(AdminRole, { code: `reader_228_${stamp}`, name: 'Reader (228)', permissions: ['rfqs:read'] });
      const org = (label: string) =>
        em.create(Organization, {
          name: `228 ${label} ${stamp}`,
          taxId: `PL228${label.slice(0, 1).toUpperCase()}${String(stamp).slice(-7)}`,
          status: 'active',
          vatStatus: 'vat_payer',
          registeredAddress: { street: 'ul. Testowa 1', city: 'Warszawa', postalCode: '00-100', country: 'PL' },
        });
      const orgMine = org('mine');
      const orgForeign = org('foreign');
      await em.persist([seller, noHandle, orgMine, orgForeign]).flush();
      mine = orgMine.id;
      foreign = orgForeign.id;
      const admin = (label: string, adminRoleId: string, extra: Partial<AdminUser> = {}) =>
        em.create(AdminUser, {
          email: `228-${label}-${stamp}@bulk.local`,
          passwordHash: 'x'.repeat(60),
          adminRoleId,
          firstName: '228',
          lastName: label,
          ...extra,
        } as Partial<AdminUser> as AdminUser);
      const created = {
        seller: admin('seller', seller.id),
        b: admin('b', PLATFORM_ADMIN_ROLE_ID),
        inactive: admin('inactive', PLATFORM_ADMIN_ROLE_ID, { status: 'inactive' }),
        removed: admin('removed', PLATFORM_ADMIN_ROLE_ID, { deletedAt: new Date() }),
        noHandle: admin('no-handle', noHandle.id),
      };
      await em.persist(Object.values(created)).flush();
      for (const [key, person] of Object.entries(created)) people[key as keyof typeof people] = person.id;
      // The seller looks after `mine`: under `own` its quotes are theirs to see; `foreign`'s are not.
      await em.persist(em.create(OrganizationSalesRepAssignment, { organizationId: mine, adminUserId: people.seller })).flush();
      const account = (organizationId: string, label: string) =>
        em.create(CustomerAccount, {
          organizationId,
          email: `228-${label}-${stamp}@bulk.local`,
          passwordHash: 'x'.repeat(60),
          firstName: '228',
          lastName: label,
        });
      const aMine = account(mine, 'mine');
      const aForeign = account(foreign, 'foreign');
      await em.persist([aMine, aForeign]).flush();
      accounts.mine = aMine.id;
      accounts.foreign = aForeign.id;
      ADMIN_COOKIES[SELLER.b2b_session] = { adminUserId: people.seller };
    });
    await bindOrganizationToDefaultChannel(h, mine);
    await bindOrganizationToDefaultChannel(h, foreign);
    await setVisibility('own');
  }, 120_000);

  afterAll(async () => {
    await setVisibility('everyone');
    delete ADMIN_COOKIES[SELLER.b2b_session];
    await teardownBackendServer(h);
  });

  it('moves 40 quotes under one operation id, each with one entry, and changes none of their creators', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 40; i += 1) ids.push(await raise(mine, accounts.mine));

    const result = resultOf(
      await bulk(SELLER, { toAdminUserId: people.b, records: ids.map((id) => ({ id, expectedAdminUserId: TEST_ADMIN_ID })) }),
    );

    expect(result.counts).toEqual({ moved: 40, unchanged: 0, skipped: 0 });
    expect(result.records).toEqual(ids.map((id) => ({ id, outcome: 'moved' })));
    const after = await rows(ids);
    expect(after.every((row) => row.assigned_admin_user_id === people.b && row.created_by_admin_user_id === TEST_ADMIN_ID)).toBe(true);
    const entries = await assignEntries(ids);
    expect(entries).toHaveLength(40);
    expect(new Set(entries.map((entry) => entry.state_after['operationId']))).toEqual(new Set([result.operationId]));
  }, 120_000);

  it('answers a hidden, a deleted and an unknown quote alike, with nothing but their ids, and moves the others', async () => {
    const visible = await raise(mine, accounts.mine);
    const hidden = await raise(foreign, accounts.foreign);
    const deleted = await raise(mine, accounts.mine);
    await sql(`delete from "quote_requests" where "id" = ?`, [deleted]);
    const unknown = randomUUID();
    const ids = [hidden, visible, deleted, unknown];

    const result = resultOf(
      await bulk(SELLER, { toAdminUserId: people.b, records: ids.map((id) => ({ id, expectedAdminUserId: TEST_ADMIN_ID })) }),
    );

    expect(result.counts).toEqual({ moved: 1, unchanged: 0, skipped: 3 });
    expect(result.records).toEqual([
      { id: hidden, outcome: 'skipped', reason: 'not_available' },
      { id: visible, outcome: 'moved' },
      { id: deleted, outcome: 'skipped', reason: 'not_available' },
      { id: unknown, outcome: 'skipped', reason: 'not_available' },
    ]);
    const [hiddenRow] = await rows([hidden]);
    expect(hiddenRow?.assigned_admin_user_id).toBe(TEST_ADMIN_ID);
  });

  it('counts a quote the actor loses sight of by moving it as moved', async () => {
    const own = await raise(foreign, accounts.foreign);
    // Assigned to the seller, it is theirs to see under `own`; given away, it is not.
    const handed = await h.app.inject({ method: 'POST', url: `${QR}/${own}/assign`, cookies: PLATFORM, payload: { adminUserId: people.seller } });
    expect(handed.statusCode, handed.body).toBe(200);

    const result = resultOf(await bulk(SELLER, { toAdminUserId: people.b, records: [{ id: own, expectedAdminUserId: people.seller }] }));

    expect(result.records).toEqual([{ id: own, outcome: 'moved' }]);
    expect((await h.app.inject({ method: 'GET', url: `${QR}/${own}`, cookies: SELLER })).statusCode).toBe(404);
  });

  it('refuses an administrator without rfqs:handle with 403', async () => {
    const id = await raise(mine, accounts.mine);
    const res = await bulk(RESTRICTED, { toAdminUserId: people.b, records: [{ id, expectedAdminUserId: TEST_ADMIN_ID }] });
    expect(res.statusCode, res.body).toBe(403);
    expect((await rows([id]))[0]?.assigned_admin_user_id).toBe(TEST_ADMIN_ID);
  });

  it.each([
    ['inactive', () => people.inactive],
    ['removed', () => people.removed],
    ['without rfqs:handle', () => people.noHandle],
    ['unknown', () => randomUUID()],
  ])('refuses a recipient who is %s with 422 RFQ_ASSIGNEE_NOT_ELIGIBLE and writes nothing', async (_label, recipient) => {
    const id = await raise(mine, accounts.mine);
    const [before] = await rows([id]);

    const res = await bulk(SELLER, { toAdminUserId: recipient(), records: [{ id, expectedAdminUserId: TEST_ADMIN_ID }] });

    expect(res.statusCode, res.body).toBe(422);
    expect((res.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.RFQ_ASSIGNEE_NOT_ELIGIBLE);
    expect(await rows([id])).toEqual([before]);
    expect(await assignEntries([id])).toEqual([]);
  });

  it('answers a quote its recipient already holds as unchanged, writing no entry', async () => {
    const id = await raise(mine, accounts.mine);
    const first = resultOf(await bulk(SELLER, { toAdminUserId: people.b, records: [{ id, expectedAdminUserId: TEST_ADMIN_ID }] }));
    const again = resultOf(await bulk(SELLER, { toAdminUserId: people.b, records: [{ id, expectedAdminUserId: TEST_ADMIN_ID }] }));

    expect(first.records).toEqual([{ id, outcome: 'moved' }]);
    expect(again).toMatchObject({ counts: { moved: 0, unchanged: 1, skipped: 0 }, records: [{ id, outcome: 'unchanged' }] });
    expect(await assignEntries([id])).toHaveLength(1);
  });
});
