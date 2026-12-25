import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PublicSalesChannelResponseSchema, sitemapManifestResponseSchema } from '@endora-commerce/contracts';
import { SalesChannel, Setting, SettingValue } from '@endora-commerce/platform/kernel';
import { clearProductScopes } from '../../helpers/product-scope-fixture.js';
import { createMinimumProduct, minimumFixtureRun, type MinimumProductFixture } from '../../helpers/order-minimum-fixture.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * A page's canonical and its sitemap entry name the same host, per channel.
 *
 * The storefront resolves every canonical **path** against the channel's `storefrontOrigin`
 * (`GET /api/v1/storefront/sales-channel`) as Next's `metadataBase`; the sitemap stamps each listed
 * address with the origin `seo` derives. Two channels on two hosts publish one product: for each,
 * the canonical the storefront would render (the product path on the served `storefrontOrigin`) is
 * exactly the address the channel's sitemap lists.
 */
const STOREFRONT_URL = 'sales_channels.storefront_url';
const CHANNELS = [
  { code: 'parity-a', url: 'https://a.example.com/pl/start' },
  { code: 'parity-b', url: 'http://b.localhost:3000' },
] as const;

describe('page canonical and sitemap entry share the channel origin', () => {
  let h: BackendServerHandle;
  let product: MinimumProductFixture;
  const RUN = minimumFixtureRun();
  const get = (url: string, code: string) => h.app.inject({ method: 'GET', url, headers: { 'x-sales-channel': code } });

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    const setting = await em.findOneOrFail(Setting, { code: STOREFRONT_URL });
    const ids: string[] = [];
    for (const { code, url } of CHANNELS) {
      const channel = em.create(SalesChannel, {
        code,
        name: { 'pl-PL': code },
        active: true,
        anonymousAccess: true,
        systemDefault: false,
        defaultLanguage: 'pl-PL',
        defaultCurrency: 'PLN',
        languages: ['pl-PL'],
        currencies: ['PLN'],
        prefixDefaultLanguage: true,
      });
      em.persist(channel);
      await em.flush();
      em.create(SettingValue, { setting, salesChannel: channel, value: url });
      ids.push(channel.id);
    }
    await em.flush();
    await h.salesChannels.cache.invalidateAll();
    await h.settings.cache.invalidateAll();
    product = await createMinimumProduct(em, { sku: `PARITY-${RUN}`, nameEn: 'Parity', namePl: 'Parity', channelIds: ids });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    if (!h) return;
    const em = h.em();
    await clearProductScopes(em, [product.id]);
    await em.nativeDelete(SettingValue, { salesChannel: { code: { $in: CHANNELS.map((c) => c.code) } } });
    await h.settings.cache.invalidateAll();
    await teardownBackendServer(h);
  });

  async function sitemapEntryFor(code: string, slug: string): Promise<string> {
    const manifest = await get('/api/v1/storefront/seo/sitemap', code);
    expect(manifest.statusCode, manifest.body).toBe(200);
    const answer = sitemapManifestResponseSchema.parse(manifest.json()).data;
    expect(answer.state, JSON.stringify(answer)).toBe('ready');
    for (const file of answer.files.filter((f) => f.type === 'products')) {
      const res = await get(`/api/v1/storefront/seo/sitemap/files/${file.name}`, code);
      expect(res.statusCode, file.name).toBe(200);
      const loc = [...res.body.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, l]) => l!).find((l) => l.endsWith(`/p/${slug}`));
      if (loc !== undefined) return loc;
    }
    throw new Error(`no sitemap entry for ${slug} on ${code}`);
  }

  it.each(CHANNELS.map((c) => c.code))('on %s, the canonical on storefrontOrigin equals the sitemap entry', async (code) => {
    vi.stubEnv('STOREFRONT_BASE_URL', 'https://shop.example.com');
    const identity = await get('/api/v1/storefront/sales-channel', code);
    expect(identity.statusCode).toBe(200);
    const origin = PublicSalesChannelResponseSchema.parse(identity.json()).data.storefrontOrigin;
    expect(origin).toBe(new URL(CHANNELS.find((c) => c.code === code)!.url).origin);

    const slug = product.sku.toLowerCase();
    const entry = await sitemapEntryFor(code, slug);
    // What the storefront renders: the route's canonical path, resolved against `metadataBase`.
    const canonical = new URL(`/pl/p/${slug}`, origin!).toString();
    expect(entry).toBe(canonical);
  });

  it('keeps the two channels on their own hosts', async () => {
    vi.stubEnv('STOREFRONT_BASE_URL', 'https://shop.example.com');
    const slug = product.sku.toLowerCase();
    const [a, b] = await Promise.all(CHANNELS.map((c) => sitemapEntryFor(c.code, slug)));
    expect(new URL(a!).origin).toBe('https://a.example.com');
    expect(new URL(b!).origin).toBe('http://b.localhost:3000');
  });
});
