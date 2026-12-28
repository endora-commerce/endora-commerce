// `dist`, not `src`: see `send-worker-runtime.test.ts`.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Redis } from 'ioredis';
import { MikroORM, type EntityManager } from '@mikro-orm/postgresql';
import mikroOrmConfig from '../../../src/db/mikro-orm.config.js';
import type { SettingsService } from '../../../src/kernel/settings/settings.service.js';
import { NewsletterAudienceResolver } from '../../../../packages/modules/newsletter/dist/backend/services/audience-resolver.js';
import { NewsletterCampaignDispatchService } from '../../../../packages/modules/newsletter/dist/backend/services/campaign-dispatch.service.js';
import { NewsletterCampaignService, type CampaignPlanJobs } from '../../../../packages/modules/newsletter/dist/backend/services/campaign.service.js';
import { NewsletterContentService } from '../../../../packages/modules/newsletter/dist/backend/services/content.service.js';
import { NewsletterOptInService } from '../../../../packages/modules/newsletter/dist/backend/services/opt-in.service.js';
import { InMemoryNewsletterProvider } from '../../../../packages/modules/newsletter/dist/backend/services/provider/console-provider.js';
import {
  campaignPlanJobs,
  createCampaignPlanQueue,
  createCampaignPlanWorker,
  createSendQueue,
  createSendWorker,
  scheduleCampaignRepair,
} from '../../../../packages/modules/newsletter/dist/backend/services/queues/newsletter-queues.js';
import { NewsletterTokenHelper } from '../../../../packages/modules/newsletter/dist/backend/services/token.helper.js';
import { newsletterTestCommandBus } from '../../helpers/newsletter-command-bus.js';
import { NewsletterCampaign, NewsletterSendRecord, NewsletterSubscriber, NewsletterSubscriberTag, NewsletterTag } from '../../helpers/package-entities.js';

/**
 * Issue #3545 on a real Redis and committed rows: a campaign is scheduled, and
 * then cancelled, scheduled again or sent at once, while the workers run.
 */
describe('newsletter — the plan jobs of the campaigns on their queue', () => {
  const prefix = `newsletter-plan-${randomUUID().slice(0, 8)}`;
  const run = randomUUID().slice(0, 8);
  const provider = new InMemoryNewsletterProvider();
  const mine: string[] = [];
  let orm: MikroORM;
  let redis: Redis;
  let planQueue: ReturnType<typeof createCampaignPlanQueue>;
  let sendQueue: ReturnType<typeof createSendQueue>;
  let workers: Array<{ close(): Promise<void> }>;
  let jobs: CampaignPlanJobs;
  let campaigns: NewsletterCampaignService;
  let tagId: string;
  let readerId: string;

  const em = () => orm.em.fork() as EntityManager;
  const service = (plans: CampaignPlanJobs) => new NewsletterCampaignService({ ...deps(), plans });
  let deps: () => Omit<ConstructorParameters<typeof NewsletterCampaignService>[0], 'plans'>;

  beforeAll(async () => {
    orm = await MikroORM.init(await mikroOrmConfig());
    redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379', { maxRetriesPerRequest: null });
    planQueue = createCampaignPlanQueue(redis, { prefix });
    sendQueue = createSendQueue(redis, { prefix });
    jobs = campaignPlanJobs(planQueue, sendQueue);
    const audience = new NewsletterAudienceResolver(em, async () => null);
    const content = new NewsletterContentService();
    const dispatch = new NewsletterCampaignDispatchService({
      emFactory: em,
      audience,
      content,
      optIn: new NewsletterOptInService({} as unknown as SettingsService, new NewsletterTokenHelper('s')),
      links: { confirm: (t) => `c?${t}`, unsubscribe: (t) => `u?${t}` },
      resolveProvider: async () => provider,
      resolveSender: async () => ({ fromEmail: 'n@s.test', fromName: '' }),
    });
    deps = () => ({
      emFactory: em, audience, content, dispatch, isProviderConfigured: async () => true, commandBus: newsletterTestCommandBus(em),
    });
    campaigns = service(jobs);

    const setup = em();
    const tag = setup.create(NewsletterTag, { code: `plan-${run}`, name: 'Plan' });
    const reader = setup.create(NewsletterSubscriber, { email: `plan-${run}@x.test`, status: 'active' });
    await setup.flush();
    setup.create(NewsletterSubscriberTag, { subscriberId: reader.id, tagId: tag.id });
    await setup.flush();
    tagId = tag.id;
    readerId = reader.id;

    const planWorker = createCampaignPlanWorker(redis, sendQueue, {
      planCampaign: (campaignId, jobId) => dispatch.planCampaign(campaignId, jobId),
      requeueLostPlans: () => campaigns.requeueLostPlans(),
    }, { prefix });
    const sendWorker = createSendWorker(redis, sendQueue, dispatch, 50, { prefix });
    workers = [planWorker, sendWorker];
    await Promise.all([planWorker.waitUntilReady(), sendWorker.waitUntilReady()]);
  });

  afterAll(async () => {
    await Promise.all(workers.map((worker) => worker.close()));
    await Promise.all([planQueue.close(), sendQueue.close()]);
    const keys = await redis.keys(`${prefix}*`);
    if (keys.length > 0) await redis.del(...keys);
    const cleanup = em();
    await cleanup.nativeDelete(NewsletterSendRecord, { campaignId: { $in: mine } });
    await cleanup.nativeDelete(NewsletterCampaign, { id: { $in: mine } });
    await cleanup.nativeDelete(NewsletterSubscriberTag, { tagId });
    await cleanup.nativeDelete(NewsletterSubscriber, { id: readerId });
    await cleanup.nativeDelete(NewsletterTag, { id: tagId });
    await orm.close(true);
    await redis.quit();
  });

  async function draft(on: NewsletterCampaignService = campaigns) {
    const campaign = await on.create({
      name: 'Plan', language: 'en-US', subject: `S-${mine.length}-${run}`, targetType: 'tag', targetTagIds: [tagId],
      content: { root: { props: {} }, content: [{ type: 'transactional_emails.EmailText', props: { id: 't', text: 'Body' } }], zones: {} },
    });
    mine.push(campaign.id);
    return campaign;
  }
  const inMs = (ms: number) => new Date(Date.now() + ms);
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const read = async (id: string) => em().findOneOrFail(NewsletterCampaign, { id });
  const sentOf = (subject: string) => provider.sent.filter((message) => message.subject === subject).length;
  const becomes = (id: string, status: string) =>
    vi.waitFor(async () => expect((await read(id)).status).toBe(status), { timeout: 20_000, interval: 100 });
  /** The queue without its removal: what a job does that stays there. */
  const keepsJobs = (): CampaignPlanJobs => ({ ...jobs, remove: async () => undefined });

  it.each([
    ['its job is taken out of the queue', () => jobs, false],
    ['its job stays and runs', keepsJobs, true],
  ])('sends nothing of a cancelled campaign: %s', async (_name, plans, stays) => {
    const on = service(plans());
    const campaign = await draft(on);
    const scheduled = await on.send(campaign.id, campaign.version, inMs(1_500));
    const jobId = (await read(campaign.id)).dispatchJobId!;
    expect(await jobs.stateOf(jobId)).toBe('pending');
    await on.cancel(campaign.id, scheduled.version);
    expect(await jobs.stateOf(jobId)).toBe(stays ? 'pending' : 'gone');
    await wait(3_000);
    expect(await planQueue.getJobState(jobId)).toBe(stays ? 'completed' : 'unknown');
    expect((await read(campaign.id)).status).toBe('cancelled');
    expect(sentOf(campaign.subject)).toBe(0);
  });

  it('sends a campaign scheduled twice once, at the second time, also when the first job stays', async () => {
    const on = service(keepsJobs());
    const campaign = await draft(on);
    const first = await on.send(campaign.id, campaign.version, inMs(1_000));
    await on.send(campaign.id, first.version, inMs(4_000));
    await wait(2_500);
    expect((await read(campaign.id)).status).toBe('scheduled');
    expect(sentOf(campaign.subject)).toBe(0);
    await becomes(campaign.id, 'sent');
    expect(sentOf(campaign.subject)).toBe(1);
  });

  it('sends a scheduled campaign at once when asked, and not again at its time', async () => {
    const on = service(keepsJobs());
    const campaign = await draft(on);
    const first = await on.send(campaign.id, campaign.version, inMs(2_000));
    await on.send(campaign.id, first.version);
    await becomes(campaign.id, 'sent');
    // The reader counts as somebody who joined the audience after the campaign went out.
    await em().nativeDelete(NewsletterSendRecord, { campaignId: campaign.id });
    await wait(3_000);
    expect(sentOf(campaign.subject)).toBe(1);
  });

  it('sends a campaign scheduled before the upgrade, whose job has a number for an id', async () => {
    const campaign = await draft();
    const job = await planQueue.add('plan', { campaignId: campaign.id }, { delay: 500 });
    await em().nativeUpdate(NewsletterCampaign, { id: campaign.id }, { status: 'scheduled', scheduledAt: inMs(500), dispatchJobId: job.id! });
    await becomes(campaign.id, 'sent');
    expect(sentOf(campaign.subject)).toBe(1);
  });

  it.each([
    ['at its time', () => inMs(1_500), 'scheduled'],
    ['at once', () => undefined, 'sending'],
  ])('sends a campaign whose job never reached the queue, through the repair, %s', async (_name, at, status) => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const on = service({ ...jobs, enqueue: async () => Promise.reject(new Error('the process stopped')) });
    const campaign = await draft(on);
    await on.send(campaign.id, campaign.version, at());
    quiet.mockRestore();
    expect((await read(campaign.id)).status).toBe(status);
    await campaigns.requeueLostPlans();
    await campaigns.requeueLostPlans();
    if (status === 'scheduled') {
      await wait(500);
      expect((await read(campaign.id)).status).toBe('scheduled');
    }
    await becomes(campaign.id, 'sent');
    expect(sentOf(campaign.subject)).toBe(1);
  });

  it('ends a campaign failed whose job was lost more than a day ago, and leaves one alone whose job is only late', async () => {
    const lost = await draft();
    const late = await draft();
    const job = await planQueue.add('plan', { campaignId: late.id }, { delay: 60_000 });
    const twoDaysAgo = inMs(-48 * 3_600_000);
    await em().nativeUpdate(NewsletterCampaign, { id: lost.id }, { status: 'scheduled', scheduledAt: twoDaysAgo, dispatchJobId: '999999' });
    await em().nativeUpdate(NewsletterCampaign, { id: late.id }, { status: 'scheduled', scheduledAt: twoDaysAgo, dispatchJobId: job.id! });
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await campaigns.requeueLostPlans();
    expect(quiet).toHaveBeenCalledWith(expect.stringContaining('too late'), { campaignId: lost.id });
    quiet.mockRestore();
    expect(await read(lost.id)).toMatchObject({ status: 'failed', failureReason: 'too_late' });
    expect(await read(late.id)).toMatchObject({ status: 'scheduled', dispatchJobId: job.id! });
    expect(sentOf(lost.subject)).toBe(0);
  });

  describe('a plan that failed for the last time after it had reserved the recipients', () => {
    async function halfPlanned() {
      const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const add = vi.spyOn(sendQueue, 'add').mockRejectedValue(new Error('the queue takes no job'));
      const campaign = await draft();
      try {
        // One attempt in place of five, which take half a minute.
        const once = service({ ...jobs, enqueue: (id, jobId) => planQueue.add('plan', { campaignId: id }, { jobId, attempts: 1 }) });
        await once.send(campaign.id, campaign.version);
        const jobId = (await read(campaign.id)).dispatchJobId!;
        await vi.waitFor(async () => expect(await jobs.stateOf(jobId)).toBe('failed'), { timeout: 20_000, interval: 100 });
      } finally {
        add.mockRestore();
        quiet.mockRestore();
      }
      expect((await read(campaign.id)).status).toBe('sending');
      expect(await em().count(NewsletterSendRecord, { campaignId: campaign.id, status: 'queued' })).toBe(1);
      return campaign;
    }

    it('is made again, and everybody gets one e-mail', async () => {
      const campaign = await halfPlanned();
      await campaigns.requeueLostPlans();
      await campaigns.requeueLostPlans();
      await becomes(campaign.id, 'sent');
      expect(sentOf(campaign.subject)).toBe(1);
    });

    it('is given up after a day: who still waits is marked failed, and the campaign ends', async () => {
      const campaign = await halfPlanned();
      await em().nativeUpdate(NewsletterCampaign, { id: campaign.id }, { updatedAt: inMs(-25 * 3_600_000) });
      const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      await campaigns.requeueLostPlans();
      quiet.mockRestore();
      expect(await read(campaign.id)).toMatchObject({ status: 'failed', failureReason: 'too_late' });
      const [record] = await em().find(NewsletterSendRecord, { campaignId: campaign.id });
      expect(record).toMatchObject({ status: 'failed', error: expect.stringContaining('within a day') });
      expect(sentOf(campaign.subject)).toBe(0);
    });
  });

  describe('a campaign that was planned', () => {
    /** Planned by a job that is done, so that only its send records and their jobs are left. */
    async function planned(records: ReadonlyArray<{ subscriberId: string; status?: 'sent'; sentAt?: Date; claimedUntil?: Date }>) {
      const campaign = await draft();
      const job = await planQueue.add('plan', { campaignId: randomUUID() });
      await vi.waitFor(async () => expect(await jobs.stateOf(job.id!)).toBe('gone'), { timeout: 20_000 });
      const setup = em();
      const rows = records.map((record) => setup.create(NewsletterSendRecord, { campaignId: campaign.id, status: 'queued', ...record }));
      await setup.flush();
      await em().nativeUpdate(NewsletterCampaign, { id: campaign.id }, { status: 'sending', dispatchJobId: job.id! });
      return { ...campaign, jobId: job.id!, records: rows.map((row) => row.id) };
    }
    const sendJob = (recordId: string) => sendQueue.add('send', { recordId }, { jobId: `send-${recordId}`, delay: 60_000 });

    async function secondReader(use: (id: string, email: string) => Promise<void>) {
      const setup = em();
      const reader = setup.create(NewsletterSubscriber, { email: `plan-second-${randomUUID()}@x.test`, status: 'active' });
      await setup.flush();
      setup.create(NewsletterSubscriberTag, { subscriberId: reader.id, tagId });
      await setup.flush();
      try {
        await use(reader.id, reader.email);
      } finally {
        await em().nativeDelete(NewsletterSendRecord, { subscriberId: reader.id });
        await em().nativeDelete(NewsletterSubscriberTag, { subscriberId: reader.id });
        await em().nativeDelete(NewsletterSubscriber, { id: reader.id });
      }
    }

    it.each([['today', 0], ['more than a day ago', -25]])('is left alone while a job stands for who waits, %s', async (_when, hours) => {
      const campaign = await planned([{ subscriberId: readerId }]);
      await em().nativeUpdate(NewsletterCampaign, { id: campaign.id }, { updatedAt: inMs(hours * 3_600_000) });
      const job = await sendJob(campaign.records[0]!);
      await campaigns.requeueLostPlans();
      expect(await read(campaign.id)).toMatchObject({ status: 'sending', dispatchJobId: campaign.jobId });
      await job.remove();
    });

    it('goes on when its send jobs are lost, and nobody gets a second e-mail', async () => {
      await secondReader(async (second, email) => {
        const campaign = await planned([{ subscriberId: readerId, status: 'sent', sentAt: new Date() }, { subscriberId: second }]);
        await campaigns.requeueLostPlans();
        await campaigns.requeueLostPlans();
        await becomes(campaign.id, 'sent');
        expect(provider.sent.filter((message) => message.subject === campaign.subject).map((message) => message.to)).toEqual([email]);
      });
    });

    it('ends when its send jobs are lost and it is more than a day late', async () => {
      await secondReader(async (second) => {
        const campaign = await planned([{ subscriberId: readerId, status: 'sent', sentAt: new Date() }, { subscriberId: second }]);
        await em().nativeUpdate(NewsletterCampaign, { id: campaign.id }, { updatedAt: inMs(-25 * 3_600_000) });
        const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        await campaigns.requeueLostPlans();
        quiet.mockRestore();
        expect(await read(campaign.id)).toMatchObject({ status: 'partially_failed', failureReason: 'too_late' });
      });
    });

    it('waits for a run that is sending to its last recipient', async () => {
      const campaign = await planned([{ subscriberId: readerId, claimedUntil: inMs(60_000) }]);
      await campaigns.requeueLostPlans();
      expect(await read(campaign.id)).toMatchObject({ status: 'sending', dispatchJobId: campaign.jobId });
    });

    it('ends when the process stopped between its last e-mail and its end', async () => {
      const campaign = await planned([{ subscriberId: readerId, status: 'sent', sentAt: new Date() }]);
      await campaigns.requeueLostPlans();
      expect(await read(campaign.id)).toMatchObject({ status: 'sent' });
      expect(sentOf(campaign.subject)).toBe(0);
    });
  });

  it('looks for lost campaigns on its schedule, installed once', async () => {
    const repair = vi.spyOn(campaigns, 'requeueLostPlans');
    await scheduleCampaignRepair(planQueue);
    await scheduleCampaignRepair(planQueue);
    expect(await planQueue.getJobSchedulers()).toHaveLength(1);
    await vi.waitFor(() => expect(repair).toHaveBeenCalled(), { timeout: 20_000 });
  });
});
