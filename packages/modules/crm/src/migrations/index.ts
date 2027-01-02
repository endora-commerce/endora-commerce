/**
 * The `./migrations` subpath — every migration class this module owns, as one
 * ordered `migrations` array. The platform reads the array when the package is
 * installed and refuses a package whose `./migrations` export carries none; a
 * class that is in neither the array nor the barrel is a migration that does
 * not run.
 *
 * The named export stays beside the array: the host's generated migration
 * registry imports each class by name from this specifier, and a migration
 * class name is contract — `mikro_orm_migrations` persists it.
 */

import { Migration20261005T132439CrmInit } from './20261005T132439_crm_init.js';
import { Migration20261005T215329CrmOpportunityCustomFieldValues } from './20261005T215329_crm_opportunity_custom_field_values.js';
import { Migration20261007T180600CrmOpportunityReferenceAdminUser } from './20261007T180600_crm_opportunity_reference_admin_user.js';
import { Migration20261008T135701CrmOpportunityEvents } from './20261008T135701_crm_opportunity_events.js';
import { Migration20261009T163307CrmOpportunityMessageReads } from './20261009T163307_crm_opportunity_message_reads.js';
import { Migration20261027T020030CrmOpportunityReferenceDocuments } from './20261027T020030_crm_opportunity_reference_documents.js';
import { Migration20261028T143444CrmOpportunityReferenceKinds } from './20261028T143444_crm_opportunity_reference_kinds.js';
import { Migration20261109T163616CrmOpportunityValueChanges } from './20261109T163616_crm_opportunity_value_changes.js';
import { Migration20261122T074243CrmOpportunityListSavedViews } from './20261122T074243_crm_opportunity_list_saved_views.js';
import { Migration20261127T091624CrmOpportunityCommentCustomFieldValues } from './20261127T091624_crm_opportunity_comment_custom_field_values.js';
import { Migration20261208T130308CrmQuoteLedMode } from './20261208T130308_crm_quote_led_mode.js';
import { Migration20261227T120509CrmCommentsNotesWalkIndex } from './20261227T120509_crm_comments_notes_walk_index.js';
import { Migration20261227T170946CrmOpportunityStalls } from './20261227T170946_crm_opportunity_stalls.js';
import { Migration20261231T123449CrmPersonalTextsErased } from './20261231T123449_crm_personal_texts_erased.js';
import { Migration20270101T023644CrmOpportunityDeclineAuthor } from './20270101T023644_crm_opportunity_decline_author.js';
import { Migration20270102T094533CrmRemoveTransitionsWithoutStatus } from './20270102T094533_crm_remove_transitions_without_status.js';

export const migrations = [
  Migration20261005T132439CrmInit,
  Migration20261005T215329CrmOpportunityCustomFieldValues,
  Migration20261007T180600CrmOpportunityReferenceAdminUser,
  Migration20261008T135701CrmOpportunityEvents,
  Migration20261009T163307CrmOpportunityMessageReads,
  Migration20261027T020030CrmOpportunityReferenceDocuments,
  Migration20261028T143444CrmOpportunityReferenceKinds,
  Migration20261109T163616CrmOpportunityValueChanges,
  Migration20261122T074243CrmOpportunityListSavedViews,
  Migration20261127T091624CrmOpportunityCommentCustomFieldValues,
  Migration20261208T130308CrmQuoteLedMode,
  Migration20261227T120509CrmCommentsNotesWalkIndex,
  Migration20261227T170946CrmOpportunityStalls,
  Migration20261231T123449CrmPersonalTextsErased,
  Migration20270101T023644CrmOpportunityDeclineAuthor,
  Migration20270102T094533CrmRemoveTransitionsWithoutStatus,
];

export {
  Migration20261005T132439CrmInit,
  Migration20261005T215329CrmOpportunityCustomFieldValues,
  Migration20261007T180600CrmOpportunityReferenceAdminUser,
  Migration20261008T135701CrmOpportunityEvents,
  Migration20261009T163307CrmOpportunityMessageReads,
  Migration20261027T020030CrmOpportunityReferenceDocuments,
  Migration20261028T143444CrmOpportunityReferenceKinds,
  Migration20261109T163616CrmOpportunityValueChanges,
  Migration20261122T074243CrmOpportunityListSavedViews,
  Migration20261127T091624CrmOpportunityCommentCustomFieldValues,
  Migration20261208T130308CrmQuoteLedMode,
  Migration20261227T120509CrmCommentsNotesWalkIndex,
  Migration20261227T170946CrmOpportunityStalls,
  Migration20261231T123449CrmPersonalTextsErased,
  Migration20270101T023644CrmOpportunityDeclineAuthor,
  Migration20270102T094533CrmRemoveTransitionsWithoutStatus,
};
