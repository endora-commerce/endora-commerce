// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Issue #3211 — a link inside the shop can end on a page of another language. What the root layout
 * rendered stays as it was, so the page is loaded anew, once.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let currentPath = '/';
vi.mock('next/navigation', () => ({ usePathname: () => currentPath }));

const { ReloadOnLanguageChange } = await import('../../components/ReloadOnLanguageChange');
const { LocalePathProvider } = await import('../../lib/i18n/localized-link');

const reload = vi.fn();
let root: Root;

function show(path: string, current: string, polishPrefixed = true): void {
  currentPath = path;
  const languages = [
    { languageCode: 'pl-PL', prefix: 'pl', prefixed: polishPrefixed, isDefault: true },
    { languageCode: 'en-US', prefix: 'en', prefixed: true, isDefault: false },
  ];
  act(() =>
    root.render(
      <LocalePathProvider value={{ languages, aliases: [], current }}>
        <ReloadOnLanguageChange />
      </LocalePathProvider>,
    ),
  );
}

beforeEach(() => {
  root = createRoot(document.createElement('div'));
  vi.stubGlobal('location', { reload });
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
  reload.mockReset();
});

describe('ReloadOnLanguageChange', () => {
  it('loads a page of another language anew', () => {
    show('/en/cart', 'en-US');
    show('/pl/o-nas', 'en-US');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('knows the default language without a prefix', () => {
    show('/en/cart', 'en-US', false);
    show('/o-nas', 'en-US', false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['within a language', '/pl/cart', '/pl/o-nas', 'pl-PL', true],
    ['within the unprefixed default language', '/cart', '/o-nas', 'pl-PL', false],
    ['to an address that names no language', '/en/cart', '/cart', 'en-US', true],
  ])('does nothing %s', (_name, from, to, current, polishPrefixed) => {
    show(from, current, polishPrefixed);
    show(to, current, polishPrefixed);
    expect(reload).not.toHaveBeenCalled();
  });

  it('never acts on the first render, so a load cannot cause another', () => {
    show('/pl/o-nas', 'en-US');
    show('/pl/o-nas', 'en-US');
    expect(reload).not.toHaveBeenCalled();
  });
});
