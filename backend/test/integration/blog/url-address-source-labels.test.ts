import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { urlRedirectListResponseSchema, urlRedirectRuleSchema, type UrlAddressSource } from '@endora-commerce/contracts';
import { ensureAdminWithRole } from '../../helpers/admin-search-fixtures.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { ADMIN_COOKIES } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` T159 (blog) — a blog post's and a blog category's name for a URL
 * redirect's entity target (`targetLabel`), from the `blog_post` and `blog_category` address sources'
 * `labels`: only for an administrator who may read the blog (`blog.read`, the permission the blog's
 * own lists need), in the language asked for, never an address; `visibleToAdmin` and `resolveKeys`
 * apply the same rule. With `blog` off a rule list carries no name.
 */

const BASE = '/api/v1/admin/url-redirects';
const ADMIN = { b2b_session: 'stub-admin-session' };

describe('blog names for URL redirects (213 T159)', () => {
  let h: BackendServerHandle;
  let posts: UrlAddressSource;
  let categories: UrlAddressSource;
  const tag = randomUUID().slice(0, 8);
  const channelX = randomUUID();
  const ids = { post: randomUUID(), category: randomUUID(), deleted: randomUUID() };
  const reader = randomUUID();
  const outsider = randomUUID();
  const READER_SESSION = `stub-159-blog-reader-${tag}`;
  const OUTSIDER_SESSION = `stub-159-blog-outsider-${tag}`;
  const key = (name: string) => `${name}-${tag}`;
  const ruleIds: Record<string, string> = {};
  const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);

  beforeAll(async () => {
    h = await setupBackendServer({ moduleOverrides: { urlRedirectCompileQueue: { add: async () => ({}), close: async () => undefined } } });
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, created_at, updated_at)
       values (?, ?, '{"en-US":"213 blog names"}'::jsonb, 'en-US', '["en-US","pl-PL"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [channelX, `urbl-${tag}`],
    );
    for (const [id, deleted] of [
      [ids.post, false],
      [ids.deleted, true],
    ] as const) {
      await sql(
        `insert into blog_posts (id, slug, name, content, status, active, version, deleted_at, created_at, updated_at)
         values (?, ?, ?::jsonb, '{}'::jsonb, 'published', true, 1, ?, now(), now())`,
        [id, key(deleted ? 'gone' : 'post'), JSON.stringify({ 'en-US': `Launch ${tag}`, 'pl-PL': `Premiera ${tag}` }), deleted ? new Date() : null],
      );
      await sql(`insert into blog_post_sales_channels (blog_post_id, sales_channel_id, slug) values (?, ?, ?)`, [id, channelX, key(deleted ? 'gone' : 'post')]);
      await sql(`insert into blog_post_languages (blog_post_id, language) values (?, 'en-US'), (?, 'pl-PL')`, [id, id]);
    }
    await sql(
      `insert into blog_categories (id, slug, name, enabled, version, created_at, updated_at)
       values (?, ?, ?::jsonb, true, 1, now(), now())`,
      [ids.category, key('cat'), JSON.stringify({ 'en-US': `News ${tag}` })],
    );
    await sql(`insert into blog_category_sales_channels (blog_category_id, sales_channel_id, slug) values (?, ?, ?)`, [ids.category, channelX, key('cat')]);
    await ensureAdminWithRole(h, reader, `ur159_blog_reader_${tag}`, ['url_redirects:read', 'blog.read']);
    await ensureAdminWithRole(h, outsider, `ur159_blog_outsider_${tag}`, ['url_redirects:read']);
    ADMIN_COOKIES[READER_SESSION] = { adminUserId: reader };
    ADMIN_COOKIES[OUTSIDER_SESSION] = { adminUserId: outsider };
    const registry = h.container.resolve<{ lookup(type: string): { source: UrlAddressSource } | null }>('urlAddressSourceRegistry');
    posts = registry.lookup('blog_post')!.source;
    categories = registry.lookup('blog_category')!.source;
    for (const [name, entityType, entityId] of [
      ['post', 'blog_post', ids.post],
      ['cat', 'blog_category', ids.category],
    ] as const) {
      const res = await h.app.inject({
        method: 'POST',
        url: `${BASE}/rules`,
        cookies: ADMIN,
        payload: { salesChannelId: channelX, languageCode: 'en-US', matchType: 'exact', source: `/n159-blog-${name}-${tag}`, target: { kind: 'entity', entityType, entityId } },
      });
      expect(res.statusCode, res.body).toBe(201);
      ruleIds[name] = res.json().data.id;
    }
  });

  afterAll(async () => {
    delete ADMIN_COOKIES[READER_SESSION];
    delete ADMIN_COOKIES[OUTSIDER_SESSION];
    if (h) {
      const all = Object.values(ids);
      const list = all.map(() => '?').join(',');
      await sql(`delete from url_redirect_rules where source_display like ?`, [`%${tag}%`]);
      await sql(`delete from blog_post_languages where blog_post_id in (${list})`, all);
      await sql(`delete from blog_post_sales_channels where blog_post_id in (${list})`, all);
      await sql(`delete from blog_category_sales_channels where blog_category_id in (${list})`, all);
      await sql(`delete from blog_posts where id in (${list})`, all);
      await sql(`delete from blog_categories where id in (${list})`, all);
      await sql(`delete from sales_channels where id = ?`, [channelX]);
      await teardownBackendServer(h);
    }
  });

  it('names posts and categories in the language asked for, only to an administrator who may read the blog', async () => {
    expect(posts.labels).toBeTypeOf('function');
    expect(categories.labels).toBeTypeOf('function');
    const postLabels = posts.labels!.bind(posts);
    const categoryLabels = categories.labels!.bind(categories);
    expect(await postLabels([ids.post, ids.deleted, randomUUID()], { adminUserId: reader }, 'en-US')).toEqual(new Map([[ids.post, `Launch ${tag}`]]));
    expect(await postLabels([ids.post], { adminUserId: reader }, 'pl-PL')).toEqual(new Map([[ids.post, `Premiera ${tag}`]]));
    // A language the name has no entry for falls back to one it has.
    expect(await categoryLabels([ids.category], { adminUserId: reader }, 'pl-PL')).toEqual(new Map([[ids.category, `News ${tag}`]]));
    expect(await categoryLabels([ids.category], { adminUserId: null }, 'en-US')).toEqual(new Map([[ids.category, `News ${tag}`]]));
    expect((await postLabels([ids.post], { adminUserId: outsider }, 'en-US')).size).toBe(0);
    expect((await categoryLabels([ids.category], { adminUserId: outsider }, 'en-US')).size).toBe(0);
  });

  it('applies the same read rule to visibility and key resolution', async () => {
    expect(await posts.visibleToAdmin([ids.post], { adminUserId: reader })).toEqual(new Set([ids.post]));
    expect((await posts.visibleToAdmin([ids.post], { adminUserId: outsider })).size).toBe(0);
    expect((await categories.visibleToAdmin([ids.category], { adminUserId: outsider })).size).toBe(0);
    expect(await posts.resolveKeys([key('post')], { adminUserId: reader })).toEqual(new Map([[key('post'), ids.post]]));
    expect((await posts.resolveKeys([key('post')], { adminUserId: outsider })).size).toBe(0);
  });

  it('gives rules their entity names only for a caller with blog.read', async () => {
    const list = async (cookies: Record<string, string>) => {
      const res = await h.app.inject({ method: 'GET', url: `${BASE}/rules?channelId=${channelX}&q=n159-blog-&limit=50`, cookies });
      expect(res.statusCode, res.body).toBe(200);
      return new Map(urlRedirectListResponseSchema.parse(res.json()).data.map((row) => [row.id, row]));
    };
    const named = await list({ b2b_session: READER_SESSION });
    expect(named.get(ruleIds['post'] as string)?.targetLabel).toBe(`Launch ${tag}`);
    expect(named.get(ruleIds['cat'] as string)?.targetLabel).toBe(`News ${tag}`);
    const hidden = await list({ b2b_session: OUTSIDER_SESSION });
    expect(hidden.get(ruleIds['post'] as string)).not.toHaveProperty('targetLabel');
    expect(hidden.get(ruleIds['cat'] as string)).not.toHaveProperty('targetLabel');
    const single = async (cookies: Record<string, string>) =>
      urlRedirectRuleSchema.parse((await h.app.inject({ method: 'GET', url: `${BASE}/rules/${ruleIds['post']}`, cookies })).json().data);
    expect((await single({ b2b_session: READER_SESSION })).targetLabel).toBe(`Launch ${tag}`);
    expect(await single({ b2b_session: OUTSIDER_SESSION })).not.toHaveProperty('targetLabel');
  });

  it('gives no name while blog is switched off', async () => {
    const rows = await withModuleOff('blog', 'deactivated', async () => {
      const res = await h.app.inject({ method: 'GET', url: `${BASE}/rules?channelId=${channelX}&q=n159-blog-&limit=50`, cookies: ADMIN });
      return urlRedirectListResponseSchema.parse(res.json()).data;
    });
    expect(rows.map((row) => row.id).sort()).toEqual([ruleIds['post'], ruleIds['cat']].sort());
    for (const row of rows) expect(row).not.toHaveProperty('targetLabel');
  });
});
