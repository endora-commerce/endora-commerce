import { StrictMode, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter, useNavigate } from 'react-router-dom';
import type { AdminModulePresenceResponse, SeoEntityType } from '@endora-commerce/contracts';
import { AppLanguageContext, TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import seoEn from '../../../../packages/modules/seo/i18n/en.json';
import seoPl from '../../../../packages/modules/seo/i18n/pl.json';
import coreEn from '../../../../packages/modules/_i18n/i18n/en.json';
import corePl from '../../../../packages/modules/_i18n/i18n/pl.json';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * Issue #2703 — the SEO screen's meta card picks each entity type's id with that type's own
 * picker: a product from the product picker, a category from the category select, a CMS page
 * from the CMS page picker. A CMS page is offered only while `cms` is present (switched on
 * and available) and the administrator can list its pages (`cms.read`); otherwise neither the
 * type select nor a `?entityType=cms_page` link reaches it (`specs/217-sitemap-index/` FR-075,
 * NF-3). The types are shown by their labels from `seo`'s bundle, never by their codes.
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

const CATEGORY_ID = '00000000-0000-4000-8000-0000000000c1';
const PAGE_ID = '00000000-0000-4000-8000-0000000000d1';

const META_ANSWER = {
  data: {
    resolved: { title: 'About us', description: '', openGraph: { title: 'About us', description: '', image: null }, source: 'rule', locale: 'en-US' },
    override: null,
  },
};

beforeEach(() => {
  getSpy.mockReset();
  getSpy.mockImplementation((path: string) => {
    if (path.startsWith('/api/v1/admin/catalog/categories')) {
      return Promise.resolve({
        data: [{ id: CATEGORY_ID, slug: 'tools', name: { 'en-US': 'Tools' }, parentId: null, position: 0 }],
      });
    }
    if (path === `/api/v1/admin/cms/pages/${PAGE_ID}`) return Promise.resolve({ data: { id: PAGE_ID, name: 'About us' } });
    if (path.startsWith('/api/v1/admin/cms/pages')) {
      return Promise.resolve({
        data: [{ id: PAGE_ID, name: 'About us', slug: 'about-us', status: 'published' }],
        nextCursor: null,
      });
    }
    if (path.startsWith('/api/v1/admin/seo/meta/')) return Promise.resolve(META_ANSWER);
    return Promise.resolve({ data: [] });
  });
});

afterEach(() => cleanup());

/** `cms` installed and available on the platform, but switched off by the operator. */
const CMS_SWITCHED_OFF: AdminModulePresenceResponse = {
  modules: [
    { id: 'cms', present: false, platformState: 'installed', activated: false, deactivatable: true, nonDeactivatableReason: null },
  ],
  degraded: false,
};

/** Two ways the address changes under the open screen: from code (the command palette) and by a link. */
function OtherPage(): ReactElement {
  const navigate = useNavigate();
  const to = `/seo?entityType=cms_page&entityId=${PAGE_ID}`;
  return (
    <nav>
      <button type="button" onClick={(): void => void navigate(to)}>
        by code
      </button>
      <Link to={to}>by link</Link>
      <Link to="/seo">plain</Link>
      <button type="button" onClick={(): void => void navigate(-1)}>
        back
      </button>
    </nav>
  );
}

interface RenderOptions {
  readonly url?: string;
  readonly presence?: AdminModulePresenceResponse;
  readonly permissions?: readonly string[];
  readonly language?: 'en' | 'pl';
}

function renderScreen(options: RenderOptions = {}): void {
  const language = options.language ?? 'en';
  const bundle =
    language === 'pl'
      ? { seo: seoPl as Record<string, string>, core: corePl as Record<string, string> }
      : { seo: seoEn as Record<string, string>, core: coreEn as Record<string, string> };
  const page: ReactElement = (
    <StrictMode>
      <MemoryRouter initialEntries={[options.url ?? '/seo']}>
        <AppLanguageContext.Provider value={{ language, setLanguage: (): void => undefined }}>
          <TranslationProvider language={language} initialBundle={bundle}>
            <OtherPage />
            {withSession(<SeoPage />, {
              session: adminSession({
                permissions: options.permissions ?? ['catalog:read', 'catalog:write', 'cms.read'],
              }),
              presence: options.presence ?? modulePresence({ present: ['cms'] }),
            })}
          </TranslationProvider>
        </AppLanguageContext.Provider>
      </MemoryRouter>
    </StrictMode>
  );
  render(page);
}

const TYPE_LABEL_KEYS: Record<SeoEntityType, keyof typeof seoEn> = {
  product: 'entityType.product',
  category: 'entityType.category',
  cms_page: 'entityType.cms_page',
};

function typeSelect(): HTMLSelectElement {
  return screen.getByRole('combobox', { name: seoEn['entityType.label'] }) as HTMLSelectElement;
}

function offeredTypes(): string[] {
  return within(typeSelect())
    .getAllByRole('option')
    .map((option) => (option as HTMLOptionElement).value);
}

function chooseType(type: SeoEntityType): void {
  fireEvent.change(typeSelect(), { target: { value: type } });
}

function requested(fragment: string): boolean {
  return getSpy.mock.calls.some(([path]) => typeof path === 'string' && path.includes(fragment));
}

describe('the SEO meta card — entity type labels (issue #2703)', () => {
  it('offers every entity type by its English label while cms is present', () => {
    renderScreen();
    expect(offeredTypes()).toEqual(['product', 'category', 'cms_page']);
    const labels = within(typeSelect()).getAllByRole('option').map((option) => option.textContent);
    expect(labels).toEqual((['product', 'category', 'cms_page'] as const).map((type) => seoEn[TYPE_LABEL_KEYS[type]]));
    expect(labels).not.toContain('cms_page');
  });

  it('labels the entity types in Polish for a Polish administrator', () => {
    renderScreen({ language: 'pl' });
    const select = screen.getByRole('combobox', { name: seoPl['entityType.label'] });
    const labels = within(select).getAllByRole('option').map((option) => option.textContent);
    expect(labels).toEqual((['product', 'category', 'cms_page'] as const).map((type) => seoPl[TYPE_LABEL_KEYS[type]]));
  });

  it('ships every entity type label in both bundles', () => {
    for (const key of [...Object.values(TYPE_LABEL_KEYS), 'entityType.label' as const]) {
      expect(seoEn[key], key).toBeTruthy();
      expect((seoPl as Record<string, string>)[key], key).toBeTruthy();
      expect((seoPl as Record<string, string>)[key], key).not.toBe(seoEn[key]);
    }
  });
});

describe('the SEO meta card — each entity type has its own picker (issue #2703)', () => {
  it('a product is picked from the product picker', async () => {
    renderScreen();
    chooseType('product');
    expect(screen.queryByRole('combobox', { name: coreEn['categorySelect.ariaLabel'] })).toBeNull();
    expect(screen.queryByRole('combobox', { name: coreEn['cmsPicker.pages.label'] })).toBeNull();
    // Named for what it picks: the placeholder says only what can be typed.
    const picker = screen.getByRole('combobox', { name: seoEn['entityType.product'] });
    expect(picker).toHaveAttribute('placeholder', coreEn['productPicker.searchPlaceholder']);
    fireEvent.focus(picker);
    await waitFor(() => expect(requested('/api/v1/admin/catalog/products')).toBe(true));
    expect(requested('/api/v1/admin/catalog/categories')).toBe(false);
    expect(requested('/api/v1/admin/cms/pages')).toBe(false);
  });

  it('a category is picked from the category select and edited here', async () => {
    renderScreen();
    chooseType('category');
    const picker = screen.getByRole('combobox', { name: coreEn['categorySelect.ariaLabel'] });
    await waitFor(() => expect(requested('/api/v1/admin/catalog/categories')).toBe(true));
    fireEvent.focus(picker);
    fireEvent.click(await screen.findByRole('option', { name: /Tools/ }));
    await waitFor(() => expect(requested(`/api/v1/admin/seo/meta/category/${CATEGORY_ID}?`)).toBe(true));
    expect(requested('/api/v1/admin/cms/pages')).toBe(false);
  });

  it('asks before another type takes an unsaved override away', async () => {
    renderScreen();
    chooseType('category');
    await waitFor(() => expect(requested('/api/v1/admin/catalog/categories')).toBe(true));
    fireEvent.focus(screen.getByRole('combobox', { name: coreEn['categorySelect.ariaLabel'] }));
    fireEvent.click(await screen.findByRole('option', { name: /Tools/ }));
    const title = await screen.findByLabelText(coreEn['seo.meta.field.title']);
    fireEvent.change(title, { target: { value: 'Hand tools' } });
    chooseType('product');
    const stay = await screen.findByRole('button', { name: coreEn['form.unsavedChanges.stay'] });
    expect(typeSelect().value).toBe('category');
    fireEvent.click(stay);
    expect(screen.getByLabelText(coreEn['seo.meta.field.title'])).toHaveValue('Hand tools');
    chooseType('product');
    fireEvent.click(await screen.findByRole('button', { name: coreEn['form.unsavedChanges.discard'] }));
    await waitFor(() => expect(typeSelect().value).toBe('product'));
  });

  it('a CMS page is picked from the CMS page picker, never from the categories', async () => {
    renderScreen();
    chooseType('cms_page');
    expect(screen.queryByRole('combobox', { name: coreEn['categorySelect.ariaLabel'] })).toBeNull();
    const picker = screen.getByRole('combobox', { name: coreEn['cmsPicker.pages.label'] });
    fireEvent.focus(picker);
    await waitFor(() => expect(requested('/api/v1/admin/cms/pages')).toBe(true));
    fireEvent.click(await screen.findByRole('option', { name: /About us/ }));
    await waitFor(() => expect(requested(`/api/v1/admin/seo/meta/cms_page/${PAGE_ID}?`)).toBe(true));
    expect(requested('/api/v1/admin/catalog/categories')).toBe(false);
  });

  it('a CMS page link opens the CMS page editor for that page', async () => {
    renderScreen({ url: `/seo?entityType=cms_page&entityId=${PAGE_ID}` });
    await waitFor(() => expect(requested(`/api/v1/admin/seo/meta/cms_page/${PAGE_ID}?`)).toBe(true));
    expect(typeSelect().value).toBe('cms_page');
    const picker = screen.getByRole('combobox', { name: coreEn['cmsPicker.pages.label'] });
    await waitFor(() => expect(picker).toHaveValue('About us'));
    expect(requested('/api/v1/admin/catalog/categories')).toBe(false);
  });

  it('asks before a changed address takes an unsaved override away, and asks once', async () => {
    renderScreen({ url: `/seo?entityType=category&entityId=${CATEGORY_ID}` });
    const title = await screen.findByLabelText(coreEn['seo.meta.field.title']);
    fireEvent.change(title, { target: { value: 'Hand tools' } });
    fireEvent.click(screen.getByRole('button', { name: 'by code' }));
    const stay = await screen.findByRole('button', { name: coreEn['form.unsavedChanges.stay'] });
    expect(typeSelect().value).toBe('category');
    fireEvent.click(stay);
    expect(screen.getByLabelText(coreEn['seo.meta.field.title'])).toHaveValue('Hand tools');
    fireEvent.click(screen.getByRole('button', { name: 'by code' }));
    fireEvent.click(await screen.findByRole('button', { name: coreEn['form.unsavedChanges.discard'] }));
    await waitFor(() => expect(typeSelect().value).toBe('cms_page'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Back to an address already opened once applies it again, asking first', async () => {
    renderScreen({ url: `/seo?entityType=cms_page&entityId=${PAGE_ID}` });
    await waitFor(() => expect(typeSelect().value).toBe('cms_page'));
    fireEvent.click(screen.getByRole('link', { name: 'plain' }));
    chooseType('category');
    fireEvent.focus(screen.getByRole('combobox', { name: coreEn['categorySelect.ariaLabel'] }));
    fireEvent.click(await screen.findByRole('option', { name: /Tools/ }));
    fireEvent.change(await screen.findByLabelText(coreEn['seo.meta.field.title']), { target: { value: 'Hand tools' } });
    fireEvent.click(screen.getByRole('button', { name: 'back' }));
    fireEvent.click(await screen.findByRole('button', { name: coreEn['form.unsavedChanges.discard'] }));
    await waitFor(() => expect(typeSelect().value).toBe('cms_page'));
  });

  it('a link followed after Discard is not asked about a second time', async () => {
    renderScreen({ url: `/seo?entityType=category&entityId=${CATEGORY_ID}` });
    fireEvent.change(await screen.findByLabelText(coreEn['seo.meta.field.title']), { target: { value: 'Hand tools' } });
    fireEvent.click(screen.getByRole('link', { name: 'by link' }));
    fireEvent.click(await screen.findByRole('button', { name: coreEn['form.unsavedChanges.discard'] }));
    await waitFor(() => expect(typeSelect().value).toBe('cms_page'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('the SEO meta card — CMS pages follow the cms module (issue #2703, FR-075)', () => {
  it.each([
    ['absent', modulePresence({ absent: ['cms'] })],
    ['switched off', CMS_SWITCHED_OFF],
  ])('does not offer CMS pages while cms is %s', async (_state, presence) => {
    renderScreen({ presence });
    expect(offeredTypes()).toEqual(['product', 'category']);
    expect(screen.queryByRole('combobox', { name: coreEn['cmsPicker.pages.label'] })).toBeNull();
  });

  it.each([
    ['absent', modulePresence({ absent: ['cms'] })],
    ['switched off', CMS_SWITCHED_OFF],
  ])('ignores a CMS page link while cms is %s', async (_state, presence) => {
    renderScreen({ url: `/seo?entityType=cms_page&entityId=${PAGE_ID}`, presence });
    await waitFor(() => expect(getSpy).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(typeSelect().value).toBe('product');
    expect(requested('/api/v1/admin/seo/meta/cms_page/')).toBe(false);
    expect(requested('/api/v1/admin/cms/pages')).toBe(false);
  });

  it('does not offer CMS pages to an administrator who cannot list them', () => {
    renderScreen({ permissions: ['catalog:read', 'catalog:write'] });
    expect(offeredTypes()).toEqual(['product', 'category']);
  });

  it('ignores a CMS page link with CMS present but without cms.read', async () => {
    renderScreen({
      url: `/seo?entityType=cms_page&entityId=${PAGE_ID}`,
      permissions: ['catalog:read', 'catalog:write'],
    });
    await waitFor(() => expect(requested('/api/v1/admin/seo/sitemap')).toBe(true));
    expect(offeredTypes()).toEqual(['product', 'category']);
    expect(typeSelect().value).toBe('product');
    expect(screen.queryByRole('combobox', { name: coreEn['cmsPicker.pages.label'] })).toBeNull();
    expect(requested('/api/v1/admin/cms/pages')).toBe(false);
    expect(requested('/api/v1/admin/seo/meta/cms_page/')).toBe(false);
  });
});

describe('the SEO screen read-only (issue #2926)', () => {
  const SITEMAPS = '/api/v1/admin/seo/sitemap';

  it('gives a catalog:read administrator the meta card alone and asks for no sitemap', async () => {
    renderScreen({ url: `/seo?entityType=category&entityId=${CATEGORY_ID}`, permissions: ['catalog:read'] });
    expect(await screen.findByText(seoEn['directives.screen.readOnly'])).toBeTruthy();
    expect(screen.queryByRole('heading', { name: seoEn['sitemap.title'] })).toBeNull();
    expect(screen.queryByRole('button', { name: coreEn['seo.meta.saveOverride'] })).toBeNull();
    expect(requested(SITEMAPS)).toBe(false);
  });

  it('keeps the sitemaps and Save for catalog:write', async () => {
    renderScreen({ url: `/seo?entityType=category&entityId=${CATEGORY_ID}` });
    expect(await screen.findByRole('button', { name: coreEn['seo.meta.saveOverride'] })).toBeTruthy();
    expect(screen.queryByText(seoEn['directives.screen.readOnly'])).toBeNull();
    expect(requested(SITEMAPS)).toBe(true);
  });
});
