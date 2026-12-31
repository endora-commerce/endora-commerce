import { AsyncLocalStorage } from 'node:async_hooks';
import { activeEntityExtensionContext } from '../kernel/entity-extensions/context.js';
import { activeSchemaExtensions } from '../kernel/schema-extensions/registry.js';
import { declaredColumnsByHost, statementText } from './foreign-schema-guard.js';
import { sqlWriteTargets, unaccountedStatement, type SqlWriteTarget } from './sql-statement-targets.js';

/**
 * Holds the writes of an erasure pass to the tables of the module that makes
 * them (issue #3915, Constitution XVII).
 *
 * The statement classifier is the one the migrations of installed packages are
 * judged with (`foreign-schema-guard.ts`), and who owns a table is what the ORM
 * recorded at discovery. The judgement sits at the database connection, so it
 * holds whichever entity manager a statement came through: a Command runs on
 * one the bus makes for itself.
 *
 * It stops mistakes and undeclared reach, not a hostile package: an installed
 * module runs in the server's process. It does not see rows a foreign key
 * deletes or empties in another table, nor what a database function does.
 */

interface Guarded {
  /** The module whose code is running. */
  readonly writer: string;
  /** Hears every refusal, also one the code swallowed. */
  readonly onRefusal: (refusal: ModuleWriteRefusedError) => void;
}

/**
 * Follows the work, not the clock: what a pass started and did not await stays
 * judged as its module after the run ended.
 */
const storage = new AsyncLocalStorage<Guarded | undefined>();

/** `foreign-table-write`: names the module and the table, never the statement, which holds values. */
export class ModuleWriteRefusedError extends Error {
  readonly code = 'foreign-table-write';

  constructor(
    readonly moduleId: string,
    readonly table: string,
    readonly verb: string,
  ) {
    super(`[erasure-pass] '${moduleId}' may not run ${verb} on "${table}": a pass writes only its own module's tables.`);
    this.name = 'ModuleWriteRefusedError';
  }
}

/** What the platform itself writes while a module's Command runs, and nothing else of its tables. */
const PLATFORM_WRITES: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  // The entry of the Command, and the redaction of earlier entries.
  ['audit_log_entries', new Set(['insert', 'update'])],
  ['command_outbox', new Set(['insert'])],
]);

const ROW_VERBS = new Set(['insert', 'update', 'delete', 'truncate', 'merge']);

function mayWrite(moduleId: string, target: SqlWriteTarget): boolean {
  if (target.table === null || !ROW_VERBS.has(target.verb)) return false;
  if (activeEntityExtensionContext().tables?.get(target.table)?.moduleId === moduleId) return true;
  if (PLATFORM_WRITES.get(target.table)?.has(target.verb) === true) return true;
  if (target.verb !== 'update' || !target.setColumns?.length) return false;
  const declared = declaredColumnsByHost(
    activeSchemaExtensions().filter((declaration) => declaration.module === moduleId),
  ).get(target.table);
  return declared !== undefined && target.setColumns.every((column) => declared.has(column));
}

/** Why `moduleId` may not send `sql`, or `null`. */
export function refusalFor(moduleId: string, sql: string): ModuleWriteRefusedError | null {
  const unread = unaccountedStatement(sql);
  // The first word at most: the rest of a statement can hold a value.
  if (unread !== null) {
    return new ModuleWriteRefusedError(moduleId, '(not readable)', /^[a-z]+/i.exec(unread)?.[0].toLowerCase() ?? 'a statement');
  }
  const foreign = sqlWriteTargets(sql).find((target) => !mayWrite(moduleId, target));
  return foreign === undefined ? null : new ModuleWriteRefusedError(moduleId, foreign.table ?? foreign.index ?? '(dynamic SQL)', foreign.verb);
}

/** Run `work` as `moduleId`, judged. */
export function runAsGuardedWriter<T>(moduleId: string, onRefusal: Guarded['onRefusal'], work: () => T): T {
  return storage.run({ writer: moduleId, onRefusal }, work);
}

/** Within a guarded run, `work` is the code of `moduleId` and of nobody else: a marked port's owner, a hook's module. */
export function asWriter<T>(moduleId: string, work: () => T): T {
  const guarded = storage.getStore();
  return guarded === undefined ? work() : storage.run({ ...guarded, writer: moduleId }, work);
}

/** `work` belongs to nobody's pass: another module's event subscriber, the platform's own follow-up. */
export function outsideGuard<T>(work: () => T): T {
  return storage.getStore() === undefined ? work() : storage.run(undefined, work);
}

const INSTALLED = Symbol.for('endora.module-write-guard');

type Method = (...args: unknown[]) => unknown;

/**
 * Judge what `orm`'s connections send inside a guarded run. Outside one
 * a statement costs one look at the async context.
 */
export function installModuleWriteGuard(orm: { readonly em: { getDriver(): unknown } }): void {
  const driver = orm.em?.getDriver?.() as { getConnection?: (type?: 'read' | 'write') => unknown } | undefined;
  if (typeof driver?.getConnection !== 'function') return;
  for (const type of ['write', 'read'] as const) {
    const connection = driver.getConnection(type) as (Record<string, unknown> & { [INSTALLED]?: true }) | undefined;
    if (connection === undefined || connection[INSTALLED] === true) continue;
    connection[INSTALLED] = true;
    const wrap = (name: string, around: (original: Method, guarded: Guarded, args: unknown[]) => unknown): void => {
      const original = connection[name];
      if (typeof original !== 'function') return;
      connection[name] = (...args: unknown[]): unknown => {
        const guarded = storage.getStore();
        const call = (original as Method).bind(connection);
        return guarded === undefined ? call(...args) : around(call, guarded, args);
      };
    };
    const refuse = ({ writer, onRefusal }: Guarded, refusal: ModuleWriteRefusedError | null = null, what = ''): never => {
      const error = refusal ?? new ModuleWriteRefusedError(writer, '(raw connection)', what);
      onRefusal(error);
      throw error;
    };
    const platform = (connection['getPlatform'] as (() => Parameters<typeof statementText>[2]) | undefined)?.call(connection);
    wrap('execute', async (original, guarded, args) => {
      let refusal: ModuleWriteRefusedError | null;
      try {
        refusal = refusalFor(guarded.writer, statementText(args[0], args[1] as readonly unknown[] | undefined, platform));
      } catch {
        refusal = new ModuleWriteRefusedError(guarded.writer, '(not readable)', 'a statement');
      }
      if (refusal !== null) refuse(guarded, refusal);
      return original(...args);
    });
    // Opening a transaction and connecting use the client themselves.
    for (const name of ['begin', 'ensureConnection']) {
      wrap(name, (original, _guarded, args) => outsideGuard(() => original(...args)));
    }
    // What reaches SQL past `execute`.
    for (const name of ['getClient', 'getNativeClient', 'stream', 'executeDump', 'loadFile']) {
      wrap(name, (_original, guarded) => refuse(guarded, null, name));
    }
  }
}
