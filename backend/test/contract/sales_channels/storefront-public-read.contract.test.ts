import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PublicSalesChannelResponseSchema } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { SalesChannel, Setting, SettingValue } from '@endora-commerce/platform/kernel';
import { withModuleOff } from '../../helpers/off-state.js';

/**
 * `GET /api/v1/storefront/sales-channel` — feature `005-sales-channels`,
 * prose contract section C.1.
 *
 * The schema for this endpoint shipped on 2026-04-30 and the route did not.
 * Measured on 2026-08-29: the path was named twice in the repository, in
 * `PublicSalesChannelSchema`'s own doc block and in the 005 prose contract, and
 * in no route registration at all — so the storefront had no way of learning
 * anything about the channel the backend had resolved for the request,
 * `themeCode` included.
 *
 * The assertions below are about the two properties the storefront depends on:
 * the body validates against the published schema, and the channel it describes
 * is the one the **resolver** picked rather than one the route re-derived.
 */
describe('storefront public sales-channel read', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  beforeEach(async () => {
    const em = h.em();
    for (const c of await em.find(SalesChannel, { systemDefault: false })) {
      em.remove(c);
    }
    await em.flush();
    await h.salesChannels.cache.invalidateAll();
  });

  async function createChannel(code: string, themeCode: string | null): Promise<void> {
    const em = h.em();
    const channel = em.create(SalesChannel, {
      code,
      name: { 'en-US': code },
      active: true,
      systemDefault: false,
      defaultLanguage: 'en-US',
      defaultCurrency: 'PLN',
      languages: ['en-US'],
      currencies: ['PLN'],
      themeCode,
    });
    em.persist(channel);
    await em.flush();
    await h.salesChannels.cache.invalidateAll();
  }

  it('answers the system-default channel when no signal names one', async () => {
    const r = await h.app.inject({
      method: 'GET',
      url: '/api/v1/storefront/sales-channel',
    });
    expect(r.statusCode).toBe(200);
    const parsed = PublicSalesChannelResponseSchema.safeParse(r.json());
    expect(parsed.success).toBe(true);
    expect(parsed.data?.data.code).toBe('default');
  });

  it('drops the admin-only fields', async () => {
    const r = await h.app.inject({
      method: 'GET',
      url: '/api/v1/storefront/sales-channel',
    });
    const body = (r.json() as { data: Record<string, unknown> }).data;
    for (const field of ['id', 'active', 'systemDefault', 'version']) {
      expect(Object.keys(body)).not.toContain(field);
    }
  });

  it('carries the resolved channel themeCode, per channel', async () => {
    await createChannel('theme-a-channel', 'industria');
    await createChannel('theme-b-channel', 'nordic');

    const a = await h.app.inject({
      method: 'GET',
      url: '/api/v1/storefront/sales-channel',
      headers: { 'x-sales-channel': 'theme-a-channel' },
    });
    const b = await h.app.inject({
      method: 'GET',
      url: '/api/v1/storefront/sales-channel',
      headers: { 'x-sales-channel': 'theme-b-channel' },
    });

    expect(a.statusCode).toBe(200);
    expect(b.statusCode).toBe(200);
    expect((a.json() as { data: { themeCode: string | null } }).data.themeCode).toBe(
      'industria',
    );
    expect((b.json() as { data: { themeCode: string | null } }).data.themeCode).toBe(
      'nordic',
    );
  });

  it('carries the time zone of the channel; an unknown zone is refused (issue #2991)', async () => {
    await createChannel('zone-a-channel', null);
    await createChannel('zone-b-channel', null);
    const put = (value: unknown) =>
      h.app.inject({
        method: 'PUT',
        url: '/api/v1/admin/settings/sales_channels.time_zone/value',
        cookies: { b2b_session: 'stub-admin-session' },
        payload: { scope: 'subset', salesChannelCodes: ['zone-a-channel'], value },
      });
    const zoneOf = async (code: string): Promise<string | undefined> => {
      const r = await h.app.inject({ method: 'GET', url: '/api/v1/storefront/sales-channel', headers: { 'x-sales-channel': code } });
      return PublicSalesChannelResponseSchema.parse(r.json()).data.timeZone;
    };
    const stored = await put('America/New_York');
    expect(stored.statusCode, stored.body).toBe(200);
    for (const unknown of ['Mars/Base', '']) expect((await put(unknown)).statusCode, unknown).toBe(422);
    expect((await put(5)).statusCode, 'not a text').toBe(400);
    expect(await zoneOf('zone-a-channel')).toBe('America/New_York');
    expect(await zoneOf('zone-b-channel')).toBe('Europe/Warsaw');
  });

  it('reports null rather than an empty string for a channel with no theme', async () => {
    await createChannel('untheme-channel', null);
    const r = await h.app.inject({
      method: 'GET',
      url: '/api/v1/storefront/sales-channel',
      headers: { 'x-sales-channel': 'untheme-channel' },
    });
    expect((r.json() as { data: { themeCode: string | null } }).data.themeCode).toBeNull();
  });

  it('refuses an unknown channel instead of falling back to the default', async () => {
    // The resolver's own rule (FR-014): a *named* channel that does not exist
    // is a refusal, not a fallback. Asserted here because the storefront reads
    // this route on the critical path of every page and answers `null` to
    // anything that is not a 200 — so a route that silently answered the
    // default for a mistyped host mapping would present one channel's brand
    // under another channel's hostname with nothing reporting it.
    const r = await h.app.inject({
      method: 'GET',
      url: '/api/v1/storefront/sales-channel',
      headers: { 'x-sales-channel': 'no-such-channel' },
    });
    expect(r.statusCode).toBeGreaterThanOrEqual(400);
  });

  // -- Feature 167: the derived URL languages (FR-004) ----------------------

  async function createLanguageChannel(code: string, languages: string[], prefixDefaultLanguage: boolean): Promise<void> {
    const em = h.em();
    em.persist(
      em.create(SalesChannel, {
        code,
        name: { 'pl-PL': code },
        active: true,
        systemDefault: false,
        defaultLanguage: 'pl-PL',
        defaultCurrency: 'PLN',
        languages,
        currencies: ['PLN'],
        prefixDefaultLanguage,
      }),
    );
    await em.flush();
    await h.salesChannels.cache.invalidateAll();
  }

  async function read(code: string) {
    const r = await h.app.inject({
      method: 'GET',
      url: '/api/v1/storefront/sales-channel',
      headers: { 'x-sales-channel': code },
    });
    expect(r.statusCode).toBe(200);
    const parsed = PublicSalesChannelResponseSchema.safeParse(r.json());
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
    return parsed.data!.data;
  }

  it.each([true, false])('answers urlLanguages for pl-PL, en-US with the setting %s', async (on) => {
    await createLanguageChannel(`url-two-${on}`, ['pl-PL', 'en-US'], on);
    const data = await read(`url-two-${on}`);
    expect(data.prefixDefaultLanguage).toBe(on);
    expect(data.urlLanguages).toEqual([
      { languageCode: 'pl-PL', prefix: 'pl', prefixed: on, isDefault: true },
      { languageCode: 'en-US', prefix: 'en', prefixed: true, isDefault: false },
    ]);
    expect(data.urlLanguageAliases).toEqual([]);
  });

  it.each([true, false])('answers full-tag prefixes and the split alias for pl-PL, en-US, en-GB with the setting %s', async (on) => {
    // `en-GB` is not seeded by the test server's dictionary; the read derives from
    // whatever the channel row lists.
    await createLanguageChannel(`url-three-${on}`, ['pl-PL', 'en-US', 'en-GB'], on);
    const data = await read(`url-three-${on}`);
    expect(data.urlLanguages.map((l) => [l.languageCode, l.prefix, l.prefixed])).toEqual([
      ['pl-PL', 'pl', on],
      ['en-US', 'en-us', true],
      ['en-GB', 'en-gb', true],
    ]);
    expect(data.urlLanguageAliases).toEqual([{ alias: 'en', languageCodes: ['en-US', 'en-GB'] }]);
  });

  // -- storefrontOrigin: the origin the channel's sitemap lists ----------------

  describe('storefrontOrigin', () => {
    afterEach(async () => {
      vi.unstubAllEnvs();
      const em = h.em();
      await em.nativeDelete(SettingValue, { setting: { code: 'sales_channels.storefront_url' } });
      await h.settings.cache.invalidateAll();
    });

    async function setStorefrontUrl(code: string, value: string): Promise<void> {
      const em = h.em();
      const channel = await em.findOneOrFail(SalesChannel, { code });
      const setting = await em.findOneOrFail(Setting, { code: 'sales_channels.storefront_url' });
      em.create(SettingValue, { setting, salesChannel: channel, value });
      await em.flush();
      await h.settings.cache.invalidateAll();
    }

    it("answers the origin of the channel's Storefront URL, path dropped, over STOREFRONT_BASE_URL", async () => {
      vi.stubEnv('STOREFRONT_BASE_URL', 'https://shop.example.com');
      await createChannel('origin-vip', null);
      await setStorefrontUrl('origin-vip', 'https://vip.example.com/pl/start?x=1');
      expect((await read('origin-vip')).storefrontOrigin).toBe('https://vip.example.com');
    });

    it('answers the origin of STOREFRONT_BASE_URL when the channel sets none', async () => {
      vi.stubEnv('STOREFRONT_BASE_URL', 'https://shop.example.com:8443/base');
      await createChannel('origin-env', null);
      expect((await read('origin-env')).storefrontOrigin).toBe('https://shop.example.com:8443');
    });

    it('answers null when neither is configured, never the local development fallback', async () => {
      vi.stubEnv('STOREFRONT_BASE_URL', '');
      await createChannel('origin-none', null);
      expect((await read('origin-none')).storefrontOrigin).toBeNull();
    });

    it('answers null for a Storefront URL that is not a usable origin, rather than a broken canonical', async () => {
      vi.stubEnv('STOREFRONT_BASE_URL', 'https://shop.example.com');
      await createChannel('origin-bad', null);
      for (const value of ['ftp://vip.example.com', 'https://user:pw@vip.example.com', 'vip.example.com']) {
        await h.em().nativeDelete(SettingValue, { setting: { code: 'sales_channels.storefront_url' } });
        await setStorefrontUrl('origin-bad', value);
        expect((await read('origin-bad')).storefrontOrigin, value).toBeNull();
      }
    });

    it('answers per channel: two channels on two hosts', async () => {
      vi.stubEnv('STOREFRONT_BASE_URL', 'https://shop.example.com');
      await createChannel('origin-a', null);
      await createChannel('origin-b', null);
      await setStorefrontUrl('origin-a', 'https://a.example.com');
      await setStorefrontUrl('origin-b', 'http://b.localhost:3000');
      expect((await read('origin-a')).storefrontOrigin).toBe('https://a.example.com');
      expect((await read('origin-b')).storefrontOrigin).toBe('http://b.localhost:3000');
    });

    it('gives the same answer with seo deactivated: the page origin does not depend on seo', async () => {
      vi.stubEnv('STOREFRONT_BASE_URL', 'https://shop.example.com');
      await createChannel('origin-seo-off', null);
      await setStorefrontUrl('origin-seo-off', 'https://vip.example.com');
      const on = (await read('origin-seo-off')).storefrontOrigin;
      const off = await withModuleOff('seo', 'deactivated', async () => (await read('origin-seo-off')).storefrontOrigin);
      expect(on).toBe('https://vip.example.com');
      expect(off).toBe(on);
    });
  });
});
