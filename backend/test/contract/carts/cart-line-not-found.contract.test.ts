import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * A cart line that is not in the caller's cart answers exactly like a line id
 * that names no line: the same status, error code and message, on
 * `PATCH` / `DELETE /api/v1/cart/items/:itemId` and on
 * `POST /api/v1/cart/items/:itemId/save-to-shopping-list`.
 */

const PRODUCT_ID = '00000000-0000-4000-8000-000000000101';
const CUSTOMER = { b2b_session: 'stub-customer-session' };

interface Reply {
  status: number;
  code: unknown;
  message: unknown;
}

function replyOf(res: { statusCode: number; json: () => unknown }): Reply {
  const body = res.json() as { error?: { code?: unknown; message?: unknown } };
  return { status: res.statusCode, code: body.error?.code, message: body.error?.message };
}

describe('a cart line that is not in the caller\'s cart answers like an unknown line id', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  /** A line in another buyer's (anonymous) cart. */
  async function lineInAnotherBuyersCart(tag: string): Promise<string> {
    const add = await h.app.inject({
      method: 'POST',
      url: '/api/v1/cart/items',
      payload: { productId: PRODUCT_ID, quantity: 1 },
      cookies: { b2b_cart_anon: `anon-line-other-${tag}-${Date.now()}` },
    });
    expect(add.statusCode).toBe(200);
    return (add.json() as { data: { items: { id: string }[] } }).data.items[0]!.id;
  }

  /** A caller holding a cart of its own, so its own cart is not what is missing. */
  async function callerWithACart(tag: string): Promise<Record<string, string>> {
    const cookies = { b2b_cart_anon: `anon-line-caller-${tag}-${Date.now()}` };
    const add = await h.app.inject({
      method: 'POST',
      url: '/api/v1/cart/items',
      payload: { productId: PRODUCT_ID, quantity: 1 },
      cookies,
    });
    expect(add.statusCode).toBe(200);
    return cookies;
  }

  it('PATCH: a line in another buyer\'s cart gets the unknown-line reply', async () => {
    const otherLine = await lineInAnotherBuyersCart('patch');
    const cookies = await callerWithACart('patch');

    const unknown = replyOf(
      await h.app.inject({
        method: 'PATCH',
        url: `/api/v1/cart/items/${randomUUID()}`,
        payload: { quantity: 2 },
        cookies,
      }),
    );
    const other = replyOf(
      await h.app.inject({
        method: 'PATCH',
        url: `/api/v1/cart/items/${otherLine}`,
        payload: { quantity: 2 },
        cookies,
      }),
    );

    expect(unknown.status).toBe(404);
    expect(other).toEqual(unknown);
  });

  it('DELETE: a line in another buyer\'s cart gets the unknown-line reply', async () => {
    const otherLine = await lineInAnotherBuyersCart('delete');
    const cookies = await callerWithACart('delete');

    const unknown = replyOf(
      await h.app.inject({ method: 'DELETE', url: `/api/v1/cart/items/${randomUUID()}`, cookies }),
    );
    const other = replyOf(
      await h.app.inject({ method: 'DELETE', url: `/api/v1/cart/items/${otherLine}`, cookies }),
    );

    expect(unknown.status).toBe(404);
    expect(other).toEqual(unknown);
  });

  it('save-to-shopping-list: a line in another buyer\'s cart gets the unknown-line reply', async () => {
    const otherLine = await lineInAnotherBuyersCart('save');
    const create = await h.app.inject({
      method: 'POST',
      url: '/api/v1/shopping-lists',
      cookies: CUSTOMER,
      payload: { name: 'Cart line not found fixture' },
    });
    expect(create.statusCode).toBe(201);
    const listId = (create.json() as { data: { id: string } }).data.id;

    const save = async (itemId: string): Promise<Reply> =>
      replyOf(
        await h.app.inject({
          method: 'POST',
          url: `/api/v1/cart/items/${itemId}/save-to-shopping-list`,
          cookies: CUSTOMER,
          payload: { shoppingListId: listId },
        }),
      );

    const unknown = await save(randomUUID());
    const other = await save(otherLine);
    const malformed = await save('not-a-line-id');

    expect(unknown.status).toBe(404);
    expect(other).toEqual(unknown);
    expect(malformed).toEqual(unknown);
  });

  it('the owner still updates, saves and removes their own line', async () => {
    const add = await h.app.inject({
      method: 'POST',
      url: '/api/v1/cart/items',
      payload: { productId: PRODUCT_ID, quantity: 1 },
      cookies: CUSTOMER,
    });
    expect(add.statusCode).toBe(200);
    const itemId = (add.json() as { data: { items: { id: string }[] } }).data.items[0]!.id;

    const patch = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/cart/items/${itemId}`,
      payload: { quantity: 2 },
      cookies: CUSTOMER,
    });
    expect(patch.statusCode).toBe(200);

    const create = await h.app.inject({
      method: 'POST',
      url: '/api/v1/shopping-lists',
      cookies: CUSTOMER,
      payload: { name: 'Cart line owner fixture' },
    });
    const listId = (create.json() as { data: { id: string } }).data.id;
    const save = await h.app.inject({
      method: 'POST',
      url: `/api/v1/cart/items/${itemId}/save-to-shopping-list`,
      cookies: CUSTOMER,
      payload: { shoppingListId: listId },
    });
    expect(save.statusCode).toBe(204);

    const del = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/cart/items/${itemId}`,
      cookies: CUSTOMER,
    });
    expect(del.statusCode).toBe(200);
  });
});
