import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { EarlyRunService } from '../../../../packages/modules/product_feeds/src/backend/services/early-run.service.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { FeedRun, ProductFeed } from '../../helpers/package-entities.js';
import { seedFeedPrices, setChannelStorefrontUrl } from '../../helpers/seed-product-feeds.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #439 — a feed is generated before its schedule when a product in its
 * channel starts or stops being sellable: from the product's write, over the
 * mark on the feed's row, to the run the five-minute tick starts.
 */

const ADMIN = { cookies: { b2b_session: 'stub-admin-session' } };

describe('early feed runs [integration]', () => {
  let h: BackendServerHandle;
  let templateId: string;
  let channelId: string;
  let defaultChannelId: string;
  let productId: string;
  let jobs: Array<{ productFeedId: string; feedRunId: string }>;

  beforeAll(async () => {
    h = await setupBackendServer();
    await setChannelStorefrontUrl(h, 'pl_retail');
    channelId = (await h.em().findOneOrFail(SalesChannel, { code: 'pl_retail' })).id;
    defaultChannelId = (await h.em().findOneOrFail(SalesChannel, { systemDefault: true })).id;
    await seedFeedPrices(h.em(), { code: 'feed_early_run_list' });
    const templates = await h.app.inject({ method: 'GET', url: '/api/v1/admin/feed-templates', ...ADMIN });
    templateId = (templates.json() as { data: Array<{ id: string; systemCode: string | null }> }).data.find(
      (t) => t.systemCode === 'google_merchant_v1',
    )!.id;
    const [row] = await sql<{ id: string }>(
      `select p."id" from "products" p join "sales_channel_products" c on c."product_id" = p."id"
        where c."sales_channel_id" = ? and p."deleted_at" is null and p."archived_at" is null limit 1`,
      [channelId],
    );
    productId = row!.id;
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  beforeEach(async () => {
    jobs = [];
    await h.productFeeds.changeMarker.close();
    await sql(`update "product_feeds" set "enabled" = false`);
  });

  async function sql<T>(statement: string, params: unknown[] = []): Promise<T[]> {
    return (await h.em().getConnection().execute(statement, params, 'all')) as T[];
  }

  async function createFeed(over: Record<string, unknown> = {}): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/product-feeds',
      ...ADMIN,
      payload: {
        name: 'Early',
        slug: `early-${randomUUID().slice(0, 8)}`,
        feedTemplateId: templateId,
        salesChannelId: channelId,
        languageCode: 'en-US',
        currencyCode: 'PLN',
        pricePresentation: 'net',
        earlyRunOnChange: true,
        ...over,
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { feed: { id: string } } }).data.feed.id;
  }

  const feedOf = async (id: string) => h.orm.em.fork().findOneOrFail(ProductFeed, { id });
  const runsOf = async (id: string) => h.orm.em.fork().find(FeedRun, { productFeedId: id }, { orderBy: { createdAt: 'asc' } });

  /** Writes what the marker gathered, after the events had time to arrive. */
  async function isMarked(feedId: string): Promise<boolean> {
    await h.productFeeds.changeMarker.close();
    return ((await feedOf(feedId)).changeWaitingSince ?? null) !== null;
  }
  const settled = () => new Promise((resolve) => setTimeout(resolve, 300));

  async function patchProduct(payload: Record<string, unknown>): Promise<void> {
    const res = await h.app.inject({ method: 'PATCH', url: `/api/v1/admin/catalog/products/${productId}`, ...ADMIN, payload });
    expect(res.statusCode, res.body).toBe(200);
  }

  /** A change recorded `minutes` ago, with none after it. */
  const changed = (feedId: string, minutes = 6) =>
    sql(
      `update "product_feeds" set "change_waiting_since" = now() - make_interval(mins => ?),
              "change_last_at" = now() - make_interval(mins => ?) where "id" = ?`,
      [minutes, minutes, feedId],
    );

  const service = (enqueueRun = async (job: { productFeedId: string; feedRunId: string }) => void jobs.push(job)) =>
    new EarlyRunService({ emFactory: () => h.orm.em.fork(), enqueueRun });

  const generate = (job: { productFeedId: string; feedRunId: string }) =>
    h.productFeeds.generation.generateNow(job.productFeedId, { trigger: 'manual', runId: job.feedRunId });

  describe('what marks a feed', () => {
    it('a product switched off and on again, but not a change of its name', async () => {
      const feedId = await createFeed();
      await patchProduct({ name: `Renamed ${randomUUID().slice(0, 6)}` });
      await settled();
      expect(await isMarked(feedId)).toBe(false);

      await patchProduct({ status: 'inactive' });
      await expect.poll(() => isMarked(feedId)).toBe(true);
      await sql(`update "product_feeds" set "change_waiting_since" = null where "id" = ?`, [feedId]);
      await patchProduct({ status: 'active' });
      await expect.poll(() => isMarked(feedId)).toBe(true);
    });

    it('a product taken off a channel, on that channel alone', async () => {
      const here = await createFeed();
      const elsewhere = await createFeed({ salesChannelId: defaultChannelId });
      h.eventBus.emit('sales_channels.membership_changed', {
        eventId: randomUUID(),
        occurredAt: new Date().toISOString(),
        channelId,
        entityType: 'product',
        entityId: productId,
        op: 'remove',
      } as never);
      await expect.poll(() => isMarked(here)).toBe(true);
      expect(await isMarked(elsewhere)).toBe(false);
    });

    it('not a feed without the switch, nor a disabled one', async () => {
      const without = await createFeed({ earlyRunOnChange: false });
      const disabled = await createFeed({ enabled: false });
      await h.productFeeds.changeMarker.mark('every-channel');
      expect(await isMarked(without)).toBe(false);
      expect(await isMarked(disabled)).toBe(false);
    });

    it('nothing while the module is off', async () => {
      const feedId = await createFeed();
      await withModuleOff('product_feeds', 'deactivated', async () => {
        await patchProduct({ status: 'inactive' });
        await settled();
        expect(await isMarked(feedId)).toBe(false);
      });
      await patchProduct({ status: 'active' });
    });
  });

  describe('what starts a run', () => {
    it('starts one, shown as early, once five minutes are quiet', async () => {
      const feedId = await createFeed();
      await changed(feedId, 4);
      expect(await h.productFeeds.earlyRuns.hasDueFeeds()).toBe(false);
      expect(await service().startDue()).toBe(0);

      await changed(feedId, 6);
      expect(await h.productFeeds.earlyRuns.hasDueFeeds()).toBe(true);
      expect(await service().startDue()).toBe(1);
      expect(jobs).toHaveLength(1);

      const run = await generate(jobs[0]!);
      expect(run.trigger).toBe('early');
      expect(run.status).toMatch(/^completed/);
      const feed = await feedOf(feedId);
      expect(feed.changeWaitingSince ?? null).toBeNull();
      expect(feed.changeLastAt ?? null).toBeNull();
    });

    it('one run for 10,000 changed products', async () => {
      const feedId = await createFeed();
      for (let i = 0; i < 10_000; i += 1) await h.productFeeds.changeMarker.mark('every-channel');
      expect(await isMarked(feedId)).toBe(true);
      await changed(feedId);
      await service().startDue();
      await generate(jobs[0]!);
      await service().startDue();
      expect(await runsOf(feedId)).toHaveLength(1);
    });

    it('a change during a run leads to a second one, an hour after the first at the earliest', async () => {
      const feedId = await createFeed();
      await changed(feedId);
      await service().startDue();
      expect((await h.productFeeds.runs.claim(feedId, jobs[0]!.feedRunId)).acquired).toBe(true);
      await h.productFeeds.changeMarker.mark('every-channel');
      expect(await isMarked(feedId)).toBe(true);

      const counters = { consideredCount: 1, emittedCount: 1, skippedCount: 0, warningCount: 0, issueOverflow: false };
      await changed(feedId);
      expect(await service().startDue()).toBe(0); // still running
      await h.productFeeds.runs.finish({
        feedId,
        runId: jobs[0]!.feedRunId,
        status: 'completed',
        counters,
        startedAtMs: Date.now(),
      });
      expect(await isMarked(feedId)).toBe(true);
      expect(await service().startDue()).toBe(0); // the hour is not over

      await sql(`update "product_feeds" set "early_run_started_at" = now() - interval '61 minutes' where "id" = ?`, [feedId]);
      expect(await service().startDue()).toBe(1);
      expect((await runsOf(feedId)).map((run) => run.trigger)).toEqual(['early', 'early']);
    });

    it('two processes do not start two runs', async () => {
      const feedId = await createFeed();
      await changed(feedId);
      const started = await Promise.all([service(), service(), service()].map((s) => s.startDue()));
      expect(started.reduce((a, b) => a + b, 0)).toBe(1);
      expect(jobs).toHaveLength(1);
      expect(await runsOf(feedId)).toHaveLength(1);
    });

    it('not a disabled feed, nor one whose switch is off, and forgets what waited for it', async () => {
      const feedId = await createFeed();
      for (const off of [{ enabled: false }, { earlyRunOnChange: false }]) {
        await changed(feedId);
        const res = await h.app.inject({ method: 'PATCH', url: `/api/v1/admin/product-feeds/${feedId}`, ...ADMIN, payload: off });
        expect(res.statusCode, res.body).toBe(200);
        expect(await service().startDue()).toBe(0);
        expect((await feedOf(feedId)).changeWaitingSince ?? null).toBeNull();
        await sql(`update "product_feeds" set "enabled" = true, "early_run_on_change" = true where "id" = ?`, [feedId]);
      }
    });

    it('not when the schedule is due within thirty minutes', async () => {
      const soon = new Date(Date.now() + 15 * 60_000);
      const feedId = await createFeed({ schedule: { cron: `${soon.getUTCMinutes()} ${soon.getUTCHours()} * * *`, timezone: 'UTC' } });
      await changed(feedId);
      expect(await service().startDue()).toBe(0);
      const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/product-feeds/${feedId}`, ...ADMIN });
      const feed = (res.json() as { data: { nextRunAt: string; waitingChange: Record<string, unknown> } }).data;
      expect(feed.waitingChange).toMatchObject({ by: 'scheduled', runsAt: feed.nextRunAt });
    });

    it('a start that does not reach the queue leaves no run and is tried again', async () => {
      const feedId = await createFeed();
      await changed(feedId);
      const failing = service(async () => {
        throw new Error('Redis is gone');
      });
      expect(await failing.startDue()).toBe(0);
      expect(await runsOf(feedId)).toHaveLength(0);
      expect((await feedOf(feedId)).earlyRunStartedAt ?? null).toBeNull();
      expect(await service().startDue()).toBe(1);
    });
  });
});
