import { readFileSync } from 'node:fs';
import { renderToString } from 'react-dom/server';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { MeResult } from '../../lib/api/account';

/**
 * Issue #3706 — the orders, order, paid-orders and returns pages are a `.b2b-auth` card, and the
 * account panel they render in is already one: a card inside a card, which took a phone's width.
 * The same pages' root, and its `h1` and muted `p` rules, are what a guest's page outside the panel
 * keeps as its card, so the panel flattens the card it holds rather than each page dropping it.
 */

vi.mock('next/navigation', () => ({
  usePathname: () => '/orders',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  },
}));
vi.mock('../../lib/session', () => ({
  getSessionCookie: async () => 'session-cookie',
  getAnonCartCookie: async () => undefined,
  clearSessionCookie: async () => undefined,
}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale: 'en-US',
    ctx: { locale: 'en-US', salesChannelCode: 'pl_retail' },
    modules: { isPresent: () => true, presentIds: [], absentIds: [] },
    urlState: { languages: [], aliases: [], current: 'en-US' },
  }),
}));
const me = {
  customerAccount: {
    id: 'acc-1',
    organizationId: 'org-1',
    email: 'anna@example.com',
    firstName: 'Anna',
    lastName: 'Example',
    organizationRole: { id: 'r1', kind: 'administrator', name: 'Administrator' },
    permissions: [],
    emailVerifiedAt: null,
    twoFactorEnabled: false,
  },
  organization: { id: 'org-1', name: 'Acme', isPersonal: false },
  impersonation: null,
} as unknown as MeResult;
vi.mock('../../lib/api/account', () => ({ getMe: async () => me }));
vi.mock('../../lib/api/auth', () => ({ logoutCustomer: async () => undefined }));
vi.mock('../../lib/api/cart', () => ({ listOrganizationCarts: async () => ({ meta: { totalCount: 0 } }) }));
vi.mock('../../lib/api/customer-notifications', () => ({ getUnreadNotificationCount: async () => 0 }));
vi.mock('../../lib/api/related-payers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/api/related-payers')>()),
  getRelatedPayersAvailability: async () => true,
}));

const { default: AccountLayout } = await import('../../app/(account)/layout');

const css = readFileSync(new URL('../../app/globals.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const ruleOf = (selector: string): string | undefined =>
  css.match(new RegExp(`(?:^|[}\\s])${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`))?.[1];

describe('a page card inside the account panel (issue #3706)', () => {
  it('the page root is a direct child of the panel, which the flattening rule selects', async () => {
    const html = renderToString(
      <>{(await AccountLayout({ children: <div className="b2b-auth max-w-[720px]">page</div> })) as ReactNode}</>,
    );
    expect(html).toContain('<div class="b2b-account__panel"><div class="b2b-auth max-w-[720px]">page</div></div>');
  });

  it('the panel takes the card off a page root inside it: no margin, border, padding, radius or own surface', () => {
    const flat = ruleOf('.b2b-account__panel > .b2b-auth');
    expect(flat, 'the rule').toBeDefined();
    for (const utility of ['m-0', 'border-0', 'p-0', 'rounded-none', 'bg-transparent']) expect(flat).toMatch(new RegExp(`\\b${utility}\\b`));
    // A root without a width of its own is not held to the sign-in card's 480px.
    expect(flat).toMatch(/max-w-\[720px\]/);
  });

  it('a page outside the panel (a guest\'s return, sign-in) keeps its card', () => {
    expect(ruleOf('.b2b-auth')).toMatch(/rounded-lg border border-line bg-surface p-\[28px\]/);
  });
});
