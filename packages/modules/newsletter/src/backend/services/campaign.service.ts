import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  type CampaignDetail,
  type CampaignGroupResponse,
  type CampaignSummary,
  type CreateCampaignRequest,
  type UpdateCampaignRequest,
  type RenderedEmail,
  isUuidShape,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { cleanEmailBuilderContent } from '@endora-commerce/email-components/tree/clean-stored-html';
import { NewsletterCampaign } from '../entities/newsletter-campaign.entity.js';
import { NewsletterCampaignSubscriber } from '../entities/newsletter-campaign-subscriber.entity.js';
import { NewsletterSubscriber } from '../entities/newsletter-subscriber.entity.js';
import type { NewsletterAudienceResolver } from './audience-resolver.js';
import type { NewsletterCampaignDispatchService } from './campaign-dispatch.service.js';
import type {
  NewsletterContentService,
  EmailBrandingResolver,
  DefaultChannelIdResolver,
} from './content.service.js';
import { withEmailBranding } from './content.service.js';
import { recordAuditFromContext } from '@endora-commerce/platform/commands';
import type { AuditPort } from '@endora-commerce/platform/kernel';

export interface CampaignServiceDeps {
  emFactory: () => EntityManager;
  /** Counts the audience a draft would reach — `CampaignDetail.audienceEstimate` (issue #1462). */
  audience: Pick<NewsletterAudienceResolver, 'count'>;
  dispatch: NewsletterCampaignDispatchService;
  content: NewsletterContentService;
  isProviderConfigured: () => Promise<boolean>;
  /** Feature 054 — audits campaign lifecycle writes co-transactionally when provided. */
  auditLog?: AuditPort;
  /**
   * Enqueue the plan job (production). When omitted, send runs the dispatch
   * inline (console fallback / tests). `delayMs` schedules a future fire.
   */
  enqueuePlan?: (campaignId: string, delayMs?: number) => Promise<string | undefined>;
  resolveEmailBranding?: EmailBrandingResolver;
  /** Whose branding a campaign or automation with no Sales Channel carries (issue #121). */
  resolveDefaultChannelId?: DefaultChannelIdResolver;
}

function iso(d: Date | null): string | null {
  return d ? d.toISOString() : null;
}

/** Campaign CRUD + send (feature 048, US2). */
export class NewsletterCampaignService {
  constructor(private readonly deps: CampaignServiceDeps) {}

  #audit(em: EntityManager, action: string, objectId: string, stateAfter: Record<string, unknown> | null): void {
    if (this.deps.auditLog) {
      recordAuditFromContext(this.deps.auditLog, em, {
        action,
        objectType: 'newsletter_campaign',
        objectId,
        stateBefore: null,
        stateAfter,
      });
    }
  }

  async create(input: CreateCampaignRequest): Promise<CampaignDetail> {
    const em = this.deps.emFactory();
    const campaign = em.create(NewsletterCampaign, {
      name: input.name,
      subject: input.subject,
      // Stored as the sent e-mail renders it, so the builder canvas reads the same markup.
      content: cleanEmailBuilderContent(input.content),
      salesChannelId: input.salesChannelId ?? null,
      language: input.language,
      targetType: input.targetType,
      targetTagIds: input.targetTagIds ?? [],
      trackingEnabled: input.trackingEnabled ?? true,
    });
    em.persist(campaign);
    this.#audit(em, 'newsletter_campaign.create', campaign.id, { name: campaign.name });
    await em.flush();
    return this.toDetail(campaign);
  }

  async update(id: string, input: UpdateCampaignRequest): Promise<CampaignDetail> {
    const em = this.deps.emFactory();
    const campaign = await this.load(em, id);
    this.assertVersion(campaign, input.expectedVersion);
    if (campaign.status !== 'draft' && campaign.status !== 'scheduled') {
      throw new HttpError(
        422,
        ERROR_CODES.NEWSLETTER_CAMPAIGN_NOT_EDITABLE,
        'Only draft/scheduled campaigns can be edited.',
        { campaignId: campaign.id, status: campaign.status },
      );
    }
    if (input.name !== undefined) campaign.name = input.name;
    if (input.subject !== undefined) campaign.subject = input.subject;
    if (input.content !== undefined) campaign.content = cleanEmailBuilderContent(input.content);
    if (input.salesChannelId !== undefined) campaign.salesChannelId = input.salesChannelId ?? null;
    if (input.language !== undefined) campaign.language = input.language;
    if (input.targetType !== undefined) campaign.targetType = input.targetType;
    if (input.targetTagIds !== undefined) campaign.targetTagIds = input.targetTagIds;
    if (input.trackingEnabled !== undefined) campaign.trackingEnabled = input.trackingEnabled;
    campaign.version += 1;
    this.#audit(em, 'newsletter_campaign.update', campaign.id, { name: campaign.name });
    await em.persist(campaign).flush();
    return this.toDetail(campaign);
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
    await em.nativeDelete(NewsletterCampaignSubscriber, { campaignId: id });
    for (const subscriberId of subscriberIds) {
      em.create(NewsletterCampaignSubscriber, { campaignId: id, subscriberId });
    }
    this.#audit(em, 'newsletter_campaign.set_group', id, { subscriberCount: subscriberIds.length });
    await em.flush();
    return this.toDetail(campaign);
  }

  async send(id: string, expectedVersion: number, scheduledAt?: Date): Promise<CampaignDetail> {
    const em = this.deps.emFactory();
    const campaign = await this.load(em, id);
    this.assertVersion(campaign, expectedVersion);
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
    if (this.deps.enqueuePlan) {
      const delayMs = future ? future.getTime() - now : undefined;
      const jobId = await this.deps.enqueuePlan(id, delayMs);
      campaign.dispatchJobId = jobId ?? null;
      campaign.status = future ? 'scheduled' : 'sending';
      campaign.scheduledAt = future ?? null;
      campaign.version += 1;
      this.#audit(em, 'newsletter_campaign.send', id, { status: campaign.status, scheduledAt: iso(campaign.scheduledAt) });
      await em.persist(campaign).flush();
    } else {
      // Inline path (console fallback / tests): dispatch immediately.
      await this.deps.dispatch.dispatchCampaign(id);
      // Re-read from the row: the dispatch settles the status in SQL (issue #1394).
      const fresh = await this.deps.emFactory().findOneOrFail(NewsletterCampaign, { id }, { refresh: true });
      return this.toDetail(fresh);
    }
    return this.toDetail(campaign);
  }

  async cancel(id: string, expectedVersion: number): Promise<CampaignDetail> {
    const em = this.deps.emFactory();
    const campaign = await this.load(em, id);
    this.assertVersion(campaign, expectedVersion);
    if (campaign.status !== 'scheduled' && campaign.status !== 'draft') {
      throw new HttpError(
        422,
        ERROR_CODES.NEWSLETTER_CAMPAIGN_NOT_CANCELLABLE,
        'Only draft/scheduled campaigns can be cancelled.',
        { campaignId: campaign.id, status: campaign.status },
      );
    }
    campaign.status = 'cancelled';
    campaign.version += 1;
    this.#audit(em, 'newsletter_campaign.cancel', id, { status: 'cancelled' });
    await em.persist(campaign).flush();
    return this.toDetail(campaign);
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
    return this.deps.content.render({
      subject: campaign.subject,
      content: campaign.content,
      ...(branded.accentColor !== undefined ? { accentColor: branded.accentColor } : {}),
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
    const audienceEstimate =
      c.status === 'draft' || c.status === 'scheduled'
        ? await this.deps.audience.count({ type: c.targetType, tagIds: c.targetTagIds, campaignId: c.id })
        : null;
    return {
      ...this.toSummary(c),
      content: c.content,
      salesChannelId: c.salesChannelId ?? null,
      language: c.language,
      targetTagIds: c.targetTagIds,
      trackingEnabled: c.trackingEnabled,
      audienceEstimate,
      stats: null,
      version: c.version,
      updatedAt: c.updatedAt.toISOString(),
    };
  }
}
