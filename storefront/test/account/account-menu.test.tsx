// @vitest-environment jsdom
import { act, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { cwd } from 'node:process';
import type { UrlLanguageState } from '../../lib/i18n/locale-path';

/**
 * Issue #3224 — the account menu does not fill the first screen of a phone, and every page of the
 * account area has one `h1`. Issue #3177 — signing in from the newsletter page leads back to it.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let pathname = '/account';
let search = '';
let newsletterOn = true;
let session: string | null = null;
const redirects: string[] = [];

vi.mock('next/navigation', () => ({ usePathname: () => pathname, useSearchParams: () => new URLSearchParams(search) }));
vi.mock('next/headers', () => ({ headers: async () => new Headers({ 'x-pathname': pathname }) }));
vi.mock('next/link', () => ({
  default: ({ href, children, onClick, ...rest }: { href: string; children: ReactNode; onClick?: (event: ReactMouseEvent) => void }) => (
    <a
      href={href}
      onClick={(event) => {
        event.preventDefault();
        onClick?.(event);
      }}
      {...rest}
    >
      {children}
    </a>
  ),
}));
vi.mock('../../lib/session', () => ({
  getSessionCookie: async () => session,
  clearSessionCookie: async () => undefined,
}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale: 'en-US',
    ctx: { locale: 'en-US' },
    modules: { isPresent: (id: string) => id !== 'newsletter' || newsletterOn, presentIds: [], absentIds: [] },
  }),
}));
vi.mock('../../lib/i18n/navigation', () => ({
  localeRedirect: async (to: string) => {
    redirects.push(to);
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock('../../lib/api/account', async () => {
  const { StorefrontApiError } = await import('../../lib/api/client');
  return {
    getMe: async () => {
      throw new StorefrontApiError(401, 'UNAUTHENTICATED', 'Sign in.');
    },
  };
});
vi.mock('../../lib/api/related-payers', () => ({ getRelatedPayersAvailability: async () => false }));
vi.mock('../../lib/api/returns-guest', () => ({ getGuestAvailability: async () => false }));

const { LocalePathProvider } = await import('../../lib/i18n/localized-link');
const { AccountMenu, currentAccountEntry } = await import('../../components/account/AccountMenu');
const { default: AccountLayout } = await import('../../app/(account)/layout');

const ENTRIES = [
  { href: '/account', label: 'Profile' },
  { href: '/account/notifications', label: 'Notifications' },
  { href: '/orders', label: 'Orders' },
  { href: '/organization', label: 'Organization' },
  { href: '/organization/carts?approval=pending', label: 'Carts to approve' },
];

let container: HTMLDivElement;
let root: Root;

const render = (): void =>
  act(() =>
    root.render(
      <AccountMenu entries={ENTRIES} label="Account menu">
        <button type="submit">Sign out</button>
      </AccountMenu>,
    ),
  );
const toggle = (): HTMLButtonElement => container.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
const menu = (): HTMLElement => container.querySelector<HTMLElement>(`#${toggle().getAttribute('aria-controls')!}`)!;

beforeEach(() => {
  pathname = '/account';
  search = '';
  newsletterOn = true;
  session = null;
  redirects.length = 0;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('the entry of the page (issue #3224)', () => {
  it.each([
    ['/account', 'Profile'],
    ['/account/notifications', 'Notifications'],
    // The profile is no parent of the other pages under `/account/`.
    ['/account/password', undefined],
    ['/orders/123', 'Orders'],
    ['/organization/carts/7', 'Organization'],
    ['/organization/members', 'Organization'],
    ['/ordersX', undefined],
  ])('%s belongs to %s', (path, label) => {
    expect(currentAccountEntry(ENTRIES, path)?.label).toBe(label);
  });

  it('marks Carts to approve for the carts that wait, not for all of them', () => {
    const at = (query: string) => currentAccountEntry(ENTRIES, '/organization/carts', new URLSearchParams(query))?.label;
    expect(at('approval=pending')).toBe('Carts to approve');
    expect(at('')).toBe('Organization');
  });
});

describe('the account menu (issue #3224)', () => {
  it('starts folded, and its button names the page the customer is on', () => {
    pathname = '/orders/123';
    render();
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(menu().dataset['open']).toBe('false');
    expect(toggle().textContent).toBe('Account menuOrders');
    expect(menu().querySelector('[aria-current]')?.textContent).toBe('Orders');
  });

  it('opens and folds with its button, the sign-out button inside', () => {
    render();
    act(() => toggle().click());
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(menu().dataset['open']).toBe('true');
    expect(menu().textContent).toContain('Sign out');
    act(() => toggle().click());
    expect(menu().dataset['open']).toBe('false');
  });

  it('folds when a link is followed, and keeps the focus on its button', () => {
    render();
    act(() => toggle().click());
    act(() => menu().querySelector<HTMLAnchorElement>('a[href="/orders"]')!.click());
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle());
  });
});

describe('the open menu and the address (issue #3224)', () => {
  it('folds when the page changes by another way than the menu, and leaves the focus alone', () => {
    pathname = '/orders';
    render();
    act(() => toggle().click());
    (document.activeElement as HTMLElement | null)?.blur();
    pathname = '/orders/7';
    render();
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(document.body);
    // Back again: still folded.
    pathname = '/orders';
    render();
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  });

  it.each(['ctrlKey', 'metaKey', 'shiftKey'] as const)('stays open for a click with %s, which opens the page elsewhere', (key) => {
    render();
    act(() => toggle().click());
    const link = menu().querySelector<HTMLAnchorElement>('a[href="/orders"]')!;
    act(() => void link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, [key]: true })));
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).not.toBe(toggle());
  });

  it('knows the page under a language prefix', () => {
    pathname = '/pl/orders/7';
    const urlState = {
      languages: [
        { languageCode: 'en-US', prefix: 'en', isDefault: true },
        { languageCode: 'pl-PL', prefix: 'pl', isDefault: false },
      ],
      aliases: [],
      current: 'pl-PL',
    } as unknown as UrlLanguageState;
    act(() =>
      root.render(
        <LocalePathProvider value={urlState}>
          <AccountMenu entries={ENTRIES} label="Menu konta">
            {null}
          </AccountMenu>
        </LocalePathProvider>,
      ),
    );
    expect(menu().querySelector('[aria-current]')?.textContent).toBe('Orders');
  });
});

describe('signing in from the newsletter page (issue #3177)', () => {
  it('leads back to it for a visitor who is signed out, and for one whose session has ended', async () => {
    pathname = '/newsletter';
    await expect(AccountLayout({ children: null })).rejects.toThrow();
    session = 'ended';
    await expect(AccountLayout({ children: null })).rejects.toThrow();
    expect(redirects).toEqual(['/login?next=/newsletter', '/session-expired?next=/newsletter']);
  });

  it('leads to the profile while the newsletter module is off: there is no page to come back to', async () => {
    pathname = '/newsletter';
    newsletterOn = false;
    await expect(AccountLayout({ children: null })).rejects.toThrow();
    session = 'ended';
    await expect(AccountLayout({ children: null })).rejects.toThrow();
    expect(redirects).toEqual(['/login?next=/account', '/session-expired?next=/account']);
  });

  it('leads to the profile from any other page, as before', async () => {
    pathname = '/orders';
    await expect(AccountLayout({ children: null })).rejects.toThrow();
    session = 'ended';
    await expect(AccountLayout({ children: null })).rejects.toThrow();
    expect(redirects).toEqual(['/login?next=/account', '/session-expired?next=/account']);
  });
});

describe('the headings of the account area (issue #3224)', () => {
  const ROOT = join(cwd(), 'app/(account)');
  const pages = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory() ? pages(join(dir, entry.name)) : entry.name === 'page.tsx' ? [join(dir, entry.name)] : [],
    );

  it('gives every page an h1, its own or its component’s', () => {
    const without = pages(ROOT).filter((file) => {
      const source = readFileSync(file, 'utf8');
      // `AddressBook` and `OffPlatformForm` render the page's heading; a redirect renders nothing.
      return !/<h1[\s>]|<AddressBook|<OffPlatformForm/.test(source) && /return \(/.test(source);
    });
    expect(without).toEqual([]);
    expect(readFileSync(join(cwd(), 'components/account/AddressBook.tsx'), 'utf8')).toContain('<h1>');
  });
});

describe('signing in on the way to a withdrawal from a contract (issue #905)', () => {
  it.each(['/withdraw', '/orders/0f0e0d0c-0b0a-4908-8706-050403020100/withdraw'])('leads back to %s', async (path) => {
    pathname = path;
    await expect(AccountLayout({ children: null })).rejects.toThrow();
    session = 'ended';
    await expect(AccountLayout({ children: null })).rejects.toThrow();
    expect(redirects).toEqual([`/login?next=${encodeURIComponent(path)}`, `/session-expired?next=${path}`]);
  });
});
