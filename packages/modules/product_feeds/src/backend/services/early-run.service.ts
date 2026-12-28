import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import { FeedRun } from '../entities/feed-run.entity.js';
import { ProductFeed } from '../entities/product-feed.entity.js';
import {
  EARLY_RUN_MAX_WAIT_MS,
  EARLY_RUN_MIN_INTERVAL_MS,
  EARLY_RUN_QUIET_MS,
  earlyRunPlan,
} from './early-run-plan.js';
import { anyRowExists } from './scheduled-work-probe.js';

/**
 * Starts the early runs that are due (issue #439). Called by the module's
 * five-minute tick.
 *
 * The mark is not cleared here but by the run's claim (`FeedRunService.claim`),
 * whichever run that is. So a change made before the claim is in the file, one
 * made after it waits for the next run, and a start that never reached a worker
 * leaves the mark standing.
 *
 * `early_run_started_at`, set under a row lock, is what keeps two processes from
 * starting two runs: the second one finds the interval not over.
 */

export interface EarlyRunServiceDeps {
  emFactory: () => EntityManager;
  enqueueRun: (job: { productFeedId: string; feedRunId: string }) => Promise<void>;
  logWarn?: (message: string, detail: Record<string, unknown>) => void;
}

const seconds = (ms: number): string => `interval '${ms / 1000} seconds'`;

/**
 * Feeds whose run may be due. Wider than {@link earlyRunPlan}, which also knows
 * the last run's duration and the schedule.
 */
const DUE_FEEDS = `"early_run_on_change" and "enabled" and "current_run_id" is null
  and "change_waiting_since" is not null
  and ("change_last_at" <= now() - ${seconds(EARLY_RUN_QUIET_MS)}
       or "change_waiting_since" <= now() - ${seconds(EARLY_RUN_MAX_WAIT_MS)})
  and ("early_run_started_at" is null or "early_run_started_at" <= now() - ${seconds(EARLY_RUN_MIN_INTERVAL_MS)})`;

export class EarlyRunService {
  constructor(private readonly deps: EarlyRunServiceDeps) {}

  /** Asked outside any tenant scope, so it answers yes or no (issue #120). */
  async hasDueFeeds(): Promise<boolean> {
    return anyRowExists(this.deps.emFactory(), [{ from: `from "product_feeds" where ${DUE_FEEDS}`, params: [] }]);
  }

  /** Returns how many runs were started. */
  async startDue(): Promise<number> {
    const rows = (await this.deps
      .emFactory()
      .getConnection()
      .execute(`select "id" from "product_feeds" where ${DUE_FEEDS} order by "change_waiting_since"`, [], 'all')) as Array<{
      id: string;
    }>;
    let started = 0;
    for (const { id } of rows) {
      try {
        if (await this.#start(id)) started += 1;
      } catch (err) {
        this.deps.logWarn?.('product_feeds: an early run could not be started', { feedId: id, error: String(err) });
      }
    }
    return started;
  }

  async #start(feedId: string): Promise<boolean> {
    // command-coverage-ignore: machine work with no administrator behind it, as a scheduled run.
    const prepared = await this.deps.emFactory().transactional(async (em) => {
      const feed = await em.findOne(ProductFeed, { id: feedId }, { lockMode: LockMode.PESSIMISTIC_WRITE });
      if (!feed || feed.currentRunId) return null;
      const lastRun = feed.lastRunId ? await em.findOne(FeedRun, { id: feed.lastRunId }) : null;
      const now = new Date();
      const plan = earlyRunPlan(feed, lastRun?.durationMs ?? null, now);
      if (!plan || plan.by !== 'early' || plan.runsAt > now) return null;
      const previousStart = feed.earlyRunStartedAt ?? null;
      feed.earlyRunStartedAt = now;
      const run = em.create(FeedRun, {
        productFeedId: feedId,
        trigger: 'early',
        triggeredByAdminUserId: null,
        status: 'queued',
      });
      em.persist(run);
      await em.flush();
      return { runId: run.id, previousStart };
    });
    if (!prepared) return false;

    try {
      await this.deps.enqueueRun({ productFeedId: feedId, feedRunId: prepared.runId });
    } catch (err) {
      // The mark still stands, so the next tick tries again.
      await this.deps.emFactory().transactional(async (em) => {
        await em.nativeDelete(FeedRun, { id: prepared.runId, status: 'queued' });
        await em.nativeUpdate(ProductFeed, { id: feedId }, { earlyRunStartedAt: prepared.previousStart });
      });
      throw err;
    }
    return true;
  }
}
