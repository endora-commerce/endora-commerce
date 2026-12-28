import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  type CatalogBulkImportPort,
  type CatalogCategoryCommandPort,
} from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { lockCategoryTree } from '../../../../packages/modules/catalog/dist/backend/commands/category.commands.js';

/**
 * Issue #1999 (follow-up to #1997) — moves in the category tree are
 * serialised by one transaction-scoped advisory lock, so two concurrent moves,
 * A under B and B under A, cannot both pass the cycle check and commit a cycle.
 *
 * The first test holds the tree lock on a second connection and, inside that
 * open transaction, moves B under A — standing for the first move, past its
 * check and not yet committed. The port's move of A under B must wait for it,
 * then walk the committed tree and be refused `409 CATEGORY_MOVE_CYCLE`.
 * Without the lock the port's move reads the tree before B moved, commits, and
 * the two writes leave a cycle.
 *
 * The lock key is the one `commands/category.commands.ts` takes.
 */

const TREE_LOCK_KEY = 'catalog.category-tree';
const LOCK_SQL = 'select pg_advisory_xact_lock(hashtextextended(?, 0))';

describe('category tree moves are serialised (#1999)', () => {
  let h: BackendServerHandle;
  let port: CatalogCategoryCommandPort;
  const stamp = randomUUID().replace(/-/g, '').slice(0, 8);
  let seq = 0;
  const asWorker = <T>(fn: () => Promise<T>): Promise<T> => withSystemScope('test: category tree lock', fn);

  beforeAll(async () => {
    h = await setupBackendServer();
    port = h.container.resolve<CatalogCategoryCommandPort>('catalogCategoryCommandPort');
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function root(): Promise<{ id: string; slug: string }> {
    const slug = `tree-lock-${stamp}-${seq++}`;
    const created = await asWorker(() => port.create({ name: { en: slug }, slug }));
    return { id: created.id, slug };
  }

  async function parentOf(id: string): Promise<string | null> {
    const rows = await h
      .em()
      .fork()
      .getConnection()
      .execute<Array<{ parent: string | null }>>('select parent_category_id as parent from categories where id = ?', [id]);
    return rows[0]!.parent;
  }

  /** Sessions in this database waiting for the tree lock. */
  async function waitingForTreeLock(): Promise<number> {
    const rows = await h
      .em()
      .fork()
      .getConnection()
      .execute<Array<{ n: number }>>(
        `select count(*)::int as n from pg_locks l
          where l.locktype = 'advisory' and not l.granted and l.objsubid = 1
            and l.database = (select oid from pg_database where datname = current_database())
            and ((l.classid::bigint << 32) | l.objid::bigint) = hashtextextended(?, 0)`,
        [TREE_LOCK_KEY],
      );
    return rows[0]!.n;
  }

  /**
   * Polls until a session waits for the tree lock or `pending` settles,
   * whichever comes first, and answers whether one waited.
   */
  async function waitsForLock(pending: Promise<unknown>): Promise<boolean> {
    let settled = false;
    void pending.then(
      () => (settled = true),
      () => (settled = true),
    );
    for (let i = 0; i < 100 && !settled; i += 1) {
      if ((await waitingForTreeLock()) > 0) return true;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return false;
  }

  /** A second connection with the tree lock held in an open transaction. */
  async function holdTreeLock(): Promise<EntityManager> {
    const holder = h.em().fork();
    await holder.begin();
    await holder.execute(LOCK_SQL, [TREE_LOCK_KEY]);
    return holder;
  }

  async function settle<T>(promise: Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
    try {
      return { ok: true, value: await promise };
    } catch (error) {
      return { ok: false, error };
    }
  }

  it('a move waits for a concurrent move and is then refused 409 CATEGORY_MOVE_CYCLE; no cycle is committed', async () => {
    const [a, b] = [await root(), await root()];

    // The first move, B under A: past its check, written, not yet committed.
    const holder = await holdTreeLock();
    let pending: Promise<unknown> | undefined;
    try {
      await holder.execute('update categories set parent_category_id = ? where id = ?', [a.id, b.id]);

      // The second move, A under B, from the port on its own connection.
      pending = asWorker(() => port.move(a.id, { parentId: b.id }));
      expect(await waitsForLock(pending), 'the second move did not wait for the tree lock').toBe(true);
      await holder.commit();
    } catch (error) {
      await holder.rollback().catch(() => undefined);
      throw error;
    }

    const outcome = await settle(pending!);
    expect(outcome.ok).toBe(false);
    expect(outcome.ok ? null : outcome.error).toMatchObject({ statusCode: 409, code: ERROR_CODES.CATEGORY_MOVE_CYCLE });
    expect(await parentOf(b.id)).toBe(a.id);
    expect(await parentOf(a.id)).toBeNull();
  });

  it('two concurrent port moves, A under B and B under A: one commits, the other is refused', async () => {
    for (let round = 0; round < 5; round += 1) {
      const [a, b] = [await root(), await root()];
      const outcomes = await Promise.all([
        settle(asWorker(() => port.move(a.id, { parentId: b.id }))),
        settle(asWorker(() => port.move(b.id, { parentId: a.id }))),
      ]);
      expect(outcomes.filter((o) => o.ok), `round ${round}`).toHaveLength(1);
      const refused = outcomes.find((o) => !o.ok) as { ok: false; error: unknown };
      expect(refused.error).toMatchObject({ statusCode: 409, code: ERROR_CODES.CATEGORY_MOVE_CYCLE });
      const parents = [await parentOf(a.id), await parentOf(b.id)];
      expect(parents.filter((p) => p === null), `round ${round}: a cycle was committed`).toHaveLength(1);
    }
  });

  it('a categories import that re-parents an existing category waits for the tree lock too', async () => {
    const [a, b] = [await root(), await root()];
    const imports = (h.container.cradle as unknown as { catalogBulkImportPort: CatalogBulkImportPort }).catalogBulkImportPort;

    const holder = await holdTreeLock();
    let pending: Promise<unknown> | undefined;
    try {
      pending = asWorker(() => imports.importCategories([{ slug: b.slug, parentSlug: a.slug }]));
      expect(await waitsForLock(pending), 'the import did not wait for the tree lock').toBe(true);
      await holder.commit();
    } catch (error) {
      await holder.rollback().catch(() => undefined);
      throw error;
    }

    const outcome = await settle(pending!);
    expect(outcome.ok).toBe(true);
    expect(await parentOf(b.id)).toBe(a.id);
  });

  // Issue #2811 — the wait had no bound, so a move hung for as long as a categories file ran.
  it('a wait that runs out is refused, 409 CATEGORY_TREE_BUSY', async () => {
    const holder = await holdTreeLock();
    try {
      const outcome = await settle(h.em().fork().transactional((em) => lockCategoryTree(em, undefined, '200ms')));
      expect(outcome.ok ? null : outcome.error).toMatchObject({ statusCode: 409, code: ERROR_CODES.CATEGORY_TREE_BUSY });
    } finally {
      await holder.rollback();
    }
  });

  it('the bound ends with the tree lock: later locks of the transaction keep its own lock_timeout', async () => {
    await h.em().fork().transactional(async (em) => {
      await em.execute(`set local lock_timeout = '7s'`);
      await lockCategoryTree(em);
      expect(await em.execute(`select current_setting('lock_timeout') as "value"`)).toEqual([{ value: '7s' }]);
    });
  });
});
