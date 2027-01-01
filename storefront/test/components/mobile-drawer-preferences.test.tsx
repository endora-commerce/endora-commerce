// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChannelUrlLanguage } from '@endora-commerce/contracts';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Issue #2144 — below 877px the topbar (and its language switcher) is hidden.
 * The mobile drawer must offer every channel language via the same
 * `LocaleSwitcher` / `LocaleLinks` surface the desktop strip uses, plus the
 * currency switcher that also lived only in the topbar.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
};

let currentPath = '/pl/search';
let currentSearch = 'q=wiertarka';
vi.mock('next/navigation', () => ({
  usePathname: () => currentPath,
  useSearchParams: () => new URLSearchParams(currentSearch),
  useRouter: () => ({ refresh: () => {}, push: () => {}, prefetch: () => {} }),
}));
vi.mock('../../lib/dictionary/DictionaryProvider', () => ({
  useDictionary: () => ({
    locale: 'pl-PL',
    languages: [
      { code: 'pl-PL', label: 'Polish', nativeLabel: 'Polski' },
      { code: 'en-US', label: 'English (US)', nativeLabel: 'English' },
    ],
    currencies: [
      { code: 'PLN', label: 'Polish Złoty', symbol: 'zł', sortOrder: 1 },
      { code: 'EUR', label: 'Euro', symbol: '€', sortOrder: 2 },
    ],
    countries: [],
    resolveByCode: async () => null,
  }),
}));

const { MegamenuMobileDrawer } = await import('../../components/Megamenu/MegamenuMobileDrawer');
const { LocaleSwitcher, CurrencySwitcher } = await import('../../components/HeaderPreferenceSwitchers');
const { LocalePathProvider } = await import('../../lib/i18n/localized-link');

const plEn: ChannelUrlLanguage[] = [
  { languageCode: 'pl-PL', prefix: 'pl', prefixed: true, isDefault: true },
  { languageCode: 'en-US', prefix: 'en', prefixed: true, isDefault: false },
];

const labels = {
  open: 'Open menu',
  close: 'Close menu',
  title: 'Menu',
  seeAll: 'See all',
  allIn: 'All in {label}',
  account: 'Account',
  login: 'Sign in',
  go: 'Go',
};

let host: HTMLElement | null = null;
let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host?.remove();
  host = null;
});

beforeEach(() => {
  currentPath = '/pl/search';
  currentSearch = 'q=wiertarka';
});

function mountOpen(): HTMLElement {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <LocalePathProvider value={{ languages: plEn, aliases: [], current: 'pl-PL' }}>
        <MegamenuMobileDrawer
          megamenu={{ items: [] } as never}
          labels={labels}
          preferences={
            <>
              <CurrencySwitcher currency="PLN" label="Currency:" id="b2b-currency-drawer" />
              <LocaleSwitcher label="Language" homeLabel="Home" />
            </>
          }
        />
      </LocalePathProvider>,
    ),
  );
  const trigger = host.querySelector('button[aria-label="Open menu"]') as HTMLButtonElement;
  act(() => trigger.click());
  return host;
}

describe('mobile drawer preferences (issue #2144)', () => {
  it('offers every channel language in .mm__prefs, current marked by aria-current', () => {
    const el = mountOpen();
    const nav = el.querySelector('.mm__prefs nav[aria-label="Language"]');
    expect(nav).not.toBeNull();
    expect(nav?.className).toContain('industria-topbar__switcher');
    expect(nav?.querySelector('a[aria-current="page"]')?.textContent).toBe('Polski');
    expect(nav?.querySelector('a[hreflang="en-US"]')?.getAttribute('href')).toBe(
      '/en/search?q=wiertarka',
    );
    expect(nav?.querySelector('a[hreflang="pl-PL"]')?.getAttribute('href')).toBe(
      '/pl/search?q=wiertarka',
    );
  });

  it('also offers the currency switcher that the topbar hid', () => {
    const el = mountOpen();
    const select = el.querySelector('.mm__prefs #b2b-currency-drawer');
    expect(select).not.toBeNull();
    expect(el.querySelector('label[for="b2b-currency-drawer"]')?.textContent).toBe('Currency:');
  });

  it('does not render preferences while the drawer is closed', () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() =>
      root!.render(
        <LocalePathProvider value={{ languages: plEn, aliases: [], current: 'pl-PL' }}>
          <MegamenuMobileDrawer
            megamenu={{ items: [] } as never}
            labels={labels}
            preferences={<LocaleSwitcher label="Language" homeLabel="Home" />}
          />
        </LocalePathProvider>,
      ),
    );
    expect(host.querySelector('nav[aria-label="Language"]')).toBeNull();
  });
});

describe('drawer preference styles (issue #2144)', () => {
  const css = readFileSync(resolve(__dirname, '../../app/globals.css'), 'utf8');

  function rule(selector: string): string {
    const body = new RegExp(
      `${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`,
    ).exec(css)?.[1];
    if (body === undefined) throw new Error(`no rule for ${selector}`);
    return body;
  }

  it('pins a 24×24 px floor and a hover underline on language links', () => {
    const link = rule('.mm__prefs .industria-topbar__switcher a');
    expect(link).toMatch(/min-height:\s*24px/);
    expect(link).toMatch(/min-width:\s*24px/);
    expect(rule('.mm__prefs .industria-topbar__switcher a:hover')).toMatch(/underline/);
  });

  it('pins the currency select to the light drawer surface, not the dark topbar ink', () => {
    const select = rule('.mm__prefs .industria-topbar__switcher select');
    expect(select).toMatch(/min-height:\s*24px/);
    expect(select).toMatch(/var\(--surface\)/);
    expect(select).toMatch(/var\(--ink-900\)/);
  });
});
