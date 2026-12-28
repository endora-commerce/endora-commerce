// `dist`, not `src`: `NewsletterSubscriber` is a `@TransitivelyScoped` parent since feature 196
// (`NewsletterSubscriberConsent` names it), and the platform resolves a tenant chain by class
// name, so a second copy of the class loaded from source is refused at ORM init. The services
// below are the module instance the composed platform already holds (`check:singleton-identity`).
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Redis } from 'ioredis';
import { MikroORM, type EntityManager } from '@mikro-orm/postgresql';
import mikroOrmConfig from '../../../src/db/mikro-orm.config.js';
import { NewsletterTokenHelper } from '../../../../packages/modules/newsletter/dist/backend/services/token.helper.js';
import { NewsletterOptInService } from '../../../../packages/modules/newsletter/dist/backend/services/opt-in.service.js';
import { NewsletterAudienceResolver } from '../../../../packages/modules/newsletter/dist/backend/services/audience-resolver.js';
import { NewsletterContentService } from '../../../../packages/modules/newsletter/dist/backend/services/content.service.js';
import { NewsletterCampaignDispatchService } from '../../../../packages/modules/newsletter/dist/backend/services/campaign-dispatch.service.js';
import { InMemoryNewsletterProvider } from '../../../../packages/modules/newsletter/dist/backend/services/provider/console-provider.js';
import { createAutomationStepQueue, createAutomationStepWorker, createSendQueue, createSendWorker, queueSend } from '../../../../packages/modules/newsletter/dist/backend/services/queues/newsletter-queues.js';
import type { SettingsService } from '../../../src/kernel/settings/settings.service.js';
import { NewsletterCampaign, NewsletterSendRecord, NewsletterSubscriber } from '../../helpers/package-entities.js';

/**
 * Real Redis/BullMQ runtime proof (feature 048, Principle X): a `newsletter.send`
 * job flows queue → worker → provider, and the claimed send record transitions
 * to `sent`. Uses a unique queue prefix and committed rows (the worker runs in
 * its own context), cleaning both up afterwards.
 */
const prefix = `test-nl-${Date.now()}`;

describe('newsletter send worker runtime (Principle X)', () => {
  let orm: MikroORM;
  let redis: Redis;
  const provider = new InMemoryNewsletterProvider();
  const ids = { campaign: '', subscriber: '', record: '' };

  beforeAll(async () => {
    orm = await MikroORM.init(await mikroOrmConfig());
    redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379', {
      maxRetriesPerRequest: null,
    });

    const em = orm.em.fork() as EntityManager;
    const campaign = em.create(NewsletterCampaign, {
      name: 'RT',
      subject: 'Hi {{var subscriber.email}}',
      content: { root: { props: {} }, content: [{ type: 'transactional_emails.EmailText', props: { id: 't', text: 'Body' } }], zones: {} },
      language: 'en-US',
      targetType: 'all',
    });
    const subscriber = em.create(NewsletterSubscriber, { email: 'rt@x.test', status: 'active' });
    await em.flush();
    const record = em.create(NewsletterSendRecord, {
      campaignId: campaign.id,
      subscriberId: subscriber.id,
      status: 'queued',
    });
    await em.flush();
    ids.campaign = campaign.id;
    ids.subscriber = subscriber.id;
    ids.record = record.id;
  });

  afterAll(async () => {
    const em = orm.em.fork() as EntityManager;
    await em.nativeDelete(NewsletterSendRecord, { id: ids.record });
    await em.nativeDelete(NewsletterCampaign, { id: ids.campaign });
    await em.nativeDelete(NewsletterSubscriber, { id: ids.subscriber });
    await orm.close(true);
    await redis.quit();
  });

  it('processes a send job and marks the record sent', async () => {
    const optIn = new NewsletterOptInService({} as unknown as SettingsService, new NewsletterTokenHelper('s'));
    const dispatch = new NewsletterCampaignDispatchService({
      emFactory: () => orm.em.fork() as EntityManager,
      audience: new NewsletterAudienceResolver(() => orm.em.fork() as EntityManager, async () => null),
      content: new NewsletterContentService(),
      optIn,
      links: { confirm: (t) => `c?${t}`, unsubscribe: (t) => `u?${t}` },
      resolveProvider: async () => provider,
      resolveSender: async () => ({ fromEmail: 'n@s.test', fromName: '' }),
    });

    const queue = createSendQueue(redis, { prefix });
    const worker = createSendWorker(
      redis,
      queue,
      dispatch,
      50,
      { prefix },
    );
    await worker.waitUntilReady();

    try {
      await queue.add('send', { recordId: ids.record });

      // Poll until the record is sent (or time out).
      let sent = false;
      for (let i = 0; i < 80 && !sent; i += 1) {
        await new Promise((r) => setTimeout(r, 100));
        const em = orm.em.fork() as EntityManager;
        const rec = await em.findOne(NewsletterSendRecord, { id: ids.record });
        sent = rec?.status === 'sent';
      }

      expect(sent).toBe(true);
      expect(provider.sent.some((m) => m.to === 'rt@x.test')).toBe(true);
    } finally {
      await worker.close();
      await queue.obliterate({ force: true }).catch(() => undefined);
      await queue.close();
    }
  });

  const counts = ['waiting', 'delayed', 'active', 'completed', 'failed'] as const;
  const empty = { waiting: 0, delayed: 0, active: 0, completed: 0, failed: 0 };
  /** A queue of its own, with a worker whose sends are `sends`. */
  async function withWorker(
    name: string,
    sends: Parameters<typeof createSendWorker>[2],
    run: (queue: ReturnType<typeof createSendQueue>) => Promise<void>,
  ): Promise<void> {
    const own = { prefix: `${prefix}-${name}` };
    const queue = createSendQueue(redis, own);
    const worker = createSendWorker(redis, queue, sends, 50, own);
    try {
      await run(queue);
    } finally {
      await worker.close();
      await queue.obliterate({ force: true }).catch(() => undefined);
      await queue.close();
    }
  }

  it('has one job for a record, and room for the next when it is done (issue #3471)', async () => {
    const own = { prefix: `${prefix}-jobs` };
    const queue = createSendQueue(redis, own);
    const data = { recordId: ids.record, campaignId: ids.campaign };
    try {
      await queueSend(queue, data);
      await queueSend(queue, data);
      expect(await queue.getJobCounts('waiting')).toMatchObject({ waiting: 1 });
      const worker = createSendWorker(redis, queue, { sendRecord: async () => 'sent', giveUp: async () => 'failed' }, 50, own);
      await vi.waitFor(async () => expect(await queue.getJobCounts(...counts)).toMatchObject(empty), 5_000).finally(() => worker.close());
      await queueSend(queue, data);
      expect(await queue.getJobCounts('waiting')).toMatchObject({ waiting: 1 });
    } finally {
      await queue.obliterate({ force: true }).catch(() => undefined);
      await queue.close();
    }
  });

  it('comes back until the record is free, also when a later job comes too early (issue #3471)', async () => {
    const outcomes = [{ retryInMs: 20 }, { retryInMs: 20 }, { retryInMs: 20 }, 'sent' as const];
    const sendRecord = vi.fn(async () => outcomes.shift()!);
    await withWorker('early', { sendRecord, giveUp: async () => 'failed' }, async (queue) => {
      await queueSend(queue, { recordId: ids.record, campaignId: ids.campaign });
      await vi.waitFor(() => expect(sendRecord).toHaveBeenCalledTimes(4), 10_000);
      await vi.waitFor(async () => expect(await queue.getJobCounts(...counts)).toMatchObject(empty), 5_000);
    });
  });

  it('gives a record up only after the last attempt (issue #3471)', async () => {
    const sendRecord = vi.fn(async () => {
      throw new Error('settings unreachable');
    });
    const giveUp = vi.fn(async () => 'failed' as const);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await withWorker('last', { sendRecord, giveUp }, async (queue) => {
        await queue.add('send', { recordId: ids.record, campaignId: ids.campaign }, { attempts: 2, backoff: { type: 'fixed', delay: 300 }, removeOnFail: true });
        await vi.waitFor(() => expect(sendRecord).toHaveBeenCalledTimes(1), 5_000);
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(giveUp).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(giveUp).toHaveBeenCalledTimes(1), 5_000);
        expect(sendRecord).toHaveBeenCalledTimes(2);
        expect(giveUp).toHaveBeenCalledWith(ids.record, ids.campaign, 'settings unreachable');
        await vi.waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringContaining('gave up'), { recordId: ids.record, campaignId: ids.campaign }));
      });
    } finally {
      error.mockRestore();
    }
  });

  it('gives an automation step up only after the last attempt (issue #3501)', async () => {
    const own = { prefix: `${prefix}-step` };
    const processStep = vi.fn(async () => {
      throw new Error('settings unreachable');
    });
    const giveUpStep = vi.fn(async () => null);
    const queue = createAutomationStepQueue(redis, own);
    const worker = createAutomationStepWorker(redis, { processStep, giveUpStep }, 50, own);
    try {
      await queue.add('step', { runId: ids.record, stepIndex: 2 }, { attempts: 2, backoff: { type: 'fixed', delay: 50 } });
      await vi.waitFor(() => expect(giveUpStep).toHaveBeenCalledTimes(1), 5_000);
      expect(processStep).toHaveBeenCalledTimes(2);
      expect(giveUpStep).toHaveBeenCalledWith(ids.record, 2, 'settings unreachable');
    } finally {
      await worker.close();
      await queue.obliterate({ force: true }).catch(() => undefined);
      await queue.close();
    }
  });
});
