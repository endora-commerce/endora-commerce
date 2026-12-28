import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  type CampaignAudienceEstimate,
  type CampaignDetail,
  type CampaignGroupResponse,
  type CampaignSummary,
  type CreateCampaignRequest,
  type EstimateCampaignAudienceRequest,
  type UpdateCampaignRequest,
  type RenderedEmail,
  isUuidShape,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { cleanEmailBuilderContent } from '@endora-commerce/email-components/tree/clean-stored-html';
import { NewsletterCampaign } from '../entities/newsletter-campaign.entity.js';
import { NewsletterCampaignSubscriber } from '../entities/newsletter-campaign-subscriber.entity.js';
import { NewsletterSubscriber } from '../entities/newsletter-subscriber.entity.js';
import { campaignRules, campaignTarget, type NewsletterAudienceResolver } from './audience-resolver.js';
import { assertChannelExists, channelUnavailable } from './campaign-channel.js';
import type { NewsletterCampaignDispatchService } from './campaign-dispatch.service.js';
import type {
  NewsletterContentService,
  EmailBrandingResolver,
  EmailEmbedsResolver,
  DefaultChannelIdResolver,
} from './content.service.js';
import { withEmailBranding } from './content.service.js';
import type { CommandBus } from '@endora-commerce/platform/commands';
import {
  assertChannelNamed,
  assertSendable,
  makeCancelCampaignCommand,
  makeCreateCampaignCommand,
  makeQueueCampaignSendCommand,
  makeSetCampaignGroupCommand,
  makeUpdateCampaignCommand,
} from '../commands/campaign.commands.js';

/** The queue of the plan jobs, as the campaigns use it (issue #3545). */
export interface CampaignPlanJobs {
  /** Queues the job `jobId`; `delayMs` schedules a future fire. */
  enqueue(campaignId: string, jobId: string, delayMs?: number): Promise<unknown>;
  /** Takes a job out that is still waiting. */
  remove(jobId: string): Promise<unknown>;
  /** `pending`: still to run, or running now. `failed`: tried for the last time. `gone`: done, or not in the queue. */
  stateOf(jobId: string): Promise<'pending' | 'failed' | 'gone'>;
  /** Whether the send job of a record is in the queue. */
  hasSend(recordId: string): Promise<boolean>;
}

/** BullMQ takes no job id that is a number alone. */
const newPlanJobId = (): string => `plan-${randomUUID()}`;

/**
 * How late a campaign whose plan job was lost is still sent. An offer that
 * goes out days after its time does more harm than one that does not.
 */
export const LOST_PLAN_MAX_LATE_HOURS = 24;

/** The recipient of campaign `c` who waits last in the order of the plan, before any whose e-mail was begun and not finished. */
const LAST_WAITING = `select r.id from newsletter_send_records r
  where r.campaign_id = c.id and r.status = 'queued' and (r.claimed_until is null or r.claimed_until <= clock_timestamp())
  order by r.claimed_until is null desc, r.created_at desc, r.id desc limit 1`;

/** The parts of a campaign that decide who gets it. */
type CampaignAudience = Pick<
  NewsletterCampaign,
  'id' | 'salesChannelId' | 'language' | 'targetType' | 'targetTagIds' | 'audienceByChannel' | 'audienceByLanguage'
>;

export interface CampaignServiceDeps {
  emFactory: () => EntityManager;
  /** Counts the audience a draft would reach — `CampaignDetail.audienceEstimate` (issue #1462). */
  audience: Pick<NewsletterAudienceResolver, 'estimate'>;
  dispatch: NewsletterCampaignDispatchService;
  content: NewsletterContentService;
  isProviderConfigured: () => Promise<boolean>;
  /**
   * The platform's Command Bus. Every campaign write — create, update, set
   * group, a queued send, cancel — runs a Command on it (issue #1395,
   * Principle XIII), which records its one audit entry.
   */
  commandBus: Pick<CommandBus, 'run'>;
  /**
   * The plan jobs (production). When omitted, send runs the dispatch inline
   * (console fallback / tests).
   */
  plans?: CampaignPlanJobs;
  resolveEmailBranding?: EmailBrandingResolver;
  /** The active e-mail blocks a composition can embed, by code. */
  resolveEmbeds?: EmailEmbedsResolver;
  /** Whose branding a campaign or automation with no Sales Channel carries (issue #121). */
  resolveDefaultChannelId?: DefaultChannelIdResolver;
}

function iso(d: Date | null): string | null {
  return d ? d.toISOString() : null;
}

/** Campaign CRUD + send (feature 048, US2). */
export class NewsletterCampaignService {
  constructor(private readonly deps: CampaignServiceDeps) {}

  async create(input: CreateCampaignRequest): Promise<CampaignDetail> {
    if (input.salesChannelId) await assertChannelExists(this.deps.emFactory(), input.salesChannelId);
    const campaign = await this.deps.commandBus.run(
      makeCreateCampaignCommand({
        ...input,
        id: randomUUID(),
        // Stored as the sent e-mail renders it, so the builder canvas reads the same markup.
        content: cleanEmailBuilderContent(input.content),
      }),
    );
    return this.toDetail(campaign);
  }

  async update(id: string, input: UpdateCampaignRequest): Promise<CampaignDetail> {
    const em = this.deps.emFactory();
    const campaign = await this.load(em, id);
    // A campaign whose channel was deleted since can still be saved with it: only a new choice is checked.
    if (input.salesChannelId && campaign.salesChannelId !== input.salesChannelId) {
      await assertChannelExists(em, input.salesChannelId);
    }
    if (campaign.status === 'scheduled') {
      // It goes out without being asked again, so it has to stay one that could be scheduled.
      const { salesChannelId, language, targetType, targetTagIds, audienceByChannel, audienceByLanguage } = input;
      await this.#assertFiltersReachSomebody(em, {
        id,
        salesChannelId: salesChannelId === undefined ? campaign.salesChannelId : salesChannelId,
        language: language ?? campaign.language,
        targetType: targetType ?? campaign.targetType,
        targetTagIds: targetTagIds ?? campaign.targetTagIds,
        audienceByChannel: audienceByChannel ?? campaign.audienceByChannel,
        audienceByLanguage: audienceByLanguage ?? campaign.audienceByLanguage,
      });
    }
    const updated = await this.deps.commandBus.run(
      makeUpdateCampaignCommand({
        id,
        expectedVersion: input.expectedVersion,
        name: input.name,
        subject: input.subject,
        content: input.content === undefined ? undefined : cleanEmailBuilderContent(input.content),
        salesChannelId: input.salesChannelId,
        language: input.language,
        targetType: input.targetType,
        targetTagIds: input.targetTagIds,
        audienceByChannel: input.audienceByChannel,
        audienceByLanguage: input.audienceByLanguage,
        trackingEnabled: input.trackingEnabled,
      }),
    );
    return this.toDetail(updated);
  }

  async get(id: string): Promise<CampaignDetail> {
    const em = this.deps.emFactory();
    return this.toDetail(await this.load(em, id));
  }

  async list(): Promise<{ items: CampaignSummary[] }> {
    const em = this.deps.emFactory();
    const rows = await em.find(NewsletterCampaign, {}, { orderBy: { createdAt: 'desc' } });
    return { items: rows.map((c) => this.toSummary(c)) };
  }

  /** Who a send would reach now, for the audience as the editor holds it. */
  async estimateAudience(input: EstimateCampaignAudienceRequest): Promise<CampaignAudienceEstimate> {
    return this.deps.audience.estimate({
      type: input.targetType,
      tagIds: input.targetTagIds ?? [],
      subscriberIds: input.subscriberIds ?? [],
      ...campaignRules({
        salesChannelId: input.salesChannelId ?? null,
        language: input.language,
        audienceByChannel: input.audienceByChannel ?? false,
        audienceByLanguage: input.audienceByLanguage ?? false,
      }),
    });
  }

  /** The manual group's members, by e-mail (issue #1533). A missing campaign is a 404. */
  async getGroup(id: string): Promise<CampaignGroupResponse> {
    const em = this.deps.emFactory();
    await this.load(em, id);
    const links = await em.find(NewsletterCampaignSubscriber, { campaignId: id });
    if (links.length === 0) return { items: [] };
    const members = await em.find(
      NewsletterSubscriber,
      { id: { $in: links.map((link) => link.subscriberId) } },
      { fields: ['id', 'email'], orderBy: { email: 'asc' } },
    );
    return { items: members.map((m) => ({ id: m.id, email: m.email })) };
  }

  async setGroup(id: string, subscriberIds: string[]): Promise<CampaignDetail> {
    const em = this.deps.emFactory();
    const campaign = await this.load(em, id);
    if (campaign.status === 'scheduled' && campaign.targetType === 'group') {
      await this.#assertFiltersReachSomebody(em, campaign, subscriberIds);
    }
    return this.toDetail(await this.deps.commandBus.run(makeSetCampaignGroupCommand({ id, subscriberIds })));
  }

  async send(id: string, expectedVersion: number, scheduledAt?: Date): Promise<CampaignDetail> {
    const em = this.deps.emFactory();
    const campaign = await this.load(em, id);
    this.assertVersion(campaign, expectedVersion);
    assertSendable(campaign);
    await this.#assertFiltersReachSomebody(em, campaign);
    if (!(await this.deps.isProviderConfigured())) {
      // Issue #1334: on production this is "no usable e-mail credential"; a
      // development or test instance answers configured through the console sink.
      throw new HttpError(
        422,
        ERROR_CODES.NEWSLETTER_PROVIDER_NOT_CONFIGURED,
        'No usable e-mail credential is chosen for the newsletter.',
      );
    }

    const now = Date.now();
    const future = scheduledAt && scheduledAt.getTime() > now ? scheduledAt : undefined;
    const plans = this.deps.plans;
    const jobId = plans ? newPlanJobId() : null;
    const scheduled = plans ? future : undefined;
    // The job id is on the campaign before the job is in the queue: the job runs
    // only for the campaign that names it. The Command re-checks the version and
    // the status inside its own transaction.
    const { campaign: queued, replacedJobId } = await this.deps.commandBus.run(
      makeQueueCampaignSendCommand({ id, expectedVersion, dispatchJobId: jobId, scheduledAt: scheduled ?? null }),
    );
    if (plans && jobId) {
      try {
        await plans.enqueue(id, jobId, scheduled ? scheduled.getTime() - now : undefined);
      } catch (error) {
        // The campaign is saved as it was asked for; `requeueLostPlans` queues it.
        console.error('[newsletter] a campaign could not be queued yet', { campaignId: id, error });
      }
      await this.#removePlan(id, replacedJobId);
      return this.toDetail(queued);
    }
    // Inline path (console fallback / tests): dispatch immediately.
    await this.deps.dispatch.dispatchCampaign(id);
    // Re-read from the row: the dispatch settles the status in SQL (issue #1394).
    return this.toDetail(await this.deps.emFactory().findOneOrFail(NewsletterCampaign, { id }, { refresh: true }));
  }

  /**
   * A campaign with a filter is refused while its channel is deleted or switched
   * off, and while nobody passes: a filter that matches nobody is a mistake.
   * `subscriberIds` is a manual group that is not saved yet.
   */
  async #assertFiltersReachSomebody(em: EntityManager, campaign: CampaignAudience, subscriberIds?: string[]): Promise<void> {
    assertChannelNamed(campaign);
    if (await channelUnavailable(em, campaign)) {
      throw new HttpError(
        422,
        ERROR_CODES.NEWSLETTER_CAMPAIGN_CHANNEL_UNAVAILABLE,
        'The sales channel of this campaign was deleted or is switched off.',
        { campaignId: campaign.id, salesChannelId: campaign.salesChannelId },
      );
    }
    if (!campaign.audienceByChannel && !campaign.audienceByLanguage) return;
    const target = { ...campaignTarget(campaign), ...(subscriberIds ? { subscriberIds } : {}) };
    if ((await this.deps.audience.estimate(target)).count > 0) return;
    throw new HttpError(
      422,
      ERROR_CODES.NEWSLETTER_CAMPAIGN_AUDIENCE_EMPTY,
      'No active subscriber passes the filters of this campaign.',
      { campaignId: campaign.id },
    );
  }

  async cancel(id: string, expectedVersion: number): Promise<CampaignDetail> {
    const campaign = await this.deps.commandBus.run(makeCancelCampaignCommand({ id, expectedVersion }));
    await this.#removePlan(id, campaign.dispatchJobId);
    return this.toDetail(campaign);
  }

  /** Only tidies the queue: a job that stays there finds that the campaign no longer waits for it. */
  async #removePlan(campaignId: string, jobId: string | null): Promise<void> {
    if (!jobId || !this.deps.plans) return;
    try {
      await this.deps.plans.remove(jobId);
    } catch (error) {
      console.warn('[newsletter] a plan job that is no longer needed stays in the queue', { campaignId, jobId, error });
    }
  }

  /**
   * Queues the plan again of every campaign that waits for one and has no job:
   * the process stopped between saving the campaign and queueing its job, or the
   * queue lost it. And of every campaign with recipients who still wait and whom
   * no job is about to send to: its plan failed for the last time, or the queue
   * lost the send jobs (issue #3561). A campaign more than
   * {@link LOST_PLAN_MAX_LATE_HOURS} hours late is not sent any more and ends as
   * failed; one that was partly sent, as partially failed. Answers how many it queued.
   */
  async requeueLostPlans(): Promise<number> {
    // Not a Command: it repairs the queue of a send whose action is audited in `send`.
    const plans = this.deps.plans;
    if (!plans) return 0;
    const em = this.deps.emFactory();
    const connection = em.getConnection();
    // `waiting`: the recipient whose send job was queued last. While that job is
    // there, the others go on by themselves.
    const waiting = (await connection.execute(
      `select c.id, c.status, c.dispatch_job_id as job_id,
              (extract(epoch from d.due - now()) * 1000)::float8 as due_ms,
              d.due < now() - interval '${LOST_PLAN_MAX_LATE_HOURS} hours' as late,
              exists (select 1 from newsletter_send_records r where r.campaign_id = c.id) as reserved,
              exists (select 1 from newsletter_send_records r where r.campaign_id = c.id and r.status = 'queued') as unfinished,
              (${LAST_WAITING}) as waiting
         from newsletter_campaigns c
        cross join lateral (select case when c.status = 'scheduled' then coalesce(c.scheduled_at, c.updated_at) else c.updated_at end as due) d
        where c.status in ('scheduled', 'sending')
        order by d.due, c.id`,
      [],
      'all',
      em.getTransactionContext(),
    )) as Array<{ id: string; status: string; job_id: string | null; due_ms: number; late: boolean; reserved: boolean; unfinished: boolean; waiting: string | null }>;
    let queued = 0;
    for (const campaign of waiting) {
      const state = campaign.job_id === null ? 'gone' : await plans.stateOf(campaign.job_id);
      if (state === 'pending') continue;
      if (campaign.reserved && !campaign.unfinished && state === 'gone') {
        // Its last e-mail was finished, and the process stopped before the campaign was.
        await this.deps.dispatch.endFinished(campaign.id);
        continue;
      }
      if (campaign.unfinished && !(await this.#sendsLost(em, plans, campaign))) continue;
      if (campaign.late && campaign.reserved) {
        const gaveUp = await this.deps.dispatch.giveUpWaiting(campaign.id, 'The campaign could not be queued within a day.');
        if (gaveUp) console.error('[newsletter] gave up on the recipients of a campaign who could not be queued', { campaignId: campaign.id });
        continue;
      }
      // Written only while the campaign is as it was read: a cancel, a new
      // schedule or another worker's repair comes first.
      const unchanged = `id = ? and status = ? and dispatch_job_id is not distinct from ?`;
      const read = [campaign.id, campaign.status, campaign.job_id];
      if (campaign.late) {
        const [ended] = (await connection.execute(
          `update newsletter_campaigns set status = 'failed', failure_reason = 'too_late', updated_at = now() where ${unchanged} returning id`,
          read, 'all', em.getTransactionContext(),
        )) as unknown[];
        if (ended) console.error('[newsletter] a campaign lost its place in the queue and is too late to be sent', { campaignId: campaign.id });
        continue;
      }
      const jobId = newPlanJobId();
      const [taken] = (await connection.execute(
        `update newsletter_campaigns set dispatch_job_id = ? where ${unchanged} returning id`,
        [jobId, ...read], 'all', em.getTransactionContext(),
      )) as unknown[];
      if (!taken) continue;
      await plans.enqueue(campaign.id, jobId, campaign.due_ms > 0 ? Math.ceil(campaign.due_ms) : undefined);
      queued += 1;
    }
    return queued;
  }

  /** Whether a recipient waits whom no job is about to send to: the job is looked for first, and then the recipient still waits. */
  async #sendsLost(em: EntityManager, plans: CampaignPlanJobs, campaign: { id: string; waiting: string | null }): Promise<boolean> {
    if (campaign.waiting === null || (await plans.hasSend(campaign.waiting))) return false;
    const [row] = (await em
      .getConnection()
      .execute(`select (${LAST_WAITING}) as waiting from newsletter_campaigns c where c.id = ?`, [campaign.id], 'all', em.getTransactionContext())) as Array<{
      waiting: string | null;
    }>;
    return row?.waiting === campaign.waiting;
  }

  async preview(id: string, subscriberId?: string): Promise<RenderedEmail> {
    const em = this.deps.emFactory();
    const campaign = await this.load(em, id);
    let email = 'sample@example.com';
    let customFields: Record<string, string | number | boolean | null> = {};
    if (subscriberId) {
      const sub = await em.findOne(NewsletterSubscriber, { id: subscriberId });
      if (sub) {
        email = sub.email;
        customFields = sub.customFields;
      }
    }
    const branded = await withEmailBranding(
      { subscriber: { email }, customFields, channel: { id: campaign.salesChannelId } },
      campaign.salesChannelId,
      this.deps.resolveEmailBranding,
      this.deps.resolveDefaultChannelId,
    );
    return this.deps.content.renderPreview({
      subject: campaign.subject,
      content: campaign.content,
      ...(branded.accentColor !== undefined ? { accentColor: branded.accentColor } : {}),
      language: campaign.language,
      salesChannelId: campaign.salesChannelId,
      ...(this.deps.resolveEmbeds ? { embeds: await this.deps.resolveEmbeds(campaign.language) } : {}),
      context: {
        variables: branded.variables,
        unsubscribeUrl: 'https://example.com/newsletter/unsubscribe?token=sample',
      },
    });
  }

  private async load(em: EntityManager, id: string): Promise<NewsletterCampaign> {
    if (!isUuidShape(id)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Campaign not found.');
    const campaign = await em.findOne(NewsletterCampaign, { id });
    if (!campaign) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Campaign not found.');
    return campaign;
  }

  private assertVersion(campaign: NewsletterCampaign, expected: number): void {
    if (campaign.version !== expected) {
      throw new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'Campaign was modified by someone else.');
    }
  }

  private toSummary(c: NewsletterCampaign): CampaignSummary {
    return {
      id: c.id,
      name: c.name,
      subject: c.subject,
      status: c.status,
      targetType: c.targetType,
      scheduledAt: iso(c.scheduledAt),
      createdAt: c.createdAt.toISOString(),
    };
  }

  /**
   * `audienceEstimate` is who a send would reach *now*, so it is answered only
   * while one is still possible — a draft or a scheduled campaign. Once a
   * campaign has gone out its audience is its send records, which the stats
   * report; a live count there would describe a send that never happened.
   */
  private async toDetail(c: NewsletterCampaign): Promise<CampaignDetail> {
    const audience =
      c.status === 'draft' || c.status === 'scheduled' ? await this.deps.audience.estimate(campaignTarget(c)) : null;
    return {
      ...this.toSummary(c),
      content: c.content,
      salesChannelId: c.salesChannelId ?? null,
      language: c.language,
      targetTagIds: c.targetTagIds,
      audienceByChannel: c.audienceByChannel,
      audienceByLanguage: c.audienceByLanguage,
      trackingEnabled: c.trackingEnabled,
      audienceEstimate: audience?.count ?? null,
      audienceLeftOut: audience?.leftOut ?? null,
      failureReason: c.failureReason ?? null,
      stats: null,
      version: c.version,
      updatedAt: c.updatedAt.toISOString(),
    };
  }
}
