import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { AppLanguageContext, TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import type { SupportedAdminLanguage } from '@endora-commerce/admin-kit/i18n';
import { renderWithI18n } from '../helpers/render-with-i18n';
import { shippedCoreBundle } from '../helpers/core-bundle';

/**
 * Issue #89 — `CategorySelect` has a test.
 *
 * The picker loads the whole category list once on mount from
 * `GET /api/v1/admin/catalog/categories` and filters it client-side. What is
 * asserted is that request and the four states an operator can see in its
 * listbox: the list loading, no categories, categories, and a failed request.
 *
 * The mock keys on `@endora-commerce/admin-kit/lib`, the barrel the component
 * imports `apiClient` from; `admin/test/setup.ts` makes `fetch` throw, so a
 * component that bypassed the barrel would fail every test here loudly.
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

const { CategorySelect } = await import('@endora-commerce/admin-kit/components');
const { ApiError } = await import('@endora-commerce/admin-kit/lib');

afterEach(() => {
  getSpy.mockReset();
});

const CATEGORIES = [
  { id: 'cat-1', slug: 'chairs', parentCategoryId: null, name: { 'en-US': 'Chairs', 'pl-PL': 'Krzesła' } },
  { id: 'cat-2', slug: 'desks', parentCategoryId: null, name: { 'pl-PL': 'Biurka' } },
  { id: 'cat-3', slug: 'misc', parentCategoryId: null, name: {} },
];

function renderSelect(
  ui: ReactElement,
  language: SupportedAdminLanguage = 'en',
): ReturnType<typeof renderWithI18n> {
  // The shipped `core` bundle in the same language, so the copy is real (#561).
  return renderWithI18n(
    <AppLanguageContext.Provider value={{ language, setLanguage: (): void => {} }}>
      {ui}
    </AppLanguageContext.Provider>,
    shippedCoreBundle(language === 'pl' ? 'pl' : 'en'),
    { language },
  );
}

async function open(name = 'Select category'): Promise<HTMLElement> {
  await userEvent.setup().click(screen.getByRole('combobox', { name }));
  return screen.getByRole('listbox');
}

describe('CategorySelect', () => {
  it('fetches the category list once and shows a loading row until it arrives', async () => {
    let resolve: (v: unknown) => void = () => {};
    getSpy.mockReturnValue(new Promise((r) => (resolve = r)));
    renderSelect(<CategorySelect value={null} onChange={vi.fn()} />);

    expect(getSpy).toHaveBeenCalledTimes(1);
    expect(getSpy).toHaveBeenCalledWith('/api/v1/admin/catalog/categories');
    expect((await open()).textContent).toContain('Loading…');

    resolve({ data: [] });
    await waitFor(() => expect(screen.getByRole('listbox').textContent).toContain('No categories.'));
  });

  it('says so when there are no categories', async () => {
    getSpy.mockResolvedValue({ data: [] });
    renderSelect(<CategorySelect value={null} onChange={vi.fn()} />);

    const listbox = await open();
    await waitFor(() => expect(listbox.textContent).toContain('No categories.'));
    expect(screen.queryAllByRole('option')).toHaveLength(0);
  });

  it('lists the categories with their slug and commits the id', async () => {
    getSpy.mockResolvedValue({ data: CATEGORIES });
    const onChange = vi.fn();
    renderSelect(<CategorySelect value={null} onChange={onChange} />);

    await open();
    const options = await screen.findAllByRole('option');
    // English name; a category with no English name shows the one it has; a
    // category with no name at all shows its slug.
    expect(options.map((o) => o.textContent)).toEqual(['Chairschairs', 'Biurkadesks', 'miscmisc']);

    await userEvent.setup().click(options[0]!);
    expect(onChange).toHaveBeenCalledWith('cat-1');
  });

  it('labels the categories in the admin language', async () => {
    // Category names are keyed by locale (`pl-PL`), the admin language by its
    // short code (`pl`). Indexing one by the other matched nothing, so a
    // Polish admin saw every category in English.
    getSpy.mockResolvedValue({ data: CATEGORIES });
    renderSelect(<CategorySelect value={null} onChange={vi.fn()} />, 'pl');

    await open('Wybierz kategorię');
    const options = await screen.findAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['Krzesłachairs', 'Biurkadesks', 'miscmisc']);
  });

  it('labels the categories for an admin language other than English or Polish (#2597)', async () => {
    // A German admin used to be read as an English one: `de-DE` was never tried.
    getSpy.mockResolvedValue({
      data: [
        { id: 'cat-1', slug: 'chairs', parentCategoryId: null, name: { 'en-US': 'Chairs', 'de-DE': 'Stühle' } },
        { id: 'cat-2', slug: 'desks', parentCategoryId: null, name: { 'pl-PL': 'Biurka' } },
        { id: 'cat-3', slug: 'misc', parentCategoryId: null, name: {} },
      ],
    });
    const bundle = shippedCoreBundle('en');
    render(
      <TranslationProvider language="de" initialBundle={bundle} initialFallbackBundle={bundle}>
        <AppLanguageContext.Provider value={{ language: 'de', setLanguage: (): void => {} }}>
          <CategorySelect value={null} onChange={vi.fn()} />
        </AppLanguageContext.Provider>
      </TranslationProvider>,
    );

    await open();
    const options = await screen.findAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['Stühlechairs', 'Biurkadesks', 'miscmisc']);
  });

  it('shows the server message when the list fails to load', async () => {
    getSpy.mockRejectedValue(
      new ApiError(500, { error: { code: 'INTERNAL', message: 'Categories are unavailable.' } }),
    );
    renderSelect(<CategorySelect value={null} onChange={vi.fn()} />);

    const listbox = await open();
    await waitFor(() => expect(listbox.textContent).toContain('Categories are unavailable.'));
    expect(listbox.textContent).not.toContain('No categories.');
  });

  it('does not let a caller-supplied empty message hide a failed load', async () => {
    getSpy.mockRejectedValue(new TypeError('Failed to fetch'));
    renderSelect(
      <CategorySelect value={null} onChange={vi.fn()} emptyMessage="Create a category first." />,
    );

    const listbox = await open();
    await waitFor(() => expect(listbox.textContent).toContain('Failed to load categories.'));
    expect(listbox.textContent).not.toContain('Create a category first.');
  });

  it('forwards the invalid state, the description and the required state to its combobox (spec 218 T038 B1)', async () => {
    // Inside a `FormField` the picker is the control its error describes: without these, a
    // missing category was neither announced as invalid nor reached by focus-on-error.
    getSpy.mockResolvedValue({ data: [] });
    renderSelect(
      <>
        <p id="category-error">Choose a category.</p>
        <CategorySelect value={null} onChange={vi.fn()} invalid ariaDescribedBy="category-error" ariaRequired />
      </>,
    );

    const input = screen.getByRole('combobox', { name: 'Select category' });
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toBe('category-error');
    expect(input.getAttribute('aria-required')).toBe('true');
  });

  it('marks nothing when the caller does not say the field is invalid', async () => {
    getSpy.mockResolvedValue({ data: [] });
    renderSelect(<CategorySelect value={null} onChange={vi.fn()} />);

    const input = screen.getByRole('combobox', { name: 'Select category' });
    expect(input.hasAttribute('aria-invalid')).toBe(false);
    expect(input.hasAttribute('aria-describedby')).toBe(false);
  });

  it('speaks Polish to a Polish admin', async () => {
    getSpy.mockResolvedValue({ data: [] });
    renderSelect(<CategorySelect value={null} onChange={vi.fn()} />, 'pl');

    const input = screen.getByRole('combobox', { name: 'Wybierz kategorię' });
    expect(input.getAttribute('placeholder')).toBe('Wybierz kategorię…');
    await userEvent.setup().click(input);
    await waitFor(() => expect(screen.getByRole('listbox').textContent).toBe('Brak kategorii.'));
  });

  it('says in Polish that the categories failed to load', async () => {
    getSpy.mockRejectedValue(new TypeError('Failed to fetch'));
    renderSelect(<CategorySelect value={null} onChange={vi.fn()} />, 'pl');

    await userEvent.setup().click(screen.getByRole('combobox', { name: 'Wybierz kategorię' }));
    await waitFor(() => {
      expect(screen.getByRole('listbox').textContent).toBe('Nie udało się wczytać kategorii.');
    });
  });
});
