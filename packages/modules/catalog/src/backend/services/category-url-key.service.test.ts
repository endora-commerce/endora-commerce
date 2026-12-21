import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import {
  CATEGORY_URL_KEY_LOCK_PREFIX,
  CATEGORY_URL_KEY_LOCKS_MAX,
  CATEGORY_URL_KEY_NAMESPACE_LOCK_KEY,
  CATEGORY_URL_KEY_READ_CHUNK,
  CategoryUrlKeyService,
  lockCategoryUrlKeyNamespace,
  lockCategoryUrlKeys,
  categoryKeyList,
  categoryKeySource,
  effectiveCategoryKeyAt,
  planCategoryUrlKeyWrites,
  type CategoryKeyChannel,
} from './category-url-key.service.js';

/**
 * Feature 214 (T011, the unit half; research R-3, R-7; data-model §3, §4) — the pure planning of
 * the one category key writer: the effective key rule, normalisation and the grammar, scope
 * refusals, inherit, orphans and the sorted before / after lists. The invariants that need another
 * category (I-1 – I-3) are held under the locks and proved against the database in
 * `backend/test/integration/catalog/category-url-key-writer.test.ts`.
 */

const C1 = '00000000-0000-4000-8000-0000000000c1';
const C2 = '00000000-0000-4000-8000-0000000000c2';
const GONE = '00000000-0000-4000-8000-0000000000c9';

const web: CategoryKeyChannel = { id: C1, code: 'web', languages: ['pl-PL', 'en-US'], defaultLanguage: 'pl-PL', prefixDefaultLanguage: true };
const b2b: CategoryKeyChannel = { id: C2, code: 'b2b', languages: ['en-US'], defaultLanguage: 'en-US', prefixDefaultLanguage: false };
const channels = new Map([web, b2b].map((channel) => [channel.id, channel]));

function refusal(fn: () => unknown): HttpError {
  try {
    fn();
  } catch (error) {
    if (error instanceof HttpError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('effectiveCategoryKeyAt — C×L → C → Global (FR-002)', () => {
  const rows = [
    { salesChannelId: C1, languageCode: 'en-US', key: 'drills' },
    { salesChannelId: C1, languageCode: null, key: 'wiertarki-web' },
  ];

  it('answers the Channel × language key first, then the Channel key, then the Global key', () => {
    expect(effectiveCategoryKeyAt(rows, 'wiertarki', C1, 'en-US')).toBe('drills');
    expect(effectiveCategoryKeyAt(rows, 'wiertarki', C1, 'pl-PL')).toBe('wiertarki-web');
    expect(effectiveCategoryKeyAt(rows, 'wiertarki', C2, 'en-US')).toBe('wiertarki');
  });

  it('matches the language case-insensitively and names the source', () => {
    expect(effectiveCategoryKeyAt(rows, 'wiertarki', C1, 'EN-us')).toBe('drills');
    expect(categoryKeySource(rows, C1, 'en-US')).toBe('channel_language');
    expect(categoryKeySource(rows, C1, 'pl-PL')).toBe('channel');
    expect(categoryKeySource(rows, C2, 'en-US')).toBe('global');
  });
});

describe('planCategoryUrlKeyWrites — normalisation, scopes and inherit', () => {
  const empty = { slug: 'wiertarki', rows: [] };

  it('normalises to NFC and lower case before the grammar', () => {
    const plan = planCategoryUrlKeyWrites(empty, [{ channelId: C1, languageCode: 'en-US', key: 'Power-Drills' }], channels);
    expect(plan.rows).toEqual([{ salesChannelId: C1, languageCode: 'en-US', key: 'power-drills' }]);
    expect(plan.writes[0]).toEqual({ channelId: C1, languageCode: 'en-US', key: 'power-drills' });
  });

  it('refuses a key outside the grammar 422 VALIDATION_FAILED, at any scope', () => {
    for (const key of ['power_drills', 'drills.html', 'łódź', '-x', 'x'.repeat(161)]) {
      const error = refusal(() => planCategoryUrlKeyWrites(empty, [{ channelId: C1, languageCode: null, key }], channels));
      expect(error.statusCode, key).toBe(422);
      expect(error.code).toBe(ERROR_CODES.VALIDATION_FAILED);
    }
    expect(refusal(() => planCategoryUrlKeyWrites(empty, [{ channelId: null, languageCode: null, key: 'a b' }], channels)).code).toBe(
      ERROR_CODES.VALIDATION_FAILED,
    );
  });

  it('writes the Global key; it cannot inherit', () => {
    expect(planCategoryUrlKeyWrites(empty, [{ channelId: null, languageCode: null, key: 'Tools' }], channels).slug).toBe('tools');
    const error = refusal(() => planCategoryUrlKeyWrites(empty, [{ channelId: null, languageCode: null, key: null }], channels));
    expect([error.statusCode, error.code]).toEqual([422, ERROR_CODES.VALIDATION_FAILED]);
  });

  it('refuses an unknown channel and a language the channel does not offer with SCOPE_INVALID', () => {
    const unknown = refusal(() => planCategoryUrlKeyWrites(empty, [{ channelId: GONE, languageCode: null, key: 'x' }], channels));
    expect([unknown.statusCode, unknown.code, unknown.details]).toEqual([
      422,
      ERROR_CODES.SCOPE_INVALID,
      { code: 'category', channelId: GONE, reason: 'unknown_channel' },
    ]);
    const language = refusal(() => planCategoryUrlKeyWrites(empty, [{ channelId: C2, languageCode: 'pl-PL', key: 'x' }], channels));
    expect([language.statusCode, language.code, language.details]).toEqual([
      422,
      ERROR_CODES.SCOPE_INVALID,
      { code: 'category', channelId: C2, languageCode: 'pl-PL', reason: 'language_not_offered' },
    ]);
  });

  it('accepts every sales channel — there is no membership check (ruling OQ-2)', () => {
    const plan = planCategoryUrlKeyWrites(
      empty,
      [
        { channelId: C1, languageCode: null, key: 'a' },
        { channelId: C2, languageCode: null, key: 'b' },
      ],
      channels,
    );
    expect(plan.rows).toHaveLength(2);
  });

  it('stores the language in the channel\'s spelling', () => {
    const plan = planCategoryUrlKeyWrites(empty, [{ channelId: C1, languageCode: 'en-us', key: 'drills' }], channels);
    expect(plan.rows[0]!.languageCode).toBe('en-US');
  });

  it('accepts one text at several scopes of the same category', () => {
    const plan = planCategoryUrlKeyWrites(
      empty,
      [
        { channelId: C1, languageCode: null, key: 'drills' },
        { channelId: C1, languageCode: 'en-US', key: 'drills' },
        { channelId: null, languageCode: null, key: 'drills' },
      ],
      channels,
    );
    expect(plan.slug).toBe('drills');
    expect(plan.rows.map((row) => row.key)).toEqual(['drills', 'drills']);
  });

  it('inherit removes the own key, and removes an orphan of a language the channel dropped', () => {
    const before = {
      slug: 'wiertarki',
      rows: [
        { salesChannelId: C1, languageCode: 'en-US', key: 'drills' },
        // The channel no longer offers de-DE: the row still reserves its key, and may be removed.
        { salesChannelId: C1, languageCode: 'de-DE', key: 'bohrer' },
      ],
    };
    const plan = planCategoryUrlKeyWrites(
      before,
      [
        { channelId: C1, languageCode: 'en-US', key: null },
        { channelId: C1, languageCode: 'de-DE', key: null },
      ],
      channels,
    );
    expect(plan.rows).toEqual([]);
    // Inheriting where nothing is set changes nothing.
    expect(planCategoryUrlKeyWrites(empty, [{ channelId: C1, languageCode: null, key: null }], channels).rows).toEqual([]);
  });

  it('refuses one scope named twice in a request', () => {
    const error = refusal(() =>
      planCategoryUrlKeyWrites(
        empty,
        [
          { channelId: C1, languageCode: 'en-US', key: 'a' },
          { channelId: C1, languageCode: 'EN-US', key: 'b' },
        ],
        channels,
      ),
    );
    expect([error.statusCode, error.code]).toEqual([422, ERROR_CODES.VALIDATION_FAILED]);
  });

  it('replaces a key at a scope it already has', () => {
    const plan = planCategoryUrlKeyWrites(
      { slug: 'x', rows: [{ salesChannelId: C1, languageCode: null, key: 'old' }] },
      [{ channelId: C1, languageCode: null, key: 'new' }],
      channels,
    );
    expect(plan.rows).toEqual([{ salesChannelId: C1, languageCode: null, key: 'new' }]);
  });
});

describe('categoryKeyList — the audit lists, sorted by channel then language', () => {
  it('sorts the Channel key before its languages, channel ids ascending', () => {
    expect(
      categoryKeyList([
        { salesChannelId: C2, languageCode: null, key: 'c' },
        { salesChannelId: C1, languageCode: 'pl-PL', key: 'b' },
        { salesChannelId: C1, languageCode: null, key: 'a' },
        { salesChannelId: C1, languageCode: 'en-US', key: 'd' },
      ]),
    ).toEqual([
      { channelId: C1, languageCode: null, key: 'a' },
      { channelId: C1, languageCode: 'en-US', key: 'd' },
      { channelId: C1, languageCode: 'pl-PL', key: 'b' },
      { channelId: C2, languageCode: null, key: 'c' },
    ]);
  });
});

describe('the advisory lock key space', () => {
  it('is the category writer\'s own, apart from the product keys\'', () => {
    expect(CATEGORY_URL_KEY_LOCK_PREFIX).toBe('catalog.category-url-key:');
  });
});

describe('the lock bound (review of PR #2797)', () => {
  function recording(): { em: EntityManager; statements: Array<{ sql: string; params: unknown[] }> } {
    const statements: Array<{ sql: string; params: unknown[] }> = [];
    const em = {
      execute: async (sql: string, params: unknown[] = []) => {
        statements.push({ sql, params });
        return [];
      },
    } as unknown as EntityManager;
    return { em, statements };
  }
  const advisory = (statements: ReadonlyArray<{ sql: string; params: unknown[] }>) => statements.filter((s) => s.sql.includes('pg_advisory'));

  it('a single-key writer takes the namespace shared first, then each key in sorted order', async () => {
    const { em, statements } = recording();
    await lockCategoryUrlKeys(em, ['b', 'a', 'b']);
    expect(advisory(statements).map((s) => [s.sql.includes('_shared') ? 'shared' : 'exclusive', s.params[0]])).toEqual([
      ['shared', CATEGORY_URL_KEY_NAMESPACE_LOCK_KEY],
      ['exclusive', `${CATEGORY_URL_KEY_LOCK_PREFIX}a`],
      ['exclusive', `${CATEGORY_URL_KEY_LOCK_PREFIX}b`],
    ]);
  });

  it('the bulk path takes the namespace exclusively, once, and then no key lock however many keys', async () => {
    const { em, statements } = recording();
    const namespace = await lockCategoryUrlKeyNamespace(em);
    await lockCategoryUrlKeys(em, Array.from({ length: 5_000 }, (_, i) => `k-${i}`), namespace);
    expect(advisory(statements).map((s) => s.params[0])).toEqual([CATEGORY_URL_KEY_NAMESPACE_LOCK_KEY]);
    expect(advisory(statements)[0]!.sql).not.toContain('_shared');
  });

  it("refuses a namespace lock taken on another transaction's entity manager", async () => {
    const namespace = await lockCategoryUrlKeyNamespace(recording().em);
    await expect(lockCategoryUrlKeys(recording().em, ['a'], namespace)).rejects.toThrow(/another transaction/);
  });

  it('the bound is small: a file past it takes the namespace', () => {
    expect(CATEGORY_URL_KEY_LOCKS_MAX).toBe(64);
  });
});

describe('a wait for the namespace that runs out (the import-in-progress refusal)', () => {
  /** An `em` whose statement matching `failing` raises Postgres' `lock_not_available` (`55P03`). */
  function timingOut(failing: (sql: string, params: unknown[]) => boolean): { em: EntityManager; statements: string[] } {
    const statements: string[] = [];
    const em = {
      execute: async (sql: string, params: unknown[] = []) => {
        statements.push(sql);
        if (failing(sql, params)) throw Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });
        return [];
      },
    } as unknown as EntityManager;
    return { em, statements };
  }
  const sharedNamespace = (sql: string, params: unknown[]) => sql.includes('_lock_shared') && params[0] === CATEGORY_URL_KEY_NAMESPACE_LOCK_KEY;

  it('the shared namespace timing out is refused 409 CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS', async () => {
    const { em } = timingOut(sharedNamespace);
    const error = await lockCategoryUrlKeys(em, ['a']).then(
      () => null,
      (err: unknown) => err,
    );
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).statusCode).toBe(409);
    expect((error as HttpError).code).toBe(ERROR_CODES.CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS);
  });

  it('the same refusal from the delete release, before any category or key lock', async () => {
    const { em, statements } = timingOut(sharedNamespace);
    await expect(new CategoryUrlKeyService().releaseAll(em, C1)).rejects.toMatchObject({ code: ERROR_CODES.CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS });
    expect(statements.some((sql) => sql.includes('for no key update'))).toBe(false);
  });

  it('waits 30 s by default, and the injected wait when one is given', async () => {
    const waits = async (service: CategoryUrlKeyService): Promise<unknown[]> => {
      const seen: unknown[][] = [];
      const em = {
        execute: async (sql: string, params: unknown[] = []) => {
          if (sql.includes('lock_timeout')) seen.push(params);
          if (sharedNamespace(sql, params)) throw Object.assign(new Error('timeout'), { code: '55P03' });
          return [];
        },
      } as unknown as EntityManager;
      await service.releaseAll(em, C1).catch(() => undefined);
      return seen[0] ?? [];
    };
    expect(await waits(new CategoryUrlKeyService())).toEqual(['30s']);
    expect(await waits(new CategoryUrlKeyService({ namespaceLockTimeout: '200ms' }))).toEqual(['200ms']);
  });

  it('a key lock timing out (its 5 s) is refused 409 CATEGORY_URL_KEY_WRITE_CONTENDED, not the import refusal', async () => {
    const { em } = timingOut((sql, params) => sql.includes('pg_advisory_xact_lock(') && String(params[0]).startsWith(CATEGORY_URL_KEY_LOCK_PREFIX));
    const error = await lockCategoryUrlKeys(em, ['a']).then(
      () => null,
      (err: unknown) => err,
    );
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).statusCode).toBe(409);
    expect((error as HttpError).code).toBe(ERROR_CODES.CATEGORY_URL_KEY_WRITE_CONTENDED);
  });

  it('the category row lock timing out (its 5 s) is refused CATEGORY_URL_KEY_WRITE_CONTENDED too', async () => {
    const { em } = timingOut((sql) => sql.includes('for no key update'));
    const error = await new CategoryUrlKeyService().releaseAll(em, C1).then(
      () => null,
      (err: unknown) => err,
    );
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).statusCode).toBe(409);
    expect((error as HttpError).code).toBe(ERROR_CODES.CATEGORY_URL_KEY_WRITE_CONTENDED);
  });

  it('any other failure of a key or row lock passes through unchanged', async () => {
    const em = {
      execute: async (sql: string, params: unknown[] = []) => {
        if (sql.includes('pg_advisory_xact_lock(') && String(params[0]).startsWith(CATEGORY_URL_KEY_LOCK_PREFIX)) {
          throw Object.assign(new Error('deadlock detected'), { code: '40P01' });
        }
        return [];
      },
    } as unknown as EntityManager;
    await expect(lockCategoryUrlKeys(em, ['a'])).rejects.toMatchObject({ code: '40P01' });
  });

  it('the row and key locks wait the writer\'s key timeout, 5 s by default', async () => {
    const waits = async (service: CategoryUrlKeyService): Promise<unknown[][]> => {
      const seen: unknown[][] = [];
      const em = {
        execute: async (sql: string, params: unknown[] = []) => {
          if (sql.includes('lock_timeout')) seen.push(params);
          if (sql.includes('for no key update')) throw Object.assign(new Error('timeout'), { code: '55P03' });
          return [];
        },
      } as unknown as EntityManager;
      await service.releaseAll(em, C1).catch(() => undefined);
      return seen;
    };
    expect(await waits(new CategoryUrlKeyService())).toEqual([['30s'], ['5s']]);
    expect(await waits(new CategoryUrlKeyService({ keyLockTimeout: '200ms' }))).toEqual([['30s'], ['200ms']]);
  });

  it("the categories file's own exclusive wait timing out is refused 409 CATEGORIES_IMPORT_IN_PROGRESS, for the whole file", async () => {
    const { em } = timingOut((sql, params) => sql.includes('pg_advisory_xact_lock(') && params[0] === CATEGORY_URL_KEY_NAMESPACE_LOCK_KEY);
    const error = await lockCategoryUrlKeyNamespace(em).then(
      () => null,
      (err: unknown) => err,
    );
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).statusCode).toBe(409);
    expect((error as HttpError).code).toBe(ERROR_CODES.CATEGORIES_IMPORT_IN_PROGRESS);
  });

  it("the file's exclusive wait is the writer's namespace timeout, 30 s by default", async () => {
    const waits = async (take: (em: EntityManager) => Promise<unknown>): Promise<unknown[]> => {
      const seen: unknown[][] = [];
      const em = {
        execute: async (sql: string, params: unknown[] = []) => {
          if (sql.includes('lock_timeout')) seen.push(params);
          return [];
        },
      } as unknown as EntityManager;
      await take(em);
      return seen[0] ?? [];
    };
    expect(await waits((em) => new CategoryUrlKeyService().lockNamespace(em))).toEqual(['30s']);
    expect(await waits((em) => new CategoryUrlKeyService({ namespaceLockTimeout: '200ms' }).lockNamespace(em))).toEqual(['200ms']);
  });

  it('any other failure of the namespace statement passes through unchanged', async () => {
    const em = {
      execute: async (sql: string, params: unknown[] = []) => {
        if (sharedNamespace(sql, params)) throw Object.assign(new Error('connection lost'), { code: '08006' });
        return [];
      },
    } as unknown as EntityManager;
    await expect(lockCategoryUrlKeys(em, ['a'])).rejects.toMatchObject({ code: '08006' });
  });
});

describe('effectiveKeysFor — the read port asks in bounded chunks (review of PR #2719, nit)', () => {
  it('splits every $in into chunks of at most CATEGORY_URL_KEY_READ_CHUNK ids, and answers every category', async () => {
    const ids = Array.from({ length: CATEGORY_URL_KEY_READ_CHUNK * 2 + 7 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    const sizes: number[] = [];
    const em = {
      find: async (entity: { name?: string }, where: Record<string, { $in?: string[] }>) => {
        if (entity.name === 'SalesChannel') return [{ id: C1, code: 'web', languages: ['pl-PL', 'en-US'], defaultLanguage: 'pl-PL', prefixDefaultLanguage: true }];
        if (entity.name === 'Category') {
          sizes.push(where['id']!.$in!.length);
          return where['id']!.$in!.map((id) => ({ id, slug: `k-${id.slice(-4)}` }));
        }
        sizes.push(where['categoryId']!.$in!.length);
        return [];
      },
    } as unknown as EntityManager;
    const out = await new CategoryUrlKeyService().effectiveKeysFor(em, ids, C1);
    expect(out.size).toBe(ids.length);
    expect(out.get(ids[ids.length - 1]!)?.get('en-US')).toBe(`k-${ids[ids.length - 1]!.slice(-4)}`);
    expect(sizes.length).toBeGreaterThanOrEqual(6);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(CATEGORY_URL_KEY_READ_CHUNK);
  });
});
