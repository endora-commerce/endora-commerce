import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { CommandBus } from '../../../src/commands/index.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import {
  CATEGORY_URL_KEY_LOCK_PREFIX,
  CategoryUrlKeyService,
} from '../../../../packages/modules/catalog/dist/backend/services/category-url-key.service.js';
import {
  makeDeleteCategoryCommand,
  makeSetCategoryUrlKeysCommand,
  makeUpdateCategoryCommand,
} from '../../../../packages/modules/catalog/dist/backend/commands/category.commands.js';
import { CatalogBulkImportService } from '../../../../packages/modules/catalog/dist/backend/services/catalog-bulk-import.service.js';

/**
 * Feature 214 (coordinator ruling after PR #2809) — a category key write that times out on its
 * category row lock or on a key's advisory lock (5 s each) lost the lock to another single write of
 * the same category or key. It is refused `409 CATEGORY_URL_KEY_WRITE_CONTENDED`, which a retry
 * resolves, instead of Postgres `55P03` answering `500 INTERNAL`. A categories file that meets it is
 * refused as a whole with the same code.
 *
 * Another transaction holds the row or the key lock while the Commands run through the Command Bus
 * with a writer whose row and key waits are shortened to 200 ms.
 */
describe('214 — a key write that loses its row or key lock is refused CATEGORY_URL_KEY_WRITE_CONTENDED', () => {
  let h: BackendServerHandle;
  let bus: CommandBus;
  const writer = new CategoryUrlKeyService({ keyLockTimeout: '200ms' });
  const p = `t214w${randomUUID().replace(/-/g, '').slice(0, 8)}`;
  const channelId = randomUUID();
  const categoryId = randomUUID();

  const sql = async (statement: string, params: unknown[] = []): Promise<void> => {
    await h.orm.em.fork().getConnection().execute(statement, params);
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    bus = new CommandBus(h.orm, h.auditLogService, h.eventBus);
    await sql(
      `insert into "sales_channels" ("id", "code", "name", "default_language", "languages", "default_currency", "created_at", "updated_at")
       values (?, ?, '{"en-US":"T214"}'::jsonb, 'en-US', '["en-US"]'::jsonb, 'PLN', now(), now())`,
      [channelId, `${p}-web`],
    );
    await sql(
      `insert into "categories" ("id", "name", "slug", "sort_order", "is_active", "custom_field_values", "created_at", "updated_at")
       values (?, '{"en-US":"T214"}'::jsonb, ?, 0, true, '{}'::jsonb, now(), now())`,
      [categoryId, `${p}-stored`],
    );
  }, 120_000);

  afterAll(async () => {
    await sql(`delete from "category_url_keys" where "category_id" = ?`, [categoryId]);
    await sql(`delete from "categories" where "id" = ? or "slug" like ?`, [categoryId, `${p}-%`]);
    await sql(`delete from "sales_channels" where "id" = ?`, [channelId]);
    await teardownBackendServer(h);
  });

  /** Runs `work` while another transaction holds what `hold` takes; answers its result or error. */
  async function whileHeld(hold: (holder: EntityManager) => Promise<unknown>, work: () => Promise<unknown>): Promise<unknown> {
    return h.orm.em.fork().transactional(async (holder) => {
      await hold(holder);
      return withSystemScope('feature 214 test — a contended key write', work).then(
        (result: unknown) => result,
        (error: unknown) => error,
      );
    });
  }

  const holdKey = (key: string) => (holder: EntityManager) =>
    holder.execute('select pg_advisory_xact_lock(hashtextextended(?, 0))', [`${CATEGORY_URL_KEY_LOCK_PREFIX}${key}`]);
  const holdRow = (holder: EntityManager) => holder.execute(`select 1 from "categories" where "id" = ? for update`, [categoryId]);

  function expectContended(error: unknown): void {
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).statusCode).toBe(409);
    expect((error as HttpError).code).toBe(ERROR_CODES.CATEGORY_URL_KEY_WRITE_CONTENDED);
  }

  const storedSlug = async (): Promise<string | undefined> => {
    const rows = await h.orm.em.fork().getConnection().execute<Array<{ slug: string }>>(`select "slug" from "categories" where "id" = ?`, [categoryId]);
    return rows[0]?.slug;
  };

  const update = (slug: string) =>
    makeUpdateCategoryCommand(
      {
        linkableAssets: () => {
          throw new Error('not reached');
        },
        urlKeys: writer,
      },
      { categoryId, patch: { slug } },
    ) as Command<unknown>;

  it('an update whose new key another write holds the lock of (PATCH …/categories/:id)', async () => {
    expectContended(await whileHeld(holdKey(`${p}-wanted`), () => bus.run(update(`${p}-wanted`))));
    expect(await storedSlug()).toBe(`${p}-stored`);
  }, 30_000);

  it('an update while another write holds the category row', async () => {
    expectContended(await whileHeld(holdRow, () => bus.run(update(`${p}-other`))));
    expect(await storedSlug()).toBe(`${p}-stored`);
  }, 30_000);

  it("the port's setUrlKeys while another write holds the key", async () => {
    const command = makeSetCategoryUrlKeysCommand(
      { urlKeys: writer },
      { categoryId, writes: [{ channelId, languageCode: null, key: `${p}-port` }] },
    ) as Command<unknown>;
    expectContended(await whileHeld(holdKey(`${p}-port`), () => bus.run(command)));
  }, 30_000);

  it('a delete while another write holds the category row', async () => {
    const command = makeDeleteCategoryCommand({ categoryId }, { urlKeys: writer }) as Command<unknown>;
    expectContended(await whileHeld(holdRow, () => bus.run(command)));
    expect(await storedSlug()).toBe(`${p}-stored`);
  }, 30_000);

  it('a small categories file that meets a held key lock is refused as a whole with the same code', async () => {
    const files = new CatalogBulkImportService(bus, h.salesChannels.membershipService, undefined, undefined, writer);
    const outcome = await whileHeld(holdKey(`${p}-file-new`), () =>
      files.importCategories([
        { slug: `${p}-file-new`, name: { 'en-US': 'T214 file' } },
        { id: categoryId, slug: `${p}-stored`, urlKeys: [{ channelId, languageCode: null, key: `${p}-file-key`, column: `urlKey@${p}-web` }] },
      ]),
    );
    expectContended(outcome);
    const rows = await h.orm.em.fork().getConnection().execute<Array<{ n: number }>>(`select count(*)::int as "n" from "categories" where "slug" = ?`, [`${p}-file-new`]);
    expect(rows[0]!.n).toBe(0);
  }, 30_000);

  it('a small file whose key write meets a held category row is refused as a whole too', async () => {
    const files = new CatalogBulkImportService(bus, h.salesChannels.membershipService, undefined, undefined, writer);
    const outcome = await whileHeld(holdRow, () =>
      files.importCategories([
        { id: categoryId, slug: `${p}-stored`, urlKeys: [{ channelId, languageCode: null, key: `${p}-file-key`, column: `urlKey@${p}-web` }] },
      ]),
    );
    expectContended(outcome);
  }, 30_000);

  it('once the other write is done, the same writes go through', async () => {
    await withSystemScope('feature 214 test — after the contended write', () => bus.run(update(`${p}-wanted`)));
    expect(await storedSlug()).toBe(`${p}-wanted`);
  }, 30_000);
});
