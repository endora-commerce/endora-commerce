import { AsyncLocalStorage } from 'node:async_hooks';
import { isRaw } from '@mikro-orm/core';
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
 * one the bus makes for itself. The clients of the pool let through only what
 * was judged there, so a query sent another way — Kysely's, inside a
 * transaction or not — is refused.
 *
 * It stops mistakes and undeclared reach, not a hostile package: an installed
 * module runs in the server's process. It does not see rows a foreign key
 * deletes or empties in another table, nor what a database function does.
 */

/** Whose erasure an owner's method is called for. */
export interface ErasureCaller {
  /** The module whose pass it is. */
  readonly moduleId: string;
  /** The account being erased, which the platform has checked; `null` in `clearWaiting`, which belongs to none. */
  readonly customerAccountId: string | null;
}

interface Guarded {
  /** The module whose code is running. */
  readonly writer: string;
  readonly unit: Unit;
  /** A call granted for reading: nobody writes, whoever's code runs in it. */
  readonly readOnly?: true;
  /** Within a call granted for erasing: the pass that made it. */
  readonly caller?: ErasureCaller | undefined;
  /** The connection itself is at work: a judged statement, or a transaction's own begin and end. */
  readonly sending?: true;
}

/** One {@link runAsGuardedWriter}. */
interface Unit {
  /** Hears every refusal, also one the code swallowed. */
  readonly onRefusal: (refusal: ModuleWriteRefusedError) => void;
  /** The first refusal: from then on none of the unit's transactions commits. */
  refusal: ModuleWriteRefusedError | null;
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
    why = "a pass writes only its own module's tables",
  ) {
    super(`[erasure-pass] '${moduleId}' may not run ${verb} on "${table}": ${why}.`);
    this.name = 'ModuleWriteRefusedError';
  }
}

/** What the platform itself writes while a module's Command runs, and nothing else of its tables. */
const PLATFORM_WRITES: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  // The entry of the Command. The redaction of earlier ones is the platform's own work (`outsideGuard`).
  ['audit_log_entries', new Set(['insert'])],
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

// An escape string, a string, a quoted name, a comment, a dollar-quoted text: whichever begins first.
const LEXEME =
  /(?<![\w$])[eE]'(?:[^'\\]|\\[\s\S]|'')*'|'(?:[^']|'')*'|"(?:[^"]|"")*"|--[^\n]*|\/\*[\s\S]*?\*\/|(?<![\w$])\$((?:[a-z_]\w*)?)\$[\s\S]*?\$\1\$/gi;

/** `sql` without its comments and literals, so nothing in them reads as SQL or hides any. */
function skeleton(sql: string): string {
  return sql.replace(LEXEME, (lexeme) => {
    if (lexeme.startsWith('"')) return `"${lexeme.slice(1, -1).replace(/[^\w $.]/g, '_')}"`;
    return lexeme.startsWith('--') || lexeme.startsWith('/*') ? ' ' : '$1';
  });
}

/** Why `moduleId` may not send `statement`, or `null`. With `readOnly` it may write nothing at all. */
export function refusalFor(moduleId: string, statement: string, readOnly = false): ModuleWriteRefusedError | null {
  const sql = skeleton(statement);
  if (sql.split(';').filter((part) => part.trim() !== '').length > 1) {
    return new ModuleWriteRefusedError(moduleId, '(not readable)', 'more than one statement');
  }
  const unread = unaccountedStatement(sql);
  // The first word at most: the rest of a statement can hold a value.
  if (unread !== null) {
    return new ModuleWriteRefusedError(moduleId, '(not readable)', /^[a-z]+/i.exec(unread)?.[0].toLowerCase() ?? 'a statement');
  }
  const foreign = sqlWriteTargets(sql).find((target) => readOnly || !mayWrite(moduleId, target));
  if (foreign === undefined) return null;
  const table = foreign.table ?? foreign.index ?? '(dynamic SQL)';
  return readOnly
    ? new ModuleWriteRefusedError(moduleId, table, foreign.verb, 'the call was granted for reading')
    : new ModuleWriteRefusedError(moduleId, table, foreign.verb);
}

/** Run `work` as `moduleId`, judged. Once a statement in it was refused, no transaction of it commits. */
export function runAsGuardedWriter<T>(moduleId: string, onRefusal: Unit['onRefusal'], work: () => T): T {
  return storage.run({ writer: moduleId, unit: { onRefusal, refusal: null } }, work);
}

/** Within a guarded run, `work` is the code of `moduleId` and of nobody else: a marked port's owner, a hook's module. */
export function asWriter<T>(moduleId: string, work: () => T, caller?: ErasureCaller): T {
  const guarded = storage.getStore();
  return guarded === undefined ? work() : storage.run({ ...guarded, writer: moduleId, caller }, work);
}

/**
 * Within a method granted under `erasurePorts.grants.<port>.erases`: the pass
 * that called it. An owner takes the calling module from here and never from an
 * argument. `undefined` when the method was not called by a pass.
 */
export function erasureCaller(): ErasureCaller | undefined {
  return storage.getStore()?.caller;
}

/** Within a guarded run, `work` is a call of `moduleId` granted for reading: nothing it starts may write. */
export function asReader<T>(moduleId: string, work: () => T): T {
  const guarded = storage.getStore();
  return guarded === undefined ? work() : storage.run({ ...guarded, writer: moduleId, readOnly: true, caller: undefined }, work);
}

/**
 * `work` belongs to nobody's pass: another module's event subscriber, the platform's own work.
 * Started by a call granted for reading, it stays judged as that call.
 */
export function outsideGuard<T>(work: () => T): T {
  const guarded = storage.getStore();
  return guarded === undefined || guarded.readOnly === true ? work() : storage.run(undefined, work);
}

function refuseWrite({ unit }: Guarded, refusal: ModuleWriteRefusedError): never {
  unit.refusal ??= refusal;
  unit.onRefusal(refusal);
  throw refusal;
}

const INSTALLED = Symbol.for('endora.module-write-guard');

type Method = (...args: unknown[]) => unknown;
type Client = { query: Method; [INSTALLED]?: true };
type Pool = { readonly ended: boolean; on(event: 'acquire', listener: (client: Client) => void): unknown };
type Broadcaster = { dispatchEvent: Method };
type Formatting = NonNullable<Parameters<typeof statementText>[2]> & { quoteValue(value: unknown): string };

/** Every query passes the pool's client, whoever sends it. */
function guardClient(client: Client): void {
  if (client[INSTALLED] === true) return;
  client[INSTALLED] = true;
  const query = client.query;
  client.query = (...args: unknown[]): unknown => {
    const guarded = storage.getStore();
    if (guarded !== undefined && guarded.sending !== true) {
      const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: unknown } | undefined)?.text;
      const word = typeof text === 'string' ? /^\s*([a-z]+)/i.exec(text)?.[1]?.toLowerCase() : undefined;
      refuseWrite(guarded, new ModuleWriteRefusedError(guarded.writer, '(raw connection)', word ?? 'a statement'));
    }
    return query.apply(client, args);
  };
}

/** The ORM's own rendering with every value left out: what a user wrote is not SQL. */
function withoutValues(platform: Formatting | undefined): Formatting | undefined {
  if (platform === undefined) return undefined;
  const rendering = Object.create(platform, {
    quoteValue: {
      value: (value: unknown): string => {
        if (Array.isArray(value)) return value.length === 0 ? '$1' : value.map((item) => rendering.quoteValue(item)).join(', ');
        const fragment = isRaw(value) ? (value as unknown as { sql: string; params: readonly unknown[] }) : null;
        return fragment === null ? '$1' : rendering.formatQuery(fragment.sql, fragment.params);
      },
    },
  }) as Formatting;
  return rendering;
}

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
    /** `around` runs in a guarded run only, and never for what the connection does to serve it. */
    const wrap = (name: string, around: (original: Method, guarded: Guarded, args: unknown[]) => unknown): void => {
      const original = connection[name];
      if (typeof original !== 'function') return;
      connection[name] = (...args: unknown[]): unknown => {
        const guarded = storage.getStore();
        const call = (original as Method).bind(connection);
        return guarded === undefined || guarded.sending === true ? call(...args) : around(call, guarded, args);
      };
    };
    const send = <T>(guarded: Guarded, work: () => T): T => storage.run({ ...guarded, sending: true }, work);
    const asRaw = ({ writer }: Guarded, what: string): ModuleWriteRefusedError => new ModuleWriteRefusedError(writer, '(raw connection)', what);
    /** What subscribes to a transaction's events is not the connection. */
    const judged = (guarded: Guarded, broadcaster: unknown): unknown =>
      broadcaster === undefined
        ? undefined
        : { dispatchEvent: (...args: unknown[]) => storage.run(guarded, () => (broadcaster as Broadcaster).dispatchEvent(...args)) };

    // The pool exists once the connection does, and hands its clients out one use at a time.
    let pool: Pool | undefined;
    const nativeClient = typeof connection['getNativeClient'] === 'function' ? (connection['getNativeClient'] as Method).bind(connection) : undefined;
    const ensure = typeof connection['ensureConnection'] === 'function' ? (connection['ensureConnection'] as Method).bind(connection) : undefined;
    let connecting = false;
    if (ensure !== undefined) {
      connection['ensureConnection'] = async (): Promise<void> => {
        if (pool?.ended === false) return ensure() as Promise<void>;
        const guarded = storage.getStore();
        const work = async (): Promise<void> => {
          await ensure();
          // `getNativeClient` asks for the connection itself.
          if (connecting || nativeClient === undefined) return;
          connecting = true;
          try {
            pool = (await nativeClient()) as Pool;
            pool.on('acquire', guardClient);
          } finally {
            connecting = false;
          }
        };
        await (guarded === undefined ? work() : send(guarded, work));
      };
    }

    const platform = withoutValues((connection['getPlatform'] as (() => Formatting) | undefined)?.call(connection));
    wrap('execute', async (original, guarded, args) => {
      let refusal: ModuleWriteRefusedError | null;
      try {
        refusal = refusalFor(guarded.writer, statementText(args[0], args[1] as readonly unknown[] | undefined, platform), guarded.readOnly);
      } catch {
        refusal = new ModuleWriteRefusedError(guarded.writer, '(not readable)', 'a statement');
      }
      if (refusal !== null) refuseWrite(guarded, refusal);
      return send(guarded, () => original(...args));
    });
    wrap('begin', (original, guarded, [options, ...rest]) => {
      const given = (options ?? {}) as { eventBroadcaster?: unknown };
      return send(guarded, () => original({ ...given, eventBroadcaster: judged(guarded, given.eventBroadcaster) }, ...rest));
    });
    wrap('rollback', (original, guarded, [trx, broadcaster, ...rest]) => send(guarded, () => original(trx, judged(guarded, broadcaster), ...rest)));
    wrap('commit', async (original, guarded, [trx, broadcaster, ...rest]) => {
      if (guarded.unit.refusal !== null) {
        // Refused and swallowed is still refused. `em.commit()` does not roll back what fails to commit.
        await (connection['rollback'] as Method)(trx, broadcaster, ...rest);
        throw guarded.unit.refusal;
      }
      return send(guarded, () => original(trx, judged(guarded, broadcaster), ...rest));
    });
    // What reaches SQL past `execute`; the pool's clients refuse the rest.
    for (const name of ['getClient', 'getNativeClient', 'stream', 'executeDump', 'loadFile']) {
      wrap(name, (_original, guarded) => refuseWrite(guarded, asRaw(guarded, name)));
    }
  }
}
