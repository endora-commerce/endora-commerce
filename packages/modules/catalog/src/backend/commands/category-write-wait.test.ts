import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { Command, CommandContext } from '@endora-commerce/platform/commands';
import { boundedCategoryCommand, resumeCategoryWriteWait } from '../services/category-write-wait.js';
import * as categoryCommands from './category.commands.js';

/**
 * Issue #2949 — every Command of the Category aggregate bounds its lock waits, puts the
 * transaction's own `lock_timeout` back, and names only its own bound. The waits themselves are
 * `[PG]`: `backend/test/integration/catalog/category-write-wait.test.ts`.
 */

const actor: CommandContext['actor'] = { actorAdminUserId: null, impersonatedCustomerAccountId: null, kind: 'system' };
const ID = '00000000-0000-4000-8000-0000000c0001';

/** A transaction that records its `lock_timeout` changes and flushes, in order. */
function transaction(own = '0') {
  let value = own;
  const log: string[] = [];
  const em = {
    execute: vi.fn(async (sql: string, params: unknown[] = []) => {
      if (sql.includes('current_setting')) return [{ value }];
      if (sql.includes('set_config')) {
        value = params[0] as string;
        log.push(value);
      }
      return [];
    }),
    flush: vi.fn(async () => {
      log.push('flush');
    }),
  } as unknown as EntityManager;
  return { em, ctx: { em, actor } as CommandContext, log, now: () => value };
}

const command = (run: Command<string>['run']): Command<string> => ({ action: 'category.probe', objectType: 'category', objectId: ID, run });
const pgError = (code: string, routine: string) => Object.assign(new Error(code), { code, routine });

/** One call of every factory. A factory with no row here fails the test below, by name. */
const FACTORIES: Record<string, () => Command<unknown>> = {
  makeCreateCategoryCommand: () => categoryCommands.makeCreateCategoryCommand({} as never, {} as never) as Command<unknown>,
  makeUpdateCategoryCommand: () => categoryCommands.makeUpdateCategoryCommand({} as never, { categoryId: ID, patch: {} }) as Command<unknown>,
  makeSetCategoryUrlKeysCommand: () => categoryCommands.makeSetCategoryUrlKeysCommand({}, { categoryId: ID, writes: [] }) as Command<unknown>,
  makeDeleteCategoryCommand: () => categoryCommands.makeDeleteCategoryCommand({ categoryId: ID }) as Command<unknown>,
  makeDisableFormerSpellingCommand: () =>
    categoryCommands.makeDisableFormerSpellingCommand({ categoryId: ID, renameId: ID }) as Command<unknown>,
  makeUndoDisableFormerSpellingCommand: () =>
    categoryCommands.makeUndoDisableFormerSpellingCommand({ categoryId: ID, renameId: ID }) as Command<unknown>,
  makeSetCategoryContentCommand: () => categoryCommands.makeSetCategoryContentCommand({} as never, { categoryId: ID, content: {} as never }) as Command<unknown>,
  makeSetCategoryInventoryThresholdsCommand: () =>
    categoryCommands.makeSetCategoryInventoryThresholdsCommand({ categoryId: ID, patch: {} }) as Command<unknown>,
};

describe('every Category Command bounds its waits', () => {
  it('lists every factory of category.commands.ts', () => {
    const exported = Object.keys(categoryCommands).filter((name) => /^make.*Command$/.test(name));
    expect(Object.keys(FACTORIES).sort()).toEqual(exported.sort());
  });

  it.each(Object.keys(FACTORIES))('%s sets the bound before it reads anything', async (name) => {
    const statements: string[] = [];
    const stop = new Error('the first read');
    const em = new Proxy({} as EntityManager, {
      get: (_target, method) => async (sql: unknown, params?: unknown[]) => {
        if (method !== 'execute' || !String(sql).includes('lock_timeout')) throw stop;
        statements.push(params ? String(params[0]) : 'read');
        return [{ value: '0' }];
      },
    });
    await expect(FACTORIES[name]!().run({ em, actor })).rejects.toBeDefined();
    expect(statements).toEqual(['read', '30s']);
  });
});

describe('boundedCategoryCommand', () => {
  it("flushes inside the bound, then puts the caller's own value back", async () => {
    const tx = transaction('7s');
    await boundedCategoryCommand(command(async () => ({ result: 'done' }))).run(tx.ctx);
    expect(tx.log).toEqual(['30s', 'flush', '7s']);
  });

  it('a Command inside a bounded one keeps its bound, and the caller gets its value back once both are done', async () => {
    const tx = transaction('7s');
    const inner = boundedCategoryCommand(command(async () => ({ result: 'inner' })));
    await boundedCategoryCommand(command(async (ctx) => inner.run(ctx)), '2s').run(tx.ctx);
    expect(tx.log).toEqual(['2s', '2s', 'flush', '2s', 'flush', '7s']);
  });

  it('after a shorter wait of its own a Command goes back to its bound; outside one nothing changes', async () => {
    const tx = transaction('7s');
    await resumeCategoryWriteWait(tx.em);
    expect(tx.log).toEqual([]);
    await boundedCategoryCommand(
      command(async ({ em }) => {
        await em.execute(`select set_config('lock_timeout', ?, true)`, ['5s']);
        await resumeCategoryWriteWait(em);
        expect(tx.now()).toBe('30s');
        return { result: 'done' };
      }),
    ).run(tx.ctx);
    await resumeCategoryWriteWait(tx.em);
    expect(tx.now()).toBe('7s');
  });

  it('a wait that ran out is 409 CATEGORY_TREE_BUSY, also when the flush waited', async () => {
    const timedOut = pgError('55P03', 'ProcessInterrupts');
    const busy = { statusCode: 409, code: ERROR_CODES.CATEGORY_TREE_BUSY };
    await expect(boundedCategoryCommand(command(() => Promise.reject(timedOut))).run(transaction().ctx)).rejects.toMatchObject(busy);
    await expect(
      boundedCategoryCommand(command(() => Promise.reject(Object.assign(new Error('wrapped'), { cause: timedOut })))).run(transaction().ctx),
    ).rejects.toMatchObject(busy);
    const tx = transaction();
    vi.mocked(tx.em.flush).mockRejectedValue(timedOut);
    await expect(boundedCategoryCommand(command(async () => ({ result: 'done' }))).run(tx.ctx)).rejects.toMatchObject(busy);
  });

  it.each([
    ['a nowait that found the row held', pgError('55P03', 'heap_lock_tuple')],
    ['a deadlock', pgError('40P01', 'DeadLockReport')],
    ['a shorter wait with a code of its own', new HttpError(409, ERROR_CODES.CATEGORY_URL_KEY_WRITE_CONTENDED, 'contended')],
  ])('%s keeps its own error', async (_name, error) => {
    await expect(boundedCategoryCommand(command(() => Promise.reject(error))).run(transaction().ctx)).rejects.toBe(error);
  });

  it('a refusal leaves the caller its own value too', async () => {
    const tx = transaction('7s');
    const refusal = new HttpError(404, ERROR_CODES.NOT_FOUND, 'Category not found.');
    await expect(boundedCategoryCommand(command(() => Promise.reject(refusal))).run(tx.ctx)).rejects.toBe(refusal);
    expect(tx.now()).toBe('7s');
  });
});
