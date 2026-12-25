import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { addressClassKey, type SitemapSource, type SitemapSourceChannel } from '@endora-commerce/contracts';
import { createCmsSitemapSource } from '../../../../packages/modules/cms/src/backend/services/cms-sitemap-source.js';
import { createCmsPageAddressSource } from '../../../../packages/modules/cms/src/backend/services/url-address-source.js';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * `specs/220-page-robots-canonical/` T027 (ruling OQ-1; `contracts/sitemap-indexability.md` §1) —
 * which CMS page holds a (language, logical path) on a channel, answered by cms's `cms` sitemap
 * source over the database: `live` with the page for its localized path in a language it is served
 * in, nothing for another language's spelling, another channel's page or an unknown path. CMS pages
 * keep no former key (`url_redirects` tracks their moves), so `former` is never answered. No
 * audience applies, and the home-page setting is not read. The answer comes from the same lookup as
 * spec 213's `classifyPaths`, so the two agree, and costs a fixed number of statements.
 */

const untouched = new Proxy({}, { get: () => () => { throw new Error('entitiesAtPaths reads no setting'); } });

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

describe('220 T027 — the cms sitemap source answers which page holds a path', () => {
  let db: TestDb;
  let em: EntityManager;
  let p: string;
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
    p = `t220c${randomUUID().replace(/-/g, '').slice(0, 8)}`;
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

  async function page(
    slug: string,
    options: { languages?: string[]; translations?: Record<string, { slug: string }>; channels?: string[]; status?: string } = {},
  ): Promise<string> {
    const id = randomUUID();
    const status = options.status ?? 'published';
    const languages = options.languages ?? ['pl-PL', 'en-US'];
    const content = { languages: Object.fromEntries(languages.map((l) => [l, { root: { props: {} }, content: [] }])) };
    await em.execute(
      `insert into cms_pages
        (id, path, status, title, body, published_at, archived_at, created_at, updated_at,
         name, slug, active, description, meta_title, meta_description, meta_keywords, content, languages, translations, version)
       values (?, ?, ?, '{"en-US":"t"}'::jsonb, '{"en-US":""}'::jsonb, ?, null, now(), now(), ?, ?, true, null,
               '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, ?::jsonb, ?::jsonb, ?::jsonb, 1)`,
      [
        id,
        `${slug}-${id.slice(0, 8)}`,
        status,
        status === 'published' ? new Date() : null,
        `Page ${slug}`,
        slug,
        JSON.stringify(content),
        JSON.stringify(languages),
        JSON.stringify(options.translations ?? {}),
      ],
    );
    for (const channel of options.channels ?? [one.id]) {
      await em.execute(`insert into cms_page_sales_channels (page_id, sales_channel_id, slug) values (?, ?, ?)`, [id, channel, slug]);
    }
    return id;
  }

  const sitemap = (counter: { em: EntityManager }): SitemapSource =>
    createCmsSitemapSource({ emFactory: () => counter.em, settings: untouched as never, homePageSetting: 'unused' });
  const address = (counter: { em: EntityManager }) =>
    createCmsPageAddressSource({
      emFactory: () => counter.em,
      channels: { getById: async (id: string) => ({ id, languages: ['pl-PL', 'en-US'], defaultLanguage: 'pl-PL' }) } as never,
      permissions: untouched as never,
    });

  it('answers live with the page for its path in a language it is served in, nothing else', async () => {
    const about = await page(k('o-nas'), { translations: { 'en-US': { slug: k('about') } } });
    await page(k('polish-only'), { languages: ['pl-PL'] });
    await page(k('elsewhere'), { channels: [two.id] });
    await page(k('draft'), { status: 'draft' });
    const answer = await sitemap(counted(em)).entitiesAtPaths!(one, [
      { languageCode: 'pl-PL', logicalPath: `/${k('o-nas')}` },
      { languageCode: 'en-US', logicalPath: `/${k('about')}` },
      { languageCode: 'pl-PL', logicalPath: `/${k('about')}` },
      { languageCode: 'en-US', logicalPath: `/${k('polish-only')}` },
      { languageCode: 'pl-PL', logicalPath: `/${k('elsewhere')}` },
      { languageCode: 'pl-PL', logicalPath: `/${k('nobody')}` },
    ]);
    expect(answer).toEqual(
      new Map([
        [addressClassKey('pl-PL', `/${k('o-nas')}`), { entityId: about, class: 'live' }],
        [addressClassKey('en-US', `/${k('about')}`), { entityId: about, class: 'live' }],
      ]),
    );
    // A draft is no address; publishing is the owner's rule, not an availability check.
    expect((await sitemap(counted(em)).entitiesAtPaths!(one, [{ languageCode: 'pl-PL', logicalPath: `/${k('draft')}` }])).size).toBe(0);
  });

  it('costs the same statements for one path as for many', async () => {
    await page(k('o-nas'));
    const few = counted(em);
    await sitemap(few).entitiesAtPaths!(one, [{ languageCode: 'pl-PL', logicalPath: `/${k('o-nas')}` }]);
    const many = counted(em);
    await sitemap(many).entitiesAtPaths!(
      one,
      Array.from({ length: 40 }, (_, index) => ({ languageCode: index % 2 === 0 ? 'pl-PL' : 'en-US', logicalPath: `/${k(`x${index}`)}` })),
    );
    expect(few.statements()).toBeGreaterThan(0);
    expect(many.statements()).toBe(few.statements());
    const none = counted(em);
    expect((await sitemap(none).entitiesAtPaths!(one, [])).size).toBe(0);
    expect(none.statements()).toBe(0);
  });

  it('agrees with classifyPaths over one fixture: live, former (none kept), unknown', async () => {
    const id = await page(k('o-nas'));
    await em.execute(`update cms_page_sales_channels set slug = ? where page_id = ?`, [k('nowe'), id]);
    const items = [
      { languageCode: 'pl-PL', logicalPath: `/${k('nowe')}` },
      { languageCode: 'pl-PL', logicalPath: `/${k('o-nas')}` },
      { languageCode: 'pl-PL', logicalPath: `/${k('nobody')}` },
    ];
    const entities = await sitemap(counted(em)).entitiesAtPaths!(one, items);
    const classes = await address(counted(em)).classifyPaths(one.id, items);
    expect(new Map([...entities].map(([at, held]) => [at, held.class]))).toEqual(classes);
    expect(entities).toEqual(new Map([[addressClassKey('pl-PL', `/${k('nowe')}`), { entityId: id, class: 'live' }]]));
  });
});
