import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, isUuidShape, type CreateCampaignRequest } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { NewsletterCampaignSubscriber } from '../entities/newsletter-campaign-subscriber.entity.js';
import { NewsletterCampaign } from '../entities/newsletter-campaign.entity.js';
import { ChangedFields, campaignSnapshot } from './content-audit-state.js';

/**
 * The campaign Commands (feature 048 US2, issue #1395, Principle XIII).
 * objectType `newsletter_campaign`, objectId the campaign id; one entry each,
 * naming the status, targeting codes, version and, for a change, the changed
 * fields — never the name, subject or content. The manual group is recorded by
 * its member counts, never by a subscriber.
 *
 * `content` arrives cleaned: the service stores it as the sent e-mail renders it
 * before the Command runs.
 */

const OBJECT_TYPE = 'newsletter_campaign';

export type CreateCampaignInput = CreateCampaignRequest & { readonly id: string };

export interface UpdateCampaignInput {
  readonly id: string;
  readonly expectedVersion: number;
  readonly name?: string | undefined;
  readonly subject?: string | undefined;
  readonly content?: Record<string, unknown> | undefined;
  readonly salesChannelId?: string | null | undefined;
  readonly language?: string | undefined;
  readonly targetType?: NewsletterCampaign['targetType'] | undefined;
  readonly targetTagIds?: string[] | undefined;
  readonly trackingEnabled?: boolean | undefined;
}

export function makeCreateCampaignCommand(input: CreateCampaignInput): Command<NewsletterCampaign> {
  return {
    action: 'newsletter_campaign.create',
    objectType: OBJECT_TYPE,
    objectId: input.id,
    run: async ({ em }) => {
      const campaign = em.create(NewsletterCampaign, {
        id: input.id,
        name: input.name,
        subject: input.subject,
        content: input.content,
        salesChannelId: input.salesChannelId ?? null,
        language: input.language,
        targetType: input.targetType,
        targetTagIds: input.targetTagIds ?? [],
        trackingEnabled: input.trackingEnabled ?? true,
      });
      await em.flush();
      return { result: campaign, before: null, after: campaignSnapshot(campaign) };
    },
  };
}

export function makeUpdateCampaignCommand(input: UpdateCampaignInput): Command<NewsletterCampaign> {
  return {
    action: 'newsletter_campaign.update',
    objectType: OBJECT_TYPE,
    objectId: input.id,
    run: async ({ em }) => {
      const campaign = await loadCampaign(em, input.id);
      assertVersion(campaign, input.expectedVersion);
      if (campaign.status !== 'draft' && campaign.status !== 'scheduled') {
        throw new HttpError(
          422,
          ERROR_CODES.NEWSLETTER_CAMPAIGN_NOT_EDITABLE,
          'Only draft/scheduled campaigns can be edited.',
          { campaignId: campaign.id, status: campaign.status },
        );
      }
      const before = campaignSnapshot(campaign);
      const changed = new ChangedFields();
      if (input.name !== undefined) {
        changed.note('name', campaign.name, input.name);
        campaign.name = input.name;
      }
      if (input.subject !== undefined) {
        changed.note('subject', campaign.subject, input.subject);
        campaign.subject = input.subject;
      }
      if (input.content !== undefined) {
        changed.note('content', campaign.content, input.content);
        campaign.content = input.content;
      }
      if (input.salesChannelId !== undefined) {
        changed.note('salesChannelId', campaign.salesChannelId, input.salesChannelId ?? null);
        campaign.salesChannelId = input.salesChannelId ?? null;
      }
      if (input.language !== undefined) {
        changed.note('language', campaign.language, input.language);
        campaign.language = input.language;
      }
      if (input.targetType !== undefined) {
        changed.note('targetType', campaign.targetType, input.targetType);
        campaign.targetType = input.targetType;
      }
      if (input.targetTagIds !== undefined) {
        changed.note('targetTagIds', campaign.targetTagIds, input.targetTagIds);
        campaign.targetTagIds = input.targetTagIds;
      }
      if (input.trackingEnabled !== undefined) {
        changed.note('trackingEnabled', campaign.trackingEnabled, input.trackingEnabled);
        campaign.trackingEnabled = input.trackingEnabled;
      }
      campaign.version += 1;
      await em.flush();
      return { result: campaign, before, after: { ...campaignSnapshot(campaign), changedFields: changed.sorted } };
    },
  };
}

/** Replace the manual group's members (issue #1533). */
export function makeSetCampaignGroupCommand(input: {
  readonly id: string;
  readonly subscriberIds: readonly string[];
}): Command<NewsletterCampaign> {
  return {
    action: 'newsletter_campaign.set_group',
    objectType: OBJECT_TYPE,
    objectId: input.id,
    run: async ({ em }) => {
      const campaign = await loadCampaign(em, input.id);
      const subscriberCountBefore = await em.count(NewsletterCampaignSubscriber, { campaignId: campaign.id });
      await em.nativeDelete(NewsletterCampaignSubscriber, { campaignId: campaign.id });
      for (const subscriberId of input.subscriberIds) {
        em.create(NewsletterCampaignSubscriber, { campaignId: campaign.id, subscriberId });
      }
      await em.flush();
      return {
        result: campaign,
        before: { subscriberCount: subscriberCountBefore },
        after: { subscriberCount: input.subscriberIds.length },
      };
    },
  };
}

/**
 * Hand a campaign to the plan queue: `sending` now, or `scheduled` for a
 * future time. The service has enqueued the plan job before this runs and
 * passes its id, which the campaign keeps so a cancel or a re-plan can find it.
 */
export function makeQueueCampaignSendCommand(input: {
  readonly id: string;
  readonly expectedVersion: number;
  readonly dispatchJobId: string | null;
  readonly scheduledAt: Date | null;
}): Command<NewsletterCampaign> {
  return {
    action: 'newsletter_campaign.send',
    objectType: OBJECT_TYPE,
    objectId: input.id,
    run: async ({ em }) => {
      const campaign = await loadCampaign(em, input.id);
      assertVersion(campaign, input.expectedVersion);
      const before = campaignSnapshot(campaign);
      campaign.dispatchJobId = input.dispatchJobId;
      campaign.status = input.scheduledAt ? 'scheduled' : 'sending';
      campaign.scheduledAt = input.scheduledAt;
      campaign.version += 1;
      await em.flush();
      return { result: campaign, before, after: campaignSnapshot(campaign) };
    },
  };
}

export function makeCancelCampaignCommand(input: {
  readonly id: string;
  readonly expectedVersion: number;
}): Command<NewsletterCampaign> {
  return {
    action: 'newsletter_campaign.cancel',
    objectType: OBJECT_TYPE,
    objectId: input.id,
    run: async ({ em }) => {
      const campaign = await loadCampaign(em, input.id);
      assertVersion(campaign, input.expectedVersion);
      if (campaign.status !== 'scheduled' && campaign.status !== 'draft') {
        throw new HttpError(
          422,
          ERROR_CODES.NEWSLETTER_CAMPAIGN_NOT_CANCELLABLE,
          'Only draft/scheduled campaigns can be cancelled.',
          { campaignId: campaign.id, status: campaign.status },
        );
      }
      const before = campaignSnapshot(campaign);
      campaign.status = 'cancelled';
      campaign.version += 1;
      await em.flush();
      return { result: campaign, before, after: campaignSnapshot(campaign) };
    },
  };
}

export async function loadCampaign(em: EntityManager, id: string): Promise<NewsletterCampaign> {
  const campaign = isUuidShape(id) ? await em.findOne(NewsletterCampaign, { id }) : null;
  if (!campaign) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Campaign not found.');
  return campaign;
}

export function assertVersion(campaign: NewsletterCampaign, expected: number): void {
  if (campaign.version !== expected) {
    throw new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'Campaign was modified by someone else.');
  }
}
