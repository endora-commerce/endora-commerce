import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BLOG_CONTENT_CHANGED_EVENT, blogContentChangedEventSchema } from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/217-sitemap-index/` T043 — every blog write that changes what the storefront blog shows
 * publishes `blog.content_changed.v1` once it committed, naming the channels the post or category
 * was assigned to before or after it (every channel for a platform-wide setting), and
 * a refused write publishes nothing. Drives the real admin routes and reads the payloads off the bus.
 */
describe('blog writes report their channels on blog.content_changed.v1 (217)', () => {
  let h: BackendServerHandle;
  let off: () => void;
  const reported: Array<readonly string[] | null> = [];
  const admin = { b2b_session: 'stub-admin-session' };
  const run = `bce-${randomUUID().slice(0, 8)}`;
  let A: { id: string; code: string };
  let B: { id: string; code: string };
  const created = { posts: [] as string[], categories: [] as string[] };

  async function call(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'GET', url: string, body?: unknown) {
    return h.app.inject({
      method,
      url,
      cookies: admin,
      ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, payload: JSON.stringify(body) }),
    });
  }
  /** The channels each event of one write reported, after the write answered. */
  async function write(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown) {
    reported.length = 0;
    const res = await call(method, url, body);
    expect(res.statusCode, res.body).toBeLessThan(300);
    const data = (res.body.length > 0 ? (res.json() as { data?: { id: string; version: number } }).data : undefined) ?? { id: '', version: 0 };
    return { data, reported: [...reported] };
  }
  const version = async (kind: 'posts' | 'categories', id: string) =>
    ((await call('GET', `/api/v1/admin/blog/${kind}/${id}`)).json() as { data: { version: number } }).data.version;
  const sorted = (...ids: string[]) => [...ids].sort();

  async function channel(suffix: string) {
    const em = h.em();
    const row = em.create(SalesChannel, {
      code: `${run}-${suffix}`,
      name: { 'pl-PL': `Blog ${suffix}` },
      languages: ['pl-PL', 'en-US'],
      defaultLanguage: 'pl-PL',
      currencies: ['PLN'],
      defaultCurrency: 'PLN',
      active: true,
      systemDefault: false,
      status: 'active',
      prefixDefaultLanguage: false,
    });
    await em.persist(row).flush();
    return { id: row.id, code: row.code };
  }

  beforeAll(async () => {
    h = await setupBackendServer({ seed: 'none' });
    A = await channel('a');
    B = await channel('b');
    off = h.eventBus.on(BLOG_CONTENT_CHANGED_EVENT as never, (payload: unknown) => {
      reported.push(blogContentChangedEventSchema.parse(payload).salesChannelIds);
    });
  });

  afterAll(async () => {
    off?.();
    if (!h) return;
    const sql = (text: string, params: unknown[]) => h.em().getConnection().execute(text, params);
    for (const id of [...created.posts, ...created.categories]) {
      await sql('delete from blog_url_keys where entity_id = ?', [id]);
      await sql('delete from blog_url_redirects where entity_id = ?', [id]);
    }
    for (const id of created.posts) {
      for (const table of ['blog_post_categories', 'blog_post_languages', 'blog_post_sales_channels', 'blog_post_tags']) {
        await sql(`delete from ${table} where blog_post_id = ?`, [id]);
      }
      await sql('delete from blog_posts where id = ?', [id]);
    }
    for (const id of created.categories) {
      await sql('delete from blog_category_languages where blog_category_id = ?', [id]);
      await sql('delete from blog_category_sales_channels where blog_category_id = ?', [id]);
      await sql('delete from blog_categories where id = ?', [id]);
    }
    for (const c of [A, B]) {
      await sql('delete from blog_url_prefixes where sales_channel_id = ?', [c.id]);
      await sql('delete from sales_channels where id = ?', [c.id]);
    }
    await teardownBackendServer(h);
  });

  it('a post: create, edit, channel change, activation, publication, content and delete', async () => {
    const made = await write('POST', '/api/v1/admin/blog/posts', {
      name: { 'pl-PL': 'Wpis', 'en-US': 'Post' },
      slug: `${run}-post`,
      salesChannelIds: [A.id],
      languages: ['pl-PL', 'en-US'],
      categoryIds: [],
    });
    const id = made.data.id;
    created.posts.push(id);
    expect(made.reported).toEqual([[A.id]]);

    expect((await write('PATCH', `/api/v1/admin/blog/posts/${id}`, { name: { 'pl-PL': 'Wpis 2', 'en-US': 'Post 2' }, version: await version('posts', id) })).reported).toEqual([[A.id]]);
    expect((await write('PATCH', `/api/v1/admin/blog/posts/${id}`, { salesChannelIds: [B.id], version: await version('posts', id) })).reported).toEqual([sorted(A.id, B.id)]);
    expect((await write('POST', `/api/v1/admin/blog/posts/${id}/publish`, { version: await version('posts', id) })).reported).toEqual([[B.id]]);
    expect((await write('PATCH', `/api/v1/admin/blog/posts/${id}`, { active: false, version: await version('posts', id) })).reported).toEqual([[B.id]]);
    expect((await write('PATCH', `/api/v1/admin/blog/posts/${id}`, { active: true, version: await version('posts', id) })).reported).toEqual([[B.id]]);
    expect(
      (await write('PUT', `/api/v1/admin/blog/posts/${id}/content`, {
        content: { schema_version: 1, languages: { 'pl-PL': { content: [], root: {} }, 'en-US': { content: [], root: {} } } },
        version: await version('posts', id),
      })).reported,
    ).toEqual([[B.id]]);
    expect((await write('POST', `/api/v1/admin/blog/posts/${id}/unpublish`, { version: await version('posts', id) })).reported).toEqual([[B.id]]);
    expect((await write('POST', `/api/v1/admin/blog/posts/${id}/archive`, { version: await version('posts', id) })).reported).toEqual([[B.id]]);
    expect((await write('DELETE', `/api/v1/admin/blog/posts/${id}`, { version: await version('posts', id) })).reported).toEqual([[B.id]]);
  });

  it('a refused post write reports nothing', async () => {
    const made = await write('POST', '/api/v1/admin/blog/posts', {
      name: { 'pl-PL': 'Konflikt' },
      slug: `${run}-conflict`,
      salesChannelIds: [A.id],
      languages: ['pl-PL'],
      categoryIds: [],
    });
    created.posts.push(made.data.id);
    reported.length = 0;
    const stale = await call('PATCH', `/api/v1/admin/blog/posts/${made.data.id}`, { name: { 'pl-PL': 'X' }, version: made.data.version + 5 });
    expect(stale.statusCode).toBe(409);
    const unknown = await call('POST', `/api/v1/admin/blog/posts/${randomUUID()}/publish`, { version: 1 });
    expect(unknown.statusCode).toBe(404);
    expect(reported).toEqual([]);
  });

  it('a category: create, edit, move, delete; a refused one reports nothing', async () => {
    const made = await write('POST', '/api/v1/admin/blog/categories', {
      parentId: null,
      name: { 'pl-PL': 'Porady', 'en-US': 'Tips' },
      slug: `${run}-cat`,
      salesChannelIds: [A.id],
      languages: ['pl-PL', 'en-US'],
    });
    const id = made.data.id;
    created.categories.push(id);
    expect(made.reported).toEqual([[A.id]]);
    expect((await write('PATCH', `/api/v1/admin/blog/categories/${id}`, { enabled: false, version: await version('categories', id) })).reported).toEqual([[A.id]]);
    expect((await write('PATCH', `/api/v1/admin/blog/categories/${id}`, { salesChannelIds: [A.id, B.id], version: await version('categories', id) })).reported).toEqual([sorted(A.id, B.id)]);
    expect((await write('PUT', `/api/v1/admin/blog/categories/${id}/description`, { description: null, version: await version('categories', id) })).reported).toEqual([sorted(A.id, B.id)]);
    expect((await write('PUT', '/api/v1/admin/blog/categories/tree', { moves: [{ id, parentId: null, position: 7 }] })).reported).toEqual([sorted(A.id, B.id)]);

    reported.length = 0;
    expect((await call('PATCH', `/api/v1/admin/blog/categories/${id}`, { enabled: true, version: 999 })).statusCode).toBe(409);
    expect(reported).toEqual([]);

    expect((await write('DELETE', `/api/v1/admin/blog/categories/${id}`, { version: await version('categories', id) })).reported).toEqual([sorted(A.id, B.id)]);
  });

  it('a URL key, and a former key forgotten, report the channels of the post', async () => {
    const made = await write('POST', '/api/v1/admin/blog/posts', {
      name: { 'pl-PL': 'Klucz', 'en-US': 'Key' },
      slug: `${run}-key`,
      salesChannelIds: [A.id],
      languages: ['pl-PL', 'en-US'],
      categoryIds: [],
    });
    created.posts.push(made.data.id);
    const put = await write('PUT', `/api/v1/admin/blog/posts/${made.data.id}/url-keys`, {
      keys: [{ languageCode: 'en-US', key: `${run}-key-en` }],
      version: await version('posts', made.data.id),
    });
    expect(put.reported).toEqual([[A.id]]);
    await write('PUT', `/api/v1/admin/blog/posts/${made.data.id}/url-keys`, {
      keys: [{ languageCode: 'en-US', key: `${run}-key-en-2` }],
      version: await version('posts', made.data.id),
    });
    const former = (await h.em().getConnection().execute<Array<{ id: string }>>(
      'select id::text as id from blog_url_redirects where entity_id = ? order by created_at limit 1',
      [made.data.id],
    ))[0]!;
    expect((await write('DELETE', `/api/v1/admin/blog/posts/${made.data.id}/url-redirects/${former.id}`)).reported).toEqual([[A.id]]);
  });

  it('a blog setting reports the channels it was written for, or every channel', async () => {
    await write('PUT', '/api/v1/admin/settings/blog.url_prefix/value', {
      scope: 'subset',
      salesChannelCodes: [A.code],
      value: `${run}-news`.slice(0, 60),
    });
    // `settings` publishes its change without waiting for the subscribers, so the report follows the answer.
    await expect.poll(() => reported).toEqual([[A.id]]);
    await write('PUT', '/api/v1/admin/settings/blog.posts_per_page/value', { scope: 'all', value: 13 });
    await expect.poll(() => reported).toEqual([null]);
    await call('PUT', '/api/v1/admin/settings/blog.posts_per_page/value', { scope: 'all', value: 12 });
    await call('DELETE', `/api/v1/admin/settings/blog.url_prefix/values?salesChannelCodes=${A.code}`);
  });
});
