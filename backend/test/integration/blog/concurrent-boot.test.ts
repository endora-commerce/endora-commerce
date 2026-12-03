import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { setupTestDb, type FirstBootTestDb } from '../../helpers/test-db.js';
import { gatedEntityManager, readBarrier, type GatedRead } from '../../helpers/boot-race.js';
import { seedDefaultCategory } from '../../../../packages/modules/blog/src/backend/services/seed-default-category.js';
import { DEFAULT_BLOG_CATEGORY_ID } from '../../../../packages/modules/blog/src/backend/entities/blog-category.entity.js';

/**
 * Issue #2130 — the API and the worker both run the blog's default-category
 * seed at boot. On a database that has never booted, both find no system
 * category and both create one. `blog_categories` has no unique key for the
 * system row, so before the fix the second `Default` was inserted beside the
 * first, and the slower process then died on
 * `idx_blog_categories_slug_per_channel_uniq` binding its duplicate to a
 * channel — or, with no channel yet, both succeeded and left two system rows.
 *
 * The seed now creates the row under a fixed, well-known id
 * (`DEFAULT_BLOG_CATEGORY_ID`), so the primary key is the arbiter.
 *
 * Two seeds, each on its own EntityManager fork (so its own pooled connection)
 * and held at a read barrier (`helpers/boot-race.ts`) on their read of the
 * system row, so both have found none before either writes. The database is
 * this file's own, in first-boot state, and dropped on `close()`.
 */
describe('blog — concurrent boot default-category seed (issue #2130)', () => {
  let db: FirstBootTestDb;

  beforeAll(async () => {
    db = await setupTestDb({ firstBoot: 'blog_concurrent_boot' });
  });
  afterAll(async () => {
    await db.close();
  });

  const em = (): EntityManager => db.orm.em.fork();

  async function systemRows(): Promise<Array<{ id: string }>> {
    return (await em().execute(
      'select id::text as id from blog_categories where is_system = true and deleted_at is null',
    )) as Array<{ id: string }>;
  }

  async function bindings(): Promise<Array<{ category: string; channel: string }>> {
    return (await em().execute(
      `select blog_category_id::text as category, sales_channel_id::text as channel
         from blog_category_sales_channels order by sales_channel_id`,
    )) as Array<{ category: string; channel: string }>;
  }

  /** Both seeds race; each first read of the system row waits for the other's. */
  async function race(): Promise<
    [PromiseSettledResult<{ categoryId: string; created: boolean }>, PromiseSettledResult<{ categoryId: string; created: boolean }>]
  > {
    const barrier = readBarrier();
    const keyOf = (method: GatedRead, args: unknown[]): string | null =>
      method === 'execute' && String(args[0]).includes('is_system = true') ? 'system' : null;
    const bootingProcess = (): (() => EntityManager) => {
      const seen = new Set<string>();
      return () => gatedEntityManager(em(), barrier, keyOf, seen);
    };
    const [a, b] = await Promise.allSettled([
      seedDefaultCategory(bootingProcess()),
      seedDefaultCategory(bootingProcess()),
    ]);
    return [a, b];
  }

  function expectBothFulfilled(
    a: PromiseSettledResult<{ created: boolean }>,
    b: PromiseSettledResult<{ created: boolean }>,
  ): void {
    expect(a.status, a.status === 'rejected' ? String(a.reason) : '').toBe('fulfilled');
    expect(b.status, b.status === 'rejected' ? String(b.reason) : '').toBe('fulfilled');
    if (a.status === 'fulfilled' && b.status === 'fulfilled') {
      expect(Number(a.value.created) + Number(b.value.created)).toBe(1);
    }
  }

  it('with no sales channel yet: one system category, under the well-known id', async () => {
    expect(await systemRows()).toEqual([]);
    expect(await em().execute('select count(*)::int as n from sales_channels')).toEqual([{ n: 0 }]);

    const [a, b] = await race();
    expectBothFulfilled(a, b);
    expect(await systemRows()).toEqual([{ id: DEFAULT_BLOG_CATEGORY_ID }]);
    expect(await bindings()).toEqual([]);

    // The next case starts from no system row again; only this file's row goes.
    await em().execute('delete from blog_categories where id = ?', [DEFAULT_BLOG_CATEGORY_ID]);
  });

  it('with sales channels: one system category, bound once to each channel', async () => {
    const channels = [randomUUID(), randomUUID()].sort();
    for (const [index, id] of channels.entries()) {
      await em().execute(
        `insert into sales_channels
           (id, code, name, default_language, default_currency, languages, currencies,
            system_default, created_at, updated_at)
         values (?, ?, '{"en-US":"C"}'::jsonb, 'en-US', 'EUR', '["en-US"]'::jsonb,
                 '["EUR"]'::jsonb, ?, now(), now())`,
        [id, `blog-race-${index}`, index === 0],
      );
    }
    expect(await systemRows()).toEqual([]);

    const [a, b] = await race();
    expectBothFulfilled(a, b);
    expect(await systemRows()).toEqual([{ id: DEFAULT_BLOG_CATEGORY_ID }]);
    expect(await bindings()).toEqual(
      channels.map((channel) => ({ category: DEFAULT_BLOG_CATEGORY_ID, channel })),
    );
  });
});
