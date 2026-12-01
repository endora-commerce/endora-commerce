import type { CatalogPromoAttributePort } from '@endora-commerce/contracts';
import type { CatalogQueryService } from './catalog-query.service.js';

/**
 * A narrow published surface of `catalog` (feature 075, Phase P).
 *
 * The adapter narrows a large service to the methods a consumer measurably
 * calls. The service arrives as a getter rather than a value so the adapter
 * resolves it from the container per call — it is this module's own gated
 * port, and a singleton may not hold a gate. The narrow write ports that lived
 * here beside it (`catalogProductWritePort`, `catalogCategoryWritePort`,
 * `catalogProductScopeWritePort`) were removed in 0.114.0
 * (`specs/186-aggregate-ports/` US12).
 */

/**
 * `promotions` builds its rule editor from two questions and reaches
 * `CatalogQueryService` — the 1400-line storefront query service — for them.
 */
export function createCatalogPromoAttributePort(
  getService: () => CatalogQueryService,
): CatalogPromoAttributePort {
  return {
    promoRuleAttributeKeys: () => getService().promoRuleAttributeKeys(),
    getAttributeWithOptions: (key) => getService().getAttributeWithOptions(key),
  };
}
