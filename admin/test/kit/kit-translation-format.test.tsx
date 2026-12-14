/**
 * Spec 206, WP-5 — the admin kit's formatted and counted messages.
 *
 * T050 / FR-015: `tPlural` selects the form with the rules of the language that
 * answers, and a group falls back to English as a unit.
 * T051 / FR-034, FR-039: `tRich` renders `<b>` / `<i>` / `<link>` as React
 * elements — never as HTML — with the caller's link render function; a plain
 * `t()` on a tagged key answers its text without tags and warns once in
 * development.
 * T052 / FR-013: the provider takes any translation language and fetches it
 * with the English fallback.
 */
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { TranslationProvider, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import type { Bundle } from '@endora-commerce/admin-kit/i18n';

function Probe({ children }: { children: (ctx: ReturnType<typeof useTranslationContext>) => ReactNode }): ReactNode {
  return <>{children(useTranslationContext())}</>;
}

function mount(bundle: Bundle, ui: (ctx: ReturnType<typeof useTranslationContext>) => ReactNode, language = 'en', fallback?: Bundle) {
  return render(
    <TranslationProvider language={language} initialBundle={bundle} {...(fallback ? { initialFallbackBundle: fallback } : {})}>
      <Probe>{ui}</Probe>
    </TranslationProvider>,
  );
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('tPlural', () => {
  const en: Bundle = { orders: { 'lines.one': '{count} line', 'lines.other': '{count} lines' } };
  const pl: Bundle = {
    orders: { 'lines.one': '{count} pozycja', 'lines.few': '{count} pozycje', 'lines.many': '{count} pozycji', 'lines.other': '{count} pozycji' },
  };

  it('selects the form with the rules of the reader language', () => {
    mount(pl, ({ tPlural }) => <p>{tPlural('orders', 'lines', 22)}</p>, 'pl', en);
    expect(screen.getByText('22 pozycje')).toBeInTheDocument();
  });

  it('falls back to the English group as a unit, with English rules', () => {
    mount({}, ({ tPlural }) => <p>{tPlural('orders', 'lines', 22)}</p>, 'pl', en);
    expect(screen.getByText('22 lines')).toBeInTheDocument();
  });

  it('does not answer an enum-like lone `.other` key as a plural', () => {
    mount({ orders: { 'kind.other': 'Other', 'kind.manual': 'Manual' } }, ({ tPlural }) => (
      <p data-testid="out">{tPlural('orders', 'kind', 3)}</p>
    ));
    expect(screen.getByTestId('out')).toHaveTextContent('orders.kind');
    expect(screen.getByTestId('out')).not.toHaveTextContent('Other');
  });

  it('passes caller values next to `count`', () => {
    const bundle: Bundle = { orders: { 'shipped.one': '{count} line to {city}', 'shipped.other': '{count} lines to {city}' } };
    mount(bundle, ({ tPlural }) => <p>{tPlural('orders', 'shipped', 1, { city: 'Gdańsk' })}</p>);
    expect(screen.getByText('1 line to Gdańsk')).toBeInTheDocument();
  });
});

describe('tRich', () => {
  const bundle: Bundle = {
    cms: {
      consent: 'I accept the <link:terms>terms</link:terms> and the <link:privacy>privacy policy</link:privacy>.',
      emphasis: '<b>{count}</b> drafts are <i>not</i> published',
      unlinked: 'Read the <link>guide</link>',
      plainTagged: 'Save <b>now</b>',
    },
  };

  it('renders bold and emphasis as elements and fills values', () => {
    const { container } = mount(bundle, ({ tRich }) => <p data-testid="out">{tRich('cms', 'emphasis', { values: { count: 3 } })}</p>);
    const out = screen.getByTestId('out');
    expect(out).toHaveTextContent('3 drafts are not published');
    expect(out.querySelector('strong')).toHaveTextContent('3');
    expect(out.querySelector('em')).toHaveTextContent('not');
    expect(container.innerHTML).not.toContain('<b>');
  });

  it('renders each named link through the caller render function', () => {
    mount(bundle, ({ tRich }) => (
      <p data-testid="out">
        {tRich('cms', 'consent', {
          links: {
            terms: (children) => <a href="/terms">{children}</a>,
            privacy: (children) => <a href="/privacy">{children}</a>,
          },
        })}
      </p>
    ));
    expect(screen.getByRole('link', { name: 'terms' })).toHaveAttribute('href', '/terms');
    expect(screen.getByRole('link', { name: 'privacy policy' })).toHaveAttribute('href', '/privacy');
    expect(screen.getByTestId('out')).toHaveTextContent('I accept the terms and the privacy policy.');
  });

  it('renders a link with no supplied render function as its text only', () => {
    mount(bundle, ({ tRich }) => <p data-testid="out">{tRich('cms', 'unlinked')}</p>);
    expect(screen.getByTestId('out')).toHaveTextContent('Read the guide');
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('inserts a value as text, never as markup', () => {
    const { container } = mount(bundle, ({ tRich }) => (
      <p data-testid="out">{tRich('cms', 'emphasis', { values: { count: '<img src=x onerror=alert(1)>' } })}</p>
    ));
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByTestId('out').querySelector('strong')).toHaveTextContent('<img src=x onerror=alert(1)>');
  });

  it('renders an operator text that is not a valid message as plain text', () => {
    const broken: Bundle = { cms: { broken: 'Unclosed <b>bold' } };
    mount(broken, ({ tRich }) => <p data-testid="out">{tRich('cms', 'broken')}</p>);
    expect(screen.getByTestId('out')).toHaveTextContent('Unclosed <b>bold');
    expect(screen.getByTestId('out').querySelector('b, strong')).toBeNull();
  });

  it('answers the `scope.key` placeholder for a missing key', () => {
    mount(bundle, ({ tRich }) => <p data-testid="out">{tRich('cms', 'nope')}</p>);
    expect(screen.getByTestId('out')).toHaveTextContent('cms.nope');
  });
});

describe('plain t() on a tagged key', () => {
  it('answers the text without tags and warns once in development', () => {
    const bundle: Bundle = { cms: { 'wp5.tagged': 'Save <b>now</b>' } };
    const { rerender } = mount(bundle, ({ t }) => <p data-testid="out">{t('cms', 'wp5.tagged')}</p>);
    expect(screen.getByTestId('out')).toHaveTextContent('Save now');
    rerender(
      <TranslationProvider language="en" initialBundle={bundle}>
        <Probe>{({ t }) => <p data-testid="out">{t('cms', 'wp5.tagged')}</p>}</Probe>
      </TranslationProvider>,
    );
    const warnings = vi.mocked(console.warn).mock.calls.filter((call) => String(call[0]).includes('cms.wp5.tagged'));
    expect(warnings).toHaveLength(1);
    expect(String(warnings[0]![0])).toMatch(/tRich/);
  });
});

describe('development warnings for English fallbacks', () => {
  it('reports a language falling back to English once, not once per key', () => {
    const en: Bundle = { core: { 'wp5.sum.a': 'A', 'wp5.sum.b': 'B', 'wp5.sum.c': 'C' } };
    mount({}, ({ t }) => <p>{['a', 'b', 'c'].map((k) => t('core', `wp5.sum.${k}`)).join(' ')}</p>, 'cs', en);
    const fallbacks = vi
      .mocked(console.warn)
      .mock.calls.filter((call) => String(call[0]).includes('cs') && String(call[0]).includes('English'));
    expect(fallbacks).toHaveLength(1);
    expect(String(fallbacks[0]![0])).toContain('core.wp5.sum.a');
  });
});

describe('any translation language (FR-013)', () => {
  it('fetches a language no module ships and the English fallback, and answers from English where it has no text', async () => {
    const requested: string[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL): Promise<Response> => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      const language = url.searchParams.get('language')!;
      requested.push(language);
      const bundles: Bundle =
        language === 'de'
          ? { core: { 'wp5.greeting': 'Hallo' } }
          : { core: { 'wp5.greeting': 'Hello', 'wp5.farewell': 'Goodbye' } };
      return new Response(JSON.stringify({ data: { language, version: 1, bundles } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    render(
      <TranslationProvider language="de">
        <Probe>
          {({ t, language }) => (
            <p data-testid="out">
              {language}: {t('core', 'wp5.greeting')} / {t('core', 'wp5.farewell')}
            </p>
          )}
        </Probe>
      </TranslationProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('out')).toHaveTextContent('de: Hallo / Goodbye'));
    expect(requested).toEqual(['de', 'en']);
  });
});
