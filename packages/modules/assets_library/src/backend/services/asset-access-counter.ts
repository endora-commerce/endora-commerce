import type { EntityManager } from '@mikro-orm/postgresql';
import { rethrowIfModuleDisabled, type PlatformLogger } from '@endora-commerce/platform/kernel';
import type { AssetAccessKind } from '../entities/asset-access-day.entity.js';
import { dayIn } from './reporting-time-zone.js';

/** How long an opening waits in memory at most before it is written. */
export const ACCESS_FLUSH_AFTER_MS = 5_000;
/** How many distinct (file, kind, quarter of an hour) entries are held; an opening past it is dropped. */
export const ACCESS_PENDING_MAX = 20_000;
/** How many rows one statement writes. */
const ROWS_PER_STATEMENT = 500;
/** Every time zone's day starts on a quarter of an hour, so this is as fine as a day needs. */
const QUARTER_MS = 15 * 60_000;

export interface AssetAccessCounterDeps {
  readonly emFactory: () => EntityManager;
  readonly timeZone: () => Promise<string>;
  readonly log: Pick<PlatformLogger, 'warn'>;
  readonly now?: () => Date;
  readonly flushAfterMs?: number;
  readonly maxPending?: number;
}

interface Entry {
  readonly assetId: string;
  readonly kind: AssetAccessKind;
  readonly quarter: number;
  count: number;
}

/**
 * Counts the openings of files (`specs/225-asset-qr-codes/` FR-010 – FR-013).
 *
 * `record` only adds in memory, so no answer waits for the count or fails with it. What was added
 * is written every few seconds and once more at a normal shutdown, with statements that add to the
 * stored number, so several processes never overwrite each other. A crash loses those seconds.
 *
 * While the write fails the openings are kept and tried again; what is held is bounded by the
 * number of distinct files, and an opening past the bound is dropped and reported.
 */
export class AssetAccessCounter {
  #pending = new Map<string, Entry>();
  #dropped = 0;
  #timer: NodeJS.Timeout | null = null;
  #flushing: Promise<void> | null = null;
  #closed = false;

  constructor(private readonly deps: AssetAccessCounterDeps) {}

  /** Adds one opening. Never throws and never waits. */
  record(assetId: string, kind: AssetAccessKind): void {
    const at = this.deps.now?.() ?? new Date();
    this.#add({ assetId, kind, quarter: Math.floor(at.getTime() / QUARTER_MS), count: 1 });
    this.#schedule();
  }

  #add(entry: Entry): void {
    const key = `${entry.assetId}|${entry.kind}|${entry.quarter}`;
    const held = this.#pending.get(key);
    if (held) held.count += entry.count;
    else if (this.#pending.size >= (this.deps.maxPending ?? ACCESS_PENDING_MAX)) this.#dropped += entry.count;
    else this.#pending.set(key, { ...entry });
  }

  #schedule(): void {
    if (this.#timer !== null || this.#closed) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      // Settled either way: nobody waits for this write, and what failed is kept and reported.
      void Promise.allSettled([this.writeNow()]);
    }, this.deps.flushAfterMs ?? ACCESS_FLUSH_AFTER_MS);
    this.#timer.unref();
  }

  /** Writes what is held. A failed write is reported and keeps the openings for the next one. */
  async writeNow(): Promise<void> {
    // One write at a time: the openings added meanwhile belong to the next.
    while (this.#flushing !== null) await this.#flushing;
    if (this.#pending.size === 0) return;
    this.#flushing = this.#write().finally(() => {
      this.#flushing = null;
    });
    await this.#flushing;
  }

  /** The last write, at a normal shutdown. */
  async close(): Promise<void> {
    this.#closed = true;
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    await this.writeNow();
  }

  async #write(): Promise<void> {
    const taken = [...this.#pending.values()];
    const dropped = this.#dropped;
    this.#pending = new Map();
    this.#dropped = 0;
    let rest = taken;
    try {
      const timeZone = await this.deps.timeZone();
      // Sorted, so that two processes writing the same rows take them in the same order.
      const sorted = taken
        .map((entry) => ({ entry, day: dayIn(timeZone, new Date(entry.quarter * QUARTER_MS)) }))
        .sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : 1));
      rest = sorted.map((row) => row.entry);
      while (rest.length > 0) {
        const batch = sorted.slice(sorted.length - rest.length).slice(0, ROWS_PER_STATEMENT);
        await this.#insert(batch);
        rest = rest.slice(batch.length);
      }
    } catch (error) {
      for (const entry of rest) this.#add(entry);
      this.#schedule();
      this.deps.log.warn(
        { event: 'assets_library.access_counts.write_failed', error: error instanceof Error ? error.message : String(error) },
        'assets_library: the openings of files could not be written; they are kept and tried again',
      );
      rethrowIfModuleDisabled(error);
    }
    if (dropped > 0) {
      this.deps.log.warn(
        { event: 'assets_library.access_counts.dropped', dropped },
        'assets_library: too many different files were opened before their counts could be written; some openings were not counted',
      );
    }
  }

  /** Adds to the stored numbers in one statement; a file purged meanwhile is left out. */
  async #insert(rows: readonly { entry: Entry; day: string }[]): Promise<void> {
    // Not a Command: a counter of openings has no actor behind it and nothing to undo (FR-017).
    await this.deps.emFactory().fork().execute(
      `insert into "asset_access_days" as d ("asset_id", "day", "kind", "count")
       select v."asset_id", v."day", v."kind", sum(v."count")
         from (values ${rows.map(() => '(?::uuid, ?::date, ?::varchar, ?::bigint)').join(', ')})
           as v ("asset_id", "day", "kind", "count")
         join "assets" a on a."id" = v."asset_id"
        group by v."asset_id", v."day", v."kind"
        order by v."asset_id", v."day", v."kind"
       on conflict ("asset_id", "day", "kind") do update set "count" = d."count" + excluded."count"`,
      rows.flatMap(({ entry, day }) => [entry.assetId, day, entry.kind, entry.count]),
    );
  }
}

function keyOf(row: { entry: Entry; day: string }): string {
  return `${row.entry.assetId}|${row.day}|${row.entry.kind}`;
}
