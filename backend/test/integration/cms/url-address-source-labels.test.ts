import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { urlRedirectListResponseSchema, urlRedirectRuleSchema, type UrlAddressSource } from '@endora-commerce/contracts';
import { ensureAdminWithRole } from '../../helpers/admin-search-fixtures.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { ADMIN_COOKIES } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` T159 (cms) — a CMS page's name for a URL redirect's entity target
 * (`targetLabel`), from the `cms_page` address source's `labels`: only for an administrator who may
 * read CMS pages (`cms.read`, the permission the CMS's own page list needs), in the language asked
 * for, never an address; and `visibleToAdmin` / `resolveKeys` apply the same rule. With `cms` off a
 * rule list carries no name.
 */

const BASE = '/api/v1/admin/url-redirects';
const ADMIN = { b2b_session: 'stub-admin-session' };

describe('cms page names for URL redirects (213 T159)', () => {
  let h: BackendServerHandle;
  let source: UrlAddressSource;
  const tag = randomUUID().slice(0, 8);
  const channelX = randomUUID();
  const pageId = randomUUID();
  const reader = randomUUID();
  const outsider = randomUUID();
  const READER_SESSION = `stub-159-cms-reader-${tag}`;
  const OUTSIDER_SESSION = `stub-159-cms-outsider-${tag}`;
  const slug = `spring-${tag}`;
  let ruleId: string;
  const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);

  beforeAll(async () => {
    h = await setupBackendServer({ moduleOverrides: { urlRedirectCompileQueue: { add: async () => ({}), close: async () => undefined } } });
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, created_at, updated_at)
       values (?, ?, '{"en-US":"213 cms names"}'::jsonb, 'en-US', '["en-US","pl-PL"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [channelX, `urcl-${tag}`],
    );
    const content = { languages: { 'en-US': { root: { props: {} }, content: [] }, 'pl-PL': { root: { props: {} }, content: [] } } };
    await sql(
      `insert into cms_pages
        (id, path, status, title, body, published_at, archived_at, created_at, updated_at,
         name, slug, active, description, meta_title, meta_description, meta_keywords, content, languages, translations, version)
       values (?, ?, 'published', '{"en-US":"t"}'::jsonb, '{"en-US":""}'::jsonb, now(), null, now(), now(), ?, ?, true, null,
               '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, ?::jsonb, '["en-US","pl-PL"]'::jsonb, ?::jsonb, 1)`,
      [pageId, `${slug}-path`, `Spring sale ${tag}`, slug, JSON.stringify(content), JSON.stringify({ 'pl-PL': { name: `Wyprzedaż ${tag}` } })],
    );
    await sql(`insert into cms_page_sales_channels (page_id, sales_channel_id, slug) values (?, ?, ?)`, [pageId, channelX, slug]);
    await ensureAdminWithRole(h, reader, `ur159_cms_reader_${tag}`, ['url_redirects:read', 'cms.read']);
    await ensureAdminWithRole(h, outsider, `ur159_cms_outsider_${tag}`, ['url_redirects:read']);
    ADMIN_COOKIES[READER_SESSION] = { adminUserId: reader };
    ADMIN_COOKIES[OUTSIDER_SESSION] = { adminUserId: outsider };
    source = h.container
      .resolve<{ lookup(type: string): { source: UrlAddressSource } | null }>('urlAddressSourceRegistry')
      .lookup('cms_page')!.source;
    const res = await h.app.inject({
      method: 'POST',
      url: `${BASE}/rules`,
      cookies: ADMIN,
      payload: { salesChannelId: channelX, languageCode: 'pl-PL', matchType: 'exact', source: `/n159-cms-${tag}`, target: { kind: 'entity', entityType: 'cms_page', entityId: pageId } },
    });
    expect(res.statusCode, res.body).toBe(201);
    ruleId = res.json().data.id;
  });

  afterAll(async () => {
    delete ADMIN_COOKIES[READER_SESSION];
    delete ADMIN_COOKIES[OUTSIDER_SESSION];
    if (h) {
      await sql(`delete from url_redirect_rules where source_display like ?`, [`%${tag}%`]);
      await sql(`delete from cms_page_sales_channels where page_id = ?`, [pageId]);
      await sql(`delete from cms_pages where id = ?`, [pageId]);
      await sql(`delete from sales_channels where id = ?`, [channelX]);
      await teardownBackendServer(h);
    }
  });

  it('names a page in the language asked for, only to an administrator who may read CMS pages', async () => {
    const unknown = randomUUID();
    expect(source.labels).toBeTypeOf('function');
    const labels = source.labels!.bind(source);
    expect(await labels([pageId, unknown], { adminUserId: reader }, 'en-US')).toEqual(new Map([[pageId, `Spring sale ${tag}`]]));
    expect(await labels([pageId], { adminUserId: reader }, 'pl-PL')).toEqual(new Map([[pageId, `Wyprzedaż ${tag}`]]));
    expect(await labels([pageId], { adminUserId: null }, 'en-US')).toEqual(new Map([[pageId, `Spring sale ${tag}`]]));
    expect((await labels([pageId], { adminUserId: outsider }, 'en-US')).size).toBe(0);
  });

  it('applies the same read rule to visibility and key resolution', async () => {
    expect(await source.visibleToAdmin([pageId], { adminUserId: reader })).toEqual(new Set([pageId]));
    expect((await source.visibleToAdmin([pageId], { adminUserId: outsider })).size).toBe(0);
    expect(await source.resolveKeys([slug], { adminUserId: reader })).toEqual(new Map([[slug, pageId]]));
    expect((await source.resolveKeys([slug], { adminUserId: outsider })).size).toBe(0);
  });

  it('gives a rule its page name only for a caller with cms.read, its address either way', async () => {
    const read = async (cookies: Record<string, string>) => {
      const res = await h.app.inject({ method: 'GET', url: `${BASE}/rules/${ruleId}`, cookies });
      expect(res.statusCode, res.body).toBe(200);
      return urlRedirectRuleSchema.parse(res.json().data);
    };
    // The single read names the entity in the rule's own language.
    expect((await read({ b2b_session: READER_SESSION })).targetLabel).toBe(`Wyprzedaż ${tag}`);
    const hidden = await read({ b2b_session: OUTSIDER_SESSION });
    expect(hidden).not.toHaveProperty('targetLabel');
    expect(hidden.resolvedTarget?.[0]?.location).toMatch(new RegExp(`/${slug}$`));
    const list = async (cookies: Record<string, string>) => {
      const res = await h.app.inject({ method: 'GET', url: `${BASE}/rules?channelId=${channelX}&q=n159-cms-${tag}`, cookies });
      expect(res.statusCode, res.body).toBe(200);
      return urlRedirectListResponseSchema.parse(res.json()).data[0];
    };
    // A list page is named in the channel's default language.
    expect((await list({ b2b_session: READER_SESSION }))?.targetLabel).toBe(`Spring sale ${tag}`);
    expect(await list({ b2b_session: OUTSIDER_SESSION })).not.toHaveProperty('targetLabel');
  });

  it('gives no name while cms is switched off', async () => {
    const row = await withModuleOff('cms', 'deactivated', async () => {
      const res = await h.app.inject({ method: 'GET', url: `${BASE}/rules?channelId=${channelX}&q=n159-cms-${tag}`, cookies: ADMIN });
      return urlRedirectListResponseSchema.parse(res.json()).data[0];
    });
    expect(row?.id).toBe(ruleId);
    expect(row).not.toHaveProperty('targetLabel');
  });
});
