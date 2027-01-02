import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { NewsletterSendMessage, NewsletterSendProvider } from '@endora-commerce/contracts';
import { NewsletterCampaign } from '../entities/newsletter-campaign.entity.js';
import { NewsletterSubscriber } from '../entities/newsletter-subscriber.entity.js';
import { NewsletterSuppression } from '../entities/newsletter-suppression.entity.js';
import { campaignRules, campaignTarget, type NewsletterAudienceResolver } from './audience-resolver.js';
import { channelUnavailable } from './campaign-channel.js';
import type {
  NewsletterContentService,
  EmailBrandingResolver,
  EmailEmbedsResolver,
  DefaultChannelIdResolver,
} from './content.service.js';
import { withEmailBranding } from './content.service.js';
import type { NewsletterOptInService } from './opt-in.service.js';
import type { NewsletterLinkBuilder } from './subscriber.service.js';
import {
  finishSendRecord,
  giveBackSendRecord,
  giveUpSendRecord,
  sendRecordTaken,
  takeSendRecord,
  type SendRecordFilter,
  type SendRecordTaken,
  type SendResult,
  type TakenSendRecord,
} from './send-record-claim.js';
import type { NewsletterTokenHelper } from './token.helper.js';
import {
  applyEngagementTracking,
  type EngagementTrackingSwitches,
  type NewsletterTrackingLinks,
} from './engagement-tracking.js';
import { unsubscribeHeaders } from './unsubscribe-headers.js';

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

type CampaignRecord = TakenSendRecord & { readonly campaignId: string };

const campaignRecord = (id: string): SendRecordFilter => ({ where: 'id = ? and campaign_id is not null', params: [id] });

export type SendRecordOutcome = 'sent' | 'failed' | 'skipped' | SendRecordTaken;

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
 *    recipient (`INSERT … ON CONFLICT DO NOTHING`); returns the ids of the
 *    records that wait, also those an interrupted plan claimed before.
 *  - `sendRecord`: render + provider-send one record, by one run at a time; the
 *    record id is the provider `messageId`.
 *
 * `dispatchCampaign` runs both phases inline (used by tests and the console
 * fallback path).
 */
export class NewsletterCampaignDispatchService {
  constructor(private readonly deps: CampaignDispatchDeps) {}

  private async claim(em: EntityManager, campaignId: string, subscriberId: string): Promise<void> {
    await em.getConnection().execute(
      `insert into newsletter_send_records (id, campaign_id, subscriber_id, status, click_count, created_at)
       values (?, ?, ?, 'queued', 0, now())
       on conflict (campaign_id, subscriber_id) where campaign_id is not null
       do nothing`,
      [randomUUID(), campaignId, subscriberId],
      'run',
      em.getTransactionContext(),
    );
  }

  /** What a run answers that could not take the record. */
  private async notTaken(em: EntityManager, recordId: string, campaignId?: string): Promise<SendRecordOutcome> {
    const taken = await sendRecordTaken(em, campaignRecord(recordId));
    if (taken) return taken;
    // Finished, or deleted with its subscriber: perhaps the last one the campaign waited for.
    if (campaignId) await this.settleCampaign(em, campaignId);
    return 'skipped';
  }

  private async finish(em: EntityManager, record: CampaignRecord, result: SendResult): Promise<void> {
    await finishSendRecord(em, record, result);
    await this.settleCampaign(em, record.campaignId);
  }

  /**
   * Phase 1: mark the campaign `sending`, resolve the audience, claim records.
   * Only for a campaign that is scheduled or being sent, and only by the job it
   * names (issue #3545): a cancelled or finished campaign, and one scheduled
   * again since, sends nothing here. A campaign that names no job takes any.
   * `jobId` is absent on the inline path.
   */
  async planCampaign(campaignId: string, jobId?: string): Promise<string[]> {
    // command-coverage-ignore: campaign send execution — materializes per-
    // recipient send records; delivery bookkeeping (the campaign send action is
    // audited in campaign.service).
    const em = this.deps.emFactory();
    if (!(await this.startSending(em, campaignId, jobId ?? null))) return [];
    const campaign = await em.findOneOrFail(NewsletterCampaign, { id: campaignId }, { refresh: true });
    if ((await channelUnavailable(em, campaign)) && (await this.failUnsent(em, campaign.id))) return [];
    const audienceIds = await this.deps.audience.resolve(campaignTarget(campaign));
    for (const subscriberId of audienceIds) {
      await this.claim(em, campaign.id, subscriberId);
    }
    const waiting = (await em.getConnection().execute(
      `select id from newsletter_send_records
        where campaign_id = ? and status = 'queued' and (claimed_until is null or claimed_until <= clock_timestamp())
        order by created_at, id`,
      [campaign.id],
      'all',
      em.getTransactionContext(),
    )) as Array<{ id: string }>;
    // An audience of nobody has no last send record to settle it.
    if (waiting.length === 0) {
      await em.getConnection().execute(
        `update newsletter_campaigns c set failure_reason = 'audience_empty'
          where c.id = ? and c.status = 'sending'
            and not exists (select 1 from newsletter_send_records r where r.campaign_id = c.id)`,
        [campaign.id],
        'run',
        em.getTransactionContext(),
      );
      await this.settleCampaign(em, campaign.id);
    }
    return waiting.map((row) => row.id);
  }

  /** One conditional statement, so a cancel at the same moment comes either before it or too late. */
  private async startSending(em: EntityManager, campaignId: string, jobId: string | null): Promise<boolean> {
    const rows = (await em.getConnection().execute(
      `update newsletter_campaigns
          set status = 'sending', updated_at = case when status = 'sending' then updated_at else now() end
        where id = ? and status in ('scheduled', 'sending')
          and (?::text is null or dispatch_job_id is null or dispatch_job_id = ?)
       returning id`,
      [campaignId, jobId, jobId],
      'all',
      em.getTransactionContext(),
    )) as unknown[];
    return rows.length > 0;
  }

  /**
   * Ends a campaign whose sales channel was deleted or switched off since it was
   * scheduled: nothing is sent, and its page says why. One that has recipients
   * already is a plan made again, and goes on.
   */
  private async failUnsent(em: EntityManager, campaignId: string): Promise<boolean> {
    const rows = (await em.getConnection().execute(
      `update newsletter_campaigns c set status = 'failed', failure_reason = 'channel_unavailable', updated_at = now()
        where c.id = ? and c.status = 'sending'
          and not exists (select 1 from newsletter_send_records r where r.campaign_id = c.id)
       returning c.id`,
      [campaignId],
      'all',
      em.getTransactionContext(),
    )) as unknown[];
    if (rows.length === 0) return false;
    console.error('[newsletter] a campaign was not sent: its sales channel was deleted or is switched off', { campaignId });
    return true;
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
   * Phase 2: render + send one record. One run at a time has it, and a finished
   * record is neither sent nor written again (issue #3471). A run that stops
   * between the mail server's answer and the result leaves the record to the
   * next one, which sends it once more. Between the plan and
   * this e-mail's turn the subscriber may have left the newsletter, so the rule
   * of the audience is asked again (issue #3436), the channel and the language included.
   */
  async sendRecord(recordId: string, campaignId?: string): Promise<SendRecordOutcome> {
    // command-coverage-ignore: campaign send execution — dispatches one send
    // record and stamps its status; delivery bookkeeping.
    const em = this.deps.emFactory();
    const record = (await takeSendRecord(em, campaignRecord(recordId))) as CampaignRecord | null;
    if (!record) return this.notTaken(em, recordId, campaignId);
    let message: Awaited<ReturnType<NewsletterCampaignDispatchService['compose']>>;
    try {
      message = await this.compose(em, record);
    } catch (err) {
      await giveBackSendRecord(em, record);
      throw err;
    }
    if (!message) {
      await this.finish(em, record, { status: 'skipped' });
      return 'skipped';
    }
    let providerMessageId: string | null;
    try {
      providerMessageId = (await message.provider.send(message.send)).providerMessageId ?? null;
    } catch (err) {
      await this.finish(em, record, { status: 'failed', error: err instanceof Error ? err.message : String(err) });
      return 'failed';
    }
    await this.finish(em, record, { status: 'sent', providerMessageId });
    return 'sent';
  }

  /**
   * Marks a record failed whose job was tried for the last time, so that its
   * campaign can end. A record another run is sending is left to that run.
   */
  async giveUp(recordId: string, campaignId: string | undefined, reason: string): Promise<SendRecordOutcome> {
    // command-coverage-ignore: campaign send execution — stamps one send
    // record; delivery bookkeeping.
    const em = this.deps.emFactory();
    const given = await giveUpSendRecord(em, campaignRecord(recordId), reason);
    if (!given) return this.notTaken(em, recordId, campaignId);
    if (given.campaignId) await this.settleCampaign(em, given.campaignId);
    return 'failed';
  }

  /** Ends a campaign none of whose recipients waits any more. */
  async endFinished(campaignId: string): Promise<void> {
    await this.settleCampaign(this.deps.emFactory(), campaignId);
  }

  /**
   * Marks every recipient failed who still waits, so that the campaign can end.
   * One that a run is sending to is left to it. Answers whether there was any.
   */
  async giveUpWaiting(campaignId: string, reason: string): Promise<boolean> {
    // command-coverage-ignore: campaign send execution — stamps the send
    // records of one campaign; delivery bookkeeping.
    const em = this.deps.emFactory();
    const given = (await em.getConnection().execute(
      `with given_up as (
         update newsletter_send_records set status = 'failed', error = ?
          where campaign_id = ? and status = 'queued' and (claimed_until is null or claimed_until <= clock_timestamp())
         returning campaign_id
       )
       update newsletter_campaigns set failure_reason = 'too_late' where id in (select campaign_id from given_up) returning id`,
      [reason, campaignId],
      'all',
      em.getTransactionContext(),
    )) as unknown[];
    await this.settleCampaign(em, campaignId);
    return given.length > 0;
  }

  /** The e-mail of one record, and what sends it; `null` when its subscriber is to get none. */
  private async compose(
    em: EntityManager,
    record: CampaignRecord,
  ): Promise<{ readonly provider: NewsletterSendProvider; readonly send: NewsletterSendMessage } | null> {
    const campaign = await em.findOneOrFail(NewsletterCampaign, { id: record.campaignId });
    const subscriber = await em.findOneOrFail(NewsletterSubscriber, { id: record.subscriberId }, { refresh: true });
    if (subscriber.status !== 'active' || (await em.count(NewsletterSuppression, { email: subscriber.email })) > 0) return null;
    if (!(await this.deps.audience.passes(campaignRules(campaign), subscriber.id))) return null;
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
      mailingId: campaign.id,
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

    return {
      provider,
      send: {
        to: subscriber.email,
        fromEmail: sender.fromEmail || 'noreply@localhost',
        ...(sender.fromName ? { fromName: sender.fromName } : {}),
        subject: rendered.subject,
        html,
        text: rendered.text,
        messageId: record.id,
        headers: unsubscribeHeaders(unsubscribeUrl),
      },
    };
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
    const recordIds = await this.planCampaign(campaignId);
    const result: DispatchResult = { claimed: recordIds.length, sent: 0, failed: 0 };
    for (const recordId of recordIds) {
      const outcome = await this.sendRecord(recordId, campaignId);
      if (outcome === 'sent') result.sent += 1;
      else if (outcome === 'failed') result.failed += 1;
    }
    // The last send record (or an empty audience, in `planCampaign`) has
    // already settled the campaign's status.
    return result;
  }
}
