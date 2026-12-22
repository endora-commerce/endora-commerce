import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { CommandBus } from '../../../src/commands/index.js';
import { CatalogBulkImportService } from '../../../../packages/modules/catalog/dist/backend/services/catalog-bulk-import.service.js';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { ERROR_CODES, type CatalogBulkImportPort } from '@endora-commerce/contracts';
import { Category } from '../../helpers/package-entities.js';
import { Product } from '../../helpers/package-entities.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';

/**
 * Feature 075 / D-74 — the catalogue half of the bulk import, on this side of
 * the boundary.
 *
 * Four properties, and each of them is something the old `import_export` path
 * either had by accident or did not have at all:
 *
 *  - **within-run parent resolution** worked only because MikroORM's
 *    `FlushMode.AUTO` flushes before a query a pending insert would change.
 *    Nothing in the tree said so. It is an explicit index here, and the test
 *    that a child listed *above* its parent still fails is what proves the index
 *    is ordered rather than a set of every slug in the file;
 *  - **all-or-nothing** for categories — a rejected row applies nothing, which
 *    is the only thing making a corrected re-upload safe (there is no run ledger
 *    and no idempotency key anywhere in the platform); products apply **per
 *    product** since feature 174 (one `product.scoped_values.import` each);
 *  - **one audit row per run** (categories) or per product, and none when the
 *    run applied nothing. The old
 *    path wrote no audit row at all, and `check:command-coverage` could not see
 *    that, because `em.create` and a field assignment are not in its vocabulary;
 *  - **the default sales-channel binding** for created categories (Principle
 *    XII), which the CSV path has never performed — so every category ever
 *    imported was invisible in every channel.
 */
describe('CatalogBulkImportService — one Command per run [real DB]', () => {
  let h: BackendServerHandle;
  let service: CatalogBulkImportService;
  /** Feature 174 (T084) — the products half needs the scoped import's deps: the composed port. */
  let products: CatalogBulkImportPort;

  beforeAll(async () => {
    h = await setupBackendServer();
    const commandBus = new CommandBus(h.orm, h.auditLogService, h.eventBus);
    service = new CatalogBulkImportService(commandBus, h.salesChannels.membershipService);
    products = (h.container.cradle as unknown as { catalogBulkImportPort: CatalogBulkImportPort }).catalogBulkImportPort;
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const run = async <T>(what: string, fn: () => Promise<T>): Promise<T> =>
    withSystemScope(`feature 075 D-74 test — ${what}`, fn);

  const auditCount = async (action: string): Promise<number> =>
    h.em().count(AuditLogEntry, { action });

  it('resolves a parent introduced by an earlier row in the same run', async () => {
    const report = await run('within-run parent', () =>
      service.importCategories([
        { slug: 'bi-root', parentSlug: null, sortOrder: 1, name: { 'en-US': 'BI root' } },
        { slug: 'bi-child', parentSlug: 'bi-root', sortOrder: 2, name: { 'en-US': 'BI child' } },
      ]),
    );

    expect(report).toEqual({ imported: 2, errors: [] });
    const root = await h.em().findOneOrFail(Category, { slug: 'bi-root' });
    const child = await h.em().findOneOrFail(Category, { slug: 'bi-child' });
    expect(child.parentCategoryId).toBe(root.id);
    expect(child.sortOrder).toBe(2);
  });

  it('refuses a child listed above its parent, and applies neither row', async () => {
    const before = await auditCount('catalog.categories.import');

    const report = await run('child above parent', () =>
      service.importCategories([
        { slug: 'bi-early', parentSlug: 'bi-late', sortOrder: 0, name: { 'en-US': 'Early' } },
        { slug: 'bi-late', parentSlug: null, sortOrder: 0, name: { 'en-US': 'Late' } },
      ]),
    );

    expect(report.imported).toBe(0);
    expect(report.errors).toEqual([{ index: 0, reason: 'unknown parent_slug: bi-late' }]);
    // Neither row lands — not the rejected one and not the valid one below it.
    expect(await h.em().findOne(Category, { slug: 'bi-early' })).toBeNull();
    expect(await h.em().findOne(Category, { slug: 'bi-late' })).toBeNull();
    // And nothing was applied, so there is nothing to audit.
    expect(await auditCount('catalog.categories.import')).toBe(before);
  });

  it('writes exactly one audit row for a run, whatever the row count', async () => {
    const before = await auditCount('catalog.categories.import');

    await run('audit row count', () =>
      service.importCategories([
        { slug: 'bi-a', parentSlug: null, sortOrder: 0, name: { 'en-US': 'A' } },
        { slug: 'bi-b', parentSlug: null, sortOrder: 0, name: { 'en-US': 'B' } },
        { slug: 'bi-c', parentSlug: 'bi-a', sortOrder: 0, name: { 'en-US': 'C' } },
      ]),
    );

    expect(await auditCount('catalog.categories.import')).toBe(before + 1);
    const rows = await h
      .em()
      .find(AuditLogEntry, { action: 'catalog.categories.import' }, { orderBy: { actedAt: 'desc' } });
    expect((rows[0]?.stateAfter as { rows?: number } | null)?.rows).toBe(3);
  });

  it('binds a created category to the default sales channel (Principle XII)', async () => {
    await run('channel binding', () =>
      service.importCategories([
        { slug: 'bi-bound', parentSlug: null, sortOrder: 0, name: { 'en-US': 'Bound' } },
      ]),
    );

    const created = await h.em().findOneOrFail(Category, { slug: 'bi-bound' });
    const links = (await h
      .em()
      .getConnection()
      .execute('select sales_channel_id from sales_channel_categories where category_id = ?', [
        created.id,
      ])) as Array<{ sales_channel_id: string }>;
    expect(links).toHaveLength(1);
  });

  // Issue #2428 — the bind ran after the import's commit, so a bind that threw
  // on row N left N..end committed with no channel, and a re-import (which
  // matches by slug and binds only new ids) never bound them.
  it('binds inside the import: a bind that fails applies no row of the run', async () => {
    const membership = h.salesChannels.membershipService;
    let calls = 0;
    const failingSecond = {
      bindToDefaultIfEmpty: async (...args: Parameters<typeof membership.bindToDefaultIfEmpty>) => {
        calls += 1;
        if (calls === 2) throw new Error('bind refused (test)');
        return membership.bindToDefaultIfEmpty(...args);
      },
    };
    const commandBus = new CommandBus(h.orm, h.auditLogService, h.eventBus);
    const failing = new CatalogBulkImportService(commandBus, failingSecond as never);

    await expect(
      run('bind fails on row 2', () =>
        failing.importCategories([
          { slug: 'bi-rollback-1', parentSlug: null, sortOrder: 0, name: { 'en-US': 'One' } },
          { slug: 'bi-rollback-2', parentSlug: null, sortOrder: 0, name: { 'en-US': 'Two' } },
        ]),
      ),
    ).rejects.toThrow('bind refused (test)');

    expect(await h.em().count(Category, { slug: { $in: ['bi-rollback-1', 'bi-rollback-2'] } })).toBe(0);
  });

  it('a retry after a failed bind binds every category it creates', async () => {
    await run('retry after the failed bind', () =>
      service.importCategories([
        { slug: 'bi-rollback-1', parentSlug: null, sortOrder: 0, name: { 'en-US': 'One' } },
        { slug: 'bi-rollback-2', parentSlug: null, sortOrder: 0, name: { 'en-US': 'Two' } },
      ]),
    );
    for (const slug of ['bi-rollback-1', 'bi-rollback-2']) {
      const created = await h.em().findOneOrFail(Category, { slug });
      const links = (await h
        .em()
        .getConnection()
        .execute('select sales_channel_id from sales_channel_categories where category_id = ?', [created.id])) as unknown[];
      expect(links).toHaveLength(1);
    }
  });

  // Issue #2680 (owner ruling (a)) — a category the import creates under a parent takes the
  // parent's channels, as `category.create` does; the default bind then binds only a category the
  // copy left in none. A parent created earlier in the same file is bound first.
  it('a created child copies its parent’s channels, also from a parent created in the same file', async () => {
    const connection = h.em().getConnection();
    const channelsOf = async (slug: string): Promise<string[]> =>
      (
        (await connection.execute(
          `select m.sales_channel_id::text as id from sales_channel_categories m
             join categories c on c.id = m.category_id where c.slug = ? order by 1`,
          [slug],
        )) as Array<{ id: string }>
      ).map((row) => row.id);

    await run('the parent', () => service.importCategories([{ slug: 'bi-chan-root', parentSlug: null, name: { 'en-US': 'Root' } }]));
    // The parent leaves the default channel and is on one other channel only.
    const other = randomUUID();
    await connection.execute(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency,
                                   active, created_at, updated_at)
       values (?, ?, '{"en-US":"2680 import"}'::jsonb, 'en-US', '["en-US"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [other, `c2680-import-${other.slice(0, 8)}`],
    );
    try {
      await connection.execute(
        `delete from sales_channel_categories where category_id = (select id from categories where slug = 'bi-chan-root')`,
      );
      await connection.execute(
        `insert into sales_channel_categories (sales_channel_id, category_id)
         select ?, id from categories where slug = 'bi-chan-root'`,
        [other],
      );

      await run('a child and a grandchild of it', () =>
        service.importCategories([
          { slug: 'bi-chan-child', parentSlug: 'bi-chan-root', name: { 'en-US': 'Child' } },
          { slug: 'bi-chan-grandchild', parentSlug: 'bi-chan-child', name: { 'en-US': 'Grandchild' } },
        ]),
      );
      expect(await channelsOf('bi-chan-child')).toEqual([other]);
      expect(await channelsOf('bi-chan-grandchild')).toEqual([other]);
    } finally {
      await connection.execute(`delete from sales_channels where id = ?`, [other]);
    }
  });

  // A parent on no channel has nothing to copy: the child is bound to the default channel alone,
  // as a root is, and the parent stays on none (#2871 review).
  it('a child of a parent on no channel is bound to the default channel alone', async () => {
    const connection = h.em().getConnection();
    await run('the parent', () => service.importCategories([{ slug: 'bi-bare-root', parentSlug: null, name: { 'en-US': 'Bare' } }]));
    await connection.execute(
      `delete from sales_channel_categories where category_id = (select id from categories where slug = 'bi-bare-root')`,
    );

    await run('a child of it', () =>
      service.importCategories([{ slug: 'bi-bare-child', parentSlug: 'bi-bare-root', name: { 'en-US': 'Child' } }]),
    );

    const channels = async (slug: string): Promise<Array<{ id: string; isDefault: boolean }>> =>
      (await connection.execute(
        `select m.sales_channel_id::text as id, s.system_default as "isDefault" from sales_channel_categories m
           join categories c on c.id = m.category_id join sales_channels s on s.id = m.sales_channel_id
          where c.slug = ?`,
        [slug],
      )) as Array<{ id: string; isDefault: boolean }>;
    const child = await channels('bi-bare-child');
    expect(child).toHaveLength(1);
    expect(child[0]!.isDefault).toBe(true);
    expect(await channels('bi-bare-root')).toEqual([]);
  });

  it('a re-import binds an existing category that is in no channel', async () => {
    const em = h.em().fork();
    const orphan = em.create(Category, { slug: 'bi-unbound', sortOrder: 0, name: { 'en-US': 'Unbound' } });
    await em.flush();
    await run('re-import over an unbound category', () =>
      service.importCategories([{ slug: 'bi-unbound', name: { 'en-US': 'Unbound again' } }]),
    );
    const links = (await h
      .em()
      .getConnection()
      .execute('select sales_channel_id from sales_channel_categories where category_id = ?', [orphan.id])) as unknown[];
    expect(links).toHaveLength(1);
  });

  it('updates an existing category rather than creating a second one', async () => {
    await run('seed the update target', () =>
      service.importCategories([
        { slug: 'bi-update', parentSlug: null, sortOrder: 1, name: { 'en-US': 'First' } },
      ]),
    );
    await run('update it', () =>
      service.importCategories([
        {
          slug: 'bi-update',
          parentSlug: null,
          sortOrder: 7,
          name: { 'en-US': 'Second' },
          isActive: false,
        },
      ]),
    );

    const rows = await h.em().find(Category, { slug: 'bi-update' });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.sortOrder).toBe(7);
    expect(rows[0]?.name['en-US']).toBe('Second');
    expect(rows[0]?.isActive).toBe(false);
  });

  // Issue #2657 — a file whose parent links, applied together with the
  // existing tree, would form a cycle is refused `CATEGORY_MOVE_CYCLE` on each
  // row that closes it, and applies nothing.
  describe('parent cycles (#2657)', () => {
    const roots = async (what: string, slugs: string[]) => {
      const report = await run(`seed ${what}`, () =>
        service.importCategories(slugs.map((slug) => ({ slug, parentSlug: null, sortOrder: 0, name: { 'en-US': slug } }))),
      );
      expect(report.errors).toEqual([]);
    };
    const parentSlugOf = async (slug: string): Promise<string | null> => {
      const em = h.em().fork();
      const category = await em.findOneOrFail(Category, { slug });
      if (category.parentCategoryId == null) return null;
      return (await em.findOneOrFail(Category, { id: category.parentCategoryId })).slug;
    };
    const refusedRows = (report: { errors: Array<{ index: number; code?: string; reason: string }> }) =>
      report.errors.map(({ index, code, reason }) => ({ index, code, coded: reason.startsWith(`${ERROR_CODES.CATEGORY_MOVE_CYCLE}: `) }));
    const cycle = (index: number) => ({ index, code: ERROR_CODES.CATEGORY_MOVE_CYCLE, coded: true });
    const row = (slug: string, parentSlug: string | null) => ({ slug, parentSlug, sortOrder: 0, name: { 'en-US': slug } });

    it('refuses an A↔B swap of two existing categories in one file', async () => {
      await roots('swap', ['bi-cyc-a', 'bi-cyc-b']);
      const before = await auditCount('catalog.categories.import');

      const report = await run('swap', () => service.importCategories([row('bi-cyc-a', 'bi-cyc-b'), row('bi-cyc-b', 'bi-cyc-a')]));

      expect(report.imported).toBe(0);
      expect(refusedRows(report)).toEqual([cycle(0), cycle(1)]);
      expect([await parentSlugOf('bi-cyc-a'), await parentSlugOf('bi-cyc-b')]).toEqual([null, null]);
      expect(await auditCount('catalog.categories.import')).toBe(before);
    });

    it('refuses a longer cycle A → B → C → A', async () => {
      await roots('three', ['bi-cyc3-a', 'bi-cyc3-b', 'bi-cyc3-c']);

      const report = await run('three-cycle', () =>
        service.importCategories([row('bi-cyc3-a', 'bi-cyc3-b'), row('bi-cyc3-b', 'bi-cyc3-c'), row('bi-cyc3-c', 'bi-cyc3-a')]),
      );

      expect(report.imported).toBe(0);
      expect(refusedRows(report)).toEqual([cycle(0), cycle(1), cycle(2)]);
      expect(await parentSlugOf('bi-cyc3-a')).toBeNull();
    });

    it('refuses a row that closes a cycle with an existing parent link the file does not name', async () => {
      await roots('existing link', ['bi-cyce-a']);
      await run('seed child', () => service.importCategories([row('bi-cyce-b', 'bi-cyce-a')]));

      const report = await run('close over the existing link', () => service.importCategories([row('bi-cyce-a', 'bi-cyce-b')]));

      expect(report.imported).toBe(0);
      expect(refusedRows(report)).toEqual([cycle(0)]);
      expect([await parentSlugOf('bi-cyce-a'), await parentSlugOf('bi-cyce-b')]).toEqual([null, 'bi-cyce-a']);
    });

    it('refuses a row that names its own category as its parent', async () => {
      await roots('self', ['bi-cycs-a']);

      const report = await run('self parent', () => service.importCategories([row('bi-cycs-a', 'bi-cycs-a')]));

      expect(report.imported).toBe(0);
      expect(refusedRows(report)).toEqual([cycle(0)]);
      expect(await parentSlugOf('bi-cycs-a')).toBeNull();
    });

    it('accepts a re-parenting that only looks like a cycle against the old tree', async () => {
      await roots('reparent', ['bi-cycr-a']);
      await run('seed child', () => service.importCategories([row('bi-cycr-b', 'bi-cycr-a')]));

      // b is under a; the file puts a under b and makes b a root.
      const report = await run('reparent', () => service.importCategories([row('bi-cycr-a', 'bi-cycr-b'), row('bi-cycr-b', null)]));

      expect(report).toEqual({ imported: 2, errors: [] });
      expect([await parentSlugOf('bi-cycr-a'), await parentSlugOf('bi-cycr-b')]).toEqual(['bi-cycr-b', null]);
    });
  });

  // Feature 174 (T084, `contracts/import-profiles-and-csv.md` §2): products apply per product.
  it('applies each product row on its own: an unknown SKU is a row error and the other rows apply', async () => {
    const beforeAudit = await auditCount('product.scoped_values.import');

    const report = await run('unknown sku', () =>
      products.importProducts([
        { sku: 'EXAMPLE-BLUE-002', cells: [{ scope: { level: 'global' }, field: 'name', op: { op: 'set', value: 'Applied beside a bad row' } }] },
        { sku: 'BI-NO-SUCH-SKU', cells: [{ scope: { level: 'global' }, field: 'name', op: { op: 'set', value: 'Will fail' } }] },
      ]),
    );

    expect(report.imported).toBe(1);
    expect(report.errors).toEqual([{ index: 1, reason: 'unknown sku: BI-NO-SUCH-SKU' }]);
    const reloaded = await h.em().fork().findOneOrFail(Product, { sku: 'EXAMPLE-BLUE-002' });
    expect(reloaded.name).toBe('Applied beside a bad row');
    expect(await auditCount('product.scoped_values.import')).toBe(beforeAudit + 1);
  });

  it('applies a valid product run and audits it once per product', async () => {
    const beforeAudit = await auditCount('product.scoped_values.import');

    const report = await run('valid product run', () =>
      products.importProducts([
        {
          sku: 'EXAMPLE-SIMPLE-001',
          status: 'active',
          visibility: 'public',
          cells: [
            { scope: { level: 'global' }, field: 'name', op: { op: 'set', value: 'Bulk renamed' } },
            { scope: { level: 'global' }, field: 'description', op: { op: 'set', value: 'Bulk described.' } },
          ],
        },
      ]),
    );

    expect(report).toEqual({ imported: 1, errors: [] });
    const reloaded = await h.em().fork().findOneOrFail(Product, { sku: 'EXAMPLE-SIMPLE-001' });
    expect(reloaded.name).toBe('Bulk renamed');
    expect(reloaded.description).toBe('Bulk described.');
    expect(await auditCount('product.scoped_values.import')).toBe(beforeAudit + 1);
  });

  it('audits nothing for an empty run', async () => {
    const beforeCategories = await auditCount('catalog.categories.import');
    const beforeProducts = await auditCount('catalog.products.import');

    expect(await run('empty categories', () => service.importCategories([]))).toEqual({
      imported: 0,
      errors: [],
    });
    expect(await run('empty products', () => products.importProducts([]))).toEqual({
      imported: 0,
      errors: [],
    });

    expect(await auditCount('catalog.categories.import')).toBe(beforeCategories);
    expect(await auditCount('catalog.products.import')).toBe(beforeProducts);
  });
});
