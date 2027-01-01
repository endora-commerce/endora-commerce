import { randomUUID } from 'node:crypto';
import type { CustomerAccountReadPort, ErasurePortGrant, ModuleManifest } from '@endora-commerce/contracts';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Redis } from 'ioredis';
import { asReader, asWriter, outsideGuard, runAsGuardedWriter, type ModuleWriteRefusedError } from '../db/module-write-guard.js';
import type { KernelContainer } from './container.js';
import { databaseErasurePassRuns, type ErasurePassRuns } from './erasure-pass-runs.js';
import { effectiveState } from './lifecycle/effective-state.js';
import { rethrowIfModuleDisabled } from './lifecycle/plugin-helpers.js';
import type { PlatformLogger } from './logging.js';
import { ungatedNameFor } from './ports/provide.js';
import { enterSystemScope } from './scope.js';

/**
 * The erasure passes of a composition (issue #3915) — the one work of a module
 * that goes on while the module is off (Constitution XVII).
 *
 * A module registers a pass with `ctx.erasurePass` and runs it on its own clock
 * while it is on. Once a day `_lifecycle` runs the passes of the modules that
 * are off ({@link ErasurePassRegistry.runWhileOff}). Nothing else of such a
 * module opens: no route, subscriber, screen or other job.
 *
 * A pass erases only what its own module owns: whatever it runs is judged at
 * the database connection (`../db/module-write-guard.ts`), on or off. Another
 * module's data goes through a port both manifests mark in `erasurePorts`, by
 * the methods the owner's manifest names.
 *
 * `specs/conventions/module-activation.md` holds the rules a pass follows.
 */

export { erasureCaller, type ErasureCaller } from '../db/module-write-guard.js';

/** Accounts asked about at once. */
export const ERASURE_PASS_PAGE = 500;

/** What the erasure of one account is given, for as long as it lasts. */
export interface ErasurePassRun {
  readonly now: Date;
  /**
   * A port the pass named in {@link ErasurePass.ports}, also while its owner is
   * off. `undefined` when the owner is not installed: leave that part for a
   * later run. Only the methods its owner grants, and only until the account is
   * done: in one granted under `reads` every write is refused.
   */
  port<T extends object>(name: string): T | undefined;
}

/** Where a page of {@link ErasurePass.accounts} starts. */
export interface ErasurePassPage {
  /** `null` on the first page; then the last id, or the `next`, the page before answered. */
  readonly after: string | null;
  readonly limit: number;
  /**
   * {@link ErasurePassRun.port}, until the page is answered, for a module whose
   * tables do not name the account: methods granted under `reads` only.
   */
  readonly port: ErasurePassRun['port'];
}

/** A page whose order is not that of the accounts: `next` says where the one after it starts, `null` that there is none. */
export interface ErasurePassAccounts {
  readonly accounts: readonly string[];
  readonly next: string | null;
}

export interface ErasurePass {
  /** Unique within the module. */
  readonly id: string;
  /** Why the run reads across Organizations; the audit record of its system scope carries it. */
  readonly scopeReason: string;
  /**
   * The ports of other modules the erasure needs, each in this manifest's
   * `erasurePorts.uses` and in its owner's `erasurePorts.grants`.
   */
  readonly ports?: readonly string[];
  /**
   * `true`: erase also what belongs to an account that has no record any more.
   * Nothing in the product deletes an account's row, so a missing one is unusual
   * (an import, a partial restore) and by default its data stays.
   */
  readonly erasesAccountsWithoutRecord?: true;
  /** Whether a run could find anything — yes or no, asked outside any scope. */
  hasWork(now: Date): Promise<boolean>;
  /**
   * The next page of the customer accounts this module still holds data of:
   * distinct ids greater than `after`, ascending, at most `limit`, or
   * {@link ErasurePassAccounts} where it pages by something else. Page in the
   * query: it runs every day. Which of them are anonymised is the platform's
   * question, not the pass's.
   */
  accounts(page: ErasurePassPage): Promise<readonly string[] | ErasurePassAccounts>;
  /**
   * Erase what the module holds of one account, which the platform has found
   * anonymised, or without a record if the pass takes those. A failure is logged and the run goes on to
   * the next account. No retention period is applied here.
   */
  erase(customerAccountId: string, run: ErasurePassRun): Promise<unknown>;
}

/**
 * `absent`: the module is off, so its own clock did nothing. `busy`: another
 * process is running the pass. `failed`: logged; the next run is the retry.
 */
export type ErasurePassOutcome = 'absent' | 'idle' | 'busy' | 'done' | 'failed';

/** What `ctx.erasurePass` answers: the pass, for the module's own clock and subscriber. */
export interface ErasurePassHandle {
  /** Run the pass if the module is on, it has work and nobody else is running it. */
  runOnce(now?: Date): Promise<ErasurePassOutcome>;
  /**
   * Run the pass for one account at once, as a subscriber of
   * `customer_account.anonymized.v1` does. `idle`: the account is not
   * anonymised. It waits for no other run, and a failure is thrown.
   */
  runFor(customerAccountId: string, now?: Date): Promise<'absent' | 'idle' | 'done'>;
}

/** What a manifest says that a pass is judged by. */
export interface ErasurePassDeclaration {
  readonly moduleId: string;
  readonly keepsPersonalDataWhileOff: boolean;
  /** `erasurePorts.uses`: ports of other modules its passes may name. */
  readonly uses: readonly string[];
  /** `erasurePorts.grants`: the methods of its own ports that a pass of another module may call. */
  readonly grants: Readonly<Record<string, ErasurePortGrant>>;
}

/** What the composer judges the passes against, from the manifests the root resolved. */
export function erasurePassDeclarationsFrom(manifests: readonly ModuleManifest[]): readonly ErasurePassDeclaration[] {
  return manifests.map((manifest) => ({
    moduleId: manifest.id,
    keepsPersonalDataWhileOff:
      manifest.activation !== undefined &&
      'keepsPersonalDataWhileOff' in manifest.activation &&
      manifest.activation.keepsPersonalDataWhileOff === true,
    uses: manifest.erasurePorts?.uses ?? [],
    grants: manifest.erasurePorts?.grants ?? {},
  }));
}

export class ErasurePassCompositionError extends Error {
  constructor(
    readonly moduleId: string,
    readonly passId: string,
    why: string,
  ) {
    super(`[erasure-pass] module '${moduleId}'${passId === '' ? '' : `, pass '${passId}'`}: ${why}`);
    this.name = 'ErasurePassCompositionError';
  }
}

/** One run of a pass at a time, whichever process and whichever clock starts it. */
export interface ErasurePassLock {
  /** The release, or `null` when somebody else holds it. */
  acquire(key: string): Promise<(() => Promise<void>) | null>;
}

const LOCK_TTL_MS = 60_000;
const LOCK_HEARTBEAT_MS = 15_000;
const EXTEND = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) end return 0`;
const RELEASE = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0`;

/**
 * A lease extended by a heartbeat, so a process that died frees it within a
 * minute. Losing one costs a repeated run and no data: every pass is idempotent.
 */
export function redisErasurePassLock(redis: Pick<Redis, 'set' | 'eval'>): ErasurePassLock {
  return {
    async acquire(key) {
      const token = randomUUID();
      if ((await redis.set(key, token, 'PX', LOCK_TTL_MS, 'NX')) !== 'OK') return null;
      const heartbeat = setInterval(() => {
        redis.eval(EXTEND, 1, key, token, String(LOCK_TTL_MS)).catch(() => {});
      }, LOCK_HEARTBEAT_MS);
      heartbeat.unref();
      return async () => {
        clearInterval(heartbeat);
        // A release that fails leaves the lease to its expiry.
        await redis.eval(RELEASE, 1, key, token).catch(() => {});
      };
    },
  };
}

/** For a composition without Redis: one process, one set. */
export function inProcessErasurePassLock(): ErasurePassLock {
  const held = new Set<string>();
  return {
    acquire: async (key) => {
      if (held.has(key)) return null;
      held.add(key);
      return async () => void held.delete(key);
    },
  };
}

interface Registered {
  readonly moduleId: string;
  readonly pass: ErasurePass;
  readonly log: PlatformLogger;
}

export interface ErasurePassRegistryOptions {
  readonly container: KernelContainer;
  /** Defaults to a lease on the container's `redis`, or one process where it has none. */
  readonly lock?: ErasurePassLock;
  /** Where a run notes how it ended. Defaults to the database, or nowhere where the container has none. */
  readonly runs?: ErasurePassRuns;
}

/** How the erasure of one module stands, over all its passes (issue #3966). */
export interface ErasureStanding {
  /** The oldest of the passes' last complete runs; `null` while one of them has had none. */
  readonly completedAt: Date | null;
  /** When the last run of a pass failed, the latest of several; `null` when none did. */
  readonly failedAt: Date | null;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class ErasurePassRegistry {
  readonly #container: KernelContainer;
  readonly #passes: Registered[] = [];
  #lock: ErasurePassLock | undefined;
  #runs: ErasurePassRuns | undefined;
  #ownerOf: (name: string) => string | undefined = () => undefined;
  /** Empty without declarations, so a pass gets no method of a port then. */
  #grants: ReadonlyMap<string, ErasurePortGrant> = new Map();
  #sealed = false;

  constructor(options: ErasurePassRegistryOptions) {
    this.#container = options.container;
    this.#lock = options.lock;
    this.#runs = options.runs;
  }

  register(moduleId: string, pass: ErasurePass, log: PlatformLogger): ErasurePassHandle {
    if (this.#sealed) {
      throw new ErasurePassCompositionError(moduleId, pass.id, 'a pass is registered while the module registers, and that is over.');
    }
    if (this.#passes.some((entry) => entry.moduleId === moduleId && entry.pass.id === pass.id)) {
      throw new ErasurePassCompositionError(moduleId, pass.id, 'the module already registered a pass with this id.');
    }
    const entry: Registered = { moduleId, pass, log };
    this.#passes.push(entry);
    return {
      runOnce: async (now = new Date()) => {
        if (!effectiveState.isPresent(moduleId)) return 'absent';
        return this.#run(entry, now);
      },
      runFor: async (customerAccountId, now = new Date()) => {
        if (!effectiveState.isPresent(moduleId)) return 'absent';
        return this.#runFor(entry, customerAccountId, now);
      },
    };
  }

  /**
   * Judge every pass against the manifests, once every module has registered.
   * Without `declarations` — a composition built by hand — nothing is judged here, and no port grants
   * a method: a pass that uses one fails when it calls it.
   */
  seal(input: {
    readonly declarations?: readonly ErasurePassDeclaration[] | undefined;
    readonly ownerOf: (name: string) => string | undefined;
  }): void {
    this.#sealed = true;
    this.#ownerOf = input.ownerOf;
    if (input.declarations === undefined) return;
    const byModule = new Map(input.declarations.map((declaration) => [declaration.moduleId, declaration]));
    this.#grants = new Map(input.declarations.flatMap(({ grants }) => Object.entries(grants)));
    for (const { moduleId, pass } of this.#passes) {
      const declared = byModule.get(moduleId);
      if (declared?.keepsPersonalDataWhileOff !== true) {
        throw new ErasurePassCompositionError(
          moduleId,
          pass.id,
          "the manifest does not declare `keepsPersonalDataWhileOff: true` in its `activation` block. A module registers a pass exactly when it keeps customers' personal data while it is off.",
        );
      }
      for (const name of pass.ports ?? []) {
        const owner = input.ownerOf(name);
        if (!declared.uses.includes(name)) {
          throw new ErasurePassCompositionError(moduleId, pass.id, `it names the port '${name}', which its manifest does not list in \`erasurePorts.uses\`.`);
        }
        // An owner that is not installed: the pass is answered `undefined`.
        if (owner === undefined || byModule.get(owner)?.grants[name] !== undefined) continue;
        throw new ErasurePassCompositionError(
          moduleId,
          pass.id,
          `it names the port '${name}' of '${owner}', which that module does not open to erasure passes: its manifest does not list the port in \`erasurePorts.grants\`.`,
        );
      }
    }
    for (const { moduleId, grants } of input.declarations) {
      for (const name of Object.keys(grants)) {
        if (input.ownerOf(name) === moduleId) continue;
        throw new ErasurePassCompositionError(moduleId, '', `\`erasurePorts.grants\` lists '${name}', which is not a port this module publishes.`);
      }
    }
  }

  /** The modules that registered a pass, each once. */
  moduleIds(): readonly string[] {
    return [...new Set(this.#passes.map((entry) => entry.moduleId))];
  }

  /**
   * How the erasure of each module that registers a pass stands, also of one with neither time yet. A note of a
   * pass that is no longer registered counts for nothing.
   */
  async standings(): Promise<ReadonlyMap<string, ErasureStanding>> {
    const notes = (await this.#runsOf()?.all()) ?? [];
    const standings = new Map<string, ErasureStanding>();
    for (const moduleId of this.moduleIds()) {
      const passes = this.#passes.filter((entry) => entry.moduleId === moduleId);
      const own = passes.map(({ pass }) => notes.find((note) => note.moduleId === moduleId && note.passId === pass.id));
      const completed = own.map((note) => note?.completedAt?.getTime() ?? null);
      const failed = own.flatMap((note) => (note?.failedAt ? [note.failedAt.getTime()] : []));
      standings.set(moduleId, {
        completedAt: completed.includes(null) ? null : new Date(Math.min(...(completed as number[]))),
        failedAt: failed.length === 0 ? null : new Date(Math.max(...failed)),
      });
    }
    return standings;
  }

  /**
   * Run every pass whose module is off: switched off by the operator, or
   * disabled by the deployment. A module that is on runs its own, and one that
   * is not installed is left alone. With every module on this asks nothing of
   * the database and writes nothing. A failed pass is logged and the others run.
   */
  async runWhileOff(now: Date = new Date()): Promise<void> {
    for (const entry of this.#passes) {
      if (!isOff(entry.moduleId)) continue;
      try {
        await this.#run(entry, now);
      } catch (error) {
        // A port the pass did not name refused it: a defect of the pass, not
        // the end of the others.
        this.#logFailure(entry, error);
      }
    }
  }

  /** `work` is the pass's own code. `refused` hears a refusal the pass swallowed as well. */
  #judged<T>({ moduleId, pass, log }: Registered, work: () => Promise<T>, refused: () => void = () => undefined): Promise<T> {
    return runAsGuardedWriter(
      moduleId,
      (refusal: ModuleWriteRefusedError) => {
        refused();
        log.warn({ pass: pass.id, writer: refusal.moduleId, table: refusal.table, verb: refusal.verb }, 'erasure: a write was refused');
      },
      work,
    );
  }

  async #pageAfter(entry: Registered, after: string | null): Promise<ErasurePassAccounts> {
    const open = { value: true };
    const port = <T extends object>(name: string) => this.#portFor<T>(entry, name, open, null);
    let answer: readonly string[] | ErasurePassAccounts;
    try {
      answer = await this.#judged(entry, () => entry.pass.accounts({ after, limit: ERASURE_PASS_PAGE, port }));
    } finally {
      open.value = false;
    }
    const page = 'accounts' in answer ? answer : { accounts: answer, next: answer.at(-1) ?? null };
    // A cursor of the pass's own is compared for equality only: its order is the database's.
    if (page.next !== null && after !== null && (page.next === after || (!('accounts' in answer) && page.next < after))) {
      throw new Error(`[erasure-pass] '${entry.moduleId}#${entry.pass.id}' answered a page that does not go on after the last one.`);
    }
    return page;
  }

  /** The erasure of one account, in the scope the caller is in. */
  async #eraseOne(entry: Registered, customerAccountId: string, now: Date): Promise<{ readonly refused: boolean }> {
    const open = { value: true };
    // This account's own: what an earlier one left running does not mark it.
    let refused = false;
    try {
      await this.#judged(
        entry,
        () =>
          entry.pass.erase(customerAccountId, {
            now,
            port: <T extends object>(name: string) => this.#portFor<T>(entry, name, open, customerAccountId),
          }),
        () => {
          refused = true;
        },
      );
      return { refused };
    } finally {
      open.value = false;
    }
  }

  async #runFor(entry: Registered, customerAccountId: string, now: Date): Promise<'idle' | 'done'> {
    const { moduleId, pass } = entry;
    return enterSystemScope(
      pass.scopeReason,
      async () => {
        const { ids, unanswered } = await this.#erasable(pass, [customerAccountId]);
        if (unanswered > 0) throw new Error(`[erasure-pass] '${moduleId}#${pass.id}': whether the account is anonymised was not answered.`);
        if (ids.length === 0) return 'idle';
        const { refused } = await this.#eraseOne(entry, customerAccountId, now);
        if (refused) throw new Error(`[erasure-pass] '${moduleId}#${pass.id}': a write was refused, so the erasure is not complete.`);
        return 'done';
      },
      { container: this.#container },
    );
  }

  async #run(entry: Registered, now: Date): Promise<ErasurePassOutcome> {
    const { moduleId, pass, log } = entry;
    const wasPresent = effectiveState.isPresent(moduleId);

    let failed = 0;
    let unanswered = 0;
    let release: (() => Promise<void>) | null = null;
    try {
      release = await this.#lockOf().acquire(`b2b:erasure-pass:${moduleId}:${pass.id}`);
      if (release === null) return 'busy';
      if (!(await this.#hasWork(entry, now))) {
        await this.#note(entry, 'completed');
        return 'idle';
      }
      await enterSystemScope(
        pass.scopeReason,
        async () => {
          for (let after: string | null = null; ; ) {
            const { accounts, next } = await this.#pageAfter(entry, after);
            const verdict = await this.#erasable(pass, accounts);
            unanswered += verdict.unanswered;
            for (const customerAccountId of verdict.ids) {
              try {
                const { refused } = await this.#eraseOne(entry, customerAccountId, now);
                // The refusal is logged; code that swallowed it is not a success.
                if (refused) failed += 1;
              } catch (error) {
                rethrowIfModuleDisabled(error);
                failed += 1;
                log.warn(
                  { pass: pass.id, customerAccountId, error: messageOf(error) },
                  'erasure: an account failed; the run goes on and the next one retries it',
                );
              }
            }
            if (next === null) break;
            after = next;
          }
        },
        { container: this.#container },
      );
      if (failed > 0 || unanswered > 0) {
        log.warn({ pass: pass.id, failed, unanswered }, 'erasure: the run ended with accounts left; the next one retries them');
      }
      // Before the lock goes, so that the next run's note comes after this one's.
      await this.#note(entry, failed > 0 || unanswered > 0 ? 'failed' : 'completed');
      return 'done';
    } catch (error) {
      // Switched on or off meanwhile, the module has another clock now, which takes the run over.
      if (effectiveState.isPresent(moduleId) === wasPresent) await this.#note(entry, 'failed');
      rethrowIfModuleDisabled(error);
      this.#logFailure(entry, error);
      return 'failed';
    } finally {
      await release?.();
    }
  }

  /** A question that cannot be answered counts as yes. */
  async #hasWork(entry: Registered, now: Date): Promise<boolean> {
    try {
      return await this.#judged(entry, () => entry.pass.hasWork(now));
    } catch (error) {
      rethrowIfModuleDisabled(error);
      return true;
    }
  }

  /**
   * Which of `ids` may be erased: anonymised, or, where the pass takes those,
   * answered one by one as having no record. One that cannot be answered is left
   * for the next run. A deleted account that can still be restored is not
   * anonymised.
   */
  async #erasable(pass: ErasurePass, ids: readonly string[]): Promise<{ readonly ids: readonly string[]; readonly unanswered: number }> {
    return outsideGuard(async () => {
      const accounts = this.#container.cradle['customerAccountReadPort'] as CustomerAccountReadPort;
      const known = new Map((await accounts.findByIds(ids)).map((account) => [account.id, account]));
      const erasable: string[] = [];
      let unanswered = 0;
      for (const id of ids) {
        let account: { readonly anonymizedAt: Date | null } | null | undefined = known.get(id);
        if (account === undefined) {
          if (pass.erasesAccountsWithoutRecord !== true) continue;
          account = await accounts.findById(id).catch(() => undefined);
        }
        if (account === undefined) unanswered += 1;
        else if (account === null || account.anonymizedAt instanceof Date) erasable.push(id);
      }
      return { ids: erasable, unanswered };
    });
  }

  #logFailure({ pass, log }: Registered, error: unknown): void {
    log.warn({ pass: pass.id, error: messageOf(error) }, 'erasure: the run failed; the next one retries');
  }

  /** For the modules screen only: a note that cannot be written is logged, and the run stays what it was. */
  async #note({ moduleId, pass, log }: Registered, ending: 'completed' | 'failed'): Promise<void> {
    try {
      await outsideGuard(async () => this.#runsOf()?.note(moduleId, pass.id, ending));
    } catch (error) {
      log.warn({ pass: pass.id, error: messageOf(error) }, 'erasure: how the run ended could not be noted');
    }
  }

  #runsOf(): ErasurePassRuns | undefined {
    if (this.#runs === undefined && this.#container.hasRegistration('emFactory')) {
      this.#runs = databaseErasurePassRuns(() => (this.#container.cradle['emFactory'] as () => EntityManager)());
    }
    return this.#runs;
  }

  #lockOf(): ErasurePassLock {
    this.#lock ??= this.#container.hasRegistration('redis')
      ? redisErasurePassLock(this.#container.cradle['redis'] as Redis)
      : inProcessErasurePassLock();
    return this.#lock;
  }

  /** The one place a port of a module that is off is handed out. */
  #portFor<T extends object>({ moduleId, pass }: Registered, name: string, open: { readonly value: boolean }, customerAccountId: string | null): T | undefined {
    if (!(pass.ports ?? []).includes(name)) {
      throw new Error(`[erasure-pass] '${moduleId}' asked for the port '${name}', which its pass '${pass.id}' does not name in \`ports\`.`);
    }
    const ungated = ungatedNameFor(name);
    const owner = this.#ownerOf(name);
    const resolve = (): object | undefined => {
      // While the owner is on, its port is the ordinary one, with every
      // decoration a deployment put on it.
      if (owner === undefined || effectiveState.isPresent(owner)) {
        return this.#container.hasRegistration(name) ? (this.#container.cradle[name] as object) : undefined;
      }
      return isOff(owner) ? (this.#container.cradle[ungated] as object) : undefined;
    };
    if (owner === undefined || resolve() === undefined) return undefined;
    const grant = this.#grants.get(name);
    return new Proxy({} as T, {
      get(_target, property) {
        if (typeof property === 'symbol' || property === 'then') return undefined;
        return (...args: unknown[]): unknown => {
          if (!open.value) throw new Error(`[erasure-pass] '${moduleId}' called '${name}.${property}' after what it was handed out for was done.`);
          const reads = grant?.reads?.includes(property) === true;
          if (!reads && grant?.erases?.includes(property) !== true) {
            throw new Error(`[erasure-pass] '${moduleId}' called '${name}.${property}', which '${owner}' does not grant in \`erasurePorts.grants\`.`);
          }
          if (!reads && customerAccountId === null) {
            throw new Error(`[erasure-pass] '${moduleId}' called '${name}.${property}' while it listed accounts: it erases, so it is called for one account.`);
          }
          const provider = resolve() as Record<string, (...a: unknown[]) => unknown> | undefined;
          if (provider === undefined) throw new Error(`[erasure-pass] the owner of '${name}' is no longer installed.`);
          const call = (): unknown => provider[property]!.apply(provider, args);
          // The owner's own code: nobody writes in a read, and in an erasure its tables count and the pass's do not.
          if (reads) return asReader(owner, call);
          return asWriter(owner, call, customerAccountId === null ? undefined : { moduleId, customerAccountId });
        };
      },
    });
  }

}

/** Off, and still installed: its tables are there and its data with them. */
function isOff(moduleId: string): boolean {
  const presence = effectiveState.presence(moduleId);
  if (presence === undefined || effectiveState.isPresent(moduleId)) return false;
  return presence.platformState === 'installed' || presence.platformState === 'disabled';
}
