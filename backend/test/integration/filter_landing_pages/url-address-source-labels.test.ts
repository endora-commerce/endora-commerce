import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { urlRedirectListResponseSchema, type UrlAddressSource } from '@endora-commerce/contracts';
import { ensureAdminWithRole } from '../../helpers/admin-search-fixtures.js';
import { ADMIN_COOKIES } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/218-filter-landing-pages/` research R-9 — the `filter_landing_page` address source shows,
 * resolves and names a landing page only to an administrator who may read landing pages
 * (`filter_landing_pages:read`), as the URL redirects contract asks of every source and as the CMS
 * and catalog sources do with their own read permissions. An administrator who holds only the URL
 * redirects permissions sees a landing page target's address but not its name, cannot name a
 * landing page in a rules file, and gets a rules export without the rule that leads to one.
 */

const BASE = '/api/v1/admin/url-redirects';
const ADMIN = { b2b_session: 'stub-admin-session' };

describe('landing page names and keys for URL redirects (218 R-9)', () => {
  let h: BackendServerHandle;
  let source: UrlAddressSource;
  const tag = randomUUID().replace(/-/g, '').slice(0, 8);
  const channel = { id: randomUUID(), code: `f218p-${tag}` };
  const brand = `flpp_brand_${tag}`;
  const categoryKey = `flpp-drills-${tag}`;
  const pageCode = `bosch-${tag}`;
  const heading = `Bosch drills ${tag}`;
  const reader = randomUUID();
  const outsider = randomUUID();
  const READER_SESSION = `stub-218-landing-reader-${tag}`;
  const OUTSIDER_SESSION = `stub-218-landing-outsider-${tag}`;
  let pageId: string;
  let ruleId: string;
  const sql = <T = unknown>(text: string, params: unknown[] = []) => h.em().fork().getConnection().execute(text, params) as Promise<T>;

  async function post(url: string, payload: Record<string, unknown>): Promise<string> {
    const res = await h.app.inject({ method: 'POST', url, cookies: ADMIN, payload });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  }

  beforeAll(async () => {
    h = await setupBackendServer({ moduleOverrides: { urlRedirectCompileQueue: { add: async () => ({}), close: async () => undefined } } });
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, created_at, updated_at)
       values (?, ?, '{"en-US":"218 landing names"}'::jsonb, 'pl-PL', '["pl-PL"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [channel.id, channel.code],
    );
    await post('/api/v1/admin/catalog/attributes', {
      key: brand,
      label: { 'en-US': brand },
      labelDefault: brand,
      type: 'select',
      isSearchable: false,
      isFilterable: true,
      isVariantAxis: false,
      options: [{ value: 'bosch', labelDefault: 'bosch', isDefault: false }],
    });
    const categoryId = await post('/api/v1/admin/catalog/categories', { name: { 'pl-PL': 'Drills' }, slug: categoryKey });
    pageId = await post('/api/v1/admin/filter-landing-pages', {
      salesChannelId: channel.id,
      categoryId,
      code: pageCode,
      filters: [{ attributeKey: brand, values: ['bosch'] }],
      isActive: true,
      position: 0,
      languages: [{ languageCode: 'pl-PL', slug: `bosch-${tag}`, title: heading, heading }],
      acceptedRedirectWarnings: [],
    });
    ruleId = await post(`${BASE}/rules`, {
      salesChannelId: channel.id,
      languageCode: 'pl-PL',
      matchType: 'exact',
      source: `/n218-landing-${tag}`,
      target: { kind: 'entity', entityType: 'filter_landing_page', entityId: pageId },
    });
    await ensureAdminWithRole(h, reader, `f218_landing_reader_${tag}`, ['url_redirects:read', 'url_redirects:write', 'filter_landing_pages:read']);
    await ensureAdminWithRole(h, outsider, `f218_landing_outsider_${tag}`, ['url_redirects:read', 'url_redirects:write']);
    ADMIN_COOKIES[READER_SESSION] = { adminUserId: reader };
    ADMIN_COOKIES[OUTSIDER_SESSION] = { adminUserId: outsider };
    source = h.container
      .resolve<{ lookup(type: string): { source: UrlAddressSource } | null }>('urlAddressSourceRegistry')
      .lookup('filter_landing_page')!.source;
  });

  afterAll(async () => {
    delete ADMIN_COOKIES[READER_SESSION];
    delete ADMIN_COOKIES[OUTSIDER_SESSION];
    if (h) {
      await sql(`delete from url_redirect_rules where sales_channel_id = ?`, [channel.id]);
      await sql(`delete from filter_landing_pages where sales_channel_id = ?`, [channel.id]);
      await sql(`delete from sales_channels where id = ?`, [channel.id]);
      await teardownBackendServer(h);
    }
  });

  it('shows, resolves and names a landing page only to an administrator who may read landing pages, and the system', async () => {
    const key = `${channel.code}/${pageCode}`;
    expect(await source.visibleToAdmin([pageId], { adminUserId: reader })).toEqual(new Set([pageId]));
    expect(await source.resolveKeys([key], { adminUserId: reader })).toEqual(new Map([[key, pageId]]));
    expect(await source.labels!([pageId], { adminUserId: reader }, 'pl-PL')).toEqual(new Map([[pageId, heading]]));
    expect(await source.visibleToAdmin([pageId], { adminUserId: null })).toEqual(new Set([pageId]));
    expect((await source.visibleToAdmin([pageId], { adminUserId: outsider })).size).toBe(0);
    expect((await source.resolveKeys([key, pageId], { adminUserId: outsider })).size).toBe(0);
    expect((await source.labels!([pageId], { adminUserId: outsider }, 'pl-PL')).size).toBe(0);
  });

  it('(a) the rule list names the landing page only for a caller with filter_landing_pages:read', async () => {
    const list = async (cookies: Record<string, string>) => {
      const res = await h.app.inject({ method: 'GET', url: `${BASE}/rules?channelId=${channel.id}&q=n218-landing-${tag}`, cookies });
      expect(res.statusCode, res.body).toBe(200);
      return urlRedirectListResponseSchema.parse(res.json()).data[0];
    };
    expect((await list({ b2b_session: READER_SESSION }))?.targetLabel).toBe(heading);
    const hidden = await list({ b2b_session: OUTSIDER_SESSION });
    expect(hidden?.id).toBe(ruleId);
    expect(hidden).not.toHaveProperty('targetLabel');
  });

  it('(b) a rules file that names a landing page by its code resolves it only for a caller with filter_landing_pages:read', async () => {
    const csv = `channel,source,target_type,target\n${channel.code},/n218-file-${tag},filter_landing_page,${channel.code}/${pageCode}\n`;
    const dryRun = async (cookies: Record<string, string>) => {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/import/url-redirects?dryRun=true',
        headers: { 'content-type': 'text/csv' },
        cookies,
        payload: csv,
      });
      expect(res.statusCode, res.body).toBe(200);
      return res.json().data as { summary: Record<string, number>; rows: Array<{ outcome: string; code?: string }> };
    };
    expect((await dryRun({ b2b_session: READER_SESSION })).summary).toMatchObject({ created: 1, refused: 0 });
    const refused = await dryRun({ b2b_session: OUTSIDER_SESSION });
    expect(refused.summary).toMatchObject({ created: 0, refused: 1 });
    expect(refused.rows).toEqual([expect.objectContaining({ outcome: 'refused' })]);
  });

  it('(c) the rules export leaves the rule to a landing page out for a caller without filter_landing_pages:read', async () => {
    const exported = async (cookies: Record<string, string>) => {
      const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/export/url-redirects.csv?channelId=${channel.id}`, cookies });
      expect(res.statusCode, res.body).toBe(200);
      return res;
    };
    const shown = await exported({ b2b_session: READER_SESSION });
    expect(shown.body).toContain(`/n218-landing-${tag}`);
    const hidden = await exported({ b2b_session: OUTSIDER_SESSION });
    expect(hidden.body).not.toContain(`/n218-landing-${tag}`);
    expect(hidden.body).not.toContain(pageId);
    expect(Number(hidden.headers['x-export-omitted-not-visible'])).toBeGreaterThanOrEqual(1);
  });
});
