import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * `CartService.updateItem` / `removeItem` — a line that is not in the caller's
 * cart is refused with the same `HttpError` as a line id that names no line:
 * the same status, code and message.
 *
 * Compared at the service, not only over HTTP: the error envelope replaces a
 * `NOT_FOUND` message with one registered sentence when `_i18n` is composed,
 * so the written message is what an in-process caller, and a composition
 * without that sentence, reads.
 */

const PRODUCT_ID = '00000000-0000-4000-8000-000000000101';

interface Refusal {
  status: unknown;
  code: unknown;
  message: unknown;
}

async function refusalOf(run: () => Promise<unknown>): Promise<Refusal> {
  try {
    await run();
  } catch (error) {
    const e = error as { statusCode?: unknown; code?: unknown; message?: unknown };
    return { status: e.statusCode, code: e.code, message: e.message };
  }
  throw new Error('expected the call to be refused');
}

describe('CartService: a line that is not in the caller\'s cart is refused like an unknown line id', () => {
  let h: BackendServerHandle;
  let channelId: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    channelId = (await h.salesChannels.resolver.getSystemDefault()).id;
  }, 60_000);

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function anonymousBuyerWithALine(tag: string): Promise<{ token: string; lineId: string }> {
    const token = `anon-svc-line-${tag}-${randomUUID()}`;
    const add = await h.app.inject({
      method: 'POST',
      url: '/api/v1/cart/items',
      payload: { productId: PRODUCT_ID, quantity: 1 },
      cookies: { b2b_cart_anon: token },
    });
    expect(add.statusCode).toBe(200);
    const lineId = (add.json() as { data: { items: { id: string }[] } }).data.items[0]!.id;
    return { token, lineId };
  }

  function anonymousActor(token: string) {
    return { anonymousToken: token, anonymousSalesChannelId: channelId };
  }

  it('updateItem: a line in another buyer\'s cart', async () => {
    const other = await anonymousBuyerWithALine('update-other');
    const caller = await anonymousBuyerWithALine('update-caller');
    const service = h.cartService()!;

    const unknown = await refusalOf(() =>
      service.updateItem(anonymousActor(caller.token), randomUUID(), 2),
    );
    const foreign = await refusalOf(() =>
      service.updateItem(anonymousActor(caller.token), other.lineId, 2),
    );

    expect(unknown).toEqual({ status: 404, code: 'NOT_FOUND', message: 'Cart item not found.' });
    expect(foreign).toEqual(unknown);
  });

  it('removeItem: a line in another buyer\'s cart', async () => {
    const other = await anonymousBuyerWithALine('remove-other');
    const caller = await anonymousBuyerWithALine('remove-caller');
    const service = h.cartService()!;

    const unknown = await refusalOf(() =>
      service.removeItem(anonymousActor(caller.token), randomUUID()),
    );
    const foreign = await refusalOf(() =>
      service.removeItem(anonymousActor(caller.token), other.lineId),
    );

    expect(unknown).toEqual({ status: 404, code: 'NOT_FOUND', message: 'Cart item not found.' });
    expect(foreign).toEqual(unknown);
  });

  it('the owner still updates and removes their own line', async () => {
    const owner = await anonymousBuyerWithALine('owner');
    const service = h.cartService()!;

    const updated = await service.updateItem(anonymousActor(owner.token), owner.lineId, 2);
    expect(updated.items.find((i) => i.id === owner.lineId)?.quantity).toBe(2);

    const removed = await service.removeItem(anonymousActor(owner.token), owner.lineId);
    expect(removed.items.some((i) => i.id === owner.lineId)).toBe(false);
  });
});
