import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { filterLandingPageValidateResponseSchema } from '@endora-commerce/contracts';
import { withModuleOff } from '../../helpers/off-state.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/218-filter-landing-pages/` T072 (US5, FR-031, research R-10) — a landing page saved at an
 * address where a URL redirects rule starts. `validate` warns `LANDING_ADDRESS_SHADOWS_REDIRECT`
 * per rule, read from `urlRedirectRuleReadPort.rulesAtSources`; a create or update that gives the
 * page such an address answers `428 FILTER_LANDING_PAGE_REDIRECT_CONFIRMATION_REQUIRED` naming the
 * rules until their ids come back in `acceptedRedirectWarnings`, and then saves. An address the
 * page already had asks nothing again. With URL redirects switched off there is no warning and no
 * `428`.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const LANDING = '/api/v1/admin/filter-landing-pages';

describe('filter landing pages — saving at an address with a redirect rule (218 T072)', () => {
  let h: BackendServerHandle;
  const queue = { add: async () => ({}), close: async () => undefined, upsertJobScheduler: async () => undefined };
  const tag = randomUUID().replace(/-/g, '').slice(0, 8);
  const channel = { id: randomUUID(), code: `t218c-${tag}` };
  const brand = `flpk_brand_${tag}`;
  const slug = (name: string): string => `${name}-${tag}`;
  let categoryId: string;
  const categoryKey = slug('drills');

  const sql = <T = unknown>(text: string, params: unknown[] = []) => h.em().fork().getConnection().execute(text, params) as Promise<T>;

  async function rule(source: string, applies: 'always' | 'if_not_found'): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/url-redirects/rules',
      cookies: ADMIN,
      payload: {
        salesChannelId: channel.id,
        languageCode: 'pl-PL',
        matchType: 'exact',
        source,
        applies,
        statusCode: 301,
        target: { kind: 'path', path: `/c/${categoryKey}` },
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  }

  const body = (name: string, landingSlug: string, accepted: string[] = []) => ({
    code: slug(name),
    filters: [{ attributeKey: brand, values: [name] }],
    isActive: true,
    position: 0,
    languages: [{ languageCode: 'pl-PL', slug: landingSlug, title: name, heading: name }],
    acceptedRedirectWarnings: accepted,
  });
  const create = (name: string, landingSlug: string, accepted: string[] = []) =>
    h.app.inject({ method: 'POST', url: LANDING, cookies: ADMIN, payload: { ...body(name, landingSlug, accepted), salesChannelId: channel.id, categoryId } });
  const validate = async (name: string, landingSlug: string, id?: string) => {
    const res = await h.app.inject({
      method: 'POST',
      url: `${LANDING}/validate`,
      cookies: ADMIN,
      payload: { ...body(name, landingSlug), salesChannelId: channel.id, categoryId, ...(id === undefined ? {} : { id }) },
    });
    expect(res.statusCode, res.body).toBe(200);
    return filterLandingPageValidateResponseSchema.parse(res.json()).data.warnings.filter((warning) => warning.code === 'LANDING_ADDRESS_SHADOWS_REDIRECT');
  };

  beforeAll(async () => {
    h = await setupBackendServer({ moduleOverrides: { urlRedirectReconcileQueue: queue, urlRedirectReconcileKeyPrefix: `url_redirects:test-${tag}:` } });
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, prefix_default_language, active, created_at, updated_at)
       values (?, ?, '{"en-US":"T218 confirmation"}'::jsonb, 'pl-PL', '["pl-PL"]'::jsonb, '["PLN"]'::jsonb, 'PLN', false, true, now(), now())`,
      [channel.id, channel.code],
    );
    const attribute = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/attributes',
      cookies: ADMIN,
      payload: {
        key: brand,
        label: { 'en-US': brand },
        labelDefault: brand,
        type: 'select',
        isSearchable: false,
        isFilterable: true,
        isVariantAxis: false,
        options: ['created', 'updated', 'off'].map((value) => ({ value, labelDefault: value, isDefault: false })),
      },
    });
    expect(attribute.statusCode, attribute.body).toBe(201);
    const category = await h.app.inject({ method: 'POST', url: '/api/v1/admin/catalog/categories', cookies: ADMIN, payload: { name: { 'pl-PL': 'Drills' }, slug: categoryKey } });
    expect(category.statusCode, category.body).toBe(201);
    categoryId = (category.json() as { data: { id: string } }).data.id;
  });

  afterAll(async () => {
    if (!h) return;
    await sql(`delete from filter_landing_pages where sales_channel_id = ?`, [channel.id]);
    await sql(`delete from url_redirect_rules where sales_channel_id = ?`, [channel.id]);
    await sql(`delete from url_redirect_channel_states where sales_channel_id = ?`, [channel.id]);
    if (categoryId !== undefined) await sql(`delete from categories where id = ?`, [categoryId]);
    await sql(`delete from sales_channels where id = ?`, [channel.id]);
    await teardownBackendServer(h);
  });

  it('a create at a rule\'s source: validate warns, the save answers 428 until the rule is accepted, then saves', async () => {
    const path = `/c/${categoryKey}/${slug('bosch')}`;
    const ruleId = await rule(path, 'always');
    expect(await validate('created', slug('bosch'))).toEqual([{ code: 'LANDING_ADDRESS_SHADOWS_REDIRECT', languageCode: 'pl-PL', ruleId, applies: 'always' }]);

    const refused = await create('created', slug('bosch'));
    expect(refused.statusCode, refused.body).toBe(428);
    expect(refused.json()).toMatchObject({
      error: { code: 'FILTER_LANDING_PAGE_REDIRECT_CONFIRMATION_REQUIRED', details: { shadows: [{ languageCode: 'pl-PL', path, ruleId, applies: 'always' }] } },
    });
    expect(await sql<unknown[]>(`select 1 from filter_landing_pages where sales_channel_id = ? and code = ?`, [channel.id, slug('created')])).toHaveLength(0);

    const saved = await create('created', slug('bosch'), [ruleId]);
    expect(saved.statusCode, saved.body).toBe(201);
  });

  it('an update that moves the page onto a rule\'s source asks; a save that keeps its address does not', async () => {
    const created = await create('updated', slug('makita'));
    expect(created.statusCode, created.body).toBe(201);
    const page = (created.json() as { data: { id: string; version: number } }).data;
    const target = `/c/${categoryKey}/${slug('makita-new')}`;
    const ruleId = await rule(target, 'if_not_found');
    expect(await validate('updated', slug('makita-new'), page.id)).toEqual([
      { code: 'LANDING_ADDRESS_SHADOWS_REDIRECT', languageCode: 'pl-PL', ruleId, applies: 'if_not_found' },
    ]);

    const put = (accepted: string[], version: number) =>
      h.app.inject({ method: 'PUT', url: `${LANDING}/${page.id}`, cookies: ADMIN, payload: { ...body('updated', slug('makita-new'), accepted), expectedVersion: version } });
    const refused = await put([], page.version);
    expect(refused.statusCode, refused.body).toBe(428);
    expect(refused.json()).toMatchObject({ error: { code: 'FILTER_LANDING_PAGE_REDIRECT_CONFIRMATION_REQUIRED', details: { shadows: [{ ruleId, applies: 'if_not_found' }] } } });
    const saved = await put([ruleId], page.version);
    expect(saved.statusCode, saved.body).toBe(200);

    // The page now has that address: saving again asks nothing.
    const again = await put([], (saved.json() as { data: { version: number } }).data.version);
    expect(again.statusCode, again.body).toBe(200);
    expect(await validate('updated', slug('makita-new'), page.id)).toEqual([]);
  });

  it('with URL redirects switched off, a save at a rule\'s source warns nothing and saves', async () => {
    await rule(`/c/${categoryKey}/${slug('off')}`, 'always');
    await withModuleOff('url_redirects', 'deactivated', async () => {
      expect(await validate('off', slug('off'))).toEqual([]);
      const saved = await create('off', slug('off'));
      expect(saved.statusCode, saved.body).toBe(201);
    });
  });
});
