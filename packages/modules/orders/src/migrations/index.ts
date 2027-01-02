/**
 * The `./migrations` subpath — every migration class this module owns, as one
 * ordered `migrations` array.
 *
 * The array is what the platform reads when this module is **installed**:
 * `src/packages/package-runtime.ts` takes `exported['migrations']` and refuses
 * the package outright when it is absent (D-168).
 *
 * Listed in ascending timestamp, which orders **this module's own** migrations
 * and nothing else (feature 081). Where the block sits relative to every other
 * module's is decided by the manifest `dependencies` graph.
 *
 * The **named** exports stay, and the asymmetry with `./backend` — which
 * publishes an array and no entity class by name (D-168) — is deliberate.
 * `db/migrations-registry.generated.ts` imports each class by name from this
 * specifier, and a migration class name is contract in a way an entity class
 * name is not: `mikro_orm_migrations` persists it, so it is a string every
 * already-migrated database holds.
 *
 * A class that is in neither the array nor the barrel is a migration that does
 * not run: `migration:pending` reports nothing pending and the first symptom
 * is a query against a table nobody created.
 */

import { Migration20260611T140355OrdersBusinessId } from './20260611T140355_orders_business_id.js';
import { Migration20260611T140356OrdersStatusModel } from './20260611T140356_orders_status_model.js';
import { Migration20260611T140357OrdersOrderCommentsAndSavedViews } from './20260611T140357_orders_order_comments_and_saved_views.js';
import { Migration20260611T140401OrdersOrderStatusDefaultName } from './20260611T140401_orders_order_status_default_name.js';
import { Migration20260611T140405OrdersOrderStatusColor } from './20260611T140405_orders_order_status_color.js';
import { Migration20260611T140406OrdersOrderSavedViewColumns } from './20260611T140406_orders_order_saved_view_columns.js';
import { Migration20260611T140414OrdersOrderItemPackaging } from './20260611T140414_orders_order_item_packaging.js';
import { Migration20260618T130459OrdersOrderAppliedPromotions } from './20260618T130459_orders_order_applied_promotions.js';
import { Migration20260718T200339OrdersOrderCustomFieldValues } from './20260718T200339_orders_order_custom_field_values.js';
import { Migration20260724T193611OrdersOrderPlacementIntents } from './20260724T193611_orders_order_placement_intents.js';
import { Migration20260804T114814OrdersShippingAdapterData } from './20260804T114814_orders_shipping_adapter_data.js';
import { Migration20260820T100201OrdersNewToPaidTransition } from './20260820T100201_orders_new_to_paid_transition.js';
import { Migration20260821T131145OrdersPurchaseConversionMarker } from './20260821T131145_orders_purchase_conversion_marker.js';
import { Migration20260824T080000OrdersDeliveryPointSnapshot } from './20260824T080000_orders_delivery_point_snapshot.js';
import { Migration20261003T201537OrdersOrderTransitionEffects } from './20261003T201537_orders_order_transition_effects.js';
import { Migration20261016T082022OrdersOrderItemReturnableAtPurchase } from './20261016T082022_orders_order_item_returnable_at_purchase.js';
import { Migration20261020T172007OrdersOrderItemGroups } from './20261020T172007_orders_order_item_groups.js';
import { Migration20261021T164807OrdersOrderCommentSystemNote } from './20261021T164807_orders_order_comment_system_note.js';
import { Migration20261021T165247OrdersOrderItemsPriceSource } from './20261021T165247_orders_order_items_price_source.js';
import { Migration20261024T145147OrdersVatMethod } from './20261024T145147_orders_vat_method.js';
import { Migration20261025T031732OrdersUnitPriceFourPlaces } from './20261025T031732_orders_unit_price_four_places.js';
import { Migration20261108T000543OrdersCompletedAt } from './20261108T000543_orders_completed_at.js';
import { Migration20261108T073238OrdersChargeLines } from './20261108T073238_orders_charge_lines.js';
import { Migration20261118T162646OrdersPayerOnOrder } from './20261118T162646_orders_payer_on_order.js';
import { Migration20261217T180424OrdersChildForeignKeys } from './20261217T180424_orders_child_foreign_keys.js';
import { Migration20261222T202120OrdersOrderItemsProductOrderIdx } from './20261222T202120_orders_order_items_product_order_idx.js';
import { Migration20261110T143322OrdersOrderExternalReferences } from './20261110T143322_orders_order_external_references.js';
import { Migration20261223T082202OrdersSourceQuoteRequestIndex } from './20261223T082202_orders_source_quote_request_index.js';
import { Migration20261226T013100OrdersOrderItemDiscounts } from './20261226T013100_orders_order_item_discounts.js';
import { Migration20261226T081306OrdersOrderLanguage } from './20261226T081306_orders_order_language.js';
import { Migration20261226T101502OrdersOrderItemProductNames } from './20261226T101502_orders_order_item_product_names.js';
import { Migration20261227T200000OrdersBuyerAtPlacement } from './20261227T200000_orders_buyer_at_placement.js';
import { Migration20261229T120000OrdersOverpaymentReturns } from './20261229T120000_orders_overpayment_returns.js';
import { Migration20261229T214530OrdersStockConsumeEffect } from './20261229T214530_orders_stock_consume_effect.js';
import { Migration20261231T113117OrdersStockSettlements } from './20261231T113117_orders_stock_settlements.js';
import { Migration20270101T151126OrdersStockSettlementProgress } from './20270101T151126_orders_stock_settlement_progress.js';

export const migrations = [
  Migration20260611T140355OrdersBusinessId,
  Migration20260611T140356OrdersStatusModel,
  Migration20260611T140357OrdersOrderCommentsAndSavedViews,
  Migration20260611T140401OrdersOrderStatusDefaultName,
  Migration20260611T140405OrdersOrderStatusColor,
  Migration20260611T140406OrdersOrderSavedViewColumns,
  Migration20260611T140414OrdersOrderItemPackaging,
  Migration20260618T130459OrdersOrderAppliedPromotions,
  Migration20260718T200339OrdersOrderCustomFieldValues,
  Migration20260724T193611OrdersOrderPlacementIntents,
  Migration20260804T114814OrdersShippingAdapterData,
  Migration20260820T100201OrdersNewToPaidTransition,
  Migration20260821T131145OrdersPurchaseConversionMarker,
  Migration20260824T080000OrdersDeliveryPointSnapshot,
  Migration20261003T201537OrdersOrderTransitionEffects,
  Migration20261016T082022OrdersOrderItemReturnableAtPurchase,
  Migration20261020T172007OrdersOrderItemGroups,
  Migration20261021T164807OrdersOrderCommentSystemNote,
  Migration20261021T165247OrdersOrderItemsPriceSource,
  Migration20261024T145147OrdersVatMethod,
  Migration20261025T031732OrdersUnitPriceFourPlaces,
  Migration20261108T000543OrdersCompletedAt,
  Migration20261108T073238OrdersChargeLines,
  Migration20261110T143322OrdersOrderExternalReferences,
  Migration20261118T162646OrdersPayerOnOrder,
  Migration20261217T180424OrdersChildForeignKeys,
  Migration20261222T202120OrdersOrderItemsProductOrderIdx,
  Migration20261223T082202OrdersSourceQuoteRequestIndex,
  Migration20261226T013100OrdersOrderItemDiscounts,
  Migration20261226T081306OrdersOrderLanguage,
  Migration20261226T101502OrdersOrderItemProductNames,
  Migration20261227T200000OrdersBuyerAtPlacement,
  Migration20261229T120000OrdersOverpaymentReturns,
  Migration20261229T214530OrdersStockConsumeEffect,
  Migration20261231T113117OrdersStockSettlements,
  Migration20270101T151126OrdersStockSettlementProgress,
];

export {
  Migration20260611T140355OrdersBusinessId,
  Migration20260611T140356OrdersStatusModel,
  Migration20260611T140357OrdersOrderCommentsAndSavedViews,
  Migration20260611T140401OrdersOrderStatusDefaultName,
  Migration20260611T140405OrdersOrderStatusColor,
  Migration20260611T140406OrdersOrderSavedViewColumns,
  Migration20260611T140414OrdersOrderItemPackaging,
  Migration20260618T130459OrdersOrderAppliedPromotions,
  Migration20260718T200339OrdersOrderCustomFieldValues,
  Migration20260724T193611OrdersOrderPlacementIntents,
  Migration20260804T114814OrdersShippingAdapterData,
  Migration20260820T100201OrdersNewToPaidTransition,
  Migration20260821T131145OrdersPurchaseConversionMarker,
  Migration20260824T080000OrdersDeliveryPointSnapshot,
  Migration20261003T201537OrdersOrderTransitionEffects,
  Migration20261016T082022OrdersOrderItemReturnableAtPurchase,
  Migration20261020T172007OrdersOrderItemGroups,
  Migration20261021T164807OrdersOrderCommentSystemNote,
  Migration20261021T165247OrdersOrderItemsPriceSource,
  Migration20261024T145147OrdersVatMethod,
  Migration20261025T031732OrdersUnitPriceFourPlaces,
  Migration20261108T000543OrdersCompletedAt,
  Migration20261108T073238OrdersChargeLines,
  Migration20261110T143322OrdersOrderExternalReferences,
  Migration20261118T162646OrdersPayerOnOrder,
  Migration20261217T180424OrdersChildForeignKeys,
  Migration20261222T202120OrdersOrderItemsProductOrderIdx,
  Migration20261223T082202OrdersSourceQuoteRequestIndex,
  Migration20261226T013100OrdersOrderItemDiscounts,
  Migration20261226T081306OrdersOrderLanguage,
  Migration20261226T101502OrdersOrderItemProductNames,
  Migration20261227T200000OrdersBuyerAtPlacement,
  Migration20261229T120000OrdersOverpaymentReturns,
  Migration20261229T214530OrdersStockConsumeEffect,
  Migration20261231T113117OrdersStockSettlements,
  Migration20270101T151126OrdersStockSettlementProgress,
};
