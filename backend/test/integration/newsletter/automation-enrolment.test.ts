// `dist`, not `src`: `NewsletterSubscriber` is a `@TransitivelyScoped` parent since feature 196
// (`NewsletterSubscriberConsent` names it), and the platform resolves a tenant chain by class
// name, so a second copy of the class loaded from source is refused at ORM init. The services
// below are the module instance the composed platform already holds (`check:singleton-identity`).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MikroORM } from '@mikro-orm/postgresql';
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import {
  defineModuleErrorCodes,
  NEWSLETTER_HOOKABLE_ACTIONS as NL,
  type AutomationStep,
  type AutomationTriggerType,
} from '@endora-commerce/contracts';
import { CommandBus, CommandHookRefusal } from '@endora-commerce/platform/commands';
import { AuditLogService } from '@endora-commerce/platform/composition';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { EventBus } from '@endora-commerce/platform/events';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { sealedCommandHookRegistry } from '@endora-commerce/test-kit/command-hooks';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';
import { GIVES_MARKETING_CONSENT, newsletterConfirmationEmail, newsletterConsentDeps } from '../../helpers/newsletter-consents.js';
import { customerAccountPortsFor } from '../../helpers/customer-account-ports.js';
import { newsletterTestCommandBus } from '../../helpers/newsletter-command-bus.js';
import { InMemoryMailer } from '../../../../packages/modules/email/src/backend/services/mailer.js';
import { manifest } from '../../../../packages/modules/newsletter/src/manifest.js';
import { NewsletterTokenHelper } from '../../../../packages/modules/newsletter/dist/backend/services/token.helper.js';
import { NewsletterOptInService } from '../../../../packages/modules/newsletter/dist/backend/services/opt-in.service.js';
import { NewsletterContentService } from '../../../../packages/modules/newsletter/dist/backend/services/content.service.js';
import { NewsletterAudienceResolver } from '../../../../packages/modules/newsletter/dist/backend/services/audience-resolver.js';
import { NewsletterAutomationService } from '../../../../packages/modules/newsletter/dist/backend/services/automation.service.js';
import { NewsletterSubscriberService } from '../../../../packages/modules/newsletter/dist/backend/services/subscriber.service.js';
import { InMemoryNewsletterProvider } from '../../../../packages/modules/newsletter/dist/backend/services/provider/console-provider.js';
import type { SettingsService } from '../../../src/kernel/settings/settings.service.js';
import { NewsletterAutomationRun, NewsletterSendRecord, NewsletterSubscriber, NewsletterTag } from '../../helpers/package-entities.js';

/**
 * Issue #1833 — an active automation enrols the subscribers its trigger
 * matches **through the public subscriber flow**, never through a direct
 * `enrol()` call:
 *
 *  - `all` enrols a subscriber the moment it becomes `active` — on a single
 *    opt-in subscribe, or on a double opt-in confirmation; a `pending` one is
 *    not enrolled;
 *  - `tag` / `tag_list` enrol an active subscriber that carries, or is newly
 *    given, one of the trigger's tags;
 *  - a subscriber that was already active and gains nothing the trigger asks
 *    for is not enrolled by re-submitting the form, and activating an
 *    automation does not back-fill the subscribers that already match;
 *  - a paused automation, a suppressed address and a rolled-back write enrol
 *    nobody.
 */

const STEPS: AutomationStep[] = [
  {
    type: 'send',
    subject: 'Welcome',
    content: { root: { props: {} }, content: [], zones: {} },
  },
];

class FakeSettings {
  mode: 'single' | 'double' = 'single';
  async get<T>(code: string, _channelId: string, schema: z.ZodType<T>): Promise<T> {
    if (code === 'newsletter.opt_in_mode') return schema.parse(this.mode);
    if (code === 'newsletter.confirm_ttl_hours') return schema.parse(168);
    return schema.parse('' as unknown);
  }
}

const ACME = defineModuleErrorCodes(['ACME_REFUSED']);

describe('newsletter automation enrolment (issue #1833)', () => {
  let db: TestDb;
  let settings: FakeSettings;
  let enqueued: Array<{ runId: string; stepIndex: number; delayMs: number }>;
  let automations: NewsletterAutomationService;
  let provider: InMemoryNewsletterProvider;
  let requeued: string[];
  let defaultChannel: () => Promise<string | null>;
  const stamp = Date.now().toString(36);
  let seq = 0;
  const email = (): string => `e1833-${stamp}-${(seq += 1)}@example.test`;

  beforeAll(async () => {
    db = await setupTestDb();
  });
  afterAll(async () => {
    await db.close();
  });
  beforeEach(async () => {
    await db.beginTx();
    // Another file's committed active automation would enrol these subscribers
    // too; inside this rolled-back transaction only this file's own count.
    await db.em().execute(`update "newsletter_automations" set "status" = 'paused' where "status" = 'active'`);
    settings = new FakeSettings();
    enqueued = [];
    requeued = [];
    defaultChannel = async () => db.systemDefaultChannelId;
    const optIn = new NewsletterOptInService(settings as unknown as SettingsService, new NewsletterTokenHelper('s'));
    provider = new InMemoryNewsletterProvider();
    automations = new NewsletterAutomationService({
      emFactory: () => db.em(),
      audience: new NewsletterAudienceResolver(() => db.em(), () => defaultChannel()),
      resolveDefaultChannelId: () => defaultChannel(),
      commandBus: newsletterTestCommandBus(() => db.em()),
      content: new NewsletterContentService(),
      optIn,
      links: { confirm: (t) => `c?${t}`, unsubscribe: (t) => `u?${t}` },
      resolveProvider: async () => provider,
      resolveSender: async () => ({ fromEmail: 'n@s.test', fromName: '' }),
      enqueueStep: async (runId, stepIndex, delayMs) => {
        enqueued.push({ runId, stepIndex, delayMs });
      },
      enqueueResume: async () => undefined,
      requeueStep: async (runId) => {
        requeued.push(runId);
      },
    });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await db.rollbackTx();
  });

  function subscriberService(commandBus: CommandBus = newsletterTestCommandBus(() => db.em())): NewsletterSubscriberService {
    const optIn = new NewsletterOptInService(settings as unknown as SettingsService, new NewsletterTokenHelper('s'));
    return new NewsletterSubscriberService({
      emFactory: () => db.em(),
      optIn,
      ...newsletterConsentDeps(() => db.em()),
      customerAccounts: customerAccountPortsFor(() => db.em()).read,
      confirmationEmail: newsletterConfirmationEmail(() => db.em(), optIn, new InMemoryMailer()),
      commandBus,
      enrolAutomations: (transition) => automations.enrolMatching(transition),
      automationsClosedTo: (subscriberId) => automations.closedTo(subscriberId),
    });
  }

  /** A bus whose hook registry vetoes every subscribe in its `beforeCommit` phase. */
  function vetoingBus(): CommandBus {
    const registry = sealedCommandHookRegistry({
      hookableActions: (manifest.hookableActions ?? []).map((declaration) => ({ moduleId: 'newsletter', ...declaration })),
      moduleDependencies: { acme: ['newsletter'] },
      hooks: [
        {
          moduleId: 'acme',
          entries: [
            {
              id: 'refuse',
              on: NL.subscribe,
              phase: 'beforeCommit',
              handler: async () => {
                throw new CommandHookRefusal(409, ACME.ACME_REFUSED, 'Refused.');
              },
            },
          ],
        },
      ],
      isPresent: () => true,
    });
    const orm = { em: { fork: () => db.em() } } as unknown as MikroORM;
    const bus = new CommandBus(orm, new AuditLogService(() => db.em()), new EventBus(), { hooks: registry });
    return { run: (command) => withSystemScope('newsletter #1833 veto', () => bus.run(command)) } as CommandBus;
  }

  async function seedTag(suffix: string): Promise<{ id: string; code: string }> {
    const code = `e1833-${stamp}-${suffix}`;
    const tag = db.em().create(NewsletterTag, { code, name: code });
    await db.em().persist(tag).flush();
    return { id: tag.id, code };
  }

  async function activeAutomation(
    triggerType: AutomationTriggerType,
    triggerTagIds: string[] = [],
    more: Partial<Parameters<NewsletterAutomationService['create']>[0]> = {},
  ): Promise<string> {
    const created = await automations.create({
      name: `#1833 ${triggerType}`,
      triggerType,
      triggerTagIds,
      language: 'en-US',
      reentryPolicy: 'once',
      steps: STEPS,
      ...more,
    });
    await automations.activate(created.id, created.version);
    return created.id;
  }

  async function runsOf(automationId: string): Promise<string[]> {
    const runs = await db.em().find(NewsletterAutomationRun, { automationId });
    return runs.map((run) => run.subscriberId).sort();
  }

  /** The sign-up whose link the subscriber was sent last. */
  async function waitingId(address: string): Promise<string | null> {
    return (await db.em().findOneOrFail(NewsletterSubscriber, { email: address }, { refresh: true })).pendingSignup?.id ?? null;
  }

  async function idOf(address: string): Promise<string> {
    return (await db.em().findOneOrFail(NewsletterSubscriber, { email: address })).id;
  }

  it('`all` enrols a single opt-in subscriber at subscribe and enqueues step 0', async () => {
    const automationId = await activeAutomation('all');
    const address = email();

    expect(await subscriberService().subscribe({ email: address, salesChannelId: null, consents: GIVES_MARKETING_CONSENT })).toEqual({ status: 'active' });

    const subscriberId = await idOf(address);
    expect(await runsOf(automationId)).toEqual([subscriberId]);
    expect(enqueued).toEqual([{ runId: expect.any(String), stepIndex: 0, delayMs: 0 }]);
  });

  it('`all` does not enrol a pending double opt-in subscriber, and enrols it on confirmation', async () => {
    settings.mode = 'double';
    const automationId = await activeAutomation('all');
    const service = subscriberService();
    const address = email();

    expect(await service.subscribe({ email: address, salesChannelId: null, consents: GIVES_MARKETING_CONSENT })).toEqual({ status: 'pending' });
    expect(await runsOf(automationId)).toEqual([]);

    const subscriberId = await idOf(address);
    const signupId = await waitingId(address);
    await service.confirm(subscriberId, signupId);
    expect(await runsOf(automationId)).toEqual([subscriberId]);

    // A re-clicked confirmation link enrols nobody a second time.
    await service.confirm(subscriberId, signupId);
    expect(await runsOf(automationId)).toEqual([subscriberId]);
    expect(enqueued).toHaveLength(1);
  });

  it('`tag` enrols on a subscribe that carries the tag, and not on one that does not', async () => {
    const offers = await seedTag('offers');
    const automationId = await activeAutomation('tag', [offers.id]);
    const service = subscriberService();
    const tagged = email();
    const untagged = email();

    await service.subscribe({ email: tagged, salesChannelId: null, consents: GIVES_MARKETING_CONSENT, tags: [offers.code] });
    await service.subscribe({ email: untagged, salesChannelId: null, consents: GIVES_MARKETING_CONSENT });

    expect(await runsOf(automationId)).toEqual([await idOf(tagged)]);
  });

  it('`tag_list` enrols an already active subscriber when a re-subscribe adds one of its tags', async () => {
    const offers = await seedTag('list-offers');
    const events = await seedTag('list-events');
    const other = await seedTag('list-other');
    const automationId = await activeAutomation('tag_list', [offers.id, events.id]);
    const service = subscriberService();
    const address = email();

    await service.subscribe({ email: address, salesChannelId: null, consents: GIVES_MARKETING_CONSENT, tags: [other.code] });
    expect(await runsOf(automationId)).toEqual([]);

    await service.subscribe({ email: address, salesChannelId: null, consents: GIVES_MARKETING_CONSENT, tags: [events.code] });
    expect(await runsOf(automationId)).toEqual([await idOf(address)]);
  });

  it('`tag` enrols on confirmation a pending subscriber whose tags already match', async () => {
    settings.mode = 'double';
    const offers = await seedTag('confirm-offers');
    const automationId = await activeAutomation('tag', [offers.id]);
    const service = subscriberService();
    const address = email();

    await service.subscribe({ email: address, salesChannelId: null, consents: GIVES_MARKETING_CONSENT, tags: [offers.code] });
    expect(await runsOf(automationId)).toEqual([]);

    const subscriberId = await idOf(address);
    const signupId = await waitingId(address);
    await service.confirm(subscriberId, signupId);
    expect(await runsOf(automationId)).toEqual([subscriberId]);
  });

  it('does not back-fill: activation enrols nobody, and a re-subscribe that adds nothing matching enrols nobody', async () => {
    const offers = await seedTag('nobackfill');
    const service = subscriberService();
    const plain = email();
    const tagged = email();
    await service.subscribe({ email: plain, salesChannelId: null, consents: GIVES_MARKETING_CONSENT });
    await service.subscribe({ email: tagged, salesChannelId: null, consents: GIVES_MARKETING_CONSENT, tags: [offers.code] });

    const allId = await activeAutomation('all');
    const tagId = await activeAutomation('tag', [offers.id]);
    expect(await runsOf(allId)).toEqual([]);
    expect(await runsOf(tagId)).toEqual([]);

    await service.subscribe({ email: plain, salesChannelId: null, consents: GIVES_MARKETING_CONSENT });
    await service.subscribe({ email: tagged, salesChannelId: null, consents: GIVES_MARKETING_CONSENT, tags: [offers.code] });
    expect(await runsOf(allId)).toEqual([]);
    expect(await runsOf(tagId)).toEqual([]);
    expect(enqueued).toEqual([]);
  });

  it('enrols nobody into a paused automation', async () => {
    const automationId = await activeAutomation('all');
    const detail = await automations.get(automationId);
    await automations.pause(automationId, detail.version);

    await subscriberService().subscribe({ email: email(), salesChannelId: null, consents: GIVES_MARKETING_CONSENT });

    expect(await runsOf(automationId)).toEqual([]);
  });

  it('enrols nobody whose address is suppressed', async () => {
    const automationId = await activeAutomation('all');
    const service = subscriberService();
    const address = email();
    await service.suppress(address, 'bounce');

    expect(await service.subscribe({ email: address, salesChannelId: null, consents: GIVES_MARKETING_CONSENT })).toEqual({ status: 'active' });

    expect(await runsOf(automationId)).toEqual([]);
  });

  it('enrols nobody when the subscribe is rolled back', async () => {
    const automationId = await activeAutomation('all');
    const address = email();

    await expect(subscriberService(vetoingBus()).subscribe({ email: address, salesChannelId: null, consents: GIVES_MARKETING_CONSENT })).rejects.toMatchObject({
      statusCode: 409,
    });

    expect(await db.em().findOne(NewsletterSubscriber, { email: address })).toBeNull();
    expect(await runsOf(automationId)).toEqual([]);
    expect(enqueued).toEqual([]);
  });

  /** Issue #3590 — a marketing consent is given in one sales channel, and an automation writes in one. */
  describe('the sales channel of the consent', () => {
    let here: string;
    let there: string;
    let service: NewsletterSubscriberService;
    beforeEach(async () => {
      [here, there] = [await channel(), await channel()];
      service = subscriberService();
    });

    async function channel(): Promise<string> {
      const code = `c-${randomUUID().slice(0, 8)}`;
      const created = db.em().create(SalesChannel, {
        code, name: { en: code }, defaultLanguage: 'en', defaultCurrency: 'EUR', languages: ['en'], currencies: ['EUR'],
        active: true, systemDefault: false, version: 1,
      });
      await db.em().persist(created).flush();
      return created.id;
    }
    const signUp = async (address: string, salesChannelId: string | null, more: object = {}): Promise<string> => {
      await service.subscribe({ email: address, salesChannelId, consents: GIVES_MARKETING_CONSENT, ...more });
      return idOf(address);
    };
    /** Ends the consent of one channel, as its unbinding from the subscriber would. */
    const withdraw = (subscriberId: string, salesChannelId: string) =>
      db.em().execute(
        `update newsletter_subscriber_consents set withdrawn_at = now() where subscriber_id = ? and sales_channel_id = ? and withdrawn_at is null`,
        [subscriberId, salesChannelId],
      );
    const statusOf = async (automationId: string) =>
      (await db.em().find(NewsletterAutomationRun, { automationId }, { refresh: true })).map((run) => run.status);
    const step = async (index: number) => {
      db.em().clear();
      await automations.processStep(enqueued.at(-1)!.runId, index);
    };

    it('enrols nobody who consented only in another channel, whatever the trigger', async () => {
      const offers = await seedTag('channel-offers');
      const all = await activeAutomation('all', [], { salesChannelId: here });
      const byTag = await activeAutomation('tag', [offers.id], { salesChannelId: here });
      const inside = await signUp(email(), here, { tags: [offers.code] });
      await signUp(email(), there, { tags: [offers.code] });
      expect(await runsOf(all)).toEqual([inside]);
      expect(await runsOf(byTag)).toEqual([inside]);
    });

    describe('of an automation that names none', () => {
      const oneChannel = () => db.em().execute(`update sales_channels set active = false where id <> ?`, [db.systemDefaultChannelId]);
      const age = (automationId: string, days: number) =>
        db.em().execute(`update newsletter_automation_runs set next_step_at = now() - ? * interval '1 day' where automation_id = ?`, [days, automationId]);
      const found = async () => {
        requeued = [];
        await automations.requeueLostSteps();
        return requeued.length;
      };
      const choose = async (id: string, salesChannelId: string) => {
        const { version } = await automations.get(id);
        const paused = await automations.pause(id, version);
        const saved = await automations.update(id, { expectedVersion: paused.version, salesChannelId });
        await automations.activate(id, saved.version);
        await automations.resumeRuns(id);
      };

      it('writes to the subscribers of the default one, and holds the others', async () => {
        const id = await activeAutomation('all');
        await signUp(email(), db.systemDefaultChannelId);
        await step(0);
        expect(provider.sent).toHaveLength(1);
        await signUp(email(), there);
        const logged = [vi.spyOn(console, 'error'), vi.spyOn(console, 'warn')];
        await step(0);
        await step(0);
        expect(provider.sent).toHaveLength(1);
        // Waiting is no failure: nothing is logged, and no e-mail is recorded as failed or begun.
        for (const spy of logged) expect(spy).not.toHaveBeenCalled();
        expect(await db.em().count(NewsletterSendRecord, { automationRunId: enqueued.at(-1)!.runId })).toBe(0);
        expect((await automations.get(id)).runs).toEqual({ active: 1, completed: 1, cancelled: 0, expired: 0 });
        expect((await statusOf(id)).sort()).toEqual(['active', 'completed']);
        const { version } = await automations.get(id);
        expect((await automations.pause(id, version)).sendsOnActivation).toBe(0);
      });

      it('goes on with those whose consent fits once a channel is chosen, and ends the others', async () => {
        const id = await activeAutomation('all');
        const fits = await signUp(email(), there);
        await step(0);
        const other = await signUp(email(), here);
        await step(0);
        expect(provider.sent).toHaveLength(0);
        enqueued = [];
        await choose(id, there);
        const queued = [...enqueued];
        expect(queued).toHaveLength(2);
        for (const { runId, stepIndex } of queued) {
          db.em().clear();
          await automations.processStep(runId, stepIndex);
        }
        expect(provider.sent).toHaveLength(1);
        const runs = await db.em().find(NewsletterAutomationRun, { automationId: id }, { refresh: true });
        expect(Object.fromEntries(runs.map((run) => [run.subscriberId, run.status]))).toEqual({ [fits]: 'completed', [other]: 'cancelled' });
      });

      it('leaves a held step out of the repair until it is seven days late, and ends it then', async () => {
        const id = await activeAutomation('all');
        await signUp(email(), there);
        await step(0);
        await age(id, 6);
        expect(await found()).toBe(0);
        await step(0);
        expect(await statusOf(id)).toEqual(['active']);
        await age(id, 8);
        expect(await found()).toBe(1);
        await step(0);
        expect(await statusOf(id)).toEqual(['expired']);
        expect(provider.sent).toHaveLength(0);
      });

      it('goes on with one who signs up in the default channel meanwhile', async () => {
        const id = await activeAutomation('all');
        const address = email();
        await signUp(address, there);
        await step(0);
        await signUp(address, db.systemDefaultChannelId);
        await age(id, 1);
        expect(await found()).toBe(1);
        await step(0);
        expect(await statusOf(id)).toEqual(['completed']);
      });

      it('repairs the lost step of a subscriber it writes to, and a wait of one it holds', async () => {
        const id = await activeAutomation('all', [], { steps: [{ type: 'wait', days: 1 }, STEPS[0]!] });
        await signUp(email(), there);
        await age(id, 1);
        expect(await found()).toBe(1);
        await step(0);
        await age(id, 1);
        expect(await found()).toBe(0);
        await signUp(email(), db.systemDefaultChannelId);
        await db.em().execute(`update newsletter_automation_runs set next_step_at = now() - interval '1 day' where next_step_at is null and automation_id = ?`, [id]);
        expect(await found()).toBe(1);
        expect(await statusOf(id)).toEqual(['active', 'active']);
      });

      it('does not enrol an active subscriber who signs up elsewhere again', async () => {
        const address = email();
        await signUp(address, there);
        const id = await activeAutomation('all');
        await signUp(address, there);
        await signUp(address, here);
        expect(await runsOf(id)).toEqual([]);
        const reader = await signUp(address, db.systemDefaultChannelId);
        expect(await runsOf(id)).toEqual([reader]);
      });

      it('holds nobody in a shop with one channel', async () => {
        const id = await activeAutomation('all');
        await oneChannel();
        await signUp(email(), db.systemDefaultChannelId);
        await step(0);
        expect(provider.sent).toHaveLength(1);
        expect(await statusOf(id)).toEqual(['completed']);
        await signUp(email(), there);
        expect(await statusOf(id)).toEqual(['completed']);
      });

      it('goes by the new default channel once it changes while runs are held', async () => {
        const id = await activeAutomation('all', [], { steps: [STEPS[0]!, { type: 'wait', days: 1 }, STEPS[0]!] });
        const held = await signUp(email(), there);
        const run = enqueued.at(-1)!.runId;
        await step(0);
        expect(provider.sent).toHaveLength(0);
        defaultChannel = async () => there;
        const before = await signUp(email(), db.systemDefaultChannelId);
        await step(0);
        expect(provider.sent).toHaveLength(0);
        db.em().clear();
        await automations.processStep(run, 0);
        expect(provider.sent).toHaveLength(1);
        const at = await db.em().find(NewsletterAutomationRun, { automationId: id }, { refresh: true });
        expect(Object.fromEntries(at.map((r) => [r.subscriberId, [r.status, r.currentStep]]))).toEqual({ [held]: ['active', 1], [before]: ['active', 0] });
      });

      it('goes on with the runs under way when a shop with one channel opens a second', async () => {
        const id = await activeAutomation('all', [], { steps: [{ type: 'wait', days: 1 }, STEPS[0]!] });
        await oneChannel();
        await signUp(email(), db.systemDefaultChannelId);
        await step(0);
        await db.em().execute('update sales_channels set active = true where id = ?', [there]);
        await age(id, 1);
        await step(1);
        expect(provider.sent).toHaveLength(1);
        expect(await statusOf(id)).toEqual(['completed']);
      });

      it('repairs the lost steps of the automations that name a channel when the default one cannot be read', async () => {
        const none = await activeAutomation('all');
        const named = await activeAutomation('all', [], { salesChannelId: here });
        const address = email();
        await signUp(address, db.systemDefaultChannelId);
        await signUp(address, here);
        await age(none, 1);
        await age(named, 1);
        expect(await found()).toBe(2);
        const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        defaultChannel = async () => {
          throw new Error('down');
        };
        expect(await found()).toBe(1);
        const [run] = await db.em().find(NewsletterAutomationRun, { automationId: named });
        expect(requeued).toEqual([run!.id]);
        expect(logged).toHaveBeenCalledTimes(1);
      });
    });

    it.each([
      ['switched off', () => db.em().execute('update sales_channels set active = false where id = ?', [here])],
      ['deleted', () => db.em().execute('delete from sales_channels where id = ?', [here])],
    ])('goes on with its subscribers, and with no others, once its channel is %s', async (_state, change) => {
      const id = await activeAutomation('all', [], { salesChannelId: here });
      const address = email();
      const inside = await signUp(address, here);
      await change();
      await step(0);
      expect(provider.sent).toHaveLength(1);
      await signUp(email(), there);
      expect(await runsOf(id)).toEqual([inside]);
      expect(await statusOf(id)).toEqual(['completed']);
    });

    it('treats a subscriber with no marketing consent recorded as before', async () => {
      const id = await activeAutomation('all', [], { salesChannelId: here });
      const reader = await signUp(email(), there, { entry: 'operator', consents: { codes: [], source: 'api', enforce: false } });
      expect(await runsOf(id)).toEqual([reader]);
    });

    it('enrols an active subscriber once they give their consent in its channel', async () => {
      const offers = await seedTag('opened');
      const all = await activeAutomation('all', [], { salesChannelId: here });
      const byTag = await activeAutomation('tag', [offers.id], { salesChannelId: here });
      const otherTag = await activeAutomation('tag', [(await seedTag('opened-other')).id], { salesChannelId: here });
      const address = email();
      const reader = await signUp(address, there, { tags: [offers.code] });
      expect(await runsOf(all)).toEqual([]);
      await signUp(address, here);
      expect(await runsOf(all)).toEqual([reader]);
      expect(await runsOf(byTag)).toEqual([reader]);
      expect(await runsOf(otherTag)).toEqual([]);
    });

    it('does so under double opt-in only when the link is followed', async () => {
      settings.mode = 'double';
      const id = await activeAutomation('all', [], { salesChannelId: here });
      const address = email();
      const reader = await signUp(address, there);
      await service.confirm(reader, await waitingId(address));
      await signUp(address, here);
      expect(await runsOf(id)).toEqual([]);
      await service.confirm(reader, await waitingId(address));
      expect(await runsOf(id)).toEqual([reader]);
    });

    it.each(['once', 'every_trigger'] as const)('starts nobody again who withdraws the consent and gives it anew (%s)', async (reentryPolicy) => {
      const id = await activeAutomation('all', [], { salesChannelId: here, reentryPolicy });
      const address = email();
      const reader = await signUp(address, here);
      await signUp(address, there);
      await step(0);
      expect(await statusOf(id)).toEqual(['completed']);
      await withdraw(reader, here);
      await signUp(address, here);
      expect(await statusOf(id)).toEqual(['completed']);
    });

    it.each(['completed', 'cancelled', 'expired', 'active'] as const)(
      'starts nobody again who was in it before, whatever their consent (%s)',
      async (status) => {
        const id = await activeAutomation('all', [], { salesChannelId: here, reentryPolicy: 'every_trigger' });
        const address = email();
        const reader = await signUp(address, there);
        db.em().create(NewsletterAutomationRun, { automationId: id, subscriberId: reader, status });
        await db.em().flush();
        await signUp(address, here);
        expect(await statusOf(id)).toEqual([status]);
      },
    );

    it('starts nobody without a new consent in the channel', async () => {
      const address = [email(), email()] as const;
      await signUp(address[0], there);
      await signUp(address[1], here);
      const id = await activeAutomation('all', [], { salesChannelId: here });
      // Neither the consent they had before, nor another one elsewhere, is a new match.
      await signUp(address[0], there);
      await signUp(address[1], here);
      await signUp(address[1], there);
      expect(await runsOf(id)).toEqual([]);
    });

    it('is not opened by an operator, who enters many at a time', async () => {
      const id = await activeAutomation('all', [], { salesChannelId: here });
      const address = email();
      const reader = await signUp(address, there);
      await signUp(address, here, { entry: 'operator' });
      const [{ n }] = (await db.em().execute(
        `select count(*)::int as n from newsletter_subscriber_consents where subscriber_id = ? and sales_channel_id = ?`,
        [reader, here],
      )) as [{ n: number }];
      expect(n).toBe(1);
      expect(await runsOf(id)).toEqual([]);
    });

    it('asks again before each e-mail, and ends the run of one who no longer passes', async () => {
      const id = await activeAutomation('all', [], { salesChannelId: here, steps: [STEPS[0]!, STEPS[0]!] });
      const address = email();
      const reader = await signUp(address, here);
      await signUp(address, there);
      await step(0);
      expect(provider.sent).toHaveLength(1);
      await withdraw(reader, here);
      await step(1);
      expect(provider.sent).toHaveLength(1);
      expect(await statusOf(id)).toEqual(['cancelled']);
      expect((await automations.get(id)).runs).toMatchObject({ active: 0, cancelled: 1 });
    });

    it('does not count them among those who get their next message on activation', async () => {
      const id = await activeAutomation('all', [], { salesChannelId: here });
      const address = email();
      const reader = await signUp(address, here);
      await signUp(address, there);
      await signUp(email(), here);
      const { version } = await automations.get(id);
      expect((await automations.pause(id, version)).sendsOnActivation).toBe(2);
      await withdraw(reader, here);
      expect((await automations.get(id)).sendsOnActivation).toBe(1);
    });

    it('takes only a channel the platform has, and `null` takes it off', async () => {
      const unknown = { statusCode: 422, code: 'VALIDATION_FAILED', details: [{ path: 'salesChannelId', issue: 'unknown_channel' }] };
      const draft = { name: 'A', triggerType: 'all' as const, language: 'en-US', reentryPolicy: 'once' as const, steps: STEPS };
      await expect(automations.create({ ...draft, salesChannelId: randomUUID() })).rejects.toMatchObject(unknown);
      const { id } = await automations.create({ ...draft, salesChannelId: here });
      await expect(automations.update(id, { expectedVersion: 1, salesChannelId: randomUUID() })).rejects.toMatchObject(unknown);
      await db.em().nativeDelete(SalesChannel, { id: here });
      expect(await automations.update(id, { expectedVersion: 1, name: 'B', salesChannelId: here })).toMatchObject({ salesChannelId: here });
      expect(await automations.update(id, { expectedVersion: 2, salesChannelId: null })).toMatchObject({ salesChannelId: null });
    });
  });
});
