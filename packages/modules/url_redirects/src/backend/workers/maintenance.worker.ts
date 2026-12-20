import { Queue, Worker } from 'bullmq';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Redis } from 'ioredis';
import { enterSystemScope } from '@endora-commerce/platform/kernel';
import type { PurgeAutomaticInput, PurgeAutomaticResult } from '../commands/automatic.commands.js';
import { TEST_RUN_STALE_AFTER_MS } from '../commands/test-run.commands.js';
import type { AddressSourceEntry } from '../services/address-source-registry.js';

/**
 * `url_redirects.maintenance` (`specs/213-url-redirects/` research R-8, data-model.md §3, §5b) — the
 * module's daily run. Each daily task runs on its own: one that fails is logged and the others
 * still run; the job then fails, so BullMQ retries it.
 *
 * Today it holds the automatic purge (T087, T089), the close of live tester runs whose worker is
 * gone, and the expiry of live tester runs after 14 days (T103, T105). The purge of expired bulk-deletion operations and the 180-day clear of
 * `url_redirect_imports.pre_state` join {@link MAINTENANCE_DAILY_TASKS} with T121 / T125, and the
 * telemetry persistence with PR-8.
 */

export const URL_REDIRECTS_MAINTENANCE_QUEUE = 'url_redirects.maintenance';
export const MAINTENANCE_DAILY_JOB = 'daily';
const DAILY_SCHEDULER_ID = 'url_redirects.maintenance.daily';
const MAINTENANCE_SCOPE_REASON = 'url_redirects: daily maintenance of platform-global redirect state';
/** 03:17 every day, off the hour other schedules crowd. */
export const MAINTENANCE_DAILY_PATTERN = '17 3 * * *';

/** The daily tasks, in the order they run. */
export const MAINTENANCE_DAILY_TASKS = ['automatic_purge', 'test_run_stale', 'test_run_expiry'] as const;
export type MaintenanceDailyTask = (typeof MAINTENANCE_DAILY_TASKS)[number];

/** Runs every daily task given, each on its own; throws after them if any failed. */
export async function runMaintenance(
  tasks: Partial<Record<MaintenanceDailyTask, () => Promise<unknown>>>,
  log: { error(obj: object, msg: string): void },
): Promise<void> {
  const failed: string[] = [];
  for (const name of MAINTENANCE_DAILY_TASKS) {
    const task = tasks[name];
    if (task === undefined) continue;
    try {
      await task();
    } catch (err) {
      failed.push(name);
      log.error({ err, task: name }, 'url_redirects: a daily maintenance task failed; the others ran');
    }
  }
  if (failed.length > 0) throw new Error(`url_redirects maintenance: ${failed.join(', ')} failed`);
}

/** Ids per `missing` call and per purge Command. */
export const PURGE_BATCH = 500;

export interface AutomaticPurgeDeps {
  /** Present sources only: an absent owner's entities are unknown, never missing (FR-025). */
  readonly registry: { list(): readonly AddressSourceEntry[] };
  /** The type's entity ids the module tracks or an automatic rule targets, after `after`, ascending. */
  readonly trackedIds: (entityType: string, after: string | null, limit: number) => Promise<string[]>;
  /** Runs one `url_redirect.automatic.purge` Command. */
  readonly purge: (input: PurgeAutomaticInput) => Promise<PurgeAutomaticResult>;
  readonly batchSize?: number;
}

/**
 * `url_redirect.automatic.purge`, one Command per batch of missing entities (research R-8): asks
 * each present source which of the entities it tracks or an automatic rule targets no longer
 * exist, and removes their automatic rules and known rows. Manual rules stay; the compile flags
 * them `target_missing`.
 */
export async function runAutomaticPurge(deps: AutomaticPurgeDeps): Promise<{ commands: number; entities: number }> {
  const batch = deps.batchSize ?? PURGE_BATCH;
  let commands = 0;
  let entities = 0;
  for (const { source } of deps.registry.list()) {
    let after: string | null = null;
    for (;;) {
      const ids = await deps.trackedIds(source.entityType, after, batch);
      if (ids.length === 0) break;
      const missing = await source.missing(ids);
      if (missing.size > 0) {
        await deps.purge({ entityType: source.entityType, entityIds: [...missing].sort() });
        commands += 1;
        entities += missing.size;
      }
      after = ids[ids.length - 1] as string;
      if (ids.length < batch) break;
    }
  }
  return { commands, entities };
}

/** The entities of a type the known rows or the automatic rules name, keyset-paged. */
export async function trackedEntityIds(em: EntityManager, entityType: string, after: string | null, limit: number): Promise<string[]> {
  const rows = await em.execute<Array<{ id: string }>>(
    `select id from (
       select entity_id::text as id from url_redirect_known_addresses where entity_type = ?
       union
       select target_entity_id::text from url_redirect_rules
        where origin = 'automatic' and target_entity_type = ? and target_entity_id is not null
     ) tracked
     where ?::text is null or id collate "C" > ?
     order by id collate "C"
     limit ?`,
    [entityType, entityType, after, after, limit],
  );
  return rows.map((row) => row.id);
}

/** Live tester runs deleted per statement. */
export const TEST_RUN_EXPIRY_BATCH = 500;

/**
 * The expiry of live tester runs (data-model.md §5): runs past their `expires_at` — 14 days after
 * they were started — go with their rows, by a raw statement in batches, repeated until a batch is
 * short. No audit entry: a run's start has one, and its expiry is retention, not an operator's
 * change.
 */
export async function runTestRunExpiry(deps: { readonly deleteExpired: (limit: number) => Promise<number> }): Promise<number> {
  let deleted = 0;
  for (;;) {
    const count = await deps.deleteExpired(TEST_RUN_EXPIRY_BATCH);
    deleted += count;
    if (count < TEST_RUN_EXPIRY_BATCH) return deleted;
  }
}

/** One batch of expired runs; their rows go with them (`on delete cascade`). */
export async function deleteExpiredTestRuns(em: EntityManager, limit: number): Promise<number> {
  // command-coverage-ignore: retention of live tester runs past their 14 days (data-model.md §5);
  // each run was started by `url_redirect.test_run.create`, which has its audit entry.
  const rows = await em.execute<Array<{ id: string }>>(
    `delete from url_redirect_test_runs
      where id in (select id from url_redirect_test_runs where expires_at < now() order by expires_at limit ?)
      returning id`,
    [limit],
  );
  return rows.length;
}

/**
 * The close of stale live tester runs: a run still `queued` or `running` more than
 * {@link TEST_RUN_STALE_AFTER_MS} after it was created has lost its worker — a run is not retried —
 * and would otherwise show as running until it expires. It is marked `failed` with `finished_at`
 * set; the rows it recorded stay. Answers how many runs were closed.
 */
export async function markStaleTestRunsFailed(em: EntityManager, cutoff: Date): Promise<number> {
  // command-coverage-ignore: the system closes a live tester run whose worker is gone, as the
  // worker itself does on a failure; the run was started by `url_redirect.test_run.create`, which
  // has its audit entry.
  const rows = await em.execute<Array<{ id: string }>>(
    `update url_redirect_test_runs
        set status = 'failed', finished_at = now()
      where status in ('queued', 'running') and created_at < ?
      returning id`,
    [cutoff],
  );
  return rows.length;
}

/** The daily run, as the composition and the tests reach it. */
export class UrlRedirectMaintenanceService {
  constructor(
    private readonly deps: AutomaticPurgeDeps & {
      readonly log: { error(obj: object, msg: string): void };
      /** One batch of expired live tester runs; answers how many went. */
      readonly deleteExpiredTestRuns?: (limit: number) => Promise<number>;
      /** Marks failed the live tester runs queued or running since before `cutoff`; answers how many. */
      readonly failStaleTestRuns?: (cutoff: Date) => Promise<number>;
    },
  ) {}

  failStaleTestRuns(now: Date = new Date()): Promise<number> {
    const fail = this.deps.failStaleTestRuns;
    return fail === undefined ? Promise.resolve(0) : fail(new Date(now.getTime() - TEST_RUN_STALE_AFTER_MS));
  }

  purgeAutomatic(): Promise<{ commands: number; entities: number }> {
    return runAutomaticPurge(this.deps);
  }

  expireTestRuns(): Promise<number> {
    const deleteExpired = this.deps.deleteExpiredTestRuns;
    return deleteExpired === undefined ? Promise.resolve(0) : runTestRunExpiry({ deleteExpired });
  }

  run(): Promise<void> {
    return runMaintenance(
      {
        automatic_purge: () => this.purgeAutomatic(),
        test_run_stale: () => this.failStaleTestRuns(),
        test_run_expiry: () => this.expireTestRuns(),
      },
      this.deps.log,
    );
  }
}

/** The queue as the composition uses it: BullMQ's `Queue`, or a test's stand-in. */
export interface MaintenanceQueue {
  upsertJobScheduler(id: string, repeat: { pattern: string }, template: { name: string; data: Record<string, never> }): Promise<unknown>;
  close(): Promise<void>;
}

export function createMaintenanceQueue(connection: Redis): MaintenanceQueue {
  return new Queue(URL_REDIRECTS_MAINTENANCE_QUEUE, {
    connection,
    defaultJobOptions: { removeOnComplete: true, removeOnFail: { count: 50 }, attempts: 3, backoff: { type: 'exponential', delay: 60_000 } },
  }) as unknown as MaintenanceQueue;
}

/** The consumer and the daily schedule, where this process runs workers. */
export async function startMaintenanceWorker(input: {
  readonly connection: Redis;
  readonly queue: MaintenanceQueue;
  readonly run: () => Promise<void>;
  readonly attach: (worker: Worker) => void;
  readonly log: { error(obj: object, msg: string): void };
  /** BullMQ's key prefix; a test's own, so a shared Redis keeps runs apart. */
  readonly prefix?: string;
}): Promise<void> {
  // A job runs with no caller: the scope is opened here, on the platform-global state it clears.
  const worker = new Worker(URL_REDIRECTS_MAINTENANCE_QUEUE, () => enterSystemScope(MAINTENANCE_SCOPE_REASON, () => input.run()), {
    connection: input.connection,
    concurrency: 1,
    ...(input.prefix === undefined ? {} : { prefix: input.prefix }),
  });
  worker.on('failed', (job, err) => {
    input.log.error({ err, job: job?.name }, 'url_redirects: the daily maintenance failed; it is retried');
  });
  input.attach(worker);
  await input.queue.upsertJobScheduler(DAILY_SCHEDULER_ID, { pattern: MAINTENANCE_DAILY_PATTERN }, { name: MAINTENANCE_DAILY_JOB, data: {} });
}
