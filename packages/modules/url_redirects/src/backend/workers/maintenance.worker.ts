import { Queue, Worker, type Job } from 'bullmq';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Redis } from 'ioredis';
import {
  URL_REDIRECT_NOT_FOUND_NEW_PER_WINDOW,
  URL_REDIRECT_NOT_FOUND_PATH_MAX,
  URL_REDIRECT_NOT_FOUND_PER_CHANNEL,
  URL_REDIRECT_TELEMETRY_STORED_MAX,
} from '@endora-commerce/contracts';
import { enterSystemScope } from '@endora-commerce/platform/kernel';
import type { PurgeAutomaticInput, PurgeAutomaticResult } from '../commands/automatic.commands.js';
import { TEST_RUN_STALE_AFTER_MS } from '../commands/test-run.commands.js';
import type { AddressSourceEntry } from '../services/address-source-registry.js';
import { selectEvictions } from '../services/not-found-eviction.js';
import type { NotFoundTable, NotFoundUpsertRow } from '../services/not-found-log.js';
import type { TelemetryAggregates } from '../services/telemetry.service.js';

/**
 * `url_redirects.maintenance` (`specs/213-url-redirects/` research R-8, R-10, data-model.md §3, §4,
 * §5b) — the module's scheduled runs, on one queue:
 *
 * - **daily** ({@link MAINTENANCE_DAILY_JOB}): each task of {@link MAINTENANCE_DAILY_TASKS} runs on
 *   its own — one that fails is logged and the others still run; the job then fails, so BullMQ
 *   retries it. Today: the automatic purge (T087, T089), the expiry of not-found paths unseen for
 *   the retention period (T095), the close of live tester runs whose worker is gone, and the expiry
 *   of live tester runs after 14 days (T103, T105), the purge of bulk deletions past their 180 days
 *   and the 180-day clear of `url_redirect_imports.pre_state` (T121, T125);
 * - **every five minutes** ({@link MAINTENANCE_TELEMETRY_JOB}): the storefront's telemetry moves from
 *   Redis into the rules' hit counters and `url_redirect_not_found_paths`, and each channel's log is
 *   trimmed to its bound (T095, ruling OQ-4).
 */

export const URL_REDIRECTS_MAINTENANCE_QUEUE = 'url_redirects.maintenance';
export const MAINTENANCE_DAILY_JOB = 'daily';
const DAILY_SCHEDULER_ID = 'url_redirects.maintenance.daily';
const MAINTENANCE_SCOPE_REASON = 'url_redirects: scheduled maintenance of platform-global redirect state';
/** 03:17 every day, off the hour other schedules crowd. */
export const MAINTENANCE_DAILY_PATTERN = '17 3 * * *';

/** The daily tasks, in the order they run. */
export const MAINTENANCE_DAILY_TASKS = [
  'automatic_purge',
  'not_found_retention',
  'test_run_stale',
  'test_run_expiry',
  'operation_expiry',
  'import_pre_state_expiry',
] as const;

/** The telemetry persistence, on the five-minute window the telemetry route counts in (research R-10). */
export const MAINTENANCE_TELEMETRY_JOB = 'telemetry';
const TELEMETRY_SCHEDULER_ID = 'url_redirects.maintenance.telemetry';
/** Every five minutes, on the window boundaries the route's quotas count in. */
export const MAINTENANCE_TELEMETRY_PATTERN = '*/5 * * * *';

/** `url_redirects.not_found_retention_days` when the setting holds nothing usable (manifest default). */
export const NOT_FOUND_RETENTION_DEFAULT_DAYS = 90;
const DAY_MS = 24 * 60 * 60_000;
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

export interface TelemetryPersistenceDeps {
  /** Every sales channel's id: the not-found aggregates are kept per channel. */
  readonly channelIds: () => Promise<readonly string[]>;
  readonly aggregates: TelemetryAggregates;
  readonly table: NotFoundTable;
  readonly now?: () => Date;
}

export interface TelemetryPersistenceResult {
  /** Rules whose counters moved. */
  readonly rules: number;
  /** Paths written, new or added to. */
  readonly paths: number;
  /** New paths over the window's 2 000. */
  readonly dropped: number;
  /** Paths trimmed at the bound. */
  readonly evicted: number;
}

/**
 * The five-minute telemetry task (T095; ruling OQ-4; research R-10): the rule hits into their
 * counters ({@link NotFoundTable.addRuleHits}, a raw update that moves neither `version` nor
 * `updated_at`), then per channel the not-found counts into the log — known paths added to, at most
 * 2 000 new ones, the most requested first, the rest counted as dropped — and the log trimmed to
 * 20 000 paths through `selectEvictions`. What a run took is forgotten only once it is written, so a
 * run that fails leaves it for the next.
 */
export async function persistTelemetry(deps: TelemetryPersistenceDeps): Promise<TelemetryPersistenceResult> {
  const now = (deps.now ?? (() => new Date()))();
  const hits = await deps.aggregates.takeHits();
  const rules = hits.entries.length === 0 ? 0 : await deps.table.addRuleHits(hits.entries);
  await hits.done();

  let paths = 0;
  let dropped = 0;
  let evicted = 0;
  for (const channelId of await deps.channelIds()) {
    const taken = await deps.aggregates.takeNotFound(channelId);
    if (taken.entries.length > 0) {
      const merged = new Map<string, NotFoundUpsertRow>();
      for (const entry of taken.entries) {
        const truncated = entry.path.length > URL_REDIRECT_NOT_FOUND_PATH_MAX;
        const path = truncated ? entry.path.slice(0, URL_REDIRECT_NOT_FOUND_PATH_MAX) : entry.path;
        const current = merged.get(path);
        merged.set(path, {
          path,
          truncated: truncated || (current?.truncated ?? false),
          hits: Math.min((current?.hits ?? 0) + entry.hits, URL_REDIRECT_TELEMETRY_STORED_MAX),
          firstSeenAt: current === undefined || entry.firstAt < current.firstSeenAt ? entry.firstAt : current.firstSeenAt,
          lastSeenAt: current === undefined || entry.lastAt > current.lastSeenAt ? entry.lastAt : current.lastSeenAt,
        });
      }
      const rows = [...merged.values()];
      const known = await deps.table.existingPaths(channelId, rows.map((row) => row.path));
      const fresh = rows
        .filter((row) => !known.has(row.path))
        .sort((a, b) => b.hits - a.hits || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      const admitted = fresh.slice(0, URL_REDIRECT_NOT_FOUND_NEW_PER_WINDOW);
      const over = fresh.length - admitted.length;
      const written = [...rows.filter((row) => known.has(row.path)), ...admitted];
      await deps.table.upsert(channelId, written);
      if (over > 0) await deps.aggregates.addDropped(channelId, over, now);
      paths += written.length;
      dropped += over;
    }
    await taken.done();
    if ((await deps.table.count(channelId)) > URL_REDIRECT_NOT_FOUND_PER_CHANNEL) {
      const evictions = selectEvictions(await deps.table.evictionCandidates(channelId), URL_REDIRECT_NOT_FOUND_PER_CHANNEL);
      evicted += await deps.table.deleteIds(evictions.map((row) => row.id));
    }
  }
  return { rules, paths, dropped, evicted };
}

export interface NotFoundExpiryDeps {
  readonly channelIds: () => Promise<readonly string[]>;
  readonly table: Pick<NotFoundTable, 'deleteUnseenBefore'>;
  /** The channel's `url_redirects.not_found_retention_days`; `null` for the default. */
  readonly retentionDays: (channelId: string) => Promise<number | null>;
  readonly now?: () => Date;
}

/** The daily expiry (Story 6 scenario 5): paths not requested for the channel's retention period leave the log. */
export async function expireNotFoundPaths(deps: NotFoundExpiryDeps): Promise<number> {
  const now = (deps.now ?? (() => new Date()))().getTime();
  let removed = 0;
  for (const channelId of await deps.channelIds()) {
    const days = (await deps.retentionDays(channelId)) ?? NOT_FOUND_RETENTION_DEFAULT_DAYS;
    removed += await deps.table.deleteUnseenBefore(channelId, new Date(now - days * DAY_MS));
  }
  return removed;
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

/** Bulk deletions deleted, and imports' undo states cleared, per statement. */
export const OPERATION_EXPIRY_BATCH = 500;

/** How long an import's undo is offered (data-model.md §3): its `pre_state` is cleared after this. */
export const IMPORT_PRE_STATE_RETENTION_DAYS = 180;

/**
 * The purge of bulk deletions past their `expires_at` — 180 days after the delete (research R-22
 * §2; data-model.md §5b): the rows go by a raw statement in batches, repeated until a batch is
 * short. No audit entry: the deletion has its own, and nothing references the row.
 */
export async function runOperationExpiry(deps: { readonly deleteExpired: (limit: number) => Promise<number> }): Promise<number> {
  let deleted = 0;
  for (;;) {
    const count = await deps.deleteExpired(OPERATION_EXPIRY_BATCH);
    deleted += count;
    if (count < OPERATION_EXPIRY_BATCH) return deleted;
  }
}

/** One batch of expired bulk deletions. */
export async function deleteExpiredOperations(em: EntityManager, limit: number): Promise<number> {
  // command-coverage-ignore: retention of bulk deletions past their 180 days (research R-22 §2);
  // each was written by `url_redirect.bulk_update`, which has its audit entry.
  const rows = await em.execute<Array<{ id: string }>>(
    `delete from url_redirect_operations
      where id in (select id from url_redirect_operations where expires_at < now() order by expires_at limit ?)
      returning id`,
    [limit],
  );
  return rows.length;
}

/**
 * The clear of imports' undo state after {@link IMPORT_PRE_STATE_RETENTION_DAYS} (data-model.md
 * §3): an import created before then keeps its row and counts, but its `pre_state` is set to null,
 * so its undo is no longer offered. In batches, repeated until a batch is short.
 */
export async function runImportPreStateExpiry(deps: {
  readonly clear: (cutoff: Date, limit: number) => Promise<number>;
  readonly now?: () => Date;
}): Promise<number> {
  const now = (deps.now ?? (() => new Date()))();
  const cutoff = new Date(now.getTime() - IMPORT_PRE_STATE_RETENTION_DAYS * DAY_MS);
  let cleared = 0;
  for (;;) {
    const count = await deps.clear(cutoff, OPERATION_EXPIRY_BATCH);
    cleared += count;
    if (count < OPERATION_EXPIRY_BATCH) return cleared;
  }
}

/** One batch of imports created before `cutoff` whose undo state is cleared. */
export async function clearImportPreStateBatch(em: EntityManager, cutoff: Date, limit: number): Promise<number> {
  // command-coverage-ignore: retention of an import's undo state after 180 days (data-model.md §3);
  // the import was applied by `url_redirect.import`, which has its audit entry.
  const rows = await em.execute<Array<{ id: string }>>(
    `update url_redirect_imports
        set pre_state = null
      where id in (select id from url_redirect_imports where pre_state is not null and created_at < ? order by created_at limit ?)
      returning id`,
    [cutoff, limit],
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

/** The maintenance runs, as the composition and the tests reach them. */
export class UrlRedirectMaintenanceService {
  constructor(
    private readonly deps: AutomaticPurgeDeps & {
      readonly log: { error(obj: object, msg: string): void };
      readonly telemetry?: TelemetryPersistenceDeps;
      readonly expiry?: NotFoundExpiryDeps;
      /** One batch of expired live tester runs; answers how many went. */
      readonly deleteExpiredTestRuns?: (limit: number) => Promise<number>;
      /** Marks failed the live tester runs queued or running since before `cutoff`; answers how many. */
      readonly failStaleTestRuns?: (cutoff: Date) => Promise<number>;
      /** One batch of bulk deletions past their expiry; answers how many went. */
      readonly deleteExpiredOperations?: (limit: number) => Promise<number>;
      /** One batch of imports created before `cutoff` whose undo state is cleared; answers how many. */
      readonly clearImportPreStates?: (cutoff: Date, limit: number) => Promise<number>;
    },
  ) {}

  failStaleTestRuns(now: Date = new Date()): Promise<number> {
    const fail = this.deps.failStaleTestRuns;
    return fail === undefined ? Promise.resolve(0) : fail(new Date(now.getTime() - TEST_RUN_STALE_AFTER_MS));
  }

  purgeAutomatic(): Promise<{ commands: number; entities: number }> {
    return runAutomaticPurge(this.deps);
  }

  /** The five-minute telemetry task; nothing to do where the composition gave it no store. */
  async persistTelemetry(): Promise<TelemetryPersistenceResult> {
    if (this.deps.telemetry === undefined) return { rules: 0, paths: 0, dropped: 0, evicted: 0 };
    return persistTelemetry(this.deps.telemetry);
  }

  async expireNotFound(): Promise<number> {
    return this.deps.expiry === undefined ? 0 : expireNotFoundPaths(this.deps.expiry);
  }

  expireTestRuns(): Promise<number> {
    const deleteExpired = this.deps.deleteExpiredTestRuns;
    return deleteExpired === undefined ? Promise.resolve(0) : runTestRunExpiry({ deleteExpired });
  }

  expireOperations(): Promise<number> {
    const deleteExpired = this.deps.deleteExpiredOperations;
    return deleteExpired === undefined ? Promise.resolve(0) : runOperationExpiry({ deleteExpired });
  }

  clearImportPreStates(now: Date = new Date()): Promise<number> {
    const clear = this.deps.clearImportPreStates;
    return clear === undefined ? Promise.resolve(0) : runImportPreStateExpiry({ clear, now: () => now });
  }

  run(): Promise<void> {
    return runMaintenance(
      {
        automatic_purge: () => this.purgeAutomatic(),
        not_found_retention: () => this.expireNotFound(),
        test_run_stale: () => this.failStaleTestRuns(),
        test_run_expiry: () => this.expireTestRuns(),
        operation_expiry: () => this.expireOperations(),
        import_pre_state_expiry: () => this.clearImportPreStates(),
      },
      this.deps.log,
    );
  }

  /** One job of the queue, by its name; an unknown name fails, so it is seen. */
  async process(job: Pick<Job, 'name'>): Promise<void> {
    if (job.name === MAINTENANCE_DAILY_JOB) return this.run();
    if (job.name === MAINTENANCE_TELEMETRY_JOB) {
      await this.persistTelemetry();
      return;
    }
    throw new Error(`url_redirects maintenance: unknown job ${job.name}`);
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

/** The consumer and the two schedules, where this process runs workers. */
export async function startMaintenanceWorker(input: {
  readonly connection: Redis;
  readonly queue: MaintenanceQueue;
  readonly process: (job: Pick<Job, 'name'>) => Promise<void>;
  readonly attach: (worker: Worker) => void;
  readonly log: { error(obj: object, msg: string): void };
  /** BullMQ's key prefix; a test's own, so a shared Redis keeps runs apart. */
  readonly prefix?: string;
}): Promise<void> {
  // A job runs with no caller: the scope is opened here, on the platform-global state it writes.
  const worker = new Worker(URL_REDIRECTS_MAINTENANCE_QUEUE, (job) => enterSystemScope(MAINTENANCE_SCOPE_REASON, () => input.process(job)), {
    connection: input.connection,
    concurrency: 1,
    ...(input.prefix === undefined ? {} : { prefix: input.prefix }),
  });
  worker.on('failed', (job, err) => {
    input.log.error({ err, job: job?.name }, 'url_redirects: a maintenance run failed; it is retried');
  });
  input.attach(worker);
  await input.queue.upsertJobScheduler(DAILY_SCHEDULER_ID, { pattern: MAINTENANCE_DAILY_PATTERN }, { name: MAINTENANCE_DAILY_JOB, data: {} });
  await input.queue.upsertJobScheduler(
    TELEMETRY_SCHEDULER_ID,
    { pattern: MAINTENANCE_TELEMETRY_PATTERN },
    { name: MAINTENANCE_TELEMETRY_JOB, data: {} },
  );
}
