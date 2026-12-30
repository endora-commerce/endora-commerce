// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Issue #3842: the list button of the product page belongs to the chosen variant. "On the list"
 * means that variant, and taking it off takes that line only. The list is kept by the mocked API,
 * so the actions and the shared membership between it and the button run as they are.
 */
interface Line {
  id: string;
  productId: string;
  variantId: string | null;
}
const shop = vi.hoisted(() => ({ lines: [] as Line[], removed: [] as string[] }));

vi.mock('../../lib/session', () => ({ getSessionCookie: async () => 'buyer' }));
vi.mock('../../lib/api/shopping-lists', () => ({
  getDefaultShoppingList: async () => ({ id: 'list-1' }),
  getShoppingList: async () => ({ id: 'list-1', items: shop.lines }),
  listShoppingLists: async () => [],
  addItemToShoppingList: async (_session: string, _list: string, input: { productId: string; variantId?: string }) => {
    shop.lines = [
      ...shop.lines,
      { id: `item-${input.variantId ?? 'none'}`, productId: input.productId, variantId: input.variantId ?? null },
    ];
    return { id: 'list-1' };
  },
  removeShoppingListItem: async (_session: string, _list: string, itemId: string) => {
    shop.removed.push(itemId);
    shop.lines = shop.lines.filter((line) => line.id !== itemId);
  },
}));

const { AddToShoppingListButton } = await import('../../components/AddToShoppingListButton');
const { invalidateShoppingListMembership } = await import('../../lib/shoppingListMembership');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  shop.lines = [];
  shop.removed = [];
  invalidateShoppingListMembership();
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const choose = (variantId?: string): Promise<void> =>
  act(async () => {
    root.render(
      <AddToShoppingListButton
        apiBase=""
        productId="tee"
        variantId={variantId ?? null}
        label="Add to shopping list"
        removeLabel="Remove from shopping list"
        showLabel
        locale="en-US"
      />,
    );
  });
const button = (): HTMLButtonElement => container.querySelector('button[aria-pressed]') as HTMLButtonElement;
const state = (): [string | null, string | null] => [button().getAttribute('aria-pressed'), button().textContent];
const click = (): Promise<void> => act(async () => button().click());

const NOT_SAVED = ['false', 'Add to shopping list'];
const SAVED = ['true', 'Remove from shopping list'];

describe('the list button of a product sold in variants (#3842)', () => {
  it('says saved for the variant on the list only, and follows the choice', async () => {
    shop.lines = [{ id: 'item-red', productId: 'tee', variantId: 'red' }];
    await choose('blue');
    expect(state()).toEqual(NOT_SAVED);
    await choose('red');
    expect(state()).toEqual(SAVED);
    await choose('blue');
    expect(state()).toEqual(NOT_SAVED);
  });

  it('adds a second variant beside the first', async () => {
    shop.lines = [{ id: 'item-red', productId: 'tee', variantId: 'red' }];
    await choose('blue');
    await click();
    expect(shop.removed).toEqual([]);
    expect(shop.lines.map((line) => line.variantId)).toEqual(['red', 'blue']);
    expect(state()).toEqual(SAVED);
  });

  it('takes only the line of the chosen variant off', async () => {
    shop.lines = [
      { id: 'item-red', productId: 'tee', variantId: 'red' },
      { id: 'item-blue', productId: 'tee', variantId: 'blue' },
    ];
    await choose('blue');
    await click();
    expect(shop.removed).toEqual(['item-blue']);
    expect(state()).toEqual(NOT_SAVED);
    await choose('red');
    expect(state()).toEqual(SAVED);
  });

  it('knows a product without variants as before', async () => {
    shop.lines = [{ id: 'item-none', productId: 'tee', variantId: null }];
    await choose();
    expect(state()).toEqual(SAVED);
    await click();
    expect(shop.removed).toEqual(['item-none']);
    expect(state()).toEqual(NOT_SAVED);
  });
});
