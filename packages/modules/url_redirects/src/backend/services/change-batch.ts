import type { UrlAddressSource } from '@endora-commerce/contracts';
import { PENDING_ALL } from './address-reconcile.js';

/**
 * Issue #3196 — this module's own signal: what the events of a commit changed has been collected,
 * and is asked for once. A bulk import announces one event per category; asking for a compile and a
 * reconcile for each of them took calls to Redis of its own every time, all for the same two jobs.
 *
 * A signal and not a timer: the bus dispatches a commit's events one after the other and an event
 * emitted meanwhile after them, so the signal arrives when all of them are collected, and the
 * write's answer still waits for the jobs as it did. One signal per event, not one per batch: a
 * signal lost to a switch-off then never leaves a batch waiting for a signal nobody sends.
 */
export const URL_REDIRECTS_CHANGES_COLLECTED_EVENT = 'url_redirects.changes_collected.v1';

export interface ChangeBatchTargets {
  /** `null` ⇒ every channel. */
  schedule(channelIds: readonly string[] | null): Promise<void>;
  reconcile(entityType: string, ids: readonly string[]): Promise<void>;
}

/** What the collected events ask for: a compile of channels, a reconcile of types' addresses. */
export class ChangeBatch {
  private everyChannel = false;
  private readonly channelIds = new Set<string>();
  private readonly moved = new Map<string, Set<string>>();
  private flushing: Promise<void> = Promise.resolve();

  /** `null` ⇒ every channel. */
  compile(channelIds: readonly string[] | null): void {
    if (channelIds === null) this.everyChannel = true;
    else for (const id of channelIds) this.channelIds.add(id);
  }

  reconcile(entityType: string, ids: readonly string[]): void {
    if (ids.length === 0) return;
    const collected = this.moved.get(entityType) ?? new Set<string>();
    for (const id of ids) collected.add(id);
    this.moved.set(entityType, collected);
  }

  /**
   * Ask for all that is collected. Resolves once everything collected before the call has been
   * asked for, by this call or by one another commit's signal made. The reconcile goes first, and a
   * failure of either leaves the other: each target answers for its own. A type whose every address
   * is asked for is named once, without the ids the same commit named beside it.
   */
  flush(targets: ChangeBatchTargets): Promise<void> {
    const moved = [...this.moved];
    const channelIds = this.everyChannel ? null : [...this.channelIds];
    this.moved.clear();
    this.channelIds.clear();
    this.everyChannel = false;
    if (moved.length === 0 && channelIds?.length === 0) return this.flushing.catch(() => undefined);
    const run = async (): Promise<void> => {
      for (const [entityType, ids] of moved) await targets.reconcile(entityType, ids.has(PENDING_ALL) ? [PENDING_ALL] : [...ids]);
      if (channelIds === null || channelIds.length > 0) await targets.schedule(channelIds);
    };
    this.flushing = this.flushing.catch(() => undefined).then(run);
    return this.flushing;
  }
}

/**
 * T144 — whether an event asks for a compile: `false` only when every source naming it says, in its
 * `mayChangeCompiled`, that it changed nothing compiled. A source that cannot say, fails, or answers
 * anything but `false` compiles, and so does an event no source names.
 */
export function mayChangeCompiled(
  naming: readonly Pick<UrlAddressSource, 'mayChangeCompiled'>[],
  event: string,
  payload: unknown,
): boolean {
  if (naming.length === 0) return true;
  return naming.some((source) => {
    try {
      return source.mayChangeCompiled?.(event, payload) !== false;
    } catch {
      return true;
    }
  });
}
