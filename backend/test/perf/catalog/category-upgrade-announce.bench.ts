// perf-weight: fast — not yet measured on the CI runner; written for the fork's ci-pg run.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { EventBus } from '@endora-commerce/platform/events';
import {
  CategoryUpgradeAnnouncer,
  enqueueCategoryUpgradeAnnounce,
  hasUnannouncedRenames,
} from '../../../../packages/modules/catalog/src/backend/workers/category-upgrade-announce-worker.js';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * Feature 214 (T068 bench; research R-22, review S2) — the upgrade's announcement on an instance
 * whose categories were mostly renamed: `PERF_CORPUS_SIZE` renames (default 10 000), a tenth of them
 * topmost categories each with nine renamed descendants in a chain.
 *
 * **The gates**: the boot hook (the `exists` select and the enqueue) returns in under 50 ms; every
 * chunk's claim, emit and confirm in under 1 s; the job completes; it emits one event per renamed
 * category, `category.updated.v1` only for the topmost ones.
 *
 * Run: `cd backend && PERF_RUN=true pnpm exec vitest run test/perf/catalog/category-upgrade-announce.bench.ts`
 * (needs Postgres; read `specs/conventions/backend-test-suite.md` § serial project first). The rows
 * commit; the file deletes its own categories afterwards.
 */

const corpusSize = Number(process.env['PERF_CORPUS_SIZE'] ?? '10000');
const shouldRun = process.env['PERF_RUN'] === 'true';
const CHAIN = 10;

describe.runIf(shouldRun)('214 T068 bench — announcing the upgrade renames', () => {
  let db: TestDb;
  const stamp = randomUUID().replace(/-/g, '').slice(0, 8);
  const topmost: string[] = [];
  const all: string[] = [];

  const sql = <T = unknown>(statement: string, params: unknown[] = []) => db.orm.em.fork().getConnection().execute<T[]>(statement, params);

  beforeAll(async () => {
    db = await setupTestDb();
    // Announce whatever another file left first, so the measurement is this corpus.
    await new CategoryUpgradeAnnouncer({ emFactory: () => db.orm.em.fork(), eventBus: new EventBus(), batch: (fn) => fn() }).run();
    const rows: unknown[][] = [];
    for (let chain = 0; chain < Math.ceil(corpusSize / CHAIN); chain++) {
      let parent: string | null = null;
      for (let depth = 0; depth < CHAIN && all.length < corpusSize; depth++) {
        const id = randomUUID();
        rows.push([id, parent, `t214b-${stamp}-${all.length}`]);
        if (parent === null) topmost.push(id);
        all.push(id);
        parent = id;
      }
    }
    for (let i = 0; i < rows.length; i += 1000) {
      const page = rows.slice(i, i + 1000);
      await sql(
        `insert into "categories" ("id", "parent_category_id", "name", "slug", "sort_order", "is_active", "custom_field_values", "created_at", "updated_at")
         select (r->>0)::uuid, (r->>1)::uuid, '{"en-US":"T214"}'::jsonb, r->>2, 0, true, '{}'::jsonb, now(), now()
           from jsonb_array_elements(?::jsonb) r`,
        [JSON.stringify(page)],
      );
      await sql(
        `insert into "category_upgrade_slug_renames" ("id", "category_id", "old_slug", "new_slug", "reason", "tie", "legacy_redirect", "renamed_at")
         select gen_random_uuid(), (r->>0)::uuid, upper(r->>2), r->>2, 'grammar', false, false, now()
           from jsonb_array_elements(?::jsonb) r`,
        [JSON.stringify(page)],
      );
    }
  }, 600_000);

  afterAll(async () => {
    if (!db) return;
    for (let i = 0; i < all.length; i += 1000) await sql(`delete from "categories" where "id" = any(array[?]::uuid[])`, [all.slice(i, i + 1000)]);
    await db.close();
  }, 600_000);

  it('the boot hook returns in under 50 ms', async () => {
    const started = performance.now();
    const enqueued = await enqueueCategoryUpgradeAnnounce({
      hasUnannounced: () => hasUnannouncedRenames(db.orm.em.fork()),
      queue: { add: async () => undefined },
    });
    const elapsed = performance.now() - started;
    process.stdout.write(`[category-upgrade-announce.bench] boot hook ${elapsed.toFixed(1)} ms\n`);
    expect(enqueued).toBe(true);
    expect(elapsed).toBeLessThan(50);
  });

  it('every chunk finishes in under 1 s; one event per rename, category.updated.v1 only for the topmost', async () => {
    const bus = new EventBus();
    const counts = { updated: 0, keys: 0 };
    const updatedIds = new Set<string>();
    bus.on('category.updated.v1' as never, (payload: unknown) => {
      counts.updated += 1;
      updatedIds.add((payload as { categoryId: string }).categoryId);
    });
    bus.on('category.url_keys.updated.v1' as never, () => {
      counts.keys += 1;
    });
    const announcer = new CategoryUpgradeAnnouncer({ emFactory: () => db.orm.em.fork(), eventBus: bus, batch: (fn) => fn() });
    const durations: number[] = [];
    for (;;) {
      const started = performance.now();
      const claimed = await announcer.claim();
      if (claimed.length === 0) break;
      await announcer.announce(claimed);
      durations.push(performance.now() - started);
    }
    const slowest = Math.max(...durations);
    process.stdout.write(`[category-upgrade-announce.bench] chunks=${durations.length} slowest=${slowest.toFixed(1)} ms\n`);
    expect(slowest).toBeLessThan(1000);
    expect(counts.updated + counts.keys).toBe(corpusSize);
    expect([...updatedIds].sort()).toEqual([...topmost].sort());
    expect(await hasUnannouncedRenames(db.orm.em.fork())).toBe(false);
  }, 600_000);
});
