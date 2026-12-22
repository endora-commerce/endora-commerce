import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CUSTOMER_ACCOUNT_ANONYMIZED_EVENT } from '@endora-commerce/contracts';
import { effectiveState } from '../../../src/kernel/lifecycle/effective-state.js';
import { REGISTERED_MANIFESTS } from '../../../src/lifecycle/registered-manifests.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { expectModuleAbsent, withModuleOff, type OffStateAxis } from '../../helpers/off-state.js';
import { clearProductReviews, insertAuthorWrite, insertReport, insertReview, readRows } from '../../helpers/seed-product-reviews.js';
import { runWithoutTenantContext } from '../../../src/tenancy/tenant-context.js';
import {
  runProductReviewsMaintenanceJob,
  type ProductReviewsMaintenanceJobDeps,
} from '../../../../packages/modules/product_reviews/src/backend/workers/product-reviews-maintenance.js';

const ADMIN = { b2b_session: 'stub-admin-session' };
const AXES: readonly OffStateAxis[] = ['deactivated', 'platform-unavailable'];
const TABLES = [
  'product_reviews',
  'product_review_reports',
  'product_review_rating_summaries',
  'product_review_author_writes',
] as const;

/**
 * `product_reviews` off-state — Constitution XVII item 6, `specs/215-product-reviews/` T028.
 *
 * The module has no route yet, which the harness checks against the served OpenAPI document; the
 * probe list arrives with the routes. What is measured is what it does have: its presence, its
 * subscriber, its maintenance run, its one setting and its rows. That setting is the activation
 * control, so there is no ordinary setting whose write has to be refused. That a missed erasure is caught up on return is `erasure.test.ts`'s.
 */
describe('product_reviews off-state (Constitution XVII)', () => {
  let h: BackendServerHandle;
  const author = { customerAccountId: randomUUID(), organizationId: randomUUID() };

  beforeAll(async () => {
    h = await setupBackendServer();
    const reviewId = await insertReview(h, { productId: randomUUID(), author, overrides: { display_name: 'Ada' } });
    await insertReport(h, reviewId, author);
    // Past its day, so a maintenance run that did anything would delete it.
    await insertAuthorWrite(h, author.customerAccountId, new Date(Date.now() - 48 * 60 * 60 * 1000));
  }, 90_000);

  afterAll(async () => {
    if (h) await clearProductReviews(h);
    await teardownBackendServer(h);
  });

  const everyRow = async () =>
    Object.fromEntries(await Promise.all(TABLES.map(async (table) => [table, await readRows(h, `select * from "${table}"`)])));

  const settings = async () => {
    const response = await h.app.inject({ method: 'GET', url: '/api/v1/admin/settings?groupCode=product_reviews', cookies: ADMIN });
    expect(response.statusCode, response.body).toBe(200);
    return (response.json() as { groups: Array<{ code: string; settings: Array<Record<string, unknown>> }> }).groups
      .filter((group) => group.code === 'product_reviews')
      .flatMap((group) => group.settings);
  };

  it('is off until an operator switches it on', () => {
    const registered = REGISTERED_MANIFESTS.find((entry) => entry.manifest.id === 'product_reviews');
    expect(registered?.manifest.activation).toEqual({ settingCode: 'product_reviews.enabled', default: false });
  });

  it('is absent from the admin on both axes and back afterwards, and serves no route yet', async () => {
    await expectModuleAbsent(h, 'product_reviews', { routes: 'none', adminPresence: { cookies: ADMIN } });
  });

  it.each(AXES)('hears no event, runs no maintenance and keeps every row while off (%s)', async (axis) => {
    expect(effectiveState.isPresent('product_reviews')).toBe(true);
    const before = await everyRow();
    expect(before['product_reviews']).toHaveLength(1);
    const deps = h.container.resolve<ProductReviewsMaintenanceJobDeps>('productReviewsMaintenanceDeps');

    await withModuleOff('product_reviews', axis, async () => {
      await h.eventBus.run(async () => {
        h.eventBus.emit(
          CUSTOMER_ACCOUNT_ANONYMIZED_EVENT as never,
          { eventId: randomUUID(), occurredAt: new Date().toISOString(), ...author } as never,
        );
      });
      await runWithoutTenantContext(() => runProductReviewsMaintenanceJob(deps));
      expect(await everyRow()).toEqual(before);
      if (axis === 'deactivated') {
        // The activation control alone stays writable: it is how the module comes back.
        expect(await settings()).toMatchObject([{ code: 'product_reviews.enabled', activationControl: true, editable: true }]);
      }
    });

    expect(await everyRow()).toEqual(before);
  });
});
