// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The product card's buttons follow the shop's toggles on every store. A store closed to anonymous
 * visitors answers the toggles to a signed-in buyer only, so they are read on the server with the
 * buyer's session. A read that fails is asked again twice; when none answers, every button shows,
 * since the toggles are a matter of display and the backend guards every action.
 */

const BUTTONS_PATH = '/api/v1/storefront/settings/product-card-buttons';
let session: string | null = 'buyer';
let closed = true;
/** How many reads of the toggles fail before one answers. */
let failures = 0;
let sessionReadFails = false;
let calls: Array<{ path: string; cookie: string | null }> = [];
/** The buyer's default list: item ids by product and variant. */
let onList = new Map<string, string>();

vi.mock('../../lib/session', () => ({
  getSessionCookie: async () => {
    if (sessionReadFails) throw new Error('no cookies');
    return session;
  },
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
  loadShoppingListMembership: async () => ({ listId: null, byLine: onList }),
  membershipKey: (productId: string, variantId?: string) => `${productId}|${variantId ?? ''}`,
}));
vi.mock('../../lib/actions/shoppingList', () => ({}));

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  session = 'buyer';
  closed = true;
  failures = 0;
  sessionReadFails = false;
  calls = [];
  onList = new Map();
  vi.resetModules();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
    const cookie = new Headers(init?.headers).get('cookie');
    calls.push({ path: new URL(String(url)).pathname, cookie });
    if (failures > 0) {
      failures -= 1;
      return json(500, { error: { code: 'INTERNAL', message: 'x' } });
    }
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

  it('answers null for toggles it cannot read, beside the abilities', async () => {
    failures = 1;
    const { getProductCardStateAction } = await import('../../lib/actions/cart');
    const { VISITOR_ABILITIES } = await import('../../lib/commerce-permissions');
    expect(await getProductCardStateAction()).toEqual({ buttons: null, abilities: VISITOR_ABILITIES });
  });

  it('keeps the toggles when the abilities cannot be read', async () => {
    sessionReadFails = true;
    const { getProductCardStateAction } = await import('../../lib/actions/cart');
    const { VISITOR_ABILITIES } = await import('../../lib/commerce-permissions');
    const state = await getProductCardStateAction();
    expect(state.buttons?.showAddToQuote).toBe(false);
    expect(state.abilities).toEqual(VISITOR_ABILITIES);
  });
});

describe('the card', () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
  });

  async function card(needsVariant = false): Promise<void> {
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
          needsVariant={needsVariant}
          locale="en-US"
          presence={{ shoppingLists: true, quoteRequests: true, comparisons: true }}
        />,
      );
    });
    await settle(50);
  }

  /** Let `ms` of the retry timers pass, with the reads they start. */
  async function settle(ms: number): Promise<void> {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  const buttons = (): number => host.querySelectorAll('button').length;

  it('leaves out the button the shop switched off, on a closed store', async () => {
    await card();
    expect(buttons()).toBe(2);
  });

  it('leads to the product page to choose a variant instead of adding (#3558)', async () => {
    await card(true);
    expect(buttons()).toBe(0);
    const link = host.querySelector('a');
    expect(link?.getAttribute('href')).toContain('/p/drill#variants');
    expect(link?.getAttribute('aria-label')).toBe('Choose a variant: Drill');
  });

  it('marks a product that is on the list', async () => {
    onList = new Map([['p-1|', 'item-1']]);
    await card();
    expect(host.querySelector('button[aria-pressed]')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('offers nothing to save or remove for a product sold in variants, whatever is on the list (#3842)', async () => {
    onList = new Map([['p-1|', 'item-1'], ['p-1|v-red', 'item-2']]);
    await card(true);
    expect(buttons()).toBe(0);
  });

  it('asks again after a failed read, and then shows the right buttons on the same page', async () => {
    failures = 1;
    await card();
    expect(buttons()).toBe(0);
    await settle(1_000);
    expect(buttons()).toBe(2);
    expect(calls.at(-1)).toEqual({ path: BUTTONS_PATH, cookie: 'b2b_session=buyer' });
  });

  it('shows every button when no read answers', async () => {
    failures = Number.POSITIVE_INFINITY;
    await card();
    await settle(1_000);
    expect(buttons()).toBe(0);
    await settle(3_000);
    expect(buttons()).toBe(3);
    expect(calls.filter((call) => call.path === BUTTONS_PATH)).toHaveLength(3);
  });
});
