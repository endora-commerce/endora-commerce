import { DelayedError } from 'bullmq';
import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { PlatformLogger } from '@endora-commerce/platform/kernel';
import {
  WR_APPLY_JOB,
  WR_BUSY_RETRY_MS,
  WR_EVALUATE_JOB,
  WR_PREVIEW_JOB,
  WR_RECONCILE_JOB,
  WEBSITE_RULE_PASS_APPLICATION_NAME,
  WebsiteRulePassFencedError,
  createWebsiteRulePassLock,
  recordPresenceTransitions,
  runWebsiteRuleJob,
  websiteRuleProcessor,
  type PresenceEpochs,
  type WebsiteRulePassFence,
  type WebsiteRulePassLock,
  type WebsiteRuleWork,
} from './website-rule-worker.js';

/**
 * Reconcile after the module was off (R-15, FR-073). While off, the catalogue-event subscriber is
 * silent, so changes made meanwhile were never marked. Every process records a transition of the
 * module's presence it observes by bumping a shared epoch; the evaluation poll reconciles every
 * governed channel when the epoch moved since the last such reconcile. A worker that merely
 * stalled sees no new epoch and only evaluates marks.
 */
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as PlatformLogger;

function work(fail = false): WebsiteRuleWork & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    runPreview: async () => void calls.push('preview'),
    applyPreview: async () => (calls.push('apply'), { applied: 0 }),
    evaluateMarked: async () => (calls.push('evaluate'), { evaluated: 0, changed: 0 }),
    reconcileAll: async () => {
      calls.push('reconcile');
      if (fail) throw new Error('reconcile failed');
      return { changed: 0 };
    },
  };
}

function epochs(current: string, reconciled: string | null): PresenceEpochs & { stored: string[] } {
  const stored: string[] = [];
  return {
    stored,
    presenceEpoch: async () => current,
    reconciledEpoch: async () => reconciled,
    markReconciled: async (epoch) => void stored.push(epoch),
    bumpPresenceEpoch: async () => undefined,
  };
}

/** The fence every lock below hands its pass; the tests check it reaches the work unchanged. */
const FENCE: WebsiteRulePassFence = { assertCurrent: async () => undefined };

/** A pass lock this process always gets, or one another process holds; `taken` counts the asks. */
function passLock(free = true): WebsiteRulePassLock & { taken: number } {
  const lock = {
    taken: 0,
    async exclusive<T>(run: (fence: WebsiteRulePassFence) => Promise<T>) {
      lock.taken += 1;
      return free ? { ran: true as const, value: await run(FENCE) } : { ran: false as const };
    },
  };
  return lock;
}
const free = passLock();

describe('runWebsiteRuleJob — evaluate after the module was off', () => {
  it('an unmoved epoch only evaluates marks — a stalled worker does not reconcile', async () => {
    const w = work();
    const e = epochs('4', '4');
    await runWebsiteRuleJob(WR_EVALUATE_JOB, {}, w, log, e, free);
    expect(w.calls).toEqual(['evaluate']);
    expect(e.stored).toEqual([]);
  });

  it('a moved epoch reconciles every governed channel, stores the epoch it read, then evaluates', async () => {
    const w = work();
    const e = epochs('5', '4');
    await runWebsiteRuleJob(WR_EVALUATE_JOB, {}, w, log, e, free);
    expect(w.calls).toEqual(['reconcile', 'evaluate']);
    expect(e.stored).toEqual(['5']);
  });

  it('a never-reconciled state reconciles once', async () => {
    const w = work();
    const e = epochs('0', null);
    await runWebsiteRuleJob(WR_EVALUATE_JOB, {}, w, log, e, free);
    expect(w.calls).toEqual(['reconcile', 'evaluate']);
    expect(e.stored).toEqual(['0']);
  });

  it('a failed reconcile stores nothing, so the next poll reconciles again', async () => {
    const e = epochs('5', '4');
    await expect(runWebsiteRuleJob(WR_EVALUATE_JOB, {}, work(true), log, e, free)).rejects.toThrow('reconcile failed');
    expect(e.stored).toEqual([]);
  });
});

/**
 * Review of #2388 — two worker processes must not run membership passes at once: each computes its
 * diff outside the write transaction, so an older pass could land after a newer one. The passes
 * run under one pass lock; a pass that finds it held does not wait.
 */
describe('runWebsiteRuleJob — one membership pass at a time', () => {
  it('runs apply, evaluate and reconcile under the pass lock, the evaluate job’s reconcile inside the same hold', async () => {
    const w = work();
    const lock = passLock();
    expect(await runWebsiteRuleJob(WR_APPLY_JOB, { previewId: 'p' }, w, log, epochs('1', '1'), lock)).toBe('ran');
    expect(await runWebsiteRuleJob(WR_EVALUATE_JOB, {}, w, log, epochs('2', '1'), lock)).toBe('ran');
    expect(await runWebsiteRuleJob(WR_RECONCILE_JOB, {}, w, log, epochs('1', '1'), lock)).toBe('ran');
    expect(w.calls).toEqual(['apply', 'reconcile', 'evaluate', 'reconcile']);
    expect(lock.taken).toBe(3);
  });

  it('a preview writes no membership and does not ask for the lock', async () => {
    const w = work();
    const lock = passLock(false);
    expect(await runWebsiteRuleJob(WR_PREVIEW_JOB, { previewId: 'p' }, w, log, epochs('1', '1'), lock)).toBe('ran');
    expect(w.calls).toEqual(['preview']);
    expect(lock.taken).toBe(0);
  });

  it('an evaluation that finds the lock held is skipped: nothing runs, no epoch is stored, it says so at info', async () => {
    const w = work();
    const e = epochs('5', '4');
    const info = vi.fn();
    const quiet = { ...log, info, error: vi.fn(), warn: vi.fn() } as unknown as PlatformLogger;
    expect(await runWebsiteRuleJob(WR_EVALUATE_JOB, {}, w, quiet, e, passLock(false))).toBe('skipped');
    expect(w.calls).toEqual([]);
    expect(e.stored).toEqual([]);
    expect(info).toHaveBeenCalledWith({ job: WR_EVALUATE_JOB }, expect.stringContaining('skipped until the next poll'));
    expect((quiet.error as ReturnType<typeof vi.fn>).mock.calls).toEqual([]);
  });

  it.each([
    [WR_APPLY_JOB, { previewId: 'p' }],
    [WR_RECONCILE_JOB, {}],
  ] as const)('a %s that finds the lock held is deferred, not dropped: nothing runs', async (name, data) => {
    const w = work();
    expect(await runWebsiteRuleJob(name, data, w, log, epochs('1', '1'), passLock(false))).toBe('deferred');
    expect(w.calls).toEqual([]);
  });
});

/**
 * FR-108, US4-15 (spec 202, T156) — a pass whose lock lapsed mid-pass (its holder connection was
 * ended) is fenced: its next membership batch finds a newer pass's epoch and throws
 * `WebsiteRulePassFencedError` before it writes. The worker treats that like a busy lock, so the
 * cut pass's work is not lost: an evaluation is skipped (its marks stay for the next poll), an
 * apply or a reconcile is deferred.
 */
describe('runWebsiteRuleJob — a fenced pass (FR-108)', () => {
  /** Work that records the fence each membership entry was handed, and throws `fail` from `throwIn`. */
  function fencedWork(throwIn: 'apply' | 'evaluate' | 'reconcile' | null, fail: Error = new WebsiteRulePassFencedError('7', '8')) {
    const fences: Array<[string, WebsiteRulePassFence]> = [];
    const w: WebsiteRuleWork = {
      runPreview: async () => undefined,
      applyPreview: async (_id, fence) => {
        fences.push(['apply', fence]);
        if (throwIn === 'apply') throw fail;
        return { applied: 0 };
      },
      evaluateMarked: async (fence) => {
        fences.push(['evaluate', fence]);
        if (throwIn === 'evaluate') throw fail;
        return { evaluated: 0, changed: 0 };
      },
      reconcileAll: async (fence) => {
        fences.push(['reconcile', fence]);
        if (throwIn === 'reconcile') throw fail;
        return { changed: 0 };
      },
    };
    return { w, fences };
  }
  function quietLog() {
    const warn = vi.fn();
    const error = vi.fn();
    return { warn, error, log: { ...log, info: vi.fn(), warn, error } as unknown as PlatformLogger };
  }

  it('hands every membership entry of the pass the fence the lock handed it', async () => {
    const { w, fences } = fencedWork(null);
    await runWebsiteRuleJob(WR_APPLY_JOB, { previewId: 'p' }, w, log, epochs('1', '1'), passLock());
    await runWebsiteRuleJob(WR_EVALUATE_JOB, {}, w, log, epochs('2', '1'), passLock());
    await runWebsiteRuleJob(WR_RECONCILE_JOB, {}, w, log, epochs('1', '1'), passLock());
    expect(fences.map(([name]) => name)).toEqual(['apply', 'reconcile', 'evaluate', 'reconcile']);
    for (const [, fence] of fences) expect(fence).toBe(FENCE);
  });

  it('a fenced evaluation is skipped: its marks stay for the next poll, one warn line names the epochs', async () => {
    const { w } = fencedWork('evaluate');
    const { warn, error, log: l } = quietLog();
    expect(await runWebsiteRuleJob(WR_EVALUATE_JOB, {}, w, l, epochs('4', '4'), passLock())).toBe('skipped');
    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ job: WR_EVALUATE_JOB, passEpoch: '7', foundEpoch: '8' }), expect.stringContaining('newer website rule pass'));
    expect(error).not.toHaveBeenCalled();
  });

  it('a reconcile fenced inside an evaluation stores no presence epoch, so the next poll reconciles again', async () => {
    const { w } = fencedWork('reconcile');
    const e = epochs('5', '4');
    const { warn, log: l } = quietLog();
    expect(await runWebsiteRuleJob(WR_EVALUATE_JOB, {}, w, l, e, passLock())).toBe('skipped');
    expect(e.stored).toEqual([]);
    expect(warn).toHaveBeenCalledOnce();
  });

  it.each([
    [WR_APPLY_JOB, { previewId: 'p' }, 'apply'],
    [WR_RECONCILE_JOB, {}, 'reconcile'],
  ] as const)('a fenced %s is deferred, not dropped, with one warn line naming the job and the epochs', async (name, data, throwIn) => {
    const { w } = fencedWork(throwIn);
    const { warn, error, log: l } = quietLog();
    expect(await runWebsiteRuleJob(name, data, w, l, epochs('1', '1'), passLock())).toBe('deferred');
    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ job: name, passEpoch: '7', foundEpoch: '8', retryInMs: WR_BUSY_RETRY_MS }),
      expect.stringContaining('newer website rule pass'),
    );
    expect(error).not.toHaveBeenCalled();
  });

  it('a fence that found no epoch row names that in the warn line', async () => {
    const { w } = fencedWork('apply', new WebsiteRulePassFencedError('3', null));
    const { warn, log: l } = quietLog();
    expect(await runWebsiteRuleJob(WR_APPLY_JOB, { previewId: 'p' }, w, l, epochs('1', '1'), passLock())).toBe('deferred');
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ passEpoch: '3', foundEpoch: null }), expect.any(String));
  });

  it.each([
    [WR_APPLY_JOB, { previewId: 'p' }, 'apply'],
    [WR_EVALUATE_JOB, {}, 'evaluate'],
    [WR_RECONCILE_JOB, {}, 'reconcile'],
  ] as const)('any other error from a %s still propagates unchanged (pin)', async (name, data, throwIn) => {
    const boom = new Error('bridge write failed');
    const { w } = fencedWork(throwIn, boom);
    const { warn, log: l } = quietLog();
    await expect(runWebsiteRuleJob(name, data, w, l, epochs('1', '1'), passLock())).rejects.toBe(boom);
    expect(warn).not.toHaveBeenCalled();
  });

  it('WebsiteRulePassFencedError carries both epochs and says them in its message', () => {
    const err = new WebsiteRulePassFencedError('11', '12');
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('WebsiteRulePassFencedError');
    expect([err.passEpoch, err.foundEpoch]).toEqual(['11', '12']);
    expect(err.message).toContain('11');
    expect(err.message).toContain('12');
  });
});

/**
 * FR-108 (spec 202, T157) — the lock's statements, against a stand-in `EntityManager`: the holder's
 * timeouts first, then the try-lock, then the epoch bump on another fork; a refused lock bumps
 * nothing; a missing epoch row fails the pass closed with a plain error (not a fence, which would
 * be retried quietly), without running `work`, and the holder is still rolled back.
 */
describe('createWebsiteRulePassLock — statements (FR-108)', () => {
  function stubFactory(input: { locked: boolean; bumped: Array<{ epoch: string }> }) {
    const statements: string[] = [];
    let rolledBack = 0;
    let forks = 0;
    const factory = () =>
      ({
        fork: () => {
          forks += 1;
          const tag = forks === 1 ? 'holder' : `fork${forks}`;
          return {
            begin: async () => void statements.push(`${tag}: begin`),
            rollback: async () => void (rolledBack += 1),
            execute: async (sql: string, params: unknown[] = []) => {
              statements.push(`${tag}: ${sql.replace(/\s+/g, ' ').trim()} ${JSON.stringify(params)}`);
              return sql.includes('pg_try_advisory_xact_lock') ? [{ locked: input.locked }] : [];
            },
            getConnection: () => ({
              execute: async (sql: string) => {
                statements.push(`${tag} connection: ${sql.replace(/\s+/g, ' ').trim()}`);
                return input.bumped;
              },
            }),
          };
        },
      }) as unknown as EntityManager;
    return { factory, statements, rolledBack: () => rolledBack };
  }

  it('switches the holder’s timeouts off first, then tries the lock, then bumps the epoch on another fork', async () => {
    const stub = stubFactory({ locked: true, bumped: [{ epoch: '42' }] });
    const handed: WebsiteRulePassFence[] = [];
    const outcome = await createWebsiteRulePassLock(stub.factory, log).exclusive(async (fence) => (handed.push(fence), 'done'));
    expect(outcome).toEqual({ ran: true, value: 'done' });
    expect(handed).toHaveLength(1);
    expect(stub.statements).toHaveLength(4);
    expect(stub.statements[0]).toBe('holder: begin');
    expect(stub.statements[1]).toContain(`set_config(s."name", '0', true) from pg_settings s`);
    expect(stub.statements[1]).toContain(`'idle_in_transaction_session_timeout', 'transaction_timeout'`);
    expect(stub.statements[1]).toContain(`set_config('application_name', ?, true)`);
    expect(stub.statements[1]).toContain(JSON.stringify([WEBSITE_RULE_PASS_APPLICATION_NAME]));
    expect(stub.statements[2]).toContain('holder: select pg_try_advisory_xact_lock');
    expect(stub.statements[3]).toMatch(/^fork2 connection: update "website_rule_pass_epochs" set "epoch" = "epoch" \+ 1 where "id" = 1 returning/);
    expect(stub.rolledBack()).toBe(1);
  });

  it('a refused lock bumps nothing and runs nothing', async () => {
    const stub = stubFactory({ locked: false, bumped: [{ epoch: '42' }] });
    const work = vi.fn();
    expect(await createWebsiteRulePassLock(stub.factory, log).exclusive(work)).toEqual({ ran: false });
    expect(work).not.toHaveBeenCalled();
    expect(stub.statements.some((s) => s.includes('website_rule_pass_epochs'))).toBe(false);
    expect(stub.rolledBack()).toBe(1);
  });

  it('a missing epoch row fails the pass closed with a plain error; work does not run; the holder is rolled back', async () => {
    const stub = stubFactory({ locked: true, bumped: [] });
    const work = vi.fn();
    const failed = createWebsiteRulePassLock(stub.factory, log).exclusive(work);
    await expect(failed).rejects.toThrow('website_rule_pass_epochs');
    await expect(failed).rejects.not.toBeInstanceOf(WebsiteRulePassFencedError);
    expect(work).not.toHaveBeenCalled();
    expect(stub.rolledBack()).toBe(1);
  });
});

describe('websiteRuleProcessor', () => {
  const job = (name: string) => {
    const moved: Array<{ at: number; token: string | undefined }> = [];
    return {
      moved,
      job: { name, data: {}, moveToDelayed: async (at: number, token?: string) => void moved.push({ at, token }) },
    };
  };

  it('moves a deferred job back to the delayed set and ends it with DelayedError (no attempt, no failure)', async () => {
    const { job: deferred, moved } = job(WR_APPLY_JOB);
    const process = websiteRuleProcessor(async () => 'deferred', () => 1_000);
    await expect(process(deferred as never, 'token-1')).rejects.toBeInstanceOf(DelayedError);
    expect(moved).toEqual([{ at: 1_000 + WR_BUSY_RETRY_MS, token: 'token-1' }]);
  });

  it.each(['ran', 'skipped'] as const)('completes a job that %s', async (outcome) => {
    const { job: done, moved } = job(WR_EVALUATE_JOB);
    await expect(websiteRuleProcessor(async () => outcome)(done as never, 't')).resolves.toBeUndefined();
    expect(moved).toEqual([]);
  });
});

describe('recordPresenceTransitions', () => {
  function recorder(initial: boolean, failFirst = 0) {
    let present = initial;
    let listener: (() => void) | undefined;
    let bumps = 0;
    let failures = failFirst;
    const unsubscribe = vi.fn();
    const stop = recordPresenceTransitions({
      isPresent: () => present,
      onPresenceInstalled: (l) => ((listener = l), unsubscribe),
      bump: async () => {
        if (failures > 0) {
          failures -= 1;
          throw new Error('redis down');
        }
        bumps += 1;
      },
      log,
    });
    const install = async (next: boolean): Promise<void> => {
      present = next;
      listener!();
      await new Promise((resolve) => setImmediate(resolve));
    };
    return { install, bumps: () => bumps, stop, unsubscribe, settle: () => new Promise((resolve) => setImmediate(resolve)) };
  }

  it('bumps on every transition, both ways, and not on a level install', async () => {
    const r = recorder(true);
    await r.settle();
    expect(r.bumps()).toBe(0);
    await r.install(true);
    expect(r.bumps()).toBe(0);
    await r.install(false);
    await r.install(false);
    expect(r.bumps()).toBe(1);
    await r.install(true);
    expect(r.bumps()).toBe(2);
  });

  it('a process that starts while the module is off bumps at once', async () => {
    const r = recorder(false);
    await r.settle();
    expect(r.bumps()).toBe(1);
  });

  it('a failed bump is owed and retried on the next install', async () => {
    const r = recorder(true, 1);
    await r.install(false);
    expect(r.bumps()).toBe(0);
    await r.install(false);
    expect(r.bumps()).toBe(1);
  });

  it('stops listening when stopped', () => {
    const r = recorder(true);
    r.stop();
    expect(r.unsubscribe).toHaveBeenCalledOnce();
  });
});
