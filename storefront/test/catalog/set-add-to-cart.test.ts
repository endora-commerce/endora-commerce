import { afterEach, describe, expect, it, vi } from 'vitest';
import { addCartItems } from '../../lib/api/cart';

/** Issue #3558 — the members of a set go to the basket in one request, so a refusal leaves no half of it. */
describe('addCartItems', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends every line at once and hands back the visitor’s new cookie', async () => {
    const fetched = vi.fn(async (_url: unknown, _init?: RequestInit) => {
      const headers = new Headers({ 'content-type': 'application/json' });
      headers.append('set-cookie', 'b2b_cart_anon=anon-1; Path=/; HttpOnly');
      return new Response(JSON.stringify({ data: { id: 'cart', items: [] } }), { status: 200, headers });
    });
    vi.stubGlobal('fetch', fetched);
    const lines = [{ productId: 'mug', quantity: 1 }, { productId: 'shirt', variantId: 'red', quantity: 2 }];
    const result = await addCartItems({ session: null, anon: null }, lines);
    expect(result.newAnonCookie).toBe('anon-1');
    expect(fetched).toHaveBeenCalledTimes(1);
    const [url, init] = fetched.mock.calls[0]!;
    expect(String(url)).toContain('/api/v1/cart/items/batch');
    expect(JSON.parse(String(init?.body))).toEqual({ lines });
  });
});
