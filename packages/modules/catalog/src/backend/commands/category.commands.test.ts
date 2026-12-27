import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, type UpdateCategoryRequest } from '@endora-commerce/contracts';
import { withCallerOptions, type CommandContext } from '@endora-commerce/platform/commands';
import { Category } from '../entities/category.entity.js';
import { CategoryUpgradeSlugRename } from '../entities/category-upgrade-slug-rename.entity.js';
import { CatalogCategoryCommandService } from '../services/catalog-category-command-port.js';
import type { CategoryAdminService } from '../services/category-admin.service.js';
import type { CategoryUrlKeyEffects, CategoryUrlKeyService } from '../services/category-url-key.service.js';
import {
  makeCreateCategoryCommand,
  makeDeleteCategoryCommand,
  makeDisableFormerSpellingCommand,
  makeUndoDisableFormerSpellingCommand,
  makeSetCategoryUrlKeysCommand,
  makeSetCategoryInventoryThresholdsCommand,
  makeUpdateCategoryCommand,
  type UpdateCategoryCommandInput,
} from './category.commands.js';

/**
 * `specs/186-aggregate-ports/` US8 (issue #1826) — the pieces of the Category
 * aggregate's Commands and port that need no database: the threshold Command's
 * "nothing changed, nothing recorded" (research R-20.3), the copy a custom-field
 * merge is handed, and the port's call-level refusals, raised before the runner
 * is reached. The writes themselves are `[PG]`:
 * `backend/test/contract/catalog/catalog-category-command-port.test.ts`.
 */

const ID = '00000000-0000-4000-8000-0000000c0001';
const WEB = '00000000-0000-4000-8000-0000000000c1';
const HOLDER = '00000000-0000-4000-8000-0000000c0009';

/**
 * Feature 214 — a stand-in for the one key writer (`CategoryUrlKeyService`, proved against the
 * database in `backend/test/integration/catalog/category-url-key-writer.test.ts`): it answers the
 * effects it is given and records its calls.
 */
function fakeWriter(
  options: { effects?: Partial<CategoryUrlKeyEffects>; refuse?: Error; onCreate?: () => void; released?: CategoryUrlKeyEffects['before']['urlKeys'] } = {},
) {
  const effects = (slug: string): CategoryUrlKeyEffects => ({
    changed: false,
    slugChanged: false,
    keysChanged: false,
    before: { slug, urlKeys: [] },
    after: { slug, urlKeys: [] },
    outcomes: [],
    ...options.effects,
  });
  return {
    createCategory: vi.fn(async (_em: EntityManager, init: Partial<Category>, slug: string) => {
      if (options.refuse) throw options.refuse;
      options.onCreate?.();
      const e = effects(slug);
      return { category: Object.assign(new Category(), init, { slug }), effects: { after: e.after, outcomes: e.outcomes } };
    }),
    lockAndCheck: vi.fn(async () => {
      if (options.refuse) throw options.refuse;
      return effects('bolts');
    }),
    releaseAll: vi.fn(async () => options.released ?? []),
  } satisfies Pick<CategoryUrlKeyService, 'createCategory' | 'lockAndCheck' | 'releaseAll'>;
}

function categoryRow(overrides: Partial<Category> = {}): Category {
  return Object.assign(new Category(), {
    id: ID,
    parentCategoryId: null,
    name: { en: 'Bolts' },
    slug: 'bolts',
    sortOrder: 0,
    isActive: true,
    customFieldValues: { note: 'kept' },
    inventoryThresholdHigh: 10,
    inventoryThresholdMedium: null,
    inventoryThresholdLow: 1,
    deletedAt: null,
    ...overrides,
  });
}

function contextFor(row: Category): { ctx: CommandContext; flush: ReturnType<typeof vi.fn> } {
  const flush = vi.fn(async () => undefined);
  const em = { findOne: vi.fn(async () => row), count: vi.fn(async () => 0), execute: vi.fn(async () => []), flush } as unknown as EntityManager;
  return {
    ctx: { em, actor: { actorAdminUserId: null, impersonatedCustomerAccountId: null, kind: 'system' } },
    flush,
  };
}

describe('category.inventory_thresholds.set', () => {
  it('records the three columns before and after', async () => {
    const row = categoryRow();
    const { ctx, flush } = contextFor(row);
    const outcome = await makeSetCategoryInventoryThresholdsCommand({ categoryId: ID, patch: { high: 20, medium: 5 } }).run(ctx);
    expect(outcome.skipAudit).toBeUndefined();
    expect(outcome.before).toEqual({ inventoryThresholdHigh: 10, inventoryThresholdMedium: null, inventoryThresholdLow: 1 });
    expect(outcome.after).toEqual({ inventoryThresholdHigh: 20, inventoryThresholdMedium: 5, inventoryThresholdLow: 1 });
    // The Command's own, and the one that ends its bounded wait (issue #2949).
    expect(flush).toHaveBeenCalledTimes(2);
  });

  it('writes and records nothing for a patch that changes nothing', async () => {
    const row = categoryRow();
    const { ctx, flush } = contextFor(row);
    const command = withCallerOptions(
      makeSetCategoryInventoryThresholdsCommand({ categoryId: ID, patch: { high: 10, medium: null } }),
      { source: 'inventory' },
    );
    const outcome = await command.run(ctx);
    expect(outcome.skipAudit).toBe(true);
    expect(outcome.after).toBeUndefined();
    expect(flush).not.toHaveBeenCalled();
  });

  it('refuses a malformed id 404 before reading', async () => {
    const { ctx } = contextFor(categoryRow());
    await expect(
      makeSetCategoryInventoryThresholdsCommand({ categoryId: 'nope', patch: { high: 1 } }).run(ctx),
    ).rejects.toMatchObject({ statusCode: 404, code: ERROR_CODES.NOT_FOUND });
  });
});

describe('category.update — what the entry records', () => {
  /**
   * One write per member of the admin `PATCH`, each on its own, so no field can change without the
   * entry showing it. `satisfies` holds the list to the contract: a new member fails the type-check
   * here until it is given a case. `null` marks the one that is an instruction, not a field.
   */
  const PARENT = '00000000-0000-4000-8000-0000000c0002';
  const IMAGE = '00000000-0000-4000-8000-0000000a0001';
  const FIELD_WRITES = {
    parentCategoryId: { patch: { parentCategoryId: PARENT }, shows: { parentCategoryId: PARENT } },
    name: { patch: { name: { en: 'Nuts' } }, shows: { name: { en: 'Nuts' } } },
    slug: { patch: { slug: 'nuts' }, shows: { slug: 'nuts', changedFields: ['slug', 'urlKeys'] } },
    sortOrder: { patch: { sortOrder: 7 }, shows: { sortOrder: 7 } },
    isActive: { patch: { isActive: false }, shows: { isActive: false } },
    mainImageAssetId: { patch: { mainImageAssetId: IMAGE }, shows: { mainImageAssetId: IMAGE } },
    customFieldValues: { patch: {}, customFields: async () => ({ note: 'new' }), shows: { changedCustomFields: ['note'] } },
    channelUrlKeys: {
      patch: { channelUrlKeys: [{ channelId: WEB, languageCode: null, key: 'bolts-web' }] },
      shows: { changedFields: ['urlKeys'] },
    },
    confirmRedirectShadows: null,
  } satisfies Record<
    keyof UpdateCategoryRequest,
    (Omit<UpdateCategoryCommandInput, 'categoryId'> & { shows: Record<string, unknown> }) | null
  >;

  it.each(Object.entries(FIELD_WRITES).flatMap(([field, write]) => (write ? [{ field, ...write }] : [])))(
    'records a write of $field alone as a change',
    async ({ shows, ...write }) => {
      const row = categoryRow();
      const { ctx } = contextFor(row);
      const parent = categoryRow({ id: PARENT });
      vi.mocked(ctx.em.findOne).mockImplementation((async (_entity: unknown, where: { id: string }) => (where.id === ID ? row : parent)) as never);
      vi.mocked(ctx.em.count).mockResolvedValue(1);
      const writer = fakeWriter({ effects: { changed: true, keysChanged: true } });
      // The real writer stores the Global key on the row it re-reads.
      const lockAndCheck = writer.lockAndCheck.getMockImplementation()!;
      writer.lockAndCheck.mockImplementation(async () => {
        const { slug }: UpdateCategoryCommandInput['patch'] = write.patch;
        if (slug !== undefined) row.slug = slug;
        return lockAndCheck();
      });
      const linkableAssets = () => ({ findById: async () => ({ id: IMAGE }), visibleToCaller: async () => new Set([IMAGE]) }) as never;
      const outcome = await makeUpdateCategoryCommand({ linkableAssets, urlKeys: writer }, { categoryId: ID, ...write }).run(ctx);
      expect(outcome.after).toMatchObject(shows);
      for (const [key, value] of Object.entries(shows)) expect(outcome.before?.[key]).not.toEqual(value);
    },
  );

  it('names the main image among the changed fields when a key is written with it, and shows it cleared', async () => {
    const outcome = await makeUpdateCategoryCommand(
      { linkableAssets: () => ({}) as never, urlKeys: fakeWriter({ effects: { changed: true, keysChanged: true } }) },
      {
        categoryId: ID,
        patch: { mainImageAssetId: null, channelUrlKeys: [{ channelId: WEB, languageCode: null, key: 'bolts-web' }] },
      },
    ).run(contextFor(categoryRow({ mainImageAssetId: IMAGE })).ctx);
    expect(outcome.before).toMatchObject({ mainImageAssetId: IMAGE });
    expect(outcome.after).toMatchObject({ mainImageAssetId: null, changedFields: ['mainImageAssetId', 'urlKeys'] });
  });
});

describe('category.update — the custom-field merge', () => {
  it('hands the merge a copy of the stored bag and stores its answer', async () => {
    const row = categoryRow();
    const stored = row.customFieldValues;
    const { ctx } = contextFor(row);
    const merge = vi.fn(async (current: Record<string, unknown>) => {
      current['note'] = 'mutated in place';
      return { ...current, extra: 1 };
    });
    await makeUpdateCategoryCommand(
      { linkableAssets: () => ({}) as never },
      { categoryId: ID, patch: {}, customFields: merge },
    ).run(ctx);
    expect(stored).toEqual({ note: 'kept' });
    expect(row.customFieldValues).toEqual({ note: 'mutated in place', extra: 1 });
  });

  it('names the custom fields whose value changed, sorted, and never a value (issue #1972)', async () => {
    const row = categoryRow({ customFieldValues: { note: 'S1972-OLD', kept: { a: 1, b: [2] }, gone: 'S1972-GONE' } });
    const { ctx } = contextFor(row);
    const outcome = await makeUpdateCategoryCommand(
      { linkableAssets: () => ({}) as never },
      {
        categoryId: ID,
        patch: {},
        // The merge changes its copy in place, nested values included; the names still come out right.
        customFields: async (current) => {
          (current['kept'] as { b: number[] }).b = [2];
          return { kept: { b: [2], a: 1 }, note: 'S1972-NEW', extra: 'S1972-ADDED', cleared: null };
        },
      },
    ).run(ctx);
    expect(outcome.before).not.toHaveProperty('changedCustomFields');
    expect(outcome.after).toMatchObject({ changedCustomFields: ['extra', 'gone', 'note'] });
    expect(JSON.stringify([outcome.before, outcome.after])).not.toContain('S1972');
  });

  it('names a nested value the merge changed in place (issue #1972)', async () => {
    const row = categoryRow({ customFieldValues: { tags: ['a'] } });
    const { ctx } = contextFor(row);
    const outcome = await makeUpdateCategoryCommand(
      { linkableAssets: () => ({}) as never },
      {
        categoryId: ID,
        patch: {},
        customFields: async (current) => {
          (current['tags'] as string[]).push('b');
          return current;
        },
      },
    ).run(ctx);
    expect(outcome.after).toMatchObject({ changedCustomFields: ['tags'] });
  });

  it('names no custom field when none changed, or when the write carries none (issue #1972)', async () => {
    const deps = { linkableAssets: () => ({}) as never };
    const same = await makeUpdateCategoryCommand(deps, { categoryId: ID, patch: {}, customFields: async (c) => ({ ...c }) }).run(
      contextFor(categoryRow()).ctx,
    );
    expect(same.after).not.toHaveProperty('changedCustomFields');
    const other = await makeUpdateCategoryCommand(deps, { categoryId: ID, patch: { sortOrder: 4 } }).run(contextFor(categoryRow()).ctx);
    expect(other.after).not.toHaveProperty('changedCustomFields');
  });

  it('names the custom fields beside a key write too (issue #1972)', async () => {
    const outcome = await makeUpdateCategoryCommand(
      { linkableAssets: () => ({}) as never, urlKeys: fakeWriter({ effects: { changed: true, keysChanged: true } }) },
      {
        categoryId: ID,
        patch: { channelUrlKeys: [{ channelId: WEB, languageCode: null, key: 'bolts-web' }] },
        customFields: async (current) => ({ ...current, note: 'new' }),
      },
    ).run(contextFor(categoryRow()).ctx);
    expect(outcome.after).toMatchObject({ changedFields: ['urlKeys'], changedCustomFields: ['note'] });
  });

  it('takes the category-tree lock before it reads anything when it moves a category under a parent (issue #1999)', async () => {
    const calls: string[] = [];
    const parent = categoryRow({ id: '00000000-0000-4000-8000-0000000c0002' });
    const em = {
      execute: vi.fn(async (sql: string, params: unknown[]) => {
        calls.push(`execute ${sql} ${JSON.stringify(params)}`);
        return [];
      }),
      findOne: vi.fn(async (_entity: unknown, where: { id: string }) => {
        calls.push(`findOne ${where.id}`);
        return where.id === ID ? categoryRow() : parent;
      }),
      count: vi.fn(async () => 1),
      flush: vi.fn(async () => undefined),
    } as unknown as EntityManager;
    const ctx: CommandContext = { em, actor: { actorAdminUserId: null, impersonatedCustomerAccountId: null, kind: 'system' } };
    await makeUpdateCategoryCommand(
      { linkableAssets: () => ({}) as never },
      { categoryId: ID, patch: { parentCategoryId: parent.id } },
    ).run(ctx);
    // The wait is bounded, and the bound is the lock's alone (issue #2811).
    // The Command's own bound comes first (issue #2949); the lock then puts back what it found.
    expect(calls.slice(0, 6)).toEqual([
      'execute select current_setting(\'lock_timeout\') as "value" undefined',
      `execute select set_config('lock_timeout', ?, true) ["30s"]`,
      'execute select current_setting(\'lock_timeout\') as "value" undefined',
      `execute select set_config('lock_timeout', ?, true) ["30s"]`,
      'execute select pg_advisory_xact_lock(hashtextextended(?, 0)) ["catalog.category-tree"]',
      `execute select set_config('lock_timeout', ?, true) ["0"]`,
    ]);
    expect(calls.filter((c) => c.startsWith('execute'))).toHaveLength(7);

    // A write that does not move the category under a parent takes no lock.
    calls.length = 0;
    for (const patch of [{ sortOrder: 2 }, { parentCategoryId: null }]) {
      await makeUpdateCategoryCommand({ linkableAssets: () => ({}) as never }, { categoryId: ID, patch }).run(ctx);
    }
    expect(calls.filter((c) => c.includes('pg_advisory_xact_lock'))).toEqual([]);
  });

  it.each([
    ['55P03', { code: ERROR_CODES.CATEGORY_TREE_BUSY, statusCode: 409 }],
    ['57014', { code: '57014' }],
  ])('a move whose tree lock fails with %s (issue #2811)', async (code, expected) => {
    const findOne = vi.fn();
    const em = {
      execute: vi.fn(async (sql: string) => {
        if (sql.includes('pg_advisory_xact_lock')) throw Object.assign(new Error('lock'), { code });
        return [];
      }),
      findOne,
    } as unknown as EntityManager;
    const move = makeUpdateCategoryCommand(
      { linkableAssets: () => ({}) as never },
      { categoryId: ID, patch: { parentCategoryId: '00000000-0000-4000-8000-0000000c0002' } },
    ).run({ em, actor: { actorAdminUserId: null, impersonatedCustomerAccountId: null, kind: 'system' } });
    await expect(move).rejects.toMatchObject(expected);
    expect(findOne).not.toHaveBeenCalled();
  });

  it('announces category.updated.v1 for the subtree re-index and the navigation flush', () => {
    const command = makeUpdateCategoryCommand({ linkableAssets: () => ({}) as never }, { categoryId: ID, patch: {} });
    expect(command.event?.(categoryRow())).toMatchObject({
      eventName: 'category.updated.v1',
      payload: { categoryId: ID },
    });
  });
});

describe('category.create — the default-channel bind and the event (issues #1970, #1971)', () => {
  function createContext(): { ctx: CommandContext; calls: string[] } {
    const calls: string[] = [];
    const em = { execute: vi.fn(async () => []), flush: vi.fn(async () => undefined) } as unknown as EntityManager;
    return {
      ctx: { em, actor: { actorAdminUserId: 'admin-1', impersonatedCustomerAccountId: null, kind: 'admin' } },
      calls,
    };
  }
  /** Feature 214 — the key writer creates the row; a fake that records the write as the flush did. */
  const writerFor = (calls: string[]) => fakeWriter({ onCreate: () => calls.push('flush') });

  it('binds the new category to the default channel on the Command’s own manager, after the row is written', async () => {
    const { ctx, calls } = createContext();
    const bindToDefaultIfEmpty = vi.fn(async () => {
      calls.push('bind');
      return { changed: true };
    });
    const command = makeCreateCategoryCommand(
      { mergeCustomFields: async (current) => current, salesChannelMembership: { bindToDefaultIfEmpty, copyMemberships: vi.fn() }, urlKeys: writerFor(calls) },
      { name: { en: 'Bolts' }, slug: 'bolts' },
    );
    const outcome = await command.run(ctx);
    expect(bindToDefaultIfEmpty).toHaveBeenCalledWith('category', outcome.result.id, {
      em: ctx.em,
      actorAdminUserId: 'admin-1',
    });
    expect(calls).toEqual(['flush', 'bind']);
  });

  // Issue #2680 (ruling (a)) — a new child category copies its parent's channel
  // assignments, so a subcategory created on a channel that lists its categories is on that
  // channel at once. The default-channel bind follows and binds only when the copy left none.
  it('a new child copies its parent’s channels, then the default bind runs; a root copies nothing', async () => {
    const parentId = '00000000-0000-4000-8000-0000000c0002';
    const { ctx, calls } = createContext();
    (ctx as { em: unknown }).em = {
      findOne: vi.fn(async () => categoryRow({ id: parentId })),
      count: vi.fn(async () => 1),
      execute: vi.fn(async () => []),
      flush: vi.fn(async () => undefined),
    };
    const copyMemberships = vi.fn(async () => {
      calls.push('copy');
      return { copied: 2 };
    });
    const bindToDefaultIfEmpty = vi.fn(async () => {
      calls.push('bind');
      return { changed: false };
    });
    const membership = { bindToDefaultIfEmpty, copyMemberships };
    const child = await makeCreateCategoryCommand(
      { mergeCustomFields: async (current) => current, salesChannelMembership: membership, urlKeys: writerFor(calls) },
      { name: { en: 'Hex bolts' }, slug: 'hex-bolts', parentCategoryId: parentId },
    ).run(ctx);
    expect(copyMemberships).toHaveBeenCalledWith('category', parentId, child.result.id, {
      em: ctx.em,
      actorAdminUserId: 'admin-1',
    });
    expect(calls).toEqual(['flush', 'copy', 'bind']);

    calls.length = 0;
    copyMemberships.mockClear();
    await makeCreateCategoryCommand(
      { mergeCustomFields: async (current) => current, salesChannelMembership: membership, urlKeys: writerFor(calls) },
      { name: { en: 'Bolts' }, slug: 'bolts' },
    ).run(ctx);
    expect(copyMemberships).not.toHaveBeenCalled();
    expect(calls).toEqual(['flush', 'bind']);
  });

  it('fails the create when the bind fails, so the transaction rolls back', async () => {
    const { ctx, calls } = createContext();
    const command = makeCreateCategoryCommand(
      {
        mergeCustomFields: async (current) => current,
        urlKeys: writerFor(calls),
        salesChannelMembership: {
          copyMemberships: vi.fn(),
          bindToDefaultIfEmpty: async () => {
            throw new Error('bind refused');
          },
        },
      },
      { name: { en: 'Bolts' }, slug: 'bolts' },
    );
    await expect(command.run(ctx)).rejects.toThrow('bind refused');
  });

  it('announces category.created.v1 for the navigation flush', () => {
    const command = makeCreateCategoryCommand(
      { mergeCustomFields: async (current) => current, urlKeys: fakeWriter() },
      { name: { en: 'Bolts' }, slug: 'bolts' },
    );
    expect(command.event?.(categoryRow())).toMatchObject({
      eventName: 'category.created.v1',
      payload: { categoryId: ID },
    });
  });
});

describe('category.delete — the event (issue #1971)', () => {
  it('announces category.deleted.v1 for the navigation flush and the re-index of its products', () => {
    const command = makeDeleteCategoryCommand({ categoryId: ID });
    expect(command.event?.(categoryRow())).toMatchObject({
      eventName: 'category.deleted.v1',
      payload: { categoryId: ID },
    });
  });
});

describe('214 T017 — the Commands write keys through the one writer', () => {
  const actor = { actorAdminUserId: 'admin-1', impersonatedCustomerAccountId: null, kind: 'admin' } as const;
  const keysAfter = [{ channelId: WEB, languageCode: 'en-US', key: 'bolts-en' }];
  const taken = Object.assign(new Error('taken'), { statusCode: 409, code: ERROR_CODES.CATEGORY_URL_KEY_TAKEN });

  function updateContext(row: Category): CommandContext {
    const em = {
      findOne: vi.fn(async () => row),
      count: vi.fn(async () => 0),
      flush: vi.fn(async () => undefined),
      execute: vi.fn(async () => []),
    } as unknown as EntityManager;
    return { em, actor };
  }

  it('category.create sends slug and channelUrlKeys to the writer in interactive mode, records after.urlKeys and announces the keys', async () => {
    const writer = fakeWriter({ effects: { after: { slug: 'bolts', urlKeys: keysAfter } } });
    const emit = vi.fn();
    const command = makeCreateCategoryCommand(
      { mergeCustomFields: async (current) => current, urlKeys: writer, emit },
      {
        name: { en: 'Bolts' },
        slug: 'bolts',
        channelUrlKeys: [
          { channelId: WEB, languageCode: 'en-US', key: 'bolts-en' },
          { channelId: WEB, key: { inherit: true } },
        ],
      },
      { language: 'pl' },
    );
    const outcome = await command.run({ em: { execute: vi.fn(async () => []), flush: vi.fn(async () => undefined) } as unknown as EntityManager, actor });
    expect(writer.createCategory).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: command.objectId, name: { en: 'Bolts' } }),
      'bolts',
      [
        { channelId: WEB, languageCode: 'en-US', key: 'bolts-en' },
        { channelId: WEB, languageCode: null, key: null },
      ],
      { mode: 'interactive', language: 'pl' },
    );
    expect(outcome.after).toMatchObject({ slug: 'bolts', urlKeys: keysAfter });
    expect(command.event?.(outcome.result)).toMatchObject({ eventName: 'category.created.v1' });
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ eventName: 'category.url_keys.updated.v1', payload: expect.objectContaining({ categoryId: command.objectId }) }));
  });

  it('category.create without channelUrlKeys records no urlKeys and announces no key change', async () => {
    const emit = vi.fn();
    const command = makeCreateCategoryCommand(
      { mergeCustomFields: async (current) => current, urlKeys: fakeWriter(), emit },
      { name: { en: 'Bolts' }, slug: 'bolts' },
    );
    const outcome = await command.run({ em: { execute: vi.fn(async () => []), flush: vi.fn(async () => undefined) } as unknown as EntityManager, actor });
    expect(outcome.after).not.toHaveProperty('urlKeys');
    expect(emit).not.toHaveBeenCalled();
  });

  it('category.create refused by the writer binds nothing', async () => {
    const bindToDefaultIfEmpty = vi.fn(async () => ({ changed: true }));
    const command = makeCreateCategoryCommand(
      { mergeCustomFields: async (current) => current, urlKeys: fakeWriter({ refuse: taken }), salesChannelMembership: { bindToDefaultIfEmpty, copyMemberships: vi.fn() } },
      { name: { en: 'Bolts' }, slug: 'bolts', channelUrlKeys: [{ channelId: WEB, key: 'x' }] },
    );
    await expect(command.run({ em: { execute: vi.fn(async () => []), flush: vi.fn(async () => undefined) } as unknown as EntityManager, actor })).rejects.toBe(taken);
    expect(bindToDefaultIfEmpty).not.toHaveBeenCalled();
  });

  it('category.update with channelUrlKeys only: slug and urlKeys before/after, changedFields, the key event and no category.updated.v1', async () => {
    const row = categoryRow();
    const writer = fakeWriter({
      effects: { changed: true, keysChanged: true, before: { slug: 'bolts', urlKeys: [] }, after: { slug: 'bolts', urlKeys: keysAfter } },
    });
    const emit = vi.fn();
    const command = makeUpdateCategoryCommand(
      { linkableAssets: () => ({}) as never, urlKeys: writer, emit },
      { categoryId: ID, patch: { channelUrlKeys: [{ channelId: WEB, languageCode: 'en-US', key: 'bolts-en' }] } },
    );
    const outcome = await command.run(updateContext(row));
    expect(writer.lockAndCheck).toHaveBeenCalledWith(
      expect.anything(),
      ID,
      [{ channelId: WEB, languageCode: 'en-US', key: 'bolts-en' }],
      { mode: 'interactive' },
    );
    expect(outcome.skipAudit).toBeUndefined();
    expect(outcome.before).toMatchObject({ slug: 'bolts', urlKeys: [] });
    expect(outcome.after).toMatchObject({ slug: 'bolts', urlKeys: keysAfter, changedFields: ['urlKeys'] });
    expect(command.event?.(row)).toMatchObject({ eventName: 'category.url_keys.updated.v1', payload: { categoryId: ID } });
    expect(emit).not.toHaveBeenCalled();
  });

  it('category.update with a Global key change sends it as the Global write and announces both events', async () => {
    const row = categoryRow();
    const writer = fakeWriter({
      effects: { changed: true, slugChanged: true, before: { slug: 'bolts', urlKeys: [] }, after: { slug: 'screws', urlKeys: [] } },
    });
    writer.lockAndCheck.mockImplementation(async () => {
      row.slug = 'screws';
      return {
        changed: true,
        slugChanged: true,
        keysChanged: false,
        before: { slug: 'bolts', urlKeys: [] },
        after: { slug: 'screws', urlKeys: [] },
        outcomes: [],
      };
    });
    const emit = vi.fn();
    const command = makeUpdateCategoryCommand(
      { linkableAssets: () => ({}) as never, urlKeys: writer, emit },
      { categoryId: ID, patch: { slug: 'screws', sortOrder: 3 } },
      { language: 'pl' },
    );
    const outcome = await command.run(updateContext(row));
    expect(writer.lockAndCheck).toHaveBeenCalledWith(expect.anything(), ID, [{ channelId: null, languageCode: null, key: 'screws' }], {
      mode: 'interactive',
      language: 'pl',
    });
    expect(outcome.after).toMatchObject({ slug: 'screws', sortOrder: 3, changedFields: ['slug', 'sortOrder', 'urlKeys'] });
    expect(command.event?.(row)).toMatchObject({ eventName: 'category.updated.v1' });
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ eventName: 'category.url_keys.updated.v1', payload: expect.objectContaining({ categoryId: ID }) }));
  });

  it('a category.update whose keys change nothing and which carries nothing else records and announces nothing', async () => {
    const row = categoryRow();
    const flush = vi.fn(async () => undefined);
    const ctx = { ...updateContext(row), em: { findOne: vi.fn(async () => row), execute: vi.fn(async () => []), flush } as unknown as EntityManager };
    const command = makeUpdateCategoryCommand(
      { linkableAssets: () => ({}) as never, urlKeys: fakeWriter(), emit: vi.fn() },
      { categoryId: ID, patch: { slug: 'bolts', channelUrlKeys: [{ channelId: WEB, key: { inherit: true } }] } },
    );
    const outcome = await command.run(ctx);
    expect(outcome.skipAudit).toBe(true);
    expect(command.event?.(row)).toBeUndefined();
  });

  it('a category.update without key fields does not call the writer, as before', async () => {
    const writer = fakeWriter();
    const command = makeUpdateCategoryCommand({ linkableAssets: () => ({}) as never, urlKeys: writer }, { categoryId: ID, patch: { sortOrder: 2 } });
    const outcome = await command.run(updateContext(categoryRow()));
    expect(writer.lockAndCheck).not.toHaveBeenCalled();
    expect(outcome.after).not.toHaveProperty('urlKeys');
    expect(outcome.after).not.toHaveProperty('changedFields');
  });

  it('category.delete releases the key rows and lists them in before.urlKeys', async () => {
    const released = [{ channelId: WEB, languageCode: null, key: 'bolts-web' }];
    const writer = fakeWriter({ released });
    const outcome = await makeDeleteCategoryCommand({ categoryId: ID }, { urlKeys: writer }).run(updateContext(categoryRow()));
    expect(writer.releaseAll).toHaveBeenCalledWith(expect.anything(), ID);
    expect(outcome.before).toEqual({ name: { en: 'Bolts' }, slug: 'bolts', urlKeys: released });
    const none = await makeDeleteCategoryCommand({ categoryId: ID }, { urlKeys: fakeWriter() }).run(updateContext(categoryRow()));
    expect(none.before).toEqual({ name: { en: 'Bolts' }, slug: 'bolts' });
  });

  it('category.url_keys.set writes in integration mode, answers the outcomes and records { slug, urlKeys } with the issues', async () => {
    const outcomes = [
      { channelId: WEB, languageCode: 'en-US', key: 'bolts-en', written: true as const },
      { channelId: WEB, languageCode: null, key: 'taken', written: false as const, issue: { kind: 'current' as const, heldByCategoryId: HOLDER } },
    ];
    const writer = fakeWriter({
      effects: { changed: true, keysChanged: true, before: { slug: 'bolts', urlKeys: [] }, after: { slug: 'bolts', urlKeys: keysAfter }, outcomes },
    });
    const emit = vi.fn();
    const command = makeSetCategoryUrlKeysCommand(
      { urlKeys: writer, emit },
      {
        categoryId: ID,
        writes: [
          { channelId: WEB, languageCode: 'en-US', key: 'bolts-en' },
          { channelId: WEB, languageCode: null, key: 'taken' },
        ],
      },
    );
    expect(command.action).toBe('category.url_keys.set');
    const outcome = await command.run(updateContext(categoryRow()));
    expect(writer.lockAndCheck).toHaveBeenCalledWith(expect.anything(), ID, expect.any(Array), { mode: 'integration' });
    expect(outcome.result).toEqual({ outcomes });
    expect(outcome.before).toEqual({ slug: 'bolts', urlKeys: [] });
    expect(outcome.after).toEqual({ slug: 'bolts', urlKeys: keysAfter, issues: [{ channelId: WEB, languageCode: null, key: 'taken', issue: outcomes[1]!.issue }] });
    expect(command.event?.(outcome.result)).toMatchObject({ eventName: 'category.url_keys.updated.v1', payload: { categoryId: ID } });
    expect(emit).not.toHaveBeenCalled();
  });

  it('category.url_keys.set that changes nothing records and announces nothing; a Global change also announces category.updated.v1', async () => {
    const unchanged = makeSetCategoryUrlKeysCommand({ urlKeys: fakeWriter(), emit: vi.fn() }, { categoryId: ID, writes: [] });
    const outcome = await unchanged.run(updateContext(categoryRow()));
    expect(outcome.skipAudit).toBe(true);
    expect(unchanged.event?.(outcome.result)).toBeUndefined();

    const emit = vi.fn();
    const global = makeSetCategoryUrlKeysCommand(
      { urlKeys: fakeWriter({ effects: { changed: true, slugChanged: true, after: { slug: 'screws', urlKeys: [] } } }), emit },
      { categoryId: ID, writes: [{ channelId: null, languageCode: null, key: 'screws' }] },
    );
    const done = await global.run(updateContext(categoryRow()));
    expect(global.event?.(done.result)).toMatchObject({ eventName: 'category.url_keys.updated.v1' });
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ eventName: 'category.updated.v1', payload: expect.objectContaining({ categoryId: ID }) }));
  });

  it('category.url_keys.set refuses an unknown category 404 NOT_FOUND before the writer', async () => {
    const writer = fakeWriter();
    const ctx = { em: { findOne: vi.fn(async () => null), execute: vi.fn(async () => []) } as unknown as EntityManager, actor };
    await expect(makeSetCategoryUrlKeysCommand({ urlKeys: writer }, { categoryId: ID, writes: [] }).run(ctx)).rejects.toMatchObject({
      statusCode: 404,
      code: ERROR_CODES.NOT_FOUND,
    });
    expect(writer.lockAndCheck).not.toHaveBeenCalled();
  });
});

describe('214 T071 — category.former_spelling.disable and its undo', () => {
  const actor = { actorAdminUserId: 'admin-1', impersonatedCustomerAccountId: null, kind: 'admin' } as const;
  const RENAME = '00000000-0000-4000-8000-0000000c0071';

  function renameRow(overrides: Partial<CategoryUpgradeSlugRename> = {}): CategoryUpgradeSlugRename {
    return Object.assign(new CategoryUpgradeSlugRename(), {
      id: RENAME,
      categoryId: ID,
      oldSlug: 'Wiertarki_Pro',
      newSlug: 'wiertarki-pro',
      reason: 'grammar',
      tie: false,
      legacyRedirect: true,
      legacyRedirectDisabledAt: null,
      legacyRedirectRevert: null,
      renamedAt: new Date('2026-12-17T00:00:00Z'),
      ...overrides,
    });
  }

  function contextWith(category: Category | null, rename: CategoryUpgradeSlugRename | null) {
    const flush = vi.fn(async () => undefined);
    const em = {
      findOne: vi.fn(async (entity: unknown) => (entity === Category ? category : rename)),
      execute: vi.fn(async () => []),
      flush,
    } as unknown as EntityManager;
    return { ctx: { em, actor } as CommandContext, flush };
  }

  it('switches the row off, never deletes it, records the flag before and after, and announces the key event', async () => {
    const row = renameRow();
    const { ctx, flush } = contextWith(categoryRow(), row);
    const command = makeDisableFormerSpellingCommand({ categoryId: ID, renameId: RENAME });
    expect(command.action).toBe('category.former_spelling.disable');
    const outcome = await command.run(ctx);
    expect(row.legacyRedirect).toBe(false);
    expect(row.legacyRedirectDisabledAt).toBeInstanceOf(Date);
    expect(flush).toHaveBeenCalled();
    expect(outcome.before).toEqual({ renameId: RENAME, categoryId: ID, oldSlug: 'Wiertarki_Pro', legacyRedirect: true });
    expect(outcome.after).toEqual({
      renameId: RENAME,
      categoryId: ID,
      oldSlug: 'Wiertarki_Pro',
      legacyRedirect: false,
      disabledAt: row.legacyRedirectDisabledAt!.toISOString(),
    });
    expect(outcome.result.revert).toEqual({
      recordId: RENAME,
      before: { legacyRedirect: true, legacyRedirectDisabledAt: null },
      after: { legacyRedirect: false, legacyRedirectDisabledAt: row.legacyRedirectDisabledAt!.toISOString() },
    });
    // Review of PR #2719, item 3 — the pre-state is kept in the record row itself (audit-state §4).
    expect(row.legacyRedirectRevert).toEqual(outcome.result.revert);
    expect(command.event?.(outcome.result)).toMatchObject({ eventName: 'category.url_keys.updated.v1', payload: { categoryId: ID } });
  });

  it('refuses an unknown category 404 CATEGORY_NOT_FOUND, and an unknown, foreign or already-disabled row 404 NOT_FOUND', async () => {
    await expect(makeDisableFormerSpellingCommand({ categoryId: ID, renameId: RENAME }).run(contextWith(null, renameRow()).ctx)).rejects.toMatchObject({
      statusCode: 404,
      code: ERROR_CODES.CATEGORY_NOT_FOUND,
    });
    for (const rename of [null, renameRow({ legacyRedirect: false, legacyRedirectDisabledAt: new Date() })]) {
      await expect(makeDisableFormerSpellingCommand({ categoryId: ID, renameId: RENAME }).run(contextWith(categoryRow(), rename).ctx)).rejects.toMatchObject({
        statusCode: 404,
        code: ERROR_CODES.NOT_FOUND,
      });
    }
    await expect(makeDisableFormerSpellingCommand({ categoryId: ID, renameId: 'nope' }).run(contextWith(categoryRow(), renameRow()).ctx)).rejects.toMatchObject({
      statusCode: 404,
      code: ERROR_CODES.NOT_FOUND,
    });
  });

  it('undo restores the flag and clears the timestamp from the revert record the row keeps, and announces the key event', async () => {
    const row = renameRow();
    await makeDisableFormerSpellingCommand({ categoryId: ID, renameId: RENAME }).run(contextWith(categoryRow(), row).ctx);
    const undo = makeUndoDisableFormerSpellingCommand({ categoryId: ID, renameId: RENAME });
    const outcome = await undo.run(contextWith(categoryRow(), row).ctx);
    expect(row.legacyRedirect).toBe(true);
    expect(row.legacyRedirectDisabledAt).toBeNull();
    // Spent: a second undo finds nothing to undo.
    expect(row.legacyRedirectRevert).toBeNull();
    expect(outcome.result.reverted).toEqual([RENAME]);
    expect(undo.event?.(outcome.result)).toMatchObject({ eventName: 'category.url_keys.updated.v1', payload: { categoryId: ID } });
  });

  it('undo refuses a row changed since, and writes nothing', async () => {
    const row = renameRow();
    await makeDisableFormerSpellingCommand({ categoryId: ID, renameId: RENAME }).run(contextWith(categoryRow(), row).ctx);
    row.legacyRedirectDisabledAt = new Date('2030-01-01T00:00:00Z');
    const undo = makeUndoDisableFormerSpellingCommand({ categoryId: ID, renameId: RENAME });
    const outcome = await undo.run(contextWith(categoryRow(), row).ctx);
    expect(outcome.result.conflicts).toEqual([{ recordId: RENAME, reason: 'changed_since_operation' }]);
    expect(row.legacyRedirect).toBe(false);
    expect(outcome.skipAudit).toBe(true);
    expect(undo.event?.(outcome.result)).toBeUndefined();
  });

  it('undo of a row with no kept revert record (never disabled, or already undone) refuses 404 NOT_FOUND and writes nothing', async () => {
    for (const rename of [null, renameRow(), renameRow({ legacyRedirect: false, legacyRedirectDisabledAt: new Date(), legacyRedirectRevert: null })]) {
      const { ctx, flush } = contextWith(categoryRow(), rename);
      await expect(makeUndoDisableFormerSpellingCommand({ categoryId: ID, renameId: RENAME }).run(ctx)).rejects.toMatchObject({
        statusCode: 404,
        code: ERROR_CODES.NOT_FOUND,
      });
      expect(flush).not.toHaveBeenCalled();
    }
  });
});

describe('catalogCategoryCommandPort — call-level refusals', () => {
  const service = {
    create: vi.fn(),
    update: vi.fn(),
    softDelete: vi.fn(),
    setCustomFieldValues: vi.fn(),
    setInventoryThresholds: vi.fn(),
    setUrlKeys: vi.fn(),
  };
  const port = new CatalogCategoryCommandService(() => service as unknown as CategoryAdminService);

  it('214 — setUrlKeys refuses a malformed source or write 422 before the runner, and hands the writes over otherwise', async () => {
    await expect(port.setUrlKeys(ID, [], { source: 'Not A Code' })).rejects.toMatchObject({ statusCode: 422 });
    for (const writes of [[{ channelId: 'nope', languageCode: null, key: 'x' }], [{ channelId: null, key: 'x' }], 'x']) {
      await expect(port.setUrlKeys(ID, writes as never)).rejects.toMatchObject({ statusCode: 422, code: ERROR_CODES.VALIDATION_FAILED });
    }
    expect(service.setUrlKeys).not.toHaveBeenCalled();
    const outcomes = [{ channelId: WEB, languageCode: null, key: 'bolts-web', written: true }];
    service.setUrlKeys.mockResolvedValue({ outcomes });
    const writes = [{ channelId: WEB, languageCode: null, key: 'bolts-web' }];
    await expect(port.setUrlKeys(ID, writes, { source: 'pim' })).resolves.toEqual({ outcomes });
    expect(service.setUrlKeys).toHaveBeenLastCalledWith(ID, writes, { source: 'pim', extensions: undefined });
  });

  it('refuses a malformed source 422 before the runner is reached', async () => {
    await expect(port.delete(ID, { source: 'Not A Code' })).rejects.toMatchObject({
      statusCode: 422,
      code: ERROR_CODES.VALIDATION_FAILED,
    });
    await expect(port.move(ID, { parentId: null }, { source: '' })).rejects.toMatchObject({ statusCode: 422 });
    expect(service.softDelete).not.toHaveBeenCalled();
    expect(service.update).not.toHaveBeenCalled();
  });

  it('refuses an input outside the admin schema 422 with a field error', async () => {
    await expect(port.update(ID, { slug: 'Not Kebab' })).rejects.toMatchObject({
      statusCode: 422,
      code: ERROR_CODES.VALIDATION_FAILED,
      details: [expect.objectContaining({ path: 'slug' })],
    });
    await expect(port.move(ID, { parentId: null, position: 1.5 })).rejects.toMatchObject({ statusCode: 422 });
    await expect(port.setInventoryThresholds(ID, { high: 'x' } as never)).rejects.toMatchObject({ statusCode: 422 });
    expect(service.update).not.toHaveBeenCalled();
    expect(service.setInventoryThresholds).not.toHaveBeenCalled();
  });

  it('refuses a malformed expectedVersion 422, as the Product port does, and otherwise ignores it (issue #1999)', async () => {
    for (const expectedVersion of [-1, 1.5, Number.NaN, '3' as never]) {
      await expect(port.update(ID, { sortOrder: 1 }, { expectedVersion })).rejects.toMatchObject({
        statusCode: 422,
        code: ERROR_CODES.VALIDATION_FAILED,
        details: [{ path: 'expectedVersion', issue: 'invalid_type' }],
      });
      await expect(port.delete(ID, { expectedVersion })).rejects.toMatchObject({ statusCode: 422 });
    }
    expect(service.update).not.toHaveBeenCalled();
    expect(service.softDelete).not.toHaveBeenCalled();

    service.update.mockResolvedValue(categoryRow());
    await port.update(ID, { sortOrder: 1 }, { expectedVersion: 0 });
    await port.update(ID, { sortOrder: 1 }, { expectedVersion: 99 });
    expect(service.update).toHaveBeenLastCalledWith(ID, { sortOrder: 1 }, { source: undefined, extensions: undefined });
  });

  it('treats an undefined custom-field value in update as an absent key, not a clear (issue #1999)', async () => {
    service.update.mockResolvedValue(categoryRow());
    await port.update(ID, { customFieldValues: { note: undefined, other: 'kept', cleared: null } });
    expect(service.update).toHaveBeenLastCalledWith(
      ID,
      { customFieldValues: { other: 'kept', cleared: null } },
      { source: undefined, extensions: undefined },
    );
    // `toHaveBeenLastCalledWith` does not tell an `undefined` value from an absent key.
    expect(Object.keys(service.update.mock.lastCall![1].customFieldValues)).toEqual(['other', 'cleared']);
  });

  it('creates a root category for a parentCategoryId given as undefined (issue #1999)', async () => {
    service.create.mockResolvedValue(categoryRow());
    await port.create({ name: { en: 'Bolts' }, slug: 'bolts', parentCategoryId: undefined });
    expect(service.create).toHaveBeenLastCalledWith(
      { name: { en: 'Bolts' }, slug: 'bolts' },
      { source: undefined, extensions: undefined },
    );
    expect(Object.keys(service.create.mock.lastCall![0])).not.toContain('parentCategoryId');
  });

  it('sets thresholds as before the port: unknown keys ignored, integer strings accepted, a non-integer refused (issue #1999)', async () => {
    service.setInventoryThresholds.mockResolvedValue(categoryRow());
    await port.setInventoryThresholds(ID, { high: 20, lowStock: 3 } as never);
    expect(service.setInventoryThresholds).toHaveBeenLastCalledWith(ID, { high: 20 }, { source: undefined, extensions: undefined });
    await port.setInventoryThresholds(ID, { high: '5', medium: ' 7 ', low: null } as never);
    expect(service.setInventoryThresholds).toHaveBeenLastCalledWith(
      ID,
      { high: 5, medium: 7, low: null },
      { source: undefined, extensions: undefined },
    );
    service.setInventoryThresholds.mockClear();
    for (const high of [1.5, '1.5', 'x', '', true]) {
      await expect(port.setInventoryThresholds(ID, { high } as never)).rejects.toMatchObject({
        statusCode: 422,
        code: ERROR_CODES.VALIDATION_FAILED,
      });
    }
    expect(service.setInventoryThresholds).not.toHaveBeenCalled();
  });

  it('moves as an update of the parent, the sort order only when given', async () => {
    service.update.mockResolvedValue(categoryRow());
    await port.move(ID, { parentId: null }, { source: 'pim' });
    expect(service.update).toHaveBeenLastCalledWith(ID, { parentCategoryId: null }, { source: 'pim', extensions: undefined });
    await port.move(ID, { parentId: ID, position: 3 });
    expect(service.update).toHaveBeenLastCalledWith(
      ID,
      { parentCategoryId: ID, sortOrder: 3 },
      { source: undefined, extensions: undefined },
    );
  });
});
