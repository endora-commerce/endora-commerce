import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { CatalogCategoryReadService } from '../../../../packages/modules/catalog/src/backend/services/catalog-category-read.service.js';
import { CategoryUrlKeyService } from '../../../../packages/modules/catalog/src/backend/services/category-url-key.service.js';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * `specs/218-filter-landing-pages/` T007 (`contracts/sources-and-events.md` §6, research R-16) —
 * `catalogCategoryReadPort.reachableStorefrontPaths`: for each **reachable** category among the ids
 * (live, active, every ancestor the same), its effective logical path per language of the channel;
 * and only the categories the channel shows (the rule of issue #2680).
 * A thin wrapper over spec 214's `categoryStorefrontPaths`, so the paths are exactly 214's.
 *
 * The channel and the membership are the kernel's ports in the composition; here they are stand-ins,
 * the membership over the real table.
 */
describe('218 T007 — catalogCategoryReadPort.reachableStorefrontPaths', () => {
  let db: TestDb;
  let em: EntityManager;
  const writer = new CategoryUrlKeyService();
  let p: string;
  let web: { id: string; languages: string[]; defaultLanguage: string };
  let service: CatalogCategoryReadService;

  beforeAll(async () => {
    db = await setupTestDb();
  });
  beforeEach(async () => {
    em = await db.beginTx();
    p = `t218p${randomUUID().replace(/-/g, '').slice(0, 8)}`;
    web = { id: randomUUID(), languages: ['pl-PL', 'en-US'], defaultLanguage: 'pl-PL' };
    await em.execute(
      `insert into "sales_channels" ("id", "code", "name", "default_language", "languages", "default_currency", "created_at", "updated_at")
       values (?, ?, '{"en-US":"T218"}'::jsonb, 'pl-PL', '["pl-PL","en-US"]'::jsonb, 'PLN', now(), now())`,
      [web.id, `${p}-web`],
    );
    service = new CatalogCategoryReadService(
      () => em,
      undefined,
      {
        entityIdsInChannelSubquery: (channelId) => ({
          sql: 'select category_id from sales_channel_categories where sales_channel_id = ?',
          params: [channelId],
        }),
      },
      { getById: async (id) => (id === web.id ? (web as never) : null) },
    );
  });
  afterEach(async () => db.rollbackTx());
  afterAll(async () => db.close());

  async function category(slug: string, options: { parent?: string; active?: boolean; deleted?: boolean } = {}): Promise<string> {
    const id = randomUUID();
    await em.execute(
      `insert into "categories" ("id", "parent_category_id", "name", "slug", "sort_order", "is_active", "deleted_at", "custom_field_values", "created_at", "updated_at")
       values (?, ?, '{"en-US":"T218"}'::jsonb, ?, 0, ?, ?, '{}'::jsonb, now(), now())`,
      [id, options.parent ?? null, slug, options.active ?? true, options.deleted ? new Date() : null],
    );
    return id;
  }
  async function assign(...ids: string[]): Promise<void> {
    for (const id of ids) await em.execute('insert into "sales_channel_categories" ("sales_channel_id", "category_id") values (?, ?)', [web.id, id]);
  }
  const k = (base: string): string => `${p}-${base}`;

  it('answers the effective path per channel language for reachable categories only', async () => {
    const root = await category(k('root'));
    const child = await category(k('child'), { parent: root });
    const inactive = await category(k('inactive'), { active: false });
    const underInactive = await category(k('under-inactive'), { parent: inactive });
    const deleted = await category(k('deleted'), { deleted: true });
    const underDeleted = await category(k('under-deleted'), { parent: deleted });
    await writer.lockAndCheck(em, child, [{ channelId: web.id, languageCode: 'en-US', key: k('child-en') }], { mode: 'interactive' });

    const paths = await service.reachableStorefrontPaths([root, child, inactive, underInactive, deleted, underDeleted, randomUUID()], web.id);

    expect([...paths.keys()].sort()).toEqual([root, child].sort());
    expect(paths.get(root)).toEqual(new Map([['pl-PL', `/c/${k('root')}`], ['en-US', `/c/${k('root')}`]]));
    expect(paths.get(child)).toEqual(new Map([['pl-PL', `/c/${k('child')}`], ['en-US', `/c/${k('child-en')}`]]));
  });

  it('on a channel with assignments, answers only a category assigned with every ancestor', async () => {
    const root = await category(k('assigned-root'));
    const child = await category(k('assigned-child'), { parent: root });
    const unassignedChild = await category(k('unassigned-child'), { parent: root });
    const other = await category(k('unassigned-root'));
    const underOther = await category(k('assigned-under-unassigned'), { parent: other });
    const inactive = await category(k('assigned-inactive'), { active: false });
    await assign(root, child, underOther, inactive);

    const paths = await service.reachableStorefrontPaths([root, child, unassignedChild, other, underOther, inactive], web.id);
    expect([...paths.keys()].sort()).toEqual([root, child].sort());
  });

  it('an assignment of a deleted category is none: the channel shows every category', async () => {
    const root = await category(k('open'));
    await assign(await category(k('deleted-assigned'), { deleted: true }));
    expect([...(await service.reachableStorefrontPaths([root], web.id)).keys()]).toEqual([root]);
  });

  it('omits the categories the channel does not show, and answers an upper-case id', async () => {
    const member = await category(k('member'));
    const stranger = await category(k('stranger'));
    const inactiveMember = await category(k('inactive-member'), { active: false });
    await assign(member, inactiveMember);

    const paths = await service.reachableStorefrontPaths([member.toUpperCase(), stranger, inactiveMember], web.id);

    expect([...paths.keys()]).toEqual([member]);
  });

  it('answers an empty map for an unknown channel and for no ids', async () => {
    const root = await category(k('lonely'));
    expect(await service.reachableStorefrontPaths([root], randomUUID())).toEqual(new Map());
    expect(await service.reachableStorefrontPaths([], web.id)).toEqual(new Map());
  });

  it('answers each id once, however often it is asked', async () => {
    const root = await category(k('twice'));
    const paths = await service.reachableStorefrontPaths([root, root], web.id);
    expect([...paths.keys()]).toEqual([root]);
  });
});
