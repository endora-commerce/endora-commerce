import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  storefrontCategoryLandingIndexSchema,
  storefrontLandingResolutionSchema,
  type StorefrontCategoryLandingIndex,
  type StorefrontLandingResolution,
} from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/218-filter-landing-pages/` T021 — the two storefront reads of `contracts/storefront-api.md`
 * §2 – §3 against the composed server, the real catalogue and Postgres (FR-010, FR-013, FR-016,
 * FR-023, FR-051; ruling OQ-1):
 *
 * - `GET …/categories/:categoryId` — the category's servable pages in L, by position then heading,
 *   on the category's effective key in L; nothing for an unknown category; no robots member.
 * - `GET …/resolve` — steps 1 – 4: the slug at L ⇒ the page; another spelling ⇒ permanent redirect;
 *   another language's slug ⇒ temporary redirect; else `404 FILTER_LANDING_PAGE_NOT_FOUND`; the
 *   alternates and `x-default` leave out versions whose listing is empty (research R-20).
 * - the resolve answers both Page Builder documents in full — they are lazy columns, read on a hit;
 * - `channel` naming another channel than the request's ⇒ `400 VALIDATION_FAILED`; a landing page
 *   of channel A is never answered on channel B; a request whose channel does not resolve gets no
 *   landing answer.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const ADMIN_BASE = '/api/v1/admin/filter-landing-pages';
const BASE = '/api/v1/storefront/filter-landing-pages';

/** Two Page Builder documents with nesting, so a partial or empty answer cannot pass. */
const INTRO = { root: { props: { title: 'Wstęp' } }, content: [{ type: 'Text', props: { id: 'intro-1', text: 'Wstęp', marks: ['bold'] } }], zones: {} };
const FOOTER = {
  root: { props: {} },
  content: [
    { type: 'Heading', props: { id: 'footer-1', text: 'Stopka', level: 2 } },
    { type: 'Text', props: { id: 'footer-2', text: 'Więcej o wiertarkach Bosch' } },
  ],
};

describe('filter_landing_pages storefront API (218 T021)', () => {
  let h: BackendServerHandle;
  const tag = randomUUID().slice(0, 8);
  const channelA = { id: randomUUID(), code: `t218s-${tag}-a`, languages: ['pl-PL', 'en-US'], defaultLanguage: 'pl-PL' };
  const channelB = { id: randomUUID(), code: `t218s-${tag}-b`, languages: ['pl-PL'], defaultLanguage: 'pl-PL' };
  const brand = `flps_brand_${tag}`;
  const uses = `flps_uses_${tag}`;
  const plKey = `flps-wiertarki-${tag}`;
  const enKey = `flps-drills-en-${tag}`;
  let drills: string;
  const ids: Record<string, string> = {};
  const slug = (base: string) => `${base}-${tag}`;

  const sql = async <T = unknown>(query: string, params: unknown[] = []): Promise<T> =>
    (await h.em().fork().getConnection().execute(query, params)) as T;

  async function insertChannel(channel: { id: string; code: string; languages: string[]; defaultLanguage: string }): Promise<void> {
    await sql(
      `insert into "sales_channels" ("id", "code", "name", "default_language", "languages", "currencies", "default_currency", "prefix_default_language", "active", "created_at", "updated_at")
       values (?, ?, '{"en-US":"T218S"}'::jsonb, ?, ?::jsonb, '["PLN"]'::jsonb, 'PLN', false, true, now(), now())`,
      [channel.id, channel.code, channel.defaultLanguage, JSON.stringify(channel.languages)],
    );
  }

  async function createAttribute(key: string, type: string, options: string[]): Promise<void> {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/attributes',
      cookies: ADMIN,
      payload: {
        key,
        label: { 'en-US': key },
        labelDefault: key,
        type,
        isSearchable: false,
        isFilterable: true,
        isVariantAxis: false,
        options: options.map((value) => ({ value, labelDefault: value, isDefault: false })),
      },
    });
    expect(res.statusCode, res.body).toBe(201);
  }

  async function createProduct(sku: string, categoryId: string, attributeValues: Record<string, unknown>, channelIds: string[]): Promise<void> {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/products',
      cookies: ADMIN,
      payload: { sku, type: 'simple', name: sku, description: sku, categoryIds: [categoryId], attributeValues: {}, visibility: 'public' },
    });
    expect(res.statusCode, res.body).toBe(201);
    const id = (res.json() as { data: { id: string } }).data.id;
    await sql(`update "products" set "status" = 'active', "attribute_values" = "attribute_values" || ?::jsonb where "id" = ?`, [JSON.stringify(attributeValues), id]);
    const membership = (h.container.cradle as unknown as {
      salesChannelMembershipPort: { addToChannel: (c: string, t: string, e: string) => Promise<unknown> };
    }).salesChannelMembershipPort;
    for (const channelId of channelIds) await membership.addToChannel(channelId, 'product', id);
  }

  async function createPage(name: string, payload: Record<string, unknown>): Promise<void> {
    const res = await h.app.inject({ method: 'POST', url: ADMIN_BASE, cookies: ADMIN, payload: { categoryId: drills, code: slug(name).toLowerCase(), ...payload } });
    expect(res.statusCode, res.body).toBe(201);
    ids[name] = (res.json() as { data: { id: string } }).data.id;
  }

  const v = (languageCode: string, slugText: string, heading: string, extra: Record<string, unknown> = {}) => ({ languageCode, slug: slugText, title: `${heading} title`, heading, ...extra });

  beforeAll(async () => {
    h = await setupBackendServer();
    await insertChannel(channelA);
    await insertChannel(channelB);
    await createAttribute(brand, 'select', ['bosch', 'makita']);
    await createAttribute(uses, 'multiselect', ['wood', 'metal']);

    const category = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/categories',
      cookies: ADMIN,
      payload: { name: { 'pl-PL': 'Wiertarki', 'en-US': 'Drills' }, slug: plKey, channelUrlKeys: [{ channelId: channelA.id, languageCode: 'en-US', key: enKey }] },
    });
    expect(category.statusCode, category.body).toBe(201);
    drills = (category.json() as { data: { id: string } }).data.id;
    await createProduct(`FLPS-${tag}-1`, drills, { [brand]: 'bosch', [uses]: ['wood'] }, [channelA.id, channelB.id]);

    const onA = { salesChannelId: channelA.id };
    await createPage('bosch', {
      ...onA,
      position: 1,
      filters: [{ attributeKey: brand, values: ['bosch'] }],
      languages: [
        v('pl-PL', slug('wiertarki-bosch'), 'Wiertarki Bosch', { metaDescription: 'Opis', introContent: INTRO, footerContent: FOOTER }),
        v('en-US', slug('bosch-drills'), 'Bosch drills'),
      ],
    });
    await createPage('makita', { ...onA, position: 0, filters: [{ attributeKey: brand, values: ['makita'] }], languages: [v('pl-PL', slug('wiertarki-makita'), 'Wiertarki Makita')] });
    // No product is used on metal: both versions list nothing.
    await createPage('metal', {
      ...onA,
      position: 2,
      filters: [{ attributeKey: uses, values: ['metal'] }],
      languages: [v('pl-PL', slug('do-metalu'), 'Do metalu'), v('en-US', slug('for-metal'), 'For metal')],
    });
    // The multiselect value is inside the stored array: this one lists the product.
    await createPage('wood', {
      ...onA,
      position: 3,
      filters: [{ attributeKey: uses, values: ['wood'] }],
      languages: [v('pl-PL', slug('do-drewna'), 'Do drewna'), v('en-US', slug('for-wood'), 'For wood')],
    });
    await createPage('inactive', { ...onA, isActive: false, filters: [{ attributeKey: brand, values: ['bosch', 'makita'] }], languages: [v('pl-PL', slug('nieaktywna'), 'Nieaktywna')] });
    await createPage('onB', { salesChannelId: channelB.id, filters: [{ attributeKey: brand, values: ['bosch'] }], languages: [v('pl-PL', slug('wiertarki-bosch'), 'Bosch na B')] });
    await createPage('onlyB', { salesChannelId: channelB.id, filters: [{ attributeKey: brand, values: ['makita'] }], languages: [v('pl-PL', slug('tylko-b'), 'Tylko B')] });
  });

  afterAll(async () => {
    if (!h) return;
    await sql(`delete from "filter_landing_pages" where "sales_channel_id" in (?, ?)`, [channelA.id, channelB.id]);
    await teardownBackendServer(h);
  });

  const on = (channel: { code: string }) => ({ 'x-sales-channel': channel.code });

  function query(params: Record<string, string | undefined>): string {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) if (value !== undefined) search.set(key, value);
    return search.toString();
  }

  async function index(channel: { code: string }, categoryId: string, language: string): Promise<StorefrontCategoryLandingIndex> {
    const res = await h.app.inject({ method: 'GET', url: `${BASE}/categories/${categoryId}?${query({ channel: channel.code, language })}`, headers: on(channel) });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as { data: StorefrontCategoryLandingIndex };
    expect(Object.keys(body)).toEqual(['data']);
    return storefrontCategoryLandingIndexSchema.strict().parse(body.data);
  }

  function resolveRaw(channel: { code: string }, segment: string, language: string, categoryId = drills, channelParam: string | undefined = channel.code) {
    return h.app.inject({ method: 'GET', url: `${BASE}/resolve?${query({ categoryId, slug: segment, channel: channelParam, language })}`, headers: on(channel) });
  }

  async function resolve(channel: { code: string }, segment: string, language: string): Promise<StorefrontLandingResolution> {
    const res = await resolveRaw(channel, segment, language);
    expect(res.statusCode, `${segment} at ${channel.code}/${language}: ${res.body}`).toBe(200);
    return storefrontLandingResolutionSchema.parse((res.json() as { data: unknown }).data);
  }

  async function expectNotFound(channel: { code: string }, segment: string, language: string, categoryId = drills): Promise<void> {
    const res = await resolveRaw(channel, segment, language, categoryId);
    expect(res.statusCode, `${segment} at ${channel.code}/${language}: ${res.body}`).toBe(404);
    expect((res.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.FILTER_LANDING_PAGE_NOT_FOUND);
  }

  describe('GET …/categories/:categoryId (§2)', () => {
    it('lists the servable pages in L by position, on the effective key, saying which list a product, with no robots member', async () => {
      expect(await index(channelA, drills, 'pl-PL')).toEqual({
        categoryId: drills,
        languageCode: 'pl-PL',
        landingPages: [
          { id: ids['makita'], signature: `${brand}=makita`, path: `/c/${plKey}/${slug('wiertarki-makita')}`, heading: 'Wiertarki Makita', position: 0, hasProducts: false },
          { id: ids['bosch'], signature: `${brand}=bosch`, path: `/c/${plKey}/${slug('wiertarki-bosch')}`, heading: 'Wiertarki Bosch', position: 1, hasProducts: true },
          { id: ids['metal'], signature: `${uses}=metal`, path: `/c/${plKey}/${slug('do-metalu')}`, heading: 'Do metalu', position: 2, hasProducts: false },
          { id: ids['wood'], signature: `${uses}=wood`, path: `/c/${plKey}/${slug('do-drewna')}`, heading: 'Do drewna', position: 3, hasProducts: true },
        ],
      });
    });

    it('in English: only the pages with an English version, on the English key, under the prefix', async () => {
      const english = await index(channelA, drills, 'en-US');
      expect(english.languageCode).toBe('en-US');
      expect(english.landingPages.map((entry) => [entry.id, entry.path])).toEqual([
        [ids['bosch'], `/en/c/${enKey}/${slug('bosch-drills')}`],
        [ids['metal'], `/en/c/${enKey}/${slug('for-metal')}`],
        [ids['wood'], `/en/c/${enKey}/${slug('for-wood')}`],
      ]);
    });

    it('a language the channel does not offer is its default language, never a 400', async () => {
      const answer = await index(channelA, drills, 'de-DE');
      expect(answer.languageCode).toBe('pl-PL');
      expect(answer.landingPages).toHaveLength(4);
    });

    it('an unknown category and a malformed id both answer 200 with an empty list', async () => {
      expect(await index(channelA, randomUUID(), 'pl-PL')).toMatchObject({ landingPages: [] });
      const malformed = await h.app.inject({ method: 'GET', url: `${BASE}/categories/not-a-uuid?${query({ language: 'pl-PL' })}`, headers: on(channelA) });
      expect(malformed.statusCode, malformed.body).toBe(200);
      expect(malformed.json()).toEqual({ data: { categoryId: 'not-a-uuid', languageCode: 'pl-PL', landingPages: [] } });
    });

    it('channel isolation: channel B lists only its own page for the same category', async () => {
      expect((await index(channelB, drills, 'pl-PL')).landingPages.map((entry) => entry.id)).toEqual([ids['onB'], ids['onlyB']]);
    });

    it('a channel parameter naming another channel is 400 VALIDATION_FAILED', async () => {
      const res = await h.app.inject({ method: 'GET', url: `${BASE}/categories/${drills}?${query({ channel: channelB.code, language: 'pl-PL' })}`, headers: on(channelA) });
      expect(res.statusCode, res.body).toBe(400);
      expect((res.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.VALIDATION_FAILED);
      // Case-insensitive: the same channel in capitals is the same channel.
      const same = await h.app.inject({ method: 'GET', url: `${BASE}/categories/${drills}?${query({ channel: channelA.code.toUpperCase() })}`, headers: on(channelA) });
      expect(same.statusCode, same.body).toBe(200);
    });
  });

  describe('GET …/resolve (§3)', () => {
    it('step 1: the slug at L is the landing page, with its content and its paths', async () => {
      expect(await resolve(channelA, slug('wiertarki-bosch'), 'pl-PL')).toEqual({
        kind: 'landing',
        id: ids['bosch'],
        categoryId: drills,
        languageCode: 'pl-PL',
        filters: [{ attributeKey: brand, values: ['bosch'] }],
        title: 'Wiertarki Bosch title',
        metaDescription: 'Opis',
        heading: 'Wiertarki Bosch',
        // Both documents are lazy columns: the resolve reads them in full (populated), not empty.
        introContent: INTRO,
        footerContent: FOOTER,
        paths: {
          canonical: `/c/${plKey}/${slug('wiertarki-bosch')}`,
          alternates: [
            { languageCode: 'pl-PL', path: `/c/${plKey}/${slug('wiertarki-bosch')}` },
            { languageCode: 'en-US', path: `/en/c/${enKey}/${slug('bosch-drills')}` },
          ],
          xDefault: `/c/${plKey}/${slug('wiertarki-bosch')}`,
        },
      });
      expect(await resolve(channelA, slug('bosch-drills'), 'en-US')).toMatchObject({ kind: 'landing', id: ids['bosch'], languageCode: 'en-US', paths: { canonical: `/en/c/${enKey}/${slug('bosch-drills')}` } });
    });

    it('step 2: another letter case of the slug at L is a permanent redirect to the canonical', async () => {
      expect(await resolve(channelA, slug('Wiertarki-BOSCH'), 'pl-PL')).toEqual({ kind: 'redirect', path: `/c/${plKey}/${slug('wiertarki-bosch')}`, permanent: true });
    });

    it('step 3: the slug of another language is a temporary redirect to the page at L', async () => {
      expect(await resolve(channelA, slug('bosch-drills'), 'pl-PL')).toEqual({ kind: 'redirect', path: `/c/${plKey}/${slug('wiertarki-bosch')}`, permanent: false });
      expect(await resolve(channelA, slug('wiertarki-bosch'), 'en-US')).toEqual({ kind: 'redirect', path: `/en/c/${enKey}/${slug('bosch-drills')}`, permanent: false });
      // The makita page has no English version: its Polish slug at English is not found.
      await expectNotFound(channelA, slug('wiertarki-makita'), 'en-US');
    });

    it('step 4: an unknown slug, an inactive page, another category, a malformed escape or an over-long segment is 404', async () => {
      await expectNotFound(channelA, slug('nic-tu-nie-ma'), 'pl-PL');
      await expectNotFound(channelA, slug('nieaktywna'), 'pl-PL');
      await expectNotFound(channelA, slug('wiertarki-bosch'), 'pl-PL', randomUUID());
      await expectNotFound(channelA, `${slug('wiertarki-bosch')}%E0%A4%A`, 'pl-PL');
      await expectNotFound(channelA, 'a'.repeat(161), 'pl-PL');
      await expectNotFound(channelA, slug('wiertarki-bosch'), 'pl-PL', 'not-a-uuid');
    });

    it('the alternates and x-default leave out the versions whose listing is empty (FR-023)', async () => {
      // metal lists nothing in either language: each version names itself only.
      expect(await resolve(channelA, slug('for-metal'), 'en-US')).toMatchObject({
        kind: 'landing',
        paths: { canonical: `/en/c/${enKey}/${slug('for-metal')}`, alternates: [{ languageCode: 'en-US', path: `/en/c/${enKey}/${slug('for-metal')}` }], xDefault: null },
      });
      expect(await resolve(channelA, slug('do-metalu'), 'pl-PL')).toMatchObject({
        paths: { alternates: [{ languageCode: 'pl-PL', path: `/c/${plKey}/${slug('do-metalu')}` }], xDefault: `/c/${plKey}/${slug('do-metalu')}` },
      });
      // wood is a multiselect value inside the product's stored array: both versions list it.
      expect(await resolve(channelA, slug('for-wood'), 'en-US')).toMatchObject({
        paths: {
          alternates: [
            { languageCode: 'pl-PL', path: `/c/${plKey}/${slug('do-drewna')}` },
            { languageCode: 'en-US', path: `/en/c/${enKey}/${slug('for-wood')}` },
          ],
          xDefault: `/c/${plKey}/${slug('do-drewna')}`,
        },
      });
    });

    it('channel isolation: a page of channel A is never answered on B, nor B\'s on A', async () => {
      expect(await resolve(channelB, slug('wiertarki-bosch'), 'pl-PL')).toMatchObject({ kind: 'landing', id: ids['onB'], heading: 'Bosch na B' });
      await expectNotFound(channelB, slug('bosch-drills'), 'pl-PL');
      await expectNotFound(channelB, slug('do-drewna'), 'pl-PL');
      await expectNotFound(channelA, slug('tylko-b'), 'pl-PL');
    });

    it('a channel parameter naming another channel is 400 VALIDATION_FAILED', async () => {
      const res = await resolveRaw(channelA, slug('wiertarki-bosch'), 'pl-PL', drills, channelB.code);
      expect(res.statusCode, res.body).toBe(400);
      expect((res.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.VALIDATION_FAILED);
    });

    it('a request whose channel does not resolve gets no landing answer', async () => {
      const unknown = { code: `t218s-${tag}-unknown` };
      for (const res of [await resolveRaw(unknown, slug('wiertarki-bosch'), 'pl-PL', drills, undefined), await h.app.inject({ method: 'GET', url: `${BASE}/categories/${drills}`, headers: on(unknown) })]) {
        expect(res.statusCode, res.body).toBeGreaterThanOrEqual(400);
        expect(res.body).not.toContain(ids['bosch']!);
      }
    });

    it('a write is seen by the next read: a changed slug resolves at once, the former one is gone', async () => {
      const current = await h.app.inject({ method: 'GET', url: `${ADMIN_BASE}/${ids['makita']}`, cookies: ADMIN });
      const page = (current.json() as { data: { version: number; code: string; filters: unknown; position: number } }).data;
      const res = await h.app.inject({
        method: 'PUT',
        url: `${ADMIN_BASE}/${ids['makita']}`,
        cookies: ADMIN,
        payload: { expectedVersion: page.version, code: page.code, filters: page.filters, position: page.position, isActive: true, languages: [v('pl-PL', slug('makita-nowe'), 'Wiertarki Makita')] },
      });
      expect(res.statusCode, res.body).toBe(200);
      await expectNotFound(channelA, slug('wiertarki-makita'), 'pl-PL');
      expect(await resolve(channelA, slug('makita-nowe'), 'pl-PL')).toMatchObject({ kind: 'landing', id: ids['makita'] });
      expect((await index(channelA, drills, 'pl-PL')).landingPages[0]).toMatchObject({ id: ids['makita'], path: `/c/${plKey}/${slug('makita-nowe')}` });
    });
  });
});
