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

import { Migration20260629T125121InvoicesModule } from './20260629T125121_invoices_module.js';
import { Migration20260801T111000InvoicesGenericTemplateReseed } from './20260801T111000_invoices_generic_template_reseed.js';
import { Migration20260817T201110InvoicesCorrectionIdempotencyKey } from './20260817T201110_invoices_correction_idempotency_key.js';
import { Migration20260903T101756InvoicesNamespaceBlockNames } from './20260903T101756_invoices_namespace_block_names.js';
import { Migration20260914T133603InvoicesErpImportedSaleDocuments } from './20260914T133603_invoices_erp_imported_sale_documents.js';
import { Migration20260926T230239InvoicesImportIdentity } from './20260926T230239_invoices_import_identity.js';
import { Migration20261017T075839InvoicesDropInvoiceTemplates } from './20261017T075839_invoices_drop_invoice_templates.js';
import { Migration20261024T145631InvoicesVatSummary } from './20261024T145631_invoices_vat_summary.js';
import { Migration20261108T073244InvoicesInvoiceLineKind } from './20261108T073244_invoices_invoice_line_kind.js';
import { Migration20261116T204304InvoicesInvoiceLineKindRetained } from './20261116T204304_invoices_invoice_line_kind_retained.js';
import { Migration20261221T135630InvoicesDebitNotes } from './20261221T135630_invoices_debit_notes.js';
import { Migration20261222T073820InvoicesCorrectionReason } from './20261222T073820_invoices_correction_reason.js';
import { Migration20261225T205321InvoicesCorrectionWording } from './20261225T205321_invoices_correction_wording.js';
import { Migration20261226T013200InvoicesInvoiceLineDiscount } from './20261226T013200_invoices_invoice_line_discount.js';
import { Migration20261226T085709InvoicesDeferredIssues } from './20261226T085709_invoices_deferred_issues.js';
import { Migration20261226T120551InvoicesTwoLanguages } from './20261226T120551_invoices_two_languages.js';
import { Migration20261226T132415InvoicesDebitNoteTwoLanguages } from './20261226T132415_invoices_debit_note_two_languages.js';
import { Migration20261226T143514InvoicesReductionsNotPaid } from './20261226T143514_invoices_reductions_not_paid.js';
import { Migration20261226T201500InvoicesDocumentDay } from './20261226T201500_invoices_document_day.js';
import { Migration20261226T224500InvoicesEmailedAt } from './20261226T224500_invoices_emailed_at.js';

export const migrations = [
  Migration20260629T125121InvoicesModule,
  Migration20260801T111000InvoicesGenericTemplateReseed,
  Migration20260817T201110InvoicesCorrectionIdempotencyKey,
  Migration20260903T101756InvoicesNamespaceBlockNames,
  Migration20260914T133603InvoicesErpImportedSaleDocuments,
  Migration20260926T230239InvoicesImportIdentity,
  Migration20261017T075839InvoicesDropInvoiceTemplates,
  Migration20261024T145631InvoicesVatSummary,
  Migration20261108T073244InvoicesInvoiceLineKind,
  Migration20261116T204304InvoicesInvoiceLineKindRetained,
  Migration20261221T135630InvoicesDebitNotes,
  Migration20261222T073820InvoicesCorrectionReason,
  Migration20261225T205321InvoicesCorrectionWording,
  Migration20261226T013200InvoicesInvoiceLineDiscount,
  Migration20261226T085709InvoicesDeferredIssues,
  Migration20261226T120551InvoicesTwoLanguages,
  Migration20261226T132415InvoicesDebitNoteTwoLanguages,
  Migration20261226T143514InvoicesReductionsNotPaid,
  Migration20261226T201500InvoicesDocumentDay,
  Migration20261226T224500InvoicesEmailedAt,
];

export {
  Migration20260629T125121InvoicesModule,
  Migration20260801T111000InvoicesGenericTemplateReseed,
  Migration20260817T201110InvoicesCorrectionIdempotencyKey,
  Migration20260903T101756InvoicesNamespaceBlockNames,
  Migration20260914T133603InvoicesErpImportedSaleDocuments,
  Migration20260926T230239InvoicesImportIdentity,
  Migration20261017T075839InvoicesDropInvoiceTemplates,
  Migration20261024T145631InvoicesVatSummary,
  Migration20261108T073244InvoicesInvoiceLineKind,
  Migration20261116T204304InvoicesInvoiceLineKindRetained,
  Migration20261221T135630InvoicesDebitNotes,
  Migration20261222T073820InvoicesCorrectionReason,
  Migration20261225T205321InvoicesCorrectionWording,
  Migration20261226T013200InvoicesInvoiceLineDiscount,
  Migration20261226T085709InvoicesDeferredIssues,
  Migration20261226T120551InvoicesTwoLanguages,
  Migration20261226T132415InvoicesDebitNoteTwoLanguages,
  Migration20261226T143514InvoicesReductionsNotPaid,
  Migration20261226T201500InvoicesDocumentDay,
  Migration20261226T224500InvoicesEmailedAt,
};
