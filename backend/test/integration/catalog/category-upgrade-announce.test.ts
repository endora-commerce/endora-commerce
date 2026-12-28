import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { categoryUrlKeysUpdatedEventSchema } from '@endora-commerce/contracts';
import { EventBus } from '@endora-commerce/platform/events';
import {
  CategoryUpgradeAnnouncer,
  hasUnannouncedRenames,
} from '../../../../packages/modules/catalog/src/backend/workers/category-upgrade-announce-worker.js';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * Feature 214 (T068, the database half; research R-22, delta review F2, F3) — the upgrade's
 * announcement as claim, emit, confirm cycles of at most 200 rows: a topmost renamed category gets
 * `category.updated.v1`, one with a renamed ancestor `category.url_keys.updated.v1`; every payload
 * parses; `catalog:categories` is revalidated once per chunk; a re-run after completion emits
 * nothing; rows claimed by a run that died are re-emitted after the 10-minute lease and not before;
 * two live consumers never claim one row; a run that fails after its first chunk leaves the rest
 * for the next. The claim commits, so the file seeds under its own prefix and deletes afterwards.
 */
describe('214 T068 — announcing the upgrade renames', () => {
  let db: TestDb;
  const stamp = randomUUID().replace(/-/g, '').slice(0, 8);
  let categories: string[] = [];
  let events: Array<{ name: string; categoryId: string }>;
  let revalidations: number;
  let bus: EventBus;

  const sql = async <T = unknown>(statement: string, params: unknown[] = []): Promise<T[]> =>
    db.orm.em.fork().getConnection().execute<T[]>(statement, params);

  function announcer(options: { failAfterChunks?: number } = {}): CategoryUpgradeAnnouncer {
    let chunks = 0;
    return new CategoryUpgradeAnnouncer({
      emFactory: () => db.orm.em.fork(),
      eventBus: bus,
      batch: async (fn) => {
        const result = await fn();
        revalidations += 1;
        chunks += 1;
        if (options.failAfterChunks !== undefined && chunks >= options.failAfterChunks) throw new Error('test: the job dies here');
        return result;
      },
    });
  }

  /** A chain root → child → grandchild, each renamed; and a standalone renamed category. */
  async function seed(count = 1, chain = true): Promise<{ roots: string[]; children: string[] }> {
    const roots: string[] = [];
    const children: string[] = [];
    for (let i = 0; i < count; i++) {
      const root = randomUUID();
      await sql(
        `insert into "categories" ("id", "name", "slug", "sort_order", "is_active", "custom_field_values", "created_at", "updated_at")
         values (?, '{"en-US":"T214"}'::jsonb, ?, 0, true, '{}'::jsonb, now(), now())`,
        [root, `t214n-${stamp}-${i}-r`],
      );
      categories.push(root);
      roots.push(root);
      await rename(root, i);
      if (!chain) continue;
      let parent = root;
      for (const level of ['c', 'g']) {
        const id = randomUUID();
        await sql(
          `insert into "categories" ("id", "parent_category_id", "name", "slug", "sort_order", "is_active", "custom_field_values", "created_at", "updated_at")
           values (?, ?, '{"en-US":"T214"}'::jsonb, ?, 0, true, '{}'::jsonb, now(), now())`,
          [id, parent, `t214n-${stamp}-${i}-${level}`],
        );
        categories.push(id);
        children.push(id);
        await rename(id, i);
        parent = id;
      }
    }
    return { roots, children };
  }

  async function rename(categoryId: string, i: number): Promise<void> {
    await sql(
      `insert into "category_upgrade_slug_renames" ("id", "category_id", "old_slug", "new_slug", "reason", "tie", "legacy_redirect", "renamed_at")
       values (?, ?, ?, 'x', 'grammar', false, false, now())`,
      [randomUUID(), categoryId, `T214N_${stamp}_${i}_${categoryId.slice(0, 8)}`],
    );
  }

  const ours = () => events.filter((event) => categories.includes(event.categoryId));
  const unannouncedOurs = async (): Promise<number> =>
    Number(
      (
        await sql<{ n: string }>(
          `select count(*)::text as n from "category_upgrade_slug_renames" where "announced_at" is null and "category_id" = any(array[?]::uuid[])`,
          [categories],
        )
      )[0]!.n,
    );

  beforeAll(async () => {
    db = await setupTestDb();
  });
  beforeEach(async () => {
    // Rows other files' migrations may have recorded are announced first, so each test sees its own.
    bus = new EventBus();
    events = [];
    revalidations = 0;
    for (const name of ['category.updated.v1', 'category.url_keys.updated.v1']) {
      bus.on(name as never, (payload: unknown) => {
        const parsed = categoryUrlKeysUpdatedEventSchema.parse(payload);
        expect(payload).toMatchObject({ eventId: expect.any(String), occurredAt: expect.any(String) });
        events.push({ name, categoryId: parsed.categoryId });
      });
    }
    await announcer().run();
    events = [];
    revalidations = 0;
  });
  afterEach(async () => {
    if (categories.length > 0) await sql(`delete from "categories" where "id" = any(array[?]::uuid[])`, [categories]);
    categories = [];
  });
  afterAll(async () => db.close());

  it('announces each renamed category once: the topmost category.updated.v1, the rest category.url_keys.updated.v1', async () => {
    const { roots, children } = await seed(1);
    expect(await hasUnannouncedRenames(db.orm.em.fork())).toBe(true);
    const result = await announcer().run();
    expect(result.announced).toBeGreaterThanOrEqual(3);
    expect(ours().filter((e) => e.name === 'category.updated.v1').map((e) => e.categoryId)).toEqual(roots);
    expect(ours().filter((e) => e.name === 'category.url_keys.updated.v1').map((e) => e.categoryId).sort()).toEqual([...children].sort());
    expect(await unannouncedOurs()).toBe(0);
    expect(await hasUnannouncedRenames(db.orm.em.fork())).toBe(false);

    // A re-run after completion emits nothing and revalidates nothing.
    events = [];
    revalidations = 0;
    expect((await announcer().run()).announced).toBe(0);
    expect(events).toEqual([]);
    expect(revalidations).toBe(0);
  });

  it('works in chunks of 200, revalidating once per chunk', async () => {
    await seed(250, false);
    const result = await announcer().run();
    expect(result.chunks).toBe(2);
    expect(revalidations).toBe(2);
    expect(ours()).toHaveLength(250);
  });

  it('a run that died after its claim is re-emitted after the lease, and not before', async () => {
    const { roots } = await seed(1, false);
    const claimed = await announcer().claim();
    expect(claimed.map((row) => row.categoryId)).toContain(roots[0]);
    // Within the lease nobody claims the rows again.
    expect((await announcer().run()).announced).toBe(0);
    expect(ours()).toEqual([]);
    await sql(`update "category_upgrade_slug_renames" set "announcing_at" = now() - interval '11 minutes' where "category_id" = ?`, [roots[0]]);
    await announcer().run();
    expect(ours()).toEqual([{ name: 'category.updated.v1', categoryId: roots[0] }]);
    expect(await unannouncedOurs()).toBe(0);
  });

  it('a quick restart finds the dead run\'s chunk leased: the run answers when the lease ends, so the follow-up job spans it', async () => {
    const { roots } = await seed(1, false);
    // The run that died: it claimed, and never confirmed.
    expect((await announcer().claim()).map((row) => row.categoryId)).toContain(roots[0]);
    // The restart's run claims nothing (the chunk is inside its lease) …
    expect((await announcer().run()).announced).toBe(0);
    // … and reports when the lease ends: about ten minutes from now, never sooner.
    const lease = await announcer().pendingLease();
    expect(lease).not.toBeNull();
    expect(lease!.delayMs).toBeGreaterThan(9 * 60_000);
    expect(lease!.delayMs).toBeLessThanOrEqual(10 * 60_000);
    expect(Math.abs(lease!.endsAt - (Date.now() + lease!.delayMs))).toBeLessThan(5_000);
    // Once the lease has passed, the follow-up's run announces the chunk, and nothing is pending.
    await sql(`update "category_upgrade_slug_renames" set "announcing_at" = now() - interval '11 minutes' where "category_id" = ?`, [roots[0]]);
    expect((await announcer().pendingLease())!.delayMs).toBe(0);
    await announcer().run();
    expect(ours()).toEqual([{ name: 'category.updated.v1', categoryId: roots[0] }]);
    expect(await announcer().pendingLease()).toBeNull();
  });

  it('two live consumers never claim one row', async () => {
    await seed(150, false);
    await Promise.all([announcer().run(), announcer().run(), announcer().run()]);
    const counts = new Map<string, number>();
    for (const event of ours()) counts.set(event.categoryId, (counts.get(event.categoryId) ?? 0) + 1);
    expect(counts.size).toBe(150);
    expect([...counts.values()].every((n) => n === 1)).toBe(true);
  });

  it('a job that fails after its first chunk leaves the rest unannounced, and the next run finishes', async () => {
    await seed(300, false);
    await expect(announcer({ failAfterChunks: 2 }).run()).rejects.toThrow('the job dies here');
    // The first chunk was confirmed; the second emitted and was not: claimed, inside its lease.
    expect(await unannouncedOurs()).toBe(100);
    await sql(`update "category_upgrade_slug_renames" set "announcing_at" = now() - interval '11 minutes' where "category_id" = any(array[?]::uuid[])`, [categories]);
    expect(await hasUnannouncedRenames(db.orm.em.fork())).toBe(true);
    await announcer().run();
    expect(await unannouncedOurs()).toBe(0);
  });
});
