import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES, categoryKeyResolutionSchema, type CategoryKeyResolution } from '@endora-commerce/contracts';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import type { CategoryAdminService } from '../../../../packages/modules/catalog/src/backend/services/category-admin.service.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { errorBodyOf } from '../../helpers/product-scope-fixture.js';
import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';

/**
 * Feature 214 (T025; `contracts/storefront-api.md` §2; research R-4, R-21; FR-007 – FR-010,
 * FR-030) — `GET /api/v1/catalog/categories/resolve/:key?channel=&language=`.
 *
 * Inside the key grammar: the effective key at (C, L) serves the category with its page paths;
 * another current key of it at (C, L) answers 308; the effective key at another language the channel
 * offers answers 307; anything else, an unreachable category included, answers the one 404
 * `CATEGORY_NOT_FOUND`. Outside the grammar: the exact spelling the upgrade recorded answers 308 to
 * the category's effective address now (ruling OQ-5), else a case variant of a current key answers
 * that key's redirect (review N1), else 404. None of it depends on `seo` or `url_redirects`
 * (FR-009, OQ-5 condition 5).
 */
const ADMIN = { cookies: { b2b_session: 'stub-admin-session' } };
const ADMIN_URL = '/api/v1/admin/catalog/categories';

describe('214 T025 — the category resolve endpoint', () => {
  let h: BackendServerHandle;
  const stamp = randomUUID().replace(/-/g, '').slice(0, 8);
  const k = (base: string): string => `t214r-${stamp}-${base}`;
  const categories: string[] = [];
  const channels: string[] = [];
  let web: { id: string; code: string };
  let b2b: { id: string; code: string };

  async function sql<T = unknown>(query: string, params: unknown[] = []): Promise<T> {
    return (await h.em().fork().getConnection().execute(query, params)) as T;
  }

  async function channel(label: string, languages: string[], defaultLanguage: string): Promise<{ id: string; code: string }> {
    const id = randomUUID();
    const code = `t214r-${stamp}-${label}`;
    await sql(
      `insert into "sales_channels" ("id", "code", "name", "default_language", "languages", "currencies", "default_currency", "prefix_default_language", "active", "created_at", "updated_at")
       values (?, ?, '{"en-US":"T214"}'::jsonb, ?, ?::jsonb, '["PLN"]'::jsonb, 'PLN', true, true, now(), now())`,
      [id, code, defaultLanguage, JSON.stringify(languages)],
    );
    channels.push(id);
    return { id, code };
  }

  async function create(slug: string, extra: Record<string, unknown> = {}): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: ADMIN_URL,
      ...ADMIN,
      payload: { name: { 'en-US': slug, 'pl-PL': `${slug} PL` }, slug, ...extra },
    });
    expect(res.statusCode, res.body).toBe(201);
    const id = (res.json().data as { id: string }).id;
    categories.push(id);
    return id;
  }

  async function patch(id: string, payload: Record<string, unknown>): Promise<void> {
    const res = await h.app.inject({ method: 'PATCH', url: `${ADMIN_URL}/${id}`, ...ADMIN, payload });
    expect(res.statusCode, res.body).toBe(200);
  }

  async function legacy(categoryId: string, oldSlug: string, newSlug: string): Promise<string> {
    const id = randomUUID();
    await sql(
      `insert into "category_upgrade_slug_renames" ("id", "category_id", "old_slug", "new_slug", "reason", "tie", "legacy_redirect", "renamed_at")
       values (?, ?, ?, ?, 'grammar', false, true, now())`,
      [id, categoryId, oldSlug, newSlug],
    );
    return id;
  }

  function raw(key: string, at: { code: string }, query: { channel?: string; language?: string } = {}, acceptLanguage?: string) {
    const params = new URLSearchParams();
    if (query.channel !== undefined) params.set('channel', query.channel);
    if (query.language !== undefined) params.set('language', query.language);
    const qs = params.toString();
    return h.app.inject({
      method: 'GET',
      url: `/api/v1/catalog/categories/resolve/${encodeURIComponent(key)}${qs ? `?${qs}` : ''}`,
      headers: { 'x-sales-channel': at.code, ...(acceptLanguage ? { 'accept-language': acceptLanguage } : {}) },
    });
  }

  /** The reference storefront's request: both cache discriminators. */
  async function resolve(key: string, at: { code: string }, language: string): Promise<CategoryKeyResolution> {
    const res = await raw(key, at, { channel: at.code, language });
    expect(res.statusCode, `${key} at ${at.code}/${language}: ${res.body}`).toBe(200);
    return categoryKeyResolutionSchema.parse((res.json() as { data: unknown }).data);
  }

  async function expectNotFound(key: string, at: { code: string }, language: string): Promise<void> {
    const res = await raw(key, at, { channel: at.code, language });
    expect(res.statusCode, `${key} at ${at.code}/${language}: ${res.body}`).toBe(404);
    expect((res.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.CATEGORY_NOT_FOUND);
  }

  const redirect = (key: string, languageCode: string, path: string, permanent: boolean) => ({ kind: 'redirect', key, languageCode, path, permanent });

  let drills: string;
  let saws: string;
  let inactive: string;
  let underInactive: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    web = await channel('web', ['pl-PL', 'en-US'], 'pl-PL');
    b2b = await channel('b2b', ['en-US'], 'en-US');
    // drills: Global key, overridden at web × en-US.
    drills = await create(k('drills'), { channelUrlKeys: [{ channelId: web.id, languageCode: 'en-US', key: k('drills-en') }] });
    // saws: Global key, a web Channel key, overridden at web × en-US.
    saws = await create(k('saws'), {
      channelUrlKeys: [
        { channelId: web.id, key: k('saws-web') },
        { channelId: web.id, languageCode: 'en-US', key: k('saws-en') },
      ],
    });
    inactive = await create(k('inactive'), { isActive: false, channelUrlKeys: [{ channelId: web.id, key: k('inactive-web') }] });
    const hiddenParent = await create(k('hidden-parent'), { isActive: false });
    underInactive = await create(k('under-inactive'), { parentCategoryId: hiddenParent });
  });

  afterAll(async () => {
    if (!h) return;
    for (const id of [...categories].reverse()) await sql(`delete from "categories" where "id" = ?`, [id]);
    for (const id of channels) await sql(`delete from "sales_channels" where "id" = ?`, [id]);
    await teardownBackendServer(h);
  });

  describe('inside the key grammar (research R-4 steps 1–4)', () => {
    it('the effective key serves the category with globalKey and its page paths', async () => {
      expect(await resolve(k('drills-en'), web, 'en-US')).toEqual({
        kind: 'category',
        categoryId: drills,
        key: k('drills-en'),
        globalKey: k('drills'),
        paths: {
          canonical: `/en/c/${k('drills-en')}`,
          alternates: [
            { languageCode: 'pl-PL', path: `/pl/c/${k('drills')}` },
            { languageCode: 'en-US', path: `/en/c/${k('drills-en')}` },
          ],
          xDefault: `/c/${k('drills')}`,
        },
      });
      expect(await resolve(k('drills'), web, 'pl-PL')).toMatchObject({ kind: 'category', categoryId: drills, key: k('drills') });
      expect(await resolve(k('drills'), b2b, 'en-US')).toEqual({
        kind: 'category',
        categoryId: drills,
        key: k('drills'),
        globalKey: k('drills'),
        paths: { canonical: `/en/c/${k('drills')}`, alternates: [{ languageCode: 'en-US', path: `/en/c/${k('drills')}` }], xDefault: `/c/${k('drills')}` },
      });
    });

    it('a Global key overridden at L answers 308 to the effective key', async () => {
      expect(await resolve(k('drills'), web, 'en-US')).toEqual(redirect(k('drills-en'), 'en-US', `/en/c/${k('drills-en')}`, true));
      expect(await resolve(k('saws'), web, 'pl-PL')).toEqual(redirect(k('saws-web'), 'pl-PL', `/pl/c/${k('saws-web')}`, true));
    });

    it('a Channel key overridden by the Channel × language key answers 308', async () => {
      expect(await resolve(k('saws-web'), web, 'en-US')).toEqual(redirect(k('saws-en'), 'en-US', `/en/c/${k('saws-en')}`, true));
      expect(await resolve(k('saws-web'), web, 'pl-PL')).toMatchObject({ kind: 'category', categoryId: saws });
    });

    it('another channel language\'s effective key answers 307 to the address at L', async () => {
      expect(await resolve(k('drills-en'), web, 'pl-PL')).toEqual(redirect(k('drills'), 'pl-PL', `/pl/c/${k('drills')}`, false));
      expect(await resolve(k('saws-en'), web, 'pl-PL')).toEqual(redirect(k('saws-web'), 'pl-PL', `/pl/c/${k('saws-web')}`, false));
    });

    it('a key of the full 160 characters resolves (longer than the router\'s default parameter length)', async () => {
      const long = k('long-').padEnd(160, 'a');
      expect(long).toHaveLength(160);
      const id = await create(long);
      expect(await resolve(long, web, 'pl-PL')).toMatchObject({ kind: 'category', categoryId: id, key: long });
      expect(await resolve(long.toUpperCase(), web, 'pl-PL')).toEqual(redirect(long, 'pl-PL', `/pl/c/${long}`, true));
    });

    it('a key of another channel is no key here', async () => {
      await expectNotFound(k('saws-web'), b2b, 'en-US');
      await expectNotFound(k('drills-en'), b2b, 'en-US');
    });

    it('an inactive category, or one under an inactive ancestor, answers exactly the unknown key\'s 404', async () => {
      const unknown = errorBodyOf(await raw(k('nobody'), web, { channel: web.code, language: 'en-US' }));
      for (const key of [k('inactive'), k('inactive-web'), k('under-inactive')]) {
        const res = await raw(key, web, { channel: web.code, language: 'en-US' });
        expect(res.statusCode, key).toBe(404);
        expect(errorBodyOf(res), key).toEqual(unknown);
      }
      expect(inactive && underInactive).toBeTruthy();
    });

    it('a Channel × language row of a language the channel no longer offers never answers (review N2)', async () => {
      const orphan = await create(k('orphaned'));
      await sql(
        `insert into "category_url_keys" ("id", "category_id", "sales_channel_id", "language_code", "key", "created_at", "updated_at")
         values (?, ?, ?, 'de-DE', ?, now(), now())`,
        [randomUUID(), orphan, web.id, k('orphaned-de')],
      );
      await expectNotFound(k('orphaned-de'), web, 'pl-PL');
      await expectNotFound(k('orphaned-de'), web, 'en-US');
      expect(await resolve(k('orphaned'), web, 'en-US')).toMatchObject({ kind: 'category', categoryId: orphan });
    });
  });

  describe('the cache discriminators (review S5, re-review N-A)', () => {
    it('?channel= naming another channel is 400 VALIDATION_FAILED; the same code in another case is accepted', async () => {
      const other = await raw(k('drills'), web, { channel: b2b.code, language: 'pl-PL' });
      expect([other.statusCode, (other.json() as { error: { code: string } }).error.code]).toEqual([400, ERROR_CODES.VALIDATION_FAILED]);
      const upper = await raw(k('drills'), web, { channel: web.code.toUpperCase(), language: 'pl-PL' });
      expect(upper.statusCode, upper.body).toBe(200);
    });

    it('?language= is the requested tag: en is en-US, an unoffered tag is the default language, never 400', async () => {
      const en = await raw(k('drills'), web, { channel: web.code, language: 'en' });
      expect(categoryKeyResolutionSchema.parse(en.json().data)).toEqual(redirect(k('drills-en'), 'en-US', `/en/c/${k('drills-en')}`, true));
      const fr = await raw(k('drills'), web, { channel: web.code, language: 'fr-FR' });
      expect(fr.statusCode, fr.body).toBe(200);
      expect(categoryKeyResolutionSchema.parse(fr.json().data)).toMatchObject({ kind: 'category', categoryId: drills, key: k('drills') });
    });

    it('without parameters the request\'s resolved context answers (Accept-Language)', async () => {
      const res = await raw(k('drills'), web, {}, 'en-US');
      expect(categoryKeyResolutionSchema.parse(res.json().data)).toEqual(redirect(k('drills-en'), 'en-US', `/en/c/${k('drills-en')}`, true));
    });

    it('an unknown channel never reaches a category answer: the kernel refuses first', async () => {
      const res = await raw(k('drills'), { code: `t214r-${stamp}-nowhere` });
      expect(res.statusCode).not.toBe(200);
      expect((res.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.UNKNOWN_SALES_CHANNEL);
    });
  });

  describe('outside the key grammar (research R-4 steps 5–7, R-21, review N1)', () => {
    it('a case variant of a current key answers 308 to the canonical spelling, never 200 (N1)', async () => {
      expect(await resolve(k('drills').toUpperCase(), web, 'pl-PL')).toEqual(redirect(k('drills'), 'pl-PL', `/pl/c/${k('drills')}`, true));
      expect(await resolve(k('drills').toUpperCase(), web, 'en-US')).toEqual(redirect(k('drills-en'), 'en-US', `/en/c/${k('drills-en')}`, true));
      // A case variant of another language's key: that answer's own 307.
      expect(await resolve(k('drills-en').toUpperCase(), web, 'pl-PL')).toEqual(redirect(k('drills'), 'pl-PL', `/pl/c/${k('drills')}`, false));
    });

    it('a recorded legacy spelling answers 308 to its category on every channel and language, before the case fold', async () => {
      // `kept` holds the lower-case spelling; `respelled` was stored as the upper-case one.
      const kept = await create(k('akcesoria'));
      const respelled = await create(k('narzedzia-akcesoria'));
      const old = `T214R-${stamp}-Akcesoria`;
      expect(old.toLowerCase()).toBe(k('akcesoria'));
      await legacy(respelled, old, k('narzedzia-akcesoria'));
      for (const [at, language, prefix] of [
        [web, 'pl-PL', '/pl'],
        [web, 'en-US', '/en'],
        [b2b, 'en-US', '/en'],
      ] as const) {
        expect(await resolve(old, at, language)).toEqual(redirect(k('narzedzia-akcesoria'), language, `${prefix}/c/${k('narzedzia-akcesoria')}`, true));
      }
      expect(await resolve(k('akcesoria'), web, 'pl-PL')).toMatchObject({ kind: 'category', categoryId: kept });
    });

    it('a matched legacy spelling that is disabled or unreachable is 404, never folded onto the case-equal key of another category (R-21 tie)', async () => {
      // X was stored as `…-Lampy`; Y holds the lower-case spelling `…-lampy` as its live key.
      const y = await create(k('lampy'));
      const x = await create(k('oswietlenie-lampy'));
      const old = `T214R-${stamp}-Lampy`;
      expect(old.toLowerCase()).toBe(k('lampy'));
      const renameId = await legacy(x, old, k('oswietlenie-lampy'));
      expect(await resolve(old, web, 'pl-PL')).toEqual(redirect(k('oswietlenie-lampy'), 'pl-PL', `/pl/c/${k('oswietlenie-lampy')}`, true));

      // X deactivated: its spelling is 404 — not a 308 to Y.
      await patch(x, { isActive: false });
      await expectNotFound(old, web, 'pl-PL');
      await expectNotFound(old, b2b, 'en-US');

      // X active again, its spelling disabled: 404 — not a 308 to Y.
      await patch(x, { isActive: true });
      const disabled = await h.app.inject({ method: 'POST', url: `${ADMIN_URL}/${x}/former-spellings/${renameId}/disable`, ...ADMIN });
      expect(disabled.statusCode, disabled.body).toBe(204);
      await expectNotFound(old, web, 'pl-PL');
      await expectNotFound(old, web, 'en-US');

      // Y is untouched throughout, and a case variant no spelling records still folds onto it.
      expect(await resolve(k('lampy'), web, 'pl-PL')).toMatchObject({ kind: 'category', categoryId: y });
      expect(await resolve(k('lampy').toUpperCase(), web, 'pl-PL')).toEqual(redirect(k('lampy'), 'pl-PL', `/pl/c/${k('lampy')}`, true));
    });

    it('condition 1: the old spelling follows later key changes in one hop to the effective key at (C, L)', async () => {
      const id = await create(k('ogrod-x'));
      const old = `T214R_${stamp}_Ogrod`;
      await legacy(id, old, k('ogrod-x'));
      await patch(id, { slug: k('ogrod-y') });
      expect(await resolve(old, web, 'pl-PL')).toEqual(redirect(k('ogrod-y'), 'pl-PL', `/pl/c/${k('ogrod-y')}`, true));
      await patch(id, { channelUrlKeys: [{ channelId: web.id, languageCode: 'en-US', key: k('garden') }] });
      expect(await resolve(old, web, 'en-US')).toEqual(redirect(k('garden'), 'en-US', `/en/c/${k('garden')}`, true));
      expect(await resolve(old, web, 'pl-PL')).toEqual(redirect(k('ogrod-y'), 'pl-PL', `/pl/c/${k('ogrod-y')}`, true));
    });

    it('condition 2: the legacy lookup is exact — a case variant of a recorded spelling is 404', async () => {
      const id = await create(k('ogrod-z'));
      const old = `t214r_${stamp}_akcesoria_ogrod`;
      await legacy(id, old, k('ogrod-z'));
      expect(await resolve(old, web, 'pl-PL')).toEqual(redirect(k('ogrod-z'), 'pl-PL', `/pl/c/${k('ogrod-z')}`, true));
      await expectNotFound(old.toUpperCase(), web, 'pl-PL');
    });

    it('a legacy spelling of an inactive category is 404; a disabled one is 404 and answers again after undo', async () => {
      const gone = await create(k('gone-legacy'), { isActive: false });
      await legacy(gone, `T214R_${stamp}_Gone`, k('gone-legacy'));
      await expectNotFound(`T214R_${stamp}_Gone`, web, 'pl-PL');

      const id = await create(k('switch-legacy'));
      const old = `T214R_${stamp}_Switch`;
      const renameId = await legacy(id, old, k('switch-legacy'));
      expect(await resolve(old, web, 'pl-PL')).toMatchObject({ kind: 'redirect', permanent: true });
      const disabled = await h.app.inject({ method: 'POST', url: `${ADMIN_URL}/${id}/former-spellings/${renameId}/disable`, ...ADMIN });
      expect(disabled.statusCode, disabled.body).toBe(204);
      await expectNotFound(old, web, 'pl-PL');
      const service = h.container.resolve<CategoryAdminService>('categoryAdminService');
      await withSystemScopeActingFor(TEST_ADMIN_ID, 'test: 214 resolve after undo', () => service.undoDisableFormerSpelling(id, renameId));
      expect(await resolve(old, web, 'pl-PL')).toEqual(redirect(k('switch-legacy'), 'pl-PL', `/pl/c/${k('switch-legacy')}`, true));
    });

    it('an unknown spelling outside the grammar, a key over 160 code points and a malformed key are 404', async () => {
      await expectNotFound(`Nobody_${stamp}.html`, web, 'pl-PL');
      await expectNotFound('ą'.repeat(161), web, 'pl-PL');
      await expectNotFound('a\u0000b', web, 'pl-PL');
    });
  });

  describe('independent of seo and url_redirects (FR-009, ruling OQ-5 condition 5)', () => {
    it('every answer above holds with url_redirects and seo off', async () => {
      expect(registryCache.enabledIds()).toContain('url_redirects');
      const old = `T214R_${stamp}_SeoOff`;
      const id = await create(k('seo-off'));
      await legacy(id, old, k('seo-off'));
      await withModuleOff('url_redirects', 'deactivated', () => withModuleOff('seo', 'deactivated', async () => {
        expect(await resolve(k('drills'), web, 'en-US')).toEqual(redirect(k('drills-en'), 'en-US', `/en/c/${k('drills-en')}`, true));
        expect(await resolve(k('drills-en'), web, 'pl-PL')).toEqual(redirect(k('drills'), 'pl-PL', `/pl/c/${k('drills')}`, false));
        expect(await resolve(old, web, 'pl-PL')).toEqual(redirect(k('seo-off'), 'pl-PL', `/pl/c/${k('seo-off')}`, true));
        expect(await resolve(k('drills-en'), web, 'en-US')).toMatchObject({ kind: 'category', categoryId: drills });
      }));
    });
  });

  it('the 404 sentence is in the request language', async () => {
    const res = await raw(k('nobody'), web, { channel: web.code, language: 'pl-PL' }, 'pl-PL');
    expect(res.statusCode).toBe(404);
    expect((res.json() as { error: { message: string } }).error.message).toBe('Ta kategoria nie istnieje lub została usunięta.');
  });
});
