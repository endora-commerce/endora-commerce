// `dist`, not `src`: `NewsletterSubscriber` is a `@TransitivelyScoped` parent since feature 196
// (`NewsletterSubscriberConsent` names it), and the platform resolves a tenant chain by class
// name, so a second copy of the class loaded from source is refused at ORM init. The services
// below are the module instance the composed platform already holds (`check:singleton-identity`).
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';
import { NewsletterTokenHelper } from '../../../../packages/modules/newsletter/dist/backend/services/token.helper.js';
import { defaultFooterTree } from '@endora-commerce/email-components/defaults/default-footer';
import { NewsletterOptInService } from '../../../../packages/modules/newsletter/dist/backend/services/opt-in.service.js';
import { NewsletterAudienceResolver } from '../../../../packages/modules/newsletter/dist/backend/services/audience-resolver.js';
import { NewsletterContentService } from '../../../../packages/modules/newsletter/dist/backend/services/content.service.js';
import { NewsletterCampaignDispatchService } from '../../../../packages/modules/newsletter/dist/backend/services/campaign-dispatch.service.js';
import {
  newsletterTrackingLinks,
  type EngagementTrackingSwitches,
} from '../../../../packages/modules/newsletter/dist/backend/services/engagement-tracking.js';
import { NewsletterStatsService } from '../../../../packages/modules/newsletter/dist/backend/services/stats.service.js';
import { NewsletterTrackingService } from '../../../../packages/modules/newsletter/dist/backend/services/tracking.service.js';
import { InMemoryNewsletterProvider } from '../../../../packages/modules/newsletter/dist/backend/services/provider/console-provider.js';
import type { SettingsService } from '../../../src/kernel/settings/settings.service.js';
import { NewsletterCampaign, NewsletterSendRecord, NewsletterSubscriber, NewsletterSubscriberTag, NewsletterSuppression, NewsletterTag } from '../../helpers/package-entities.js';

function textTree(text: string): Record<string, unknown> {
  return { root: { props: {} }, content: [{ type: 'transactional_emails.EmailText', props: { id: 't', text } }], zones: {} };
}

const DEAL = 'https://shop.test/deal';
const API = 'https://api.shop.test';

function buttonTree(href: string): Record<string, unknown> {
  return {
    root: { props: {} },
    content: [
      { type: 'transactional_emails.EmailButton', props: { id: 'b', label: 'Deal', href } },
      { type: 'transactional_emails.EmailFooterLegal', props: { id: 'f' } },
    ],
    zones: {},
  };
}

describe('newsletter campaign dispatch (US2)', () => {
  let db: TestDb;
  let provider: InMemoryNewsletterProvider;
  let service: NewsletterCampaignDispatchService;
  let tokens: NewsletterTokenHelper;
  let switches: EngagementTrackingSwitches;
  let switchChannels: Array<string | null>;

  beforeAll(async () => {
    db = await setupTestDb();
  });
  afterAll(async () => {
    await db.close();
  });
  beforeEach(async () => {
    await db.beginTx();
    provider = new InMemoryNewsletterProvider();
    tokens = new NewsletterTokenHelper('test-secret');
    switches = { opens: true, clicks: true };
    switchChannels = [];
    const optIn = new NewsletterOptInService({} as unknown as SettingsService, tokens);
    service = new NewsletterCampaignDispatchService({
      emFactory: () => db.em(),
      audience: new NewsletterAudienceResolver(() => db.em(), async () => null),
      content: new NewsletterContentService(),
      optIn,
      links: {
        confirm: (t) => `${API}/api/v1/newsletter/confirm?token=${t}`,
        unsubscribe: (t) => `${API}/api/v1/newsletter/unsubscribe?token=${t}`,
      },
      resolveProvider: async () => provider,
      resolveSender: async () => ({ fromEmail: 'news@shop.test', fromName: 'Shop' }),
      tracking: {
        tokens,
        links: newsletterTrackingLinks(API),
        resolveSwitches: async (channelId) => {
          switchChannels.push(channelId);
          return switches;
        },
      },
    });
  });
  afterEach(async () => {
    await db.rollbackTx();
  });

  it('delivers exactly once to active tagged non-suppressed subscribers and excludes the rest', async () => {
    const em = db.em();
    const tag = em.create(NewsletterTag, { code: 'promo', name: 'Promo' });

    // Eligible: active + tagged + not suppressed.
    const a = em.create(NewsletterSubscriber, { email: 'a@x.test', status: 'active' });
    const b = em.create(NewsletterSubscriber, { email: 'b@x.test', status: 'active' });
    // Excluded: active + tagged but suppressed.
    const c = em.create(NewsletterSubscriber, { email: 'c@x.test', status: 'active' });
    // Excluded: pending + tagged.
    const d = em.create(NewsletterSubscriber, { email: 'd@x.test', status: 'pending' });
    // Excluded: active but untagged.
    const e = em.create(NewsletterSubscriber, { email: 'e@x.test', status: 'active' });
    await em.flush();

    for (const s of [a, b, c, d]) em.create(NewsletterSubscriberTag, { subscriberId: s.id, tagId: tag.id });
    em.create(NewsletterSuppression, { email: 'c@x.test', reason: 'complaint' });
    void e;

    const campaign = em.create(NewsletterCampaign, {
      status: 'sending',
      name: 'Promo blast',
      subject: 'Hi {{var subscriber.email}}',
      content: textTree('Deals inside'),
      language: 'en-US',
      targetType: 'tag',
      targetTagIds: [tag.id],
    });
    await em.flush();

    const res = await service.dispatchCampaign(campaign.id);

    expect(res.claimed).toBe(2);
    expect(res.sent).toBe(2);
    const recipients = provider.sent.map((m) => m.to).sort();
    expect(recipients).toEqual(['a@x.test', 'b@x.test']);
    // Subject variable resolved per recipient.
    expect(provider.sent.every((m) => m.subject.startsWith('Hi '))).toBe(true);
    // Its unsubscribe link carries the language of the campaign (issue #3179).
    const token = /unsubscribe\?token=([^>&\s]+)/.exec(provider.sent[0]!.headers!['List-Unsubscribe']!)![1]!;
    expect(tokens.verify(token, 'unsubscribe')).toMatchObject({ language: 'en-US' });
    // Every message carries a List-Unsubscribe header.
    expect(provider.sent.every((m) => m.headers?.['List-Unsubscribe'])).toBe(true);
    // And the one a mail program shows its own button for (RFC 8058, issue #3175).
    expect(provider.sent.every((m) => m.headers?.['List-Unsubscribe-Post'] === 'List-Unsubscribe=One-Click')).toBe(true);
  });

  describe('which campaign a plan job may send (issue #3545)', () => {
    /** A campaign to one new subscriber, as it was left by what happened to it. */
    async function campaignWith(state: { status: 'draft' | 'scheduled' | 'cancelled' | 'sent' | 'partially_failed' | 'failed'; dispatchJobId: string | null }) {
      const em = db.em();
      const tag = em.create(NewsletterTag, { code: 'plan-job', name: 'Plan job' });
      const reader = em.create(NewsletterSubscriber, { email: 'plan-job@x.test', status: 'active' });
      await em.flush();
      em.create(NewsletterSubscriberTag, { subscriberId: reader.id, tagId: tag.id });
      const campaign = em.create(NewsletterCampaign, {
        name: 'C', subject: 'S', content: textTree('B'), language: 'en-US', targetType: 'tag', targetTagIds: [tag.id], ...state,
      });
      await em.flush();
      return campaign.id;
    }

    it.each(['draft', 'cancelled', 'sent', 'partially_failed', 'failed'] as const)('none that is %s, and its status stays', async (status) => {
      const id = await campaignWith({ status, dispatchJobId: 'job-1' });
      expect(await service.planCampaign(id, 'job-1')).toEqual([]);
      expect(await db.em().count(NewsletterSendRecord, { campaignId: id })).toBe(0);
      expect(await statusOf(id)).toBe(status);
    });

    it('only the job the campaign names', async () => {
      const id = await campaignWith({ status: 'scheduled', dispatchJobId: 'second' });
      expect(await service.planCampaign(id, 'first')).toEqual([]);
      expect(await statusOf(id)).toBe('scheduled');
      expect(await service.planCampaign(id, 'second')).toHaveLength(1);
      expect(await statusOf(id)).toBe('sending');
    });

    it('any job where the campaign names none', async () => {
      const id = await campaignWith({ status: 'scheduled', dispatchJobId: null });
      expect(await service.planCampaign(id, '17')).toHaveLength(1);
    });

    it('the same job again while the campaign is being sent, which finishes an interrupted plan', async () => {
      const id = await campaignWith({ status: 'scheduled', dispatchJobId: 'job-1' });
      const records = await service.planCampaign(id, 'job-1');
      expect(await service.planCampaign(id, 'job-1')).toEqual(records);
      expect(await service.sendRecord(records[0]!, id)).toBe('sent');
      expect(await service.planCampaign(id, 'job-1')).toEqual([]);
      expect(await statusOf(id)).toBe('sent');
    });
  });

  /** A campaign to `emails`, planned: every recipient is queued and nobody has been sent anything. */
  async function planned(emails: string[]) {
    const em = db.em();
    const tag = em.create(NewsletterTag, { code: 'recheck', name: 'Recheck' });
    const subscribers = emails.map((email) => em.create(NewsletterSubscriber, { email, status: 'active' }));
    await em.flush();
    for (const s of subscribers) em.create(NewsletterSubscriberTag, { subscriberId: s.id, tagId: tag.id });
    const campaign = em.create(NewsletterCampaign, {
      status: 'sending',
      name: 'Recheck', subject: 'Hi', content: textTree('Deals'), language: 'en-US', targetType: 'tag', targetTagIds: [tag.id],
    });
    await em.flush();
    const recordIds = await service.planCampaign(campaign.id);
    expect(recordIds).toHaveLength(emails.length);
    return { subscribers, recordIds, campaignId: campaign.id };
  }
  const statusOf = async (campaignId: string) =>
    (await db.em().findOneOrFail(NewsletterCampaign, { id: campaignId }, { refresh: true })).status;

  it('sends nothing to a subscriber who left while the campaign waited, and counts it as skipped (issue #3436)', async () => {
    const { subscribers, recordIds, campaignId } = await planned(['stay@x.test', 'left@x.test', 'bounced@x.test', 'gone@x.test']);
    const em = db.em();
    await em.nativeUpdate(NewsletterSubscriber, { id: subscribers[1]!.id }, { status: 'unsubscribed' });
    em.create(NewsletterSuppression, { email: 'bounced@x.test', reason: 'bounce' });
    await em.flush();
    // Its record goes with it.
    await em.nativeDelete(NewsletterSubscriberTag, { subscriberId: subscribers[3]!.id });
    await em.nativeDelete(NewsletterSubscriber, { id: subscribers[3]!.id });

    const outcomes: unknown[] = [];
    for (const id of recordIds.slice(0, 3)) outcomes.push(await service.sendRecord(id, campaignId));
    outcomes.push(await service.sendRecord(recordIds[3]!, campaignId));
    expect(outcomes.sort()).toEqual(['sent', 'skipped', 'skipped', 'skipped']);
    expect(provider.sent.map((m) => m.to)).toEqual(['stay@x.test']);
    expect(await statusOf(campaignId)).toBe('sent');
    expect(await new NewsletterStatsService(() => db.em()).campaignStats(campaignId)).toMatchObject({ sent: 1, failed: 0, skipped: 2 });

    // A job that comes again leaves it so, also when the subscriber has come back.
    await em.nativeUpdate(NewsletterSubscriber, { id: subscribers[1]!.id }, { status: 'active' });
    for (const id of recordIds) await service.sendRecord(id);
    expect(provider.sent).toHaveLength(1);
  });

  it('a campaign ends when the last subscriber it waited for was deleted', async () => {
    const { subscribers, recordIds, campaignId } = await planned(['first@x.test', 'last@x.test']);
    const records = await db.em().find(NewsletterSendRecord, { id: { $in: recordIds } });
    const last = subscribers[1]!.id;
    await service.sendRecord(records.find((r) => r.subscriberId !== last)!.id, campaignId);
    expect(await statusOf(campaignId)).toBe('sending');
    await db.em().nativeDelete(NewsletterSubscriberTag, { subscriberId: last });
    await db.em().nativeDelete(NewsletterSubscriber, { id: last });
    db.em().clear();
    expect(await service.sendRecord(records.find((r) => r.subscriberId === last)!.id, campaignId)).toBe('skipped');
    expect(await statusOf(campaignId)).toBe('sent');
  });

  it('a campaign whose every tried e-mail failed is failed, however many were skipped', async () => {
    const { subscribers, recordIds, campaignId } = await planned(['fails@x.test', 'left@x.test']);
    await db.em().nativeUpdate(NewsletterSubscriber, { id: subscribers[1]!.id }, { status: 'deactivated' });
    provider.send = async () => {
      throw new Error('refused');
    };
    for (const id of recordIds) await service.sendRecord(id);
    expect(await statusOf(campaignId)).toBe('failed');
  });

  describe('one run at a time sends a record (issue #3471)', () => {
    const recordOf = (id: string) => db.em().findOneOrFail(NewsletterSendRecord, { id }, { refresh: true });
    const timeIsUp = (id: string) =>
      db.em().getConnection().execute(
        `update newsletter_send_records set claimed_until = clock_timestamp() - interval '1 second' where id = ?`,
        [id],
        'run',
        db.em().getTransactionContext(),
      );
    /** The provider, with `during` run while the first e-mail is on its way. */
    function whileSending(during: () => Promise<void>, answer: () => { providerMessageId: string } = () => ({ providerMessageId: 'first' })) {
      const send = provider.send.bind(provider);
      let calls = 0;
      provider.send = async (message) => {
        calls += 1;
        if (calls > 1) {
          await send(message);
          return { providerMessageId: 'second' };
        }
        await during();
        await send(message);
        return answer();
      };
    }

    it('leaves a record alone that another run is sending, and says when to look again', async () => {
      const { recordIds: [id], campaignId } = await planned(['one@x.test']);
      let second: unknown;
      let waiting: unknown;
      whileSending(async () => {
        second = await service.sendRecord(id!, campaignId);
        waiting = await service.planCampaign(campaignId);
      });

      expect(await service.sendRecord(id!, campaignId)).toBe('sent');

      expect(second).toEqual({ retryInMs: expect.any(Number) });
      const { retryInMs } = second as { retryInMs: number };
      expect(retryInMs).toBeGreaterThan(14 * 60_000);
      expect(retryInMs).toBeLessThanOrEqual(15 * 60_000);
      expect(waiting).toEqual([]);
      expect(provider.sent).toHaveLength(1);
      expect(await recordOf(id!)).toMatchObject({ status: 'sent', providerMessageId: 'first' });
      expect((await recordOf(id!)).claimToken ?? null).toBeNull();
      expect(await statusOf(campaignId)).toBe('sent');
    });

    it('a run whose time was up writes nothing over the one that took its place', async () => {
      const { recordIds: [id], campaignId } = await planned(['one@x.test']);
      whileSending(
        async () => {
          await timeIsUp(id!);
          expect(await service.sendRecord(id!, campaignId)).toBe('sent');
        },
        () => {
          throw new Error('connection lost');
        },
      );
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      try {
        await service.sendRecord(id!, campaignId);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('taken over'), { recordId: id, result: 'failed' });
      } finally {
        warn.mockRestore();
      }
      const record = await recordOf(id!);
      expect(record).toMatchObject({ status: 'sent', providerMessageId: 'second' });
      expect(record.error ?? null).toBeNull();
      expect(await statusOf(campaignId)).toBe('sent');
    });

    it('sends a record whose run stopped, once its time is up', async () => {
      const { recordIds: [id], campaignId } = await planned(['one@x.test']);
      await db.em().nativeUpdate(NewsletterSendRecord, { id: id! }, {
        claimToken: '7f3f2f0e-52a5-4c53-9f0e-3a2f6f1f9a10', claimedUntil: new Date(Date.now() + 60_000),
      });
      expect(await service.sendRecord(id!, campaignId)).toMatchObject({ retryInMs: expect.any(Number) });
      expect(provider.sent).toHaveLength(0);
      await timeIsUp(id!);
      expect(await service.planCampaign(campaignId)).toEqual([id]);
      expect(await service.sendRecord(id!, campaignId)).toBe('sent');
    });

    it('gives a record back that could not be composed, so the retry takes it at once', async () => {
      const { recordIds: [id], campaignId } = await planned(['one@x.test']);
      const { deps } = service as unknown as { deps: ConstructorParameters<typeof NewsletterCampaignDispatchService>[0] };
      const failing = new NewsletterCampaignDispatchService({
        ...deps,
        resolveSender: async () => {
          throw new Error('settings unreachable');
        },
      });
      await expect(failing.sendRecord(id!, campaignId)).rejects.toThrow('settings unreachable');
      const record = await recordOf(id!);
      expect(record.status).toBe('queued');
      expect(record.claimToken ?? null).toBeNull();
      expect(record.claimedUntil ?? null).toBeNull();
      expect(await service.sendRecord(id!, campaignId)).toBe('sent');
      expect(provider.sent).toHaveLength(1);
    });

    it('does not give up a record that is being sent, or that was sent', async () => {
      const { recordIds: [id], campaignId } = await planned(['one@x.test']);
      let whileSent: unknown;
      whileSending(async () => {
        whileSent = await service.giveUp(id!, campaignId, 'too late');
      });
      expect(await service.sendRecord(id!, campaignId)).toBe('sent');
      expect(whileSent).toEqual({ retryInMs: expect.any(Number) });
      expect(await service.giveUp(id!, campaignId, 'too late')).toBe('skipped');
      expect((await recordOf(id!)).status).toBe('sent');
    });

    it('ends a campaign as failed whose only e-mail was given up', async () => {
      const { recordIds: [id], campaignId } = await planned(['one@x.test']);
      expect(await service.giveUp(id!, campaignId, 'settings unreachable')).toBe('failed');
      expect(await recordOf(id!)).toMatchObject({ status: 'failed', error: 'settings unreachable' });
      expect(await statusOf(campaignId)).toBe('failed');
    });

    it('does not send a record again whose e-mail failed', async () => {
      const { recordIds: [id], campaignId } = await planned(['one@x.test']);
      whileSending(async () => {
        throw new Error('refused');
      });
      expect(await service.sendRecord(id!, campaignId)).toBe('failed');
      expect(await service.sendRecord(id!, campaignId)).toBe('skipped');
      expect(provider.sent).toHaveLength(0);
      expect(await recordOf(id!)).toMatchObject({ status: 'failed', error: 'refused' });
    });

    it('keeps an open that comes before the result is written', async () => {
      const { recordIds: [id], campaignId } = await planned(['one@x.test']);
      whileSending(() => new NewsletterTrackingService(() => db.em()).recordOpen(id!));
      expect(await service.sendRecord(id!, campaignId)).toBe('sent');
      expect((await recordOf(id!)).openedAt).toBeInstanceOf(Date);
    });
  });

  it('sends the embedded blocks in the language of the campaign, and an unsubscribe link', async () => {
    const languages: string[] = [];
    service = new NewsletterCampaignDispatchService({
      ...(service as unknown as { deps: ConstructorParameters<typeof NewsletterCampaignDispatchService>[0] }).deps,
      resolveEmbeds: async (language) => {
        languages.push(language);
        return { blocks: { promo: textTree('From the block'), newsletter_default_footer: defaultFooterTree() }, templates: {} };
      },
    });
    const em = db.em();
    const tag = em.create(NewsletterTag, { code: 'promo', name: 'Promo' });
    const a = em.create(NewsletterSubscriber, { email: 'a@x.test', status: 'active' });
    await em.flush();
    em.create(NewsletterSubscriberTag, { subscriberId: a.id, tagId: tag.id });
    const campaign = em.create(NewsletterCampaign, {
      status: 'sending',
      name: 'C',
      subject: 'S',
      content: {
        root: { props: {} },
        content: [
          { type: 'transactional_emails.EmailInsertBlock', props: { id: 'e', code: 'promo' } },
          { type: 'transactional_emails.EmailInsertBlock', props: { id: 'f', code: 'newsletter_default_footer' } },
        ],
        zones: {},
      },
      language: 'pl-PL',
      targetType: 'tag',
      targetTagIds: [tag.id],
    });
    await em.flush();

    await service.dispatchCampaign(campaign.id);

    expect(languages).toEqual(['pl-PL']);
    const [message] = provider.sent;
    expect(message?.html).toContain('From the block');
    expect(message?.html).toContain('<hr');
    expect(message?.html).toContain('zapisano ten adres do naszego newslettera');
    expect(message?.text).toContain('zapisano ten adres do naszego newslettera');
    const token = /unsubscribe\?token=([^\s]+)/.exec(message!.text)![1]!;
    expect(tokens.verify(token, 'unsubscribe')).toMatchObject({ id: a.id, language: 'pl-PL' });
    expect(message?.html).toMatch(/<a href="https:\/\/api\.shop\.test\/api\/v1\/newsletter\/unsubscribe\?token=[^"]+"[^>]*>Wypisz się<\/a>/);
    expect(message?.text).toContain('/api/v1/newsletter/unsubscribe?token=');
  });

  it('asks for the product links of the campaign\'s channel and language, and counts their clicks (issue #3269)', async () => {
    const page = 'https://shop.test/pl/p/wiertarka';
    const asked: unknown[] = [];
    service = new NewsletterCampaignDispatchService({
      ...(service as unknown as { deps: ConstructorParameters<typeof NewsletterCampaignDispatchService>[0] }).deps,
      content: new NewsletterContentService({
        catalogLinks: async (input) => {
          asked.push(input);
          return { products: new Map([['p1', page]]), categories: new Map() };
        },
      }),
    });
    const em = db.em();
    const tag = em.create(NewsletterTag, { code: 'promo', name: 'Promo' });
    const readers = ['a', 'b', 'c'].map((name) => em.create(NewsletterSubscriber, { email: `${name}@x.test`, status: 'active' }));
    await em.flush();
    for (const reader of readers) em.create(NewsletterSubscriberTag, { subscriberId: reader.id, tagId: tag.id });
    const campaign = em.create(NewsletterCampaign, {
      status: 'sending',
      name: 'C',
      subject: 'S',
      content: { root: { props: {} }, content: [{ type: 'catalog.EmailProductCard', props: { id: 'p', productId: 'p1', productSlug: 'drill', href: '', ctaLabel: 'View' } }], zones: {} },
      language: 'pl-PL',
      salesChannelId: db.systemDefaultChannelId,
      targetType: 'tag',
      targetTagIds: [tag.id],
    });
    await em.flush();

    await service.dispatchCampaign(campaign.id);

    // One lookup for the whole mailing, not one per recipient.
    expect(provider.sent).toHaveLength(3);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toEqual({ productIds: ['p1'], categoryIds: [], salesChannelId: db.systemDefaultChannelId, language: 'pl-PL' });
    const [message] = provider.sent;
    expect(message?.text).toContain(page);
    expect(message?.html).toContain('View');
    expect(message?.html).not.toContain(`href="${page}"`); // it goes through the click link
  });

  it('sends nothing while the product links cannot be looked up, and sends on the retry (issue #3269)', async () => {
    let down = true;
    service = new NewsletterCampaignDispatchService({
      ...(service as unknown as { deps: ConstructorParameters<typeof NewsletterCampaignDispatchService>[0] }).deps,
      content: new NewsletterContentService({
        catalogLinks: async () => {
          if (down) throw new Error('catalogue down');
          return { products: new Map([['p1', 'https://shop.test/p/drill']]), categories: new Map() };
        },
      }),
    });
    const em = db.em();
    const tag = em.create(NewsletterTag, { code: 'promo', name: 'Promo' });
    const readers = ['a'].map((name) => em.create(NewsletterSubscriber, { email: `${name}@x.test`, status: 'active' }));
    await em.flush();
    for (const reader of readers) em.create(NewsletterSubscriberTag, { subscriberId: reader.id, tagId: tag.id });
    const campaign = em.create(NewsletterCampaign, {
      status: 'sending',
      name: 'C',
      subject: 'S',
      content: { root: { props: {} }, content: [{ type: 'catalog.EmailProductCard', props: { id: 'p', productId: 'p1', productSlug: 'drill', href: '', ctaLabel: 'View' } }], zones: {} },
      language: 'pl-PL',
      targetType: 'tag',
      targetTagIds: [tag.id],
    });
    await em.flush();
    const [recordId] = await service.planCampaign(campaign.id);

    await expect(service.sendRecord(recordId!)).rejects.toThrow('catalogue down');
    expect(provider.sent).toHaveLength(0);
    down = false;
    expect(await service.sendRecord(recordId!)).toBe('sent');
    expect(provider.sent[0]?.text).toContain('https://shop.test/p/drill');
  });

  it('is idempotent — a second dispatch claims and sends nothing new', async () => {
    const em = db.em();
    const tag = em.create(NewsletterTag, { code: 'promo', name: 'Promo' });
    const a = em.create(NewsletterSubscriber, { email: 'a@x.test', status: 'active' });
    await em.flush();
    em.create(NewsletterSubscriberTag, { subscriberId: a.id, tagId: tag.id });
    const campaign = em.create(NewsletterCampaign, {
      status: 'sending',
      name: 'C',
      subject: 'S',
      content: textTree('B'),
      language: 'en-US',
      targetType: 'tag',
      targetTagIds: [tag.id],
    });
    await em.flush();

    const first = await service.dispatchCampaign(campaign.id);
    const second = await service.dispatchCampaign(campaign.id);

    expect(first.sent).toBe(1);
    expect(second.claimed).toBe(0);
    expect(provider.sent).toHaveLength(1);
    const records = await db.em().find(NewsletterSendRecord, { campaignId: campaign.id });
    expect(records).toHaveLength(1);
    expect(records[0]?.status).toBe('sent');
  });

  async function sendOneCampaign(overrides: Partial<{ trackingEnabled: boolean }> = {}) {
    // The audience is a tag this test owns, not `all`: `setupTestDb` truncates
    // nothing, so `all` also reaches every active subscriber another file left
    // behind (`tenancy/scoped-empty-explains-itself.test.ts` seeds two), and
    // "the one e-mail sent" would count them. What is under test here is the
    // tracking in the message, which the targeting does not touch.
    const em = db.em();
    const tag = em.create(NewsletterTag, { code: 'tracked', name: 'Tracked' });
    const a = em.create(NewsletterSubscriber, { email: 'a@x.test', status: 'active' });
    await em.flush();
    em.create(NewsletterSubscriberTag, { subscriberId: a.id, tagId: tag.id });
    const campaign = em.create(NewsletterCampaign, {
      status: 'sending',
      name: 'Tracked',
      subject: 'S',
      content: buttonTree(DEAL),
      language: 'en-US',
      targetType: 'tag',
      targetTagIds: [tag.id],
      ...overrides,
    });
    await em.flush();
    await service.dispatchCampaign(campaign.id);
    const record = await db.em().findOneOrFail(NewsletterSendRecord, { campaignId: campaign.id, subscriberId: a.id });
    expect(provider.sent).toHaveLength(1);
    return { record, message: provider.sent[0]! };
  }

  it('sends a campaign e-mail with an open pixel and its links routed through the click tracker', async () => {
    const { record, message } = await sendOneCampaign();

    const src = /<img src="([^"]+open\.gif[^"]*)"/.exec(message.html)?.[1];
    expect(src).toBeDefined();
    const openUrl = new URL((src ?? '').replace(/&amp;/g, '&'));
    expect(tokens.verify(openUrl.searchParams.get('token') ?? '', 'open')).toEqual({ id: record.id });

    const href = /<a href="([^"]+)"[^>]*>[^<]*Deal/.exec(message.html)?.[1] ?? '';
    const clickUrl = new URL(href.replace(/&amp;/g, '&'));
    expect(`${clickUrl.origin}${clickUrl.pathname}`).toBe(`${API}/api/v1/newsletter/click`);
    expect(clickUrl.searchParams.get('u')).toBe(DEAL);
    expect(tokens.verify(clickUrl.searchParams.get('token') ?? '', 'click')?.id).toBe(record.id);

    // The unsubscribe link is never routed through the tracker.
    expect(message.html).toContain(`href="${API}/api/v1/newsletter/unsubscribe?token=`);
    // A campaign with no sales channel reads the platform-wide switches.
    expect(switchChannels).toEqual([null]);
  });

  it('sends the e-mail untouched when the operator switched both kinds of tracking off', async () => {
    switches = { opens: false, clicks: false };
    const { message } = await sendOneCampaign();
    expect(message.html).not.toContain('open.gif');
    expect(message.html).not.toContain('/api/v1/newsletter/click');
    expect(message.html).toContain(`href="${DEAL}"`);
  });

  it('sends the e-mail untouched when tracking is off for the campaign', async () => {
    const { message } = await sendOneCampaign({ trackingEnabled: false });
    expect(message.html).not.toContain('open.gif');
    expect(message.html).toContain(`href="${DEAL}"`);
    expect(switchChannels).toEqual([]);
  });

  it('leaves the plain-text part unchanged', async () => {
    const { message } = await sendOneCampaign();
    expect(message.text).toContain(DEAL);
    expect(message.text).not.toContain('/api/v1/newsletter/click');
  });

  describe('the status a campaign ends in (issue #1394)', () => {
    /** A provider that refuses the listed recipients and delivers the rest. */
    function refusing(emails: readonly string[]): void {
      const inner = provider;
      service = new NewsletterCampaignDispatchService({
        emFactory: () => db.em(),
        audience: new NewsletterAudienceResolver(() => db.em(), async () => null),
        content: new NewsletterContentService(),
        optIn: new NewsletterOptInService({} as unknown as SettingsService, tokens),
        links: {
          confirm: (t) => `${API}/api/v1/newsletter/confirm?token=${t}`,
          unsubscribe: (t) => `${API}/api/v1/newsletter/unsubscribe?token=${t}`,
        },
        resolveProvider: async () => ({
          send: async (msg) => {
            if (emails.includes(msg.to)) throw new Error('550 mailbox unavailable');
            return inner.send(msg);
          },
          verify: async () => ({ ok: true as const }),
        }),
        resolveSender: async () => ({ fromEmail: 'news@shop.test', fromName: 'Shop' }),
      });
    }

    async function campaignFor(emails: readonly string[]): Promise<string> {
      const em = db.em();
      const tag = em.create(NewsletterTag, { code: 'outcome', name: 'Outcome' });
      const subscribers = emails.map((email) => em.create(NewsletterSubscriber, { email, status: 'active' }));
      await em.flush();
      for (const s of subscribers) em.create(NewsletterSubscriberTag, { subscriberId: s.id, tagId: tag.id });
      const campaign = em.create(NewsletterCampaign, {
        status: 'sending',
        name: 'Outcome',
        subject: 'S',
        content: textTree('B'),
        language: 'en-US',
        targetType: 'tag',
        targetTagIds: [tag.id],
      });
      await em.flush();
      return campaign.id;
    }

    async function statusOf(campaignId: string): Promise<string> {
      db.em().clear();
      return (await db.em().findOneOrFail(NewsletterCampaign, { id: campaignId })).status;
    }

    it('ends sent when every recipient was handed to the provider', async () => {
      const id = await campaignFor(['a@x.test', 'b@x.test']);
      const res = await service.dispatchCampaign(id);
      expect(res).toMatchObject({ claimed: 2, sent: 2, failed: 0 });
      expect(await statusOf(id)).toBe('sent');
    });

    it('ends failed, not sent, when every send failed', async () => {
      refusing(['a@x.test', 'b@x.test']);
      const id = await campaignFor(['a@x.test', 'b@x.test']);
      const res = await service.dispatchCampaign(id);
      expect(res).toMatchObject({ claimed: 2, sent: 0, failed: 2 });
      expect(await statusOf(id)).toBe('failed');
      const records = await db.em().find(NewsletterSendRecord, { campaignId: id });
      expect(records.map((r) => r.status)).toEqual(['failed', 'failed']);
      expect(records.every((r) => r.error === '550 mailbox unavailable')).toBe(true);
    });

    it('ends partially failed when some sends failed and some went out', async () => {
      refusing(['b@x.test']);
      const id = await campaignFor(['a@x.test', 'b@x.test']);
      const res = await service.dispatchCampaign(id);
      expect(res).toMatchObject({ claimed: 2, sent: 1, failed: 1 });
      expect(await statusOf(id)).toBe('partially_failed');
    });

    it('a second dispatch of a failed campaign leaves it failed', async () => {
      refusing(['a@x.test']);
      const id = await campaignFor(['a@x.test']);
      await service.dispatchCampaign(id);
      const again = await service.dispatchCampaign(id);
      expect(again.claimed).toBe(0);
      expect(await statusOf(id)).toBe('failed');
    });
  });
});
