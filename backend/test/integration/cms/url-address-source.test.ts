import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addressClassKey, CMS_CONTENT_CHANGED_EVENT, type UrlAddressSource } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` T035 (cms) — the `cms_page` address source, as `cms` registers it in
 * `urlAddressSourceRegistry`: the public path per channel and language through `page-paths.ts`,
 * published and active pages only, nested paths, slug resolution (`contracts/events-and-ports.md` §3).
 */

describe('cms page address source (213 T035)', () => {
  let h: BackendServerHandle;
  let source: UrlAddressSource;
  const tag = randomUUID().slice(0, 8);
  const channelX = randomUUID();
  const channelY = randomUUID();
  const ids = { parent: randomUUID(), child: randomUUID(), draft: randomUUID(), inactive: randomUUID(), bilingual: randomUUID() };
  const slug = (name: string) => `${name}-${tag}`;
  const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);

  async function page(id: string, name: string, options: { status?: string; active?: boolean; languages?: string[]; channel?: string } = {}) {
    const status = options.status ?? 'published';
    const languages = options.languages ?? ['en-US'];
    const content = { languages: Object.fromEntries(languages.map((l) => [l, { root: { props: {} }, content: [] }])) };
    await sql(
      `insert into cms_pages
        (id, path, status, title, body, published_at, archived_at, created_at, updated_at,
         name, slug, active, description, meta_title, meta_description, meta_keywords, content, languages, version)
       values (?, ?, ?, '{"en-US":"t"}'::jsonb, '{"en-US":""}'::jsonb, ?, null, now(), now(), ?, ?, ?, null,
               '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, ?::jsonb, ?::jsonb, 1)`,
      [id, `${slug(name)}-${id.slice(0, 8)}`, status, status === 'published' ? new Date() : null, `Page ${name}`, slug(name), options.active ?? true, JSON.stringify(content), JSON.stringify(languages)],
    );
    await sql(`insert into cms_page_sales_channels (page_id, sales_channel_id, slug) values (?, ?, ?)`, [id, options.channel ?? channelX, slug(name)]);
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    for (const id of [channelX, channelY]) {
      await sql(
        `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, created_at, updated_at)
         values (?, ?, '{"en-US":"213 cms"}'::jsonb, 'en-US', '["en-US","pl-PL"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
        [id, `urc-${id.slice(0, 8)}`],
      );
    }
    await page(ids.parent, 'parent');
    await page(ids.child, 'child');
    await sql(`update cms_pages set parent_page_id = ?, parent_path_in_url = true where id = ?`, [ids.parent, ids.child]);
    await page(ids.draft, 'draft', { status: 'draft' });
    await page(ids.inactive, 'inactive', { active: false });
    await page(ids.bilingual, 'bilingual', { languages: ['en-US', 'pl-PL'] });
    const entry = h.container
      .resolve<{ lookup(type: string): { source: UrlAddressSource; contributorModuleId: string } | null }>('urlAddressSourceRegistry')
      .lookup('cms_page');
    expect(entry?.contributorModuleId).toBe('cms');
    source = entry!.source;
  });

  afterAll(async () => {
    if (h) {
      const all = Object.values(ids);
      const list = all.map(() => '?').join(',');
      await sql(`delete from cms_page_sales_channels where page_id in (${list})`, all);
      await sql(`update cms_pages set parent_page_id = null where id in (${list})`, all);
      await sql(`delete from cms_pages where id in (${list})`, all);
      await sql(`delete from sales_channels where id in (?, ?)`, [channelX, channelY]);
      await teardownBackendServer(h);
    }
  });

  it('declares itself: move tracking (T085, T091), the CMS change event', () => {
    expect(source.tracksMoves).toBe(true);
    expect(source.changeEvents).toEqual([CMS_CONTENT_CHANGED_EVENT]);
  });

  it('answers public paths per servable language, nested, for published active pages only', async () => {
    const answer = await source.compileAddresses(channelX, Object.values(ids));
    expect(answer.get(ids.parent)).toEqual({ visibility: 'public', paths: new Map([['en-US', `/${slug('parent')}`]]) });
    expect(answer.get(ids.child)).toEqual({ visibility: 'public', paths: new Map([['en-US', `/${slug('parent')}/${slug('child')}`]]) });
    expect(answer.get(ids.bilingual)?.paths).toEqual(
      new Map([
        ['en-US', `/${slug('bilingual')}`],
        ['pl-PL', `/${slug('bilingual')}`],
      ]),
    );
    expect(answer.has(ids.draft)).toBe(false);
    expect(answer.has(ids.inactive)).toBe(false);
    expect((await source.compileAddresses(channelY, [ids.parent])).size).toBe(0);
  });

  it('answers the address to any visitor in a language the page is served in', async () => {
    const visitor = { salesChannelId: channelX, customerAccountId: null, organizationId: null };
    expect(await source.visibleAddress(visitor, ids.child, 'en-US')).toBe(`/${slug('parent')}/${slug('child')}`);
    expect(await source.visibleAddress(visitor, ids.child, 'pl-PL')).toBeNull();
    expect(await source.visibleAddress(visitor, ids.draft, 'en-US')).toBeNull();
    expect(await source.visibleAddress({ ...visitor, salesChannelId: channelY }, ids.child, 'en-US')).toBeNull();
  });

  it('classifies served page paths as live and nothing else', async () => {
    const classes = await source.classifyPaths(channelX, [
      { languageCode: 'en-US', logicalPath: `/${slug('parent')}/${slug('child')}` },
      { languageCode: 'en-US', logicalPath: `/${slug('draft')}` },
      { languageCode: 'pl-PL', logicalPath: `/${slug('parent')}` },
      { languageCode: 'pl-PL', logicalPath: `/${slug('bilingual')}` },
    ]);
    expect(classes).toEqual(
      new Map([
        [addressClassKey('en-US', `/${slug('parent')}/${slug('child')}`), 'live'],
        [addressClassKey('pl-PL', `/${slug('bilingual')}`), 'live'],
      ]),
    );
  });

  it('resolves slugs, answers existing ids as visible and unknown ids as missing, keeps no former keys', async () => {
    const admin = { adminUserId: null };
    expect(await source.resolveKeys([slug('parent'), 'no-such-page'], admin)).toEqual(new Map([[slug('parent'), ids.parent]]));
    const unknown = randomUUID();
    expect(await source.visibleToAdmin([ids.parent, unknown], admin)).toEqual(new Set([ids.parent]));
    expect(await source.missing([ids.parent, unknown])).toEqual(new Set([unknown]));
    expect(await source.formerAddresses(channelX, null, 10)).toEqual({ items: [], next: null });
  });
});
