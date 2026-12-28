import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { serializeCsv, type UrlRedirectRuleReadPort } from '@endora-commerce/contracts';
import { withModuleOff } from '../../helpers/off-state.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/218-filter-landing-pages/` T072/T073, `contracts/csv-format.md` §3 — the landing pages
 * file's `shadows_redirect` row warning: a URL redirects rule starts at the address an accepted row
 * gives its page. The rules are read once for the file (one `rulesAtSources` call per channel),
 * after the plan has settled which rows get their URL keys, and only for the accepted rows. Like
 * `no_matching_products` it is asked on a dry run only; an applied import asks nothing. With URL
 * redirects switched off there is no such warning.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const HEADER = ['channel', 'code', 'language', 'category', 'filters', 'active', 'position', 'slug', 'title', 'metaDescription', 'heading'];

interface Report {
  summary: Record<'created' | 'updated' | 'unchanged' | 'refused', number>;
  rows: Array<{ rowNumber: number; outcome: string; code?: string; warnings?: string[]; warningMessages?: Array<{ code: string; message: string; details?: Record<string, unknown> }> }>;
}

describe('filter landing pages file — shadows_redirect (218 T072)', () => {
  let h: BackendServerHandle;
  const tag = randomUUID().replace(/-/g, '').slice(0, 8);
  const channel = { id: randomUUID(), code: `f218s-${tag}` };
  const brand = `flps_brand_${tag}`;
  const categoryKey = `flps-drills-${tag}`;
  let categoryId: string;
  let calls: Array<{ channelId: string; paths: string[] }> = [];

  const sql = async <T = unknown>(query: string, params: unknown[] = []): Promise<T> => (await h.em().fork().getConnection().execute(query, params)) as T;

  async function post(url: string, payload: Record<string, unknown>): Promise<string> {
    const res = await h.app.inject({ method: 'POST', url, cookies: ADMIN, payload });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  }

  const rule = (source: string, applies: 'always' | 'if_not_found') =>
    post('/api/v1/admin/url-redirects/rules', {
      salesChannelId: channel.id,
      languageCode: 'pl-PL',
      matchType: 'exact',
      source,
      applies,
      statusCode: 301,
      target: { kind: 'path', path: `/c/${categoryKey}` },
    });

  const row = (code: string, slug: string, value: string): string[] => {
    const record: Record<string, string> = {
      channel: channel.code,
      code,
      language: 'pl-PL',
      category: categoryId,
      filters: `${brand}=${value}`,
      active: '',
      position: '',
      slug,
      title: `Title ${slug}`,
      metaDescription: '',
      heading: `Heading ${slug}`,
    };
    return HEADER.map((column) => record[column]!);
  };

  const importRows = async (rows: string[][], query: string): Promise<Report> => {
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/import/filter-landing-pages${query}`,
      headers: { 'content-type': 'text/csv' },
      cookies: ADMIN,
      payload: serializeCsv([HEADER, ...rows]),
    });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: Report }).data;
  };

  const slug = (name: string): string => `${name}-${tag}`;
  const path = (name: string): string => `/c/${categoryKey}/${slug(name)}`;

  beforeAll(async () => {
    h = await setupBackendServer();
    await sql(
      `insert into "sales_channels" ("id", "code", "name", "default_language", "languages", "currencies", "default_currency", "active", "created_at", "updated_at")
       values (?, ?, '{"en-US":"F218S"}'::jsonb, 'pl-PL', '["pl-PL"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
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
      options: ['bosch', 'makita', 'dewalt', 'hilti', 'metabo'].map((value) => ({ value, labelDefault: value, isDefault: false })),
    });
    categoryId = await post('/api/v1/admin/catalog/categories', { name: { 'pl-PL': 'Drills' }, slug: categoryKey });

    // Every call the module makes reaches the registered port: count them, then answer as it would.
    const { urlRedirectRuleReadPort: port } = h.container.cradle as unknown as { urlRedirectRuleReadPort: UrlRedirectRuleReadPort };
    const real = port.rulesAtSources.bind(port);
    vi.spyOn(port, 'rulesAtSources').mockImplementation(async (channelId, items, except) => {
      calls.push({ channelId, paths: items.map((item) => item.logicalPath) });
      return real(channelId, items, except);
    });
  });

  afterEach(() => {
    calls = [];
  });

  afterAll(async () => {
    if (!h) return;
    vi.restoreAllMocks();
    await sql(`delete from filter_landing_pages where sales_channel_id = ?`, [channel.id]);
    await sql(`delete from url_redirect_rules where sales_channel_id = ?`, [channel.id]);
    await teardownBackendServer(h);
  });

  it('a dry run warns an accepted row whose address has a rule, naming the rules, in one read for the file', async () => {
    const ruleId = await rule(path('bosch'), 'if_not_found');
    const report = await importRows([row('bosch', slug('bosch'), 'bosch'), row('makita', slug('makita'), 'makita')], '?dryRun=true');
    expect(report.summary).toMatchObject({ created: 2, refused: 0 });
    const [bosch, makita] = report.rows;
    expect(bosch!.warnings).toContain('shadows_redirect');
    expect(bosch!.warningMessages!.find((warning) => warning.code === 'shadows_redirect')!.details).toEqual({
      path: path('bosch'),
      rules: [{ ruleId, applies: 'if_not_found' }],
    });
    expect(makita!.warnings ?? []).not.toContain('shadows_redirect');
    expect(calls).toEqual([{ channelId: channel.id, paths: [path('bosch'), path('makita')] }]);
  });

  it('does not ask about a refused row', async () => {
    await rule(path('dewalt'), 'always');
    // The second row names a value the attribute does not offer, so it is refused; its address is not asked about.
    const report = await importRows([row('hilti', slug('hilti'), 'hilti'), row('dewalt', slug('dewalt'), 'not-offered')], '?dryRun=true');
    expect(report.rows.map((r) => [r.outcome, r.code])).toEqual([
      ['created', undefined],
      ['refused', 'unknown_value'],
    ]);
    expect(report.rows[1]!.warnings).toBeUndefined();
    expect(calls).toEqual([{ channelId: channel.id, paths: [path('hilti')] }]);
  });

  it('an applied import asks nothing and warns nothing of redirects', async () => {
    await rule(path('metabo'), 'always');
    const report = await importRows([row('metabo', slug('metabo'), 'metabo')], '');
    expect(report.summary).toMatchObject({ created: 1 });
    expect(report.rows.flatMap((r) => r.warnings ?? [])).not.toContain('shadows_redirect');
    expect(calls).toEqual([]);
  });

  it('does not warn of a rule that leads to the row\'s own page, as the editor does not', async () => {
    // The page is at own-y; a rule at own-x leads to it, as its automatic rule would after a move.
    const created = await importRows([row('own', slug('own-y'), 'dewalt')], '');
    expect(created.summary).toMatchObject({ created: 1 });
    const [page] = await sql<Array<{ id: string }>>(`select id from filter_landing_pages where sales_channel_id = ? and code = 'own'`, [channel.id]);
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/url-redirects/rules',
      cookies: ADMIN,
      payload: {
        salesChannelId: channel.id,
        languageCode: 'pl-PL',
        matchType: 'exact',
        source: path('own-x'),
        applies: 'if_not_found',
        target: { kind: 'entity', entityType: 'filter_landing_page', entityId: page!.id },
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    calls = [];
    const back = await importRows([row('own', slug('own-x'), 'dewalt')], '?dryRun=true');
    expect(back.rows[0]!.outcome).toBe('updated');
    expect(back.rows[0]!.warnings ?? []).not.toContain('shadows_redirect');
  });

  it('with URL redirects switched off, a dry run warns nothing of redirects and asks nothing', async () => {
    await withModuleOff('url_redirects', 'deactivated', async () => {
      const report = await importRows([row('bosch', slug('bosch'), 'bosch')], '?dryRun=true');
      expect(report.rows.flatMap((r) => r.warnings ?? [])).not.toContain('shadows_redirect');
    });
    expect(calls).toEqual([]);
  });
});
