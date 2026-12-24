import { randomInt, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { LANDING_FILTER_ATTRIBUTES_MAX, LANDING_FILTER_VALUES_MAX, landingFilterSignature } from '@endora-commerce/contracts';
import { Migration20261222T151149FilterLandingPagesInit } from '@endora-commerce/mod-filter-landing-pages/migrations';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * `specs/218-filter-landing-pages/` T010a — the module's migration creates both tables of
 * `data-model.md` §1 – §2: their columns, unique indexes, checks and the cascade from a page to its
 * versions; a duplicate code per channel, a duplicate signature per (channel, category) and a
 * duplicate slug per (channel, category, language) are refused; `down()` removes both tables.
 *
 * No foreign key leaves the module (Principle I): the channel and the category are ids only.
 * Every write runs inside a transaction that is rolled back.
 */
describe('filter_landing_pages migration (218 T010a)', () => {
  let db: TestDb;

  beforeAll(async () => {
    db = await setupTestDb();
  });

  afterAll(async () => {
    await db.close();
  });

  const tables = async (execute: (sql: string) => Promise<unknown>): Promise<string[]> =>
    (
      (await execute(
        `select table_name from information_schema.tables
          where table_schema = 'public' and table_name in ('filter_landing_pages', 'filter_landing_page_languages')
          order by table_name`,
      )) as Array<{ table_name: string }>
    ).map((row) => row.table_name);

  const columns = async (table: string): Promise<Record<string, { type: string; nullable: boolean; length: number | null }>> => {
    const rows = await db.orm.em.getConnection().execute<
      Array<{ column_name: string; data_type: string; is_nullable: string; character_maximum_length: number | null }>
    >(
      `select column_name, data_type, is_nullable, character_maximum_length from information_schema.columns
        where table_schema = 'public' and table_name = ?`,
      [table],
    );
    return Object.fromEntries(
      rows.map((row) => [row.column_name, { type: row.data_type, nullable: row.is_nullable === 'YES', length: row.character_maximum_length }]),
    );
  };

  it('is registered: the harness database, built from the registry, applied it', async () => {
    const applied = await db.orm.em
      .getConnection()
      .execute<Array<{ name: string }>>(`select name from mikro_orm_migrations where name = ?`, [Migration20261222T151149FilterLandingPagesInit.name]);
    expect(applied.map((row) => row.name)).toEqual(['Migration20261222T151149FilterLandingPagesInit']);
    expect(await tables((sql) => db.orm.em.getConnection().execute(sql))).toEqual(['filter_landing_page_languages', 'filter_landing_pages']);
  });

  it('places the columns of data-model.md §1 on filter_landing_pages', async () => {
    expect(await columns('filter_landing_pages')).toEqual({
      id: { type: 'uuid', nullable: false, length: null },
      sales_channel_id: { type: 'uuid', nullable: false, length: null },
      category_id: { type: 'uuid', nullable: false, length: null },
      code: { type: 'character varying', nullable: false, length: 64 },
      filters: { type: 'jsonb', nullable: false, length: null },
      filter_signature: { type: 'text', nullable: false, length: null },
      is_active: { type: 'boolean', nullable: false, length: null },
      position: { type: 'integer', nullable: false, length: null },
      version: { type: 'integer', nullable: false, length: null },
      created_at: { type: 'timestamp with time zone', nullable: false, length: null },
      updated_at: { type: 'timestamp with time zone', nullable: false, length: null },
    });
  });

  it('places the columns of data-model.md §2 on filter_landing_page_languages', async () => {
    expect(await columns('filter_landing_page_languages')).toEqual({
      id: { type: 'uuid', nullable: false, length: null },
      filter_landing_page_id: { type: 'uuid', nullable: false, length: null },
      sales_channel_id: { type: 'uuid', nullable: false, length: null },
      category_id: { type: 'uuid', nullable: false, length: null },
      language_code: { type: 'character varying', nullable: false, length: 16 },
      slug: { type: 'character varying', nullable: false, length: 160 },
      title: { type: 'character varying', nullable: false, length: 160 },
      meta_description: { type: 'character varying', nullable: true, length: 400 },
      heading: { type: 'character varying', nullable: false, length: 255 },
      intro_content: { type: 'jsonb', nullable: true, length: null },
      footer_content: { type: 'jsonb', nullable: true, length: null },
      content_changed_at: { type: 'timestamp with time zone', nullable: false, length: null },
      created_at: { type: 'timestamp with time zone', nullable: false, length: null },
      updated_at: { type: 'timestamp with time zone', nullable: false, length: null },
    });
  });

  it('references nothing outside the module', async () => {
    const keys = await db.orm.em.getConnection().execute<Array<{ table_name: string; foreign_table: string }>>(
      `select tc.table_name, ccu.table_name as foreign_table
         from information_schema.table_constraints tc
         join information_schema.constraint_column_usage ccu on ccu.constraint_name = tc.constraint_name
        where tc.constraint_type = 'FOREIGN KEY' and tc.table_name in ('filter_landing_pages', 'filter_landing_page_languages')`,
    );
    expect(keys).toEqual([{ table_name: 'filter_landing_page_languages', foreign_table: 'filter_landing_pages' }]);
  });

  it('stores and indexes the longest signature a valid filter set has', async () => {
    // Incompressible text, so the index entry is as large as it can be.
    const text = (length: number) => Array.from({ length }, () => 'abcdefghijklmnopqrstuvwxyz0123456789_'[randomInt(37)]).join('');
    const signature = landingFilterSignature(
      Array.from({ length: LANDING_FILTER_ATTRIBUTES_MAX }, () => ({
        attributeKey: `a${text(63)}`,
        values: Array.from({ length: LANDING_FILTER_VALUES_MAX / LANDING_FILTER_ATTRIBUTES_MAX }, () => text(200)),
      })),
    );
    expect(signature.length).toBe(1867);
    const connection = db.orm.em.getConnection();
    const id = randomUUID();
    await connection.execute(
      `insert into "filter_landing_pages" ("id", "sales_channel_id", "category_id", "code", "filters", "filter_signature", "is_active", "position", "version", "created_at", "updated_at")
       values (?, ?, ?, 'longest', '[{"attributeKey":"a","values":["b"]}]'::jsonb, ?, true, 0, 1, now(), now())`,
      [id, randomUUID(), randomUUID(), signature],
    );
    await connection.execute(`delete from "filter_landing_pages" where "id" = ?`, [id]);
  });

  describe('constraints', () => {
    const channel = randomUUID();
    const category = randomUUID();

    async function page(em: EntityManager, overrides: Partial<Record<'id' | 'channel' | 'category' | 'code' | 'signature' | 'filters', string>> = {}): Promise<string> {
      const id = overrides.id ?? randomUUID();
      await em.execute(
        `insert into "filter_landing_pages" ("id", "sales_channel_id", "category_id", "code", "filters", "filter_signature", "is_active", "position", "version", "created_at", "updated_at")
         values (?, ?, ?, ?, ?::jsonb, ?, true, 0, 1, now(), now())`,
        [
          id,
          overrides.channel ?? channel,
          overrides.category ?? category,
          overrides.code ?? `code-${id.slice(0, 8)}`,
          overrides.filters ?? '[{"attributeKey":"brand","values":["bosch"]}]',
          overrides.signature ?? `brand=${id.slice(0, 8)}`,
        ],
      );
      return id;
    }

    async function version(em: EntityManager, pageId: string, languageCode: string, slug: string, overrides: { channel?: string; category?: string } = {}): Promise<string> {
      const id = randomUUID();
      await em.execute(
        `insert into "filter_landing_page_languages" ("id", "filter_landing_page_id", "sales_channel_id", "category_id", "language_code", "slug", "title", "heading", "content_changed_at", "created_at", "updated_at")
         values (?, ?, ?, ?, ?, ?, 'T', 'H', now(), now(), now())`,
        [id, pageId, overrides.channel ?? channel, overrides.category ?? category, languageCode, slug],
      );
      return id;
    }

    /** Runs `body` in a transaction rolled back afterwards; answers the error it threw, if any. */
    async function inTx(body: (em: EntityManager) => Promise<void>): Promise<unknown> {
      const em = await db.beginTx();
      try {
        await body(em);
        return null;
      } catch (err) {
        return err;
      } finally {
        await db.rollbackTx();
      }
    }

    it('refuses a duplicate code per channel, and allows it on another channel', async () => {
      expect(
        await inTx(async (em) => {
          await page(em, { code: 'drills-bosch' });
          await page(em, { code: 'drills-bosch', channel: randomUUID() });
        }),
      ).toBeNull();
      expect(String(await inTx(async (em) => {
        await page(em, { code: 'drills-bosch' });
        await page(em, { code: 'drills-bosch' });
      }))).toMatch(/duplicate key|unique/i);
    });

    it('refuses a duplicate signature per (channel, category), and allows it on another category', async () => {
      expect(
        await inTx(async (em) => {
          await page(em, { signature: 'brand=bosch' });
          await page(em, { signature: 'brand=bosch', category: randomUUID() });
        }),
      ).toBeNull();
      expect(String(await inTx(async (em) => {
        await page(em, { signature: 'brand=bosch' });
        await page(em, { signature: 'brand=bosch' });
      }))).toMatch(/duplicate key|unique/i);
    });

    it('refuses a filter list of no or more than four attributes', async () => {
      expect(String(await inTx(async (em) => void (await page(em, { filters: '[]' }))))).toMatch(/check constraint/i);
      const five = JSON.stringify(['a', 'b', 'c', 'd', 'e'].map((attributeKey) => ({ attributeKey, values: ['1'] })));
      expect(String(await inTx(async (em) => void (await page(em, { filters: five }))))).toMatch(/check constraint/i);
    });

    it('refuses a duplicate slug per (channel, category, language) — the language in any case', async () => {
      expect(
        await inTx(async (em) => {
          const a = await page(em);
          const b = await page(em);
          await version(em, a, 'pl-PL', 'wiertarki-bosch');
          await version(em, b, 'en-US', 'wiertarki-bosch');
          const c = await page(em, { category: randomUUID() });
          await version(em, c, 'pl-PL', 'wiertarki-bosch', { category: randomUUID() });
        }),
      ).toBeNull();
      expect(String(await inTx(async (em) => {
        const a = await page(em);
        const b = await page(em);
        await version(em, a, 'pl-PL', 'wiertarki-bosch');
        await version(em, b, 'PL-pl', 'wiertarki-bosch');
      }))).toMatch(/duplicate key|unique/i);
    });

    it('refuses two versions of one language on one page, in any case', async () => {
      expect(String(await inTx(async (em) => {
        const a = await page(em);
        await version(em, a, 'pl-PL', 'one');
        await version(em, a, 'pl-pl', 'two');
      }))).toMatch(/duplicate key|unique/i);
    });

    it('deletes a page\'s versions with it', async () => {
      expect(
        await inTx(async (em) => {
          const a = await page(em);
          await version(em, a, 'pl-PL', 'one');
          await version(em, a, 'en-US', 'two');
          await em.execute(`delete from "filter_landing_pages" where "id" = ?`, [a]);
          const left = await em.execute<Array<{ n: string }>>(
            `select count(*)::text as n from "filter_landing_page_languages" where "filter_landing_page_id" = ?`,
            [a],
          );
          expect(left[0]!.n).toBe('0');
        }),
      ).toBeNull();
    });
  });

  it('down() removes both tables', async () => {
    const em = await db.beginTx();
    try {
      const migration = new Migration20261222T151149FilterLandingPagesInit(em.getDriver(), em.config);
      await migration.down();
      for (const query of migration.getQueries()) await em.execute(query as string);
      expect(await tables((sql) => em.execute(sql))).toEqual([]);
    } finally {
      await db.rollbackTx();
    }
  });
});
