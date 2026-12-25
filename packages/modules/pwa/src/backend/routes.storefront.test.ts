import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PWA_ICON_SIZES, PwaPublicConfigSchema, type PwaPublicConfig } from '@endora-commerce/contracts';

vi.mock('@endora-commerce/platform/kernel', () => ({
  getResolvedChannel: () => ({ id: '31460000-0000-4000-8000-0000000000c1' }),
}));

import { registerPwaStorefrontRoutes, type PwaStorefrontRoutesDeps } from './routes.storefront.js';

/**
 * The two storefront reads of this module that answer on a channel closed to anonymous visitors
 * (issue #3146) give out no more than the web app manifest needs.
 */
const CHANNEL = '31460000-0000-4000-8000-0000000000c1';
const CONFIG: PwaPublicConfig = {
  appName: 'Shop',
  shortName: 'Shop',
  themeColor: '#112233',
  backgroundColor: '#ffffff',
  displayMode: 'standalone',
  icons: [{ src: '/api/v1/storefront/pwa/icons/192-any.png', sizes: '192x192', type: 'image/png', purpose: 'any' }],
  cachingEnabled: true,
  pushEnabled: false,
  vapidPublicKey: '',
  orderStatusPushEnabled: false,
  quoteStatusPushEnabled: false,
};

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function appWith(config: unknown, resolveRenditionAssetId = vi.fn(async () => 'asset-1' as string | null)) {
  app = Fastify();
  await registerPwaStorefrontRoutes(app, {
    configResolver: { getPublicConfig: async () => config },
    iconService: { resolveRenditionAssetId },
    resolveAssetUrl: async (id: string) => `https://cdn.example.com/${id}.png`,
    requireCustomer: async () => undefined,
  } as unknown as PwaStorefrontRoutesDeps);
  return { app, resolveRenditionAssetId };
}

describe('GET /api/v1/storefront/pwa/config', () => {
  it('answers the fields of the contract and nothing a later setting adds', async () => {
    const { app } = await appWith({ ...CONFIG, vapidPrivateKey: 'secret', laterSetting: 'x' });
    const res = await app.inject({ method: 'GET', url: '/api/v1/storefront/pwa/config' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(CONFIG);
    expect(Object.keys(res.json() as object).sort()).toEqual(Object.keys(PwaPublicConfigSchema.shape).sort());
  });
});

describe('GET /api/v1/storefront/pwa/icons/:spec', () => {
  it('asks for the icon of the request channel, in the sizes the module derives', async () => {
    const { app, resolveRenditionAssetId } = await appWith(CONFIG);
    for (const size of PWA_ICON_SIZES) {
      const res = await app.inject({ method: 'GET', url: `/api/v1/storefront/pwa/icons/${size}-any.png` });
      expect(res.statusCode, String(size)).toBe(302);
      expect(res.headers['location']).toBe('https://cdn.example.com/asset-1.png');
      expect(resolveRenditionAssetId).toHaveBeenLastCalledWith(CHANNEL, size, 'any');
    }
  });

  it('refuses any other size, purpose or file without looking for one', async () => {
    const { app, resolveRenditionAssetId } = await appWith(CONFIG);
    for (const spec of ['193-any.png', '4096-any.png', '99999999999999999999-any.png', '192-monochrome.png', '192-any.jpg', CHANNEL, `${CHANNEL}.png`, '..%2F192-any.png']) {
      const res = await app.inject({ method: 'GET', url: `/api/v1/storefront/pwa/icons/${spec}` });
      expect(res.statusCode, spec).toBe(404);
    }
    expect(resolveRenditionAssetId).not.toHaveBeenCalled();
  });
});
