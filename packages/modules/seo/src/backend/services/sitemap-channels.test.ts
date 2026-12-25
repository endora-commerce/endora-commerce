import { describe, expect, it, vi } from 'vitest';
import { configuredStorefrontOrigin, pickStorefrontAddress } from '@endora-commerce/contracts';
import type { SalesChannel } from '@endora-commerce/platform/kernel';
import { SitemapChannels } from './sitemap-channels.js';

/**
 * The sitemap's origin and the origin the storefront resolves a page's canonical against are one
 * rule: `configuredStorefrontOrigin`, which `sales_channels` serves as
 * `PublicSalesChannel.storefrontOrigin`. Whenever the channel advertises a sitemap, the origin
 * stamped on every listed address is exactly that value, so a page and its sitemap entry name the
 * same host.
 */
const CHANNEL = {
  id: 'id-vip',
  code: 'vip',
  name: { en: 'VIP' },
  active: true,
  anonymousAccess: true,
  defaultLanguage: 'pl-PL',
  languages: ['pl-PL'],
  prefixDefaultLanguage: true,
} as unknown as SalesChannel;

function channels(setting: string | undefined, env: string | undefined): SitemapChannels {
  return new SitemapChannels({
    emFactory: () => {
      throw new Error('not read');
    },
    address: { resolve: vi.fn(async () => pickStorefrontAddress({ setting, env })) },
    settings: { get: vi.fn(async () => 'INDEX, FOLLOW') as never },
    log: { warn: vi.fn() },
  });
}

describe('SitemapChannels.describe origin parity with configuredStorefrontOrigin', () => {
  it.each([
    ['a setting with a path', 'http://vip.localhost:3000/pl/shop?x=1', 'http://localhost:3000'],
    ['a setting alone', 'https://vip.example.com', undefined],
    ['the environment value alone', undefined, 'https://shop.example.com/base'],
    ['a blank setting and the environment value', '  ', 'https://shop.example.com'],
  ])('stamps configuredStorefrontOrigin when it advertises: %s', async (_case, setting, env) => {
    const context = await channels(setting, env).describe(CHANNEL);
    expect(context.advertised).toBe('yes');
    expect(context.origin).toBe(configuredStorefrontOrigin({ setting, env }));
  });

  it.each([
    ['neither configured', undefined, undefined],
    ['a setting carrying credentials', 'https://user:pw@vip.example.com', 'https://shop.example.com'],
    ['a setting with another scheme', 'ftp://vip.example.com', 'https://shop.example.com'],
  ])('advertises nothing exactly when configuredStorefrontOrigin is null: %s', async (_case, setting, env) => {
    expect(configuredStorefrontOrigin({ setting, env })).toBeNull();
    expect((await channels(setting, env).describe(CHANNEL)).advertised).toBe('origin_unconfigured');
  });
});
