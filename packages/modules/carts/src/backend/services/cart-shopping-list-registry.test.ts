import { describe, expect, it, vi } from 'vitest';
import type { CartShoppingLists } from '@endora-commerce/contracts';
import { CartShoppingListRegistry } from './cart-shopping-list-registry.js';

const line = { customerAccountId: 'c1', organizationId: null, shoppingListId: 'l1', productId: 'p1', variantId: null, quantity: 1 };
const list = { customerAccountId: 'c1', organizationId: null, shoppingListId: 'l1', salesChannelId: 's1' };

function owner() {
  return {
    pushLineToShoppingList: vi.fn(async () => undefined),
    appendShoppingListToCart: vi.fn(async () => ({ cartId: '', appendedLineCount: 2, droppedLines: [] })),
  } satisfies CartShoppingLists;
}

describe('CartShoppingListRegistry (#3111)', () => {
  it('refuses with MODULE_DISABLED naming shopping_lists while no owner is registered', async () => {
    const { bridge } = new CartShoppingListRegistry(() => true);
    const refusal = { statusCode: 503, code: 'MODULE_DISABLED', details: { module: 'shopping_lists' } };
    await expect(bridge.pushLineToShoppingList(line)).rejects.toMatchObject(refusal);
    await expect(bridge.appendShoppingListToCart(list)).rejects.toMatchObject(refusal);
  });

  it('asks at every use whether the owner is present', async () => {
    let on = false;
    const registry = new CartShoppingListRegistry((id) => id === 'shopping_lists' && on);
    const lists = owner();
    registry.register('shopping_lists', lists);
    await expect(registry.bridge.pushLineToShoppingList(line)).rejects.toMatchObject({ code: 'MODULE_DISABLED' });
    expect(lists.pushLineToShoppingList).not.toHaveBeenCalled();
    on = true;
    await registry.bridge.pushLineToShoppingList(line);
    expect(lists.pushLineToShoppingList).toHaveBeenCalledWith(line);
    expect((await registry.bridge.appendShoppingListToCart(list)).appendedLineCount).toBe(2);
  });

  it('refuses a second owner, and takes the same one again', () => {
    const registry = new CartShoppingListRegistry(() => true);
    registry.register('shopping_lists', owner());
    registry.register('shopping_lists', owner());
    expect(() => registry.register('other_lists', owner())).toThrow(/already registered by 'shopping_lists'/);
  });
});
