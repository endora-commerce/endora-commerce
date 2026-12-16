import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { useState, type ReactElement, type ReactNode } from 'react';
import { ADMIN_PREFERENCES_DEFAULTS, ADMIN_PRODUCT_SELECTION_MAX, LINE_QUANTITY_MAX } from '@endora-commerce/contracts';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import type { Bundle } from '@endora-commerce/admin-kit/i18n';
import { adminSession } from '../helpers/render-with-session';

/**
 * QA edges for the quote product picker (`specs/208-quote-line-editing/`, FR-011 – FR-016):
 * quantity parsing, the cap with quantities, a pick that leaves the filter, remove and re-pick,
 * confirm failing / retrying / double, and the attribute filter bar's request handling
 * (page back to 1, stale answer, special characters, attribute list failing or empty).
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
const { AuthProvider } = await import('@endora-commerce/admin-kit/lib');
type Item = import('@endora-commerce/admin-kit/components').ProductBrowserItem;
type Pick = Item & { quantity: number };

const REPO_ROOT = resolve(process.cwd(), '..');
const BUNDLE: Bundle = {
  core: JSON.parse(readFileSync(join(REPO_ROOT, 'packages/modules/_i18n/i18n/en.json'), 'utf8')) as Record<string, string>,
};

const PRODUCTS = '/api/v1/admin/catalog/products';
const BY_FLAG = '/api/v1/admin/catalog/attributes/by-flag';

function item(i: number, extra: Partial<Item> = {}): Item {
  const n = String(i).padStart(3, '0');
  return { id: `p${n}`, sku: `SKU-${n}`, slug: `p${n}`, name: `Prod ${n}`, status: 'active', type: 'simple', archivedAt: null, ...extra };
}

let catalog: Item[] = [];
let attributeRows: Array<Record<string, unknown>> = [];
let pageSize = 10;
/** Optional hook: a per-request override that may answer later or throw. */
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

function productRequests(): URLSearchParams[] {
  return getSpy.mock.calls
    .map((c) => c[0] as string)
    .filter((u) => u.startsWith(`${PRODUCTS}?`))
    .map((u) => new URLSearchParams(u.split('?')[1]));
}

beforeEach(() => {
  getSpy.mockReset();
  catalog = Array.from({ length: 25 }, (_, i) => item(i + 1));
  attributeRows = [];
  pageSize = 10;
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
    throw new Error(`unexpected ${url}`);
  });
});
afterEach(() => vi.clearAllMocks());

// ---------------------------------------------------------------- harness

interface HarnessProps {
  onConfirm?: (items: Pick[]) => void | Promise<void>;
  filters?: boolean;
  alreadyAddedIds?: string[];
}

function Harness(props: HarnessProps): ReactNode {
  const [open, setOpen] = useState(false);
  return (
    <>
      <ProductBrowserTrigger onOpen={(): void => setOpen(true)} />
      <ProductBrowserDialog
        open={open}
        rules={{ initialStatus: 'all' }}
        alreadyAddedIds={props.alreadyAddedIds ?? []}
        quantities
        alreadyAddedSelectable
        attributeFilters={props.filters}
        onConfirm={async (items): Promise<void> => {
          await props.onConfirm?.(items);
          setOpen(false);
        }}
        onCancel={(): void => setOpen(false)}
      />
    </>
  );
}

function renderHarness(ui: ReactElement): ReturnType<typeof render> {
  const session = {
    ...adminSession({ permissions: ['catalog:read'] }),
    preferences: { ...ADMIN_PREFERENCES_DEFAULTS, listPageSizes: { 'catalog-products': pageSize } },
  };
  const wrapper = ({ children }: { children: ReactNode }): ReactElement => (
    <TranslationProvider language="en" initialBundle={BUNDLE}>
      <AuthProvider initial={session}>
        <>{children}</>
      </AuthProvider>
    </TranslationProvider>
  );
  return render(ui, { wrapper });
}

type User = ReturnType<typeof userEvent.setup>;

async function openPicker(user: User): Promise<HTMLElement> {
  await user.click(screen.getByRole('button', { name: 'Browse products' }));
  const dialog = await screen.findByRole('dialog');
  await waitFor(() => expect(dialog.querySelector('[aria-busy="true"]')).toBeNull());
  return dialog;
}

const check = (name: string): HTMLInputElement => screen.getByRole('checkbox', { name: `Select ${name}` }) as HTMLInputElement;
const qty = (name: string): HTMLInputElement => screen.getByRole('textbox', { name: `Quantity of ${name}` }) as HTMLInputElement;

// ---------------------------------------------------------------- quantity parsing

describe('quantity edges (FR-012, FR-014)', () => {
  it.each([
    ['negative', '-1'],
    ['exponent', '1e3'],
    ['decimal', '1.5'],
    ['zero', '0'],
    ['pasted text', '3 pcs'],
    ['pasted text with a thousands separator', '1,000'],
    ['over the maximum', String(LINE_QUANTITY_MAX + 1)],
    ['whitespace only', '   '],
  ])('refuses %s (%s) and keeps the selection', async (_label, value) => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    renderHarness(<Harness onConfirm={onConfirm} />);
    const dialog = await openPicker(user);
    await user.click(check('Prod 001'));
    fireEvent.change(qty('Prod 001'), { target: { value } });
    await user.click(within(dialog).getByRole('button', { name: 'Add 1 product' }));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('alert').textContent).toContain('Prod 001');
    expect(screen.getByText('1 selected')).toBeTruthy();
  });

  it.each([
    ['1', 1],
    [' 7 ', 7],
    ['007', 7],
    [String(LINE_QUANTITY_MAX), LINE_QUANTITY_MAX],
  ])('accepts %j as %d', async (value, expected) => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    renderHarness(<Harness onConfirm={onConfirm} />);
    const dialog = await openPicker(user);
    await user.click(check('Prod 001'));
    fireEvent.change(qty('Prod 001'), { target: { value } });
    await user.click(within(dialog).getByRole('button', { name: 'Add 1 product' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm.mock.calls[0]![0][0].quantity).toBe(expected);
  });

  it('a pick whose row leaves the current filter keeps its quantity, stays in the selection view and is confirmed', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    renderHarness(<Harness onConfirm={onConfirm} />);
    const dialog = await openPicker(user);
    await user.click(check('Prod 001'));
    fireEvent.change(qty('Prod 001'), { target: { value: '6' } });
    await user.type(screen.getByRole('searchbox'), 'Prod 02');
    await waitFor(() => expect(screen.queryByText('Prod 001')).toBeNull());
    expect(screen.getByText('1 selected')).toBeTruthy();
    await user.click(check('Prod 020'));
    await user.click(within(dialog).getByRole('button', { name: 'Selected (2)' }));
    expect(qty('Prod 001').value).toBe('6');
    await user.click(within(dialog).getByRole('button', { name: 'Add 2 products' }));
    expect(onConfirm.mock.calls[0]![0].map((p: Pick) => [p.id, p.quantity])).toEqual([['p001', 6], ['p020', 1]]);
  });

  it('remove in the selection view then re-pick: quantity restarts at 1 and the pick goes last', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    renderHarness(<Harness onConfirm={onConfirm} />);
    const dialog = await openPicker(user);
    await user.click(check('Prod 001'));
    await user.click(check('Prod 002'));
    fireEvent.change(qty('Prod 001'), { target: { value: '9' } });
    await user.click(within(dialog).getByRole('button', { name: 'Selected (2)' }));
    await user.click(within(dialog).getByRole('button', { name: 'Remove Prod 001 from the selection' }));
    await user.click(within(dialog).getByRole('button', { name: 'Show all products' }));
    await waitFor(() => expect(check('Prod 001')).toBeTruthy());
    await user.click(check('Prod 001'));
    expect(qty('Prod 001').value).toBe('1');
    await user.click(within(dialog).getByRole('button', { name: 'Add 2 products' }));
    expect(onConfirm.mock.calls[0]![0].map((p: Pick) => [p.id, p.quantity])).toEqual([['p002', 1], ['p001', 1]]);
  });

  it('removing the last pick in the selection view returns to the list', async () => {
    const user = userEvent.setup();
    renderHarness(<Harness />);
    const dialog = await openPicker(user);
    await user.click(check('Prod 001'));
    await user.click(within(dialog).getByRole('button', { name: 'Selected (1)' }));
    await user.click(within(dialog).getByRole('button', { name: 'Remove Prod 001 from the selection' }));
    await waitFor(() => expect(screen.getByText('Prod 002')).toBeTruthy());
  });

  it(`at the ${ADMIN_PRODUCT_SELECTION_MAX}-pick cap, with quantities, one removal reopens a row and the 200 are confirmed with their quantities`, async () => {
    catalog = Array.from({ length: ADMIN_PRODUCT_SELECTION_MAX + 5 }, (_, i) => item(i));
    pageSize = 500;
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    renderHarness(<Harness onConfirm={onConfirm} />);
    const dialog = await openPicker(user);
    await user.click(screen.getByRole('checkbox', { name: 'Select all selectable products on this page' }));
    expect(screen.getByText(`${ADMIN_PRODUCT_SELECTION_MAX} selected`)).toBeTruthy();
    expect(check(`Prod ${String(ADMIN_PRODUCT_SELECTION_MAX).padStart(3, '0')}`).disabled).toBe(true);
    await user.click(check('Prod 000'));
    expect(check(`Prod ${String(ADMIN_PRODUCT_SELECTION_MAX).padStart(3, '0')}`).disabled).toBe(false);
    await user.click(check(`Prod ${String(ADMIN_PRODUCT_SELECTION_MAX).padStart(3, '0')}`));
    await user.click(within(dialog).getByRole('button', { name: `Add ${ADMIN_PRODUCT_SELECTION_MAX} products` }));
    const sent = onConfirm.mock.calls[0]![0] as Pick[];
    expect(sent).toHaveLength(ADMIN_PRODUCT_SELECTION_MAX);
    expect(new Set(sent.map((p) => p.id)).size).toBe(ADMIN_PRODUCT_SELECTION_MAX);
    expect(sent.every((p) => p.quantity === 1)).toBe(true);
    expect(sent.at(-1)!.id).toBe(`p${String(ADMIN_PRODUCT_SELECTION_MAX).padStart(3, '0')}`);
  });

  it('a failed confirm keeps picks and quantities, Retry re-sends the same picks, a double click confirms once', async () => {
    const user = userEvent.setup();
    let attempt = 0;
    let release: () => void = () => {};
    const onConfirm = vi.fn(async (_items: Pick[]): Promise<void> => {
      attempt += 1;
      if (attempt === 1) throw new Error('boom');
      await new Promise<void>((resolveFn) => {
        release = resolveFn;
      });
    });
    renderHarness(<Harness onConfirm={onConfirm} />);
    const dialog = await openPicker(user);
    await user.click(check('Prod 003'));
    await user.click(check('Prod 001'));
    fireEvent.change(qty('Prod 003'), { target: { value: '4' } });
    const add = within(dialog).getByRole('button', { name: 'Add 2 products' });
    await user.click(add);
    const retry = await within(dialog).findByRole('button', { name: 'Retry' });
    expect(qty('Prod 003').value).toBe('4');
    await user.click(retry);
    // pending: Add reads "Adding…" and is disabled, so a second click cannot confirm again
    await waitFor(() => expect((within(dialog).getByRole('button', { name: 'Adding…' }) as HTMLButtonElement).disabled).toBe(true));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Adding…' }));
    expect(onConfirm).toHaveBeenCalledTimes(2);
    expect(onConfirm.mock.calls[1]![0]).toEqual(onConfirm.mock.calls[0]![0]);
    expect((onConfirm.mock.calls[1]![0] as unknown as Pick[]).map((p) => [p.id, p.quantity])).toEqual([['p003', 4], ['p001', 1]]);
    release();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('an already-added product is marked, stays selectable and is confirmed as a further pick', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    renderHarness(<Harness onConfirm={onConfirm} alreadyAddedIds={['p001']} />);
    const dialog = await openPicker(user);
    expect(check('Prod 001').disabled).toBe(false);
    await user.click(check('Prod 001'));
    await user.click(within(dialog).getByRole('button', { name: 'Add 1 product' }));
    expect(onConfirm.mock.calls[0]![0][0].id).toBe('p001');
  });
});

// ---------------------------------------------------------------- filters

const ATTRS = [
  { id: 'a-brand', key: 'brand', label: {}, labelDefault: 'Brand', valueType: 'string', isVariantAxis: false },
  { id: 'a-dot', key: 'a.b', label: {}, labelDefault: 'Dotted', valueType: 'string', isVariantAxis: false },
  { id: 'a-sz', key: 'size', label: {}, labelDefault: 'Size', valueType: 'string', isVariantAxis: true },
];

async function openFilters(user: User, dialog: HTMLElement): Promise<void> {
  await user.click(within(dialog).getByRole('button', { name: /^Filters \(\d+\)$/ }));
}

async function addTextFilter(user: User, dialog: HTMLElement, group: 'Product' | 'Variant', attribute: string, value: string): Promise<void> {
  const fieldset = await within(dialog).findByRole('group', { name: group });
  await user.selectOptions(within(fieldset).getByRole('combobox', { name: 'Attribute' }), attribute);
  const input = within(fieldset).getByRole('textbox', { name: 'Value' });
  fireEvent.change(input, { target: { value } });
  await user.click(within(fieldset).getByRole('button', { name: 'Add filter' }));
}

describe('attribute filters edges (FR-011)', () => {
  it('sends special characters and dots in keys and values encoded, one parameter per value, and shows them as typed', async () => {
    attributeRows = ATTRS;
    const user = userEvent.setup();
    renderHarness(<Harness filters />);
    const dialog = await openPicker(user);
    await openFilters(user, dialog);
    await addTextFilter(user, dialog, 'Product', 'Dotted', 'a&b=c [x] ą');
    await waitFor(() => expect(productRequests().at(-1)!.getAll('filter[attr.a.b]')).toEqual(['a&b=c [x] ą']));
    const raw = getSpy.mock.calls.map((c) => c[0] as string).at(-1)!;
    expect(raw).not.toContain('a&b=c');
    await addTextFilter(user, dialog, 'Product', 'Dotted', 'second');
    await waitFor(() => expect(productRequests().at(-1)!.getAll('filter[attr.a.b]')).toEqual(['a&b=c [x] ą', 'second']));
    expect(within(dialog).getByRole('button', { name: 'Filters (2)' })).toBeTruthy();
  });

  it('a filter change from page 3 asks for page 0', async () => {
    attributeRows = ATTRS;
    const user = userEvent.setup();
    renderHarness(<Harness filters />);
    const dialog = await openPicker(user);
    await user.click(screen.getByRole('button', { name: /Next/ }));
    await user.click(screen.getByRole('button', { name: /Next/ }));
    await waitFor(() => expect(productRequests().at(-1)!.get('page')).toBe('2'));
    await openFilters(user, dialog);
    await addTextFilter(user, dialog, 'Product', 'Brand', 'x');
    await waitFor(() => expect(productRequests().at(-1)!.getAll('filter[attr.brand]')).toEqual(['x']));
    expect(productRequests().at(-1)!.get('page')).toBe('0');
  });

  it('drops a stale answer that arrives after a newer one', async () => {
    attributeRows = ATTRS;
    const user = userEvent.setup();
    let releaseFirst: (v: unknown) => void = () => {};
    productsHook = (params): Promise<unknown> | undefined => {
      if (params.getAll('filter[attr.brand]').join() === 'slow' && !params.has('filter[attr.size]')) {
        return new Promise((resolveFn) => {
          releaseFirst = resolveFn;
        });
      }
      return undefined;
    };
    renderHarness(<Harness filters />);
    const dialog = await openPicker(user);
    await openFilters(user, dialog);
    await addTextFilter(user, dialog, 'Product', 'Brand', 'slow');
    await waitFor(() => expect(productRequests().at(-1)!.getAll('filter[attr.brand]')).toEqual(['slow']));
    await addTextFilter(user, dialog, 'Variant', 'Size', 'm');
    await waitFor(() => expect(screen.getByText('Prod 001')).toBeTruthy());
    catalog = [item(99, { name: 'STALE ROW' })];
    releaseFirst(serveProducts(new URLSearchParams('page=0&pageSize=10')));
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText('STALE ROW')).toBeNull();
    expect(screen.getByText('Prod 001')).toBeTruthy();
  });

  it('shows a retryable error when the attribute list fails, without blocking the list', async () => {
    let fail = true;
    getSpy.mockImplementation(async (url: string) => {
      const [path, query = ''] = url.split('?');
      if (path === BY_FLAG) {
        if (fail) throw new Error('down');
        return { data: { items: ATTRS } };
      }
      return serveProducts(new URLSearchParams(query));
    });
    const user = userEvent.setup();
    renderHarness(<Harness filters />);
    const dialog = await openPicker(user);
    await openFilters(user, dialog);
    expect(await within(dialog).findByText('Filters could not be loaded.')).toBeTruthy();
    expect(screen.getByText('Prod 001')).toBeTruthy();
    fail = false;
    await user.click(within(dialog).getAllByRole('button', { name: 'Retry' })[0]!);
    expect(await within(dialog).findByRole('group', { name: 'Product' })).toBeTruthy();
  });

  it('says so when no attribute is filterable', async () => {
    attributeRows = [];
    const user = userEvent.setup();
    renderHarness(<Harness filters />);
    const dialog = await openPicker(user);
    await openFilters(user, dialog);
    expect(await within(dialog).findByText('No attribute in the catalogue is marked as filterable.')).toBeTruthy();
  });

  it('the filtered view that matches nothing keeps the selection and its quantities', async () => {
    attributeRows = ATTRS;
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    renderHarness(<Harness filters onConfirm={onConfirm} />);
    const dialog = await openPicker(user);
    await user.click(check('Prod 001'));
    fireEvent.change(qty('Prod 001'), { target: { value: '5' } });
    productsHook = (params): Promise<unknown> | undefined =>
      params.has('filter[attr.brand]')
        ? Promise.resolve({ data: [], pagination: { page: 0, pageSize: 10, total: 0 }, counts: { all: 0, active: 0, inactive: 0, archived: 0 } })
        : undefined;
    await openFilters(user, dialog);
    await addTextFilter(user, dialog, 'Product', 'Brand', 'none');
    await waitFor(() => expect(screen.getByText(/No products match these attribute filters/)).toBeTruthy());
    await user.click(within(dialog).getByRole('button', { name: 'Add 1 product' }));
    expect(onConfirm.mock.calls[0]![0][0].quantity).toBe(5);
  });
});
