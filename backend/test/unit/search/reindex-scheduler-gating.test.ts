import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getCurrentPlatformScope } from '../../../src/kernel/scope.js';
import { getTenantContext } from '../../../src/tenancy/tenant-context.js';
import {
  setEscapeHatchAuditSink,
  type EscapeHatchAuditRecord,
} from '../../../src/tenancy/escape-hatch.js';
import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';
import { REGISTERED_MANIFESTS } from '../../../src/lifecycle/registered-manifests.js';
import { searchModule, type SearchModuleOptions } from '../../../../packages/modules/search/src/backend/plugin.js';
import { SearchIndexBusy } from '../../../../packages/modules/search/src/backend/services/search-index-sync.js';
import { SearchIndexLeaseLost } from '../../../../packages/modules/search/src/backend/services/search-indexer.js';

/**
 * Issue #126 — the reindex scheduler is an entry point, so it decides presence.
 *
 * `search` schedules its own tick with `setTimeout` and re-arms it from inside
 * the callback. That is the same position as a `setInterval`: nothing can catch
 * a throw from there, so presence is decided before the work rather than caught
 * after it — otherwise a module an operator switched off goes on rebuilding
 * every Meilisearch index on a timer.
 *
 * The second property here is the one a `return` would quietly break: this timer
 * *is* the loop. Skipping the reschedule while the module is off would stop the
 * scheduler for the life of the process, and switching the module back on would
 * never bring it back.
 */

const ALL_IDS = REGISTERED_MANIFESTS.map((entry) => entry.manifest.id);

interface ScheduledTimer {
  readonly callback: () => void;
  readonly delayMs: number;
}

describe('search reindex scheduler is gated on effective presence', () => {
  let scheduled: ScheduledTimer[];
  let restoreTimers: () => void;

  beforeEach(() => {
    scheduled = [];
    const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      callback: () => void,
      delayMs: number,
    ): NodeJS.Timeout => {
      scheduled.push({ callback, delayMs });
      return { unref: () => undefined, ref: () => undefined } as unknown as NodeJS.Timeout;
    }) as unknown as typeof setTimeout);
    restoreTimers = () => spy.mockRestore();
    registryCache.__setEnabledForTesting(ALL_IDS);
  });

  afterEach(() => {
    restoreTimers();
    registryCache.__setEnabledForTesting(ALL_IDS);
  });

  it('reindexes nothing while the module is off, keeps polling, and resumes when it is back on', async () => {
    const settingsGet = vi.fn(async () => 5);
    const { handle, plugin } = searchModule(searchOptions(settingsGet));
    const reindex = vi
      .spyOn(handle.reindexWorker, 'reindex')
      .mockResolvedValue({ channelsReindexed: 1, documentCount: 7 });

    await plugin(Fastify());
    // The plugin body arms the first poll; everything after this is a tick.
    expect(scheduled).toHaveLength(1);

    registryCache.__setEnabledForTesting(ALL_IDS, { deactivated: ['search'] });
    await runLastTick(scheduled);

    expect(settingsGet, 'a switched-off module read its own setting').not.toHaveBeenCalled();
    expect(reindex, 'a switched-off module rebuilt the search indexes').not.toHaveBeenCalled();
    expect(scheduled, 'the off tick killed the loop instead of re-arming it').toHaveLength(2);

    registryCache.__setEnabledForTesting(ALL_IDS);
    await runLastTick(scheduled);

    expect(reindex).toHaveBeenCalledTimes(1);
  });

  /**
   * Spec 202 (review checkpoint 4, W3) — the sweep writes under the index-sync lease without
   * waiting; a drain pass holding it is skip-and-retry at the 60 s poll, not a failure.
   */
  it('skips the sweep while the index-sync drain holds the lease and polls again in 60 s', async () => {
    const settingsGet = vi.fn(async () => 5);
    const { handle, plugin } = searchModule(searchOptions(settingsGet));
    const reindex = vi
      .spyOn(handle.reindexWorker, 'reindex')
      .mockRejectedValueOnce(new SearchIndexBusy('search: full reindex', 0))
      .mockResolvedValue({ channelsReindexed: 1, documentCount: 7 });

    await plugin(Fastify());
    await runLastTick(scheduled);
    expect(reindex.mock.calls[0]).toEqual([{ waitMs: 0 }]);
    expect(scheduled[scheduled.length - 1]!.delayMs, 'a busy lease is retried at the next poll').toBe(60_000);

    await runLastTick(scheduled);
    expect(reindex).toHaveBeenCalledTimes(2);
    expect(scheduled[scheduled.length - 1]!.delayMs, 'then the configured cadence').toBe(5 * 60_000);
  });

  it('a sweep that lost the index lease part-way is a failure, retried at the next 60 s poll (re-review W4)', async () => {
    const settingsGet = vi.fn(async () => 5);
    const { handle, plugin } = searchModule(searchOptions(settingsGet));
    const reindex = vi
      .spyOn(handle.reindexWorker, 'reindex')
      .mockRejectedValueOnce(new SearchIndexLeaseLost())
      .mockResolvedValue({ channelsReindexed: 1, documentCount: 7 });

    await plugin(Fastify());
    await runLastTick(scheduled);
    expect(scheduled[scheduled.length - 1]!.delayMs, 'retried at the next poll, not after the interval').toBe(60_000);
    await runLastTick(scheduled);
    expect(reindex).toHaveBeenCalledTimes(2);
  });

  /**
   * Issue #128 — the same tick, on the other rule. `check-entry-scope` classified
   * interval entry points by grepping for `setInterval(`, so this loop was never
   * in its population and FR-020 went unmet here while the check read clean: the
   * sweep queried whatever `@OrgScoped` filters happened not to apply to it.
   *
   * The scope wraps the **work**, not the guard: the presence decision and the
   * reschedule stay outside it, because this timer is the loop and losing the
   * re-arm would stop the scheduler for the life of the process.
   */
  it('runs the sweep inside a system scope opened at the timer', async () => {
    const settingsGet = vi.fn(async () => 5);
    const { handle, plugin } = searchModule(searchOptions(settingsGet));
    const observed: ({ mode: string; entryPoint: string } | 'no scope')[] = [];
    vi.spyOn(handle.reindexWorker, 'reindex').mockImplementation(async () => {
      // Read the scope's own tenant, not the ambient one: the suite's tenancy
      // setup establishes a system context around every test, so `mode` alone
      // would pass whether or not this entry point opened anything.
      const scope = getCurrentPlatformScope();
      observed.push(
        scope ? { mode: scope.tenant.mode, entryPoint: scope.entryPoint } : 'no scope',
      );
      // The ambient context has to agree with it — that is what the ORM filters
      // read, and a scope whose tenancy did not propagate would still report a
      // clean `entryPoint`.
      expect(getTenantContext()?.mode).toBe('system');
      return { channelsReindexed: 1, documentCount: 7 };
    });

    await plugin(Fastify());
    await runLastTick(scheduled);

    expect(observed, 'the sweep did not run').toHaveLength(1);
    expect(observed[0], 'the sweep ran with no tenant context of its own').toEqual({
      mode: 'system',
      entryPoint: 'interval',
    });
    expect(scheduled.length, 'the scoped tick did not re-arm the loop').toBeGreaterThan(1);
  });
});

/**
 * Issue #120 — an idle poll is not an access.
 *
 * With the sweep disabled (`search.reindex_interval_minutes` <= 0) the timer
 * still polls every minute, so a re-enable takes effect live, and each poll
 * used to enter the system scope first: one `tenant.escape_hatch` row a minute
 * recording nothing. The interval is a **platform-wide** setting (channel
 * `null`, `Setting`/`SettingValue` are `@GlobalEntity`), so reading it touches
 * no organisation's data and needs no widened scope. The tick reads it first
 * and enters the scope only when there is work: the sweep is due, or the
 * once-per-process index-settings check is still pending. A read that fails
 * enters the scope as before, so an unknown answer fails toward the audit row.
 */
describe('search reindex poll enters the system scope only when there is work (issue #120)', () => {
  let scheduled: ScheduledTimer[];
  let restoreTimers: () => void;
  let records: EscapeHatchAuditRecord[];
  let restoreSink: () => void;

  beforeEach(() => {
    scheduled = [];
    const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      callback: () => void,
      delayMs: number,
    ): NodeJS.Timeout => {
      scheduled.push({ callback, delayMs });
      return { unref: () => undefined, ref: () => undefined } as unknown as NodeJS.Timeout;
    }) as unknown as typeof setTimeout);
    restoreTimers = () => spy.mockRestore();
    records = [];
    const previous = setEscapeHatchAuditSink((record) => void records.push(record));
    restoreSink = () => void setEscapeHatchAuditSink(previous);
    registryCache.__setEnabledForTesting(ALL_IDS);
  });

  afterEach(() => {
    restoreTimers();
    restoreSink();
    registryCache.__setEnabledForTesting(ALL_IDS);
  });

  const sweepRecords = (): EscapeHatchAuditRecord[] =>
    records.filter((record) => record.reason === 'search: periodic reindex sweep');

  /** Where each read of the interval ran: inside a platform scope or not. */
  function intervalSetting(answers: Array<number | Error>): {
    get: () => Promise<number>;
    readScopes: Array<'scoped' | 'unscoped'>;
  } {
    const readScopes: Array<'scoped' | 'unscoped'> = [];
    let call = 0;
    return {
      readScopes,
      get: async () => {
        readScopes.push(getCurrentPlatformScope() ? 'scoped' : 'unscoped');
        const answer = answers[Math.min(call, answers.length - 1)]!;
        call += 1;
        if (answer instanceof Error) throw answer;
        return answer;
      },
    };
  }

  it('enters no scope on a disabled poll once the index settings have been checked', async () => {
    const setting = intervalSetting([0]);
    const { handle, plugin } = searchModule(searchOptions(setting.get));
    const reindex = vi.spyOn(handle.reindexWorker, 'reindex');

    await plugin(Fastify());
    // The first present tick still owes the once-per-process index check.
    await runLastTick(scheduled);
    expect(sweepRecords(), 'the pending index-settings check ran outside the scope').toHaveLength(1);

    await runLastTick(scheduled);
    await runLastTick(scheduled);

    expect(sweepRecords(), 'an idle poll entered the system scope').toHaveLength(1);
    expect(setting.readScopes.slice(1), 'the interval was read inside a widened scope').toEqual([
      'unscoped',
      'unscoped',
    ]);
    expect(reindex).not.toHaveBeenCalled();
    expect(scheduled, 'an idle poll stopped re-arming the loop').toHaveLength(4);
    expect(scheduled.at(-1)?.delayMs).toBe(60_000);
  });

  it('enters the scope when the sweep is due, having read the interval once and before it', async () => {
    const setting = intervalSetting([0, 5]);
    const { handle, plugin } = searchModule(searchOptions(setting.get));
    const reindex = vi
      .spyOn(handle.reindexWorker, 'reindex')
      .mockResolvedValue({ channelsReindexed: 1, documentCount: 7 });

    await plugin(Fastify());
    await runLastTick(scheduled);
    await runLastTick(scheduled);

    expect(sweepRecords()).toHaveLength(2);
    expect(setting.readScopes).toEqual(['unscoped', 'unscoped']);
    expect(reindex).toHaveBeenCalledTimes(1);
    expect(scheduled.at(-1)?.delayMs).toBe(5 * 60_000);
  });

  it('enters the scope as before when the interval cannot be read', async () => {
    const setting = intervalSetting([0, new Error('connection terminated')]);
    const { handle, plugin } = searchModule(searchOptions(setting.get));
    const reindex = vi.spyOn(handle.reindexWorker, 'reindex');

    await plugin(Fastify());
    await runLastTick(scheduled);
    await runLastTick(scheduled);

    expect(sweepRecords(), 'a failed read skipped the audited scope').toHaveLength(2);
    expect(reindex).not.toHaveBeenCalled();
    expect(scheduled, 'a failed read stopped the loop').toHaveLength(3);
    expect(scheduled.at(-1)?.delayMs).toBe(60_000);
  });
});

/** Run the most recently armed callback and let its async body settle. */
async function runLastTick(scheduled: readonly ScheduledTimer[]): Promise<void> {
  const last = scheduled[scheduled.length - 1];
  if (!last) throw new Error('nothing was scheduled — there is no tick to run');
  last.callback();
  // The callback returns `void`, so there is nothing to await: give its promise
  // chain a few event-loop turns. Every collaborator here is a stub, so the
  // chain is microtasks only.
  for (let turn = 0; turn < 5; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/**
 * The module with every collaborator stubbed. None of them is called on the path
 * under test while the module is off, which is exactly what is asserted; the
 * reindex worker is the one real object, so it can be spied on.
 */
function searchOptions(settingsGet: () => Promise<number>): SearchModuleOptions {
  const notCalled = (name: string) => () => {
    throw new Error(`unexpected call to ${name}`);
  };
  return {
    emFactory: notCalled('emFactory'),
    catalogAttributeRead: {} as SearchModuleOptions['catalogAttributeRead'],
    catalogProducts: {} as SearchModuleOptions['catalogProducts'],
    catalogCategories: {} as SearchModuleOptions['catalogCategories'],
    catalogAvailability: {} as SearchModuleOptions['catalogAvailability'],
    catalogUrlKeys: {} as SearchModuleOptions['catalogUrlKeys'],
    salesChannelMembership: {} as SearchModuleOptions['salesChannelMembership'],
    listingPrices: {
      resolveListingPrices: notCalled('resolveListingPrices'),
    } as unknown as SearchModuleOptions['listingPrices'],
    organizations: {
      findById: notCalled('findById'),
    } as unknown as SearchModuleOptions['organizations'],
    settingsService: { get: settingsGet } as unknown as SearchModuleOptions['settingsService'],
    credentials: {} as SearchModuleOptions['credentials'],
    settingsAdminService: {} as SearchModuleOptions['settingsAdminService'],
    requireAdmin: () => async () => undefined,
    resolveAdminAuditContext: notCalled(
      'resolveAdminAuditContext',
    ) as unknown as SearchModuleOptions['resolveAdminAuditContext'],
    enrichSuggestionPricing: notCalled(
      'enrichSuggestionPricing',
    ) as unknown as SearchModuleOptions['enrichSuggestionPricing'],
    enableReindexScheduler: true,
    indexSync: {
      mark: notCalled('indexSync.mark') as unknown as SearchModuleOptions['indexSync']['mark'],
      // No queue connection in these cases: the work runs at once, as the inline mode does.
      exclusive: async (_reason, work) => work({ isLeaseLost: () => false }),
      markSettingsDirty: notCalled('indexSync.markSettingsDirty') as unknown as SearchModuleOptions['indexSync']['markSettingsDirty'],
      // Issue #2680 — a reindex records each channel's category scope; nothing here reads it back.
      categoryScope: async () => undefined,
      recordCategoryScope: async () => undefined,
    },
  };
}
