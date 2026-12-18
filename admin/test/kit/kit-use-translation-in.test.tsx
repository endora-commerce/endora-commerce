import type { ReactElement, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { TranslationProvider, useTranslationIn } from '@endora-commerce/admin-kit/i18n';
import type { Bundle } from '@endora-commerce/admin-kit/i18n';

/**
 * Issue #2582 — `useTranslationIn(scope, language)`: a module's wording in a
 * language other than the administrator's, as a document canvas needs it for
 * the tree being edited. That language's bundle is fetched once per session;
 * English stands in while it loads, when it cannot be read and for a key it
 * lacks; the `scope.key` placeholder is the last answer.
 */

const ENGLISH: Bundle = {
  acme: {
    'heading.rest': 'Other items',
    'heading.only': 'English only',
    'count.one': '{count} item',
    'count.other': '{count} items',
  },
};
const POLISH: Bundle = {
  acme: {
    'heading.rest': 'Pozostałe pozycje',
    'count.one': '{count} pozycja',
    'count.few': '{count} pozycje',
    'count.many': '{count} pozycji',
    'count.other': '{count} pozycji',
  },
};

let fetchSpy: ReturnType<typeof vi.fn>;
const bundlesOf: Record<string, Bundle | Error> = {};

beforeEach(() => {
  fetchSpy = vi.fn(async (url: string) => {
    const language = new URL(url).searchParams.get('language') ?? '';
    const found = bundlesOf[language];
    if (!found || found instanceof Error) {
      return new Response(JSON.stringify({ error: { code: 'INTERNAL', message: 'down' } }), { status: 503 });
    }
    return new Response(JSON.stringify({ data: { language, bundles: found } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  vi.stubGlobal('fetch', fetchSpy);
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const key of Object.keys(bundlesOf)) delete bundlesOf[key];
});

function wrapperFor(admin: 'en' | 'pl'): (props: { children: ReactNode }) => ReactElement {
  return ({ children }) => (
    <TranslationProvider
      language={admin}
      initialBundle={admin === 'pl' ? POLISH : ENGLISH}
      {...(admin === 'en' ? {} : { initialFallbackBundle: ENGLISH })}
    >
      <>{children}</>
    </TranslationProvider>
  );
}

const requested = (): string[] =>
  fetchSpy.mock.calls.map(([url]) => new URL(String(url)).searchParams.get('language') ?? '');

describe('useTranslationIn', () => {
  it('answers English while the target bundle loads, then the target’s wording', async () => {
    bundlesOf['de'] = {
      acme: { 'heading.rest': 'Weitere Positionen', 'count.one': '{count} Position', 'count.other': '{count} Positionen' },
    };
    const { result } = renderHook(() => useTranslationIn('acme', 'de-DE'), { wrapper: wrapperFor('en') });
    expect(result.current('heading.rest')).toBe('Other items');
    await waitFor(() => expect(result.current('heading.rest')).toBe('Weitere Positionen'));
    expect(result.current.plural('count', 3)).toBe('3 Positionen');
    expect(result.current.plural('count', 1)).toBe('1 Position');
    // A key the target lacks reads English; a key nobody has, the placeholder.
    expect(result.current('heading.only')).toBe('English only');
    expect(result.current('heading.none')).toBe('acme.heading.none');
    expect(requested()).toEqual(['de']);
  });

  it('fetches a language once per session, whichever canvas asks', async () => {
    bundlesOf['fr'] = { acme: { 'heading.rest': 'Autres articles' } };
    const first = renderHook(() => useTranslationIn('acme', 'fr-FR'), { wrapper: wrapperFor('en') });
    await waitFor(() => expect(first.result.current('heading.rest')).toBe('Autres articles'));
    const second = renderHook(() => useTranslationIn('acme', 'fr-CA'), { wrapper: wrapperFor('en') });
    await waitFor(() => expect(second.result.current('heading.rest')).toBe('Autres articles'));
    expect(requested()).toEqual(['fr']);
  });

  it('reads the administrator’s own language, and English, from the loaded bundles without a fetch', () => {
    const polish = renderHook(() => useTranslationIn('acme', 'pl-PL'), { wrapper: wrapperFor('pl') });
    expect(polish.result.current('heading.rest')).toBe('Pozostałe pozycje');
    expect(polish.result.current.plural('count', 5)).toBe('5 pozycji');
    const english = renderHook(() => useTranslationIn('acme', 'en-GB'), { wrapper: wrapperFor('pl') });
    expect(english.result.current('heading.rest')).toBe('Other items');
    expect(english.result.current.plural('count', 2)).toBe('2 items');
    const none = renderHook(() => useTranslationIn('acme', null), { wrapper: wrapperFor('en') });
    expect(none.result.current('heading.rest')).toBe('Other items');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('stays English when the target bundle cannot be read, and tries again next time', async () => {
    bundlesOf['it'] = new Error('down');
    const failed = renderHook(() => useTranslationIn('acme', 'it-IT'), { wrapper: wrapperFor('en') });
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    // Let the refused read settle before asking again.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(failed.result.current('heading.rest')).toBe('Other items');
    expect(failed.result.current.plural('count', 2)).toBe('2 items');
    bundlesOf['it'] = { acme: { 'heading.rest': 'Altri articoli' } };
    const retried = renderHook(() => useTranslationIn('acme', 'it-IT'), { wrapper: wrapperFor('en') });
    await waitFor(() => expect(retried.result.current('heading.rest')).toBe('Altri articoli'));
    expect(requested()).toEqual(['it', 'it']);
  });

  it('says which language answers: English while the target loads, the target once it has arrived', async () => {
    bundlesOf['nl'] = { acme: { 'heading.rest': 'Overige artikelen' } };
    const { result } = renderHook(() => useTranslationIn('acme', 'nl-NL'), { wrapper: wrapperFor('en') });
    expect(result.current.answering).toBe('en');
    expect(result.current.ready).toBe(false);
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.answering).toBe('nl');
  });

  it('is ready at once for a language the loaded bundles hold', () => {
    const polish = renderHook(() => useTranslationIn('acme', 'pl-PL'), { wrapper: wrapperFor('pl') });
    expect([polish.result.current.answering, polish.result.current.ready]).toEqual(['pl', true]);
    const english = renderHook(() => useTranslationIn('acme', 'en-US'), { wrapper: wrapperFor('pl') });
    expect([english.result.current.answering, english.result.current.ready]).toEqual(['en', true]);
  });

  it('never becomes ready when the target bundle cannot be read', async () => {
    bundlesOf['sv'] = new Error('down');
    const { result } = renderHook(() => useTranslationIn('acme', 'sv-SE'), { wrapper: wrapperFor('en') });
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect([result.current.answering, result.current.ready]).toEqual(['en', false]);
  });
});
