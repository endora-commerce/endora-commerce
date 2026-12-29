import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { CartApprovalLimit } from '@endora-commerce/contracts';
import { IDLE_CART_APPROVAL_LIMIT, cartApprovalLimitOf } from '../../lib/account/cart-approval-limit';
import { StorefrontApiError } from '../../lib/api/client';

/**
 * `specs/225-cart-approval-limit/` FR-002 — the approval limit above the carts on
 * `/organization/carts`: the form shows the stored limit, an emptied amount removes
 * it, and a refusal keeps what was typed.
 */
let locale = 'en-US';
let limit: CartApprovalLimit | null = null;
let readFailure: Error | null = null;
let saveFailure: Error | null = null;
const saved: Array<CartApprovalLimit | null> = [];
let permissions: string[] = [];

vi.mock('../../lib/session', () => ({
  getSessionCookie: async () => 'session',
  getAnonCartCookie: async () => null,
}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale,
    ctx: { locale },
    config: { currencies: [{ code: 'PLN' }, { code: 'EUR' }] },
    defaultCurrency: 'PLN',
  }),
}));
vi.mock('../../lib/i18n/navigation', () => ({
  localeRedirect: async (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock('../../lib/api/account', () => ({
  getMe: async () => ({
    customerAccount: { id: 'buyer-1', organizationRole: { id: 'r', kind: 'custom', name: 'Purchasing' }, permissions },
    organization: { id: 'org-1', name: 'Acme', isPersonal: false },
  }),
}));
vi.mock('../../lib/api/cart', () => ({
  listOrganizationCarts: async () => ({ data: [], meta: { page: 1, pageSize: 20, totalCount: 0 } }),
}));
vi.mock('../../lib/api/cart-approval-limit', () => ({
  getCartApprovalLimit: async () => {
    if (readFailure) throw readFailure;
    return limit;
  },
  setCartApprovalLimit: async (_session: string, _ctx: unknown, value: CartApprovalLimit | null) => {
    if (saveFailure) throw saveFailure;
    saved.push(value);
  },
}));

const { default: OrganizationCartsPage } = await import('../../app/(account)/organization/carts/page');
const { setCartApprovalLimitAction } = await import('../../app/(account)/organization/carts/actions');

async function render(searchParams: Record<string, string> = {}): Promise<string> {
  const tree = await OrganizationCartsPage({ searchParams: Promise.resolve(searchParams) });
  return renderToString(<>{tree}</>).replaceAll('<!-- -->', '');
}

function post(amount: string, currency = 'PLN') {
  const form = new FormData();
  form.set('amount', amount);
  form.set('currency', currency);
  return setCartApprovalLimitAction(IDLE_CART_APPROVAL_LIMIT, form);
}

beforeEach(() => {
  locale = 'en-US';
  limit = null;
  readFailure = null;
  saveFailure = null;
  saved.length = 0;
  permissions = ['carts.approve', 'carts.order_without_approval'];
});

describe('the approval limit on /organization/carts', () => {
  it.each([
    ['en-US', '1250.50'],
    ['pl-PL', '1250,50'],
  ])('shows the stored limit as %s writes it', async (l, shown) => {
    locale = l;
    limit = { amount: 1250.5, currency: 'EUR' };
    const html = await render();
    expect(html).toContain(`value="${shown}"`);
    expect(html).toMatch(/<option value="EUR" selected=""/);
  });

  it('is empty, in the store’s currency, when there is none', async () => {
    const html = await render();
    expect(html).toMatch(/name="amount"[^>]*value=""/);
    expect(html).toMatch(/<option value="PLN" selected=""/);
  });

  it.each([
    ['en-US', 'Up to PLN 250.00 net.', 'No limit is set.', 'you cannot change the limit'],
    ['pl-PL', 'Do 250,00 zł netto.', 'Limit nie jest ustawiony.', 'nie możesz zmienić limitu'],
  ])('is only read by an approver whose own carts need approval (%s)', async (l, current, none, why) => {
    locale = l;
    permissions = ['carts.approve'];
    limit = { amount: 250, currency: 'PLN' };
    const html = (await render()).replace(/\u00a0/g, ' ');
    expect(html).toContain(current);
    expect(html).toContain(why);
    expect(html).not.toContain('name="amount"');
    limit = null;
    expect(await render()).toContain(none);
  });

  it('confirms a save', async () => {
    expect(await render({ limit: 'saved' })).toContain('The limit was saved.');
    expect(await render()).not.toContain('The limit was saved.');
  });

  it('leaves the form out, not the carts, when the limit cannot be read', async () => {
    readFailure = new Error('down');
    const html = await render();
    expect(html).toContain('Could not load the approval limit.');
    expect(html).not.toContain('name="amount"');
    expect(html).toContain('No carts yet.');
  });
});

describe('saving the approval limit', () => {
  it.each([
    ['1 250,50', { amount: 1250.5, currency: 'PLN' }],
    ['300', { amount: 300, currency: 'PLN' }],
    ['  ', null],
  ])('sends %j', async (typed, sent) => {
    await expect(post(typed)).rejects.toThrow('redirect /organization/carts?limit=saved');
    expect(saved).toEqual([sent]);
  });

  it.each(['0', '-5', 'abc', '10,005', '1,250.50', '1e3'])('refuses %j and keeps it as typed', async (typed) => {
    expect(await post(typed)).toEqual({ error: 'AMOUNT_INVALID', typed: { amount: typed, currency: 'PLN' } });
    expect(saved).toEqual([]);
  });

  it('says why the API refused', async () => {
    saveFailure = new StorefrontApiError(403, 'ORGANIZATION_PERMISSION_REQUIRED', 'no');
    expect(await post('10')).toMatchObject({ error: 'ORGANIZATION_PERMISSION_REQUIRED' });
    saveFailure = new Error('down');
    expect(await post('10')).toMatchObject({ error: 'FAILED', typed: { amount: '10', currency: 'PLN' } });
  });

  it('reads an unknown currency as no limit it can send', () => {
    expect(cartApprovalLimitOf({ amount: '10', currency: '' })).toBeUndefined();
  });
});
