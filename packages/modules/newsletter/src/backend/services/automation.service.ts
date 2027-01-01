import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  type AutomationDetail,
  type AutomationRunCounts,
  type AutomationStep,
  type AutomationSummary,
  type CreateAutomationRequest,
  type NewsletterSendMessage,
  type NewsletterSendProvider,
  type SubscriberStatus,
  type UpdateAutomationRequest,
  isUuidShape,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { cleanEmailBuilderContent } from '@endora-commerce/email-components/tree/clean-stored-html';
import type { CommandBus } from '@endora-commerce/platform/commands';
import {
  automationIssues,
  makeActivateAutomationCommand,
  makeCreateAutomationCommand,
  makePauseAutomationCommand,
  makeUpdateAutomationCommand,
} from '../commands/automation.commands.js';
import { NewsletterAutomation } from '../entities/newsletter-automation.entity.js';
import { NewsletterAutomationRun } from '../entities/newsletter-automation-run.entity.js';
import { NewsletterSubscriber } from '../entities/newsletter-subscriber.entity.js';
import { NewsletterSuppression } from '../entities/newsletter-suppression.entity.js';
import type {
  NewsletterContentService,
  EmailBrandingResolver,
  EmailEmbedsResolver,
  DefaultChannelIdResolver,
} from './content.service.js';
import { withEmailBranding } from './content.service.js';
import { ELSEWHERE_ONLY, JOIN_CONSENTS_OF_AUTOMATION, type NewsletterAudienceResolver } from './audience-resolver.js';
import { assertChannelExists } from './campaign-channel.js';
import { stepIdOf } from './automation-steps.js';
import type { NewsletterOptInService } from './opt-in.service.js';
import {
  finishSendRecord,
  giveBackSendRecord,
  giveUpSendRecord,
  sendRecordTaken,
  takeSendRecord,
  type SendRecordFilter,
  type SendResult,
  type TakenSendRecord,
} from './send-record-claim.js';
import type { NewsletterLinkBuilder } from './subscriber.service.js';
import { unsubscribeHeaders } from './unsubscribe-headers.js';

const DAY_MS = 86_400_000;

/**
 * How long a step has been due before its job counts as lost. A job in the
 * queue is at most some retries late, unless many are due at once; queueing
 * such a step a second time sends nothing twice.
 */
export const LOST_STEP_AFTER_MS = 15 * 60_000;

/**
 * The most a step may be late and still be done. A later one is not: an e-mail
 * nobody expects any more is worse than one that is missing.
 */
export const EXPIRED_STEP_AFTER_MS = 7 * 24 * 60 * 60_000;

/** How many waiting runs *Activate* and the repair read and queue at a time. */
const RESUME_PAGE = 500;

/** The send record of a run's step; given the automation, only while that is as it was read. */
function stepRecord(runId: string, stepId: string, unchanged?: Pick<NewsletterAutomation, 'id' | 'version'>): SendRecordFilter {
  const params = [runId, stepId];
  return unchanged
    ? {
        with: {
          sql: 'with unchanged as (select id from newsletter_automations where id = ? and version = ? for share)',
          params: [unchanged.id, unchanged.version],
        },
        where: 'automation_run_id = ? and step_id = ? and exists (select 1 from unchanged)',
        params,
      }
    : { where: 'automation_run_id = ? and step_id = ?', params };
}

/** The time left until `at`, in milliseconds; `0` when it has come, or was never set. */
function delayUntil(at: Date | null): number {
  return at ? Math.max(0, at.getTime() - Date.now()) : 0;
}

/**
 * A committed subscriber write, as automation enrolment reads it (issue
 * #1833): the status before and after, and the tag ids before and after.
 */
export interface SubscriberEnrolmentTransition {
  subscriberId: string;
  previousStatus: SubscriberStatus | null;
  status: SubscriberStatus;
  tagIdsBefore: readonly string[];
  tagIdsAfter: readonly string[];
  /** The automations the write could open to the subscriber ({@link NewsletterAutomationService.closedTo}). */
  closedBefore: readonly string[];
}

export interface AutomationServiceDeps {
  emFactory: () => EntityManager;
  /** Whether a subscriber's consents allow an e-mail in the automation's sales channel (issue #3590). */
  audience: Pick<NewsletterAudienceResolver, 'passes'>;
  content: NewsletterContentService;
  optIn: NewsletterOptInService;
  links: NewsletterLinkBuilder;
  resolveProvider: () => Promise<NewsletterSendProvider>;
  resolveSender: () => Promise<{ fromEmail: string; fromName: string }>;
  /** Enqueue the next step (production: BullMQ delayed job). */
  enqueueStep: (runId: string, stepIndex: number, delayMs: number) => Promise<void>;
  /** Have a worker queue the steps of the subscribers waiting in an automation ({@link NewsletterAutomationService.resumeRuns}). */
  enqueueResume: (automationId: string) => Promise<void>;
  /** Queue a step whose job was lost; does nothing while an earlier repair's job for it stands. */
  requeueStep: (runId: string, stepIndex: number) => Promise<void>;
  /**
   * The platform's Command Bus. Every automation write — create, update,
   * activate, pause — runs a Command on it (issue #1395, Principle XIII), which
   * records its one audit entry.
   */
  commandBus: Pick<CommandBus, 'run'>;
  resolveEmailBranding?: EmailBrandingResolver;
  /** The active e-mail blocks a composition can embed, by code. */
  resolveEmbeds?: EmailEmbedsResolver;
  /** Whose branding an automation with no Sales Channel carries (issue #121), and whose consents it goes by. */
  resolveDefaultChannelId?: DefaultChannelIdResolver;
}

/**
 * Newsletter automations (feature 048, US4). Linear send/wait sequences with a
 * step engine driven by BullMQ delayed jobs. The model is extensible to future
 * conditional/branching node types (research R9).
 */
export class NewsletterAutomationService {
  constructor(private readonly deps: AutomationServiceDeps) {}

  /** Validation issues that block activation (FR-022). Empty ⇒ valid. */
  static validate(triggerType: string, triggerTagIds: string[], steps: AutomationStep[]): string[] {
    return automationIssues(triggerType, triggerTagIds, steps);
  }

  async create(input: CreateAutomationRequest): Promise<AutomationDetail> {
    if (input.salesChannelId) await assertChannelExists(this.deps.emFactory(), input.salesChannelId);
    const automation = await this.deps.commandBus.run(
      makeCreateAutomationCommand({
        ...input,
        id: randomUUID(),
        // Stored as the sent e-mail renders it, so the builder canvas reads the same markup.
        steps: cleanEmailBuilderContent(input.steps) as unknown as Array<Record<string, unknown>>,
      }),
    );
    return this.toDetail(automation);
  }

  async update(id: string, input: UpdateAutomationRequest): Promise<AutomationDetail> {
    if (input.salesChannelId) {
      const em = this.deps.emFactory();
      // An automation whose channel was deleted since can still be saved with it: only a new choice is checked.
      if ((await this.load(em, id)).salesChannelId !== input.salesChannelId) await assertChannelExists(em, input.salesChannelId);
    }
    const a = await this.deps.commandBus.run(
      makeUpdateAutomationCommand({
        id,
        expectedVersion: input.expectedVersion,
        name: input.name,
        triggerType: input.triggerType,
        triggerTagIds: input.triggerTagIds,
        salesChannelId: input.salesChannelId,
        language: input.language,
        reentryPolicy: input.reentryPolicy,
        steps:
          input.steps === undefined
            ? undefined
            : (cleanEmailBuilderContent(input.steps) as unknown as Array<Record<string, unknown>>),
      }),
    );
    return this.toDetail(a);
  }

  async get(id: string): Promise<AutomationDetail> {
    return this.toDetail(await this.load(this.deps.emFactory(), id));
  }

  async list(): Promise<{ items: AutomationSummary[] }> {
    const em = this.deps.emFactory();
    const rows = await em.find(NewsletterAutomation, {}, { orderBy: { createdAt: 'desc' } });
    const due = await this.sendsOnActivation(rows);
    return { items: rows.map((a) => this.toSummary(a, due.get(a.id) ?? 0)) };
  }

  /**
   * Activate, and have the worker queue the step of every subscriber already in
   * the automation (issue #3169), after the commit, so that it finds the
   * automation active. The answer does not wait for the queue: while Redis is away
   * its client waits too, and does not fail. The automation is active all the
   * same, and the repair queues each step once it is due (issue #3185).
   */
  async activate(id: string, expectedVersion: number): Promise<AutomationDetail> {
    const automation = await this.deps.commandBus.run(makeActivateAutomationCommand({ id, expectedVersion }));
    void this.deps.enqueueResume(automation.id).catch((err: unknown) => {
      console.warn('[newsletter] the steps of an activated automation were not queued; the repair queues them once they are due', {
        automationId: automation.id,
        err: err instanceof Error ? err.message : String(err),
      });
    });
    return this.toDetail(automation);
  }

  /**
   * Queues the step of every subscriber waiting in an active automation: at once
   * when it fell due during the pause, else at its original time. A repeated
   * call queues them again, which sends nothing twice.
   */
  async resumeRuns(automationId: string): Promise<void> {
    const automation = await this.deps.emFactory().findOne(NewsletterAutomation, { id: automationId }, { refresh: true });
    if (automation?.status !== 'active') return;
    let after: string | null = null;
    for (;;) {
      const page: NewsletterAutomationRun[] = await this.deps.emFactory().find(
        NewsletterAutomationRun,
        { automationId, status: 'active', ...(after ? { id: { $gt: after } } : {}) },
        { orderBy: { id: 'asc' }, limit: RESUME_PAGE },
      );
      await Promise.all(page.map((run) => this.deps.enqueueStep(run.id, run.currentStep, delayUntil(run.nextStepAt))));
      if (page.length < RESUME_PAGE) return;
      after = page.at(-1)!.id;
    }
  }

  /**
   * Queues the steps that have been due for {@link LOST_STEP_AFTER_MS} in active
   * automations and are still not done: their job was lost, or never queued
   * (issue #3185). A step held for a sales channel is left alone until it is too
   * late to send. Answers how many it found.
   */
  async requeueLostSteps(now: Date = new Date()): Promise<number> {
    const dueBefore = new Date(now.getTime() - LOST_STEP_AFTER_MS);
    const heldSince = new Date(now.getTime() - EXPIRED_STEP_AFTER_MS);
    const several = await this.severalChannels();
    // Without the default channel only the automations that name one can be judged; they are repaired all the same.
    const standard = await this.defaultChannelId().then((id) => ({ id, known: true }), (err: unknown) => {
      console.error('[newsletter] the default sales channel was not read; the steps of automations without one are not repaired', {
        err: err instanceof Error ? err.message : String(err),
      });
      return { id: null, known: false };
    });
    let found = 0;
    let after: string | null = null;
    for (;;) {
      const em = this.deps.emFactory();
      // A run that has not begun has no time of its own: its first step is due from the enrolment.
      const page = (await em.getConnection().execute(
        `select r.id, r.current_step
           from newsletter_automations a
           join newsletter_automation_runs r on r.automation_id = a.id and r.status = 'active'
           join newsletter_subscribers s on s.id = r.subscriber_id
           ${JOIN_CONSENTS_OF_AUTOMATION}
          where a.status = 'active' and coalesce(r.next_step_at, r.created_at) < ?
            and (?::boolean or a.sales_channel_id is not null)
            and not (?::boolean and a.sales_channel_id is null and ${ELSEWHERE_ONLY}
                     and a.steps -> r.current_step ->> 'type' = 'send' and coalesce(r.next_step_at, r.created_at) >= ?)
            ${after === null ? '' : 'and r.id > ?'}
          order by r.id limit ${RESUME_PAGE}`,
        [standard.id, dueBefore, standard.known, several, heldSince, ...(after === null ? [] : [after])],
        'all',
        em.getTransactionContext(),
      )) as Array<{ id: string; current_step: number }>;
      await Promise.all(page.map((run) => this.deps.requeueStep(run.id, run.current_step)));
      found += page.length;
      if (page.length < RESUME_PAGE) return found;
      after = page.at(-1)!.id;
    }
  }

  /** Pause: nobody new enters, and those already in the automation stay at their step until it is active again. */
  async pause(id: string, expectedVersion: number): Promise<AutomationDetail> {
    return this.toDetail(await this.deps.commandBus.run(makePauseAutomationCommand({ id, expectedVersion })));
  }

  /**
   * Enrol a subscriber into an active automation: create the run and enqueue
   * step 0. Returns the run id, or null when not active, when the subscriber
   * gave their marketing consent only in other sales channels (issue #3590) and
   * the automation does not hold them ({@link holds}), or when refused by the automation's re-entry policy (issue #1897):
   *
   * - under either policy, a subscriber with an **open** run (`active`) is not
   *   enrolled again — the partial unique index `nar_open_unique` refuses it,
   *   so two concurrent triggers start one run;
   * - `once` also refuses a subscriber whose run **completed** or **expired**;
   *   only a cancelled run lets them in again;
   * - `every_trigger` starts a new run on every match after the previous run
   *   ended.
   */
  async enrol(automationId: string, subscriberId: string): Promise<string | null> {
    const em = this.deps.emFactory();
    if (!isUuidShape(automationId)) return null;
    const a = await em.findOne(NewsletterAutomation, { id: automationId });
    if (!a || a.status !== 'active') return null;
    if (!(await this.mayWriteTo(a, subscriberId)) && !(await this.holds(a))) return null;
    const id = randomUUID();
    // One statement: the `once` check and the insert see the same rows.
    const onceOnly =
      a.reentryPolicy === 'once'
        ? `where not exists (
             select 1 from newsletter_automation_runs
              where automation_id = ? and subscriber_id = ? and status in ('completed', 'expired'))`
        : '';
    const rows = (await em.getConnection().execute(
      `insert into newsletter_automation_runs (id, automation_id, subscriber_id, current_step, status, created_at, updated_at)
       select ?::uuid, ?::uuid, ?::uuid, 0, 'active', now(), now()
       ${onceOnly}
       on conflict (automation_id, subscriber_id) where status = 'active'
       do nothing
       returning id`,
      a.reentryPolicy === 'once'
        ? [id, automationId, subscriberId, automationId, subscriberId]
        : [id, automationId, subscriberId],
      'all',
      em.getTransactionContext(),
    )) as Array<{ id: string }>;
    if (rows.length === 0) return null;
    await this.deps.enqueueStep(id, 0, 0);
    return id;
  }

  /** A subscriber who gave their marketing consent only in other sales channels gets nothing: the rule of the campaigns. */
  private mayWriteTo(automation: NewsletterAutomation, subscriberId: string): Promise<boolean> {
    return this.deps.audience.passes({ salesChannelId: automation.salesChannelId ?? null }, subscriberId);
  }

  /**
   * Whether an automation keeps the subscribers it may not write to: while no
   * sales channel was chosen for it in a shop that has several, one of theirs may
   * still be. Their step stays due, and ends as any other seven days late does.
   */
  private async holds(automation: NewsletterAutomation): Promise<boolean> {
    return !automation.salesChannelId && (await this.severalChannels());
  }

  private async severalChannels(): Promise<boolean> {
    return (await this.deps.emFactory().count(SalesChannel, { active: true })) > 1;
  }

  /**
   * The active automations an active subscriber was never in and may not enter,
   * their consents being for other sales channels alone (issue #3590). Read before
   * a sign-up: one that gives the consent there is a new match. Somebody who was in
   * the automation before is not named, so giving a consent again restarts nothing.
   */
  async closedTo(subscriberId: string): Promise<string[]> {
    const em = this.deps.emFactory();
    const rows = (await em.getConnection().execute(
      `select a.id
         from newsletter_automations a
         join newsletter_subscribers s on s.id = ? and s.status = 'active'
         ${JOIN_CONSENTS_OF_AUTOMATION}
        where a.status = 'active' and ${ELSEWHERE_ONLY}
          and not exists (select 1 from newsletter_automation_runs r where r.automation_id = a.id and r.subscriber_id = s.id)`,
      [subscriberId, await this.defaultChannelId()],
      'all',
      em.getTransactionContext(),
    )) as Array<{ id: string }>;
    return rows.map((row) => row.id);
  }

  private async defaultChannelId(): Promise<string | null> {
    return (await this.deps.resolveDefaultChannelId?.()) ?? null;
  }

  /**
   * Enrol a subscriber into every active automation its committed transition
   * newly matches (issue #1833). Called by the subscriber flow after the write
   * commits — never inside it — so a rolled-back subscribe enqueues nothing.
   *
   * - `all` matches a subscriber that has just **become** `active` (a single
   *   opt-in subscribe, a double opt-in confirmation, a re-subscribe after an
   *   unsubscribe). A `pending` one is not enrolled.
   * - `tag` / `tag_list` (both "any of the trigger's tags", as campaign
   *   targeting reads them) match an active subscriber that has just become
   *   active carrying one of the tags, or an already active one that has just
   *   been given one.
   * - An active subscriber who gives their consent in the sales channel of an
   *   automation that was closed to them matches it as one that has just become
   *   active does (issue #3590).
   *
   * Only **transitions** match: a subscriber already active that re-submits
   * the form with nothing new is not enrolled, and activating an automation
   * does not back-fill the subscribers that already match it. A suppressed
   * address is enrolled nowhere — the same rule the campaign audience applies.
   * `enrol` applies each automation's re-entry policy. Returns the ids of the
   * runs created.
   */
  async enrolMatching(transition: SubscriberEnrolmentTransition): Promise<string[]> {
    if (transition.status !== 'active') return [];
    const becameActive = transition.previousStatus !== 'active';
    const before = new Set(transition.tagIdsBefore);
    const candidateTagIds = new Set(transition.tagIdsAfter.filter((id) => !before.has(id)));
    const opened = new Set(transition.closedBefore);
    if (!becameActive && candidateTagIds.size === 0 && opened.size === 0) return [];

    const em = this.deps.emFactory();
    const active = await em.find(NewsletterAutomation, { status: 'active' }, { orderBy: { createdAt: 'asc' } });
    const open = new Set<string>();
    for (const a of active) {
      if (opened.has(a.id) && (await this.mayWriteTo(a, transition.subscriberId))) open.add(a.id);
    }
    const matching = active.filter((a) => {
      const entersNow = becameActive || open.has(a.id);
      if (a.triggerType === 'all') return entersNow;
      return a.triggerTagIds.some((id) => (entersNow ? transition.tagIdsAfter.includes(id) : candidateTagIds.has(id)));
    });
    if (matching.length === 0) return [];

    const subscriber = await em.findOne(NewsletterSubscriber, { id: transition.subscriberId });
    if (!subscriber || subscriber.status !== 'active') return [];
    if (await em.findOne(NewsletterSuppression, { email: subscriber.email })) return [];

    const runIds: string[] = [];
    for (const automation of matching) {
      const runId = await this.enrol(automation.id, subscriber.id);
      if (runId) runIds.push(runId);
    }
    return runIds;
  }

  /**
   * Execute one automation step for a run. Idempotent on (run, step): one job at
   * a time sends its e-mail, one that finds it taken comes back later, and an
   * error before the e-mail is sent leaves the step to the retry (issue #3501).
   *
   * While the automation is paused nothing happens: the run stays at its step,
   * and `resumeRuns` queues it again after the activation. A job that comes before its step is due —
   * one queued before the list was edited — waits for the rest of the time.
   * One that comes more than {@link EXPIRED_STEP_AFTER_MS} late ends the run, and so
   * does an e-mail the subscriber's consents no longer allow in this sales channel;
   * while the automation {@link holds} them, the run waits instead.
   */
  async processStep(runId: string, stepIndex: number): Promise<void> {
    // command-coverage-ignore: automation run execution — advances a run to its
    // next step; background workflow execution, not an operator write.
    const em = this.deps.emFactory();
    // `advance` writes past the identity map, so the run is always read anew.
    const run = await em.findOne(NewsletterAutomationRun, { id: runId }, { refresh: true });
    if (!run || run.status !== 'active') return;
    if (run.currentStep !== stepIndex) return; // already advanced — idempotent

    // A subscriber who unsubscribed / was deactivated mid-sequence stops here
    // (FR-021): the run self-cancels and no further steps are scheduled.
    const subscriber = await em.findOne(NewsletterSubscriber, { id: run.subscriberId });
    const receives =
      subscriber?.status === 'active' && !(await em.findOne(NewsletterSuppression, { email: subscriber.email }));
    if (!receives) {
      run.status = 'cancelled';
      run.nextStepAt = null;
      run.nextStepJobId = null;
      await em.persist(run).flush();
      return;
    }

    const automation = await em.findOneOrFail(NewsletterAutomation, { id: run.automationId }, { refresh: true });
    if (automation.status !== 'active') return;
    const earlyMs = delayUntil(run.nextStepAt);
    if (earlyMs > 0) {
      await this.deps.enqueueStep(runId, stepIndex, earlyMs);
      return;
    }

    const steps = automation.steps as unknown as AutomationStep[];
    const step = steps[stepIndex];
    if (step && (run.nextStepAt ?? run.createdAt).getTime() < Date.now() - EXPIRED_STEP_AFTER_MS) {
      await this.advance(em, automation, run, { currentStep: stepIndex, status: 'expired', nextStepAt: null });
      return;
    }
    if (step?.type === 'send') {
      if (!(await this.mayWriteTo(automation, run.subscriberId))) {
        if (await this.holds(automation)) return;
        await this.advance(em, automation, run, { currentStep: stepIndex, status: 'cancelled', nextStepAt: null });
        return;
      }
      const stepId = stepIdOf(automation.id, step, stepIndex);
      const record = await this.claimStep(em, automation, runId, stepId, stepIndex, run.subscriberId);
      if (record) await this.sendStep(em, automation, step, record);
      else {
        const taken = await sendRecordTaken(em, stepRecord(runId, stepId));
        if (taken) {
          await this.deps.enqueueStep(runId, stepIndex, taken.retryInMs);
          return;
        }
      }
    }
    await this.moveOn(em, automation, run, stepIndex);
  }

  /**
   * Marks the e-mail of a step failed whose job was tried for the last time, and
   * moves the run on. While the automation is paused nothing happens: the step
   * is tried again after the activation. Answers the send record, or `null`
   * when there is none to give up.
   */
  async giveUpStep(runId: string, stepIndex: number, reason: string): Promise<string | null> {
    // command-coverage-ignore: automation run execution — stamps one send
    // record and advances its run; background workflow execution.
    const em = this.deps.emFactory();
    const run = await em.findOne(NewsletterAutomationRun, { id: runId }, { refresh: true });
    if (!run || run.status !== 'active' || run.currentStep !== stepIndex) return null;
    const automation = await em.findOneOrFail(NewsletterAutomation, { id: run.automationId }, { refresh: true });
    const step = (automation.steps as unknown as AutomationStep[])[stepIndex];
    if (automation.status !== 'active' || step?.type !== 'send') return null;
    const stepId = stepIdOf(automation.id, step, stepIndex);
    const given = await giveUpSendRecord(em, stepRecord(runId, stepId, automation), reason);
    if (given) {
      await this.moveOn(em, automation, run, stepIndex);
      return given.id;
    }
    const taken = await sendRecordTaken(em, stepRecord(runId, stepId));
    if (taken) await this.deps.enqueueStep(runId, stepIndex, taken.retryInMs);
    return null;
  }

  /** Moves a run on from the step that is done, and queues the next one. */
  private async moveOn(em: EntityManager, automation: NewsletterAutomation, run: NewsletterAutomationRun, stepIndex: number): Promise<void> {
    const steps = automation.steps as unknown as AutomationStep[];
    const step = steps[stepIndex];
    const nextIndex = stepIndex + 1;
    const completed = nextIndex >= steps.length;
    // The wait counts from now, not from when the step was due: after a pause
    // the late e-mail goes out alone, and the next one after its own wait.
    const delayMs = step?.type === 'wait' ? step.days * DAY_MS : 0;
    const advanced = await this.advance(em, automation, run, {
      currentStep: step ? nextIndex : stepIndex,
      status: completed ? 'completed' : 'active',
      nextStepAt: completed ? null : new Date(Date.now() + delayMs),
    });
    if (advanced) {
      if (!completed) await this.deps.enqueueStep(run.id, nextIndex, delayMs);
      return;
    }
    // Paused and edited, and perhaps activated, while the step was being sent:
    // the run is where the edit put it, and what was sent is not sent again.
    const now = await em.findOne(NewsletterAutomationRun, { id: run.id }, { refresh: true });
    if (now?.status === 'active' && now.currentStep === stepIndex) await this.deps.enqueueStep(run.id, stepIndex, 0);
  }

  /**
   * Moves `run` on, only if it still waits where it was read and the automation
   * is as it was read — `for share` waits for an edit under way, which moves
   * the run itself. Answers whether it did: of two jobs for one step, one.
   */
  private async advance(
    em: EntityManager,
    automation: NewsletterAutomation,
    run: NewsletterAutomationRun,
    to: Pick<NewsletterAutomationRun, 'currentStep' | 'status' | 'nextStepAt'>,
  ): Promise<boolean> {
    const rows = (await em.getConnection().execute(
      `with unchanged as (
         select id from newsletter_automations where id = ? and version = ? for share)
       update newsletter_automation_runs r
          set current_step = ?, status = ?, next_step_at = ?, next_step_job_id = null, updated_at = now()
         from unchanged
        where r.id = ? and r.automation_id = unchanged.id and r.status = 'active' and r.current_step = ?
       returning r.id`,
      [automation.id, automation.version, to.currentStep, to.status, to.nextStepAt, run.id, run.currentStep],
      'all',
      em.getTransactionContext(),
    )) as Array<{ id: string }>;
    return rows.length > 0;
  }

  /** Cancel all active runs for a subscriber (on unsubscribe/delete — FR-021). */
  async cancelRunsForSubscriber(subscriberId: string): Promise<void> {
    // command-coverage-ignore: automation run execution — cancels in-flight runs
    // on unsubscribe; background lifecycle bookkeeping.
    const em = this.deps.emFactory();
    const runs = await em.find(NewsletterAutomationRun, { subscriberId, status: 'active' });
    for (const run of runs) {
      run.status = 'cancelled';
      run.nextStepAt = null;
      run.nextStepJobId = null;
    }
    if (runs.length > 0) await em.flush();
  }

  /**
   * Takes the step's send record for this run of the job, which creates it the
   * first time: `null` when it is finished, another job has it, or the
   * automation is no longer as it was read — a pause that has committed lets no
   * further e-mail out.
   */
  private async claimStep(
    em: EntityManager,
    automation: NewsletterAutomation,
    runId: string,
    stepId: string,
    stepIndex: number,
    subscriberId: string,
  ): Promise<TakenSendRecord | null> {
    await em.getConnection().execute(
      `with unchanged as (
         select id from newsletter_automations where id = ? and version = ? for share)
       insert into newsletter_send_records (id, automation_run_id, step_id, step_index, subscriber_id, status, click_count, created_at)
       select ?::uuid, ?::uuid, ?::uuid, ?::int, ?::uuid, 'queued', 0, now() from unchanged
       on conflict (automation_run_id, step_id, subscriber_id) where automation_run_id is not null
       do nothing`,
      [automation.id, automation.version, randomUUID(), runId, stepId, stepIndex, subscriberId],
      'run',
      em.getTransactionContext(),
    );
    return takeSendRecord(em, stepRecord(runId, stepId, automation));
  }

  private async sendStep(
    em: EntityManager,
    automation: NewsletterAutomation,
    step: Extract<AutomationStep, { type: 'send' }>,
    record: TakenSendRecord,
  ): Promise<void> {
    let message: Awaited<ReturnType<NewsletterAutomationService['composeStep']>>;
    try {
      message = await this.composeStep(em, automation, step, record);
    } catch (err) {
      await giveBackSendRecord(em, record);
      throw err;
    }
    let result: SendResult;
    try {
      result = { status: 'sent', providerMessageId: (await message.provider.send(message.send)).providerMessageId ?? null };
    } catch (err) {
      result = { status: 'failed', error: err instanceof Error ? err.message : String(err) };
    }
    await finishSendRecord(em, record, result);
  }

  /** The e-mail of one step, and what sends it. */
  private async composeStep(
    em: EntityManager,
    automation: NewsletterAutomation,
    step: Extract<AutomationStep, { type: 'send' }>,
    { id: recordId, subscriberId }: TakenSendRecord,
  ): Promise<{ readonly provider: NewsletterSendProvider; readonly send: NewsletterSendMessage }> {
    const subscriber = await em.findOneOrFail(NewsletterSubscriber, { id: subscriberId });
    const provider = await this.deps.resolveProvider();
    const sender = await this.deps.resolveSender();
    const unsubscribeUrl = this.deps.links.unsubscribe(this.deps.optIn.mintUnsubscribeToken(subscriberId, automation.language));
    const branded = await withEmailBranding(
      {
        subscriber: { email: subscriber.email },
        customFields: subscriber.customFields,
        channel: { id: automation.salesChannelId },
      },
      automation.salesChannelId,
      this.deps.resolveEmailBranding,
      this.deps.resolveDefaultChannelId,
    );
    const rendered = await this.deps.content.render({
      subject: step.subject,
      content: step.content,
      ...(branded.accentColor !== undefined ? { accentColor: branded.accentColor } : {}),
      language: automation.language,
      salesChannelId: automation.salesChannelId,
      ...(this.deps.resolveEmbeds ? { embeds: await this.deps.resolveEmbeds(automation.language) } : {}),
      context: {
        variables: branded.variables,
        unsubscribeUrl,
      },
    });
    return {
      provider,
      send: {
        to: subscriber.email,
        fromEmail: sender.fromEmail || 'noreply@localhost',
        ...(sender.fromName ? { fromName: sender.fromName } : {}),
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        messageId: recordId,
        headers: unsubscribeHeaders(unsubscribeUrl),
      },
    };
  }

  private async load(em: EntityManager, id: string): Promise<NewsletterAutomation> {
    if (!isUuidShape(id)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Automation not found.');
    const a = await em.findOne(NewsletterAutomation, { id });
    if (!a) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Automation not found.');
    return a;
  }

  /** For each paused automation, how many of its waiting subscribers get an e-mail once it is active: the step is due and sends. */
  private async sendsOnActivation(automations: readonly NewsletterAutomation[]): Promise<Map<string, number>> {
    const paused = automations.filter((a) => a.status === 'paused').map((a) => a.id);
    if (paused.length === 0) return new Map();
    const em = this.deps.emFactory();
    const rows = (await em.getConnection().execute(
      `select a.id, count(*)::int as n
         from newsletter_automations a
         join newsletter_automation_runs r on r.automation_id = a.id and r.status = 'active'
         join newsletter_subscribers s on s.id = r.subscriber_id and s.status = 'active'
         ${JOIN_CONSENTS_OF_AUTOMATION}
        where not ${ELSEWHERE_ONLY}
          and a.id in (${paused.map(() => '?').join(', ')})
          and coalesce(r.next_step_at, r.created_at) <= ?
          and a.steps -> r.current_step ->> 'type' = 'send'
          and not exists (select 1 from newsletter_suppressions x where x.email = s.email)
        group by a.id`,
      [await this.defaultChannelId(), ...paused, new Date()],
      'all',
      em.getTransactionContext(),
    )) as Array<{ id: string; n: number }>;
    return new Map(rows.map((row) => [row.id, row.n]));
  }

  private toSummary(a: NewsletterAutomation, sendsOnActivation: number): AutomationSummary {
    return {
      id: a.id,
      name: a.name,
      status: a.status,
      triggerType: a.triggerType,
      salesChannelId: a.salesChannelId ?? null,
      stepCount: (a.steps as unknown[]).length,
      sendsOnActivation,
      createdAt: a.createdAt.toISOString(),
    };
  }

  private async runCounts(automationId: string): Promise<AutomationRunCounts> {
    const em = this.deps.emFactory();
    const rows = (await em.getConnection().execute(
      `select status, count(*)::int as n from newsletter_automation_runs where automation_id = ? group by status`,
      [automationId],
      'all',
      em.getTransactionContext(),
    )) as Array<{ status: keyof AutomationRunCounts; n: number }>;
    return { active: 0, completed: 0, cancelled: 0, expired: 0, ...Object.fromEntries(rows.map((row) => [row.status, row.n])) };
  }

  private async toDetail(a: NewsletterAutomation): Promise<AutomationDetail> {
    return {
      ...this.toSummary(a, (await this.sendsOnActivation([a])).get(a.id) ?? 0),
      triggerTagIds: a.triggerTagIds,
      language: a.language,
      reentryPolicy: a.reentryPolicy,
      steps: a.steps as unknown as AutomationStep[],
      runs: await this.runCounts(a.id),
      version: a.version,
      updatedAt: a.updatedAt.toISOString(),
    };
  }
}
