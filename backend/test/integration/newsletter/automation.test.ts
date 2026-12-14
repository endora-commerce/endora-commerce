// `dist`, not `src`: `NewsletterSubscriber` is a `@TransitivelyScoped` parent since feature 196
// (`NewsletterSubscriberConsent` names it), and the platform resolves a tenant chain by class
// name, so a second copy of the class loaded from source is refused at ORM init. The services
// below are the module instance the composed platform already holds (`check:singleton-identity`).
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';
import { newsletterTestCommandBus } from '../../helpers/newsletter-command-bus.js';
import { NewsletterTokenHelper } from '../../../../packages/modules/newsletter/dist/backend/services/token.helper.js';
import { NewsletterOptInService } from '../../../../packages/modules/newsletter/dist/backend/services/opt-in.service.js';
import { NewsletterContentService } from '../../../../packages/modules/newsletter/dist/backend/services/content.service.js';
import { NewsletterAutomationService } from '../../../../packages/modules/newsletter/dist/backend/services/automation.service.js';
import { InMemoryNewsletterProvider } from '../../../../packages/modules/newsletter/dist/backend/services/provider/console-provider.js';
import type { SettingsService } from '../../../src/kernel/settings/settings.service.js';
import { SettingsService as KernelSettingsService } from '../../../src/kernel/settings/settings.service.js';
import { BrandingService } from '../../../../packages/modules/transactional_emails/src/backend/services/branding.service.js';
import { automationDetailSchema, type AutomationStep, type ReentryPolicy } from '@endora-commerce/contracts';
import { NewsletterAutomationRun, NewsletterSubscriber } from '../../helpers/package-entities.js';

function tree(text: string): Record<string, unknown> {
  return { root: { props: {} }, content: [{ type: 'transactional_emails.EmailText', props: { id: 't', text } }], zones: {} };
}
const STEPS: AutomationStep[] = [
  { type: 'send', subject: 'A', content: tree('Email A') },
  { type: 'wait', days: 3 },
  { type: 'send', subject: 'B', content: tree('Email B') },
];

/**
 * Issue #121 — the branding source a deployment actually composes: the real
 * `BrandingService` over the real settings reader, which is what refuses a
 * channel id that is neither a uuid nor `null`. The harness contributes no
 * branding source at all, so nothing else in this directory reaches that guard.
 * `asked` records the channel every read was made for.
 */
function deploymentBranding(db: TestDb): {
  resolve: (salesChannelId: string | null) => Promise<{ logoUrl: string; accentColor: string }>;
  asked: Array<string | null>;
} {
  const branding = new BrandingService(new KernelSettingsService(() => db.em()));
  const asked: Array<string | null> = [];
  return {
    asked,
    resolve: async (salesChannelId) => {
      asked.push(salesChannelId);
      return branding.resolve(salesChannelId);
    },
  };
}

describe('newsletter automations (US4)', () => {
  let db: TestDb;
  let provider: InMemoryNewsletterProvider;
  let svc: NewsletterAutomationService;
  let pending: Array<{ runId: string; stepIndex: number; delayMs: number }>;

  beforeAll(async () => {
    db = await setupTestDb();
  });
  afterAll(async () => {
    await db.close();
  });
  beforeEach(async () => {
    await db.beginTx();
    provider = new InMemoryNewsletterProvider();
    pending = [];
    const optIn = new NewsletterOptInService({} as unknown as SettingsService, new NewsletterTokenHelper('s'));
    svc = new NewsletterAutomationService({
      emFactory: () => db.em(),
      commandBus: newsletterTestCommandBus(() => db.em()),
      content: new NewsletterContentService(),
      optIn,
      links: { confirm: (t) => `c?${t}`, unsubscribe: (t) => `u?${t}` },
      resolveProvider: async () => provider,
      resolveSender: async () => ({ fromEmail: 'n@s.test', fromName: '' }),
      enqueueStep: async (runId, stepIndex, delayMs) => {
        pending.push({ runId, stepIndex, delayMs });
      },
    });
  });
  afterEach(async () => {
    await db.rollbackTx();
  });

  async function makeActive(reentryPolicy: ReentryPolicy = 'once', steps: AutomationStep[] = STEPS): Promise<string> {
    const detail = await svc.create({
      name: 'Welcome',
      triggerType: 'all',
      language: 'en-US',
      reentryPolicy,
      steps,
    });
    await svc.activate(detail.id, detail.version);
    return detail.id;
  }

  it('returns null for a reloaded automation without a sales channel (issue #247)', async () => {
    const created = await svc.create({
      name: 'Without a sales channel',
      triggerType: 'all',
      language: 'en-US',
      reentryPolicy: 'once',
      steps: STEPS,
    });
    // A later request reloads the nullable column rather than using the created entity.
    db.em().clear();

    const payload = JSON.parse(JSON.stringify(await svc.get(created.id)));

    expect(payload).toHaveProperty('salesChannelId', null);
    expect(automationDetailSchema.safeParse(payload).success).toBe(true);
  });

  it('preserves the sales channel of a reloaded automation (issue #247)', async () => {
    const created = await svc.create({
      name: 'With a sales channel',
      triggerType: 'all',
      salesChannelId: db.systemDefaultChannelId,
      language: 'en-US',
      reentryPolicy: 'once',
      steps: STEPS,
    });
    db.em().clear();

    const payload = JSON.parse(JSON.stringify(await svc.get(created.id)));

    expect(payload).toHaveProperty('salesChannelId', db.systemDefaultChannelId);
    expect(automationDetailSchema.safeParse(payload).success).toBe(true);
  });

  it('rejects activation of an invalid automation', async () => {
    const bad = await svc.create({
      name: 'Bad',
      triggerType: 'tag',
      triggerTagIds: [],
      language: 'en-US',
      reentryPolicy: 'once',
      steps: [{ type: 'wait', days: 1 }],
    });
    await expect(svc.activate(bad.id, bad.version)).rejects.toMatchObject({ statusCode: 422 });
  });

  it('runs send -> wait N days -> send, honouring the delay', async () => {
    const aid = await makeActive();
    const sub = db.em().create(NewsletterSubscriber, { email: 'a@x.test', status: 'active' });
    await db.em().flush();

    const runId = await svc.enrol(aid, sub.id);
    expect(runId).not.toBeNull();
    expect(pending).toEqual([{ runId, stepIndex: 0, delayMs: 0 }]);

    // Drain step 0 (send A) -> enqueues step 1 with no delay.
    pending = [];
    await svc.processStep(runId!, 0);
    expect(provider.sent.map((m) => m.subject)).toEqual(['A']);
    expect(pending).toEqual([{ runId, stepIndex: 1, delayMs: 0 }]);

    // Drain step 1 (wait 3 days) -> enqueues step 2 with a 3-day delay.
    pending = [];
    await svc.processStep(runId!, 1);
    expect(provider.sent).toHaveLength(1);
    expect(pending).toEqual([{ runId, stepIndex: 2, delayMs: 3 * 86_400_000 }]);

    // Drain step 2 (send B) -> completes.
    pending = [];
    await svc.processStep(runId!, 2);
    expect(provider.sent.map((m) => m.subject)).toEqual(['A', 'B']);
    expect(pending).toEqual([]);

    db.em().clear();
    const run = await db.em().findOneOrFail(NewsletterAutomationRun, { id: runId! });
    expect(run.status).toBe('completed');
  });

  it('is idempotent — re-processing an already-advanced step is a no-op', async () => {
    const aid = await makeActive();
    const sub = db.em().create(NewsletterSubscriber, { email: 'b@x.test', status: 'active' });
    await db.em().flush();
    const runId = await svc.enrol(aid, sub.id);

    await svc.processStep(runId!, 0);
    await svc.processStep(runId!, 0); // re-delivery
    expect(provider.sent).toHaveLength(1);
  });

  it('enrols once (re-entry policy)', async () => {
    const aid = await makeActive();
    const sub = db.em().create(NewsletterSubscriber, { email: 'c@x.test', status: 'active' });
    await db.em().flush();
    expect(await svc.enrol(aid, sub.id)).not.toBeNull();
    expect(await svc.enrol(aid, sub.id)).toBeNull();
  });

  it('stops the sequence when the subscriber unsubscribes mid-run', async () => {
    const aid = await makeActive();
    const sub = db.em().create(NewsletterSubscriber, { email: 'd@x.test', status: 'active' });
    await db.em().flush();
    const runId = await svc.enrol(aid, sub.id);
    await svc.processStep(runId!, 0); // sends A, advances to step 1

    // Subscriber unsubscribes before the delayed step 2 fires.
    sub.status = 'unsubscribed';
    await db.em().flush();

    await svc.processStep(runId!, 1);
    expect(provider.sent.map((m) => m.subject)).toEqual(['A']); // no B
    db.em().clear();
    const run = await db.em().findOneOrFail(NewsletterAutomationRun, { id: runId! });
    expect(run.status).toBe('cancelled');
  });

  it('sends a step of an automation with no sales channel, with the default channel\'s branding (issue #121)', async () => {
    const branding = deploymentBranding(db);
    const optIn = new NewsletterOptInService({} as unknown as SettingsService, new NewsletterTokenHelper('s'));
    const brandedSvc = new NewsletterAutomationService({
      emFactory: () => db.em(),
      commandBus: newsletterTestCommandBus(() => db.em()),
      content: new NewsletterContentService(),
      optIn,
      links: { confirm: (t) => `c?${t}`, unsubscribe: (t) => `u?${t}` },
      resolveProvider: async () => provider,
      resolveSender: async () => ({ fromEmail: 'n@s.test', fromName: '' }),
      enqueueStep: async (runId, stepIndex, delayMs) => {
        pending.push({ runId, stepIndex, delayMs });
      },
      resolveEmailBranding: branding.resolve,
      resolveDefaultChannelId: async () => db.systemDefaultChannelId,
    });
    const aid = await makeActive();
    const sub = db.em().create(NewsletterSubscriber, { email: 'z@x.test', status: 'active' });
    await db.em().flush();
    const runId = await brandedSvc.enrol(aid, sub.id);
    // The step runs in a worker: the automation is read back from its row.
    db.em().clear();

    await brandedSvc.processStep(runId!, 0);

    expect(provider.sent.map((m) => m.subject)).toEqual(['A']);
    expect(branding.asked).toEqual([db.systemDefaultChannelId]);
  });

  /**
   * Issue #1897 — the re-entry policy. `once`: a subscriber goes through the
   * automation one time; a running or completed run refuses a new one, and
   * only a cancelled run lets the subscriber in again. `every_trigger`: every
   * new match after the previous run ended starts a new run; only a second
   * *open* run is refused, so a double trigger still enrols once.
   */
  describe('re-entry policy (issue #1897)', () => {
    const ONE_SEND: AutomationStep[] = [{ type: 'send', subject: 'Hello', content: tree('Hello') }];

    async function subscriber(email: string): Promise<string> {
      const sub = db.em().create(NewsletterSubscriber, { email, status: 'active' });
      await db.em().flush();
      return sub.id;
    }

    /** Drive a run to its end through the step engine, as the worker would. */
    async function complete(runId: string): Promise<void> {
      await svc.processStep(runId, 0);
      db.em().clear();
      expect((await db.em().findOneOrFail(NewsletterAutomationRun, { id: runId })).status).toBe('completed');
    }

    async function runsOf(automationId: string, subscriberId: string) {
      db.em().clear();
      return db.em().find(NewsletterAutomationRun, { automationId, subscriberId });
    }

    it('once: a completed run refuses a new one', async () => {
      const aid = await makeActive('once', ONE_SEND);
      const sid = await subscriber('once-done@x.test');
      const first = await svc.enrol(aid, sid);
      await complete(first!);

      expect(await svc.enrol(aid, sid)).toBeNull();
      expect(await runsOf(aid, sid)).toHaveLength(1);
      expect(provider.sent).toHaveLength(1);
    });

    it('once: a running run refuses a new one', async () => {
      const aid = await makeActive('once');
      const sid = await subscriber('once-open@x.test');
      expect(await svc.enrol(aid, sid)).not.toBeNull();
      expect(await svc.enrol(aid, sid)).toBeNull();
    });

    it('once: a cancelled run lets the subscriber in again', async () => {
      const aid = await makeActive('once', ONE_SEND);
      const sid = await subscriber('once-cancelled@x.test');
      await svc.enrol(aid, sid);
      await svc.cancelRunsForSubscriber(sid);
      expect(await svc.enrol(aid, sid)).not.toBeNull();
    });

    it('once: a double trigger enrols once', async () => {
      const aid = await makeActive('once');
      const sid = await subscriber('once-double@x.test');
      const ids = await Promise.all([svc.enrol(aid, sid), svc.enrol(aid, sid)]);
      expect(ids.filter((id) => id !== null)).toHaveLength(1);
      expect(await runsOf(aid, sid)).toHaveLength(1);
    });

    it('every_trigger: a re-trigger after a completed run starts a new run that sends again', async () => {
      const aid = await makeActive('every_trigger', ONE_SEND);
      const sid = await subscriber('every-again@x.test');
      const first = await svc.enrol(aid, sid);
      await complete(first!);

      const second = await svc.enrol(aid, sid);
      expect(second).not.toBeNull();
      expect(second).not.toBe(first);
      await complete(second!);

      expect((await runsOf(aid, sid)).map((r) => r.status)).toEqual(['completed', 'completed']);
      expect(provider.sent.map((m) => m.subject)).toEqual(['Hello', 'Hello']);
    });

    it('every_trigger: a re-trigger while a run is open is refused', async () => {
      const aid = await makeActive('every_trigger');
      const sid = await subscriber('every-open@x.test');
      expect(await svc.enrol(aid, sid)).not.toBeNull();
      expect(await svc.enrol(aid, sid)).toBeNull();
      expect(await runsOf(aid, sid)).toHaveLength(1);
    });

    it('every_trigger: a double trigger enrols once', async () => {
      const aid = await makeActive('every_trigger');
      const sid = await subscriber('every-double@x.test');
      const ids = await Promise.all([svc.enrol(aid, sid), svc.enrol(aid, sid)]);
      expect(ids.filter((id) => id !== null)).toHaveLength(1);
      expect(await runsOf(aid, sid)).toHaveLength(1);
    });

    it('every_trigger: a subscriber transition re-enrols after the previous run completed', async () => {
      const aid = await makeActive('every_trigger', ONE_SEND);
      const sid = await subscriber('every-transition@x.test');
      const becameActive = {
        subscriberId: sid,
        previousStatus: 'unsubscribed' as const,
        status: 'active' as const,
        tagIdsBefore: [],
        tagIdsAfter: [],
      };
      // Other active automations may match `all` too; only this one is read.
      await svc.enrolMatching(becameActive);
      const [first] = await runsOf(aid, sid);
      await complete(first!.id);

      await svc.enrolMatching(becameActive);
      const runs = await runsOf(aid, sid);
      expect(runs.map((r) => r.status).sort()).toEqual(['active', 'completed']);
    });
  });
});
