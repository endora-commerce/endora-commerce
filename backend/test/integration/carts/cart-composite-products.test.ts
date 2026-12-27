import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { CartWritePort } from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { seedCartOrganization, type CartFixtureOrganization } from '../../helpers/cart-approval-roles.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID } from '../../helpers/seed-catalog.js';

/**
 * Issue #3376 — a bundle or a grouped set became one cart line of the parent
 * product, so the order did not say what to ship. The storefront's product page
 * always added the products it consists of; every other path did not.
 */

const SENTENCE = {
  en: 'This product is a set, so it cannot be added to the cart on its own. Open its product page, choose what it contains and add it there.',
  pl: 'Ten produkt jest zestawem, dlatego nie można dodać do koszyka jego samego. Otwórz stronę produktu, wybierz zawartość zestawu i dodaj go stamtąd.',
} as const;

describe('a set without its products is no cart line (issue #3376)', () => {
  let h: BackendServerHandle;
  let org: CartFixtureOrganization;
  let buyer: { id: string; cookie: string };
  let channelId: string;
  let typeBefore: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    org = await seedCartOrganization(h, {
      label: 'Issue 3376',
      approvalRequired: false,
      members: { BUYER: 'administrator' },
    });
    buyer = org.actors['BUYER']!;
    channelId = (await sql<{ id: string }>(`select "id" from "sales_channels" where "code" = 'pl_retail'`))[0]!.id;
    typeBefore = (await sql<{ type: string }>(`select "type" from "products" where "id" = ?`, [SEED_PRODUCT_102_ID]))[0]!.type;
  }, 60_000);

  afterAll(async () => {
    await setType(typeBefore);
    org?.release();
    await teardownBackendServer(h);
  });

  beforeEach(async () => {
    await sql(`delete from "carts" where "customer_account_id" = ?`, [buyer.id]);
  });

  async function sql<T>(statement: string, params: unknown[] = []): Promise<T[]> {
    return (await h.em().getConnection().execute(statement, params)) as T[];
  }

  const setType = (type: string) => sql(`update "products" set "type" = ? where "id" = ?`, [type, SEED_PRODUCT_102_ID]);

  function call(method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>, language: 'en' | 'pl' = 'en') {
    return h.app.inject({
      method,
      url,
      cookies: { b2b_session: buyer.cookie },
      headers: {
        'x-sales-channel': 'pl_retail',
        'accept-language': language,
        ...(payload ? { 'content-type': 'application/json' } : {}),
      },
      ...(payload ? { payload } : {}),
    });
  }

  async function cartProducts(): Promise<string[]> {
    const rows = await sql<{ product_id: string }>(
      `select i."product_id" from "cart_items" i join "carts" c on c."id" = i."cart_id"
        where c."customer_account_id" = ? and c."status" = 'active' order by i."created_at"`,
      [buyer.id],
    );
    return rows.map((row) => row.product_id);
  }

  describe.each(['bundle', 'grouped'] as const)('%s', (type) => {
    beforeAll(() => setType(type));

    it.each(['en', 'pl'] as const)('POST /cart/items refuses it and names the product page (%s)', async (language) => {
      const res = await call('POST', '/api/v1/cart/items', { productId: SEED_PRODUCT_102_ID, quantity: 1 }, language);
      expect(res.statusCode, res.body).toBe(422);
      expect((res.json() as { error: unknown }).error).toMatchObject({
        code: 'CART_PRODUCT_COMPOSITE',
        message: SENTENCE[language],
        details: { productId: SEED_PRODUCT_102_ID, productType: type },
      });
      expect(await cartProducts()).toEqual([]);
    });

    it('quick order adds the other lines and reports the set', async () => {
      const res = await call('POST', '/api/v1/quick-order/build', {
        target: 'cart',
        items: [
          { productId: SEED_PRODUCT_102_ID, quantity: 1 },
          { productId: SEED_PRODUCT_101_ID, quantity: 1 },
        ],
      });
      expect(res.statusCode, res.body).toBe(200);
      expect((res.json() as { data: { rejected: unknown[] } }).data.rejected).toMatchObject([
        { index: 0, reason: 'refused', code: 'CART_PRODUCT_COMPOSITE' },
      ]);
      expect(await cartProducts()).toEqual([SEED_PRODUCT_101_ID]);
    });

    it('a shopping list adds the other lines and names the set as skipped', async () => {
      const list = await call('POST', '/api/v1/shopping-lists', { name: `Set ${randomUUID().slice(0, 8)}` });
      expect(list.statusCode, list.body).toBe(201);
      const listId = (list.json() as { data: { id: string } }).data.id;
      for (const productId of [SEED_PRODUCT_102_ID, SEED_PRODUCT_101_ID]) {
        const added = await call('POST', `/api/v1/shopping-lists/${listId}/items`, { productId, quantity: 1 });
        expect(added.statusCode, added.body).toBeLessThan(300);
      }
      const res = await call('POST', `/api/v1/shopping-lists/${listId}/convert-to-cart`, {});
      expect(res.statusCode, res.body).toBe(200);
      expect((res.json() as { data: unknown }).data).toMatchObject({
        added: 1,
        skipped: [{ productId: SEED_PRODUCT_102_ID, reason: 'composite_product' }],
      });
      expect(await cartProducts()).toEqual([SEED_PRODUCT_101_ID]);
    });

    it('a reorder leaves it out and says why; an accepted quote keeps its agreed line', async () => {
      const port = h.container.resolve<CartWritePort>('cartWritePort');
      const ctx = { customerAccountId: buyer.id, organizationId: org.organizationId, salesChannelId: channelId };
      const lines = [SEED_PRODUCT_102_ID, SEED_PRODUCT_101_ID].map((productId) => ({
        productId,
        quantity: 1,
        unitPrice: '10',
        currency: 'PLN',
      }));
      const reorder = await withSystemScope('test: reorder', () =>
        port.replaceItemsForCustomer(ctx, lines, { dropUnorderable: true }),
      );
      expect(reorder.unorderable).toEqual([{ productId: SEED_PRODUCT_102_ID, variantId: null, reason: 'composite' }]);
      expect(await cartProducts()).toEqual([SEED_PRODUCT_101_ID]);

      await withSystemScope('test: quote', () =>
        port.replaceItemsForCustomer(ctx, lines, { sourceQuoteRequestId: randomUUID() }),
      );
      expect(await cartProducts()).toEqual([SEED_PRODUCT_102_ID, SEED_PRODUCT_101_ID]);
    });
  });
});
