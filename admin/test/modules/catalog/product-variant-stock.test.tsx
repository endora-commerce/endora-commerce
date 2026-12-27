import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { Warehouse } from '@endora-commerce/contracts';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { expectNoAxeViolations } from '../../helpers/axe';
import core from '../../../../packages/modules/_i18n/i18n/en.json';
import catalog from '../../../../packages/modules/catalog/i18n/en.json';

/** Issue #3558 — the stock of each variant in the product's *Inventory* tab. */
const get = vi.fn();
const put = vi.fn();
const post = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => ({
  ...(await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib')),
  apiClient: {
    get: (...args: unknown[]) => get(...args),
    put: (...args: unknown[]) => put(...args),
    post: (...args: unknown[]) => post(...args),
  },
}));

const { ProductVariantStockSection } = await import('../../../../packages/modules/catalog/src/admin/components/ProductVariantStockSection');

const PRODUCT = '00000000-0000-4000-8000-0000000000f1';
const RED = '00000000-0000-4000-8000-0000000000e1';
const BLUE = '00000000-0000-4000-8000-0000000000e2';
const WARSAW = '00000000-0000-4000-8000-0000000000a1';
const BERLIN = '00000000-0000-4000-8000-0000000000b2';
const WAREHOUSES = [
  { id: WARSAW, code: 'WA', name: 'Warsaw' },
  { id: BERLIN, code: 'WB', name: 'Berlin' },
] as Warehouse[];

type Levels = Array<{ warehouseId: string; onHand: number; reserved: number }>;
let mode: 'shared' | 'per_variant';
let red: Levels;
let blue: Levels;
let movableReserved: number;
const onChanged = vi.fn();

const section = async (props: { warehouses?: Warehouse[]; editable?: boolean } = {}) => {
  const { container } = renderWithI18n(
    <ProductVariantStockSection
      productId={PRODUCT}
      warehouses={props.warehouses ?? WAREHOUSES}
      productOnHand={9}
      editable={props.editable ?? true}
      onChanged={onChanged}
    />,
    { core, catalog },
  );
  await screen.findByText('Colour: Red');
  return container;
};
const quantity = (variant: string, warehouse = 'Warsaw') => screen.getByRole('spinbutton', { name: `New quantity of Colour: ${variant} in ${warehouse}` });
const apply = (variant: string, warehouse = 'Warsaw') => screen.getByRole('button', { name: `Apply quantity of Colour: ${variant} in ${warehouse}` });
const cells = (variant: string) =>
  within(screen.getByText(`Colour: ${variant}`).closest('tr')!)
    .getAllByRole('cell')
    .slice(1, 3)
    .map((cell) => cell.textContent);

beforeEach(() => {
  vi.clearAllMocks();
  mode = 'shared';
  red = [];
  blue = [];
  movableReserved = 0;
  get.mockImplementation(async () => ({
    data: {
      productId: PRODUCT,
      stockMode: mode,
      variants: [
        { variantId: RED, sku: 'SHIRT-RED', label: 'Colour: Red', levels: red },
        { variantId: BLUE, sku: 'SHIRT-BLUE', label: 'Colour: Blue', levels: blue },
      ],
      movableReserved,
    },
  }));
  put.mockImplementation(async (_path: string, body: { onHand: number }) => {
    mode = 'per_variant';
    red = [{ warehouseId: WARSAW, onHand: body.onHand, reserved: 0 }];
    return { data: {} };
  });
});

describe('the stock of the variants', () => {
  it('asks before the first quantity, says what it changes, and then writes it', async () => {
    movableReserved = 4;
    const container = await section();
    expect(cells('Red')).toEqual(['—', '—']);
    expect(apply('Red')).toBeDisabled();
    fireEvent.change(quantity('Red'), { target: { value: '3' } });
    fireEvent.click(apply('Red'));
    const dialog = await screen.findByRole('dialog', { name: 'Count stock per variant?' });
    expect(dialog).toHaveTextContent('own quantity (9) no longer counts');
    expect(dialog).toHaveTextContent('move to their variants: 4.');
    expect(put).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Count per variant' }));
    await waitFor(() => expect(cells('Red')).toEqual(['3', '0']));
    expect(put).toHaveBeenCalledExactlyOnceWith('/api/v1/admin/inventory/levels', {
      productId: PRODUCT,
      variantId: RED,
      warehouseId: WARSAW,
      onHand: 3,
    });
    expect(cells('Blue')).toEqual(['0', '0']);
    expect(onChanged).toHaveBeenCalledOnce();
    expect(await screen.findByText('Stock of Colour: Red in Warsaw set to 3.')).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it('writes nothing when the question is declined, and keeps what was typed', async () => {
    await section();
    fireEvent.change(quantity('Red'), { target: { value: '0' } });
    fireEvent.click(apply('Red'));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(put).not.toHaveBeenCalled();
    expect(quantity('Red')).toHaveValue(0);
  });

  it('writes a quantity at once when the product counts per variant, in the chosen warehouse', async () => {
    mode = 'per_variant';
    blue = [{ warehouseId: BERLIN, onHand: 5, reserved: 2 }];
    await section();
    fireEvent.change(screen.getByRole('combobox', { name: 'Warehouse' }), { target: { value: BERLIN } });
    expect(cells('Blue')).toEqual(['5', '2']);
    expect(apply('Blue', 'Berlin')).toBeDisabled();
    fireEvent.change(quantity('Blue', 'Berlin'), { target: { value: '7' } });
    fireEvent.click(apply('Blue', 'Berlin'));
    await waitFor(() => expect(put).toHaveBeenCalledOnce());
    expect(put.mock.calls[0]![1]).toMatchObject({ variantId: BLUE, warehouseId: BERLIN, onHand: 7 });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('returns to shared stock with the quantities the operator gives, starting from the sums of the variants', async () => {
    mode = 'per_variant';
    red = [{ warehouseId: WARSAW, onHand: 3, reserved: 0 }];
    blue = [{ warehouseId: WARSAW, onHand: 4, reserved: 0 }, { warehouseId: BERLIN, onHand: 1, reserved: 0 }];
    post.mockImplementation(async () => {
      mode = 'shared';
      return { data: { zeroedWarehouses: [{ id: 'x', code: 'OLD', name: 'Old depot' }] } };
    });
    await section();
    fireEvent.click(screen.getByRole('button', { name: 'Return to shared stock' }));
    const dialog = await screen.findByRole('dialog', { name: 'Return to shared stock?' });
    expect(within(dialog).getByLabelText('Warsaw')).toHaveValue(7);
    expect(within(dialog).getByLabelText('Berlin')).toHaveValue(1);
    const confirm = within(dialog).getByRole('button', { name: 'Share the stock' });
    fireEvent.change(within(dialog).getByLabelText('Berlin'), { target: { value: '' } });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('Berlin'), { target: { value: '2' } });
    await expectNoAxeViolations(dialog);
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(post).toHaveBeenCalledExactlyOnceWith(`/api/v1/admin/inventory/products/${PRODUCT}/share-stock`, {
      levels: [
        { warehouseId: WARSAW, onHand: 7 },
        { warehouseId: BERLIN, onHand: 2 },
      ],
    });
    expect(await screen.findByText(/Set to 0 as well: Old depot\./)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Return to shared stock' })).toBeNull();
    expect(onChanged).toHaveBeenCalledOnce();
  });

  it('shows why a write was refused, and keeps what was typed', async () => {
    mode = 'per_variant';
    put.mockRejectedValue(new Error('down'));
    await section();
    fireEvent.change(quantity('Red'), { target: { value: '8' } });
    fireEvent.click(apply('Red'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Save failed.');
    expect(quantity('Red')).toHaveValue(8);
  });

  it('asks for no warehouse when there is one, and offers no way back to a reader', async () => {
    mode = 'per_variant';
    await section({ warehouses: WAREHOUSES.slice(0, 1), editable: false });
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Return to shared stock' })).toBeNull();
  });
});
