/**
 * The `./migrations` subpath — every migration class this module owns, as one
 * ordered `migrations` array.
 *
 * The array is what the platform reads when this module is **installed**:
 * `src/packages/package-runtime.ts` takes `exported['migrations']` and refuses
 * the package outright when it is absent — *"the `./migrations` export of
 * @endora-commerce/mod-quote-requests exports no 'migrations' array"*. `blog`
 * published only `export *` here until D-168, so an installed `blog` did not
 * merely lose its schema, it stopped the platform from booting; the defect was
 * invisible because a workspace member is not an installed package and the
 * committed host registry names each class directly.
 *
 * **Twenty-three classes, and the order in this array is not the order they run in.**
 * They are listed here in ascending timestamp, which is the order
 * `backend/src/db/migration-order.ts` computes *within* a module — and within a
 * module only. Where this module's block sits relative to every other module's
 * is decided by the manifest `dependencies` graph, not by a timestamp and not by
 * this file (feature 081). Two of these share nothing but their day:
 * `…T140415_…_qr_item_packaging` and `…T140417_…_business_id` are two minutes
 * apart and both depend on the `…T141344_…_workflow` rewrite above them, which
 * is exactly what "a timestamp orders a module's own migrations" buys.
 *
 * The **named** exports stay, and the asymmetry with `./backend` — which
 * publishes an array and no named class (D-168) — is deliberate.
 * `db/migrations-registry.generated.ts` imports each class by name from this
 * specifier and hands it to `migration('quote_requests', …)`, and a migration
 * class name is contract in a way an entity class name is not:
 * `mikro_orm_migrations` persists it, so it is a string every already-migrated
 * database holds. It also carries none of the hazard D-168 removes — no module
 * has a reason to name another module's migration, and doing so buys nothing an
 * entity import buys.
 *
 * A class that is in neither the array nor the barrel is a migration that does
 * not run: `migration:pending` reports nothing pending and the first symptom is
 * a query against a table nobody created. The composer refuses a migration file
 * no declared subpath covers for exactly that reason, but it cannot see whether
 * the barrel behind the subpath actually carries the class — that is this
 * file's job.
 *
 * `status-mapping.ts` sits in this directory and is deliberately **not** here:
 * it is a §4 helper, not a migration (see the note in `generate-composer.ts`).
 */

import { Migration20260424T190112QuoteRequestsInit } from './20260424T190112_quote_requests_init.js';
import { Migration20260503T141344QuoteRequestsWorkflow } from './20260503T141344_quote_requests_workflow.js';
import { Migration20260611T140415QuoteRequestsQrItemPackaging } from './20260611T140415_quote_requests_qr_item_packaging.js';
import { Migration20260611T140417QuoteRequestsBusinessId } from './20260611T140417_quote_requests_business_id.js';
import { Migration20260617T095510QuoteRequestsBackfillAdminCreatedAwaiting } from './20260617T095510_quote_requests_backfill_admin_created_awaiting.js';
import { Migration20260718T200342QuoteRequestsQuoteRequestCustomFieldValues } from './20260718T200342_quote_requests_quote_request_custom_field_values.js';
import { Migration20260912T125614QuoteRequestsQuoteRequestChannelAttribution } from './20260912T125614_quote_requests_quote_request_channel_attribution.js';
import { Migration20261014T115049QuoteRequestsItemReferencePrice } from './20261014T115049_quote_requests_item_reference_price.js';
import { Migration20261014T115053QuoteRequestsNegotiationPolicies } from './20261014T115053_quote_requests_negotiation_policies.js';
import { Migration20261014T173236QuoteRequestsQuoteRequestListSavedViews } from './20261014T173236_quote_requests_quote_request_list_saved_views.js';
import { Migration20261017T142116QuoteRequestsQuoteRequestDocumentTemplate } from './20261017T142116_quote_requests_quote_request_document_template.js';
import { Migration20261017T142121QuoteRequestsQuoteRequestEventPdfSent } from './20261017T142121_quote_requests_quote_request_event_pdf_sent.js';
import { Migration20261018T122118QuoteRequestsItemPackagingUnitId } from './20261018T122118_quote_requests_item_packaging_unit_id.js';
import { Migration20261020T171341QuoteRequestsQuoteRequestItemGroups } from './20261020T171341_quote_requests_quote_request_item_groups.js';
import { Migration20261021T164808QuoteRequestsQuoteRequestEventCarrySkipped } from './20261021T164808_quote_requests_quote_request_event_carry_skipped.js';
import { Migration20261025T031736QuoteRequestsUnitPriceFourPlaces } from './20261025T031736_quote_requests_unit_price_four_places.js';
import { Migration20261113T081826QuoteRequestsNotificationsRedesign } from './20261113T081826_quote_requests_notifications_redesign.js';
import { Migration20261117T120057QuoteRequestsRenumberResubmittedPlaceholders } from './20261117T120057_quote_requests_renumber_resubmitted_placeholders.js';
import { Migration20261124T131435QuoteRequestsQuoteRequestSharing } from './20261124T131435_quote_requests_quote_request_sharing.js';
import { Migration20261202T082402QuoteRequestsQuoteRequestParties } from './20261202T082402_quote_requests_quote_request_parties.js';
import { Migration20261210T155458QuoteRequestsQuoteLineDescriptionAndSeparators } from './20261210T155458_quote_requests_quote_line_description_and_separators.js';
import { Migration20261216T084045QuoteRequestsBaseQuoteChain } from './20261216T084045_quote_requests_base_quote_chain.js';
import { Migration20261227T191200QuoteRequestsVariantCompletedEvent } from './20261227T191200_quote_requests_variant_completed_event.js';
import { Migration20261231T115417QuoteRequestsCustomerErasures } from './20261231T115417_quote_requests_customer_erasures.js';

export const migrations = [
  Migration20260424T190112QuoteRequestsInit,
  Migration20260503T141344QuoteRequestsWorkflow,
  Migration20260611T140415QuoteRequestsQrItemPackaging,
  Migration20260611T140417QuoteRequestsBusinessId,
  Migration20260617T095510QuoteRequestsBackfillAdminCreatedAwaiting,
  Migration20260718T200342QuoteRequestsQuoteRequestCustomFieldValues,
  Migration20260912T125614QuoteRequestsQuoteRequestChannelAttribution,
  Migration20261014T115049QuoteRequestsItemReferencePrice,
  Migration20261014T115053QuoteRequestsNegotiationPolicies,
  Migration20261014T173236QuoteRequestsQuoteRequestListSavedViews,
  Migration20261017T142116QuoteRequestsQuoteRequestDocumentTemplate,
  Migration20261017T142121QuoteRequestsQuoteRequestEventPdfSent,
  Migration20261018T122118QuoteRequestsItemPackagingUnitId,
  Migration20261020T171341QuoteRequestsQuoteRequestItemGroups,
  Migration20261021T164808QuoteRequestsQuoteRequestEventCarrySkipped,
  Migration20261025T031736QuoteRequestsUnitPriceFourPlaces,
  Migration20261113T081826QuoteRequestsNotificationsRedesign,
  Migration20261117T120057QuoteRequestsRenumberResubmittedPlaceholders,
  Migration20261124T131435QuoteRequestsQuoteRequestSharing,
  Migration20261202T082402QuoteRequestsQuoteRequestParties,
  Migration20261210T155458QuoteRequestsQuoteLineDescriptionAndSeparators,
  Migration20261216T084045QuoteRequestsBaseQuoteChain,
  Migration20261227T191200QuoteRequestsVariantCompletedEvent,
  Migration20261231T115417QuoteRequestsCustomerErasures,
];

export {
  Migration20260424T190112QuoteRequestsInit,
  Migration20260503T141344QuoteRequestsWorkflow,
  Migration20260611T140415QuoteRequestsQrItemPackaging,
  Migration20260611T140417QuoteRequestsBusinessId,
  Migration20260617T095510QuoteRequestsBackfillAdminCreatedAwaiting,
  Migration20260718T200342QuoteRequestsQuoteRequestCustomFieldValues,
  Migration20260912T125614QuoteRequestsQuoteRequestChannelAttribution,
  Migration20261014T115049QuoteRequestsItemReferencePrice,
  Migration20261014T115053QuoteRequestsNegotiationPolicies,
  Migration20261014T173236QuoteRequestsQuoteRequestListSavedViews,
  Migration20261017T142116QuoteRequestsQuoteRequestDocumentTemplate,
  Migration20261017T142121QuoteRequestsQuoteRequestEventPdfSent,
  Migration20261018T122118QuoteRequestsItemPackagingUnitId,
  Migration20261020T171341QuoteRequestsQuoteRequestItemGroups,
  Migration20261021T164808QuoteRequestsQuoteRequestEventCarrySkipped,
  Migration20261025T031736QuoteRequestsUnitPriceFourPlaces,
  Migration20261113T081826QuoteRequestsNotificationsRedesign,
  Migration20261117T120057QuoteRequestsRenumberResubmittedPlaceholders,
  Migration20261124T131435QuoteRequestsQuoteRequestSharing,
  Migration20261202T082402QuoteRequestsQuoteRequestParties,
  Migration20261210T155458QuoteRequestsQuoteLineDescriptionAndSeparators,
  Migration20261216T084045QuoteRequestsBaseQuoteChain,
  Migration20261227T191200QuoteRequestsVariantCompletedEvent,
  Migration20261231T115417QuoteRequestsCustomerErasures,
};
