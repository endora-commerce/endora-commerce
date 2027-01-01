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

import { Migration20260629T200954NewsletterInit } from './20260629T200954_newsletter_init.js';
import { Migration20260830T212736NewsletterOrganizationAttribution } from './20260830T212736_newsletter_organization_attribution.js';
import { Migration20260903T101752NewsletterNamespaceBlockNames } from './20260903T101752_newsletter_namespace_block_names.js';
import { Migration20260912T125702NewsletterSubscriberTenantScopeIndex } from './20260912T125702_newsletter_subscriber_tenant_scope_index.js';
import { Migration20261202T143450NewsletterConsents } from './20261202T143450_newsletter_consents.js';
import { Migration20261211T090810NewsletterAutomationRunOpenUnique } from './20261211T090810_newsletter_automation_run_open_unique.js';
import { Migration20261224T145117NewsletterPendingSignup } from './20261224T145117_newsletter_pending_signup.js';
import { Migration20261224T221500NewsletterAutomationStepIds } from './20261224T221500_newsletter_automation_step_ids.js';
import { Migration20261227T012515NewsletterCampaignSendClaim } from './20261227T012515_newsletter_campaign_send_claim.js';
import { Migration20261227T150000NewsletterConsentChannelAndLanguage } from './20261227T150000_newsletter_consent_channel_and_language.js';
import { Migration20261227T210000NewsletterCampaignAudienceFilters } from './20261227T210000_newsletter_campaign_audience_filters.js';
import { Migration20261228T051417NewsletterAutomationRunSubscriberIdx } from './20261228T051417_newsletter_automation_run_subscriber_idx.js';
import { Migration20261231T175109NewsletterErasureNotices } from './20261231T175109_newsletter_erasure_notices.js';

export const migrations = [
  Migration20260629T200954NewsletterInit,
  Migration20260830T212736NewsletterOrganizationAttribution,
  Migration20260903T101752NewsletterNamespaceBlockNames,
  Migration20260912T125702NewsletterSubscriberTenantScopeIndex,
  Migration20261202T143450NewsletterConsents,
  Migration20261211T090810NewsletterAutomationRunOpenUnique,
  Migration20261224T145117NewsletterPendingSignup,
  Migration20261224T221500NewsletterAutomationStepIds,
  Migration20261227T012515NewsletterCampaignSendClaim,
  Migration20261227T150000NewsletterConsentChannelAndLanguage,
  Migration20261227T210000NewsletterCampaignAudienceFilters,
  Migration20261228T051417NewsletterAutomationRunSubscriberIdx,
  Migration20261231T175109NewsletterErasureNotices,
];

export {
  Migration20260629T200954NewsletterInit,
  Migration20260830T212736NewsletterOrganizationAttribution,
  Migration20260903T101752NewsletterNamespaceBlockNames,
  Migration20260912T125702NewsletterSubscriberTenantScopeIndex,
  Migration20261202T143450NewsletterConsents,
  Migration20261211T090810NewsletterAutomationRunOpenUnique,
  Migration20261224T145117NewsletterPendingSignup,
  Migration20261224T221500NewsletterAutomationStepIds,
  Migration20261227T012515NewsletterCampaignSendClaim,
  Migration20261227T150000NewsletterConsentChannelAndLanguage,
  Migration20261227T210000NewsletterCampaignAudienceFilters,
  Migration20261228T051417NewsletterAutomationRunSubscriberIdx,
  Migration20261231T175109NewsletterErasureNotices,
};
