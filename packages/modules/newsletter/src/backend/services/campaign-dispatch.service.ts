import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { NewsletterSendMessage, NewsletterSendProvider } from '@endora-commerce/contracts';
import { NewsletterCampaign } from '../entities/newsletter-campaign.entity.js';
import { NewsletterSubscriber } from '../entities/newsletter-subscriber.entity.js';
import { NewsletterSuppression } from '../entities/newsletter-suppression.entity.js';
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

/** A send record this run has to itself. */
interface TakenRecord {
  readonly id: string;
  readonly token: string;
  readonly campaignId: string;
  readonly subscriberId: string;
}

/** The statuses a dispatched campaign ends in; a re-plan never reopens one. */
const SETTLED_STATUSES: ReadonlySet<NewsletterCampaign['status']> = new Set(['sent', 'partially_failed', 'failed']);

/**
 * How long one run has a send record to itself. Longer than a send can take by
 * nodemailer's own limits: 2 minutes to connect, 30 seconds for the greeting,
 * 10 minutes of silence.
 */
const CLAIM_MINUTES = 15;

/** Another run is sending the record; ask again after `retryInMs`, in case that one stopped. */
export interface SendRecordTaken {
  readonly retryInMs: number;
}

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

  /** Takes a waiting record for this run alone. `null`: it is finished, gone, or another run has it. */
  private async take(em: EntityManager, recordId: string): Promise<TakenRecord | null> {
    const token = randomUUID();
    const rows = (await em.getConnection().execute(
      `update newsletter_send_records
          set claim_token = ?, claimed_until = clock_timestamp() + interval '${CLAIM_MINUTES} minutes'
        where id = ? and campaign_id is not null and status = 'queued'
          and (claimed_until is null or claimed_until <= clock_timestamp())
       returning campaign_id, subscriber_id`,
      [token, recordId],
      'all',
      em.getTransactionContext(),
    )) as Array<{ campaign_id: string; subscriber_id: string }>;
    const [row] = rows;
    return row ? { id: recordId, token, campaignId: row.campaign_id, subscriberId: row.subscriber_id } : null;
  }

  /** What a run answers that could not take the record. */
  private async notTaken(em: EntityManager, recordId: string, campaignId?: string): Promise<SendRecordOutcome> {
    const [record] = (await em.getConnection().execute(
      `select campaign_id, status, (extract(epoch from claimed_until - clock_timestamp()) * 1000)::float8 as retry_in_ms
         from newsletter_send_records where id = ?`,
      [recordId],
      'all',
      em.getTransactionContext(),
    )) as Array<{ campaign_id: string | null; status: string; retry_in_ms: number | null }>;
    // Also when its time ended, or it was given back, since this run asked for it: it still waits.
    if (record?.status === 'queued') return { retryInMs: Math.max(1_000, Math.ceil(record.retry_in_ms ?? 0)) };
    // Finished, or deleted with its subscriber: perhaps the last one the campaign waited for.
    const settles = record ? record.campaign_id : campaignId;
    if (settles) await this.settleCampaign(em, settles);
    return 'skipped';
  }

  /**
   * Writes what became of a record and ends the claim, only while this run
   * still has it. A run that another one has replaced writes nothing.
   */
  private async finish(
    em: EntityManager,
    record: TakenRecord,
    result:
      | { readonly status: 'sent'; readonly providerMessageId: string | null }
      | { readonly status: 'failed'; readonly error: string }
      | { readonly status: 'skipped' },
  ): Promise<void> {
    const rows = (await em.getConnection().execute(
      `update newsletter_send_records
          set status = ?, provider_message_id = ?, error = ?, claim_token = null, claimed_until = null,
              sent_at = case when ? then clock_timestamp() end
        where id = ? and claim_token = ? and status = 'queued'
       returning id`,
      [
        result.status,
        result.status === 'sent' ? result.providerMessageId : null,
        result.status === 'failed' ? result.error : null,
        result.status === 'sent',
        record.id,
        record.token,
      ],
      'all',
      em.getTransactionContext(),
    )) as unknown[];
    if (rows.length === 0) {
      console.warn('[newsletter] a send record was taken over before its result was written', {
        recordId: record.id,
        result: result.status,
      });
    }
    await this.settleCampaign(em, record.campaignId);
  }

  /** Gives a record back that was not sent, so that the retry can take it at once. */
  private async giveBack(em: EntityManager, record: TakenRecord): Promise<void> {
    await em.getConnection().execute(
      `update newsletter_send_records set claim_token = null, claimed_until = null where id = ? and claim_token = ?`,
      [record.id, record.token],
      'run',
      em.getTransactionContext(),
    );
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
    for (const subscriberId of audienceIds) {
      await this.claim(em, campaign.id, subscriberId);
    }
    if (!SETTLED_STATUSES.has(campaign.status)) {
      campaign.status = 'sending';
      await em.persist(campaign).flush();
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
    if (waiting.length === 0) await this.settleCampaign(em, campaign.id);
    return waiting.map((row) => row.id);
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
   * of the audience is asked again (issue #3436).
   */
  async sendRecord(recordId: string, campaignId?: string): Promise<SendRecordOutcome> {
    // command-coverage-ignore: campaign send execution — dispatches one send
    // record and stamps its status; delivery bookkeeping.
    const em = this.deps.emFactory();
    const record = await this.take(em, recordId);
    if (!record) return this.notTaken(em, recordId, campaignId);
    let message: Awaited<ReturnType<NewsletterCampaignDispatchService['compose']>>;
    try {
      message = await this.compose(em, record);
    } catch (err) {
      await this.giveBack(em, record);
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
    const [row] = (await em.getConnection().execute(
      `update newsletter_send_records
          set status = 'failed', error = ?, claim_token = null, claimed_until = null
        where id = ? and campaign_id is not null and status = 'queued'
          and (claimed_until is null or claimed_until <= clock_timestamp())
       returning campaign_id`,
      [reason, recordId],
      'all',
      em.getTransactionContext(),
    )) as Array<{ campaign_id: string }>;
    if (!row) return this.notTaken(em, recordId, campaignId);
    await this.settleCampaign(em, row.campaign_id);
    return 'failed';
  }

  /** The e-mail of one record, and what sends it; `null` when its subscriber is to get none. */
  private async compose(
    em: EntityManager,
    record: TakenRecord,
  ): Promise<{ readonly provider: NewsletterSendProvider; readonly send: NewsletterSendMessage } | null> {
    const campaign = await em.findOneOrFail(NewsletterCampaign, { id: record.campaignId });
    const subscriber = await em.findOneOrFail(NewsletterSubscriber, { id: record.subscriberId }, { refresh: true });
    if (subscriber.status !== 'active' || (await em.count(NewsletterSuppression, { email: subscriber.email })) > 0) return null;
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
        headers: { 'List-Unsubscribe': `<${unsubscribeUrl}>` },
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
