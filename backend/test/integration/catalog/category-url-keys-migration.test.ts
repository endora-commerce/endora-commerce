import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { slugify } from '@endora-commerce/contracts';
import { Migration20261217T205641CatalogCategoryUrlKeys } from '@endora-commerce/mod-catalog/migrations';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * Feature 214 (`specs/214-category-url-keys/` T007; data-model.md §2, §5, §5a, §5b; research R-8,
 * R-21; rulings OQ-1, OQ-5; review B1, S1, N3, N-B, N-D) — the upgrade migration.
 *
 * The migration has already run against the template, so every test opens its **own** transaction,
 * runs the class's `down()` first (which restores the per-parent index and keeps the record table),
 * seeds the state an old database holds — duplicate live slugs, slugs outside the key grammar —
 * and runs `up()` again. The transaction is rolled back at the end, so the data step's table-wide
 * reads and writes never reach another file (`specs/conventions/backend-test-suite.md`). Every
 * fixture slug carries a per-test prefix, so the rows the template or another test holds are inside
 * the grammar and unique and the plan leaves them alone.
 */

type Row = Record<string, unknown>;
interface Tx {
  em: EntityManager;
  run: <T = Row>(sql: string, params?: unknown[]) => Promise<T[]>;
  migrate: (direction: 'up' | 'down') => Promise<void>;
  refused: (sql: string, params?: unknown[]) => Promise<string | null>;
  notices: string[];
}

interface Seed {
  id?: string;
  parentId?: string | null;
  slug: string;
  sortOrder?: number;
  createdAt?: string;
  isActive?: boolean;
  deletedAt?: string | null;
}

interface RenameRow {
  id: string;
  category_id: string;
  old_slug: string;
  new_slug: string;
  reason: string;
  tie: boolean;
  /** Ruling Q1 (2026-12-21): the other category of a tie; null when `tie` is false. */
  tie_category_id: string | null;
  legacy_redirect: boolean;
  renamed_at: Date | string;
  announced_at: Date | string | null;
  announcing_at: Date | string | null;
  legacy_redirect_disabled_at: Date | string | null;
  legacy_redirect_revert: unknown;
}

describe('214 T007 — the category URL keys upgrade migration', () => {
  let db: TestDb;

  beforeAll(async () => {
    db = await setupTestDb();
  });
  afterAll(async () => db.close());

  /** One transaction of the test's own, rolled back; `notices` collects every NOTICE the server raised. */
  async function inTransaction(body: (tx: Tx) => Promise<void>): Promise<void> {
    const pool = (await db.orm.em.getConnection().getNativeClient()) as unknown as {
      on(event: 'acquire', listener: (client: { on(event: 'notice', l: (n: { message?: string }) => void): void; removeListener(event: 'notice', l: (n: { message?: string }) => void): void }) => void): void;
      removeListener(event: 'acquire', listener: (...args: never[]) => void): void;
    };
    const notices: string[] = [];
    const onNotice = (notice: { message?: string }): void => {
      if (notice.message?.startsWith('catalog: category ')) notices.push(notice.message);
    };
    const attached: Array<{ removeListener(event: 'notice', l: (n: { message?: string }) => void): void }> = [];
    const onAcquire = (client: { on(event: 'notice', l: (n: { message?: string }) => void): void; removeListener(event: 'notice', l: (n: { message?: string }) => void): void }) => {
      client.on('notice', onNotice);
      attached.push(client);
    };
    pool.on('acquire', onAcquire);
    const em = db.orm.em.fork();
    await em.begin();
    const run = <T = Row>(sql: string, params: unknown[] = []): Promise<T[]> =>
      em.getConnection().execute(sql, params, 'all', em.getTransactionContext()) as Promise<T[]>;
    const migrate = async (direction: 'up' | 'down'): Promise<void> => {
      const migration = new Migration20261217T205641CatalogCategoryUrlKeys(em.getDriver(), em.config);
      migration.setTransactionContext(em.getTransactionContext()!);
      await migration[direction]();
      for (const query of migration.getQueries()) await run(query as string);
    };
    const refused = async (sql: string, params: unknown[] = []): Promise<string | null> => {
      await run('savepoint "t007_probe"');
      try {
        await run(sql, params);
        return null;
      } catch (error) {
        return (error as Error).message;
      } finally {
        await run('rollback to savepoint "t007_probe"');
      }
    };
    try {
      await body({ em, run, migrate, refused, notices });
    } finally {
      await em.rollback();
      pool.removeListener('acquire', onAcquire as never);
      for (const client of attached) client.removeListener('notice', onNotice);
    }
  }

  /** A fresh prefix per test keeps its slugs apart from every other row in the database. */
  const prefix = (): string => `t214${randomUUID().replace(/-/g, '').slice(0, 8)}`;

  /** Monotonic creation times: `at(0)` is the oldest. */
  const at = (n: number): string => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();

  async function seed(tx: Tx, rows: readonly Seed[]): Promise<string[]> {
    const ids: string[] = [];
    for (const row of rows) {
      const id = row.id ?? randomUUID();
      await tx.run(
        `insert into "categories" ("id", "parent_category_id", "name", "slug", "sort_order", "is_active", "deleted_at", "custom_field_values", "created_at", "updated_at")
         values (?, ?, '{"en-US":"T214"}'::jsonb, ?, ?, ?, ?, '{}'::jsonb, ?, ?)`,
        [id, row.parentId ?? null, row.slug, row.sortOrder ?? 0, row.isActive ?? true, row.deletedAt ?? null, row.createdAt ?? at(0), row.createdAt ?? at(0)],
      );
      ids.push(id);
    }
    return ids;
  }

  /**
   * Two root parents, `<p>-pa` before `<p>-pb`. A database before this migration holds one slug at
   * most once per parent, so every duplicate of a fixture sits under a different one.
   */
  const twoParents = async (tx: Tx, p: string): Promise<[string, string]> => {
    const [pa, pb] = await seed(tx, [
      { slug: `${p}-pa`, sortOrder: 1 },
      { slug: `${p}-pb`, sortOrder: 2 },
    ]);
    return [pa!, pb!];
  };

  const slugOf = async (tx: Tx, id: string): Promise<string> =>
    (await tx.run<{ slug: string }>(`select "slug" from "categories" where "id" = ?`, [id]))[0]!.slug;

  const renamesOf = async (tx: Tx, ids: readonly string[]): Promise<RenameRow[]> =>
    ids.length === 0
      ? []
      : tx.run<RenameRow>(
          `select * from "category_upgrade_slug_renames" where "category_id" in (${ids.map(() => '?').join(', ')}) order by "old_slug", "category_id"`,
          [...ids],
        );

  /** The state the previous migration leaves: the per-parent index, no key table. */
  async function atPreviousMigration(tx: Tx): Promise<void> {
    await tx.migrate('down');
  }

  it('(a) distinct slugs inside the grammar are unchanged, and nothing is recorded', async () => {
    await inTransaction(async (tx) => {
      await atPreviousMigration(tx);
      const p = prefix();
      const ids = await seed(tx, [{ slug: `${p}-drills` }, { slug: `${p}-saws` }]);
      await tx.migrate('up');
      expect(await slugOf(tx, ids[0]!)).toBe(`${p}-drills`);
      expect(await slugOf(tx, ids[1]!)).toBe(`${p}-saws`);
      expect(await renamesOf(tx, ids)).toEqual([]);
      expect(await tx.run(`select 1 from "category_url_keys" where "category_id" in (?, ?)`, ids)).toEqual([]);
    });
  });

  it('(b) of two live duplicates under different parents, the active one keeps the slug; the other gets <parent>-<slug>', async () => {
    await inTransaction(async (tx) => {
      await atPreviousMigration(tx);
      const p = prefix();
      const [tools, garden] = await seed(tx, [
        { slug: `${p}-tools`, sortOrder: 1 },
        { slug: `${p}-garden`, sortOrder: 2 },
      ]);
      // The inactive one comes first in the tree; the active one is the one the storefront served.
      const [inactive, active] = await seed(tx, [
        { parentId: tools!, slug: `${p}-akcesoria`, isActive: false },
        { parentId: garden!, slug: `${p}-akcesoria` },
      ]);
      await tx.migrate('up');
      expect(await slugOf(tx, active!)).toBe(`${p}-akcesoria`);
      expect(await slugOf(tx, inactive!)).toBe(`${p}-tools-${p}-akcesoria`);
      const [row] = await renamesOf(tx, [inactive!, active!]);
      expect(row).toMatchObject({ category_id: inactive, reason: 'duplicate', tie: false, tie_category_id: null, legacy_redirect: false });
    });
  });

  it('(c) both active: the one first in the depth-first order keeps it', async () => {
    await inTransaction(async (tx) => {
      await atPreviousMigration(tx);
      const p = prefix();
      const [first, second] = await seed(tx, [
        { slug: `${p}-first`, sortOrder: 1 },
        { slug: `${p}-second`, sortOrder: 2 },
      ]);
      const [underSecond, underFirst] = await seed(tx, [
        { parentId: second!, slug: `${p}-akcesoria`, createdAt: at(0) },
        { parentId: first!, slug: `${p}-akcesoria`, createdAt: at(5) },
      ]);
      await tx.migrate('up');
      expect(await slugOf(tx, underFirst!)).toBe(`${p}-akcesoria`);
      expect(await slugOf(tx, underSecond!)).toBe(`${p}-second-${p}-akcesoria`);
      expect((await renamesOf(tx, [underSecond!]))[0]).toMatchObject({ reason: 'duplicate', tie: false, tie_category_id: null });
    });
  });

  it('(d) a renamed candidate that is itself taken gets -2; (e) a root duplicate gets -2', async () => {
    await inTransaction(async (tx) => {
      await atPreviousMigration(tx);
      const p = prefix();
      const [first, second] = await seed(tx, [
        { slug: `${p}-first`, sortOrder: 1 },
        { slug: `${p}-second`, sortOrder: 2 },
      ]);
      const [kept, renamed, squatter] = await seed(tx, [
        { parentId: first!, slug: `${p}-kit` },
        { parentId: second!, slug: `${p}-kit` },
        // Already holds the first candidate of the renamed one.
        { parentId: first!, slug: `${p}-second-${p}-kit`, sortOrder: 9 },
      ]);
      // A root that loses its slug to an active holder elsewhere in the tree.
      const [rootRenamed] = await seed(tx, [{ slug: `${p}-root`, sortOrder: 3, isActive: false }]);
      const [rootKept] = await seed(tx, [{ parentId: first!, slug: `${p}-root`, sortOrder: 4 }]);
      await tx.migrate('up');
      expect(await slugOf(tx, kept!)).toBe(`${p}-kit`);
      expect(await slugOf(tx, squatter!)).toBe(`${p}-second-${p}-kit`);
      expect(await slugOf(tx, renamed!)).toBe(`${p}-second-${p}-kit-2`);
      expect(await slugOf(tx, rootKept!)).toBe(`${p}-root`);
      expect(await slugOf(tx, rootRenamed!)).toBe(`${p}-root-2`);
    });
  });

  it('(f) a 160-character candidate is cut to 160 and its trailing hyphen trimmed', async () => {
    await inTransaction(async (tx) => {
      await atPreviousMigration(tx);
      const p = prefix();
      const parentSlug = `${p}-f`;
      const [a, b] = await seed(tx, [
        { slug: `${p}-a`, sortOrder: 1 },
        { slug: parentSlug, sortOrder: 2 },
      ]);
      // `<parent>-<slug>` cut at 160 ends on the hyphen at index `head.length` of the slug.
      const head = 'a'.repeat(160 - parentSlug.length - 2);
      const long = `${head}-${'b'.repeat(160 - head.length - 1)}`;
      expect(long).toHaveLength(160);
      const [kept, renamed] = await seed(tx, [
        { parentId: a!, slug: long },
        { parentId: b!, slug: long },
      ]);
      await tx.migrate('up');
      expect(await slugOf(tx, kept!)).toBe(long);
      const renamedSlug = await slugOf(tx, renamed!);
      expect(renamedSlug).toBe(`${parentSlug}-${head}`);
      expect(renamedSlug.length).toBeLessThanOrEqual(160);
      expect(renamedSlug.endsWith('-')).toBe(false);
    });
  });

  it('(g) soft-deleted duplicates are untouched', async () => {
    await inTransaction(async (tx) => {
      await atPreviousMigration(tx);
      const p = prefix();
      const [live, gone, goneOdd] = await seed(tx, [
        { slug: `${p}-bits` },
        { slug: `${p}-bits`, deletedAt: at(9), sortOrder: 1 },
        { slug: `${p}-Bits_Old`, deletedAt: at(9), sortOrder: 2 },
      ]);
      await tx.migrate('up');
      expect(await slugOf(tx, live!)).toBe(`${p}-bits`);
      expect(await slugOf(tx, gone!)).toBe(`${p}-bits`);
      expect(await slugOf(tx, goneOdd!)).toBe(`${p}-Bits_Old`);
      expect(await renamesOf(tx, [live!, gone!, goneOdd!])).toEqual([]);
    });
  });

  it('(h) afterwards a duplicate live slug is refused globally, and the per-parent index is gone', async () => {
    await inTransaction(async (tx) => {
      await atPreviousMigration(tx);
      await tx.migrate('up');
      const p = prefix();
      const [parent] = await seed(tx, [{ slug: `${p}-parent` }]);
      await seed(tx, [{ slug: `${p}-x` }]);
      const message = await tx.refused(
        `insert into "categories" ("id", "parent_category_id", "name", "slug", "sort_order", "is_active", "custom_field_values", "created_at", "updated_at")
         values (?, ?, '{}'::jsonb, ?, 0, true, '{}'::jsonb, now(), now())`,
        [randomUUID(), parent, `${p}-x`],
      );
      expect(message).toMatch(/categories_slug_live_unique/);
      // A deleted category's slug does not count.
      await seed(tx, [{ slug: `${p}-y`, deletedAt: at(1) }]);
      await seed(tx, [{ slug: `${p}-y` }]);
      const indexes = await tx.run<{ indexname: string }>(
        `select "indexname" from "pg_indexes" where "indexname" in ('categories_parent_slug_unique', 'categories_slug_live_unique')`,
      );
      expect(indexes.map((row) => row.indexname)).toEqual(['categories_slug_live_unique']);
    });
  });

  it('(i) the exclusion constraint refuses one key for two categories on one channel and accepts it on two channels', async () => {
    await inTransaction(async (tx) => {
      const p = prefix();
      const [one, two] = await seed(tx, [{ slug: `${p}-one` }, { slug: `${p}-two` }]);
      const channels: string[] = [];
      for (const n of [0, 1]) {
        const id = randomUUID();
        await tx.run(
          `insert into "sales_channels" ("id", "code", "name", "default_language", "languages", "default_currency", "created_at", "updated_at")
           values (?, ?, '{"en-US":"T214"}'::jsonb, 'en-US', '["en-US"]'::jsonb, 'PLN', now(), now())`,
          [id, `${p}-${n}`],
        );
        channels.push(id);
      }
      const insertKey = (categoryId: string, channelId: string, languageCode: string | null) =>
        `insert into "category_url_keys" ("id", "category_id", "sales_channel_id", "language_code", "key", "created_at", "updated_at")
         values ('${randomUUID()}', '${categoryId}', '${channelId}', ${languageCode === null ? 'null' : `'${languageCode}'`}, '${p}-k', now(), now())`;
      expect(await tx.refused(insertKey(one!, channels[0]!, null))).toBeNull();
      await tx.run(insertKey(one!, channels[0]!, null));
      // The same category may repeat its key at another language of the channel.
      expect(await tx.refused(insertKey(one!, channels[0]!, 'en-US'))).toBeNull();
      expect(await tx.refused(insertKey(two!, channels[0]!, 'en-US'))).toMatch(/category_url_keys_one_category_per_channel_key/);
      expect(await tx.refused(insertKey(two!, channels[1]!, null))).toBeNull();
    });
  });

  it('(j) a second run is a no-op; (k) down() restores the per-parent index and keeps the record and the renamed slugs', async () => {
    await inTransaction(async (tx) => {
      await atPreviousMigration(tx);
      const p = prefix();
      const [pa, pb] = await twoParents(tx, p);
      const [kept, renamed] = await seed(tx, [
        { parentId: pa, slug: `${p}-dup` },
        { parentId: pb, slug: `${p}-dup` },
      ]);
      await tx.migrate('up');
      const first = await renamesOf(tx, [kept!, renamed!]);
      expect(first).toHaveLength(1);
      await tx.migrate('up');
      expect(await renamesOf(tx, [kept!, renamed!])).toEqual(first);
      expect(await slugOf(tx, renamed!)).toBe(`${p}-pb-${p}-dup`);

      await tx.migrate('down');
      const indexes = await tx.run<{ indexname: string }>(
        `select "indexname" from "pg_indexes" where "indexname" in ('categories_parent_slug_unique', 'categories_slug_live_unique')`,
      );
      expect(indexes.map((row) => row.indexname)).toEqual(['categories_parent_slug_unique']);
      expect(await tx.run(`select to_regclass('category_url_keys') as "t"`)).toEqual([{ t: null }]);
      expect(await renamesOf(tx, [kept!, renamed!])).toEqual(first);
      expect(await slugOf(tx, renamed!)).toBe(`${p}-pb-${p}-dup`);
    });
  });

  it('(l) every rename is one record row with the category, both slugs and a timestamp; a database with no duplicates records nothing', async () => {
    await inTransaction(async (tx) => {
      await atPreviousMigration(tx);
      const p = prefix();
      const [pa, pb] = await twoParents(tx, p);
      const ids = await seed(tx, [
        { parentId: pa, slug: `${p}-dup` },
        { parentId: pb, slug: `${p}-dup` },
        { slug: `${p}-Odd_Spelling`, sortOrder: 3 },
        { slug: `${p}-fine`, sortOrder: 4 },
      ]);
      await tx.migrate('up');
      const rows = await renamesOf(tx, [pa, pb, ...ids]);
      expect(rows.map((row) => [row.category_id, row.old_slug, row.new_slug])).toEqual([
        [ids[2], `${p}-Odd_Spelling`, `${p}-odd-spelling`],
        [ids[1], `${p}-dup`, `${p}-pb-${p}-dup`],
      ].sort((a, b) => (a[1]! < b[1]! ? -1 : 1)));
      for (const row of rows) expect(Number.isNaN(new Date(row.renamed_at).getTime())).toBe(false);
    });
    await inTransaction(async (tx) => {
      await atPreviousMigration(tx);
      const ids = await seed(tx, [{ slug: `${prefix()}-alone` }]);
      await tx.migrate('up');
      expect(await renamesOf(tx, ids)).toEqual([]);
    });
  });

  it('(m) the migration raises one NOTICE per rename naming the category and both slugs', async () => {
    await inTransaction(async (tx) => {
      await atPreviousMigration(tx);
      const p = prefix();
      const [pa, pb] = await twoParents(tx, p);
      const ids = await seed(tx, [
        { parentId: pa, slug: `${p}-dup` },
        { parentId: pb, slug: `${p}-dup` },
        { slug: `${p}-Odd`, sortOrder: 3 },
      ]);
      await tx.migrate('up');
      const ours = tx.notices.filter((message) => message.includes(p));
      expect(ours).toHaveLength(2);
      expect(ours.some((m) => m.includes(ids[1]!) && m.includes(`"${p}-dup"`) && m.includes(`"${p}-pb-${p}-dup"`))).toBe(true);
      expect(ours.some((m) => m.includes(ids[2]!) && m.includes(`"${p}-Odd"`) && m.includes(`"${p}-odd"`))).toBe(true);
    });
  });

  it('(n) slugs outside the grammar are respelled with slugify; reason grammar, legacy_redirect on the served holder', async () => {
    await inTransaction(async (tx) => {
      await atPreviousMigration(tx);
      const p = prefix();
      const spellings = [`${p}Akcesoria`, `${p}-akcesoria_ogrod`, `${p}-wiertarki.html`, `${p}-Łódź-ŁĄCZNIKI`];
      const ids = await seed(tx, spellings.map((slug, index) => ({ slug, sortOrder: index })));
      const [symbolsOnly] = await seed(tx, [{ slug: '★★★', sortOrder: 50 }]);
      await tx.migrate('up');
      expect(await Promise.all(ids.map((id) => slugOf(tx, id)))).toEqual([
        `${p}akcesoria`,
        `${p}-akcesoria-ogrod`,
        `${p}-wiertarki-html`,
        `${p}-lodz-laczniki`,
      ]);
      expect(await slugOf(tx, symbolsOnly!)).toBe(`category-${symbolsOnly!.replace(/-/g, '').slice(0, 8)}`);
      const rows = await renamesOf(tx, [...ids, symbolsOnly!]);
      expect(rows).toHaveLength(5);
      for (const row of rows) expect(row).toMatchObject({ reason: 'grammar', tie: false, legacy_redirect: true });
      // (u) The target spelling is slugify's output, not a second slug builder's.
      for (const row of rows.filter((r) => r.category_id !== symbolsOnly)) {
        expect(row.new_slug).toBe(slugify(row.old_slug, { maxLength: 160 }));
      }
    });
  });

  it('(o) Akcesoria and akcesoria both reachable: akcesoria keeps it, Akcesoria becomes <parent>-akcesoria, grammar_and_duplicate', async () => {
    await inTransaction(async (tx) => {
      await atPreviousMigration(tx);
      const p = prefix();
      const [left, right] = await seed(tx, [
        { slug: `${p}-left`, sortOrder: 1 },
        { slug: `${p}-right`, sortOrder: 2 },
      ]);
      // The upper-case one is first in the tree: it is still not the one that keeps the spelling.
      const [upper, lower] = await seed(tx, [
        { parentId: left!, slug: `${p}-Akcesoria` },
        { parentId: right!, slug: `${p}-akcesoria` },
      ]);
      await tx.migrate('up');
      expect(await slugOf(tx, lower!)).toBe(`${p}-akcesoria`);
      expect(await slugOf(tx, upper!)).toBe(`${p}-left-${p}-akcesoria`);
      expect(await renamesOf(tx, [upper!, lower!])).toEqual([
        expect.objectContaining({ category_id: upper, old_slug: `${p}-Akcesoria`, reason: 'grammar_and_duplicate', legacy_redirect: true, tie: false }),
      ]);
    });
  });

  it('(p) one legacy spelling held twice: only the holder the tree reached first has legacy_redirect; an equal sort_order is a tie decided by created_at, then id', async () => {
    await inTransaction(async (tx) => {
      await atPreviousMigration(tx);
      const p = prefix();
      const [first, second] = await seed(tx, [
        { slug: `${p}-first`, sortOrder: 1 },
        { slug: `${p}-second`, sortOrder: 2 },
      ]);
      const [early, late] = await seed(tx, [
        { parentId: second!, slug: `${p}-Narzedzia`, createdAt: at(5) },
        { parentId: first!, slug: `${p}-Narzedzia`, createdAt: at(0) },
      ]);
      await tx.migrate('up');
      const rows = await renamesOf(tx, [early!, late!]);
      const legacy = rows.filter((row) => row.legacy_redirect);
      expect(legacy.map((row) => row.category_id)).toEqual([late]);
      expect(rows.every((row) => row.tie === false)).toBe(true);
      expect(rows.every((row) => row.tie_category_id === null)).toBe(true);
    });
    await inTransaction(async (tx) => {
      await atPreviousMigration(tx);
      const p = prefix();
      // Two parents at an equal sort_order: the earlier created_at puts one first, and its child wins.
      const [laterParent, earlierParent] = await seed(tx, [
        { slug: `${p}-later`, sortOrder: 3, createdAt: at(7) },
        { slug: `${p}-earlier`, sortOrder: 3, createdAt: at(2) },
      ]);
      const [later, earlier] = await seed(tx, [
        { parentId: laterParent!, slug: `${p}-Narzedzia`, createdAt: at(7) },
        { parentId: earlierParent!, slug: `${p}-Narzedzia`, createdAt: at(2) },
      ]);
      await tx.migrate('up');
      const rows = await renamesOf(tx, [later!, earlier!]);
      expect(rows.find((row) => row.legacy_redirect)?.category_id).toBe(earlier);
      // Ruling Q1 (2026-12-21): each tied row names the other holder, which the panel's warning names.
      expect(rows.find((row) => row.category_id === earlier)).toMatchObject({ legacy_redirect: true, tie: true, tie_category_id: later, new_slug: `${p}-narzedzia` });
      expect(rows.find((row) => row.category_id === later)).toMatchObject({ legacy_redirect: false, tie: true, tie_category_id: earlier });
    });
    await inTransaction(async (tx) => {
      await atPreviousMigration(tx);
      const p = prefix();
      // Equal sort_order and equal created_at: the lower id puts one parent first, and its child wins.
      const tail = randomUUID().slice(-12);
      const lowParent = `00000000-0000-4000-8000-${tail}`;
      const highParent = `ffffffff-0000-4000-8000-${tail}`;
      const low = `00000001-0000-4000-8000-${tail}`;
      const high = `fffffffe-0000-4000-8000-${tail}`;
      await seed(tx, [
        { id: highParent, slug: `${p}-high`, createdAt: at(3), sortOrder: 1 },
        { id: lowParent, slug: `${p}-low`, createdAt: at(3), sortOrder: 1 },
        { id: high, parentId: lowParent, slug: `${p}-Narzedzia`, createdAt: at(3) },
        { id: low, parentId: highParent, slug: `${p}-Narzedzia`, createdAt: at(3) },
      ]);
      await tx.migrate('up');
      const rows = await renamesOf(tx, [low, high]);
      // The child of the lower-id parent, whatever its own id.
      expect(rows.find((row) => row.legacy_redirect)?.category_id).toBe(high);
      expect(rows.every((row) => row.tie)).toBe(true);
      expect(Object.fromEntries(rows.map((row) => [row.category_id, row.tie_category_id]))).toEqual({ [high]: low, [low]: high });
    });
  });

  /** (q) seeds the tie fixture in the given order and answers (id → final slug, id → tie). */
  async function tieFixture(
    tx: Tx,
    p: string,
    reverse: boolean,
  ): Promise<{ slugs: Record<string, string>; ties: Record<string, boolean>; tieWith: Record<string, string | null> }> {
    const parentA = `aaaaaaaa-${p.slice(4, 8)}-4000-8000-00000000000a`;
    const parentB = `bbbbbbbb-${p.slice(4, 8)}-4000-8000-00000000000b`;
    const older = `cccccccc-${p.slice(4, 8)}-4000-8000-00000000000c`;
    const newer = `dddddddd-${p.slice(4, 8)}-4000-8000-00000000000d`;
    const rows: Seed[] = [
      { id: parentA, slug: `${p}-a`, sortOrder: 5, createdAt: at(0) },
      { id: parentB, slug: `${p}-b`, sortOrder: 5, createdAt: at(1) },
      // Under siblings with an equal sort_order: the storefront's order between them was heap order.
      { id: newer, parentId: parentA, slug: `${p}-kit`, createdAt: at(8) },
      { id: older, parentId: parentB, slug: `${p}-kit`, createdAt: at(4) },
    ];
    await seed(tx, reverse ? [...rows].reverse().sort((x, y) => Number(!!x.parentId) - Number(!!y.parentId)) : rows);
    await tx.migrate('up');
    const ids = [parentA, parentB, older, newer];
    const slugs = Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await slugOf(tx, id)] as const)));
    const renames = await renamesOf(tx, ids);
    const ties = Object.fromEntries(renames.map((row) => [row.category_id, row.tie]));
    const tieWith = Object.fromEntries(renames.map((row) => [row.category_id, row.tie_category_id]));
    return { slugs, ties, tieWith };
  }

  it('(q) a tie between reachable duplicates is flagged, with a deterministic winner independent of insertion order', async () => {
    const p = prefix();
    let forward: Awaited<ReturnType<typeof tieFixture>> | undefined;
    let backward: Awaited<ReturnType<typeof tieFixture>> | undefined;
    await inTransaction(async (tx) => {
      await atPreviousMigration(tx);
      forward = await tieFixture(tx, p, false);
    });
    await inTransaction(async (tx) => {
      await atPreviousMigration(tx);
      backward = await tieFixture(tx, p, true);
    });
    expect(backward).toEqual(forward);
    // Siblings at sort_order 5: parentA's earlier created_at puts it first, so its child keeps `kit`
    // although the other holder is older; the renamed one is flagged.
    const newer = `dddddddd-${p.slice(4, 8)}-4000-8000-00000000000d`;
    const older = `cccccccc-${p.slice(4, 8)}-4000-8000-00000000000c`;
    expect(forward!.slugs[newer]).toBe(`${p}-kit`);
    expect(forward!.slugs[older]).toBe(`${p}-b-${p}-kit`);
    expect(forward!.ties).toEqual({ [older]: true });
    // Ruling Q1 (2026-12-21; US3 scenario 4): the record names the other category of the tie — the
    // one that kept the slug — so the panel's warning can name it.
    expect(forward!.tieWith).toEqual({ [older]: newer });
  });

  it('(q) distinct sort_order, or one the other\'s ancestor, is no tie', async () => {
    await inTransaction(async (tx) => {
      await atPreviousMigration(tx);
      const p = prefix();
      const [a, b] = await seed(tx, [
        { slug: `${p}-a`, sortOrder: 1 },
        { slug: `${p}-b`, sortOrder: 2 },
      ]);
      const [, renamed] = await seed(tx, [
        { parentId: a!, slug: `${p}-kit` },
        { parentId: b!, slug: `${p}-kit` },
      ]);
      const [ancestor] = await seed(tx, [{ slug: `${p}-nest`, sortOrder: 3 }]);
      const [descendant] = await seed(tx, [{ parentId: ancestor!, slug: `${p}-nest` }]);
      await tx.migrate('up');
      expect((await renamesOf(tx, [renamed!]))[0]).toMatchObject({ tie: false, tie_category_id: null });
      expect((await renamesOf(tx, [descendant!]))[0]).toMatchObject({ tie: false, tie_category_id: null, new_slug: `${p}-nest-${p}-nest` });
    });
  });

  it('(r) a child whose parent is renamed in the same pass gets the parent\'s new slug', async () => {
    await inTransaction(async (tx) => {
      await atPreviousMigration(tx);
      const p = prefix();
      const [pa, pb] = await twoParents(tx, p);
      const [keptParent, renamedParent] = await seed(tx, [
        { parentId: pa, slug: `${p}-tools` },
        { parentId: pb, slug: `${p}-tools` },
      ]);
      const [, child] = await seed(tx, [
        { parentId: keptParent!, slug: `${p}-bits` },
        { parentId: renamedParent!, slug: `${p}-bits` },
      ]);
      await tx.migrate('up');
      expect(await slugOf(tx, renamedParent!)).toBe(`${p}-pb-${p}-tools`);
      expect(await slugOf(tx, child!)).toBe(`${p}-pb-${p}-tools-${p}-bits`);
    });
  });

  it('(s) every record row starts unannounced, with its legacy redirect never disabled', async () => {
    await inTransaction(async (tx) => {
      await atPreviousMigration(tx);
      const p = prefix();
      const [pa, pb] = await twoParents(tx, p);
      const ids = await seed(tx, [
        { parentId: pa, slug: `${p}-dup` },
        { parentId: pb, slug: `${p}-dup` },
        { slug: `${p}-Odd`, sortOrder: 3 },
      ]);
      await tx.migrate('up');
      const rows = await renamesOf(tx, ids);
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        expect(row.announced_at).toBeNull();
        expect(row.announcing_at).toBeNull();
        expect(row.legacy_redirect_disabled_at).toBeNull();
        expect(row.legacy_redirect_revert).toBeNull();
      }
    });
  });

  it('(t) the pre-upgrade queries of data-model §5b agree with the migration', async () => {
    await inTransaction(async (tx) => {
      await atPreviousMigration(tx);
      const p = prefix();
      const [a, b, c] = await seed(tx, [
        { slug: `${p}-a`, sortOrder: 4, createdAt: at(0) },
        { slug: `${p}-b`, sortOrder: 4, createdAt: at(1) },
        { slug: `${p}-c`, sortOrder: 9, createdAt: at(2) },
      ]);
      const ids = [
        a!,
        b!,
        c!,
        ...(await seed(tx, [
          // A tie: under siblings at an equal sort_order.
          { parentId: a!, slug: `${p}-kit` },
          { parentId: b!, slug: `${p}-kit` },
          // A case-only pair, no tie.
          { parentId: a!, slug: `${p}-Bits`, sortOrder: 1 },
          { parentId: c!, slug: `${p}-bits`, sortOrder: 1 },
          // Outside the grammar, alone.
          { parentId: c!, slug: `${p}-wiertarki.html`, sortOrder: 2 },
        ])),
      ];
      const grammar = await tx.run<{ id: string }>(
        `select id, parent_category_id, slug from categories
          where deleted_at is null and slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$'
          order by slug`,
      );
      const pairs = await tx.run<{ key: string; id: string; other_id: string; tie: boolean }>(`
        with recursive t as (
          select id, slug, is_active as reachable, array[sort_order] as sort_path, array[id] as id_path
          from categories where parent_category_id is null and deleted_at is null
          union all
          select c.id, c.slug, c.is_active and t.reachable, t.sort_path || c.sort_order, t.id_path || c.id
          from categories c join t on c.parent_category_id = t.id where c.deleted_at is null
        )
        select lower(a.slug) as key, a.id, b.id as other_id,
               (a.reachable and b.reachable
                and a.sort_path[d.i] = b.sort_path[d.i]) as tie
        from t a
        join t b on lower(a.slug) = lower(b.slug) and a.id < b.id
        cross join lateral (
          select min(i) as i from generate_series(1, least(cardinality(a.id_path), cardinality(b.id_path))) i
          where a.id_path[i] is distinct from b.id_path[i]
        ) d
        order by key`);
      await tx.migrate('up');
      const rows = await renamesOf(tx, ids);
      const ours = new Set(ids);
      expect(grammar.filter((row) => ours.has(row.id)).map((row) => row.id).sort()).toEqual(
        rows.filter((row) => row.reason.startsWith('grammar')).map((row) => row.category_id).sort(),
      );
      const fixturePairs = pairs.filter((pair) => ours.has(pair.id) && ours.has(pair.other_id));
      expect(fixturePairs).toHaveLength(2);
      for (const pair of fixturePairs) {
        const recorded = rows.filter((row) => row.category_id === pair.id || row.category_id === pair.other_id);
        expect(recorded.length).toBeGreaterThan(0);
        for (const row of recorded) {
          expect(row.tie, `${pair.key}`).toBe(pair.tie);
          // Ruling Q1 (2026-12-21): a tied row names the pair's other member, as the query does.
          const other = row.category_id === pair.id ? pair.other_id : pair.id;
          expect(row.tie_category_id, `${pair.key}`).toBe(pair.tie ? other : null);
        }
      }
      expect(fixturePairs.map((pair) => pair.tie).sort()).toEqual([false, true]);
    });
  });

  it('(y) created_at is compared to the microsecond, as the §5b SQL compares it', async () => {
    await inTransaction(async (tx) => {
      await atPreviousMigration(tx);
      const p = prefix();
      // Two parents at an equal sort_order, created in one millisecond: the earlier by a microsecond
      // has the higher id, so a millisecond comparison would let the id decide the other way.
      const tail = randomUUID().slice(-12);
      const earlierParent = `ffffffff-0000-4000-8000-${tail}`;
      const laterParent = `00000000-0000-4000-8000-${tail}`;
      const underEarlier = `fffffffe-0000-4000-8000-${tail}`;
      const underLater = `00000001-0000-4000-8000-${tail}`;
      await seed(tx, [
        { id: earlierParent, slug: `${p}-earlier`, createdAt: '2026-01-01T00:00:03.000001Z', sortOrder: 1 },
        { id: laterParent, slug: `${p}-later`, createdAt: '2026-01-01T00:00:03.000002Z', sortOrder: 1 },
        { id: underEarlier, parentId: earlierParent, slug: `${p}-Narzedzia`, createdAt: at(3) },
        { id: underLater, parentId: laterParent, slug: `${p}-Narzedzia`, createdAt: at(3) },
      ]);
      await tx.migrate('up');
      const rows = await renamesOf(tx, [underEarlier, underLater]);
      expect(rows.find((row) => row.legacy_redirect)?.category_id).toBe(underEarlier);
      expect(await slugOf(tx, underEarlier)).toBe(`${p}-narzedzia`);
    });
  });

  it('(x) up → down → an import re-creates an old spelling → up: the newer holder takes the legacy redirect, the older flag is cleared', async () => {
    await inTransaction(async (tx) => {
      await atPreviousMigration(tx);
      const p = prefix();
      const [first] = await seed(tx, [{ slug: `${p}-Odd`, sortOrder: 3 }]);
      await tx.migrate('up');
      expect((await renamesOf(tx, [first!]))[0]).toMatchObject({ old_slug: `${p}-Odd`, legacy_redirect: true });
      await tx.migrate('down');
      // After the rollback an import gives another category the same out-of-grammar spelling.
      const [second] = await seed(tx, [{ slug: `${p}-Odd`, sortOrder: 4 }]);
      await tx.migrate('up');
      const rows = await renamesOf(tx, [first!, second!]);
      expect(rows.find((row) => row.category_id === second)).toMatchObject({ old_slug: `${p}-Odd`, legacy_redirect: true });
      expect(rows.find((row) => row.category_id === first)).toMatchObject({ old_slug: `${p}-Odd`, legacy_redirect: false });
      expect(rows.filter((row) => row.legacy_redirect)).toHaveLength(1);
    });
  });

  it('(w) up() locks categories in share row exclusive mode before it reads the tree (review of PR #2719, item 4)', async () => {
    await inTransaction(async (tx) => {
      await atPreviousMigration(tx);
      const statements: string[] = [];
      class Recording extends Migration20261217T205641CatalogCategoryUrlKeys {
        override execute(sql: Parameters<Migration20261217T205641CatalogCategoryUrlKeys['execute']>[0], params?: unknown[]) {
          statements.push(String(sql).replace(/\s+/g, ' ').trim());
          return super.execute(sql, params as never);
        }
      }
      const migration = new Recording(tx.em.getDriver(), tx.em.config);
      migration.setTransactionContext(tx.em.getTransactionContext()!);
      await migration.up();
      const lock = statements.findIndex((sql) => /^lock table "categories" in share row exclusive mode;?$/i.test(sql));
      const read = statements.findIndex((sql) => /^select "id", "parent_category_id", "slug"/.test(sql));
      expect(lock, statements.join('\n')).toBeGreaterThanOrEqual(0);
      expect(read).toBeGreaterThan(lock);
      // Held until the transaction ends: a concurrent insert of an old instance waits for the swap.
      const held = await tx.run<{ mode: string }>(
        `select mode from pg_locks where locktype = 'relation' and relation = 'categories'::regclass and pid = pg_backend_pid() and granted`,
      );
      expect(held.map((row) => row.mode)).toContain('ShareRowExclusiveLock');
    });
  });

  it('(v) up → down → up succeeds; the second up records nothing and changes no slug; after down the old spelling is no stored slug', async () => {
    await inTransaction(async (tx) => {
      await atPreviousMigration(tx);
      const p = prefix();
      const [pa, pb] = await twoParents(tx, p);
      const ids = await seed(tx, [
        { slug: `${p}-Odd`, sortOrder: 3 },
        { parentId: pa, slug: `${p}-dup` },
        { parentId: pb, slug: `${p}-dup` },
      ]);
      await tx.migrate('up');
      const record = await renamesOf(tx, ids);
      const slugs = await Promise.all(ids.map((id) => slugOf(tx, id)));
      await tx.migrate('down');
      expect(await tx.run(`select 1 from "categories" where "slug" = ? and "deleted_at" is null`, [`${p}-Odd`])).toEqual([]);
      await tx.migrate('up');
      expect(await renamesOf(tx, ids)).toEqual(record);
      expect(await Promise.all(ids.map((id) => slugOf(tx, id)))).toEqual(slugs);
    });
  });
});
