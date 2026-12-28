import { LockMode } from '@mikro-orm/core';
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
  readonly audienceByChannel?: boolean | undefined;
  readonly audienceByLanguage?: boolean | undefined;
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
        audienceByChannel: input.audienceByChannel ?? false,
        audienceByLanguage: input.audienceByLanguage ?? false,
        trackingEnabled: input.trackingEnabled ?? true,
      });
      assertChannelNamed(campaign);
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
      const campaign = await lockCampaign(em, input.id);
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
      if (input.audienceByChannel !== undefined) {
        changed.note('audienceByChannel', campaign.audienceByChannel, input.audienceByChannel);
        campaign.audienceByChannel = input.audienceByChannel;
      }
      if (input.audienceByLanguage !== undefined) {
        changed.note('audienceByLanguage', campaign.audienceByLanguage, input.audienceByLanguage);
        campaign.audienceByLanguage = input.audienceByLanguage;
      }
      assertChannelNamed(campaign);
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
 * future time. It keeps the id of the plan job the service queues once this has
 * committed: only that job may send the campaign (issue #3545), so one queued
 * for an earlier schedule sends nothing. Answers the id it replaced as well.
 */
export function makeQueueCampaignSendCommand(input: {
  readonly id: string;
  readonly expectedVersion: number;
  readonly dispatchJobId: string | null;
  readonly scheduledAt: Date | null;
}): Command<{ readonly campaign: NewsletterCampaign; readonly replacedJobId: string | null }> {
  return {
    action: 'newsletter_campaign.send',
    objectType: OBJECT_TYPE,
    objectId: input.id,
    run: async ({ em }) => {
      const campaign = await lockCampaign(em, input.id);
      assertVersion(campaign, input.expectedVersion);
      assertSendable(campaign);
      const before = campaignSnapshot(campaign);
      const replacedJobId = campaign.dispatchJobId;
      campaign.dispatchJobId = input.dispatchJobId;
      campaign.status = input.scheduledAt ? 'scheduled' : 'sending';
      campaign.scheduledAt = input.scheduledAt;
      campaign.version += 1;
      await em.flush();
      return { result: { campaign, replacedJobId }, before, after: campaignSnapshot(campaign) };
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
      const campaign = await lockCampaign(em, input.id);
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

export async function loadCampaign(
  em: EntityManager,
  id: string,
  options: { readonly lockMode?: LockMode.PESSIMISTIC_WRITE; readonly refresh?: boolean } = {},
): Promise<NewsletterCampaign> {
  const campaign = isUuidShape(id) ? await em.findOne(NewsletterCampaign, { id }, options) : null;
  if (!campaign) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Campaign not found.');
  return campaign;
}

/**
 * The campaign, kept as it is until the Command ends: a plan job that starts at
 * the same moment either comes first, and is seen here, or finds what is written.
 */
async function lockCampaign(em: EntityManager, id: string): Promise<NewsletterCampaign> {
  return loadCampaign(em, id, { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true });
}

export function assertSendable(campaign: NewsletterCampaign): void {
  if (campaign.status === 'draft' || campaign.status === 'scheduled') return;
  throw new HttpError(422, ERROR_CODES.NEWSLETTER_CAMPAIGN_NOT_SENDABLE, 'Only draft/scheduled campaigns can be sent.', {
    campaignId: campaign.id,
    status: campaign.status,
  });
}

/** The channel filter asks for the campaign's own channel, so there has to be one. */
export function assertChannelNamed(campaign: Pick<NewsletterCampaign, 'audienceByChannel' | 'salesChannelId'>): void {
  if (!campaign.audienceByChannel || campaign.salesChannelId) return;
  throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'The channel filter needs a sales channel.', [
    { path: 'salesChannelId', issue: 'required' },
  ]);
}

export function assertVersion(campaign: NewsletterCampaign, expected: number): void {
  if (campaign.version !== expected) {
    throw new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'Campaign was modified by someone else.');
  }
}
