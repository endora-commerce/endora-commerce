import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { categoryUrlKeysUpdatedEventSchema } from '@endora-commerce/contracts';
import type { EventBus } from '@endora-commerce/platform/events';
import { rethrowIfModuleDisabled, type PlatformLogger } from '@endora-commerce/platform/kernel';

/**
 * Feature 214 (research R-22, review S2, delta review F2/F3) — announcing the upgrade's renames.
 *
 * The migration that brought every category slug into the key grammar and made it unique
 * (`20261217T205641_catalog_category_url_keys.ts`) emits no event: search documents keep the old
 * slugs, the megamenu cache keeps old links, the sitemaps look fresh and spec 213 waits for its
 * sweep. An instance whose slugs came from files may have most of its categories renamed, so the
 * announcement is bounded work on a queue, not a boot step (Constitution X), after
 * `quote_requests`' `rfq-expiry-sweep-worker.ts`:
 *
 * - **Boot only enqueues** ({@link enqueueCategoryUpgradeAnnounce}): one `exists` select; when true,
 *   one job with the fixed id {@link CATEGORY_UPGRADE_ANNOUNCE_JOB_ID}, so processes booting together
 *   enqueue it once.
 * - **A failed job never blocks a later one**: 5 attempts with exponential backoff, and removed on
 *   completion and on failure — BullMQ ignores an `add` whose id exists in any state, so a retained
 *   failure would block the next boot's job. A failure is logged at `error` with what is left.
 * - **At-least-once, in chunks of 200** ({@link CategoryUpgradeAnnouncer}): claim (`announcing_at`,
 *   `for update skip locked`, a 10-minute lease), emit, confirm (`announced_at`). A run that dies
 *   between emit and confirm leaves its chunk claimed; after the lease the next run re-emits exactly
 *   those rows. Every consumer is idempotent.
 * - **No subtree is re-indexed twice**: a category with a renamed ancestor gets
 *   `category.url_keys.updated.v1` instead of `category.updated.v1`, which already makes search
 *   re-index the ancestor's whole subtree.
 * - **Revalidation once per chunk**: the chunk's emits run inside the catalog revalidation batch.
 *
 * The one writer of `category_upgrade_slug_renames` apart from the migration (it creates the rows)
 * and the former-spelling Command (`legacy_redirect`): this file sets `announcing_at` and
 * `announced_at` only.
 */

export const CATEGORY_UPGRADE_ANNOUNCE_QUEUE = 'catalog-category-upgrade-announce';
export const CATEGORY_UPGRADE_ANNOUNCE_JOB_ID = 'catalog-category-upgrade-announce';
export const CATEGORY_UPGRADE_ANNOUNCE_CHUNK = 200;
export const CATEGORY_UPGRADE_ANNOUNCE_LEASE = '10 minutes';
export const CATEGORY_UPGRADE_ANNOUNCE_SCOPE_REASON = 'catalog: announce the category URL key upgrade';

export const CATEGORY_UPGRADE_ANNOUNCE_JOB_OPTIONS = {
  jobId: CATEGORY_UPGRADE_ANNOUNCE_JOB_ID,
  attempts: 5,
  backoff: { type: 'exponential', delay: 30_000 },
  removeOnComplete: true,
  removeOnFail: true,
} as const;

export type CategoryUpgradeAnnounceJobData = Record<string, never>;

/** Whether any rename is still unannounced: the boot hook's one question. */
export async function hasUnannouncedRenames(em: EntityManager): Promise<boolean> {
  const rows = await em
    .getConnection()
    .execute<Array<{ due: boolean }>>(
      `select exists (select 1 from "category_upgrade_slug_renames" where "announced_at" is null) as "due"`,
    );
  return rows[0]?.due === true;
}

/** Boot: ask once, and enqueue the one job when something is unannounced. Answers whether it enqueued. */
export async function enqueueCategoryUpgradeAnnounce(deps: {
  hasUnannounced: () => Promise<boolean>;
  queue: { add(name: string, data: CategoryUpgradeAnnounceJobData, options: typeof CATEGORY_UPGRADE_ANNOUNCE_JOB_OPTIONS): Promise<unknown> };
}): Promise<boolean> {
  if (!(await deps.hasUnannounced())) return false;
  await deps.queue.add('announce', {}, CATEGORY_UPGRADE_ANNOUNCE_JOB_OPTIONS);
  return true;
}

export interface ClaimedRename {
  id: string;
  categoryId: string;
}

export interface CategoryUpgradeAnnouncerDeps {
  emFactory: () => EntityManager;
  eventBus: Pick<EventBus, 'emit' | 'run'>;
  /** The catalog revalidation batch: `catalog:categories` once per chunk. */
  batch: <T>(fn: () => Promise<T>) => Promise<T>;
  chunkSize?: number;
}

/** The claim, emit, confirm cycles over `category_upgrade_slug_renames`. */
export class CategoryUpgradeAnnouncer {
  constructor(private readonly deps: CategoryUpgradeAnnouncerDeps) {}

  /** Claims up to one chunk of unannounced rows whose claim is absent or older than the lease. */
  async claim(): Promise<ClaimedRename[]> {
    const rows = await this.deps
      .emFactory()
      .getConnection()
      .execute<Array<{ id: string; category_id: string }>>(
        `update "category_upgrade_slug_renames" set "announcing_at" = now()
          where "id" in (
            select "id" from "category_upgrade_slug_renames"
             where "announced_at" is null
               and ("announcing_at" is null or "announcing_at" < now() - interval '${CATEGORY_UPGRADE_ANNOUNCE_LEASE}')
             order by "renamed_at", "id"
             limit ?
             for update skip locked)
          returning "id"::text as "id", "category_id"::text as "category_id"`,
        [this.deps.chunkSize ?? CATEGORY_UPGRADE_ANNOUNCE_CHUNK],
      );
    return rows.map((row) => ({ id: row.id, categoryId: row.category_id }));
  }

  /** The claimed categories with a renamed ancestor (any row of the table): they get the lighter event. */
  async #withRenamedAncestor(categoryIds: readonly string[]): Promise<Set<string>> {
    const rows = await this.deps
      .emFactory()
      .getConnection()
      .execute<Array<{ start: string }>>(
        `with recursive "up" ("start", "id", "depth") as (
           select c."id", c."parent_category_id", 1 from "categories" c where c."id" = any(array[?]::uuid[])
           union all
           select u."start", p."parent_category_id", u."depth" + 1 from "up" u join "categories" p on p."id" = u."id"
            where u."id" is not null and u."depth" < 64
         )
         select distinct u."start"::text as "start" from "up" u
          where u."id" is not null and exists (select 1 from "category_upgrade_slug_renames" r where r."category_id" = u."id")`,
        [[...categoryIds]],
      );
    return new Set(rows.map((row) => row.start));
  }

  /** Emits the claimed chunk's events (inside one revalidation batch), then confirms the rows. */
  async announce(claimed: readonly ClaimedRename[]): Promise<number> {
    if (claimed.length === 0) return 0;
    const categoryIds = [...new Set(claimed.map((row) => row.categoryId))];
    const nested = await this.#withRenamedAncestor(categoryIds);
    await this.deps.batch(() =>
      this.deps.eventBus.run(async () => {
        for (const categoryId of categoryIds) {
          const payload = categoryUrlKeysUpdatedEventSchema.parse({ categoryId });
          const event = { eventId: randomUUID(), occurredAt: new Date().toISOString(), ...payload };
          this.deps.eventBus.emit(nested.has(categoryId) ? 'category.url_keys.updated.v1' : 'category.updated.v1', event);
        }
      }),
    );
    await this.deps
      .emFactory()
      .getConnection()
      .execute(`update "category_upgrade_slug_renames" set "announced_at" = now() where "id" = any(array[?]::uuid[])`, [
        claimed.map((row) => row.id),
      ]);
    return claimed.length;
  }

  /** Claims and announces chunks until a claim comes back empty. */
  async run(): Promise<{ announced: number; chunks: number }> {
    let announced = 0;
    let chunks = 0;
    for (;;) {
      const claimed = await this.claim();
      if (claimed.length === 0) return { announced, chunks };
      announced += await this.announce(claimed);
      chunks += 1;
    }
  }

  /** The rows still unannounced, for the failure log. */
  async remaining(): Promise<number> {
    const rows = await this.deps
      .emFactory()
      .getConnection()
      .execute<Array<{ n: string }>>(`select count(*)::text as "n" from "category_upgrade_slug_renames" where "announced_at" is null`);
    return Number(rows[0]?.n ?? 0);
  }
}

export interface CategoryUpgradeAnnounceJobDeps {
  announcer: Pick<CategoryUpgradeAnnouncer, 'run' | 'remaining'>;
  log: PlatformLogger;
  /** The system scope the job runs in (`enterSystemScope`); a test runs `fn` as it is. */
  scope: <T>(fn: () => Promise<T>) => Promise<T>;
}

/** One job: announce everything unannounced; a failure is logged with what is left and rethrown, so BullMQ retries. */
export async function runCategoryUpgradeAnnounceJob(deps: CategoryUpgradeAnnounceJobDeps): Promise<void> {
  try {
    const result = await deps.scope(() => deps.announcer.run());
    if (result.announced > 0) deps.log.info({ ...result }, 'catalog: announced the category URL key upgrade');
  } catch (error) {
    rethrowIfModuleDisabled(error);
    let remaining: number | null = null;
    try {
      remaining = await deps.announcer.remaining();
    } catch (countError) {
      rethrowIfModuleDisabled(countError);
    }
    deps.log.error(
      { remaining, error: error instanceof Error ? error.message : String(error) },
      'catalog: the category URL key upgrade announce job failed; it retries, and the next boot enqueues it again',
    );
    throw error;
  }
}

export function createCategoryUpgradeAnnounceQueue(redis: Redis, prefix?: string): Queue<CategoryUpgradeAnnounceJobData> {
  return new Queue<CategoryUpgradeAnnounceJobData>(CATEGORY_UPGRADE_ANNOUNCE_QUEUE, {
    connection: redis,
    ...(prefix !== undefined ? { prefix } : {}),
  });
}

/**
 * Build and start the consumer — where the host says this process runs one (`processRunsWorkers`)
 * and offers a connection (`moduleQueueRedis`). Concurrency 1. `attach` is `ctx.worker`, which stops
 * the consumer with the module; `onClose` registers the queue's shutdown. Answers whether a
 * consumer was started.
 */
export async function startCategoryUpgradeAnnounce(input: {
  readonly announcer: Pick<CategoryUpgradeAnnouncer, 'run' | 'remaining'>;
  readonly log: PlatformLogger;
  readonly scope?: <T>(fn: () => Promise<T>) => Promise<T>;
  readonly processRunsWorkers: boolean;
  readonly moduleQueueRedis: Redis | undefined;
  readonly attach: (worker: Worker<CategoryUpgradeAnnounceJobData>) => void;
  readonly onClose: (close: () => Promise<void>) => void;
  readonly queuePrefix?: string;
}): Promise<boolean> {
  const { processRunsWorkers, moduleQueueRedis, queuePrefix } = input;
  if (!processRunsWorkers || moduleQueueRedis === undefined) return false;
  const scope = input.scope ?? ((fn) => fn());
  input.attach(
    new Worker<CategoryUpgradeAnnounceJobData>(
      CATEGORY_UPGRADE_ANNOUNCE_QUEUE,
      () => runCategoryUpgradeAnnounceJob({ announcer: input.announcer, log: input.log, scope }),
      { connection: moduleQueueRedis, concurrency: 1, ...(queuePrefix !== undefined ? { prefix: queuePrefix } : {}) },
    ),
  );
  return true;
}
