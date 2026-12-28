import { toCartDroppedLines, type CartShoppingLists } from '@endora-commerce/contracts';
import type { ShoppingListService } from './shopping-list-service.js';

/**
 * What the basket asks of this module: a line saved to a list, a list added to the basket (issue #3111).
 * The service judges both as it does on this module's own routes.
 */
export function createCartShoppingLists(
  service: () => Pick<ShoppingListService, 'addItem' | 'convertToCart'>,
): CartShoppingLists {
  const buyer = (input: { customerAccountId: string; organizationId: string | null }) => ({
    customerAccountId: input.customerAccountId,
    organizationId: input.organizationId ?? '',
  });
  return {
    pushLineToShoppingList: async (input) => {
      await service().addItem(buyer(input), input.shoppingListId, {
        productId: input.productId,
        ...(input.variantId ? { variantId: input.variantId } : {}),
        quantity: input.quantity,
      });
    },
    appendShoppingListToCart: async (input) => {
      const converted = await service().convertToCart(
        buyer(input),
        input.shoppingListId,
        undefined,
        input.salesChannelId,
        input.languageTag !== undefined ? { languageTag: input.languageTag } : {},
      );
      return {
        cartId: '',
        appendedLineCount: converted.added,
        droppedLines: toCartDroppedLines(converted.skipped),
      };
    },
  };
}
