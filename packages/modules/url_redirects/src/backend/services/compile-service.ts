import type { EntityManager } from '@mikro-orm/postgresql';
import {
  URL_REDIRECTS_MAP_COMPILED_EVENT,
  type CompiledRedirectMap,
  type UrlRedirectMapCompiledEvent,
} from '@endora-commerce/contracts';
import type { SettingsReadResult } from '@endora-commerce/platform/kernel';
import { randomUUID } from 'node:crypto';
import { AUTOMATIC_OVERFLOW } from '../commands/automatic.commands.js';
import { NEVER_COMPILED_HASH, UrlRedirectChannelState } from '../entities/url-redirect-channel-state.entity.js';
import { UrlRedirectRule } from '../entities/url-redirect-rule.entity.js';
import { compileChannel, emptyRedirectMap, type CompilerSources, type CompileResult } from './compiler.js';
import { URL_REDIRECT_SETTING_CODES } from './host-list-validator.js';
import type { RedirectMapStore } from './map-store.js';
import type { RuleValidator, RuleValidatorChannel } from './rule-validator.js';

/**
 * `specs/213-url-redirects/` T038 — one channel's compile, end to end: the rules from the
 * database, the previous state under a per-channel lock, the two tiers from {@link compileChannel},
 * the state row (`url_redirect_channel_states`), the serving copy in Redis, and
 * `url_redirects.map.compiled.v1` when either tier changed.
 *
 * Reads answer from the serving copy; a channel whose copy is missing — never compiled, or Redis
 * lost it — is compiled on the spot, once per process however many requests ask
 * (data-model.md §6).
 */

export const URL_REDIRECTS_COMPILE_QUEUE = 'url_redirects.compile';
export const URL_REDIRECTS_COMPILE_JOB = 'compile';
/** How long a compile request waits, so a burst of writes lands under one job. */
export const URL_REDIRECTS_COMPILE_DELAY_MS = 2_000;

export interface CompileServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly channels: () => Promise<readonly RuleValidatorChannel[]>;
  readonly validator: Pick<RuleValidator, 'allowedHosts' | 'caseSensitivity'>;
  readonly settings: { getMany(codes: string[], salesChannelId: string | null): Promise<Map<string, SettingsReadResult<unknown>>> };
  readonly sources: CompilerSources;
  readonly store: RedirectMapStore;
  readonly emit: (event: typeof URL_REDIRECTS_MAP_COMPILED_EVENT, payload: UrlRedirectMapCompiledEvent) => void;
  /**
   * Issue #3113 — the modules of the registered address sources that are present now. A compile
   * records them with its copy; absent, nothing is recorded and no copy is ever found changed.
   */
  readonly presentOwners?: () => readonly string[];
}

/** The owners as a copy records them: each once, sorted. */
const ownerSet = (owners: readonly string[]): string[] => [...new Set(owners)].sort();

export class RedirectCompileService {
  /** Per channel, the compile that has started and not finished. */
  readonly #running = new Map<string, Promise<CompileResult | null>>();
  /** Per channel, the compile asked for that has not started yet — shared by every later ask. */
  readonly #queued = new Map<string, Promise<CompileResult | null>>();

  constructor(private readonly deps: CompileServiceDeps) {}

  /**
   * Compiles the channel; `null` for a channel that does not exist. Coalesces forward: an ask
   * while a compile runs is never answered by it — that compile read the rules before the ask —
   * but by one more compile chained after it, which every ask until it starts shares.
   */
  compile(channelId: string): Promise<CompileResult | null> {
    const queued = this.#queued.get(channelId);
    if (queued !== undefined) return queued;
    const previous = this.#running.get(channelId);
    const after = previous === undefined ? Promise.resolve() : previous.then(
      () => undefined,
      () => undefined,
    );
    const run: Promise<CompileResult | null> = after
      .then(() => {
        this.#queued.delete(channelId);
        this.#running.set(channelId, run);
        return this.#compile(channelId);
      })
      .finally(() => {
        if (this.#running.get(channelId) === run) this.#running.delete(channelId);
      });
    this.#queued.set(channelId, run);
    return run;
  }

  /** The channel's public map; the empty map for an unknown or inactive channel (fail closed). */
  async publicMap(channelId: string): Promise<CompiledRedirectMap> {
    return this.#read('public', channelId);
  }

  /** The channel's lazy set — for the resolve service only; never answered by a route. */
  async lazySet(channelId: string): Promise<CompiledRedirectMap> {
    return this.#read('lazy', channelId);
  }

  /**
   * Drops the channels' serving copies, so their next read compiles. A compile of this process that
   * has already started may have read what the drop is about — a module's presence — before it changed,
   * and would write its result after the drop: its copy is dropped too, once it has finished.
   */
  async forget(channelIds: readonly string[]): Promise<void> {
    const running = channelIds.flatMap((id) => {
      const run = this.#running.get(id);
      return run === undefined ? [] : [{ id, run }];
    });
    await this.deps.store.forget(channelIds);
    await Promise.all(
      running.map(async ({ id, run }) => {
        await run.catch(() => undefined);
        await this.deps.store.forget([id]);
      }),
    );
  }

  /**
   * Issue #3113 — drops the copies compiled with other address-source owners than the ones present
   * now, and answers their channels. A module switched while no process ran is seen here: a process
   * that starts asks this once, after every owner has registered. A copy that records no owners
   * counts as different. A failed read reaches the caller, and nothing is dropped.
   */
  async forgetChangedSinceCompile(channelIds: readonly string[]): Promise<string[]> {
    const presentOwners = this.deps.presentOwners;
    if (presentOwners === undefined || channelIds.length === 0) return [];
    const recorded = await this.deps.store.readOwners(channelIds);
    const now = JSON.stringify(ownerSet(presentOwners()));
    const changed = channelIds.filter((_id, index) => {
      const owners = recorded[index];
      return owners === null || owners === undefined || JSON.stringify(owners) !== now;
    });
    if (changed.length > 0) await this.forget(changed);
    return changed;
  }

  /**
   * T150 — keeps that the channel's compile failed for good, until one succeeds. The channel status
   * shows it, and the periodic pass compiles the channel again ({@link failedChannels}). Answers since
   * when the channel fails: `at` for the first failure, which later ones leave as it is.
   */
  async recordFailure(channelId: string, at: Date): Promise<Date> {
    if (!(await this.deps.channels()).some((c) => c.id === channelId)) return at;
    // command-coverage-ignore: derived compile state, like the row #compile writes.
    const [row] = await this.deps.emFactory().execute<Array<{ failed_since: Date | string }>>(
      `insert into url_redirect_channel_states
              (sales_channel_id, revision, public_hash, lazy_hash, compiled_at, rule_count, exact_count, pattern_count, prefix_count, byte_size, warnings, failed_since)
       values (?, 0, ?, ?, to_timestamp(0), 0, 0, 0, 0, 0, '[]'::jsonb, ?)
       on conflict (sales_channel_id) do update set failed_since = coalesce(url_redirect_channel_states.failed_since, excluded.failed_since)
       returning failed_since`,
      [channelId, NEVER_COMPILED_HASH, NEVER_COMPILED_HASH, at],
    );
    return row === undefined ? at : new Date(row.failed_since);
  }

  /** The channels whose last compile failed for good. */
  async failedChannels(): Promise<string[]> {
    const rows = await this.deps
      .emFactory()
      .execute<Array<{ id: string }>>(`select sales_channel_id::text as id from url_redirect_channel_states where failed_since is not null order by 1`);
    return rows.map((row) => row.id);
  }

  async #read(tier: 'public' | 'lazy', channelId: string): Promise<CompiledRedirectMap> {
    const channel = (await this.deps.channels()).find((c) => c.id === channelId);
    if (channel === undefined || !channel.active) {
      return emptyRedirectMap({
        channelId,
        revision: 0,
        caseSensitive: false,
        notFoundLog: false,
        allowedHosts: [],
        languages: channel?.languages ?? [],
      });
    }
    const stored = await this.deps.store.read(tier, channelId);
    if (stored !== null) return stored;
    const result = await this.compile(channelId);
    if (result === null) return emptyRedirectMap({ channelId, revision: 0, caseSensitive: false, notFoundLog: false, allowedHosts: [], languages: [] });
    return tier === 'public' ? result.publicMap : result.lazySet;
  }

  async #compile(channelId: string): Promise<CompileResult | null> {
    const channels = await this.deps.channels();
    const channel = channels.find((c) => c.id === channelId);
    if (channel === undefined) {
      await this.deps.store.forget([channelId]);
      return null;
    }
    // Issue #3113 — taken before anything is read: an owner switched while this compile runs leaves
    // a copy that records the owners before the switch, so it reads as changed, never as current.
    const owners = this.deps.presentOwners === undefined ? undefined : ownerSet(this.deps.presentOwners());
    const [{ hosts, channelByHost }, sensitivity, settings] = await Promise.all([
      this.deps.validator.allowedHosts(channels),
      this.deps.validator.caseSensitivity([channelId]),
      this.deps.settings.getMany([URL_REDIRECT_SETTING_CODES.NOT_FOUND_LOG_ENABLED], channelId),
    ]);
    const notFoundLog = settings.get(URL_REDIRECT_SETTING_CODES.NOT_FOUND_LOG_ENABLED);
    const em = this.deps.emFactory();
    const result = await em.transactional(async (tx) => {
      // One compile of a channel at a time across processes, so two never bump one revision twice
      // and the serving copy is written in lock order.
      await tx.execute('select pg_advisory_xact_lock(hashtextextended(?, 0))', [`url_redirects:compile:${channelId}`]);
      // Taken before the rules are read: a rule changed after it is one this compile may not have
      // seen, which a rule's health answers as `not_compiled` (T154).
      const compiledAt = new Date();
      const rules = await tx.find(UrlRedirectRule, { $or: [{ salesChannelId: channelId }, { salesChannelId: null }] });
      const state = await tx.findOne(UrlRedirectChannelState, { salesChannelId: channelId });
      const compiled = await compileChannel({
        channel: {
          ...channel,
          caseSensitive: sensitivity.get(channelId) === true,
          notFoundLog: notFoundLog !== undefined && notFoundLog.ok && notFoundLog.value === true,
        },
        rules: rules.map((row) => ({ ...row, sourceQuery: row.sourceQuery ?? null, salesChannelId: row.salesChannelId ?? null, languageCode: row.languageCode ?? null })),
        allowedHosts: hosts,
        ownHosts: [...channelByHost].filter(([, id]) => id === channelId).map(([host]) => host),
        sources: this.deps.sources,
        previous: state === null ? null : { revision: Number(state.revision), publicHash: state.publicHash, lazyHash: state.lazyHash },
      });
      // command-coverage-ignore: derived compile state (revision, hashes, counts, warnings), rewritten
      // on every compile from the rules, which are written only through the rule Commands.
      const row = state ?? tx.create(UrlRedirectChannelState, { salesChannelId: channelId, publicHash: compiled.publicHash, lazyHash: compiled.lazyHash, compiledAt });
      row.revision = String(compiled.revision);
      row.publicHash = compiled.publicHash;
      row.lazyHash = compiled.lazyHash;
      row.compiledAt = compiledAt;
      row.failedSince = null;
      row.ruleCount = compiled.counts.rules;
      row.exactCount = compiled.counts.exact;
      row.patternCount = compiled.counts.pattern;
      row.prefixCount = compiled.counts.prefix;
      row.byteSize = compiled.byteSize;
      // The reconcile's channel warning is not the compile's: carried over as the record Command left it.
      const overflow = (state?.warnings ?? []).filter((w) => (w as { code?: unknown }).code === AUTOMATIC_OVERFLOW);
      row.warnings = [...compiled.warnings, ...overflow, ...(compiled.truncatedWarnings > 0 ? [{ truncated: compiled.truncatedWarnings }] : [])];
      await tx.flush();
      // The serving copy is written while the lock is held, before the commit: a process that
      // waited for the lock reads the rules after this commit and writes after this write, so
      // the last write is always the newest compile (review S2). Both tiers every time — the
      // copy may have been lost even when nothing changed. A failed write rolls the state back.
      await this.deps.store.write(channelId, { publicMap: compiled.publicMap, lazySet: compiled.lazySet }, owners);
      return compiled;
    });
    if (result.publicChanged || result.lazyChanged) {
      this.deps.emit(URL_REDIRECTS_MAP_COMPILED_EVENT, {
        eventId: randomUUID(),
        occurredAt: new Date().toISOString(),
        salesChannelId: channelId,
      });
    }
    return result;
  }
}

/** The queue as the scheduler uses it: BullMQ's `Queue`, or a test's recording stand-in. */
export interface CompileQueue {
  add(name: string, data: { channelId: string }, options: Record<string, unknown>): Promise<unknown>;
  close(): Promise<void>;
}

export interface CompileSchedulerDeps {
  /** `null` where this process has no queue connection. */
  readonly queue: () => CompileQueue | null;
  readonly channelIds: () => Promise<string[]>;
  readonly store: Pick<RedirectMapStore, 'forget'>;
  readonly log: { warn(obj: object, msg: string): void };
}

/**
 * Asks for compiles: one delayed job per channel, de-duplicated by channel, so a burst of
 * changes compiles once (Principle X). Without a queue — or when the queue cannot be reached —
 * the channels' serving copies are dropped instead, and the next read compiles them.
 */
export class CompileScheduler {
  constructor(private readonly deps: CompileSchedulerDeps) {}

  /** `null` ⇒ every channel. */
  async schedule(channelIds: readonly string[] | null): Promise<void> {
    const ids = channelIds === null ? await this.deps.channelIds() : [...new Set(channelIds)];
    if (ids.length === 0) return;
    const queue = this.deps.queue();
    if (queue === null) {
      await this.deps.store.forget(ids);
      return;
    }
    try {
      for (const channelId of ids) {
        await queue.add(
          URL_REDIRECTS_COMPILE_JOB,
          { channelId },
          { delay: URL_REDIRECTS_COMPILE_DELAY_MS, deduplication: { id: `compile:${channelId}`, keepLastIfActive: true } },
        );
      }
    } catch (err) {
      this.deps.log.warn({ err, channelIds: ids }, 'url_redirects: compile could not be queued; the next map read compiles');
      await this.deps.store.forget(ids);
    }
  }
}
