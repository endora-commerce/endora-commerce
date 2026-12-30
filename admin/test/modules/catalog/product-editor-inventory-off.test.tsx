import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen } from '@testing-library/react';
import { PRODUCT_ID, en, renderEditor, setUpEditorApi } from './product-editor-harness';

/**
 * Issue #3845 — with `inventory` off the product editor has no Inventory tab; the order rules and
 * the packaging units are the catalog's own, so they stay in reach on Details. With it on, nothing changes.
 */

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  const { api: double } = await import('./product-editor-api-double');
  return { ...actual, apiClient: double };
});

// The stock itself is another test's subject.
vi.mock('../../../../packages/modules/catalog/src/admin/components/ProductInventoryTab', () => ({
  ProductInventoryTab: () => <p data-testid="stock">stock</p>,
}));

const { ProductEditor } = await import('../../../../packages/modules/catalog/src/admin/pages/ProductEditor');

const tab = (id: string): HTMLElement | null => screen.queryByRole('tab', { name: en[`productEditor.tab.${id}`]! });
const heading = (key: string): HTMLElement | null => screen.queryByRole('heading', { name: en[key]! });
/** The section's heading carries its "applies immediately" badge after the title. */
const PACKAGING = new RegExp(`^${en['packagingUnits.title']!}`);

beforeEach(() => setUpEditorApi());
afterEach(() => cleanup());

describe('the product editor and the inventory module (#3845)', () => {
  it.each(['details', 'inventory'])('with inventory off, ?tab=%s opens Details, which holds the order rules and packaging units', async (asked) => {
    renderEditor(ProductEditor, { url: `/catalog/products/${PRODUCT_ID}?scope=global&tab=${asked}`, absent: ['inventory'], contributions: [] });
    expect(await screen.findByLabelText(en['productEditor.field.urlKey']!)).toBeInTheDocument();
    expect(tab('inventory')).toBeNull();
    expect(tab('details')).toHaveAttribute('aria-selected', 'true');
    expect(heading('orderRules.title')).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: PACKAGING })).toBeInTheDocument();
    expect(screen.queryByTestId('stock')).toBeNull();
  });

  it('with inventory on, the tab is there and holds them, and Details does not', async () => {
    renderEditor(ProductEditor, { url: `/catalog/products/${PRODUCT_ID}?scope=global`, contributions: [] });
    expect(await screen.findByLabelText(en['productEditor.field.urlKey']!)).toBeInTheDocument();
    expect(heading('orderRules.title')).toBeNull();
    expect(screen.queryByRole('heading', { name: PACKAGING })).toBeNull();
    tab('inventory')!.focus();
    tab('inventory')!.click();
    expect(await screen.findByRole('heading', { name: en['orderRules.title']! })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: PACKAGING })).toBeInTheDocument();
    expect(screen.getByTestId('stock')).toBeInTheDocument();
  });
});
