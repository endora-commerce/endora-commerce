import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CUSTOMER_ACCOUNT_ANONYMIZED_EVENT,
  PRODUCT_REVIEW_REQUEST_CONSENT_PURPOSE as PURPOSE,
  type CommunicationConsentPort,
} from '@endora-commerce/contracts';
import { effectiveState } from '../../../src/kernel/lifecycle/effective-state.js';
import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';
import { REGISTERED_MANIFESTS } from '../../../src/lifecycle/registered-manifests.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { clearConsentSender, setConsentSender } from '../../helpers/consent-sender.js';
import { expectModuleAbsent, withModuleOff, type OffStateAxis } from '../../helpers/off-state.js';
import { TEST_CUSTOMER_ID } from '../../helpers/test-actors.js';
import { PR_CHANNEL_A, channelIdOf, clearProductReviews, insertAuthorWrite, insertReport, insertReview, readRows } from '../../helpers/seed-product-reviews.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { runWithoutTenantContext } from '../../../src/tenancy/tenant-context.js';
import {
  runProductReviewsMaintenanceJob,
  type ProductReviewsMaintenanceJobDeps,
} from '../../../../packages/modules/product_reviews/src/backend/workers/product-reviews-maintenance.js';

/** A file-local literal, so `check:off-state-coverage` can read the subject of each call below. */
const MODULE_ID = 'product_reviews';
const ADMIN = { b2b_session: 'stub-admin-session' };
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const ON_RETAIL = { 'x-sales-channel': 'pl_retail' };
const NOTHING = '00000000-0000-4000-8000-0000000215ff';
const PRODUCT = '00000000-0000-4000-8000-000000000101';
const ALL_IDS = REGISTERED_MANIFESTS.map((entry) => entry.manifest.id);

/**
 * Every route the module serves (contracts/storefront-api.md §1, §2; contracts/admin-api.md). Path ids
 * name nothing and the write bodies are refused, so the "on" phases write nothing.
 */
const PROBES = [
  { method: 'GET' as const, url: `/api/v1/product-reviews/products/${PRODUCT}`, headers: ON_RETAIL },
  { method: 'GET' as const, url: `/api/v1/product-reviews/summaries?productIds=${PRODUCT}`, headers: ON_RETAIL },
  { method: 'GET' as const, url: '/api/v1/product-reviews/listing', headers: ON_RETAIL },
  { method: 'GET' as const, url: `/api/v1/product-reviews/products/${NOTHING}/eligibility`, headers: ON_RETAIL, cookies: CUSTOMER },
  { method: 'POST' as const, url: '/api/v1/product-reviews', headers: ON_RETAIL, cookies: CUSTOMER, payload: { rating: 'x' } },
  { method: 'GET' as const, url: '/api/v1/me/product-reviews', headers: ON_RETAIL, cookies: CUSTOMER },
  { method: 'PATCH' as const, url: `/api/v1/me/product-reviews/${NOTHING}`, headers: ON_RETAIL, cookies: CUSTOMER, payload: {} },
  { method: 'DELETE' as const, url: `/api/v1/me/product-reviews/${NOTHING}`, headers: ON_RETAIL, cookies: CUSTOMER },
  { method: 'POST' as const, url: `/api/v1/product-reviews/${NOTHING}/reports`, headers: ON_RETAIL, cookies: CUSTOMER, payload: {} },
  { method: 'GET' as const, url: '/api/v1/me/product-reviews/request-consent', headers: ON_RETAIL, cookies: CUSTOMER },
  { method: 'POST' as const, url: '/api/v1/me/product-reviews/request-consent', headers: ON_RETAIL, cookies: CUSTOMER, payload: {} },
  { method: 'DELETE' as const, url: '/api/v1/me/product-reviews/request-consent', headers: ON_RETAIL, cookies: CUSTOMER },
  // contracts/admin-api.md — every admin route, as an administrator holding every code.
  { method: 'GET' as const, url: '/api/v1/admin/product-reviews', cookies: ADMIN },
  { method: 'GET' as const, url: `/api/v1/admin/product-reviews/summaries?productId=${PRODUCT}`, cookies: ADMIN },
  { method: 'GET' as const, url: `/api/v1/admin/product-reviews/${NOTHING}`, cookies: ADMIN },
  { method: 'POST' as const, url: `/api/v1/admin/product-reviews/${NOTHING}/approve`, cookies: ADMIN, payload: {} },
  { method: 'POST' as const, url: `/api/v1/admin/product-reviews/${NOTHING}/reject`, cookies: ADMIN, payload: {} },
  { method: 'PUT' as const, url: `/api/v1/admin/product-reviews/${NOTHING}/content`, cookies: ADMIN, payload: {} },
  { method: 'POST' as const, url: '/api/v1/admin/product-reviews/bulk-moderate', cookies: ADMIN, payload: {} },
  { method: 'PUT' as const, url: `/api/v1/admin/product-reviews/${NOTHING}/reply`, cookies: ADMIN, payload: {} },
  { method: 'DELETE' as const, url: `/api/v1/admin/product-reviews/${NOTHING}/reply`, cookies: ADMIN },
  { method: 'POST' as const, url: `/api/v1/admin/product-reviews/${NOTHING}/reports/dismiss`, cookies: ADMIN },
  { method: 'DELETE' as const, url: `/api/v1/admin/product-reviews/${NOTHING}`, cookies: ADMIN },
];
const AXES: readonly OffStateAxis[] = ['deactivated', 'platform-unavailable'];
const TABLES = [
  'product_reviews',
  'product_review_reports',
  'product_review_rating_summaries',
  'product_review_author_writes',
  'product_review_requests',
] as const;

/**
 * `product_reviews` off-state — Constitution XVII item 6, `specs/215-product-reviews/` T028.
 *
 * Measured on every surface the module has: its storefront and admin routes (T060), its presence, its
 * subscriber, its maintenance run, its settings and its rows. That a missed erasure is caught up on
 * return is `erasure.test.ts`'s.
 */
describe('product_reviews off-state (Constitution XVII)', () => {
  let h: BackendServerHandle;
  const author = { customerAccountId: randomUUID(), organizationId: randomUUID() };

  beforeAll(async () => {
    h = await setupBackendServer();
    // This suite counts whole tables, and an earlier file on the same database may have left rows.
    await clearProductReviews(h);
    const reviewId = await insertReview(h, { productId: randomUUID(), author, overrides: { display_name: 'Ada' } });
    await insertReport(h, reviewId, author);
    // Past its day, so a maintenance run that did anything would delete it.
    await insertAuthorWrite(h, author.customerAccountId, new Date(Date.now() - 48 * 60 * 60 * 1000));
  }, 90_000);

  afterAll(async () => {
    // Back to the harness's seeded state for whatever runs next in this process.
    registryCache.__setEnabledForTesting(ALL_IDS);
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
    expect(registered?.manifest.activation).toEqual({
      settingCode: 'product_reviews.enabled',
      default: false,
      keepsPersonalDataWhileOff: true,
    });
  });

  it('a fresh install has no stored activation: absent, every route 503, until switched on', async () => {
    await h
      .em()
      .getConnection()
      .execute(`update "settings" set "global_value" = null where "code" = 'product_reviews.enabled'`);
    const [row] = await h
      .em()
      .getConnection()
      .execute<Array<{ default_value: unknown; global_value: unknown }>>(
        `select "default_value", "global_value" from "settings" where "code" = 'product_reviews.enabled'`,
      );
    expect(row).toEqual({ default_value: false, global_value: null });
    try {
      await registryCache.__refreshActivationForTesting(h.em);
      expect(effectiveState.isPresent(MODULE_ID)).toBe(false);
      for (const probe of PROBES) {
        const res = await h.app.inject(probe);
        expect(res.statusCode, `${probe.method} ${probe.url}`).toBe(503);
        expect((res.json() as { error: { code: string } }).error.code).toBe('MODULE_DISABLED');
      }
    } finally {
      registryCache.__setEnabledForTesting(ALL_IDS);
    }
    expect(effectiveState.isPresent(MODULE_ID)).toBe(true);
    for (const probe of PROBES) {
      const res = await h.app.inject(probe);
      expect(res.statusCode, `${probe.method} ${probe.url}`).not.toBe(503);
    }
  });

  it('the probes are every route the module registers, so the 503 below leaves none out (ruling S4)', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/_openapi.json', cookies: { b2b_admin_session: 'stub-admin-session' } });
    const { paths } = res.json() as { paths: Record<string, Record<string, unknown>> };
    const registered = Object.entries(paths)
      // The import/export centre's own route for the reviews file answers `404` (`import-centre.contract.test.ts`).
      .filter(([path]) => path.includes('/product-reviews') && !path.startsWith('/api/v1/admin/import/'))
      .flatMap(([path, methods]) => Object.keys(methods).map((method) => `${method.toUpperCase()} ${path.replace(/\{[^}]+\}/g, ':id')}`));
    const probed = PROBES.map(({ method, url }) => `${method} ${url.replace(/\?.*$/, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id')}`);
    expect(probed.sort()).toEqual(registered.sort());
  });

  it.each(AXES)('a consent to review requests is withdrawn while off and stays withdrawn after (%s)', async (axis) => {
    const consents = h.container.resolve<CommunicationConsentPort>('communicationConsentPort');
    const inSystem = <T>(work: () => Promise<T>): Promise<T> => withSystemScope('product_reviews off-state: consents', work);
    const salesChannelId = await channelIdOf(h, PR_CHANNEL_A);
    const grant = () =>
      inSystem(async () => {
        const { wording } = await consents.state(TEST_CUSTOMER_ID, PURPOSE, { language: 'pl-PL', salesChannelId });
        await consents.grant({ customerAccountId: TEST_CUSTOMER_ID, purposeCode: PURPOSE, source: 'account', language: 'pl-PL', salesChannelId, textHash: wording!.textHash });
        return (await consents.withdrawalToken({ customerAccountId: TEST_CUSTOMER_ID, purposeCode: PURPOSE, salesChannelId }))!.token;
      });
    const active = () => inSystem(async () => (await consents.activeAmong([TEST_CUSTOMER_ID], PURPOSE, salesChannelId)).size);
    const LIST = '/api/v1/me/communication-consents';
    await setConsentSender(h, [PR_CHANNEL_A]);
    try {
      const token = await grant();
      await withModuleOff('product_reviews', axis, async () => {
        const list = await h.app.inject({ method: 'GET', url: LIST, cookies: CUSTOMER });
        expect((list.json() as { data: { consents: unknown[] } }).data.consents).toMatchObject([{ purposeCode: PURPOSE, label: null }]);
        const res = await h.app.inject({ method: 'POST', url: '/api/v1/communication-consents/withdraw', payload: { token } });
        expect(res.statusCode, res.body).toBe(204);
      });
      expect(await active()).toBe(0);
      await grant();
      await withModuleOff('product_reviews', axis, async () => {
        const [row] = await readRows(h, `select "id" from "customer_communication_consents" where "withdrawn_at" is null`);
        const res = await h.app.inject({ method: 'DELETE', url: `${LIST}/${row!['id'] as string}`, cookies: CUSTOMER });
        expect(res.statusCode, res.body).toBe(204);
      });
      expect(await active()).toBe(0);
      await grant();
      await withModuleOff('product_reviews', axis, async () => undefined);
      expect(await active()).toBe(1);
      const rows = await readRows(h, `select "withdrawal_source" from "customer_communication_consents" order by "granted_at"`);
      expect(rows.map((row) => row['withdrawal_source'])).toEqual(['email_link', 'account', null]);
    } finally {
      await clearConsentSender(h, [PR_CHANNEL_A]);
      await readRows(h, `delete from "customer_communication_consents"`);
    }
  });

  it('every route answers 503 and its settings refuse a write on both axes, all restored afterwards', async () => {
    await expectModuleAbsent(h, MODULE_ID, {
      routes: PROBES,
      adminPresence: { cookies: ADMIN },
      settingWrite: { code: 'product_reviews.page_size', value: 12, cookies: ADMIN },
    });
  });

  /** The palette entries this module advertises to an administrator, in id order (T058). */
  const actionIds = async (): Promise<string[]> => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/admin/admin-actions?language=en', cookies: ADMIN });
    expect(res.statusCode, 'the palette registry must answer').toBe(200);
    const body = res.json() as { data: { data: Array<{ actionId: string; moduleId: string }> } };
    return body.data.data
      .filter((action) => action.moduleId === MODULE_ID)
      .map((action) => action.actionId)
      .sort();
  };

  it.each(AXES)('advertises its two palette actions while on and none while off, restored afterwards (%s)', async (axis) => {
    // The positive control first: an empty list proves nothing until the full one has been seen.
    const both = ['open-product-reviews', 'open-reported-product-reviews'];
    expect(await actionIds()).toEqual(both);
    await withModuleOff(MODULE_ID, axis, async () => {
      expect(await actionIds()).toEqual([]);
    });
    expect(await actionIds()).toEqual(both);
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
        const served = await settings();
        expect(served.find((setting) => setting['code'] === 'product_reviews.enabled')).toMatchObject({
          activationControl: true,
          editable: true,
        });
        const others = served.filter((setting) => setting['code'] !== 'product_reviews.enabled');
        expect(others.length).toBeGreaterThan(0);
        for (const setting of others) expect(setting['editable'], String(setting['code'])).not.toBe(true);
      }
    });

    expect(await everyRow()).toEqual(before);
  });
});
