import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { productCountResponseSchema } from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { Category, Product } from '../../helpers/package-entities.js';
import { assignCategoriesToRestrictedChannels } from '../../helpers/category-channel-assignment.js';
import { OTHER_TEST_ORGANIZATION_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { seedOtherTestOrganization } from '../../helpers/seed-organizations.js';
import {
  ALLOW_LISTED_ORGANIZATIONS_KEY_PREFIX,
  PRODUCT_COUNT_KEY_PREFIX,
  ProductCountCache,
} from '../../../../packages/modules/catalog/src/backend/services/product-count-cache.js';

/**
 * `specs/221-numbered-pagination/` T023 — the product count is the requesting visitor's (FR-013;
 * Constitution XI, XII): a product allow-listed to organisation A is counted for A's buyer and for
 * nobody else, a buyer of an organisation named on no allow-list is counted — and cached — as any
 * signed-in buyer, and a product off channel C is not counted on C.
 */

const SIGNED_IN = { b2b_session: 'stub-customer-session' };
const SIGNED_IN_OTHER_ORG = { b2b_session: 'stub-customer-session-other-org' };
const CATEGORY = 't221-audience';
const NEWEST = Date.parse('2032-03-01T00:00:00.000Z');

type Visibility = 'public' | 'logged_in_only' | 'organization_restricted';
const FIXTURES: ReadonlyArray<{
  name: string;
  visibility: Visibility;
  allowedOrganizationIds: string[];
  channels: Array<'pl_retail' | 'pl_b2b_vip'>;
}> = [
  { name: 'public', visibility: 'public', allowedOrganizationIds: [], channels: ['pl_retail', 'pl_b2b_vip'] },
  { name: 'signed-in', visibility: 'logged_in_only', allowedOrganizationIds: [], channels: ['pl_retail'] },
  {
    name: 'allow-listed to A',
    visibility: 'organization_restricted',
    allowedOrganizationIds: [TEST_ORGANIZATION_ID],
    channels: ['pl_retail'],
  },
  { name: 'off pl_retail', visibility: 'public', allowedOrganizationIds: [], channels: ['pl_b2b_vip'] },
];

describe('GET /api/v1/catalog/product-count — the audience and the channel', () => {
  let h: BackendServerHandle;
  let retail: SalesChannel;
  let categoryId: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    await seedOtherTestOrganization(h.em());
    const em = h.em();
    retail = (await em.findOne(SalesChannel, { code: 'pl_retail' }))!;
    const vip = (await em.findOne(SalesChannel, { code: 'pl_b2b_vip' }))!;
    expect(retail && vip, 'the harness seeds both channels').toBeTruthy();
    const channelId = { pl_retail: retail.id, pl_b2b_vip: vip.id };

    const category = em.create(Category, { name: 'Spec 221 audience', slug: CATEGORY });
    await em.persist(category).flush();
    await assignCategoriesToRestrictedChannels(em, [category.id]);
    categoryId = category.id;

    const conn = em.getConnection();
    for (const [i, f] of FIXTURES.entries()) {
      const product = em.create(Product, {
        sku: `T221A-${i}`,
        slug: `t221a-${i}`,
        type: 'simple',
        status: 'active',
        name: `Spec 221 audience ${f.name}`,
        description: 'Audience fixture.',
        visibility: f.visibility,
        allowedOrganizationIds: f.allowedOrganizationIds,
        attributeValues: {},
        createdAt: new Date(NEWEST - i * 1000),
      });
      await em.persist(product).flush();
      await conn.execute(`insert into product_categories (product_id, category_id) values (?, ?)`, [
        product.id,
        category.id,
      ]);
      for (const code of f.channels) {
        await conn.execute(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)`, [
          channelId[code],
          product.id,
        ]);
      }
    }
  }, 120_000);

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function count(channel: string, cookies?: Record<string, string>): Promise<number | null> {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/catalog/product-count?filter%5Bcategory%5D=${CATEGORY}`,
      headers: { 'x-sales-channel': channel },
      ...(cookies ? { cookies } : {}),
    });
    expect(res.statusCode, res.body).toBe(200);
    return productCountResponseSchema.parse(res.json()).totalItems;
  }

  const keyOf = (audience: string): string =>
    ProductCountCache.keyFor(
      { channelId: retail.id, languageCode: retail.defaultLanguage, categoryIds: [categoryId], attributeFilters: {} },
      audience,
    );

  it("counts an allow-listed product for its organisation's buyer and for nobody else", async () => {
    expect(await count('pl_retail')).toBe(1);
    expect(await count('pl_retail', SIGNED_IN)).toBe(3);
    expect(await count('pl_retail', SIGNED_IN_OTHER_ORG)).toBe(2);
    // Asked again, each audience is answered its own count from the cache.
    expect(await count('pl_retail')).toBe(1);
    expect(await count('pl_retail', SIGNED_IN_OTHER_ORG)).toBe(2);
    expect(await count('pl_retail', SIGNED_IN)).toBe(3);
  });

  it('keeps the count of a buyer whose organisation is on no allow-list under the signed-in audience', async () => {
    await count('pl_retail', SIGNED_IN_OTHER_ORG);
    expect(await h.redis.get(keyOf('auth'))).toBe('2');
    expect(await h.redis.get(keyOf(`org:${OTHER_TEST_ORGANIZATION_ID}`))).toBeNull();
    expect(await h.redis.get(keyOf(`org:${TEST_ORGANIZATION_ID}`))).toBe('3');
    expect(await h.redis.get(keyOf('anon'))).toBe('1');
    expect(keyOf('anon').startsWith(PRODUCT_COUNT_KEY_PREFIX)).toBe(true);
  });

  it("counts with the key's audience while the cached allow-listed set does not name the organisation yet", async () => {
    const allowListedKey = `${ALLOW_LISTED_ORGANIZATIONS_KEY_PREFIX}${retail.id}`;
    await h.redis.del(keyOf('auth'), keyOf(`org:${TEST_ORGANIZATION_ID}`));
    await h.redis.set(allowListedKey, '[]', 'EX', 300);

    // A's buyer asks first, under the signed-in key: the count kept there is every signed-in buyer's.
    expect(await count('pl_retail', SIGNED_IN)).toBe(2);
    expect(await h.redis.get(keyOf('auth'))).toBe('2');
    expect(await h.redis.get(keyOf(`org:${TEST_ORGANIZATION_ID}`))).toBeNull();
    expect(await count('pl_retail', SIGNED_IN_OTHER_ORG)).toBe(2);

    // The set is read again once it expires, and A's buyer has their own count.
    await h.redis.del(allowListedKey);
    expect(await count('pl_retail', SIGNED_IN)).toBe(3);
    expect(await count('pl_retail', SIGNED_IN_OTHER_ORG)).toBe(2);
  });

  it('does not count a product that is off the channel', async () => {
    // pl_retail holds `public`, never `off pl_retail`; pl_b2b_vip holds both of those.
    expect(await count('pl_retail')).toBe(1);
    expect(await count('pl_b2b_vip')).toBe(2);
  });
});
