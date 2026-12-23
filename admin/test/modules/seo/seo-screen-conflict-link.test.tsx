import { StrictMode, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter } from 'react-router-dom';
import { AppLanguageContext, TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import seoEn from '../../../../packages/modules/seo/i18n/en.json';
import coreEn from '../../../../packages/modules/_i18n/i18n/en.json';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * `specs/216-seo-metadata-import-export/` — a Recent imports conflict links to
 * `/seo?entityType=…&entityId=…&language=…`. The SEO screen opens the meta-tag editor on that
 * language; a missing or malformed language keeps the editor's default (`en-US`). Every click on
 * such a link applies it again — the same link twice, and the same page in another language — and
 * brings the editor into view with focus on its heading.
 */

const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: vi.fn(),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { SeoPage } = await import('../../../../packages/modules/seo/src/admin/pages/SeoPage');

const CATEGORY = '00000000-0000-4000-8000-0000000000c1';
const META_PATH = `/api/v1/admin/seo/meta/category/${CATEGORY}`;
const linkTo = (language?: string): string =>
  `/seo?entityType=category&entityId=${CATEGORY}${language === undefined ? '' : `&language=${encodeURIComponent(language)}`}`;

beforeEach(() => {
  getSpy.mockReset();
  getSpy.mockImplementation((path: string) =>
    path.startsWith(META_PATH)
      ? Promise.resolve({
          data: {
            resolved: {
              title: 'Tools',
              description: '',
              openGraph: { title: 'Tools', description: '', image: null },
              source: 'rule',
              locale: 'en-US',
            },
            override: null,
          },
        })
      : Promise.resolve({ data: [] }),
  );
});

afterEach(() => cleanup());

function renderAt(url: string): void {
  const page: ReactElement = (
    <StrictMode>
      <MemoryRouter initialEntries={[url]}>
        <AppLanguageContext.Provider value={{ language: 'en', setLanguage: (): void => undefined }}>
          <TranslationProvider
            language="en"
            initialBundle={{
              seo: seoEn as Record<string, string>,
              core: coreEn as Record<string, string>,
            }}
          >
            {/* Stand-ins for the conflict links, which only change the address of the open page. */}
            <nav>
              <Link to={linkTo('pl-PL')}>to pl-PL</Link>
              <Link to={linkTo('de-DE')}>to de-DE</Link>
            </nav>
            {withSession(<SeoPage />, {
              session: adminSession({ permissions: ['catalog:read', 'catalog:write'] }),
              presence: modulePresence({ present: ['seo', 'import_export'] }),
            })}
          </TranslationProvider>
        </AppLanguageContext.Provider>
      </MemoryRouter>
    </StrictMode>
  );
  render(page);
}

const languageInput = (): HTMLInputElement =>
  screen.getByLabelText(seoEn['metaScope.language']) as HTMLInputElement;

const metaCalls = (): string[] =>
  getSpy.mock.calls.map(([path]) => path as string).filter((path) => path.startsWith(META_PATH));

describe('the SEO screen — a conflict link carries its language (spec 216)', () => {
  it('opens the meta-tag editor on the language the address names', async () => {
    renderAt(linkTo('pl-PL'));
    await waitFor(() => expect(languageInput().value).toBe('pl-PL'));
    await waitFor(() => expect(metaCalls()).toContain(`${META_PATH}?locale=pl-PL`));
    expect(metaCalls()).not.toContain(`${META_PATH}?locale=en-US`);
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['too short', 'p'],
    ['not a language tag', '../../x'],
  ])('falls back to en-US when the language is %s', async (_case, language) => {
    renderAt(linkTo(language));
    await waitFor(() => expect(metaCalls()).toContain(`${META_PATH}?locale=en-US`));
    expect(languageInput().value).toBe('en-US');
    expect(metaCalls().every((path) => path === `${META_PATH}?locale=en-US`)).toBe(true);
  });

  it('applies the same link again on every click: scrolls and focuses the heading each time', async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    renderAt('/seo');
    const heading = await screen.findByRole('heading', { name: coreEn['seo.meta.title'] });
    const card = (): boolean => scroll.mock.contexts.some((el) => (el as Element).contains(heading));

    fireEvent.click(screen.getByRole('link', { name: 'to pl-PL' }));
    await waitFor(() => expect(languageInput().value).toBe('pl-PL'));
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(card()).toBe(true);

    // The operator moves on, then clicks the very same link again.
    screen.getByRole('link', { name: 'to pl-PL' }).focus();
    scroll.mockClear();
    fireEvent.click(screen.getByRole('link', { name: 'to pl-PL' }));
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(card()).toBe(true);
    expect(languageInput().value).toBe('pl-PL');
  });

  it('applies a second conflict of the same page in another language', async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    renderAt('/seo');
    const heading = await screen.findByRole('heading', { name: coreEn['seo.meta.title'] });

    fireEvent.click(screen.getByRole('link', { name: 'to pl-PL' }));
    await waitFor(() => expect(languageInput().value).toBe('pl-PL'));
    await waitFor(() => expect(document.activeElement).toBe(heading));

    screen.getByRole('link', { name: 'to de-DE' }).focus();
    scroll.mockClear();
    fireEvent.click(screen.getByRole('link', { name: 'to de-DE' }));
    await waitFor(() => expect(languageInput().value).toBe('de-DE'));
    await waitFor(() => expect(metaCalls()).toContain(`${META_PATH}?locale=de-DE`));
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(scroll.mock.contexts.some((el) => (el as Element).contains(heading))).toBe(true);
  });
});
