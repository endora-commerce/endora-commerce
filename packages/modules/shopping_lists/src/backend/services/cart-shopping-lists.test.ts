import { describe, expect, it, vi } from 'vitest';
import type { ShoppingListService } from './shopping-list-service.js';
import { createCartShoppingLists } from './cart-shopping-lists.js';

function setup() {
  const addItem = vi.fn(async () => undefined);
  const convertToCart = vi.fn(async () => ({
    added: 2,
    skipped: [
      { productId: 'p1', reason: 'below_minimum', minimum: 10 },
      { productId: 'p2', reason: 'product_archived' },
    ],
  }));
  const service = { addItem, convertToCart } as unknown as ShoppingListService;
  return { addItem, convertToCart, lists: createCartShoppingLists(() => service) };
}

describe('what the basket asks of shopping lists (#3111)', () => {
  it('adds the line to the named list of the buyer', async () => {
    const { addItem, lists } = setup();
    const line = { customerAccountId: 'c1', organizationId: 'o1', shoppingListId: 'l1', productId: 'p1', quantity: 3 };
    await lists.pushLineToShoppingList({ ...line, variantId: 'v1' });
    await lists.pushLineToShoppingList({ ...line, variantId: null });
    const buyer = { customerAccountId: 'c1', organizationId: 'o1' };
    expect(addItem.mock.calls).toEqual([
      [buyer, 'l1', { productId: 'p1', variantId: 'v1', quantity: 3 }],
      [buyer, 'l1', { productId: 'p1', quantity: 3 }],
    ]);
  });

  it('adds every item of a list to the basket of the channel, and names what was left out', async () => {
    const { convertToCart, lists } = setup();
    const input = { customerAccountId: 'c1', organizationId: 'o1', shoppingListId: 'l1', salesChannelId: 's1' };
    expect(await lists.appendShoppingListToCart({ ...input, languageTag: 'pl' })).toEqual({
      cartId: '',
      appendedLineCount: 2,
      droppedLines: [
        { productId: 'p1', productName: 'p1', reason: 'below_minimum', minimum: 10 },
        { productId: 'p2', productName: 'p2', reason: 'not_purchasable' },
      ],
    });
    expect(convertToCart).toHaveBeenCalledWith(
      { customerAccountId: 'c1', organizationId: 'o1' }, 'l1', undefined, 's1', { languageTag: 'pl' },
    );
  });
});
