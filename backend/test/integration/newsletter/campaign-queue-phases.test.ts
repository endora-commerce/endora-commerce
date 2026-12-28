// `dist`, not `src`: `NewsletterSubscriber` is a `@TransitivelyScoped` parent since feature 196
// (`NewsletterSubscriberConsent` names it), and the platform resolves a tenant chain by class
// name, so a second copy of the class loaded from source is refused at ORM init. The services
// below are the module instance the composed platform already holds (`check:singleton-identity`).
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';
import { NewsletterTokenHelper } from '../../../../packages/modules/newsletter/dist/backend/services/token.helper.js';
import { NewsletterOptInService } from '../../../../packages/modules/newsletter/dist/backend/services/opt-in.service.js';
import { NewsletterAudienceResolver } from '../../../../packages/modules/newsletter/dist/backend/services/audience-resolver.js';
import { NewsletterContentService } from '../../../../packages/modules/newsletter/dist/backend/services/content.service.js';
import { NewsletterCampaignDispatchService } from '../../../../packages/modules/newsletter/dist/backend/services/campaign-dispatch.service.js';
import { InMemoryNewsletterProvider } from '../../../../packages/modules/newsletter/dist/backend/services/provider/console-provider.js';
import type { SettingsService } from '../../../src/kernel/settings/settings.service.js';
import { NewsletterCampaign, NewsletterSendRecord, NewsletterSubscriber, NewsletterSubscriberTag, NewsletterTag } from '../../helpers/package-entities.js';

function textTree(text: string): Record<string, unknown> {
  return { root: { props: {} }, content: [{ type: 'transactional_emails.EmailText', props: { id: 't', text } }], zones: {} };
}

/**
 * Validates the exact two-phase queue semantics the BullMQ campaign-plan and
 * send workers rely on: plan claims atomically (idempotent), send delivers one
 * record (idempotent on re-delivery).
 */
describe('newsletter campaign queue phases (US2 / Principle X)', () => {
  let db: TestDb;
  let provider: InMemoryNewsletterProvider;
  let dispatch: NewsletterCampaignDispatchService;

  beforeAll(async () => {
    db = await setupTestDb();
  });
  afterAll(async () => {
    await db.close();
  });
  beforeEach(async () => {
    await db.beginTx();
    provider = new InMemoryNewsletterProvider();
    const optIn = new NewsletterOptInService(
      {} as unknown as SettingsService,
      new NewsletterTokenHelper('s'),
    );
    dispatch = new NewsletterCampaignDispatchService({
      emFactory: () => db.em(),
      audience: new NewsletterAudienceResolver(() => db.em(), async () => null),
      content: new NewsletterContentService(),
      optIn,
      links: { confirm: (t) => `c?${t}`, unsubscribe: (t) => `u?${t}` },
      resolveProvider: async () => provider,
      resolveSender: async () => ({ fromEmail: 'n@s.test', fromName: '' }),
    });
  });
  afterEach(async () => {
    await db.rollbackTx();
  });

  it('plan claims idempotently and send delivers each record once', async () => {
    const em = db.em();
    const tag = em.create(NewsletterTag, { code: 'promo', name: 'P' });
    const s1 = em.create(NewsletterSubscriber, { email: '1@x.test', status: 'active' });
    const s2 = em.create(NewsletterSubscriber, { email: '2@x.test', status: 'active' });
    await em.flush();
    em.create(NewsletterSubscriberTag, { subscriberId: s1.id, tagId: tag.id });
    em.create(NewsletterSubscriberTag, { subscriberId: s2.id, tagId: tag.id });
    const campaign = em.create(NewsletterCampaign, {
      status: 'sending',
      name: 'C',
      subject: 'S',
      content: textTree('Body'),
      language: 'en-US',
      targetType: 'tag',
      targetTagIds: [tag.id],
    });
    await em.flush();

    // Phase 1: plan claims both; re-planning claims nothing new, and answers
    // the records that still wait: a plan that stopped has not queued them (issue #3471).
    const first = await dispatch.planCampaign(campaign.id);
    expect(first).toHaveLength(2);
    expect(await dispatch.planCampaign(campaign.id)).toEqual(first);
    expect(await db.em().count(NewsletterSendRecord, { campaignId: campaign.id })).toBe(2);

    db.em().clear();
    const sending = await db.em().findOneOrFail(NewsletterCampaign, { id: campaign.id });
    expect(sending.status).toBe('sending');

    // Phase 2: send each record once; re-sending the same record is a no-op.
    expect(await dispatch.sendRecord(first[0]!)).toBe('sent');
    expect(await dispatch.sendRecord(first[0]!)).toBe('skipped');
    expect(await dispatch.sendRecord(first[1]!)).toBe('sent');
    expect(provider.sent).toHaveLength(2);
    expect(await dispatch.planCampaign(campaign.id)).toEqual([]);
  });

  describe('the last send record settles the campaign (issue #1394)', () => {
    async function plannedCampaign(emails: readonly string[]): Promise<{ id: string; records: string[] }> {
      const em = db.em();
      const tag = em.create(NewsletterTag, { code: 'settle', name: 'Settle' });
      const subscribers = emails.map((email) => em.create(NewsletterSubscriber, { email, status: 'active' }));
      await em.flush();
      for (const s of subscribers) em.create(NewsletterSubscriberTag, { subscriberId: s.id, tagId: tag.id });
      const campaign = em.create(NewsletterCampaign, {
        status: 'sending',
        name: 'C',
        subject: 'S',
        content: textTree('Body'),
        language: 'en-US',
        targetType: 'tag',
        targetTagIds: [tag.id],
      });
      await em.flush();
      return { id: campaign.id, records: await dispatch.planCampaign(campaign.id) };
    }

    async function statusOf(campaignId: string): Promise<string> {
      db.em().clear();
      return (await db.em().findOneOrFail(NewsletterCampaign, { id: campaignId })).status;
    }

    function refusingEverything(): void {
      dispatch = new NewsletterCampaignDispatchService({
        emFactory: () => db.em(),
        audience: new NewsletterAudienceResolver(() => db.em(), async () => null),
        content: new NewsletterContentService(),
        optIn: new NewsletterOptInService({} as unknown as SettingsService, new NewsletterTokenHelper('s')),
        links: { confirm: (t) => `c?${t}`, unsubscribe: (t) => `u?${t}` },
        resolveProvider: async () => ({
          send: async () => {
            throw new Error('No usable e-mail credential');
          },
          verify: async () => ({ ok: false as const, error: 'none' }),
        }),
        resolveSender: async () => ({ fromEmail: 'n@s.test', fromName: '' }),
      });
    }

    it('stays sending while a record is queued, and ends sent after the last one', async () => {
      const { id, records } = await plannedCampaign(['1@x.test', '2@x.test']);
      await dispatch.sendRecord(records[0]!);
      expect(await statusOf(id)).toBe('sending');
      await dispatch.sendRecord(records[1]!);
      expect(await statusOf(id)).toBe('sent');
    });

    it('ends failed when every record failed', async () => {
      refusingEverything();
      const { id, records } = await plannedCampaign(['1@x.test', '2@x.test']);
      for (const record of records) expect(await dispatch.sendRecord(record)).toBe('failed');
      expect(await statusOf(id)).toBe('failed');
    });

    it('ends sent when the audience is empty, rather than sending forever', async () => {
      const { id, records } = await plannedCampaign([]);
      expect(records).toEqual([]);
      expect(await statusOf(id)).toBe('sent');
    });
  });
});
