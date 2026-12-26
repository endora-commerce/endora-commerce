import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { CATEGORY_URL_KEYS_PER_RUN_MAX, ERROR_CODES, type CategoryUrlKeyWrite } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { CategoryUrlKeyService } from '../../../../packages/modules/catalog/src/backend/services/category-url-key.service.js';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * Feature 214 (T011, the database half; research R-3, R-7; data-model §2, §3) — the one category
 * key writer against the real constraints: I-1 (one live category per channel key, the exclusion
 * constraint as backstop), I-2 (a Global key against every live category's Global key and key
 * rows), I-3 (a key row against every live category's Global key); interactive refusals naming
 * the holder; integration mode skipping and reporting; scope refusals; inherit and orphans; a
 * residual constraint violation mapped to 409; no-op detection; the 1 000-new-keys limit.
 *
 * Each test runs in the file's rolled-back transaction (`setupTestDb`).
 */

interface ConflictDetails {
  slug?: string;
  conflicts: Array<{ channelId: string | null; languageCode: string | null; key: string; heldByCategoryId: string; heldByCategoryName: string }>;
}

describe('214 T011 — CategoryUrlKeyService against the database', () => {
  let db: TestDb;
  let em: EntityManager;
  const writer = new CategoryUrlKeyService();
  let p: string;
  let web: string;
  let b2b: string;

  beforeAll(async () => {
    db = await setupTestDb();
  });
  beforeEach(async () => {
    em = await db.beginTx();
    p = `t214w${randomUUID().replace(/-/g, '').slice(0, 8)}`;
    web = await channel(`${p}-web`, ['pl-PL', 'en-US'], 'pl-PL');
    b2b = await channel(`${p}-b2b`, ['en-US'], 'en-US');
  });
  afterEach(async () => db.rollbackTx());
  afterAll(async () => db.close());

  async function channel(code: string, languages: string[], defaultLanguage: string): Promise<string> {
    const id = randomUUID();
    await em.execute(
      `insert into "sales_channels" ("id", "code", "name", "default_language", "languages", "default_currency", "prefix_default_language", "created_at", "updated_at")
       values (?, ?, '{"en-US":"T214"}'::jsonb, ?, ?::jsonb, 'PLN', true, now(), now())`,
      [id, code, defaultLanguage, JSON.stringify(languages)],
    );
    return id;
  }

  async function category(slug: string, name = slug, deleted = false): Promise<string> {
    const id = randomUUID();
    await em.execute(
      `insert into "categories" ("id", "name", "slug", "sort_order", "is_active", "deleted_at", "custom_field_values", "created_at", "updated_at")
       values (?, ?::jsonb, ?, 0, true, ?, '{}'::jsonb, now(), now())`,
      [id, JSON.stringify({ 'en-US': name, 'pl-PL': `${name} PL` }), slug, deleted ? new Date() : null],
    );
    return id;
  }

  const k = (base: string): string => `${p}-${base}`;

  async function refusal(fn: () => Promise<unknown>): Promise<HttpError> {
    try {
      await fn();
    } catch (error) {
      if (error instanceof HttpError) return error;
      throw error;
    }
    throw new Error('expected a refusal');
  }

  const write = (id: string, writes: CategoryUrlKeyWrite[], mode: 'interactive' | 'integration' = 'interactive', limit?: number) =>
    writer.lockAndCheck(em, id, writes, { mode, ...(limit !== undefined ? { limit } : {}) });

  it('the admin read answers every channel × language, the effective key with its source and prefixed path', async () => {
    const id = await category(k('wiertarki'));
    await write(id, [
      { channelId: web, languageCode: 'en-US', key: k('drills') },
      { channelId: b2b, languageCode: null, key: k('b2b-drills') },
    ]);
    const read = await writer.read(em, id);
    expect(read.globalKey).toBe(k('wiertarki'));
    const ours = read.effective.filter((row) => row.channelId === web || row.channelId === b2b);
    expect(ours).toEqual([
      // Channels by code: b2b before web; languages in channel order.
      { channelId: b2b, channelCode: `${p}-b2b`, languageCode: 'en-US', key: k('b2b-drills'), source: 'channel', path: `/en/c/${k('b2b-drills')}` },
      { channelId: web, channelCode: `${p}-web`, languageCode: 'pl-PL', key: k('wiertarki'), source: 'global', path: `/pl/c/${k('wiertarki')}` },
      { channelId: web, channelCode: `${p}-web`, languageCode: 'en-US', key: k('drills'), source: 'channel_language', path: `/en/c/${k('drills')}` },
    ]);
    expect(read.channelKeys).toEqual(
      expect.arrayContaining([
        { channelId: web, languageCode: 'en-US', key: k('drills'), applies: true },
        { channelId: b2b, languageCode: null, key: k('b2b-drills'), applies: true },
      ]),
    );
    expect(read.upgradeRenames).toEqual([]);
  });

  it('I-2 — a Global key taken by another live category\'s Global key or key row is refused CATEGORY_SLUG_TAKEN, naming the holder', async () => {
    const holder = await category(k('saws'), 'Saws');
    await write(holder, [{ channelId: b2b, languageCode: null, key: k('saws-pro') }]);
    const id = await category(k('mine'));

    const bySlug = await refusal(() => write(id, [{ channelId: null, languageCode: null, key: k('saws') }]));
    expect([bySlug.statusCode, bySlug.code]).toEqual([409, ERROR_CODES.CATEGORY_SLUG_TAKEN]);
    expect(bySlug.details).toEqual({
      slug: k('saws'),
      conflicts: [{ channelId: null, languageCode: null, key: k('saws'), heldByCategoryId: holder, heldByCategoryName: 'Saws' }],
    } satisfies ConflictDetails);

    const byRow = await refusal(() => write(id, [{ channelId: null, languageCode: null, key: k('saws-pro') }]));
    expect([byRow.statusCode, byRow.code]).toEqual([409, ERROR_CODES.CATEGORY_SLUG_TAKEN]);
    expect((byRow.details as unknown as ConflictDetails).conflicts).toEqual([
      { channelId: null, languageCode: null, key: k('saws-pro'), heldByCategoryId: holder, heldByCategoryName: 'Saws' },
    ]);
    // Nothing was written.
    expect((await writer.read(em, id)).globalKey).toBe(k('mine'));
  });

  it('names the holder in the requested language', async () => {
    const holder = await category(k('saws'), 'Saws');
    const id = await category(k('mine'));
    const error = await refusal(() => writer.lockAndCheck(em, id, [{ channelId: null, languageCode: null, key: k('saws') }], { mode: 'interactive', language: 'pl' }));
    expect((error.details as unknown as ConflictDetails).conflicts[0]).toMatchObject({ heldByCategoryId: holder, heldByCategoryName: 'Saws PL' });
  });

  it('I-1 — a Channel or Channel × language key another category holds on that channel is refused CATEGORY_URL_KEY_TAKEN; another channel is free', async () => {
    const holder = await category(k('a'), 'Holder');
    await write(holder, [{ channelId: web, languageCode: 'pl-PL', key: k('shared') }]);
    const id = await category(k('b'));
    for (const languageCode of [null, 'en-US']) {
      const error = await refusal(() => write(id, [{ channelId: web, languageCode, key: k('shared') }]));
      expect([error.statusCode, error.code]).toEqual([409, ERROR_CODES.CATEGORY_URL_KEY_TAKEN]);
      expect(error.details).toEqual({
        conflicts: [{ channelId: web, languageCode, key: k('shared'), heldByCategoryId: holder, heldByCategoryName: 'Holder' }],
      });
    }
    await write(id, [{ channelId: b2b, languageCode: 'en-US', key: k('shared') }]);
    expect((await writer.read(em, id)).channelKeys).toEqual([{ channelId: b2b, languageCode: 'en-US', key: k('shared'), applies: true }]);
  });

  it('I-3 — a key row equal to another live category\'s Global key is refused, on every channel', async () => {
    const holder = await category(k('global'), 'Global');
    const id = await category(k('b'));
    for (const channelId of [web, b2b]) {
      const error = await refusal(() => write(id, [{ channelId, languageCode: null, key: k('global') }]));
      expect([error.statusCode, error.code]).toEqual([409, ERROR_CODES.CATEGORY_URL_KEY_TAKEN]);
      expect((error.details as unknown as ConflictDetails).conflicts[0]).toMatchObject({ channelId, heldByCategoryId: holder });
    }
  });

  it('a deleted category holds nothing; releaseAll frees its rows', async () => {
    const gone = await category(k('gone'));
    await write(gone, [{ channelId: web, languageCode: null, key: k('gone-web') }]);
    const released = await writer.releaseAll(em, gone);
    expect(released).toEqual([{ channelId: web, languageCode: null, key: k('gone-web') }]);
    await em.execute(`update "categories" set "deleted_at" = now() where "id" = ?`, [gone]);
    const id = await category(k('b'));
    await write(id, [
      { channelId: null, languageCode: null, key: k('gone') },
      { channelId: web, languageCode: null, key: k('gone-web') },
    ]);
    expect((await writer.read(em, id)).globalKey).toBe(k('gone'));
  });

  it('the same text at several scopes of one category is accepted', async () => {
    const id = await category(k('one'));
    const effects = await write(id, [
      { channelId: web, languageCode: null, key: k('one') },
      { channelId: web, languageCode: 'en-US', key: k('one') },
      { channelId: b2b, languageCode: null, key: k('one') },
    ]);
    expect(effects.changed).toBe(true);
    expect(effects.after.urlKeys).toHaveLength(3);
  });

  it('integration mode skips a taken key, reports it, and writes the rest', async () => {
    const holder = await category(k('a'));
    await write(holder, [{ channelId: web, languageCode: null, key: k('taken') }]);
    const id = await category(k('b'));
    const effects = await write(
      id,
      [
        { channelId: web, languageCode: 'en-US', key: k('taken') },
        { channelId: web, languageCode: 'pl-PL', key: k('free') },
        { channelId: null, languageCode: null, key: k('a') },
      ],
      'integration',
    );
    expect(effects.outcomes).toEqual([
      { channelId: web, languageCode: 'en-US', key: k('taken'), written: false, issue: { kind: 'current', heldByCategoryId: holder } },
      { channelId: web, languageCode: 'pl-PL', key: k('free'), written: true },
      { channelId: null, languageCode: null, key: k('a'), written: false, issue: { kind: 'current', heldByCategoryId: holder } },
    ]);
    const read = await writer.read(em, id);
    expect(read.globalKey).toBe(k('b'));
    expect(read.channelKeys).toEqual([{ channelId: web, languageCode: 'pl-PL', key: k('free'), applies: true }]);
  });

  it('refuses an unknown channel or a language the channel does not offer with SCOPE_INVALID, writing nothing', async () => {
    const id = await category(k('a'));
    const unknown = await refusal(() => write(id, [{ channelId: randomUUID(), languageCode: null, key: k('x') }], 'integration'));
    expect([unknown.statusCode, unknown.code, (unknown.details as { reason: string }).reason]).toEqual([
      422,
      ERROR_CODES.SCOPE_INVALID,
      'unknown_channel',
    ]);
    const language = await refusal(() =>
      write(id, [
        { channelId: web, languageCode: 'en-US', key: k('fine') },
        { channelId: b2b, languageCode: 'pl-PL', key: k('x') },
      ]),
    );
    expect([language.statusCode, language.code, (language.details as { reason: string }).reason]).toEqual([
      422,
      ERROR_CODES.SCOPE_INVALID,
      'language_not_offered',
    ]);
    expect((await writer.read(em, id)).channelKeys).toEqual([]);
  });

  it('inherit removes the own key; an orphan row of a dropped language keeps reserving its key until removed', async () => {
    const id = await category(k('a'));
    await write(id, [
      { channelId: web, languageCode: 'en-US', key: k('drills') },
      { channelId: web, languageCode: null, key: k('web') },
    ]);
    await write(id, [{ channelId: web, languageCode: null, key: null }]);
    await em.execute(`update "sales_channels" set "languages" = '["pl-PL"]'::jsonb where "id" = ?`, [web]);
    const read = await writer.read(em, id);
    expect(read.channelKeys).toEqual([{ channelId: web, languageCode: 'en-US', key: k('drills'), applies: false }]);
    expect(read.effective.filter((row) => row.channelId === web).map((row) => row.languageCode)).toEqual(['pl-PL']);

    const other = await category(k('b'));
    const error = await refusal(() => write(other, [{ channelId: web, languageCode: null, key: k('drills') }]));
    expect(error.code).toBe(ERROR_CODES.CATEGORY_URL_KEY_TAKEN);

    await write(id, [{ channelId: web, languageCode: 'en-US', key: null }]);
    expect((await writer.read(em, id)).channelKeys).toEqual([]);
    await write(other, [{ channelId: web, languageCode: null, key: k('drills') }]);
  });

  it('normalises keys to NFC and lower case', async () => {
    const id = await category(k('a'));
    await write(id, [{ channelId: web, languageCode: null, key: k('Power-Drills').toUpperCase() }]);
    expect((await writer.read(em, id)).channelKeys[0]!.key).toBe(k('power-drills'));
  });

  it('a residual exclusion violation — a deleted category whose rows remain — answers 409, never a 500', async () => {
    const gone = await category(k('gone'));
    await write(gone, [{ channelId: web, languageCode: null, key: k('stale') }]);
    await em.execute(`update "categories" set "deleted_at" = now() where "id" = ?`, [gone]);
    const id = await category(k('b'));
    await em.execute('savepoint "t011_residual"');
    const error = await refusal(() => write(id, [{ channelId: web, languageCode: null, key: k('stale') }]));
    await em.execute('rollback to savepoint "t011_residual"');
    expect([error.statusCode, error.code]).toEqual([409, ERROR_CODES.CATEGORY_URL_KEY_TAKEN]);
  });

  it('a write that changes nothing reports changed: false; before and after are sorted by channel then language', async () => {
    const id = await category(k('a'));
    const first = await write(id, [
      { channelId: web, languageCode: 'pl-PL', key: k('pl') },
      { channelId: b2b, languageCode: null, key: k('b2b') },
      { channelId: web, languageCode: null, key: k('web') },
    ]);
    const sorted = [...first.after.urlKeys].sort(
      (a, b) => a.channelId.localeCompare(b.channelId) || (a.languageCode ?? '').localeCompare(b.languageCode ?? ''),
    );
    expect(first.after.urlKeys).toEqual(sorted);
    expect(first.before).toEqual({ slug: k('a'), urlKeys: [] });
    const again = await write(id, [
      { channelId: web, languageCode: 'pl-PL', key: k('pl') },
      { channelId: null, languageCode: null, key: k('a') },
    ]);
    expect(again.changed).toBe(false);
    expect(again.slugChanged).toBe(false);
    expect(again.before).toEqual(again.after);
  });

  it('integration mode reserves at most the run\'s limit of new keys; the rest are limit_reached', async () => {
    expect(CATEGORY_URL_KEYS_PER_RUN_MAX).toBe(1000);
    const id = await category(k('a'));
    await write(id, [{ channelId: web, languageCode: null, key: k('kept') }]);
    const effects = await write(
      id,
      [
        // Unchanged: not a new key.
        { channelId: web, languageCode: null, key: k('kept') },
        { channelId: web, languageCode: 'pl-PL', key: k('one') },
        { channelId: web, languageCode: 'en-US', key: k('two') },
        { channelId: b2b, languageCode: null, key: k('three') },
      ],
      'integration',
      2,
    );
    expect(effects.outcomes.map((outcome) => (outcome.written ? 'written' : outcome.issue.kind))).toEqual([
      'written',
      'written',
      'written',
      'limit_reached',
    ]);
  });

  it('createCategory writes the new category with its Global and scoped keys through the same checks', async () => {
    await category(k('taken'));
    const id = randomUUID();
    const refused = await refusal(() =>
      writer.createCategory(em, { id, name: { 'en-US': 'New' }, sortOrder: 0, customFieldValues: {} }, k('taken'), [], { mode: 'interactive' }),
    );
    expect(refused.code).toBe(ERROR_CODES.CATEGORY_SLUG_TAKEN);
    const { category: created, effects } = await writer.createCategory(
      em,
      { id, name: { 'en-US': 'New' }, sortOrder: 0, customFieldValues: {} },
      k('new'),
      [{ channelId: web, languageCode: 'en-US', key: k('new-en') }],
      { mode: 'interactive' },
    );
    expect(created.slug).toBe(k('new'));
    expect(effects.after).toEqual({ slug: k('new'), urlKeys: [{ channelId: web, languageCode: 'en-US', key: k('new-en') }] });
    expect((await writer.read(em, id)).channelKeys).toHaveLength(1);
  });

  describe('the Global keys a category had before (issue #3088)', () => {
    const formerKeys = async (): Promise<Record<string, string>> => {
      const rows = await em.execute<Array<{ slug: string; category_id: string }>>(
        `select "slug", "category_id"::text from "category_former_slugs" where "slug" like ? order by "slug"`,
        [`${p}-%`],
      );
      return Object.fromEntries(rows.map((row) => [row.slug, row.category_id]));
    };
    const rename = (id: string, key: string, mode: 'interactive' | 'integration') =>
      write(id, [{ channelId: null, languageCode: null, key }], mode);

    it.each(['interactive', 'integration'] as const)('two categories swap keys (%s): each key means its present holder', async (mode) => {
      const a = await category(k('x'));
      const b = await category(k('y'));
      await rename(a, k('tmp'), mode);
      await rename(b, k('x'), mode);
      await rename(a, k('y'), mode);
      expect(await formerKeys()).toEqual({ [k('tmp')]: a });
    });

    it('a key taken back is not a former key; one that is refused changes nothing', async () => {
      const a = await category(k('x'));
      const b = await category(k('y'));
      await rename(a, k('z'), 'interactive');
      await rename(a, k('x'), 'interactive');
      expect(await formerKeys()).toEqual({ [k('z')]: a });
      const { outcomes } = await rename(b, k('x'), 'integration');
      expect(outcomes[0]).toMatchObject({ written: false });
      expect(await formerKeys()).toEqual({ [k('z')]: a });
    });

    it('a Channel key is no former key, and takes none', async () => {
      const a = await category(k('x'));
      await rename(a, k('z'), 'interactive');
      await write(a, [{ channelId: web, languageCode: null, key: k('web') }]);
      await write(a, [{ channelId: web, languageCode: null, key: k('x') }]);
      expect(await formerKeys()).toEqual({ [k('x')]: a });
    });

    it('new categories take their keys from the record, and a deleted one leaves nothing in it', async () => {
      const a = await category(k('1'));
      for (const next of ['2', '3', '4']) await rename(a, k(next), 'interactive');
      const init = { name: { 'en-US': 'New' }, sortOrder: 0 };
      await writer.createCategory(em, { id: randomUUID(), ...init } as never, k('1'), [], { mode: 'interactive' });
      await writer.createCategories(em, [{ init: { id: randomUUID(), ...init } as never, slug: k('2') }]);
      expect(await formerKeys()).toEqual({ [k('3')]: a });
      await writer.releaseAll(em, a);
      expect(await formerKeys()).toEqual({});
    });
  });

  it('effectiveKeysFor answers every live category for every language of the channel', async () => {
    const a = await category(k('a'));
    const b = await category(k('b'));
    const gone = await category(k('gone'), 'Gone', true);
    await write(a, [{ channelId: web, languageCode: 'en-US', key: k('a-en') }]);
    const map = await writer.effectiveKeysFor(em, [a, b, gone], web);
    expect(map.get(a)).toEqual(new Map([['pl-PL', k('a')], ['en-US', k('a-en')]]));
    expect(map.get(b)).toEqual(new Map([['pl-PL', k('b')], ['en-US', k('b')]]));
    expect(map.has(gone)).toBe(false);
    expect((await writer.effectiveKeysFor(em, [a], randomUUID())).size).toBe(0);
  });
});
