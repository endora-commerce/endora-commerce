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
  CATEGORY_URL_KEY_NAMESPACE_LOCK_KEY,
  CategoryUrlKeyService,
  lockCategoryUrlKeyNamespace,
} from '../../../../packages/modules/catalog/dist/backend/services/category-url-key.service.js';
import {
  makeCreateCategoryCommand,
  makeDeleteCategoryCommand,
  makeSetCategoryUrlKeysCommand,
  makeUpdateCategoryCommand,
} from '../../../../packages/modules/catalog/dist/backend/commands/category.commands.js';
import { CatalogBulkImportService } from '../../../../packages/modules/catalog/dist/backend/services/catalog-bulk-import.service.js';

/**
 * Feature 214 (review of PR #2797, follow-up) — every category key writer takes the category key
 * namespace shared and waits for it at most `lock_timeout` (30 s); a categories file past the lock
 * bound holds it exclusively for its whole run. A writer that runs out of that wait is refused
 * `409 CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS`, which says why, instead of a bare Postgres
 * `lock_not_available` (`55P03`) that the error envelope answers `500 INTERNAL`.
 *
 * Every Command an admin route or the command port runs — `category.create` (`POST`),
 * `category.update` (`PATCH`), `category.delete` (`DELETE`) and `category.url_keys.set` (the port's
 * `setUrlKeys`) — and a categories file small enough to take the namespace shared are run through
 * the Command Bus with a writer whose namespace wait is shortened to 200 ms, while another
 * transaction holds the namespace exclusively the way a large categories file does.
 */
describe('214 — a key write that times out waiting for a categories file is refused IMPORT_IN_PROGRESS', () => {
  let h: BackendServerHandle;
  let bus: CommandBus;
  const writer = new CategoryUrlKeyService({ namespaceLockTimeout: '200ms' });
  const p = `t214i${randomUUID().replace(/-/g, '').slice(0, 8)}`;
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

  /** Runs `command` while another transaction holds the namespace exclusively; answers what it threw. */
  async function whileImporting(command: Command<unknown>): Promise<unknown> {
    return h.orm.em.fork().transactional(async (importing) => {
      await lockCategoryUrlKeyNamespace(importing);
      return withSystemScope('feature 214 test — a key write during a categories file', () => bus.run(command)).then(
        () => null,
        (error: unknown) => error,
      );
    });
  }

  function expectImportInProgress(error: unknown): void {
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).statusCode).toBe(409);
    expect((error as HttpError).code).toBe(ERROR_CODES.CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS);
  }

  const storedSlug = async (): Promise<string | undefined> => {
    const rows = await h.orm.em.fork().getConnection().execute<Array<{ slug: string }>>(`select "slug" from "categories" where "id" = ?`, [categoryId]);
    return rows[0]?.slug;
  };

  it('the create Command (POST …/categories)', async () => {
    const command = makeCreateCategoryCommand(
      { mergeCustomFields: async (current) => current, urlKeys: writer },
      { name: { 'en-US': 'T214 new' }, slug: `${p}-created` },
    );
    expectImportInProgress(await whileImporting(command as Command<unknown>));
  }, 30_000);

  it('the update Command (PATCH …/categories/:id), and nothing is written', async () => {
    const command = makeUpdateCategoryCommand(
      {
        linkableAssets: () => {
          throw new Error('not reached');
        },
        urlKeys: writer,
      },
      { categoryId, patch: { slug: `${p}-renamed`, channelUrlKeys: [{ channelId, key: `${p}-web-key` }] } },
    );
    expectImportInProgress(await whileImporting(command as Command<unknown>));
    expect(await storedSlug()).toBe(`${p}-stored`);
  }, 30_000);

  it('the delete Command (DELETE …/categories/:id), and the category stays', async () => {
    const command = makeDeleteCategoryCommand({ categoryId }, { urlKeys: writer });
    expectImportInProgress(await whileImporting(command as Command<unknown>));
    expect(await storedSlug()).toBe(`${p}-stored`);
  }, 30_000);

  it("the port's setUrlKeys Command (category.url_keys.set)", async () => {
    const command = makeSetCategoryUrlKeysCommand(
      { urlKeys: writer },
      { categoryId, writes: [{ channelId, languageCode: null, key: `${p}-port-key` }] },
    );
    expectImportInProgress(await whileImporting(command as Command<unknown>));
  }, 30_000);

  it('a smaller categories file (the shared path) is refused as a whole, CATEGORIES_IMPORT_IN_PROGRESS, and imports nothing', async () => {
    const files = new CatalogBulkImportService(bus, h.salesChannels.membershipService, undefined, undefined, writer);
    const outcome = await h.orm.em.fork().transactional(async (importing) => {
      await lockCategoryUrlKeyNamespace(importing);
      return withSystemScope('feature 214 test — a small file during a large one', () =>
        files.importCategories([
          { slug: `${p}-small-new`, name: { 'en-US': 'T214 small' } },
          { id: categoryId, slug: `${p}-stored`, urlKeys: [{ channelId, languageCode: null, key: `${p}-file-key`, column: `urlKey@${p}-web` }] },
        ]),
      ).then(
        (report: unknown) => report,
        (error: unknown) => error,
      );
    });
    expect(outcome).toBeInstanceOf(HttpError);
    expect((outcome as HttpError).statusCode).toBe(409);
    expect((outcome as HttpError).code).toBe(ERROR_CODES.CATEGORIES_IMPORT_IN_PROGRESS);
    expect(await storedSlug()).toBe(`${p}-stored`);
    const created = await h.orm.em.fork().getConnection().execute<Array<{ n: number }>>(`select count(*)::int as "n" from "categories" where "slug" = ?`, [`${p}-small-new`]);
    expect(created[0]!.n).toBe(0);
  }, 30_000);

  it('a smaller file whose only rows change keys of existing categories is refused the same way', async () => {
    const files = new CatalogBulkImportService(bus, h.salesChannels.membershipService, undefined, undefined, writer);
    const outcome = await h.orm.em.fork().transactional(async (importing) => {
      await lockCategoryUrlKeyNamespace(importing);
      return withSystemScope('feature 214 test — a small key-only file during a large one', () =>
        files.importCategories([
          { id: categoryId, slug: `${p}-stored`, urlKeys: [{ channelId, languageCode: null, key: `${p}-file-key`, column: `urlKey@${p}-web` }] },
        ]),
      ).then(
        (report: unknown) => report,
        (error: unknown) => error,
      );
    });
    expect(outcome).toBeInstanceOf(HttpError);
    expect((outcome as HttpError).code).toBe(ERROR_CODES.CATEGORIES_IMPORT_IN_PROGRESS);
  }, 30_000);

  it('once the file is done, the same write goes through', async () => {
    const command = makeSetCategoryUrlKeysCommand(
      { urlKeys: writer },
      { categoryId, writes: [{ channelId, languageCode: null, key: `${p}-after` }] },
    );
    const result = await withSystemScope('feature 214 test — after the categories file', () => bus.run(command));
    expect(result.outcomes).toEqual([{ channelId, languageCode: null, key: `${p}-after`, written: true }]);
  }, 30_000);

  /**
   * Coordinator ruling on PR-6 — a write whose keys all equal the stored ones takes no namespace and
   * no key lock, so an ordinary edit (the editor always sends the URL key) does not wait for a large
   * categories file. Runs after the case above, which gave the category its Channel key.
   */
  it('an update whose slug and Channel key are unchanged goes through at once while a file holds the namespace', async () => {
    const patient = new CategoryUrlKeyService({ namespaceLockTimeout: '3s' });
    const command = makeUpdateCategoryCommand(
      {
        linkableAssets: () => {
          throw new Error('not reached');
        },
        urlKeys: patient,
      },
      {
        categoryId,
        patch: { slug: `${p}-stored`, channelUrlKeys: [{ channelId, key: `${p}-after` }], name: { 'en-US': 'T214 renamed' } },
      },
    );
    const started = Date.now();
    expect(await whileImporting(command as Command<unknown>)).toBeNull();
    expect(Date.now() - started).toBeLessThan(1_000);
    const rows = await h.orm.em.fork().getConnection().execute<Array<{ name: Record<string, string> }>>(`select "name" from "categories" where "id" = ?`, [categoryId]);
    expect(rows[0]!.name['en-US']).toBe('T214 renamed');
  }, 30_000);

  it('the same update with a changed slug still waits and is refused CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS', async () => {
    const command = makeUpdateCategoryCommand(
      {
        linkableAssets: () => {
          throw new Error('not reached');
        },
        urlKeys: writer,
      },
      { categoryId, patch: { slug: `${p}-changed`, name: { 'en-US': 'T214 again' } } },
    );
    expectImportInProgress(await whileImporting(command as Command<unknown>));
    expect(await storedSlug()).toBe(`${p}-stored`);
  }, 30_000);

  /**
   * Coordinator ruling on PR-6 — a categories file past the lock bound waits for the namespace
   * exclusively; one that runs out of that wait is refused as a whole,
   * `409 CATEGORIES_IMPORT_IN_PROGRESS`, never a 500 and never a row error.
   */
  const largeFile = (tag: string) =>
    Array.from({ length: 65 }, (_, i) => ({ slug: `${p}-${tag}-${i}`, name: { 'en-US': `T214 ${tag} ${i}` } }));

  async function largeFileWhile(hold: (holder: EntityManager) => Promise<unknown>, tag: string): Promise<unknown> {
    const files = new CatalogBulkImportService(bus, h.salesChannels.membershipService, undefined, undefined, writer);
    return h.orm.em.fork().transactional(async (holder) => {
      await hold(holder);
      return withSystemScope('feature 214 test — a large file waiting', () => files.importCategories(largeFile(tag))).then(
        (report: unknown) => report,
        (error: unknown) => error,
      );
    });
  }

  const created = async (tag: string): Promise<number> => {
    const rows = await h.orm.em.fork().getConnection().execute<Array<{ n: number }>>(`select count(*)::int as "n" from "categories" where "slug" like ?`, [`${p}-${tag}-%`]);
    return rows[0]!.n;
  };

  function expectFileRefused(error: unknown): void {
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).statusCode).toBe(409);
    expect((error as HttpError).code).toBe(ERROR_CODES.CATEGORIES_IMPORT_IN_PROGRESS);
  }

  it('a large file waiting for another large file is refused as a whole, CATEGORIES_IMPORT_IN_PROGRESS', async () => {
    expectFileRefused(await largeFileWhile((holder) => lockCategoryUrlKeyNamespace(holder), 'second'));
    expect(await created('second')).toBe(0);
  }, 30_000);

  it('a large file waiting for a single key write in flight is refused the same way', async () => {
    expectFileRefused(
      await largeFileWhile(
        (holder) => holder.execute('select pg_advisory_xact_lock_shared(hashtextextended(?, 0))', [CATEGORY_URL_KEY_NAMESPACE_LOCK_KEY]),
        'behind',
      ),
    );
    expect(await created('behind')).toBe(0);
  }, 30_000);
});
