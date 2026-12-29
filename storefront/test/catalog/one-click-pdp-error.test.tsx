import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { StorefrontApiError } from '../../lib/api/client';
import { ONE_CLICK_IDLE, type OneClickResult } from '../../lib/oneClickState';
import { actionsOf, form, redirectOf } from '../url-errors/actions';
import { tForLocale } from '../../lib/i18n/messages';

/**
 * Issue #2626 — a refused one-click buy stays on the PDP with an error next to
 * the button, instead of redirecting to `/cart?error=`. Success still redirects.
 */

let locale = 'en-US';
let ordered: unknown[] = [];
let failure: Error | null = null;
let placed: unknown = null;
let session: string | null = 'session';

vi.mock('../../lib/session', () => ({
  getSessionCookie: async () => session,
  getAnonCartCookie: async () => null,
  setAnonCartCookie: async () => undefined,
}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale,
    ctx: { locale, salesChannelCode: 'web' },
    modules: { isPresent: () => true, presentIds: [], absentIds: [] },
  }),
}));
vi.mock('../../lib/i18n/navigation', () => ({
  localeRedirect: async (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock('../../lib/api/quick-order', () => ({
  getOneClickEligibility: async () => ({ enabled: true }),
  placeOneClickOrder: async (_session: string, input: unknown) => {
    ordered.push(input);
    if (failure) throw failure;
    return placed;
  },
}));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => (session ? { value: session } : undefined) }),
}));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('../../lib/api/account', () => ({
  getMe: async () => ({
    customerAccount: {
      id: 'm1',
      permissions: ['quick_order.one_click', 'carts.order_without_approval', 'carts.create'],
      organizationRole: { id: 'r1', kind: 'custom', name: 'Buyer' },
    },
    organization: { name: 'Acme', canTransact: true, status: 'active', moderationMessage: null, isPersonal: false },
    impersonation: null,
  }),
}));
vi.mock('../../app/(catalog)/p/[slug]/resolution', () => ({
  productIdForKey: async () => 'p1',
  productById: async () => ({
    id: 'p1',
    slug: 'bolt',
    name: 'Bolt',
    sku: 'BOLT-1',
    type: 'simple',
    categories: [],
    variants: [],
    assets: [],
    gallery: null,
    primaryAssetUrl: null,
    price: { amount: 10, currency: 'PLN' },
    resolvedPrice: {
      basePrice: { amount: '10.0000', currency: 'PLN' },
      salePrice: null,
      displayMode: 'net_only',
    },
    packagingUnits: [],
    minOrderQuantity: null,
    description: null,
    attributeValues: {},
    links: null,
    paths: { canonical: '/p/bolt' },
    structuredDataJsonLd: {},
  }),
  alternateLanguages: () => null,
}));
vi.mock('../../lib/api/rfq', () => ({
  getStorefrontQuoteRequestSettings: async () => ({ showAddToQuoteOnPdp: false }),
}));
vi.mock('../../lib/api/inventory', () => ({ getStorefrontProductStock: async () => null }));
vi.mock('../../lib/api/pricing', () => ({
  PRICING_UNAVAILABLE: 'pricing-unavailable',
  getResolvedPrice: async () => ({
    basePrice: { amount: '10.0000', currency: 'PLN' },
    salePrice: null,
    displayMode: 'net_only',
  }),
}));
vi.mock('../../lib/api/cart', () => ({ addCartItem: async () => ({}) }));
vi.mock('../../components/Hook', () => ({ Hook: () => null }));
vi.mock('../../components/CompareToggle', () => ({ CompareToggle: () => null }));
vi.mock('../../components/ProductBuyActions', () => ({ ProductBuyActions: () => null }));
vi.mock('../../components/AddToShoppingListButton', () => ({ AddToShoppingListButton: () => null }));

const { default: ProductPage } = await import('../../app/(catalog)/p/[slug]/page');

async function oneClickAction(): Promise<(prev: OneClickResult, data: FormData) => Promise<OneClickResult>> {
  const tree = await ProductPage({ params: Promise.resolve({ slug: 'bolt' }) });
  const actions = actionsOf(tree);
  const action = actions.get('oneClickAction');
  if (!action) throw new Error(`oneClickAction not found; have ${[...actions.keys()].join(',')}`);
  return action as (prev: OneClickResult, data: FormData) => Promise<OneClickResult>;
}

beforeEach(() => {
  locale = 'en-US';
  failure = null;
  ordered = [];
  placed = { order: { id: 'ord-1' }, nextAction: null };
  session = 'session';
});

describe('OneClickBuyButton', () => {
  it('uses useActionState, CartSubmitButton pending, and an alert for the refusal', () => {
    const source = readFileSync(resolve(import.meta.dirname, '../../components/OneClickBuyButton.tsx'), 'utf8');
    expect(source).toContain('useActionState');
    expect(source).toContain('CartSubmitButton');
    expect(source).toContain('role="alert"');
  });
});

describe.each(['en-US', 'pl-PL'] as const)('oneClickAction stays on the PDP (%s)', (pageLocale) => {
  beforeEach(() => {
    locale = pageLocale;
  });

  it('returns an error state for STOCK_UNAVAILABLE and does not redirect to /cart', async () => {
    failure = new StorefrontApiError(409, 'STOCK_UNAVAILABLE', 'Only 2 left in stock.');
    const action = await oneClickAction();
    const result = await action(ONE_CLICK_IDLE, form({ productId: 'p1', quantity: '5' }));
    expect(result).toEqual({ status: 'error', message: 'Only 2 left in stock.' });
  });

  it('returns a LIMIT_INSUFFICIENT refusal without redirecting to /cart', async () => {
    failure = new StorefrontApiError(422, 'LIMIT_INSUFFICIENT', 'Credit limit exceeded.', undefined, {
      availableAmount: 10,
      orderTotal: 50,
      currency: 'PLN',
    });
    const action = await oneClickAction();
    const result = await action(ONE_CLICK_IDLE, form({ productId: 'p1', quantity: '5' }));
    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.message).toBe('Credit limit exceeded.');
    }
  });

  it('returns ONE_CLICK_UNAVAILABLE on the PDP without redirecting to /cart', async () => {
    failure = new StorefrontApiError(422, 'ONE_CLICK_UNAVAILABLE', 'One-click buy is not available.', undefined, {
      code: 'missing_defaults',
      reason: 'missing_defaults',
    });
    const action = await oneClickAction();
    const result = await action(ONE_CLICK_IDLE, form({ productId: 'p1', quantity: '5' }));
    expect(result).toEqual({ status: 'error', message: 'One-click buy is not available.' });
  });

  it('returns an error for MISSING_PRODUCT instead of redirecting to /cart', async () => {
    const action = await oneClickAction();
    const result = await action(ONE_CLICK_IDLE, form({}));
    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.message).toBe(tForLocale(pageLocale)('product.oneClickFailed'));
    }
  });
});

describe('oneClickAction orders what the page showed (issue #3810)', () => {
  it('passes the quantity, the packaging unit and the variant', async () => {
    const action = await oneClickAction();
    await redirectOf(() => action(ONE_CLICK_IDLE, form({ productId: 'p1', variantId: 'v1', packagingUnitId: 'u1', quantity: '3' })));
    expect(ordered).toEqual([{ productId: 'p1', variantId: 'v1', packagingUnitId: 'u1', quantity: 3 }]);
  });

  it.each(['', '0', '-1', '2.5', 'x'])('orders nothing for the quantity "%s"', async (quantity) => {
    const action = await oneClickAction();
    const result = await action(ONE_CLICK_IDLE, form({ productId: 'p1', quantity }));
    expect(result).toEqual({ status: 'error', message: tForLocale('en-US')('product.oneClickFailed') });
    expect(ordered).toEqual([]);
  });
});

describe('oneClickAction success still redirects', () => {
  it('goes to the order page when there is no gateway', async () => {
    placed = { order: { id: 'ord-9' }, nextAction: null };
    const action = await oneClickAction();
    await expect(redirectOf(() => action(ONE_CLICK_IDLE, form({ productId: 'p1', quantity: '5' })))).resolves.toBe(
      // Issue #3286 — the marker the order page thanks for.
      '/orders/ord-9?placed=1',
    );
  });

  it('goes to the gateway URL when payment asks for it', async () => {
    placed = {
      order: { id: 'ord-9' },
      nextAction: { kind: 'redirect_to_gateway', url: 'https://pay.example/checkout' },
    };
    const action = await oneClickAction();
    await expect(redirectOf(() => action(ONE_CLICK_IDLE, form({ productId: 'p1', quantity: '5' })))).resolves.toBe(
      'https://pay.example/checkout',
    );
  });

  it('still sends a guest to /login', async () => {
    // Resolve the action while signed in (the button only mounts with a session),
    // then clear the cookie so the action itself sends the guest to /login.
    const action = await oneClickAction();
    session = null;
    await expect(redirectOf(() => action(ONE_CLICK_IDLE, form({ productId: 'p1', quantity: '5' })))).resolves.toBe('/login');
  });
});

describe('the product page one-click form', () => {
  it('no longer redirects a refusal to /cart?error=', () => {
    const source = readFileSync(resolve(import.meta.dirname, '../../app/(catalog)/p/[slug]/page.tsx'), 'utf8');
    expect(source).toContain('oneClickAction,');
    // The one-click catch must not send the buyer to the cart.
    const oneClickBlock = source.slice(source.indexOf('async function oneClickAction'), source.indexOf('async function addGroupedToCartAction'));
    expect(oneClickBlock).not.toContain('/cart?error=');
  });
});
