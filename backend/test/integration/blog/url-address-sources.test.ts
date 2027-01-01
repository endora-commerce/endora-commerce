import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BLOG_CONTENT_CHANGED_EVENT, addressClassKey, type UrlAddressSource } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` T035 (blog) — the `blog_post` and `blog_category` address sources, as
 * `blog` registers them in `urlAddressSourceRegistry`: paths under the channel's blog prefix with
 * each language's effective key, served entities only, former keys from `blog_url_redirects`
 * (`contracts/events-and-ports.md` §3).
 */

describe('blog address sources (213 T035)', () => {
  let h: BackendServerHandle;
  let posts: UrlAddressSource;
  let categories: UrlAddressSource;
  const tag = randomUUID().slice(0, 8);
  const channelX = randomUUID();
  const channelY = randomUUID();
  const ids = { post: randomUUID(), draft: randomUUID(), category: randomUUID() };
  const key = (name: string) => `${name}-${tag}`;
  const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);

  beforeAll(async () => {
    h = await setupBackendServer();
    for (const id of [channelX, channelY]) {
      await sql(
        `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, created_at, updated_at)
         values (?, ?, '{"en-US":"213 blog"}'::jsonb, 'en-US', '["en-US","pl-PL"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
        [id, `urb-${id.slice(0, 8)}`],
      );
    }
    for (const [id, name, status] of [
      [ids.post, 'post', 'published'],
      [ids.draft, 'draft', 'draft'],
    ] as const) {
      await sql(
        `insert into blog_posts (id, slug, name, content, status, active, version, created_at, updated_at)
         values (?, ?, '{"en-US":"p"}'::jsonb, '{}'::jsonb, ?, true, 1, now(), now())`,
        [id, key(name), status],
      );
      await sql(`insert into blog_post_sales_channels (blog_post_id, sales_channel_id, slug) values (?, ?, ?)`, [id, channelX, key(name)]);
      for (const language of ['en-US', 'pl-PL']) {
        await sql(`insert into blog_post_languages (blog_post_id, language) values (?, ?)`, [id, language]);
      }
    }
    await sql(
      `insert into blog_categories (id, slug, name, enabled, version, created_at, updated_at)
       values (?, ?, '{"en-US":"c"}'::jsonb, true, 1, now(), now())`,
      [ids.category, key('cat')],
    );
    await sql(`insert into blog_category_sales_channels (blog_category_id, sales_channel_id, slug) values (?, ?, ?)`, [
      ids.category,
      channelX,
      key('cat'),
    ]);
    await sql(`insert into blog_url_keys (id, entity_kind, entity_id, language_code, key) values (?, 'post', ?, 'pl-PL', ?)`, [
      randomUUID(),
      ids.post,
      key('wpis'),
    ]);
    await sql(`insert into blog_url_redirects (id, entity_kind, entity_id, language_code, key) values (?, 'post', ?, 'en-US', ?)`, [
      randomUUID(),
      ids.post,
      key('old-post'),
    ]);
    const registry = h.container.resolve<{ lookup(type: string): { source: UrlAddressSource; contributorModuleId: string } | null }>(
      'urlAddressSourceRegistry',
    );
    const postEntry = registry.lookup('blog_post');
    const categoryEntry = registry.lookup('blog_category');
    expect(postEntry?.contributorModuleId).toBe('blog');
    expect(categoryEntry?.contributorModuleId).toBe('blog');
    posts = postEntry!.source;
    categories = categoryEntry!.source;
  });

  afterAll(async () => {
    if (h) {
      const all = Object.values(ids);
      const list = all.map(() => '?').join(',');
      await sql(`delete from blog_url_keys where entity_id in (${list})`, all);
      await sql(`delete from blog_url_redirects where entity_id in (${list})`, all);
      await sql(`delete from blog_post_languages where blog_post_id in (${list})`, all);
      await sql(`delete from blog_post_sales_channels where blog_post_id in (${list})`, all);
      await sql(`delete from blog_category_sales_channels where blog_category_id in (${list})`, all);
      await sql(`delete from blog_posts where id in (${list})`, all);
      await sql(`delete from blog_categories where id in (${list})`, all);
      await sql(`delete from sales_channels where id in (?, ?)`, [channelX, channelY]);
      await teardownBackendServer(h);
    }
  });

  it('declares itself: every blog change asks for a compile, no move tracking', () => {
    expect(posts.changeEvents).toEqual([BLOG_CONTENT_CHANGED_EVENT]);
    expect(categories.changeEvents).toEqual([BLOG_CONTENT_CHANGED_EVENT]);
    expect(posts.tracksMoves).toBe(false);
    expect(categories.tracksMoves).toBe(false);
  });

  it('answers post and category paths under the blog prefix with each language effective key', async () => {
    const answer = await posts.compileAddresses(channelX, [ids.post, ids.draft]);
    expect(answer.get(ids.post)).toEqual({
      visibility: 'public',
      paths: new Map([
        ['en-US', `/blog/${key('post')}`],
        ['pl-PL', `/blog/${key('wpis')}`],
      ]),
    });
    expect(answer.has(ids.draft)).toBe(false);
    expect((await posts.compileAddresses(channelY, [ids.post])).size).toBe(0);
    expect((await categories.compileAddresses(channelX, [ids.category])).get(ids.category)?.paths).toEqual(
      new Map([
        ['en-US', `/blog/${key('cat')}`],
        ['pl-PL', `/blog/${key('cat')}`],
      ]),
    );
  });

  it('answers the address to any visitor where the entity is served', async () => {
    const visitor = { salesChannelId: channelX, customerAccountId: null, organizationId: null };
    expect(await posts.visibleAddress(visitor, ids.post, 'pl-PL')).toBe(`/blog/${key('wpis')}`);
    expect(await posts.visibleAddress(visitor, ids.draft, 'en-US')).toBeNull();
    expect(await posts.visibleAddress({ ...visitor, salesChannelId: channelY }, ids.post, 'en-US')).toBeNull();
  });

  it('classifies current keys as live and kept former keys as former, each source its own kind', async () => {
    const items = [
      { languageCode: 'en-US', logicalPath: `/blog/${key('post')}` },
      { languageCode: 'en-US', logicalPath: `/blog/${key('old-post')}` },
      { languageCode: 'en-US', logicalPath: `/blog/${key('cat')}` },
      { languageCode: 'en-US', logicalPath: `/blog/${key('draft')}` },
      { languageCode: 'en-US', logicalPath: `/news/${key('post')}` },
    ];
    expect(await posts.classifyPaths(channelX, items)).toEqual(
      new Map([
        [addressClassKey('en-US', `/blog/${key('post')}`), 'live'],
        [addressClassKey('en-US', `/blog/${key('old-post')}`), 'former'],
      ]),
    );
    // The entity behind a former key, for the pairs that are one (issue #3219); redirected while SEO is on.
    expect(await posts.formerKeyTargets!(channelX, items)).toEqual(new Map([[addressClassKey('en-US', `/blog/${key('old-post')}`), ids.post]]));
    expect(posts.redirectsFormerKeys!()).toBe(true);
    expect(await categories.classifyPaths(channelX, items)).toEqual(new Map([[addressClassKey('en-US', `/blog/${key('cat')}`), 'live']]));
  });

  it('resolves slugs, answers missing ids and pages the former keys it keeps', async () => {
    const admin = { adminUserId: null };
    expect(await posts.resolveKeys([key('post'), key('cat')], admin)).toEqual(new Map([[key('post'), ids.post]]));
    expect(await categories.resolveKeys([key('cat')], admin)).toEqual(new Map([[key('cat'), ids.category]]));
    const unknown = randomUUID();
    expect(await posts.visibleToAdmin([ids.post, unknown], admin)).toEqual(new Set([ids.post]));
    expect(await posts.missing([ids.post, unknown])).toEqual(new Set([unknown]));
    const former = await posts.formerAddresses(channelX, null, 100);
    expect(former.items).toContainEqual({
      entityType: 'blog_post',
      entityId: ids.post,
      salesChannelId: channelX,
      languageCode: 'en-US',
      logicalPath: `/blog/${key('old-post')}`,
      createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    });
    expect((await posts.formerAddresses(channelY, null, 100)).items).toEqual([]);
  });
});
