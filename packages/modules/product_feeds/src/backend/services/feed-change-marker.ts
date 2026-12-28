import type { EntityManager } from '@mikro-orm/postgresql';
import type { FeedChange } from './feed-change-events.js';

/**
 * Records on the feeds that a change waits for them (issue #439).
 *
 * The mark is on the feed's row because the events stay in the process that made
 * the change, while the run is started by a worker.
 *
 * **One statement per 30 seconds and process, however many products changed.**
 * The first change is written at once; those that follow are gathered and written
 * when the 30 seconds are over. The last write cannot be left out: a run that
 * started meanwhile has cleared the mark, and a change it may have missed must
 * lead to another.
 */

export const FEED_CHANGE_WRITE_INTERVAL_MS = 30_000;

export interface FeedChangeMarkerDeps {
  emFactory: () => EntityManager;
  /** Whether the module is on now. Asked again when gathered changes are written. */
  isPresent: () => boolean;
  logWarn?: (message: string, detail: Record<string, unknown>) => void;
}

export class FeedChangeMarker {
  /** Channels whose change is not written yet; `null` when every channel is meant. */
  #pending: Set<string> | null = new Set();
  #timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly deps: FeedChangeMarkerDeps) {}

  async mark(change: FeedChange): Promise<void> {
    if (change === 'every-channel') this.#pending = null;
    else this.#pending?.add(change.channelId);
    if (this.#timer) return;
    this.#wait();
    await this.#write();
  }

  /** Writes what is gathered, for a process that stops. */
  async close(): Promise<void> {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    await this.#write();
  }

  #wait(): void {
    this.#timer = setTimeout(() => {
      this.#timer = null;
      if (!this.#hasPending()) return;
      this.#wait();
      void this.#write();
    }, FEED_CHANGE_WRITE_INTERVAL_MS);
    this.#timer.unref?.();
  }

  #hasPending(): boolean {
    return this.#pending === null || this.#pending.size > 0;
  }

  /** Never throws: a change to a product must not fail because a feed could not be marked. */
  async #write(): Promise<void> {
    if (!this.#hasPending()) return;
    const channels = this.#pending === null ? null : [...this.#pending];
    this.#pending = new Set();
    if (!this.deps.isPresent()) return;
    // command-coverage-ignore: machine bookkeeping. The write that changed the
    // product is audited where it was made; this only says that a feed waits.
    try {
      await this.deps
        .emFactory()
        .getConnection()
        .execute(
          `update "product_feeds"
              set "change_waiting_since" = coalesce("change_waiting_since", now()), "change_last_at" = now()
            where "enabled" and "early_run_on_change"
              and (?::boolean or "sales_channel_id"::text = any(string_to_array(?, ',')))`,
          [channels === null, (channels ?? []).join(',')],
          'run',
        );
    } catch (err) {
      this.deps.logWarn?.('product_feeds: a changed product could not be recorded on the feeds', { error: String(err) });
    }
  }
}
