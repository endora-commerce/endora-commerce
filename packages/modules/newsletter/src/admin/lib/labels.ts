import type {
  AutomationStatus,
  AutomationTriggerType,
  CampaignStatus,
  CampaignTargetType,
  CustomFieldType,
  NewsletterConsentSource,
  NewsletterConsentType,
  ReentryPolicy,
  SubscriberStatus,
} from '@endora-commerce/contracts';
import { defineEnumLabels } from '@endora-commerce/admin-kit/lib';

/**
 * The newsletter's enum values as the operator reads them (issue #1463, UX
 * audit CONTENT-05, under the pattern of #1434). Every screen renders a status,
 * an audience or a field type through these maps, never the code the API sends.
 */
export const campaignStatusLabels = defineEnumLabels<CampaignStatus>({
  draft: 'campaign.status.draft',
  scheduled: 'campaign.status.scheduled',
  sending: 'campaign.status.sending',
  sent: 'campaign.status.sent',
  partially_failed: 'campaign.status.partially_failed',
  failed: 'campaign.status.failed',
  cancelled: 'campaign.status.cancelled',
});

/** In the order the audience select offers them. */
export const campaignTargetLabels = defineEnumLabels<CampaignTargetType>({
  all: 'campaign.target.all',
  tag: 'campaign.target.tag',
  tag_list: 'campaign.target.tag_list',
  group: 'campaign.target.group',
});

export const automationStatusLabels = defineEnumLabels<AutomationStatus>({
  draft: 'automation.status.draft',
  active: 'automation.status.active',
  paused: 'automation.status.paused',
});

export const automationTriggerLabels = defineEnumLabels<AutomationTriggerType>({
  all: 'automation.trigger.all',
  tag: 'automation.trigger.tag',
  tag_list: 'automation.trigger.tag_list',
});

/** Issue #2466 — whether a subscriber can enter an automation again, in the order the builder offers them. */
export const automationReentryLabels = defineEnumLabels<ReentryPolicy>({
  once: 'automation.reentry.once',
  every_trigger: 'automation.reentry.every_trigger',
});

/** The one-line consequence the builder shows under each re-entry choice. */
export const automationReentryHintKeys: Readonly<Record<ReentryPolicy, string>> = {
  once: 'automation.reentry.onceHint',
  every_trigger: 'automation.reentry.everyTriggerHint',
};

export const subscriberStatusLabels = defineEnumLabels<SubscriberStatus>({
  pending: 'subscriber.status.pending',
  active: 'subscriber.status.active',
  unsubscribed: 'subscriber.status.unsubscribed',
  deactivated: 'subscriber.status.deactivated',
});

export const customFieldTypeLabels = defineEnumLabels<CustomFieldType>({
  text: 'fieldType.text',
  number: 'fieldType.number',
  boolean: 'fieldType.boolean',
  date: 'fieldType.date',
});

/** Feature 196 — a consent's type, in the order the editor offers them. */
export const consentTypeLabels = defineEnumLabels<NewsletterConsentType>({
  marketing: 'consentType.marketing',
  privacy: 'consentType.privacy',
  terms: 'consentType.terms',
});

/** Feature 196 — where a consent was given. */
export const consentSourceLabels = defineEnumLabels<NewsletterConsentSource>({
  'cms-block': 'consentSource.cms-block',
  storefront: 'consentSource.storefront',
  registration: 'consentSource.registration',
  account: 'consentSource.account',
  admin: 'consentSource.admin',
  api: 'consentSource.api',
});
