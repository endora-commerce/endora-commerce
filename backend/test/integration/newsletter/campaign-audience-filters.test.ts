import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { InMemoryNewsletterProvider } from '../../../../packages/modules/newsletter/dist/backend/services/provider/console-provider.js';
import { NewsletterAudienceResolver } from '../../../../packages/modules/newsletter/dist/backend/services/audience-resolver.js';
import { NewsletterCampaignDispatchService } from '../../../../packages/modules/newsletter/dist/backend/services/campaign-dispatch.service.js';
import { NewsletterCampaignService } from '../../../../packages/modules/newsletter/dist/backend/services/campaign.service.js';
import { NewsletterContentService } from '../../../../packages/modules/newsletter/dist/backend/services/content.service.js';
import { NewsletterOptInService } from '../../../../packages/modules/newsletter/dist/backend/services/opt-in.service.js';
import { NewsletterTokenHelper } from '../../../../packages/modules/newsletter/dist/backend/services/token.helper.js';
import { NewsletterSubscriberConsent } from '../../../../packages/modules/newsletter/dist/backend/entities/newsletter-subscriber-consent.entity.js';
import type { SettingsService } from '../../../src/kernel/settings/settings.service.js';
import { newsletterTestCommandBus } from '../../helpers/newsletter-command-bus.js';
import {
  NewsletterCampaign,
  NewsletterSendRecord,
  NewsletterSubscriber,
  NewsletterSubscriberTag,
  NewsletterSuppression,
  NewsletterTag,
} from '../../helpers/package-entities.js';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * Issue #3176 — a campaign narrowed by the sales channel of the marketing
 * consent and by the subscriber's language. Every subscriber here carries one
 * tag, so other rows of the test database are never in the audience.
 */
describe('newsletter — the audience filters of a campaign', () => {
  let db: TestDb;
  let provider: InMemoryNewsletterProvider;
  let audience: NewsletterAudienceResolver;
  let dispatch: NewsletterCampaignDispatchService;
  let campaigns: NewsletterCampaignService;
  let here: string;
  let there: string;
  let tagId: string;
  let code: string;

  beforeAll(async () => {
    db = await setupTestDb();
  });
  afterAll(() => db.close());
  afterEach(async () => {
    vi.restoreAllMocks();
    await db.rollbackTx();
  });
  beforeEach(async () => {
    await db.beginTx();
    const em = () => db.em();
    provider = new InMemoryNewsletterProvider();
    audience = new NewsletterAudienceResolver(em);
    const content = new NewsletterContentService();
    dispatch = new NewsletterCampaignDispatchService({
      emFactory: em,
      audience,
      content,
      optIn: new NewsletterOptInService({} as unknown as SettingsService, new NewsletterTokenHelper('s')),
      links: { confirm: (t) => `c?${t}`, unsubscribe: (t) => `u?${t}` },
      resolveProvider: async () => provider,
      resolveSender: async () => ({ fromEmail: 'n@s.test', fromName: '' }),
    });
    campaigns = new NewsletterCampaignService({
      emFactory: em, audience, content, dispatch, isProviderConfigured: async () => true, commandBus: newsletterTestCommandBus(em),
    });
    here = await channel();
    there = await channel();
    const tag = em().create(NewsletterTag, { code: `t-${randomUUID()}`, name: 'T' });
    await em().flush();
    tagId = tag.id;
    code = `c-${randomUUID().slice(0, 8)}`;
    // Switched off: only what a record says counts.
    await em().execute(
      `insert into newsletter_consent_definitions (id, code, texts, type, required, active, position, version, created_at, updated_at)
       values (?, ?, '{}', 'marketing', false, false, 900, 1, now(), now())`,
      [randomUUID(), code],
    );
  });

  async function channel(): Promise<string> {
    const channelCode = `c-${randomUUID().slice(0, 8)}`;
    const created = db.em().create(SalesChannel, {
      code: channelCode, name: { en: channelCode }, defaultLanguage: 'en', defaultCurrency: 'EUR', languages: ['en'], currencies: ['EUR'],
      active: true, systemDefault: false, version: 1,
    });
    await db.em().persist(created).flush();
    return created.id;
  }

  interface Person {
    language?: string | null;
    /** The channels of the marketing consents; `null` is an unknown one. */
    consents?: Array<string | null>;
    type?: 'marketing' | 'terms';
    withdrawn?: boolean;
    status?: 'active' | 'unsubscribed';
  }
  async function person(name: string, p: Person = {}): Promise<string> {
    const em = db.em();
    const row = em.create(NewsletterSubscriber, { email: `${name}-${randomUUID()}@x.test`, status: p.status ?? 'active', language: p.language ?? null });
    await em.flush();
    em.create(NewsletterSubscriberTag, { subscriberId: row.id, tagId });
    for (const salesChannelId of p.consents ?? []) {
      em.create(NewsletterSubscriberConsent, {
        subscriberId: row.id, code, type: p.type ?? 'marketing', text: [] as never, language: 'en-US', salesChannelId,
        grantedAt: new Date(), source: 'api', withdrawnAt: p.withdrawn ? new Date() : null,
      });
    }
    await em.flush();
    return row.id;
  }

  const draft = (more: Partial<Parameters<NewsletterCampaignService['create']>[0]> = {}) =>
    campaigns.create({
      name: 'C', language: 'pl-PL', subject: 'S', targetType: 'tag', targetTagIds: [tagId],
      content: { root: { props: {} }, content: [{ type: 'transactional_emails.EmailText', props: { id: 't', text: 'B' } }], zones: {} },
      ...more,
    });
  const inHere = () => ({ type: 'tag' as const, tagIds: [tagId], channelId: here });
  const read = (id: string) => db.em().findOneOrFail(NewsletterCampaign, { id }, { refresh: true });

  describe('who passes', () => {
    it('takes the active marketing consents given in the channel, and leaves out what is not known', async () => {
      const inside = await person('in', { consents: [here] });
      const both = await person('both', { consents: [there, here] });
      await person('other-channel', { consents: [there] });
      await person('unknown', { consents: [null] });
      await person('withdrawn', { consents: [here], withdrawn: true });
      await person('other-consent', { consents: [here], type: 'terms' });
      await person('no-consent');
      await person('left', { consents: [here], status: 'unsubscribed' });
      const suppressed = await person('suppressed', { consents: [here] });
      const { email } = await db.em().findOneOrFail(NewsletterSubscriber, { id: suppressed });
      db.em().create(NewsletterSuppression, { email, reason: 'hard_bounce' } as never);
      await db.em().flush();

      expect((await audience.resolve(inHere())).sort()).toEqual([inside, both].sort());
      expect(await audience.estimate(inHere())).toEqual({ count: 2, leftOut: { channelUnknown: 1, languageUnknown: 0 } });
    });

    it('takes the language of the subscriber, and leaves out an unknown one', async () => {
      const polish = await person('pl', { language: 'pl-PL' });
      await person('en', { language: 'en-US' });
      await person('unknown');
      const target = { type: 'tag' as const, tagIds: [tagId], language: 'pl-PL' };
      expect(await audience.resolve(target)).toEqual([polish]);
      expect(await audience.estimate(target)).toEqual({ count: 1, leftOut: { channelUnknown: 0, languageUnknown: 1 } });
    });

    it('asks for both when both are on, in a manual group too', async () => {
      const match = await person('match', { language: 'pl-PL', consents: [here] });
      const wrongLanguage = await person('en', { language: 'en-US', consents: [here] });
      const wrongChannel = await person('there', { language: 'pl-PL', consents: [there] });
      const campaign = await draft({ targetType: 'group', targetTagIds: [], salesChannelId: here, audienceByChannel: true, audienceByLanguage: true });
      const grouped = await campaigns.setGroup(campaign.id, [match, wrongLanguage, wrongChannel]);
      expect(grouped.audienceEstimate).toBe(1);
      const estimate = { targetType: 'group' as const, subscriberIds: [match, wrongLanguage, wrongChannel], language: 'pl-PL', salesChannelId: here };
      expect((await campaigns.estimateAudience(estimate)).count).toBe(3);
      expect((await campaigns.estimateAudience({ ...estimate, audienceByChannel: true })).count).toBe(2);
      expect((await campaigns.estimateAudience({ ...estimate, audienceByChannel: true, audienceByLanguage: true })).count).toBe(1);
      expect((await campaigns.estimateAudience({ ...estimate, subscriberIds: [] })).count).toBe(0);
      const sent = await campaigns.send(campaign.id, grouped.version);
      expect(sent.status).toBe('sent');
      expect(provider.sent).toHaveLength(1);
    });

    it('changes nothing for a campaign with both off, whatever its channel and language', async () => {
      await person('a', { language: 'en-US', consents: [there] });
      await person('b');
      const campaign = await draft({ salesChannelId: here });
      expect(campaign).toMatchObject({ audienceByChannel: false, audienceByLanguage: false, audienceEstimate: 2, audienceLeftOut: { channelUnknown: 0, languageUnknown: 0 } });
      await campaigns.send(campaign.id, campaign.version);
      expect(provider.sent).toHaveLength(2);
    });
  });

  describe('saving', () => {
    it('refuses the channel filter without a channel, and a channel that does not exist', async () => {
      const refusal = (issue: string) => ({ statusCode: 422, code: 'VALIDATION_FAILED', details: [{ path: 'salesChannelId', issue }] });
      await expect(draft({ audienceByChannel: true })).rejects.toMatchObject(refusal('required'));
      await expect(draft({ salesChannelId: randomUUID() })).rejects.toMatchObject(refusal('unknown_channel'));
      const campaign = await draft({ salesChannelId: here, audienceByChannel: true });
      await expect(campaigns.update(campaign.id, { expectedVersion: 1, salesChannelId: null })).rejects.toMatchObject(refusal('required'));
      await expect(campaigns.update(campaign.id, { expectedVersion: 1, salesChannelId: randomUUID() })).rejects.toMatchObject(refusal('unknown_channel'));
      const cleared = await campaigns.update(campaign.id, { expectedVersion: 1, salesChannelId: null, audienceByChannel: false });
      expect(cleared).toMatchObject({ salesChannelId: null, audienceByChannel: false, version: 2 });
    });

    it('still saves a campaign whose channel was deleted since', async () => {
      const campaign = await draft({ salesChannelId: here });
      await db.em().nativeDelete(SalesChannel, { id: here });
      const saved = await campaigns.update(campaign.id, { expectedVersion: 1, salesChannelId: here, name: 'New name' });
      expect(saved).toMatchObject({ name: 'New name', salesChannelId: here });
    });
  });

  describe('sending', () => {
    const gone = {
      deleted: () => db.em().nativeDelete(SalesChannel, { id: here }),
      'switched off': () => db.em().nativeUpdate(SalesChannel, { id: here }, { active: false }),
    };

    it.each(Object.entries(gone))('is refused, and a scheduled campaign ends failed, when the channel is %s', async (_state, change) => {
      await person('in', { consents: [here] });
      const campaign = await draft({ salesChannelId: here, audienceByChannel: true });
      const scheduled = await draft({ salesChannelId: here, audienceByChannel: true });
      await db.em().nativeUpdate(NewsletterCampaign, { id: scheduled.id }, { status: 'scheduled' });
      await change();
      await expect(campaigns.send(campaign.id, campaign.version)).rejects.toMatchObject({
        statusCode: 422, code: 'NEWSLETTER_CAMPAIGN_CHANNEL_UNAVAILABLE',
      });
      expect((await read(campaign.id)).status).toBe('draft');

      const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      expect(await dispatch.planCampaign(scheduled.id)).toEqual([]);
      expect(quiet).toHaveBeenCalledOnce();
      db.em().clear();
      expect(await campaigns.get(scheduled.id)).toMatchObject({ status: 'failed', failureReason: 'channel_unavailable' });
      expect(await db.em().count(NewsletterSendRecord, { campaignId: scheduled.id })).toBe(0);
    });

    it('goes on with a plan that has recipients already when the channel is switched off', async () => {
      const reader = await person('in', { consents: [here] });
      const campaign = await draft({ salesChannelId: here, audienceByChannel: true });
      await db.em().nativeUpdate(NewsletterCampaign, { id: campaign.id }, { status: 'sending' });
      db.em().create(NewsletterSendRecord, { campaignId: campaign.id, subscriberId: reader, status: 'queued' });
      await db.em().flush();
      await gone['switched off']();
      await dispatch.dispatchCampaign(campaign.id);
      db.em().clear();
      expect(await campaigns.get(campaign.id)).toMatchObject({ status: 'sent', failureReason: null });
    });

    it('goes by the consent as it was recorded, though its definition is switched off', async () => {
      await person('in', { consents: [here] });
      const campaign = await draft({ salesChannelId: here, audienceByChannel: true });
      expect((await campaigns.send(campaign.id, campaign.version)).status).toBe('sent');
      expect(provider.sent).toHaveLength(1);
    });

    it('is refused when a filter leaves nobody, at once and scheduled', async () => {
      await person('there', { consents: [there], language: 'en-US' });
      const refused = { statusCode: 422, code: 'NEWSLETTER_CAMPAIGN_AUDIENCE_EMPTY' };
      const byChannel = await draft({ salesChannelId: here, audienceByChannel: true });
      await expect(campaigns.send(byChannel.id, 1)).rejects.toMatchObject(refused);
      const byLanguage = await draft({ audienceByLanguage: true });
      await expect(campaigns.send(byLanguage.id, 1, new Date(Date.now() + 3_600_000))).rejects.toMatchObject(refused);
      expect((await read(byLanguage.id)).status).toBe('draft');
    });

    it('says so when nobody passes any more by the time the campaign is due', async () => {
      const reader = await person('in', { consents: [here] });
      const campaign = await draft({ salesChannelId: here, audienceByChannel: true });
      await db.em().nativeUpdate(NewsletterCampaign, { id: campaign.id }, { status: 'scheduled' });
      await db.em().nativeUpdate(NewsletterSubscriberConsent, { subscriberId: reader }, { withdrawnAt: new Date() });
      expect(await dispatch.planCampaign(campaign.id)).toEqual([]);
      db.em().clear();
      expect(await campaigns.get(campaign.id)).toMatchObject({ status: 'sent', failureReason: 'audience_empty' });
      expect(provider.sent).toHaveLength(0);
    });

    it('asks the filters again before each e-mail', async () => {
      const stays = await person('stays', { consents: [here], language: 'pl-PL' });
      const leaves = await person('leaves', { consents: [here], language: 'pl-PL' });
      const moves = await person('moves', { consents: [here], language: 'pl-PL' });
      const campaign = await draft({ salesChannelId: here, audienceByChannel: true, audienceByLanguage: true });
      await db.em().nativeUpdate(NewsletterCampaign, { id: campaign.id }, { status: 'sending' });
      const records = await dispatch.planCampaign(campaign.id);
      expect(records).toHaveLength(3);
      await db.em().nativeUpdate(NewsletterSubscriberConsent, { subscriberId: leaves }, { withdrawnAt: new Date() });
      await db.em().nativeUpdate(NewsletterSubscriber, { id: moves }, { language: 'en-US' });
      for (const record of records) await dispatch.sendRecord(record, campaign.id);
      const outcome = await db.em().find(NewsletterSendRecord, { campaignId: campaign.id }, { refresh: true });
      expect(Object.fromEntries(outcome.map((r) => [r.subscriberId, r.status]))).toEqual({ [stays]: 'sent', [leaves]: 'skipped', [moves]: 'skipped' });
      expect((await read(campaign.id)).status).toBe('sent');
    });
  });
});
