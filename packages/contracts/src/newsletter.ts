// Newsletter module — feature 048 contract surface.
//
// Holds the Zod request/response schemas (admin + storefront + self), the
// subscriber/tag/campaign/automation DTOs, the provider configuration shape,
// and the `NewsletterSendProvider` port other newsletter services implement.
// Email content reuses the transactional-emails `puckDataTreeSchema` so the
// shared `@endora-commerce/email-components` renderer can render both identically.

import { z } from 'zod';
import { FORM_CONSENT_KINDS } from './forms.js';
import { inlineRichTextDocSchema } from './page-builder-props.js';
import { puckDataTreeSchema } from './transactional-emails.js';

// ---------------------------------------------------------------------------
// (1) Enumerations
// ---------------------------------------------------------------------------

export const newsletterOptInModeSchema = z.enum(['single', 'double']);
export type NewsletterOptInMode = z.infer<typeof newsletterOptInModeSchema>;

export const subscriberStatusSchema = z.enum([
  'pending',
  'active',
  'unsubscribed',
  'deactivated',
]);
export type SubscriberStatus = z.infer<typeof subscriberStatusSchema>;

export const suppressionReasonSchema = z.enum(['unsubscribe', 'bounce', 'complaint']);
export type SuppressionReason = z.infer<typeof suppressionReasonSchema>;

export const customFieldTypeSchema = z.enum(['text', 'number', 'boolean', 'date']);
export type CustomFieldType = z.infer<typeof customFieldTypeSchema>;

export const campaignTargetTypeSchema = z.enum(['all', 'group', 'tag', 'tag_list']);
export type CampaignTargetType = z.infer<typeof campaignTargetTypeSchema>;

/**
 * A campaign's lifecycle. A dispatched campaign ends, once no send record is
 * left queued, in `sent` (every e-mail was handed to the provider, or skipped),
 * `partially_failed` (some sends failed) or `failed` (every send failed) —
 * issue #1394.
 */
export const campaignStatusSchema = z.enum([
  'draft',
  'scheduled',
  'sending',
  'sent',
  'partially_failed',
  'failed',
  'cancelled',
]);
export type CampaignStatus = z.infer<typeof campaignStatusSchema>;

export const automationStatusSchema = z.enum(['draft', 'active', 'paused']);
export type AutomationStatus = z.infer<typeof automationStatusSchema>;

export const automationTriggerTypeSchema = z.enum(['all', 'tag', 'tag_list']);
export type AutomationTriggerType = z.infer<typeof automationTriggerTypeSchema>;

export const reentryPolicySchema = z.enum(['once', 'every_trigger']);
export type ReentryPolicy = z.infer<typeof reentryPolicySchema>;

export const sendRecordStatusSchema = z.enum([
  'queued',
  'sent',
  'failed',
  'bounced',
  'complained',
  // Not sent: the subscriber had left the newsletter by its turn (issue #3436).
  'skipped',
]);
export type SendRecordStatus = z.infer<typeof sendRecordStatusSchema>;

// A single email value — `customFields` values are scalar-only by design.
export const customFieldValueSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export type CustomFieldValue = z.infer<typeof customFieldValueSchema>;

const emailSchema = z.string().trim().toLowerCase().email().max(320);

// Feature 196 — the consent vocabulary the subscribe requests below already
// name; the rest of the consent surface is section (11).

/** The same set as the forms module's consent kinds (FR-001). */
export const NEWSLETTER_CONSENT_TYPES = FORM_CONSENT_KINDS;
export const newsletterConsentTypeSchema = z.enum(NEWSLETTER_CONSENT_TYPES);
export type NewsletterConsentType = z.infer<typeof newsletterConsentTypeSchema>;

/** Tag-code rules (FR-001). */
export const NEWSLETTER_CONSENT_CODE_RE = /^[a-z][a-z0-9_]*$/;
export const newsletterConsentCodeSchema = z.string().min(1).max(64).regex(NEWSLETTER_CONSENT_CODE_RE);

/** A language code as the `languages` table keys it (`en-US`, `pl-PL`). */
export const newsletterConsentLanguageSchema = z.string().min(2).max(16);

/**
 * Ticked codes as a client sends them. Lenient on purpose: a malformed or
 * unknown code is ignored by the server (FR-009), never a 400; at most 32 are
 * read.
 */
export const newsletterConsentCodesInputSchema = z.array(z.string().max(64)).max(32);

/** Where a consent was given (FR-010). */
export const NEWSLETTER_CONSENT_SOURCES = ['cms-block', 'storefront', 'registration', 'account', 'admin', 'api'] as const;
export const newsletterConsentSourceSchema = z.enum(NEWSLETTER_CONSENT_SOURCES);
export type NewsletterConsentSource = z.infer<typeof newsletterConsentSourceSchema>;

/**
 * One consent's text in one language: one paragraph, links allowed (normalised
 * by the server before it is stored).
 */
export const newsletterConsentTextSchema = inlineRichTextDocSchema;

// ---------------------------------------------------------------------------
// (2) Tags & custom fields
// ---------------------------------------------------------------------------

export const newsletterTagSchema = z.object({
  id: z.string().uuid(),
  code: z.string().min(1).max(64),
  name: z.string().min(1).max(160),
  description: z.string().max(2000).nullable(),
});
export type NewsletterTag = z.infer<typeof newsletterTagSchema>;

export const createNewsletterTagRequestSchema = z.object({
  code: z.string().min(1).max(64).regex(/^[a-z][a-z0-9_]*$/),
  name: z.string().min(1).max(160),
  description: z.string().max(2000).optional(),
});
export type CreateNewsletterTagRequest = z.infer<typeof createNewsletterTagRequestSchema>;

export const updateNewsletterTagRequestSchema = z.object({
  name: z.string().min(1).max(160).optional(),
  description: z.string().max(2000).nullable().optional(),
});
export type UpdateNewsletterTagRequest = z.infer<typeof updateNewsletterTagRequestSchema>;

export const newsletterCustomFieldSchema = z.object({
  id: z.string().uuid(),
  key: z.string().min(1).max(64),
  label: z.string().min(1).max(160),
  type: customFieldTypeSchema,
});
export type NewsletterCustomField = z.infer<typeof newsletterCustomFieldSchema>;

export const createNewsletterCustomFieldRequestSchema = z.object({
  key: z.string().min(1).max(64).regex(/^[a-z][a-z0-9_]*$/),
  label: z.string().min(1).max(160),
  type: customFieldTypeSchema,
});
export type CreateNewsletterCustomFieldRequest = z.infer<
  typeof createNewsletterCustomFieldRequestSchema
>;

export const updateNewsletterCustomFieldRequestSchema = z.object({
  label: z.string().min(1).max(160).optional(),
});
export type UpdateNewsletterCustomFieldRequest = z.infer<
  typeof updateNewsletterCustomFieldRequestSchema
>;

// ---------------------------------------------------------------------------
// (3) Subscribers
// ---------------------------------------------------------------------------

export const subscriberSummarySchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  status: subscriberStatusSchema,
  source: z.string().nullable(),
  salesChannelId: z.string().uuid().nullable(),
  tags: z.array(z.string()),
  consentAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});
export type SubscriberSummary = z.infer<typeof subscriberSummarySchema>;

/** One consent a subscriber gave in one accepted submission (feature 196, FR-010, FR-022). */
export const subscriberConsentRecordSchema = z.object({
  id: z.string().uuid(),
  code: newsletterConsentCodeSchema,
  type: newsletterConsentTypeSchema,
  /** The text exactly as shown (FR-010). */
  text: newsletterConsentTextSchema,
  language: newsletterConsentLanguageSchema,
  /** The sales channel whose consents were asked; `null` when it was not recorded. */
  salesChannelId: z.string().uuid().nullable(),
  grantedAt: z.string().datetime(),
  source: newsletterConsentSourceSchema,
  withdrawnAt: z.string().datetime().nullable(),
});
export type SubscriberConsentRecord = z.infer<typeof subscriberConsentRecordSchema>;

export const subscriberDetailSchema = subscriberSummarySchema.extend({
  customerAccountId: z.string().uuid().nullable(),
  /**
   * Another account has verified the address, and the subscriber is still to be
   * given to it; `null` when none has. Its id is `null` for a reader who does
   * not reach that account.
   */
  verifiedBy: z.object({ customerAccountId: z.string().uuid().nullable() }).nullable(),
  customFields: z.record(z.string(), customFieldValueSchema),
  /** The language the subscriber signed up in; `null` when it is not known. */
  language: newsletterConsentLanguageSchema.nullable(),
  confirmedAt: z.string().datetime().nullable(),
  unsubscribedAt: z.string().datetime().nullable(),
  unsubscribeReason: z.string().nullable(),
  deactivatedAt: z.string().datetime().nullable(),
  version: z.number().int(),
  updatedAt: z.string().datetime(),
  /** Feature 196 — every consent record of the subscriber, newest first (US4-1). */
  consents: z.array(subscriberConsentRecordSchema),
  /**
   * Feature 196 — `consentAt` is set and no record exists: consent recorded
   * before itemised consents (US4-2). The screen says so and invents nothing.
   */
  consentWithoutRecords: z.boolean(),
});
export type SubscriberDetail = z.infer<typeof subscriberDetailSchema>;

/**
 * Issue #3755 — what deleting one subscriber now keeps of their consents, asked by the delete dialog before
 * the operator confirms:
 *
 * - `none` — the subscriber has no consent record: nothing is kept, and no e-mail is sent;
 * - `kept` — each record is kept in the archive of e-mail consents, and the address gets one e-mail;
 * - `kept_without_email` — kept, and no e-mail: the sign-up was never confirmed, or the address hard-bounced;
 * - `not_kept` — no usable encryption key is set for the archive: nothing is kept, and no e-mail is sent.
 */
export const subscriberDeletionProofSchema = z.object({
  proof: z.enum(['none', 'kept', 'kept_without_email', 'not_kept']),
});
export type SubscriberDeletionProof = z.infer<typeof subscriberDeletionProofSchema>;

export const subscriberListResponseSchema = z.object({
  items: z.array(subscriberSummarySchema),
  page: z.number().int(),
  pageSize: z.number().int(),
  total: z.number().int(),
});
export type SubscriberListResponse = z.infer<typeof subscriberListResponseSchema>;

/**
 * `GET /api/v1/admin/newsletter/accounts/:customerAccountId/subscriptions` —
 * what still receives, or waits to receive, the newsletter for one customer account.
 */
export const customerNewsletterSubscriptionsSchema = z.object({
  /** The subscribers the account owns, with the one of an address it has verified that is still to be given to it. */
  owned: z.array(subscriberSummarySchema),
  /**
   * A subscriber with the account's e-mail address that no account owns, as the
   * account has not verified the address: whether it is the customer's is not known.
   */
  sameAddress: subscriberSummarySchema.nullable(),
});
export type CustomerNewsletterSubscriptions = z.infer<typeof customerNewsletterSubscriptionsSchema>;

export const createSubscriberRequestSchema = z.object({
  email: emailSchema,
  tags: z.array(z.string().min(1)).optional(),
  customFields: z.record(z.string(), customFieldValueSchema).optional(),
  source: z.string().max(64).optional(),
  /** Also the channel the attested consents are recorded for; without it their channel stays unknown. */
  salesChannelId: z.string().uuid().optional(),
  /** The subscriber's language, one of the platform's. Absent, it stays as it is. */
  language: newsletterConsentLanguageSchema.optional(),
  /**
   * Feature 196 — the codes the operator attests (FR-023): recorded with source
   * `admin` or `api` in the platform default language, never enforced.
   */
  consents: newsletterConsentCodesInputSchema.optional(),
});
export type CreateSubscriberRequest = z.infer<typeof createSubscriberRequestSchema>;

export const patchSubscriberRequestSchema = z.object({
  tags: z.array(z.string().min(1)).optional(),
  customFields: z.record(z.string(), customFieldValueSchema).optional(),
  expectedVersion: z.number().int(),
});
export type PatchSubscriberRequest = z.infer<typeof patchSubscriberRequestSchema>;

export const unsubscribeSubscriberRequestSchema = z.object({
  reason: z.string().max(2000).optional(),
  expectedVersion: z.number().int(),
});
export type UnsubscribeSubscriberRequest = z.infer<typeof unsubscribeSubscriberRequestSchema>;

export const subscriberListQuerySchema = z.object({
  status: subscriberStatusSchema.optional(),
  tag: z.string().optional(),
  channel: z.string().optional(),
  q: z.string().optional(),
  /** Feature 196 (FR-024) — subscribers with no non-withdrawn record of this code. */
  missingConsent: newsletterConsentCodeSchema.optional(),
  /** Subscribers owned by this customer account; never matched by address. */
  customerAccountId: z.string().uuid().optional(),
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(200).default(50),
});
export type SubscriberListQuery = z.infer<typeof subscriberListQuerySchema>;

// ---------------------------------------------------------------------------
// (4) Campaigns
// ---------------------------------------------------------------------------

export const campaignSummarySchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  subject: z.string(),
  status: campaignStatusSchema,
  targetType: campaignTargetTypeSchema,
  scheduledAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});
export type CampaignSummary = z.infer<typeof campaignSummarySchema>;

export const campaignStatsSchema = z.object({
  sent: z.number().int(),
  delivered: z.number().int(),
  failed: z.number().int(),
  /** Not sent, because the subscriber had left the newsletter by then. */
  skipped: z.number().int(),
  opened: z.number().int(),
  clicked: z.number().int(),
  openRate: z.number(),
  clickRate: z.number(),
  perLinkClicks: z.array(z.object({ url: z.string(), clicks: z.number().int() })),
});
export type CampaignStats = z.infer<typeof campaignStatsSchema>;

/** Subscribers in the chosen audience who do not get the campaign; each is counted once, under the first reason that applies. */
export const campaignAudienceLeftOutSchema = z.object({
  /** Marketing consents given only in other sales channels than the campaign's (the default one when it has none); counted with the filter off too. */
  otherChannel: z.number().int(),
  /** A marketing consent, but no record of the sales channel it was given in; `0` while the channel filter is off. */
  channelUnknown: z.number().int(),
  /** No active marketing consent is recorded; `0` while the channel filter is off. */
  consentMissing: z.number().int(),
  /** No language; `0` while the language filter is off. */
  languageUnknown: z.number().int(),
});
export type CampaignAudienceLeftOut = z.infer<typeof campaignAudienceLeftOutSchema>;

/**
 * Why a campaign was not sent, or not to everybody, apart from failures of
 * single e-mails: its sales channel was deleted or switched off by the time it
 * was due, or it could not be queued within a day of it. A campaign that found
 * nobody in its audience by then ends `sent`, and carries `audience_empty`.
 */
export const campaignFailureReasonSchema = z.enum(['channel_unavailable', 'too_late', 'audience_empty']);
export type CampaignFailureReason = z.infer<typeof campaignFailureReasonSchema>;

export const campaignDetailSchema = campaignSummarySchema.extend({
  content: puckDataTreeSchema,
  salesChannelId: z.string().uuid().nullable(),
  language: z.string(),
  targetTagIds: z.array(z.string().uuid()),
  /** Only subscribers with an active marketing consent given in `salesChannelId`. */
  audienceByChannel: z.boolean(),
  /** Only subscribers whose own language is `language`. */
  audienceByLanguage: z.boolean(),
  trackingEnabled: z.boolean(),
  audienceEstimate: z.number().int().nullable(),
  /** `null` when `audienceEstimate` is. */
  audienceLeftOut: campaignAudienceLeftOutSchema.nullable(),
  failureReason: campaignFailureReasonSchema.nullable(),
  stats: campaignStatsSchema.nullable(),
  version: z.number().int(),
  updatedAt: z.string().datetime(),
});
export type CampaignDetail = z.infer<typeof campaignDetailSchema>;

export const createCampaignRequestSchema = z.object({
  name: z.string().min(1).max(200),
  salesChannelId: z.string().uuid().optional(),
  language: z.string().min(2).max(12),
  subject: z.string().min(1),
  content: puckDataTreeSchema,
  targetType: campaignTargetTypeSchema,
  targetTagIds: z.array(z.string().uuid()).optional(),
  /** Needs `salesChannelId`. */
  audienceByChannel: z.boolean().optional(),
  audienceByLanguage: z.boolean().optional(),
  trackingEnabled: z.boolean().optional(),
});
export type CreateCampaignRequest = z.infer<typeof createCampaignRequestSchema>;

export const updateCampaignRequestSchema = createCampaignRequestSchema.partial().extend({
  /** `null` takes the sales channel off the campaign. */
  salesChannelId: z.string().uuid().nullable().optional(),
  expectedVersion: z.number().int(),
});
export type UpdateCampaignRequest = z.infer<typeof updateCampaignRequestSchema>;

/** The audience of a campaign as the editor holds it, saved or not. */
export const estimateCampaignAudienceRequestSchema = z.object({
  targetType: campaignTargetTypeSchema,
  targetTagIds: z.array(z.string().uuid()).optional(),
  /** The members of the manual group, for `targetType: 'group'`. */
  subscriberIds: z.array(z.string().uuid()).optional(),
  salesChannelId: z.string().uuid().nullable().optional(),
  language: z.string().min(2).max(12),
  audienceByChannel: z.boolean().optional(),
  audienceByLanguage: z.boolean().optional(),
});
export type EstimateCampaignAudienceRequest = z.infer<typeof estimateCampaignAudienceRequestSchema>;

/** Who a send would reach now. */
export const campaignAudienceEstimateSchema = z.object({
  count: z.number().int(),
  leftOut: campaignAudienceLeftOutSchema,
});
export type CampaignAudienceEstimate = z.infer<typeof campaignAudienceEstimateSchema>;

export const setCampaignGroupRequestSchema = z.object({
  subscriberIds: z.array(z.string().uuid()),
});
export type SetCampaignGroupRequest = z.infer<typeof setCampaignGroupRequestSchema>;

/**
 * The subscribers in a campaign's manual group (`targetType = group`), by
 * e-mail and ordered by it — what the editor's picker shows as chips, whether
 * or not a member is still active (issue #1533).
 */
export const campaignGroupMemberSchema = z.object({
  id: z.string().uuid(),
  email: z.string(),
});
export type CampaignGroupMember = z.infer<typeof campaignGroupMemberSchema>;

export const campaignGroupResponseSchema = z.object({
  items: z.array(campaignGroupMemberSchema),
});
export type CampaignGroupResponse = z.infer<typeof campaignGroupResponseSchema>;

export const sendCampaignRequestSchema = z.object({
  scheduledAt: z.string().datetime().optional(),
  expectedVersion: z.number().int(),
});
export type SendCampaignRequest = z.infer<typeof sendCampaignRequestSchema>;

export const previewCampaignRequestSchema = z.object({
  subscriberId: z.string().uuid().optional(),
});
export type PreviewCampaignRequest = z.infer<typeof previewCampaignRequestSchema>;

export const renderedEmailSchema = z.object({
  subject: z.string(),
  html: z.string(),
  text: z.string(),
});
export type RenderedEmail = z.infer<typeof renderedEmailSchema>;

// ---------------------------------------------------------------------------
// (5) Automations
// ---------------------------------------------------------------------------

/**
 * What tells a step from the others when the list is edited: a subscriber
 * waiting in a paused automation goes on from the step with this id. Always
 * present in an answer. In a request, a step without one is new; when no step
 * of the list has one, the steps are matched with the stored ones instead.
 */
const automationStepIdSchema = z.string().uuid().optional();

export const automationSendStepSchema = z.object({
  id: automationStepIdSchema,
  type: z.literal('send'),
  subject: z.string().min(1),
  content: puckDataTreeSchema,
});
export const automationWaitStepSchema = z.object({
  id: automationStepIdSchema,
  type: z.literal('wait'),
  days: z.number().int().positive().max(365),
});
export const automationStepSchema = z.discriminatedUnion('type', [
  automationSendStepSchema,
  automationWaitStepSchema,
]);
export type AutomationStep = z.infer<typeof automationStepSchema>;

export const automationSummarySchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  status: automationStatusSchema,
  triggerType: automationTriggerTypeSchema,
  /** `null`: none was chosen, and the automation goes by the default one. */
  salesChannelId: z.string().uuid().nullable(),
  stepCount: z.number().int(),
  /** The subscribers who are sent their next e-mail as soon as a paused automation is activated; 0 for any other. */
  sendsOnActivation: z.number().int(),
  createdAt: z.string().datetime(),
});
export type AutomationSummary = z.infer<typeof automationSummarySchema>;

/** How many subscribers' runs of an automation stand where. */
export const automationRunCountsSchema = z.object({
  /** Waiting for a step. */
  active: z.number().int(),
  completed: z.number().int(),
  /** Ended because the subscriber left the newsletter, or their marketing consents are for other sales channels alone. */
  cancelled: z.number().int(),
  /** Ended because a step was more than seven days late (issue #3185). */
  expired: z.number().int(),
});
export type AutomationRunCounts = z.infer<typeof automationRunCountsSchema>;

export const automationDetailSchema = automationSummarySchema.extend({
  triggerTagIds: z.array(z.string().uuid()),
  language: z.string(),
  reentryPolicy: reentryPolicySchema,
  steps: z.array(automationStepSchema),
  runs: automationRunCountsSchema,
  version: z.number().int(),
  updatedAt: z.string().datetime(),
});
export type AutomationDetail = z.infer<typeof automationDetailSchema>;

export const createAutomationRequestSchema = z.object({
  name: z.string().min(1).max(200),
  triggerType: automationTriggerTypeSchema,
  triggerTagIds: z.array(z.string().uuid()).optional(),
  salesChannelId: z.string().uuid().optional(),
  language: z.string().min(2).max(12),
  reentryPolicy: reentryPolicySchema.default('once'),
  steps: z.array(automationStepSchema).refine(
    (steps) => {
      const ids = steps.flatMap((step) => (step.id ? [step.id] : []));
      return new Set(ids).size === ids.length;
    },
    { message: 'Two steps have the same id.' },
  ),
});
export type CreateAutomationRequest = z.infer<typeof createAutomationRequestSchema>;

export const updateAutomationRequestSchema = createAutomationRequestSchema.partial().extend({
  /** `null` takes the sales channel off the automation. */
  salesChannelId: z.string().uuid().nullable().optional(),
  expectedVersion: z.number().int(),
});
export type UpdateAutomationRequest = z.infer<typeof updateAutomationRequestSchema>;

export const automationActionRequestSchema = z.object({
  expectedVersion: z.number().int(),
});
export type AutomationActionRequest = z.infer<typeof automationActionRequestSchema>;

// ---------------------------------------------------------------------------
// (6) Email blocks (reusable, module-owned)
// ---------------------------------------------------------------------------

export const newsletterEmailBlockSummarySchema = z.object({
  id: z.string().uuid(),
  code: z.string(),
  name: z.string(),
  active: z.boolean(),
  isSystem: z.boolean(),
});
export type NewsletterEmailBlockSummary = z.infer<typeof newsletterEmailBlockSummarySchema>;

export const newsletterEmailBlockDetailSchema = newsletterEmailBlockSummarySchema.extend({
  description: z.string().nullable(),
  content: puckDataTreeSchema,
  salesChannelId: z.string().uuid().nullable(),
  version: z.number().int(),
});
export type NewsletterEmailBlockDetail = z.infer<typeof newsletterEmailBlockDetailSchema>;

export const createNewsletterEmailBlockRequestSchema = z.object({
  code: z.string().min(1).max(180),
  name: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  content: puckDataTreeSchema,
  salesChannelId: z.string().uuid().optional(),
});
export type CreateNewsletterEmailBlockRequest = z.infer<
  typeof createNewsletterEmailBlockRequestSchema
>;

export const updateNewsletterEmailBlockRequestSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(2000).nullable().optional(),
  content: puckDataTreeSchema.optional(),
  active: z.boolean().optional(),
  expectedVersion: z.number().int(),
});
export type UpdateNewsletterEmailBlockRequest = z.infer<
  typeof updateNewsletterEmailBlockRequestSchema
>;

// ---------------------------------------------------------------------------
// (7) Provider configuration
// ---------------------------------------------------------------------------

/**
 * Feature 058 — the SMTP connection + credentials now live in a reusable
 * `email_adapter` credential configuration referenced by the
 * `newsletter.email_credentials` setting (managed on the Credentials / Settings
 * screen). This surface manages only the non-credential sender + throttle
 * config.
 */
export const providerConfigSchema = z.object({
  sender: z.object({
    fromEmail: z.string(),
    fromName: z.string(),
  }),
  rateLimitPerSecond: z.number().int().positive(),
  /**
   * Whether a campaign can be sent: a usable e-mail credential is chosen, or
   * the instance allows the console sink. The same answer the send is refused
   * on with `NEWSLETTER_PROVIDER_NOT_CONFIGURED` (issue #1394).
   */
  configured: z.boolean(),
});
export type ProviderConfig = z.infer<typeof providerConfigSchema>;

export const putProviderRequestSchema = z.object({
  sender: z.object({
    fromEmail: z.string().email(),
    fromName: z.string().max(200),
  }),
  rateLimitPerSecond: z.number().int().positive().max(1000),
});
export type PutProviderRequest = z.infer<typeof putProviderRequestSchema>;

export const testProviderRequestSchema = z.object({
  to: z.string().email().optional(),
});
export type TestProviderRequest = z.infer<typeof testProviderRequestSchema>;

export const testProviderResponseSchema = z.union([
  z.object({ ok: z.literal(true) }),
  z.object({
    ok: z.literal(false),
    error: z.string(),
    /** `not_configured`: no usable e-mail credential is chosen, so there was nothing to test. */
    reason: z.literal('not_configured').optional(),
  }),
]);
export type TestProviderResponse = z.infer<typeof testProviderResponseSchema>;

// ---------------------------------------------------------------------------
// (8) Storefront (public) + self
// ---------------------------------------------------------------------------

export const newsletterStatusResponseSchema = z.object({
  enabled: z.boolean(),
  optInMode: newsletterOptInModeSchema,
});
export type NewsletterStatusResponse = z.infer<typeof newsletterStatusResponseSchema>;

export const newsletterSubscribeRequestSchema = z.object({
  email: emailSchema,
  channelCode: z.string().min(1).max(32),
  tags: z.array(z.string().min(1)).optional(),
  customFields: z.record(z.string(), customFieldValueSchema).optional(),
  source: z.string().max(64).optional(),
  /** Feature 196 — the codes the person ticked. Text is never read (FR-009). */
  consents: newsletterConsentCodesInputSchema.optional(),
  /** Feature 196 — the language of the page the consents were shown in. */
  language: newsletterConsentLanguageSchema.optional(),
});
export type NewsletterSubscribeRequest = z.infer<typeof newsletterSubscribeRequestSchema>;

export const newsletterSubscribeResponseSchema = z.object({
  status: z.enum(['pending', 'active']),
});
export type NewsletterSubscribeResponse = z.infer<typeof newsletterSubscribeResponseSchema>;

export const publicUnsubscribeRequestSchema = z.object({
  token: z.string().min(1),
  reason: z.string().max(2000).optional(),
});
export type PublicUnsubscribeRequest = z.infer<typeof publicUnsubscribeRequestSchema>;

/**
 * `ok: false` — the link is no longer valid and ended nothing. It does not say
 * whether the address is subscribed: a subscriber deleted and signed up again has
 * a link of its own.
 */
export const publicUnsubscribeResponseSchema = z.object({ ok: z.boolean() });
export type PublicUnsubscribeResponse = z.infer<typeof publicUnsubscribeResponseSchema>;

export const selfNewsletterStatusSchema = z.object({
  subscribed: z.boolean(),
  status: subscriberStatusSchema.nullable(),
  tags: z.array(z.object({ code: z.string(), name: z.string() })),
  /**
   * `false` until the account has verified its e-mail address: the answer then
   * says nothing about the address (`subscribed: false`, `status: null`, no tags),
   * except what `unverifiedAddress` does.
   */
  canManage: z.boolean(),
  /**
   * The account owns an active subscription of another address than the one it
   * has now: one it used before. Which one is not said.
   */
  earlierAddress: z.boolean(),
  /**
   * The account owns an active subscription of the address it has now, which it
   * has not verified. The unsubscribe request without `earlierAddress` ends it.
   */
  unverifiedAddress: z.boolean(),
});
export type SelfNewsletterStatus = z.infer<typeof selfNewsletterStatusSchema>;

export const selfSubscribeRequestSchema = z.object({
  tags: z.array(z.string().min(1)).optional(),
  customFields: z.record(z.string(), customFieldValueSchema).optional(),
  /** Feature 196 — the codes the person ticked (FR-007). */
  consents: newsletterConsentCodesInputSchema.optional(),
  /** Feature 196 — the language of the page the consents were shown in. */
  language: newsletterConsentLanguageSchema.optional(),
});
export type SelfSubscribeRequest = z.infer<typeof selfSubscribeRequestSchema>;

export const selfUnsubscribeRequestSchema = z.object({
  reason: z.string().max(2000).optional(),
  /** Ends what still goes to an address the account used before, and nothing else. */
  earlierAddress: z.literal(true).optional(),
});
export type SelfUnsubscribeRequest = z.infer<typeof selfUnsubscribeRequestSchema>;

// ---------------------------------------------------------------------------
// (9) Send provider port (TypeScript interfaces — implemented in the backend)
// ---------------------------------------------------------------------------

export interface NewsletterSendMessage {
  to: string;
  fromEmail: string;
  fromName?: string;
  subject: string;
  html: string;
  text: string;
  /** Stable idempotency key = the send-record id. */
  messageId: string;
  headers?: Record<string, string>;
}

export interface NewsletterSendProvider {
  /**
   * Has to end or time out well within 15 minutes. That is how long one run
   * keeps a recipient to itself; after it another run sends the e-mail again,
   * and the result of this one is not written.
   */
  send(msg: NewsletterSendMessage): Promise<{ providerMessageId?: string }>;
  verify(): Promise<{ ok: true } | { ok: false; error: string }>;
}

// ---------------------------------------------------------------------------
// (10) Setting codes (shared between manifest + services)
// ---------------------------------------------------------------------------

export const NEWSLETTER_SETTING_CODES = {
  OPT_IN_MODE: 'newsletter.opt_in_mode',
  CONFIRM_TTL_HOURS: 'newsletter.confirm_ttl_hours',
  // Feature 058 — the single email credential source: a reusable `email_adapter`
  // credential configuration (SMTP host/port/secure/username/password).
  EMAIL_CREDENTIALS: 'newsletter.email_credentials',
  SENDER_FROM_EMAIL: 'newsletter.sender.from_email',
  SENDER_FROM_NAME: 'newsletter.sender.from_name',
  RATE_LIMIT_PER_SECOND: 'newsletter.rate_limit_per_second',
  // Campaign engagement tracking: the open pixel and the click redirect, each
  // switched independently. Read per campaign send, for its sales channel.
  TRACKING_OPENS_ENABLED: 'newsletter.tracking.opens_enabled',
  TRACKING_CLICKS_ENABLED: 'newsletter.tracking.clicks_enabled',
} as const;

// ---------------------------------------------------------------------------
// (11) Consents — feature 196 (`specs/196-newsletter-consents/`)
// ---------------------------------------------------------------------------

export const newsletterConsentTextsSchema = z
  .record(newsletterConsentLanguageSchema, newsletterConsentTextSchema)
  .refine((texts) => Object.keys(texts).length > 0, 'at least one language');
export type NewsletterConsentTexts = z.infer<typeof newsletterConsentTextsSchema>;

/** The definition the platform seeds on install and upgrade (FR-006). */
export const NEWSLETTER_DEFAULT_CONSENT_CODE = 'newsletter_marketing';

// — Public read — `GET /api/v1/newsletter/consents` ————————————————————————

export const publicNewsletterConsentsQuerySchema = z.object({
  language: newsletterConsentLanguageSchema.optional(),
});
export type PublicNewsletterConsentsQuery = z.infer<typeof publicNewsletterConsentsQuerySchema>;

/** FR-004 — exactly these members and nothing else. */
export const publicNewsletterConsentSchema = z
  .object({
    code: newsletterConsentCodeSchema,
    type: newsletterConsentTypeSchema,
    required: z.boolean(),
    position: z.number().int().nonnegative(),
    text: newsletterConsentTextSchema,
    /** The language `text` is in: the requested one, else the platform default. */
    language: newsletterConsentLanguageSchema,
  })
  .strict();
export type PublicNewsletterConsent = z.infer<typeof publicNewsletterConsentSchema>;

/** Ordered by position, then code. Envelope: `{ data: PublicNewsletterConsentsResponse }`. */
export const publicNewsletterConsentsResponseSchema = z.object({
  items: z.array(publicNewsletterConsentSchema),
});
export type PublicNewsletterConsentsResponse = z.infer<typeof publicNewsletterConsentsResponseSchema>;

// — Refusal — `422 NEWSLETTER_CONSENT_REQUIRED` (FR-008) ———————————————————

/** `error.details` of `422 NEWSLETTER_CONSENT_REQUIRED`: every missing code, in definition order. */
export const newsletterConsentRequiredDetailsSchema = z
  .object({ missingConsentCodes: z.array(newsletterConsentCodeSchema).min(1) })
  .strict();
export type NewsletterConsentRequiredDetails = z.infer<typeof newsletterConsentRequiredDetailsSchema>;

// — Admin — consent definitions CRUD (`newsletter:read` / `newsletter:write`) ——

export const newsletterConsentDefinitionSchema = z.object({
  id: z.string().uuid(),
  code: newsletterConsentCodeSchema,
  type: newsletterConsentTypeSchema,
  texts: newsletterConsentTextsSchema,
  required: z.boolean(),
  active: z.boolean(),
  position: z.number().int().nonnegative(),
  /** Empty = every channel. */
  salesChannelIds: z.array(z.string().uuid()),
  /** False while the seeded default text has not been saved by an operator (FR-006). */
  reviewed: z.boolean(),
  /** True once granted at least once: not deletable, code never reused (FR-002). */
  granted: z.boolean(),
  /** Active storefront languages with no text. */
  untranslatedLanguages: z.array(newsletterConsentLanguageSchema),
  version: z.number().int(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type NewsletterConsentDefinition = z.infer<typeof newsletterConsentDefinitionSchema>;

export const newsletterConsentDefinitionListResponseSchema = z.object({
  /** By position. */
  items: z.array(newsletterConsentDefinitionSchema),
  /** The platform default language, whose text is required. */
  defaultLanguage: newsletterConsentLanguageSchema,
  /** Active storefront languages, in sort order — the editor's tabs. */
  languages: z.array(newsletterConsentLanguageSchema),
});
export type NewsletterConsentDefinitionListResponse = z.infer<typeof newsletterConsentDefinitionListResponseSchema>;

export const createNewsletterConsentDefinitionRequestSchema = z
  .object({
    code: newsletterConsentCodeSchema,
    type: newsletterConsentTypeSchema,
    texts: newsletterConsentTextsSchema,
    required: z.boolean().default(false),
    active: z.boolean().default(true),
    salesChannelIds: z.array(z.string().uuid()).max(100).default([]),
  })
  .strict();
export type CreateNewsletterConsentDefinitionRequest = z.infer<typeof createNewsletterConsentDefinitionRequestSchema>;

/**
 * `code` is absent: immutable (FR-001), and `.strict()` refuses an attempt to
 * send it. `texts` replaces the whole map.
 */
export const updateNewsletterConsentDefinitionRequestSchema = z
  .object({
    type: newsletterConsentTypeSchema.optional(),
    texts: newsletterConsentTextsSchema.optional(),
    required: z.boolean().optional(),
    active: z.boolean().optional(),
    salesChannelIds: z.array(z.string().uuid()).max(100).optional(),
    expectedVersion: z.number().int(),
  })
  .strict();
export type UpdateNewsletterConsentDefinitionRequest = z.infer<typeof updateNewsletterConsentDefinitionRequestSchema>;

export const moveNewsletterConsentDefinitionRequestSchema = z
  .object({ position: z.number().int().nonnegative(), expectedVersion: z.number().int() })
  .strict();
export type MoveNewsletterConsentDefinitionRequest = z.infer<typeof moveNewsletterConsentDefinitionRequestSchema>;

// — Admin — subscriber evidence (FR-022) ——————————————————————————————————


/**
 * The subscriber export's columns, in order. The first eight are unchanged in
 * name and order (FR-022), and a new column goes to the end.
 */
export const NEWSLETTER_SUBSCRIBER_CSV_COLUMNS = [
  'email',
  'status',
  'tags',
  'source',
  'consentAt',
  'unsubscribedAt',
  'unsubscribeReason',
  'customFields',
  'consents',
  'language',
] as const;

/** One element of the export's `consents` cell, newest first. No text (FR-022). */
export const subscriberConsentCsvEntrySchema = z
  .object({
    code: newsletterConsentCodeSchema,
    type: newsletterConsentTypeSchema,
    language: newsletterConsentLanguageSchema,
    salesChannelId: z.string().uuid().nullable(),
    grantedAt: z.string().datetime(),
    withdrawnAt: z.string().datetime().nullable(),
  })
  .strict();
export type SubscriberConsentCsvEntry = z.infer<typeof subscriberConsentCsvEntrySchema>;

/** The events the subscriber service emits after its write has committed. */
export const NEWSLETTER_EVENTS = {
  /** Somebody signed up; `status` says whether the address is subscribed or still waits for its link. */
  SUBSCRIBED: 'newsletter.subscribed.v1',
  /** A `pending` subscriber followed the double opt-in link and is now `active` (issue #1898). */
  SUBSCRIBER_CONFIRMED: 'newsletter.subscriber_confirmed.v1',
  UNSUBSCRIBED: 'newsletter.unsubscribed.v1',
} as const;

/** Payload of {@link NEWSLETTER_EVENTS.SUBSCRIBER_CONFIRMED}. */
export interface NewsletterSubscriberConfirmedEventV1 {
  readonly subscriberId: string;
  readonly email: string;
  /** The channel the subscriber came from; `null` when none was recorded. */
  readonly salesChannelId: string | null;
}

/** The running newsletter subscription of a customer account. */
export interface RunningNewsletterSubscription {
  /** The address the newsletter goes to: not always the account's current one. */
  readonly email: string;
  /** Ends this subscription and nothing else, without signing in. */
  readonly unsubscribeUrl: string;
}

/**
 * For a message to the owner of an account that has to say whether the newsletter goes on
 * (issue #3115).
 *
 * Container name: `newsletterAccountSubscriptionPort`. Owner: `newsletter`.
 *
 * **Owner off:** the seam fails closed. Resolving this port throws `ModuleDisabledError`, so a
 * consumer asks `effectiveState.isPresent('newsletter')` first and leaves its sentence out.
 */
export interface NewsletterAccountSubscriptionPort {
  /**
   * The active or pending subscription the account owns, the one of its current address first;
   * `null`: none. One that has only the account's address is not the account's, so it is not
   * answered. `language` is the one of the message: the unsubscribe page opens in it.
   */
  runningSubscriptionOf(
    account: { readonly id: string; readonly email: string },
    language: string,
  ): Promise<RunningNewsletterSubscription | null>;
}
