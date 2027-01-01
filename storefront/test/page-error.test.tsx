// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import PageError from '../app/error';
import GlobalError from '../app/global-error';
import { localeOfPath } from '../lib/i18n/document-locale';

/** Issue #2916 — the page a visitor gets when a render failed: it says so, in their language, and offers a retry. */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const error = Object.assign(new Error('internal detail'), { digest: '12345' });

afterEach(() => {
  document.body.innerHTML = '';
  document.documentElement.removeAttribute('lang');
  window.history.replaceState(null, '', '/');
});

describe('app/error.tsx', () => {
  it.each([
    ['en-US', 'We could not load this page.', 'Try again'],
    ['pl-PL', 'Nie udało się wczytać tej strony.', 'Spróbuj ponownie'],
  ])('speaks the language of the document (%s)', (lang, heading, retry) => {
    document.documentElement.lang = lang;
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    act(() => root.render(<PageError error={error} />));
    expect(host.querySelector('h1')!.textContent).toBe(heading);
    expect(host.querySelector('button')!.textContent).toBe(retry);
    // Not the failed page's own title, which on a product reads "Product not found".
    expect(document.title).toBe(heading);
    expect(host.textContent).toContain('12345');
    expect(host.textContent).not.toContain('internal detail');
    act(() => root.unmount());
  });
});

describe('app/global-error.tsx', () => {
  it('takes the language from the address, and is not indexed', () => {
    window.history.replaceState(null, '', '/pl/catalog');
    const html = renderToString(<GlobalError error={error} />);
    expect(html).toContain('<html lang="pl-PL"');
    expect(html).toContain('Nie udało się wczytać tej strony.');
    expect(html).toContain('<meta name="robots" content="noindex"/>');
  });

  it.each([
    ['/pl/catalog', 'pl-PL'],
    ['/pl-pl', 'pl-PL'],
    ['/en', 'en-US'],
    ['/plants', 'en-US'],
    ['/', 'en-US'],
    ['', 'en-US'],
  ])('localeOfPath(%s) is %s', (path, locale) => {
    expect(localeOfPath(path)).toBe(locale);
  });
});
