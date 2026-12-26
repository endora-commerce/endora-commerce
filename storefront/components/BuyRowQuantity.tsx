'use client';

import { createContext, useContext } from 'react';

/**
 * Issue #3379 — the pieces the buyer chose in the product page's buy row: the quantity, times the
 * packaging unit's pieces when one is selected. `ProductBuyActions` provides it to the actions it
 * renders, which the server component passes as elements and so cannot hand a value to directly;
 * `null` outside the buy row.
 */
const BuyRowQuantityContext = createContext<number | null>(null);

export const BuyRowQuantityProvider = BuyRowQuantityContext.Provider;

export function useBuyRowQuantity(): number | null {
  return useContext(BuyRowQuantityContext);
}
