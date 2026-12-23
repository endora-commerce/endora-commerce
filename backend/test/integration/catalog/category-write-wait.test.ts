import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { CommandBus } from '../../../src/commands/index.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { CategoryUrlKeyService } from '../../../../packages/modules/catalog/dist/backend/services/category-url-key.service.js';
import { boundedCategoryCommand } from '../../../../packages/modules/catalog/dist/backend/services/category-write-wait.js';
import {
  makeCreateCategoryCommand,
  makeDeleteCategoryCommand,
  makeSetCategoryInventoryThresholdsCommand,
  makeUpdateCategoryCommand,
} from '../../../../packages/modules/catalog/dist/backend/commands/category.commands.js';

/**
 * Issue #2949 — a category write waited without limit for a row a categories file holds until its
 * transaction ends. Every category Command now waits at most 30 s and is then refused
 * `409 CATEGORY_TREE_BUSY` as a whole.
 *
 * Another transaction really holds the row while the Commands run through the Command Bus. The
 * Commands are wrapped once more with a bound of 300 ms, which the bound inside keeps, so the
 * refusal comes without a 30 s wait. The search index hears of a category write only through the
 * events watched here, so no event also means no search job.
 */
const EVENTS = ['category.created.v1', 'category.updated.v1', 'category.deleted.v1', 'category.url_keys.updated.v1'] as const;

describe('a category write waits a bounded time for a held row (#2949)', () => {
  let h: BackendServerHandle;
  let bus: CommandBus;
  const p = `t2949${randomUUID().replace(/-/g, '').slice(0, 8)}`;
  const categoryId = randomUUID();
  const newId = randomUUID();
  const heard: string[] = [];
  const unsubscribe: Array<() => void> = [];
  const linkableAssets = () => {
    throw new Error('not reached');
  };
  const writer = new CategoryUrlKeyService({ keyLockTimeout: '200ms' });

  const sql = <T = unknown>(statement: string, params: unknown[] = []): Promise<T[]> =>
    h.orm.em.fork().getConnection().execute<T[]>(statement, params);
  const scoped = <T>(work: () => Promise<T>): Promise<T> => withSystemScope('issue 2949 test — a bounded category write', work);
  const short = <T>(command: Command<T>): Command<unknown> => boundedCategoryCommand(command as Command<unknown>, '300ms');
  const update = (patch: Record<string, unknown>) =>
    makeUpdateCategoryCommand({ linkableAssets, urlKeys: writer }, { categoryId, patch }) as Command<unknown>;

  beforeAll(async () => {
    h = await setupBackendServer();
    bus = new CommandBus(h.orm, h.auditLogService, h.eventBus);
    for (const name of EVENTS) unsubscribe.push(h.eventBus.on(name as never, () => void heard.push(name)));
    await sql(
      `insert into "categories" ("id", "name", "slug", "sort_order", "is_active", "custom_field_values", "created_at", "updated_at")
       values (?, '{"en-US":"T2949"}'::jsonb, ?, 0, true, '{}'::jsonb, now(), now())`,
      [categoryId, `${p}-stored`],
    );
  }, 120_000);

  afterAll(async () => {
    for (const off of unsubscribe) off();
    await sql(`delete from "categories" where "id" = ?`, [newId]);
    await sql(`delete from "categories" where "id" = ?`, [categoryId]);
    await teardownBackendServer(h);
  });

  beforeEach(() => {
    heard.length = 0;
  });

  /** Runs `work` while another transaction holds the category's row; answers its result or error. */
  const whileHeld = (work: () => Promise<unknown>): Promise<unknown> =>
    h.orm.em.fork().transactional(async (holder) => {
      await holder.execute(`select 1 from "categories" where "id" = ? for update`, [categoryId]);
      return scoped(work).then(
        (result) => result,
        (error: unknown) => error,
      );
    });

  const row = () => sql(`select * from "categories" where "id" = ?`, [categoryId]);
  const audited = () => sql(`select 1 from "audit_log_entries" where "object_id" in (?, ?)`, [categoryId, newId]);

  it.each<[string, () => Command<unknown>]>([
    ['an edit of a field', () => update({ sortOrder: 7 })],
    ['the inventory thresholds', () => makeSetCategoryInventoryThresholdsCommand({ categoryId, patch: { high: 5 } }) as Command<unknown>],
    [
      'a new category under a held parent',
      () =>
        makeCreateCategoryCommand(
          { mergeCustomFields: async (current: Record<string, unknown>) => current, urlKeys: writer } as never,
          { id: newId, name: { 'en-US': 'T2949 child' }, slug: `${p}-child`, parentCategoryId: categoryId } as never,
        ) as Command<unknown>,
    ],
  ])('%s: 409 CATEGORY_TREE_BUSY; no write, no audit entry, no event', async (_name, command) => {
    const before = { row: await row(), audited: (await audited()).length };
    expect(await whileHeld(() => bus.run(short(command())))).toMatchObject({ statusCode: 409, code: ERROR_CODES.CATEGORY_TREE_BUSY });
    expect(await row()).toEqual(before.row);
    expect((await audited()).length).toBe(before.audited);
    expect(await sql(`select 1 from "categories" where "slug" = ?`, [`${p}-child`])).toEqual([]);
    expect(heard).toEqual([]);
  });

  it('a delete and a key write that meet the held row keep the code of their own shorter wait', async () => {
    const contended = { statusCode: 409, code: ERROR_CODES.CATEGORY_URL_KEY_WRITE_CONTENDED };
    expect(await whileHeld(() => bus.run(makeDeleteCategoryCommand({ categoryId }, { urlKeys: writer }) as Command<unknown>))).toMatchObject(contended);
    expect(await whileHeld(() => bus.run(update({ slug: `${p}-other` })))).toMatchObject(contended);
    expect(heard).toEqual([]);
  });

  it('a nowait that finds the row held is not taken for the bound', async () => {
    const nowait: Command<unknown> = {
      action: 'category.update',
      objectType: 'category',
      objectId: categoryId,
      run: async ({ em }) => ({ result: await em.execute(`select 1 from "categories" where "id" = ? for update nowait`, [categoryId]) }),
    };
    const error = await whileHeld(() => bus.run(short(nowait)));
    expect(error).toMatchObject({ code: '55P03' });
  });

  it("inside another Command, with a key write among them, the caller's own lock_timeout is back afterwards", async () => {
    const lockTimeout = async (em: EntityManager): Promise<string> =>
      (await em.execute<Array<{ value: string }>>(`select current_setting('lock_timeout') as "value"`))[0]!.value;
    const seen: string[] = [];
    const parent: Command<unknown> = {
      action: 'category.update',
      objectType: 'category',
      objectId: categoryId,
      run: async ({ em, run }) => {
        await em.execute(`set local lock_timeout = '7s'`);
        for (const child of [update({ sortOrder: 3 }), update({ slug: `${p}-renamed` })]) {
          await run!(child);
          seen.push(await lockTimeout(em));
        }
        return { result: null, skipAudit: true };
      },
    };
    await scoped(() => bus.run(parent));
    expect(seen).toEqual(['7s', '7s']);
    expect(await row()).toMatchObject([{ sort_order: 3, slug: `${p}-renamed` }]);
  });

  it('once the row is free the same write goes through', async () => {
    await scoped(() => bus.run(short(update({ sortOrder: 7 }))));
    expect(await row()).toMatchObject([{ sort_order: 7 }]);
    expect(heard).toEqual(['category.updated.v1']);
  });
});
