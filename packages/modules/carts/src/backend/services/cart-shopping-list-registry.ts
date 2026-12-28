import { ERROR_CODES } from '@endora-commerce/contracts';
import type { CartShoppingListRegistryPort, CartShoppingLists } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';

/**
 * The module that owns the shopping lists, as the basket's two list routes reach it (issue #3111).
 *
 * Presence is asked at every use, so an operator's switch takes effect without a restart: with the owner
 * absent, or none registered, both answer 503 `MODULE_DISABLED` (Constitution XVII item 3).
 */
export class CartShoppingListRegistry implements CartShoppingListRegistryPort {
  private owner: { readonly moduleId: string; readonly lists: CartShoppingLists } | null = null;

  /** What the basket's routes call. */
  readonly bridge: CartShoppingLists = {
    pushLineToShoppingList: async (input) => this.present().pushLineToShoppingList(input),
    appendShoppingListToCart: async (input) => this.present().appendShoppingListToCart(input),
  };

  constructor(private readonly isModulePresent: (moduleId: string) => boolean) {}

  register(ownerModuleId: string, lists: CartShoppingLists): void {
    if (this.owner && this.owner.moduleId !== ownerModuleId) {
      throw new Error(`Shopping lists are already registered by '${this.owner.moduleId}'; '${ownerModuleId}' cannot register them too.`);
    }
    this.owner = { moduleId: ownerModuleId, lists };
  }

  private present(): CartShoppingLists {
    if (this.owner && this.isModulePresent(this.owner.moduleId)) return this.owner.lists;
    throw new HttpError(
      503,
      ERROR_CODES.MODULE_DISABLED,
      'Shopping lists are not available in this deployment.',
      { module: this.owner?.moduleId ?? 'shopping_lists' },
    );
  }
}
