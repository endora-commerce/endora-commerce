import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import {
  seedTwoChannelBasket,
  type TwoChannelBasket,
} from '../../helpers/two-channel-basket-fixture.js';

/**
 * Issue #2562 — `POST /api/v1/cart/items/:itemId/save-to-shopping-list` takes
 * the same lines `PATCH` / `DELETE /api/v1/cart/items/:itemId` take: a line of
 * the caller's basket on the request's channel. A line of the same customer's
 * basket on another channel answers like a line id that names no line, and the
 * list gains nothing.
 */

const BUYER = { b2b_session: 'stub-customer-session' };

interface Reply {
  status: number;
  code: unknown;
  message: unknown;
}

function replyOf(res: { statusCode: number; body: string; json: () => unknown }): Reply {
  // A saved line answers 204 with no body.
  const body = (res.body === '' ? {} : res.json()) as { error?: { code?: unknown; message?: unknown } };
  return { status: res.statusCode, code: body.error?.code, message: body.error?.message };
}

describe('save-to-shopping-list takes only a line of the basket on the request channel', () => {
  let h: BackendServerHandle;
  let fx: TwoChannelBasket;
  let lineOnA: string;
  let lineOnB: string;

  function on(code: string, method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>) {
    return h.app.inject({
      method,
      url,
      headers: {
        'x-sales-channel': code,
        ...(payload !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      cookies: BUYER,
      ...(payload !== undefined ? { payload } : {}),
    });
  }

  async function lineOn(code: string, quantity: number): Promise<string> {
    const add = await on(code, 'POST', '/api/v1/cart/items', { productId: fx.productId, quantity });
    expect(add.statusCode, add.body).toBe(200);
    const items = (add.json() as { data: { items: { id: string; productId: string }[] } }).data.items;
    return items.find((i) => i.productId === fx.productId)!.id;
  }

  async function newList(code: string, name: string): Promise<string> {
    const create = await on(code, 'POST', '/api/v1/shopping-lists', { name });
    expect(create.statusCode, create.body).toBe(201);
    return (create.json() as { data: { id: string } }).data.id;
  }

  async function listItems(code: string, listId: string): Promise<Array<{ productId: string; quantity: number }>> {
    const res = await on(code, 'GET', `/api/v1/shopping-lists/${listId}`);
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: { items: Array<{ productId: string; quantity: number }> } }).data.items;
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = await seedTwoChannelBasket(h, 'save-to-list');
    lineOnA = await lineOn(fx.a.code, 2);
    lineOnB = await lineOn(fx.b.code, 5);
  }, 60_000);

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('the customer holds a separate basket on each channel', async () => {
    const a = (await on(fx.a.code, 'GET', '/api/v1/cart')).json() as { data: { id: string } };
    const b = (await on(fx.b.code, 'GET', '/api/v1/cart')).json() as { data: { id: string } };
    expect(a.data.id).not.toBe(b.data.id);
  });

  it('a line of the basket on another channel answers like an unknown line id and adds nothing', async () => {
    const listId = await newList(fx.b.code, `Other channel line ${randomUUID().slice(0, 8)}`);
    const save = async (itemId: string): Promise<Reply> =>
      replyOf(
        await on(fx.b.code, 'POST', `/api/v1/cart/items/${itemId}/save-to-shopping-list`, {
          shoppingListId: listId,
        }),
      );

    const unknown = await save(randomUUID());
    const other = await save(lineOnA);

    expect(unknown.status).toBe(404);
    expect(unknown.code).toBe(ERROR_CODES.NOT_FOUND);
    expect(other).toEqual(unknown);
    expect(await listItems(fx.b.code, listId)).toEqual([]);
  });

  it('PATCH answers that line the same way, so the routes agree', async () => {
    const patch = async (itemId: string): Promise<Reply> =>
      replyOf(
        await h.app.inject({
          method: 'PATCH',
          url: `/api/v1/cart/items/${itemId}`,
          headers: { 'x-sales-channel': fx.b.code, 'content-type': 'application/json' },
          cookies: BUYER,
          payload: { quantity: 3 },
        }),
      );
    const unknown = await patch(randomUUID());
    expect(unknown.status).toBe(404);
    expect(await patch(lineOnA)).toEqual(unknown);
  });

  it('a line of the basket on the request channel is saved with its quantity', async () => {
    const listId = await newList(fx.b.code, `Same channel line ${randomUUID().slice(0, 8)}`);
    const save = await on(fx.b.code, 'POST', `/api/v1/cart/items/${lineOnB}/save-to-shopping-list`, {
      shoppingListId: listId,
    });
    expect(save.statusCode, save.body).toBe(204);

    const items = await listItems(fx.b.code, listId);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ productId: fx.productId, quantity: 5 });
  });

  it('the other channel\'s line is still saved on its own channel', async () => {
    const listId = await newList(fx.a.code, `Own channel line ${randomUUID().slice(0, 8)}`);
    const save = await on(fx.a.code, 'POST', `/api/v1/cart/items/${lineOnA}/save-to-shopping-list`, {
      shoppingListId: listId,
    });
    expect(save.statusCode, save.body).toBe(204);

    const items = await listItems(fx.a.code, listId);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ productId: fx.productId, quantity: 2 });
  });
});
