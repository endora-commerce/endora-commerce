import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { pressOnCommit } from '../helpers/press-on-commit';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { useState, type ReactElement, type ReactNode } from 'react';
import { ADMIN_PREFERENCES_DEFAULTS } from '@endora-commerce/contracts';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import type { Bundle } from '@endora-commerce/admin-kit/i18n';
import { adminSession } from '../helpers/render-with-session';

/**
 * Review fixes for the quote product picker (`specs/208-quote-line-editing/`, FR-011 – FR-016):
 * a non-empty selection is not discarded without a question, the narrow layout, where focus goes
 * when the focused control goes, reaching an invalid quantity on another page, rows kept while
 * loading, Add's pending state, a refused filter's stale rows, the filter limits, and option
 * lists carried by the attribute rows. A caller passing none of the new props is covered by
 * `kit-product-browser.test.tsx`, which must keep passing unchanged in that mode.
 */

const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: { get: (...a: unknown[]) => getSpy(...a), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

const { ProductBrowserDialog, ProductBrowserTrigger } = await import('@endora-commerce/admin-kit/components');
const { AuthProvider, ApiError } = await import('@endora-commerce/admin-kit/lib');
type Item = import('@endora-commerce/admin-kit/components').ProductBrowserItem;
type Pick = Item & { quantity: number };

const REPO_ROOT = resolve(process.cwd(), '..');
function coreBundle(language: 'en' | 'pl'): Bundle {
  const raw = readFileSync(join(REPO_ROOT, 'packages/modules/_i18n/i18n', `${language}.json`), 'utf8');
  return { core: JSON.parse(raw) as Record<string, string> };
}
const BUNDLES = { en: coreBundle('en'), pl: coreBundle('pl') };

const PRODUCTS = '/api/v1/admin/catalog/products';
const BY_FLAG = '/api/v1/admin/catalog/attributes/by-flag';

function item(i: number): Item {
  const n = String(i).padStart(3, '0');
  return { id: `p${n}`, sku: `SKU-${n}`, slug: `p${n}`, name: `Prod ${n}`, status: 'active', type: 'simple', archivedAt: null };
}

let catalog: Item[] = [];
let attributeRows: Array<Record<string, unknown>> = [];
let productsHook: ((params: URLSearchParams) => Promise<unknown> | undefined) | null = null;

function serveProducts(params: URLSearchParams): unknown {
  const q = (params.get('q') ?? '').toLowerCase();
  const rows = catalog.filter((p) => q === '' || p.name.toLowerCase().includes(q));
  const page = Number(params.get('page'));
  const size = Number(params.get('pageSize'));
  return {
    data: rows.slice(page * size, (page + 1) * size),
    pagination: { page, pageSize: size, total: rows.length },
    counts: { all: rows.length, active: rows.length, inactive: 0, archived: 0 },
  };
}

function requested(): string[] {
  return getSpy.mock.calls.map((c) => c[0] as string);
}
function productRequests(): URLSearchParams[] {
  return requested()
    .filter((u) => u.startsWith(`${PRODUCTS}?`))
    .map((u) => new URLSearchParams(u.split('?')[1]));
}

beforeEach(() => {
  getSpy.mockReset();
  catalog = Array.from({ length: 25 }, (_, i) => item(i + 1));
  attributeRows = [];
  productsHook = null;
  getSpy.mockImplementation(async (url: string) => {
    const [path, query = ''] = url.split('?');
    if (path === PRODUCTS) {
      const params = new URLSearchParams(query);
      const hooked = productsHook?.(params);
      if (hooked) return hooked;
      return serveProducts(params);
    }
    if (path === BY_FLAG) return { data: { items: attributeRows } };
    const options = /^\/api\/v1\/admin\/catalog\/attributes\/([^/]+)\/options$/.exec(path!);
    if (options) return { data: { items: [{ value: 'from-request', label: {}, labelDefault: 'From request' }] } };
    throw new Error(`unexpected ${url}`);
  });
});
afterEach(() => vi.clearAllMocks());

// ---------------------------------------------------------------- harness

interface HarnessProps {
  quantities?: boolean;
  filters?: boolean;
  onConfirm?: (items: Pick[]) => void | Promise<void>;
  onCancel?: () => void;
}

function Harness(props: HarnessProps): ReactNode {
  const [open, setOpen] = useState(false);
  const common = {
    open,
    rules: { initialStatus: 'all' as const },
    alreadyAddedIds: [],
    attributeFilters: props.filters,
    onCancel: (): void => {
      props.onCancel?.();
      setOpen(false);
    },
  };
  return (
    <>
      <ProductBrowserTrigger onOpen={(): void => setOpen(true)} />
      {props.quantities === false ? (
        <ProductBrowserDialog
          {...common}
          onConfirm={(items): void => {
            void props.onConfirm?.(items as Pick[]);
            setOpen(false);
          }}
        />
      ) : (
        <ProductBrowserDialog
          {...common}
          quantities
          onConfirm={async (items): Promise<void> => {
            await props.onConfirm?.(items);
            setOpen(false);
          }}
        />
      )}
    </>
  );
}

function renderHarness(ui: ReactElement, language: 'en' | 'pl' = 'en'): ReturnType<typeof render> {
  const session = {
    ...adminSession({ permissions: ['catalog:read'] }),
    preferences: { ...ADMIN_PREFERENCES_DEFAULTS, listPageSizes: { 'catalog-products': 10 } },
  };
  const wrapper = ({ children }: { children: ReactNode }): ReactElement => (
    <TranslationProvider language={language} initialBundle={BUNDLES[language]}>
      <AuthProvider initial={session}>
        <>{children}</>
      </AuthProvider>
    </TranslationProvider>
  );
  return render(ui, { wrapper });
}

type User = ReturnType<typeof userEvent.setup>;

async function openPicker(user: User, label = 'Browse products'): Promise<HTMLElement> {
  await user.click(screen.getByRole('button', { name: label }));
  const dialog = await screen.findByRole('dialog', { name: label });
  await waitFor(() => expect(dialog.querySelector('[aria-busy="true"]')).toBeNull());
  return dialog;
}

const check = (name: string): HTMLInputElement => screen.getByRole('checkbox', { name: `Select ${name}` }) as HTMLInputElement;
const qty = (name: string): HTMLInputElement => screen.getByRole('textbox', { name: `Quantity of ${name}` }) as HTMLInputElement;
const picker = (): HTMLElement => screen.getByRole('dialog', { name: 'Browse products' });
const headers = (scope: HTMLElement): string[] => within(scope).getAllByRole('columnheader').map((th) => th.textContent ?? '');

// ---------------------------------------------------------------- 1. discard confirmation

describe('a non-empty selection is not discarded without a question (quantities)', () => {
  it.each([
    ['Esc', async (user: User): Promise<void> => user.keyboard('{Escape}')],
    ['Cancel', async (user: User): Promise<void> => user.click(within(picker()).getByRole('button', { name: 'Cancel' }))],
    ['a scrim click', async (): Promise<void> => {
      fireEvent.click(document.querySelector('.b2b-scrim')!);
    }],
  ])('%s asks, opening on "Keep selecting", which keeps the picks', async (_label, dismiss) => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    renderHarness(<Harness onCancel={onCancel} />);
    await openPicker(user);
    await user.click(check('Prod 001'));
    await user.click(check('Prod 002'));
    fireEvent.change(qty('Prod 002'), { target: { value: '4' } });
    await dismiss(user);

    const question = await screen.findByRole('dialog', { name: 'Discard 2 selected products?' });
    const keep = within(question).getByRole('button', { name: 'Keep selecting' });
    expect(document.activeElement).toBe(keep);
    expect(onCancel).not.toHaveBeenCalled();
    await user.click(keep);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Discard/ })).toBeNull());
    expect(picker()).toBeTruthy();
    expect(screen.getByText('2 selected')).toBeTruthy();
    expect(qty('Prod 002').value).toBe('4');
  });

  it('Discard closes the picker and returns focus to the trigger; Esc in the question closes only the question', async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    renderHarness(<Harness onCancel={onCancel} />);
    await openPicker(user);
    await user.click(check('Prod 001'));
    await user.keyboard('{Escape}');
    await screen.findByRole('dialog', { name: 'Discard 1 selected product?' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Discard/ })).toBeNull());
    expect(picker()).toBeTruthy();
    expect(onCancel).not.toHaveBeenCalled();

    await user.click(within(picker()).getByRole('button', { name: 'Cancel' }));
    const question = await screen.findByRole('dialog', { name: 'Discard 1 selected product?' });
    await user.click(within(question).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Browse products' }));
  });

  it('closes at once with an empty selection', async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    renderHarness(<Harness onCancel={onCancel} />);
    await openPicker(user);
    await user.keyboard('{Escape}');
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('an Esc that a select or another control already answered does not close the picker', async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    renderHarness(<Harness onCancel={onCancel} />);
    await openPicker(user);
    const pageSize = within(picker())
      .getAllByRole('combobox')
      .find((el) => within(el).queryByRole('option', { name: '50' }) !== null)!;
    fireEvent.keyDown(pageSize, { key: 'Escape' });
    const search = screen.getByRole('searchbox');
    const prevented = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    prevented.preventDefault();
    act(() => {
      search.dispatchEvent(prevented);
    });
    expect(onCancel).not.toHaveBeenCalled();
    expect(picker()).toBeTruthy();
  });

  it('without quantities a selection is still dropped at once, as before', async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    renderHarness(<Harness quantities={false} onCancel={onCancel} />);
    await openPicker(user);
    await user.click(check('Prod 001'));
    await user.keyboard('{Escape}');
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('asks in Polish', async () => {
    const user = userEvent.setup();
    renderHarness(<Harness />, 'pl');
    await openPicker(user, 'Przeglądaj produkty');
    for (const n of ['001', '002', '003', '004', '005']) await user.click(screen.getByRole('checkbox', { name: `Zaznacz Prod ${n}` }));
    await user.keyboard('{Escape}');
    const question = await screen.findByRole('dialog', { name: 'Odrzucić 5 zaznaczonych produktów?' });
    expect(within(question).getByRole('button', { name: 'Wybieraj dalej' })).toBeTruthy();
    expect(within(question).getByRole('button', { name: 'Odrzuć' })).toBeTruthy();
  });
});

// ---------------------------------------------------------------- 2. narrow screens

describe('narrow screens (quantities)', () => {
  it('puts the quantity right after the product and hides the secondary columns below md', async () => {
    const user = userEvent.setup();
    renderHarness(<Harness />);
    const dialog = await openPicker(user);
    expect(headers(dialog).slice(1)).toEqual(['Product', 'Quantity', 'SKU', 'Status', 'Type']);
    for (const name of ['SKU', 'Status', 'Type']) {
      expect(within(dialog).getByRole('columnheader', { name })).toHaveClass('max-md:hidden');
    }
    const row = check('Prod 001').closest('tr')!;
    const cells = within(row).getAllByRole('cell');
    expect(cells.slice(3).every((td) => td.classList.contains('max-md:hidden'))).toBe(true);

    // The name wraps to two lines, and the SKU stays readable under it below md.
    const name = within(row).getByText('Prod 001');
    expect(name).toHaveClass('line-clamp-2');
    expect(name).not.toHaveClass('truncate');
    expect(name.parentElement).not.toHaveClass('max-w-[22rem]');
    const skuUnderName = within(cells[1]!).getByText('SKU-001');
    expect(skuUnderName).toHaveClass('md:hidden');

    await user.click(check('Prod 001'));
    await user.click(within(dialog).getByRole('button', { name: 'Selected (1)' }));
    expect(headers(dialog)).toEqual(['Product', 'Quantity', 'SKU', 'Actions']);
    expect(within(dialog).getByRole('columnheader', { name: 'SKU' })).toHaveClass('max-md:hidden');
  });

  it('without any new prop the columns and the name cell are as before', async () => {
    const user = userEvent.setup();
    renderHarness(<Harness quantities={false} />);
    const dialog = await openPicker(user);
    expect(headers(dialog).slice(1)).toEqual(['Product', 'SKU', 'Status', 'Type']);
    expect(within(dialog).getByRole('columnheader', { name: 'SKU' })).not.toHaveClass('max-md:hidden');
    const name = within(check('Prod 001').closest('tr')!).getByText('Prod 001');
    expect(name).toHaveClass('truncate');
    expect(within(check('Prod 001').closest('tr')!).getAllByText('SKU-001')).toHaveLength(1);
  });
});

// ---------------------------------------------------------------- 3. focus

describe('focus follows a control that goes away', () => {
  it('Remove in the selection view moves to the next Remove, the last one to the previous, the very last to the view heading', async () => {
    const user = userEvent.setup();
    renderHarness(<Harness />);
    const dialog = await openPicker(user);
    for (const n of ['001', '002', '003']) await user.click(check(`Prod ${n}`));
    await user.click(within(dialog).getByRole('button', { name: 'Selected (3)' }));
    const remove = (n: string): HTMLElement => within(dialog).getByRole('button', { name: `Remove Prod ${n} from the selection` });

    await user.click(remove('002'));
    await waitFor(() => expect(document.activeElement).toBe(remove('003')));
    await user.click(remove('003'));
    await waitFor(() => expect(document.activeElement).toBe(remove('001')));
    await user.click(remove('001'));
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole('heading', { name: 'Browse products' })));
  });

  it('Clear selection moves focus to the search field', async () => {
    const user = userEvent.setup();
    renderHarness(<Harness />);
    const dialog = await openPicker(user);
    await user.click(check('Prod 001'));
    await user.click(within(dialog).getByRole('button', { name: 'Clear selection' }));
    expect(document.activeElement).toBe(screen.getByRole('searchbox'));
  });
});

const ATTRS = [
  { id: 'a-brand', key: 'brand', label: {}, labelDefault: 'Brand', valueType: 'string', isVariantAxis: false },
  { id: 'a-size', key: 'size', label: {}, labelDefault: 'Size', valueType: 'string', isVariantAxis: true },
];

async function openFilters(user: User, dialog: HTMLElement): Promise<void> {
  await user.click(within(dialog).getByRole('button', { name: /^Filters \(\d+\)$/ }));
  await within(dialog).findByRole('group', { name: 'Product' });
}

function addTextFilter(dialog: HTMLElement, group: 'Product' | 'Variant', attribute: string, value: string): void {
  const fieldset = within(dialog).getByRole('group', { name: group });
  const attr = within(fieldset).getByRole('combobox', { name: 'Attribute' }) as HTMLSelectElement;
  const key = [...attr.options].find((o) => o.textContent === attribute)!.value;
  if (attr.value !== key) fireEvent.change(attr, { target: { value: key } });
  fireEvent.change(within(fieldset).getByRole('textbox', { name: 'Value' }), { target: { value } });
  fireEvent.click(within(fieldset).getByRole('button', { name: 'Add filter' }));
}

describe('focus in the filter bar', () => {
  it('Add filter returns focus to the attribute field', async () => {
    attributeRows = ATTRS;
    const user = userEvent.setup();
    renderHarness(<Harness filters />);
    const dialog = await openPicker(user);
    await openFilters(user, dialog);
    const fieldset = within(dialog).getByRole('group', { name: 'Product' });
    await user.selectOptions(within(fieldset).getByRole('combobox', { name: 'Attribute' }), 'Brand');
    await user.type(within(fieldset).getByRole('textbox', { name: 'Value' }), 'acme');
    await user.click(within(fieldset).getByRole('button', { name: 'Add filter' }));
    expect(document.activeElement).toBe(within(fieldset).getByRole('combobox', { name: 'Attribute' }));
  });

  it('removing a chip moves to the next chip, the last to the previous, the only one to the Filters button', async () => {
    attributeRows = ATTRS;
    const user = userEvent.setup();
    renderHarness(<Harness filters />);
    const dialog = await openPicker(user);
    await openFilters(user, dialog);
    addTextFilter(dialog, 'Product', 'Brand', 'a');
    addTextFilter(dialog, 'Product', 'Brand', 'b');
    addTextFilter(dialog, 'Product', 'Brand', 'c');
    const chip = (v: string): HTMLElement => within(dialog).getByRole('button', { name: `Remove filter Brand: ${v}` });

    await user.click(chip('b'));
    await waitFor(() => expect(document.activeElement).toBe(chip('c')));
    await user.click(chip('c'));
    await waitFor(() => expect(document.activeElement).toBe(chip('a')));
    await user.click(chip('a'));
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Filters (0)' })));
  });

  it('Clear all filters moves focus to the Filters button', async () => {
    attributeRows = ATTRS;
    const user = userEvent.setup();
    renderHarness(<Harness filters />);
    const dialog = await openPicker(user);
    await openFilters(user, dialog);
    addTextFilter(dialog, 'Product', 'Brand', 'a');
    await user.click(within(dialog).getByRole('button', { name: 'Clear all filters' }));
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Filters (0)' })));
  });
});

// ---------------------------------------------------------------- 4. invalid quantity on another page

describe('a refused confirm leads to the invalid quantities', () => {
  it('focuses the invalid field when the confirm is pressed as soon as another page is there', async () => {
    const user = userEvent.setup();
    renderHarness(<Harness onConfirm={vi.fn()} />);
    const dialog = await openPicker(user);
    await user.click(check('Prod 001'));
    fireEvent.change(qty('Prod 001'), { target: { value: 'x' } });
    await pressOnCommit({
      after: () => user.click(screen.getByRole('button', { name: /Next/ })),
      ready: () => screen.queryByText('Prod 011'),
      press: () => within(dialog).getByRole('button', { name: 'Add 1 product' }),
      then: () => expect(document.activeElement).toBe(qty('Prod 001')),
    });
  });

  it('switches to the selection view, focuses the first invalid field and lists the products as buttons', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    renderHarness(<Harness onConfirm={onConfirm} />);
    const dialog = await openPicker(user);
    await user.click(check('Prod 001'));
    await user.click(check('Prod 002'));
    fireEvent.change(qty('Prod 002'), { target: { value: '0' } });
    fireEvent.change(qty('Prod 001'), { target: { value: 'x' } });
    await user.click(screen.getByRole('button', { name: /Next/ }));
    await waitFor(() => expect(screen.getByText('Prod 011')).toBeTruthy());
    expect(screen.queryByRole('textbox', { name: 'Quantity of Prod 002' })).toBeNull();

    await user.click(within(dialog).getByRole('button', { name: 'Add 2 products' }));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('button', { name: 'Show all products' })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(qty('Prod 001')));

    const alert = within(dialog).getByRole('alert');
    expect(alert.textContent).toContain('Enter a whole number of 1 or more');
    await user.click(within(alert).getByRole('button', { name: 'Prod 002' }));
    expect(document.activeElement).toBe(qty('Prod 002'));

    // A field is described by its own error only.
    const describedBy = qty('Prod 002').getAttribute('aria-describedby')!;
    expect(describedBy.split(' ')).toHaveLength(1);
    expect(document.getElementById(describedBy)!.textContent).toBe('Whole number, 1 or more');

    // From the list view, a name in the alert goes back to the selection view.
    await user.click(within(dialog).getByRole('button', { name: 'Show all products' }));
    await user.click(within(within(dialog).getByRole('alert')).getByRole('button', { name: 'Prod 002' }));
    await waitFor(() => expect(document.activeElement).toBe(qty('Prod 002')));
  });

  it('caps the names with "and N more"', async () => {
    const user = userEvent.setup();
    renderHarness(<Harness />);
    const dialog = await openPicker(user);
    for (let i = 1; i <= 8; i += 1) {
      const name = `Prod ${String(i).padStart(3, '0')}`;
      await user.click(check(name));
      fireEvent.change(qty(name), { target: { value: '0' } });
    }
    await user.click(within(dialog).getByRole('button', { name: 'Add 8 products' }));
    const alert = within(dialog).getByRole('alert');
    expect(within(alert).getAllByRole('button')).toHaveLength(5);
    expect(alert.textContent).toContain('and 3 more');
  });
});

// ---------------------------------------------------------------- 5. loading keeps the rows

describe('loading keeps the rows', () => {
  it('a page change keeps the previous rows, busy, and the focused control', async () => {
    const user = userEvent.setup();
    let release: () => void = () => {};
    renderHarness(<Harness />);
    const dialog = await openPicker(user);
    productsHook = (params): Promise<unknown> | undefined =>
      params.get('page') === '1'
        ? new Promise((resolveFn) => {
            release = (): void => resolveFn(serveProducts(params));
          })
        : undefined;
    const next = screen.getByRole('button', { name: /Next/ });
    await user.click(next);
    expect(screen.getByText('Prod 001')).toBeTruthy();
    expect(screen.getByText('Prod 001').closest('[aria-busy="true"]')).not.toBeNull();
    // Dimmed only while the next answer loads.
    expect(screen.getByText('Prod 001').closest('[aria-busy="true"]')).toHaveClass('opacity-60');
    expect(screen.queryByText('Loading products…')).toBeNull();
    expect(document.activeElement).toBe(next);
    release();
    await waitFor(() => expect(screen.getByText('Prod 011')).toBeTruthy());
    expect(dialog.querySelector('[aria-busy="true"]')).toBeNull();
  });
});

// ---------------------------------------------------------------- 6. Add pending

describe('Add while the confirm is pending', () => {
  it('shows a pending label and confirms once', async () => {
    const user = userEvent.setup();
    let release: () => void = () => {};
    const onConfirm = vi.fn(
      () =>
        new Promise<void>((resolveFn) => {
          release = resolveFn;
        }),
    );
    renderHarness(<Harness onConfirm={onConfirm} />);
    const dialog = await openPicker(user);
    await user.click(check('Prod 001'));
    const add = within(dialog).getByRole('button', { name: 'Add 1 product' });
    fireEvent.click(add);
    fireEvent.click(add);
    const pending = await within(dialog).findByRole('button', { name: 'Adding…' });
    expect(pending).toBeDisabled();
    expect(pending.getAttribute('aria-busy')).toBe('true');
    fireEvent.click(pending);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    release();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});

// ---------------------------------------------------------------- 7. a refused filter

describe('a refused filter', () => {
  it('keeps the chip with its error and presents the old rows as the previous results', async () => {
    attributeRows = ATTRS;
    productsHook = (params): Promise<unknown> | undefined =>
      params.has('filter[attr.brand]')
        ? Promise.reject(
            new ApiError(400, {
              error: { code: 'FILTER_NOT_ALLOWED', message: 'x', details: [{ path: 'filter[attr.brand]', message: 'x' }] },
            } as never),
          )
        : undefined;
    const user = userEvent.setup();
    renderHarness(<Harness filters />);
    const dialog = await openPicker(user);
    await openFilters(user, dialog);
    addTextFilter(dialog, 'Product', 'Brand', 'acme');
    const alert = await within(dialog).findByRole('alert');
    const remove = within(dialog).getByRole('button', { name: 'Remove filter Brand: acme' });
    expect(remove.getAttribute('aria-describedby')).toBe(alert.id);
    expect(remove.closest('li')!.getAttribute('data-invalid')).toBe('true');

    const note = within(dialog).getByText('These are the previous results: the refused filter is not applied.');
    const rows = screen.getByText('Prod 001').closest('[data-stale="true"]') as HTMLElement;
    expect(rows).not.toBeNull();
    // Full contrast: the stale rows stay usable, so they are not dimmed (WCAG 1.4.3); a border and
    // the note mark them instead.
    expect(rows).not.toHaveClass('opacity-60');
    expect(rows).toHaveClass('border-dashed');
    expect(rows.getAttribute('aria-describedby')).toBe(note.id);

    await user.click(remove);
    await waitFor(() => expect(within(dialog).queryByText(/previous results/)).toBeNull());
    expect(dialog.querySelector('[data-stale="true"]')).toBeNull();
  });
});

// Review fix round 2 — a value the server refuses (`400 VALIDATION_FAILED` at `filter[attr.<key>]`: a value
// that does not fit the type, too many values) is that filter refused, exactly as `FILTER_NOT_ALLOWED` is:
// the chip is marked, the old rows stay as the previous results and the selection is kept.
describe('a refused filter value', () => {
  it('is shown as that filter refused, not as a failed list', async () => {
    attributeRows = ATTRS;
    productsHook = (params): Promise<unknown> | undefined =>
      params.has('filter[attr.brand]')
        ? Promise.reject(
            new ApiError(400, {
              error: {
                code: 'VALIDATION_FAILED',
                message: 'x',
                details: [{ path: 'filter[attr.brand]', issue: 'is not an option of this attribute' }],
              },
            } as never),
          )
        : undefined;
    const user = userEvent.setup();
    renderHarness(<Harness filters />);
    const dialog = await openPicker(user);
    await user.click(check('Prod 001'));
    await openFilters(user, dialog);
    addTextFilter(dialog, 'Product', 'Brand', 'acme');
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toBe(
      'The filter Brand was refused: a value does not fit the attribute or there are too many values. Remove it to see results. Your selection is kept.',
    );
    expect(within(dialog).queryByText('Products could not be loaded.')).toBeNull();
    const remove = within(dialog).getByRole('button', { name: 'Remove filter Brand: acme' });
    expect(remove.getAttribute('aria-describedby')).toBe(alert.id);
    expect(remove.closest('li')!.getAttribute('data-invalid')).toBe('true');
    expect(screen.getByText('Prod 001').closest('[data-stale="true"]')).not.toBeNull();
    expect(check('Prod 001').checked).toBe(true);
  });
});

// Review fix round 2 — a filter that reached the server's statement timeout is answered `400
// VALIDATION_FAILED` with `{ path: 'filter', issue: 'attribute_filter_too_broad' }`. Retrying would run the
// same five-second query again, so the picker asks to narrow the filters instead: the message is an alert,
// the old rows and the selection stay, there is no Retry, and the filter bar stays usable.
describe('a filter past the statement timeout', () => {
  const tooBroad = (): Promise<never> =>
    Promise.reject(
      new ApiError(400, {
        error: {
          code: 'VALIDATION_FAILED',
          message: 'The attribute filter took too long to evaluate. Narrow it.',
          details: [{ path: 'filter', issue: 'attribute_filter_too_broad' }],
        },
      } as never),
    );

  it('asks to narrow the filters, keeps the rows and the selection, and offers no Retry', async () => {
    attributeRows = ATTRS;
    let timeouts = 0;
    productsHook = (params): Promise<unknown> | undefined => {
      if (!params.has('filter[attr.brand]') || params.get('q')) return undefined;
      timeouts += 1;
      return tooBroad();
    };
    const user = userEvent.setup();
    renderHarness(<Harness filters />);
    const dialog = await openPicker(user);
    await user.click(check('Prod 001'));
    await openFilters(user, dialog);
    addTextFilter(dialog, 'Product', 'Brand', 'acme');
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toBe(
      'These filters take too long to apply, so they were not applied. Narrow them: add a search term or use fewer values. Your selection is kept.',
    );
    expect(within(dialog).queryByText('Products could not be loaded.')).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(within(dialog).getByText('These are the previous results: the filters are not applied.')).toBeTruthy();
    expect(screen.getByText('Prod 001').closest('[data-stale="true"]')).not.toBeNull();
    expect(check('Prod 001').checked).toBe(true);
    // No chip is blamed: no single key was refused.
    const remove = within(dialog).getByRole('button', { name: 'Remove filter Brand: acme' });
    expect(remove.closest('li')!.getAttribute('data-invalid')).toBeNull();
    expect(timeouts).toBe(1);

    // The bar stays usable: another value can be added, and narrowing with a search term answers.
    const fieldset = within(dialog).getByRole('group', { name: 'Product' });
    expect(within(fieldset).getByRole('combobox', { name: 'Attribute' })).not.toBeDisabled();
    await user.type(screen.getByRole('searchbox'), 'Prod');
    await waitFor(() => expect(within(dialog).queryByRole('alert')).toBeNull());
    expect(dialog.querySelector('[data-stale="true"]')).toBeNull();
    expect(check('Prod 001').checked).toBe(true);
  });

  it('reads in Polish', async () => {
    attributeRows = ATTRS;
    productsHook = (params): Promise<unknown> | undefined => (params.has('filter[attr.brand]') ? tooBroad() : undefined);
    const user = userEvent.setup();
    renderHarness(<Harness filters />, 'pl');
    const dialog = await openPicker(user, 'Przeglądaj produkty');
    await user.click(within(dialog).getByRole('button', { name: /^Filtry \(\d+\)$/ }));
    const fieldset = await within(dialog).findByRole('group', { name: 'Produkt' });
    const attr = within(fieldset).getByRole('combobox', { name: 'Atrybut' }) as HTMLSelectElement;
    fireEvent.change(attr, { target: { value: 'brand' } });
    fireEvent.change(within(fieldset).getByRole('textbox', { name: 'Wartość' }), { target: { value: 'acme' } });
    fireEvent.click(within(fieldset).getByRole('button', { name: 'Dodaj filtr' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toBe(
      'Zastosowanie tych filtrów trwa zbyt długo, więc nie zostały zastosowane. Zawęź je: dodaj frazę wyszukiwania lub użyj mniejszej liczby wartości. Zaznaczenie zostaje zachowane.',
    );
    expect(within(dialog).getByText('To poprzednie wyniki: filtry nie zostały zastosowane.')).toBeTruthy();
  });

  it('any other validation failure stays a load failure with Retry', async () => {
    attributeRows = ATTRS;
    productsHook = (params): Promise<unknown> | undefined =>
      params.has('filter[attr.brand]')
        ? Promise.reject(
            new ApiError(400, {
              error: { code: 'VALIDATION_FAILED', message: 'x', details: [{ path: 'pageSize', issue: 'too big' }] },
            } as never),
          )
        : undefined;
    const user = userEvent.setup();
    renderHarness(<Harness filters />);
    const dialog = await openPicker(user);
    await openFilters(user, dialog);
    addTextFilter(dialog, 'Product', 'Brand', 'acme');
    const alert = await within(dialog).findByRole('alert');
    expect(within(alert).getByText('Products could not be loaded.')).toBeTruthy();
    expect(within(alert).getByRole('button', { name: 'Retry' })).toBeTruthy();
  });
});

// ---------------------------------------------------------------- 8. filter limits

describe('the filter limits the server enforces', () => {
  const many = Array.from({ length: 12 }, (_, i) => ({
    id: `a-${i}`,
    key: `k${i}`,
    label: {},
    labelDefault: `Attr ${i}`,
    valueType: 'string',
    isVariantAxis: false,
  }));

  function addButton(dialog: HTMLElement): HTMLButtonElement {
    return within(within(dialog).getByRole('group', { name: 'Product' })).getByRole('button', { name: 'Add filter' }) as HTMLButtonElement;
  }
  function choose(dialog: HTMLElement, attribute: string, value: string): void {
    const fieldset = within(dialog).getByRole('group', { name: 'Product' });
    const attr = within(fieldset).getByRole('combobox', { name: 'Attribute' }) as HTMLSelectElement;
    const key = [...attr.options].find((o) => o.textContent === attribute)!.value;
    if (attr.value !== key) fireEvent.change(attr, { target: { value: key } });
    fireEvent.change(within(fieldset).getByRole('textbox', { name: 'Value' }), { target: { value } });
  }

  it('at 10 attributes a new attribute cannot be added, and says why', async () => {
    attributeRows = many;
    const user = userEvent.setup();
    renderHarness(<Harness filters />);
    const dialog = await openPicker(user);
    await openFilters(user, dialog);
    for (let i = 0; i < 10; i += 1) addTextFilter(dialog, 'Product', `Attr ${i}`, 'v');
    choose(dialog, 'Attr 10', 'v');
    const add = addButton(dialog);
    expect(add).toBeDisabled();
    const reason = within(dialog).getByText('You can filter on at most 10 attributes at once.');
    expect(add.getAttribute('aria-describedby')).toBe(reason.id);
    // A further value of an attribute already used is still allowed.
    choose(dialog, 'Attr 3', 'w');
    expect(addButton(dialog)).toBeEnabled();
    expect(within(dialog).queryByText('You can filter on at most 10 attributes at once.')).toBeNull();
  });

  it('at 20 values of one attribute, and at 50 values in all, Add filter is disabled with the reason', async () => {
    attributeRows = many;
    const user = userEvent.setup();
    renderHarness(<Harness filters />);
    const dialog = await openPicker(user);
    await openFilters(user, dialog);
    for (let i = 0; i < 20; i += 1) addTextFilter(dialog, 'Product', 'Attr 0', `v${i}`);
    choose(dialog, 'Attr 0', 'v20');
    expect(addButton(dialog)).toBeDisabled();
    expect(within(dialog).getByText('You can choose at most 20 values of one attribute.')).toBeTruthy();

    for (let i = 0; i < 20; i += 1) addTextFilter(dialog, 'Product', 'Attr 1', `v${i}`);
    for (let i = 0; i < 10; i += 1) addTextFilter(dialog, 'Product', 'Attr 2', `v${i}`);
    expect(within(dialog).getByRole('button', { name: 'Filters (50)' })).toBeTruthy();
    choose(dialog, 'Attr 3', 'v');
    expect(addButton(dialog)).toBeDisabled();
    expect(within(dialog).getByText('You can use at most 50 filter values at once.')).toBeTruthy();
    expect(productRequests().at(-1)!.getAll('filter[attr.k2]')).toHaveLength(10);
  });
});

// ---------------------------------------------------------------- 11. options carried by the rows

describe('option lists carried by the attribute rows', () => {
  it('uses the options a row carries and does not ask for them', async () => {
    attributeRows = [
      {
        id: 'a-colour',
        key: 'colour',
        label: {},
        labelDefault: 'Colour',
        valueType: 'select',
        isVariantAxis: true,
        options: [
          { value: 'red', label: { en: 'Red' }, labelDefault: 'Red' },
          { value: 'blue', label: {}, labelDefault: 'Blue' },
        ],
      },
      { id: 'a-brand', key: 'brand', label: {}, labelDefault: 'Brand', valueType: 'select', isVariantAxis: false },
    ];
    const user = userEvent.setup();
    renderHarness(<Harness filters />);
    const dialog = await openPicker(user);
    await openFilters(user, dialog);
    const variant = within(dialog).getByRole('group', { name: 'Variant' });
    await user.selectOptions(within(variant).getByRole('combobox', { name: 'Attribute' }), 'Colour');
    const value = within(variant).getByRole('combobox', { name: 'Value' });
    expect(within(value).getAllByRole('option').map((o) => o.textContent)).toEqual(['Choose…', 'Red', 'Blue']);
    expect(requested().some((u) => u.includes('/attributes/a-colour/options'))).toBe(false);
    await user.selectOptions(value, 'Red');
    await user.click(within(variant).getByRole('button', { name: 'Add filter' }));
    expect(within(dialog).getByText('Colour: Red')).toBeTruthy();

    // A row without options still asks, as before.
    const product = within(dialog).getByRole('group', { name: 'Product' });
    await user.selectOptions(within(product).getByRole('combobox', { name: 'Attribute' }), 'Brand');
    await waitFor(() => expect(requested()).toContain('/api/v1/admin/catalog/attributes/a-brand/options'));
  });
});

// ---------------------------------------------------------------- 12. review round 2

describe('Retry after a failed confirm (quantities)', () => {
  function failingOnce(): ReturnType<typeof vi.fn<(items: Pick[]) => Promise<void>>> {
    let attempt = 0;
    return vi.fn(async (_items: Pick[]): Promise<void> => {
      attempt += 1;
      if (attempt === 1) throw new Error('boom');
    });
  }

  it('sends the current selection and quantities, not the failed snapshot', async () => {
    const user = userEvent.setup();
    const onConfirm = failingOnce();
    renderHarness(<Harness onConfirm={onConfirm} />);
    const dialog = await openPicker(user);
    for (const n of ['001', '002', '003']) await user.click(check(`Prod ${n}`));
    fireEvent.change(qty('Prod 002'), { target: { value: '4' } });
    await user.click(within(dialog).getByRole('button', { name: 'Add 3 products' }));
    const retry = await within(dialog).findByRole('button', { name: 'Retry' });

    fireEvent.change(qty('Prod 001'), { target: { value: '7' } });
    await user.click(check('Prod 003'));
    await user.click(retry);
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(2));
    expect(onConfirm.mock.calls[1]![0].map((p) => [p.id, p.quantity])).toEqual([['p001', 7], ['p002', 4]]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('refuses an invalid quantity as Add does, and sends nothing for an empty selection', async () => {
    const user = userEvent.setup();
    const onConfirm = failingOnce();
    renderHarness(<Harness onConfirm={onConfirm} />);
    const dialog = await openPicker(user);
    await user.click(check('Prod 001'));
    await user.click(within(dialog).getByRole('button', { name: 'Add 1 product' }));
    const retry = await within(dialog).findByRole('button', { name: 'Retry' });

    fireEvent.change(qty('Prod 001'), { target: { value: '0' } });
    await user.click(retry);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(within(dialog).getByText(/Enter a whole number of 1 or more/)).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(qty('Prod 001')));

    await user.click(within(dialog).getByRole('button', { name: 'Clear selection' }));
    await user.click(within(dialog).getByRole('button', { name: 'Retry' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});

describe('Keep selecting after a scrim click', () => {
  it('returns focus inside the picker, so Esc and the focus trap still work', async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    renderHarness(<Harness onCancel={onCancel} />);
    await openPicker(user);
    await user.click(check('Prod 001'));
    // A click on the scrim leaves focus on the body, as a browser does.
    (document.activeElement as HTMLElement).blur();
    fireEvent.click(document.querySelector('.b2b-scrim')!);
    const question = await screen.findByRole('dialog', { name: 'Discard 1 selected product?' });
    await user.click(within(question).getByRole('button', { name: 'Keep selecting' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Discard/ })).toBeNull());
    expect(picker().contains(document.activeElement)).toBe(true);

    await user.keyboard('{Escape}');
    expect(await screen.findByRole('dialog', { name: 'Discard 1 selected product?' })).toBeTruthy();
    expect(onCancel).not.toHaveBeenCalled();
  });

  // Review fix round 1 (finding 5) — the heading focus lands on there shows the ring: a script's focus after
  // a pointer click does not match `:focus-visible`, so the picker marks it and the theme rings the mark too.
  it('lands on the picker heading, which shows the focus ring while focused', async () => {
    const user = userEvent.setup();
    renderHarness(<Harness />);
    await openPicker(user);
    await user.click(check('Prod 001'));
    (document.activeElement as HTMLElement).blur();
    fireEvent.click(document.querySelector('.b2b-scrim')!);
    const question = await screen.findByRole('dialog', { name: 'Discard 1 selected product?' });
    await user.click(within(question).getByRole('button', { name: 'Keep selecting' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Discard/ })).toBeNull());
    const heading = within(picker()).getByRole('heading', { level: 2 });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(heading.classList.contains('b2b-drawer__title')).toBe(true);
    expect(heading.hasAttribute('data-focus-ring')).toBe(true);

    const theme = readFileSync(join(REPO_ROOT, 'packages/admin-kit/theme.css'), 'utf8');
    const rule = /\.b2b-drawer__title:focus-visible,\s*\.b2b-drawer__title\[data-focus-ring\]:focus\s*\{([^}]*)\}/.exec(theme);
    expect(rule, 'the heading ring rule in theme.css').not.toBeNull();
    expect(rule![1]).toMatch(/outline:\s*2px solid var\(--ring-color\)/);

    // The mark lasts only while the script's focus does.
    await user.click(check('Prod 002'));
    expect(heading.hasAttribute('data-focus-ring')).toBe(false);
  });

  it('after Esc or Cancel, focus goes back to the control that asked', async () => {
    const user = userEvent.setup();
    renderHarness(<Harness />);
    await openPicker(user);
    await user.click(check('Prod 001'));
    const cancel = within(picker()).getByRole('button', { name: 'Cancel' });
    await user.click(cancel);
    const question = await screen.findByRole('dialog', { name: 'Discard 1 selected product?' });
    await user.click(within(question).getByRole('button', { name: 'Keep selecting' }));
    await waitFor(() => expect(document.activeElement).toBe(cancel));
  });
});

describe('focus asked for once is not taken again later', () => {
  it('a name in the alert, on the open selection view, does not pull focus back while another field is typed in', async () => {
    const user = userEvent.setup();
    renderHarness(<Harness />);
    const dialog = await openPicker(user);
    await user.click(check('Prod 001'));
    await user.click(check('Prod 002'));
    fireEvent.change(qty('Prod 001'), { target: { value: '0' } });
    fireEvent.change(qty('Prod 002'), { target: { value: '0' } });
    await user.click(within(dialog).getByRole('button', { name: 'Selected (2)' }));
    await user.click(within(dialog).getByRole('button', { name: 'Add 2 products' }));
    await waitFor(() => expect(document.activeElement).toBe(qty('Prod 001')));

    await user.click(within(within(dialog).getByRole('alert')).getByRole('button', { name: 'Prod 002' }));
    expect(document.activeElement).toBe(qty('Prod 002'));

    await user.click(qty('Prod 001'));
    await user.keyboard('{Backspace}5');
    expect(document.activeElement).toBe(qty('Prod 001'));
    expect(qty('Prod 001').value).toBe('5');
  });
});

describe('a long name or SKU without spaces (quantities)', () => {
  it('may break anywhere in the list and in the selection view, so 360 px does not scroll sideways', async () => {
    const longName = 'Supercalifragilisticexpialidoc'; // 30 characters, 31 with the x
    const longSku = 'SKU-ABCDEFGHIJKLMNOPQRSTUVWXYZ0'; // 31 characters
    catalog = [{ ...item(1), name: `${longName}x`, sku: longSku }, ...catalog.slice(1)];
    const user = userEvent.setup();
    renderHarness(<Harness />);
    const dialog = await openPicker(user);
    const assertBreaks = (): void => {
      const name = within(dialog).getByText(`${longName}x`);
      expect(name).toHaveClass('[overflow-wrap:anywhere]');
      expect(name.parentElement).toHaveClass('min-w-0');
      const skuUnderName = within(name.parentElement!).getByText(longSku);
      expect(skuUnderName).toHaveClass('[overflow-wrap:anywhere]');
    };
    assertBreaks();
    await user.click(check(`${longName}x`));
    await user.click(within(dialog).getByRole('button', { name: 'Selected (1)' }));
    assertBreaks();
    const skuColumn = within(dialog).getAllByText(longSku).find((el) => el.closest('td')?.classList.contains('max-md:hidden'));
    expect(skuColumn).toHaveClass('[overflow-wrap:anywhere]');
  });
});
