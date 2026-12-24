import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  adminFilterLandingPageListResponseSchema,
  adminFilterLandingPageResponseSchema,
  filterableLandingAttributesResponseSchema,
  filterLandingPageCategoriesResponseSchema,
  filterLandingPageChannelsResponseSchema,
  filterLandingPageValidateResponseSchema,
  PAGE_BUILDER_CONTENT_MAX_BYTES,
  storefrontPagePath,
} from '@endora-commerce/contracts';
import { hashPassword } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { AdminUser } from '../../helpers/package-entities.js';
import { STUB_CUSTOMER_PASSWORD } from '../../helpers/seed-organizations.js';

/**
 * `specs/218-filter-landing-pages/` T015 — every admin route of `contracts/admin-api.md` §2 with
 * its `requireAdmin` literal (`filter_landing_pages:read` / `:write`) refusing before any
 * validation; list filters and states; the `409` / `422` codes with the holder named; the version
 * conflict; one audit entry per write; `validate` writing nothing and answering paths per language,
 * refusals, the approximate matching-product counts beside the category's own and their warnings;
 * and `filterable-attributes` answering value-based attributes only, labelled in the language asked.
 *
 * Not here: `428 FILTER_LANDING_PAGE_REDIRECT_CONFIRMATION_REQUIRED` and the redirect warning —
 * they need `url_redirects`' rules-at-sources read, which a later pull request of the feature adds.
 */

/** `stub-settings-viewer-session` — given `filter_landing_pages:read` and nothing else below. */
const READER_ID = '00000000-0000-4000-8000-0000000000d1';
const ADMIN = { b2b_session: 'stub-admin-session' };
const READER = { b2b_session: 'stub-settings-viewer-session' };
const BASE = '/api/v1/admin/filter-landing-pages';

describe('filter_landing_pages admin API (218 T015)', () => {
  let h: BackendServerHandle;
  const tag = randomUUID().slice(0, 8);
  const channel = { id: randomUUID(), code: `t218-${tag}`, languages: ['pl-PL', 'en-US'], defaultLanguage: 'pl-PL', prefixDefaultLanguage: false };
  const brand = `flp_brand_${tag}`;
  const cordless = `flp_cordless_${tag}`;
  const uses = `flp_uses_${tag}`;
  const hidden = `flp_hidden_${tag}`;
  const weight = `flp_weight_${tag}`;
  let category: { id: string; slug: string };
  let emptyCategory: { id: string; slug: string };

  const sql = async <T = unknown>(query: string, params: unknown[] = []): Promise<T> =>
    (await h.em().fork().getConnection().execute(query, params)) as T;

  async function createCategory(slug: string): Promise<{ id: string; slug: string }> {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/categories',
      cookies: ADMIN,
      payload: { name: { 'en-US': slug, 'pl-PL': `${slug} PL` }, slug },
    });
    expect(res.statusCode, res.body).toBe(201);
    return { id: (res.json() as { data: { id: string } }).data.id, slug };
  }

  /** `type` is the API form (`select` is stored as `enum`); a boolean has only the legacy `valueType` form. */
  async function createAttribute(key: string, type: string, extra: Record<string, unknown> = {}): Promise<void> {
    const form = type === 'boolean' ? { valueType: 'boolean' } : { type };
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/attributes',
      cookies: ADMIN,
      payload: { key, label: { 'en-US': `${key} EN`, 'pl-PL': `${key} PL` }, labelDefault: key, ...form, isSearchable: false, isFilterable: true, isVariantAxis: false, ...extra },
    });
    expect(res.statusCode, res.body).toBe(201);
  }

  async function createProduct(sku: string, categoryId: string, attributeValues: Record<string, unknown>): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/products',
      cookies: ADMIN,
      payload: { sku, type: 'simple', name: sku, description: sku, categoryIds: [categoryId], attributeValues: {}, visibility: 'public' },
    });
    expect(res.statusCode, res.body).toBe(201);
    const id = (res.json() as { data: { id: string } }).data.id;
    // The value is written beside the attribute set's rule: what the count reads is the stored bag.
    await sql(`update "products" set "status" = 'active', "attribute_values" = "attribute_values" || ?::jsonb where "id" = ?`, [
      JSON.stringify(attributeValues),
      id,
    ]);
    const membership = (h.container.cradle as unknown as {
      salesChannelMembershipPort: { addToChannel: (c: string, t: string, e: string) => Promise<unknown> };
    }).salesChannelMembershipPort;
    await membership.addToChannel(channel.id, 'product', id);
    return id;
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await sql(
      `insert into "sales_channels" ("id", "code", "name", "default_language", "languages", "currencies", "default_currency", "prefix_default_language", "active", "created_at", "updated_at")
       values (?, ?, '{"en-US":"T218"}'::jsonb, ?, ?::jsonb, '["PLN"]'::jsonb, 'PLN', false, true, now(), now())`,
      [channel.id, channel.code, channel.defaultLanguage, JSON.stringify(channel.languages)],
    );

    const role = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/admin-roles/filter_landing_pages_reader',
      cookies: ADMIN,
      payload: { code: 'filter_landing_pages_reader', name: 'Filter landing pages reader', permissions: ['filter_landing_pages:read'] },
    });
    expect(role.statusCode, role.body).toBe(200);
    const roleId = (role.json() as { data: { id: string } }).data.id;
    const em = h.em();
    const reader = await em.findOne(AdminUser, { id: READER_ID });
    if (reader === null) {
      em.create(AdminUser, {
        id: READER_ID,
        email: 'filter-landing-pages-reader@example.com',
        passwordHash: await hashPassword(STUB_CUSTOMER_PASSWORD),
        firstName: 'Landing',
        lastName: 'Reader',
        adminRoleId: roleId,
        status: 'active',
      });
    } else {
      reader.adminRoleId = roleId;
    }
    await em.flush();

    await createAttribute(brand, 'select', {
      options: [
        { value: 'bosch', labelDefault: 'Bosch', label: { 'pl-PL': 'Bosch PL' }, isDefault: false },
        { value: 'makita', labelDefault: 'Makita', isDefault: false },
      ],
    });
    await createAttribute(cordless, 'boolean');
    await createAttribute(uses, 'multiselect', {
      options: ['wood', 'metal', 'met'].map((value) => ({ value, labelDefault: value, isDefault: false })),
    });
    await createAttribute(hidden, 'select', { isFilterable: false, options: [{ value: 'x', labelDefault: 'X', isDefault: false }] });
    await createAttribute(weight, 'number');

    category = await createCategory(`flp-drills-${tag}`);
    emptyCategory = await createCategory(`flp-empty-${tag}`);
    await createProduct(`FLP-${tag}-1`, category.id, { [brand]: 'bosch', [uses]: ['wood', 'metal'] });
    await createProduct(`FLP-${tag}-2`, category.id, { [brand]: 'makita' });
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const version = (overrides: Record<string, unknown> = {}) => ({
    languageCode: 'pl-PL',
    slug: `wiertarki-bosch-${tag}`,
    title: 'Wiertarki Bosch',
    heading: 'Wiertarki Bosch',
    introContent: { root: { props: {} }, content: [{ type: 'Text', props: { text: 'Wstęp' } }] },
    ...overrides,
  });

  const page = (overrides: Record<string, unknown> = {}) => ({
    salesChannelId: channel.id,
    categoryId: category.id,
    code: `drills-bosch-${tag}`,
    filters: [{ attributeKey: brand, values: ['bosch'] }],
    languages: [version(), version({ languageCode: 'en-US', slug: `bosch-drills-${tag}`, title: 'Bosch drills', heading: 'Bosch drills' })],
    ...overrides,
  });

  const post = (payload: Record<string, unknown>, cookies = ADMIN) => h.app.inject({ method: 'POST', url: BASE, cookies, payload });

  const auditCount = async (objectId: string): Promise<number> =>
    Number((await sql<Array<{ n: string }>>(`select count(*)::text as n from "audit_log_entries" where "object_id" = ?`, [objectId]))[0]!.n);

  it('refuses an anonymous caller with 401 and a reader with 403 on writes, before validating the body', async () => {
    const id = randomUUID();
    for (const [method, url] of [
      ['GET', BASE],
      ['GET', `${BASE}/${id}`],
      ['GET', `${BASE}/filterable-attributes`],
      ['GET', `${BASE}/sales-channels`],
      ['GET', `${BASE}/categories`],
      ['POST', `${BASE}/validate`],
      ['POST', BASE],
      ['PUT', `${BASE}/${id}`],
      ['DELETE', `${BASE}/${id}`],
    ] as const) {
      const res = await h.app.inject(method === 'GET' || method === 'DELETE' ? { method, url } : { method, url, payload: { junk: true } });
      expect(res.statusCode, `${method} ${url}`).toBe(401);
    }
    for (const [method, url] of [
      ['POST', BASE],
      ['PUT', `${BASE}/${id}`],
      ['DELETE', `${BASE}/${id}`],
    ] as const) {
      const res = await h.app.inject(method === 'DELETE' ? { method, url, cookies: READER } : { method, url, cookies: READER, payload: { junk: true } });
      expect(res.statusCode, `${method} ${url}`).toBe(403);
    }
    const read = await h.app.inject({ method: 'GET', url: BASE, cookies: READER });
    expect(read.statusCode, read.body).toBe(200);
  });

  describe('create, read, update, delete', () => {
    let id: string;

    it('creates a page: 201, its paths per language, state ok, and one audit entry', async () => {
      const res = await post(page());
      expect(res.statusCode, res.body).toBe(201);
      const { data } = adminFilterLandingPageResponseSchema.parse(res.json());
      id = data.id;
      expect(data).toMatchObject({ code: `drills-bosch-${tag}`, signature: `${brand}=bosch`, isActive: true, version: 1, state: 'ok', stateReasons: [] });
      const paths = Object.fromEntries(data.languages.map((l) => [l.languageCode, l.path]));
      expect(paths).toEqual({
        'pl-PL': storefrontPagePath({ path: `/c/${category.slug}/wiertarki-bosch-${tag}`, languageCode: 'pl-PL', channel }),
        'en-US': storefrontPagePath({ path: `/c/${category.slug}/bosch-drills-${tag}`, languageCode: 'en-US', channel }),
      });
      expect(await auditCount(id)).toBe(1);
    });

    it('reads it back, documents included', async () => {
      const res = await h.app.inject({ method: 'GET', url: `${BASE}/${id}`, cookies: READER });
      expect(res.statusCode, res.body).toBe(200);
      const { data } = adminFilterLandingPageResponseSchema.parse(res.json());
      expect(data.languages.find((l) => l.languageCode === 'pl-PL')?.introContent).toMatchObject({ content: [{ type: 'Text' }] });
    });

    it('lists it, without documents, filtered by channel, category, state, active flag and text', async () => {
      const list = async (query: string) => {
        const res = await h.app.inject({ method: 'GET', url: `${BASE}?${query}`, cookies: READER });
        expect(res.statusCode, res.body).toBe(200);
        return adminFilterLandingPageListResponseSchema.parse(res.json()).data.map((item) => item.id);
      };
      expect(await list(`salesChannelId=${channel.id}`)).toContain(id);
      expect(await list(`categoryId=${category.id}`)).toEqual([id]);
      expect(await list(`categoryId=${emptyCategory.id}`)).toEqual([]);
      expect(await list(`salesChannelId=${channel.id}&state=ok`)).toContain(id);
      expect(await list(`salesChannelId=${channel.id}&state=inactive`)).not.toContain(id);
      expect(await list(`salesChannelId=${channel.id}&isActive=false`)).not.toContain(id);
      expect(await list(`q=wiertarki-bosch-${tag}`)).toEqual([id]);
      expect(await list(`q=${tag}&languageMissing=en-US`)).toEqual([]);
      const raw = await h.app.inject({ method: 'GET', url: `${BASE}?categoryId=${category.id}`, cookies: READER });
      expect(JSON.stringify(raw.json())).not.toContain('introContent');
    });

    it('pages with a cursor', async () => {
      const second = await post(page({ code: `drills-makita-${tag}`, filters: [{ attributeKey: brand, values: ['makita'] }], languages: [version({ slug: `makita-${tag}` })] }));
      expect(second.statusCode, second.body).toBe(201);
      const first = await h.app.inject({ method: 'GET', url: `${BASE}?categoryId=${category.id}&limit=1`, cookies: READER });
      const one = adminFilterLandingPageListResponseSchema.parse(first.json());
      expect(one.data).toHaveLength(1);
      expect(one.pagination).toMatchObject({ hasMore: true, limit: 1 });
      const next = await h.app.inject({
        method: 'GET',
        url: `${BASE}?categoryId=${category.id}&limit=1&cursor=${encodeURIComponent(one.pagination.cursor!)}`,
        cookies: READER,
      });
      const two = adminFilterLandingPageListResponseSchema.parse(next.json());
      expect(two.data).toHaveLength(1);
      expect(two.data[0]!.id).not.toBe(one.data[0]!.id);
      expect(two.pagination.hasMore).toBe(false);
      const deleted = await h.app.inject({ method: 'DELETE', url: `${BASE}/${(second.json() as { data: { id: string } }).data.id}`, cookies: ADMIN });
      expect(deleted.statusCode).toBe(204);
    });

    it('refuses a duplicate code, filter set and slug with 409, naming the holder', async () => {
      const code = await post(page({ filters: [{ attributeKey: brand, values: ['makita'] }], languages: [version({ slug: `other-${tag}` })] }));
      expect(code.statusCode, code.body).toBe(409);
      expect(code.json()).toMatchObject({ error: { code: 'FILTER_LANDING_PAGE_CODE_TAKEN', details: { holderId: id } } });

      const filters = await post(page({ code: `other-${tag}`, languages: [version({ slug: `other-${tag}` })] }));
      expect(filters.statusCode, filters.body).toBe(409);
      expect(filters.json()).toMatchObject({ error: { code: 'FILTER_LANDING_PAGE_DUPLICATE_FILTERS', details: { holderId: id, holderCode: `drills-bosch-${tag}` } } });

      const slug = await post(page({ code: `other-${tag}`, filters: [{ attributeKey: brand, values: ['makita'] }], languages: [version({ slug: `Wiertarki-Bosch-${tag}` })] }));
      expect(slug.statusCode, slug.body).toBe(409);
      expect(slug.json()).toMatchObject({ error: { code: 'FILTER_LANDING_PAGE_SLUG_TAKEN', details: { holderId: id, languageCode: 'pl-PL' } } });
    });

    it('refuses an invalid slug, filter, language or category with 422, and a malformed body with 400', async () => {
      const cases: Array<[Record<string, unknown>, string]> = [
        [page({ code: `x1-${tag}`, languages: [version({ slug: 'bad_slug' })] }), 'FILTER_LANDING_PAGE_SLUG_INVALID'],
        [page({ code: `x2-${tag}`, filters: [{ attributeKey: brand, values: ['festool'] }] }), 'FILTER_LANDING_PAGE_FILTER_INVALID'],
        [page({ code: `x3-${tag}`, filters: [{ attributeKey: hidden, values: ['x'] }] }), 'FILTER_LANDING_PAGE_FILTER_INVALID'],
        [page({ code: `x4-${tag}`, filters: [{ attributeKey: weight, values: ['1'] }] }), 'FILTER_LANDING_PAGE_FILTER_INVALID'],
        [page({ code: `x5-${tag}`, languages: [version({ languageCode: 'de-DE' })] }), 'FILTER_LANDING_PAGE_LANGUAGE_NOT_OFFERED'],
        [page({ code: `x6-${tag}`, categoryId: randomUUID() }), 'FILTER_LANDING_PAGE_CATEGORY_UNKNOWN'],
      ];
      for (const [payload, code] of cases) {
        const res = await post(payload);
        expect(res.statusCode, `${code}: ${res.body}`).toBe(422);
        expect((res.json() as { error: { code: string } }).error.code).toBe(code);
      }
      const malformed = await post({ code: 'x' });
      expect(malformed.statusCode).toBe(400);
      expect((malformed.json() as { error: { code: string } }).error.code).toBe('VALIDATION_FAILED');
    });

    it('updates with expectedVersion, keeps the channel and category, and refuses a stale version', async () => {
      const body = { ...page({ code: `drills-bosch-${tag}`, position: 4 }), salesChannelId: randomUUID(), categoryId: emptyCategory.id, expectedVersion: 1 };
      const res = await h.app.inject({ method: 'PUT', url: `${BASE}/${id}`, cookies: ADMIN, payload: body });
      expect(res.statusCode, res.body).toBe(200);
      const { data } = adminFilterLandingPageResponseSchema.parse(res.json());
      expect(data).toMatchObject({ position: 4, version: 2, salesChannelId: channel.id, categoryId: category.id });
      expect(await auditCount(id)).toBe(2);

      const stale = await h.app.inject({ method: 'PUT', url: `${BASE}/${id}`, cookies: ADMIN, payload: body });
      expect(stale.statusCode, stale.body).toBe(409);
      expect(stale.json()).toMatchObject({ error: { code: 'FILTER_LANDING_PAGE_VERSION_CONFLICT', details: { version: 2 } } });
      expect(await auditCount(id)).toBe(2);
    });

    it('drops a language left out of the complete set', async () => {
      const res = await h.app.inject({ method: 'PUT', url: `${BASE}/${id}`, cookies: ADMIN, payload: { ...page(), languages: [version()], expectedVersion: 2 } });
      expect(res.statusCode, res.body).toBe(200);
      expect(adminFilterLandingPageResponseSchema.parse(res.json()).data.languages.map((l) => l.languageCode)).toEqual(['pl-PL']);
      const missing = await h.app.inject({ method: 'GET', url: `${BASE}?q=${tag}&languageMissing=en-US`, cookies: READER });
      expect(adminFilterLandingPageListResponseSchema.parse(missing.json()).data.map((item) => item.id)).toEqual([id]);
    });

    it('shows an inactive page as inactive, with no servable path', async () => {
      const res = await h.app.inject({ method: 'PUT', url: `${BASE}/${id}`, cookies: ADMIN, payload: { ...page(), languages: [version()], isActive: false, expectedVersion: 3 } });
      expect(res.statusCode, res.body).toBe(200);
      const { data } = adminFilterLandingPageResponseSchema.parse(res.json());
      expect(data).toMatchObject({ state: 'inactive', isActive: false });
      expect(data.languages.every((l) => l.path === null && !l.servable)).toBe(true);
    });

    it('deletes it: 204, then 404; a malformed id is 404', async () => {
      const res = await h.app.inject({ method: 'DELETE', url: `${BASE}/${id}`, cookies: ADMIN });
      expect(res.statusCode).toBe(204);
      expect(await auditCount(id)).toBe(5);
      const gone = await h.app.inject({ method: 'GET', url: `${BASE}/${id}`, cookies: ADMIN });
      expect(gone.statusCode).toBe(404);
      expect((gone.json() as { error: { code: string } }).error.code).toBe('FILTER_LANDING_PAGE_NOT_FOUND');
      const malformed = await h.app.inject({ method: 'GET', url: `${BASE}/not-a-uuid`, cookies: ADMIN });
      expect(malformed.statusCode).toBe(404);
    });
  });

  describe('update against the stored documents', () => {
    const body = () =>
      page({ code: `stored-${tag}`, filters: [{ attributeKey: brand, values: ['makita'] }], languages: [version({ slug: `stored-${tag}` })] });
    const put = (id: string, payload: Record<string, unknown>) => h.app.inject({ method: 'PUT', url: `${BASE}/${id}`, cookies: ADMIN, payload });
    let id: string;

    beforeAll(async () => {
      const res = await post(body());
      expect(res.statusCode, res.body).toBe(201);
      id = adminFilterLandingPageResponseSchema.parse(res.json()).data.id;
    });

    // `jsonb` answers an object's keys in its own order, so a comparison of serialised text sees a
    // change in every re-saved document and filter.
    it('names nothing changed and moves no contentChangedAt when the same content is saved again', async () => {
      const stored = async () =>
        adminFilterLandingPageResponseSchema.parse((await h.app.inject({ method: 'GET', url: `${BASE}/${id}`, cookies: ADMIN })).json()).data;
      const before = await stored();
      const res = await put(id, { ...body(), expectedVersion: before.version });
      expect(res.statusCode, res.body).toBe(200);
      expect((await stored()).languages[0]!.contentChangedAt).toBe(before.languages[0]!.contentChangedAt);
      const [entry] = await sql<Array<{ state_before: Record<string, unknown>; state_after: Record<string, unknown> }>>(
        `select "state_before", "state_after" from "audit_log_entries" where "object_id" = ? and "action" = 'filter_landing_page.update'`,
        [id],
      );
      expect(entry!.state_after['changedFields']).toEqual([]);
      expect(entry!.state_after['languages']).toEqual(entry!.state_before['languages']);
    });

    it('lets one of several concurrent saves of the same version through and refuses the rest', async () => {
      const results = await Promise.all([1, 2, 3, 4].map((position) => put(id, { ...body(), position, expectedVersion: 2 })));
      expect(results.map((res) => res.statusCode).sort()).toEqual([200, 409, 409, 409]);
      expect(await auditCount(id)).toBe(3);
    });
  });

  it('names the holder when a concurrent create took the code first', async () => {
    const body = page({ code: `race-${tag}`, filters: [{ attributeKey: cordless, values: ['true'] }], languages: [version({ slug: `race-${tag}` })] });
    const results = await Promise.all([1, 2, 3, 4].map(() => post(body)));
    expect(results.map((res) => res.statusCode).sort()).toEqual([201, 409, 409, 409]);
    const winner = (results.find((res) => res.statusCode === 201)!.json() as { data: { id: string } }).data.id;
    for (const res of results.filter((candidate) => candidate.statusCode === 409)) {
      expect(res.json()).toMatchObject({ error: { details: { holderId: winner, holderCode: `race-${tag}` } } });
    }
    expect((await h.app.inject({ method: 'DELETE', url: `${BASE}/${winner}`, cookies: ADMIN })).statusCode).toBe(204);
  });

  it('lists without selecting the Page Builder documents, which one page does select', async () => {
    const res = await post(page({ code: `lazy-${tag}`, filters: [{ attributeKey: uses, values: ['wood'] }], languages: [version({ slug: `lazy-${tag}` })] }));
    expect(res.statusCode, res.body).toBe(201);
    const { id } = (res.json() as { data: { id: string } }).data;
    const execute = vi.spyOn(h.em().getConnection(), 'execute');
    /** Whether a statement answers the documents: by name, or as every column. */
    const selectsDocuments = (sql: string) => /intro_content|footer_content|\bselect\s+\S*\*/.test(sql);
    const versionReads = () =>
      execute.mock.calls.map(([query]) => (typeof query === 'string' ? query : JSON.stringify(query))).filter((sql) => sql.includes('filter_landing_page_languages'));
    try {
      const list = await h.app.inject({ method: 'GET', url: `${BASE}?salesChannelId=${channel.id}&state=ok`, cookies: READER });
      expect(adminFilterLandingPageListResponseSchema.parse(list.json()).data.map((item) => item.id)).toContain(id);
      expect(versionReads().length).toBeGreaterThan(0);
      expect(versionReads().filter(selectsDocuments)).toEqual([]);
      execute.mockClear();
      const one = await h.app.inject({ method: 'GET', url: `${BASE}/${id}`, cookies: READER });
      expect(adminFilterLandingPageResponseSchema.parse(one.json()).data.languages[0]!.introContent).toEqual(version().introContent);
      expect(versionReads().some(selectsDocuments)).toBe(true);
    } finally {
      execute.mockRestore();
      expect((await h.app.inject({ method: 'DELETE', url: `${BASE}/${id}`, cookies: ADMIN })).statusCode).toBe(204);
    }
  });

  it('admits a save of two documents at their ceiling, and refuses a larger body with 413', async () => {
    const documentOf = (bytes: number) => ({ text: 'x'.repeat(bytes - '{"text":""}'.length) });
    const body = (extra: number) =>
      page({
        code: `size-${tag}`,
        filters: [{ attributeKey: uses, values: ['metal'] }],
        languages: [version({ slug: `size-${tag}`, introContent: documentOf(PAGE_BUILDER_CONTENT_MAX_BYTES), footerContent: documentOf(PAGE_BUILDER_CONTENT_MAX_BYTES + extra) })],
      });
    expect((await post(body(65_536))).statusCode).toBe(413);
    const validated = await h.app.inject({ method: 'POST', url: `${BASE}/validate`, cookies: READER, payload: body(0) });
    expect(validated.statusCode).toBe(413);
    const res = await post(body(0));
    expect(res.statusCode, res.body.slice(0, 500)).toBe(201);
    const { id } = (res.json() as { data: { id: string } }).data;
    expect((await h.app.inject({ method: 'DELETE', url: `${BASE}/${id}`, cookies: ADMIN })).statusCode).toBe(204);
  });

  describe('validate', () => {
    const validate = (payload: Record<string, unknown>) => h.app.inject({ method: 'POST', url: `${BASE}/validate`, cookies: READER, payload });

    it('answers paths, approximate counts per language beside the category\'s own, and writes nothing', async () => {
      const before = await sql<Array<{ n: string }>>(`select count(*)::text as n from "filter_landing_pages"`);
      const res = await validate(page({ code: `validate-${tag}` }));
      expect(res.statusCode, res.body).toBe(200);
      const { data } = filterLandingPageValidateResponseSchema.parse(res.json());
      expect(data.refusals).toEqual([]);
      expect(data.paths.map((p) => p.languageCode).sort()).toEqual(['en-US', 'pl-PL']);
      expect(data.matchingProducts).toEqual(
        expect.arrayContaining([
          { languageCode: 'pl-PL', count: 1, categoryCount: 2, approximate: true },
          { languageCode: 'en-US', count: 1, categoryCount: 2, approximate: true },
        ]),
      );
      expect(data.warnings).toEqual([]);
      expect(await sql<Array<{ n: string }>>(`select count(*)::text as n from "filter_landing_pages"`)).toEqual(before);
    });

    it('warns when no product matches, and when every product of the category does — never refuses for it', async () => {
      const none = filterLandingPageValidateResponseSchema.parse((await validate(page({ code: `v2-${tag}`, filters: [{ attributeKey: cordless, values: ['true'] }] }))).json()).data;
      expect(none.refusals).toEqual([]);
      expect(none.warnings).toEqual(expect.arrayContaining([{ code: 'LANDING_NO_MATCHING_PRODUCTS', languageCode: 'pl-PL' }]));

      const all = filterLandingPageValidateResponseSchema.parse(
        (await validate(page({ code: `v3-${tag}`, filters: [{ attributeKey: brand, values: ['bosch', 'makita'] }] }))).json(),
      ).data;
      expect(all.warnings).toEqual(expect.arrayContaining([{ code: 'LANDING_DUPLICATES_CATEGORY', languageCode: 'pl-PL' }]));
    });

    it('counts a product whose multiselect value holds one of the wanted options', async () => {
      const count = async (values: string[]) => {
        const res = await validate(page({ code: `v5-${tag}`, filters: [{ attributeKey: uses, values }], languages: [version({ slug: `v5-${tag}` })] }));
        expect(res.statusCode, res.body).toBe(200);
        return filterLandingPageValidateResponseSchema.parse(res.json()).data.matchingProducts;
      };
      expect(await count(['metal'])).toMatchObject([{ count: 1, categoryCount: 2 }]);
      expect(await count(['met', 'wood'])).toMatchObject([{ count: 1 }]);
      // `met` is an option of its own, not a part of `metal`.
      expect(await count(['met'])).toMatchObject([{ count: 0 }]);
    });

    it('answers every refusal with its field', async () => {
      const { data } = filterLandingPageValidateResponseSchema.parse(
        (await validate(page({ code: `v4-${tag}`, filters: [{ attributeKey: brand, values: ['festool'] }], languages: [version({ slug: 'bad_slug' })] }))).json(),
      );
      expect(data.refusals.map((r) => [r.code, r.field])).toEqual(
        expect.arrayContaining([
          ['FILTER_LANDING_PAGE_FILTER_INVALID', 'filters.0.values.0'],
          ['FILTER_LANDING_PAGE_SLUG_INVALID', 'languages.0.slug'],
        ]),
      );
    });

    it('answers null counts for an unknown category', async () => {
      const { data } = filterLandingPageValidateResponseSchema.parse((await validate(page({ code: `v5-${tag}`, categoryId: randomUUID() }))).json());
      expect(data.matchingProducts).toBeNull();
      expect(data.refusals.map((r) => r.code)).toContain('FILTER_LANDING_PAGE_CATEGORY_UNKNOWN');
    });
  });

  it('answers the channels to a holder of its read permission alone, with languages and the shop\'s origin', async () => {
    expect((await h.app.inject({ method: 'GET', url: '/api/v1/admin/sales-channels', cookies: READER })).statusCode).toBe(403);
    const read = async () => {
      const res = await h.app.inject({ method: 'GET', url: `${BASE}/sales-channels`, cookies: READER });
      expect(res.statusCode, res.body).toBe(200);
      const { data } = filterLandingPageChannelsResponseSchema.parse(res.json());
      return data.find((entry) => entry.id === channel.id)!;
    };
    const before = await read();
    expect(before).toMatchObject({ code: channel.code, languages: channel.languages, defaultLanguage: channel.defaultLanguage });
    // Nothing of a channel's configuration beyond what the screens show.
    expect(Object.keys(before).sort()).toEqual(['code', 'defaultLanguage', 'id', 'languages', 'name', 'storefrontOrigin']);

    const settings = (h.container.cradle as unknown as { settingsReadPort: { get: (...args: unknown[]) => Promise<unknown> } }).settingsReadPort;
    const get = settings.get.bind(settings);
    const spy = vi.spyOn(settings, 'get').mockImplementation(async (...args: unknown[]) =>
      args[0] === 'sales_channels.storefront_url' && args[1] === channel.id ? 'https://shop.example/pl?x=1' : get(...args),
    );
    try {
      expect((await read()).storefrontOrigin).toBe('https://shop.example');
    } finally {
      spy.mockRestore();
    }
  });

  it('answers the categories to a holder of its read permission alone: parents and inactive ones, no deleted one', async () => {
    expect((await h.app.inject({ method: 'GET', url: '/api/v1/admin/catalog/categories', cookies: READER })).statusCode).toBe(403);
    const child = await createCategory(`flp-child-${tag}`);
    const deleted = await createCategory(`flp-deleted-${tag}`);
    await sql(`update "categories" set "parent_category_id" = ?, "is_active" = false where "id" = ?`, [category.id, child.id]);
    await sql(`update "categories" set "deleted_at" = now() where "id" = ?`, [deleted.id]);
    const res = await h.app.inject({ method: 'GET', url: `${BASE}/categories`, cookies: READER });
    expect(res.statusCode, res.body).toBe(200);
    const { data } = filterLandingPageCategoriesResponseSchema.parse(res.json());
    expect(data.find((entry) => entry.id === child.id)).toEqual({
      id: child.id,
      parentCategoryId: category.id,
      name: { 'en-US': child.slug, 'pl-PL': `${child.slug} PL` },
      slug: child.slug,
    });
    expect(data.some((entry) => entry.id === deleted.id)).toBe(false);
  });

  it('lists value-based filterable attributes only, labelled in the language asked', async () => {
    const res = await h.app.inject({ method: 'GET', url: `${BASE}/filterable-attributes?language=pl-PL`, cookies: READER });
    expect(res.statusCode, res.body).toBe(200);
    const { data } = filterableLandingAttributesResponseSchema.parse(res.json());
    const keys = data.map((attribute) => attribute.attributeKey);
    expect(keys).toEqual(expect.arrayContaining([brand, cordless]));
    expect(keys).not.toContain(hidden);
    expect(keys).not.toContain(weight);
    const brandEntry = data.find((attribute) => attribute.attributeKey === brand)!;
    expect(brandEntry).toMatchObject({ label: `${brand} PL`, valueType: 'enum' });
    expect(brandEntry.options).toEqual(expect.arrayContaining([{ value: 'bosch', label: 'Bosch PL' }, { value: 'makita', label: 'Makita' }]));
    expect(data.find((attribute) => attribute.attributeKey === cordless)?.options.map((o) => o.value)).toEqual(['true', 'false']);
  });
});
