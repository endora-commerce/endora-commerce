import { Queue, UnrecoverableError, Worker, type QueueOptions, type WorkerOptions } from 'bullmq';
import type { Redis } from 'ioredis';

import { enterSystemScope } from '@endora-commerce/platform/kernel';
import type { SendRecordOutcome } from '../campaign-dispatch.service.js';
import type { CampaignPlanJobs } from '../campaign.service.js';
import type { SendRecordTaken } from '../send-record-claim.js';
import { ConfirmationEmailNotSentError, type ConfirmationEmailAttempt, type ConfirmationEmailJob } from '../confirmation-email.js';
import { ErasureNoticeNotSentError } from '../erasure-notice.service.js';

/**
 * BullMQ queues for newsletter dispatch (feature 048, Principle X). Durable,
 * Redis-backed, atomic-claim + idempotent handlers (the unique send-record row),
 * producer-only-enqueue, and consumed by the separable `worker.ts` entrypoint.
 *
 *  - `newsletter.campaign.plan` — one job per send/scheduled-fire; resolves the
 *    audience and claims + enqueues per-recipient send jobs. And a repeatable
 *    one, which queues the campaigns whose job was lost (issue #3545).
 *  - `newsletter.send` — one job per recipient; renders + dispatches. One more,
 *    later, for a recipient another run is sending to (issue #3471).
 *  - `newsletter.automation.step` — one job per (run, step); send or delayed wait.
 *  - `newsletter.automation.resume` — one job per *Activate*, which queues the
 *    steps of the subscribers waiting in that automation; and a repeatable one,
 *    which queues the steps whose job was lost (issue #3185).
 *  - `newsletter.confirmation` — one job per confirmation e-mail of a sign-up
 *    (issue #3155); it carries ids, no address and no link.
 *  - `newsletter.erasure-notice` — one job per notice an erasure queued (issue
 *    #3755); it carries the notice's id, never the address.
 */
export const CONFIRMATION_QUEUE = 'newsletter.confirmation';
export const ERASURE_NOTICE_QUEUE = 'newsletter.erasure-notice';
export const CAMPAIGN_PLAN_QUEUE = 'newsletter.campaign.plan';
export const SEND_QUEUE = 'newsletter.send';
export const AUTOMATION_STEP_QUEUE = 'newsletter.automation.step';
export const AUTOMATION_RESUME_QUEUE = 'newsletter.automation.resume';
/** How often the worker looks for steps whose job was lost. */
export const AUTOMATION_REPAIR_EVERY_MS = 10 * 60_000;
/** How often the worker looks for campaigns whose job was lost (issue #3545). */
export const CAMPAIGN_REPAIR_EVERY_MS = 10 * 60_000;

/** The campaign to send; none for the repeatable job, which looks for campaigns whose job was lost. */
export interface CampaignPlanJobData {
  campaignId?: string;
}
export interface SendJobData {
  recordId: string;
  /** Settles the campaign when the record is gone; absent on a job queued before the upgrade. */
  campaignId?: string;
}
export interface AutomationStepJobData {
  runId: string;
  stepIndex: number;
}

/** The automation that was activated; none for the repeatable job, which looks at every one. */
export interface AutomationResumeJobData {
  automationId?: string;
}

const DEFAULT_JOB_OPTIONS = {
  attempts: 5,
  backoff: { type: 'exponential' as const, delay: 2_000 },
  removeOnComplete: { count: 1_000 },
  removeOnFail: { count: 5_000 },
};

function makeQueue<T>(name: string, redis: Redis, overrides?: Partial<QueueOptions>): Queue<T> {
  return new Queue<T>(name, { connection: redis, defaultJobOptions: DEFAULT_JOB_OPTIONS, ...overrides });
}

/** Tried for about half an hour: 15 s after the first attempt, then twice as long each time. */
const CONFIRMATION_JOB_OPTIONS = {
  attempts: 8,
  backoff: { type: 'exponential' as const, delay: 15_000 },
  removeOnComplete: { age: 60 * 60, count: 1_000 },
  removeOnFail: { age: 24 * 60 * 60, count: 5_000 },
};

/** One notice an erasure queued; its row holds the rest. */
export interface ErasureNoticeJobData {
  readonly noticeId: string;
}

/**
 * Tried for about half an hour, as a confirmation is. A job leaves Redis when it is done or has failed: its
 * row is what the daily pass reads, and the row is gone by then.
 */
const ERASURE_NOTICE_JOB_OPTIONS = {
  attempts: 8,
  backoff: { type: 'exponential' as const, delay: 15_000 },
  removeOnComplete: true,
  removeOnFail: true,
};

export function createErasureNoticeQueue(redis: Redis, o?: Partial<QueueOptions>): Queue<ErasureNoticeJobData> {
  return makeQueue<ErasureNoticeJobData>(ERASURE_NOTICE_QUEUE, redis, { defaultJobOptions: ERASURE_NOTICE_JOB_OPTIONS, ...o });
}

/** Queues one notice; at most one job stands for it, so the daily pass queues a lost one only. */
export async function queueErasureNotice(queue: Queue<ErasureNoticeJobData>, noticeId: string): Promise<void> {
  await queue.add('send', { noticeId }, { jobId: `erasure-notice-${noticeId}` });
}

export function createConfirmationQueue(redis: Redis, o?: Partial<QueueOptions>): Queue<ConfirmationEmailJob> {
  return makeQueue<ConfirmationEmailJob>(CONFIRMATION_QUEUE, redis, { defaultJobOptions: CONFIRMATION_JOB_OPTIONS, ...o });
}
export function createCampaignPlanQueue(redis: Redis, o?: Partial<QueueOptions>): Queue<CampaignPlanJobData> {
  return makeQueue<CampaignPlanJobData>(CAMPAIGN_PLAN_QUEUE, redis, o);
}
export function createSendQueue(redis: Redis, o?: Partial<QueueOptions>): Queue<SendJobData> {
  return makeQueue<SendJobData>(SEND_QUEUE, redis, o);
}
export function createAutomationStepQueue(
  redis: Redis,
  o?: Partial<QueueOptions>,
): Queue<AutomationStepJobData> {
  return makeQueue<AutomationStepJobData>(AUTOMATION_STEP_QUEUE, redis, o);
}

export function createAutomationResumeQueue(
  redis: Redis,
  o?: Partial<QueueOptions>,
): Queue<AutomationResumeJobData> {
  return makeQueue<AutomationResumeJobData>(AUTOMATION_RESUME_QUEUE, redis, o);
}

const sendJobId = (recordId: string): string => `send-${recordId}`;

/**
 * Queues the send of one campaign recipient. At most one such job stands for a
 * record, so a plan that runs again queues only what has none; one that is done
 * or has failed makes room for the next. `taken`: another run has the record,
 * and this job looks after it when that run's time is over. It has an id of its
 * own, for it may be queued by a job of the same kind that came too early.
 */
export async function queueSend(queue: Queue<SendJobData>, data: SendJobData, taken?: SendRecordTaken): Promise<void> {
  await queue.add('send', data, {
    ...(taken ? { delay: taken.retryInMs } : { jobId: sendJobId(data.recordId) }),
    removeOnComplete: true,
    removeOnFail: true,
  });
}

/**
 * Queues a step whose job was lost. At most one such job stands for a step, so
 * a step that waits its turn in a full queue is not queued again by every
 * repair; one that is done or has failed makes room for the next.
 */
export async function requeueAutomationStep(
  queue: Queue<AutomationStepJobData>,
  runId: string,
  stepIndex: number,
): Promise<void> {
  await queue.add('step', { runId, stepIndex }, { jobId: `repair-${runId}-${stepIndex}`, removeOnComplete: true, removeOnFail: true });
}

/** Installs the repeatable repair; idempotent by its id, so safe on every boot of every worker process. */
export async function scheduleAutomationRepair(queue: Queue<AutomationResumeJobData>): Promise<void> {
  await queue.upsertJobScheduler('newsletter.automation.repair', { every: AUTOMATION_REPAIR_EVERY_MS }, { name: 'repair', data: {} });
}

/** Installs the repeatable repair of the campaigns; idempotent by its id. */
export async function scheduleCampaignRepair(queue: Queue<CampaignPlanJobData>): Promise<void> {
  await queue.upsertJobScheduler('newsletter.campaign.repair', { every: CAMPAIGN_REPAIR_EVERY_MS }, { name: 'repair', data: {} });
}

/** The plan jobs as the campaign service uses them (issue #3545), and the send jobs of the records they reserve. */
export function campaignPlanJobs(queue: Queue<CampaignPlanJobData>, sendQueue: Queue<SendJobData>): CampaignPlanJobs {
  return {
    enqueue: (campaignId, jobId, delayMs) => queue.add('plan', { campaignId }, { jobId, ...(delayMs ? { delay: delayMs } : {}) }),
    remove: (jobId) => queue.remove(jobId),
    stateOf: async (jobId) => {
      const state = await queue.getJobState(jobId);
      if (state === 'failed') return 'failed';
      return state === 'completed' || state === 'unknown' ? 'gone' : 'pending';
    },
    // A send job is taken out of the queue when it is done or has failed.
    hasSend: async (recordId) => (await sendQueue.getJobState(sendJobId(recordId))) !== 'unknown',
  };
}

export function createCampaignPlanWorker(
  redis: Redis,
  sendQueue: Queue<SendJobData>,
  campaigns: {
    planCampaign(campaignId: string, jobId?: string): Promise<readonly string[]>;
    requeueLostPlans(): Promise<unknown>;
  },
  overrides?: Partial<WorkerOptions>,
): Worker<CampaignPlanJobData> {
  return new Worker<CampaignPlanJobData>(CAMPAIGN_PLAN_QUEUE, (job) => enterSystemScope('newsletter campaign-plan', async () => {
    const { campaignId } = job.data;
    if (campaignId === undefined) {
      await campaigns.requeueLostPlans();
      return;
    }
    for (const recordId of await campaigns.planCampaign(campaignId, job.id)) await queueSend(sendQueue, { recordId, campaignId });
  }), {
    connection: redis,
    concurrency: 4,
    ...overrides,
  });
}

/** Runs `giveUp` for a job that was tried for the last time, or stopped its worker twice. */
function afterLastAttempt<T extends object>(worker: Worker<T>, scope: string, giveUp: (data: T, reason: string) => Promise<void>): void {
  worker.on('failed', (job, err) => {
    // No time of finishing: the job is tried again.
    if (!job?.finishedOn) return;
    void enterSystemScope(scope, () => giveUp(job.data, err.message)).catch((error: unknown) => {
      console.error('[newsletter] an e-mail was given up and could not be marked failed', { ...job.data, error });
    });
  });
}

/**
 * The e-mails of the campaigns (issue #3471). A job that finds its record taken
 * queues another for later; one that was tried for the last time, or stopped
 * its worker twice, has its record marked failed.
 */
export function createSendWorker(
  redis: Redis,
  queue: Queue<SendJobData>,
  sends: {
    sendRecord(recordId: string, campaignId?: string): Promise<SendRecordOutcome>;
    giveUp(recordId: string, campaignId: string | undefined, reason: string): Promise<SendRecordOutcome>;
  },
  /** Per-second throughput cap (provider throttle, FR-033). */
  ratePerSecond: number,
  overrides?: Partial<WorkerOptions>,
): Worker<SendJobData> {
  const later = async (data: SendJobData, outcome: SendRecordOutcome): Promise<void> => {
    if (typeof outcome === 'object') await queueSend(queue, data, outcome);
  };
  const worker = new Worker<SendJobData>(SEND_QUEUE, (job) => enterSystemScope('newsletter send', async () => {
    await later(job.data, await sends.sendRecord(job.data.recordId, job.data.campaignId));
  }), {
    connection: redis,
    concurrency: 8,
    limiter: { max: Math.max(1, ratePerSecond), duration: 1_000 },
    ...overrides,
  });
  afterLastAttempt(worker, 'newsletter send', async ({ recordId, campaignId }, reason) => {
    const outcome = await sends.giveUp(recordId, campaignId, reason);
    if (outcome === 'failed') console.error('[newsletter] gave up on a campaign e-mail', { recordId, campaignId });
    await later({ recordId, ...(campaignId ? { campaignId } : {}) }, outcome);
  });
  return worker;
}

/** The steps of the automations. An e-mail that was tried for the last time is marked failed, and the subscriber moves on (issue #3501). */
export function createAutomationStepWorker(
  redis: Redis,
  steps: {
    processStep(runId: string, stepIndex: number): Promise<void>;
    giveUpStep(runId: string, stepIndex: number, reason: string): Promise<string | null>;
  },
  /** Per-second throughput cap, as the send worker's: *Activate* may queue many due steps at once. */
  ratePerSecond: number,
  overrides?: Partial<WorkerOptions>,
): Worker<AutomationStepJobData> {
  const worker = new Worker<AutomationStepJobData>(AUTOMATION_STEP_QUEUE, (job) => enterSystemScope('newsletter automation-step', () =>
    steps.processStep(job.data.runId, job.data.stepIndex),
  ), {
    connection: redis,
    concurrency: 4,
    limiter: { max: Math.max(1, ratePerSecond), duration: 1_000 },
    ...overrides,
  });
  afterLastAttempt(worker, 'newsletter automation-step', async ({ runId, stepIndex }, reason) => {
    const recordId = await steps.giveUpStep(runId, stepIndex, reason);
    if (recordId) console.error('[newsletter] gave up on an automation e-mail', { recordId, runId, stepIndex });
  });
  return worker;
}

export function createAutomationResumeWorker(
  redis: Redis,
  automations: {
    resumeRuns(automationId: string): Promise<unknown>;
    requeueLostSteps(): Promise<unknown>;
  },
  overrides?: Partial<WorkerOptions>,
): Worker<AutomationResumeJobData> {
  return new Worker<AutomationResumeJobData>(AUTOMATION_RESUME_QUEUE, (job) => enterSystemScope('newsletter automation-resume', () =>
    job.data.automationId === undefined ? automations.requeueLostSteps() : automations.resumeRuns(job.data.automationId),
  ), {
    connection: redis,
    concurrency: 1,
    ...overrides,
  });
}

/**
 * The confirmation e-mails (issue #3155). A job's progress records that its
 * e-mail went out, so one that is taken again after that sends nothing. One the
 * mail server refused for good is not tried again.
 */
export function createConfirmationWorker(
  redis: Redis,
  email: { deliver(job: ConfirmationEmailJob, attempt: ConfirmationEmailAttempt): Promise<unknown> },
  overrides?: Partial<WorkerOptions>,
): Worker<ConfirmationEmailJob> {
  return new Worker<ConfirmationEmailJob>(CONFIRMATION_QUEUE, (job) => enterSystemScope('newsletter confirmation', async () => {
    try {
      await email.deliver(job.data, {
        alreadySent: (job.progress as { sent?: unknown } | null)?.sent === true,
        recordSent: () => job.updateProgress({ sent: true }),
      });
    } catch (err) {
      if (err instanceof ConfirmationEmailNotSentError && err.permanent) throw new UnrecoverableError(err.message);
      throw err;
    }
  }), {
    connection: redis,
    concurrency: 4,
    ...overrides,
  });
}

/**
 * The erasure notices (issue #3755). One the mail server refused for good is not tried again; one that was
 * tried for the last time is given up, which is when its address leaves the row and the delivery log.
 */
export function createErasureNoticeWorker(
  redis: Redis,
  notices: { deliver(noticeId: string): Promise<unknown>; giveUp(noticeId: string): Promise<void> },
  /**
   * Per-second throughput cap, the send worker's: one erasure pass may queue thousands, and a provider that
   * asks to slow down must not use up their attempts.
   */
  ratePerSecond: number,
  overrides?: Partial<WorkerOptions>,
): Worker<ErasureNoticeJobData> {
  const worker = new Worker<ErasureNoticeJobData>(ERASURE_NOTICE_QUEUE, (job) => enterSystemScope('newsletter erasure-notice', async () => {
    try {
      await notices.deliver(job.data.noticeId);
    } catch (err) {
      if (err instanceof ErasureNoticeNotSentError && err.permanent) throw new UnrecoverableError(err.message);
      throw err;
    }
  }), {
    connection: redis,
    concurrency: 4,
    limiter: { max: Math.max(1, ratePerSecond), duration: 1_000 },
    ...overrides,
  });
  afterLastAttempt(worker, 'newsletter erasure-notice', ({ noticeId }) => notices.giveUp(noticeId));
  return worker;
}
