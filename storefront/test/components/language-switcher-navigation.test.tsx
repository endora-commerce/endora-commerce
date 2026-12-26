// @vitest-environment jsdom
import { act } from 'react';
import { renderToString } from 'react-dom/server';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/**
 * Issue #2880 — the header is not rendered again when the visitor moves on inside the shop, so the
 * addresses the server gave it for the first page must not be offered on the next one.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let currentPath = '/en/c/drill-drivers';
vi.mock('next/navigation', () => ({
  usePathname: () => currentPath,
  useRouter: () => ({}),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('../../lib/dictionary/DictionaryProvider', () => ({ useDictionary: () => ({ languages: [] }) }));

const { LocaleSwitcher } = await import('../../components/HeaderPreferenceSwitchers');
const { PageLanguagePathsMarker } = await import('../../components/PageLanguagePathsMarker');
const { LocalePathProvider } = await import('../../lib/i18n/localized-link');

const languages = [
  { languageCode: 'pl-PL', prefix: 'pl', prefixed: true, isDefault: true },
  { languageCode: 'en-US', prefix: 'en', prefixed: true, isDefault: false },
];
const drills = { 'pl-PL': '/pl/c/wiertarki', 'en-US': '/en/c/drill-drivers' };

let host: HTMLDivElement;
let root: Root;

function show(path: string, paths: Record<string, string>): void {
  currentPath = path;
  act(() =>
    root.render(
      <LocalePathProvider value={{ languages, aliases: [], current: 'en-US' }}>
        <LocaleSwitcher label="Language" homeLabel="Home" paths={paths} />
      </LocalePathProvider>,
    ),
  );
}
const polish = (): string | null => host.querySelector('a[hreflang="pl-PL"]')!.getAttribute('href');

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.head.innerHTML = '';
  document.querySelector('[data-page-language-paths]')?.remove();
});

it('drops the first page\'s addresses on the next page, and takes them again on the way back', () => {
  show('/en/c/drill-drivers', drills);
  expect(polish()).toBe('/pl/c/wiertarki');
  show('/en/cart', drills);
  expect(polish()).toBe('/pl/cart');
  show('/en/c/drill-drivers', drills);
  expect(polish()).toBe('/pl/c/wiertarki');
});

it('takes the next page\'s addresses from its head', () => {
  show('/en/c/drill-drivers', drills);
  document.head.innerHTML = '<link rel="alternate" hreflang="pl-PL" href="https://shop.example.com/pl/p/wiertarka">';
  show('/en/p/drill', drills);
  expect(polish()).toBe('/pl/p/wiertarka');
});

it('follows new addresses the server sends for the page it renders again', () => {
  show('/en/c/drill-drivers', drills);
  show('/en/p/drill', { 'pl-PL': '/pl/p/wiertarka' });
  expect(polish()).toBe('/pl/p/wiertarka');
});

/** What the next page's own HTML holds. */
function pageNames(paths: Record<string, string>): void {
  const page = document.createElement('div');
  page.innerHTML = renderToString(<PageLanguagePathsMarker paths={paths} />);
  document.body.append(...page.childNodes);
}

it('leads to the home page in a language the next page does not have (issue #3040)', () => {
  show('/en/c/drill-drivers', drills);
  pageNames({ 'en-US': '/en/p/drill' });
  show('/en/p/drill', drills);
  expect(polish()).toBe('/pl');
});

it('takes an address the head leaves out from the page itself', () => {
  show('/en/c/drill-drivers', drills);
  pageNames({ 'pl-PL': '/pl/p/wiertarka', 'en-US': '/en/p/drill' });
  show('/en/p/drill', drills);
  expect(polish()).toBe('/pl/p/wiertarka');
});

it('swaps the prefix on a page whose marker cannot be read', () => {
  show('/en/c/drill-drivers', drills);
  document.body.insertAdjacentHTML('beforeend', '<span data-page-language-paths="{"></span>');
  show('/en/cart', drills);
  expect(polish()).toBe('/pl/cart');
});
