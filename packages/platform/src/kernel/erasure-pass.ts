import { randomUUID } from 'node:crypto';
import type { ModuleManifest } from '@endora-commerce/contracts';
import type { Redis } from 'ioredis';
import type { KernelContainer } from './container.js';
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
 * `specs/conventions/module-activation.md` holds the rules a pass follows.
 */

/** What a run is given, for as long as it lasts. */
export interface ErasurePassRun {
  readonly now: Date;
  /**
   * A port the pass named in {@link ErasurePass.ports}, also while its owner is
   * off. `undefined` when the owner is not installed: leave that part for a
   * later run. Methods only, and only until the run ends.
   */
  port<T extends object>(name: string): T | undefined;
  /**
   * Erase one account. A failure is logged with the account's id and the run
   * goes on to the next account; the platform logs once at the end how many
   * failed. Answers whether it succeeded.
   */
  account(customerAccountId: string, erase: () => Promise<unknown>): Promise<boolean>;
}

export interface ErasurePass {
  /** Unique within the module. */
  readonly id: string;
  /** Why the run reads across Organizations; the audit record of its system scope carries it. */
  readonly scopeReason: string;
  /**
   * The ports of other modules the run needs also while their owner is off.
   * Each must be named in, or owned by a module of, this module's manifest
   * dependencies, and its methods must change nothing but their owner's data.
   */
  readonly ports?: readonly string[];
  /** Whether {@link run} could find anything — yes or no, asked outside any scope. */
  hasWork(now: Date): Promise<boolean>;
  /**
   * Erase what belongs to anonymised accounts, and only that: a retention
   * period is not applied while the module is off. In the system scope.
   */
  run(run: ErasurePassRun): Promise<unknown>;
}

/**
 * `absent`: the module is off, so its own clock did nothing. `busy`: another
 * process is running the pass. `failed`: logged; the next run is the retry.
 */
export type ErasurePassOutcome = 'absent' | 'idle' | 'busy' | 'done' | 'failed';

/** What `ctx.erasurePass` answers: the pass, for the module's own clock. */
export interface ErasurePassHandle {
  /** Run the pass if the module is on, it has work and nobody else is running it. */
  runOnce(now?: Date): Promise<ErasurePassOutcome>;
}

/** What a manifest says that a pass is judged by. */
export interface ErasurePassDeclaration {
  readonly moduleId: string;
  readonly keepsPersonalDataWhileOff: boolean;
  /** The modules whose ports it may name. */
  readonly dependencies: readonly string[];
  /** The single names it declares of other modules. */
  readonly names: readonly string[];
}

/** What the composer judges the passes against, from the manifests the root resolved. */
export function erasurePassDeclarationsFrom(manifests: readonly ModuleManifest[]): readonly ErasurePassDeclaration[] {
  return manifests.map((manifest) => ({
    moduleId: manifest.id,
    keepsPersonalDataWhileOff:
      manifest.activation !== undefined &&
      'keepsPersonalDataWhileOff' in manifest.activation &&
      manifest.activation.keepsPersonalDataWhileOff === true,
    dependencies: manifest.dependencies ?? [],
    names: [
      ...(manifest.acknowledgedDependencies ?? []).map((edge) => edge.port),
      ...(manifest.nonBindingDependencies ?? []).map((edge) => edge.name),
    ],
  }));
}

export class ErasurePassCompositionError extends Error {
  constructor(
    readonly moduleId: string,
    readonly passId: string,
    why: string,
  ) {
    super(`[erasure-pass] module '${moduleId}', pass '${passId}': ${why}`);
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
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class ErasurePassRegistry {
  readonly #container: KernelContainer;
  readonly #passes: Registered[] = [];
  #lock: ErasurePassLock | undefined;
  #ownerOf: (name: string) => string | undefined = () => undefined;
  #sealed = false;

  constructor(options: ErasurePassRegistryOptions) {
    this.#container = options.container;
    this.#lock = options.lock;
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
    };
  }

  /**
   * Judge every pass against the manifests, once every module has registered.
   * Without `declarations` — a composition built by hand — nothing is judged.
   */
  seal(input: {
    readonly declarations?: readonly ErasurePassDeclaration[] | undefined;
    readonly ownerOf: (name: string) => string | undefined;
  }): void {
    this.#sealed = true;
    this.#ownerOf = input.ownerOf;
    if (input.declarations === undefined) return;
    const byModule = new Map(input.declarations.map((declaration) => [declaration.moduleId, declaration]));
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
        if (declared.names.includes(name)) continue;
        const owner = input.ownerOf(name);
        if (owner !== undefined && (owner === moduleId || declared.dependencies.includes(owner))) continue;
        throw new ErasurePassCompositionError(
          moduleId,
          pass.id,
          `it names the port '${name}'${owner === undefined ? '' : ` of '${owner}'`}, which the manifest does not declare in \`dependencies\`, \`acknowledgedDependencies\` or \`nonBindingDependencies\`.`,
        );
      }
    }
  }

  /** The modules that registered a pass, each once. */
  moduleIds(): readonly string[] {
    return [...new Set(this.#passes.map((entry) => entry.moduleId))];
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

  async #run(entry: Registered, now: Date): Promise<ErasurePassOutcome> {
    const { moduleId, pass, log } = entry;
    let hasWork = true;
    try {
      hasWork = await pass.hasWork(now);
    } catch (error) {
      rethrowIfModuleDisabled(error);
      // A question that cannot be answered counts as yes.
    }
    if (!hasWork) return 'idle';

    const open = { value: true };
    let failed = 0;
    let release: (() => Promise<void>) | null = null;
    try {
      release = await this.#lockOf().acquire(`b2b:erasure-pass:${moduleId}:${pass.id}`);
      if (release === null) return 'busy';
      await enterSystemScope(
        pass.scopeReason,
        () =>
          pass.run({
            now,
            port: <T extends object>(name: string) => this.#portFor<T>(entry, name, open),
            account: async (customerAccountId, erase) => {
              try {
                await erase();
                return true;
              } catch (error) {
                rethrowIfModuleDisabled(error);
                failed += 1;
                log.warn(
                  { pass: pass.id, customerAccountId, error: messageOf(error) },
                  'erasure: an account failed; the run goes on and the next one retries it',
                );
                return false;
              }
            },
          }),
        { container: this.#container },
      );
      if (failed > 0) {
        log.warn({ pass: pass.id, failed }, 'erasure: the run ended with accounts that failed; the next one retries them');
      }
      return 'done';
    } catch (error) {
      rethrowIfModuleDisabled(error);
      this.#logFailure(entry, error);
      return 'failed';
    } finally {
      open.value = false;
      await release?.();
    }
  }

  #logFailure({ pass, log }: Registered, error: unknown): void {
    log.warn({ pass: pass.id, error: messageOf(error) }, 'erasure: the run failed; the next one retries');
  }

  #lockOf(): ErasurePassLock {
    this.#lock ??= this.#container.hasRegistration('redis')
      ? redisErasurePassLock(this.#container.cradle['redis'] as Redis)
      : inProcessErasurePassLock();
    return this.#lock;
  }

  /** The one place a port of a module that is off is handed out. */
  #portFor<T extends object>({ moduleId, pass }: Registered, name: string, open: { readonly value: boolean }): T | undefined {
    if (!(pass.ports ?? []).includes(name)) {
      throw new Error(`[erasure-pass] '${moduleId}' asked for the port '${name}', which its pass '${pass.id}' does not name in \`ports\`.`);
    }
    const ungated = ungatedNameFor(name);
    const resolve = (): object | undefined => {
      const owner = this.#ownerOf(name);
      // While the owner is on, its port is the ordinary one, with every
      // decoration a deployment put on it.
      if (owner === undefined || effectiveState.isPresent(owner)) {
        return this.#container.hasRegistration(name) ? (this.#container.cradle[name] as object) : undefined;
      }
      return isOff(owner) ? (this.#container.cradle[ungated] as object) : undefined;
    };
    if (resolve() === undefined) return undefined;
    return new Proxy({} as T, {
      get: (_target, property) => {
        if (typeof property === 'symbol' || property === 'then') return undefined;
        return (...args: unknown[]): unknown => {
          if (!open.value) throw new Error(`[erasure-pass] '${moduleId}' called '${name}.${property}' after its run ended.`);
          const provider = resolve() as Record<string, (...a: unknown[]) => unknown> | undefined;
          if (provider === undefined) throw new Error(`[erasure-pass] the owner of '${name}' is no longer installed.`);
          return provider[property]!.apply(provider, args);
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
