import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CatalogReturnableReadPort, PersonalOrganizationReadPort } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { seedCrmAdmin } from '../../helpers/seed-crm.js';
import { withdrawalReadiness } from '../../../../packages/modules/returns/src/backend/services/withdrawal-readiness.js';
import {
  PERSONAL_ORGANIZATION_ANSWER_TTL_MS,
  PersonalOrganizationReadService,
} from '../../../../packages/modules/organizations/src/backend/services/personal-organization-read-port.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { ADMIN_COOKIE } from './helpers.js';

/**
 * Issue #905 — the warning that private customers can order and nothing is marked as returnable,
 * and the two questions it is made of, asked of the database.
 */
describe('returns — whether a consumer has anything to withdraw from (#905)', () => {
  let h: BackendServerHandle;
  let outsider: { cookies: { b2b_session: string }; adminUserId: string; undo: () => void };
  const URL = '/api/v1/admin/returns/withdrawal-readiness';
  const sql = (statement: string, params: unknown[] = []) => h.em().getConnection().execute(statement, params);

  beforeAll(async () => {
    h = await setupBackendServer();
    outsider = await seedCrmAdmin(h.em(), 'readiness_outsider', ['orders:read']);
  });
  afterAll(async () => {
    outsider.undo();
    await teardownBackendServer(h);
  });

  it('answers those who may read returns', async () => {
    const res = await h.app.inject({ method: 'GET', url: URL, cookies: ADMIN_COOKIE });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ data: { returnableProductsMissing: expect.any(Boolean) } });
    expect((await h.app.inject({ method: 'GET', url: URL, cookies: outsider.cookies })).statusCode).toBe(403);
  });

  it.each([
    ['a private customer, nothing returnable', false, true, false, true],
    ['private registration, nothing returnable', false, false, true, true],
    ['companies only', false, false, false, false],
    ['one returnable product', true, true, true, false],
  ])('%s', async (_what, returnable, personal, registration, missing) => {
    const answer = await withdrawalReadiness({
      emFactory: () => h.em().fork(),
      settings: { get: (async () => registration) as never },
      returnable: { anyReturnable: async () => returnable },
      personalOrganizations: { anyExists: async () => personal },
    });
    expect(answer).toEqual({ returnableProductsMissing: missing });
  });

  it('finds a product returnable by itself or on a channel, and none deleted or archived', async () => {
    const port = h.container.resolve<CatalogReturnableReadPort>('catalogReturnableReadPort');
    const [{ id }] = (await sql(`select id from products where deleted_at is null and archived_at is null limit 1`)) as [{ id: string }];
    const marked = (await sql(`select id from products where returnable`)) as Array<{ id: string }>;
    const scoped = (await sql(`select product_id, sales_channel_id from product_channel_scopes where returnable`)) as Array<
      Record<string, string>
    >;
    try {
      await sql(`update products set returnable = false`);
      await sql(`update product_channel_scopes set returnable = null`);
      expect(await port.anyReturnable()).toBe(false);
      await sql(`update products set returnable = true where id = ?`, [id]);
      expect(await port.anyReturnable()).toBe(true);
      await sql(`update products set archived_at = now() where id = ?`, [id]);
      expect(await port.anyReturnable()).toBe(false);
    } finally {
      await sql(`update products set returnable = false, archived_at = null where id = ?`, [id]);
      for (const row of marked) await sql(`update products set returnable = true where id = ?`, [row.id]);
      for (const row of scoped) {
        await sql(`update product_channel_scopes set returnable = true where product_id = ? and sales_channel_id = ?`, [
          row['product_id'],
          row['sales_channel_id'],
        ]);
      }
    }
  });

  it('finds a personal Organization, and keeps the answer for some minutes', async () => {
    let now = 0;
    const port: PersonalOrganizationReadPort = new PersonalOrganizationReadService(() => h.em().fork(), () => now);
    const others = (await sql(`select id from organizations where is_personal and deleted_at is null`)) as Array<{ id: string }>;
    const [{ tax_id: taxId }] = (await sql(`select tax_id from organizations where id = ?`, [TEST_ORGANIZATION_ID])) as [{ tax_id: string | null }];
    try {
      await sql(`update organizations set deleted_at = now() where is_personal and deleted_at is null`);
      expect(await port.anyExists()).toBe(false);
      // A personal Organization has no tax ID.
      await sql(`update organizations set is_personal = true, tax_id = null where id = ?`, [TEST_ORGANIZATION_ID]);
      expect(await port.anyExists()).toBe(false);
      now = PERSONAL_ORGANIZATION_ANSWER_TTL_MS;
      expect(await port.anyExists()).toBe(true);
    } finally {
      await sql(`update organizations set is_personal = false, tax_id = ? where id = ?`, [taxId, TEST_ORGANIZATION_ID]);
      for (const { id } of others) await sql(`update organizations set deleted_at = null where id = ?`, [id]);
    }
  });
});
