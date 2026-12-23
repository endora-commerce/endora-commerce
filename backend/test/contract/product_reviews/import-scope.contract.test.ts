import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PRODUCT_REVIEW_CSV_COLUMNS, parseCsv } from '@endora-commerce/contracts';
import { setRolePermissions } from '../../integration/product_visibility_rules/fixtures.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID } from '../../helpers/seed-catalog.js';
import { seedCrmOrganization, seedCrmSalesRep } from '../../helpers/seed-crm.js';
import { clearProductReviews, insertReview, readRows } from '../../helpers/seed-product-reviews.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { setupVisibilityLinesFixture, type VisibilityLinesFixture } from '../../helpers/visibility-lines-fixture.js';

/**
 * `specs/215-product-reviews/` T091a (reviews S8, S9; contracts/import-csv.md, *Who may import and
 * export*) — an administrator who sees only some products is refused both directions; one who reaches
 * only some organisations exports theirs and imports nothing.
 */

const IMPORT = '/api/v1/admin/import/product-reviews';
const EXPORT = '/api/v1/admin/export/product-reviews.csv';
const PERMISSIONS = ['product_reviews:read', 'product_reviews:import'];
/** Not a reviews file: a refusal that comes first never sees that. */
const NOT_A_REVIEWS_FILE = 'nonsense\n1\n';

describe('product_reviews — who may import and export', () => {
  let h: BackendServerHandle;
  let visibility: VisibilityLinesFixture;
  let ownOrganizationId: string;
  let otherOrganizationId: string;
  let representative: Awaited<ReturnType<typeof seedCrmSalesRep>>;

  beforeAll(async () => {
    h = await setupBackendServer();
    visibility = await setupVisibilityLinesFixture(h);
    await setRolePermissions(h, visibility.restricted.roleId, ['catalog:read', ...PERMISSIONS]);
    ownOrganizationId = await seedCrmOrganization(h.em(), 'reviews own');
    otherOrganizationId = await seedCrmOrganization(h.em(), 'reviews other');
    representative = await seedCrmSalesRep(h.em(), [ownOrganizationId], PERMISSIONS);
  }, 180_000);

  afterEach(async () => {
    await clearProductReviews(h);
  });

  afterAll(async () => {
    representative?.undo();
    await visibility?.teardown();
    await teardownBackendServer(h);
  });

  const send = (cookies: { b2b_session: string }, csv: string, query = '') =>
    h.app.inject({ method: 'POST', url: `${IMPORT}${query}`, headers: { 'content-type': 'text/csv' }, cookies, payload: csv });

  it('an administrator who sees only some products is refused the export and the import', async () => {
    const cookies = visibility.restricted.cookies;
    // Both permissions are held: what refuses is the product scope.
    const entities = await h.app.inject({ method: 'GET', url: '/api/v1/admin/import-export/entities', cookies });
    expect(entities.json().data.entities).toContainEqual(expect.objectContaining({ name: 'product-reviews', canExport: true, canImport: true }));
    const exported = await h.app.inject({ method: 'GET', url: EXPORT, cookies });
    const imported = await send(cookies, NOT_A_REVIEWS_FILE);
    for (const res of [exported, imported]) {
      expect(res.statusCode, res.body).toBe(403);
      expect(res.json().error.code).toBe('FORBIDDEN');
    }
  });

  it('an administrator limited to some organisations exports only their reviews', async () => {
    const review = (productId: string, author: { customerAccountId: string; organizationId: string } | null) =>
      insertReview(h, { productId, salesChannelId: visibility.channelId, author });
    const own = await review(SEED_PRODUCT_101_ID, { customerAccountId: randomUUID(), organizationId: ownOrganizationId });
    await review(SEED_PRODUCT_102_ID, { customerAccountId: randomUUID(), organizationId: otherOrganizationId });
    await review(SEED_PRODUCT_102_ID, null);
    const res = await h.app.inject({ method: 'GET', url: EXPORT, cookies: representative.cookies });
    expect(res.statusCode, res.body).toBe(200);
    const [header, ...rows] = parseCsv(res.body).filter((cells) => cells.length > 1);
    expect(header).toEqual([...PRODUCT_REVIEW_CSV_COLUMNS]);
    expect(rows.map((cells) => cells[PRODUCT_REVIEW_CSV_COLUMNS.indexOf('external_id')])).toEqual([own]);
  });

  it.each(['?dryRun=true', ''])('and is refused the import, whatever its rows say (%s)', async (query) => {
    const row = 'no-such-sku,9,not-a-date,xx,no-channel,Bad Source,1';
    const res = await send(representative.cookies, `sku,rating,created_at,language,channel,source,external_id\n${row}\n`, query);
    expect(res.statusCode, res.body).toBe(403);
    expect(res.json().error.code).toBe('PRODUCT_REVIEW_IMPORT_UNSCOPED_ONLY');
    expect(await readRows(h, `select "id" from "product_reviews"`)).toEqual([]);
  });
});
