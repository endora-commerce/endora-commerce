import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, within } from '@testing-library/react';
import type { ScopeRef } from '@endora-commerce/contracts';
import { PRODUCT_ID, VALID_SCOPES, api, en, renderEditor, scopedValuesResponse, setUpEditorApi } from './product-editor-harness';
import catalogPl from '../../../../packages/modules/catalog/i18n/pl.json';

/**
 * Issue #3841 — an order's pieces stay reserved, and counted on hand, after the order is sent. The
 * product's *Stock by warehouse* tells the reserved pieces not sent yet from those already sent,
 * and, where a quantity can be typed, says what to type after counting the shelf.
 */
vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  const { api: double } = await import('./product-editor-api-double');
  return { ...actual, apiClient: double };
});

const { ProductEditor } = await import('../../../../packages/modules/catalog/src/admin/pages/ProductEditor');

const WH_A = '00000000-0000-4000-8000-0000000000a1';
const WH_B = '00000000-0000-4000-8000-0000000000b2';
const AT_INVENTORY = `/catalog/products/${PRODUCT_ID}?tab=inventory`;
let stockMode: 'shared' | 'per_variant' = 'shared';

const level = (warehouseId: string, onHand: number, notSent: number, sent: number) => ({
  warehouseId,
  warehouseCode: warehouseId === WH_A ? 'WA' : 'WB',
  onHand,
  reserved: notSent + sent,
  reservedNotSent: notSent,
  reservedSent: sent,
  available: onHand - notSent - sent,
  lowStockThreshold: null,
});

beforeEach(() => {
  stockMode = 'shared';
  setUpEditorApi({
    read: (scope: ScopeRef) => scopedValuesResponse({ scope, version: '9', validScopes: VALID_SCOPES }),
    extra: (path) => {
      if (path.startsWith('/api/v1/admin/warehouses')) {
        return {
          items: [
            { id: WH_A, code: 'WA', name: 'Warsaw', isDefault: true },
            { id: WH_B, code: 'WB', name: 'Berlin', isDefault: false },
          ],
        };
      }
      if (path.startsWith('/api/v1/admin/inventory/levels')) {
        return {
          items: [
            {
              productId: PRODUCT_ID,
              stockMode,
              perWarehouse: [level(WH_A, 5, 1, 2), level(WH_B, 1, 3, 0)],
              cumulativeOnHand: 6,
              cumulativeReserved: 6,
              cumulativeReservedNotSent: 4,
              cumulativeReservedSent: 2,
              cumulativeAvailable: 0,
            },
          ],
        };
      }
      if (path === '/api/v1/admin/settings/inventory.allow_negative_stock') {
        return { code: 'inventory.allow_negative_stock', globalValue: true, defaultValue: false };
      }
      return undefined;
    },
  });
  api.put.mockResolvedValue({ data: null });
});
afterEach(() => cleanup());

const fill = (key: string, values: Record<string, string | number>, bundle: Record<string, string> = en): string =>
  Object.entries(values).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), bundle[key]!);

async function stockTable(): Promise<HTMLElement> {
  renderEditor(ProductEditor, { url: AT_INVENTORY });
  await screen.findByText(en['inventoryTab.stockMgmt.title']!);
  return screen.getByRole('table');
}
const row = (table: HTMLElement, warehouse: string) => within(table).getByText(warehouse).closest('tr')!;

describe('the reserved pieces of sent orders (issue #3841)', () => {
  it('shows reserved not sent yet, reserved sent or completed, and what can be ordered', async () => {
    const table = await stockTable();
    const headers = within(table).getAllByRole('columnheader').map((cell) => cell.textContent);
    expect(headers.slice(0, 7)).toEqual([
      en['inventoryTab.column.warehouse'],
      en['inventoryTab.column.code'],
      en['inventoryTab.column.onHand'],
      en['inventoryTab.column.reservedNotSent'],
      en['inventoryTab.column.reservedSent'],
      en['inventoryTab.column.available'],
      en['inventoryTab.column.newValue'],
    ]);
    const warsaw = within(row(table, 'Warsaw')).getAllByRole('cell').map((cell) => cell.textContent);
    expect(warsaw.slice(2, 6)).toEqual(['5', '1', '2', '2']);
    const berlin = within(row(table, 'Berlin')).getAllByRole('cell');
    // A backorder: more reserved than on hand.
    expect(berlin[5]).toHaveTextContent('−2');
    expect(berlin[5]!.className).toContain('text-destructive');
    expect(
      screen.getByText(fill('inventoryTab.summary.lineReserved', { onHand: '6', reserved: '6', available: '0', warehouses: '2' })),
    ).toBeInTheDocument();
  });

  it('says what to type after counting the shelf, only where pieces are already sent', async () => {
    const table = await stockTable();
    const hint = fill('inventoryTab.hint.shelfPlusSent', { count: 2 });
    const warsaw = within(row(table, 'Warsaw')).getByRole('spinbutton');
    expect(within(row(table, 'Warsaw')).getByText(hint)).toBeInTheDocument();
    expect(warsaw).toHaveAccessibleDescription(hint);
    const berlin = within(row(table, 'Berlin')).getByRole('spinbutton');
    expect(within(row(table, 'Berlin')).queryByText(/shelf/)).toBeNull();
    expect(berlin).not.toHaveAttribute('aria-describedby');
  });

  it('gives no hint where no quantity can be typed: each variant counts its own stock', async () => {
    stockMode = 'per_variant';
    const table = await stockTable();
    const why = await screen.findByText(en['inventoryTab.perVariant']!);
    const warsaw = within(row(table, 'Warsaw')).getByRole('spinbutton');
    expect(warsaw).toBeDisabled();
    expect(within(row(table, 'Warsaw')).queryByText(/shelf/)).toBeNull();
    expect(warsaw).toHaveAccessibleDescription(why.textContent!);
  });

  // Issue #3898 — the sent figure leads to the screen that settles orders sent before the upgrade,
  // for whoever may settle them (`inventory:write`), and only where pieces are sent.
  it('links a sent figure to the stock settlement screen, for a role that may settle', async () => {
    renderEditor(ProductEditor, { url: AT_INVENTORY, permissions: ['catalog:read', 'catalog:write', 'inventory:write'] });
    await screen.findByText(en['inventoryTab.stockMgmt.title']!);
    const table = screen.getByRole('table');
    const link = within(row(table, 'Warsaw')).getByRole('link', { name: fill('inventoryTab.sentSettleLink', { count: 2 }) });
    expect(link.getAttribute('href')).toBe('/orders/stock-settlement');
    expect(link).toHaveTextContent('2');
    expect(within(row(table, 'Berlin')).queryByRole('link')).toBeNull();
  });

  it('shows the sent figure without a link to an administrator who sees only some customers: the screen would refuse them', async () => {
    renderEditor(ProductEditor, {
      url: AT_INVENTORY,
      permissions: ['catalog:read', 'catalog:write', 'inventory:write'],
      roleCode: 'sales_representative',
    });
    await screen.findByText(en['inventoryTab.stockMgmt.title']!);
    const table = screen.getByRole('table');
    expect(within(row(table, 'Warsaw')).queryByRole('link')).toBeNull();
    expect(within(row(table, 'Warsaw')).getAllByRole('cell')[4]).toHaveTextContent('2');
  });

  it('shows the sent figure without a link to a role that may not settle', async () => {
    const table = await stockTable();
    expect(within(row(table, 'Warsaw')).queryByRole('link')).toBeNull();
    expect(within(row(table, 'Warsaw')).getAllByRole('cell')[4]).toHaveTextContent('2');
  });

  it('has the hint and the columns in Polish, with the count in place', () => {
    const pl = catalogPl as Record<string, string>;
    for (const key of ['column.reservedNotSent', 'column.reservedSent', 'column.available', 'hint.shelfPlusSent', 'summary.lineReserved', 'sentSettleLink']) {
      expect(pl[`inventoryTab.${key}`], key).toBeTruthy();
    }
    expect(fill('inventoryTab.hint.shelfPlusSent', { count: 4 }, pl)).toBe(
      'Wpisz stan z półki plus 4: sztuki już wysłane, które stan magazynowy jeszcze liczy, do rozliczenia zamówienia albo najbliższej synchronizacji z ERP.',
    );
  });
});
