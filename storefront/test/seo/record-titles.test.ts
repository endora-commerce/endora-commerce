import type { Metadata } from 'next';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Issue #3797 — the page of one record carries its number, and nothing of a person: a title stays in
 * the browser's history, on a shared computer too. And where the shop's name comes from.
 */
const ID = '6f0f3c1e-8a55-4c43-9d53-0b8f4e3f7a11';
const PERSON = { firstName: 'Zofia', lastName: 'Nowak', email: 'zofia@example.test' };

const state = {
  locale: 'pl-PL',
  shop: 'Acme' as string | Error,
  anonymousAccess: true,
  channel: 'Acme Trade' as string | null,
  session: 's' as string | undefined,
  fail: false,
  overrides: {} as Record<string, string>,
};
const answer = <T,>(value: T) => async (): Promise<T> => {
  if (state.fail) throw new Error('down');
  return value;
};

vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale: state.locale,
    ctx: { locale: state.locale },
    modules: { isPresent: () => true },
    anonymousAccess: state.anonymousAccess,
    salesChannelName: state.channel,
  }),
}));
vi.mock('../../lib/session', async (original) => ({
  ...(await original<typeof import('../../lib/session')>()),
  getSessionCookie: async () => state.session,
}));
vi.mock('../../lib/api/shop', () => ({
  getShopInfo: async () => {
    if (state.shop instanceof Error) throw state.shop;
    return { name: state.shop };
  },
}));
vi.mock('../../lib/i18n/messages', async (original) => {
  const real = await original<typeof import('../../lib/i18n/messages')>();
  return { ...real, tForLocale: (locale: string) => (key: never) => state.overrides[key] ?? real.tForLocale(locale)(key) };
});
vi.mock('../../lib/api/orders', async (original) => ({
  ...(await original<object>()),
  getMyOrder: answer({ businessId: 'ZAM-17', customer: PERSON }),
}));
vi.mock('../../lib/api/related-payers', async (original) => ({
  ...(await original<object>()),
  getPaidOrder: answer({ businessId: 'ZAM-18', placedBy: PERSON }),
}));
vi.mock('../../lib/api/rfq', async (original) => ({
  ...(await original<object>()),
  getRfqById: answer({ businessId: 'RFQ-3', customer: PERSON }),
}));
vi.mock('../../lib/api/returns', async (original) => ({
  ...(await original<object>()),
  getMyReturn: answer({ kind: 'return', rmaNumber: 'RMA-9', reference: null, contact: PERSON }),
}));
vi.mock('../../lib/api/returns-guest', async (original) => ({
  ...(await original<object>()),
  getTrackedCase: answer({ rmaNumber: null, reference: 'R-5', contact: PERSON }),
}));

type Page = { generateMetadata: (props: never) => Promise<Metadata> };
const PAGES = {
  order: () => import('../../app/(account)/orders/[id]/page'),
  paidOrder: () => import('../../app/(account)/paid-orders/[id]/page'),
  quote: () => import('../../app/(account)/quote-requests/[id]/page'),
  return: () => import('../../app/(account)/returns/[id]/page'),
  tracked: () => import('../../app/returns/track/[token]/page'),
};
async function head(page: keyof typeof PAGES, id = ID): Promise<Metadata> {
  const { generateMetadata } = (await PAGES[page]()) as unknown as Page;
  return generateMetadata({ params: Promise.resolve({ id, token: 'secret-token' }) } as never);
}

beforeEach(() => {
  Object.assign(state, { locale: 'pl-PL', shop: 'Acme', anonymousAccess: true, channel: 'Acme Trade', session: 's', fail: false, overrides: {} });
});

describe('the title of one record (issue #3797)', () => {
  it.each([
    ['order', 'Zamówienie ZAM-17 · Acme'],
    ['paidOrder', 'Zamówienie ZAM-18 · Acme'],
    ['quote', 'Zapytanie #RFQ-3 · Acme'],
    ['return', 'Zwrot RMA-9 · Acme'],
    ['tracked', 'Reklamacja R-5 · Acme'],
  ] as const)('%s carries its number, and the page stays out of the index', async (page, title) => {
    expect(await head(page)).toEqual({ title, robots: { index: false, follow: false } });
  });

  it('names the page in general when the record cannot be read, and for a visitor who is not signed in', async () => {
    state.fail = true;
    expect((await head('order')).title).toBe('Zamówienia · Acme');
    state.fail = false;
    state.session = undefined;
    expect((await head('order')).title).toBe('Zamówienia · Acme');
    state.session = 's';
    expect((await head('order', 'not-an-id')).title).toBe('Zamówienia · Acme');
  });
});

describe("the shop's name in a title", () => {
  const cart = async () => (await (await import('../../app/(commerce)/cart/page')).generateMetadata()).title;
  const home = async () => (await import('../../lib/seo/page-title')).layoutTitle();

  it('is the shop name setting', async () => {
    expect(await cart()).toBe('Twój koszyk · Acme');
    expect(await home()).toBe('Acme');
  });

  it("is the operator's own text on the home page, and everywhere while the setting is empty", async () => {
    state.overrides = { 'chrome.layout.title': 'Acme – narzędzia' };
    expect(await home()).toBe('Acme – narzędzia');
    expect(await cart()).toBe('Twój koszyk · Acme');
    state.shop = '';
    expect(await cart()).toBe('Twój koszyk · Acme – narzędzia');
  });

  it('is the name the header shows when there is none, and when it cannot be read', async () => {
    state.shop = '  ';
    expect(await cart()).toBe('Twój koszyk · Industria');
    state.shop = new Error('down');
    expect(await cart()).toBe('Twój koszyk · Industria');
  });

  it('is the channel name on a store closed to visitors, which keeps its contact details from them', async () => {
    Object.assign(state, { shop: '', anonymousAccess: false });
    expect(await cart()).toBe('Twój koszyk · Acme Trade');
  });
});
