// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The product card's buttons follow the shop's toggles on every store. A store closed to anonymous
 * visitors answers the toggles to a signed-in buyer only, so they are read on the server with the
 * buyer's session; when they cannot be read, no button is offered.
 */

const BUTTONS_PATH = '/api/v1/storefront/settings/product-card-buttons';
let session: string | null = 'buyer';
let closed = true;
let broken = false;
let calls: Array<{ path: string; cookie: string | null }> = [];

vi.mock('../../lib/session', () => ({
  getSessionCookie: async () => session,
  getAnonCartCookie: async () => null,
  setAnonCartCookie: async () => undefined,
}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    ctx: { salesChannelCode: `channel-${closed ? 'closed' : 'open'}`, ...(session ? { viewerSession: session } : {}) },
  }),
}));
vi.mock('../../lib/api/account', () => ({ getMe: async () => null }));
vi.mock('../../lib/shoppingListMembership', () => ({
  invalidateShoppingListMembership: () => undefined,
  loadShoppingListMembership: async () => ({ listId: null, byProduct: new Map() }),
}));
vi.mock('../../lib/actions/shoppingList', () => ({}));

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  session = 'buyer';
  closed = true;
  broken = false;
  calls = [];
  vi.resetModules();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
    const cookie = new Headers(init?.headers).get('cookie');
    calls.push({ path: new URL(String(url)).pathname, cookie });
    if (broken) return json(500, { error: { code: 'INTERNAL', message: 'x' } });
    if (closed && !cookie?.includes('b2b_session=buyer')) {
      return json(403, { error: { code: 'SALES_CHANNEL_SIGN_IN_REQUIRED', message: 'x' } });
    }
    return json(200, { data: { showAddToCart: true, showAddToShoppingList: true, showAddToQuote: false } });
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('getProductCardStateAction', () => {
  it('reads the toggles as the buyer on a store closed to anonymous visitors', async () => {
    const { getProductCardStateAction } = await import('../../lib/actions/cart');
    expect((await getProductCardStateAction()).buttons).toEqual({
      showAddToCart: true,
      showAddToShoppingList: true,
      showAddToQuote: false,
    });
    expect(calls.at(-1)).toEqual({ path: BUTTONS_PATH, cookie: 'b2b_session=buyer' });
  });

  it('reads them without a session on an open store', async () => {
    closed = false;
    session = null;
    const { getProductCardStateAction } = await import('../../lib/actions/cart');
    expect((await getProductCardStateAction()).buttons?.showAddToQuote).toBe(false);
    expect(calls.map((call) => call.cookie)).toEqual([null]);
  });

  it('answers null when they cannot be read', async () => {
    broken = true;
    const { getProductCardStateAction } = await import('../../lib/actions/cart');
    expect((await getProductCardStateAction()).buttons).toBeNull();
  });
});

describe('the card', () => {
  let host: HTMLDivElement;
  let root: Root;
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  async function card(): Promise<void> {
    const { ProductCardActions } = await import('../../components/ProductCardActions');
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => {
      root.render(
        <ProductCardActions
          productId="p-1"
          productSlug="drill"
          productName="Drill"
          buyable
          locale="en-US"
          presence={{ shoppingLists: true, quoteRequests: true, comparisons: true }}
        />,
      );
    });
    await vi.waitFor(() => expect(calls.length).toBeGreaterThan(0));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  }

  it('leaves out the button the shop switched off', async () => {
    await card();
    expect(host.querySelectorAll('button')).toHaveLength(2);
  });

  it('offers no button when the toggles cannot be read', async () => {
    broken = true;
    await card();
    expect(host.querySelectorAll('button')).toHaveLength(0);
  });
});
