import type { TrackedAddress, UrlAddressSource } from '@endora-commerce/contracts';
import type { Redis } from 'ioredis';
import { RECONCILE_PAGE_SIZE, type RecordAutomaticInput, type RecordAutomaticResult } from '../commands/automatic.commands.js';
import type { AddressSourceEntry } from './address-source-registry.js';
import { languagesOf } from './rule.service.js';
import { knownKey, type KnownAddressStore } from './known-addresses.js';

export { knownKey, type KnownAddressStore } from './known-addresses.js';

/**
 * `specs/213-url-redirects/` research R-8 (T089) — automatic redirects, observed durably. The
 * reconcile compares each tracked entity's current addresses, read through the address-source
 * registry, with the last addresses it recorded (`url_redirect_known_addresses`):
 *
 * - no known row ⇒ record it, no rule (a first observation);
 * - the same path ⇒ nothing; no current address (the entity dropped out) ⇒ the row is kept;
 * - another path ⇒ a move, recorded by one `url_redirect.automatic.record` Command per page.
 *
 * Two ways in. The **fast path**: an owner's change event puts the ids its source reads from the
 * payload (`changedIds`, T089a) — a channel ({@link pendingChannel}) where every entity on it may
 * have moved, or {@link PENDING_ALL} where the source cannot say — in
 * `url_redirects:reconcile-pending:<type>`, nothing for an event that cannot move an address, and
 * one de-duplicated job drains the set ({@link AddressReconcileService.drain}). The **guarantee**:
 * every 15 minutes every tracking source's `listAddresses` is paged on every active channel
 * ({@link AddressReconcileService.periodic}), so a lost event is repaired within one interval.
 *
 * A tracking source whose owner is absent is not listed by the registry, so it is skipped
 * entirely: nothing of it is read, recorded or re-baselined (absent means unknown). On this
 * module's transition back to present, and on an owner's, the next reconcile of each affected type
 * runs in **baseline** mode: it records current addresses and creates no rule, so a move made
 * while off leaves no redirect ({@link ReconcileBaselineTracker}).
 */

/** The pending-set member that asks for the whole type: an event whose source does not say which ids it moved. */
export const PENDING_ALL = '*';

const PENDING_CHANNEL_PREFIX = 'channel:';

/** The pending-set member that asks for every entity of the type on one channel (issue #2966). */
export function pendingChannel(channelId: string): string {
  return `${PENDING_CHANNEL_PREFIX}${channelId}`;
}

/** The channel a member asks for, or `null` for an id or {@link PENDING_ALL}. */
export function channelOfPending(member: string): string | null {
  return member.startsWith(PENDING_CHANNEL_PREFIX) ? member.slice(PENDING_CHANNEL_PREFIX.length) : null;
}

/** Ids taken from the pending set at a time. */
export const PENDING_BATCH = 500;

/** The fast path's pending ids and the types waiting for a baseline pass (Redis in production). */
export interface ReconcileState {
  addPending(entityType: string, ids: readonly string[]): Promise<void>;
  /** Removes and answers at most `count` pending ids of the type. */
  popPending(entityType: string, count: number): Promise<string[]>;
  markBaseline(entityTypes: readonly string[]): Promise<void>;
  needsBaseline(entityType: string): Promise<boolean>;
  clearBaseline(entityType: string): Promise<void>;
}

export interface AddressReconcileDeps {
  /** Present sources only (the registry's `list`). */
  readonly registry: { list(): readonly AddressSourceEntry[] };
  readonly channels: () => Promise<
    ReadonlyArray<{
      readonly id: string;
      readonly active: boolean;
      readonly defaultLanguage: string;
      readonly prefixDefaultLanguage: boolean;
      readonly languages: readonly string[];
    }>
  >;
  /** `url_redirects.automatic_enabled` per channel. */
  readonly automaticEnabled: (channelIds: readonly string[]) => Promise<ReadonlyMap<string, boolean>>;
  readonly known: KnownAddressStore;
  /** Runs one `url_redirect.automatic.record` Command. */
  readonly record: (input: RecordAutomaticInput) => Promise<RecordAutomaticResult>;
  readonly state: ReconcileState;
  /** Asks for a drain of the type a little later: a deferred page's ids wait in the pending set. */
  readonly retry: (entityType: string) => Promise<void>;
  /** Runs before each reconcile: the presence transitions seen since the last one (baseline marks). */
  readonly beforeRun?: () => Promise<void>;
  readonly pageSize?: number;
  readonly ruleCap?: number;
  readonly log: { warn(obj: object, msg: string): void };
}

export interface ReconcileReport {
  /** Pages compared. */
  pages: number;
  /** Record Commands run. */
  recorded: number;
  /** Pages put back for a retry because a change in bulk held the rules. */
  deferred: number;
}

type Mode = 'record' | 'baseline';

/** A page refused because `url_redirects:rules` was held past its wait (T082 ruling). */
function isBulkChangeInProgress(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === 'URL_REDIRECT_BULK_CHANGE_IN_PROGRESS';
}

export class AddressReconcileService {
  constructor(private readonly deps: AddressReconcileDeps) {}

  private get pageSize(): number {
    return this.deps.pageSize ?? RECONCILE_PAGE_SIZE;
  }

  /** The periodic pass: every present tracking source, every active channel. */
  async periodic(): Promise<ReconcileReport> {
    await this.deps.beforeRun?.();
    const report: ReconcileReport = { pages: 0, recorded: 0, deferred: 0 };
    for (const entry of this.tracking()) {
      const baseline = await this.deps.state.needsBaseline(entry.source.entityType);
      await this.wholeType(entry.source, baseline ? 'baseline' : 'record', report);
      if (baseline) await this.deps.state.clearBaseline(entry.source.entityType);
    }
    return report;
  }

  /**
   * The fast path's job for one type: drains the pending set in batches. Ids are put back when a
   * batch fails, so a retry of the job finds them; a type waiting for a baseline gets one instead.
   * Channels and the whole type are read once each, after the ids; the whole type covers both.
   */
  async drain(entityType: string): Promise<ReconcileReport> {
    await this.deps.beforeRun?.();
    const report: ReconcileReport = { pages: 0, recorded: 0, deferred: 0 };
    const entry = this.tracking().find((e) => e.source.entityType === entityType);
    if (entry === undefined) return report;
    if (await this.deps.state.needsBaseline(entityType)) {
      await this.wholeType(entry.source, 'baseline', report);
      await this.deps.state.clearBaseline(entityType);
    }
    let all = false;
    const channels = new Set<string>();
    for (;;) {
      const ids = await this.deps.state.popPending(entityType, PENDING_BATCH);
      if (ids.length === 0) break;
      try {
        if (ids.includes(PENDING_ALL)) all = true;
        for (const id of ids) {
          const channelId = channelOfPending(id);
          if (channelId !== null) channels.add(channelId);
        }
        const named = ids.filter((id) => id !== PENDING_ALL && channelOfPending(id) === null);
        if (named.length > 0 && !all) await this.ids(entry.source, named, report);
      } catch (err) {
        await this.deps.state.addPending(entityType, [...new Set([...ids, ...[...channels].map(pendingChannel)])]);
        throw err;
      }
    }
    if (!all) {
      for (const channelId of [...channels]) {
        try {
          await this.wholeType(entry.source, 'record', report, channelId);
        } catch (err) {
          await this.deps.state.addPending(entityType, [...channels].map(pendingChannel));
          throw err;
        }
        channels.delete(channelId);
      }
    }
    if (all) {
      try {
        await this.wholeType(entry.source, 'record', report);
      } catch (err) {
        await this.deps.state.addPending(entityType, [PENDING_ALL]);
        throw err;
      }
    }
    return report;
  }

  /** Present sources that track moves. */
  private tracking(): AddressSourceEntry[] {
    return this.deps.registry.list().filter((entry) => entry.source.tracksMoves);
  }

  /** The URL languages of these channels, which the record Command reads holders with. */
  private async channelLanguages(channelIds: readonly string[]): Promise<Map<string, ReturnType<typeof languagesOf>>> {
    const wanted = new Set(channelIds);
    return new Map((await this.deps.channels()).filter((c) => wanted.has(c.id)).map((c) => [c.id, languagesOf(c)]));
  }

  private async activeChannels(): Promise<Set<string>> {
    return new Set((await this.deps.channels()).filter((c) => c.active).map((c) => c.id));
  }

  /** Every entity of the type on every active channel, or on `only`, when that one is active. */
  private async wholeType(source: UrlAddressSource, mode: Mode, report: ReconcileReport, only?: string): Promise<void> {
    const list = source.listAddresses;
    if (list === undefined) return;
    for (const channelId of await this.activeChannels()) {
      if (only !== undefined && channelId !== only) continue;
      let cursor: string | null = null;
      do {
        const page: { readonly items: readonly TrackedAddress[]; readonly next: string | null } = await list.call(source, channelId, cursor, this.pageSize);
        await this.page(source.entityType, page.items, mode, report);
        cursor = page.next;
      } while (cursor !== null);
    }
  }

  private async ids(source: UrlAddressSource, ids: readonly string[], report: ReconcileReport): Promise<void> {
    const of = source.addressesOf;
    if (of === undefined) return;
    const active = await this.activeChannels();
    const addresses = (await of.call(source, ids, { includeDependents: true })).filter((a) => active.has(a.salesChannelId));
    for (let i = 0; i < addresses.length; i += this.pageSize) {
      await this.page(source.entityType, addresses.slice(i, i + this.pageSize), 'record', report);
    }
  }

  /**
   * One page: what is new or moved. Moves that would become rules go to the record Command, which
   * compares again under the type's lock; everything else is an observation written directly.
   */
  private async page(entityType: string, items: readonly TrackedAddress[], mode: Mode, report: ReconcileReport): Promise<void> {
    const observed = items.filter((a) => a.entityType === entityType);
    if (observed.length === 0) return;
    report.pages += 1;
    const known = await this.deps.known.read(entityType, observed.map((a) => a.entityId));
    const changed = observed.filter((a) => known.get(knownKey(a)) !== a.logicalPath);
    if (changed.length === 0) return;
    const channels = [...new Set(changed.map((a) => a.salesChannelId))];
    const enabled = mode === 'baseline' ? new Map<string, boolean>() : await this.deps.automaticEnabled(channels);
    const moves = changed.filter((a) => known.has(knownKey(a)) && enabled.get(a.salesChannelId) === true);
    if (moves.length === 0) {
      await this.deps.known.observe(changed);
      return;
    }
    try {
      await this.deps.record({
        entityType,
        observed,
        automaticEnabled: enabled,
        channelLanguages: await this.channelLanguages(channels),
        ...(this.deps.ruleCap === undefined ? {} : { ruleCap: this.deps.ruleCap }),
      });
      report.recorded += 1;
    } catch (err) {
      if (!isBulkChangeInProgress(err)) throw err;
      // An import holds the rules: nothing of this page was written, so its moves are still moves.
      // Its ids wait in the pending set for a drain a little later, and the next pass has them anyway.
      report.deferred += 1;
      await this.deps.state.addPending(entityType, [...new Set(moves.map((a) => a.entityId))]);
      await this.deps.retry(entityType);
      this.deps.log.warn({ entityType, moves: moves.length }, 'url_redirects: a change in bulk holds the rules; automatic redirects of this page wait for a retry');
    }
  }
}

/** One registered tracking source and the module that contributed it, present or not. */
export interface TrackingContributor {
  readonly entityType: string;
  readonly contributorModuleId: string;
}

/**
 * Marks the tracking types whose next reconcile must be a baseline (research R-8; Story 4
 * scenario 6): every type when this module comes back to present, an owner's types when it does.
 *
 * Level-triggered like `forgetMapsOnPresenceChange`: it keeps the presence it last saw per module
 * and acts on a change from absent to present only. It runs on every presence install of this
 * process **and** before every reconcile, in one queue, so a job that starts right after the module
 * came back waits for the mark. An owner seen for the first time is recorded, not marked.
 */
export class ReconcileBaselineTracker {
  readonly #seen = new Map<string, boolean>();
  #queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly deps: {
      readonly isPresent: (moduleId: string) => boolean;
      /** Every registered tracking source, whatever its owner's presence. */
      readonly tracking: () => readonly TrackingContributor[];
      readonly mark: (entityTypes: readonly string[]) => Promise<void>;
      readonly moduleId?: string;
    },
  ) {
    this.#seen.set(this.ownId, deps.isPresent(this.ownId));
  }

  private get ownId(): string {
    return this.deps.moduleId ?? 'url_redirects';
  }

  check(): Promise<void> {
    const run = this.#queue.then(() => this.#check());
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #check(): Promise<void> {
    const ownNow = this.deps.isPresent(this.ownId);
    const ownBack = ownNow && this.#seen.get(this.ownId) === false;
    this.#seen.set(this.ownId, ownNow);
    const marked = new Set<string>();
    for (const { entityType, contributorModuleId } of this.deps.tracking()) {
      const now = this.deps.isPresent(contributorModuleId);
      const before = this.#seen.get(contributorModuleId);
      if (ownBack || (before === false && now)) marked.add(entityType);
      this.#seen.set(contributorModuleId, now);
    }
    if (marked.size > 0) await this.deps.mark([...marked]);
  }
}

/**
 * The reconcile's Redis state (`data-model.md` §6): `url_redirects:reconcile-pending:<type>`, a set
 * of pending ids; `url_redirects:reconcile-pending-channels:<type>`, the channels asked for whole;
 * and `url_redirects:reconcile-baseline`, the set of types waiting for a baseline. The channels have
 * a set of their own because a worker of the release before them reads every member of the first as
 * an entity id, and an owner's query fails on one that is none (issue #2966).
 * `prefix` is `url_redirects:`; a test gives its own so a parallel file cannot drain its ids.
 */
export class RedisReconcileState implements ReconcileState {
  constructor(
    private readonly redis: Pick<Redis, 'sadd' | 'spop' | 'sismember' | 'srem'>,
    private readonly prefix = 'url_redirects:',
  ) {}

  private pendingKey(entityType: string): string {
    return `${this.prefix}reconcile-pending:${entityType}`;
  }

  private pendingChannelsKey(entityType: string): string {
    return `${this.prefix}reconcile-pending-channels:${entityType}`;
  }

  private get baselineKey(): string {
    return `${this.prefix}reconcile-baseline`;
  }

  async addPending(entityType: string, ids: readonly string[]): Promise<void> {
    const channels = ids.flatMap((id) => channelOfPending(id) ?? []);
    const others = ids.filter((id) => channelOfPending(id) === null);
    if (others.length > 0) await this.redis.sadd(this.pendingKey(entityType), ...others);
    if (channels.length > 0) await this.redis.sadd(this.pendingChannelsKey(entityType), ...channels);
  }

  async popPending(entityType: string, count: number): Promise<string[]> {
    const ids = (await this.redis.spop(this.pendingKey(entityType), count)) ?? [];
    if (ids.length > 0) return ids;
    return ((await this.redis.spop(this.pendingChannelsKey(entityType), count)) ?? []).map(pendingChannel);
  }

  async markBaseline(entityTypes: readonly string[]): Promise<void> {
    if (entityTypes.length > 0) await this.redis.sadd(this.baselineKey, ...entityTypes);
  }

  async needsBaseline(entityType: string): Promise<boolean> {
    return (await this.redis.sismember(this.baselineKey, entityType)) === 1;
  }

  async clearBaseline(entityType: string): Promise<void> {
    await this.redis.srem(this.baselineKey, entityType);
  }
}
