import { StrictMode, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { upsertSeoMetaOverrideRequestSchema } from '@endora-commerce/contracts';
import { AppLanguageContext, TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import seoEn from '../../../../packages/modules/seo/i18n/en.json';
import seoPl from '../../../../packages/modules/seo/i18n/pl.json';
import coreEn from '../../../../packages/modules/_i18n/i18n/en.json';
import corePl from '../../../../packages/modules/_i18n/i18n/pl.json';
import { adminSession, withSession } from '../../helpers/render-with-session';

/**
 * Feature 163 / T126, reduced by feature 174 (T126, FR-094) — the SEO screen's meta editor
 * now addresses categories (and CMS pages) by language only. Its product mode (channel ×
 * language over catalog's retired `scope-context`) is gone: a product's SEO is edited in the
 * product editor (`product-seo-section.test.tsx`), and the SEO screen links there
 * (`seo-screen-product-link.test.tsx`).
 */

const getSpy = vi.fn();
const putSpy = vi.fn();
const deleteSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: vi.fn(),
      put: (...args: unknown[]) => putSpy(...args),
      patch: vi.fn(),
      delete: (...args: unknown[]) => deleteSpy(...args),
    },
  };
});

const { SeoMetaScopeEditor } = await import(
  '../../../../packages/modules/seo/src/admin/pages/SeoMetaScopeEditor'
);

const CATEGORY_ID = '00000000-0000-4000-8000-0000000000e1';

function metaAnswer(override: Record<string, string | null> | null) {
  return {
    data: {
      resolved: {
        title: 'Category title',
        description: 'Category description',
        openGraph: { title: 'Category title', description: 'Category description', image: null },
        source: 'rule',
        locale: 'en-US',
      },
      override,
    },
  };
}

beforeEach(() => {
  getSpy.mockReset();
  putSpy.mockReset();
  deleteSpy.mockReset();
  getSpy.mockImplementation((path: string) => {
    if (path.startsWith('/api/v1/admin/seo/meta/')) return Promise.resolve(metaAnswer(null));
    return Promise.reject(new Error(`unexpected GET ${path}`));
  });
  putSpy.mockResolvedValue({ data: {} });
  deleteSpy.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
});

function wrap(ui: ReactElement, language: 'en' | 'pl' = 'en'): ReactElement {
  const seo = (language === 'en' ? seoEn : seoPl) as Record<string, string>;
  const core = (language === 'en' ? coreEn : corePl) as Record<string, string>;
  return (
    <StrictMode>
      <AppLanguageContext.Provider value={{ language, setLanguage: (): void => undefined }}>
        <TranslationProvider language={language} initialBundle={{ seo, core }}>
          {withSession(ui, { session: adminSession({ permissions: ['catalog:read', 'catalog:write', 'sales_channels:read'] }) })}
        </TranslationProvider>
      </AppLanguageContext.Provider>
    </StrictMode>
  );
}

describe('SeoMetaScopeEditor — a category override per language', () => {
  it('keeps a category on the language row: no channel selector, the locale as before', async () => {
    const user = userEvent.setup();
    render(wrap(<SeoMetaScopeEditor entityType="category" entityId={CATEGORY_ID} />));
    await screen.findByRole('button', { name: /^load$/i });
    expect(screen.queryByRole('combobox', { name: /sales channel/i })).toBeNull();
    expect(getSpy).not.toHaveBeenCalledWith(expect.stringContaining('scope-context'));
    await user.click(screen.getByRole('button', { name: /^load$/i }));
    await waitFor(() =>
      expect(getSpy).toHaveBeenCalledWith(`/api/v1/admin/seo/meta/category/${CATEGORY_ID}?locale=en-US`),
    );
  });

  it('encodes the entity id into the meta path, so an id cannot address another admin route (S-M1)', async () => {
    getSpy.mockImplementation(() => Promise.resolve(metaAnswer(null)));
    render(wrap(<SeoMetaScopeEditor entityType="category" entityId="../../platform/modules" />));
    await waitFor(() =>
      expect(getSpy).toHaveBeenCalledWith('/api/v1/admin/seo/meta/category/..%2F..%2Fplatform%2Fmodules?locale=en-US'),
    );
    expect(getSpy).not.toHaveBeenCalledWith(expect.stringContaining('/category/../'));
  });

  it('names the scope by its language tag as stored (de-DE), not upper-cased (#1102)', async () => {
    getSpy.mockImplementation(() => Promise.resolve(metaAnswer({ title: 'Kategorie', description: null })));
    const user = userEvent.setup();
    render(wrap(<SeoMetaScopeEditor entityType="category" entityId={CATEGORY_ID} />));
    // The channels cannot be read here, so the language is typed.
    const language = await screen.findByRole('textbox', { name: seoEn['metaScope.language'] });
    await user.clear(language);
    await user.type(language, 'de-DE{Enter}');
    await waitFor(() =>
      expect(getSpy).toHaveBeenCalledWith(`/api/v1/admin/seo/meta/category/${CATEGORY_ID}?locale=de-DE`),
    );
    await user.click(await screen.findByRole('button', { name: seoEn['metaScope.useInherited'] }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Use inherited for de-DE (every channel)?');
    expect(dialog).not.toHaveTextContent('DE-DE');
  });

  describe('the language, the draft and the image address', () => {
    const CHANNEL = { id: '00000000-0000-4000-8000-0000000000c1', code: 'retail', defaultLanguage: 'pl-PL' };
    const PATH = `/api/v1/admin/seo/meta/category/${CATEGORY_ID}`;

    function serve(languages: string[]): void {
      getSpy.mockImplementation((path: string) => {
        if (path.startsWith('/api/v1/admin/seo/meta/')) return Promise.resolve(metaAnswer(null));
        if (path.startsWith('/api/v1/admin/sales-channels/retail')) return Promise.resolve({ ...CHANNEL, languages });
        if (path.startsWith('/api/v1/admin/sales-channels')) return Promise.resolve({ items: [CHANNEL], page: 1, pageSize: 100, total: 1 });
        return Promise.reject(new Error(`unexpected GET ${path}`));
      });
    }

    it('offers the languages of the sales channels, so an unknown one cannot be saved', async () => {
      serve(['en-US', 'pl-PL']);
      const user = userEvent.setup();
      render(wrap(<SeoMetaScopeEditor entityType="category" entityId={CATEGORY_ID} />));
      const polish = await screen.findByRole('option', { name: 'Polish (Poland)' });
      const select = screen.getByRole('combobox', { name: seoEn['metaScope.language'] });
      expect(select.tagName).toBe('SELECT');
      await user.selectOptions(select, polish);
      await waitFor(() => expect(getSpy).toHaveBeenCalledWith(`${PATH}?locale=pl-PL`));
      await user.type(await screen.findByLabelText(coreEn['seo.meta.field.title']), 'Kable');
      await user.click(screen.getByRole('button', { name: coreEn['seo.meta.saveOverride'] }));
      await waitFor(() => expect(putSpy).toHaveBeenCalledWith(PATH, { locale: 'pl-PL', title: 'Kable' }));
    });

    it('opens on a language the shop has when it has no English', async () => {
      serve(['de-DE', 'pl-PL']);
      render(wrap(<SeoMetaScopeEditor entityType="category" entityId={CATEGORY_ID} />));
      await waitFor(() => expect(getSpy).toHaveBeenCalledWith(`${PATH}?locale=de-DE`));
      expect(screen.queryByRole('option', { name: 'English (United States)' })).toBeNull();
    });

    it('asks before another page takes an unsaved draft away', async () => {
      serve(['en-US']);
      const user = userEvent.setup();
      const leaveRef: { current: ((action: () => void) => void) | null } = { current: null };
      const leave = vi.fn();
      render(wrap(<SeoMetaScopeEditor entityType="category" entityId={CATEGORY_ID} leaveRef={leaveRef} />));
      const title = await screen.findByLabelText(coreEn['seo.meta.field.title']);
      act(() => leaveRef.current?.(leave));
      expect(leave).toHaveBeenCalledTimes(1);
      await user.type(title, 'Cables');
      act(() => leaveRef.current?.(leave));
      expect(leave).toHaveBeenCalledTimes(1);
      await user.click(await screen.findByRole('button', { name: coreEn['form.unsavedChanges.discard'] }));
      expect(leave).toHaveBeenCalledTimes(2);
    });

    it('asks before a link leaves the screen with an unsaved draft', async () => {
      serve(['en-US']);
      const user = userEvent.setup();
      render(
        wrap(
          <>
            <a href="/elsewhere">Elsewhere</a>
            <SeoMetaScopeEditor entityType="category" entityId={CATEGORY_ID} />
          </>,
        ),
      );
      await user.type(await screen.findByLabelText(coreEn['seo.meta.field.title']), 'Cables');
      await user.click(screen.getByRole('link', { name: 'Elsewhere' }));
      expect(await screen.findByRole('button', { name: coreEn['form.unsavedChanges.discard'] })).toBeInTheDocument();
    });

    it('says at the field that an image address cannot be used, and sends nothing', async () => {
      serve(['en-US']);
      const user = userEvent.setup();
      render(wrap(<SeoMetaScopeEditor entityType="category" entityId={CATEGORY_ID} />));
      const image = await screen.findByLabelText(coreEn['seo.meta.field.ogImageUrl']);
      await user.type(image, 'zly');
      await user.click(screen.getByRole('button', { name: coreEn['seo.meta.saveOverride'] }));
      expect(image).toHaveAccessibleDescription(seoEn['metaScope.problem.ogImageUrl']);
      expect(image).toHaveFocus();
      expect(putSpy).not.toHaveBeenCalled();
    });

    it('a stored image address the rule refuses today does not hold back another change', async () => {
      getSpy.mockImplementation(() => Promise.resolve(metaAnswer({ title: 'Kable', ogImageUrl: 'cdn.example.com/a.png' })));
      const user = userEvent.setup();
      render(wrap(<SeoMetaScopeEditor entityType="category" entityId={CATEGORY_ID} />));
      const title = await screen.findByLabelText(coreEn['seo.meta.field.title']);
      await user.type(title, ' i przewody');
      await user.click(screen.getByRole('button', { name: coreEn['seo.meta.saveOverride'] }));
      await waitFor(() => expect(putSpy).toHaveBeenCalledWith(PATH, { locale: 'en-US', title: 'Kable i przewody' }));
    });

    it('takes in each field exactly as many characters as the override can hold', async () => {
      serve(['en-US']);
      render(wrap(<SeoMetaScopeEditor entityType="category" entityId={CATEGORY_ID} />));
      for (const [field, label, value] of [
        ['title', 'title'],
        ['description', 'description'],
        ['ogTitle', 'ogTitle'],
        ['ogDescription', 'ogDescription'],
        ['ogImageUrl', 'ogImageUrl', '/'],
      ] as const) {
        const { maxLength } = (await screen.findByLabelText(coreEn[`seo.meta.field.${label}`])) as HTMLInputElement;
        const accepts = (length: number): boolean =>
          upsertSeoMetaOverrideRequestSchema.safeParse({ [field]: (value ?? '').padEnd(length, 'x') }).success;
        expect([maxLength > 0, accepts(maxLength), accepts(maxLength + 1)], field).toEqual([true, true, false]);
      }
    });

    it('shows a stored text over the limit whole, and another change leaves it alone', async () => {
      const long = 'x'.repeat(300);
      getSpy.mockImplementation(() => Promise.resolve(metaAnswer({ title: long })));
      const user = userEvent.setup();
      render(wrap(<SeoMetaScopeEditor entityType="category" entityId={CATEGORY_ID} />));
      expect(await screen.findByLabelText(coreEn['seo.meta.field.title'])).toHaveValue(long);
      await user.type(screen.getByLabelText(coreEn['seo.meta.field.description']), 'Opis');
      await user.click(screen.getByRole('button', { name: coreEn['seo.meta.saveOverride'] }));
      await waitFor(() => expect(putSpy).toHaveBeenCalledWith(PATH, { locale: 'en-US', description: 'Opis' }));
    });

    it('offers a language no channel uses where an override is stored in it, so it can be removed', async () => {
      getSpy.mockImplementation((path: string) => {
        if (path.startsWith('/api/v1/admin/seo/meta/')) {
          const answer = metaAnswer(path.endsWith('locale=en-US') ? { title: 'Old' } : null);
          return Promise.resolve({ data: { ...answer.data, overrideLanguages: ['en-US'] } });
        }
        if (path.startsWith('/api/v1/admin/sales-channels/retail')) return Promise.resolve({ ...CHANNEL, languages: ['de-DE', 'pl-PL'] });
        return Promise.resolve({ items: [CHANNEL], page: 1, pageSize: 100, total: 1 });
      });
      const user = userEvent.setup();
      render(wrap(<SeoMetaScopeEditor entityType="category" entityId={CATEGORY_ID} />));
      await waitFor(() => expect(getSpy).toHaveBeenCalledWith(`${PATH}?locale=de-DE`));
      const select = screen.getByRole('combobox', { name: seoEn['metaScope.language'] });
      await waitFor(() => expect(select).toBeEnabled());
      expect(select).toHaveValue('de-DE');
      const old = screen.getByRole('option', { name: seoEn['metaScope.language.unused'].replace('{language}', 'English (United States)') });
      await user.selectOptions(select, old);
      expect(await screen.findByLabelText(coreEn['seo.meta.field.title'])).toHaveValue('Old');
      expect(select).toHaveValue('en-US');
      await user.click(screen.getByRole('button', { name: seoEn['metaScope.useInherited'] }));
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: seoEn['metaScope.useInherited'] }));
      await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith(`${PATH}?locale=en-US`));
    });

    // Issue #3181 — the free-text field of earlier releases stored what was typed.
    describe('a language stored in another letter case than the channels have', () => {
      let held: string[];
      const serveHeld = (): void => {
        getSpy.mockImplementation((path: string) => {
          if (path.startsWith('/api/v1/admin/seo/meta/')) {
            const locale = new URLSearchParams(path.split('?')[1]).get('locale') ?? '';
            const answer = metaAnswer(held.includes(locale) ? { title: `Title ${locale}` } : null);
            return Promise.resolve({ data: { ...answer.data, overrideLanguages: held } });
          }
          if (path.startsWith('/api/v1/admin/sales-channels/retail')) return Promise.resolve({ ...CHANNEL, languages: ['en-US', 'pl-PL'] });
          return Promise.resolve({ items: [CHANNEL], page: 1, pageSize: 100, total: 1 });
        });
      };
      const language = (): HTMLElement => screen.getByRole('combobox', { name: seoEn['metaScope.language'] });

      it.each([undefined, 'en-us', 'en-US'])('opens the stored row, and shows and saves its spelling (link: %s)', async (linked) => {
        held = ['en-us'];
        serveHeld();
        const user = userEvent.setup();
        render(wrap(<SeoMetaScopeEditor entityType="category" entityId={CATEGORY_ID} linkedLanguage={linked} />));
        await waitFor(() => expect(screen.getByLabelText(coreEn['seo.meta.field.title'])).toHaveValue('Title en-us'));
        await waitFor(() => expect(within(language()).getAllByRole('option')).toHaveLength(2));
        expect(language()).toHaveValue('en-us');
        await user.type(screen.getByLabelText(coreEn['seo.meta.field.title']), '!');
        await user.click(screen.getByRole('button', { name: coreEn['seo.meta.saveOverride'] }));
        await waitFor(() => expect(putSpy).toHaveBeenCalledWith(PATH, { locale: 'en-us', title: 'Title en-us!' }));
      });

      it("goes on in the channels' spelling once the row is removed", async () => {
        held = ['en-us'];
        serveHeld();
        deleteSpy.mockImplementation(() => {
          held = [];
          return Promise.resolve(undefined);
        });
        const user = userEvent.setup();
        render(wrap(<SeoMetaScopeEditor entityType="category" entityId={CATEGORY_ID} />));
        await waitFor(() => expect(language()).toHaveValue('en-us'));
        await waitFor(() => expect(screen.getByRole('button', { name: seoEn['metaScope.useInherited'] })).toBeEnabled());
        await user.click(screen.getByRole('button', { name: seoEn['metaScope.useInherited'] }));
        await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: seoEn['metaScope.useInherited'] }));
        await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith(`${PATH}?locale=en-us`));
        await waitFor(() => expect(language()).toHaveValue('en-US'));
        expect(within(language()).getAllByRole('option')).toHaveLength(2);
      });

      it('offers both rows, told apart by their codes, where both spellings are stored', async () => {
        held = ['en-US', 'en-us'];
        serveHeld();
        const user = userEvent.setup();
        render(wrap(<SeoMetaScopeEditor entityType="category" entityId={CATEGORY_ID} />));
        const old = await screen.findByRole('option', { name: 'English (United States) (en-us)' });
        expect(screen.getByRole('option', { name: 'English (United States) (en-US)' })).toBeInTheDocument();
        await waitFor(() => expect(language()).toBeEnabled());
        expect(language()).toHaveValue('en-US');
        await user.selectOptions(language(), old);
        await waitFor(() => expect(screen.getByLabelText(coreEn['seo.meta.field.title'])).toHaveValue('Title en-us'));
        expect(language()).toHaveValue('en-us');
      });
    });
  });

  // Issue #2951 — an empty derived value (a category has no description) reads as "—", as a value
  // nothing set does, not as an empty cell.
  it('shows an empty effective value as —', async () => {
    getSpy.mockImplementation(() =>
      Promise.resolve({
        data: {
          resolved: {
            title: 'Wiertła',
            description: '',
            openGraph: { title: 'Wiertła', description: '', image: null },
            source: 'rule',
            locale: 'pl-PL',
          },
          override: null,
        },
      }),
    );
    render(wrap(<SeoMetaScopeEditor entityType="category" entityId={CATEGORY_ID} />));
    const description = await screen.findByRole('rowheader', { name: coreEn['seo.meta.field.description'] });
    expect(description.closest('tr')).toHaveTextContent(/—$/);
    const ogDescription = screen.getByRole('rowheader', { name: coreEn['seo.meta.field.ogDescription'] });
    expect(ogDescription.closest('tr')).toHaveTextContent(/—$/);
  });

  it('renders in Polish from the Polish bundles', async () => {
    render(wrap(<SeoMetaScopeEditor entityType="category" entityId={CATEGORY_ID} />, 'pl'));
    await waitFor(() => expect(screen.getByRole('textbox', { name: seoPl['metaScope.language'] })).toBeInTheDocument());
  });
});
