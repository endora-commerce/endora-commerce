import { LockMode, type EntityManager } from '@mikro-orm/postgresql';
import { PriceList } from '../entities/price-list.entity.js';
import { databaseClock } from './database-clock.js';
import { anyRowExists } from './scheduled-work-probe.js';
import type { SurfaceBookChange, SurfaceChange } from './surface-change.js';

/**
 * Status worker (feature 011 / FR-009, SC-006, research §R4 + §R13).
 *
 * Sweeps every 5 min on the existing BullMQ-class queue and:
 *   - Promotes `scheduled → active` when `starts_at <= now()`.
 *   - Expires `active → expired` when `ends_at < now()`.
 *
 * Idempotent under jitter: each transition bumps `modifiedAt` exactly once
 * because the candidate set is filtered to "still in old state" before each
 * pass. Public `sweep()` is a plain async method so tests can drive it
 * directly without Redis/BullMQ.
 *
 * Implementation note: uses MikroORM's EM API (find + mutate + flush) so
 * the worker participates in the caller's transaction during integration
 * tests; production path runs outside any test transaction so the same
 * code commits normally on the next worker tick.
 */
export interface SweepResult {
  scheduledToActive: number;
  activeToExpired: number;
}

export class PriceListStatusWorker {
  constructor(
    private readonly emFactory: () => EntityManager,
    /**
     * D-287 P0 — the pricing cache, told when a sweep flips anything. A list
     * the sweep activates or expires changes what customers are charged, and
     * the sweep used to tell nobody: a sale starting at midnight stayed
     * invisible for up to a further cache TTL after the sweep that started it.
     * Production hands in `PricingGeneration`, which reaches every process.
     */
    private readonly pricingCache?: { invalidateAll: (change?: SurfaceChange, options?: { marked?: boolean }) => void | Promise<void> },
    /**
     * Issue #3366 — marks the price surface inside the sweep's own transaction. A write to a list
     * that is not in force leaves the marking to this sweep, so a flip without its marks (the
     * process ends between the two) would leave the price order wrong with nothing to correct it.
     */
    private readonly markWithin?: (em: EntityManager, change: SurfaceChange) => Promise<void>,
  ) {}

  /**
   * Whether a {@link sweep} at `now` would flip anything — **yes or no, and
   * nothing else** (issue #120).
   *
   * The timer asks this before it opens its system scope, so that a tick with
   * no transition due writes no `tenant.escape_hatch` audit row. It runs with
   * no tenant context and returns one bit, through `anyRowExists`: no price
   * list leaves the statement. The predicate is the sweep's own two — a
   * `scheduled` list whose start has come, an `active` one whose end has
   * passed — and its answer is never handed to the sweep, which re-reads
   * inside the scope.
   *
   * **Two statements of the predicate, unlike the other scheduled probes.**
   * The sweep selects through the ORM (`em.find` with a filter object, so that
   * it joins the caller's unit of work and flushes entities), and a probe may
   * not load entities at all; sharing one would mean rewriting the sweep as
   * raw SQL. What holds the two together instead is a test per branch in
   * which only that branch makes the tick do its work
   * (`backend/test/integration/tenancy/idle-worker-ticks-audit.test.ts`).
   */
  async hasDueTransitions(now?: Date): Promise<boolean> {
    return anyRowExists(this.emFactory(), [
      {
        from: `from "price_lists" where "status" = 'scheduled' and "starts_at" is not null and "starts_at" <= coalesce(?::timestamptz, now())`,
        params: [now ?? null],
      },
      {
        from: `from "price_lists" where "status" = 'active' and "ends_at" is not null and "ends_at" < coalesce(?::timestamptz, now())`,
        params: [now ?? null],
      },
    ]);
  }

  /**
   * `now` is the database's clock unless a test gives one: a price goes by that clock, so a sweep
   * that ran ahead of it would mark a list whose price is still the old one, and never mark it again
   * (issue #3366).
   */
  async sweep(at?: Date): Promise<SweepResult> {
    // command-coverage-ignore: automatic date-driven status transitions
    // (scheduled→active / active→expired) by the background sweeper — a system
    // operation on a schedule, not an admin action; the manual admin transitions
    // (activate/draftify) are audited via their Commands.
    const em = this.emFactory();
    const swept = await em.transactional(async (tx) => {
      const now = at ?? (await databaseClock(tx));
      // Locked, and the condition asked again under the lock: a write that has just moved the dates
      // of one of these lists is not overwritten with a status its dates no longer give it.
      const toActivate = await tx.find(
        PriceList,
        { status: 'scheduled', startsAt: { $lte: now, $ne: null } },
        { lockMode: LockMode.PESSIMISTIC_WRITE },
      );
      const toExpire = await tx.find(
        PriceList,
        { status: 'active', endsAt: { $lt: now, $ne: null } },
        { lockMode: LockMode.PESSIMISTIC_WRITE },
      );
      for (const row of toActivate) row.status = 'active';
      for (const row of toExpire) row.status = 'expired';
      // On the price surface a flip is a status change of each swept book: its products, in the
      // profiles containing it (`contracts/price-surface.md` §4). Each was live before (scheduled or
      // active), which is what reaches them.
      const books: SurfaceBookChange[] = [...toActivate, ...toExpire].map((row) => ({
        facts: [
          {
            bookId: row.id,
            currencyCode: row.currency,
            audienceKind: row.audienceKind,
            isSystem: row.isSystem,
            live: true,
          },
        ],
        selections: 'stored',
      }));
      if (books.length > 0) {
        await tx.flush();
        await this.markWithin?.(tx, { kind: 'books', books });
      }
      return { books, scheduledToActive: toActivate.length, activeToExpired: toExpire.length };
    });

    // After the commit, and only when something flipped: an idle tick clears nothing.
    if (swept.books.length > 0) {
      await this.pricingCache?.invalidateAll({ kind: 'books', books: swept.books }, { marked: this.markWithin !== undefined });
    }

    return {
      scheduledToActive: swept.scheduledToActive,
      activeToExpired: swept.activeToExpired,
    };
  }
}
