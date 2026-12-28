import { describe, expect, it } from 'vitest';
import { ERROR_CODES, type CategoryImportRow } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';

import { CatalogBulkImportService } from './catalog-bulk-import.service.js';

/**
 * Issue #2657 — a categories import refuses a file whose parent links, applied
 * together with the existing tree, would form a cycle: the same
 * `CATEGORY_MOVE_CYCLE` a move through the port or the admin is refused with.
 * The import is all-or-nothing, so such a file applies nothing and names every
 * row whose parent link closes a cycle.
 *
 * The Command runs over a stand-in `em` holding the existing tree, which also
 * records the order of its calls: the check runs after the tree lock is taken.
 */

interface Stored {
  id: string;
  slug: string;
  parentCategoryId: string | null;
  sortOrder: number;
  name: Record<string, string>;
}

function harness(tree: Array<{ slug: string; parent: string | null }>) {
  const calls: string[] = [];
  const categories: Stored[] = tree.map(({ slug }) => ({
    id: `id-${slug}`,
    slug,
    parentCategoryId: null,
    sortOrder: 0,
    name: { 'en-US': slug },
  }));
  for (const { slug, parent } of tree) {
    categories.find((category) => category.slug === slug)!.parentCategoryId = parent === null ? null : `id-${parent}`;
  }
  let flushed = false;
  let audited = false;
  const em = {
    execute: async (sql: string) => {
      calls.push(sql.includes('pg_advisory_xact_lock') ? 'lock' : 'execute');
      return [];
    },
    find: async () => {
      calls.push('find');
      return categories;
    },
    create: (_entity: unknown, data: Omit<Stored, 'parentCategoryId'> & { parentCategoryId?: string }) => {
      const created: Stored = { ...data, parentCategoryId: data.parentCategoryId ?? null };
      categories.push(created);
      return created;
    },
    flush: async () => {
      calls.push('flush');
      flushed = true;
    },
  };
  const commandBus = {
    run: async (command: { run: (ctx: unknown) => Promise<{ result: unknown; skipAudit?: boolean }> }) => {
      const outcome = await command.run({ em, actor: { actorAdminUserId: null } });
      audited = outcome.skipAudit !== true;
      return outcome.result;
    },
  } as unknown as CommandBus;
  const service = new CatalogBulkImportService(commandBus);
  const parentOf = (slug: string): string | null => {
    const parentId = categories.find((category) => category.slug === slug)!.parentCategoryId;
    return parentId === null ? null : categories.find((category) => category.id === parentId)!.slug;
  };
  return {
    service,
    calls,
    parentOf,
    get flushed() {
      return flushed;
    },
    get audited() {
      return audited;
    },
  };
}

const row = (slug: string, parentSlug: string | null): CategoryImportRow => ({
  slug,
  parentSlug,
  sortOrder: 0,
  name: { 'en-US': slug },
});

const cycleCodes = (errors: ReadonlyArray<{ index: number; code?: string; reason: string }>) =>
  errors.map(({ index, code, reason }) => ({ index, code, coded: reason.startsWith(`${ERROR_CODES.CATEGORY_MOVE_CYCLE}: `) }));

describe('CatalogBulkImportService.importCategories — parent cycles (#2657)', () => {
  it('refuses two existing categories swapped as each other’s parent in one file, and applies nothing', async () => {
    const h = harness([
      { slug: 'a', parent: null },
      { slug: 'b', parent: null },
    ]);

    const report = await h.service.importCategories([row('a', 'b'), row('b', 'a')]);

    expect(report.imported).toBe(0);
    expect(cycleCodes(report.errors)).toEqual([
      { index: 0, code: ERROR_CODES.CATEGORY_MOVE_CYCLE, coded: true },
      { index: 1, code: ERROR_CODES.CATEGORY_MOVE_CYCLE, coded: true },
    ]);
    expect(h.flushed).toBe(false);
    expect(h.audited).toBe(false);
    expect([h.parentOf('a'), h.parentOf('b')]).toEqual([null, null]);
  });

  it('refuses a longer cycle A → B → C → A and names each row that closes it', async () => {
    const h = harness([
      { slug: 'a', parent: null },
      { slug: 'b', parent: null },
      { slug: 'c', parent: null },
      { slug: 'd', parent: null },
    ]);

    const report = await h.service.importCategories([row('a', 'b'), row('d', null), row('b', 'c'), row('c', 'a')]);

    expect(report.imported).toBe(0);
    expect(cycleCodes(report.errors)).toEqual([
      { index: 0, code: ERROR_CODES.CATEGORY_MOVE_CYCLE, coded: true },
      { index: 2, code: ERROR_CODES.CATEGORY_MOVE_CYCLE, coded: true },
      { index: 3, code: ERROR_CODES.CATEGORY_MOVE_CYCLE, coded: true },
    ]);
    expect(h.flushed).toBe(false);
  });

  it('refuses a row whose parent link closes a cycle with an existing link the file does not name', async () => {
    // b is already under a; the file moves a under b.
    const h = harness([
      { slug: 'a', parent: null },
      { slug: 'b', parent: 'a' },
    ]);

    const report = await h.service.importCategories([row('a', 'b')]);

    expect(report.imported).toBe(0);
    expect(cycleCodes(report.errors)).toEqual([{ index: 0, code: ERROR_CODES.CATEGORY_MOVE_CYCLE, coded: true }]);
    expect(h.flushed).toBe(false);
    expect(h.parentOf('a')).toBeNull();
  });

  it('refuses a deeper existing chain closed by one row (a → b → c already, file moves a under c)', async () => {
    const h = harness([
      { slug: 'a', parent: null },
      { slug: 'b', parent: 'a' },
      { slug: 'c', parent: 'b' },
    ]);

    const report = await h.service.importCategories([row('a', 'c')]);

    expect(cycleCodes(report.errors)).toEqual([{ index: 0, code: ERROR_CODES.CATEGORY_MOVE_CYCLE, coded: true }]);
    expect(h.flushed).toBe(false);
  });

  it('refuses a row that names its own category as its parent', async () => {
    const h = harness([{ slug: 'a', parent: null }]);

    const report = await h.service.importCategories([row('a', 'a')]);

    expect(report.imported).toBe(0);
    expect(cycleCodes(report.errors)).toEqual([{ index: 0, code: ERROR_CODES.CATEGORY_MOVE_CYCLE, coded: true }]);
    expect(h.flushed).toBe(false);
  });

  it('refuses a cycle through a category the same file creates', async () => {
    const h = harness([{ slug: 'a', parent: null }]);

    const report = await h.service.importCategories([row('n', 'a'), row('a', 'n')]);

    expect(cycleCodes(report.errors)).toEqual([
      { index: 0, code: ERROR_CODES.CATEGORY_MOVE_CYCLE, coded: true },
      { index: 1, code: ERROR_CODES.CATEGORY_MOVE_CYCLE, coded: true },
    ]);
    expect(h.flushed).toBe(false);
  });

  it('accepts a re-parenting that is a cycle against the old tree but acyclic once every row applies', async () => {
    // b is under a. The file moves a under b and makes b a root: against the
    // old tree the first row closes a → b → a; with the second row applied the
    // tree is b → a, which is acyclic.
    const h = harness([
      { slug: 'a', parent: null },
      { slug: 'b', parent: 'a' },
    ]);

    const report = await h.service.importCategories([row('a', 'b'), row('b', null)]);

    expect(report).toEqual({ imported: 2, errors: [] });
    expect(h.flushed).toBe(true);
    expect(h.audited).toBe(true);
    expect([h.parentOf('a'), h.parentOf('b')]).toEqual(['b', null]);
  });

  it('judges a slug named twice by its last row: a cycle a later row undoes is accepted', async () => {
    const h = harness([
      { slug: 'a', parent: null },
      { slug: 'b', parent: null },
    ]);

    const report = await h.service.importCategories([row('a', 'b'), row('b', 'a'), row('a', null)]);

    expect(report).toEqual({ imported: 3, errors: [] });
    expect([h.parentOf('a'), h.parentOf('b')]).toEqual([null, 'a']);
  });

  it('reports a cycle beside an unknown parent in the same report', async () => {
    const h = harness([
      { slug: 'a', parent: null },
      { slug: 'b', parent: null },
    ]);

    const report = await h.service.importCategories([row('a', 'b'), row('b', 'a'), row('c', 'missing')]);

    expect(report.imported).toBe(0);
    expect(report.errors.map(({ index, code }) => ({ index, code }))).toEqual([
      { index: 0, code: ERROR_CODES.CATEGORY_MOVE_CYCLE },
      { index: 1, code: ERROR_CODES.CATEGORY_MOVE_CYCLE },
      { index: 2, code: undefined },
    ]);
  });

  it('checks the tree only after taking the category-tree lock', async () => {
    const h = harness([
      { slug: 'a', parent: null },
      { slug: 'b', parent: null },
    ]);

    await h.service.importCategories([row('a', 'b'), row('b', 'a')]);

    // The two statements before the lock bound its wait, and the one after ends the bound (issue #2811).
    expect(h.calls).toEqual(['execute', 'execute', 'lock', 'execute', 'find']);
  });
});
