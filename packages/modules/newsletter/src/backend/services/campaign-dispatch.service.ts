import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { NewsletterSendProvider } from '@endora-commerce/contracts';
import { NewsletterCampaign } from '../entities/newsletter-campaign.entity.js';
import { NewsletterSubscriber } from '../entities/newsletter-subscriber.entity.js';
import { NewsletterSuppression } from '../entities/newsletter-suppression.entity.js';
import { NewsletterSendRecord } from '../entities/newsletter-send-record.entity.js';
import type { NewsletterAudienceResolver } from './audience-resolver.js';
import type {
  NewsletterContentService,
  EmailBrandingResolver,
  EmailEmbedsResolver,
  DefaultChannelIdResolver,
} from './content.service.js';
import { withEmailBranding } from './content.service.js';
import type { NewsletterOptInService } from './opt-in.service.js';
import type { NewsletterLinkBuilder } from './subscriber.service.js';
import type { NewsletterTokenHelper } from './token.helper.js';
import {
  applyEngagementTracking,
  type EngagementTrackingSwitches,
  type NewsletterTrackingLinks,
} from './engagement-tracking.js';

/** What a campaign send needs to add the open pixel and the click redirects. */
export interface CampaignEngagementTracking {
  tokens: NewsletterTokenHelper;
  links: NewsletterTrackingLinks;
  /** The operator's switches for a sales channel (`null` = platform-wide). */
  resolveSwitches: (salesChannelId: string | null) => Promise<EngagementTrackingSwitches>;
}

export interface CampaignDispatchDeps {
  emFactory: () => EntityManager;
  audience: NewsletterAudienceResolver;
  content: NewsletterContentService;
  optIn: NewsletterOptInService;
  links: NewsletterLinkBuilder;
  /** Resolves the active provider (e.g. SMTP). */
  resolveProvider: () => Promise<NewsletterSendProvider>;
  resolveSender: () => Promise<{ fromEmail: string; fromName: string }>;
  resolveEmailBranding?: EmailBrandingResolver;
  /** The active e-mail blocks a composition can embed, by code. */
  resolveEmbeds?: EmailEmbedsResolver;
  /** Whose branding a campaign or automation with no Sales Channel carries (issue #121). */
  resolveDefaultChannelId?: DefaultChannelIdResolver;
  /** Open and click tracking; absent = campaign e-mails go out untracked. */
  tracking?: CampaignEngagementTracking;
}

/** The statuses a dispatched campaign ends in; a re-plan never reopens one. */
const SETTLED_STATUSES: ReadonlySet<NewsletterCampaign['status']> = new Set(['sent', 'partially_failed', 'failed']);

export interface DispatchResult {
  claimed: number;
  sent: number;
  failed: number;
}

/**
 * Per-recipient campaign dispatch (feature 048, US2 — the Principle-X core).
 *
 * Split into the two queue phases so the BullMQ workers map onto it directly:
 *  - `planCampaign`: resolve the audience and atomically claim a send record per
 *    recipient (`INSERT … ON CONFLICT DO NOTHING`); returns the freshly-claimed
 *    record ids. Re-runs claim nothing new, so N≥2 plan workers are safe.
 *  - `sendRecord`: render + provider-send one claimed record, idempotent on the
 *    record id (used as the provider `messageId`).
 *
 * `dispatchCampaign` runs both phases inline (used by tests and the console
 * fallback path).
 */
export class NewsletterCampaignDispatchService {
  constructor(private readonly deps: CampaignDispatchDeps) {}

  private async claim(em: EntityManager, campaignId: string, subscriberId: string): Promise<string | null> {
    const id = randomUUID();
    const rows = (await em.getConnection().execute(
      `insert into newsletter_send_records (id, campaign_id, subscriber_id, status, click_count, created_at)
       values (?, ?, ?, 'queued', 0, now())
       on conflict (campaign_id, subscriber_id) where campaign_id is not null
       do nothing
       returning id`,
      [id, campaignId, subscriberId],
      'all',
      em.getTransactionContext(),
    )) as Array<{ id: string }>;
    return rows.length > 0 ? (rows[0]?.id ?? null) : null;
  }

  /** Phase 1: resolve audience, claim records, mark the campaign `sending`. */
  async planCampaign(campaignId: string): Promise<string[]> {
    // command-coverage-ignore: campaign send execution — materializes per-
    // recipient send records; delivery bookkeeping (the campaign send action is
    // audited in campaign.service).
    const em = this.deps.emFactory();
    const campaign = await em.findOneOrFail(NewsletterCampaign, { id: campaignId });
    const audienceIds = await this.deps.audience.resolve({
      type: campaign.targetType,
      tagIds: campaign.targetTagIds,
      campaignId: campaign.id,
    });
    const claimed: string[] = [];
    for (const subscriberId of audienceIds) {
      const recordId = await this.claim(em, campaign.id, subscriberId);
      if (recordId) claimed.push(recordId);
    }
    if (!SETTLED_STATUSES.has(campaign.status)) {
      campaign.status = 'sending';
      await em.persist(campaign).flush();
    }
    // An audience of nobody has no last send record to settle it.
    if (claimed.length === 0) await this.settleCampaign(em, campaign.id);
    return claimed;
  }

  /**
   * Ends a `sending` campaign once none of its send records is still queued
   * (issue #1394): `sent` when no send failed, `failed` when every send
   * failed, `partially_failed` otherwise. A record that bounced or drew a
   * complaint was handed to the provider, so it counts as sent here; one that
   * was skipped counts as neither. One
   * conditional statement, so the send workers finishing the last records
   * concurrently settle the campaign once and agree on the outcome.
   */
  private async settleCampaign(em: EntityManager, campaignId: string): Promise<void> {
    await em.getConnection().execute(
      `update newsletter_campaigns c
          set status = case
                when r.failed = 0 then 'sent'
                when r.failed = r.tried then 'failed'
                else 'partially_failed'
              end,
              updated_at = now()
         from (select count(*) filter (where status <> 'skipped') as tried,
                      count(*) filter (where status = 'failed') as failed,
                      count(*) filter (where status = 'queued') as queued
                 from newsletter_send_records
                where campaign_id = ?) r
        where c.id = ? and c.status = 'sending' and r.queued = 0`,
      [campaignId, campaignId],
      'run',
      em.getTransactionContext(),
    );
  }

  /**
   * Phase 2: render + send one claimed record. Idempotent. Between the plan and
   * this e-mail's turn the subscriber may have left the newsletter, so the rule
   * of the audience is asked again (issue #3436).
   */
  async sendRecord(recordId: string, campaignId?: string): Promise<'sent' | 'failed' | 'skipped'> {
    // command-coverage-ignore: campaign send execution — dispatches one send
    // record and stamps its status; delivery bookkeeping.
    const em = this.deps.emFactory();
    const record = await em.findOne(NewsletterSendRecord, { id: recordId });
    if (!record) {
      // Deleted with its subscriber, and perhaps the last one the campaign waited for.
      if (campaignId) await this.settleCampaign(em, campaignId);
      return 'skipped';
    }
    if (!record.campaignId) return 'skipped';
    if (record.status === 'sent' || record.status === 'skipped') return 'skipped';

    const campaign = await em.findOneOrFail(NewsletterCampaign, { id: record.campaignId });
    const subscriber = await em.findOneOrFail(NewsletterSubscriber, { id: record.subscriberId }, { refresh: true });
    if (subscriber.status !== 'active' || (await em.count(NewsletterSuppression, { email: subscriber.email })) > 0) {
      record.status = 'skipped';
      await em.persist(record).flush();
      await this.settleCampaign(em, campaign.id);
      return 'skipped';
    }
    const provider = await this.deps.resolveProvider();
    const sender = await this.deps.resolveSender();
    const unsubscribeUrl = this.deps.links.unsubscribe(
      this.deps.optIn.mintUnsubscribeToken(subscriber.id, campaign.language),
    );

    const branded = await withEmailBranding(
      {
        subscriber: { email: subscriber.email },
        customFields: subscriber.customFields,
        channel: { id: campaign.salesChannelId },
      },
      campaign.salesChannelId,
      this.deps.resolveEmailBranding,
      this.deps.resolveDefaultChannelId,
    );
    const rendered = await this.deps.content.render({
      subject: campaign.subject,
      content: campaign.content,
      ...(branded.accentColor !== undefined ? { accentColor: branded.accentColor } : {}),
      language: campaign.language,
      salesChannelId: campaign.salesChannelId,
      ...(this.deps.resolveEmbeds ? { embeds: await this.deps.resolveEmbeds(campaign.language) } : {}),
      context: {
        variables: branded.variables,
        unsubscribeUrl,
      },
    });

    const html = await this.withTracking(rendered.html, record.id, campaign);

    let outcome: 'sent' | 'failed';
    try {
      const res = await provider.send({
        to: subscriber.email,
        fromEmail: sender.fromEmail || 'noreply@localhost',
        ...(sender.fromName ? { fromName: sender.fromName } : {}),
        subject: rendered.subject,
        html,
        text: rendered.text,
        messageId: record.id,
        headers: { 'List-Unsubscribe': `<${unsubscribeUrl}>` },
      });
      record.status = 'sent';
      record.sentAt = new Date();
      record.providerMessageId = res.providerMessageId ?? null;
      await em.persist(record).flush();
      outcome = 'sent';
    } catch (err) {
      record.status = 'failed';
      record.error = err instanceof Error ? err.message : String(err);
      await em.persist(record).flush();
      outcome = 'failed';
    }
    await this.settleCampaign(em, campaign.id);
    return outcome;
  }

  /**
   * The open pixel and the click redirects, bound to this send record. Applied
   * only when the campaign keeps tracking on and the operator's switches for
   * its sales channel allow it; the plain-text part is never rewritten.
   */
  private async withTracking(html: string, sendRecordId: string, campaign: NewsletterCampaign): Promise<string> {
    const tracking = this.deps.tracking;
    if (!tracking || !campaign.trackingEnabled) return html;
    const channelId = campaign.salesChannelId ?? (await this.deps.resolveDefaultChannelId?.()) ?? null;
    const switches = await tracking.resolveSwitches(channelId);
    if (!switches.opens && !switches.clicks) return html;
    return applyEngagementTracking(html, {
      sendRecordId,
      ...switches,
      tokens: tracking.tokens,
      links: tracking.links,
    });
  }

  /** Inline both phases (tests + console fallback). Safe to re-run. */
  async dispatchCampaign(campaignId: string): Promise<DispatchResult> {
    const claimedIds = await this.planCampaign(campaignId);
    const result: DispatchResult = { claimed: claimedIds.length, sent: 0, failed: 0 };
    for (const recordId of claimedIds) {
      const outcome = await this.sendRecord(recordId, campaignId);
      if (outcome === 'sent') result.sent += 1;
      else if (outcome === 'failed') result.failed += 1;
    }
    // The last send record (or an empty audience, in `planCampaign`) has
    // already settled the campaign's status.
    return result;
  }
}
