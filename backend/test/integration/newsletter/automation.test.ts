import { randomUUID } from 'node:crypto';
// `dist`, not `src`: `NewsletterSubscriber` is a `@TransitivelyScoped` parent since feature 196
// (`NewsletterSubscriberConsent` names it), and the platform resolves a tenant chain by class
// name, so a second copy of the class loaded from source is refused at ORM init. The services
// below are the module instance the composed platform already holds (`check:singleton-identity`).
import { Migration20261224T221500NewsletterAutomationStepIds } from '@endora-commerce/mod-newsletter/migrations';
import { NewsletterEmailBlockService } from '../../../../packages/modules/newsletter/dist/backend/services/email-block.service.js';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';
import { newsletterTestCommandBus } from '../../helpers/newsletter-command-bus.js';
import { NewsletterTokenHelper } from '../../../../packages/modules/newsletter/dist/backend/services/token.helper.js';
import { NewsletterOptInService } from '../../../../packages/modules/newsletter/dist/backend/services/opt-in.service.js';
import { NewsletterContentService } from '../../../../packages/modules/newsletter/dist/backend/services/content.service.js';
import { NewsletterAudienceResolver } from '../../../../packages/modules/newsletter/dist/backend/services/audience-resolver.js';
import { NewsletterAutomationService } from '../../../../packages/modules/newsletter/dist/backend/services/automation.service.js';
import { InMemoryNewsletterProvider } from '../../../../packages/modules/newsletter/dist/backend/services/provider/console-provider.js';
import type { SettingsService } from '../../../src/kernel/settings/settings.service.js';
import { SettingsService as KernelSettingsService } from '../../../src/kernel/settings/settings.service.js';
import { BrandingService } from '../../../../packages/modules/transactional_emails/src/backend/services/branding.service.js';
import { automationDetailSchema, type AutomationStep, type ReentryPolicy } from '@endora-commerce/contracts';
import { NewsletterAutomationRun, NewsletterSendRecord, NewsletterSubscriber, NewsletterSuppression } from '../../helpers/package-entities.js';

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
  /** The automations whose waiting subscribers a worker is asked to queue. */
  let resumed: string[];

  beforeAll(async () => {
    db = await setupTestDb();
  });
  afterAll(async () => {
    await db.close();
  });
  beforeEach(async () => {
    await db.beginTx();
    provider = new InMemoryNewsletterProvider();
    resumed = [];
    pending = [];
    const optIn = new NewsletterOptInService({} as unknown as SettingsService, new NewsletterTokenHelper('s'));
    const blocks = new NewsletterEmailBlockService(() => db.em(), newsletterTestCommandBus(() => db.em()));
    svc = new NewsletterAutomationService({
      audience: new NewsletterAudienceResolver(() => db.em(), async () => null),
      resolveEmbeds: (language) => blocks.resolveEmbeds(language),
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
      enqueueResume: async (automationId) => {
        resumed.push(automationId);
      },
      requeueStep: async (runId, stepIndex) => {
        pending.push({ runId, stepIndex, delayMs: 0 });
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
    resumed = []; // Nobody is waiting in it yet.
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

  it('sends the default footer with the newsletter subscription reason', async () => {
    const content = {
      root: { props: {} },
      content: [{ type: 'transactional_emails.EmailInsertBlock', props: { id: 'f', code: 'newsletter_default_footer' } }],
      zones: {},
    };
    const aid = await makeActive('once', [{ type: 'send', subject: 'Welcome', content }]);
    const sub = db.em().create(NewsletterSubscriber, { email: 'a@x.test', status: 'active' });
    await db.em().flush();
    const runId = await svc.enrol(aid, sub.id);
    await svc.processStep(runId!, 0);

    expect(provider.sent).toHaveLength(1);
    const [message] = provider.sent;
    expect(message?.html).toContain('<hr');
    expect(message?.html).toContain('this address is subscribed to our newsletter');
    expect(message?.text).toContain('this address is subscribed to our newsletter');
    expect(message?.text).toContain('Unsubscribe: u?');
  });

  it('asks for the product links of the automation\'s channel and language (issue #3269)', async () => {
    const asked: unknown[] = [];
    svc = new NewsletterAutomationService({
      audience: new NewsletterAudienceResolver(() => db.em(), async () => null),
      ...(svc as unknown as { deps: ConstructorParameters<typeof NewsletterAutomationService>[0] }).deps,
      content: new NewsletterContentService({
        catalogLinks: async (input) => {
          asked.push(input);
          return { products: new Map([['p1', 'https://shop.test/pl/p/wiertarka']]), categories: new Map() };
        },
      }),
    });
    const content = { root: { props: {} }, content: [{ type: 'catalog.EmailProductCard', props: { id: 'p', productId: 'p1', productSlug: 'drill', href: '', ctaLabel: 'View' } }], zones: {} };
    const { id, version } = await svc.create({
      name: 'Links',
      triggerType: 'all',
      salesChannelId: db.systemDefaultChannelId,
      language: 'pl-PL',
      reentryPolicy: 'once',
      steps: [{ type: 'send', subject: 'S', content }],
    });
    await svc.activate(id, version);
    const subs = ['a', 'b'].map((name) => db.em().create(NewsletterSubscriber, { email: `${name}@x.test`, status: 'active' }));
    await db.em().flush();
    for (const sub of subs) await svc.processStep((await svc.enrol(id, sub.id))!, 0);

    // One lookup for both of them.
    expect(provider.sent).toHaveLength(2);
    expect(asked).toEqual([{ productIds: ['p1'], categoryIds: [], salesChannelId: db.systemDefaultChannelId, language: 'pl-PL' }]);
    expect(provider.sent[0]?.html).toContain('href="https://shop.test/pl/p/wiertarka"');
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

    // Three days later: drain step 2 (send B) -> completes.
    pending = [];
    await db.em().execute(`update "newsletter_automation_runs" set "next_step_at" = now() where "id" = ?`, [runId]);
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
      audience: new NewsletterAudienceResolver(() => db.em(), async () => null),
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
      enqueueResume: async () => undefined,
      requeueStep: async () => undefined,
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
        closedBefore: [],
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

  /**
   * Issue #3169 — a paused automation holds the subscribers already in it. They
   * stay at their step, whatever is done to the list meanwhile, and go on from
   * it once the automation is active again; nothing is sent twice.
   */
  describe('pause and resume (issue #3169)', () => {
    const DAY = 86_400_000;
    const send = (subject: string): AutomationStep => ({ type: 'send', subject, content: tree(subject) });
    const wait = (days: number): AutomationStep => ({ type: 'wait', days });
    let seq = 0;

    async function subscriber(): Promise<string> {
      const sub = db.em().create(NewsletterSubscriber, { email: `pause-${(seq += 1)}@x.test`, status: 'active' });
      await db.em().flush();
      return sub.id;
    }
    const subjects = () => provider.sent.map((m) => m.subject);
    const runOf = async (id: string) => {
      db.em().clear();
      return db.em().findOneOrFail(NewsletterAutomationRun, { id });
    };
    const pause = async (id: string) => svc.pause(id, (await svc.get(id)).version);
    /** Activates, and does what the worker of the resume queue does then. */
    const activate = async (id: string) => {
      const activated = await svc.activate(id, (await svc.get(id)).version);
      for (const queued of resumed.splice(0)) await svc.resumeRuns(queued);
      return activated;
    };
    /** Runs the queued jobs that are due, and those they queue, as the worker would. */
    async function drain(): Promise<void> {
      for (;;) {
        const due = pending.findIndex((job) => job.delayMs === 0);
        if (due < 0) return;
        const [job] = pending.splice(due, 1);
        db.em().clear();
        await svc.processStep(job!.runId, job!.stepIndex);
      }
    }
    /** Lets `days` pass for a run: its step falls due that much earlier. */
    async function pass(runId: string, days: number): Promise<void> {
      await db.em().execute(
        `update "newsletter_automation_runs" set "next_step_at" = "next_step_at" - make_interval(days => ?) where "id" = ?`,
        [days, runId],
      );
      for (const job of pending.filter((candidate) => candidate.runId === runId)) {
        job.delayMs = Math.max(0, job.delayMs - days * DAY);
      }
    }
    /** An automation whose one run has sent A and waits three days for the step after the wait. */
    async function waiting(steps: AutomationStep[] = STEPS): Promise<{ aid: string; runId: string; steps: AutomationStep[] }> {
      const aid = await makeActive('once', steps);
      const runId = (await svc.enrol(aid, await subscriber()))!;
      await drain();
      expect(subjects()).toEqual(['A']);
      expect((await runOf(runId)).currentStep).toBe(2);
      return { aid, runId, steps: (await svc.get(aid)).steps };
    }
    const edit = async (id: string, steps: AutomationStep[]) =>
      svc.update(id, { expectedVersion: (await svc.get(id)).version, steps });

    it('gives every step an id, and keeps it through an edit', async () => {
      const { aid, steps } = await waiting();
      expect(new Set(steps.map((step) => step.id)).size).toBe(3);
      await pause(aid);
      const edited = await edit(aid, [steps[0]!, steps[1]!, wait(1), { ...steps[2]!, subject: 'B2' } as AutomationStep]);
      expect(edited.steps.map((step) => step.id)).toEqual([steps[0]!.id, steps[1]!.id, expect.any(String), steps[2]!.id]);
    });

    it('sends nothing that falls due during the pause, and sends it once, at once, after the activation', async () => {
      const { aid, runId } = await waiting();
      await pause(aid);
      await pass(runId, 5);
      await drain();
      expect(subjects()).toEqual(['A']);
      expect(await runOf(runId)).toMatchObject({ status: 'active', currentStep: 2 });

      await activate(aid);
      expect(pending).toEqual([{ runId, stepIndex: 2, delayMs: 0 }]);
      await drain();
      expect(subjects()).toEqual(['A', 'B']);
      expect((await runOf(runId)).status).toBe('completed');
    });

    describe('a step whose job was lost (issue #3185)', () => {
      const MINUTES = 1 / (24 * 60);

      it('is queued again once it is overdue, and sent once', async () => {
        const { runId } = await waiting();
        pending = [];
        await pass(runId, 3);
        await svc.requeueLostSteps();
        expect(pending.filter((job) => job.runId === runId)).toEqual([]);

        await pass(runId, 1);
        await svc.requeueLostSteps();
        // The lost job turns up after all: two jobs for one step.
        expect(pending).toContainEqual({ runId, stepIndex: 2, delayMs: 0 });
        pending.push({ runId, stepIndex: 2, delayMs: 0 });
        await drain();
        expect(subjects()).toEqual(['A', 'B']);
        expect((await runOf(runId)).status).toBe('completed');
        await svc.requeueLostSteps();
        expect(pending).toEqual([]);
      });

      it('is queued again when it is the first one', async () => {
        const runId = (await svc.enrol(await makeActive(), await subscriber()))!;
        pending = [];
        await svc.requeueLostSteps();
        expect(pending).toEqual([]);
        await svc.requeueLostSteps(new Date(Date.now() + 16 * MINUTES * DAY));
        expect(pending).toContainEqual({ runId, stepIndex: 0, delayMs: 0 });
      });

      it('is not sent when it is more than seven days late: the run ends, and is counted', async () => {
        const { aid, runId } = await waiting();
        pending = [];
        await pass(runId, 3 + 8);
        await svc.requeueLostSteps();
        await drain();
        expect(subjects()).toEqual(['A']);
        const run = await runOf(runId);
        expect(run).toMatchObject({ status: 'expired', currentStep: 2 });
        expect((await svc.get(aid)).runs).toEqual({ active: 0, completed: 0, cancelled: 0, expired: 1 });
        // Once per subscriber: they had their run.
        expect(await svc.enrol(aid, run.subscriberId)).toBeNull();
      });

      it('is sent when it is six days late', async () => {
        const { runId } = await waiting();
        pending = [];
        await pass(runId, 3 + 6);
        await svc.requeueLostSteps();
        await drain();
        expect(subjects()).toEqual(['A', 'B']);
      });

      it('is not sent to a subscriber who left, or whose address was suppressed, in between', async () => {
        for (const leave of ['unsubscribed', 'suppressed'] as const) {
          provider.sent.length = 0;
          const { aid, runId } = await waiting();
          pending = [];
          await pass(runId, 4);
          const { subscriberId } = await runOf(runId);
          const sub = await db.em().findOneOrFail(NewsletterSubscriber, { id: subscriberId });
          if (leave === 'unsubscribed') sub.status = 'unsubscribed';
          else db.em().create(NewsletterSuppression, { email: sub.email, reason: 'bounce' });
          await db.em().flush();
          await svc.requeueLostSteps();
          await drain();
          expect(subjects(), leave).toEqual(['A']);
          expect((await runOf(runId)).status).toBe('cancelled');
          expect((await svc.get(aid)).runs).toEqual({ active: 0, completed: 0, cancelled: 1, expired: 0 });
        }
      });

      it('counts no time of a pause: after a long one the due step is sent, also by the repair', async () => {
        const { aid, runId } = await waiting();
        await pause(aid);
        await pass(runId, 60);
        await activate(aid);
        pending = [];
        await svc.requeueLostSteps(new Date(Date.now() + 16 * MINUTES * DAY));
        await drain();
        expect(subjects()).toEqual(['A', 'B']);
      });

      it('is left alone while the automation is paused', async () => {
        const { aid, runId } = await waiting();
        await pause(aid);
        pending = [];
        await pass(runId, 5);
        await svc.requeueLostSteps();
        await svc.resumeRuns(aid);
        expect(pending).toEqual([]);
      });

      it.each<[string, () => Promise<void>]>([
        ['refuses the job', () => Promise.reject(new Error('Redis is away'))],
        // What the platform's client does while Redis is away.
        ['does not answer', () => new Promise(() => {})],
      ])('activates when the queue %s, and queues the due step afterwards', async (_label, unreachable) => {
        const { aid, runId } = await waiting();
        await pause(aid);
        pending = [];
        await pass(runId, 5);
        const { deps } = svc as unknown as { deps: { enqueueResume: unknown } };
        deps.enqueueResume = unreachable;
        expect((await activate(aid)).status).toBe('active');
        expect(pending).toEqual([]);
        await svc.requeueLostSteps(new Date(Date.now() + 16 * MINUTES * DAY));
        await drain();
        expect(subjects()).toEqual(['A', 'B']);
      });
    });

    it('sends a step that is stored without an id, once (issue #3185)', async () => {
      const aid = await makeActive('once', [send('A'), wait(3), send('B')]);
      await db.em().execute(
        `update "newsletter_automations" set "steps" = (select jsonb_agg(s - 'id') from jsonb_array_elements("steps") s) where "id" = ?`,
        [aid],
      );
      db.em().clear();
      const runId = (await svc.enrol(aid, await subscriber()))!;
      await svc.processStep(runId, 0);
      // As when the worker stopped between the e-mail and the step after it.
      await db.em().execute(`update "newsletter_automation_runs" set "current_step" = 0 where "id" = ?`, [runId]);
      db.em().clear();
      await svc.processStep(runId, 0);
      expect(subjects()).toEqual(['A']);
    });

    it('keeps the time of a delay that ends after the activation', async () => {
      const { aid, runId } = await waiting();
      const due = (await runOf(runId)).nextStepAt;
      await pause(aid);
      await pass(runId, 1);
      await activate(aid);

      expect(pending.at(-1)!.delayMs).toBeGreaterThan(2 * DAY - 60_000);
      expect(pending.at(-1)!.delayMs).toBeLessThanOrEqual(2 * DAY);
      expect((await runOf(runId)).nextStepAt!.getTime()).toBe(due!.getTime() - DAY);
      await drain();
      expect(subjects()).toEqual(['A']);
    });

    it('a long pause ends in one late e-mail, and the next one after its own wait', async () => {
      const { aid, runId } = await waiting([send('A'), wait(3), send('B'), wait(3), send('C')]);
      await pause(aid);
      await pass(runId, 90);
      await activate(aid);
      await drain();
      expect(subjects()).toEqual(['A', 'B']);
      await pass(runId, 3);
      await drain();
      expect(subjects()).toEqual(['A', 'B', 'C']);
    });

    it('pausing and activating twice sends each step once', async () => {
      const { aid, runId } = await waiting();
      for (let i = 0; i < 2; i += 1) {
        await pause(aid);
        await activate(aid);
      }
      await pass(runId, 3);
      expect(pending.length).toBeGreaterThan(1);
      await drain();
      expect(subjects()).toEqual(['A', 'B']);
    });

    it('says before the activation how many get their next message at once (issue #3185)', async () => {
      const { aid, runId } = await waiting();
      const sends = async () => {
        const [detail, { items }] = await Promise.all([svc.get(aid), svc.list()]);
        expect(items.find((item) => item.id === aid)!.sendsOnActivation).toBe(detail.sendsOnActivation);
        return detail.sendsOnActivation;
      };
      const others = [await subscriber(), await subscriber()];
      for (const other of others) await svc.enrol(aid, other);
      expect(await sends(), 'an active automation').toBe(0);
      await pause(aid);
      // Two wait for the first e-mail; the one that had it is in its wait.
      expect(await sends()).toBe(2);
      await pass(runId, 3);
      expect(await sends()).toBe(3);
      await db.em().nativeUpdate(NewsletterSubscriber, { id: others[0]! }, { status: 'unsubscribed' });
      expect(await sends()).toBe(2);

      const before = subjects().length;
      await activate(aid);
      await drain();
      expect(subjects().length - before).toBe(2);
      expect(await sends()).toBe(0);
    });

    it('holds a subscriber who had not got the first step yet, and lets nobody new in', async () => {
      const aid = await makeActive();
      const runId = (await svc.enrol(aid, await subscriber()))!;
      await pause(aid);
      await drain();
      expect(subjects()).toEqual([]);
      expect(await svc.enrol(aid, await subscriber())).toBeNull();
      await activate(aid);
      await drain();
      expect(subjects()).toEqual(['A']);
      expect((await runOf(runId)).currentStep).toBe(2);
    });

    it('sends nothing after it to a subscriber who unsubscribed during the pause', async () => {
      const { aid, runId } = await waiting();
      await pause(aid);
      await pass(runId, 5);
      const run = await runOf(runId);
      await db.em().nativeUpdate(NewsletterSubscriber, { id: run.subscriberId }, { status: 'unsubscribed' });
      await svc.cancelRunsForSubscriber(run.subscriberId);
      await activate(aid);
      await drain();
      expect(subjects()).toEqual(['A']);
      expect((await runOf(runId)).status).toBe('cancelled');
    });

    it('a job queued before an edit does not send a step early', async () => {
      const { aid, runId, steps } = await waiting([send('A'), wait(3), send('B'), wait(9), send('C')]);
      const stale = pending.splice(0);
      await pause(aid);
      await edit(aid, steps.slice(1));
      await activate(aid);
      await pass(runId, 3);
      await drain();
      expect(subjects()).toEqual(['A', 'B']);

      // C stands where the old job says, and is nine days away.
      expect((await runOf(runId)).currentStep).toBe(3);
      await svc.processStep(runId, 3);
      expect(stale).toHaveLength(1);
      expect(subjects()).toEqual(['A', 'B']);
      expect(pending.at(-1)!.delayMs).toBeGreaterThan(8 * DAY);
    });

    describe('the list is edited during the pause', () => {
      async function afterEdit(change: (steps: AutomationStep[]) => AutomationStep[], original?: AutomationStep[]) {
        const { aid, runId, steps } = await waiting(original);
        await pause(aid);
        await edit(aid, change(steps));
        await pass(runId, 5);
        await activate(aid);
        await drain();
        return runOf(runId);
      }

      it('the next step edited in place: its new content is sent', async () => {
        await afterEdit(([a, w, b]) => [a!, w!, { ...b!, subject: 'B2' } as AutomationStep]);
        expect(subjects()).toEqual(['A', 'B2']);
      });

      it('a step added before it: the added one is not sent', async () => {
        const run = await afterEdit((steps) => [send('NEW'), ...steps]);
        expect(subjects()).toEqual(['A', 'B']);
        expect(run.status).toBe('completed');
      });

      it('a step before it removed: nothing is skipped', async () => {
        const run = await afterEdit(([, w, b]) => [w!, b!]);
        expect(subjects()).toEqual(['A', 'B']);
        expect(run.status).toBe('completed');
      });

      it('the next step removed: the one that took its place is sent', async () => {
        await afterEdit(([a, w, , c]) => [a!, w!, c!], [send('A'), wait(3), send('B'), send('C')]);
        expect(subjects()).toEqual(['A', 'C']);
      });

      it('the list is shorter, with a step of its own left: it is sent', async () => {
        await afterEdit((steps) => [steps[4]!], [send('A'), wait(3), send('B'), wait(3), send('C')]);
        expect(subjects()).toEqual(['A', 'C']);
      });

      it('nothing of its own is left: the run is completed and nothing is sent', async () => {
        const run = await afterEdit(([a]) => [a!]);
        expect(subjects()).toEqual(['A']);
        expect(run.status).toBe('completed');
      });

      it('a step already sent and moved behind it is not sent again', async () => {
        await afterEdit(([a, w, b]) => [w!, b!, a!]);
        expect(subjects()).toEqual(['A', 'B']);
      });
    });

    it('a pause and an edit while a step is being sent: the run stays where the edit put it', async () => {
      const { aid, runId, steps } = await waiting([send('A'), wait(3), send('B'), send('C')]);
      await pass(runId, 3);
      const original = provider.send.bind(provider);
      provider.send = async (message) => {
        provider.send = original;
        const result = await original(message);
        await pause(aid);
        await edit(aid, [send('NEW'), ...steps]);
        return result;
      };
      await drain();
      expect(subjects()).toEqual(['A', 'B']);
      expect(await runOf(runId)).toMatchObject({ status: 'active', currentStep: 3 });

      await activate(aid);
      await drain();
      expect(subjects()).toEqual(['A', 'B', 'C']);
      expect((await runOf(runId)).status).toBe('completed');
    });
  });

  describe('an e-mail that is not sent at once (issue #3501)', () => {
    async function begun(steps: AutomationStep[] = STEPS): Promise<{ aid: string; runId: string }> {
      const aid = await makeActive('once', steps);
      const subscriber = db.em().create(NewsletterSubscriber, { email: `late-${randomUUID()}@x.test`, status: 'active' });
      await db.em().flush();
      const runId = (await svc.enrol(aid, subscriber.id))!;
      pending = [];
      return { aid, runId };
    }
    /** The same service with some of its parts replaced. */
    const withDeps = (over: Partial<ConstructorParameters<typeof NewsletterAutomationService>[0]>) =>
      new NewsletterAutomationService({
        audience: new NewsletterAudienceResolver(() => db.em(), async () => null),
        ...(svc as unknown as { deps: ConstructorParameters<typeof NewsletterAutomationService>[0] }).deps,
        ...over,
      });
    const unreachable = async (): Promise<never> => {
      throw new Error('settings unreachable');
    };
    const recordOf = (runId: string) => db.em().findOneOrFail(NewsletterSendRecord, { automationRunId: runId }, { refresh: true });
    const runOf = (id: string) => db.em().findOneOrFail(NewsletterAutomationRun, { id }, { refresh: true });

    it.each([
      ['the provider', { resolveProvider: unreachable }],
      ['the sender', { resolveSender: unreachable }],
      ['the blocks', { resolveEmbeds: unreachable }],
    ])('is sent by the retry after an error in %s, and the subscriber waits for it', async (_what, over) => {
      const { runId } = await begun();
      await expect(withDeps(over).processStep(runId, 0)).rejects.toThrow('settings unreachable');
      expect((await runOf(runId)).currentStep).toBe(0);
      const record = await recordOf(runId);
      expect(record.status).toBe('queued');
      expect(record.claimedUntil ?? null).toBeNull();
      expect(pending).toEqual([]);

      await svc.processStep(runId, 0);
      expect(provider.sent.map((m) => m.subject)).toEqual(['A']);
      expect((await recordOf(runId)).status).toBe('sent');
      expect((await runOf(runId)).currentStep).toBe(1);
    });

    it('is sent by one job at a time: another comes back later and does not move the subscriber on', async () => {
      const { runId } = await begun();
      const send = provider.send.bind(provider);
      let meanwhile: unknown;
      provider.send = async (message) => {
        await svc.processStep(runId, 0);
        meanwhile = { pending: [...pending], step: (await runOf(runId)).currentStep };
        pending = [];
        return send(message);
      };
      await svc.processStep(runId, 0);
      expect(meanwhile).toEqual({ pending: [{ runId, stepIndex: 0, delayMs: expect.any(Number) }], step: 0 });
      expect((meanwhile as { pending: Array<{ delayMs: number }> }).pending[0]!.delayMs).toBeGreaterThan(14 * 60_000);
      expect(provider.sent).toHaveLength(1);
      expect((await runOf(runId)).currentStep).toBe(1);
      expect(pending).toEqual([{ runId, stepIndex: 1, delayMs: 0 }]);
    });

    it('is sent once the time of a job that stopped is over', async () => {
      const { runId } = await begun();
      await expect(withDeps({ resolveSender: unreachable }).processStep(runId, 0)).rejects.toThrow();
      await db.em().nativeUpdate(NewsletterSendRecord, { automationRunId: runId }, { claimToken: randomUUID(), claimedUntil: new Date(Date.now() + 60_000) });
      await svc.processStep(runId, 0);
      expect(provider.sent).toHaveLength(0);
      await db.em().nativeUpdate(NewsletterSendRecord, { automationRunId: runId }, { claimedUntil: new Date(Date.now() - 1_000) });
      await svc.processStep(runId, 0);
      expect(provider.sent).toHaveLength(1);
    });

    it('is marked failed after the last attempt, and the subscriber moves on', async () => {
      const { runId } = await begun();
      await expect(withDeps({ resolveSender: unreachable }).processStep(runId, 0)).rejects.toThrow();
      const record = await recordOf(runId);
      expect(await svc.giveUpStep(runId, 0, 'settings unreachable')).toBe(record.id);
      expect(await recordOf(runId)).toMatchObject({ status: 'failed', error: 'settings unreachable' });
      expect((await runOf(runId)).currentStep).toBe(1);
      expect(pending).toEqual([{ runId, stepIndex: 1, delayMs: 0 }]);
      // Late, or a second time: nothing.
      expect(await svc.giveUpStep(runId, 0, 'again')).toBeNull();
      expect(pending).toHaveLength(1);
    });

    it('is not given up while the automation is paused: it is sent after the activation', async () => {
      const { aid, runId } = await begun();
      await expect(withDeps({ resolveSender: unreachable }).processStep(runId, 0)).rejects.toThrow();
      await svc.pause(aid, (await svc.get(aid)).version);
      expect(await svc.giveUpStep(runId, 0, 'settings unreachable')).toBeNull();
      expect((await recordOf(runId)).status).toBe('queued');
      await svc.activate(aid, (await svc.get(aid)).version);
      await svc.processStep(runId, 0);
      expect(provider.sent).toHaveLength(1);
    });
  });

  it('the migration names the steps of a stored automation, and what its runs have sent (issue #3169)', async () => {
    const orm = db.em();
    const migrate = async (direction: 'up' | 'down') => {
      const migration = new Migration20261224T221500NewsletterAutomationStepIds(orm.getDriver() as never, orm.config);
      await migration[direction]();
      for (const query of migration.getQueries()) await orm.execute(query as string);
    };
    const aid = await makeActive();
    const sub = orm.create(NewsletterSubscriber, { email: 'migration@x.test', status: 'active' });
    await orm.flush();
    const runId = (await svc.enrol(aid, sub.id))!;
    await svc.processStep(runId, 0);

    await migrate('down');
    await orm.execute(`update newsletter_automations set steps = (select jsonb_agg(s - 'id') from jsonb_array_elements(steps) s) where id = ?`, [aid]);
    const before = (await orm.execute(`select steps, version from newsletter_automations where id = ?`, [aid])) as Array<{ steps: AutomationStep[]; version: number }>;
    await migrate('up');

    orm.clear();
    const after = await svc.get(aid);
    expect(before[0]!.steps.every((step) => step.id === undefined)).toBe(true);
    expect(after.steps.map(({ id: _id, ...step }) => step)).toEqual(before[0]!.steps);
    expect(new Set(after.steps.map((step) => step.id)).size).toBe(3);
    expect(after.version).toBe(before[0]!.version);
    const sent = await orm.execute(`select step_id from newsletter_send_records where automation_run_id = ?`, [runId]);
    expect(sent).toEqual([{ step_id: after.steps[0]!.id }]);

    // The run goes on where it was.
    await svc.processStep(runId, 1);
    expect(await orm.findOneOrFail(NewsletterAutomationRun, { id: runId }, { refresh: true })).toMatchObject({ status: 'active', currentStep: 2 });
  });
});
