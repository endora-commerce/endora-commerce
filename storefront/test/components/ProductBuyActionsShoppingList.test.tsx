// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Issue #3379 — "Add to shopping list" on the product page takes the quantity and the packaging
 * unit the buyer chose, as Add to cart and Add to quote request do: 7 pieces, or 2 cartons of 10 =
 * 20 pieces (a list line counts pieces, as saving a carton line from the cart to a list does).
 */
const calls = vi.hoisted(() => [] as Array<{ productId: string; quantity?: number }>);

vi.mock('../../lib/actions/shoppingList', () => ({
  addToDefaultListAction: async (input: { productId: string; quantity?: number }) => {
    calls.push(input);
    return { ok: true, listId: 'list-1' };
  },
  addToListAction: async (input: { productId: string; quantity?: number }) => {
    calls.push(input);
    return { ok: true, listId: 'list-1' };
  },
  removeFromDefaultListAction: async () => ({ ok: true, listId: 'list-1' }),
  listShoppingListsAction: async () => ({ lists: [] }),
}));
vi.mock('../../lib/shoppingListMembership', () => ({
  loadShoppingListMembership: async () => ({ listId: 'list-1', byLine: new Map<string, string>() }),
  membershipKey: (productId: string) => productId,
  invalidateShoppingListMembership: () => undefined,
}));

const { ProductBuyActions } = await import('../../components/ProductBuyActions');
const { AddToShoppingListButton } = await import('../../components/AddToShoppingListButton');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CARTON = { id: 'u-carton', name: 'Carton', baseQuantity: 10, isDefault: false };

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  calls.length = 0;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function mount(): void {
  act(() =>
    root.render(
      <ProductBuyActions
        productId="p1"
        productSlug="p-1"
        productName="Product 1"
        showCart={false}
        showQuote
        packagingUnits={[CARTON]}
        locale="en-US"
        addToCartAction={() => ({ status: 'idle' })}
        addToCartLabel="Add to cart"
        // As the product page passes it: an element rendered on the server, with no quantity of its own.
        leadingAction={<AddToShoppingListButton apiBase="" productId="p1" label="Add to shopping list" showLabel locale="en-US" />}
      />,
    ),
  );
}

function setValue(element: HTMLInputElement | HTMLSelectElement, value: string): void {
  const proto = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(element, value);
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
}

async function clickAdd(): Promise<void> {
  const button = container.querySelector('button[aria-pressed]') as HTMLButtonElement;
  await act(async () => {
    button.click();
  });
}

describe('Add to shopping list on the product page (#3379)', () => {
  it('adds the typed quantity of pieces', async () => {
    mount();
    setValue(container.querySelector('input[type="number"]') as HTMLInputElement, '7');
    await clickAdd();
    expect(calls).toEqual([expect.objectContaining({ productId: 'p1', quantity: 7 })]);
  });

  it('adds the pieces of the chosen packaging unit: 2 cartons of 10 are 20', async () => {
    mount();
    setValue(container.querySelector('select') as HTMLSelectElement, CARTON.id);
    setValue(container.querySelector('input[type="number"]') as HTMLInputElement, '2');
    await clickAdd();
    expect(calls).toEqual([expect.objectContaining({ productId: 'p1', quantity: 20 })]);
  });

  it('outside the buy row the button still adds one piece', async () => {
    act(() => root.render(<AddToShoppingListButton apiBase="" productId="p1" label="Add to shopping list" locale="en-US" />));
    await clickAdd();
    expect(calls).toEqual([expect.objectContaining({ productId: 'p1', quantity: 1 })]);
  });
});
