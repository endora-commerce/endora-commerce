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

import { Migration20260424T205317OrganizationsInit } from './20260424T205317_organizations_init.js';
import { Migration20260425T051700OrganizationsInvitationsInit } from './20260425T051700_organizations_invitations_init.js';
import { Migration20260611T140349OrganizationsConsolidation } from './20260611T140349_organizations_consolidation.js';
import { Migration20260611T140358OrganizationsOrgOrderConfirmationEmails } from './20260611T140358_organizations_org_order_confirmation_emails.js';
import { Migration20260611T140402OrganizationsOrgFulfilmentStrategy } from './20260611T140402_organizations_org_fulfilment_strategy.js';
import { Migration20260717T151403OrganizationsPersonalOrganizations } from './20260717T151403_organizations_personal_organizations.js';
import { Migration20260718T200340OrganizationsOrganizationCustomFieldValues } from './20260718T200340_organizations_organization_custom_field_values.js';
import { Migration20260720T044254OrganizationsOrgHierarchy } from './20260720T044254_organizations_org_hierarchy.js';
import { Migration20260912T094646OrganizationsSalesChannelOrganizations } from './20260912T094646_organizations_sales_channel_organizations.js';
import { Migration20261003T184802OrganizationsRepairEmptyPaths } from './20261003T184802_organizations_repair_empty_paths.js';
import { Migration20261018T104644OrganizationsChannelAccessBackfill } from './20261018T104644_organizations_channel_access_backfill.js';
import { Migration20261103T173304OrganizationsOrganizationRoles } from './20261103T173304_organizations_organization_roles.js';
import { Migration20261104T094535OrganizationsDropLegacyRoleColumns } from './20261104T094535_organizations_drop_legacy_role_columns.js';
import { Migration20261105T121034OrganizationsRegistryLookupProvenance } from './20261105T121034_organizations_registry_lookup_provenance.js';
import { Migration20261109T144721OrganizationsReachGovernor } from './20261109T144721_organizations_reach_governor.js';
import { Migration20261110T135922OrganizationsPersonalTaxIdRemoval } from './20261110T135922_organizations_personal_tax_id_removal.js';
import { Migration20261110T135941OrganizationsTaxIdScope } from './20261110T135941_organizations_tax_id_scope.js';
import { Migration20261110T173752OrganizationsTaxIdWriteLock } from './20261110T173752_organizations_tax_id_write_lock.js';
import { Migration20261110T183238OrganizationsTaxIdNormalise } from './20261110T183238_organizations_tax_id_normalise.js';
import { Migration20261117T033143OrganizationsCustomerGroupColumn } from './20261117T033143_organizations_customer_group_column.js';
import { Migration20261125T082019OrganizationsMergePointer } from './20261125T082019_organizations_merge_pointer.js';
import { Migration20261130T221738OrganizationsModerationEvaluations } from './20261130T221738_organizations_moderation_evaluations.js';
import { Migration20261201T090839OrganizationsJoinRequests } from './20261201T090839_organizations_join_requests.js';
import { Migration20261201T154728OrganizationsJoinRequestDeciderKindLength } from './20261201T154728_organizations_join_request_decider_kind_length.js';
import { Migration20261224T141309OrganizationsPersonalVatStatus } from './20261224T141309_organizations_personal_vat_status.js';
import { Migration20261224T230137OrganizationsRegisteredSalesChannel } from './20261224T230137_organizations_registered_sales_channel.js';
import { Migration20261225T191800OrganizationsVerificationTokenRecipient } from './20261225T191800_organizations_verification_token_recipient.js';
import { Migration20261227T213000OrganizationsTaxIdRetry } from './20261227T213000_organizations_tax_id_retry.js';
import { Migration20261228T055245OrganizationsValueChanges } from './20261228T055245_organizations_value_changes.js';
import { Migration20261228T165759OrganizationsRoleNameCanonical } from './20261228T165759_organizations_role_name_canonical.js';

export const migrations = [
  Migration20260424T205317OrganizationsInit,
  Migration20260425T051700OrganizationsInvitationsInit,
  Migration20260611T140349OrganizationsConsolidation,
  Migration20260611T140358OrganizationsOrgOrderConfirmationEmails,
  Migration20260611T140402OrganizationsOrgFulfilmentStrategy,
  Migration20260717T151403OrganizationsPersonalOrganizations,
  Migration20260718T200340OrganizationsOrganizationCustomFieldValues,
  Migration20260720T044254OrganizationsOrgHierarchy,
  Migration20260912T094646OrganizationsSalesChannelOrganizations,
  Migration20261003T184802OrganizationsRepairEmptyPaths,
  Migration20261018T104644OrganizationsChannelAccessBackfill,
  Migration20261103T173304OrganizationsOrganizationRoles,
  Migration20261104T094535OrganizationsDropLegacyRoleColumns,
  Migration20261105T121034OrganizationsRegistryLookupProvenance,
  Migration20261109T144721OrganizationsReachGovernor,
  Migration20261110T135922OrganizationsPersonalTaxIdRemoval,
  Migration20261110T135941OrganizationsTaxIdScope,
  Migration20261110T173752OrganizationsTaxIdWriteLock,
  Migration20261110T183238OrganizationsTaxIdNormalise,
  Migration20261117T033143OrganizationsCustomerGroupColumn,
  Migration20261125T082019OrganizationsMergePointer,
  Migration20261130T221738OrganizationsModerationEvaluations,
  Migration20261201T090839OrganizationsJoinRequests,
  Migration20261201T154728OrganizationsJoinRequestDeciderKindLength,
  Migration20261224T141309OrganizationsPersonalVatStatus,
  Migration20261224T230137OrganizationsRegisteredSalesChannel,
  Migration20261225T191800OrganizationsVerificationTokenRecipient,
  Migration20261227T213000OrganizationsTaxIdRetry,
  Migration20261228T055245OrganizationsValueChanges,
  Migration20261228T165759OrganizationsRoleNameCanonical,
];

export {
  Migration20260424T205317OrganizationsInit,
  Migration20260425T051700OrganizationsInvitationsInit,
  Migration20260611T140349OrganizationsConsolidation,
  Migration20260611T140358OrganizationsOrgOrderConfirmationEmails,
  Migration20260611T140402OrganizationsOrgFulfilmentStrategy,
  Migration20260717T151403OrganizationsPersonalOrganizations,
  Migration20260718T200340OrganizationsOrganizationCustomFieldValues,
  Migration20260720T044254OrganizationsOrgHierarchy,
  Migration20260912T094646OrganizationsSalesChannelOrganizations,
  Migration20261003T184802OrganizationsRepairEmptyPaths,
  Migration20261018T104644OrganizationsChannelAccessBackfill,
  Migration20261103T173304OrganizationsOrganizationRoles,
  Migration20261104T094535OrganizationsDropLegacyRoleColumns,
  Migration20261105T121034OrganizationsRegistryLookupProvenance,
  Migration20261109T144721OrganizationsReachGovernor,
  Migration20261110T135922OrganizationsPersonalTaxIdRemoval,
  Migration20261110T135941OrganizationsTaxIdScope,
  Migration20261110T173752OrganizationsTaxIdWriteLock,
  Migration20261110T183238OrganizationsTaxIdNormalise,
  Migration20261117T033143OrganizationsCustomerGroupColumn,
  Migration20261125T082019OrganizationsMergePointer,
  Migration20261130T221738OrganizationsModerationEvaluations,
  Migration20261201T090839OrganizationsJoinRequests,
  Migration20261201T154728OrganizationsJoinRequestDeciderKindLength,
  Migration20261224T141309OrganizationsPersonalVatStatus,
  Migration20261224T230137OrganizationsRegisteredSalesChannel,
  Migration20261225T191800OrganizationsVerificationTokenRecipient,
  Migration20261227T213000OrganizationsTaxIdRetry,
  Migration20261228T055245OrganizationsValueChanges,
  Migration20261228T165759OrganizationsRoleNameCanonical,
};
