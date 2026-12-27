import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';
import { NewsletterTrackingService } from '../../../../packages/modules/newsletter/src/backend/services/tracking.service.js';
import { NewsletterStatsService } from '../../../../packages/modules/newsletter/src/backend/services/stats.service.js';
import {
  NewsletterCampaign,
  NewsletterEngagementEvent,
  NewsletterSendRecord,
  NewsletterSubscriber,
} from '../../helpers/package-entities.js';

describe('newsletter stats + tracking (US6)', () => {
  let db: TestDb;
  let tracking: NewsletterTrackingService;
  let stats: NewsletterStatsService;

  beforeAll(async () => {
    db = await setupTestDb();
  });
  afterAll(async () => {
    await db.close();
  });
  beforeEach(async () => {
    await db.beginTx();
    // Each call gets an entity manager of its own, as each request does: a row read back from the
    // database holds `undefined` in an empty column, one still in the identity map holds `null`.
    const request = () => db.em().fork({ keepTransactionContext: true });
    tracking = new NewsletterTrackingService(request);
    stats = new NewsletterStatsService(request);
  });
  afterEach(async () => {
    await db.rollbackTx();
  });

  it('aggregates sent/failed/opened/clicked + per-link clicks', async () => {
    const em = db.em();
    const campaign = em.create(NewsletterCampaign, {
      name: 'C',
      subject: 'S',
      content: {},
      language: 'en-US',
      targetType: 'all',
    });
    const subs = ['a', 'b', 'c'].map((n) => em.create(NewsletterSubscriber, { email: `${n}@x.test`, status: 'active' }));
    await em.flush();
    const r1 = em.create(NewsletterSendRecord, { campaignId: campaign.id, subscriberId: subs[0]!.id, status: 'sent' });
    em.create(NewsletterSendRecord, { campaignId: campaign.id, subscriberId: subs[1]!.id, status: 'sent' });
    em.create(NewsletterSendRecord, { campaignId: campaign.id, subscriberId: subs[2]!.id, status: 'failed' });
    await em.flush();

    // Record an open + two clicks (one link) for record 1.
    await tracking.recordOpen(r1.id);
    await tracking.recordClick(r1.id, 'cta', 'https://shop.test/deal');
    await tracking.recordClick(r1.id, 'cta', 'https://shop.test/deal');

    const s = await stats.campaignStats(campaign.id);
    expect(s.sent).toBe(2);
    expect(s.failed).toBe(1);
    expect(s.opened).toBe(1);
    expect(s.clicked).toBe(1);
    expect(s.openRate).toBe(0.5); // 1 open / 2 sent
    expect(s.perLinkClicks).toEqual([{ url: 'https://shop.test/deal', clicks: 2 }]);

    db.em().clear();
    const rec = await db.em().findOneOrFail(NewsletterSendRecord, { id: r1.id });
    expect(rec.openedAt).toBeInstanceOf(Date);
    expect(rec.clickCount).toBe(2);
  });

  /** A campaign with one send record per status, in that order. */
  async function campaignWith(statuses: ReadonlyArray<'sent' | 'failed' | 'bounced' | 'complained'>) {
    const em = db.em().fork({ keepTransactionContext: true });
    const campaign = em.create(NewsletterCampaign, {
      name: 'C',
      subject: 'S',
      content: {},
      language: 'en-US',
      targetType: 'all',
    });
    const subscribers = statuses.map((_, n) =>
      em.create(NewsletterSubscriber, { email: `r${n}@x.test`, status: 'active' }),
    );
    await em.flush();
    const records = statuses.map((status, n) =>
      em.create(NewsletterSendRecord, { campaignId: campaign.id, subscriberId: subscribers[n]!.id, status }),
    );
    await em.flush();
    return { campaignId: campaign.id, recordIds: records.map((record) => record.id) };
  }
  const readRecord = (id: string) =>
    db.em().fork({ keepTransactionContext: true }).findOneOrFail(NewsletterSendRecord, { id });

  it('counts no open for a campaign nobody opened', async () => {
    const { campaignId } = await campaignWith(['sent', 'sent', 'failed']);

    expect(await stats.campaignStats(campaignId)).toEqual({
      sent: 2,
      delivered: 2,
      skipped: 0,
      failed: 1,
      opened: 0,
      clicked: 0,
      openRate: 0,
      clickRate: 0,
      perLinkClicks: [],
    });
  });

  it('stores the time of the first open and keeps it', async () => {
    const { recordIds } = await campaignWith(['sent']);

    await tracking.recordOpen(recordIds[0]!);
    const first = (await readRecord(recordIds[0]!)).openedAt;
    expect(first).toBeInstanceOf(Date);

    await new Promise((done) => setTimeout(done, 5));
    await tracking.recordOpen(recordIds[0]!);
    await tracking.recordClick(recordIds[0]!, null, 'https://shop.test/deal');
    expect((await readRecord(recordIds[0]!)).openedAt).toEqual(first);
  });

  it('counts a click without an open as an open', async () => {
    const { campaignId, recordIds } = await campaignWith(['sent', 'sent']);

    await tracking.recordClick(recordIds[0]!, null, 'https://shop.test/deal');

    expect((await readRecord(recordIds[0]!)).openedAt).toBeInstanceOf(Date);
    expect(await stats.campaignStats(campaignId)).toMatchObject({ opened: 1, clicked: 1, openRate: 0.5, clickRate: 0.5 });
  });

  it('counts the opens of an older campaign from its events, each recipient once', async () => {
    const { campaignId, recordIds } = await campaignWith(['sent', 'sent', 'sent', 'sent']);
    const em = db.em().fork({ keepTransactionContext: true });
    // As the module stored them before the fix: events, and an empty `opened_at`.
    em.create(NewsletterEngagementEvent, { sendRecordId: recordIds[0]!, type: 'open' });
    em.create(NewsletterEngagementEvent, { sendRecordId: recordIds[0]!, type: 'open' });
    em.create(NewsletterEngagementEvent, { sendRecordId: recordIds[1]!, type: 'click', url: 'https://shop.test/a' });
    await em.flush();
    expect((await readRecord(recordIds[0]!)).openedAt ?? null).toBeNull();

    expect(await stats.campaignStats(campaignId)).toMatchObject({ sent: 4, opened: 2, openRate: 0.5 });
  });

  it('never answers a rate above 100 %: only sent e-mails count as opened or clicked', async () => {
    const { campaignId, recordIds } = await campaignWith(['sent', 'bounced', 'complained', 'failed']);

    for (const id of recordIds) await tracking.recordClick(id, null, 'https://shop.test/deal');

    expect(await stats.campaignStats(campaignId)).toMatchObject({
      sent: 1,
      failed: 3,
      opened: 1,
      clicked: 1,
      openRate: 1,
      clickRate: 1,
    });
  });

  it('counts only the campaign it was asked for, and nothing for an unknown or malformed id', async () => {
    const one = await campaignWith(['sent']);
    const em = db.em().fork({ keepTransactionContext: true });
    const other = em.create(NewsletterCampaign, { name: 'D', subject: 'S', content: {}, language: 'en-US', targetType: 'all' });
    await em.flush();
    await tracking.recordClick(one.recordIds[0]!, null, 'https://shop.test/deal');

    const nothing = { sent: 0, failed: 0, opened: 0, clicked: 0, openRate: 0, clickRate: 0, perLinkClicks: [] };
    expect(await stats.campaignStats(other.id)).toMatchObject(nothing);
    expect(await stats.campaignStats('not-a-uuid')).toMatchObject(nothing);
  });

  it('lists the links by their clicks', async () => {
    const { campaignId, recordIds } = await campaignWith(['sent', 'sent']);
    await tracking.recordClick(recordIds[0]!, null, 'https://shop.test/a');
    await tracking.recordClick(recordIds[0]!, null, 'https://shop.test/b');
    await tracking.recordClick(recordIds[1]!, null, 'https://shop.test/b');

    expect((await stats.campaignStats(campaignId)).perLinkClicks).toEqual([
      { url: 'https://shop.test/b', clicks: 2 },
      { url: 'https://shop.test/a', clicks: 1 },
    ]);
  });
});
