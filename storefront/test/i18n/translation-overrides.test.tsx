import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { StorefrontTranslationOverridesResponseSchema, storefrontTranslationCacheTags } from '@endora-commerce/contracts';

/**
 * Spec 206 WP-8 (`specs/206-module-translation-overrides/`, FR-003, FR-052, FR-054, T080) — an
 * operator's storefront wording reaches the page in server-rendered output and in client
 * components, without a rebuild and without a second copy of the catalogue.
 *
 * The backend surface (`GET /api/v1/i18n/storefront-overrides`, WP-7) is mocked here at the
 * `fetch` boundary, in the shape `StorefrontTranslationOverridesResponseSchema` fixes.
 *
 * React's `cache` is memoised per test, which is what it does per request inside a React
 * Server Components render; outside one (this runner, the SSR pass of a client component, the
 * browser) it memoises nothing. `beforeEach` starting a new memo is a new request.
 */

const requestMemo = new Map<unknown, Map<string, unknown>>();

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    cache: <A extends unknown[], R>(fn: (...args: A) => R) =>
      (...args: A): R => {
        let perFn = requestMemo.get(fn);
        if (!perFn) {
          perFn = new Map();
          requestMemo.set(fn, perFn);
        }
        const key = JSON.stringify(args);
        if (!perFn.has(key)) perFn.set(key, fn(...args));
        return perFn.get(key) as R;
      },
  };
});

const { loadTranslationOverrides } = await import('../../lib/i18n/overrides');
const { tForLocale, MESSAGES } = await import('../../lib/i18n/messages');
const { TranslationOverridesProvider, useTranslator } = await import('../../lib/i18n/translation-overrides');
const { SignOutButton } = await import('../../components/account/SignOutButton');

type Answer = { status: number; body: unknown } | Error;

/** The backend's answers by `language` + `salesChannel` query, as WP-7 serves them. */
let answers: Map<string, Answer>;
const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
  const url = new URL(String(input));
  const key = `${url.searchParams.get('language')}|${url.searchParams.get('salesChannel') ?? ''}`;
  const answer = answers.get(key) ?? { status: 404, body: { error: { code: 'NOT_FOUND', message: 'Not found' } } };
  if (answer instanceof Error) throw answer;
  return new Response(JSON.stringify(answer.body), {
    status: answer.status,
    headers: { 'content-type': 'application/json' },
  });
});

function delta(language: string, channel: string | null, entries: Record<string, string>): Answer {
  const body = { data: { language, channel, revision: 7, entries } };
  StorefrontTranslationOverridesResponseSchema.parse(body);
  return { status: 200, body };
}

beforeEach(() => {
  requestMemo.clear();
  answers = new Map();
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('loadTranslationOverrides — the fetch (FR-052)', () => {
  it('asks for the language and the channel, cached 300 s under both tags', async () => {
    answers.set('pl|b2b', delta('pl', 'b2b', { 'nav.cart': 'Wózek' }));

    const overrides = await loadTranslationOverrides('pl-PL', 'b2b');

    expect(overrides).toEqual({ locale: 'pl-PL', entries: { 'nav.cart': 'Wózek' }, fallback: {} });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe('http://api.test/api/v1/i18n/storefront-overrides?language=pl&salesChannel=b2b');
    const next = (init as { next?: { revalidate?: number; tags?: string[] } }).next;
    expect(next).toEqual({ revalidate: 300, tags: ['i18n:storefront:pl', 'i18n:storefront:pl:b2b'] });
    expect((init as RequestInit).cache).toBeUndefined();
    expect((init as RequestInit).headers).toMatchObject({ 'X-Sales-Channel': 'b2b' });
  });

  it('without a channel asks for instance wording, under the language tag only', async () => {
    answers.set('en|', delta('en', null, { 'nav.cart': 'Basket' }));

    const overrides = await loadTranslationOverrides('en-US', undefined);

    expect(overrides.entries).toEqual({ 'nav.cart': 'Basket' });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe('http://api.test/api/v1/i18n/storefront-overrides?language=en');
    expect((init as { next?: unknown }).next).toEqual({ revalidate: 300, tags: ['i18n:storefront:en'] });
    expect((init as RequestInit).headers).not.toHaveProperty('X-Sales-Channel');
  });

  it('tags the read with the spelling the backend revalidates, from the contracts', async () => {
    answers.set('de|retail', delta('de', 'retail', {}));
    answers.set('en|retail', delta('en', 'retail', {}));
    await loadTranslationOverrides('de-DE', 'retail');
    const tags = fetchMock.mock.calls.map(([, init]) => (init as { next?: { tags?: string[] } }).next?.tags);
    expect(tags).toEqual([storefrontTranslationCacheTags('de', 'retail'), storefrontTranslationCacheTags('en', 'retail')]);
  });

  it('keeps each channel to its own wording', async () => {
    answers.set('pl|b2b', delta('pl', 'b2b', { 'nav.cart': 'Wózek B2B' }));
    answers.set('pl|retail', delta('pl', 'retail', { 'nav.cart': 'Koszyk detaliczny' }));

    const [b2b, retail] = await Promise.all([
      loadTranslationOverrides('pl-PL', 'b2b'),
      loadTranslationOverrides('pl-PL', 'retail'),
    ]);

    expect(b2b.entries).toEqual({ 'nav.cart': 'Wózek B2B' });
    expect(retail.entries).toEqual({ 'nav.cart': 'Koszyk detaliczny' });
  });

  it.each<[string, Answer]>([
    ['the endpoint is not there (404)', { status: 404, body: { error: { code: 'NOT_FOUND', message: 'x' } } }],
    ['the backend fails (500)', { status: 500, body: { error: { code: 'INTERNAL', message: 'x' } } }],
    ['the backend cannot be reached', new TypeError('fetch failed')],
    ['the answer has the wrong shape', { status: 200, body: { data: { entries: 'nope' } } }],
  ])('answers no overrides when %s, so the page renders the shipped text', async (_label, answer) => {
    answers.set('pl|b2b', answer);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const overrides = await loadTranslationOverrides('pl-PL', 'b2b');

    expect(overrides).toEqual({ locale: 'pl-PL', entries: {}, fallback: {} });
    expect(tForLocale('pl-PL')('nav.cart')).toBe(MESSAGES['pl-PL']!['nav.cart']);
    warn.mockRestore();
  });

  it('for a locale the catalogue does not ship, also takes the English overrides it falls back to', async () => {
    answers.set('de|b2b', delta('de', 'b2b', { 'nav.cart': 'Warenkorb' }));
    answers.set('en|b2b', delta('en', 'b2b', { 'nav.cart': 'Basket', 'nav.account': 'My account' }));

    const overrides = await loadTranslationOverrides('de-DE', 'b2b');

    expect(overrides.entries).toEqual({ 'nav.cart': 'Warenkorb' });
    // Only what German does not answer itself travels as fallback.
    expect(overrides.fallback).toEqual({ 'nav.account': 'My account' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('for a shipped locale asks for that language alone', async () => {
    answers.set('pl|b2b', delta('pl', 'b2b', {}));
    await loadTranslationOverrides('pl-PL', 'b2b');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('gives up after 1.5 s and renders the shipped text — the read is on every page’s critical path', async () => {
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    fetchMock.mockImplementationOnce(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('The operation timed out.', 'TimeoutError')));
        }),
    );

    const pending = loadTranslationOverrides('pl-PL', 'b2b');
    deadline.abort();

    expect(await pending).toEqual({ locale: 'pl-PL', entries: {}, fallback: {} });
    expect(timeout).toHaveBeenCalledWith(1500);
    expect((fetchMock.mock.calls[0]![1] as RequestInit).signal).toBe(deadline.signal);
    expect(tForLocale('pl-PL')('nav.cart')).toBe(MESSAGES['pl-PL']!['nav.cart']);
    timeout.mockRestore();
    warn.mockRestore();
  });

  it('asks once per request, however many components load it', async () => {
    answers.set('pl|b2b', delta('pl', 'b2b', { 'nav.cart': 'Wózek' }));
    await Promise.all([loadTranslationOverrides('pl-PL', 'b2b'), loadTranslationOverrides('pl-PL', 'b2b')]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('server components render the override (FR-054)', () => {
  function ServerCaption({ locale }: { locale: string }) {
    const t = tForLocale(locale);
    return (
      <p>
        {t('nav.cart')} / {t('nav.account')}
      </p>
    );
  }

  it('merges the loaded delta into tForLocale for the rest of the request', async () => {
    answers.set('pl|b2b', delta('pl', 'b2b', { 'nav.cart': 'Wózek' }));
    await loadTranslationOverrides('pl-PL', 'b2b');

    const html = renderToString(<ServerCaption locale="pl-PL" />);

    expect(html).toContain('Wózek');
    expect(html).toContain(MESSAGES['pl-PL']!['nav.account']);
    // Another locale of the same request is not touched.
    expect(tForLocale('en-US')('nav.cart')).toBe(MESSAGES['en-US']!['nav.cart']);
  });

  it('lays a non-shipped locale over the English fallback, English overrides included (FR-004)', async () => {
    answers.set('de|b2b', delta('de', 'b2b', { 'nav.cart': 'Warenkorb' }));
    answers.set('en|b2b', delta('en', 'b2b', { 'nav.account': 'My account' }));
    await loadTranslationOverrides('de-DE', 'b2b');

    const t = tForLocale('de-DE');
    expect(t('nav.cart')).toBe('Warenkorb');
    expect(t('nav.account')).toBe('My account');
    expect(t('nav.home')).toBe(MESSAGES['en-US']!['nav.home']);
  });

  it('does not carry one request’s overrides into the next', async () => {
    answers.set('pl|b2b', delta('pl', 'b2b', { 'nav.cart': 'Wózek' }));
    await loadTranslationOverrides('pl-PL', 'b2b');
    requestMemo.clear(); // a new request that loaded nothing

    expect(tForLocale('pl-PL')('nav.cart')).toBe(MESSAGES['pl-PL']!['nav.cart']);
  });
});

describe('client components render the override (FR-054)', () => {
  const OVERRIDES = { locale: 'pl-PL', entries: { 'auth.signOut.button': 'Wyjdź ze sklepu' }, fallback: {} };

  function ClientCaption({ locale }: { locale: string }) {
    const t = useTranslator(locale);
    return <span>{t('auth.signOut.button')}</span>;
  }

  it('reads the provider’s delta through useTranslator', () => {
    const html = renderToString(
      <TranslationOverridesProvider value={OVERRIDES}>
        <ClientCaption locale="pl-PL" />
      </TranslationOverridesProvider>,
    );
    expect(html).toContain('Wyjdź ze sklepu');
  });

  it('a shipped client component (SignOutButton) shows the operator’s caption', () => {
    const html = renderToString(
      <TranslationOverridesProvider value={OVERRIDES}>
        <SignOutButton signOut={async () => undefined} locale="pl-PL" />
      </TranslationOverridesProvider>,
    );
    expect(html).toContain('Wyjdź ze sklepu');
  });

  it('shows the shipped text without the provider (what B-4 warns about)', () => {
    const html = renderToString(<ClientCaption locale="pl-PL" />);
    expect(html).toContain(MESSAGES['pl-PL']!['auth.signOut.button']);
  });

  it('ignores a delta of another locale', () => {
    const html = renderToString(
      <TranslationOverridesProvider value={OVERRIDES}>
        <ClientCaption locale="en-US" />
      </TranslationOverridesProvider>,
    );
    expect(html).toContain(MESSAGES['en-US']!['auth.signOut.button']);
  });
});

/**
 * Shared helpers that word a client component's text — the buy-action labels, the minimum
 * statements — take the caller's translator, so the operator's wording reaches them too. One
 * representative, `quoteAddButtonLabel` through `AddToRfqButton`, is rendered here; the guard below
 * holds the rest of the client module graph.
 */
describe('shared helpers rendered in client components show the override', () => {
  const OVERRIDES = {
    locale: 'pl-PL',
    entries: { 'product.quote.add': 'Poproś o wycenę', 'product.minimum.pieces': 'Najmniej {count} szt.' },
    fallback: {},
  };

  it('AddToRfqButton words its button and its minimum with the provider’s overrides', async () => {
    const { AddToRfqButton } = await import('../../components/rfq/AddToRfqButton');
    const html = renderToString(
      <TranslationOverridesProvider value={OVERRIDES}>
        <AddToRfqButton productId="p1" productSlug="p1" productName="Bolt" locale="pl-PL" minOrderQuantity={10} withQuantity />
      </TranslationOverridesProvider>,
    );
    expect(html).toContain('Poproś o wycenę');
    expect(html).toContain('Najmniej 10 szt.');
  });

  it('the helper words with the translator it is given, and the shipped text without one', async () => {
    const { quoteAddButtonLabel } = await import('../../lib/buyActionLabels');
    expect(quoteAddButtonLabel(false, 'pl-PL', tForLocale('pl-PL', OVERRIDES))).toBe('Poproś o wycenę');
    expect(quoteAddButtonLabel(false, 'pl-PL')).toBe(MESSAGES['pl-PL']!['product.quote.add']);
  });
});

/**
 * In a module a client component imports — directly or through other modules — `tForLocale` may
 * appear only as the fallback of a translator parameter (`t = tForLocale(locale)`,
 * `props.t ?? tForLocale(locale)`): called outright, it answers the shipped text in the browser,
 * where the request's overrides do not exist.
 */
describe('client module graph — no bare tForLocale', () => {
  const ROOT = resolve(import.meta.dirname, '../..');

  function sources(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name === '.next' ? [] : sources(path);
      return /\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [path] : [];
    });
  }

  function valueImports(file: string): string[] {
    const source = readFileSync(file, 'utf8');
    const out: string[] = [];
    for (const match of source.matchAll(/^(?:import|export)\s+(?!type\b)[^;]*?from\s+['"](\.[^'"]+)['"]/gms)) {
      const base = resolve(dirname(file), match[1]!);
      const hit = [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find(
        (candidate) => existsSync(candidate) && statSync(candidate).isFile(),
      );
      if (hit) out.push(hit);
    }
    return out;
  }

  it('every tForLocale call reachable from a client component is a translator fallback', () => {
    const all = ['app', 'components', 'lib'].flatMap((dir) => sources(join(ROOT, dir)));
    const isClient = (file: string) => /^['"]use client['"]/.test(readFileSync(file, 'utf8'));
    const isServerAction = (file: string) => /^['"]use server['"]/.test(readFileSync(file, 'utf8'));
    const graph = new Set<string>();
    const stack = all.filter(isClient);
    while (stack.length > 0) {
      const file = stack.pop()!;
      if (graph.has(file) || isServerAction(file)) continue;
      graph.add(file);
      stack.push(...valueImports(file));
    }
    expect(graph.size).toBeGreaterThan(100);

    const offenders: string[] = [];
    for (const file of graph) {
      // The translator itself, and the hook that builds it from the provider.
      if (/lib[\\/]i18n[\\/](messages\.ts|translation-overrides\.tsx)$/.test(file)) continue;
      const source = readFileSync(file, 'utf8');
      for (const match of source.matchAll(/\btForLocale\(/g)) {
        if (!isTranslatorFallback(source, match.index)) {
          offenders.push(`${relative(ROOT, file)}:${source.slice(0, match.index).split('\n').length}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it.each([
    ['a parameter default', 'function f(locale: string, t: Translator = tForLocale(locale)): string {', true],
    ['a destructured parameter default', '  t = tForLocale(locale),', true],
    ['the fallback of a supplied translator', '  const t = props.t ?? tForLocale(props.locale);', true],
    ['a declaration', '  const t = tForLocale(locale);', false],
    ['a let declaration', '  let t = tForLocale(locale);', false],
    ['an assignment', '  t = tForLocale(locale);', false],
    ['a call in markup', '        {tForLocale(locale)(\'common.quantity\')}', false],
  ])('the guard reads %s as allowed=%s', (_label, line, allowed) => {
    expect(isTranslatorFallback(line, line.indexOf('tForLocale('))).toBe(allowed);
  });
});

/**
 * Whether the `tForLocale(` at `index` is a translator fallback: after `??`, or a parameter
 * default — `= tForLocale(…)` that is not a declaration and is followed by `,` or `)`, as a
 * parameter list goes on or ends (a statement would end in `;` or nothing).
 */
function isTranslatorFallback(source: string, index: number): boolean {
  const lineStart = source.lastIndexOf('\n', index - 1) + 1;
  const before = source.slice(lineStart, index);
  if (/\?\?\s*$/.test(before)) return true;
  if (!/=\s*$/.test(before) || /^\s*(?:export\s+)?(?:const|let|var)\s/.test(before)) return false;
  const close = source.indexOf(')', index);
  const after = close === -1 ? '' : source.slice(close + 1).trimStart();
  return after.startsWith(',') || after.startsWith(')');
}

describe('the delta is the only extra payload (FR-054)', () => {
  it('hands the client exactly the overridden entries, never the catalogue', async () => {
    answers.set('pl|b2b', delta('pl', 'b2b', { 'nav.cart': 'Wózek', 'nav.account': 'Moje konto' }));

    const overrides = await loadTranslationOverrides('pl-PL', 'b2b');

    expect(Object.keys(overrides.entries).sort()).toEqual(['nav.account', 'nav.cart']);
    expect(overrides.fallback).toEqual({});
    const catalogueBytes = JSON.stringify(MESSAGES['pl-PL']).length;
    expect(JSON.stringify(overrides).length).toBeLessThan(catalogueBytes / 100);
  });

  it('the root layout passes the loaded delta to the provider', () => {
    const layout = readFileSync(resolve(import.meta.dirname, '../../app/layout.tsx'), 'utf8');
    expect(layout).toMatch(/loadTranslationOverrides\(/);
    expect(layout).toMatch(/<TranslationOverridesProvider value=\{translationOverrides\}>/);
  });
});

/**
 * A page that was static stays static (constitution VII, FR-054). What would make one dynamic is
 * a request-time API — `headers()`, `cookies()`, `connection()`, an uncached `fetch` — reached
 * from the code every page runs to translate. So the local import graph of the translation path
 * (`tForLocale`, the provider) and of the loader is walked, and none of it may name one.
 */
describe('rendering mode — the translation path reads no request-time API', () => {
  const ROOT = resolve(import.meta.dirname, '../..');
  const DYNAMIC = [
    /from ['"]next\/headers['"]/,
    /\bcookies\(\)/,
    /\bheaders\(\)/,
    /\bconnection\(\)/,
    /unstable_noStore|noStore\(/,
    /cache:\s*['"]no-store['"]/,
  ];

  function localGraph(entry: string, seen = new Set<string>()): Set<string> {
    if (seen.has(entry)) return seen;
    seen.add(entry);
    const source = readFileSync(entry, 'utf8');
    for (const match of source.matchAll(/(?:import|export)[^'"]*from\s+['"](\.[^'"]+)['"]/g)) {
      const base = resolve(dirname(entry), match[1]!);
      for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}.mjs`, `${base}/index.ts`]) {
        try {
          readFileSync(candidate);
          if (/\.(ts|tsx|mjs)$/.test(candidate)) localGraph(candidate, seen);
          break;
        } catch {
          // not this candidate
        }
      }
    }
    return seen;
  }

  it.each(['lib/i18n/messages.ts', 'lib/i18n/translation-overrides.tsx', 'lib/i18n/overrides.ts'])(
    '%s',
    (entry) => {
      const offenders: string[] = [];
      for (const file of localGraph(resolve(ROOT, entry))) {
        const source = readFileSync(file, 'utf8');
        for (const pattern of DYNAMIC) if (pattern.test(source)) offenders.push(`${file}: ${pattern}`);
      }
      expect(offenders).toEqual([]);
    },
  );
});
