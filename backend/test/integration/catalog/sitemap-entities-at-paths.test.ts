import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { addressClassKey, type SitemapSource, type SitemapSourceChannel } from '@endora-commerce/contracts';
import { classifyCategoryPaths } from '../../../../packages/modules/catalog/src/backend/services/category-storefront-paths.js';
import { createCategoriesSitemapSource, createProductsSitemapSource } from '../../../../packages/modules/catalog/src/backend/services/sitemap-sources.js';
import { createProductAddressSource } from '../../../../packages/modules/catalog/src/backend/services/url-address-sources.js';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * `specs/220-page-robots-canonical/` T027 (ruling OQ-1; `contracts/sitemap-indexability.md` §1) —
 * which product or category holds a (language, logical path) on a channel, answered by catalog's
 * `products` and `categories` sitemap sources over the database: `live` with the entity for a current
 * address in its language, `former` for a former key the owner keeps (products only — categories keep
 * none), nothing for another language's spelling, another channel's key or an unknown path. No
 * availability and no audience apply: the sources are built here with dependencies that throw when
 * read. The answer comes from the same lookup as `classifyPaths` (products: spec 213's address source;
 * categories: spec 214's `classifyCategoryPaths`), so the two agree, and costs a fixed number of
 * statements, whatever the number of paths asked.
 */

const untouched = new Proxy({}, { get: () => () => { throw new Error('entitiesAtPaths of products reads neither availability, audience nor membership'); } });

/** The transaction's entity manager, counting the statements read through it. */
function counted(em: EntityManager): { em: EntityManager; statements: () => number } {
  let statements = 0;
  const proxy = new Proxy(em, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (typeof value !== 'function') return value;
      const method = value as (...args: unknown[]) => unknown;
      if (property === 'execute' || property === 'find') {
        return (...args: unknown[]): unknown => {
          statements += 1;
          return method.apply(target, args);
        };
      }
      return method.bind(target);
    },
  });
  return { em: proxy, statements: () => statements };
}

describe('220 T027 — catalog sitemap sources answer which entity holds a path', () => {
  let db: TestDb;
  let em: EntityManager;
  let p: string;
  const languages = ['pl-PL', 'en-US'];
  let one: SitemapSourceChannel;
  let two: SitemapSourceChannel;
  const channelOf = (id: string): SitemapSourceChannel => ({
    id,
    code: `t220-${id.slice(0, 8)}`,
    defaultLanguage: 'pl-PL',
    languages: [
      { languageCode: 'pl-PL', prefix: null },
      { languageCode: 'en-US', prefix: 'en' },
    ],
  });

  beforeAll(async () => {
    db = await setupTestDb();
  });
  beforeEach(async () => {
    em = await db.beginTx();
    p = `t220p${randomUUID().replace(/-/g, '').slice(0, 8)}`;
    one = channelOf(randomUUID());
    two = channelOf(randomUUID());
    for (const channel of [one, two]) {
      await em.execute(
        `insert into "sales_channels" ("id", "code", "name", "default_language", "languages", "default_currency", "created_at", "updated_at")
         values (?, ?, '{"en-US":"T220"}'::jsonb, 'pl-PL', '["pl-PL","en-US"]'::jsonb, 'PLN', now(), now())`,
        [channel.id, `${p}-${channel.id.slice(0, 6)}`],
      );
    }
  });
  afterEach(async () => db.rollbackTx());
  afterAll(async () => db.close());

  const k = (base: string): string => `${p}-${base}`;
  const sql = (text: string, params: unknown[] = []) => em.execute(text, params);

  describe('products', () => {
    async function product(slug: string, options: { restricted?: boolean; closed?: boolean; channels?: string[] } = {}): Promise<string> {
      const id = randomUUID();
      await sql(
        `insert into products (id, sku, slug, type, status, name, visibility, allowed_organization_ids, publish_until, created_at, updated_at)
         values (?, ?, ?, 'simple', 'active', 'T220', ?, ?::jsonb, ?, now(), now())`,
        [
          id,
          `T220-${slug}`.toUpperCase(),
          slug,
          options.restricted === true ? 'organization_restricted' : 'public',
          JSON.stringify(options.restricted === true ? [randomUUID()] : []),
          options.closed === true ? new Date(Date.UTC(2020, 0, 1)) : null,
        ],
      );
      for (const channel of options.channels ?? [one.id, two.id]) {
        await sql(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)`, [channel, id]);
      }
      return id;
    }
    const key = (productId: string, channelId: string, languageCode: string | null, value: string) =>
      sql(
        `insert into product_url_keys (id, product_id, sales_channel_id, language_code, key, created_at, updated_at)
         values (?, ?, ?, ?, ?, now(), now())`,
        [randomUUID(), productId, channelId, languageCode, value],
      );
    const former = (productId: string, channelId: string, languageCode: string, value: string) =>
      sql(
        `insert into product_url_redirects (id, product_id, sales_channel_id, language_code, key, created_at) values (?, ?, ?, ?, ?, now())`,
        [randomUUID(), productId, channelId, languageCode, value],
      );

    function sources(counter: { em: EntityManager }): { sitemap: SitemapSource; classify: ReturnType<typeof createProductAddressSource>['classifyPaths'] } {
      const sitemap = createProductsSitemapSource({
        emFactory: () => counter.em,
        membership: untouched as never,
        availability: untouched as never,
        assets: untouched as never,
      });
      const address = createProductAddressSource({
        emFactory: () => counter.em,
        availability: untouched as never,
        channels: { getById: async (id: string) => ({ id, languages, defaultLanguage: 'pl-PL' }) } as never,
        visibility: untouched as never,
        permissions: untouched as never,
      });
      return { sitemap, classify: (channelId, items) => address.classifyPaths(channelId, items) };
    }

    it('answers live with the product for its current address in its language, former for a kept key, nothing else', async () => {
      const b = await product(k('b'));
      await key(b, one.id, 'pl-PL', k('b-pl'));
      await key(b, one.id, 'en-US', k('b-en'));
      await former(b, one.id, 'en-US', k('b-old'));
      await key(b, two.id, 'en-US', k('b-two'));
      const { sitemap } = sources(counted(em));

      const answer = await sitemap.entitiesAtPaths!(one, [
        { languageCode: 'en-US', logicalPath: `/p/${k('b-en')}` },
        { languageCode: 'pl-PL', logicalPath: `/p/${k('b-pl')}` },
        { languageCode: 'en-US', logicalPath: `/p/${k('b-old')}` },
        { languageCode: 'pl-PL', logicalPath: `/p/${k('b-en')}` },
        { languageCode: 'en-US', logicalPath: `/p/${k('b-two')}` },
        { languageCode: 'en-US', logicalPath: `/p/${k('nobody')}` },
        { languageCode: 'en-US', logicalPath: '/c/anything' },
      ]);
      expect(answer).toEqual(
        new Map([
          [addressClassKey('en-US', `/p/${k('b-en')}`), { entityId: b, class: 'live' }],
          [addressClassKey('pl-PL', `/p/${k('b-pl')}`), { entityId: b, class: 'live' }],
          [addressClassKey('en-US', `/p/${k('b-old')}`), { entityId: b, class: 'former' }],
        ]),
      );
      // The same key on the channel that holds it.
      expect(await sitemap.entitiesAtPaths!(two, [{ languageCode: 'en-US', logicalPath: `/p/${k('b-two')}` }])).toEqual(
        new Map([[addressClassKey('en-US', `/p/${k('b-two')}`), { entityId: b, class: 'live' }]]),
      );
    });

    it('ignores availability and audience, but not the channel the product is in', async () => {
      const closed = await product(k('closed'), { closed: true, restricted: true });
      const elsewhere = await product(k('elsewhere'), { channels: [two.id] });
      const { sitemap } = sources(counted(em));
      const answer = await sitemap.entitiesAtPaths!(one, [
        { languageCode: 'en-US', logicalPath: `/p/${k('closed')}` },
        { languageCode: 'en-US', logicalPath: `/p/${k('elsewhere')}` },
      ]);
      expect(answer).toEqual(new Map([[addressClassKey('en-US', `/p/${k('closed')}`), { entityId: closed, class: 'live' }]]));
      expect((await sitemap.entitiesAtPaths!(two, [{ languageCode: 'en-US', logicalPath: `/p/${k('elsewhere')}` }])).get(
        addressClassKey('en-US', `/p/${k('elsewhere')}`),
      )).toEqual({ entityId: elsewhere, class: 'live' });
    });

    it('costs the same statements for one path as for many, and none for a path it cannot hold', async () => {
      const b = await product(k('b'));
      await former(b, one.id, 'en-US', k('b-old'));
      const few = counted(em);
      await sources(few).sitemap.entitiesAtPaths!(one, [{ languageCode: 'en-US', logicalPath: `/p/${k('b')}` }]);
      const many = counted(em);
      await sources(many).sitemap.entitiesAtPaths!(
        one,
        Array.from({ length: 40 }, (_, index) => ({ languageCode: languages[index % 2]!, logicalPath: `/p/${index === 0 ? k('b') : k(`x${index}`)}` })),
      );
      expect(few.statements()).toBeGreaterThan(0);
      expect(many.statements()).toBe(few.statements());
      const none = counted(em);
      expect((await sources(none).sitemap.entitiesAtPaths!(one, [{ languageCode: 'en-US', logicalPath: '/about' }])).size).toBe(0);
      expect(none.statements()).toBe(0);
    });

    it('agrees with classifyPaths over one fixture: live, former, unknown', async () => {
      const b = await product(k('b'));
      await key(b, one.id, 'en-US', k('b-en'));
      await former(b, one.id, 'en-US', k('b-old'));
      const { sitemap, classify } = sources(counted(em));
      const items = [
        { languageCode: 'en-US', logicalPath: `/p/${k('b-en')}` },
        { languageCode: 'en-US', logicalPath: `/p/${k('b-old')}` },
        { languageCode: 'en-US', logicalPath: `/p/${k('nobody')}` },
      ];
      const entities = await sitemap.entitiesAtPaths!(one, items);
      const classes = await classify(one.id, items);
      expect(new Map([...entities].map(([at, held]) => [at, held.class]))).toEqual(classes);
      expect([...classes.values()]).toEqual(['live', 'former']);
    });
  });

  describe('categories', () => {
    async function category(slug: string, options: { active?: boolean } = {}): Promise<string> {
      const id = randomUUID();
      await sql(
        `insert into "categories" ("id", "parent_category_id", "name", "slug", "sort_order", "is_active", "deleted_at", "custom_field_values", "created_at", "updated_at")
         values (?, null, '{"en-US":"T220"}'::jsonb, ?, 0, ?, null, '{}'::jsonb, now(), now())`,
        [id, slug, options.active ?? true],
      );
      return id;
    }
    const key = (categoryId: string, channelId: string, languageCode: string | null, value: string) =>
      sql(
        `insert into "category_url_keys" ("id", "category_id", "sales_channel_id", "language_code", "key", "created_at", "updated_at")
         values (?, ?, ?, ?, ?, now(), now())`,
        [randomUUID(), categoryId, channelId, languageCode, value],
      );
    const assigned = {
      entityIdsInChannelSubquery: (channelId: string) => ({
        sql: 'select category_id from sales_channel_categories where sales_channel_id = ?',
        params: [channelId],
      }),
    };
    const sitemap = (counter: { em: EntityManager }): SitemapSource =>
      createCategoriesSitemapSource({ emFactory: () => counter.em, membership: assigned });

    it('answers live with the category for its current address in its language, nothing else; keeps no former key', async () => {
      const tools = await category(k('tools'));
      await key(tools, one.id, 'en-US', k('tools-en'));
      await key(tools, two.id, 'en-US', k('tools-two'));
      const answer = await sitemap(counted(em)).entitiesAtPaths!(one, [
        { languageCode: 'en-US', logicalPath: `/c/${k('tools-en')}` },
        { languageCode: 'pl-PL', logicalPath: `/c/${k('tools')}` },
        { languageCode: 'pl-PL', logicalPath: `/c/${k('tools-en')}` },
        { languageCode: 'en-US', logicalPath: `/c/${k('tools-two')}` },
        { languageCode: 'en-US', logicalPath: `/c/${k('nobody')}` },
        { languageCode: 'en-US', logicalPath: `/p/${k('tools')}` },
      ]);
      expect(answer).toEqual(
        new Map([
          [addressClassKey('en-US', `/c/${k('tools-en')}`), { entityId: tools, class: 'live' }],
          [addressClassKey('pl-PL', `/c/${k('tools')}`), { entityId: tools, class: 'live' }],
        ]),
      );
    });

    it('holds nothing for a category the channel does not show (issue #2680): its address there answers 404', async () => {
      const root = await category(k('shown'));
      const hidden = await category(k('hidden'));
      const child = await category(k('child'));
      await sql(`update categories set parent_category_id = ? where id = ?`, [hidden, child]);
      for (const id of [root, child]) await sql(`insert into sales_channel_categories (sales_channel_id, category_id) values (?, ?)`, [one.id, id]);
      const items = ['shown', 'hidden', 'child'].map((slug) => ({ languageCode: 'pl-PL', logicalPath: `/c/${k(slug)}` }));
      const holders = async (channel: SitemapSourceChannel) =>
        [...(await sitemap(counted(em)).entitiesAtPaths!(channel, items)).values()].map((held) => held.entityId);
      expect(await holders(one)).toEqual([root]);
      // A channel with no assignment shows every category.
      expect(await holders(two)).toEqual([root, hidden, child]);
    });

    it('holds nothing for an unreachable category', async () => {
      const free = await category(k('free'));
      await category(k('off'), { active: false });
      const answer = await sitemap(counted(em)).entitiesAtPaths!(two, [
        { languageCode: 'pl-PL', logicalPath: `/c/${k('free')}` },
        { languageCode: 'pl-PL', logicalPath: `/c/${k('off')}` },
      ]);
      expect(answer).toEqual(new Map([[addressClassKey('pl-PL', `/c/${k('free')}`), { entityId: free, class: 'live' }]]));
    });

    it('costs the same statements for one path as for many, and none for a path it cannot hold', async () => {
      await category(k('tools'));
      const few = counted(em);
      await sitemap(few).entitiesAtPaths!(one, [{ languageCode: 'en-US', logicalPath: `/c/${k('tools')}` }]);
      const many = counted(em);
      await sitemap(many).entitiesAtPaths!(
        one,
        Array.from({ length: 40 }, (_, index) => ({ languageCode: languages[index % 2]!, logicalPath: `/c/${index === 0 ? k('tools') : k(`x${index}`)}` })),
      );
      expect(few.statements()).toBeGreaterThan(0);
      expect(many.statements()).toBe(few.statements());
      const none = counted(em);
      expect((await sitemap(none).entitiesAtPaths!(one, [{ languageCode: 'en-US', logicalPath: '/about' }])).size).toBe(0);
      expect(none.statements()).toBe(0);
    });

    it('agrees with classifyCategoryPaths over one fixture: live, former (none kept), unknown', async () => {
      const tools = await category(k('tools'));
      await key(tools, one.id, 'en-US', k('tools-en'));
      const items = [
        { languageCode: 'en-US', logicalPath: `/c/${k('tools-en')}` },
        { languageCode: 'en-US', logicalPath: `/c/${k('tools')}` },
        { languageCode: 'pl-PL', logicalPath: `/c/${k('tools-en')}` },
        { languageCode: 'en-US', logicalPath: `/c/${k('nobody')}` },
      ];
      const entities = await sitemap(counted(em)).entitiesAtPaths!(one, items);
      const live = await classifyCategoryPaths(em, { id: one.id, languages }, items);
      expect(new Set([...entities.keys()])).toEqual(new Set([...live].map((index) => addressClassKey(items[index]!.languageCode, items[index]!.logicalPath))));
      expect([...entities.values()].every((held) => held.class === 'live' && held.entityId === tools)).toBe(true);
      expect(entities.size).toBe(2);
    });
  });
});
