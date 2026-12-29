import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { ApiError } from '@endora-commerce/admin-kit/lib';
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

type Levels = Array<{ warehouseId: string; onHand: number; reserved: number; reservedNotSent?: number; reservedSent?: number }>;
/** The figures the server adds to a level (issue #3841): all its reserved pieces not sent, unless told otherwise. */
const withSplit = (levels: Levels) =>
  levels.map((level) => {
    const reservedSent = level.reservedSent ?? 0;
    return { ...level, reservedSent, reservedNotSent: level.reserved - reservedSent, available: level.onHand - level.reserved };
  });
let mode: 'shared' | 'per_variant';
let red: Levels;
let blue: Levels;
let movableReserved: number;
let redSent: Array<{ warehouseId: string; quantity: number }>;
let blueSent: Array<{ warehouseId: string; quantity: number }>;
const onChanged = vi.fn();

/** Holds what is typed, as the editor does. */
function Section(props: { warehouses?: Warehouse[]; editable?: boolean; productSent?: ReadonlyMap<string, number> }): ReactNode {
  const [drafts, setDrafts] = useState<ReadonlyMap<string, string>>(new Map());
  return (
    <>
      <output data-testid="drafts">{drafts.size}</output>
      <ProductVariantStockSection
        productId={PRODUCT}
        warehouses={props.warehouses ?? WAREHOUSES}
        productOnHand={new Map([[WARSAW, 9]])}
        productSent={props.productSent ?? new Map()}
        editable={props.editable ?? true}
        drafts={drafts}
        setDrafts={setDrafts}
        onChanged={onChanged}
      />
    </>
  );
}
const refusal = (status: number, code: string, message: string) => new ApiError(status, { error: { code, message } } as never);

const section = async (props: { warehouses?: Warehouse[]; editable?: boolean; productSent?: ReadonlyMap<string, number> } = {}) => {
  const { container } = renderWithI18n(<Section {...props} />, { core, catalog });
  await screen.findByRole('heading', { name: /^Stock by variant/ });
  return container;
};
const quantity = (variant: string, warehouse = 'Warsaw') => screen.getByRole('spinbutton', { name: `New quantity of Colour: ${variant} in ${warehouse}` });
const apply = (variant: string, warehouse = 'Warsaw') => screen.getByRole('button', { name: `Apply quantity of Colour: ${variant} in ${warehouse}` });
const OPEN_CONFIRM = { name: 'Give own stock' };
const cells = (variant: string) =>
  within(screen.getByText(`Colour: ${variant}`).closest('tr')!)
    .getAllByRole('cell')
    .slice(1, 5)
    .map((cell) => cell.textContent);

beforeEach(() => {
  vi.clearAllMocks();
  mode = 'shared';
  red = [];
  blue = [];
  movableReserved = 0;
  redSent = [];
  blueSent = [];
  get.mockImplementation(async () => ({
    data: {
      productId: PRODUCT,
      stockMode: mode,
      variants: [
        { variantId: RED, sku: 'SHIRT-RED', label: 'Colour: Red', levels: withSplit(red), sentByWarehouse: redSent },
        { variantId: BLUE, sku: 'SHIRT-BLUE', label: 'Colour: Blue', levels: withSplit(blue), sentByWarehouse: blueSent },
      ],
      movableReserved,
    },
  }));
  put.mockImplementation(async (_path: string, body: { onHand: number }) => {
    red = [{ warehouseId: WARSAW, onHand: body.onHand, reserved: 0 }];
    return { data: {} };
  });
});

describe('the stock of the variants', () => {
  const OPEN = { name: 'Give each variant its own stock' };
  const openSplit = async () => {
    await section();
    fireEvent.click(screen.getByRole('button', OPEN));
    return screen.findByRole('dialog', { name: 'Give each variant its own stock?' });
  };

  it('takes the quantities of every variant in one dialog and writes them in one request', async () => {
    movableReserved = 4;
    post.mockImplementation(async () => {
      mode = 'per_variant';
      red = [{ warehouseId: WARSAW, onHand: 3, reserved: 0 }];
      return { data: { productId: PRODUCT, stockMode: mode, zeroedWarehouses: [] } };
    });
    const dialog = await openSplit();
    // Nothing is written variant by variant while they share the stock.
    expect(screen.queryByRole('button', { name: /^Apply quantity/ })).toBeNull();
    expect(dialog).toHaveTextContent('move to their variants: 4.');
    expect(dialog).toHaveTextContent('If an ERP synchronises the stock, it has to send the quantity of each variant');
    expect(dialog).toHaveTextContent('0 / 9');
    const confirm = within(dialog).getByRole('button', OPEN_CONFIRM);
    expect(confirm).toBeDisabled();
    fireEvent.change(quantity('Red'), { target: { value: '3' } });
    // Blue would be sold out by oversight.
    expect(confirm).toBeDisabled();
    fireEvent.change(quantity('Blue', 'Berlin'), { target: { value: '0' } });
    expect(confirm).toBeEnabled();
    fireEvent.change(quantity('Blue'), { target: { value: '-1' } });
    expect(confirm).toBeDisabled();
    fireEvent.change(quantity('Blue'), { target: { value: '' } });
    expect(dialog).toHaveTextContent('3 / 9');
    await expectNoAxeViolations(dialog);
    fireEvent.click(confirm);
    await waitFor(() => expect(cells('Red')).toEqual(['3', '0', '0', '3']));
    expect(cells('Blue')).toEqual(['0', '0', '0', '0']);
    expect(post).toHaveBeenCalledExactlyOnceWith(`/api/v1/admin/inventory/products/${PRODUCT}/split-stock`, {
      levels: [
        { variantId: RED, warehouseId: WARSAW, onHand: 3 },
        { variantId: BLUE, warehouseId: BERLIN, onHand: 0 },
      ],
    });
    expect(put).not.toHaveBeenCalled();
    expect(onChanged).toHaveBeenCalledOnce();
    expect(await screen.findByText('Each variant has its own stock now.')).toBeInTheDocument();
  });

  it('writes nothing when the dialog is cancelled', async () => {
    const dialog = await openSplit();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(post).not.toHaveBeenCalled();
  });

  it('keeps what was typed when the write is refused, and shows the variants when somebody else was first', async () => {
    const dialog = await openSplit();
    fireEvent.change(quantity('Red'), { target: { value: '3' } });
    fireEvent.change(quantity('Blue'), { target: { value: '4' } });
    post.mockRejectedValueOnce(new Error('down'));
    fireEvent.click(within(dialog).getByRole('button', OPEN_CONFIRM));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Save failed.');
    expect(quantity('Red')).toHaveValue(3);

    post.mockImplementationOnce(async () => {
      mode = 'per_variant';
      blue = [{ warehouseId: WARSAW, onHand: 6, reserved: 0 }];
      throw refusal(409, 'STOCK_MODE_CHANGED', 'Somebody else was first.');
    });
    fireEvent.click(within(dialog).getByRole('button', OPEN_CONFIRM));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('alert')).toHaveTextContent('Somebody else was first.');
    expect(cells('Blue')).toEqual(['6', '0', '0', '6']);
  });

  it('writes a quantity at once when the product counts per variant, in the chosen warehouse', async () => {
    mode = 'per_variant';
    blue = [{ warehouseId: BERLIN, onHand: 5, reserved: 2 }];
    await section();
    fireEvent.change(screen.getByRole('combobox', { name: 'Warehouse' }), { target: { value: BERLIN } });
    expect(cells('Blue')).toEqual(['5', '2', '0', '3']);
    expect(apply('Blue', 'Berlin')).toBeDisabled();
    fireEvent.change(quantity('Blue', 'Berlin'), { target: { value: '7' } });
    fireEvent.click(apply('Blue', 'Berlin'));
    await waitFor(() => expect(put).toHaveBeenCalledOnce());
    expect(put.mock.calls[0]![1]).toEqual({
      productId: PRODUCT,
      variantId: BLUE,
      warehouseId: BERLIN,
      onHand: 7,
      expectedStockMode: 'per_variant',
    });
    await waitFor(() => expect(screen.getByTestId('drafts')).toHaveTextContent('0'));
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
    expect(screen.getByTestId('drafts')).toHaveTextContent('1');
    // Typed back to what is there, nothing is waiting.
    fireEvent.change(quantity('Red'), { target: { value: '0' } });
    expect(screen.getByTestId('drafts')).toHaveTextContent('0');
  });

  it('shows the shared stock when somebody else returned to it before the quantity was applied', async () => {
    mode = 'per_variant';
    put.mockImplementation(async () => {
      mode = 'shared';
      throw refusal(409, 'STOCK_MODE_CHANGED', 'The stock is shared by now.');
    });
    await section();
    fireEvent.change(quantity('Red'), { target: { value: '8' } });
    fireEvent.click(apply('Red'));
    expect(await screen.findByRole('button', OPEN)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('The stock is shared by now.');
    expect(onChanged).toHaveBeenCalledOnce();
  });

  it('is not there when inventory is switched off, and says so when it cannot be read', async () => {
    get.mockRejectedValueOnce(refusal(503, 'MODULE_DISABLED', 'off'));
    const { unmount } = renderWithI18n(<Section />, { core, catalog });
    await waitFor(() => expect(get).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText(/Stock by variant/)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    unmount();

    get.mockRejectedValueOnce(new Error('down'));
    renderWithI18n(<Section />, { core, catalog });
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the stock of the variants.');
  });

  it('asks for no warehouse when there is one, and offers no way back to a reader', async () => {
    mode = 'per_variant';
    await section({ warehouses: WAREHOUSES.slice(0, 1), editable: false });
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Return to shared stock' })).toBeNull();
  });
});

/** Issue #3841 — what to type after counting the shelf, where pieces are already sent. */
describe('the reserved pieces of sent orders', () => {
  const hint = (count: number) =>
    `Type what is on the shelf plus ${count}: pieces already sent that on hand still counts, until their order is settled or your ERP's next stock run.`;

  it('splits reserved into not sent and sent, and says under the quantity what to type', async () => {
    mode = 'per_variant';
    red = [{ warehouseId: WARSAW, onHand: 4, reserved: 3, reservedSent: 2 }];
    blue = [{ warehouseId: WARSAW, onHand: 2, reserved: 1 }];
    await section();
    const headers = screen.getAllByRole('columnheader').map((cell) => cell.textContent);
    expect(headers.slice(1, 5)).toEqual(['On hand', 'Reserved, not sent yet', 'Sent, not yet taken off', 'Can be ordered']);
    expect(cells('Red')).toEqual(['4', '1', '2', '1']);
    expect(quantity('Red')).toHaveAccessibleDescription(hint(2));
    expect(screen.getAllByText(/^Type what is on the shelf/)).toHaveLength(1);
    expect(quantity('Blue')).not.toHaveAttribute('aria-describedby');
  });

  it("gives the hint per variant and warehouse in the split dialog, from the variant's sent pieces", async () => {
    redSent = [{ warehouseId: BERLIN, quantity: 3 }];
    await section();
    fireEvent.click(screen.getByRole('button', { name: 'Give each variant its own stock' }));
    const dialog = await screen.findByRole('dialog', { name: 'Give each variant its own stock?' });
    expect(quantity('Red', 'Berlin')).toHaveAccessibleDescription(hint(3));
    expect(quantity('Red')).not.toHaveAttribute('aria-describedby');
    expect(within(dialog).getAllByText(/^Type what is on the shelf/)).toHaveLength(1);
    await expectNoAxeViolations(dialog);
  });

  it("gives the hint per warehouse when returning to shared stock, from the product's sent pieces", async () => {
    mode = 'per_variant';
    red = [{ warehouseId: WARSAW, onHand: 3, reserved: 2, reservedSent: 2 }];
    await section({ productSent: new Map([[WARSAW, 2]]) });
    fireEvent.click(screen.getByRole('button', { name: 'Return to shared stock' }));
    const dialog = await screen.findByRole('dialog', { name: 'Return to shared stock?' });
    expect(within(dialog).getByLabelText('Warsaw')).toHaveAccessibleDescription(hint(2));
    expect(within(dialog).getByLabelText('Berlin')).not.toHaveAttribute('aria-describedby');
    await expectNoAxeViolations(dialog);
  });
});
