import { randomUUID } from 'node:crypto';
import { promotionTimeZoneResponseSchema, type OrganizationDetailsPort } from '@endora-commerce/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * Feature 045 (T033) — Rule Builder picker endpoints return option lists,
 * gated by promotions:read.
 */
describe('Promotion rule-target pickers (feature 045)', () => {
  let h: BackendServerHandle;
  const adminCookie = { b2b_session: 'stub-admin-session' };
  const restricted = { b2b_session: 'stub-restricted-admin-session' };

  beforeAll(async () => {
    h = await setupBackendServer();
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const kinds = [
    'sales-channels',
    'customer-groups',
    'organizations',
    'categories',
    'products',
    'payment-methods',
    'delivery-methods',
  ];

  it('returns an items array for every picker', async () => {
    for (const kind of kinds) {
      const res = await h.app.inject({
        method: 'GET',
        url: `/api/v1/admin/promotions/rule-targets/${kind}`,
        cookies: adminCookie,
      });
      expect(res.statusCode, kind).toBe(200);
      const body = res.json() as { data: { items: unknown[] } };
      expect(Array.isArray(body.data.items), kind).toBe(true);
    }
  });

  it('gates the pickers and the time zone behind promotions:read', async () => {
    for (const path of ['rule-targets/categories', 'rule-targets/products', 'time-zone']) {
      const res = await h.app.inject({
        method: 'GET',
        url: `/api/v1/admin/promotions/${path}`,
        cookies: restricted,
      });
      expect(res.statusCode, path).toBe(403);
    }
  });

  // Issue #3990 — the form writes a promotion's dates in this zone.
  it('answers the time zone of the default sales channel', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/admin/promotions/time-zone', cookies: adminCookie });
    expect(res.statusCode, res.body).toBe(200);
    const { timeZone } = promotionTimeZoneResponseSchema.parse(res.json()).data;
    expect(() => new Intl.DateTimeFormat('en', { timeZone })).not.toThrow();
  });

  // `specs/177-tax-id-scope/` T024 (X7) — a personal Organization has no tax ID,
  // so the organization picker carries `taxId: null` for it, never a placeholder.
  it('answers taxId null for a personal Organization and the tax ID for a company', async () => {
    const personal = randomUUID();
    const company = randomUUID();
    const companyTaxId = `PL177${company.slice(0, 8).toUpperCase()}`;
    const insert = `insert into "organizations"
        ("id","name","tax_id","status","vat_status","is_personal","registered_address","path","created_at","updated_at")
      values (?, ?, ?, 'active', ?, ?, '{}'::jsonb, ?, now(), now())`;
    await h.em().execute(insert, [personal, '000 177 personal', null, 'vat_exempt', true, `/${personal}/`]);
    await h.em().execute(insert, [company, '000 177 company', companyTaxId, 'vat_payer', false, `/${company}/`]);
    try {
      const res = await h.app.inject({
        method: 'GET',
        url: '/api/v1/admin/promotions/rule-targets/organizations',
        cookies: adminCookie,
      });
      expect(res.statusCode, res.body).toBe(200);
      const items = (res.json() as { data: { items: Array<{ id: string; taxId: string | null }> } }).data.items;
      expect(items.find((item) => item.id === personal)).toMatchObject({ taxId: null });
      expect(items.find((item) => item.id === company)).toMatchObject({ taxId: companyTaxId });
    } finally {
      await h.em().execute('delete from "organizations" where "id" in (?, ?)', [personal, company]);
    }
  });

  // Issue #3112 — the picker reads `organizations` through its port, which answers deleted and merged
  // Organizations too unless it is asked for the live ones.
  it('leaves out deleted and merged Organizations, and they use up no place in the list', async () => {
    const [live, deleted, merged] = [randomUUID(), randomUUID(), randomUUID()];
    const mark = `000 3112 ${live.slice(0, 8)}`;
    const insert = `insert into "organizations"
        ("id","name","name_search","tax_id","status","vat_status","is_personal","registered_address","path","created_at","updated_at","deleted_at","merged_into_organization_id","merged_at")
      values (?, ?, ?, ?, 'active', 'vat_payer', false, '{}'::jsonb, ?, now(), now(), ?, ?, ?)`;
    const add = (id: string, name: string, deletedAt: Date | null, into: string | null): Promise<unknown> =>
      h.em().execute(insert, [id, name, name, `PL${id.slice(0, 8).toUpperCase()}`, `/${id}/`, deletedAt, into, into && new Date()]);
    await add(live, `${mark} c live`, null, null);
    await add(deleted, `${mark} a deleted`, new Date(), null);
    await add(merged, `${mark} b merged`, new Date(), live);
    try {
      const res = await h.app.inject({
        method: 'GET',
        url: '/api/v1/admin/promotions/rule-targets/organizations',
        cookies: adminCookie,
      });
      const ids = (res.json() as { data: { items: Array<{ id: string }> } }).data.items.map((item) => item.id);
      expect(ids).toContain(live);
      expect(ids).not.toContain(deleted);
      expect(ids).not.toContain(merged);

      const port = (h.container.cradle as unknown as { organizationDetailsPort: OrganizationDetailsPort })
        .organizationDetailsPort;
      const idsOf = async (limit: number, options?: { liveOnly?: boolean }): Promise<string[]> =>
        (await port.searchByName(mark, limit, options)).map((row) => row.id);
      // The live one is the last by name: a filter applied after the limit would answer nothing here.
      expect(await idsOf(1, { liveOnly: true })).toEqual([live]);
      expect(await idsOf(10)).toEqual([deleted, merged, live]);
      expect(await idsOf(10, { liveOnly: false })).toEqual([deleted, merged, live]);
    } finally {
      await h.em().execute('delete from "organizations" where "id" in (?, ?)', [deleted, merged]);
      await h.em().execute('delete from "organizations" where "id" = ?', [live]);
    }
  });
});
