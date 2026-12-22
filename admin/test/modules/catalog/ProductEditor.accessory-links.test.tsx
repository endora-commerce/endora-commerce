import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { PRODUCT_ID, api, en, renderEditor, setUpEditorApi } from './product-editor-harness';

/**
 * `specs/208-quote-line-editing/` T074 (FR-033; R-5; U5) — the product editor's links tab carries an
 * *Accessories* sub-table beside Related, Up-sell and Cross-sell: the same sub-table, the same add and
 * remove, an *Accessory* choice in the kind select, independence from a cross-sell to the same product,
 * and an empty-state line saying accessories are kept for the admin panel and never shown to customers. No
 * screen suggests them yet, so the line promises no quote suggestions (review fix round 2).
 */

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  const { api: double } = await import('./product-editor-api-double');
  return { ...actual, apiClient: double };
});

// The picker's own search is out of scope here: a plain input that reports the id typed.
vi.mock('@endora-commerce/admin-kit/components', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/components')>('@endora-commerce/admin-kit/components');
  return {
    ...actual,
    ProductPicker: ({ id, ariaLabel, onChange }: { id?: string; ariaLabel?: string; onChange: (value: string | null) => void }) => (
      <input id={id} aria-label={ariaLabel} onChange={(e) => onChange(e.target.value === '' ? null : e.target.value)} />
    ),
  };
});

vi.mock('../../../../packages/modules/catalog/src/admin/components/ProductScopeOverview', () => ({
  ProductScopeOverview: (): string => 'scope overview stub',
}));

const { ProductEditor } = await import('../../../../packages/modules/catalog/src/admin/pages/ProductEditor');

const LINKS = `/api/v1/admin/catalog/products/${PRODUCT_ID}/links`;
const LAMP = '22222222-2222-4222-8222-000000000001';
const CABLE = '22222222-2222-4222-8222-000000000002';

interface Link {
  id: string;
  sourceProductId: string;
  targetProductId: string;
  kind: string;
  position: number;
}
const link = (id: string, targetProductId: string, kind: string, position = 0): Link => ({
  id,
  sourceProductId: PRODUCT_ID,
  targetProductId,
  kind,
  position,
});
let stored: Link[] = [];

function setUp(initial: Link[]): void {
  stored = [...initial];
  setUpEditorApi({ extra: (path) => (path === LINKS ? { data: [...stored] } : undefined) });
  api.post.mockImplementation(async (path: string, body: { links?: Array<{ targetProductId: string; kind: string }> }) => {
    if (path === '/api/v1/admin/catalog/products/batch-by-id') {
      return {
        data: [
          { id: LAMP, sku: 'LAMP-1', slug: 'lamp', status: 'active', archivedAt: null, name: 'Desk lamp' },
          { id: CABLE, sku: 'CABLE-1', slug: 'cable', status: 'active', archivedAt: null, name: 'Power cable' },
        ],
        pagination: { hasMore: false },
      };
    }
    if (path === LINKS && body.links) {
      const created = body.links.map((l, i) => link(`new-${stored.length + i}`, l.targetProductId, l.kind, stored.length + i));
      stored.push(...created);
      return { data: created };
    }
    return { data: null };
  });
  api.delete.mockImplementation(async (path: string) => {
    stored = stored.filter((l) => !path.endsWith(`/links/${l.id}`));
    return undefined;
  });
}

const openLinks = () => renderEditor(ProductEditor, { url: `/catalog/products/${PRODUCT_ID}?scope=global&tab=links` });
const section = async (kindKey: string): Promise<HTMLElement> => {
  const heading = await screen.findByRole('heading', { name: new RegExp(`^${en[`productEditor.links.kind.${kindKey}`]} \\(\\d+\\)$`) });
  return heading.closest('section') ?? (heading.parentElement as HTMLElement);
};

beforeEach(() => setUp([]));
afterEach(() => cleanup());

describe('product editor — accessory links (spec 208 T074)', () => {
  it('draws an Accessories sub-table, last, with the empty-state line about admin quotes', async () => {
    openLinks();
    const accessories = await section('accessory');
    expect(screen.getByRole('heading', { name: `${en['productEditor.links.kind.accessory']} (0)` })).toBeInTheDocument();
    expect(within(accessories).getByText(en['productEditor.links.emptyAccessory']!)).toBeInTheDocument();
    expect(en['productEditor.links.emptyAccessory']).toMatch(/admin panel/i);
    expect(en['productEditor.links.emptyAccessory']).not.toMatch(/quote|suggest/i);
    expect(en['productEditor.links.emptyAccessory']).toMatch(/never shown to customers/i);
    const headings = screen
      .getAllByRole('heading', { level: 3 })
      .map((h) => h.textContent ?? '')
      .filter((text) => /\(\d+\)$/.test(text));
    expect(headings.map((text) => text.replace(/ \(\d+\)$/, ''))).toEqual(
      ['related', 'up_sell', 'cross_sell', 'accessory'].map((k) => en[`productEditor.links.kind.${k}`]),
    );
    // The other kinds keep the generic empty line.
    expect(within(await section('cross_sell')).getByText(en['productEditor.links.empty']!)).toBeInTheDocument();
  });

  it('the kind select offers Accessory, and adding one posts kind accessory', async () => {
    openLinks();
    await section('accessory');
    const kind = screen.getByLabelText(en['productEditor.links.field.kind']!) as HTMLSelectElement;
    expect([...kind.options].map((o) => o.value)).toEqual(['related', 'up_sell', 'cross_sell', 'accessory']);
    expect([...kind.options].find((o) => o.value === 'accessory')?.textContent).toBe(en['productEditor.links.kind.accessory']);

    fireEvent.change(screen.getByLabelText(en['productEditor.links.column.target']!), { target: { value: CABLE } });
    fireEvent.change(kind, { target: { value: 'accessory' } });
    fireEvent.click(screen.getByRole('button', { name: en['productEditor.links.action.add']! }));
    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith(LINKS, { links: [{ targetProductId: CABLE, kind: 'accessory' }] }),
    );
    const accessories = await screen.findByRole('heading', { name: `${en['productEditor.links.kind.accessory']} (1)` });
    expect(within(accessories.closest('section') as HTMLElement).getByText('Power cable')).toBeInTheDocument();
  });

  it('a cross-sell link to the same product is independent: removing the accessory keeps it', async () => {
    setUp([link('xs-1', LAMP, 'cross_sell'), link('acc-1', LAMP, 'accessory')]);
    openLinks();
    const accessories = await screen.findByRole('heading', { name: `${en['productEditor.links.kind.accessory']} (1)` });
    expect(screen.getByRole('heading', { name: `${en['productEditor.links.kind.cross_sell']} (1)` })).toBeInTheDocument();
    const table = accessories.closest('section') as HTMLElement;
    expect(within(table).getByText('Desk lamp')).toBeInTheDocument();
    expect(within(table).getByText('LAMP-1')).toBeInTheDocument();

    fireEvent.click(within(table).getByRole('button', { name: /Desk lamp/ }));
    const confirm = await screen.findByRole('dialog', { name: en['productEditor.links.removeConfirm']! });
    fireEvent.click(within(confirm).getByRole('button', { name: en['productEditor.confirmRemoval.confirm']! }));
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith(`${LINKS}/acc-1`));
    await screen.findByRole('heading', { name: `${en['productEditor.links.kind.accessory']} (0)` });
    expect(screen.getByRole('heading', { name: `${en['productEditor.links.kind.cross_sell']} (1)` })).toBeInTheDocument();
  });
});
