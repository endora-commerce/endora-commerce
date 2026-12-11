import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PriceBook } from '@endora-commerce/contracts';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { setupPricingFixture, type PricingFixture } from '../../helpers/pricing-fixture.js';
import { PLATFORM_ADMIN, priceBookApi, type ApiClient } from '../../helpers/price-book-admin.js';

/**
 * Issue #470 stage 5 (D-288, owner ruling O-3; `specs/conventions/audit-state.md`
 * §6) — the platform-wide audit screen, `GET /api/v1/admin/audit-log`, is read
 * under `audit_log:read` without Organization reach. A price book is
 * `@RuleScoped`, so the rows its Commands write there name what changed and
 * never carry its name, its priority, its audience members or a price. The
 * rows read are this test's own book's, by id.
 */
describe('price-book entries in the platform audit log (#470)', () => {
  let h: BackendServerHandle;
  let f: PricingFixture;
  let api: ApiClient;
  let bookId = '';
  const B = '/api/v1/admin/price-books';

  beforeAll(async () => {
    h = await setupBackendServer();
    f = await setupPricingFixture(h);
    api = priceBookApi(h);
  }, 5 * 60_000);

  afterAll(async () => {
    if (bookId) await h.em().fork().getConnection().execute(`delete from "price_lists" where "id" = ?`, [bookId]);
    await teardownBackendServer(h);
  });

  it('a created, updated and priced book leaves names, never values, in GET /admin/audit-log', async () => {
    const created = await api.post<{ data: PriceBook }>(B, {
      name: 'S470-BOOK',
      type: 'regular',
      currencyCode: 'PLN',
      priority: 470471,
      channelIds: [f.channels.CH1.id],
      audience: { kind: 'organizations', memberIds: [f.orgs.Acme.id] },
    });
    expect(created.status, created.raw).toBe(201);
    bookId = created.body.data.id;

    const updated = await api.patch(`${B}/${bookId}`, {
      name: 'S470-BOOK-NEW',
      priority: 470472,
      audience: { kind: 'organizations', memberIds: [f.orgs.Acme.id, f.orgs.Beta.id] },
      expectedVersion: created.body.data.version,
    });
    expect(updated.status, updated.raw).toBe(200);
    const version = (await api.get<{ data: PriceBook }>(`${B}/${bookId}`)).body.data.version;

    const priced = await api.put(`${B}/${bookId}/rows`, {
      expectedVersion: version,
      upsert: [{ selection: { productId: f.products.P1.id }, minQuantity: 4704707, price: { type: 'fixed', amount: '470470.47' } }],
    });
    expect(priced.status, priced.raw).toBe(200);

    const read = await h.app.inject({
      method: 'GET',
      url: `/api/v1/admin/audit-log?filter[objectType]=price_list&filter[objectId]=${bookId}`,
      cookies: PLATFORM_ADMIN,
    });
    expect(read.statusCode, read.body).toBe(200);
    const rows = (read.json() as {
      data: Array<{ action: string; stateBefore: Record<string, unknown> | null; stateAfter: Record<string, unknown> | null }>;
    }).data;
    expect(rows.map((row) => row.action).sort()).toEqual(['price_list.create', 'price_list.rows_replace', 'price_list.update']);

    expectNoAuditValues(rows, [
      'S470-BOOK',
      'S470-BOOK-NEW',
      470471,
      470472,
      470470.47,
      4704707,
      f.orgs.Acme.id,
      f.orgs.Beta.id,
    ]);
    const update = rows.find((row) => row.action === 'price_list.update')!;
    expect(update.stateAfter).toMatchObject({ changedFields: ['audience', 'name', 'priority'], valueChangeId: expect.any(String) });
    const rowsWrite = rows.find((row) => row.action === 'price_list.rows_replace')!;
    expect(rowsWrite.stateAfter).toMatchObject({ changedFields: ['rows'], addedCount: 1, valueChangeId: expect.any(String) });
  });
});
