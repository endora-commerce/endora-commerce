import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import type { NewsletterCampaign } from '../entities/newsletter-campaign.entity.js';

/** Whether the channel filter of a campaign asks for a channel that was deleted or switched off (issue #3176). */
export async function channelUnavailable(
  em: EntityManager,
  campaign: Pick<NewsletterCampaign, 'audienceByChannel' | 'salesChannelId'>,
): Promise<boolean> {
  if (!campaign.audienceByChannel) return false;
  if (!campaign.salesChannelId) return true;
  return (await em.count(SalesChannel, { id: campaign.salesChannelId, active: true })) === 0;
}

/** A campaign or an automation takes a channel the platform has; one that is switched off can still be chosen, as for a consent. */
export async function assertChannelExists(em: EntityManager, salesChannelId: string): Promise<void> {
  if ((await em.count(SalesChannel, { id: salesChannelId })) > 0) return;
  throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'The platform does not have this sales channel.', [
    { path: 'salesChannelId', issue: 'unknown_channel' },
  ]);
}
