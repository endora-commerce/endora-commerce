import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { CategoryUrlKeyService } from '../../../../packages/modules/catalog/src/backend/services/category-url-key.service.js';
import {
  categoryStorefrontPaths,
  classifyCategoryPaths,
  listCategoryStorefrontPaths,
} from '../../../../packages/modules/catalog/src/backend/services/category-storefront-paths.js';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * Feature 214 (T015, the database half; `contracts/ports-and-events.md` §4) — the category address
 * functions spec 213's category source adapts: reachable categories only (live, active, every
 * ancestor the same), every sales channel × language with no membership filter, effective logical
 * paths, stable paging by id, and the live-address classification of resolve steps 1–2.
 */
describe('214 T015 — category storefront paths', () => {
  let db: TestDb;
  let em: EntityManager;
  const writer = new CategoryUrlKeyService();
  let p: string;
  let web: { id: string; languages: string[]; defaultLanguage: string };

  beforeAll(async () => {
    db = await setupTestDb();
  });
  beforeEach(async () => {
    em = await db.beginTx();
    p = `t214p${randomUUID().replace(/-/g, '').slice(0, 8)}`;
    web = { id: randomUUID(), languages: ['pl-PL', 'en-US'], defaultLanguage: 'pl-PL' };
    await em.execute(
      `insert into "sales_channels" ("id", "code", "name", "default_language", "languages", "default_currency", "created_at", "updated_at")
       values (?, ?, '{"en-US":"T214"}'::jsonb, 'pl-PL', '["pl-PL","en-US"]'::jsonb, 'PLN', now(), now())`,
      [web.id, `${p}-web`],
    );
  });
  afterEach(async () => db.rollbackTx());
  afterAll(async () => db.close());

  async function category(slug: string, options: { parent?: string; active?: boolean; deleted?: boolean } = {}): Promise<string> {
    const id = randomUUID();
    await em.execute(
      `insert into "categories" ("id", "parent_category_id", "name", "slug", "sort_order", "is_active", "deleted_at", "custom_field_values", "created_at", "updated_at")
       values (?, ?, '{"en-US":"T214"}'::jsonb, ?, 0, ?, ?, '{}'::jsonb, now(), now())`,
      [id, options.parent ?? null, slug, options.active ?? true, options.deleted ? new Date() : null],
    );
    return id;
  }
  const k = (base: string): string => `${p}-${base}`;

  it('answers the effective logical path per channel language, reachable categories only', async () => {
    const root = await category(k('root'));
    const child = await category(k('child'), { parent: root });
    const hiddenRoot = await category(k('hidden'), { active: false });
    const underHidden = await category(k('under-hidden'), { parent: hiddenRoot });
    const gone = await category(k('gone'), { deleted: true });
    await writer.lockAndCheck(em, child, [{ channelId: web.id, languageCode: 'en-US', key: k('child-en') }], { mode: 'interactive' });

    const paths = await categoryStorefrontPaths(em, [root, child, hiddenRoot, underHidden, gone], web);
    expect([...paths.keys()].sort()).toEqual([root, child].sort());
    expect(paths.get(root)).toEqual(new Map([['pl-PL', `/c/${k('root')}`], ['en-US', `/c/${k('root')}`]]));
    expect(paths.get(child)).toEqual(new Map([['pl-PL', `/c/${k('child')}`], ['en-US', `/c/${k('child-en')}`]]));
  });

  it('considers every channel — no membership filter (ruling OQ-2)', async () => {
    const id = await category(k('free'));
    const other = { id: randomUUID(), languages: ['en-US'], defaultLanguage: 'en-US' };
    await em.execute(
      `insert into "sales_channels" ("id", "code", "name", "default_language", "languages", "default_currency", "created_at", "updated_at")
       values (?, ?, '{"en-US":"T214"}'::jsonb, 'en-US', '["en-US"]'::jsonb, 'PLN', now(), now())`,
      [other.id, `${p}-other`],
    );
    expect((await categoryStorefrontPaths(em, [id], other)).get(id)).toEqual(new Map([['en-US', `/c/${k('free')}`]]));
  });

  it('pages every reachable category by id, stably', async () => {
    const ids = [await category(k('a')), await category(k('b')), await category(k('c')), await category(k('d'), { active: false })];
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await listCategoryStorefrontPaths(em, web, cursor, 2);
      expect(page.items.length).toBeLessThanOrEqual(2);
      for (const item of page.items) {
        seen.push(item.categoryId);
        expect(item.paths.size).toBe(2);
      }
      cursor = page.next;
    } while (cursor !== null);
    expect(seen).toEqual([...seen].sort());
    expect(new Set(seen).size).toBe(seen.length);
    for (const id of ids.slice(0, 3)) expect(seen).toContain(id);
    expect(seen).not.toContain(ids[3]);
  });

  it('pages exactly the reachable categories across page boundaries, whatever lies between them (review of PR #2719, nit)', async () => {
    // Reachable and unreachable rows interleaved in id order: an inactive root, a child under it,
    // a deleted parent's child, a deep chain.
    const root = await category(k('r'));
    const off = await category(k('off'), { active: false });
    const gone = await category(k('gone'), { deleted: true });
    let parent = root;
    const chain: string[] = [];
    for (let depth = 0; depth < 6; depth++) chain.push((parent = await category(k(`d${depth}`), { parent })));
    const hidden = [
      off,
      await category(k('under-off'), { parent: off }),
      await category(k('under-gone'), { parent: gone }),
    ];
    const reachable = new Set(
      (
        await em.execute<Array<{ id: string }>>(`with recursive "reach" as (
            select c."id" from "categories" c where c."parent_category_id" is null and c."deleted_at" is null and c."is_active"
            union all
            select c."id" from "categories" c join "reach" r on c."parent_category_id" = r."id" where c."deleted_at" is null and c."is_active")
          select "id"::text as "id" from "reach"`)
      ).map((row) => row.id),
    );
    for (const limit of [1, 2, 3, 50]) {
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const page = await listCategoryStorefrontPaths(em, web, cursor, limit);
        expect(page.items.length).toBeLessThanOrEqual(limit);
        if (page.next !== null) expect(page.items.length, `limit ${limit}: a page before the last is full`).toBe(limit);
        seen.push(...page.items.map((item) => item.categoryId));
        cursor = page.next;
      } while (cursor !== null);
      expect(new Set(seen), `limit ${limit}`).toEqual(reachable);
      expect(seen).toEqual([...seen].sort());
      for (const id of [root, ...chain]) expect(seen).toContain(id);
      for (const id of hidden) expect(seen).not.toContain(id);
    }
  }, 60_000);

  it('classifies live addresses: effective key, overridden Channel and Global keys; not another language\'s key nor an inactive category\'s', async () => {
    const id = await category(k('wiertarki'));
    await writer.lockAndCheck(
      em,
      id,
      [
        { channelId: web.id, languageCode: null, key: k('web') },
        { channelId: web.id, languageCode: 'en-US', key: k('drills') },
      ],
      { mode: 'interactive' },
    );
    await category(k('inactive'), { active: false });
    const items = [
      { languageCode: 'en-US', logicalPath: `/c/${k('drills')}` }, // 0 effective at L
      { languageCode: 'en-US', logicalPath: `/c/${k('web')}` }, // 1 overridden Channel key
      { languageCode: 'en-US', logicalPath: `/c/${k('wiertarki')}` }, // 2 overridden Global key
      { languageCode: 'pl-PL', logicalPath: `/c/${k('drills')}` }, // 3 only another language's key
      { languageCode: 'pl-PL', logicalPath: `/c/${k('inactive')}` }, // 4 inactive category
      { languageCode: 'pl-PL', logicalPath: `/c/${k('nothing')}` }, // 5 no category
      { languageCode: 'pl-PL', logicalPath: `/p/${k('web')}` }, // 6 not a category path
      { languageCode: 'PL-pl', logicalPath: `/c/${k('web')}` }, // 7 effective at L, language case-insensitive
    ];
    expect([...(await classifyCategoryPaths(em, web, items))].sort()).toEqual([0, 1, 2, 7]);
  });
});
