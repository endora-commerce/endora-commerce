/**
 * The `./migrations` subpath — every migration class this module owns, as one
 * ordered `migrations` array.
 *
 * The array is what the platform reads when this module is **installed**:
 * `src/packages/package-runtime.ts` takes `exported['migrations']` and refuses
 * the package outright when it is absent (D-168).
 *
 * Listed in ascending timestamp, which is the order of this module's own
 * migrations and of nothing else (feature 081): a manifest `dependencies` array
 * is the only thing ordering this block against another module's.
 *
 * The **named** exports stay beside the array, and the asymmetry with
 * `./backend` — which publishes an array and no named class (D-168) — is
 * deliberate. `db/migrations-registry.generated.ts` imports each class by name
 * from this specifier, and a migration class name is contract in a way an entity
 * class name is not: `mikro_orm_migrations` persists it, so it is a string every
 * already-migrated database holds.
 *
 * A class that is in neither the array nor the barrel is a migration that does
 * not run: `migration:pending` reports nothing pending and the first symptom is
 * a query against a table nobody created.
 */

import { Migration20260611T140352CartsConsolidation } from './20260611T140352_carts_consolidation.js';
import { Migration20260611T140413CartsCartItemPackaging } from './20260611T140413_carts_cart_item_packaging.js';
import { Migration20260818T081253CartsCartCompletedOrderFk } from './20260818T081253_carts_cart_completed_order_fk.js';
import { Migration20260830T112911CartsOrganizationAttributionCheck } from './20260830T112911_carts_organization_attribution_check.js';
import { Migration20261008T061751CartsCartSourceQuoteRequest } from './20261008T061751_carts_cart_source_quote_request.js';
import { Migration20261018T074021CartsCartItemAgreedPrice } from './20261018T074021_carts_cart_item_agreed_price.js';
import { Migration20261019T043854CartsChannelBackfill } from './20261019T043854_carts_channel_backfill.js';
import { Migration20261021T165244CartsCartItemsPriceSource } from './20261021T165244_carts_cart_items_price_source.js';
import { Migration20261025T031727CartsUnitPriceFourPlaces } from './20261025T031727_carts_unit_price_four_places.js';
import { Migration20261102T121950CartsCartItemQuoteRequest } from './20261102T121950_carts_cart_item_quote_request.js';
import { Migration20261102T122014CartsCartStatusWorking } from './20261102T122014_carts_cart_status_working.js';
import { Migration20261119T090000CartsBuyingFor } from './20261119T090000_carts_buying_for.js';
import { Migration20261207T023122CartsApprovedContentsFingerprint } from './20261207T023122_carts_approved_contents_fingerprint.js';
import { Migration20261228T103000CartsApprovalLimits } from './20261228T103000_carts_approval_limits.js';

export const migrations = [
  Migration20260611T140352CartsConsolidation,
  Migration20260611T140413CartsCartItemPackaging,
  Migration20260818T081253CartsCartCompletedOrderFk,
  Migration20260830T112911CartsOrganizationAttributionCheck,
  Migration20261008T061751CartsCartSourceQuoteRequest,
  Migration20261018T074021CartsCartItemAgreedPrice,
  Migration20261019T043854CartsChannelBackfill,
  Migration20261021T165244CartsCartItemsPriceSource,
  Migration20261025T031727CartsUnitPriceFourPlaces,
  Migration20261102T121950CartsCartItemQuoteRequest,
  Migration20261102T122014CartsCartStatusWorking,
  Migration20261119T090000CartsBuyingFor,
  Migration20261207T023122CartsApprovedContentsFingerprint,
  Migration20261228T103000CartsApprovalLimits,
];

export {
  Migration20260611T140352CartsConsolidation,
  Migration20260611T140413CartsCartItemPackaging,
  Migration20260818T081253CartsCartCompletedOrderFk,
  Migration20260830T112911CartsOrganizationAttributionCheck,
  Migration20261008T061751CartsCartSourceQuoteRequest,
  Migration20261018T074021CartsCartItemAgreedPrice,
  Migration20261019T043854CartsChannelBackfill,
  Migration20261021T165244CartsCartItemsPriceSource,
  Migration20261025T031727CartsUnitPriceFourPlaces,
  Migration20261102T121950CartsCartItemQuoteRequest,
  Migration20261102T122014CartsCartStatusWorking,
  Migration20261119T090000CartsBuyingFor,
  Migration20261207T023122CartsApprovedContentsFingerprint,
  Migration20261228T103000CartsApprovalLimits,
};
