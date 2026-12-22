import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { useState, type ReactElement, type ReactNode } from 'react';
import { ADMIN_PREFERENCES_DEFAULTS } from '@endora-commerce/contracts';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import type { Bundle } from '@endora-commerce/admin-kit/i18n';
import type { AdminMe } from '@endora-commerce/admin-kit/lib';
import { adminSession } from '../helpers/render-with-session';

/**
 * The product browser's attribute filter bar (`specs/208-quote-line-editing/` FR-011, research
 * R-8, contracts/catalog.md §3, contracts/admin-ui.md §5).
 *
 * The server side of `filter[attr.<key>]` is another change's, so the server here is a fake
 * that implements the contract: product-level keys match the product's own values, all
 * variant-level keys must hold on one and the same variant, values of one key are OR-ed, keys
 * are AND-ed, and a key that is not filterable answers 400 `FILTER_NOT_ALLOWED`. A test that
 * asserts a request *and* what the screen shows for it then proves the two agree.
 *
 * The bundle is `_i18n`'s shipped one, read off disk, in English and in Polish.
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

const { ProductBrowserDialog, ProductBrowserTrigger } = await import('@endora-commerce/admin-kit/components');
const { AuthProvider, ApiError } = await import('@endora-commerce/admin-kit/lib');
type Item = import('@endora-commerce/admin-kit/components').ProductBrowserItem;

// ---------------------------------------------------------------- bundles

const REPO_ROOT = resolve(process.cwd(), '..');

function coreBundle(language: 'en' | 'pl'): Bundle {
  const raw = readFileSync(join(REPO_ROOT, 'packages/modules/_i18n/i18n', `${language}.json`), 'utf8');
  return { core: JSON.parse(raw) as Record<string, string> };
}
const BUNDLES = { en: coreBundle('en'), pl: coreBundle('pl') };

function expectNoRawKeys(container: HTMLElement): void {
  expect(container.innerHTML).not.toMatch(/\bcore\.[a-zA-Z]/);
}

// ---------------------------------------------------------------- fake catalogue

interface Attr {
  id: string;
  key: string;
  label: Record<string, string>;
  labelDefault: string;
  valueType: string;
  isVariantAxis?: boolean;
  options?: Array<{ value: string; labelDefault: string; label: Record<string, string> }>;
}

const ATTRIBUTES: Attr[] = [
  {
    id: 'att-brand',
    key: 'brand',
    label: { en: 'Brand', pl: 'Marka' },
    labelDefault: 'Brand',
    valueType: 'select',
    isVariantAxis: false,
    options: [
      { value: 'acme', labelDefault: 'Acme', label: { en: 'Acme' } },
      { value: 'globex', labelDefault: 'Globex', label: { en: 'Globex' } },
    ],
  },
  {
    id: 'att-waterproof',
    key: 'waterproof',
    label: { en: 'Waterproof', pl: 'Wodoodporny' },
    labelDefault: 'Waterproof',
    valueType: 'boolean',
    isVariantAxis: false,
  },
  { id: 'att-weight', key: 'weight', label: { en: 'Weight' }, labelDefault: 'Weight', valueType: 'number', isVariantAxis: false },
  // Filterable when the bar loaded, refused by the server since (FILTER_NOT_ALLOWED).
  { id: 'att-legacy', key: 'legacy', label: { en: 'Legacy code' }, labelDefault: 'Legacy code', valueType: 'string', isVariantAxis: false },
  {
    id: 'att-size',
    key: 'size',
    label: { en: 'Size', pl: 'Rozmiar' },
    labelDefault: 'Size',
    valueType: 'select',
    isVariantAxis: true,
    options: [
      { value: 'l', labelDefault: 'L', label: { en: 'L' } },
      { value: 'm', labelDefault: 'M', label: { en: 'M' } },
    ],
  },
  {
    id: 'att-color',
    key: 'color',
    label: { en: 'Colour', pl: 'Kolor' },
    labelDefault: 'Colour',
    valueType: 'select',
    isVariantAxis: true,
    options: [
      { value: 'blue', labelDefault: 'Blue', label: { en: 'Blue', pl: 'Niebieski' } },
      { value: 'red', labelDefault: 'Red', label: { en: 'Red', pl: 'Czerwony' } },
    ],
  },
];
const NOT_ALLOWED = new Set(['legacy']);

interface Row extends Item {
  attrs: Record<string, unknown>;
  variants: Array<Record<string, unknown>>;
}

function product(id: string, name: string, attrs: Record<string, unknown>, variants: Array<Record<string, unknown>>): Row {
  return { id, sku: `SKU-${id.toUpperCase()}`, slug: id, name, status: 'active', type: 'simple', archivedAt: null, attrs, variants };
}

const CATALOG: Row[] = [
  product('t1', 'Trail jacket', { brand: 'acme', waterproof: true, weight: 2 }, [
    { size: 'l', color: 'blue' },
    { size: 'm', color: 'red' },
  ]),
  product('t2', 'City jacket', { brand: 'globex', waterproof: false, weight: 1.5 }, [{ size: 'l', color: 'red' }]),
  product('t3', 'Cap', { brand: 'acme' }, []),
];

const PRODUCTS = '/api/v1/admin/catalog/products';
const BY_FLAG = '/api/v1/admin/catalog/attributes/by-flag';

let withVariantAxisField = true;

function matches(value: unknown, wanted: readonly string[]): boolean {
  return wanted.includes(String(value));
}

function serveProducts(query: string): unknown {
  const params = new URLSearchParams(query);
  const filters = new Map<string, string[]>();
  for (const [name, value] of params) {
    const m = /^filter\[attr\.(.+)\]$/.exec(name);
    if (!m) continue;
    const key = m[1]!;
    if (NOT_ALLOWED.has(key)) {
      throw new ApiError(400, {
        error: { code: 'FILTER_NOT_ALLOWED', message: 'not filterable', details: [{ path: `filter[attr.${key}]`, message: 'x' }] },
      } as never);
    }
    filters.set(key, [...(filters.get(key) ?? []), value]);
  }
  const variantKeys = new Set(ATTRIBUTES.filter((a) => a.isVariantAxis).map((a) => a.key));
  const q = (params.get('q') ?? '').toLowerCase();
  const rows = CATALOG.filter((p) => {
    if (q !== '' && !p.name.toLowerCase().includes(q)) return false;
    const productLevel = [...filters].filter(([key]) => !variantKeys.has(key));
    const variantLevel = [...filters].filter(([key]) => variantKeys.has(key));
    if (!productLevel.every(([key, wanted]) => matches(p.attrs[key], wanted))) return false;
    if (variantLevel.length === 0) return true;
    // All variant-level keys on one and the same variant (Q-12).
    return p.variants.some((v) => variantLevel.every(([key, wanted]) => matches(v[key], wanted)));
  });
  const page = Number(params.get('page'));
  const pageSize = Number(params.get('pageSize'));
  return {
    data: rows.slice(page * pageSize, (page + 1) * pageSize).map(({ attrs: _a, variants: _v, ...row }) => row),
    pagination: { page, pageSize, total: rows.length },
    counts: { all: rows.length, active: rows.length, inactive: 0, archived: 0 },
  };
}

function serve(url: string): unknown {
  const [path, query = ''] = url.split('?');
  if (path === PRODUCTS) return serveProducts(query);
  if (path === BY_FLAG) {
    const flag = new URLSearchParams(query).get('flag');
    const rows = flag === 'isVariantAxis' ? ATTRIBUTES.filter((a) => a.isVariantAxis) : ATTRIBUTES;
    return {
      data: {
        items: rows.map((a) => ({
          id: a.id,
          key: a.key,
          label: a.label,
          labelDefault: a.labelDefault,
          valueType: a.valueType,
          ...(withVariantAxisField ? { isVariantAxis: a.isVariantAxis } : {}),
        })),
      },
    };
  }
  const options = /^\/api\/v1\/admin\/catalog\/attributes\/([^/]+)\/options$/.exec(path!);
  if (options) {
    const attr = ATTRIBUTES.find((a) => a.id === options[1]);
    if (!attr) throw new Error(`unknown attribute ${options[1]}`);
    return {
      data: {
        items: (attr.options ?? []).map((o, i) => ({
          id: `${attr.id}-o${i}`,
          attributeId: attr.id,
          value: o.value,
          label: o.label,
          labelDefault: o.labelDefault,
          isDefault: false,
          sortOrder: i,
          createdAt: '2026-10-01T00:00:00.000Z',
          updatedAt: '2026-10-01T00:00:00.000Z',
        })),
      },
    };
  }
  throw new Error(`unexpected request ${url}`);
}

function productRequests(): URLSearchParams[] {
  return getSpy.mock.calls
    .map((c) => c[0] as string)
    .filter((url) => url.startsWith(`${PRODUCTS}?`))
    .map((url) => new URLSearchParams(url.split('?')[1]));
}

function lastProductRequest(): URLSearchParams {
  const all = productRequests();
  return all[all.length - 1]!;
}

// ---------------------------------------------------------------- harness

const SESSION = adminSession({ permissions: ['catalog:read'] });
const session = (): AdminMe => ({
  ...SESSION,
  preferences: { ...ADMIN_PREFERENCES_DEFAULTS, listPageSizes: { 'catalog-products': 10 } },
});

function Harness(props: { attributeFilters?: boolean; onConfirm?: (items: Item[]) => void }): ReactNode {
  const [open, setOpen] = useState(false);
  return (
    <>
      <ProductBrowserTrigger onOpen={(): void => setOpen(true)} />
      <ProductBrowserDialog
        open={open}
        rules={{ initialStatus: 'all' }}
        alreadyAddedIds={[]}
        attributeFilters={props.attributeFilters}
        onConfirm={(items): void => {
          props.onConfirm?.(items);
          setOpen(false);
        }}
        onCancel={(): void => setOpen(false)}
      />
    </>
  );
}

function renderHarness(ui: ReactElement, language: 'en' | 'pl' = 'en'): ReturnType<typeof render> {
  const wrapper = ({ children }: { children: ReactNode }): ReactElement => (
    <TranslationProvider language={language} initialBundle={BUNDLES[language]}>
      <AuthProvider initial={session()}>
        <>{children}</>
      </AuthProvider>
    </TranslationProvider>
  );
  return render(ui, { wrapper });
}

async function openPicker(user: ReturnType<typeof userEvent.setup>, label = 'Browse products'): Promise<HTMLElement> {
  await user.click(screen.getByRole('button', { name: label }));
  const dialog = await screen.findByRole('dialog');
  await waitFor(() => expect(dialog.querySelector('[aria-busy="true"]')).toBeNull());
  return dialog;
}

async function openFilters(user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement): Promise<void> {
  await user.click(within(dialog).getByRole('button', { name: /^Filters \(\d+\)$/ }));
  await waitFor(() => expect(within(dialog).getByRole('group', { name: 'Product' })).toBeTruthy());
}

/** Choose an attribute in a group, a value, and add it. */
async function addFilter(
  user: ReturnType<typeof userEvent.setup>,
  dialog: HTMLElement,
  group: 'Product' | 'Variant',
  attribute: string,
  value: string,
): Promise<void> {
  const fieldset = within(dialog).getByRole('group', { name: group });
  await user.selectOptions(within(fieldset).getByRole('combobox', { name: 'Attribute' }), attribute);
  const valueControl = await within(fieldset).findByRole(
    ['Brand', 'Waterproof', 'Size', 'Colour'].includes(attribute) ? 'combobox' : 'textbox',
    { name: 'Value' },
  );
  if (valueControl.tagName === 'SELECT') {
    await waitFor(() => expect(within(valueControl).getByRole('option', { name: value })).toBeTruthy());
    await user.selectOptions(valueControl, value);
  } else {
    await user.clear(valueControl);
    await user.type(valueControl, value);
  }
  await user.click(within(fieldset).getByRole('button', { name: 'Add filter' }));
}

function rowCheckbox(name: string): HTMLInputElement {
  return screen.getByRole('checkbox', { name: `Select ${name}` }) as HTMLInputElement;
}

beforeEach(() => {
  getSpy.mockReset();
  getSpy.mockImplementation(async (url: string) => serve(url));
  withVariantAxisField = true;
});

afterEach(() => {
  vi.clearAllMocks();
});

// ---------------------------------------------------------------- tests

describe('attribute filter bar (spec 208, FR-011)', () => {
  it('is collapsed behind "Filters (n)" and shows the filterable attributes in a Product and a Variant group', async () => {
    const user = userEvent.setup();
    const { container } = renderHarness(<Harness attributeFilters />);
    const dialog = await openPicker(user);

    const toggle = within(dialog).getByRole('button', { name: 'Filters (0)' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(within(dialog).queryByRole('group', { name: 'Product' })).toBeNull();

    await openFilters(user, dialog);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(getSpy.mock.calls.map((c) => c[0])).toContain(`${BY_FLAG}?flag=isFilterable`);

    const productGroup = within(dialog).getByRole('group', { name: 'Product' });
    const productOptions = within(within(productGroup).getByRole('combobox', { name: 'Attribute' }))
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(productOptions).toEqual(expect.arrayContaining(['Brand', 'Waterproof', 'Weight', 'Legacy code']));
    expect(productOptions).not.toContain('Size');

    const variantGroup = within(dialog).getByRole('group', { name: 'Variant' });
    const variantOptions = within(within(variantGroup).getByRole('combobox', { name: 'Attribute' }))
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(variantOptions).toEqual(expect.arrayContaining(['Size', 'Colour']));
    expect(variantOptions).not.toContain('Brand');
    // The help line is the Variant group's description.
    const help = within(variantGroup).getByText('All variant filters must match the same variant');
    expect(variantGroup.getAttribute('aria-describedby')).toBe(help.id);
    expectNoRawKeys(container);
  });

  it('groups by the isVariantAxis flag list when the attribute rows do not carry the field', async () => {
    withVariantAxisField = false;
    const user = userEvent.setup();
    renderHarness(<Harness attributeFilters />);
    const dialog = await openPicker(user);
    await openFilters(user, dialog);

    expect(getSpy.mock.calls.map((c) => c[0])).toContain(`${BY_FLAG}?flag=isVariantAxis`);
    const variantGroup = within(dialog).getByRole('group', { name: 'Variant' });
    await waitFor(() =>
      expect(
        within(within(variantGroup).getByRole('combobox', { name: 'Attribute' }))
          .getAllByRole('option')
          .map((o) => o.textContent),
      ).toEqual(expect.arrayContaining(['Size', 'Colour'])),
    );
  });

  it('offers options for select attributes, yes/no for booleans and a typed value otherwise', async () => {
    const user = userEvent.setup();
    renderHarness(<Harness attributeFilters />);
    const dialog = await openPicker(user);
    await openFilters(user, dialog);
    const productGroup = within(dialog).getByRole('group', { name: 'Product' });
    const attribute = within(productGroup).getByRole('combobox', { name: 'Attribute' });

    await user.selectOptions(attribute, 'Brand');
    const brandValue = await within(productGroup).findByRole('combobox', { name: 'Value' });
    await waitFor(() =>
      expect(within(brandValue).getAllByRole('option').map((o) => o.textContent)).toEqual(
        expect.arrayContaining(['Acme', 'Globex']),
      ),
    );

    await user.selectOptions(attribute, 'Waterproof');
    const boolValue = await within(productGroup).findByRole('combobox', { name: 'Value' });
    expect(within(boolValue).getAllByRole('option').map((o) => o.textContent)).toEqual(
      expect.arrayContaining(['Yes', 'No']),
    );

    await user.selectOptions(attribute, 'Weight');
    const typed = await within(productGroup).findByRole('textbox', { name: 'Value' });
    expect(typed.getAttribute('placeholder')).toBe('Enter a value');
    // No native validation bubble.
    expect(typed.hasAttribute('required')).toBe(false);
    expect((typed as HTMLInputElement).type).toBe('text');
  });

  it('serialises every level to filter[attr.<key>], ANDs keys, ORs values, and starts from the first page', async () => {
    const user = userEvent.setup();
    renderHarness(<Harness attributeFilters />);
    const dialog = await openPicker(user);
    await openFilters(user, dialog);

    await addFilter(user, dialog, 'Product', 'Brand', 'Acme');
    await waitFor(() => expect(lastProductRequest().getAll('filter[attr.brand]')).toEqual(['acme']));
    expect(lastProductRequest().get('page')).toBe('0');
    await waitFor(() => expect(screen.queryByText('City jacket')).toBeNull());
    expect(screen.getByText('Trail jacket')).toBeTruthy();
    expect(screen.getByText('Cap')).toBeTruthy();

    await addFilter(user, dialog, 'Variant', 'Size', 'L');
    await waitFor(() => expect(lastProductRequest().getAll('filter[attr.size]')).toEqual(['l']));
    expect(lastProductRequest().getAll('filter[attr.brand]')).toEqual(['acme']);
    // A product with no variant never matches a variant-level filter.
    await waitFor(() => expect(screen.queryByText('Cap')).toBeNull());
    expect(screen.getByText('Trail jacket')).toBeTruthy();

    await addFilter(user, dialog, 'Product', 'Brand', 'Globex');
    await waitFor(() => expect(lastProductRequest().getAll('filter[attr.brand]')).toEqual(['acme', 'globex']));
    await waitFor(() => expect(screen.getByText('City jacket')).toBeTruthy());

    await addFilter(user, dialog, 'Product', 'Waterproof', 'Yes');
    await waitFor(() => expect(lastProductRequest().getAll('filter[attr.waterproof]')).toEqual(['true']));
    await waitFor(() => expect(screen.queryByText('City jacket')).toBeNull());
    expect(within(dialog).getByRole('button', { name: 'Filters (4)' })).toBeTruthy();
  });

  it('keeps the filters across page-size changes', async () => {
    const user = userEvent.setup();
    renderHarness(<Harness attributeFilters />);
    const dialog = await openPicker(user);
    await openFilters(user, dialog);
    await addFilter(user, dialog, 'Product', 'Weight', '2');
    await waitFor(() => expect(lastProductRequest().getAll('filter[attr.weight]')).toEqual(['2']));

    const pageSize = within(dialog)
      .getAllByRole('combobox')
      .find((el) => within(el).queryByRole('option', { name: '50' }) !== null)!;
    await user.selectOptions(pageSize, '50');
    await waitFor(() => expect(lastProductRequest().get('pageSize')).toBe('50'));
    expect(lastProductRequest().getAll('filter[attr.weight]')).toEqual(['2']);
  });

  it('"no matches" keeps the selection', async () => {
    const user = userEvent.setup();
    renderHarness(<Harness attributeFilters />);
    const dialog = await openPicker(user);
    await user.click(rowCheckbox('Trail jacket'));
    await openFilters(user, dialog);

    // Trail jacket has an M variant and a blue one, but M-red and L-blue: M + blue is on no
    // single variant of any product.
    await addFilter(user, dialog, 'Variant', 'Size', 'M');
    await addFilter(user, dialog, 'Variant', 'Colour', 'Blue');
    await waitFor(() => expect(lastProductRequest().getAll('filter[attr.color]')).toEqual(['blue']));
    await waitFor(() =>
      expect(within(dialog).getByText('No products match these attribute filters. Your selection is kept.')).toBeTruthy(),
    );
    expect(screen.getByText('1 selected')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Add 1' })).toBeEnabled();
  });

  it('shows a 400 FILTER_NOT_ALLOWED as a non-blocking error and keeps the selection', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    renderHarness(<Harness attributeFilters onConfirm={onConfirm} />);
    const dialog = await openPicker(user);
    await user.click(rowCheckbox('Cap'));
    await openFilters(user, dialog);

    await addFilter(user, dialog, 'Product', 'Legacy code', 'x1');
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('Legacy code');
    expect(alert.textContent).toContain('can no longer be used');
    // Non-blocking: the list, the selection and Add stay.
    expect(screen.getByText('Trail jacket')).toBeTruthy();
    expect(rowCheckbox('Cap').checked).toBe(true);
    expect(screen.getByText('1 selected')).toBeTruthy();
    expect(within(dialog).queryByText('Products could not be loaded.')).toBeNull();

    await user.click(within(dialog).getByRole('button', { name: 'Remove filter Legacy code: x1' }));
    await waitFor(() => expect(within(dialog).queryByRole('alert')).toBeNull());
    expect(lastProductRequest().has('filter[attr.legacy]')).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: 'Add 1' }));
    expect(onConfirm).toHaveBeenCalledWith([expect.objectContaining({ id: 't3' })]);
  });

  it('shows removable chips, and Clear all removes every filter', async () => {
    const user = userEvent.setup();
    renderHarness(<Harness attributeFilters />);
    const dialog = await openPicker(user);
    await openFilters(user, dialog);
    await addFilter(user, dialog, 'Product', 'Brand', 'Acme');
    await addFilter(user, dialog, 'Variant', 'Colour', 'Blue');
    await waitFor(() => expect(lastProductRequest().getAll('filter[attr.color]')).toEqual(['blue']));

    expect(within(dialog).getByText('Brand: Acme')).toBeTruthy();
    expect(within(dialog).getByText('Colour: Blue')).toBeTruthy();
    // The chips stay visible with the panel collapsed.
    await user.click(within(dialog).getByRole('button', { name: 'Filters (2)' }));
    expect(within(dialog).queryByRole('group', { name: 'Product' })).toBeNull();
    expect(within(dialog).getByText('Brand: Acme')).toBeTruthy();

    await user.click(within(dialog).getByRole('button', { name: 'Remove filter Brand: Acme' }));
    await waitFor(() => expect(lastProductRequest().has('filter[attr.brand]')).toBe(false));
    expect(lastProductRequest().getAll('filter[attr.color]')).toEqual(['blue']);
    expect(within(dialog).getByRole('button', { name: 'Filters (1)' })).toBeTruthy();

    await user.click(within(dialog).getByRole('button', { name: 'Clear all filters' }));
    await waitFor(() => expect(lastProductRequest().has('filter[attr.color]')).toBe(false));
    expect(within(dialog).getByRole('button', { name: 'Filters (0)' })).toBeTruthy();
    expect(within(dialog).queryByText('Colour: Blue')).toBeNull();
  });

  it('refuses a typed number that is not one, without a request', async () => {
    const user = userEvent.setup();
    renderHarness(<Harness attributeFilters />);
    const dialog = await openPicker(user);
    await openFilters(user, dialog);
    const before = productRequests().length;
    await addFilter(user, dialog, 'Product', 'Weight', 'heavy');
    const field = within(within(dialog).getByRole('group', { name: 'Product' })).getByRole('textbox', { name: 'Value' });
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(within(dialog).getByText('Enter a number')).toBeTruthy();
    expect(productRequests().length).toBe(before);
    expect(within(dialog).getByRole('button', { name: 'Filters (0)' })).toBeTruthy();
  });

  // Review fix round 2 — the field accepts exactly the plain decimals the server's `DECIMAL_NUMBER`
  // accepts, finite only: `Number()` alone also reads hexadecimal, binary, octal and `Infinity`.
  it.each(['0x10', '0b1', '0o7', 'Infinity', '1e999', '1,5', '.', '1e'])(
    'refuses %s as a number, without a request',
    async (typed) => {
      const user = userEvent.setup();
      renderHarness(<Harness attributeFilters />);
      const dialog = await openPicker(user);
      await openFilters(user, dialog);
      const before = productRequests().length;
      await addFilter(user, dialog, 'Product', 'Weight', typed);
      const field = within(within(dialog).getByRole('group', { name: 'Product' })).getByRole('textbox', { name: 'Value' });
      expect(field.getAttribute('aria-invalid')).toBe('true');
      expect(within(dialog).getByText('Enter a number')).toBeTruthy();
      expect(productRequests().length).toBe(before);
    },
  );

  it.each(['-1.5e3', '.5', '+2', '1.'])('accepts the plain decimal %s', async (typed) => {
    const user = userEvent.setup();
    renderHarness(<Harness attributeFilters />);
    const dialog = await openPicker(user);
    await openFilters(user, dialog);
    await addFilter(user, dialog, 'Product', 'Weight', typed);
    await waitFor(() => expect(lastProductRequest().getAll('filter[attr.weight]')).toEqual([typed]));
    expect(within(dialog).queryByText('Enter a number')).toBeNull();
  });

  it('reads in Polish', async () => {
    const user = userEvent.setup();
    const { container } = renderHarness(<Harness attributeFilters />, 'pl');
    const dialog = await openPicker(user, 'Przeglądaj produkty');
    await user.click(within(dialog).getByRole('button', { name: 'Filtry (0)' }));
    const variantGroup = await within(dialog).findByRole('group', { name: 'Wariant' });
    expect(within(dialog).getByRole('group', { name: 'Produkt' })).toBeTruthy();
    expect(within(variantGroup).getByText('Wszystkie filtry wariantu muszą pasować do tego samego wariantu')).toBeTruthy();
    // The attribute's own label in the reader's language.
    expect(
      within(within(variantGroup).getByRole('combobox', { name: 'Atrybut' }))
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(expect.arrayContaining(['Rozmiar', 'Kolor']));
    expectNoRawKeys(container);
  });

  it('is absent without the prop: no toggle, no attribute request', async () => {
    const user = userEvent.setup();
    renderHarness(<Harness />);
    const dialog = await openPicker(user);
    expect(within(dialog).queryByRole('button', { name: /^Filters/ })).toBeNull();
    expect(getSpy.mock.calls.some((c) => String(c[0]).startsWith(BY_FLAG))).toBe(false);
  });
});
